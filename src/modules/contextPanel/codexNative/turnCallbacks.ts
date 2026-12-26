/**
 * The chat panel's side of one native Codex turn: the callbacks the
 * app-server client calls while the turn runs, the review cards its
 * approvals and host questions open, and the one dispatch the send and
 * retry flows share.
 */
import { appLogger } from "../../../core/logging";
import {
  readPermissionModeWithdrawal,
  reportWithdrawnRequestAnswered,
  trackWithdrawableApproval,
  withPermissionModeToolLabel,
} from "../../../agent/steering/livePermissionMode";

/** What a Codex built-in approval is for, in a trace row's words. */
function codexBuiltInApprovalToolLabel(method: string): string {
  if (/commandExecution|execCommand/i.test(method)) return "command";
  if (/fileChange|applyPatch/i.test(method)) return "file change";
  if (/permissions/i.test(method)) return "permission request";
  return "Codex request";
}
import {
  codexRunningTurnRunsZoteroToolsUnasked,
  trackOpenCodexZoteroToolCard,
} from "../../../codexAppServer/livePermissionMode";
import {
  readNativeQuestions,
  buildNativeQuestionAction,
  nativeQuestionAnswers,
} from "../../../codexAppServer/nativeQuestions";
import {
  applyTaskPaperUpdate,
  setTaskReading,
  beginTaskRun,
  completeTaskRun,
  syncTaskAnswerCitations,
  markTaskAnswering,
  setTaskChecklist,
  taskTurnIndexFor,
} from "../taskProgress/store";
import { CODEX_PLAN_CHECKLIST_ITEM_ID } from "../taskProgress/codexPlan";
import { taskProgressEffect } from "../taskProgress/runFold";
import { paperLedgerUpdateFromMcpActivity } from "../../../agent/context/taskPaperLedgerRecorder";
import {
  buildCodexNativeApprovalPendingAction,
  buildCodexNativeApprovalResponseFromResolution,
  buildZoteroMcpToolApprovalPendingAction,
  isCodexNativeBuiltInApprovalRequest,
  readZoteroMcpToolApproval,
  resolveCodexNativeApprovalRequest,
  runCodexAppServerNativeTurn,
  zoteroMcpToolApprovalResponse,
  type CodexNativeApprovalRequest,
  type CodexNativeDiagnostics,
} from "../../../codexAppServer/nativeClient";
import { formatCodexZoteroMcpError } from "../../../codexAppServer/mcpErrors";
import {
  resolveCodexTurnModel,
  resolveCodexTurnServiceTier,
} from "../../../codexAppServer/modelCatalog";
import type {
  ModelTurnOutcome,
  ReasoningEvent,
  UsageStats,
} from "../../../utils/llmClient";
import { scheduleChatContentScroll } from "../chatScrollSnapshots";
import type { BlockStreamFlushReason } from "../blockStreamCoalescer";
import { requireCurrentPanelOwnership } from "../panelHostOwnership";
import type { Message } from "../types";
import {
  chatHistory,
  isConversationWriteGenerationCurrent,
  areConversationWritesFrozen,
} from "../state";
import { t } from "../../../utils/i18n";
import { usingSkillStatus } from "../footerStatus";
import { setStatus } from "../textUtils";
import { sanitizeText } from "../../../utils/textSanitization";
import { renderPendingActionCard } from "../agentTrace/render";
import {
  createCodexNativeActivityTraceController,
  isCodexNativeAgentMessageItem,
  type CodexNativeActivityTraceController,
} from "../codexNativeTrace/controller";
import {
  isCodexNativeItemType,
  mapCodexNativeItemToEvents,
} from "../../../codexAppServer/nativeActivityStages";
import { mergeQuoteCitations } from "../../../services/quotes/quoteCitations";
import { getAgentApi } from "../../../agent/index";
import { createAgentRunEventJournal } from "../../../agent/store/traceStore";
import type {
  AgentConfirmationResolution,
  AgentEvent,
  AgentPendingAction,
} from "../../../agent/types";
import { getPanelRequestUI } from "../panelRequestUI";
import { flushPendingChatRender } from "../progressiveChatRender";

function syncInlineActionCardAttr(body: Element): void {
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (!panelRoot) return;
  const hasCard = Boolean(body.querySelector(".llm-action-inline-card"));
  if (hasCard) {
    panelRoot.dataset.hasActionCard = "true";
  } else {
    delete panelRoot.dataset.hasActionCard;
  }
}

function findNativeMcpActionCard(
  chatBox: HTMLElement,
  requestId: string,
): HTMLElement | null {
  // The card's message may still be waiting to be drawn.
  flushPendingChatRender(chatBox);
  const cards = Array.from(
    chatBox.querySelectorAll(
      ".llm-agent-hitl-card[data-request-id], .llm-action-inline-card[data-request-id]",
    ),
  ) as HTMLElement[];
  return cards.find((card) => card.dataset.requestId === requestId) || null;
}

let codexNativeApprovalRequestCounter = 0;

function closeNativeMcpActionCard(body: Element, requestId?: string): void {
  const ui = getPanelRequestUI(body);
  const chatBox = ui.chatBox;
  if (!chatBox) return;
  let card: Element | null = null;
  if (requestId) {
    card =
      findNativeMcpActionCard(chatBox, requestId) ||
      (
        Array.from(
          chatBox.querySelectorAll(".llm-action-inline-card"),
        ) as HTMLElement[]
      ).find((entry) => entry.dataset.requestId === requestId) ||
      null;
  } else {
    card = chatBox.querySelector(".llm-action-inline-card");
  }
  card?.remove();
  syncInlineActionCardAttr(body);
}

function showNativeMcpActionCard(
  body: Element,
  requestId: string,
  action: AgentPendingAction,
  signal?: AbortSignal,
  traceOwnsCard = false,
  quoteCitations?: Message["quoteCitations"],
): Promise<AgentConfirmationResolution> {
  return new Promise((resolve) => {
    const cancel = () => {
      getAgentApi().resolveConfirmation(requestId, false);
    };
    if (signal?.aborted) {
      resolve({ approved: false });
      return;
    }
    appLogger.debug("Codex app-server native confirmation requested", {
      requestId,
      toolName: action.toolName,
      mode: action.mode || "approval",
      title: action.title,
    });
    const ui = getPanelRequestUI(body);
    const ownerDoc = body.ownerDocument;
    if (!ownerDoc || !ui.chatBox) {
      appLogger.warn("Codex app-server native confirmation unavailable", {
        requestId,
        reason: "missing_panel_review_card_ui",
      });
      throw new Error(
        "Zotero review card UI is unavailable for native confirmation.",
      );
    }

    try {
      getAgentApi().registerPendingConfirmation(requestId, (resolution) => {
        appLogger.debug("Codex app-server native confirmation resolved", {
          requestId,
          approved: resolution.approved,
          actionId: resolution.actionId,
        });
        signal?.removeEventListener("abort", cancel);
        closeNativeMcpActionCard(body, requestId);
        resolve(resolution);
      });
    } catch (error) {
      appLogger.warn("Codex app-server native confirmation unavailable", {
        requestId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw new Error(
        `Zotero review card UI could not register native confirmation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    // The queued assistant trace owns persistent review cards. Register the
    // response now, but do not race that render with a second inline card.
    if (traceOwnsCard) return;
    const renderedCard = findNativeMcpActionCard(ui.chatBox, requestId);
    if (renderedCard) {
      scheduleChatContentScroll(ui.chatBox);
      syncInlineActionCardAttr(body);
      appLogger.debug("Codex app-server native confirmation rendered", {
        requestId,
        toolName: action.toolName,
        mode: action.mode || "approval",
        source: "trace",
      });
      return;
    }
    ui.chatBox.querySelector(".llm-action-inline-card")?.remove();
    const wrapper = ownerDoc.createElement("div");
    wrapper.className = "llm-action-inline-card llm-action-inline-card-review";
    wrapper.dataset.requestId = requestId;
    wrapper.appendChild(
      renderPendingActionCard(ownerDoc, { requestId, action, quoteCitations }),
    );
    ui.chatBox.appendChild(wrapper);
    scheduleChatContentScroll(ui.chatBox);
    syncInlineActionCardAttr(body);
    appLogger.debug("Codex app-server native confirmation rendered", {
      requestId,
      toolName: action.toolName,
      mode: action.mode || "approval",
      source: "inline",
    });
  });
}

type CodexNativeApprovalTrace = {
  noteMcpConfirmationRequired?: (
    requestId: string,
    action: AgentPendingAction,
  ) => void;
  noteMcpConfirmationResolved?: (
    requestId: string,
    resolution: AgentConfirmationResolution,
  ) => void;
};

export async function resolveCodexNativeHostInteractionWithTrace(params: {
  body: Element;
  action: AgentPendingAction;
  quoteCitations?: Message["quoteCitations"];
  trace?: CodexNativeApprovalTrace | null;
  showActionCard?: typeof showNativeMcpActionCard;
  nextRequestId?: () => string;
  isCurrent?: () => boolean;
}): Promise<AgentConfirmationResolution> {
  if (params.isCurrent && !params.isCurrent()) return { approved: false };
  const requestId =
    params.nextRequestId?.() ||
    `host-review-${Date.now()}-${++codexNativeApprovalRequestCounter}`;
  params.trace?.noteMcpConfirmationRequired?.(requestId, params.action);
  let resolution: AgentConfirmationResolution;
  try {
    resolution = await (params.showActionCard || showNativeMcpActionCard)(
      params.body,
      requestId,
      params.action,
      undefined,
      Boolean(params.trace?.noteMcpConfirmationRequired),
      params.quoteCitations,
    );
  } catch (error) {
    params.trace?.noteMcpConfirmationResolved?.(requestId, {
      approved: false,
    });
    throw error;
  }
  if (params.isCurrent && !params.isCurrent()) {
    resolution = { approved: false };
  }
  params.trace?.noteMcpConfirmationResolved?.(requestId, resolution);
  return resolution;
}

export async function resolveCodexNativeApprovalWithOptionalReviewCard(params: {
  body: Element;
  request: CodexNativeApprovalRequest;
  quoteCitations?: Message["quoteCitations"];
  trace?: CodexNativeApprovalTrace | null;
  setStatusSafely: (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => void;
  showActionCard?: typeof showNativeMcpActionCard;
  nextRequestId?: () => string;
  isCurrent?: () => boolean;
  /** The turn's conversation: its built-in approval cards are withdrawable. */
  conversationKey?: number;
}): Promise<unknown> {
  const questions = readNativeQuestions(params.request);
  const defaultDecision = resolveCodexNativeApprovalRequest(params.request);
  if (
    params.request.signal?.aborted ||
    (params.isCurrent && !params.isCurrent())
  ) {
    return questions ? { answers: {} } : defaultDecision.response;
  }
  if (defaultDecision.approved) {
    params.setStatusSafely("Codex approved Zotero MCP access", "sending");
    return defaultDecision.response;
  }
  if (questions) {
    const requestId = `codex-question-${Date.now()}-${++codexNativeApprovalRequestCounter}`;
    const action = buildNativeQuestionAction(questions);
    params.setStatusSafely("Codex is waiting for your input", "sending");
    params.trace?.noteMcpConfirmationRequired?.(requestId, action);
    let resolution: AgentConfirmationResolution;
    try {
      resolution = await (params.showActionCard || showNativeMcpActionCard)(
        params.body,
        requestId,
        action,
        params.request.signal,
        Boolean(params.trace?.noteMcpConfirmationRequired),
      );
    } catch (error) {
      params.trace?.noteMcpConfirmationResolved?.(requestId, {
        approved: false,
      });
      throw error;
    }
    if (
      params.request.signal?.aborted ||
      (params.isCurrent && !params.isCurrent())
    )
      resolution = { approved: false };
    params.trace?.noteMcpConfirmationResolved?.(requestId, resolution);
    return nativeQuestionAnswers(questions, resolution);
  }
  // A Zotero write under a chip that asks: the user answers on a card, and
  // Codex gets its own accept or decline.
  const zoteroApproval = readZoteroMcpToolApproval(params.request);
  if (zoteroApproval) {
    // The mode was changed mid-turn to one that runs Zotero tools unasked:
    // Codex still asks (the thread keeps its rule), so the plugin answers.
    if (
      params.conversationKey !== undefined &&
      codexRunningTurnRunsZoteroToolsUnasked(params.conversationKey)
    ) {
      return zoteroMcpToolApprovalResponse({ approved: true });
    }
    const requestId =
      params.nextRequestId?.() ||
      `codex-zotero-approval-${Date.now()}-${++codexNativeApprovalRequestCounter}`;
    const action = buildZoteroMcpToolApprovalPendingAction(zoteroApproval);
    // While the card is open, a mode change may allow it.
    const untrackOpenCard =
      params.conversationKey === undefined
        ? () => undefined
        : trackOpenCodexZoteroToolCard(params.conversationKey, (resolution) =>
            getAgentApi().resolveConfirmation(
              requestId,
              withPermissionModeToolLabel(
                resolution,
                zoteroApproval.toolName || "Zotero tool",
              ),
            ),
          );
    try {
      params.setStatusSafely(t("Approval needed"), "attention");
      params.trace?.noteMcpConfirmationRequired?.(requestId, action);
      let resolution: AgentConfirmationResolution;
      try {
        resolution = await (params.showActionCard || showNativeMcpActionCard)(
          params.body,
          requestId,
          action,
          params.request.signal,
          Boolean(params.trace?.noteMcpConfirmationRequired),
          params.quoteCitations,
        );
      } finally {
        untrackOpenCard();
      }
      if (
        params.request.signal?.aborted ||
        (params.isCurrent && !params.isCurrent())
      ) {
        return zoteroMcpToolApprovalResponse({ approved: false });
      }
      params.setStatusSafely(
        resolution.approved ? "Approval sent" : "Action denied",
        "sending",
      );
      params.trace?.noteMcpConfirmationResolved?.(requestId, resolution);
      return zoteroMcpToolApprovalResponse(resolution);
    } catch (error) {
      params.trace?.noteMcpConfirmationResolved?.(requestId, {
        approved: false,
      });
      appLogger.warn(
        "Codex app-server native: Zotero write approval UI unavailable; declining",
        { reason: error instanceof Error ? error.message : String(error) },
      );
      params.setStatusSafely(
        "Codex declined a Zotero change because the approval UI was unavailable",
        "error",
      );
      return zoteroMcpToolApprovalResponse({ approved: false });
    }
  }
  if (defaultDecision.reason === "unsupported_mcp_elicitation") {
    params.setStatusSafely(
      "Codex declined unsupported MCP elicitation",
      "sending",
    );
    return defaultDecision.response;
  }
  if (!isCodexNativeBuiltInApprovalRequest(params.request)) {
    params.setStatusSafely(
      "Codex denied a built-in or untrusted approval request",
      "error",
    );
    return defaultDecision.response;
  }

  const requestId =
    params.nextRequestId?.() ||
    `codex-native-approval-${Date.now()}-${++codexNativeApprovalRequestCounter}`;
  const action = buildCodexNativeApprovalPendingAction(params.request);
  const showActionCard = params.showActionCard || showNativeMcpActionCard;
  // Codex's own permission prompt: a mode change may withdraw it, which
  // answers it as declined (livePermissionMode.ts).
  const untrackWithdrawable =
    params.conversationKey === undefined
      ? () => undefined
      : trackWithdrawableApproval(params.conversationKey, (resolution) =>
          getAgentApi().resolveConfirmation(
            requestId,
            withPermissionModeToolLabel(
              resolution,
              codexBuiltInApprovalToolLabel(params.request.method),
            ),
          ),
        );
  try {
    params.setStatusSafely(t("Approval needed"), "attention");
    params.trace?.noteMcpConfirmationRequired?.(requestId, action);
    let resolution: AgentConfirmationResolution;
    try {
      resolution = await showActionCard(
        params.body,
        requestId,
        action,
        params.request.signal,
        Boolean(params.trace?.noteMcpConfirmationRequired),
      );
    } finally {
      untrackWithdrawable();
    }
    // A withdrawn request is answered with a decline; the note telling the
    // agent to retry follows it.
    const withdrawal = readPermissionModeWithdrawal(resolution);
    if (withdrawal && params.conversationKey !== undefined)
      reportWithdrawnRequestAnswered(
        params.conversationKey,
        withdrawal.modeLabel,
      );
    if (params.isCurrent && !params.isCurrent()) {
      return defaultDecision.response;
    }
    params.setStatusSafely(
      resolution.approved ? "Approval sent" : "Action denied",
      "sending",
    );
    params.trace?.noteMcpConfirmationResolved?.(requestId, resolution);
    return buildCodexNativeApprovalResponseFromResolution(
      params.request,
      resolution,
    );
  } catch (error) {
    if (typeof ztoolkit !== "undefined") {
      appLogger.warn(
        "Codex app-server native approval UI unavailable; denying request",
        {
          method: params.request.method,
          reason: error instanceof Error ? error.message : String(error),
        },
      );
    }
    params.setStatusSafely(
      "Codex denied a built-in approval request because the approval UI was unavailable",
      "error",
    );
    return defaultDecision.response;
  }
}

function formatCodexNativeDiagnostics(
  diagnostics: CodexNativeDiagnostics,
): string {
  const threadId = sanitizeText(diagnostics.threadId || "");
  const threadShort = threadId ? threadId.slice(0, 10) : "unknown";
  const source = sanitizeText(diagnostics.threadSource || "appServer");
  const libraryName = sanitizeText(diagnostics.libraryName || "");
  const libraryLabel = libraryName
    ? `${diagnostics.libraryID} ${libraryName}`
    : `${diagnostics.libraryID}`;
  const mcpLabel = diagnostics.mcpServerName
    ? `${sanitizeText(diagnostics.mcpServerName)} ${
        diagnostics.mcpReady ? "ready" : "not ready"
      }`
    : "MCP disabled";
  const historyLabel =
    diagnostics.historyVerified === undefined
      ? ""
      : `, history ${diagnostics.historyVerified ? "verified" : "unverified"}`;
  return `Codex app-server ${threadShort} (${source}), library ${libraryLabel}, ${mcpLabel}${historyLabel}`;
}

/**
 * What the status line says while a native item runs.
 *
 * The item's protocol name ("commandExecution") means nothing to the reader,
 * so the line names the kind of work instead; an item the trace already
 * names some other way (a message, an MCP call) leaves the line alone.
 */
function describeCodexNativeItemStatus(
  event: Parameters<CodexNativeActivityTraceController["appendItemStatus"]>[0],
): string | null {
  if (isCodexNativeAgentMessageItem(event)) return null;
  if (isCodexNativeItemType(event, ["reasoning"])) return "Thinking…";
  switch (mapCodexNativeItemToEvents(event, "started")?.activity?.toolName) {
    case "command":
      return "Running a command…";
    case "file_changes":
      return "Editing files…";
    case "codex_web_search":
      return "Searching the web…";
    case "image_generation":
      return "Generating an image…";
    case "image_view":
      return "Viewing an image…";
    default:
      return null;
  }
}

type CodexNativeTurnCallbacks = Pick<
  Parameters<typeof runCodexAppServerNativeTurn>[0],
  | "eventJournal"
  | "onSkillActivated"
  | "onDelta"
  | "onAgentMessageDelta"
  | "onReasoning"
  | "onUsage"
  | "onItemStarted"
  | "onItemCompleted"
  | "onPlanUpdated"
  | "onMcpToolActivity"
  | "onPreloadedQuoteCitations"
  | "onHostEvent"
  | "onMcpSetupWarning"
  | "onDiagnostics"
  | "onApprovalRequest"
  | "onHostInteraction"
>;

/**
 * The Codex app-server native-turn callback set, previously duplicated
 * verbatim between the send and retry pipelines.
 */
function buildCodexNativeTurnCallbacks(ctx: {
  body: Element;
  item: Zotero.Item;
  assistantMessage: Message;
  codexActivityTrace: ReturnType<
    typeof createCodexNativeActivityTraceController
  > | null;
  flushResponseStream: (reason: BlockStreamFlushReason) => void;
  setStatusSafely: (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => void;
  handleDelta: (delta: string) => void;
  handleReasoning: (reasoning: ReasoningEvent) => void;
  handleUsage: (usage: UsageStats) => void;
  conversationKey: number;
  conversationGeneration: number;
  skillRoutingReceipt?: import("../../../agent/types").AgentRuntimeRequest["skillRoutingReceipt"];
}): CodexNativeTurnCallbacks {
  const {
    body,
    assistantMessage,
    codexActivityTrace,
    flushResponseStream,
    setStatusSafely,
    handleDelta,
    handleReasoning,
    handleUsage,
  } = ctx;
  const isLive = () =>
    !areConversationWritesFrozen(ctx.conversationKey) &&
    isConversationWriteGenerationCurrent(
      ctx.conversationKey,
      ctx.conversationGeneration,
    );
  // The Task progress row follows this turn: working now, answering at the
  // first streamed text, and each MCP read's paper ledger delta as it lands.
  {
    const history = chatHistory.get(ctx.conversationKey) || [];
    const position = history.indexOf(assistantMessage);
    const asked = position >= 0 ? history.slice(0, position) : history;
    const question = asked
      .filter((message) => message.role === "user" && !message.compactMarker)
      .pop();
    beginTaskRun(ctx.conversationKey, {
      runId: assistantMessage.agentRunId,
      turnIndex: taskTurnIndexFor(asked),
      text: question?.text,
    });
  }
  const noteAnswering = () =>
    markTaskAnswering(ctx.conversationKey, assistantMessage.agentRunId);
  // What a run event does to Task progress, read by the one fold the agent
  // engine and the rebuild of a stored conversation share, applied as the
  // event arrives.
  const applyTaskProgress = (event: AgentEvent): void => {
    const effect = taskProgressEffect(event);
    if (!effect) return;
    const runId = assistantMessage.agentRunId;
    switch (effect.kind) {
      case "paper_delta":
        applyTaskPaperUpdate(ctx.conversationKey, effect.delta, runId);
        return;
      case "reading":
        setTaskReading(
          ctx.conversationKey,
          runId,
          effect.callId,
          effect.itemIds,
        );
        return;
      case "codex_checklist":
        if (runId) {
          setTaskChecklist(ctx.conversationKey, {
            source: "codex",
            runId,
            steps: effect.steps,
          });
        }
        return;
      default:
        // Only reads and Codex's plan arrive here: the answer is marked at
        // its first text, and the panel's flow completes the run.
        return;
    }
  };
  return {
    eventJournal: createAgentRunEventJournal({
      conversationKey: ctx.conversationKey,
      conversationGeneration: ctx.conversationGeneration,
      model: assistantMessage.modelName,
    }),
    onSkillActivated: (skillId) => {
      if (!isLive()) return;
      flushResponseStream("event");
      codexActivityTrace?.noteSkillActivated(skillId);
      setStatusSafely(usingSkillStatus(skillId), "sending");
    },
    onDelta: (delta) => {
      if (!isLive()) return;
      noteAnswering();
      handleDelta(delta);
    },
    onAgentMessageDelta: (event) => {
      if (!isLive()) return;
      noteAnswering();
      if (!codexActivityTrace?.appendAgentMessageDelta(event)) {
        handleDelta(event.delta);
      }
    },
    onReasoning: (reasoning) => {
      if (!isLive()) return;
      codexActivityTrace?.appendReasoning(reasoning);
      handleReasoning(reasoning);
      if (reasoning.summary || reasoning.details)
        setStatusSafely("Thinking…", "sending");
    },
    onUsage: (usage) => {
      if (isLive()) handleUsage(usage);
    },
    onItemStarted: (event) => {
      if (!isLive()) return;
      flushResponseStream("event");
      codexActivityTrace?.appendItemStatus(event, "started");
      const status = describeCodexNativeItemStatus(event);
      if (status) setStatusSafely(status, "sending");
    },
    onItemCompleted: (event) => {
      if (!isLive()) return;
      flushResponseStream("event");
      codexActivityTrace?.noteAgentMessageCompleted(event);
      codexActivityTrace?.appendItemStatus(event, "completed");
    },
    onPlanUpdated: (event) => {
      if (!isLive()) return;
      // Codex's plan is the run's steps in Task progress; the trace keeps it
      // as a persisted event and renders no row for it.
      codexActivityTrace?.appendNativePlanProgress(event.steps);
      applyTaskProgress({
        type: "codex_progress",
        itemId: CODEX_PLAN_CHECKLIST_ITEM_ID,
        // Only the steps are read; the text form is for older stored runs.
        text: "",
        steps: event.steps,
      });
    },
    onHostEvent: (event) => {
      if (!isLive()) return;
      flushResponseStream("event");
      codexActivityTrace?.appendHostEvent(event);
      // A paper a running Zotero call finished (paper_digest), for Task
      // progress while the call runs.
      if (event.type === "paper_ledger_update") applyTaskProgress(event);
    },
    onPreloadedQuoteCitations: (quoteCitations) => {
      if (!isLive() || !quoteCitations.length) return;
      assistantMessage.quoteCitations = mergeQuoteCitations(
        assistantMessage.quoteCitations,
        quoteCitations,
      );
    },
    onMcpToolActivity: (event) => {
      if (!isLive()) return;
      flushResponseStream("event");
      codexActivityTrace?.noteMcpToolActivity(event);
      const ledgerUpdate = paperLedgerUpdateFromMcpActivity(event);
      if (ledgerUpdate) applyTaskProgress(ledgerUpdate);
      // The papers a running call is on, for Task progress's paper map.
      if (event.phase === "progress")
        applyTaskProgress({
          type: "tool_progress",
          callId: event.requestId,
          ...event.progress,
        });
      assistantMessage.quoteCitations = mergeQuoteCitations(
        assistantMessage.quoteCitations,
        event.quoteCitations,
      );
      const label =
        sanitizeText(event.toolLabel || "").trim() ||
        sanitizeText(event.toolName || "")
          .replace(/_/g, " ")
          .trim();
      if (label) {
        setStatusSafely(
          event.phase === "completed" ? `Used ${label}` : `Using ${label}…`,
          "sending",
        );
      }
    },
    onMcpSetupWarning: (message) => {
      if (!isLive()) return;
      flushResponseStream("event");
      setStatusSafely(
        formatCodexZoteroMcpError(
          message,
          "Native conversation MCP setup warning",
        ),
        "error",
      );
    },
    onDiagnostics: (diagnostics) => {
      if (!isLive()) return;
      flushResponseStream("event");
      // For bug reports only; the footer keeps its progress text.
      appLogger.debug(formatCodexNativeDiagnostics(diagnostics));
    },
    onHostInteraction: async (action) => {
      return resolveCodexNativeHostInteractionWithTrace({
        body,
        action,
        quoteCitations: assistantMessage.quoteCitations,
        trace: codexActivityTrace,
        isCurrent: isLive,
      });
    },
    onApprovalRequest: async (request) => {
      if (!isLive())
        return { approved: false, reason: "conversation_not_live" };
      flushResponseStream("event");
      return resolveCodexNativeApprovalWithOptionalReviewCard({
        body,
        request,
        quoteCitations: assistantMessage.quoteCitations,
        trace: codexActivityTrace,
        setStatusSafely,
        isCurrent: () =>
          requireCurrentPanelOwnership(body, ctx.item, "agent-confirmation"),
        conversationKey: ctx.conversationKey,
      });
    },
  };
}

export const buildCodexNativeTurnCallbacksForTests =
  buildCodexNativeTurnCallbacks;

/**
 * One native Codex turn from the panel, shared by the send and retry flows.
 *
 * `turn` is what each flow sends Codex; `panel` is how the turn reaches the
 * panel while it runs. The assistant message takes the run and document the
 * turn reports, and the answer is the turn's text.
 */
export async function runCodexNativePanelTurn(
  turn: Omit<
    Parameters<typeof runCodexAppServerNativeTurn>[0],
    keyof CodexNativeTurnCallbacks | "serviceTierForTurn"
  > & {
    /** The surface's speed choice; the turn sends what it resolves to. */
    serviceTier?: string;
  },
  panel: Parameters<typeof buildCodexNativeTurnCallbacks>[0],
  runNativeTurn: typeof runCodexAppServerNativeTurn = runCodexAppServerNativeTurn,
): Promise<ModelTurnOutcome> {
  // Codex decides which models exist: a turn with no model, or with a
  // retired plugin default, runs Codex's default, named on the answer.
  const model = await resolveCodexTurnModel({
    model: turn.model,
    codexPath: turn.codexPath,
  });
  if (model && model !== turn.model) {
    panel.assistantMessage.modelName = model;
  }
  const { serviceTier, ...nativeTurn } = turn;
  const serviceTierForTurn = await resolveCodexTurnServiceTier({
    choice: serviceTier ?? "",
    model,
    codexPath: turn.codexPath,
  });
  const result = await runNativeTurn({
    ...nativeTurn,
    model,
    ...(serviceTierForTurn ? { serviceTierForTurn } : {}),
    ...buildCodexNativeTurnCallbacks(panel),
  });
  panel.assistantMessage.agentRunId = result.agentRunId;
  if (result.documentId) {
    panel.assistantMessage.documentId = result.documentId;
  }
  return {
    text: result.text,
    completion: { status: "complete" as const },
  };
}

/**
 * The turn's answer is final: close its trace and show ✓ on its Task
 * progress run, with the papers the answer cites.
 *
 * Task progress follows the run the trace names. Until the trace persists,
 * the message holds the native turn's journal run instead, which Task
 * progress never saw.
 */
export function finishCodexNativePanelTurn(params: {
  conversationKey: number;
  assistantMessage: Message;
  codexActivityTrace: CodexNativeActivityTraceController | null;
}): void {
  const trace = params.codexActivityTrace;
  if (!trace) return;
  trace.finish(params.assistantMessage.text);
  completeTaskRun(params.conversationKey, {
    runId: trace.runId,
    quoteCitations: params.assistantMessage.quoteCitations,
  });
  syncTaskAnswerCitations(
    params.conversationKey,
    { runId: trace.runId },
    params.assistantMessage,
  );
}
