/**
 * Workflow-test fixture: a Codex permission mode picked while a turn runs,
 * through the real live-mode handle, the shared registry, and the real
 * built-in approval card in the panel. Only the app-server is replaced by a
 * recorder of the requests the handle sends.
 */
import { applySavedPermissionModeToRunningTurns } from "../../agent/steering/livePermissionMode";
import { openCodexLivePermissionMode } from "../../codexAppServer/livePermissionMode";
import type { CodexPermissionCapabilities } from "../../codexAppServer/permissionProfiles";
import {
  CODEX_APPROVE_PERMISSION_STATE,
  CODEX_ASK_PERMISSION_STATE,
  CODEX_FULL_PERMISSION_STATE,
  type CodexPermissionState,
} from "../../codexAppServer/permissionState";
import { setCodexPermissionStatePref } from "../../codexAppServer/prefs";
import { config } from "../../../package.json";
import { resolveCodexNativeApprovalWithOptionalReviewCard } from "./codexNative/turnCallbacks";
import { zoteroWriteApproval } from "./codexApprovalReplay";

const PREF = `${config.prefsPrefix}.codexAppServerPermissionState`;

const CAPABILITIES: CodexPermissionCapabilities = {
  protocol: "profiles",
  profiles: [
    { id: ":workspace", description: "", allowed: true },
    { id: ":danger-full-access", description: "", allowed: true },
  ],
  allowedApprovalPolicies: null,
  allowedApprovalsReviewers: null,
  guardianApprovalEnabled: true,
  supportsThreadSettingsUpdate: true,
};

export type CodexLiveModeCase = {
  switch: { applied: number; deferred: number };
  requests: Array<{ method: string; params: unknown }>;
};

export async function exerciseCodexLivePermissionMode(
  panel: { body: HTMLElement; item: Zotero.Item },
  input: { conversationKey: number; itemId: number },
): Promise<{
  /**
   * Ask → Approve for me with a Zotero write card open: the open card's
   * answer, and a later write's answer and the cards it showed.
   */
  zoteroWrites: {
    switch: { applied: number; deferred: number };
    openCardResponse: unknown;
    cardsWhileOpen: number;
    laterResponse: unknown;
    laterCards: number;
  };
  /** Ask → Approve for me with a command card open. */
  approve: CodexLiveModeCase & {
    response: unknown;
    cardsWhilePending: number;
    cardsAfter: number;
  };
  /** Approve for me → Full access: a sandbox change waits. */
  full: CodexLiveModeCase;
  /** Codex answers that the turn is gone. */
  targetUnavailable: CodexLiveModeCase;
}> {
  const previous = Zotero.Prefs.get(PREF, true);
  const chat = () => panel.body.querySelector<HTMLElement>("#llm-chat-box");
  const cardCount = () =>
    chat()?.querySelectorAll(".llm-action-inline-card").length ?? 0;
  const openTurn = (
    appliedState: CodexPermissionState,
    answer: (method: string) => unknown,
  ) => {
    const requests: CodexLiveModeCase["requests"] = [];
    const registration = openCodexLivePermissionMode({
      conversationKey: input.conversationKey,
      threadId: "thread-live",
      turnId: "turn-live",
      appliedState,
      capabilities: CAPABILITIES,
      sendRequest: async (method, params) => {
        requests.push({ method, params });
        return answer(method);
      },
    });
    return { requests, registration };
  };
  const applied = () => ({ status: "applied" });
  const runApproval = (request: unknown) =>
    resolveCodexNativeApprovalWithOptionalReviewCard({
      body: panel.body,
      request: request as never,
      setStatusSafely: () => undefined,
      conversationKey: input.conversationKey,
    });
  try {
    // Ask → Approve for me while a Zotero write card is open.
    setCodexPermissionStatePref(CODEX_ASK_PERMISSION_STATE);
    const writeTurn = openTurn(CODEX_ASK_PERMISSION_STATE, applied);
    const openWrite = runApproval(
      zoteroWriteApproval(input.itemId, "live-mode-a"),
    );
    let cardsWhileOpen = 0;
    for (let i = 0; i < 40 && !cardsWhileOpen; i++) {
      await Zotero.Promise.delay(25);
      cardsWhileOpen = cardCount();
    }
    setCodexPermissionStatePref(CODEX_APPROVE_PERMISSION_STATE);
    const writeSwitch = await applySavedPermissionModeToRunningTurns("codex");
    const openCardResponse = await openWrite;
    const later = runApproval(zoteroWriteApproval(input.itemId, "live-mode-b"));
    await Zotero.Promise.delay(100);
    const laterCards = cardCount();
    const laterResponse = await later;
    writeTurn.registration.close();
    const zoteroWrites = {
      switch: writeSwitch,
      openCardResponse,
      cardsWhileOpen,
      laterResponse,
      laterCards,
    };

    // Ask → Approve for me while a command approval card is open.
    setCodexPermissionStatePref(CODEX_ASK_PERMISSION_STATE);
    const approveTurn = openTurn(CODEX_ASK_PERMISSION_STATE, applied);
    const pending = resolveCodexNativeApprovalWithOptionalReviewCard({
      body: panel.body,
      request: {
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thread-live",
          turnId: "turn-live",
          itemId: "item-1",
          command: "ls storage",
          cwd: "/tmp",
        },
      },
      setStatusSafely: () => undefined,
      conversationKey: input.conversationKey,
    });
    let cardsWhilePending = 0;
    for (let i = 0; i < 40 && !cardsWhilePending; i++) {
      await Zotero.Promise.delay(25);
      cardsWhilePending = cardCount();
    }
    setCodexPermissionStatePref(CODEX_APPROVE_PERMISSION_STATE);
    const approveSwitch = await applySavedPermissionModeToRunningTurns("codex");
    const response = await pending;
    // The retry note follows the answer.
    await Zotero.Promise.delay(50);
    approveTurn.registration.close();
    const approve = {
      switch: approveSwitch,
      requests: approveTurn.requests,
      response,
      cardsWhilePending,
      cardsAfter: cardCount(),
    };

    // Approve for me → Full access: only the reviewer changes mid-turn.
    const fullTurn = openTurn(CODEX_APPROVE_PERMISSION_STATE, applied);
    setCodexPermissionStatePref(CODEX_FULL_PERMISSION_STATE);
    const full = {
      switch: await applySavedPermissionModeToRunningTurns("codex"),
      requests: fullTurn.requests,
    };
    fullTurn.registration.close();

    // Codex no longer has the turn.
    setCodexPermissionStatePref(CODEX_ASK_PERMISSION_STATE);
    const goneTurn = openTurn(CODEX_ASK_PERMISSION_STATE, () => ({
      status: "targetUnavailable",
    }));
    setCodexPermissionStatePref(CODEX_APPROVE_PERMISSION_STATE);
    const targetUnavailable = {
      switch: await applySavedPermissionModeToRunningTurns("codex"),
      requests: goneTurn.requests,
    };
    goneTurn.registration.close();

    return { zoteroWrites, approve, full, targetUnavailable };
  } finally {
    if (previous === undefined) Zotero.Prefs.clear(PREF, true);
    else Zotero.Prefs.set(PREF, previous as string, true);
  }
}
