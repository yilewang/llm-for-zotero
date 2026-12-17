import type { AgentConfirmationResolution } from "../agent/types";
import {
  buildPermissionModeAllowance,
  openLivePermissionMode,
  withdrawApprovalsForModeChange,
  type LivePermissionModeRegistration,
  type LivePermissionModeResult,
} from "../agent/steering/livePermissionMode";
import {
  normalizeCodexProfileLabel,
  resolveCodexPermissionPreference,
  type CodexPermissionCapabilities,
} from "./permissionProfiles";
import {
  codexZoteroMcpWriteApprovalMode,
  getCodexPermissionPreset,
  withReadOnlyAsking,
  type CodexPermissionState,
} from "./permissionState";
import { readCodexPermissionStatePref } from "./prefs";

function sameBoundary(
  a: CodexPermissionState,
  b: CodexPermissionState,
): boolean {
  if (a.boundary.kind !== b.boundary.kind) return false;
  return (
    a.boundary.kind === "config" ||
    (b.boundary.kind === "profile" &&
      a.boundary.profileId === b.boundary.profileId)
  );
}

/** The rule each running Codex turn applies to Zotero tool approvals now. */
const liveZoteroToolApproval = new Map<number, "writes" | "auto">();
/** The open Zotero tool approval cards of each running Codex turn. */
const openZoteroToolCards = new Map<
  number,
  Set<(resolution: AgentConfirmationResolution) => void>
>();

/**
 * Whether the conversation's running Codex turn now runs Zotero tools
 * without asking: its saved mode was changed, while it runs, to one whose
 * rule is "auto". Codex itself still asks (a thread keeps the rule it was
 * created with), so the plugin answers for the user.
 */
export function codexRunningTurnRunsZoteroToolsUnasked(
  conversationKey: number,
): boolean {
  return liveZoteroToolApproval.get(conversationKey) === "auto";
}

/**
 * Marks an open Zotero tool approval card of the running Codex turn, which a
 * mode change to a rule that does not ask allows. Call the returned function
 * once it is answered.
 */
export function trackOpenCodexZoteroToolCard(
  conversationKey: number,
  settle: (resolution: AgentConfirmationResolution) => void,
): () => void {
  let cards = openZoteroToolCards.get(conversationKey);
  if (!cards) {
    cards = new Set();
    openZoteroToolCards.set(conversationKey, cards);
  }
  cards.add(settle);
  return () => {
    const current = openZoteroToolCards.get(conversationKey);
    current?.delete(settle);
    if (current && !current.size) openZoteroToolCards.delete(conversationKey);
  };
}

const PRESET_LABELS: Record<string, string> = {
  ask: "Ask for approval",
  approve: "Approve for me",
  full: "Full access",
  custom: "Custom (config.toml)",
};

function codexModeLabel(state: CodexPermissionState): string {
  const preset = getCodexPermissionPreset(state);
  if (preset) return PRESET_LABELS[preset] || preset;
  return state.boundary.kind === "profile"
    ? normalizeCodexProfileLabel(state.boundary.profileId)
    : PRESET_LABELS.custom;
}

/**
 * A Codex permission mode picked while a turn runs. Two things follow it:
 *
 * - Zotero tools. In Zotero, Codex reaches the library and the computer
 *   through the plugin's Zotero tools (its built-in shell is off), and the
 *   rule for those is the plugin's (codexZoteroMcpWriteApprovalMode). Codex
 *   binds it when it creates the thread, so it keeps asking; the plugin
 *   applies the new rule itself: a mode that runs them unasked allows the
 *   open cards and answers the turn's later requests without a card.
 * - Codex's own approvals. `turn/settings/update` (experimental in Codex
 *   0.172) changes the running turn's reviewer, so "Ask for approval" ↔
 *   "Approve for me" applies now; under "Approve for me" the open cards are
 *   withdrawn: Codex gets a decline, and a note steered in after it tells
 *   the agent to retry, which Codex's auto-review then checks. A change of
 *   sandbox or approval policy waits for the next turn.
 */
export function openCodexLivePermissionMode(params: {
  conversationKey: number;
  threadId: string;
  turnId: string;
  /** The state the turn started with; null for the legacy protocol. */
  appliedState: CodexPermissionState | null;
  capabilities: CodexPermissionCapabilities;
  sendRequest: (method: string, request: unknown) => Promise<unknown>;
}): LivePermissionModeRegistration {
  const key = params.conversationKey;
  let current = params.appliedState
    ? withReadOnlyAsking(params.appliedState)
    : null;
  liveZoteroToolApproval.set(key, codexZoteroMcpWriteApprovalMode(current));

  /** Changes the turn's reviewer; true when Codex applied it. */
  const applyReviewer = async (next: CodexPermissionState) => {
    if (
      !current ||
      !sameBoundary(current, next) ||
      !current.approvalOverride ||
      !next.approvalOverride ||
      current.approvalOverride.policy !== next.approvalOverride.policy
    )
      return false;
    if (current.approvalOverride.reviewer === next.approvalOverride.reviewer)
      return true;
    try {
      const result = await params.sendRequest("turn/settings/update", {
        threadId: params.threadId,
        turnId: params.turnId,
        approvalsReviewer: next.approvalOverride.reviewer,
      });
      return (
        Boolean(result) &&
        typeof result === "object" &&
        (result as { status?: unknown }).status === "applied"
      );
    } catch {
      return false;
    }
  };

  const registration = openLivePermissionMode(key, {
    conversationSystem: "codex",
    applySavedMode: async (): Promise<LivePermissionModeResult> => {
      const saved = resolveCodexPermissionPreference({
        preference: readCodexPermissionStatePref(),
        capabilities: params.capabilities,
      });
      if (saved.error || !current) return { status: "next_turn" };
      const next = withReadOnlyAsking(saved.state);
      const label = codexModeLabel(next);

      // Zotero tools: the plugin's rule, applied to this turn now.
      const zoteroRule = codexZoteroMcpWriteApprovalMode(next);
      liveZoteroToolApproval.set(key, zoteroRule);
      if (zoteroRule === "auto") {
        for (const settle of Array.from(openZoteroToolCards.get(key) || []))
          settle(buildPermissionModeAllowance(label));
      }

      // Codex's own approvals: the reviewer, when only it changes.
      if (await applyReviewer(next)) {
        if (
          next.approvalOverride?.reviewer === "auto_review" &&
          current.approvalOverride?.reviewer !== "auto_review"
        )
          withdrawApprovalsForModeChange(key, label);
        current = next;
      }
      return { status: "applied" };
    },
    sendRetryNote: async (text) => {
      await params.sendRequest("turn/steer", {
        threadId: params.threadId,
        expectedTurnId: params.turnId,
        input: [{ type: "text", text }],
      });
    },
  });
  return {
    close() {
      registration.close();
      liveZoteroToolApproval.delete(key);
      openZoteroToolCards.delete(key);
    },
  };
}
