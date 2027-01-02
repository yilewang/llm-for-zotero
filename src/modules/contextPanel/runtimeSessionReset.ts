/**
 * Detaches a conversation's runtime session (the Claude Code session, the
 * Codex thread, the agy session) before the plugin re-sends a turn the
 * session already holds.
 *
 * A runtime keeps every turn it has seen. When the user edits an earlier
 * message, or retries or edits the latest one, the turns being replaced are
 * still in that session; re-sending on it shows the model the answer the user
 * is replacing (a retry asking for a new random number sees the old one).
 * The original agent rebuilds its transcript from the chat on every turn, so
 * it never has this problem. Detaching makes the next turn start a session
 * that never saw those turns; the chat's remaining history reaches it as
 * each runtime's fresh-session history (agent/context/runtimeHistory.ts).
 *
 * The cleanup obligation is persisted before the provider call, so an outage
 * cannot turn the reset into an untracked provider leak.
 *
 * Multi-device sync detaches the same way when it writes another computer's
 * turns into a chat: the local session never saw them.
 */

import { noteClaudeSessionReset } from "../../claudeCode/sessionResets";
import { isRuntimeTurnInFlight } from "../../agent/runtimeTurnsInFlight";
import { conversationRepository } from "../../core/conversations/repository";
import {
  enqueueConversationCleanupJob,
  listPendingSessionCleanupJobs,
  performConversationCleanupJobAttempt,
  type ConversationCleanupJob,
} from "../../core/conversations/conversationCleanupJobs";
import {
  assertNeverConversationSystem,
  type ConversationSystem,
} from "../../core/conversations/conversationSystems";
import { forgetCodexThread } from "../../codexAppServer/store";
import { archiveCodexAppServerThread } from "../../codexAppServer/nativeClient";
import { isProviderNotFoundError } from "./conversationDeletion";
import { clearAgentTurnState } from "./agentConversationCleanup";
import { clearCodexNativeReadLedgerForConversation } from "../../codexAppServer/nativeContextLedger";
import { antigravityConversationStore } from "../../antigravity/store";
import {
  buildClaudeScope,
  invalidateClaudeConversationSessionWithinWriteLock,
} from "../../claudeCode/runtime";
import { initAgentSubsystem } from "../../agent/index";
import { notifyBackgroundCleanupNeeded } from "../../core/maintenance/backgroundCleanupSignals";
import { isRequestPending } from "./state";
import {
  areConversationWritesFrozen,
  isConversationWriteGenerationCurrent,
  withConversationWriteLock,
} from "../../shared/conversationWriteFence";

/**
 * A reset runs because the user retried or edited a turn, so it attempts
 * the provider cleanup now, even after an earlier attempt failed.
 */
const USER_ATTEMPT = { ignoreRetryDelay: true } as const;

/**
 * Runs one session cleanup job now: the Codex thread archive or the Claude
 * Code session invalidation, then forgets the session on the chat. False
 * when the provider could not be reached; the job stays for the next try.
 */
async function attemptSessionCleanup(
  job: ConversationCleanupJob,
): Promise<boolean> {
  const { conversationKey, instanceID, providerSessionId } = job;
  if (job.operation === "codex_archive") {
    const attempt = await performConversationCleanupJobAttempt(
      job,
      async () => {
        try {
          await archiveCodexAppServerThread({
            threadId: providerSessionId,
            keepProjectFor: conversationKey,
          });
        } catch (error) {
          // A thread Codex no longer has is already detached.
          if (!isProviderNotFoundError(error)) throw error;
        }
        // Inside the attempt: the job ends only once the chat forgot the
        // thread, so a failure here leaves it to retry.
        await forgetCodexThread({
          conversationKey,
          threadId: providerSessionId,
          instanceID,
        });
      },
      USER_ATTEMPT,
    );
    return attempt.ok;
  }
  const attempt = await performConversationCleanupJobAttempt(
    job,
    async () =>
      invalidateClaudeConversationSessionWithinWriteLock(
        await initAgentSubsystem(),
        {
          conversationKey,
          scope: job.providerScope,
          metadata: {
            ...(providerSessionId ? { providerSessionId } : {}),
            instanceID,
          },
        },
      ),
    USER_ATTEMPT,
  );
  return attempt.ok;
}

/**
 * Queues the provider cleanup of the chat's session and, with `attemptNow`,
 * runs it at once. Without it the job is left to the chat's next turn
 * (finishPendingRuntimeSessionResets) or the background worker.
 */
async function detachRuntimeProviderSession(
  conversationKey: number,
  catalog: Awaited<ReturnType<typeof conversationRepository.getCatalogEntry>>,
  attemptNow: boolean,
): Promise<boolean> {
  if (!catalog) return false;
  const settle = async (job: ConversationCleanupJob | null) => {
    if (!job) return false;
    if (attemptNow) return attemptSessionCleanup(job);
    notifyBackgroundCleanupNeeded();
    return true;
  };
  const providerSessionId = String(catalog.providerSessionId || "").trim();
  switch (catalog.system) {
    case "codex": {
      if (!providerSessionId) return true;
      const job = await enqueueConversationCleanupJob({
        operation: "codex_archive",
        system: "codex",
        conversationKey,
        instanceID: catalog.instanceID,
        conversationKind: catalog.kind,
        libraryID: catalog.libraryID,
        paperItemID: catalog.paperItemID,
        providerSessionId,
        purpose: "resend_reset",
      });
      return settle(job);
    }
    case "claude_code": {
      const scope = buildClaudeScope({
        libraryID: catalog.libraryID,
        kind: catalog.kind,
        paperItemID: catalog.paperItemID,
      });
      if (!catalog.instanceID || (!providerSessionId && !scope.scopeId)) {
        return !providerSessionId;
      }
      const job = await enqueueConversationCleanupJob({
        operation: "claude_invalidate",
        system: "claude_code",
        conversationKey,
        instanceID: catalog.instanceID,
        conversationKind: catalog.kind,
        libraryID: catalog.libraryID,
        paperItemID: catalog.paperItemID,
        providerScope: scope,
        providerSessionId,
        purpose: "resend_reset",
      });
      return settle(job);
    }
    case "antigravity": {
      // ACP cannot delete a session or its turns, so there is no provider
      // job; detaching the catalog from the session makes the next turn
      // start a fresh session that never saw the truncated turns.
      if (!providerSessionId) return true;
      await antigravityConversationStore.clearConversationSessionMetadata(
        conversationKey,
        providerSessionId,
        catalog.instanceID,
      );
      return true;
    }
    case "upstream":
      return true;
    default:
      return assertNeverConversationSystem(catalog.system);
  }
}

/** What this computer keeps about a detached session besides the catalog. */
function forgetLocalSessionState(
  storageSystem: ConversationSystem,
  conversationKey: number,
  catalog: Awaited<ReturnType<typeof conversationRepository.getCatalogEntry>>,
): void {
  if (storageSystem === "claude_code") {
    // The bridge may map a session the chat's record does not name; the
    // next turn has the bridge drop it as it starts.
    noteClaudeSessionReset(conversationKey);
  }
  if (storageSystem === "codex") {
    clearCodexNativeReadLedgerForConversation({
      conversationKey,
      instanceID: catalog?.instanceID,
    });
  }
}

/** Whether a turn of the conversation is running or about to run here. */
export function isConversationTurnRunning(conversationKey: number): boolean {
  return (
    isRuntimeTurnInFlight(conversationKey) || isRequestPending(conversationKey)
  );
}

/**
 * Detaches the conversation's runtime session, and drops the built-in
 * agent's kept transcript, because multi-device sync is about to write
 * turns from another computer into it. Runs inside the
 * conversation's write lock, which the sync write holds. The provider
 * cleanup is queued, not attempted: sync runs in the background, and the
 * chat's next turn or the background worker finishes it. False while a turn
 * of this chat is still running here; sync then writes in a later cycle.
 */
export async function detachRuntimeSessionForSyncWithinWriteLock(params: {
  conversationKey: number;
  storageSystem: ConversationSystem;
  kind: "paper" | "global";
}): Promise<boolean> {
  const { conversationKey, storageSystem } = params;
  if (isConversationTurnRunning(conversationKey)) return false;
  if (storageSystem !== "upstream") {
    const catalog = await conversationRepository.getCatalogEntry({
      system: storageSystem,
      kind: params.kind,
      conversationKey,
    });
    // A chat that names no session here (one this computer never ran) has
    // no provider session to clean up.
    if (
      String(catalog?.providerSessionId || "").trim() &&
      !(await detachRuntimeProviderSession(conversationKey, catalog, false))
    ) {
      return false;
    }
    forgetLocalSessionState(storageSystem, conversationKey, catalog);
  }
  // The built-in agent's kept transcript and continuity notes hold the
  // turns sync is about to replace: drop them, as an edit does, so the next
  // turn starts from the chat's synced history.
  await clearAgentTurnState(conversationKey);
  return true;
}

/**
 * Detaches the conversation's runtime session under its write lock, if the
 * conversation is still the one the caller started from. False when the
 * conversation moved on or the session could not be detached: the caller
 * must not re-send then.
 */
export async function detachRuntimeSessionForResend(params: {
  conversationKey: number;
  conversationGeneration: number;
  storageSystem: ConversationSystem;
  kind: "paper" | "global";
}): Promise<boolean> {
  const { conversationKey, conversationGeneration } = params;
  return withConversationWriteLock(conversationKey, async () => {
    // A turn still winding down (a Stop the runtime has not finished) would
    // keep or write back the session being reset. Checked under the lock,
    // as the reset's own writes are.
    if (isRuntimeTurnInFlight(conversationKey)) return false;
    if (
      areConversationWritesFrozen(conversationKey) ||
      !isConversationWriteGenerationCurrent(
        conversationKey,
        conversationGeneration,
      )
    ) {
      return false;
    }
    const catalog = await conversationRepository.getCatalogEntry({
      system: params.storageSystem,
      kind: params.kind,
      conversationKey,
    });
    if (!(await detachRuntimeProviderSession(conversationKey, catalog, true))) {
      return false;
    }
    forgetLocalSessionState(params.storageSystem, conversationKey, catalog);
    return isConversationWriteGenerationCurrent(
      conversationKey,
      conversationGeneration,
    );
  });
}

/** Shown when a send waits for a reset the runtime still cannot take. */
export const PENDING_RESET_REFUSAL =
  "Could not reset this chat's earlier session yet: the runtime is still finishing a turn or did not answer. Try again in a moment.";

/**
 * Finishes a reset a Retry or Edit started on this conversation but could
 * not complete (the provider was unreachable), before its next turn starts.
 * Until then the runtime still holds the session with the replaced turns,
 * and the chat still names it, so the turn would resume it. Only a reset of
 * the session the chat names is this turn's: others (an old thread a
 * replacement superseded) are the background worker's. Runs under the
 * conversation's write lock, as a reset does. True when the turn may start;
 * false when the runtime still cannot be reached.
 */
export async function finishPendingRuntimeSessionResets(params: {
  conversationKey: number;
  storageSystem: ConversationSystem;
}): Promise<boolean> {
  const { conversationKey, storageSystem } = params;
  const operation =
    storageSystem === "codex"
      ? "codex_archive"
      : storageSystem === "claude_code"
        ? "claude_invalidate"
        : null;
  if (!operation) return true;
  return withConversationWriteLock(conversationKey, async () => {
    const catalog = await conversationRepository.getCatalogEntry({
      system: storageSystem,
      conversationKey,
    });
    const sessionId = String(catalog?.providerSessionId || "").trim();
    if (!sessionId) return true;
    const jobs = (
      await listPendingSessionCleanupJobs({ conversationKey, operation })
    ).filter(
      (job) =>
        job.providerSessionId === sessionId &&
        (!catalog?.instanceID || job.instanceID === catalog.instanceID),
    );
    if (!jobs.length) return true;
    // A reset of the chat's own session waits for a turn still winding down.
    if (isRuntimeTurnInFlight(conversationKey)) return false;
    for (const job of jobs) {
      if (!(await attemptSessionCleanup(job))) return false;
    }
    return true;
  });
}
