/**
 * Live permission mode: a permission mode the user picks while a runtime's
 * turn runs applies to that turn, not only to the next one.
 *
 * This module is the one owner of "which running turn can take a new
 * permission mode" and "which of its approval cards a mode change may
 * withdraw". Each runtime opens a handle when its turn starts and closes it
 * when the turn ends; the footer's mode control only talks to this module.
 *
 * Antigravity is the exception: agy ends its turn when a request is refused,
 * so its open cards are not withdrawn. agy's modes are fixed rules by tool
 * kind (no reviewer model), so the plugin answers each open card under the
 * new mode's rule instead: one the mode would not ask about is allowed.
 *
 * Every runtime applies the mode its own way:
 * - Claude Code changes the running query's mode (the bridge's
 *   `/set-permission-mode`, the SDK's `setPermissionMode`);
 * - Codex changes the running turn's approval reviewer
 *   (`turn/settings/update`); its sandbox and approval policy stay until the
 *   next turn;
 * - Antigravity changes the session mode (`session/set_mode`); full access
 *   is a process flag and stays until the next turn.
 *
 * A runtime that cannot take the mode mid-turn answers `next_turn`, and the
 * footer tells the user the mode applies from their next message.
 *
 * When the turn took the new mode and that mode does not ask the user
 * anyway, the turn's open runtime approval cards are withdrawn: the runtime
 * is answered "not allowed", the agent is told the request was withdrawn
 * rather than refused, and it calls the tool again, so the runtime checks
 * the retry under the new mode with its own rules. Claude reads that in the
 * refusal itself; Codex and agy answers carry no text, so the code that
 * answers them reports the withdrawal and the turn's handle steers the note
 * in after the answer (`reportWithdrawnRequestAnswered`).
 */
import type { RuntimeConversationSystem } from "../../core/conversations/conversationSystems";
import type { AgentConfirmationResolution } from "../types";

/** The `actionId` of a confirmation withdrawn by a permission mode change. */
export const PERMISSION_MODE_CHANGED_ACTION_ID = "permission_mode_changed";

/** What the agent reads in place of the answer to a withdrawn request. */
export function buildPermissionModeRetryMessage(modeLabel: string): string {
  return (
    `The user did not refuse this request. They switched the permission mode ` +
    `to ${modeLabel} while it was waiting, so it was withdrawn. Call the same ` +
    `tool again with the same input; it will be checked under ${modeLabel}.`
  );
}

/**
 * The resolution a withdrawn confirmation settles with. Its `data` carries
 * the message for the agent (the Claude bridge passes `message` to Claude)
 * and the mode for the trace row.
 */
export function buildPermissionModeWithdrawal(
  modeLabel: string,
): AgentConfirmationResolution {
  return {
    approved: false,
    actionId: PERMISSION_MODE_CHANGED_ACTION_ID,
    data: {
      permissionModeChange: { modeLabel },
      message: buildPermissionModeRetryMessage(modeLabel),
    },
  };
}

/**
 * The resolution of a card a mode change answered "allow": for a runtime
 * whose modes are fixed rules the plugin applies itself (Antigravity), a
 * request the new mode would not ask about runs in the same turn. It shows
 * the same trace row as a withdrawal.
 */
export function buildPermissionModeAllowance(
  modeLabel: string,
): AgentConfirmationResolution {
  return {
    approved: true,
    actionId: PERMISSION_MODE_CHANGED_ACTION_ID,
    data: { permissionModeChange: { modeLabel } },
  };
}

/**
 * The mode-change resolution with the name of the tool its card was for,
 * for a card whose action names no tool of its own (Codex's approvals).
 */
export function withPermissionModeToolLabel(
  resolution: AgentConfirmationResolution,
  toolLabel: string,
): AgentConfirmationResolution {
  if (resolution.actionId !== PERMISSION_MODE_CHANGED_ACTION_ID || !toolLabel)
    return resolution;
  const data = (resolution.data || {}) as {
    permissionModeChange?: Record<string, unknown>;
  };
  return {
    ...resolution,
    data: {
      ...data,
      permissionModeChange: { ...data.permissionModeChange, toolLabel },
    },
  };
}

/**
 * The mode a confirmation was withdrawn or allowed for by a mode change
 * (and the tool, when the resolution names it), or null for any other
 * answer.
 */
export function readPermissionModeWithdrawal(resolution: {
  actionId?: string;
  data?: unknown;
}): { modeLabel: string; toolLabel?: string } | null {
  if (resolution.actionId !== PERMISSION_MODE_CHANGED_ACTION_ID) return null;
  const change =
    resolution.data && typeof resolution.data === "object"
      ? (resolution.data as { permissionModeChange?: unknown })
          .permissionModeChange
      : null;
  if (!change || typeof change !== "object") return null;
  const { modeLabel, toolLabel } = change as {
    modeLabel?: unknown;
    toolLabel?: unknown;
  };
  if (typeof modeLabel !== "string" || !modeLabel.trim()) return null;
  return typeof toolLabel === "string" && toolLabel.trim()
    ? { modeLabel, toolLabel }
    : { modeLabel };
}

// ---------------------------------------------------------------------------
// Withdrawable approval cards

type Withdraw = (resolution: AgentConfirmationResolution) => void;

const withdrawable = new Map<number, Set<Withdraw>>();

function normalizeConversationKey(value: unknown): number | null {
  const key = Number(value);
  return Number.isFinite(key) && key > 0 ? Math.floor(key) : null;
}

/**
 * Marks an open runtime approval card of the conversation's running turn as
 * one a mode change may withdraw; `withdraw` settles it. Only a runtime's own
 * permission prompts are marked, never the plugin's content reviews (a note
 * diff, a paper selection). Call the returned function once it is answered.
 */
export function trackWithdrawableApproval(
  conversationKey: number,
  withdraw: Withdraw,
): () => void {
  const key = normalizeConversationKey(conversationKey);
  if (key === null) return () => undefined;
  let set = withdrawable.get(key);
  if (!set) {
    set = new Set();
    withdrawable.set(key, set);
  }
  set.add(withdraw);
  return () => {
    const current = withdrawable.get(key);
    if (!current) return;
    current.delete(withdraw);
    if (!current.size) withdrawable.delete(key);
  };
}

/** Withdraws the conversation's open approval cards; returns how many. */
export function withdrawApprovalsForModeChange(
  conversationKey: number,
  modeLabel: string,
): number {
  const key = normalizeConversationKey(conversationKey);
  const set = key === null ? undefined : withdrawable.get(key);
  if (!set) return 0;
  const entries = Array.from(set);
  withdrawable.delete(key!);
  for (const withdraw of entries) {
    try {
      withdraw(buildPermissionModeWithdrawal(modeLabel));
    } catch (_err) {
      void _err;
    }
  }
  return entries.length;
}

// ---------------------------------------------------------------------------
// Running turns

export type LivePermissionModeResult =
  /** The running turn now follows the saved mode. */
  | { status: "applied" }
  /** The running turn keeps its mode; the saved one applies next turn. */
  | { status: "next_turn"; message?: string };

export type LivePermissionModeHandle = {
  conversationSystem: RuntimeConversationSystem;
  /**
   * Applies the runtime's saved permission mode to the running turn, and
   * withdraws its open approval cards when the new mode does not ask.
   */
  applySavedMode(): Promise<LivePermissionModeResult>;
  /**
   * Tells the agent, as a note steered into the turn, to retry its withdrawn
   * requests; for runtimes whose answers carry no text.
   */
  sendRetryNote?(text: string): Promise<void>;
};

export type LivePermissionModeRegistration = {
  /** The turn no longer takes a mode change; idempotent. */
  close(): void;
};

const handles = new Map<
  number,
  { token: symbol; handle: LivePermissionModeHandle }
>();

/**
 * Lets a running turn take permission mode changes. A later registration for
 * the same conversation replaces this one; closing a replaced registration
 * does nothing (even when re-registering the same handle object).
 */
export function openLivePermissionMode(
  conversationKey: number,
  handle: LivePermissionModeHandle,
): LivePermissionModeRegistration {
  const key = normalizeConversationKey(conversationKey);
  if (key === null) return { close: () => undefined };
  const token = Symbol("livePermissionMode");
  handles.set(key, { token, handle });
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      if (handles.get(key)?.token !== token) return;
      handles.delete(key);
    },
  };
}

/**
 * Applies a runtime's newly saved permission mode to each of its running
 * turns. `deferred` counts the turns that keep their mode until their next
 * turn (a handle that fails counts as deferred).
 */
export async function applySavedPermissionModeToRunningTurns(
  conversationSystem: RuntimeConversationSystem,
): Promise<{ applied: number; deferred: number }> {
  const targets = Array.from(handles.values())
    .map((entry) => entry.handle)
    .filter((handle) => handle.conversationSystem === conversationSystem);
  const results = await Promise.all(
    targets.map(async (handle): Promise<LivePermissionModeResult> => {
      try {
        return await handle.applySavedMode();
      } catch (error) {
        return {
          status: "next_turn",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
  const applied = results.filter((r) => r.status === "applied").length;
  return { applied, deferred: results.length - applied };
}

const pendingNotes = new Map<
  number,
  {
    timer: ReturnType<typeof setTimeout>;
    token: symbol | undefined;
    modeLabel: string;
  }
>();

/**
 * Called by the code that answers a runtime once it has answered a withdrawn
 * request. After that answer is on its way, the turn's handle steers one
 * retry note in (several withdrawals of one mode change share it), so the
 * agent never reads the note before the refusal it explains.
 */
export function reportWithdrawnRequestAnswered(
  conversationKey: number,
  modeLabel: string,
): void {
  const key = normalizeConversationKey(conversationKey);
  if (key === null) return;
  const activeToken = handles.get(key)?.token;
  const existing = pendingNotes.get(key);
  if (existing && existing.token === activeToken) {
    // Keep the latest modeLabel if multiple changes happen in the same tick.
    existing.modeLabel = modeLabel;
    return;
  }
  if (existing) clearTimeout(existing.timer);
  const entry = {
    token: activeToken,
    modeLabel,
    timer: setTimeout(() => {
      const current = pendingNotes.get(key);
      if (current !== entry) return;
      pendingNotes.delete(key);
      const active = handles.get(key);
      // Never steer an old turn's retry note into a brand-new turn.
      if (!active || active.token !== entry.token) return;
      void active.handle
        .sendRetryNote?.(buildPermissionModeRetryMessage(entry.modeLabel))
        .catch(() => undefined);
    }, 0),
  };
  pendingNotes.set(key, entry);
}

/** Shutdown: no turn takes mode changes and no card is tracked. */
export function clearLivePermissionModeState(): void {
  for (const pending of pendingNotes.values()) {
    clearTimeout(pending.timer);
  }
  pendingNotes.clear();
  handles.clear();
  withdrawable.clear();
  pendingNotes.clear();
}
