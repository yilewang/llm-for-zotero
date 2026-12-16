import { appLogger } from "../../core/logging";
import {
  getCachedMemoryPromptText,
  memoryForConversation,
  reconcileMemoryFiles,
} from "../../utils/memoryFiles";
import { mountMemoryChangeNote } from "./memoryChangeNote";
import { noteHtmlToModelText } from "../../services/notes/noteRendering";
import { runCodexNativePanelTurn } from "./codexNative/turnCallbacks";
import { getPanelRequestUI, type PanelRequestUI } from "./panelRequestUI";
import { isLiveDocument, isLivePanelBody } from "./panelLiveness";
import { createCoalescedFrameScheduler } from "./setupHandlers/controllers/uiSchedulingController";
import { syncTaskProgressPanel } from "./taskProgress/panel";
import {
  syncTaskAnswerCitations,
  taskTurnIndexFor,
} from "./taskProgress/store";
import { createProviderRequestScope } from "../../utils/providerTransport";
import {
  attachResponseSelectionCopy,
  buildRenderedMarkdownClipboardPayload,
} from "./responseClipboard";
import { HTML_NS } from "../../utils/domHelpers";
import { wireStartPageTipActions } from "./startPageTipActions";
import { mountSyncJoinNotice } from "./syncJoinNotice";
import {
  forgetChatDeletedElsewhere,
  mountDeletedElsewhereNote,
} from "./syncDeletedElsewhereNote";
import { appendSelectedTextSections } from "./selectedTextPreviewSections";
import {
  t,
  getWebChatWelcomeHtml,
  getStandaloneLibraryChatStartPageHtml,
  getPaperChatStartPageHtml,
} from "../../utils/i18n";
import {
  appendMessage as appendStoredMessage,
  updateLatestUserMessage as updateStoredLatestUserMessage,
  updateLatestAssistantMessage as updateStoredLatestAssistantMessage,
  updateAssistantMessageQuoteLocations as updateStoredAssistantMessageQuoteLocations,
  StoredChatMessage,
  type UpdateLatestAssistantMessageOptions,
  type UpdateLatestUserMessageOptions,
} from "../../utils/chatStore";
import {
  conversationRepository,
  RECENT_MESSAGE_WINDOW,
} from "../../core/conversations/repository";
import { pendingDeletionStore } from "../../core/conversations/pendingDeletionStore";
import { storedMessageCursorOf } from "../../shared/conversationMessageSql";
import {
  getEarlierMessagesState,
  noteWindowLoaded,
  setEarlierMessagesLoading,
} from "./earlierMessages";
import { isConversationKeyRetiredInMemory } from "../../shared/conversationKeyLedger";
import { filterMessagesInPendingTurns } from "./turnMessageUtils";
import { deleteTrailingTurnPairs } from "./editTruncation";
import {
  appendCodexMessage,
  clearCodexConversationSessionMetadata,
  updateCodexAssistantMessageQuoteLocations,
  updateLatestCodexAssistantMessage,
  updateLatestCodexUserMessage,
} from "../../codexAppServer/store";
import { updateClaudeAssistantMessageQuoteLocations } from "../../claudeCode/store";
import { detachRuntimeSessionForResend } from "./runtimeSessionReset";
import { antigravityConversationStore } from "../../antigravity/store";
import {
  appendAntigravityConversationMessageWithinWriteLock,
  updateLatestAntigravityConversationAssistantMessageWithinWriteLock,
  updateLatestAntigravityConversationUserMessageWithinWriteLock,
} from "../../antigravity/conversationWrites";
import {
  enqueueConversationCleanupJob,
  performConversationCleanupJobAttempt,
} from "../../core/conversations/conversationCleanupJobs";
import {
  getClaudeAutoCompactThresholdPercent,
  isClaudeAutoCompactEnabled,
} from "../../claudeCode/prefs";
import {
  appendClaudeConversationMessageWithinWriteLock,
  buildClaudeScope,
  captureClaudeSessionInfo,
  getClaudeBridgeRuntime,
  invalidateClaudeConversationSessionWithinWriteLock,
  updateLatestClaudeConversationAssistantMessageWithinWriteLock,
  updateLatestClaudeConversationUserMessageWithinWriteLock,
} from "../../claudeCode/runtime";
import { getAntigravityRuntime } from "../../antigravity/runtime";
import { getRememberedAntigravityModelCatalog } from "../../antigravity/modelCatalog";
import { getCodexProfileSignature } from "../../codexAppServer/constants";
import { clearCodexNativeReadLedgerForConversation } from "../../codexAppServer/nativeContextLedger";
import { resolveConversationStorageSystem } from "../../shared/conversationStorageRouting";
import {
  assertNeverConversationSystem,
  isRuntimeConversationSystem,
  isRuntimeProviderLabel,
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
  sendsLocalPdfFiles,
} from "../../core/conversations/conversationSystems";
import { normalizeForcedSkillIds } from "../../shared/skillIds";
import {
  isCodexAppServerModeEnabled,
  isCodexZoteroMcpToolsEnabled,
} from "../../codexAppServer/prefs";
import { getEffectiveCodexAppServerBinaryPath } from "../../codexAppServer/binaryPath";
import { buildCodexAppServerReasoningConfig } from "../../codexAppServer/reasoning";
import {
  compactCodexAppServerConversation,
  NO_CODEX_APP_SERVER_THREAD_TO_COMPACT_MESSAGE,
  type CodexNativeConversationScope,
} from "../../codexAppServer/nativeClient";
import type { CodexNativeSkillContext } from "../../codexAppServer/nativeSkills";
import {
  toAgentRuntimeRequestParams,
  toCodexNativeSkillContext,
  type BuildAgentRuntimeRequestParams,
  type EffectiveRequestConfig,
  type TurnRequestContext,
} from "./requestContext";
import {
  bindClaudeBridgeConversationSystem,
  preflightClaudeBridgeLocalPdfCapability,
} from "../../agent/externalBackendBridge";
import { validateLocalPdfDocumentBatch } from "../../agent/context/localDocumentBatch";
import { resolveAgentPromptBudgetLimits } from "../../agent/context/promptBudget";
import { runAutoCompactCommand } from "./autoCompactCommand";
import {
  type ChatParams,
  ChatFileAttachment,
  ChatMessage,
  prepareChatRequest,
  preflightRequestModelCapabilities,
  type PreparedChatRequest,
  ReasoningConfig as LLMReasoningConfig,
  ReasoningEvent,
  ReasoningLevel as LLMReasoningLevel,
  UsageStats,
  type ModelTurnOutcome,
} from "../../utils/llmClient";
import {
  appendContinuationText,
  callDirectChatTurnWithRecovery,
} from "./directChatCompletion";
import {
  getModelCapabilities,
  type ModelProfileOverride,
  getModelReasoningChoices,
  resolveModelReasoningSelection,
  inferProviderFromModelName,
} from "../../modelCapabilities";
import {
  applyModelInputTokenCap,
  resolveModelInputTokenLimit,
  type ModelInputTokenLimitSource,
} from "../../utils/modelInputCap";
import {
  documentContextPlacementFor,
  type DocumentContextPlacement,
} from "../../utils/documentContextMessages";
import { subscribeModelProviderGroups } from "../../utils/modelProviders";
import { createModelProviderGroupsPanelSync } from "./modelProviderPanelSync";
import { formatDisplayModelName } from "../../utils/modelDisplayLabel";
import type { ProviderProtocol } from "../../utils/providerProtocol";
import { inferLegacyProviderProtocol } from "../../utils/providerProtocol";
import { isLocalModelApiBase } from "../../utils/providerPresets";
import {
  MAX_SELECTED_IMAGES,
  formatFigureCountLabel,
  formatPaperCountLabel,
} from "./constants";
import {
  initializeChatScrollViewport,
  captureChatScrollForRender,
  restoreChatScrollAfterRender,
  disposeChatScrollViewport,
  scheduleChatScrollReconciliation,
  writeChatScrollTop,
  persistChatScrollSnapshotForConversationKey,
  setFollowBottomChatScrollSnapshot,
  setChatBoxConversation,
  withScrollGuard,
} from "./chatScrollSnapshots";
import {
  collectExpandedQuoteCardKeys,
  restoreExpandedQuoteCards,
} from "./assistantCitationLinks";
import {
  syncConversationTurnNavigator,
  updateStreamingTurnNavigator,
} from "./conversationTurnNavigator";
import { resizeTextareaToContent } from "./textareaSizing";
import {
  PROGRESSIVE_CHAT_RENDER_FILL_STEP,
  PROGRESSIVE_CHAT_RENDER_FRAME_BUDGET_MS,
  cancelPendingChatRender,
  clearPendingChatRender,
  getPendingChatRender,
  planProgressiveChatRenderRange,
  resolveAnchorMessageIndex,
  setPendingChatRender,
  type PendingChatRender,
} from "./progressiveChatRender";
export { withScrollGuard } from "./chatScrollSnapshots";

import { type BlockStreamFlushReason } from "./blockStreamCoalescer";
import {
  createAssistantTurn,
  finalizeCancelledAssistantMessage,
} from "./assistantTurn";
import { toStoredAssistantRow } from "./storedAssistantRow";
import { toStoredUserRowPatch } from "./storedUserRow";
import { createPastChatAttachHandler } from "./pastChatAttachHandler";
import { setPastChatAttachHandler } from "../../services/pastConversations/attachSink";
import { getStreamInterruptionLabel } from "./streamInterruption";
import {
  restoreRetryUserSnapshot,
  takeRetryUserSnapshot,
} from "./retryUserSnapshot";
import type {
  ConversationSystem,
  GeneratedChatImage,
  QuoteCitation,
} from "../../shared/types";
import type { FullReadCoverageReceipt } from "../../shared/exhaustiveDocumentReader";
import type {
  LibraryChatCoverageReceipt,
  LibraryChatReadStrategyDiagnostics,
} from "../../shared/libraryChatReadStrategy";
import {
  getConversationForkLink,
  type ConversationForkLink,
} from "../../shared/conversationForkLinks";
import { normalizeGeneratedChatImages } from "../../shared/generatedImages";
import {
  isEmbeddableGeneratedImage,
  keepGeneratedImageFiles,
} from "../../services/images/generatedImageAssets";
import { copyTextToClipboard } from "./clipboard";
import {
  capturePanelOperationLease,
  evaluatePanelOwnership,
  isPanelOperationLeaseCurrent,
  type PanelOperationLease,
  renderPanelOwnershipBlocked,
  requireCurrentPanelOwnership,
  resolveSelectionSurfaceForBody,
} from "./panelHostOwnership";
import {
  isSideSurface,
  type SelectionSurface,
  type TornSurface,
} from "./conversationSelection";
import {
  getReaderSelectionForSurface,
  getReaderLevelForSurface,
  getSelectedModelEntryForSurface,
  surfaceChoices,
} from "./surfaceChoices";
import { readerRuntimeKeyForSystem } from "../../shared/readerSelection";
import {
  renderAssistantGeneratedImagesInto,
  openGeneratedImageFileUrl,
} from "./generatedImageRender";
export { copyTextToClipboard } from "./clipboard";
export { copyGeneratedImageToClipboard } from "./generatedImageRender";
import { ensureMineruCacheDirForAttachment } from "../../services/mineru/sync";
import type {
  Message,
  ChatRuntimeMode,
  ReasoningProviderKind,
  ReasoningOption,
  AdvancedModelParams,
  ChatAttachment,
  CollectionContextRef,
  NoteContextRef,
  TagContextRef,
  AttachedConversationRef,
  SelectedTextContext,
  ResolvedSelectedTextAnchor,
  SelectedTextSource,
  PaperContextRef,
  ContextAssemblyStrategy,
  ResolvedContextSource,
} from "./types";
import { resolveTargetedAssistantRerenders } from "./targetedRerender";
import {
  getChatPanelExtensions,
  isChatPanelReadOnly,
  isChatPanelTurnRewriteDisabled,
  type ChatPanelAssistantAction,
  type ChatPanelAssistantActionInfo,
} from "./chatPanelExtensions";
import { withConversationWriteLock } from "../../shared/conversationWriteFence";
import {
  createTurnUsageRecorder,
  type TurnUsageRecorder,
} from "../../utils/usageTurnRecorder";
import {
  chatHistory,
  conversationForkLinks,
  loadedConversationKeys,
  readOnlyBorrowedConversationKeys,
  loadingConversationTasks,
  webChatIsolatedConversationKeys,
  webChatSessionConversationKeys,
  selectedReasoningCache,
  selectedReasoningProviderCache,
  reasoningCacheKey,
  activeContextPanels,
  unregisterContextPanel,
  activeContextPanelStateSync,
  draftInputCache,
  getCancelledRequestId,
  getPendingRequestId,
  getAbortController,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
  areConversationWritesFrozen,
  finishRequest,
  isRequestActive,
  isRequestOwner,
  isRequestPending,
  nextRequestId,
  setPendingRequestId,
  transferRequest,
  tryBeginRequest,
  setResponseMenuTarget,
  getResponseActionRunner,
  getForkSourceNavigationRunner,
  setPromptMenuTarget,
  type ResponseActionKind,
  type ResponseActionTarget,
} from "./state";
import {
  endInlineEdit,
  endInlineEditSuperseded,
  getInlineEditBorrowedInputSection,
  getInlineEditCleanup,
  getInlineEditSavedDraft,
  getInlineEditTarget,
  getLatestUserTurnTimestamp,
  hasNewerUserTurnThanInlineEdit,
  isInlineEditSuperseded,
  mergeSupersededEditIntoDraft,
  setInlineEditBorrowedInputSection,
  setInlineEditCleanup,
  setInlineEditSavedDraft,
  setInlineEditTarget,
} from "./inlineEditState";
import { agentRunTraceCache, agentRunTraceLoadingTasks } from "./agentState";
import {
  matchesDrawnInput,
  snapshotDrawnInput,
  type DrawnInputSnapshot,
} from "./drawnMessageInputs";
import {
  formatTime,
  setStatus,
  setTokenUsage,
  getSelectedTextWithinBubble,
  getAttachmentTypeLabel,
  buildQuestionWithSelectedTextContexts,
  buildModelPromptWithFileContext,
  resolvePromptText,
} from "./textUtils";
import { sanitizeText } from "../../utils/textSanitization";
import { joinSelectedTextQuestions } from "../../services/context/selectedTextAnchorFormatting";
import {
  createContextIcon,
  createSelectedTextSourceIcon,
} from "./contextIcons";
import {
  buildCodexAppServerNativeAttachmentBlockMessage,
  getBlockedCodexAppServerNativeAttachments,
  shouldApplyCodexAppServerNativeAttachmentPolicy,
} from "./codexAppServerAttachmentPolicy";
import {
  normalizeSelectedTextNoteContexts,
  normalizeSelectedTextPaperContexts as normalizeSelectedTextPaperContextEntries,
  normalizeSelectedTextSources,
  synthesizeSelectedTextContexts,
  normalizePaperContextRefs,
  normalizeCollectionContextRefs,
  normalizeTagContextRefs,
  normalizeAttachedConversationRefs,
} from "../../services/context/normalizers";
import {
  collectConversationAttachedRefs,
  normalizeAttachedConversationScope,
  withoutAgentAttachedMarker,
} from "../../services/pastConversations/pastConversationText";
import {
  addAttachedPastChatsToSimpleChatHistory,
  pastChatHistoryCurrentMessage,
  renderCodexCurrentTurnPastChatText,
} from "./pastChatSimpleChatHistory";
import {
  formatAttachedConversationLabel,
  refreshAttachedConversationExistence,
} from "./pastConversationSource";
import { positionMenuAtPointer } from "./menuPositioning";
import { FULL_PDF_UNSUPPORTED_MESSAGE } from "./pdfSupportMessages";
import {
  getAvailableModelEntries,
  getLastReasoningExpanded,
  getStringPref,
  setLastReasoningExpanded,
} from "./prefHelpers";
import { resolveMultiContextPlan } from "./multiContextPlanner";
import {
  formatPaperCitationLabel,
  resolvePaperContextDisplayRef,
  resolvePaperContextRefFromAttachment,
  resolvePaperContextRefFromItem,
  type PaperContextDisplayCache,
} from "../../services/paperContent/paperAttribution";
import { composeContextStore } from "./contexts/composeContextStore";
import { resolveProviderCapabilities } from "../../providers";
import {
  getActiveContextAttachmentFromTabs,
  resolveContextSourceItem,
  setSelectedTextContextEntries,
  stripSelectedTextQuestionsForItem,
} from "./contextResolution";
import {
  resolveConversationBaseItem,
  resolveConversationSystemForItem,
  resolveDisplayConversationKind,
} from "./portalScope";
import { isGlobalPortalItem } from "../../services/context/portalItems";
import { shouldShowForkActionForAssistantTurn } from "./forkActionVisibility";
import { readNoteSnapshot } from "../../services/notes/noteSnapshot";
import { resolveNoteEditingScope } from "../../services/notes/scope";
import { getAttachedOpenNote } from "./noteEditing/openNoteContext";
import { messageFileHashes } from "../../services/attachmentStorage";
import { buildContextPlanSystemMessages } from "./requestSystemMessages";
import { getWorkflowTestFinalRequestInterceptor } from "./workflowTestHooks";
import { resolveSelectedTextAnchors } from "./selectedTextAnchors";
import { canEditUserPromptTurn } from "./editability";
import { renderAgentTrace, disposeAgentTrace } from "./agentTrace/render";
import {
  answerFigureIndexKey,
  indexConversationAnswerFigures,
} from "./answerFigureBlocks";
import {
  answerFigureRecipesForText,
  answerFigureTokenIds,
  type AnswerFigure,
  type AnswerFigureIndex,
} from "../../agent/figures/answerFigures";
import {
  answerFiguresForMessage,
  onAnswerFigureResolved,
} from "../../agent/figures/answerFigureResolver";
import {
  readConversationAnswerFigures,
  readRunAnswerFigures,
} from "../../agent/figures/conversationAnswerFigures";
import {
  normalizeAnswerFigureRecipes,
  type AnswerFigureRecipe,
} from "../../shared/answerFigureRecipes";
import {
  finalizeAssistantMessageQuoteCitations,
  prewarmQuoteSourcePageText,
  resetAssistantQuoteDisplay,
  validateLoadedConversationQuoteMessages,
} from "./quoteValidation/scheduling";
import {
  reconcilePersistedQuoteLocations,
  type QuoteLocationWriteRequest,
} from "./quoteValidation/locationWriteBack";
import { applyStableAnimationPhase } from "./stableAnimationPhase";
import {
  openHtmlPreviewViewer,
  renderRenderedMarkdownInto,
} from "./renderedMarkdown";
import { CONTENT_FLAT_SCOPE_CLASS } from "./contentChrome";
import {
  buildTurnWindow,
  mountSavedFileCards,
  resolveAgentFilesTargetForPanelItem,
  resolveHomeDir,
} from "./savedFileCards";
import {
  disposeStreamingMarkdown,
  renderStreamingMarkdownInto,
} from "./streamingMarkdown";
import { getWebSourceAnchorsFromTrace } from "../../webAccess/attribution";
import type { WebSourceAnchor } from "../../webAccess/types";
import { decorateWebSourceIndicators } from "./webSourceIndicators";
import { toFileUrl } from "../../utils/pathFileUrl";
import { reconcileConversationAttachmentRefs } from "./conversationAttachmentRefs";
import { getNotesDirectoryConfig } from "../../utils/notesDirectoryConfig";
import { getWebChatTargetByModelName } from "../../webchat/types";
import {
  buildAssistantDisplayMarkdownForRender,
  decorateCompletedAssistantCitationLinks,
  renderAssistantRichText,
} from "./assistantRichText";
export { buildAssistantDisplayMarkdownForRender } from "./assistantRichText";
import {
  getMessageCitationPaperContexts,
  mergeCitationPaperContexts,
} from "./citationContexts";
import {
  buildSelectedTextQuoteCitations,
  mergeQuoteCitations,
} from "../../services/quotes/quoteCitations";
import { getMessageQuoteDisplay } from "./quoteRenderPlan";
import { getCoreAgentRuntime, initAgentSubsystem } from "../../agent/index";
import {
  appendAgentRunEventAfterLatest,
  getAgentRunTrace,
  listAgentRunEventsForRuns,
} from "../../agent/store/traceStore";
import { deliverPendingPlanDocumentMessage } from "../../agent/documents/publication";
import { materialRefFromDocument } from "../../agent/documents/workflowMaterial";
import {
  listPlanDocumentOutboxForConversation,
  loadDocumentIdsForMessageOwners,
} from "../../agent/documents/store";
import type { PlanDocument } from "../../agent/documents/types";
import {
  applyHistoryCompression,
  scheduleLLMSummary,
} from "./conversationSummaryCache";
import type {
  AgentAttachmentResource,
  AgentAttachmentResourceSummary,
  AgentRunEventRecord,
  AgentRuntimeRequestInput as AgentRuntimeRequest,
} from "../../agent/types";
import { buildAgentStageEvent } from "../../agent/stageEvents";
import {
  sendAgentTurn,
  retryAgentTurn,
  type AgentEngineDeps,
} from "./agentMode/agentEngine";
import {
  buildQueuedFollowUpThreadKey,
  scheduleQueuedFollowUpDrainForThread,
  SCHEDULE_QUEUED_FOLLOW_UP_DRAIN_PROPERTY,
  SCHEDULE_QUEUED_FOLLOW_UP_THREAD_DRAIN_PROPERTY,
  transferQueuedFollowUpThreadState,
} from "./queuedFollowUps";
import { getConversationKey } from "./conversationIdentity";
import { resolveContextAttachmentSupportFromMetadata } from "../../services/paperContent/contextAttachmentSupport";
import { createLocalPdfResourceResolver } from "./setupHandlers/controllers/localPdfResourceResolver";
import {
  clearPaperContentSourceOverride,
  setPaperContentSourceOverride,
} from "./contexts/paperContextState";
import {
  getConversationScopeValidationDetails,
  getRegisteredConversationScope,
  type ConversationRegistryScope,
} from "../../shared/conversationRegistry";
import { isConversationInstanceRecentlyDeleted } from "../../core/conversations/recentlyDeletedConversations";
import {
  provisionConversationScopeForItem,
  resolveConversationStorageSystemForItem,
} from "./conversationProvisioning";

export { getConversationKey } from "./conversationIdentity";
import {
  classifyConversationKey,
  isEphemeralConversationKey,
} from "../../shared/conversationKeySpace";
import { buildEphemeralBackgroundContextBlock } from "../../shared/ephemeralBackgroundContext";
import { positiveIntOrNull } from "../../core/values";
import { isPdfAttachment } from "./setupHandlers/controllers/pdfPaperModelInputController";

/** Get AbortController constructor from global scope */
function getAbortControllerCtor(): (new () => AbortController) | undefined {
  return (
    (ztoolkit.getGlobal("AbortController") as new () => AbortController) ||
    (
      globalThis as typeof globalThis & {
        AbortController?: new () => AbortController;
      }
    ).AbortController
  );
}

// AbortController is not guaranteed in Zotero's Gecko chrome context. When it
// is absent, requests run without cancellation support instead of failing at
// admission; this inert signal keeps beginPanelRequest's return shape.
const INERT_ABORT_SIGNAL = { aborted: false } as AbortSignal;

// Committing hidden turns is best effort: prompt, retry-target, render and
// history-search correctness all come from filterMessagesInPendingTurns, which
// reads the store's in-memory entries synchronously and does not depend on the
// finalize completing. The store serializes every op on one chain, so a slow
// finalize belonging to an UNRELATED conversation would otherwise hold this
// user action for as long as its provider call takes (a codex thread archive
// can run to its 60s request timeout). Bound the wait and move on; the entry
// stays queued and hidden, and its own retry timer finalizes it.
// AbortController is not reliably available under Gecko, so this uses the
// repo's Promise.race + setTimeout/clearTimeout idiom.
const PENDING_TURN_FINALIZE_WAIT_MS = 3_000;

async function awaitPendingTurnFinalize(
  finalize: Promise<boolean>,
): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      finalize.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, PENDING_TURN_FINALIZE_WAIT_MS);
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

const blockedConversationLoadKeys = new Set<number>();
type AgentRunTraceLoader = typeof getAgentRunTrace;
let agentRunTraceLoader: AgentRunTraceLoader = getAgentRunTrace;

export function setAgentRunTraceLoaderForTests(
  loader?: AgentRunTraceLoader,
): void {
  agentRunTraceLoader = loader || getAgentRunTrace;
  webSourceAnchorsByRun.clear();
  if (!loader) {
    agentRunTraceCache.clear();
    agentRunTraceLoadingTasks.clear();
  }
}

export function hasAgentRunTraceForTests(runId: string): boolean {
  return agentRunTraceCache.has((runId || "").trim());
}

/**
 * The surface showing `item`, for paths that act for a panel but were handed
 * only its item. Several surfaces can show the same item object; a window's
 * choices apply only when no sidebar panel shows it, and the standalone
 * window's when it and a torn window both do.
 */
function resolveSurfaceForMountedItem(
  item: Zotero.Item | null | undefined,
): SelectionSurface {
  if (!item) return "embedded";
  let shownInWindow: "standalone" | TornSurface | null = null;
  for (const [body, getItem] of activeContextPanels) {
    if (getItem() !== item) continue;
    const surface = resolveSelectionSurfaceForBody(body);
    if (surface === "embedded") return "embedded";
    // A side chat shows its own ephemeral item, never another surface's.
    if (isSideSurface(surface)) return surface;
    if (surface === "standalone" || !shownInWindow) shownInWindow = surface;
  }
  return shownInWindow || "embedded";
}

/**
 * Whether `item`'s chat goes to WebChat for the given surface's choices.
 * Callers with a panel body pass its surface: both surfaces can show the same
 * item, and only one of them may be in WebChat.
 */
function isEffectiveWebChatRequest(
  item: Zotero.Item,
  surface?: SelectionSurface,
): boolean {
  try {
    const requestConfig = resolveEffectiveRequestConfig({ item, surface });
    return (
      requestConfig.authMode === "webchat" ||
      requestConfig.providerProtocol === "web_sync"
    );
  } catch {
    return false;
  }
}

/**
 * Whether a live panel other than `exceptBody` shows the conversation outside
 * WebChat (the other surface still on an API model, say).
 */
export function isConversationShownOutsideWebChat(
  conversationKey: number,
  exceptBody?: Element | null,
  isWebChatPanel: (body: Element, item: Zotero.Item) => boolean = (
    body,
    item,
  ) => isEffectiveWebChatRequest(item, resolveSelectionSurfaceForBody(body)),
): boolean {
  for (const [body, getItem] of activeContextPanels) {
    if (body === exceptBody || !isLivePanelBody(body)) continue;
    const item = getItem?.() || null;
    if (!item) continue;
    if (getPanelBodyConversationKey(body, item) !== conversationKey) continue;
    if (!isWebChatPanel(body, item)) return true;
  }
  return false;
}

/**
 * WebChat isolation empties a conversation's shared in-memory history. It
 * never touches a conversation another panel shows outside WebChat: the panel
 * entering WebChat moves to its own WebChat session instead. A conversation
 * already isolated stays isolated.
 */
export function canIsolateConversationForWebChat(
  conversationKey: number,
  body?: Element | null,
  isWebChatPanel?: (body: Element, item: Zotero.Item) => boolean,
): boolean {
  return (
    webChatIsolatedConversationKeys.has(conversationKey) ||
    !isConversationShownOutsideWebChat(conversationKey, body, isWebChatPanel)
  );
}

/**
 * Whether a panel entering WebChat on `conversationKey` moves to its paper's
 * own WebChat session instead of keeping the chat it is on.
 *
 * A paper panel stays only on a WebChat session row it already holds. Being
 * isolated for WebChat is not enough: another panel on the same paper may
 * have emptied the paper's ordinary chat for WebChat in place and then moved
 * to the session, and this panel must follow it there so both show the same
 * WebChat chat. A library chat stays in place unless another panel shows it
 * outside WebChat.
 */
export function shouldMoveToOwnWebChatSession(params: {
  conversationKey: number;
  paperMode: boolean;
  body?: Element | null;
  isWebChatPanel?: (body: Element, item: Zotero.Item) => boolean;
}): boolean {
  const { conversationKey } = params;
  const hasWebChatHistory =
    webChatIsolatedConversationKeys.has(conversationKey) &&
    chatHistory.has(conversationKey);
  if (params.paperMode) {
    return !(
      hasWebChatHistory && webChatSessionConversationKeys.has(conversationKey)
    );
  }
  return (
    !hasWebChatHistory &&
    !canIsolateConversationForWebChat(
      conversationKey,
      params.body,
      params.isWebChatPanel,
    )
  );
}

function isolateWebChatConversationKey(
  conversationKey: number,
  resetHistory: boolean,
): void {
  const key = Math.floor(Number(conversationKey || 0));
  if (!Number.isFinite(key) || key <= 0) return;
  webChatIsolatedConversationKeys.add(key);
  if (resetHistory || !chatHistory.has(key)) {
    chatHistory.set(key, []);
  }
  blockedConversationLoadKeys.delete(key);
  loadedConversationKeys.add(key);
}

function buildConversationRegistryScopeForItem(
  item: Zotero.Item,
  conversationKey: number,
  conversationSystem?: ConversationSystem | null,
): ConversationRegistryScope | null {
  const normalizedConversationKey = positiveIntOrNull(conversationKey);
  if (!normalizedConversationKey) return null;
  const storageSystem = resolveConversationStorageSystemForItem({
    item,
    conversationSystem,
  });
  if (!storageSystem) return null;
  const kind = resolveDisplayConversationKind(item);
  const libraryID = positiveIntOrNull(item?.libraryID);
  if (!kind || !libraryID) return null;
  if (kind === "global") {
    return {
      conversationKey: normalizedConversationKey,
      system: storageSystem,
      kind: "global",
      libraryID,
    };
  }
  const baseItem = resolveConversationBaseItem(item);
  const paperItemID = positiveIntOrNull(baseItem?.id);
  const paperLibraryID = positiveIntOrNull(baseItem?.libraryID) || libraryID;
  if (!paperItemID || !paperLibraryID) return null;
  return {
    conversationKey: normalizedConversationKey,
    system: storageSystem,
    kind: "paper",
    libraryID: paperLibraryID,
    paperItemID,
  };
}

async function validateConversationScopeForItem(params: {
  item: Zotero.Item;
  conversationKey: number;
  conversationSystem?: ConversationSystem | null;
}): Promise<boolean> {
  // A temporary side chat has no catalog or registry row: it is valid for an
  // item of its own kind (paper or library) and is never provisioned.
  if (isEphemeralConversationKey(params.conversationKey)) {
    return (
      classifyConversationKey(params.conversationKey)?.kind ===
      resolveDisplayConversationKind(params.item)
    );
  }
  await provisionConversationScopeForItem({
    item: params.item,
    conversationSystem: params.conversationSystem,
  });
  const scope = buildConversationRegistryScopeForItem(
    params.item,
    params.conversationKey,
    params.conversationSystem,
  );
  if (!scope) return true;
  const validation = await getConversationScopeValidationDetails(scope);
  if (!validation.valid) {
    const targetLabel =
      scope.kind === "global" ? "library" : `paper ${scope.paperItemID || ""}`;
    const registeredLabel = validation.registered
      ? validation.registered.kind === "global"
        ? "library"
        : `paper ${validation.registered.paperItemID || ""}`
      : "";
    const registered = validation.registered
      ? `; registered as ${validation.registered.system}/${validation.registered.kind} library ${validation.registered.libraryID} ${registeredLabel} id ${validation.registered.conversationID}`
      : "";
    appLogger.warn(
      `LLM: Refused to use mismatched ${scope.system}/${scope.kind} conversation ${scope.conversationKey} for library ${scope.libraryID} ${targetLabel} (${validation.reason})${registered}`,
    );
  }
  return validation.valid;
}

function collectMessagePaperContextIds(
  refs: (PaperContextRef | undefined)[] | undefined,
  out: Set<number>,
): void {
  if (!Array.isArray(refs)) return;
  for (const ref of refs) {
    const itemID = positiveIntOrNull(ref?.itemId);
    if (itemID) out.add(itemID);
  }
}

export function storedMessagesMatchActivePaper(
  item: Zotero.Item,
  storedMessages: StoredChatMessage[],
): boolean {
  if (resolveDisplayConversationKind(item) !== "paper") return true;
  const baseItem = resolveConversationBaseItem(item);
  const activePaperItemID = positiveIntOrNull(baseItem?.id);
  if (!activePaperItemID) return true;
  const ids = new Set<number>();
  for (const message of storedMessages) {
    collectMessagePaperContextIds(message.paperContexts, ids);
    collectMessagePaperContextIds(message.pdfPaperContexts, ids);
    collectMessagePaperContextIds(message.fullTextPaperContexts, ids);
    collectMessagePaperContextIds(message.citationPaperContexts, ids);
    collectMessagePaperContextIds(message.selectedTextPaperContexts, ids);
  }
  if (ids.size === 0) return true;
  return ids.has(activePaperItemID);
}

function isCompactCommandText(text: string): boolean {
  return /^\/compact(?:\s|$)/i.test((text || "").trim());
}

/**
 * Runs `/autocompact …` for the chat on `item`: shows or changes when the
 * chat's runtime compacts on its own (autoCompactCommand), and leaves the
 * answer in the chat as a divider like the one /compact leaves. No turn
 * starts and nothing is sent to a model.
 */
export async function runAutoCompactCommandInChat(params: {
  body: Element;
  item: Zotero.Item;
  text: string;
  model?: string;
  apiBase?: string;
  authMode?: Parameters<
    typeof resolveEffectiveConversationSystem
  >[0]["authMode"];
  providerProtocol?: ProviderProtocol;
  modelEntryId?: string;
  modelProviderLabel?: string;
  advanced?: AdvancedModelParams;
}): Promise<void> {
  const { body, item } = params;
  const system = resolveEffectiveConversationSystem(params);
  const storageSystem =
    resolveConversationStorageSystemForItem({
      item,
      conversationSystem: system,
    }) || system;
  const conversationKey = getConversationKey(item);
  const model = params.model || "";
  const budget = resolveAgentPromptBudgetLimits({
    model,
    inputTokenCap: params.advanced?.inputTokenCap,
    apiBase: params.apiBase,
    providerProtocol: params.providerProtocol,
    authMode: params.authMode,
    profileOverride: params.advanced?.profileOverride,
    outputTokenLimit: params.advanced?.outputTokenLimit,
  });
  // Claude Code reports its real context window once a turn has run; its
  // compaction is measured against that window.
  const snapshot = contextUsageSnapshots.get(conversationKey);
  const contextWindow =
    system === "claude_code" &&
    snapshot?.contextWindowIsAuthoritative &&
    snapshot.contextWindow
      ? snapshot.contextWindow
      : budget.contextWindow;
  const notice = runAutoCompactCommand(params.text, {
    system,
    modelLabel: model,
    limits: { contextWindow, inputBudgetTokens: budget.softLimitTokens },
  });
  const message: Message = {
    role: "assistant",
    // The divider's first line; a second line is its quieter hint.
    text: notice.hint ? `${notice.text}\n${notice.hint}` : notice.text,
    timestamp: Date.now(),
    runMode: "agent",
    modelName: model || undefined,
    modelEntryId: params.modelEntryId,
    modelProviderLabel: params.modelProviderLabel,
    compactMarker: true,
  };
  if (!chatHistory.has(conversationKey)) chatHistory.set(conversationKey, []);
  chatHistory.get(conversationKey)!.push(message);
  const panelUpdates = createPanelUpdateHelpers(
    body,
    item,
    conversationKey,
    getPanelRequestUI(body),
  );
  panelUpdates.refreshChatSafely();
  await persistConversationMessage(
    conversationKey,
    {
      role: "assistant",
      text: message.text,
      timestamp: message.timestamp,
      runMode: message.runMode,
      modelName: message.modelName,
      modelEntryId: message.modelEntryId,
      modelProviderLabel: message.modelProviderLabel,
      compactMarker: true,
    },
    storageSystem,
  );
  // The send set "Preparing attached context…"; nothing else replaces it.
  panelUpdates.setStatusSafely("Ready", "ready");
}

function removeMessageReference(history: Message[], message: Message): void {
  const index = history.indexOf(message);
  if (index >= 0) history.splice(index, 1);
}

function appendReasoningPart(base: string | undefined, next?: string): string {
  const chunk = sanitizeText(next || "");
  if (!chunk) return base || "";
  if (!base) return chunk;
  const startsWithTightPunctuation = /^[,.;:!?%)}\]"'’”]/.test(chunk);
  const needsSpacer =
    !startsWithTightPunctuation &&
    !(/[\s\n]$/.test(base) || /^[\s\n]/.test(chunk));
  return needsSpacer ? `${base} ${chunk}` : `${base}${chunk}`;
}

function isReasoningExpandedByDefault(): boolean {
  return getLastReasoningExpanded();
}

function resolveMultimodalRetryHint(
  errorMessage: string,
  imageCount: number,
): string {
  if (imageCount <= 0) return "";
  const normalized = errorMessage.trim().toLowerCase();
  if (!normalized) return "";
  const looksLikeSizeOrTokenIssue =
    normalized.includes("413") ||
    normalized.includes("payload too large") ||
    normalized.includes("request too large") ||
    normalized.includes("context length") ||
    normalized.includes("maximum context") ||
    normalized.includes("too many tokens") ||
    normalized.includes("max_input_tokens") ||
    normalized.includes("input too long");
  if (looksLikeSizeOrTokenIssue) {
    if (imageCount >= 8) {
      return " Try fewer screenshots (for example 4-6) or tighter crops.";
    }
    return " Try fewer screenshots or tighter crops.";
  }
  const looksLikeVisionRejection =
    normalized.includes("model_not_supported") ||
    normalized.includes("does not support") ||
    normalized.includes("not support image") ||
    normalized.includes("not support vision") ||
    normalized.includes("unsupported_media_type") ||
    normalized.includes("invalid_type") ||
    (normalized.includes("invalid_request") && normalized.includes("image")) ||
    (normalized.includes("400") && normalized.includes("not supported"));
  if (looksLikeVisionRejection) {
    return " This model may not support image/file input. Try removing attachments or switching to text mode.";
  }
  return "";
}

function openStoredAttachmentFromMessage(attachment: ChatAttachment): boolean {
  const fileUrl = toFileUrl(attachment.storedPath);
  if (!fileUrl) return false;
  return openGeneratedImageFileUrl(fileUrl);
}

function normalizeSelectedTexts(
  selectedTexts: unknown,
  legacySelectedText?: unknown,
): string[] {
  const normalize = (value: unknown): string => {
    if (typeof value !== "string") return "";
    return sanitizeText(value).trim();
  };
  if (Array.isArray(selectedTexts)) {
    return selectedTexts.map((value) => normalize(value)).filter(Boolean);
  }
  const legacy = normalize(legacySelectedText);
  return legacy ? [legacy] : [];
}

function normalizeSelectedTextPaperContextsByIndex(
  selectedTextPaperContexts: unknown,
  count: number,
): (PaperContextRef | undefined)[] {
  return normalizeSelectedTextPaperContextEntries(
    selectedTextPaperContexts,
    count,
    {
      sanitizeText,
    },
  );
}

function normalizeSelectedTextNoteContextsByIndex(
  selectedTextNoteContexts: unknown,
  count: number,
): (NoteContextRef | undefined)[] {
  return normalizeSelectedTextNoteContexts(selectedTextNoteContexts, count, {
    sanitizeText,
  });
}

function normalizePaperContexts(paperContexts: unknown): PaperContextRef[] {
  return normalizePaperContextRefs(paperContexts, { sanitizeText });
}

function completePaperContextKey(
  paperContext: PaperContextRef,
  fallbackLibraryID = 0,
): string {
  return `${Math.floor(Number(paperContext.libraryID || fallbackLibraryID))}:${Math.floor(Number(paperContext.itemId))}:${Math.floor(Number(paperContext.contextItemId))}`;
}

function normalizeCollectionContexts(
  collectionContexts: unknown,
): CollectionContextRef[] {
  return normalizeCollectionContextRefs(collectionContexts, { sanitizeText });
}

function normalizeTagContexts(tagContexts: unknown): TagContextRef[] {
  return normalizeTagContextRefs(tagContexts, { sanitizeText });
}

function normalizeAttachedConversations(
  attachedConversations: unknown,
): AttachedConversationRef[] {
  return normalizeAttachedConversationRefs(attachedConversations, {
    sanitizeText,
  });
}

/**
 * Every past chat attached in a conversation (its visible user messages plus
 * the message being sent): the chats past_chat_read may open. Deduplicated on
 * system and key, with no cap; each message keeps its own limit of three.
 */
function collectAttachedConversationScope(
  conversationKey: number,
  currentAttachedConversations: unknown,
): AttachedConversationRef[] {
  return collectConversationAttachedRefs(
    [
      ...filterMessagesInPendingTurns(
        conversationKey,
        chatHistory.get(conversationKey) || [],
      ),
      { attachedConversations: currentAttachedConversations },
    ],
    { sanitizeText },
  );
}

function collectAttachedConversationRefs(
  messages: readonly { attachedConversations?: unknown }[],
): AttachedConversationRef[] {
  const refs: AttachedConversationRef[] = [];
  for (const message of messages) {
    if (message.attachedConversations) {
      refs.push(
        ...normalizeAttachedConversations(message.attachedConversations),
      );
    }
  }
  return refs;
}

/**
 * Looks up whether the past chats attached to these messages still exist.
 * The message renderer is synchronous and reads the result from a cache.
 * Resolves true when a chat turned out to be deleted.
 */
async function refreshAttachedConversationChecks(
  messages: readonly { attachedConversations?: unknown }[],
): Promise<boolean> {
  const refs = collectAttachedConversationRefs(messages);
  if (!refs.length) return false;
  try {
    return await refreshAttachedConversationExistence(refs);
  } catch (err) {
    appLogger.warn("LLM: attached conversation check failed", err);
    return false;
  }
}

/** Re-checks a loaded chat's attached past chats and repaints on a change. */
function recheckAttachedConversationsInBackground(
  conversationKey: number,
): void {
  const messages = chatHistory.get(conversationKey) || [];
  if (!collectAttachedConversationRefs(messages).length) return;
  void refreshAttachedConversationChecks(messages).then((changed) => {
    if (!changed) return;
    for (const [body, getItem] of activeContextPanels) {
      const panelItem = getItem();
      if (!panelItem || getConversationKey(panelItem) !== conversationKey) {
        continue;
      }
      refreshConversationPanels(body, panelItem);
      return;
    }
  });
}

function resolveAutoLoadedPaperContextForItem(
  item: Zotero.Item,
  contextSource?: ResolvedContextSource | null,
): PaperContextRef | null {
  if (resolveDisplayConversationKind(item) === "global") {
    return null;
  }
  const explicitPaperContext = normalizePaperContexts(
    contextSource?.paperContext ? [contextSource.paperContext] : [],
  )[0];
  if (explicitPaperContext) return explicitPaperContext;
  const sourceItem = contextSource?.contextItem || null;
  if (sourceItem?.isAttachment?.()) {
    const explicitSourceContext =
      resolvePaperContextRefFromAttachment(sourceItem);
    if (explicitSourceContext) return explicitSourceContext;
  }
  const resolvedContextSource = resolveContextSourceItem(sourceItem || item);
  return (
    resolvedContextSource.paperContext ||
    resolvePaperContextRefFromAttachment(resolvedContextSource.contextItem)
  );
}

function resolveLibraryDisplayName(libraryID: number): string | undefined {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return undefined;
  const libraries = (
    Zotero as unknown as {
      Libraries?: {
        getName?: (libraryID: number) => string;
        get?: (libraryID: number) => { name?: string } | null | undefined;
        userLibraryID?: number;
      };
    }
  ).Libraries;
  try {
    const directName = libraries?.getName?.(libraryID);
    if (typeof directName === "string" && directName.trim()) {
      return sanitizeText(directName);
    }
  } catch (_error) {
    void _error;
  }
  try {
    const library = libraries?.get?.(libraryID);
    if (typeof library?.name === "string" && library.name.trim()) {
      return sanitizeText(library.name);
    }
  } catch (_error) {
    void _error;
  }
  return libraries?.userLibraryID === libraryID ? "My Library" : undefined;
}

function collectRecentPaperContexts(history: Message[]): PaperContextRef[] {
  const out: PaperContextRef[] = [];
  const seen = new Set<string>();
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (!message || message.role !== "user") continue;
    const contexts = getMessageCitationPaperContexts(message);
    for (const context of contexts) {
      const key = completePaperContextKey(context);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(context);
    }
  }
  return out;
}

function getMessageSelectedTexts(message: Message): string[] {
  return normalizeSelectedTexts(message.selectedTexts, message.selectedText);
}

/**
 * The question attached to the sent chip at `index`, if any. The structured
 * contexts normally line up with `selectedTexts`; when they do not, the
 * first context with the same text is used. Messages without structured
 * contexts have no question.
 */
function getMessageSelectedTextQuery(
  message: Message,
  index: number,
  text: string,
): string {
  const contexts = Array.isArray(message.selectedTextContexts)
    ? message.selectedTextContexts
    : [];
  const byIndex = contexts[index];
  const context =
    byIndex && sanitizeText(byIndex.text || "").trim() === text
      ? byIndex
      : contexts.find(
          (entry) => sanitizeText(entry?.text || "").trim() === text,
        );
  return typeof context?.userQuery === "string" ? context.userQuery.trim() : "";
}

function normalizeComparableQuestionText(value: string): string {
  return sanitizeText(value).replace(/\s+/g, " ").trim();
}

/**
 * True when the message text is only the chip questions joined together,
 * which happens when the composer was empty at send time. The sent bubble
 * then shows each question under its own selection instead of the body.
 */
export function isMessageTextDerivedFromChipQuestions(
  message: Pick<Message, "text" | "selectedTextContexts">,
): boolean {
  if (!Array.isArray(message.selectedTextContexts)) return false;
  const joined = normalizeComparableQuestionText(
    joinSelectedTextQuestions(message.selectedTextContexts, sanitizeText),
  );
  if (!joined) return false;
  return normalizeComparableQuestionText(message.text || "") === joined;
}

/**
 * The text a new inline edit puts in the composer. A turn whose text is only
 * the joined chip questions starts empty, because the restored chips carry
 * those questions.
 */
export function getInlineEditPrefillText(
  message: Pick<Message, "text" | "selectedTextContexts">,
): string {
  return isMessageTextDerivedFromChipQuestions(message)
    ? ""
    : message.text || "";
}

/**
 * The sent chips that render expanded, ascending. A chip with a question
 * always shows its card, so for it "expanded" means the selection shows in
 * full instead of the three-line clamp; a chip without a question shows a
 * bar whose card is open. A stored toggle choice wins; otherwise the chips
 * with a question are expanded only when openQuestionChips asks for it (the
 * sent turn passes false, so they start clamped), plus the single chip that
 * older state marked as expanded.
 */
export function getMessageSelectedTextExpandedIndices(
  message: Pick<
    Message,
    | "selectedTextExpandedIndices"
    | "selectedTextExpandedIndex"
    | "selectedTextExpanded"
  >,
  hasQuestion: readonly boolean[],
  options: { openQuestionChips: boolean } = { openQuestionChips: false },
): number[] {
  const count = hasQuestion.length;
  const inRange = (index: number) =>
    Number.isInteger(index) && index >= 0 && index < count;
  if (Array.isArray(message.selectedTextExpandedIndices)) {
    return Array.from(
      new Set(message.selectedTextExpandedIndices.filter(inRange)),
    ).sort((a, b) => a - b);
  }
  const expanded = new Set<number>();
  if (options.openQuestionChips) {
    hasQuestion.forEach((flag, index) => {
      if (flag) expanded.add(index);
    });
  }
  const legacyIndex = getMessageSelectedTextExpandedIndex(
    message as Message,
    count,
  );
  if (legacyIndex >= 0) expanded.add(legacyIndex);
  return Array.from(expanded).sort((a, b) => a - b);
}

/**
 * Toggles one sent chip. Chips with a question clamp and unclamp on their
 * own; chips without one keep the old rule of one open at a time.
 */
export function toggleSelectedTextExpandedIndex(
  expanded: readonly number[],
  index: number,
  hasQuestion: readonly boolean[],
): number[] {
  if (expanded.includes(index)) {
    return expanded.filter((entry) => entry !== index);
  }
  const next = hasQuestion[index]
    ? [...expanded]
    : expanded.filter((entry) => hasQuestion[entry]);
  next.push(index);
  return Array.from(new Set(next)).sort((a, b) => a - b);
}

/**
 * Renders user bubble content, detecting `/command` prefixes and showing them
 * as inline badges for visual consistency with the input compose area.
 */
function renderUserBubbleContent(
  bubble: HTMLElement,
  text: string,
  doc: Document,
): void {
  const match = text.match(/^\/(\S+)(\s[\s\S]*)?$/);
  if (match) {
    const badge = doc.createElement("span");
    badge.className = "llm-command-badge";
    badge.textContent = `/${match[1]}`;
    bubble.appendChild(badge);
    const rest = (match[2] || "").trim();
    if (rest) {
      bubble.appendChild(doc.createTextNode(` ${rest}`));
    }
  } else {
    bubble.textContent = text;
  }
}

const ASSISTANT_RESPONSE_CONTEXT_MENU_SUPPRESS_SELECTOR = [
  ".llm-action-inline-card",
  ".llm-agent-hitl-card",
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "summary",
  "[role='button']",
  "[contenteditable='true']",
].join(",");

export function shouldSuppressAssistantResponseContextMenu(
  target: EventTarget | null,
): boolean {
  const maybeElement = target as Element | null;
  if (!maybeElement || typeof maybeElement.closest !== "function") {
    return false;
  }
  return Boolean(
    maybeElement.closest(ASSISTANT_RESPONSE_CONTEXT_MENU_SUPPRESS_SELECTOR),
  );
}

export function shouldAttachAssistantResponseContextMenu(
  message: Pick<Message, "text" | "generatedImages">,
): boolean {
  if (sanitizeText(message.text || "").trim()) return true;
  return normalizeGeneratedChatImages(message.generatedImages).some(
    isEmbeddableGeneratedImage,
  );
}

export function resolveAssistantResponseMenuContent(
  message: Pick<Message, "text" | "generatedImages">,
  selectedText = "",
): { contentText: string; generatedImages?: GeneratedChatImage[] } | null {
  const selected = sanitizeText(selectedText || "").trim();
  if (selected) return { contentText: selected };
  const contentText = sanitizeText(message.text || "").trim();
  const generatedImages = normalizeGeneratedChatImages(
    message.generatedImages,
  ).filter(isEmbeddableGeneratedImage);
  if (!contentText && !generatedImages.length) return null;
  return {
    contentText,
    generatedImages: generatedImages.length ? generatedImages : undefined,
  };
}

export function buildAssistantResponseActionTarget(params: {
  item: Zotero.Item;
  message: Message;
  pairedUserMessage: Message | null;
  conversationKey: number;
  selectedText?: string;
  webSourceAnchors?: readonly WebSourceAnchor[];
}): ResponseActionTarget | null {
  const {
    item,
    message,
    pairedUserMessage,
    conversationKey,
    selectedText,
    webSourceAnchors = [],
  } = params;
  const quoteDisplay =
    webSourceAnchors.length && !selectedText
      ? {
          markdown: message.text || "",
          quoteCitations: message.quoteCitations,
        }
      : getMessageQuoteDisplay(message);
  const menuContent = resolveAssistantResponseMenuContent(
    {
      text: selectedText ? message.text : quoteDisplay.markdown,
      generatedImages: message.generatedImages,
    },
    selectedText || "",
  );
  if (!menuContent) return null;
  const pairedUser =
    pairedUserMessage?.role === "user" ? pairedUserMessage : null;
  return {
    item,
    contentText: menuContent.contentText,
    queryText: pairedUser ? pairedUser.text || "" : "",
    modelName: message.modelName?.trim() || "unknown",
    conversationKey,
    userTimestamp: pairedUser ? Math.floor(pairedUser.timestamp) : 0,
    assistantTimestamp: Math.floor(message.timestamp),
    paperContexts: pairedUser
      ? getMessageCitationPaperContexts(pairedUser)
      : undefined,
    quoteCitations: quoteDisplay.quoteCitations || undefined,
    generatedImages: menuContent.generatedImages,
    webSourceAnchors: webSourceAnchors.length
      ? webSourceAnchors.map((anchor) => ({
          offset: anchor.offset,
          sources: anchor.sources.map((source) => ({ ...source })),
          ...(anchor.placement ? { placement: anchor.placement } : {}),
        }))
      : undefined,
    agentRunId: message.agentRunId,
    ...(menuContent.contentText.includes("[[figure:")
      ? {
          answerFigures: answerFiguresForMessage(
            message,
            getConversationAnswerFigures(
              chatHistory.get(conversationKey) || [],
            ),
          ),
        }
      : {}),
  };
}

/** Cmd/Ctrl+C on part of an answer copies what the response menu's Copy does. */
function attachAssistantResponseCopy(params: {
  bubble: HTMLElement;
  item: Zotero.Item;
  message: Message;
  pairedUserMessage: Message | null;
  conversationKey: number;
}): void {
  const { bubble, ...turn } = params;
  if (!shouldAttachAssistantResponseContextMenu(turn.message)) return;
  attachResponseSelectionCopy(bubble, (selectedText) =>
    buildAssistantResponseActionTarget({ ...turn, selectedText }),
  );
}

function buildAssistantResponseDeleteTarget(params: {
  item: Zotero.Item;
  message: Message;
  pairedUserMessage: Message | null;
  conversationKey: number;
  contentTarget: ResponseActionTarget | null;
}): ResponseActionTarget | null {
  const pairedUser =
    params.pairedUserMessage?.role === "user" ? params.pairedUserMessage : null;
  if (!pairedUser) return null;
  return (
    params.contentTarget || {
      item: params.item,
      contentText: "",
      queryText: pairedUser.text || "",
      modelName: params.message.modelName?.trim() || "unknown",
      conversationKey: params.conversationKey,
      userTimestamp: Math.floor(pairedUser.timestamp),
      assistantTimestamp: Math.floor(params.message.timestamp),
      paperContexts: getMessageCitationPaperContexts(pairedUser),
      quoteCitations: params.message.quoteCitations,
      generatedImages: undefined,
    }
  );
}

export function invokeResponseMenuActionButton(params: {
  body: Element;
  action: ResponseActionKind;
  target: ResponseActionTarget | null;
}): boolean {
  const { action, body, target } = params;
  if (!target) return false;
  const runner = getResponseActionRunner(body);
  if (!runner) return false;
  setResponseMenuTarget(body, target);
  void runner(action, target);
  return true;
}

function attachAssistantResponseContextMenu(params: {
  body: Element;
  doc: Document;
  bubble: HTMLElement;
  item: Zotero.Item;
  message: Message;
  pairedUserMessage: Message | null;
  conversationKey: number;
}): void {
  const {
    body,
    doc,
    bubble,
    item,
    message,
    pairedUserMessage,
    conversationKey,
  } = params;
  if (!shouldAttachAssistantResponseContextMenu(message)) return;

  bubble.addEventListener("contextmenu", (e: Event) => {
    if (shouldSuppressAssistantResponseContextMenu(e.target)) return;
    const me = e as MouseEvent;
    me.preventDefault();
    me.stopPropagation();
    if (typeof me.stopImmediatePropagation === "function") {
      me.stopImmediatePropagation();
    }
    const responseMenu = body.querySelector(
      "#llm-response-menu",
    ) as HTMLDivElement | null;
    const exportMenu = body.querySelector(
      "#llm-export-menu",
    ) as HTMLDivElement | null;
    const promptMenu = body.querySelector(
      "#llm-prompt-menu",
    ) as HTMLDivElement | null;
    const retryModelMenu = body.querySelector(
      "#llm-retry-model-menu",
    ) as HTMLDivElement | null;
    const responseMenuDeleteBtn = responseMenu?.querySelector(
      "#llm-response-menu-delete",
    ) as HTMLButtonElement | null;
    const responseMenuForkBtn = responseMenu?.querySelector(
      "#llm-response-menu-fork",
    ) as HTMLButtonElement | null;
    const canDeleteResponseTurn = Boolean(
      pairedUserMessage?.role === "user" && !message.streaming,
    );
    const canForkResponseTurn =
      canDeleteResponseTurn &&
      canShowForkActionForAssistantTurn(
        body,
        item,
        conversationKey,
        message.timestamp,
        message,
      );
    if (!responseMenu) return;
    if (responseMenuDeleteBtn) {
      responseMenuDeleteBtn.disabled = !canDeleteResponseTurn;
    }
    if (responseMenuForkBtn) {
      responseMenuForkBtn.disabled = !canForkResponseTurn;
      responseMenuForkBtn.style.display = canForkResponseTurn ? "" : "none";
    }
    if (exportMenu) exportMenu.style.display = "none";
    if (promptMenu) promptMenu.style.display = "none";
    if (retryModelMenu) {
      retryModelMenu.classList.remove("llm-model-menu-open");
      retryModelMenu.style.display = "none";
    }
    setPromptMenuTarget(body, null);
    // If the user has text selected within this bubble, extract just that
    // portion. Otherwise fall back to the full raw markdown source.
    const selectedText = getSelectedTextWithinBubble(doc, bubble);
    const menuTarget = buildAssistantResponseActionTarget({
      item,
      message,
      pairedUserMessage,
      conversationKey,
      selectedText,
    });
    if (!menuTarget) return;
    setResponseMenuTarget(body, menuTarget);
    positionMenuAtPointer(body, responseMenu, me.clientX, me.clientY);
  });
}

function canShowForkActionForAssistantTurn(
  body: Element,
  item: Zotero.Item,
  conversationKey: number,
  assistantTimestamp: unknown,
  assistantMessage?: Message | null,
): boolean {
  // A read-only body or a side chat never forks (chatPanelExtensions).
  if (isChatPanelTurnRewriteDisabled(body)) return false;
  return shouldShowForkActionForAssistantTurn({
    body,
    item,
    assistantTimestamp,
    assistantMessage,
    history: chatHistory.get(conversationKey) || [],
  });
}

export function shouldShowAssistantFooterActions(
  msg: Pick<Message, "streaming" | "compactMarker">,
): boolean {
  return !msg.streaming && !msg.compactMarker;
}

export function shouldShowUserFooterCopyAction(
  msg: Pick<Message, "text">,
): boolean {
  return Boolean(sanitizeText(msg.text || "").trim());
}

function appendMessageMetaActionButton(params: {
  body?: Element;
  doc: Document;
  actions: HTMLElement;
  className: string;
  title: string;
  responseAction?: ResponseActionKind;
  responseTarget?: ResponseActionTarget | null;
  conversationKey?: number;
  userTimestamp?: number;
  assistantTimestamp?: number;
}): HTMLButtonElement {
  const button = params.doc.createElementNS(
    HTML_NS,
    "button",
  ) as HTMLButtonElement;
  button.type = "button";
  button.className = `llm-message-action ${params.className}`;
  button.title = params.title;
  button.setAttribute("aria-label", params.title);
  if (params.responseAction) {
    button.dataset.responseAction = params.responseAction;
  }
  if (params.body && params.responseAction && params.responseTarget) {
    button.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      const invoked = invokeResponseMenuActionButton({
        body: params.body!,
        action: params.responseAction!,
        target: params.responseTarget || null,
      });
      if (!invoked) {
        const status = params.body!.querySelector(
          "#llm-status",
        ) as HTMLElement | null;
        if (status) setStatus(status, "Response action unavailable", "error");
      }
    });
  }
  if (Number.isFinite(params.conversationKey)) {
    button.dataset.conversationKey = String(
      Math.floor(params.conversationKey!),
    );
  }
  if (Number.isFinite(params.userTimestamp)) {
    button.dataset.userTimestamp = String(Math.floor(params.userTimestamp!));
  }
  if (Number.isFinite(params.assistantTimestamp)) {
    button.dataset.assistantTimestamp = String(
      Math.floor(params.assistantTimestamp!),
    );
  }
  params.actions.appendChild(button);
  return button;
}

/**
 * Shows secondary footer actions behind a "more" button; hovering or focusing
 * the group shows them in its place. A single action stays visible.
 */
function appendMessageActionsOverflow(
  doc: Document,
  actions: HTMLElement,
  overflow: HTMLElement,
): void {
  if (overflow.childElementCount === 0) return;
  if (overflow.childElementCount === 1) {
    actions.appendChild(overflow.firstElementChild!);
    return;
  }
  const group = doc.createElement("span") as HTMLSpanElement;
  group.className = "llm-message-actions-more";
  const more = appendMessageMetaActionButton({
    doc,
    actions: group,
    className: "llm-message-action-more",
    title: "More actions",
  });
  more.setAttribute("aria-haspopup", "true");
  more.addEventListener("click", (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    group.classList.add("is-open");
    (overflow.firstElementChild as HTMLElement | null)?.focus();
  });
  group.addEventListener("focusout", (event: Event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    if (!next || !group.contains(next)) group.classList.remove("is-open");
  });
  group.appendChild(overflow);
  actions.appendChild(group);
}

export function appendUserMessageCopyAction(params: {
  body: Element;
  doc: Document;
  actions: HTMLElement;
  message: Pick<Message, "text">;
}): HTMLButtonElement | null {
  if (!shouldShowUserFooterCopyAction(params.message)) return null;
  const button = appendMessageMetaActionButton({
    doc: params.doc,
    actions: params.actions,
    className: "llm-message-action-copy",
    title: "Copy query",
  });
  button.dataset.userAction = "copy";
  button.addEventListener("click", async (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    }
    const currentItem = activeContextPanels.get(params.body)?.() || null;
    if (
      currentItem &&
      !requireCurrentPanelOwnership(
        params.body,
        currentItem,
        "copy-user-message",
      )
    ) {
      return;
    }
    await copyTextToClipboard(params.body, params.message.text || "");
    const status = params.body.querySelector(
      "#llm-status",
    ) as HTMLElement | null;
    if (status) setStatus(status, t("Copied query"), "ready");
  });
  return button;
}

function appendExtraAssistantActionButtons(params: {
  doc: Document;
  actions: HTMLElement;
  extraActions: readonly ChatPanelAssistantAction[];
  info: ChatPanelAssistantActionInfo;
}): void {
  for (const action of params.extraActions) {
    const id = action.id.replace(/[^A-Za-z0-9_-]/g, "");
    if (!id) continue;
    const button = appendMessageMetaActionButton({
      doc: params.doc,
      actions: params.actions,
      className: `llm-message-action-${id}`,
      title: action.label,
      conversationKey: params.info.conversationKey,
      assistantTimestamp: params.info.timestamp,
    });
    button.dataset.extraAction = id;
    button.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      try {
        action.run({ ...params.info });
      } catch (err) {
        appLogger.warn("LLM: chat panel extra action failed", err);
      }
    });
  }
}

export function appendAssistantResponseExpandAction(params: {
  body: Element;
  doc: Document;
  actions: HTMLElement;
  target: ResponseActionTarget | null;
}): HTMLButtonElement | null {
  if (!params.target) return null;
  return appendMessageMetaActionButton({
    body: params.body,
    doc: params.doc,
    actions: params.actions,
    className: "llm-message-action-expand",
    title: "Open response in larger view",
    responseAction: "expand",
    responseTarget: params.target,
    conversationKey: params.target.conversationKey,
    userTimestamp: params.target.userTimestamp,
    assistantTimestamp: params.target.assistantTimestamp,
  });
}

function getMessageSelectedTextExpandedIndex(
  message: Message,
  count: number,
): number {
  if (count <= 0) return -1;
  const rawIndex = message.selectedTextExpandedIndex;
  if (typeof rawIndex === "number" && Number.isFinite(rawIndex)) {
    const normalized = Math.floor(rawIndex);
    if (normalized >= 0 && normalized < count) return normalized;
  }
  if (message.selectedTextExpanded === true) return 0;
  return -1;
}

function getUserBubbleElement(wrapper: HTMLElement): HTMLDivElement | null {
  const children = Array.from(wrapper.children) as HTMLElement[];
  for (const child of children) {
    if (
      child.classList.contains("llm-bubble") &&
      child.classList.contains("user")
    ) {
      return child as HTMLDivElement;
    }
  }
  return null;
}

/**
 * Gives each lined-up prompt its bubble's width. `drawn`: only these prompts,
 * just drawn; a prompt's width changes only when it is drawn or the panel's
 * width changes, and measuring every prompt of a long chat each time a few
 * were drawn cost as much as drawing them.
 */
export function syncUserContextAlignmentWidths(
  body: Element,
  drawn?: readonly HTMLElement[],
): void {
  const chatBox = body.querySelector("#llm-chat-box") as HTMLDivElement | null;
  if (!chatBox) return;
  const wrappers = drawn
    ? drawn.filter((wrapper) => wrapper.parentElement === chatBox)
    : (Array.from(
        chatBox.querySelectorAll(
          ".llm-message-wrapper.user.llm-user-context-aligned",
        ),
      ) as HTMLElement[]);
  // Read every width first, then write: a layout read after each style
  // write forced a synchronous reflow per message. A wrapper's width only
  // sizes its own context rows, so batching does not change the result.
  const widths = wrappers.map((wrapper) => {
    const bubble = getUserBubbleElement(wrapper);
    return bubble ? Math.round(bubble.getBoundingClientRect().width) : 0;
  });
  wrappers.forEach((wrapper, index) => {
    const bubbleWidth = widths[index];
    if (bubbleWidth > 0) {
      wrapper.style.setProperty("--llm-user-bubble-width", `${bubbleWidth}px`);
    } else {
      wrapper.style.removeProperty("--llm-user-bubble-width");
    }
  });
}

/** Legacy cumulative API token usage per conversation key for this UI session. */
const sessionTokenTotals = new Map<number, number>();
export type ContextUsageSnapshot = {
  contextTokens: number;
  contextWindow?: number;
  inputLimitSource?: ModelInputTokenLimitSource;
  contextWindowIsAuthoritative?: boolean;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheMissTokens?: number;
  cacheHitRatio?: number;
  cacheProvider?: string;
  estimated?: boolean;
  source?: "estimated" | "provider" | "persisted";
};
const contextUsageSnapshots = new Map<number, ContextUsageSnapshot>();
function setContextUsageSnapshot(
  conversationKey: number,
  snapshot: ContextUsageSnapshot,
): ContextUsageSnapshot {
  const normalized: ContextUsageSnapshot = {
    contextTokens: Math.max(0, Math.floor(Number(snapshot.contextTokens) || 0)),
    contextWindow:
      Number.isFinite(Number(snapshot.contextWindow)) &&
      Number(snapshot.contextWindow) > 0
        ? Math.floor(Number(snapshot.contextWindow))
        : undefined,
    inputLimitSource: snapshot.inputLimitSource,
    contextWindowIsAuthoritative:
      snapshot.contextWindowIsAuthoritative === true,
    cacheReadTokens:
      Number.isFinite(Number(snapshot.cacheReadTokens)) &&
      Number(snapshot.cacheReadTokens) > 0
        ? Math.floor(Number(snapshot.cacheReadTokens))
        : undefined,
    cacheWriteTokens:
      Number.isFinite(Number(snapshot.cacheWriteTokens)) &&
      Number(snapshot.cacheWriteTokens) > 0
        ? Math.floor(Number(snapshot.cacheWriteTokens))
        : undefined,
    cacheMissTokens:
      Number.isFinite(Number(snapshot.cacheMissTokens)) &&
      Number(snapshot.cacheMissTokens) > 0
        ? Math.floor(Number(snapshot.cacheMissTokens))
        : undefined,
    cacheHitRatio:
      Number.isFinite(Number(snapshot.cacheHitRatio)) &&
      Number(snapshot.cacheHitRatio) >= 0
        ? Math.max(0, Math.min(1, Number(snapshot.cacheHitRatio)))
        : undefined,
    cacheProvider:
      typeof snapshot.cacheProvider === "string" &&
      snapshot.cacheProvider.trim()
        ? snapshot.cacheProvider.trim()
        : undefined,
    estimated: snapshot.estimated !== false,
    source: snapshot.source || "estimated",
  };
  contextUsageSnapshots.set(conversationKey, normalized);
  return normalized;
}

function renderContextUsageSnapshot(
  body: Element,
  tokenUsageEl: HTMLElement | null,
  snapshot?: ContextUsageSnapshot,
): void {
  if (!tokenUsageEl) return;
  setTokenUsage(
    tokenUsageEl,
    snapshot?.contextTokens || 0,
    snapshot?.contextWindow,
    body.querySelector("#llm-context-gauge") as HTMLElement | null,
    {
      estimated: snapshot?.estimated !== false,
      cacheReadTokens: snapshot?.cacheReadTokens,
      cacheWriteTokens: snapshot?.cacheWriteTokens,
      cacheMissTokens: snapshot?.cacheMissTokens,
      cacheHitRatio: snapshot?.cacheHitRatio,
      cacheProvider: snapshot?.cacheProvider,
    },
  );
}

/**
 * Last display estimate per conversation. Every full render recomputes the
 * gauge, and the estimate walks the whole history (and, above the soft limit,
 * drops messages one by one), so switching back to a long conversation paid
 * for it again although nothing had changed. The cap result depends only on
 * the history messages and the resolved limit, so the key holds both.
 */
const historyContextUsageEstimates = new Map<
  number,
  { signature: string; snapshot: ContextUsageSnapshot | undefined }
>();
const HISTORY_CONTEXT_USAGE_ESTIMATE_LIMIT = 64;

function buildHistoryContextUsageSignature(
  history: Message[],
  limitTokens: number,
  limitSource: ModelInputTokenLimitSource,
): string {
  let totalTextLength = 0;
  for (const message of history) totalTextLength += message.text?.length || 0;
  const last = history[history.length - 1];
  return [
    limitTokens,
    limitSource,
    history.length,
    history[0]?.timestamp ?? "",
    last?.timestamp ?? "",
    last?.role ?? "",
    last?.text?.length ?? 0,
    totalTextLength,
  ].join("\u0000");
}

function estimateHistoryContextUsageSnapshot(
  item: Zotero.Item,
  history: Message[],
  surface?: SelectionSurface,
  conversationKey?: number,
): ContextUsageSnapshot | undefined {
  if (!history.length) return undefined;
  history = modelWindowOf(history);
  const effectiveRequestConfig = resolveEffectiveRequestConfig({
    item,
    surface,
  });
  const modelName = effectiveRequestConfig.model || "";
  const inputTokenCap = effectiveRequestConfig.advanced?.inputTokenCap;
  const identity = {
    apiBase: effectiveRequestConfig.apiBase,
    protocol: effectiveRequestConfig.providerProtocol,
    authMode: effectiveRequestConfig.authMode,
    profileOverride: effectiveRequestConfig.advanced?.profileOverride,
  };
  let signature = "";
  if (typeof conversationKey === "number") {
    const resolvedLimit = resolveModelInputTokenLimit(
      modelName,
      inputTokenCap,
      identity,
    );
    signature = buildHistoryContextUsageSignature(
      history,
      resolvedLimit.limitTokens,
      resolvedLimit.source,
    );
    const cached = historyContextUsageEstimates.get(conversationKey);
    if (cached && cached.signature === signature) {
      return cached.snapshot ? { ...cached.snapshot } : undefined;
    }
  }
  const messages = buildLLMHistoryMessages(history);
  const inputCap = applyModelInputTokenCap(
    messages,
    modelName,
    inputTokenCap,
    identity,
  );
  const snapshot: ContextUsageSnapshot | undefined =
    inputCap.estimatedAfterTokens <= 0
      ? undefined
      : {
          contextTokens: inputCap.estimatedAfterTokens,
          contextWindow: inputCap.limitTokens,
          inputLimitSource: inputCap.limitSource,
          estimated: true,
          source: "estimated",
        };
  if (typeof conversationKey === "number") {
    historyContextUsageEstimates.delete(conversationKey);
    if (
      historyContextUsageEstimates.size >= HISTORY_CONTEXT_USAGE_ESTIMATE_LIMIT
    ) {
      const oldest = historyContextUsageEstimates.keys().next().value;
      if (oldest !== undefined) historyContextUsageEstimates.delete(oldest);
    }
    historyContextUsageEstimates.set(conversationKey, {
      signature,
      snapshot: snapshot ? { ...snapshot } : undefined,
    });
  }
  return snapshot;
}

export function refreshActiveConversationPanels(
  conversationKey?: number,
): void {
  for (const [body, getItem] of activeContextPanels) {
    if (!isLivePanelBody(body)) {
      unregisterContextPanel(body);
      continue;
    }
    const item = getItem();
    if (!item) continue;
    if (
      conversationKey !== undefined &&
      getConversationKey(item) !== conversationKey
    )
      continue;
    refreshChat(body, item);
  }
}

// A figure an answer recorded on another computer is found in the
// background (answerFigureResolver.ts); the answers that place recorded
// figures are updated in place, and only those whose figures changed redraw.
onAnswerFigureResolved(() => redrawAnswersWithRecordedFigures());

/**
 * Redraws, in every open panel (or only the panels of one conversation),
 * the answers that place recorded figures (or only the one given).
 */
function redrawAnswersWithRecordedFigures(only?: {
  conversationKey: number;
  message: Message;
}): void {
  for (const [body, getItem] of activeContextPanels) {
    if (!isLivePanelBody(body)) continue;
    const item = getItem();
    if (!item) continue;
    const conversationKey = getConversationKey(item);
    if (only && only.conversationKey !== conversationKey) continue;
    const messages = new Set(
      only
        ? [only.message]
        : (chatHistory.get(conversationKey) || []).filter(
            (message) =>
              message.role === "assistant" && message.figureRecipes?.length,
          ),
    );
    if (messages.size) {
      refreshConversationPanels(body, item, {
        chatOptions: { rerenderAssistantMessages: messages },
      });
    }
  }
}

// Saved model providers changed (Settings). Each open panel syncs its model
// controls; chats rebuild only when the runtime model entries they render
// with changed. See modelProviderPanelSync.ts.
const modelProviderGroupsPanelSync = createModelProviderGroupsPanelSync({
  listPanels: () => activeContextPanels.keys(),
  readModelEntriesSignature: () => JSON.stringify(getAvailableModelEntries()),
  refreshAllPanels: () => refreshActiveConversationPanels(),
});

/** Register a panel's light model-control sync for provider changes. */
export const registerContextPanelModelSync =
  modelProviderGroupsPanelSync.register;

subscribeModelProviderGroups(
  modelProviderGroupsPanelSync.onModelProviderGroupsChanged,
);

// The one writer of a past chat the agent attached (past_chat_attach): the
// in-memory user message gets the chip, then its row is saved.
setPastChatAttachHandler(
  createPastChatAttachHandler({
    getHistory: (conversationKey) => chatHistory.get(conversationKey),
    isTemporaryConversation: (conversationKey) =>
      isEphemeralConversationKey(conversationKey) ||
      webChatIsolatedConversationKeys.has(conversationKey),
    persistUserMessage: (request, message) =>
      updateStoredLatestUserMessageByConversation(
        request.conversationKey,
        toStoredUserRowPatch(message),
        request.conversationSystem,
        { expectedTimestamp: request.userMessageTimestamp },
      ),
    refreshConversation: (conversationKey) =>
      refreshActiveConversationPanels(conversationKey),
  }),
);

function accumulateSessionTokens(
  conversationKey: number,
  delta: number,
): number {
  const prev = sessionTokenTotals.get(conversationKey) ?? 0;
  const next = prev + delta;
  sessionTokenTotals.set(conversationKey, next);
  return next;
}

export function persistChatScrollSnapshot(
  item: Zotero.Item,
  chatBox: HTMLDivElement,
): void {
  persistChatScrollSnapshotForConversationKey(
    getConversationKey(item),
    chatBox,
  );
}

export function requestChatScrollFollowBottom(
  body: Element,
  item: Zotero.Item,
  chatBox: HTMLDivElement,
): void {
  const conversationKey = getConversationKey(item);
  setFollowBottomChatScrollSnapshot(conversationKey, chatBox);
  scheduleChatScrollReconciliation(conversationKey, chatBox);
}

async function loadStoredConversationByKey(
  conversationKey: number,
  limit: number,
  conversationSystem?: ConversationSystem | null,
): Promise<StoredChatMessage[]> {
  const storageSystem = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  if (!storageSystem) return [];
  return conversationRepository.loadMessages({
    system: storageSystem,
    conversationKey,
    limit,
  });
}

/** Attachment refs of a stored conversation whose runtime is looked up. */
async function reconcileStoredConversationAttachmentRefs(
  conversationKey: number,
  conversationSystem: ConversationSystem | null | undefined,
  expectedGeneration?: number,
): Promise<void> {
  const system = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  // A conversation whose runtime is unknown has no readable rows; leaving
  // its refs alone keeps its files.
  if (!system) return;
  await reconcileConversationAttachmentRefs(
    { system, conversationKey },
    expectedGeneration,
  );
}

async function loadConversationForkLinkCache(
  conversationKey: number,
  expectedGeneration = getConversationWriteGeneration(conversationKey),
): Promise<void> {
  try {
    const link = await getConversationForkLink(conversationKey);
    if (
      pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
      isConversationKeyRetiredInMemory(conversationKey) ||
      areConversationWritesFrozen(conversationKey) ||
      !isConversationWriteGenerationCurrent(conversationKey, expectedGeneration)
    ) {
      conversationForkLinks.delete(conversationKey);
      return;
    }
    if (link) {
      conversationForkLinks.set(conversationKey, link);
    } else {
      conversationForkLinks.delete(conversationKey);
    }
  } catch (err) {
    conversationForkLinks.delete(conversationKey);
    appLogger.warn("LLM: Failed to load conversation fork link", err);
  }
}

/**
 * Writes a user row through its system's store. Without `options` the write
 * targets the conversation's latest user row; with an expected timestamp it
 * targets that row only and writes nothing when the row is gone.
 */
async function updateStoredLatestUserMessageByConversationUnlocked(
  conversationKey: number,
  message: Parameters<typeof updateStoredLatestUserMessage>[1] & {
    conversationGeneration?: number;
  },
  conversationSystem?: ConversationSystem | null,
  options?: UpdateLatestUserMessageOptions,
): Promise<void> {
  // A temporary side chat's key (reserved band) is never persisted.
  if (isEphemeralConversationKey(conversationKey)) return;
  const expectedGeneration = Number(
    (message as StoredChatMessage).conversationGeneration,
  );
  if (
    Number.isFinite(expectedGeneration) &&
    !isConversationWriteGenerationCurrent(conversationKey, expectedGeneration)
  ) {
    return;
  }
  if (areConversationWritesFrozen(conversationKey)) return;
  const storageSystem = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  if (!storageSystem) return;
  let written: boolean;
  switch (storageSystem) {
    case "claude_code":
      written = await updateLatestClaudeConversationUserMessageWithinWriteLock(
        conversationKey,
        message,
        options,
      );
      break;
    case "codex":
      written = await updateLatestCodexUserMessage(
        conversationKey,
        message,
        options,
      );
      break;
    case "antigravity":
      written =
        await updateLatestAntigravityConversationUserMessageWithinWriteLock(
          conversationKey,
          message,
          options,
        );
      break;
    case "upstream":
      written = await updateStoredLatestUserMessage(
        conversationKey,
        message,
        options,
      );
      break;
    default:
      return assertNeverConversationSystem(storageSystem);
  }
  if (!written && options?.expectedTimestamp !== undefined) {
    // The row is gone (for example, the turn was deleted), so nothing was
    // written. Not an error for the caller, but worth a trace.
    appLogger.warn("LLM: The user row to rewrite is gone; nothing written", {
      conversationKey,
      expectedTimestamp: options.expectedTimestamp,
    });
  }
}

async function publishPersistedPlanDocumentIfPresent(params: {
  conversationKey: number;
  text?: string;
  timestamp?: number;
  agentRunId?: string;
  documentId?: string;
  planDocumentId?: string;
}): Promise<void> {
  if (isEphemeralConversationKey(params.conversationKey)) return;
  const visibleMarkdown = params.text || "";
  if (!visibleMarkdown) return;
  const document = await deliverPendingPlanDocumentMessage({
    conversationKey: params.conversationKey,
    visibleMarkdown,
    messageTimestamp: Number.isFinite(Number(params.timestamp))
      ? Math.floor(Number(params.timestamp))
      : Date.now(),
    documentId: params.documentId || params.planDocumentId,
    // Announce before the delivered mark commits: a failure here leaves the
    // outbox entry pending, so the next first load repairs the trace.
    beforeDelivered: (pending) =>
      announceFinalizedMaterialForRun(params.agentRunId, pending),
  });
  if (!document) return;
  // Delivery is what announces the finalized material. Refresh this
  // conversation's views once it is durable, so the trace paints the material
  // row, without rebuilding unrelated chats that the user may be reading.
  refreshActiveConversationPanels(params.conversationKey);
}

/**
 * Record the material a delivered document finalized on its own run trace.
 *
 * External backends run their tools through the MCP surface, which journals
 * provider activity rather than runtime tool results, so this host-side
 * publication is the only `material_finalized` a Codex or Claude native run
 * ever gets. The original runtime emits its own, so the append is skipped
 * when the run already announced this document.
 */
async function announceFinalizedMaterialForRun(
  agentRunId: string | undefined,
  document: PlanDocument,
): Promise<void> {
  const runId = agentRunId?.trim();
  if (!runId) return;
  const persistedTrace = await getAgentRunTrace(runId);
  if (
    persistedTrace.events.some(
      (entry) =>
        entry.payload.type === "material_finalized" &&
        entry.payload.materialRef.documentId === document.documentId,
    )
  ) {
    return;
  }
  const materialRef = materialRefFromDocument(document);
  // The stage goes in first, immediately before the event it describes, as
  // every other producer emits it: a run that already carries stages is one
  // the compatibility projection leaves alone, so an unbracketed material
  // here would simply never show as generated work.
  const appended = [
    await appendAgentRunEventAfterLatest(
      runId,
      buildAgentStageEvent({
        stage: "generation",
        status: "completed",
        materialRef,
      }),
    ),
    await appendAgentRunEventAfterLatest(runId, {
      type: "material_finalized" as const,
      materialRef,
      materialKind: document.version === 2 ? document.documentKind : undefined,
      materialTitle: document.title,
    }),
  ];
  const cached = agentRunTraceCache.get(runId) || [];
  const added = appended.filter(
    (record) => !cached.some((entry) => entry.seq === record.seq),
  );
  if (added.length) agentRunTraceCache.set(runId, [...cached, ...added]);
}

/**
 * Writes an assistant row through its system's store. Without `options` the
 * write targets the conversation's latest assistant row; with an expected
 * timestamp it targets that row only and writes nothing when the row is gone.
 * Returns whether a row was written.
 */
async function updateStoredLatestAssistantMessageByConversationUnlocked(
  conversationKey: number,
  message: Parameters<typeof updateStoredLatestAssistantMessage>[1] &
    Pick<StoredChatMessage, "documentId" | "planDocumentId"> & {
      conversationGeneration?: number;
    },
  conversationSystem?: ConversationSystem | null,
  options?: UpdateLatestAssistantMessageOptions,
): Promise<boolean> {
  // A temporary side chat's key (reserved band) is never persisted.
  if (isEphemeralConversationKey(conversationKey)) return false;
  const expectedGeneration = Number(
    (message as StoredChatMessage).conversationGeneration,
  );
  if (
    Number.isFinite(expectedGeneration) &&
    !isConversationWriteGenerationCurrent(conversationKey, expectedGeneration)
  ) {
    return false;
  }
  if (areConversationWritesFrozen(conversationKey)) return false;
  const storageSystem = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  if (!storageSystem) return false;
  message = await withAnswerFigureRecipes(conversationKey, message);
  const withContextUsage = () => {
    const latestContextSnapshot = contextUsageSnapshots.get(conversationKey);
    return {
      ...message,
      contextTokens:
        Number.isFinite(Number(message.contextTokens)) &&
        Number(message.contextTokens) > 0
          ? Math.floor(Number(message.contextTokens))
          : latestContextSnapshot?.contextTokens,
      contextWindow:
        Number.isFinite(Number(message.contextWindow)) &&
        Number(message.contextWindow) > 0
          ? Math.floor(Number(message.contextWindow))
          : latestContextSnapshot?.contextWindow,
    };
  };
  let written: boolean;
  switch (storageSystem) {
    case "claude_code":
      written =
        await updateLatestClaudeConversationAssistantMessageWithinWriteLock(
          conversationKey,
          withContextUsage(),
          options,
        );
      break;
    case "codex":
      written = await updateLatestCodexAssistantMessage(
        conversationKey,
        withContextUsage(),
        options,
      );
      break;
    case "antigravity":
      written =
        await updateLatestAntigravityConversationAssistantMessageWithinWriteLock(
          conversationKey,
          withContextUsage(),
          options,
        );
      break;
    case "upstream":
      written = await updateStoredLatestAssistantMessage(
        conversationKey,
        message,
        options,
      );
      break;
    default:
      return assertNeverConversationSystem(storageSystem);
  }
  if (!written && options?.expectedTimestamp !== undefined) {
    // The row is gone (for example, the turn was deleted), so nothing was
    // written, and there is no answer to publish a plan document for.
    appLogger.warn(
      "LLM: The assistant row to rewrite is gone; nothing written",
      { conversationKey, expectedTimestamp: options.expectedTimestamp },
    );
    return false;
  }
  await publishPersistedPlanDocumentIfPresent({
    conversationKey,
    text: message.text,
    timestamp: message.timestamp,
    agentRunId: message.agentRunId,
    documentId: message.documentId,
    planDocumentId: message.planDocumentId,
  });
  return written;
}

async function updateStoredLatestUserMessageByConversation(
  conversationKey: number,
  message: Parameters<typeof updateStoredLatestUserMessage>[1] & {
    conversationGeneration?: number;
  },
  conversationSystem?: ConversationSystem | null,
  options?: UpdateLatestUserMessageOptions,
): Promise<void> {
  await withConversationWriteLock(conversationKey, () =>
    updateStoredLatestUserMessageByConversationUnlocked(
      conversationKey,
      message,
      conversationSystem,
      options,
    ),
  );
}

async function updateStoredLatestAssistantMessageByConversation(
  conversationKey: number,
  message: Parameters<typeof updateStoredLatestAssistantMessage>[1] & {
    conversationGeneration?: number;
  },
  conversationSystem?: ConversationSystem | null,
  options?: UpdateLatestAssistantMessageOptions,
): Promise<boolean> {
  return withConversationWriteLock(conversationKey, () =>
    updateStoredLatestAssistantMessageByConversationUnlocked(
      conversationKey,
      message,
      conversationSystem,
      options,
    ),
  );
}

/**
 * Saves quote locations the display gate verified into one stored assistant
 * row, through the conversation's own store. Only that row's quote citations
 * change. Nothing is written when the conversation's write generation moved
 * since the gate pass, when its writes are frozen, or when it is being
 * deleted. Returns whether a row was written.
 */
export async function updateStoredAssistantQuoteLocations(
  request: QuoteLocationWriteRequest,
): Promise<boolean> {
  const conversationKey = Math.floor(Number(request.conversationKey));
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return false;
  if (!request.writes.length) return false;
  // A temporary side chat's key (reserved band) is never persisted.
  if (isEphemeralConversationKey(conversationKey)) return false;
  return withConversationWriteLock(conversationKey, async () => {
    if (
      !isConversationWriteGenerationCurrent(
        conversationKey,
        request.expectedGeneration,
      ) ||
      areConversationWritesFrozen(conversationKey) ||
      pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
      isConversationKeyRetiredInMemory(conversationKey)
    ) {
      return false;
    }
    const storageSystem = resolveConversationStorageSystem({
      conversationKey,
    });
    if (!storageSystem) return false;
    const target = {
      timestamp: request.timestamp,
      messageId: request.messageId,
    };
    switch (storageSystem) {
      case "claude_code":
        return updateClaudeAssistantMessageQuoteLocations(
          conversationKey,
          target,
          request.writes,
        );
      case "codex":
        return updateCodexAssistantMessageQuoteLocations(
          conversationKey,
          target,
          request.writes,
        );
      case "antigravity":
        return antigravityConversationStore.updateAssistantMessageQuoteLocations(
          conversationKey,
          target,
          request.writes,
        );
      case "upstream":
        return updateStoredAssistantMessageQuoteLocations(
          conversationKey,
          target,
          request.writes,
        );
      default:
        return assertNeverConversationSystem(storageSystem);
    }
  });
}

/** Whether the conversation's store holds an assistant row at `timestamp`. */
async function isAssistantRowStored(
  conversationKey: number,
  timestamp: number,
  conversationSystem?: ConversationSystem | null,
): Promise<boolean> {
  const storageSystem = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  if (!storageSystem) return false;
  const latest = await loadStoredConversationByKey(
    conversationKey,
    4,
    storageSystem,
  );
  return latest.some(
    (row) => row.role === "assistant" && row.timestamp === timestamp,
  );
}

/**
 * The answer with a recipe for each figure its text places, so that any
 * computer can show them without this computer's agent traces. Every
 * runtime's answer is saved through persistConversationMessage or
 * updateStoredLatestAssistantMessageByConversationUnlocked, which call this.
 * A figure is taken from this conversation's runs (in memory, else as
 * recorded), or from the recipe an earlier answer recorded for it.
 */
async function withAnswerFigureRecipes<
  T extends {
    role?: string;
    text?: string;
    timestamp?: number;
    agentRunId?: string;
    figureRecipes?: AnswerFigureRecipe[];
  },
>(conversationKey: number, message: T): Promise<T> {
  if (message.role && message.role !== "assistant") return message;
  const text = message.text || "";
  const history = chatHistory.get(conversationKey) || [];
  // The shown message is the same answer as the row: it keeps the recipes
  // the row records, so what this computer copies, saves, and records next
  // agrees with what the other computers read. Its run decides first.
  const assistants = history.filter((entry) => entry.role === "assistant");
  const shown =
    (message.agentRunId &&
      assistants.find((entry) => entry.agentRunId === message.agentRunId)) ||
    (Number.isFinite(message.timestamp)
      ? [...assistants]
          .reverse()
          .find((entry) => entry.timestamp === message.timestamp)
      : undefined);
  let figureRecipes: AnswerFigureRecipe[] | undefined;
  if (text.includes("[[figure:")) {
    const ids = answerFigureTokenIds(text);
    let run = shown
      ? answerFiguresOfRun(shown)
      : (new Map() as AnswerFigureIndex);
    const runId = message.agentRunId || shown?.agentRunId;
    if (runId && ids.some((id) => !run.has(id))) {
      try {
        const recorded = await readRunAnswerFigures(runId);
        if (recorded.size) run = new Map([...recorded, ...run]);
      } catch (err) {
        appLogger.warn("LLM: Failed to read the run's figures", err);
      }
    }
    let conversation = getConversationAnswerFigures(history);
    if (ids.some((id) => !run.has(id) && !conversation.has(id))) {
      try {
        const recorded = await readConversationAnswerFigures(conversationKey);
        if (recorded.size)
          conversation = new Map([...recorded, ...conversation]);
      } catch (err) {
        appLogger.warn("LLM: Failed to read the conversation's figures", err);
      }
    }
    // After the run: the answer's own recipes (a continued answer keeps the
    // figures it already placed), then those of the messages before it.
    const before = shown ? history.slice(0, history.indexOf(shown)) : history;
    const earlier = new Map<string, AnswerFigureRecipe>();
    for (const entry of before)
      for (const recipe of entry.figureRecipes || [])
        earlier.set(recipe.figureId, recipe);
    for (const recipe of [
      ...(shown?.figureRecipes || []),
      ...(message.figureRecipes || []),
    ])
      earlier.set(recipe.figureId, recipe);
    const found = normalizeAnswerFigureRecipes(
      answerFigureRecipesForText(text, { run, earlier, conversation }),
    );
    figureRecipes = found.length ? found : undefined;
  }
  if (
    shown &&
    JSON.stringify(shown.figureRecipes || null) !==
      JSON.stringify(figureRecipes || null)
  ) {
    shown.figureRecipes = figureRecipes;
    // An answer drawn before its recipes were known is drawn again.
    redrawAnswersWithRecordedFigures({ conversationKey, message: shown });
  }
  const { figureRecipes: _previous, ...rest } = message;
  return (figureRecipes ? { ...rest, figureRecipes } : rest) as T;
}

/**
 * Appends one message row and runs the store upkeep after it. A failure is
 * logged and swallowed, unless `options.rethrow` asks for it to propagate
 * (the completed answer's save, which handles its own failures).
 */
async function persistConversationMessage(
  conversationKey: number,
  message: StoredChatMessage,
  conversationSystem?: ConversationSystem | null,
  options: { rethrow?: boolean } = {},
): Promise<void> {
  // A temporary side chat's key (reserved band) is never persisted.
  if (isEphemeralConversationKey(conversationKey)) return;
  try {
    if (message.generatedImages?.length) {
      message = {
        ...message,
        generatedImages: await keepGeneratedImageFiles(message.generatedImages),
      };
    }
    message = await withAnswerFigureRecipes(conversationKey, message);
    const expectedGeneration = Number(message.conversationGeneration);
    if (
      Number.isFinite(expectedGeneration) &&
      !isConversationWriteGenerationCurrent(conversationKey, expectedGeneration)
    ) {
      return;
    }
    if (areConversationWritesFrozen(conversationKey)) return;
    await withConversationWriteLock(conversationKey, async () => {
      if (
        (Number.isFinite(expectedGeneration) &&
          !isConversationWriteGenerationCurrent(
            conversationKey,
            expectedGeneration,
          )) ||
        areConversationWritesFrozen(conversationKey)
      ) {
        return;
      }
      const storageSystem = resolveConversationStorageSystem({
        conversationKey,
        conversationSystem,
      });
      if (!storageSystem) return;
      switch (storageSystem) {
        case "claude_code":
          await appendClaudeConversationMessageWithinWriteLock(
            conversationKey,
            message,
            undefined,
          );
          break;
        case "codex":
          await appendCodexMessage(conversationKey, message, undefined);
          break;
        case "antigravity":
          await appendAntigravityConversationMessageWithinWriteLock(
            conversationKey,
            message,
            undefined,
          );
          break;
        case "upstream":
          await appendStoredMessage(conversationKey, message, undefined);
          break;
        default:
          assertNeverConversationSystem(storageSystem);
      }
      if (message.role === "assistant") {
        await publishPersistedPlanDocumentIfPresent({
          conversationKey,
          text: message.text,
          timestamp: message.timestamp,
          agentRunId: message.agentRunId,
          documentId: message.documentId,
          planDocumentId: message.planDocumentId,
        });
      }
      await reconcileConversationAttachmentRefs(
        { system: storageSystem, conversationKey },
        expectedGeneration,
      );
    });
  } catch (err) {
    appLogger.warn("LLM: Failed to persist chat message", err);
    if (options.rethrow) throw err;
  }
}

/**
 * Stores finished turns, in order, in a conversation the panel is about to
 * open (Inline Ask's Continue in sidebar), through the same store routing
 * and upkeep as a sent message. Throws on the first row that fails.
 */
export async function persistSeededConversationMessages(
  conversationKey: number,
  messages: readonly StoredChatMessage[],
  conversationSystem: ConversationSystem,
): Promise<void> {
  for (const message of messages) {
    await persistConversationMessage(
      conversationKey,
      message,
      conversationSystem,
      { rethrow: true },
    );
  }
}

function normalizeStoredPaperContextRoutes(params: {
  paperContexts?: PaperContextRef[];
  pdfPaperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
}): {
  paperContexts: PaperContextRef[];
  pdfPaperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
} {
  const allPaperContexts = normalizePaperContexts(params.paperContexts);
  const allFullTextPaperContexts = normalizePaperContexts(
    params.fullTextPaperContexts,
  );
  const pdfPaperContexts = normalizePaperContexts([
    ...(params.pdfPaperContexts || []),
    ...allPaperContexts.filter((paper) => paper.contentSourceMode === "pdf"),
    ...allFullTextPaperContexts.filter(
      (paper) => paper.contentSourceMode === "pdf",
    ),
  ]).map((paper) => ({ ...paper, contentSourceMode: "pdf" as const }));
  const pdfKeys = new Set(
    pdfPaperContexts.map((paper) => completePaperContextKey(paper)),
  );
  const fullTextPaperContexts = allFullTextPaperContexts.filter(
    (paper) => !pdfKeys.has(completePaperContextKey(paper)),
  );
  const fullTextKeys = new Set(
    fullTextPaperContexts.map((paper) => completePaperContextKey(paper)),
  );
  return {
    paperContexts: allPaperContexts.filter((paper) => {
      const key = completePaperContextKey(paper);
      return !pdfKeys.has(key) && !fullTextKeys.has(key);
    }),
    pdfPaperContexts,
    fullTextPaperContexts,
  };
}

function getMessageDisplayPaperContexts(
  message: Pick<
    Message,
    "paperContexts" | "pdfPaperContexts" | "fullTextPaperContexts"
  >,
): PaperContextRef[] {
  return normalizePaperContexts([
    ...(message.paperContexts || []),
    ...(message.fullTextPaperContexts || []),
    ...(message.pdfPaperContexts || []),
  ]);
}

type ConversationComposeContextSnapshot = {
  paperContexts: PaperContextRef[];
  collectionContexts: CollectionContextRef[];
  tagContexts: TagContextRef[];
};

function toContinuationPaperContext(
  paperContext: PaperContextRef,
): PaperContextRef {
  const { contentSourceMode: _consumedSourceMode, ...identity } = paperContext;
  return identity;
}

function deriveConversationComposeContextSnapshot(
  conversationKey: number,
  messages: Message[],
  autoLoadedPaperContext?: PaperContextRef | null,
): ConversationComposeContextSnapshot {
  const latestUserMessage = [
    ...filterMessagesInPendingTurns(conversationKey, messages),
  ]
    .reverse()
    .find((message) => message.role === "user");
  if (!latestUserMessage) {
    return { paperContexts: [], collectionContexts: [], tagContexts: [] };
  }
  const autoPaperKey = autoLoadedPaperContext
    ? completePaperContextKey(autoLoadedPaperContext)
    : "";
  const paperContexts = getMessageDisplayPaperContexts(latestUserMessage)
    .filter(
      (paperContext) => completePaperContextKey(paperContext) !== autoPaperKey,
    )
    .map(toContinuationPaperContext);
  return {
    paperContexts,
    collectionContexts: normalizeCollectionContexts(
      latestUserMessage.selectedCollectionContexts,
    ),
    tagContexts: normalizeTagContexts(latestUserMessage.selectedTagContexts),
  };
}

function clearPaperContinuationOverrides(itemId: number): void {
  composeContextStore.paperSendModes.clearOwner(itemId);
  composeContextStore.paperSourceModes.clearOwner(itemId);
}

export function restoreConversationComposeContext(item: Zotero.Item): boolean {
  const conversationKey = getConversationKey(item);
  const itemId = Math.floor(Number(item.id || 0));
  if (
    conversationKey <= 0 ||
    itemId <= 0 ||
    !loadedConversationKeys.has(conversationKey) ||
    composeContextStore.initializedConversations.has(conversationKey)
  ) {
    return false;
  }
  if (
    composeContextStore.papers.has(itemId) ||
    composeContextStore.collections.has(itemId) ||
    composeContextStore.tags.has(itemId)
  ) {
    composeContextStore.initializedConversations.mark(conversationKey);
    return false;
  }

  const snapshot = deriveConversationComposeContextSnapshot(
    conversationKey,
    chatHistory.get(conversationKey) || [],
    resolveAutoLoadedPaperContextForItem(item),
  );
  composeContextStore.papers.replace(itemId, snapshot.paperContexts);
  composeContextStore.collections.replace(itemId, snapshot.collectionContexts);
  composeContextStore.tags.replace(itemId, snapshot.tagContexts);
  clearPaperContinuationOverrides(itemId);
  composeContextStore.initializedConversations.mark(conversationKey);

  for (const [body, getItem] of activeContextPanels) {
    const activeItem = getItem();
    if (!activeItem || getConversationKey(activeItem) !== conversationKey) {
      continue;
    }
    activeContextPanelStateSync.get(body)?.();
  }
  return true;
}

/**
 * A stored conversation's messages for display only (the window's side
 * panel shows a past chat read-only): no provisioning, no selection or
 * scope writes, no document outbox, and nothing put in chatHistory.
 */
export async function loadConversationMessagesForReadOnlyView(
  conversationKey: number,
  conversationSystem?: ConversationSystem | null,
): Promise<Message[]> {
  const stored = await loadStoredConversationByKey(
    conversationKey,
    RECENT_MESSAGE_WINDOW,
    conversationSystem,
  );
  const messages = stored.map((message) => toPanelMessage(message));
  await refreshAttachedConversationChecks(messages);
  return messages;
}

/**
 * Every message of a conversation the panel has open, for an export of the
 * whole chat. The panel holds only the newest window in memory, so a longer
 * chat's older messages are read from the store and put in front of it. The
 * loaded messages are returned as they are, so an answer still being written
 * is exported exactly as an export of a short chat would.
 */
export async function loadWholeConversationHistory(
  conversationKey: number,
  conversationSystem?: ConversationSystem | null,
): Promise<Message[]> {
  const loaded = chatHistory.get(conversationKey) || [];
  const earlier = getEarlierMessagesState(loaded);
  if (earlier === "none" || earlier === "start") return loaded;
  const system = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem,
  });
  if (!system) return loaded;
  const stored = await conversationRepository.loadAllMessages({
    system,
    conversationKey,
  });
  const oldest = loaded[0];
  const sameMessage = (message: StoredChatMessage) =>
    oldest.id && message.id
      ? message.id === oldest.id
      : message.role === oldest.role && message.timestamp === oldest.timestamp;
  const boundary = stored.findIndex(sameMessage);
  // The loaded list no longer lines up with the store (a turn was just
  // removed): what is loaded is still a correct export of what is shown.
  if (boundary <= 0) return loaded;
  return [
    ...stored.slice(0, boundary).map((message) => toPanelMessage(message)),
    ...loaded,
  ];
}

/**
 * Fills in what a window of stored messages needs before the panel shows it:
 * the documents its answers own, and quote locations that still hold.
 */
async function completeStoredMessagesForPanel(
  conversationKey: number,
  storedMessages: StoredChatMessage[],
): Promise<void> {
  const ownerlessAssistantMessages = storedMessages.filter(
    (storedMessage) =>
      storedMessage.role === "assistant" &&
      !storedMessage.documentId &&
      Number.isFinite(storedMessage.timestamp),
  );
  if (ownerlessAssistantMessages.length) {
    // One query for the conversation instead of one per message.
    const documentIdsByTimestamp = await loadDocumentIdsForMessageOwners({
      conversationKey,
      sourceMessageTimestamps: ownerlessAssistantMessages.map((storedMessage) =>
        Math.floor(storedMessage.timestamp),
      ),
    });
    for (const storedMessage of ownerlessAssistantMessages) {
      storedMessage.documentId =
        documentIdsByTimestamp.get(Math.floor(storedMessage.timestamp)) ||
        undefined;
    }
  }
  // A saved quote location holds only while its PDF is the file it was
  // found in; drop the others in memory so the gate checks them again.
  await reconcilePersistedQuoteLocations(storedMessages);
}

/**
 * Reads the window of messages before the oldest loaded one and puts it in
 * front of the loaded list, for a reader who scrolled up to the top of a
 * long conversation. Does nothing when there is nothing older, when a read
 * is already running, or while a turn is running (a running turn holds
 * positions in the list).
 */
export async function loadEarlierConversationMessages(
  body: Element,
  item: Zotero.Item,
): Promise<void> {
  const conversationKey = getConversationKey(item);
  const history = chatHistory.get(conversationKey);
  if (!history || getEarlierMessagesState(history) !== "more") return;
  if (getPendingRequestId(conversationKey)) return;
  const oldest = history[0];
  const before = storedMessageCursorOf(oldest);
  const system = resolveConversationStorageSystem({
    conversationKey,
    conversationSystem: resolveConversationSystemForItem(item),
  });
  if (!before || !system) return;
  setEarlierMessagesLoading(history, true);
  syncEarlierMessagesLines(conversationKey);
  try {
    const stored = await conversationRepository.loadMessages({
      system,
      conversationKey,
      limit: RECENT_MESSAGE_WINDOW,
      before,
    });
    await completeStoredMessagesForPanel(conversationKey, stored);
    await refreshAttachedConversationChecks(stored);
    // The list was replaced, its start changed, or a turn began meanwhile:
    // the read no longer lines up with it.
    if (
      chatHistory.get(conversationKey) !== history ||
      history[0] !== oldest ||
      getPendingRequestId(conversationKey)
    ) {
      return;
    }
    const earlier = stored.map((message) => toPanelMessage(message));
    history.unshift(...earlier);
    noteWindowLoaded(history, stored.length, RECENT_MESSAGE_WINDOW);
    validateLoadedConversationQuoteMessages(earlier, conversationKey);
  } catch (err) {
    appLogger.warn("LLM: Failed to load earlier messages", err);
  } finally {
    setEarlierMessagesLoading(history, false);
    if (chatHistory.get(conversationKey) === history) {
      refreshConversationPanels(body, item);
    }
  }
}

/**
 * The line above the first message of a long conversation: shown while an
 * older window is being read, and at the first message once the reader has
 * scrolled all the way back. While older messages are still in the store it
 * keeps its place unseen, so showing it moves nothing on screen. A
 * conversation that fits in one window has no line.
 */
function syncEarlierMessagesLine(
  chatBox: HTMLDivElement,
  conversationKey: number,
): void {
  const history = chatHistory.get(conversationKey);
  const state = getEarlierMessagesState(history);
  const existing = chatBox.querySelector(
    ":scope > .llm-earlier-messages",
  ) as HTMLElement | null;
  if (state === "none") {
    if (existing) {
      withScrollGuard(chatBox, conversationKey, () => existing.remove());
    }
    return;
  }
  // "more" and "loading" are one line, unseen or seen.
  const content = state === "start" ? "start" : "loading";
  if (existing?.dataset.content === content) {
    existing.dataset.state = state;
    if (existing !== chatBox.firstElementChild) {
      chatBox.insertBefore(existing, chatBox.firstChild);
    }
    return;
  }
  const doc = chatBox.ownerDocument!;
  const line = doc.createElement("div") as HTMLDivElement;
  line.className = "llm-earlier-messages";
  line.dataset.state = state;
  line.dataset.content = content;
  line.setAttribute("role", "status");
  const leftRule = doc.createElement("span") as HTMLSpanElement;
  leftRule.className = "llm-earlier-messages-rule";
  const rightRule = doc.createElement("span") as HTMLSpanElement;
  rightRule.className = "llm-earlier-messages-rule";
  const middle = doc.createElement("span") as HTMLSpanElement;
  middle.className = "llm-earlier-messages-text";
  const label = doc.createElement("span") as HTMLSpanElement;
  middle.appendChild(label);
  if (content === "loading") {
    label.textContent = t("Loading earlier messages");
    const dots = doc.createElement("span") as HTMLSpanElement;
    dots.className = "llm-earlier-messages-dots";
    dots.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 3; index += 1) {
      dots.appendChild(doc.createElement("span"));
    }
    middle.appendChild(dots);
  } else {
    label.textContent = t("Start of chat");
    const firstTimestamp = Number(history?.[0]?.timestamp);
    if (Number.isFinite(firstTimestamp) && firstTimestamp > 0) {
      const date = doc.createElement("span") as HTMLSpanElement;
      date.className = "llm-earlier-messages-date";
      date.textContent = new Date(firstTimestamp).toLocaleDateString(
        undefined,
        { day: "numeric", month: "long", year: "numeric" },
      );
      middle.appendChild(date);
    }
  }
  line.append(leftRule, middle, rightRule);
  withScrollGuard(chatBox, conversationKey, () => {
    existing?.remove();
    chatBox.insertBefore(line, chatBox.firstChild);
  });
}

/** Brings the line up to date in every panel showing the conversation. */
function syncEarlierMessagesLines(conversationKey: number): void {
  for (const [body, getItem] of activeContextPanels) {
    const activeItem = getItem();
    if (!activeItem || getConversationKey(activeItem) !== conversationKey) {
      continue;
    }
    if (!isLiveDocument(body.ownerDocument)) continue;
    const chatBox = body.querySelector(
      "#llm-chat-box",
    ) as HTMLDivElement | null;
    if (chatBox) syncEarlierMessagesLine(chatBox, conversationKey);
  }
}

function toPanelMessage(message: StoredChatMessage): Message {
  const screenshotImages = Array.isArray(message.screenshotImages)
    ? message.screenshotImages.filter((entry) => Boolean(entry))
    : undefined;
  const attachments = Array.isArray(message.attachments)
    ? message.attachments.filter(
        (entry) =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof entry.id === "string" &&
          Boolean(entry.id.trim()) &&
          typeof entry.name === "string" &&
          Boolean(entry.name.trim()),
      )
    : undefined;
  const modelAttachments = Array.isArray(message.modelAttachments)
    ? message.modelAttachments.filter(
        (entry) =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof entry.id === "string" &&
          Boolean(entry.id.trim()) &&
          typeof entry.name === "string" &&
          Boolean(entry.name.trim()),
      )
    : undefined;
  const generatedImages = normalizeGeneratedChatImages(message.generatedImages);
  const selectedTextContexts = synthesizeSelectedTextContexts({
    selectedTextContexts: message.selectedTextContexts,
    selectedTexts: message.selectedTexts,
    legacySelectedText: message.selectedText,
    selectedTextSources: message.selectedTextSources,
    selectedTextPaperContexts: message.selectedTextPaperContexts,
    selectedTextNoteContexts: message.selectedTextNoteContexts,
    sanitizeText,
  });
  const selectedTexts = selectedTextContexts.map((context) => context.text);
  const selectedTextSources = selectedTextContexts.map(
    (context) => context.source,
  );
  const selectedTextPaperContexts = selectedTextContexts.map(
    (context) => context.paperContext,
  );
  const selectedTextNoteContexts = selectedTextContexts.map(
    (context) => context.noteContext,
  );
  const forcedSkillIds = normalizeForcedSkillIds(message.forcedSkillIds);
  const { paperContexts, pdfPaperContexts, fullTextPaperContexts } =
    normalizeStoredPaperContextRoutes(message);
  const selectedCollectionContexts = normalizeCollectionContexts(
    message.selectedCollectionContexts,
  );
  const selectedTagContexts = normalizeTagContexts(message.selectedTagContexts);
  const attachedConversations = normalizeAttachedConversations(
    message.attachedConversations,
  );
  return {
    // Preserve the immutable database row identity through the runtime
    // history model. Turn-deletion intents use this ID as the primary fence;
    // dropping it here forces every consumer back onto recyclable timestamps.
    id: message.id,
    // Its place in the chat's stored order: an older page is read from it.
    ...(message.syncId ? { syncId: message.syncId } : {}),
    ...(Number.isFinite(message.orderAt) ? { orderAt: message.orderAt } : {}),
    role: message.role,
    text: message.text,
    timestamp: message.timestamp,
    runMode: message.runMode,
    agentRunId: message.agentRunId,
    selectedText: selectedTexts[0] || message.selectedText,
    selectedTextExpanded: false,
    selectedTextContexts: selectedTextContexts.length
      ? selectedTextContexts
      : undefined,
    selectedTexts: selectedTexts.length ? selectedTexts : undefined,
    selectedTextSources: selectedTextSources.length
      ? selectedTextSources
      : undefined,
    selectedTextPaperContexts: selectedTextPaperContexts.some((entry) =>
      Boolean(entry),
    )
      ? selectedTextPaperContexts
      : undefined,
    selectedTextNoteContexts: selectedTextNoteContexts.some((entry) =>
      Boolean(entry),
    )
      ? selectedTextNoteContexts
      : undefined,
    forcedSkillIds: forcedSkillIds.length ? forcedSkillIds : undefined,
    selectedTextExpandedIndex: -1,
    paperContexts: paperContexts.length ? paperContexts : undefined,
    pdfPaperContexts: pdfPaperContexts.length ? pdfPaperContexts : undefined,
    fullTextPaperContexts: fullTextPaperContexts.length
      ? fullTextPaperContexts
      : undefined,
    selectedCollectionContexts: selectedCollectionContexts.length
      ? selectedCollectionContexts
      : undefined,
    selectedTagContexts: selectedTagContexts.length
      ? selectedTagContexts
      : undefined,
    attachedConversations: attachedConversations.length
      ? attachedConversations
      : undefined,
    paperContextsExpanded: false,
    screenshotImages,
    attachments,
    modelAttachments,
    generatedImages: generatedImages.length ? generatedImages : undefined,
    figureRecipes: message.figureRecipes?.length
      ? message.figureRecipes
      : undefined,
    attachmentsExpanded: false,
    screenshotExpanded: false,
    screenshotActiveIndex: screenshotImages?.length ? 0 : undefined,
    modelName: message.modelName,
    modelEntryId: message.modelEntryId,
    modelProviderLabel: message.modelProviderLabel,
    reasoningSummary: message.reasoningSummary,
    reasoningDetails: message.reasoningDetails,
    reasoningOpen: isReasoningExpandedByDefault(),
    compactMarker: Boolean((message as StoredChatMessage).compactMarker),
    interrupted: message.interrupted || undefined,
    completionStatus: message.completionStatus,
    completionReason: message.completionReason,
    webchatRunState: message.webchatRunState,
    webchatCompletionReason: message.webchatCompletionReason,
    quoteCitations: message.quoteCitations,
  };
}

/**
 * Shows a chat as stored again after something outside the panel rewrote
 * its messages (multi-device sync). The cached history is dropped, and every
 * open panel showing the chat loads it again. A chat with a request in
 * flight keeps its cache: sync does not write into it while a turn runs. A
 * chat a panel shows inside WebChat keeps its WebChat session.
 */
export async function reloadConversationFromStore(
  conversationKey: number,
): Promise<void> {
  forgetChatDeletedElsewhere(conversationKey);
  if (isRequestPending(conversationKey)) return;
  if (webChatIsolatedConversationKeys.has(conversationKey)) return;
  chatHistory.delete(conversationKey);
  loadedConversationKeys.delete(conversationKey);
  for (const [body, getItem] of [...activeContextPanels]) {
    const item = getItem();
    if (!item || getConversationKey(item) !== conversationKey) continue;
    await ensureConversationLoaded(item, { body });
    refreshChat(body, item);
  }
}

export async function ensureConversationLoaded(
  item: Zotero.Item,
  options: {
    /** The panel loading it; its surface decides whether it is in WebChat. */
    body?: Element | null;
  } = {},
): Promise<void> {
  const surface = options.body
    ? resolveSelectionSurfaceForBody(options.body)
    : undefined;
  const isWebChatForCaller = () => isEffectiveWebChatRequest(item, surface);
  // A temporary side chat lives in memory only: no provisioning, no stored
  // history, no plan-document outbox.
  const ephemeralKey = getConversationKey(item);
  if (isEphemeralConversationKey(ephemeralKey)) {
    blockedConversationLoadKeys.delete(ephemeralKey);
    if (!chatHistory.has(ephemeralKey)) chatHistory.set(ephemeralKey, []);
    loadedConversationKeys.add(ephemeralKey);
    restoreConversationComposeContext(item);
    return;
  }
  // Provision first.  A paper's historical default key may have been
  // permanently retired; provisioning then allocates a fresh key and updates
  // the active scope before this function captures the key used by all load,
  // append, and identity-fence checks below.
  await provisionConversationScopeForItem({ item }).catch(() => false);
  const conversationKey = getConversationKey(item);
  // Provisioning can replace a retired default with a fresh key after the DOM
  // was initially built. Keep every mounted surface's identity dataset in
  // lock-step with the item object so reader actions (including Add Text) do
  // not target the retired key captured during the first render.
  for (const [body, getItem] of activeContextPanels) {
    if (getItem() !== item) continue;
    if (
      !requireCurrentPanelOwnership(
        body,
        item,
        "provision-conversation-identity",
      )
    ) {
      continue;
    }
    const root = body.querySelector("#llm-main") as HTMLElement | null;
    if (root) root.dataset.itemId = String(conversationKey);
  }
  const conversationSystem = resolveConversationSystemForItem(item);
  const loadGeneration = getConversationWriteGeneration(conversationKey);
  if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
    chatHistory.delete(conversationKey);
    loadedConversationKeys.delete(conversationKey);
    conversationForkLinks.delete(conversationKey);
    return;
  }
  if (isWebChatForCaller()) {
    // Another panel shows this chat outside WebChat: leave its history
    // alone. The panel entering WebChat moves to its own WebChat session.
    if (!canIsolateConversationForWebChat(conversationKey, options.body)) {
      return;
    }
    isolateWebChatConversationKey(
      conversationKey,
      !webChatIsolatedConversationKeys.has(conversationKey),
    );
    conversationForkLinks.delete(conversationKey);
    return;
  }
  if (webChatIsolatedConversationKeys.delete(conversationKey)) {
    chatHistory.delete(conversationKey);
    loadedConversationKeys.delete(conversationKey);
    conversationForkLinks.delete(conversationKey);
  }

  if (loadedConversationKeys.has(conversationKey)) {
    await loadConversationForkLinkCache(conversationKey);
    restoreConversationComposeContext(item);
    recheckAttachedConversationsInBackground(conversationKey);
    return;
  }
  if (
    chatHistory.has(conversationKey) &&
    !blockedConversationLoadKeys.has(conversationKey) &&
    !readOnlyBorrowedConversationKeys.has(conversationKey)
  ) {
    await loadConversationForkLinkCache(conversationKey, loadGeneration);
    loadedConversationKeys.add(conversationKey);
    restoreConversationComposeContext(item);
    return;
  }
  if (
    blockedConversationLoadKeys.has(conversationKey) ||
    readOnlyBorrowedConversationKeys.has(conversationKey)
  ) {
    // A read-only view's display copy is not a load: replace it.
    chatHistory.delete(conversationKey);
    conversationForkLinks.delete(conversationKey);
    blockedConversationLoadKeys.delete(conversationKey);
    readOnlyBorrowedConversationKeys.delete(conversationKey);
  }

  const existingTask = loadingConversationTasks.get(conversationKey);
  if (existingTask) {
    await existingTask;
    restoreConversationComposeContext(item);
    return;
  }

  const task = (async () => {
    let shouldMarkLoaded = false;
    let instanceID = "";
    try {
      try {
        instanceID =
          (await getRegisteredConversationScope(conversationKey))?.instanceID ||
          "";
      } catch {
        instanceID = "";
      }
      const isFrozen = () =>
        pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
        areConversationWritesFrozen(conversationKey) ||
        !isConversationWriteGenerationCurrent(
          conversationKey,
          loadGeneration,
        ) ||
        (Boolean(instanceID) &&
          isConversationInstanceRecentlyDeleted(conversationKey, instanceID));
      if (isFrozen()) {
        chatHistory.delete(conversationKey);
        conversationForkLinks.delete(conversationKey);
        return;
      }
      const validScope = await validateConversationScopeForItem({
        item,
        conversationKey,
        conversationSystem,
      });
      if (!validScope) {
        blockedConversationLoadKeys.add(conversationKey);
        chatHistory.set(conversationKey, []);
        conversationForkLinks.delete(conversationKey);
        return;
      }
      const storedMessages = await loadStoredConversationByKey(
        conversationKey,
        RECENT_MESSAGE_WINDOW,
        conversationSystem,
      );
      await completeStoredMessagesForPanel(conversationKey, storedMessages);
      // Recover the application-level document outbox after a crash between
      // durable message insertion and publication evidence/event delivery.
      // Only a pending outbox entry needs recovery. Delivering an already
      // delivered document again opened a transaction and refreshed every
      // panel showing this chat, an extra full render on each first load.
      const publishableMessages = storedMessages.filter(
        (storedMessage) =>
          storedMessage.role === "assistant" && Boolean(storedMessage.text),
      );
      const hasPendingDocumentDelivery =
        publishableMessages.length > 0 &&
        (await listPlanDocumentOutboxForConversation(conversationKey)).some(
          (entry) => entry.status === "pending",
        );
      if (hasPendingDocumentDelivery) {
        for (const storedMessage of publishableMessages) {
          await publishPersistedPlanDocumentIfPresent({
            conversationKey,
            text: storedMessage.text,
            timestamp: storedMessage.timestamp,
            agentRunId: storedMessage.agentRunId,
            documentId: storedMessage.documentId,
            planDocumentId: storedMessage.planDocumentId,
          });
        }
      }
      // Render reads the existence result from a cache; fill it before the
      // freshness check so no await sits between that check and the write.
      await refreshAttachedConversationChecks(storedMessages);
      if (isFrozen()) {
        chatHistory.delete(conversationKey);
        conversationForkLinks.delete(conversationKey);
        return;
      }
      if (
        webChatIsolatedConversationKeys.has(conversationKey) ||
        (isWebChatForCaller() &&
          canIsolateConversationForWebChat(conversationKey, options.body))
      ) {
        isolateWebChatConversationKey(conversationKey, false);
        shouldMarkLoaded = true;
        return;
      }
      if (!storedMessagesMatchActivePaper(item, storedMessages)) {
        appLogger.warn(
          `LLM: Refused to render conversation ${conversationKey} because stored paper contexts do not include the active paper.`,
        );
        blockedConversationLoadKeys.add(conversationKey);
        chatHistory.set(conversationKey, []);
        conversationForkLinks.delete(conversationKey);
        return;
      }
      const panelMessages = storedMessages.map((message) =>
        toPanelMessage(message),
      );
      const latestAssistantWithContext = [...storedMessages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            typeof message.contextTokens === "number",
        );
      if (latestAssistantWithContext?.contextTokens) {
        setContextUsageSnapshot(conversationKey, {
          contextTokens: latestAssistantWithContext.contextTokens,
          contextWindow: latestAssistantWithContext.contextWindow,
          estimated: true,
          source: "persisted",
        });
      }
      blockedConversationLoadKeys.delete(conversationKey);
      chatHistory.set(conversationKey, panelMessages);
      noteWindowLoaded(
        panelMessages,
        storedMessages.length,
        RECENT_MESSAGE_WINDOW,
      );
      validateLoadedConversationQuoteMessages(panelMessages, conversationKey);
      await loadConversationForkLinkCache(conversationKey, loadGeneration);
      if (isFrozen()) {
        chatHistory.delete(conversationKey);
        conversationForkLinks.delete(conversationKey);
        return;
      }
      shouldMarkLoaded = true;
    } catch (err) {
      appLogger.warn("LLM: Failed to load chat history", err);
      if (
        pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
        (instanceID &&
          isConversationInstanceRecentlyDeleted(conversationKey, instanceID))
      ) {
        chatHistory.delete(conversationKey);
        conversationForkLinks.delete(conversationKey);
        shouldMarkLoaded = false;
        return;
      }
      if (!chatHistory.has(conversationKey)) {
        chatHistory.set(conversationKey, []);
      }
      conversationForkLinks.delete(conversationKey);
      shouldMarkLoaded = true;
    } finally {
      if (shouldMarkLoaded) {
        loadedConversationKeys.add(conversationKey);
      } else {
        loadedConversationKeys.delete(conversationKey);
      }
      loadingConversationTasks.delete(conversationKey);
    }
  })();

  loadingConversationTasks.set(conversationKey, task);
  await task;
  restoreConversationComposeContext(item);
}

const pendingTraceRefreshes = new Map<
  number,
  {
    runIds: Set<string>;
    done: Promise<void>;
  }
>();

function refreshLoadedTraceMessages(
  runId: string,
  body: Element,
  item: Zotero.Item,
  isFrozen: () => boolean,
): Promise<void> {
  const key = getConversationKey(item);
  const pending = pendingTraceRefreshes.get(key);
  if (pending) {
    pending.runIds.add(runId);
    return pending.done;
  }
  const runIds = new Set([runId]);
  let resolve!: () => void;
  const done = new Promise<void>((finish) => {
    resolve = finish;
  });
  pendingTraceRefreshes.set(key, { runIds, done });
  createQueuedRefresh(() => {
    pendingTraceRefreshes.delete(key);
    try {
      if (isFrozen()) return;
      const messages = new Set(
        (chatHistory.get(key) || []).filter(
          (message) =>
            message.role === "assistant" &&
            runIds.has(message.agentRunId || ""),
        ),
      );
      if (messages.size)
        refreshConversationPanels(body, item, {
          chatOptions: { rerenderAssistantMessages: messages },
        });
    } finally {
      resolve();
    }
  })();
  return done;
}

async function ensureAgentRunTraceLoaded(
  runId: string | undefined,
  body?: Element,
  item?: Zotero.Item | null,
): Promise<void> {
  const normalizedRunId = (runId || "").trim();
  if (!normalizedRunId || agentRunTraceCache.has(normalizedRunId)) return;
  const conversationKey = item ? getConversationKey(item) : 0;
  const expectedGeneration =
    conversationKey > 0 ? getConversationWriteGeneration(conversationKey) : 0;
  let instanceID = "";
  if (conversationKey > 0) {
    try {
      instanceID =
        (await getRegisteredConversationScope(conversationKey))?.instanceID ||
        "";
    } catch {
      instanceID = "";
    }
  }
  const isFrozen = () =>
    conversationKey > 0 &&
    (pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
      areConversationWritesFrozen(conversationKey) ||
      !isConversationWriteGenerationCurrent(
        conversationKey,
        expectedGeneration,
      ) ||
      (Boolean(instanceID) &&
        isConversationInstanceRecentlyDeleted(conversationKey, instanceID)));
  const existing = agentRunTraceLoadingTasks.get(normalizedRunId);
  if (existing) {
    await existing;
    return;
  }
  const task = (async () => {
    try {
      const trace = await agentRunTraceLoader(normalizedRunId);
      if (!isFrozen()) {
        agentRunTraceCache.set(normalizedRunId, trace.events);
      }
    } catch (err) {
      appLogger.warn("LLM: Failed to load agent run trace", err);
    } finally {
      agentRunTraceLoadingTasks.delete(normalizedRunId);
      if (body && item && !isFrozen()) {
        await refreshLoadedTraceMessages(normalizedRunId, body, item, isFrozen);
      }
    }
  })();
  agentRunTraceLoadingTasks.set(normalizedRunId, task);
  await task;
}

/**
 * Each run's web markers, read ahead of its full trace: an old chat's answers
 * show their markers after one small read of the runs' final events, not
 * after every full trace (tool results and all) has loaded.
 */
const webSourceAnchorsByRun = new Map<string, WebSourceAnchor[]>();
const webSourceAnchorPreloads = new Set<string>();

/** The answer's web markers: from its trace, else from the read-ahead. */
function getMessageWebSourceAnchors(
  message: Message,
  traceEvents: readonly AgentRunEventRecord[],
): WebSourceAnchor[] {
  const fromTrace = getWebSourceAnchorsFromTrace(traceEvents);
  const runId = message.agentRunId?.trim();
  if (fromTrace.length || !runId || agentRunTraceCache.has(runId)) {
    return fromTrace;
  }
  return webSourceAnchorsByRun.get(runId) || [];
}

function preloadWebSourceAnchors(
  body: Element,
  item: Zotero.Item,
  history: readonly Message[],
): void {
  // Tests that stand in their own trace loader have no store to read ahead.
  if (agentRunTraceLoader !== getAgentRunTrace) return;
  const runIds = Array.from(
    new Set(
      history
        .filter((message) => message.role === "assistant")
        .map((message) => message.agentRunId?.trim() || "")
        .filter(
          (runId) =>
            runId &&
            !agentRunTraceCache.has(runId) &&
            !webSourceAnchorsByRun.has(runId) &&
            !webSourceAnchorPreloads.has(runId),
        ),
    ),
  );
  if (!runIds.length) return;
  const conversationKey = getConversationKey(item);
  const isFrozen = () =>
    pendingDeletionStore.isConversationPendingDeletion(conversationKey) ||
    areConversationWritesFrozen(conversationKey);
  for (const runId of runIds) webSourceAnchorPreloads.add(runId);
  void (async () => {
    try {
      const events = await listAgentRunEventsForRuns(runIds, ["final"]);
      const eventsByRun = new Map<string, AgentRunEventRecord[]>();
      for (const event of events) {
        const runEvents = eventsByRun.get(event.runId) || [];
        runEvents.push(event);
        eventsByRun.set(event.runId, runEvents);
      }
      const shown: string[] = [];
      for (const runId of runIds) {
        const anchors = getWebSourceAnchorsFromTrace(
          eventsByRun.get(runId) || [],
        );
        webSourceAnchorsByRun.set(runId, anchors);
        if (anchors.length && !agentRunTraceCache.has(runId)) {
          shown.push(runId);
        }
      }
      if (isFrozen()) return;
      for (const runId of shown) {
        void refreshLoadedTraceMessages(runId, body, item, isFrozen);
      }
    } catch (err) {
      appLogger.warn("LLM: Failed to read web markers ahead", err);
    } finally {
      for (const runId of runIds) webSourceAnchorPreloads.delete(runId);
    }
  })();
}

function getCachedAgentRunEvents(
  runId: string | undefined,
): AgentRunEventRecord[] {
  const normalizedRunId = (runId || "").trim();
  if (!normalizedRunId) return [];
  return agentRunTraceCache.get(normalizedRunId) || [];
}

/** The figures a conversation's agent runs returned, from the chat's caches. */
export function getConversationAnswerFiguresForKey(
  conversationKey: number,
): AnswerFigureIndex {
  return getConversationAnswerFigures(chatHistory.get(conversationKey) || []);
}

/**
 * What an answer's figures were drawn from: empty for text that places no
 * figure, so a crop arriving elsewhere does not redraw it.
 */
function answerFiguresKeyForText(
  text: string | undefined,
  figures: AnswerFigureIndex,
): string {
  return text?.includes("[[figure:") ? answerFigureIndexKey(figures) : "";
}

/** A run's figures, kept while its event list is the same and as long. */
const runAnswerFigureCache = new WeakMap<
  readonly AgentRunEventRecord[],
  { length: number; index: AnswerFigureIndex }
>();

/**
 * The figures one agent run returned (none for any other message). A run's
 * live events stand in until the run is cached, as for the trace.
 */
function answerFiguresOfRun(message: Message): AnswerFigureIndex {
  if (message.role !== "assistant" || message.runMode !== "agent")
    return new Map();
  const cached = getCachedAgentRunEvents(message.agentRunId);
  const events = cached.length ? cached : message.pendingAgentTraceEvents || [];
  if (!events.length) return new Map();
  let entry = runAnswerFigureCache.get(events);
  if (!entry || entry.length !== events.length) {
    entry = {
      length: events.length,
      index: indexConversationAnswerFigures([events]),
    };
    runAnswerFigureCache.set(events, entry);
  }
  return entry.index;
}

/**
 * The figures every agent run of the conversation returned, for the
 * `[[figure:ID]]` tokens its answers place.
 */
function getConversationAnswerFigures(
  history: readonly Message[],
): AnswerFigureIndex {
  const runs: AnswerFigureIndex[] = [];
  for (const message of history) {
    const index = answerFiguresOfRun(message);
    if (index.size) runs.push(index);
  }
  if (runs.length === 1) return runs[0];
  const merged = new Map<string, AnswerFigure>();
  for (const index of runs)
    for (const [id, figure] of index) {
      merged.delete(id);
      merged.set(id, figure);
    }
  return merged;
}

const REASONING_PROVIDER_KINDS = new Set<ReasoningProviderKind>([
  "openai",
  "gemini",
  "deepseek",
  "kimi",
  "mimo",
  "qwen",
  "grok",
  "minimax",
  "glm",
  "anthropic",
  "local",
]);

export function detectReasoningProvider(
  modelName: string,
  apiBase?: string,
): ReasoningProviderKind {
  const inferred = inferProviderFromModelName(modelName);
  if (
    inferred &&
    REASONING_PROVIDER_KINDS.has(inferred as ReasoningProviderKind)
  ) {
    return inferred as ReasoningProviderKind;
  }
  // Only as a last resort: a recognized family keeps its own profile even when
  // served locally, because the level set belongs to the weights. This covers
  // the models whose names match nothing — gemma, llama, mistral, or a custom
  // Modelfile name — whose reasoning support the server reports directly.
  if (apiBase && isLocalModelApiBase(apiBase)) return "local";
  return "unsupported";
}

export function getReasoningOptions(
  provider: ReasoningProviderKind,
  modelName: string,
  apiBase?: string,
  providerProtocol?: ProviderProtocol,
  profileOverride?: ModelProfileOverride,
): ReasoningOption[] {
  if (provider === "anthropic") {
    const resolvedProtocol =
      providerProtocol ||
      inferLegacyProviderProtocol({
        authMode: "api_key",
        apiBase: apiBase || "",
      });
    if (resolvedProtocol !== "anthropic_messages") return [];
  }
  // The user's override is part of the identity: the menu must offer exactly
  // the levels the request builder will encode, custom ones included.
  return getModelReasoningChoices(
    getModelCapabilities({
      provider: provider === "unsupported" ? undefined : provider,
      model: modelName,
      apiBase,
      protocol: providerProtocol,
      profileOverride,
    }),
  ).map((option) => ({
    level: option.level as LLMReasoningLevel,
    enabled: option.enabled,
    label: option.label,
  }));
}

/**
 * Render markdown text through renderMarkdownForNote and copy the result
 * to the clipboard as both text/html and text/plain.  When pasted into a
 * Zotero note, the HTML version is used — producing the same rendering as
 * "Save as note".  When pasted into a plain-text editor, the expanded markdown
 * is used — matching "Copy chat as md" without internal quote anchors.
 */
export async function copyRenderedMarkdownToClipboard(
  body: Element,
  markdownText: string,
  quoteCitations?: QuoteCitation[],
  answerFigures?: AnswerFigureIndex,
): Promise<void> {
  const currentItem = activeContextPanels.get(body)?.() || null;
  if (
    currentItem &&
    !requireCurrentPanelOwnership(body, currentItem, "copy-response")
  ) {
    return;
  }
  const payload = buildRenderedMarkdownClipboardPayload(
    markdownText,
    quoteCitations,
    answerFigures,
  );
  if (!payload) return;
  const { plainText: safeText, renderedHtml } = payload;

  // Try rich clipboard (HTML + plain) first so that paste into Zotero
  // notes gives properly rendered content with math.
  if (renderedHtml) {
    const win = body.ownerDocument?.defaultView as
      | (Window & {
          navigator?: Navigator;
          ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem;
        })
      | undefined;
    if (win?.navigator?.clipboard?.write && win.ClipboardItem) {
      try {
        const item = new win.ClipboardItem({
          "text/html": new Blob([renderedHtml], { type: "text/html" }),
          "text/plain": new Blob([safeText], { type: "text/plain" }),
        });
        await win.navigator.clipboard.write([item]);
        return;
      } catch (err) {
        appLogger.debug("LLM: Rich clipboard write failed, falling back:", err);
      }
    }
  }

  // Fallback: copy raw markdown as plain text.
  await copyTextToClipboard(body, safeText);
}

export function getSelectedReasoningForItem(
  itemId: number,
  modelName: string,
  apiBase?: string,
  providerProtocol?: ProviderProtocol,
  profileOverride?: ModelProfileOverride,
  /** Whose last-used level fills in (surfaceChoices.ts); the sidebar's when omitted. */
  surface?: SelectionSurface,
): LLMReasoningConfig | undefined {
  const selected = peekSelectedReasoningForItem(
    itemId,
    modelName,
    apiBase,
    providerProtocol,
    profileOverride,
    surface,
  );
  const cacheKey = reasoningCacheKey(surface, itemId);
  selectedReasoningCache.set(cacheKey, selected.level);
  selectedReasoningProviderCache.set(cacheKey, selected.provider);
  return selected;
}

/**
 * The level getSelectedReasoningForItem resolves, without remembering it:
 * for a reader of the surface's choice that is not the surface itself
 * (Inline Ask reads the sidebar's level for its own model).
 */
export function peekSelectedReasoningForItem(
  itemId: number,
  modelName: string,
  apiBase?: string,
  providerProtocol?: ProviderProtocol,
  profileOverride?: ModelProfileOverride,
  surface?: SelectionSurface,
): LLMReasoningConfig {
  const detectedProvider = detectReasoningProvider(modelName, apiBase);
  const capabilities = getModelCapabilities({
    provider: detectedProvider === "unsupported" ? undefined : detectedProvider,
    model: modelName,
    apiBase,
    protocol: providerProtocol,
    profileOverride,
  });
  const provider =
    detectedProvider === "unsupported" ? "customized" : detectedProvider;
  const cacheKey = reasoningCacheKey(surface, itemId);
  const cached =
    selectedReasoningProviderCache.get(cacheKey) === provider
      ? selectedReasoningCache.get(cacheKey)
      : undefined;
  const saved =
    cached ||
    surfaceChoices.lastUsedReasoningLevelForProvider.get(provider, surface) ||
    surfaceChoices.lastUsedReasoningLevel.get(surface);
  const selected = resolveModelReasoningSelection(capabilities, {
    level: saved || "auto",
  });
  const level = selected.kind === "option" ? selected.option.id : "auto";
  return { provider, level };
}

function isPanelWebChatMode(body: Element): boolean {
  return (
    (body.querySelector("#llm-main") as HTMLElement | null)?.dataset
      ?.webchatMode === "true"
  );
}

type QueuedInputDrainScope = {
  conversationSystem?: ConversationSystem | string | null;
  conversationKey?: number | null;
  webChatActive?: boolean;
};

/** A turn's run mode: fixed per runtime; upstream keeps the chosen one. */
function resolveConversationSystemRuntimeMode(
  system: ConversationSystem,
  upstreamRuntimeMode: ChatRuntimeMode,
): ChatRuntimeMode {
  switch (system) {
    case "claude_code":
      return "agent";
    case "codex":
      return "chat";
    // Antigravity runs through the shared agent engine like Claude Code (D4).
    case "antigravity":
      return "agent";
    case "upstream":
      return upstreamRuntimeMode;
    default:
      return assertNeverConversationSystem(system);
  }
}

function normalizeQueuedInputConversationSystem(
  value: ConversationSystem | string | null | undefined,
): ConversationSystem {
  return isRuntimeConversationSystem(value) ? value : "upstream";
}

function transferPanelRequest(
  conversationSystem: ConversationSystem | string | null | undefined,
  fromConversationKey: number,
  toConversationKey: number,
  requestId: number,
): boolean {
  if (!transferRequest(fromConversationKey, toConversationKey, requestId)) {
    return false;
  }
  const system = normalizeQueuedInputConversationSystem(conversationSystem);
  transferQueuedFollowUpThreadState(
    buildQueuedFollowUpThreadKey({
      conversationSystem: system,
      conversationKey: fromConversationKey,
    }),
    buildQueuedFollowUpThreadKey({
      conversationSystem: system,
      conversationKey: toConversationKey,
    }),
  );
  return true;
}

function scheduleQueuedInputDrain(
  body: Element,
  scope?: QueuedInputDrainScope,
): void {
  if (scope) {
    const threadKey = buildQueuedFollowUpThreadKey({
      conversationSystem: normalizeQueuedInputConversationSystem(
        scope.conversationSystem,
      ),
      conversationKey: scope.conversationKey ?? null,
      webChatActive: scope.webChatActive === true,
    });
    if (threadKey) {
      scheduleQueuedFollowUpDrainForThread(threadKey);
      return;
    }
    if (scope.webChatActive) return;
  }
  const threadSchedule = (body as unknown as Record<string, unknown>)[
    SCHEDULE_QUEUED_FOLLOW_UP_THREAD_DRAIN_PROPERTY
  ];
  const schedule = (body as unknown as Record<string, unknown>)[
    SCHEDULE_QUEUED_FOLLOW_UP_DRAIN_PROPERTY
  ];
  if (typeof threadSchedule === "function") {
    (threadSchedule as () => void)();
    return;
  }
  if (typeof schedule === "function") {
    (schedule as () => void)();
  }
}

function setRequestUIBusy(
  body: Element,
  ui: PanelRequestUI,
  conversationKey: number,
  statusText: string,
): void {
  withScrollGuard(ui.chatBox, conversationKey, () => {
    if (ui.sendBtn) {
      ui.sendBtn.style.display = "none";
      ui.sendBtn.disabled = false;
    }
    if (ui.cancelBtn) ui.cancelBtn.style.display = "";
    if (ui.inputBox && isPanelWebChatMode(body)) ui.inputBox.disabled = true;
    if (ui.status) setStatus(ui.status, statusText, "sending");
  });
  // History controls are intentionally left enabled so the user can
  // switch conversations or create new ones while a request is in flight.
}

function notifyProviderDispatch(
  body: Element,
  ui: PanelRequestUI,
  item: Zotero.Item,
  ownershipLease?: PanelOperationLease | null,
  callback?: () => void,
): boolean {
  // The request is dispatched for its own conversation whether or not this
  // panel still shows it; only the composer write belongs to the panel.
  const panelIsCurrent =
    (!ownershipLease || isPanelOperationLeaseCurrent(ownershipLease)) &&
    requireCurrentPanelOwnership(body, item, "provider-dispatch");
  if (panelIsCurrent && ui.inputBox) {
    ui.inputBox.disabled = isPanelWebChatMode(body);
  }
  callback?.();
  return true;
}

function getPanelBodyConversationKey(
  body: Element,
  fallbackItem?: Zotero.Item | null,
): number | null {
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  const displayedKey = Number(panelRoot?.dataset.itemId || 0);
  if (Number.isFinite(displayedKey) && displayedKey > 0) {
    return displayedKey;
  }
  if (fallbackItem) {
    return getConversationKey(fallbackItem);
  }
  const getItem = activeContextPanels.get(body);
  const item = getItem?.() || null;
  if (item) {
    return getConversationKey(item);
  }
  return null;
}

export function isPanelConversationCurrent(
  body: Element,
  item: Zotero.Item,
): boolean {
  const ownershipVerdict = evaluatePanelOwnership(body, item);
  const ownershipRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (ownershipVerdict !== "match") {
    if (
      ownershipVerdict === "host-mismatch" ||
      (ownershipVerdict === "unresolved" &&
        Boolean(ownershipRoot?.dataset.handlersInitialized))
    ) {
      renderPanelOwnershipBlocked(
        body,
        "render-conversation",
        ownershipVerdict,
      );
    }
    if (
      ownershipVerdict !== "unresolved" ||
      Boolean(ownershipRoot?.dataset.handlersInitialized)
    ) {
      return false;
    }
  }
  const conversationKey = getConversationKey(item);
  const displayedKey = Number(ownershipRoot?.dataset.itemId || 0);
  if (
    Number.isFinite(displayedKey) &&
    displayedKey > 0 &&
    displayedKey !== conversationKey
  ) {
    return false;
  }
  const activeItem = activeContextPanels.get(body)?.() || null;
  return !activeItem || getConversationKey(activeItem) === conversationKey;
}

function visitConversationPanelBodies(
  conversationKey: number,
  primaryBody: Element | null | undefined,
  primaryItem: Zotero.Item | null | undefined,
  visit: (body: Element) => void,
): void {
  const visited = new Set<Element>();
  const visitIfMatching = (
    body: Element,
    fallbackItem?: Zotero.Item | null,
  ) => {
    if (visited.has(body)) return;
    visited.add(body);
    if (!isLivePanelBody(body)) {
      unregisterContextPanel(body);
      return;
    }
    if (getPanelBodyConversationKey(body, fallbackItem) !== conversationKey) {
      return;
    }
    visit(body);
  };

  if (primaryBody) {
    visitIfMatching(primaryBody, primaryItem);
  }
  for (const [body, getItem] of activeContextPanels.entries()) {
    visitIfMatching(body, getItem?.() || null);
  }
  for (const body of activeContextPanelStateSync.keys()) {
    visitIfMatching(body);
  }
}

function syncRequestUIForConversation(
  conversationKey: number,
  primaryBody?: Element | null,
  primaryItem?: Zotero.Item | null,
): void {
  visitConversationPanelBodies(
    conversationKey,
    primaryBody,
    primaryItem,
    (body) => {
      activeContextPanelStateSync.get(body)?.();
    },
  );
}

function setPendingRequestIdAndSync(
  conversationKey: number,
  requestId: number,
  primaryBody?: Element | null,
  primaryItem?: Zotero.Item | null,
  expectedCurrentId?: number,
): void {
  setPendingRequestId(conversationKey, requestId, expectedCurrentId);
  syncRequestUIForConversation(conversationKey, primaryBody, primaryItem);
}

export function beginPanelRequest(
  body: Element,
  item: Zotero.Item,
  statusText = "Preparing attached context…",
): {
  conversationKey: number;
  requestId: number;
  signal: AbortSignal;
} | null {
  if (!requireCurrentPanelOwnership(body, item, "begin-request")) {
    return null;
  }
  const conversationKey = getConversationKey(item);
  const requestId = nextRequestId();
  const AbortControllerCtor = getAbortControllerCtor();
  const abortController = AbortControllerCtor
    ? new AbortControllerCtor()
    : null;
  if (!tryBeginRequest(conversationKey, requestId, abortController, body)) {
    return null;
  }
  syncRequestUIForConversation(conversationKey, body, item);
  const ui = getPanelRequestUI(body);
  setRequestUIBusy(body, ui, conversationKey, statusText);
  if (ui.inputBox) ui.inputBox.disabled = true;
  return {
    conversationKey,
    requestId,
    signal: abortController ? abortController.signal : INERT_ABORT_SIGNAL,
  };
}

export function finishPanelRequest(
  body: Element,
  item: Zotero.Item,
  conversationKey: number,
  requestId: number,
): boolean {
  if (!finishRequest(conversationKey, requestId)) return false;
  const panelIsCurrent = requireCurrentPanelOwnership(
    body,
    item,
    "finish-request",
  );
  syncRequestUIForConversation(
    conversationKey,
    panelIsCurrent ? body : null,
    panelIsCurrent ? item : null,
  );
  if (panelIsCurrent) {
    restoreRequestUIIdle(body, conversationKey, requestId);
  }
  return true;
}

export function clearPendingRequestIdAndSync(
  conversationKey: number,
  primaryBody?: Element | null,
  primaryItem?: Zotero.Item | null,
  expectedCurrentId?: number,
): boolean {
  if (expectedCurrentId !== undefined) {
    if (!finishRequest(conversationKey, expectedCurrentId)) return false;
    syncRequestUIForConversation(conversationKey, primaryBody, primaryItem);
    return true;
  }
  setPendingRequestIdAndSync(conversationKey, 0, primaryBody, primaryItem);
  return true;
}

function setStatusForConversationPanels(
  conversationKey: number,
  primaryBody: Element,
  primaryItem: Zotero.Item,
  primaryUi: PanelRequestUI,
  text: string,
  kind: Parameters<typeof setStatus>[2],
): void {
  visitConversationPanelBodies(
    conversationKey,
    primaryBody,
    primaryItem,
    (panelBody) => {
      const liveStatus = panelBody.querySelector(
        "#llm-status",
      ) as HTMLElement | null;
      const status =
        liveStatus ||
        (panelBody === primaryBody && primaryUi.status?.isConnected
          ? primaryUi.status
          : null);
      if (!status) return;
      const liveChatBox = panelBody.querySelector(
        "#llm-chat-box",
      ) as HTMLDivElement | null;
      const chatBox =
        liveChatBox ||
        (panelBody === primaryBody && primaryUi.chatBox?.isConnected
          ? primaryUi.chatBox
          : null);
      withScrollGuard(chatBox, conversationKey, () => {
        setStatus(status, text, kind);
      });
    },
  );
}

function restoreRequestUIIdle(
  body: Element,
  conversationKey: number,
  requestId: number,
): void {
  const currentRequestId = getPendingRequestId(conversationKey);
  if (currentRequestId > 0 && currentRequestId !== requestId) return;
  // Guard: only restore UI if the panel is still showing this conversation.
  // If the user switched away, the panel rebuild (onAsyncRender) will handle
  // the correct idle/busy state for the new conversation.
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (panelRoot) {
    const displayedKey = Number(panelRoot.dataset.itemId || 0);
    if (displayedKey > 0 && displayedKey !== conversationKey) return;
  }
  // Re-query the DOM at restore time: buildUI() wipes body.textContent when the
  // user navigates to a new item while streaming, making any previously-captured
  // ui references point to detached (removed) elements.  Querying from the
  // stable `body` container always returns the current live elements.
  const freshUi = getPanelRequestUI(body);
  withScrollGuard(freshUi.chatBox, conversationKey, () => {
    if (freshUi.inputBox) {
      freshUi.inputBox.disabled = false;
      freshUi.inputBox.focus({ preventScroll: true });
    }
    if (freshUi.sendBtn) {
      freshUi.sendBtn.style.display = "";
      freshUi.sendBtn.disabled = false;
    }
    if (freshUi.cancelBtn) freshUi.cancelBtn.style.display = "none";
  });
}

/**
 * Shared per-turn stream handlers. The send and retry pipelines previously
 * carried hand-synchronized copies of these; they differ only in the small
 * hooks threaded through the params.
 */
function createStreamReasoningHandler(params: {
  assistantMessage: Message;
  flushResponseStream: (reason: BlockStreamFlushReason) => void;
  queueRefresh: () => void;
  /** Retry captures the streamed reasoning for its interruption fallback. */
  onReasoningCaptured?: () => void;
}): (reasoning: ReasoningEvent) => void {
  return (reasoning) => {
    params.flushResponseStream("event");
    if (reasoning.summary) {
      params.assistantMessage.reasoningSummary = appendReasoningPart(
        params.assistantMessage.reasoningSummary,
        reasoning.summary,
      );
    }
    if (reasoning.details) {
      params.assistantMessage.reasoningDetails = appendReasoningPart(
        params.assistantMessage.reasoningDetails,
        reasoning.details,
      );
    }
    params.onReasoningCaptured?.();
    params.queueRefresh();
  };
}

export function shouldPreserveContextUsageWindow(
  snapshot: ContextUsageSnapshot | undefined,
  isCodex: boolean,
  userLimitIsAuthoritative: boolean,
): boolean {
  if (userLimitIsAuthoritative) return false;
  if (snapshot?.source === "provider") return true;
  // Codex owns the conversation's context, including tool results that are
  // absent from visible chat history. Keep its saved window on reopen rather
  // than replacing it with the model registry's generic fallback. A new usage
  // event will refresh this last-known (still marked estimated) snapshot.
  return Boolean(
    isCodex &&
    snapshot?.source === "persisted" &&
    typeof snapshot.contextWindow === "number" &&
    Number.isFinite(snapshot.contextWindow) &&
    snapshot.contextWindow > 0,
  );
}

export function resolveUsageContextWindow(params: {
  providerContextWindow?: number;
  providerContextWindowIsAuthoritative?: boolean;
  fallbackContextWindow: number;
  fallbackInputLimitSource: ModelInputTokenLimitSource;
}): {
  contextWindow: number;
  inputLimitSource: ModelInputTokenLimitSource;
  contextWindowIsAuthoritative: boolean;
} {
  const fallbackIsUserAuthoritative =
    params.fallbackInputLimitSource === "advanced" ||
    params.fallbackInputLimitSource === "user";
  if (fallbackIsUserAuthoritative || !params.providerContextWindow) {
    return {
      contextWindow: params.fallbackContextWindow,
      inputLimitSource: params.fallbackInputLimitSource,
      contextWindowIsAuthoritative: false,
    };
  }
  return {
    contextWindow: params.providerContextWindow,
    inputLimitSource: "live",
    contextWindowIsAuthoritative:
      params.providerContextWindowIsAuthoritative === true,
  };
}

export function updateContextUsageSnapshotFromProvider(params: {
  conversationKey: number;
  usage: UsageStats;
  fallbackContextWindow: number;
  fallbackInputLimitSource: ModelInputTokenLimitSource;
}): ContextUsageSnapshot | undefined {
  const contextTokens =
    typeof params.usage.contextTokens === "number" &&
    params.usage.contextTokens > 0
      ? params.usage.contextTokens
      : 0;
  if (contextTokens <= 0) return undefined;
  const resolvedWindow = resolveUsageContextWindow({
    providerContextWindow: params.usage.contextWindow,
    providerContextWindowIsAuthoritative:
      params.usage.contextWindowIsAuthoritative,
    fallbackContextWindow: params.fallbackContextWindow,
    fallbackInputLimitSource: params.fallbackInputLimitSource,
  });
  // Chat mode shows no cache figures: it caches only a paper's full text, so
  // its hit rate says little. The usage ledger still records them.
  return setContextUsageSnapshot(params.conversationKey, {
    contextTokens,
    contextWindow: resolvedWindow.contextWindow,
    inputLimitSource: resolvedWindow.inputLimitSource,
    estimated: !resolvedWindow.contextWindowIsAuthoritative,
    source: resolvedWindow.contextWindowIsAuthoritative
      ? "provider"
      : "estimated",
    contextWindowIsAuthoritative: resolvedWindow.contextWindowIsAuthoritative,
  });
}

function createStreamUsageHandler(params: {
  body: Element;
  tokenUsageEl: HTMLElement | null;
  conversationKey: number;
  conversationGeneration?: number;
  fallbackContextWindow: number;
  fallbackInputLimitSource: ModelInputTokenLimitSource;
  /**
   * Local usage ledger for this turn. Providers report cumulatively, so the
   * recorder folds every callback into one row that the pipeline flushes when
   * the turn settles.
   */
  usageRecorder?: TurnUsageRecorder;
}): (usage: UsageStats) => void {
  return (usage) => {
    if (
      areConversationWritesFrozen(params.conversationKey) ||
      (params.conversationGeneration !== undefined &&
        !isConversationWriteGenerationCurrent(
          params.conversationKey,
          params.conversationGeneration,
        ))
    ) {
      return;
    }
    params.usageRecorder?.record(usage);
    const snapshot = updateContextUsageSnapshotFromProvider({
      conversationKey: params.conversationKey,
      usage,
      fallbackContextWindow: params.fallbackContextWindow,
      fallbackInputLimitSource: params.fallbackInputLimitSource,
    });
    if (!snapshot || !isLivePanelBody(params.body)) return;
    renderContextUsageSnapshot(params.body, params.tokenUsageEl, snapshot);
  };
}

function createPanelUpdateHelpers(
  body: Element,
  item: Zotero.Item,
  conversationKey: number,
  ui: PanelRequestUI,
): {
  refreshChatSafely: () => void;
  refreshAssistantMessageSafely: (message: Message) => void;
  refreshCompletedAssistantTurnSafely: (message: Message) => void;
  setStatusSafely: (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => void;
} {
  // A turn changes only the conversation's messages.
  const refreshChatSafely = () => {
    refreshConversationPanels(body, item, {
      chatOptions: { messagesOnly: true },
    });
  };
  const refreshAssistantMessageSafely = (message: Message) => {
    refreshConversationPanels(body, item, {
      chatOptions: { rerenderAssistantMessages: new Set([message]) },
    });
  };
  /**
   * Turn completion rebuilds the finished answer and its prompt's controls.
   * refreshChat also updates earlier prompts' editability in place, preserving
   * historical answer DOM. Panels missing the pair fall back to a full rebuild.
   */
  const refreshCompletedAssistantTurnSafely = (message: Message) => {
    const history = chatHistory.get(conversationKey) || [];
    const messageIndex = history.indexOf(message);
    const turnMessages = new Set<Message>([message]);
    const pairedUserMessage =
      messageIndex > 0 ? history[messageIndex - 1] : undefined;
    if (pairedUserMessage?.role === "user") turnMessages.add(pairedUserMessage);
    refreshConversationPanels(body, item, {
      chatOptions: { rerenderAssistantMessages: turnMessages },
    });
  };
  const setStatusSafely = (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => {
    setStatusForConversationPanels(conversationKey, body, item, ui, text, kind);
  };
  return {
    refreshChatSafely,
    refreshAssistantMessageSafely,
    refreshCompletedAssistantTurnSafely,
    setStatusSafely,
  };
}

function resolveEffectiveProviderCapabilities(config: EffectiveRequestConfig) {
  return resolveProviderCapabilities({
    model: config.model || "",
    protocol: config.providerProtocol,
    authMode: config.authMode,
    apiBase: config.apiBase,
    inputMode: config.advanced?.inputMode,
  });
}

function supportsImageInputs(config: EffectiveRequestConfig): boolean {
  return resolveEffectiveProviderCapabilities(config).images;
}

function isCodexAppServerConversationRequest(params: {
  item: Zotero.Item;
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat";
  providerProtocol?: ProviderProtocol;
  modelProviderLabel?: string;
}): boolean {
  if (!isCodexAppServerModeEnabled()) return false;
  if (resolveConversationSystemForItem(params.item) === "codex") return true;
  return (
    params.authMode === "codex_app_server" ||
    (params.modelProviderLabel === "Codex" &&
      params.providerProtocol === "codex_responses")
  );
}

const ANTIGRAVITY_PROVIDER_LABEL =
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS.antigravity.label;
const ANTIGRAVITY_RUNTIME_ENTRY_PREFIX = "antigravity_runtime::";

/** A turn for agy: an Antigravity chat, or a composer entry from agy's list. */
function isAntigravityConversationRequest(params: {
  item: Zotero.Item;
  modelEntryId?: string;
  modelProviderLabel?: string;
}): boolean {
  if (resolveConversationSystemForItem(params.item) === "antigravity")
    return true;
  return (
    params.modelProviderLabel === ANTIGRAVITY_PROVIDER_LABEL ||
    Boolean(params.modelEntryId?.startsWith(ANTIGRAVITY_RUNTIME_ENTRY_PREFIX))
  );
}

function resolveEffectiveConversationSystem(params: {
  item: Zotero.Item;
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat";
  providerProtocol?: ProviderProtocol;
  modelProviderLabel?: string;
}): ConversationSystem {
  const itemSystem = resolveConversationSystemForItem(params.item);
  if (itemSystem) return itemSystem;
  if (isCodexAppServerConversationRequest(params)) return "codex";
  if (params.modelProviderLabel === "Claude Code") {
    return "claude_code";
  }
  return "upstream";
}

export function resolveEffectiveRequestConfig(params: {
  item: Zotero.Item;
  model?: string;
  apiBase?: string;
  apiKey?: string;
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat";
  providerProtocol?: ProviderProtocol;
  modelEntryId?: string;
  modelProviderLabel?: string;
  reasoning?: LLMReasoningConfig;
  advanced?: AdvancedModelParams;
  /**
   * Whose model choices fill what the caller left out (surfaceChoices.ts).
   * Callers with a panel body pass its surface; otherwise it is the surface
   * showing `item`.
   */
  surface?: SelectionSurface;
}): EffectiveRequestConfig {
  const resolveSurface = (): SelectionSurface =>
    params.surface || resolveSurfaceForMountedItem(params.item);
  if (params.authMode === "webchat" || params.providerProtocol === "web_sync") {
    return {
      model: (params.model || "chatgpt.com").trim() || "chatgpt.com",
      apiBase: "",
      apiKey: "",
      authMode: "webchat",
      providerProtocol: "web_sync",
      modelEntryId: params.modelEntryId,
      modelProviderLabel: params.modelProviderLabel,
      reasoning: undefined,
      advanced: undefined,
    };
  }

  if (isCodexAppServerConversationRequest(params)) {
    // "" only before Codex's catalog has ever loaded; the Codex turn then
    // asks Codex for its default (runCodexNativePanelTurn).
    const model = (
      params.model || surfaceChoices.codexRuntimeModel.get(resolveSurface())
    ).trim();
    const reasoningMode =
      surfaceChoices.codexReasoningMode.get(resolveSurface());
    const reasoning =
      params.reasoning || buildCodexAppServerReasoningConfig(reasoningMode);
    return {
      model,
      apiBase: (params.apiBase ?? "").trim(),
      apiKey: "",
      authMode: "codex_app_server",
      providerProtocol: "codex_responses",
      modelEntryId: params.modelEntryId || `codex_app_server::${model}`,
      modelProviderLabel: "Codex",
      reasoning,
      advanced: params.advanced,
      codexServiceTier: surfaceChoices.codexServiceTier.get(resolveSurface()),
    };
  }

  if (isAntigravityConversationRequest(params)) {
    // agy's own model when the chat runs agy's default: the one agy last
    // reported, or "" (no label) before agy has reported any.
    const model = (
      params.model ||
      getRememberedAntigravityModelCatalog()?.defaultModel ||
      ""
    ).trim();
    return {
      model,
      apiBase: "",
      apiKey: "",
      authMode: "api_key",
      providerProtocol: params.providerProtocol || "openai_chat_compat",
      modelEntryId:
        params.modelEntryId ||
        `${ANTIGRAVITY_RUNTIME_ENTRY_PREFIX}${(params.model || "").trim()}`,
      modelProviderLabel: ANTIGRAVITY_PROVIDER_LABEL,
      reasoning: params.reasoning,
      advanced: params.advanced,
    };
  }

  const hasExplicitProviderMetadata = Boolean(
    params.modelProviderLabel ||
    params.providerProtocol ||
    params.authMode ||
    params.modelEntryId,
  );
  const fallbackEntry = hasExplicitProviderMetadata
    ? null
    : getSelectedModelEntryForSurface(resolveSurface());
  const explicitEntry =
    hasExplicitProviderMetadata && params.modelProviderLabel === "Claude Code"
      ? {
          entryId:
            params.modelEntryId ||
            `claude_runtime::${(params.model || "sonnet").trim() || "sonnet"}`,
          model: (params.model || "sonnet").trim() || "sonnet",
          apiBase: params.apiBase ?? "",
          apiKey: params.apiKey ?? "",
          authMode: params.authMode || "api_key",
          providerProtocol: params.providerProtocol || "anthropic_messages",
          providerLabel: params.modelProviderLabel,
          advanced: params.advanced,
        }
      : params.model || params.apiBase || params.apiKey
        ? getAvailableModelEntries().find(
            (entry) =>
              entry.model === (params.model || "").trim() &&
              entry.apiBase === (params.apiBase || "").trim() &&
              entry.apiKey === (params.apiKey || "").trim(),
          ) || null
        : null;
  const model = (
    params.model ||
    explicitEntry?.model ||
    fallbackEntry?.model ||
    getStringPref("modelPrimary") ||
    getStringPref("model") ||
    "gpt-4o-mini"
  ).trim();
  const apiBase = (
    params.apiBase !== undefined
      ? params.apiBase
      : explicitEntry?.apiBase || fallbackEntry?.apiBase || ""
  ).trim();
  const apiKey = (
    params.apiKey !== undefined
      ? params.apiKey
      : explicitEntry?.apiKey || fallbackEntry?.apiKey || ""
  ).trim();
  const authMode =
    params.authMode ||
    explicitEntry?.authMode ||
    (fallbackEntry?.authMode === "webchat"
      ? "webchat"
      : fallbackEntry?.authMode === "codex_auth"
        ? "codex_auth"
        : fallbackEntry?.authMode === "codex_app_server"
          ? "codex_app_server"
          : fallbackEntry?.authMode === "copilot_auth"
            ? "copilot_auth"
            : "api_key");
  const providerProtocol =
    params.providerProtocol ||
    explicitEntry?.providerProtocol ||
    fallbackEntry?.providerProtocol;
  const webChatRequest =
    authMode === "webchat" || providerProtocol === "web_sync";
  const advanced = webChatRequest
    ? undefined
    : params.advanced || explicitEntry?.advanced || fallbackEntry?.advanced;
  const reasoning = webChatRequest
    ? undefined
    : params.reasoning ||
      getSelectedReasoningForItem(
        params.item.id,
        model,
        apiBase,
        providerProtocol,
        advanced?.profileOverride,
        resolveSurface(),
      );
  return {
    model,
    apiBase: webChatRequest ? "" : apiBase,
    apiKey: webChatRequest ? "" : apiKey,
    authMode: webChatRequest ? "webchat" : authMode,
    providerProtocol: webChatRequest ? "web_sync" : providerProtocol,
    modelEntryId:
      params.modelEntryId || explicitEntry?.entryId || fallbackEntry?.entryId,
    modelProviderLabel:
      params.modelProviderLabel ||
      explicitEntry?.providerLabel ||
      fallbackEntry?.providerLabel,
    reasoning,
    advanced,
    ...(!webChatRequest && authMode === "codex_auth"
      ? {
          codexServiceTier:
            surfaceChoices.codexDirectServiceTier.get(resolveSurface()),
        }
      : {}),
  };
}

function resolveCodexNativeConversationScope(params: {
  item: Zotero.Item;
  contextSource?: ResolvedContextSource | null;
  conversationKey: number;
  title?: string;
}): CodexNativeConversationScope {
  const baseItem = resolveConversationBaseItem(params.item);
  const displayKind = resolveDisplayConversationKind(params.item);
  const activeNote = resolveNoteEditingScope(
    getAttachedOpenNote(params.conversationKey),
  );
  const libraryID = Math.max(
    1,
    Math.floor(
      Number(
        params.item.libraryID ||
          baseItem?.libraryID ||
          (Zotero as unknown as { Libraries?: { userLibraryID?: unknown } })
            .Libraries?.userLibraryID ||
          1,
      ) || 1,
    ),
  );
  const kind = displayKind === "paper" ? "paper" : "global";
  const paperItemID =
    displayKind === "paper"
      ? Math.floor(Number(baseItem?.id || params.item.id || 0)) || undefined
      : undefined;
  const paperContext =
    displayKind === "paper"
      ? resolveAutoLoadedPaperContextForItem(
          params.item,
          params.contextSource,
        ) || resolvePaperContextRefFromItem(baseItem || params.item)
      : null;
  const paperTitle =
    sanitizeText(
      paperContext?.title ||
        String(
          baseItem?.getField?.("title") ||
            params.item.getField?.("title") ||
            "",
        ),
    ) || undefined;
  return {
    profileSignature: getCodexProfileSignature(),
    conversationKey: params.conversationKey,
    libraryID,
    kind,
    paperItemID,
    activeItemId: activeNote?.noteId || paperItemID,
    activeContextItemId: paperContext?.contextItemId,
    activeNoteId: activeNote?.noteId,
    activeNoteKind: activeNote?.noteKind,
    activeNoteTitle: activeNote?.title,
    activeNoteParentItemId: activeNote?.parentItemId,
    libraryName: resolveLibraryDisplayName(libraryID),
    paperTitle,
    paperContext: paperContext || undefined,
    title: sanitizeText(params.title || "").slice(0, 64) || undefined,
  };
}

/**
 * The locals of the Codex send flow that its agent request and its native
 * skill context read, under the flow's own names. The send and the retry
 * each keep their own field values (they differ on purpose or by an open
 * product decision); golden tests in test/requestContext.test.ts pin them.
 */
type CodexSendRequestSite = {
  conversationKey: number;
  conversationGeneration?: number;
  userMessage: Pick<
    Message,
    | "timestamp"
    | "citationPaperContexts"
    | "pinnedPaperContexts"
    | "attachedConversations"
  >;
  item: Zotero.Item;
  shownQuestion: string;
  selectedTextContextsForMessage: SelectedTextContext[];
  resolvedSelectedTextAnchors?: ResolvedSelectedTextAnchor[];
  selectedTextsForMessage: string[];
  selectedTextSourcesForMessage: SelectedTextSource[];
  selectedTextPaperContextsForMessage: (PaperContextRef | undefined)[];
  selectedTextNoteContextsForMessage: (NoteContextRef | undefined)[];
  contextPlan: Pick<
    ContextPlanForRequest,
    "paperContexts" | "fullTextPaperContexts"
  >;
  normalizedPdfPaperContexts: PaperContextRef[];
  selectedCollectionContextsForMessage: CollectionContextRef[];
  selectedTagContextsForMessage: TagContextRef[];
  modelAttachments?: ChatAttachment[];
  attachments?: ChatAttachment[];
  localDocuments?: readonly import("../../shared/types").LocalDocumentResource[];
  allSendImages: string[];
  opts: { forcedSkillIds?: string[] };
  effectiveRequestConfig: EffectiveRequestConfig;
  llmHistory: ChatMessage[];
};

/**
 * The Codex send's request context. The send asks the model for
 * `modelAttachments || attachments` but routes skills on the visible
 * attachments.
 */
function codexSendRequestContext({
  userMessage,
  selectedTextContextsForMessage,
  resolvedSelectedTextAnchors,
  selectedTextsForMessage,
  selectedTextSourcesForMessage,
  selectedTextPaperContextsForMessage,
  selectedTextNoteContextsForMessage,
  contextPlan,
  normalizedPdfPaperContexts,
  selectedCollectionContextsForMessage,
  selectedTagContextsForMessage,
  modelAttachments,
  attachments,
  localDocuments,
  allSendImages,
  opts,
}: CodexSendRequestSite): TurnRequestContext {
  return {
    selectedTextContexts: selectedTextContextsForMessage,
    resolvedSelectedTextAnchors,
    selectedTexts: selectedTextsForMessage,
    selectedTextSources: selectedTextSourcesForMessage,
    selectedTextPaperContexts: selectedTextPaperContextsForMessage,
    selectedTextNoteContexts: selectedTextNoteContextsForMessage,
    selectedPaperContexts: contextPlan.paperContexts,
    pdfPaperContexts: normalizedPdfPaperContexts,
    fullTextPaperContexts: contextPlan.fullTextPaperContexts,
    pinnedPaperContexts: userMessage.pinnedPaperContexts,
    citationPaperContexts: userMessage.citationPaperContexts,
    selectedCollectionContexts: selectedCollectionContextsForMessage,
    selectedTagContexts: selectedTagContextsForMessage,
    attachedConversations: userMessage.attachedConversations,
    attachments: modelAttachments || attachments,
    skillAttachments: attachments,
    localDocuments,
    screenshots: allSendImages,
    forcedSkillIds: opts.forcedSkillIds,
  };
}

function codexSendRequestParams(
  site: CodexSendRequestSite,
): BuildAgentRuntimeRequestParams {
  return toAgentRuntimeRequestParams(codexSendRequestContext(site), {
    conversationKey: site.conversationKey,
    conversationGeneration: site.conversationGeneration,
    sourceMessageTimestamp: site.userMessage.timestamp,
    item: site.item,
    userText: site.shownQuestion,
    effectiveRequestConfig: site.effectiveRequestConfig,
    history: site.llmHistory,
  });
}

function codexSendSkillContext(
  site: CodexSendRequestSite,
): CodexNativeSkillContext {
  return toCodexNativeSkillContext(codexSendRequestContext(site));
}

/** The locals of the Codex retry flow; see `CodexSendRequestSite`. */
type CodexRetryRequestSite = {
  conversationKey: number;
  conversationGeneration?: number;
  retryPair: {
    userMessage: Pick<
      Message,
      | "timestamp"
      | "selectedTexts"
      | "selectedTextSources"
      | "selectedTextPaperContexts"
      | "selectedTextNoteContexts"
      | "pdfPaperContexts"
      | "citationPaperContexts"
      | "forcedSkillIds"
      | "pinnedPaperContexts"
      | "attachedConversations"
    >;
  };
  item: Zotero.Item;
  /**
   * The request's user text: the user's own words, as the send's request
   * has them, or the continue instruction. The Codex turn renders the
   * quotes and files itself (buildCodexTurnUserText).
   */
  userText: string;
  retrySelectedTextContexts: SelectedTextContext[];
  retryResolvedSelectedTextAnchors: ResolvedSelectedTextAnchor[];
  contextPlan: Pick<
    ContextPlanForRequest,
    "paperContexts" | "fullTextPaperContexts"
  >;
  selectedCollectionContexts: CollectionContextRef[];
  selectedTagContexts: TagContextRef[];
  attachments: ChatAttachment[] | undefined;
  retryLocalDocuments:
    | readonly import("../../shared/types").LocalDocumentResource[]
    | undefined;
  allImages: string[];
  effectiveRequestConfig: EffectiveRequestConfig;
  llmHistory: ChatMessage[];
};

/** The Codex retry's request context, read from the stored user message. */
function codexRetryRequestContext({
  retryPair,
  retrySelectedTextContexts,
  retryResolvedSelectedTextAnchors,
  contextPlan,
  selectedCollectionContexts,
  selectedTagContexts,
  attachments,
  retryLocalDocuments,
  allImages,
}: CodexRetryRequestSite): TurnRequestContext {
  return {
    selectedTextContexts: retrySelectedTextContexts,
    resolvedSelectedTextAnchors: retryResolvedSelectedTextAnchors,
    selectedTexts: retryPair.userMessage.selectedTexts || [],
    selectedTextSources: retryPair.userMessage.selectedTextSources,
    selectedTextPaperContexts: retryPair.userMessage.selectedTextPaperContexts,
    selectedTextNoteContexts: retryPair.userMessage.selectedTextNoteContexts,
    selectedPaperContexts: contextPlan.paperContexts,
    pdfPaperContexts: retryPair.userMessage.pdfPaperContexts,
    fullTextPaperContexts: contextPlan.fullTextPaperContexts,
    pinnedPaperContexts: retryPair.userMessage.pinnedPaperContexts,
    citationPaperContexts: retryPair.userMessage.citationPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
    attachedConversations: retryPair.userMessage.attachedConversations,
    attachments,
    skillAttachments: attachments,
    localDocuments: retryLocalDocuments,
    screenshots: allImages,
    forcedSkillIds: retryPair.userMessage.forcedSkillIds,
  };
}

function codexRetryRequestParams(
  site: CodexRetryRequestSite,
): BuildAgentRuntimeRequestParams {
  return toAgentRuntimeRequestParams(codexRetryRequestContext(site), {
    conversationKey: site.conversationKey,
    conversationGeneration: site.conversationGeneration,
    sourceMessageTimestamp: site.retryPair.userMessage.timestamp,
    item: site.item,
    userText: site.userText,
    effectiveRequestConfig: site.effectiveRequestConfig,
    history: site.llmHistory,
  });
}

function codexRetrySkillContext(
  site: CodexRetryRequestSite,
): CodexNativeSkillContext {
  return toCodexNativeSkillContext(codexRetryRequestContext(site));
}

type ContextPlanForRequest = {
  combinedContext: string;
  contextPlacement: DocumentContextPlacement;
  strategy: ContextAssemblyStrategy;
  assistantInstruction?: string;
  contextCache?: import("../../contextCache/manager").ContextCachePlan;
  paperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
  citationPaperContexts: PaperContextRef[];
  quoteCitations: QuoteCitation[];
  recentPaperContexts: PaperContextRef[];
  readStrategy?: LibraryChatReadStrategyDiagnostics;
  coverageReceipt?: LibraryChatCoverageReceipt;
  fullReadReceipt?: FullReadCoverageReceipt;
  modelImages?: string[];
};

type PreparedContextPlanChatRequest = {
  finalPrepared: PreparedChatRequest;
  systemMessages: string[];
  inputCapEffects: PreparedChatRequest["inputCap"]["effects"];
  workflowTestIntercepted: boolean;
};

async function prepareFinalContextPlanChatRequest(params: {
  requestParams: ChatParams;
  contextPlan: ContextPlanForRequest;
  combinedContext: string;
  /** The conversation sent on; a side chat's adds its background block. */
  conversationKey?: number;
}): Promise<PreparedContextPlanChatRequest> {
  // A temporary side chat reads the window's main chat as background, as a
  // system message: never a chip, never a user message, never stored.
  const ephemeralBackgroundBlock =
    params.conversationKey === undefined
      ? ""
      : buildEphemeralBackgroundContextBlock(params.conversationKey);
  const withEphemeralBackground = (messages: string[]): string[] =>
    ephemeralBackgroundBlock
      ? [...messages, ephemeralBackgroundBlock]
      : messages;
  const previewSystemMessages = withEphemeralBackground(
    buildContextPlanSystemMessages({
      strategy: params.contextPlan.strategy,
      assistantInstruction: params.contextPlan.assistantInstruction,
      coverageReceiptText:
        params.contextPlan.fullReadReceipt?.text ||
        params.contextPlan.coverageReceipt?.text,
    }),
  );
  // The chat's memory snapshot, so the system message is the same on every
  // turn and the provider's prompt cache keeps hitting. Only Codex can edit
  // the memory files from here (its own file tools).
  const requestParams: ChatParams = {
    ...params.requestParams,
    memory: await memoryForConversation(params.conversationKey, {
      canEditFiles: params.requestParams.authMode === "codex_app_server",
    }),
  };
  const preview = prepareChatRequest({
    ...requestParams,
    systemMessages: previewSystemMessages,
  });
  const systemMessages = withEphemeralBackground(
    buildContextPlanSystemMessages({
      strategy: params.contextPlan.strategy,
      assistantInstruction: params.contextPlan.assistantInstruction,
      coverageReceiptText:
        params.contextPlan.fullReadReceipt?.text ||
        params.contextPlan.coverageReceipt?.text,
      inputCapEffects: preview.inputCap.effects,
    }),
  );
  const finalPrepared = prepareChatRequest({
    ...requestParams,
    systemMessages,
  });
  const workflowTestFinalRequestInterceptor =
    getWorkflowTestFinalRequestInterceptor();
  let workflowTestIntercepted = false;
  if (workflowTestFinalRequestInterceptor) {
    workflowTestIntercepted =
      (await workflowTestFinalRequestInterceptor({
        prompt: params.requestParams.prompt,
        historyTexts: (params.requestParams.history || []).map((message) =>
          typeof message.content === "string"
            ? message.content
            : JSON.stringify(message.content ?? ""),
        ),
        providerProtocol: finalPrepared.providerProtocol,
        finalMessageRoles: finalPrepared.messages.map(
          (message) => message.role,
        ),
        combinedContext: params.combinedContext,
        strategy: params.contextPlan.strategy,
        systemMessages,
        inputCap: {
          limitTokens: finalPrepared.inputCap.limitTokens,
          limitSource: finalPrepared.inputCap.limitSource,
          estimatedAfterTokens: finalPrepared.inputCap.estimatedAfterTokens,
        },
        inputCapEffects: preview.inputCap.effects,
        readStrategy: params.contextPlan.readStrategy,
        coverageReceipt: params.contextPlan.coverageReceipt,
        fullReadReceipt: params.contextPlan.fullReadReceipt,
      })) === true;
  }
  return {
    finalPrepared,
    systemMessages,
    inputCapEffects: preview.inputCap.effects,
    workflowTestIntercepted,
  };
}

function shouldUseCodexNativeLightContext(params: {
  isCodexNativeTurn: boolean;
}): boolean {
  return params.isCodexNativeTurn && isCodexZoteroMcpToolsEnabled();
}

function buildLightCodexNativeMcpContextPlan(params: {
  paperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
  selectedCollectionContexts?: CollectionContextRef[];
  selectedTagContexts?: TagContextRef[];
  recentPaperContexts: PaperContextRef[];
  setStatusSafely: (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => void;
}): ContextPlanForRequest {
  params.setStatusSafely("Using Codex native Zotero tools", "sending");
  return {
    combinedContext: "",
    contextPlacement: "turn",
    strategy: "general-retrieval",
    assistantInstruction: "",
    paperContexts: params.paperContexts,
    fullTextPaperContexts: params.fullTextPaperContexts,
    citationPaperContexts: mergeCitationPaperContexts(
      params.paperContexts,
      params.fullTextPaperContexts,
    ),
    quoteCitations: [],
    recentPaperContexts: params.recentPaperContexts,
  };
}

async function buildContextPlanForRequest(params: {
  item: Zotero.Item;
  contextSource?: ResolvedContextSource | null;
  question: string;
  images?: string[];
  selectedTextSources?: SelectedTextSource[];
  resolvedSelectedTextAnchors?: ResolvedSelectedTextAnchor[];
  paperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
  selectedCollectionContexts?: CollectionContextRef[];
  selectedTagContexts?: TagContextRef[];
  recentPaperContexts: PaperContextRef[];
  history: ChatMessage[];
  effectiveRequestConfig: EffectiveRequestConfig;
  pdfPaperContexts?: PaperContextRef[];
  pdfUploadSystemMessages?: string[];
  signal?: AbortSignal;
  setStatusSafely: (
    text: string,
    kind: Parameters<typeof setStatus>[2],
  ) => void;
}): Promise<ContextPlanForRequest> {
  const pdfModePaperKeys = new Set(
    (params.pdfPaperContexts || []).map((paper) =>
      completePaperContextKey(paper, params.item.libraryID),
    ),
  );
  const explicitPaperContext = normalizePaperContexts(
    params.contextSource?.paperContext
      ? [params.contextSource.paperContext]
      : [],
  )[0];
  const explicitContextItem =
    params.contextSource?.contextItem ||
    (explicitPaperContext
      ? Zotero.Items.get(explicitPaperContext.contextItemId) || null
      : null);
  const contextSource =
    params.contextSource ||
    (explicitPaperContext
      ? {
          contextItem: explicitContextItem,
          paperContext: explicitPaperContext,
          statusText: explicitPaperContext.attachmentTitle
            ? `using the selected ${explicitPaperContext.attachmentTitle} as context`
            : "using the selected attachment as context",
        }
      : resolveContextSourceItem(params.item));
  params.setStatusSafely(contextSource.statusText, "sending");
  const rawActiveContextItem = contextSource.contextItem;
  // If the active paper is in PDF mode (sent as file attachment),
  // exclude it from the text retrieval pipeline entirely.
  const activeContextItemInPdfMode = (() => {
    if (!rawActiveContextItem || !pdfModePaperKeys.size) return false;
    const autoLoaded = resolveAutoLoadedPaperContextForItem(
      params.item,
      contextSource,
    );
    if (!autoLoaded) return false;
    return pdfModePaperKeys.has(
      completePaperContextKey(autoLoaded, params.item.libraryID),
    );
  })();
  const activeContextItem = activeContextItemInPdfMode
    ? null
    : rawActiveContextItem;
  const conversationMode: "open" | "paper" =
    resolveDisplayConversationKind(params.item) === "global" ? "open" : "paper";
  const memoryText = getCachedMemoryPromptText();
  const systemPrompt =
    [memoryText.instructions, memoryText.memory].filter(Boolean).join("\n\n") ||
    undefined;

  const plan = await resolveMultiContextPlan({
    activeContextItem,
    conversationMode,
    question: params.question,
    contextPrefix: "",
    // Exclude PDF-mode papers from the text retrieval pipeline
    paperContexts: pdfModePaperKeys.size
      ? params.paperContexts.filter(
          (p) =>
            !pdfModePaperKeys.has(
              completePaperContextKey(p, params.item.libraryID),
            ),
        )
      : params.paperContexts,
    fullTextPaperContexts: params.fullTextPaperContexts,
    collectionContexts: params.selectedCollectionContexts,
    tagContexts: params.selectedTagContexts,
    historyPaperContexts: params.recentPaperContexts,
    history: params.history,
    images: params.images,
    model: params.effectiveRequestConfig.model,
    reasoning: params.effectiveRequestConfig.reasoning,
    advanced: params.effectiveRequestConfig.advanced,
    apiBase: params.effectiveRequestConfig.apiBase,
    apiKey: params.effectiveRequestConfig.apiKey,
    authMode: params.effectiveRequestConfig.authMode,
    providerProtocol: params.effectiveRequestConfig.providerProtocol,
    resolvedSelectedTextAnchors: params.resolvedSelectedTextAnchors,
    systemPrompt,
    signal: params.signal,
  });

  if (plan.selectedPaperCount > 0) {
    const modeStatus =
      plan.contextCache?.enabled && plan.contextCache.statusLabel
        ? plan.strategy === "paper-cache-full"
          ? `${plan.contextCache.statusLabel} (${plan.selectedPaperCount} papers)`
          : plan.contextCache.statusLabel
        : plan.strategy === "paper-first-full"
          ? "Using full paper text (first turn)"
          : plan.strategy === "paper-exhaustive-full"
            ? plan.fullReadReceipt?.complete
              ? `Read full text (${plan.fullReadReceipt.processedChunks} chunks)`
              : `Full-text read partial (${plan.fullReadReceipt?.processedChunks || 0}/${
                  plan.fullReadReceipt?.totalChunks || 0
                } chunks)`
            : plan.strategy === "paper-followup-retrieval"
              ? `Retrieval (${plan.selectedChunkCount} chunks)`
              : plan.mode === "full"
                ? `Using full context (${plan.selectedPaperCount} papers)`
                : `Retrieval (${plan.selectedPaperCount} papers, ${plan.selectedChunkCount} chunks)`;
    params.setStatusSafely(modeStatus, "sending");
  }
  appLogger.debug("LLM: Multi-context plan", {
    mode: plan.mode,
    strategy: plan.strategy,
    selectedPaperCount: plan.selectedPaperCount,
    selectedChunkCount: plan.selectedChunkCount,
    contextBudgetTokens: plan.contextBudget.contextBudgetTokens,
    usedContextTokens: plan.usedContextTokens,
    contextCache: plan.contextCache
      ? {
          enabled: plan.contextCache.enabled,
          mode: plan.contextCache.mode,
          provider: plan.contextCache.provider,
          reason: plan.contextCache.reason,
          contextTokens: plan.contextCache.contextTokens,
        }
      : undefined,
  });
  const planContext = sanitizeText(plan.contextText || "").trim();
  // Include provider-uploaded PDF content (Qwen fileid://, Kimi extracted text)
  const uploadedPdfContext = (params.pdfUploadSystemMessages || [])
    .map((msg) => sanitizeText(msg).trim())
    .filter(Boolean)
    .join("\n\n");

  const combinedContext = [planContext, uploadedPdfContext]
    .filter(Boolean)
    .join("\n\n");

  return {
    combinedContext,
    contextPlacement: documentContextPlacementFor(plan.mode),
    strategy: plan.strategy,
    assistantInstruction: plan.assistantInstruction,
    contextCache: plan.contextCache,
    paperContexts: params.paperContexts,
    fullTextPaperContexts: params.fullTextPaperContexts,
    citationPaperContexts: mergeCitationPaperContexts(
      params.paperContexts,
      params.fullTextPaperContexts,
      plan.citationPaperContexts,
    ),
    quoteCitations: plan.quoteCitations || [],
    recentPaperContexts: params.recentPaperContexts,
    readStrategy: plan.readStrategy,
    coverageReceipt: plan.coverageReceipt,
    fullReadReceipt: plan.fullReadReceipt,
    modelImages: plan.modelImages,
  };
}

const queuedPanelRefreshes = new WeakMap<
  Element,
  Set<ReturnType<typeof createCoalescedFrameScheduler>>
>();
type QueuedRefresh = (() => void) & { flush: () => void };

function createQueuedRefresh(
  refresh: () => void,
  body?: Element,
): QueuedRefresh {
  const scheduler = createCoalescedFrameScheduler({
    getWindow: () =>
      body?.ownerDocument?.defaultView || Zotero.getMainWindow?.(),
    run: () => {
      if (body) queuedPanelRefreshes.get(body)?.delete(scheduler);
      // A closed sender still runs the refresh: it skips the dead body and
      // keeps the other panels showing the conversation up to date.
      refresh();
    },
  });
  const schedule = () => {
    if (body) {
      let pending = queuedPanelRefreshes.get(body);
      if (!pending) {
        pending = new Set();
        queuedPanelRefreshes.set(body, pending);
      }
      pending.add(scheduler);
    }
    scheduler.schedule();
  };
  schedule.flush = () => scheduler.flush();
  return schedule;
}

export function disposeChatRendering(body: Element): void {
  for (const scheduler of queuedPanelRefreshes.get(body) || [])
    scheduler.cancel();
  queuedPanelRefreshes.delete(body);
  const box = body.querySelector<HTMLDivElement>("#llm-chat-box");
  if (!box) return;
  disposeChatScrollViewport(box);
  for (const view of mountedAssistantViews.get(box)?.values() || [])
    disposeMountedAssistantView(view);
  mountedAssistantViews.delete(box);
}

function waitForUiStep(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

const ROSE_LOADER_SVG_NS = "http://www.w3.org/2000/svg";

function mountClaudeRoseThreeLoader(
  host: HTMLElement,
  startedAt: number,
): void {
  const doc = host.ownerDocument;
  if (!doc) return;
  const win = doc.defaultView;
  if (!win) return;

  const svg = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "svg",
  ) as unknown as SVGSVGElement;
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("llm-rose-loader-svg");

  const group = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "g",
  ) as unknown as SVGGElement;
  const path = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "path",
  ) as unknown as SVGPathElement;
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("stroke-width", "4.4");
  path.setAttribute("opacity", "0.1");
  group.appendChild(path);

  const particleCount = 85;
  const trailSpan = 0.34;
  const durationMs = 4600;
  const rotationDurationMs = 28000;
  const pulseDurationMs = 4200;
  const spiralR = 5.0;
  const spiralr = 1.0;
  const spiralScale = 2.2;
  const spiralBreath = 0.45;
  const spirald = 3.0;
  const particles = Array.from({ length: particleCount }, () => {
    const circle = doc.createElementNS(
      ROSE_LOADER_SVG_NS,
      "circle",
    ) as unknown as SVGCircleElement;
    circle.setAttribute("fill", "currentColor");
    group.appendChild(circle);
    return circle;
  });

  svg.appendChild(group);
  host.replaceChildren(svg);

  const normalizeProgress = (progress: number) => ((progress % 1) + 1) % 1;
  const getDetailScale = (elapsedMs: number) => {
    const pulseProgress = (elapsedMs % pulseDurationMs) / pulseDurationMs;
    const pulseAngle = pulseProgress * Math.PI * 2;
    return 0.52 + ((Math.sin(pulseAngle + 0.55) + 1) / 2) * 0.48;
  };
  const getRotation = (elapsedMs: number) =>
    -((elapsedMs % rotationDurationMs) / rotationDurationMs) * 360;
  const getPoint = (progress: number, detailScale: number) => {
    const t = progress * Math.PI * 2;
    const d = spirald + detailScale * 0.25;
    const baseX =
      (spiralR - spiralr) * Math.cos(t) +
      d * Math.cos(((spiralR - spiralr) / spiralr) * t);
    const baseY =
      (spiralR - spiralr) * Math.sin(t) -
      d * Math.sin(((spiralR - spiralr) / spiralr) * t);
    const scale = spiralScale + detailScale * spiralBreath;
    return {
      x: 50 + baseX * scale,
      y: 50 + baseY * scale,
    };
  };
  const buildPath = (detailScale: number, steps = 480) => {
    let d = "";
    for (let index = 0; index <= steps; index += 1) {
      const point = getPoint(index / steps, detailScale);
      d += `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)} `;
    }
    return d.trim();
  };

  let rafId = 0;
  const render = () => {
    if (!host.isConnected) {
      if (rafId) win.cancelAnimationFrame(rafId);
      return;
    }
    const elapsedMs = Date.now() - startedAt;
    const progress = (elapsedMs % durationMs) / durationMs;
    const detailScale = getDetailScale(elapsedMs);
    group.setAttribute(
      "transform",
      `rotate(${getRotation(elapsedMs).toFixed(3)} 50 50)`,
    );
    path.setAttribute("d", buildPath(detailScale));
    for (let index = 0; index < particles.length; index += 1) {
      const tailOffset = index / Math.max(1, particleCount - 1);
      const point = getPoint(
        normalizeProgress(progress - tailOffset * trailSpan),
        detailScale,
      );
      const fade = Math.pow(1 - tailOffset, 0.56);
      const particle = particles[index]!;
      particle.setAttribute("cx", point.x.toFixed(2));
      particle.setAttribute("cy", point.y.toFixed(2));
      particle.setAttribute("r", (0.9 + fade * 2.7).toFixed(2));
      particle.setAttribute("opacity", (0.04 + fade * 0.96).toFixed(3));
    }
    rafId = win.requestAnimationFrame(render);
  };

  rafId = win.requestAnimationFrame(render);
}

export type LatestRetryPair = {
  userIndex: number;
  userMessage: Message;
  assistantMessage: Message;
};

// The answer fields a retry can change before it fails and restores the
// previous answer. `streaming` is not kept: a restored answer is settled.
type AssistantMessageSnapshot = Pick<
  Message,
  | "text"
  | "timestamp"
  | "runMode"
  | "agentRunId"
  | "waitingAnimationStartedAt"
  | "modelName"
  | "modelEntryId"
  | "modelProviderLabel"
  | "pendingAgentTraceEvents"
  | "generatedImages"
  | "reasoningSummary"
  | "reasoningDetails"
  | "reasoningOpen"
  | "interrupted"
  | "completionStatus"
  | "completionReason"
  | "webchatRunState"
  | "webchatCompletionReason"
  | "quoteCitations"
  | "quoteDisplayOverride"
  | "documentId"
  | "planDocumentId"
>;

export function findLatestRetryPair(
  history: Message[],
): LatestRetryPair | null {
  for (let i = history.length - 1; i >= 1; i--) {
    if (history[i]?.role !== "assistant") continue;
    if (history[i - 1]?.role !== "user") return null;
    return {
      userIndex: i - 1,
      userMessage: history[i - 1],
      assistantMessage: history[i],
    };
  }
  return null;
}

function takeAssistantSnapshot(message: Message): AssistantMessageSnapshot {
  return {
    text: message.text,
    timestamp: message.timestamp,
    runMode: message.runMode,
    agentRunId: message.agentRunId,
    waitingAnimationStartedAt: message.waitingAnimationStartedAt,
    modelName: message.modelName,
    modelEntryId: message.modelEntryId,
    modelProviderLabel: message.modelProviderLabel,
    pendingAgentTraceEvents: message.pendingAgentTraceEvents
      ? message.pendingAgentTraceEvents.map((entry) => ({
          ...entry,
          payload: { ...entry.payload },
        }))
      : undefined,
    generatedImages: message.generatedImages
      ? message.generatedImages.map((entry) => ({ ...entry }))
      : undefined,
    reasoningSummary: message.reasoningSummary,
    reasoningDetails: message.reasoningDetails,
    reasoningOpen: message.reasoningOpen,
    interrupted: message.interrupted,
    completionStatus: message.completionStatus,
    completionReason: message.completionReason,
    webchatRunState: message.webchatRunState,
    webchatCompletionReason: message.webchatCompletionReason,
    quoteCitations: message.quoteCitations
      ? message.quoteCitations.map((entry) => ({ ...entry }))
      : undefined,
    quoteDisplayOverride: message.quoteDisplayOverride
      ? {
          markdown: message.quoteDisplayOverride.markdown,
          quoteCitations: message.quoteDisplayOverride.quoteCitations?.map(
            (entry) => ({ ...entry }),
          ),
        }
      : undefined,
    documentId: message.documentId,
    planDocumentId: message.planDocumentId,
  };
}

function restoreAssistantSnapshot(
  message: Message,
  snapshot: AssistantMessageSnapshot,
): void {
  message.text = snapshot.text;
  message.timestamp = snapshot.timestamp;
  message.runMode = snapshot.runMode;
  message.agentRunId = snapshot.agentRunId;
  message.waitingAnimationStartedAt = snapshot.waitingAnimationStartedAt;
  message.modelName = snapshot.modelName;
  message.modelEntryId = snapshot.modelEntryId;
  message.modelProviderLabel = snapshot.modelProviderLabel;
  message.pendingAgentTraceEvents = snapshot.pendingAgentTraceEvents
    ? snapshot.pendingAgentTraceEvents.map((entry) => ({
        ...entry,
        payload: { ...entry.payload },
      }))
    : undefined;
  message.generatedImages = snapshot.generatedImages
    ? snapshot.generatedImages.map((entry) => ({ ...entry }))
    : undefined;
  message.reasoningSummary = snapshot.reasoningSummary;
  message.reasoningDetails = snapshot.reasoningDetails;
  message.reasoningOpen = snapshot.reasoningOpen;
  message.interrupted = snapshot.interrupted;
  message.completionStatus = snapshot.completionStatus;
  message.completionReason = snapshot.completionReason;
  message.webchatRunState = snapshot.webchatRunState;
  message.webchatCompletionReason = snapshot.webchatCompletionReason;
  message.quoteCitations = snapshot.quoteCitations
    ? snapshot.quoteCitations.map((entry) => ({ ...entry }))
    : undefined;
  message.quoteDisplayOverride = snapshot.quoteDisplayOverride
    ? {
        markdown: snapshot.quoteDisplayOverride.markdown,
        quoteCitations: snapshot.quoteDisplayOverride.quoteCitations?.map(
          (entry) => ({ ...entry }),
        ),
      }
    : undefined;
  message.documentId = snapshot.documentId;
  message.planDocumentId = snapshot.planDocumentId;
  message.streaming = false;
}

function applyWebChatAnswerSnapshot(
  message: Message,
  text: string,
  snapshot: {
    runState?:
      | "submitted"
      | "active"
      | "settling"
      | "done"
      | "incomplete"
      | "error"
      | null;
    completionReason?: "settled" | "forced_cancel" | "timeout" | "error" | null;
    remoteChatUrl?: string | null;
    remoteChatId?: string | null;
  },
): void {
  message.text = sanitizeText(text || "");
  message.timestamp = Date.now();
  // [webchat] Capture chat URL from streaming snapshots so it's available for refresh
  if (snapshot.remoteChatUrl) message.webchatChatUrl = snapshot.remoteChatUrl;
  if (snapshot.remoteChatId) message.webchatChatId = snapshot.remoteChatId;
  if (
    snapshot.runState === "done" ||
    snapshot.runState === "incomplete" ||
    snapshot.runState === "error"
  ) {
    message.webchatRunState = snapshot.runState;
    message.webchatCompletionReason = snapshot.completionReason || null;
  } else {
    message.webchatRunState = undefined;
    message.webchatCompletionReason = null;
  }
}

function applyWebChatThinkingSnapshot(
  message: Message,
  text: string,
  snapshot: {
    runState?:
      | "submitted"
      | "active"
      | "settling"
      | "done"
      | "incomplete"
      | "error"
      | null;
    completionReason?: "settled" | "forced_cancel" | "timeout" | "error" | null;
  },
): void {
  const sanitized = sanitizeText(text || "");
  message.reasoningDetails = sanitized || undefined;
  message.reasoningOpen = sanitized ? isReasoningExpandedByDefault() : false;
  if (
    snapshot.runState === "done" ||
    snapshot.runState === "incomplete" ||
    snapshot.runState === "error"
  ) {
    message.webchatRunState = snapshot.runState;
    message.webchatCompletionReason = snapshot.completionReason || null;
  }
}

function getWebChatRunStateLabel(message: Message): string | null {
  if (message.webchatRunState === "incomplete") {
    switch (message.webchatCompletionReason) {
      case "forced_cancel":
        return "Partial only — chat stayed busy and needed a forced stop";
      case "timeout":
        return "Partial only — final answer was not verified before timeout";
      case "error":
      default:
        return "Partial only — final answer not verified";
    }
  }
  if (message.webchatRunState === "error") {
    return "Web sync ended with an error";
  }
  return null;
}

function reconstructRetryPayload(
  userMessage: Message,
  options?: {
    resolvedSelectedTextAnchors?: ResolvedSelectedTextAnchor[];
    includeAnchorContext?: boolean;
  },
): {
  question: string;
  /** The user's own words, without the quotes and files `question` adds. */
  promptText: string;
  screenshotImages: string[];
  attachments: ChatAttachment[];
  paperContexts: PaperContextRef[];
  pdfPaperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
  selectedCollectionContexts: CollectionContextRef[];
  selectedTagContexts: TagContextRef[];
} {
  const selectedTextContexts = synthesizeSelectedTextContexts({
    selectedTextContexts: userMessage.selectedTextContexts,
    selectedTexts: userMessage.selectedTexts,
    legacySelectedText: userMessage.selectedText,
    selectedTextSources: userMessage.selectedTextSources,
    selectedTextPaperContexts: userMessage.selectedTextPaperContexts,
    selectedTextNoteContexts: userMessage.selectedTextNoteContexts,
    sanitizeText,
  });
  const selectedTexts = selectedTextContexts.map((context) => context.text);
  const selectedTextSources = selectedTextContexts.map(
    (context) => context.source,
  );
  const selectedTextPaperContexts = selectedTextContexts.map(
    (context) => context.paperContext,
  );
  const primarySelectedText = selectedTexts[0] || "";
  const fileAttachments = normalizeEditableAttachments(userMessage.attachments);
  const promptText = resolvePromptText(
    sanitizeText(userMessage.text || ""),
    primarySelectedText,
    fileAttachments.length > 0,
  );
  const composedQuestionBase = primarySelectedText
    ? buildQuestionWithSelectedTextContexts(
        selectedTexts,
        selectedTextSources,
        promptText,
        {
          selectedTextContexts,
          selectedTextPaperContexts,
          resolvedSelectedTextAnchors: options?.resolvedSelectedTextAnchors,
          includeAnchorContext: options?.includeAnchorContext,
          includePaperAttribution: selectedTextPaperContexts.some((entry) =>
            Boolean(entry),
          ),
        },
      )
    : promptText;
  const question = buildModelPromptWithFileContext(
    composedQuestionBase,
    fileAttachments,
  );
  const screenshotImages = Array.isArray(userMessage.screenshotImages)
    ? userMessage.screenshotImages
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, MAX_SELECTED_IMAGES)
    : [];
  const { paperContexts, pdfPaperContexts, fullTextPaperContexts } =
    normalizeStoredPaperContextRoutes({
      paperContexts: userMessage.paperContexts,
      pdfPaperContexts: userMessage.pdfPaperContexts,
      fullTextPaperContexts:
        userMessage.fullTextPaperContexts || userMessage.pinnedPaperContexts,
    });
  const selectedCollectionContexts = normalizeCollectionContexts(
    userMessage.selectedCollectionContexts,
  );
  const selectedTagContexts = normalizeTagContexts(
    userMessage.selectedTagContexts,
  );
  return {
    question,
    promptText,
    screenshotImages,
    attachments: fileAttachments,
    paperContexts,
    pdfPaperContexts,
    fullTextPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
  };
}

function buildHistoryMessageForLLM(message: Message): ChatMessage {
  if (message.role === "assistant") {
    return {
      role: "assistant",
      content: sanitizeText(message.text || ""),
    };
  }
  const { question } = reconstructRetryPayload(message);
  return {
    role: "user",
    content: question.trim() ? question : sanitizeText(message.text || ""),
  };
}

/**
 * The part of a conversation the model is given: at most the newest window.
 * The loaded list can be longer, once the reader has scrolled up to older
 * messages or the conversation grew past the window while open.
 */
function modelWindowOf<T>(history: T[]): T[] {
  return history.length > RECENT_MESSAGE_WINDOW
    ? history.slice(-RECENT_MESSAGE_WINDOW)
    : history;
}

function buildLLMHistoryMessages(history: Message[]): ChatMessage[] {
  return history.map((message) => buildHistoryMessageForLLM(message));
}

function normalizeModelFileAttachments(
  attachments?: ChatAttachment[],
  options?: {
    authMode?: string;
    runtimeMode?: ChatRuntimeMode;
  },
): ChatFileAttachment[] {
  if (
    shouldApplyCodexAppServerNativeAttachmentPolicy({
      authMode: options?.authMode,
    })
  ) {
    return [];
  }
  if (!Array.isArray(attachments) || !attachments.length) return [];
  return attachments
    .filter(
      (attachment) =>
        Boolean(attachment) &&
        typeof attachment === "object" &&
        attachment.category !== "image" &&
        typeof attachment.name === "string" &&
        attachment.name.trim() &&
        typeof attachment.storedPath === "string" &&
        attachment.storedPath.trim(),
    )
    .map((attachment) => ({
      name: attachment.name.trim(),
      mimeType:
        typeof attachment.mimeType === "string" && attachment.mimeType.trim()
          ? attachment.mimeType.trim()
          : "application/octet-stream",
      storedPath: attachment.storedPath?.trim(),
      contentHash:
        typeof attachment.contentHash === "string" &&
        /^[a-f0-9]{64}$/i.test(attachment.contentHash.trim())
          ? attachment.contentHash.trim().toLowerCase()
          : undefined,
    }));
}

export type EditLatestTurnMarker = {
  conversationKey: number;
  userTimestamp: number;
  assistantTimestamp: number;
};

export type EditLatestTurnResult =
  | "ok"
  | "missing"
  | "stale"
  | "persist-failed"
  | "cancelled"
  | "retry-failed";

function normalizeEditableAttachments(
  attachments?: ChatAttachment[],
): ChatAttachment[] {
  const normalized = (
    Array.isArray(attachments)
      ? attachments.filter(
          (attachment) =>
            Boolean(attachment) &&
            typeof attachment === "object" &&
            typeof attachment.id === "string" &&
            attachment.id.trim() &&
            typeof attachment.name === "string" &&
            attachment.name.trim() &&
            attachment.category !== "image",
        )
      : []
  ) as ChatAttachment[];
  return normalized.map((attachment) => ({
    ...attachment,
    id: attachment.id.trim(),
    name: attachment.name.trim(),
    mimeType:
      typeof attachment.mimeType === "string" && attachment.mimeType.trim()
        ? attachment.mimeType.trim()
        : "application/octet-stream",
    sizeBytes: Number.isFinite(attachment.sizeBytes)
      ? Math.max(0, attachment.sizeBytes)
      : 0,
    textContent:
      typeof attachment.textContent === "string"
        ? attachment.textContent
        : undefined,
    storedPath:
      typeof attachment.storedPath === "string" && attachment.storedPath.trim()
        ? attachment.storedPath.trim()
        : undefined,
    contentHash:
      typeof attachment.contentHash === "string" &&
      /^[a-f0-9]{64}$/i.test(attachment.contentHash.trim())
        ? attachment.contentHash.trim().toLowerCase()
        : undefined,
  }));
}

function getPdfPaperAttachmentContextItemId(
  attachment: ChatAttachment,
): number | null {
  if (typeof attachment.id !== "string") return null;
  const match = attachment.id.match(/^pdf-(?:paper|page)-(\d+)-/);
  if (!match) return null;
  const contextItemId = Number(match[1]);
  return Number.isFinite(contextItemId) && contextItemId > 0
    ? Math.floor(contextItemId)
    : null;
}

function isSameRetryModelTarget(params: {
  userMessage: Message;
  previousAssistant?: Pick<
    Message,
    "modelName" | "modelEntryId" | "modelProviderLabel"
  >;
  effectiveRequestConfig: EffectiveRequestConfig;
}): boolean {
  const storedEntryId =
    params.userMessage.modelEntryId || params.previousAssistant?.modelEntryId;
  if (storedEntryId && params.effectiveRequestConfig.modelEntryId) {
    return storedEntryId === params.effectiveRequestConfig.modelEntryId;
  }
  const storedModel = (
    params.userMessage.modelName ||
    params.previousAssistant?.modelName ||
    ""
  ).trim();
  const targetModel = (params.effectiveRequestConfig.model || "").trim();
  if (storedModel && targetModel && storedModel !== targetModel) return false;
  const storedProvider = (
    params.userMessage.modelProviderLabel ||
    params.previousAssistant?.modelProviderLabel ||
    ""
  ).trim();
  const targetProvider = (
    params.effectiveRequestConfig.modelProviderLabel || ""
  ).trim();
  if (storedProvider && targetProvider && storedProvider !== targetProvider) {
    return false;
  }
  return Boolean(storedEntryId || storedModel || storedProvider);
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)),
    );
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

async function renderRetryPdfPaperImages(params: {
  attachments: ChatAttachment[];
  existingImages: string[];
  maxImages: number;
}): Promise<string[]> {
  const contextItemIds = Array.from(
    new Set(
      params.attachments
        .map(getPdfPaperAttachmentContextItemId)
        .filter((id): id is number => id !== null),
    ),
  );
  if (!contextItemIds.length) return [];
  const remaining = Math.max(
    0,
    Math.floor(params.maxImages) - params.existingImages.length,
  );
  if (remaining <= 0) return [];
  const [{ renderAllPdfPages }, { readAttachmentBytes }] = await Promise.all([
    import("../../agent/services/pdfPageService"),
    import("../../services/attachmentStorage"),
  ]);
  const images: string[] = [];
  for (const contextItemId of contextItemIds) {
    if (images.length >= remaining) break;
    const pages = await renderAllPdfPages(contextItemId, {
      maxPages: remaining - images.length,
    });
    for (const page of pages) {
      if (images.length >= remaining) break;
      const bytes = await readAttachmentBytes(page.storedPath);
      if (bytes.byteLength > 0) {
        images.push(bytesToDataUrl(bytes, "image/png"));
      }
    }
  }
  return images;
}

async function resolveRetryModelInputs(params: {
  userMessage: Message;
  previousAssistant?: Pick<
    Message,
    "modelName" | "modelEntryId" | "modelProviderLabel"
  >;
  visibleAttachments: ChatAttachment[];
  screenshotImages: string[];
  modelAttachmentsOverride?: ChatAttachment[];
  effectiveRequestConfig: EffectiveRequestConfig;
}): Promise<{
  modelAttachments?: ChatAttachment[];
  screenshotImages: string[];
  pdfUploadSystemMessages?: string[];
}> {
  const visibleAttachments = normalizeEditableAttachments(
    params.visibleAttachments,
  );
  const modelAttachmentsOverride =
    params.modelAttachmentsOverride !== undefined
      ? normalizeEditableAttachments(params.modelAttachmentsOverride)
      : undefined;
  const pdfSupport = resolveProviderCapabilities({
    model: params.effectiveRequestConfig.model,
    protocol: params.effectiveRequestConfig.providerProtocol,
    authMode: params.effectiveRequestConfig.authMode,
    apiBase: params.effectiveRequestConfig.apiBase,
    inputMode: params.effectiveRequestConfig.advanced?.inputMode,
  }).pdf;
  if (
    params.effectiveRequestConfig.providerProtocol !== "web_sync" &&
    pdfSupport !== "native" &&
    (visibleAttachments.some(isPdfAttachment) ||
      (modelAttachmentsOverride || []).some(isPdfAttachment))
  ) {
    throw new Error(FULL_PDF_UNSUPPORTED_MESSAGE);
  }
  if (modelAttachmentsOverride !== undefined) {
    return {
      modelAttachments: modelAttachmentsOverride,
      screenshotImages: params.screenshotImages,
    };
  }
  const pdfPaperAttachments = visibleAttachments.filter(
    (attachment) => getPdfPaperAttachmentContextItemId(attachment) !== null,
  );
  if (
    pdfSupport !== "upload" &&
    Array.isArray(params.userMessage.modelAttachments) &&
    isSameRetryModelTarget({
      userMessage: params.userMessage,
      previousAssistant: params.previousAssistant,
      effectiveRequestConfig: params.effectiveRequestConfig,
    })
  ) {
    return {
      modelAttachments: params.userMessage.modelAttachments,
      screenshotImages: params.screenshotImages,
    };
  }

  if (!visibleAttachments.length) {
    return { screenshotImages: params.screenshotImages };
  }

  const modelAttachments =
    pdfSupport === "none"
      ? visibleAttachments.filter((attachment) => attachment.category !== "pdf")
      : pdfSupport === "vision" || pdfSupport === "upload"
        ? visibleAttachments.filter(
            (attachment) =>
              getPdfPaperAttachmentContextItemId(attachment) === null,
          )
        : visibleAttachments;
  const pdfUploadSystemMessages: string[] = [];
  if (pdfSupport === "upload" && pdfPaperAttachments.length) {
    const missingStoredPath = pdfPaperAttachments.find(
      (attachment) => !(attachment.storedPath || "").trim(),
    );
    if (missingStoredPath) {
      const name =
        typeof missingStoredPath.name === "string" &&
        missingStoredPath.name.trim()
          ? missingStoredPath.name.trim()
          : "the PDF";
      throw new Error(
        `Cannot retry PDF upload because ${name} is missing its locally persisted PDF. Re-send the paper or switch models.`,
      );
    }
    const apiBase = (params.effectiveRequestConfig.apiBase || "").trim();
    const apiKey = (params.effectiveRequestConfig.apiKey || "").trim();
    if (!apiBase || !apiKey) {
      throw new Error("PDF upload requires a configured provider API key.");
    }
    const [
      { detectPdfUploadProvider, uploadPdfForProvider },
      { readAttachmentBytes },
    ] = await Promise.all([
      import("../../utils/pdfUploadPreprocessor"),
      import("../../services/attachmentStorage"),
    ]);
    const provider = detectPdfUploadProvider(apiBase);
    for (const attachment of pdfPaperAttachments) {
      const storedPath = (attachment.storedPath || "").trim();
      const result = await uploadPdfForProvider({
        provider,
        apiBase,
        apiKey,
        pdfBytes: await readAttachmentBytes(storedPath),
        fileName:
          typeof attachment.name === "string" && attachment.name.trim()
            ? attachment.name.trim()
            : "document.pdf",
      });
      if (!result) {
        throw new Error("PDF upload failed.");
      }
      pdfUploadSystemMessages.push(result.systemMessageContent);
    }
  }
  let screenshotImages = params.screenshotImages;
  if (
    pdfSupport === "vision" &&
    modelAttachments.length !== visibleAttachments.length
  ) {
    const rendered = await renderRetryPdfPaperImages({
      attachments: visibleAttachments,
      existingImages: screenshotImages,
      maxImages: MAX_SELECTED_IMAGES,
    });
    if (rendered.length) {
      screenshotImages = [...screenshotImages, ...rendered].slice(
        0,
        MAX_SELECTED_IMAGES,
      );
    }
  }

  return {
    modelAttachments,
    screenshotImages,
    pdfUploadSystemMessages: pdfUploadSystemMessages.length
      ? pdfUploadSystemMessages
      : undefined,
  };
}

function normalizeEditablePaperContexts(
  paperContexts?: PaperContextRef[],
): PaperContextRef[] {
  return normalizePaperContexts(paperContexts);
}

function includeAutoLoadedPaperContext(
  item: Zotero.Item,
  paperContexts?: PaperContextRef[],
  fullTextPaperContexts?: PaperContextRef[],
  excludePaperKeys?: Set<string>,
  contextSource?: ResolvedContextSource | null,
): {
  paperContexts: PaperContextRef[];
  fullTextPaperContexts: PaperContextRef[];
  activePaperContext?: PaperContextRef;
} {
  const itemLibraryID = Math.floor(Number(item.libraryID)) || 0;
  const withRequestLibrary = (paper: PaperContextRef): PaperContextRef =>
    paper.libraryID || !itemLibraryID
      ? paper
      : { ...paper, libraryID: itemLibraryID };
  const normalizedPaperContexts =
    normalizePaperContexts(paperContexts).map(withRequestLibrary);
  const normalizedFullTextPaperContexts = normalizePaperContexts(
    fullTextPaperContexts,
  ).map(withRequestLibrary);
  if (resolveDisplayConversationKind(item) === "global") {
    return {
      paperContexts: normalizedPaperContexts,
      fullTextPaperContexts:
        fullTextPaperContexts === undefined
          ? normalizedPaperContexts
          : normalizedFullTextPaperContexts,
    };
  }
  const autoLoadedPaperContext = resolveAutoLoadedPaperContextForItem(
    item,
    contextSource,
  );
  if (!autoLoadedPaperContext) {
    return {
      paperContexts: normalizedPaperContexts,
      fullTextPaperContexts: normalizedFullTextPaperContexts,
    };
  }
  const activePaperContext: PaperContextRef = {
    ...autoLoadedPaperContext,
    libraryID:
      Math.floor(Number(autoLoadedPaperContext.libraryID || item.libraryID)) ||
      undefined,
  };
  // Always include auto-loaded paper in paperContexts (for display in chat history).
  // Only add to fullTextPaperContexts if NOT in PDF mode.
  const autoKey = completePaperContextKey(activePaperContext, itemLibraryID);
  const isExcludedFromTextPipeline = excludePaperKeys?.has(autoKey) === true;
  return {
    paperContexts: isExcludedFromTextPipeline
      ? normalizedPaperContexts
      : normalizePaperContexts([
          activePaperContext,
          ...normalizedPaperContexts,
        ]),
    fullTextPaperContexts: isExcludedFromTextPipeline
      ? normalizedFullTextPaperContexts
      : fullTextPaperContexts === undefined
        ? normalizePaperContexts([
            activePaperContext,
            ...normalizedFullTextPaperContexts,
          ])
        : normalizedFullTextPaperContexts,
    activePaperContext,
  };
}

function syncComposeContextForInlineEdit(
  body: Element,
  item: Zotero.Item,
  userMessage: Message,
): void {
  const conversationKey = getConversationKey(item);
  const selectedTextEntries = synthesizeSelectedTextContexts({
    selectedTextContexts: userMessage.selectedTextContexts,
    selectedTexts: userMessage.selectedTexts,
    legacySelectedText: userMessage.selectedText,
    selectedTextSources: userMessage.selectedTextSources,
    selectedTextPaperContexts: userMessage.selectedTextPaperContexts,
    selectedTextNoteContexts: userMessage.selectedTextNoteContexts,
    sanitizeText,
  });
  setSelectedTextContextEntries(conversationKey, selectedTextEntries);

  const screenshotImages = Array.isArray(userMessage.screenshotImages)
    ? userMessage.screenshotImages
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, MAX_SELECTED_IMAGES)
    : [];
  composeContextStore.images.replace(item.id, screenshotImages);

  const fileAttachments = normalizeEditableAttachments(userMessage.attachments);
  composeContextStore.files.replace(item.id, fileAttachments);

  const { paperContexts, pdfPaperContexts, fullTextPaperContexts } =
    normalizeStoredPaperContextRoutes({
      paperContexts: userMessage.paperContexts,
      pdfPaperContexts: userMessage.pdfPaperContexts,
      fullTextPaperContexts:
        userMessage.fullTextPaperContexts || userMessage.pinnedPaperContexts,
    });
  const composePaperContexts = normalizePaperContexts([
    ...paperContexts,
    ...fullTextPaperContexts,
    ...pdfPaperContexts,
  ]);
  const autoLoadedPaperContext = resolveAutoLoadedPaperContextForItem(item);
  const selectedPaperContexts = autoLoadedPaperContext
    ? composePaperContexts.filter(
        (paperContext) =>
          !(
            paperContext.itemId === autoLoadedPaperContext.itemId &&
            paperContext.contextItemId === autoLoadedPaperContext.contextItemId
          ),
      )
    : composePaperContexts;
  composeContextStore.papers.replace(item.id, selectedPaperContexts);
  const selectedCollectionContexts = normalizeCollectionContexts(
    userMessage.selectedCollectionContexts,
  );
  composeContextStore.collections.replace(item.id, selectedCollectionContexts);
  const selectedTagContexts = normalizeTagContexts(
    userMessage.selectedTagContexts,
  );
  composeContextStore.tags.replace(item.id, selectedTagContexts);
  // A chat the agent attached comes back as a user chip: sent again from
  // the composer, it is the user's choice.
  composeContextStore.attachedConversations.replace(
    item.id,
    withoutAgentAttachedMarker(
      normalizeAttachedConversations(userMessage.attachedConversations),
    ),
  );
  // Clear existing mode overrides for this item, then set full-next for each full-text paper
  composeContextStore.paperSendModes.clearOwner(item.id);
  for (const paperContext of fullTextPaperContexts) {
    composeContextStore.paperSendModes.set(item.id, paperContext, "full-next");
  }
  for (const paperContext of composePaperContexts) {
    clearPaperContentSourceOverride(item.id, paperContext);
    setPaperContentSourceOverride(
      item.id,
      paperContext,
      paperContext.contentSourceMode || "text",
    );
  }

  composeContextStore.initializedConversations.mark(conversationKey);
  activeContextPanelStateSync.get(body)?.();
}

export async function editLatestUserMessageAndRetry(
  opts: import("./types").EditRetryOptions,
): Promise<EditLatestTurnResult> {
  const {
    body,
    item,
    requestId,
    onProviderDispatch,
    contextSource,
    displayQuestion,
    selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    screenshotImages,
    paperContexts,
    pdfPaperContexts,
    fullTextPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
    attachedConversations,
    attachments,
    modelAttachments,
    localDocuments: _localDocuments,
    pdfUploadSystemMessages,
    targetRuntimeMode,
    expected,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
  } = opts;
  const initialConversationKey = getConversationKey(item);
  if (requestId !== undefined) {
    if (!isRequestOwner(initialConversationKey, requestId)) return "stale";
  }
  await ensureConversationLoaded(item, { body });
  const conversationKey = getConversationKey(item);
  if (requestId !== undefined) {
    if (
      conversationKey !== initialConversationKey &&
      !transferPanelRequest(
        resolveConversationSystemForItem(item),
        initialConversationKey,
        conversationKey,
        requestId,
      )
    ) {
      return "stale";
    }
  }
  const requestIsActive = () =>
    requestId === undefined || isRequestActive(conversationKey, requestId);
  if (!requestIsActive()) return "stale";
  // Retry must act on the state the user SEES: complete any pending turn
  // deletion first so the hidden turn cannot be the retry target. finalize is
  // best-effort and time-boxed — on failure or timeout the turn stays queued,
  // so select the target from the filtered (user-visible) view.
  if (!(await pendingDeletionStore.ensurePersistedFenceLoaded()))
    return "stale";
  if (!requestIsActive()) return "stale";
  await awaitPendingTurnFinalize(
    pendingDeletionStore.finalizeTurnsForConversation(conversationKey, "retry"),
  );
  if (!requestIsActive()) return "stale";
  // A whole-conversation deletion is an identity fence. Editing/retrying may
  // not turn user activity into an implicit Undo; only the explicit Undo
  // action can withdraw the six-second intent.
  if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
    return "stale";
  }
  const history = filterMessagesInPendingTurns(
    conversationKey,
    chatHistory.get(conversationKey) || [],
  );
  const retryPair = findLatestRetryPair(history);
  if (!retryPair) return "missing";
  if (retryPair.assistantMessage.streaming) return "stale";
  const retryRequestConfig = resolveEffectiveRequestConfig({
    item,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
    surface: resolveSelectionSurfaceForBody(body),
  });
  const retryConversationSystem = resolveEffectiveConversationSystem({
    item,
    authMode: retryRequestConfig.authMode,
    providerProtocol: retryRequestConfig.providerProtocol,
    modelProviderLabel: retryRequestConfig.modelProviderLabel,
  });
  const retryStorageSystem =
    resolveConversationStorageSystemForItem({
      item,
      conversationSystem: retryConversationSystem,
    }) || retryConversationSystem;
  const retryRuntimeMode: ChatRuntimeMode =
    retryConversationSystem === "codex"
      ? "chat"
      : targetRuntimeMode ||
        (retryPair.assistantMessage.runMode === "agent" ? "agent" : "chat");
  if (
    expected &&
    (expected.conversationKey !== conversationKey ||
      retryPair.userMessage.timestamp !== expected.userTimestamp ||
      retryPair.assistantMessage.timestamp !== expected.assistantTimestamp)
  ) {
    return "stale";
  }

  const selectedTextContextsForMessage = synthesizeSelectedTextContexts({
    selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    sanitizeText,
  });
  const selectedTextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.text,
  );
  const selectedTextSourcesForMessage = selectedTextContextsForMessage.map(
    (context) => context.source,
  );
  const selectedTextPaperContextsForMessage =
    selectedTextContextsForMessage.map((context) => context.paperContext);
  const selectedTextNoteContextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.noteContext,
  );
  const selectedTextForMessage = selectedTextsForMessage[0] || "";
  const screenshotImagesForMessage = Array.isArray(screenshotImages)
    ? screenshotImages
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, MAX_SELECTED_IMAGES)
    : [];
  const normalizedPaperContextsInput = normalizeEditablePaperContexts([
    ...(paperContexts || []),
    ...selectedTextPaperContextsForMessage.filter(
      (paper): paper is PaperContextRef => Boolean(paper),
    ),
  ]);
  const {
    paperContexts: normalizedPaperContexts,
    pdfPaperContexts: normalizedPdfPaperContexts,
    fullTextPaperContexts: normalizedFullTextPaperContexts,
  } = normalizeStoredPaperContextRoutes({
    paperContexts: normalizedPaperContextsInput,
    pdfPaperContexts: normalizePaperContexts(pdfPaperContexts),
    fullTextPaperContexts: normalizeEditablePaperContexts(
      fullTextPaperContexts,
    ),
  });
  const selectedCollectionContextsForMessage = normalizeCollectionContexts(
    selectedCollectionContexts,
  );
  const selectedTagContextsForMessage =
    normalizeTagContexts(selectedTagContexts);
  const pdfExcludeKeys = new Set(
    normalizedPdfPaperContexts.map((paper) =>
      completePaperContextKey(paper, item.libraryID),
    ),
  );
  const autoLoadedPaperContext = includeAutoLoadedPaperContext(
    item,
    normalizedPaperContexts,
    normalizedFullTextPaperContexts,
    pdfExcludeKeys.size > 0 ? pdfExcludeKeys : undefined,
    contextSource,
  );
  let paperContextsForMessage = autoLoadedPaperContext.paperContexts;
  let fullTextPaperContextsForMessage =
    autoLoadedPaperContext.fullTextPaperContexts;
  const activePaperContext = autoLoadedPaperContext.activePaperContext;
  const editRetryCodexNativeMcpLightContext = shouldUseCodexNativeLightContext({
    isCodexNativeTurn:
      retryConversationSystem === "codex" &&
      retryRequestConfig.authMode === "codex_app_server",
  });
  if (editRetryCodexNativeMcpLightContext) {
    const [enrichedPaperContexts, enrichedFullTextPaperContexts] =
      await Promise.all([
        enrichPaperContextsWithMineruCache(paperContextsForMessage),
        enrichPaperContextsWithMineruCache(fullTextPaperContextsForMessage),
      ]);
    if (!requestIsActive()) return "stale";
    paperContextsForMessage = enrichedPaperContexts || paperContextsForMessage;
    fullTextPaperContextsForMessage =
      enrichedFullTextPaperContexts || fullTextPaperContextsForMessage;
  }
  const attachmentsForMessage = normalizeEditableAttachments(attachments);
  // The edit rewrites the edited row by its stored timestamp, taken before the
  // edit gives it a new one. A send that lands meanwhile appends a later user
  // row, and an exact-row write can never land on it.
  const editedUserRowTarget: UpdateLatestUserMessageOptions = {
    expectedTimestamp: retryPair.userMessage.timestamp,
  };
  const updatedTimestamp = Date.now();
  const nextDisplayQuestion = sanitizeText(displayQuestion || "");

  retryPair.userMessage.text = nextDisplayQuestion;
  retryPair.userMessage.timestamp = updatedTimestamp;
  retryPair.userMessage.runMode = retryRuntimeMode;
  retryPair.userMessage.agentRunId = undefined;
  retryPair.userMessage.selectedText = selectedTextForMessage || undefined;
  retryPair.userMessage.selectedTextExpanded = false;
  retryPair.userMessage.selectedTextContexts =
    selectedTextContextsForMessage.length
      ? selectedTextContextsForMessage
      : undefined;
  retryPair.userMessage.selectedTexts = selectedTextsForMessage.length
    ? selectedTextsForMessage
    : undefined;
  retryPair.userMessage.selectedTextSources =
    selectedTextSourcesForMessage.length
      ? selectedTextSourcesForMessage
      : undefined;
  retryPair.userMessage.selectedTextPaperContexts =
    selectedTextPaperContextsForMessage.some((entry) => Boolean(entry))
      ? selectedTextPaperContextsForMessage
      : undefined;
  retryPair.userMessage.selectedTextNoteContexts =
    selectedTextNoteContextsForMessage.some((entry) => Boolean(entry))
      ? selectedTextNoteContextsForMessage
      : undefined;
  retryPair.userMessage.selectedTextExpandedIndex = -1;
  retryPair.userMessage.selectedTextExpandedIndices = undefined;
  retryPair.userMessage.screenshotImages = screenshotImagesForMessage.length
    ? screenshotImagesForMessage
    : undefined;
  retryPair.userMessage.screenshotExpanded = false;
  retryPair.userMessage.screenshotActiveIndex =
    screenshotImagesForMessage.length ? 0 : undefined;
  retryPair.userMessage.paperContexts = paperContextsForMessage.length
    ? paperContextsForMessage
    : undefined;
  retryPair.userMessage.pdfPaperContexts = normalizedPdfPaperContexts.length
    ? normalizedPdfPaperContexts
    : undefined;
  retryPair.userMessage.fullTextPaperContexts =
    fullTextPaperContextsForMessage.length
      ? fullTextPaperContextsForMessage
      : undefined;
  retryPair.userMessage.citationPaperContexts = mergeCitationPaperContexts(
    retryPair.userMessage.selectedTextPaperContexts,
    paperContextsForMessage,
    fullTextPaperContextsForMessage,
  );
  retryPair.userMessage.selectedCollectionContexts =
    selectedCollectionContextsForMessage.length
      ? selectedCollectionContextsForMessage
      : undefined;
  retryPair.userMessage.selectedTagContexts =
    selectedTagContextsForMessage.length
      ? selectedTagContextsForMessage
      : undefined;
  if (attachedConversations !== undefined) {
    const attachedConversationsForMessage = normalizeAttachedConversations(
      attachedConversations,
    );
    retryPair.userMessage.attachedConversations =
      attachedConversationsForMessage.length
        ? attachedConversationsForMessage
        : undefined;
  }
  retryPair.userMessage.paperContextsExpanded = false;
  retryPair.userMessage.attachments = attachmentsForMessage.length
    ? attachmentsForMessage
    : undefined;
  if (modelAttachments !== undefined) {
    retryPair.userMessage.modelAttachments =
      normalizeEditableAttachments(modelAttachments);
  } else {
    retryPair.userMessage.modelAttachments = undefined;
  }
  retryPair.userMessage.modelName = retryRequestConfig.model;
  retryPair.userMessage.modelEntryId = retryRequestConfig.modelEntryId;
  retryPair.userMessage.modelProviderLabel =
    retryRequestConfig.modelProviderLabel;
  retryPair.userMessage.attachmentsExpanded = false;
  retryPair.userMessage.attachmentActiveIndex = undefined;

  const conversationGeneration =
    getConversationWriteGeneration(conversationKey);
  try {
    await updateStoredLatestUserMessageByConversation(
      conversationKey,
      {
        conversationGeneration,
        text: retryPair.userMessage.text,
        timestamp: retryPair.userMessage.timestamp,
        runMode: retryPair.userMessage.runMode,
        agentRunId: retryPair.userMessage.agentRunId,
        selectedText: retryPair.userMessage.selectedText,
        selectedTextContexts: retryPair.userMessage.selectedTextContexts,
        selectedTexts: retryPair.userMessage.selectedTexts || [],
        selectedTextSources: retryPair.userMessage.selectedTextSources,
        selectedTextPaperContexts:
          retryPair.userMessage.selectedTextPaperContexts,
        selectedTextNoteContexts:
          retryPair.userMessage.selectedTextNoteContexts,
        forcedSkillIds: retryPair.userMessage.forcedSkillIds,
        screenshotImages: retryPair.userMessage.screenshotImages,
        paperContexts: retryPair.userMessage.paperContexts,
        pdfPaperContexts: retryPair.userMessage.pdfPaperContexts,
        fullTextPaperContexts: retryPair.userMessage.fullTextPaperContexts,
        citationPaperContexts: retryPair.userMessage.citationPaperContexts,
        selectedCollectionContexts:
          retryPair.userMessage.selectedCollectionContexts,
        selectedTagContexts: retryPair.userMessage.selectedTagContexts,
        attachedConversations: retryPair.userMessage.attachedConversations,
        attachments: retryPair.userMessage.attachments,
        modelAttachments: retryPair.userMessage.modelAttachments,
        modelName: retryPair.userMessage.modelName,
        modelEntryId: retryPair.userMessage.modelEntryId,
        modelProviderLabel: retryPair.userMessage.modelProviderLabel,
      },
      retryStorageSystem,
      editedUserRowTarget,
    );

    await reconcileStoredConversationAttachmentRefs(
      conversationKey,
      retryStorageSystem,
      conversationGeneration,
    );
  } catch (err) {
    appLogger.warn("LLM: Failed to persist edited latest user message", err);
    return "persist-failed";
  }

  const retrySucceeded =
    retryRuntimeMode === "agent"
      ? await retryLatestAgentResponse(
          body,
          item,
          model,
          apiBase,
          apiKey,
          authMode,
          providerProtocol,
          modelEntryId,
          modelProviderLabel,
          reasoning,
          advanced,
          modelAttachments,
          requestId,
          onProviderDispatch,
          activePaperContext,
        )
      : await retryLatestAssistantResponse(
          body,
          item,
          model,
          apiBase,
          apiKey,
          authMode,
          providerProtocol,
          modelEntryId,
          modelProviderLabel,
          reasoning,
          advanced,
          pdfUploadSystemMessages,
          modelAttachments,
          requestId,
          onProviderDispatch,
        );
  if (!retrySucceeded) {
    // A deliberate Stop during retry preparation bails with a falsy result;
    // report it as a cancel, not a failure — the prompt edit itself was saved.
    return requestId !== undefined &&
      getCancelledRequestId(conversationKey) >= requestId
      ? "cancelled"
      : "retry-failed";
  }
  return "ok";
}

export async function retryLatestAssistantResponse(
  body: Element,
  item: Zotero.Item,
  model?: string,
  apiBase?: string,
  apiKey?: string,
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat",
  providerProtocol?: ProviderProtocol,
  modelEntryId?: string,
  modelProviderLabel?: string,
  reasoning?: LLMReasoningConfig,
  advanced?: AdvancedModelParams,
  pdfUploadSystemMessages?: string[],
  modelAttachmentsOverride?: ChatAttachment[],
  requestId?: number,
  onProviderDispatch?: () => void,
  retryOptions?: { continueIncomplete?: boolean },
) {
  const ownershipLease = capturePanelOperationLease(body);
  if (
    !ownershipLease ||
    !requireCurrentPanelOwnership(body, item, "retry-response")
  ) {
    return;
  }
  const ui = getPanelRequestUI(body);
  const initialConversationKey = getConversationKey(item);
  let thisRequestId: number;
  if (requestId !== undefined) {
    thisRequestId = requestId;
    if (!isRequestOwner(initialConversationKey, thisRequestId)) return;
    setRequestUIBusy(body, ui, initialConversationKey, "Preparing retry...");
  } else {
    const claimed = beginPanelRequest(body, item, "Preparing retry...");
    if (!claimed) return;
    thisRequestId = claimed.requestId;
  }

  try {
    await ensureConversationLoaded(item, { body });
  } catch (error) {
    finishPanelRequest(body, item, initialConversationKey, thisRequestId);
    throw error;
  }
  const conversationKey = getConversationKey(item);
  if (
    conversationKey !== initialConversationKey &&
    !transferPanelRequest(
      resolveConversationSystemForItem(item),
      initialConversationKey,
      conversationKey,
      thisRequestId,
    )
  ) {
    finishPanelRequest(body, item, initialConversationKey, thisRequestId);
    return;
  }
  // Switching the panel to another conversation never stops the retry; the
  // entry gate above already required ownership, and rendering is keyed by
  // conversation from here on.
  const requestIsActive = () => isRequestActive(conversationKey, thisRequestId);
  const releaseRequest = () => {
    if (!finishPanelRequest(body, item, conversationKey, thisRequestId)) {
      return false;
    }
    scheduleQueuedInputDrain(body, {
      conversationSystem: resolveConversationSystemForItem(item) || "upstream",
      conversationKey,
    });
    return true;
  };
  if (!requestIsActive()) {
    releaseRequest();
    return;
  }
  // Retry must act on the state the user SEES: complete any pending turn
  // deletion first so the hidden turn cannot be the retry target. finalize is
  // best-effort and time-boxed — on failure or timeout the turn stays queued,
  // so select the target and build the prompt from the filtered
  // (user-visible) view.
  if (!(await pendingDeletionStore.ensurePersistedFenceLoaded())) {
    releaseRequest();
    return "stale";
  }
  if (!requestIsActive()) {
    releaseRequest();
    return;
  }
  await awaitPendingTurnFinalize(
    pendingDeletionStore.finalizeTurnsForConversation(conversationKey, "retry"),
  );
  if (!requestIsActive()) {
    releaseRequest();
    return;
  }
  // Retry cannot cancel a whole-conversation deletion. Only explicit Undo can
  // withdraw that intent while its own window is still open.
  if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
    if (ui.status) {
      setStatus(ui.status, t("Deletion pending; retrying safely"), "warning");
    }
    releaseRequest();
    return;
  }
  const history = filterMessagesInPendingTurns(
    conversationKey,
    chatHistory.get(conversationKey) || [],
  );
  const retryPair = findLatestRetryPair(history);
  if (!retryPair) {
    if (ui.status) setStatus(ui.status, "No retryable response found", "error");
    releaseRequest();
    return;
  }
  const conversationGeneration = getConversationWriteGeneration(
    getConversationKey(item),
  );

  const assistantMessage = retryPair.assistantMessage;
  const assistantSnapshot = takeAssistantSnapshot(assistantMessage);
  const continueIncomplete = Boolean(
    retryOptions?.continueIncomplete &&
    assistantSnapshot.completionStatus === "incomplete" &&
    assistantSnapshot.completionReason === "output_limit",
  );
  // The retry rewrites (and later persists) the paired user row's model
  // identity and rebuilt contexts before any output exists. A failed retry
  // that restores the previous answer must roll the user row back with it,
  // or the stored turn pairs the old answer with the failed retry's metadata.
  const userSnapshot = takeRetryUserSnapshot(retryPair.userMessage);
  assistantMessage.text = continueIncomplete ? assistantSnapshot.text : "";
  assistantMessage.interrupted = undefined;
  assistantMessage.completionStatus = undefined;
  assistantMessage.completionReason = undefined;
  assistantMessage.reasoningSummary = undefined;
  assistantMessage.reasoningDetails = undefined;
  assistantMessage.reasoningOpen = isReasoningExpandedByDefault();
  assistantMessage.agentRunId = undefined;
  if (!continueIncomplete) {
    // A new answer is not the previous answer's document.
    assistantMessage.documentId = undefined;
    assistantMessage.planDocumentId = undefined;
  }
  assistantMessage.pendingAgentTraceEvents = undefined;
  assistantMessage.generatedImages = undefined;
  assistantMessage.streaming = true;
  assistantMessage.quoteCitations = buildSelectedTextQuoteCitations(
    retryPair.userMessage.selectedTexts,
    retryPair.userMessage.selectedTextSources,
    retryPair.userMessage.selectedTextPaperContexts,
  );
  resetAssistantQuoteDisplay(assistantMessage);
  const effectiveRequestConfig = resolveEffectiveRequestConfig({
    item,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
    surface: resolveSelectionSurfaceForBody(body),
  });
  const effectiveConversationSystem = resolveEffectiveConversationSystem({
    item,
    authMode: effectiveRequestConfig.authMode,
    providerProtocol: effectiveRequestConfig.providerProtocol,
    modelProviderLabel: effectiveRequestConfig.modelProviderLabel,
  });
  const effectiveStorageSystem =
    resolveConversationStorageSystemForItem({
      item,
      conversationSystem: effectiveConversationSystem,
    }) || effectiveConversationSystem;
  const isCodexNativeTurn =
    effectiveConversationSystem === "codex" &&
    effectiveRequestConfig.authMode === "codex_app_server";
  assistantMessage.runMode = isCodexNativeTurn ? "agent" : "chat";
  assistantMessage.modelName = effectiveRequestConfig.model;
  assistantMessage.modelEntryId = effectiveRequestConfig.modelEntryId;
  assistantMessage.modelProviderLabel =
    effectiveRequestConfig.modelProviderLabel;
  assistantMessage.waitingAnimationStartedAt = isRuntimeProviderLabel(
    assistantMessage.modelProviderLabel,
  )
    ? Date.now()
    : undefined;
  const {
    refreshChatSafely,
    refreshAssistantMessageSafely,
    refreshCompletedAssistantTurnSafely,
    setStatusSafely,
  } = createPanelUpdateHelpers(body, item, conversationKey, ui);
  // [webchat] Retries never route through the browser-relay pipeline, so a
  // webchat model here — passed explicitly by the retry-model menu or picked
  // up from the selected profile when params were empty — would fire a
  // generic HTTP request with the rebuilt conversation and persist
  // webchat-attributed rows into a real, visible conversation. Gate on the
  // RESOLVED config so both routes are refused; the turn was already reset
  // for streaming above, so restore both snapshots before bailing.
  if (
    effectiveRequestConfig.authMode === "webchat" ||
    effectiveRequestConfig.providerProtocol === "web_sync"
  ) {
    restoreAssistantSnapshot(assistantMessage, assistantSnapshot);
    restoreRetryUserSnapshot(retryPair.userMessage, userSnapshot);
    refreshChatSafely();
    setStatusSafely(t("WebChat models can't retry local turns"), "error");
    releaseRequest();
    return;
  }

  const historyForLLM = modelWindowOf(
    history.slice(
      0,
      continueIncomplete ? retryPair.userIndex + 2 : retryPair.userIndex,
    ),
  );
  const retrySelectedTextContexts = synthesizeSelectedTextContexts({
    selectedTextContexts: retryPair.userMessage.selectedTextContexts,
    selectedTexts: retryPair.userMessage.selectedTexts || [],
    legacySelectedText: retryPair.userMessage.selectedText,
    selectedTextSources: retryPair.userMessage.selectedTextSources,
    selectedTextPaperContexts: retryPair.userMessage.selectedTextPaperContexts,
    selectedTextNoteContexts: retryPair.userMessage.selectedTextNoteContexts,
    sanitizeText,
  });
  const retryResolvedSelectedTextAnchors = await resolveSelectedTextAnchors({
    selectedTextContexts: retrySelectedTextContexts,
    paperContexts: normalizePaperContexts([
      ...(retryPair.userMessage.paperContexts || []),
      ...(retryPair.userMessage.fullTextPaperContexts || []),
      ...retrySelectedTextContexts
        .map((context) => context.paperContext)
        .filter((paper): paper is PaperContextRef => Boolean(paper)),
    ]),
  });
  if (!requestIsActive()) {
    restoreAssistantSnapshot(assistantMessage, assistantSnapshot);
    restoreRetryUserSnapshot(retryPair.userMessage, userSnapshot);
    refreshChatSafely();
    releaseRequest();
    return;
  }
  const {
    question,
    promptText: retryPromptText,
    screenshotImages,
    attachments,
    paperContexts,
    pdfPaperContexts,
    fullTextPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
  } = reconstructRetryPayload(retryPair.userMessage, {
    resolvedSelectedTextAnchors: retryResolvedSelectedTextAnchors,
    // Webchat retries are refused by the gate above, and no other provider
    // wants inline anchor context in the rebuilt payload.
    includeAnchorContext: false,
  });
  const dispatchQuestion = continueIncomplete
    ? "Continue from the incomplete response. Resume exactly where it stopped, do not repeat prior text, and finish the answer."
    : question;
  retryPair.userMessage.paperContexts = paperContexts.length
    ? paperContexts
    : undefined;
  retryPair.userMessage.pdfPaperContexts = pdfPaperContexts.length
    ? pdfPaperContexts
    : undefined;
  retryPair.userMessage.fullTextPaperContexts = fullTextPaperContexts.length
    ? fullTextPaperContexts
    : undefined;
  let retryPaperContexts = paperContexts;
  let retryFullTextPaperContexts = fullTextPaperContexts;
  if (shouldUseCodexNativeLightContext({ isCodexNativeTurn })) {
    const [enrichedPaperContexts, enrichedFullTextPaperContexts] =
      await Promise.all([
        enrichPaperContextsWithMineruCache(retryPaperContexts),
        enrichPaperContextsWithMineruCache(retryFullTextPaperContexts),
      ]);
    if (!requestIsActive()) {
      restoreAssistantSnapshot(assistantMessage, assistantSnapshot);
      restoreRetryUserSnapshot(retryPair.userMessage, userSnapshot);
      refreshChatSafely();
      releaseRequest();
      return;
    }
    retryPaperContexts = enrichedPaperContexts || retryPaperContexts;
    retryFullTextPaperContexts =
      enrichedFullTextPaperContexts || retryFullTextPaperContexts;
  }
  if (!question.trim()) {
    // The assistant bubble was already reset for streaming and the user
    // contexts rewritten — put the turn back or it stays stuck as an empty
    // streaming message that blocks every later retry/edit.
    restoreAssistantSnapshot(assistantMessage, assistantSnapshot);
    restoreRetryUserSnapshot(retryPair.userMessage, userSnapshot);
    refreshChatSafely();
    setStatusSafely("Nothing to retry for latest turn", "error");
    releaseRequest();
    return;
  }

  // A retry streams a new answer into this panel's latest turn; follow it
  // like a send does.
  if (ui.chatBox) {
    setFollowBottomChatScrollSnapshot(conversationKey, ui.chatBox);
  }
  refreshChatSafely();
  // Local usage ledger for this retry. A retry's tokens are real and are
  // recorded, but the question was already counted when it was first asked.
  const usageRecorder = createTurnUsageRecorder({
    conversationKey,
    conversationGeneration,
    countsAsQuestion: false,
    runtime: isCodexNativeTurn ? "codex" : "chat",
    model: effectiveRequestConfig.model,
    provider: effectiveRequestConfig.modelProviderLabel,
  });
  // Streaming flushes only mutate this assistant message, so re-render just
  // its bubble; refreshChat falls back to a full rebuild if the wrapper is
  // not in the DOM yet.
  const assistantTurn = createAssistantTurn({
    message: assistantMessage,
    conversationKey,
    conversationGeneration,
    requestId: thisRequestId,
    isCodexNativeTurn,
    usageRecorder,
    refreshMessage: () => refreshAssistantMessageSafely(assistantMessage),
    refreshChat: refreshChatSafely,
    refreshCompletedTurn: () =>
      refreshCompletedAssistantTurnSafely(assistantMessage),
    setStatus: setStatusSafely,
    createQueuedRefresh: (refresh) => createQueuedRefresh(refresh, body),
    resolveRetryHint: resolveMultimodalRetryHint,
  });
  let streamedReasoningSummary: string | undefined;
  let streamedReasoningDetails: string | undefined;

  const restoreOriginalTurn = () => {
    assistantTurn.rollback();
    restoreAssistantSnapshot(assistantMessage, assistantSnapshot);
    restoreRetryUserSnapshot(retryPair.userMessage, userSnapshot);
    // The retry started its question afresh: it lists the passages of the
    // answer brought back.
    syncTaskAnswerCitations(
      conversationKey,
      {
        turn: taskTurnIndexFor(
          chatHistory.get(conversationKey) || [],
          retryPair.userMessage,
        ),
      },
      assistantMessage,
    );
    refreshChatSafely();
  };
  // Every retry write targets the retried pair's own user row by its stored
  // timestamp, which a retry never changes. A send that arrives after Cancel
  // appends a later user row; an exact-row write can never land on it.
  const retryUserRowTarget: UpdateLatestUserMessageOptions = {
    expectedTimestamp: retryPair.userMessage.timestamp,
  };
  // Writes the user row as it currently stands in memory. The restore paths
  // call it after restoreOriginalTurn so the stored row rolls back with the
  // answer; the first write before the request goes out is inline below.
  const persistRetryUserRow = async () => {
    await updateStoredLatestUserMessageByConversation(
      conversationKey,
      toStoredUserRowPatch(retryPair.userMessage, {
        conversationGeneration,
        selectedTexts: retryPair.userMessage.selectedTexts || [],
      }),
      effectiveStorageSystem,
      retryUserRowTarget,
    );
  };
  // The answer writes target the retried pair's own assistant row in the same
  // way. Unlike the user row, the answer row takes a new timestamp when it is
  // written, so the target follows the row after each write. A save that
  // committed but then failed (and is retried) finds its row at the new
  // timestamp instead.
  let retryAssistantRowTimestamp = assistantSnapshot.timestamp;
  const writeRetryAssistantRow = async (
    row: Parameters<typeof updateStoredLatestAssistantMessageByConversation>[1],
  ) => {
    if (row.generatedImages?.length) {
      row = {
        ...row,
        generatedImages: await keepGeneratedImageFiles(row.generatedImages),
      };
    }
    let written = await updateStoredLatestAssistantMessageByConversation(
      conversationKey,
      row,
      effectiveStorageSystem,
      { expectedTimestamp: retryAssistantRowTimestamp },
    );
    if (
      !written &&
      Number.isFinite(row.timestamp) &&
      row.timestamp !== retryAssistantRowTimestamp
    ) {
      written = await updateStoredLatestAssistantMessageByConversation(
        conversationKey,
        row,
        effectiveStorageSystem,
        { expectedTimestamp: row.timestamp },
      );
    }
    if (written) {
      retryAssistantRowTimestamp = row.timestamp;
      // The answer's files are the chat's now: its references keep them.
      if (row.generatedImages?.length) {
        await reconcileStoredConversationAttachmentRefs(
          conversationKey,
          effectiveStorageSystem,
          conversationGeneration,
        );
      }
    }
    return written;
  };
  let retryUserRowWritten = false;
  let retryDispatched = false;
  // The one way a retry that never reached the provider ends: put the
  // previous turn back in memory and, once the retry wrote its user row,
  // write the restored row back too. The answer row was never touched.
  const restorePreparedTurn = async () => {
    restoreOriginalTurn();
    // The write-back targets the retried pair's own row, so it is safe even
    // when a send that arrived after Cancel already owns the latest row.
    if (!retryUserRowWritten) return;
    try {
      await persistRetryUserRow();
    } catch (error) {
      appLogger.warn("LLM: Failed to restore the retried user row", error);
    }
  };
  const stopRetryPreparation = async () => {
    if (requestIsActive()) return false;
    await restorePreparedTurn();
    releaseRequest();
    return true;
  };
  // The retry persists the cancelled trace before repainting, then writes its
  // row through the store UPDATE, which throws on failure (no once-guard).
  const finalizeCancelledAssistant = async () => {
    await assistantTurn.cancel({
      order: "trace-first",
      persist: async () => {
        const latestContextSnapshot =
          contextUsageSnapshots.get(conversationKey);
        await writeRetryAssistantRow({
          ...toStoredAssistantRow(assistantMessage, conversationGeneration),
          documentId: assistantMessage.documentId,
          planDocumentId: assistantMessage.planDocumentId,
          contextTokens: latestContextSnapshot?.contextTokens,
          contextWindow: latestContextSnapshot?.contextWindow,
        });
      },
    });
  };
  if (
    shouldApplyCodexAppServerNativeAttachmentPolicy({
      authMode: effectiveRequestConfig.authMode,
    })
  ) {
    const blockedAttachments =
      getBlockedCodexAppServerNativeAttachments(attachments);
    if (blockedAttachments.length) {
      restoreOriginalTurn();
      releaseRequest();
      setStatusSafely(
        buildCodexAppServerNativeAttachmentBlockMessage(blockedAttachments),
        "error",
      );
      return;
    }
  }
  let retryScreenshotImages = screenshotImages;
  let requestFileAttachments: ChatFileAttachment[] = [];
  let retryPdfUploadSystemMessages: string[] = [];
  try {
    const retryModelInputs = await resolveRetryModelInputs({
      userMessage: retryPair.userMessage,
      previousAssistant: assistantSnapshot,
      visibleAttachments: attachments,
      screenshotImages,
      modelAttachmentsOverride,
      effectiveRequestConfig,
    });
    if (await stopRetryPreparation()) return;
    retryScreenshotImages = retryModelInputs.screenshotImages;
    retryPair.userMessage.screenshotImages = retryScreenshotImages.length
      ? retryScreenshotImages
      : undefined;
    if (retryModelInputs.modelAttachments !== undefined) {
      retryPair.userMessage.modelAttachments =
        retryModelInputs.modelAttachments;
    }
    retryPair.userMessage.modelName = effectiveRequestConfig.model;
    retryPair.userMessage.modelEntryId = effectiveRequestConfig.modelEntryId;
    retryPair.userMessage.modelProviderLabel =
      effectiveRequestConfig.modelProviderLabel;
    requestFileAttachments = normalizeModelFileAttachments(
      retryModelInputs.modelAttachments ?? attachments,
      {
        authMode: effectiveRequestConfig.authMode,
        runtimeMode: "chat",
      },
    );
    retryPdfUploadSystemMessages = [
      ...(pdfUploadSystemMessages || []),
      ...(retryModelInputs.pdfUploadSystemMessages || []),
    ];
  } catch (err) {
    restoreOriginalTurn();
    releaseRequest();
    const message =
      err instanceof Error && err.message.trim()
        ? err.message
        : "Could not prepare retry attachments.";
    setStatusSafely(message, "error");
    return;
  }

  // The runtime's session holds the turn this retry replaces; continuing an
  // incomplete answer keeps it (runtimeSessionReset.ts).
  if (
    !continueIncomplete &&
    isRuntimeConversationSystem(effectiveConversationSystem)
  ) {
    const detached = await detachRuntimeSessionForResend({
      conversationKey,
      conversationGeneration,
      storageSystem: effectiveStorageSystem,
      kind:
        resolveDisplayConversationKind(item) === "paper" ? "paper" : "global",
    });
    if (await stopRetryPreparation()) return;
    if (!detached) {
      await restorePreparedTurn();
      releaseRequest();
      setStatusSafely(
        "Could not reset the conversation's session for the retry.",
        "error",
      );
      return;
    }
  }

  try {
    // As the first send does (sendsLocalPdfFiles); a Codex conversation runs
    // on the Codex runtime only through the app server.
    const usesLocalPdfTransport =
      isRuntimeConversationSystem(effectiveConversationSystem) &&
      (effectiveConversationSystem !== "codex" || isCodexNativeTurn) &&
      sendsLocalPdfFiles(effectiveConversationSystem);
    const retryLocalDocuments =
      usesLocalPdfTransport && pdfPaperContexts.length
        ? await createLocalPdfResourceResolver().resolve(pdfPaperContexts)
        : undefined;
    if (await stopRetryPreparation()) return;
    if (
      retryLocalDocuments?.length &&
      effectiveConversationSystem === "claude_code"
    ) {
      await preflightClaudeBridgeLocalPdfCapability();
      if (await stopRetryPreparation()) return;
    }
    const rawLLMHistory = buildLLMHistoryMessages(historyForLLM);
    // Attached past chats go into the model messages only; historyForLLM
    // (the chat messages) stays as it is for the retry bookkeeping. The
    // retried question is the prompt, so its chats go last, unless the
    // retry continues an answer and the question is still in the history.
    const pastChatReadAvailable = shouldUseCodexNativeLightContext({
      isCodexNativeTurn,
    });
    const retriedMessage = continueIncomplete
      ? undefined
      : retryPair.userMessage;
    const llmHistory = await addAttachedPastChatsToSimpleChatHistory({
      conversationKey,
      conversationSystem: effectiveConversationSystem,
      includeCodex: isCodexNativeTurn,
      pastChatReadAvailable,
      libraryID: item.libraryID,
      messages: historyForLLM,
      rawHistory: rawLLMHistory,
      currentMessage: pastChatHistoryCurrentMessage(
        isCodexNativeTurn,
        retriedMessage,
      ),
      effectiveRequestConfig,
    });
    // A retry sends the block into the thread again, as it sends the
    // question again.
    const codexPastChatText = isCodexNativeTurn
      ? await renderCodexCurrentTurnPastChatText({
          conversationKey,
          libraryID: item.libraryID,
          message: retriedMessage,
          pastChatReadAvailable,
          effectiveRequestConfig,
        })
      : null;
    if (await stopRetryPreparation()) return;
    const recentPaperContexts = collectRecentPaperContexts(historyForLLM);
    if (effectiveConversationSystem === "upstream") {
      await preflightRequestModelCapabilities({
        prompt: question,
        model: effectiveRequestConfig.model,
        apiBase: effectiveRequestConfig.apiBase,
        apiKey: effectiveRequestConfig.apiKey,
        authMode: effectiveRequestConfig.authMode,
        providerProtocol: effectiveRequestConfig.providerProtocol,
        profileOverride: effectiveRequestConfig.advanced?.profileOverride,
      });
      if (await stopRetryPreparation()) return;
    }

    const contextPlan = shouldUseCodexNativeLightContext({ isCodexNativeTurn })
      ? buildLightCodexNativeMcpContextPlan({
          paperContexts: retryPaperContexts,
          fullTextPaperContexts: retryFullTextPaperContexts,
          selectedCollectionContexts,
          selectedTagContexts,
          recentPaperContexts,
          setStatusSafely,
        })
      : await buildContextPlanForRequest({
          item,
          question,
          images: retryScreenshotImages,
          selectedTextSources: retryPair.userMessage.selectedTextSources,
          resolvedSelectedTextAnchors: retryResolvedSelectedTextAnchors,
          paperContexts: retryPaperContexts,
          fullTextPaperContexts: retryFullTextPaperContexts,
          selectedCollectionContexts,
          selectedTagContexts,
          recentPaperContexts,
          history: llmHistory,
          effectiveRequestConfig,
          pdfPaperContexts,
          pdfUploadSystemMessages: retryPdfUploadSystemMessages.length
            ? retryPdfUploadSystemMessages
            : undefined,
          signal: getAbortController(conversationKey)?.signal,
          setStatusSafely,
        });
    if (await stopRetryPreparation()) return;
    const combinedContext = contextPlan.combinedContext;
    assistantMessage.quoteCitations = mergeQuoteCitations(
      assistantMessage.quoteCitations,
      contextPlan.quoteCitations,
    );
    retryPair.userMessage.paperContexts = contextPlan.paperContexts.length
      ? contextPlan.paperContexts
      : undefined;
    retryPair.userMessage.fullTextPaperContexts = contextPlan
      .fullTextPaperContexts.length
      ? contextPlan.fullTextPaperContexts
      : undefined;
    retryPair.userMessage.citationPaperContexts = mergeCitationPaperContexts(
      retryPair.userMessage.selectedTextPaperContexts,
      contextPlan.citationPaperContexts,
    );
    retryPair.userMessage.selectedCollectionContexts =
      selectedCollectionContexts.length
        ? selectedCollectionContexts
        : undefined;
    // The first write is skipped when the retry was cancelled while it waited
    // for the lock, so a cancelled retry never changes the stored row.
    let wrote = false;
    await withConversationWriteLock(conversationKey, async () => {
      if (!requestIsActive()) return;
      wrote = true;
      await updateStoredLatestUserMessageByConversationUnlocked(
        conversationKey,
        toStoredUserRowPatch(retryPair.userMessage, {
          conversationGeneration,
          selectedTexts: retryPair.userMessage.selectedTexts || [],
        }),
        effectiveStorageSystem,
        retryUserRowTarget,
      );
    });
    retryUserRowWritten = wrote;
    if (await stopRetryPreparation()) return;

    const queueRefresh = assistantTurn.queueRefresh;
    assistantTurn.attachCodexTrace(retryPair.userMessage.forcedSkillIds);
    if (await stopRetryPreparation()) return;

    // Models resolved as image-disabled reject image_url content, so drop all images.
    const allImages = supportsImageInputs(effectiveRequestConfig)
      ? [...(retryScreenshotImages || []), ...(contextPlan.modelImages || [])]
      : [];
    const requestParams = {
      prompt: dispatchQuestion,
      context: combinedContext,
      contextPlacement: contextPlan.contextPlacement,
      history: llmHistory,
      signal: getAbortController(conversationKey)?.signal,
      images: allImages.length ? allImages : undefined,
      attachments: requestFileAttachments,
      model: effectiveRequestConfig.model,
      apiBase: effectiveRequestConfig.apiBase,
      apiKey: effectiveRequestConfig.apiKey,
      authMode: effectiveRequestConfig.authMode,
      providerProtocol: effectiveRequestConfig.providerProtocol,
      reasoning: effectiveRequestConfig.reasoning,
      serviceTier: effectiveRequestConfig.codexServiceTier,
      temperature: effectiveRequestConfig.advanced?.temperature,
      outputTokenLimit: effectiveRequestConfig.advanced?.outputTokenLimit,
      inputTokenCap: effectiveRequestConfig.advanced?.inputTokenCap,
      profileOverride: effectiveRequestConfig.advanced?.profileOverride,
      inputMode: effectiveRequestConfig.advanced?.inputMode,
      contextCache: contextPlan.contextCache,
      requestScope: createProviderRequestScope(conversationKey),
    };
    const { finalPrepared, systemMessages, workflowTestIntercepted } =
      await prepareFinalContextPlanChatRequest({
        requestParams,
        contextPlan,
        combinedContext,
        conversationKey,
      });
    if (await stopRetryPreparation()) return;
    if (workflowTestIntercepted) {
      assistantMessage.text = "Workflow request intercepted before dispatch.";
      assistantMessage.streaming = false;
      refreshChatSafely();
      setStatusSafely("Workflow request captured", "ready");
      return;
    }
    const estimatedContextSnapshot = setContextUsageSnapshot(conversationKey, {
      contextTokens: finalPrepared.inputCap.estimatedAfterTokens,
      contextWindow: finalPrepared.inputCap.limitTokens,
      inputLimitSource: finalPrepared.inputCap.limitSource,
      estimated: true,
      source: "estimated",
    });
    renderContextUsageSnapshot(body, ui.tokenUsageEl, estimatedContextSnapshot);

    assistantTurn.start();
    const handleReasoning = createStreamReasoningHandler({
      assistantMessage,
      flushResponseStream: assistantTurn.flush,
      queueRefresh,
      onReasoningCaptured: () => {
        streamedReasoningSummary = assistantMessage.reasoningSummary;
        streamedReasoningDetails = assistantMessage.reasoningDetails;
      },
    });
    const handleUsage = createStreamUsageHandler({
      body,
      tokenUsageEl: ui.tokenUsageEl,
      conversationKey,
      conversationGeneration,
      fallbackContextWindow: finalPrepared.inputCap.limitTokens,
      fallbackInputLimitSource: finalPrepared.inputCap.limitSource,
      usageRecorder,
    });
    const codexScope = isCodexNativeTurn
      ? await enrichCodexNativeConversationScopeWithMineruCache(
          resolveCodexNativeConversationScope({
            item,
            conversationKey,
            title: question,
          }),
        )
      : null;
    // Read at each use, so the request and the skill context see the flow's
    // locals when they are built, as the inline literals did.
    const codexRetryRequestSite = (): CodexRetryRequestSite => ({
      conversationKey,
      conversationGeneration,
      retryPair,
      item,
      userText: continueIncomplete ? dispatchQuestion : retryPromptText,
      retrySelectedTextContexts,
      retryResolvedSelectedTextAnchors,
      contextPlan,
      selectedCollectionContexts,
      selectedTagContexts,
      attachments,
      retryLocalDocuments,
      allImages,
      effectiveRequestConfig,
      llmHistory,
    });
    const codexExecutionRequest = isCodexNativeTurn
      ? await initAgentSubsystem().then(async (runtime) =>
          runtime.prepareExecutionRequest(
            await buildAgentRuntimeRequest(
              codexRetryRequestParams(codexRetryRequestSite()),
            ),
            {
              signal: getAbortController(conversationKey)?.signal,
              permissionOwner: "external_runtime",
            },
          ),
        )
      : undefined;
    if (await stopRetryPreparation()) return;
    if (
      !notifyProviderDispatch(
        body,
        ui,
        item,
        ownershipLease,
        onProviderDispatch,
      )
    )
      return;
    // The request is going out: from here the provider bills whatever it
    // produces, including on abort, so the turn owes a usage row.
    assistantTurn.dispatched();
    retryDispatched = true;
    const modelOutcome: ModelTurnOutcome = isCodexNativeTurn
      ? await runCodexNativePanelTurn(
          {
            executionRequest: codexExecutionRequest!,
            scope: codexScope!,
            conversationGeneration,
            model: effectiveRequestConfig.model,
            messages: finalPrepared.messages,
            attachedPastChatText: codexPastChatText || undefined,
            reasoning: effectiveRequestConfig.reasoning,
            serviceTier: effectiveRequestConfig.codexServiceTier,
            signal: getAbortController(conversationKey)?.signal,
            codexPath: getEffectiveCodexAppServerBinaryPath(
              effectiveRequestConfig.apiBase,
            ),
            skillContext: codexRetrySkillContext(codexRetryRequestSite()),
          },
          {
            body,
            item,
            assistantMessage,
            codexActivityTrace: assistantTurn.codexTrace,
            flushResponseStream: assistantTurn.flush,
            setStatusSafely,
            handleDelta: assistantTurn.push,
            handleReasoning,
            handleUsage,
            conversationKey,
            conversationGeneration,
          },
        )
      : await callDirectChatTurnWithRecovery({
          request: {
            ...requestParams,
            systemMessages,
          },
          onDelta: assistantTurn.push,
          onReasoning: handleReasoning,
          onUsage: handleUsage,
        });

    if (assistantTurn.wasCancelled()) {
      assistantTurn.noteUsageOutcome("abort");
      await finalizeCancelledAssistant();
      return;
    }

    const emptyOutputText = assistantTurn.beginCompletion(modelOutcome);
    // The retry's own text policy: a continuation appends to the previous
    // answer, and a document answer keeps the text it streamed.
    const responseText =
      sanitizeText(modelOutcome.text) || assistantTurn.getStreamedText() || "";
    const visibleResponseText = continueIncomplete
      ? appendContinuationText(assistantSnapshot.text, responseText)
      : responseText;
    assistantMessage.text =
      (assistantMessage.documentId || assistantMessage.planDocumentId
        ? assistantMessage.text
        : visibleResponseText) || emptyOutputText;
    await assistantTurn.recordCompletion(modelOutcome, {
      pairedUserMessage: retryPair.userMessage,
      paperContexts: contextPlan.paperContexts,
      fullTextPaperContexts: contextPlan.fullTextPaperContexts,
      citationPaperContexts: contextPlan.citationPaperContexts,
      conversationKey,
    });
    await assistantTurn.persistTrace();
    assistantMessage.timestamp = Date.now();
    assistantMessage.modelName = effectiveRequestConfig.model;
    assistantMessage.modelEntryId = effectiveRequestConfig.modelEntryId;
    assistantMessage.modelProviderLabel =
      effectiveRequestConfig.modelProviderLabel;
    assistantMessage.reasoningSummary = streamedReasoningSummary;
    assistantMessage.reasoningDetails = streamedReasoningDetails;
    assistantMessage.reasoningOpen = isReasoningExpandedByDefault();
    assistantTurn.presentCompletion({
      compactMarker: isCompactCommandText(question),
    });

    const latestContextSnapshot = contextUsageSnapshots.get(conversationKey);
    // The answer is complete: a failed save is the turn owner's to handle,
    // not a stream failure. The row UPDATE is safe to run a second time.
    const saved = await assistantTurn.saveCompletion(async () => {
      const written = await writeRetryAssistantRow({
        ...toStoredAssistantRow(assistantMessage, conversationGeneration),
        documentId: assistantMessage.documentId,
        planDocumentId: assistantMessage.planDocumentId,
        completionStatus: assistantMessage.completionStatus,
        completionReason: assistantMessage.completionReason,
        contextTokens: latestContextSnapshot?.contextTokens,
        contextWindow: latestContextSnapshot?.contextWindow,
      });
      // A deleted or reset conversation skips the write on purpose. Any other
      // miss (the stored row no longer has the answer's timestamp, as after
      // an earlier failed save) is a lost answer, so the owner reports it
      // instead of calling the turn saved.
      if (
        !written &&
        !areConversationWritesFrozen(conversationKey) &&
        isConversationWriteGenerationCurrent(
          conversationKey,
          conversationGeneration,
        )
      ) {
        throw new Error("The retried answer's stored row was not found");
      }
    });

    if (saved) setStatusSafely("Ready", "ready");
    return true;
  } catch (err) {
    const isCancelled = assistantTurn.wasCancelled(err);
    assistantTurn.noteUsageOutcome(isCancelled ? "abort" : "error");
    if (isCancelled) {
      // A cancel that aborted the preparation restores like any other
      // pre-dispatch stop; after dispatch the turn keeps what streamed.
      if (retryDispatched) await finalizeCancelledAssistant();
      else {
        await restorePreparedTurn();
        setStatusSafely("Cancelled", "ready");
      }
      return;
    }

    // Preserve whatever streamed during the retry before the drop. Only fall
    // back to restoring the previous answer when nothing new streamed.
    const outcome = assistantTurn.readInterruption(err, {
      codexLabel: "Native conversation retry failed",
      imageCount: screenshotImages.length,
    });
    const errMsg = outcome.errorMessage;
    const retryHint = outcome.retryHint;
    if (outcome.interrupted) {
      assistantMessage.text = outcome.text;
      assistantMessage.interrupted = true;
      assistantMessage.timestamp = Date.now();
      assistantMessage.modelName = effectiveRequestConfig.model;
      assistantMessage.modelEntryId = effectiveRequestConfig.modelEntryId;
      assistantMessage.modelProviderLabel =
        effectiveRequestConfig.modelProviderLabel;
      assistantMessage.reasoningSummary = streamedReasoningSummary;
      assistantMessage.reasoningDetails = streamedReasoningDetails;
      assistantMessage.reasoningOpen = isReasoningExpandedByDefault();
      assistantMessage.streaming = false;
      assistantTurn.codexTrace?.flushBufferedProgress("cancel");
      await assistantTurn.persistTrace();
      refreshChatSafely();
      const latestContextSnapshot = contextUsageSnapshots.get(conversationKey);
      await writeRetryAssistantRow({
        ...toStoredAssistantRow(assistantMessage, conversationGeneration),
        // The interrupted row keeps omitting documentId, planDocumentId,
        // and the completion fields, as it always has.
        contextTokens: latestContextSnapshot?.contextTokens,
        contextWindow: latestContextSnapshot?.contextWindow,
      });
    } else {
      restoreOriginalTurn();
      // The user row was already persisted with the failed retry's model and
      // contexts before the request went out — write the restored values back
      // so the stored turn stays a consistent pair.
      await persistRetryUserRow();
    }
    setStatusSafely(
      `Retry failed: ${`${errMsg}${retryHint}`.slice(0, 48)}`,
      "error",
    );
  } finally {
    // The turn is over on every path through this flow, including the
    // interrupted and failed ones: stop the trace and write the one usage
    // row (unawaited) before the request is released.
    assistantTurn.end();
    releaseRequest();
  }
}

/**
 * Edit the user message in any turn (not just the latest) and retry.
 * Truncates all subsequent turns from memory and storage, updates the
 * user message text, then retries using the currently selected model.
 */
export async function editUserTurnAndRetry(opts: {
  body: Element;
  item: Zotero.Item;
  requestId?: number;
  onProviderDispatch?: () => void;
  contextSource?: ResolvedContextSource | null;
  userTimestamp: number;
  assistantTimestamp: number;
  newText: string;
  selectedTextContexts?: SelectedTextContext[];
  selectedTexts?: string[];
  selectedTextSources?: SelectedTextSource[];
  selectedTextPaperContexts?: (PaperContextRef | undefined)[];
  selectedTextNoteContexts?: (NoteContextRef | undefined)[];
  screenshotImages?: string[];
  paperContexts?: PaperContextRef[];
  pdfPaperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
  selectedCollectionContexts?: CollectionContextRef[];
  selectedTagContexts?: TagContextRef[];
  attachedConversations?: AttachedConversationRef[];
  attachments?: ChatAttachment[];
  modelAttachments?: ChatAttachment[];
  localDocuments?: readonly import("../../shared/types").LocalDocumentResource[];
  pdfUploadSystemMessages?: string[];
  targetRuntimeMode?: ChatRuntimeMode;
  model?: string;
  apiBase?: string;
  apiKey?: string;
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat";
  providerProtocol?: ProviderProtocol;
  modelEntryId?: string;
  modelProviderLabel?: string;
  reasoning?: LLMReasoningConfig;
  advanced?: AdvancedModelParams;
}): Promise<boolean> {
  const {
    body,
    item,
    requestId,
    onProviderDispatch,
    contextSource,
    userTimestamp,
    newText,
    selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    screenshotImages,
    paperContexts,
    pdfPaperContexts,
    fullTextPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
    attachedConversations,
    attachments,
    modelAttachments,
    localDocuments: _localDocuments,
    pdfUploadSystemMessages,
    targetRuntimeMode,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
  } = opts;
  const initialConversationKey = getConversationKey(item);
  if (requestId !== undefined) {
    if (!isRequestOwner(initialConversationKey, requestId)) return false;
  }
  await ensureConversationLoaded(item, { body });
  const conversationKey = getConversationKey(item);
  if (requestId !== undefined) {
    if (
      conversationKey !== initialConversationKey &&
      !transferPanelRequest(
        resolveConversationSystemForItem(item),
        initialConversationKey,
        conversationKey,
        requestId,
      )
    ) {
      return false;
    }
  }
  const requestIsActive = () =>
    requestId === undefined || isRequestActive(conversationKey, requestId);
  if (!requestIsActive()) return false;
  // Edit acts on the state the user SEES: complete any pending turn deletion
  // first. history stays RAW below on purpose — truncation after the edited
  // pair must also purge hidden trailing pairs and their rows; a preceding
  // hidden pair is excluded from the prompt by the delegated retry path.
  if (!(await pendingDeletionStore.ensurePersistedFenceLoaded())) return false;
  if (!requestIsActive()) return false;
  await awaitPendingTurnFinalize(
    pendingDeletionStore.finalizeTurnsForConversation(conversationKey, "edit"),
  );
  if (!requestIsActive()) return false;
  // An edit cannot cancel a whole-conversation deletion. Only explicit Undo
  // can withdraw that intent during its own window.
  if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
    appLogger.debug(
      "LLM: editUserTurnAndRetry — conversation is frozen by pending deletion",
    );
    return false;
  }
  const history = chatHistory.get(conversationKey) || [];
  const conversationGeneration =
    getConversationWriteGeneration(conversationKey);

  const userIndex = history.findIndex(
    (m) => m.role === "user" && m.timestamp === userTimestamp,
  );
  if (userIndex < 0) {
    appLogger.debug("LLM: editUserTurnAndRetry — user message not found");
    return false;
  }
  const assistantIndex = userIndex + 1;
  if (
    assistantIndex >= history.length ||
    history[assistantIndex]?.role !== "assistant"
  ) {
    appLogger.debug("LLM: editUserTurnAndRetry — assistant message not found");
    return false;
  }
  if (history[assistantIndex]!.streaming) {
    appLogger.debug("LLM: editUserTurnAndRetry — assistant is still streaming");
    return false;
  }
  const retryRequestConfig = resolveEffectiveRequestConfig({
    item,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
    surface: resolveSelectionSurfaceForBody(body),
  });
  const retryConversationSystem = resolveEffectiveConversationSystem({
    item,
    authMode: retryRequestConfig.authMode,
    providerProtocol: retryRequestConfig.providerProtocol,
    modelProviderLabel: retryRequestConfig.modelProviderLabel,
  });
  const retryStorageSystem =
    resolveConversationStorageSystemForItem({
      item,
      conversationSystem: retryConversationSystem,
    }) || retryConversationSystem;
  const retryRuntimeMode: ChatRuntimeMode =
    retryConversationSystem === "codex"
      ? "chat"
      : targetRuntimeMode ||
        (history[assistantIndex]?.runMode === "agent" ? "agent" : "chat");

  // Collect subsequent pairs for persistence deletion
  const subsequentPairs: Array<{ userTs: number; assistantTs: number }> = [];
  for (let i = assistantIndex + 1; i + 1 < history.length; i += 2) {
    const u = history[i];
    const a = history[i + 1];
    if (u?.role === "user" && a?.role === "assistant") {
      subsequentPairs.push({
        userTs: Math.floor(u.timestamp),
        assistantTs: Math.floor(a.timestamp),
      });
    }
  }

  if (
    !isConversationWriteGenerationCurrent(
      conversationKey,
      conversationGeneration,
    ) ||
    areConversationWritesFrozen(conversationKey)
  ) {
    return false;
  }

  if (subsequentPairs.length) {
    const providerReset = await detachRuntimeSessionForResend({
      conversationKey,
      conversationGeneration,
      storageSystem: retryStorageSystem,
      kind:
        resolveDisplayConversationKind(item) === "paper" ? "paper" : "global",
    });
    if (!providerReset) {
      appLogger.warn(
        "LLM: editUserTurnAndRetry — provider history could not be detached",
      );
      return false;
    }
  }

  // Truncate in-memory history to this pair
  history.splice(assistantIndex + 1);

  // Delete persisted subsequent turns
  const trailingDeleteFailed = !(await deleteTrailingTurnPairs({
    conversationKey,
    pairs: subsequentPairs,
    conversationGeneration,
    conversationSystem: retryStorageSystem,
  }));
  if (trailingDeleteFailed) {
    try {
      const restored = await loadStoredConversationByKey(
        conversationKey,
        RECENT_MESSAGE_WINDOW,
        retryStorageSystem,
      );
      const restoredMessages = restored.map((message) =>
        toPanelMessage(message),
      );
      chatHistory.set(conversationKey, restoredMessages);
      noteWindowLoaded(
        restoredMessages,
        restored.length,
        RECENT_MESSAGE_WINDOW,
      );
    } catch (err) {
      appLogger.warn(
        "LLM: Failed to restore history after edit truncation",
        err,
      );
    }
    return false;
  }
  // The edit path deletes trailing message rows directly rather than through
  // the queued-turn coordinator; deleteTrailingTurnPairs has already cleared
  // the agent state's in-memory/trace participants after the atomic row
  // purge, before the edited retry can build a prompt.

  // Update user message text + timestamp
  const userMsg = history[userIndex]!;
  // The edited row is rewritten by the timestamp it was found by, before the
  // edit gives it a new one, never as "the latest user row".
  const editedUserRowTarget: UpdateLatestUserMessageOptions = {
    expectedTimestamp: userMsg.timestamp,
  };
  userMsg.text = sanitizeText(newText) || newText;
  userMsg.timestamp = Date.now();
  userMsg.runMode = retryRuntimeMode;
  userMsg.agentRunId = undefined;
  const selectedTextContextsForMessage = synthesizeSelectedTextContexts({
    selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    sanitizeText,
  });
  const selectedTextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.text,
  );
  const selectedTextSourcesForMessage = selectedTextContextsForMessage.map(
    (context) => context.source,
  );
  const selectedTextPaperContextsForMessage =
    selectedTextContextsForMessage.map((context) => context.paperContext);
  const selectedTextNoteContextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.noteContext,
  );
  const selectedTextForMessage = selectedTextsForMessage[0] || "";
  const screenshotImagesForMessage = Array.isArray(screenshotImages)
    ? screenshotImages
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, MAX_SELECTED_IMAGES)
    : [];
  const normalizedPaperContexts = normalizeEditablePaperContexts([
    ...(paperContexts || []),
    ...selectedTextPaperContextsForMessage.filter(
      (paper): paper is PaperContextRef => Boolean(paper),
    ),
  ]);
  const normalizedPdfPaperContexts = normalizePaperContexts(
    pdfPaperContexts,
  ).map((paper) => ({ ...paper, contentSourceMode: "pdf" as const }));
  const normalizedFullTextPaperContexts = normalizeEditablePaperContexts(
    fullTextPaperContexts,
  );
  const selectedCollectionContextsForMessage = normalizeCollectionContexts(
    selectedCollectionContexts,
  );
  const selectedTagContextsForMessage =
    normalizeTagContexts(selectedTagContexts);
  const pdfExcludeKeysEdit = new Set(
    normalizedPdfPaperContexts.map((paper) =>
      completePaperContextKey(paper, item.libraryID),
    ),
  );
  const {
    paperContexts: paperContextsForMessage,
    fullTextPaperContexts: fullTextPaperContextsForMessage,
    activePaperContext,
  } = includeAutoLoadedPaperContext(
    item,
    normalizedPaperContexts,
    normalizedFullTextPaperContexts,
    pdfExcludeKeysEdit.size > 0 ? pdfExcludeKeysEdit : undefined,
    contextSource,
  );
  const attachmentsForMessage = normalizeEditableAttachments(attachments);
  userMsg.selectedText = selectedTextForMessage || undefined;
  userMsg.selectedTextExpanded = false;
  userMsg.selectedTextContexts = selectedTextContextsForMessage.length
    ? selectedTextContextsForMessage
    : undefined;
  userMsg.selectedTexts = selectedTextsForMessage.length
    ? selectedTextsForMessage
    : undefined;
  userMsg.selectedTextSources = selectedTextSourcesForMessage.length
    ? selectedTextSourcesForMessage
    : undefined;
  userMsg.selectedTextPaperContexts = selectedTextPaperContextsForMessage.some(
    (entry) => Boolean(entry),
  )
    ? selectedTextPaperContextsForMessage
    : undefined;
  userMsg.selectedTextNoteContexts = selectedTextNoteContextsForMessage.some(
    (entry) => Boolean(entry),
  )
    ? selectedTextNoteContextsForMessage
    : undefined;
  userMsg.selectedTextExpandedIndex = -1;
  userMsg.selectedTextExpandedIndices = undefined;
  userMsg.screenshotImages = screenshotImagesForMessage.length
    ? screenshotImagesForMessage
    : undefined;
  userMsg.screenshotExpanded = false;
  userMsg.screenshotActiveIndex = screenshotImagesForMessage.length
    ? 0
    : undefined;
  userMsg.paperContexts = paperContextsForMessage.length
    ? paperContextsForMessage
    : undefined;
  userMsg.pdfPaperContexts = normalizedPdfPaperContexts.length
    ? normalizedPdfPaperContexts
    : undefined;
  userMsg.fullTextPaperContexts = fullTextPaperContextsForMessage.length
    ? fullTextPaperContextsForMessage
    : undefined;
  userMsg.selectedCollectionContexts =
    selectedCollectionContextsForMessage.length
      ? selectedCollectionContextsForMessage
      : undefined;
  userMsg.selectedTagContexts = selectedTagContextsForMessage.length
    ? selectedTagContextsForMessage
    : undefined;
  if (attachedConversations !== undefined) {
    const attachedConversationsForMessage = normalizeAttachedConversations(
      attachedConversations,
    );
    userMsg.attachedConversations = attachedConversationsForMessage.length
      ? attachedConversationsForMessage
      : undefined;
  }
  userMsg.paperContextsExpanded = false;
  userMsg.attachments = attachmentsForMessage.length
    ? attachmentsForMessage
    : undefined;
  if (modelAttachments !== undefined) {
    userMsg.modelAttachments = normalizeEditableAttachments(modelAttachments);
  } else {
    userMsg.modelAttachments = undefined;
  }
  userMsg.modelName = retryRequestConfig.model;
  userMsg.modelEntryId = retryRequestConfig.modelEntryId;
  userMsg.modelProviderLabel = retryRequestConfig.modelProviderLabel;
  userMsg.attachmentsExpanded = false;
  userMsg.attachmentActiveIndex = undefined;

  // Persist the updated user message
  try {
    await updateStoredLatestUserMessageByConversation(
      conversationKey,
      {
        conversationGeneration,
        text: userMsg.text,
        timestamp: userMsg.timestamp,
        runMode: userMsg.runMode,
        agentRunId: userMsg.agentRunId,
        selectedText: userMsg.selectedText,
        selectedTextContexts: userMsg.selectedTextContexts,
        selectedTexts: userMsg.selectedTexts,
        selectedTextSources: userMsg.selectedTextSources,
        selectedTextPaperContexts: userMsg.selectedTextPaperContexts,
        selectedTextNoteContexts: userMsg.selectedTextNoteContexts,
        forcedSkillIds: userMsg.forcedSkillIds,
        screenshotImages: userMsg.screenshotImages,
        paperContexts: userMsg.paperContexts,
        pdfPaperContexts: userMsg.pdfPaperContexts,
        fullTextPaperContexts: userMsg.fullTextPaperContexts,
        citationPaperContexts: getMessageCitationPaperContexts(userMsg),
        selectedCollectionContexts: userMsg.selectedCollectionContexts,
        selectedTagContexts: userMsg.selectedTagContexts,
        attachedConversations: userMsg.attachedConversations,
        attachments: userMsg.attachments,
        modelAttachments: userMsg.modelAttachments,
        modelName: userMsg.modelName,
        modelEntryId: userMsg.modelEntryId,
        modelProviderLabel: userMsg.modelProviderLabel,
      },
      retryStorageSystem,
      editedUserRowTarget,
    );
  } catch (err) {
    appLogger.warn("LLM: Failed to persist edited user message", err);
    try {
      const restored = await loadStoredConversationByKey(
        conversationKey,
        RECENT_MESSAGE_WINDOW,
        retryStorageSystem,
      );
      const restoredMessages = restored.map((message) =>
        toPanelMessage(message),
      );
      chatHistory.set(conversationKey, restoredMessages);
      noteWindowLoaded(
        restoredMessages,
        restored.length,
        RECENT_MESSAGE_WINDOW,
      );
    } catch (restoreError) {
      appLogger.warn(
        "LLM: Failed to restore history after edit persistence failure",
        restoreError,
      );
    }
    return false;
  }

  try {
    await reconcileStoredConversationAttachmentRefs(
      conversationKey,
      retryStorageSystem,
      conversationGeneration,
    );
  } catch (err) {
    appLogger.warn("LLM: Failed to reconcile edit attachment refs", err);
    return false;
  }

  // Route agent-mode retries through the agent runtime so tools are available
  // and the old trace is properly cleared before the new run starts.
  const isAgentRetry = retryRuntimeMode === "agent";
  const retrySucceeded = isAgentRetry
    ? await retryLatestAgentResponse(
        body,
        item,
        retryRequestConfig.model,
        retryRequestConfig.apiBase,
        retryRequestConfig.apiKey,
        retryRequestConfig.authMode,
        retryRequestConfig.providerProtocol,
        retryRequestConfig.modelEntryId,
        retryRequestConfig.modelProviderLabel,
        retryRequestConfig.reasoning,
        retryRequestConfig.advanced,
        modelAttachments,
        requestId,
        onProviderDispatch,
        activePaperContext,
      )
    : await retryLatestAssistantResponse(
        body,
        item,
        retryRequestConfig.model,
        retryRequestConfig.apiBase,
        retryRequestConfig.apiKey,
        retryRequestConfig.authMode,
        retryRequestConfig.providerProtocol,
        retryRequestConfig.modelEntryId,
        retryRequestConfig.modelProviderLabel,
        retryRequestConfig.reasoning,
        retryRequestConfig.advanced,
        pdfUploadSystemMessages,
        modelAttachments,
        requestId,
        onProviderDispatch,
      );
  return retrySucceeded === true;
}

/** The open note this conversation carries (its chip), for the agent. */
function buildActiveNoteRuntimeContext(
  conversationKey: number,
): AgentRuntimeRequest["activeNoteContext"] {
  const note = getAttachedOpenNote(conversationKey);
  const noteSession = resolveNoteEditingScope(note);
  if (!noteSession) return undefined;
  const snapshot = readNoteSnapshot(note);
  if (!snapshot) return undefined;
  // Only send raw HTML when the note is a styled template (has inline
  // style= attributes).  Plain notes don't need it — noteText suffices.
  // Cap at 10 000 chars to avoid inflating the LLM prompt with heavy CSS.
  const MAX_NOTE_HTML_LEN = 10_000;
  const isStyledNote =
    snapshot.html && /<[^>]+\bstyle\s*=/i.test(snapshot.html);
  const noteHtml = isStyledNote
    ? snapshot.html.length > MAX_NOTE_HTML_LEN
      ? snapshot.html.slice(0, MAX_NOTE_HTML_LEN) + "\n[...truncated]"
      : snapshot.html
    : undefined;

  return {
    noteId: noteSession.noteId,
    title: noteSession.title,
    noteKind: noteSession.noteKind,
    parentItemId: noteSession.parentItemId,
    noteText: noteHtmlToModelText(snapshot.html),
    noteHtml,
  };
}

async function enrichPaperContextsWithMineruCache(
  papers: PaperContextRef[] | undefined,
): Promise<PaperContextRef[] | undefined> {
  if (!papers?.length) return papers;
  const enriched: PaperContextRef[] = [];
  for (const paper of papers) {
    let mineruCacheDir: string | undefined;
    try {
      mineruCacheDir = await ensureMineruCacheDirForAttachment(
        Zotero.Items.get(paper.contextItemId),
      );
    } catch {
      /* ignore */
    }
    enriched.push(mineruCacheDir ? { ...paper, mineruCacheDir } : paper);
  }
  return enriched;
}

async function enrichCodexNativeConversationScopeWithMineruCache(
  scope: CodexNativeConversationScope,
): Promise<CodexNativeConversationScope> {
  if (!scope.paperContext) return scope;
  const enriched = await enrichPaperContextsWithMineruCache([
    scope.paperContext,
  ]);
  const paperContext = enriched?.[0];
  if (!paperContext || paperContext === scope.paperContext) return scope;
  return { ...scope, paperContext };
}

function normalizeAttachmentResourceText(value: unknown): string {
  return typeof value === "string" ? sanitizeText(value).trim() : "";
}

function getAttachmentFilename(item: Zotero.Item | null | undefined): string {
  return normalizeAttachmentResourceText(
    (item as unknown as { attachmentFilename?: unknown })?.attachmentFilename,
  );
}

function getAttachmentContentType(
  item: Zotero.Item | null | undefined,
): string {
  return normalizeAttachmentResourceText(
    (item as unknown as { attachmentContentType?: unknown })
      ?.attachmentContentType,
  ).toLowerCase();
}

function getAttachmentDisplayTitle(item: Zotero.Item): string {
  return (
    normalizeAttachmentResourceText(item.getField?.("title")) ||
    getAttachmentFilename(item) ||
    `Attachment ${item.id}`
  );
}

function getAttachmentResourceType(input: {
  contentType: string;
  filename: string;
}): AgentAttachmentResource["attachmentType"] {
  return (
    resolveContextAttachmentSupportFromMetadata(input)?.attachmentType ||
    "unsupported"
  );
}

function getAttachmentReadableVia(
  attachmentType: AgentAttachmentResource["attachmentType"],
): AgentAttachmentResource["readableVia"] {
  if (attachmentType === "pdf") return "paper_read";
  if (
    attachmentType === "markdown" ||
    attachmentType === "html" ||
    attachmentType === "txt" ||
    attachmentType === "docx"
  ) {
    return "read_attachment";
  }
  return "unsupported";
}

function getParentTitle(item: Zotero.Item): string {
  return (
    normalizeAttachmentResourceText(item.getField?.("title")) ||
    normalizeAttachmentResourceText(item.getDisplayTitle?.()) ||
    `Item ${item.id}`
  );
}

function buildAttachmentResourceForChild(params: {
  parentItem: Zotero.Item;
  attachmentItem: Zotero.Item;
  primaryContextItemIds: Set<number>;
}): AgentAttachmentResource | null {
  if (!params.parentItem.isRegularItem?.()) return null;
  if (!params.attachmentItem.isAttachment?.()) return null;
  const contextItemId = Number(params.attachmentItem.id);
  const parentItemId = Number(params.parentItem.id);
  if (!Number.isFinite(contextItemId) || !Number.isFinite(parentItemId)) {
    return null;
  }
  const filename = getAttachmentFilename(params.attachmentItem);
  const contentType =
    getAttachmentContentType(params.attachmentItem) ||
    "application/octet-stream";
  const attachmentType = getAttachmentResourceType({ contentType, filename });
  const readableVia = getAttachmentReadableVia(attachmentType);
  const contentSourceMode =
    attachmentType === "pdf" ||
    attachmentType === "markdown" ||
    attachmentType === "html" ||
    attachmentType === "txt" ||
    attachmentType === "docx"
      ? attachmentType
      : undefined;
  return {
    lifecycleState: "available",
    parentItemId: Math.floor(parentItemId),
    parentTitle: getParentTitle(params.parentItem),
    contextItemId: Math.floor(contextItemId),
    title: getAttachmentDisplayTitle(params.attachmentItem),
    contentType,
    attachmentType,
    readableVia,
    contentSourceMode,
    isPrimary: params.primaryContextItemIds.has(Math.floor(contextItemId)),
  };
}

function collectAttachmentResourcesForParent(params: {
  parentItem: Zotero.Item | null | undefined;
  primaryContextItemIds: Set<number>;
}): AgentAttachmentResource[] {
  const parentItem = params.parentItem;
  if (!parentItem?.isRegularItem?.()) return [];
  const attachmentIds = parentItem.getAttachments?.() || [];
  const resources: AgentAttachmentResource[] = [];
  for (const attachmentId of attachmentIds) {
    const attachmentItem = Zotero.Items.get(attachmentId) || null;
    const resource = attachmentItem
      ? buildAttachmentResourceForChild({
          parentItem,
          attachmentItem,
          primaryContextItemIds: params.primaryContextItemIds,
        })
      : null;
    if (resource) resources.push(resource);
  }
  return resources;
}

function collectUniqueParentItemsForPapers(
  papers: PaperContextRef[],
): Zotero.Item[] {
  const out: Zotero.Item[] = [];
  const seen = new Set<number>();
  for (const paper of papers) {
    const itemId = Number(paper.itemId);
    if (!Number.isFinite(itemId) || itemId <= 0) continue;
    const normalized = Math.floor(itemId);
    if (seen.has(normalized)) continue;
    const item = Zotero.Items.get(normalized) || null;
    if (!item?.isRegularItem?.()) continue;
    seen.add(normalized);
    out.push(item);
  }
  return out;
}

function incrementAttachmentCount(
  counts: AgentAttachmentResourceSummary["attachmentCounts"],
  attachmentType: AgentAttachmentResource["attachmentType"],
): void {
  counts[attachmentType] = (counts[attachmentType] || 0) + 1;
}

function buildCollectionAttachmentResourceSummary(
  collectionContext: CollectionContextRef,
): AgentAttachmentResourceSummary | null {
  const collection = Zotero.Collections.get(collectionContext.collectionId);
  if (!collection) return null;
  const parentItemIds = new Set<number>();
  const rawChildIds = collection.getChildItems?.(true, false) || [];
  for (const rawId of rawChildIds) {
    const itemId = Number(rawId);
    if (!Number.isFinite(itemId) || itemId <= 0) continue;
    const item = Zotero.Items.get(Math.floor(itemId)) || null;
    if (!item?.isRegularItem?.()) continue;
    parentItemIds.add(Math.floor(itemId));
  }
  const attachmentCounts: AgentAttachmentResourceSummary["attachmentCounts"] =
    {};
  for (const parentItemId of parentItemIds) {
    const parentItem = Zotero.Items.get(parentItemId) || null;
    if (!parentItem?.isRegularItem?.()) continue;
    for (const attachmentId of parentItem.getAttachments?.() || []) {
      const attachmentItem = Zotero.Items.get(attachmentId) || null;
      if (!attachmentItem?.isAttachment?.()) continue;
      const contentType =
        getAttachmentContentType(attachmentItem) || "application/octet-stream";
      const filename = getAttachmentFilename(attachmentItem);
      incrementAttachmentCount(
        attachmentCounts,
        getAttachmentResourceType({ contentType, filename }),
      );
    }
  }
  return {
    scope: "selected-collection",
    collectionId: collectionContext.collectionId,
    libraryID: collectionContext.libraryID,
    collectionName:
      normalizeAttachmentResourceText(collectionContext.name) ||
      normalizeAttachmentResourceText(collection.name) ||
      `Collection ${collectionContext.collectionId}`,
    parentItemCount: parentItemIds.size,
    attachmentCounts,
  };
}

function buildAgentAttachmentResourcePool(params: {
  paperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
  selectedCollectionContexts?: CollectionContextRef[];
}): {
  resources?: AgentAttachmentResource[];
  summaries?: AgentAttachmentResourceSummary[];
} {
  const papers = normalizePaperContexts([
    ...(params.paperContexts || []),
    ...(params.fullTextPaperContexts || []),
  ]);
  const primaryContextItemIds = new Set(
    papers
      .map((paper) => Number(paper.contextItemId))
      .filter((id) => Number.isFinite(id) && id > 0)
      .map((id) => Math.floor(id)),
  );
  const resources = collectUniqueParentItemsForPapers(papers).flatMap(
    (parentItem) =>
      collectAttachmentResourcesForParent({
        parentItem,
        primaryContextItemIds,
      }),
  );
  const summaries = normalizeCollectionContexts(
    params.selectedCollectionContexts,
  )
    .map(buildCollectionAttachmentResourceSummary)
    .filter((summary): summary is AgentAttachmentResourceSummary =>
      Boolean(summary),
    );
  return {
    resources: resources.length ? resources : undefined,
    summaries: summaries.length ? summaries : undefined,
  };
}

async function buildAgentRuntimeRequest(
  params: BuildAgentRuntimeRequestParams,
): Promise<AgentRuntimeRequest> {
  const normalizedPdfPaperContexts = normalizePaperContexts(
    params.pdfPaperContexts,
  );
  const localDocuments = params.localDocuments?.length
    ? params.localDocuments
    : undefined;
  const rawPdfPaperContexts = localDocuments ? normalizedPdfPaperContexts : [];
  if (localDocuments) {
    validateLocalPdfDocumentBatch({
      pdfPaperContexts: rawPdfPaperContexts,
      localDocuments,
    });
  }
  const [enrichedPaperContexts, enrichedFullTextPapers] = await Promise.all([
    enrichPaperContextsWithMineruCache(params.paperContexts),
    enrichPaperContextsWithMineruCache(params.fullTextPaperContexts),
  ]);
  const requestLibraryID = Math.floor(Number(params.item.libraryID)) || 0;
  const readerRuntime = readerRuntimeKeyForSystem(
    params.conversationSystem ||
      resolveEffectiveConversationSystem({
        item: params.item,
        authMode: params.effectiveRequestConfig.authMode,
        providerProtocol: params.effectiveRequestConfig.providerProtocol,
        modelProviderLabel: params.effectiveRequestConfig.modelProviderLabel,
      }),
  );
  const readerSurface =
    params.surface || resolveSurfaceForMountedItem(params.item);
  const baseItem = resolveConversationBaseItem(params.item);
  const conversationKind =
    resolveDisplayConversationKind(params.item) || undefined;
  const completePaperKey = (paper: PaperContextRef) =>
    `${Math.floor(Number(paper.libraryID || requestLibraryID))}:${Math.floor(
      Number(paper.itemId),
    )}:${Math.floor(Number(paper.contextItemId))}`;
  const activePaperContext = params.activePaperContext
    ? [
        ...(enrichedPaperContexts || []),
        ...(enrichedFullTextPapers || []),
        ...rawPdfPaperContexts,
      ].find(
        (paper) =>
          completePaperKey(paper) ===
          completePaperKey(params.activePaperContext!),
      ) || params.activePaperContext
    : conversationKind === "paper"
      ? resolvePaperContextRefFromItem(baseItem) || undefined
      : undefined;
  const attachmentResourcePool = buildAgentAttachmentResourcePool({
    paperContexts: enrichedPaperContexts,
    fullTextPaperContexts: enrichedFullTextPapers,
    selectedCollectionContexts: params.selectedCollectionContexts,
  });
  let registeredConversation: Awaited<
    ReturnType<typeof getRegisteredConversationScope>
  > = null;
  try {
    registeredConversation = await getRegisteredConversationScope(
      params.conversationKey,
    );
  } catch {
    // The instance witness is an adapter-safety hint; a provider turn can
    // still proceed through the existing request identity when the registry
    // is temporarily unavailable.
  }
  const conversationInstanceID = registeredConversation?.instanceID;
  // Edits since the last turn (by hand, in an editor) are the user's; what
  // changes from here until the reply is shown is the agent's.
  await reconcileMemoryFiles("user");
  const memory = await memoryForConversation(params.conversationKey);
  const attachedConversations = normalizeAttachedConversations(
    params.attachedConversations,
  );
  const attachedConversationScope = collectAttachedConversationScope(
    params.conversationKey,
    attachedConversations,
  );
  // A carried-over list can hold more than one message's three chats.
  const deliveredConversations = normalizeAttachedConversationScope(
    params.deliveredConversations,
  );
  return {
    conversationKey: params.conversationKey,
    conversationGeneration: params.conversationGeneration,
    mode: "agent",
    userText: params.userText,
    conversationKind,
    activeItemId: baseItem?.id,
    activePaperContext: activePaperContext
      ? {
          ...activePaperContext,
          libraryID:
            Math.floor(
              Number(activePaperContext.libraryID || requestLibraryID),
            ) || undefined,
        }
      : undefined,
    selectedTextContexts: params.selectedTextContexts,
    resolvedSelectedTextAnchors: params.resolvedSelectedTextAnchors,
    selectedTexts: params.selectedTexts,
    selectedTextSources: params.selectedTextSources,
    selectedTextPaperContexts: params.selectedTextPaperContexts,
    selectedTextNoteContexts: params.selectedTextNoteContexts,
    selectedPaperContexts: enrichedPaperContexts,
    pdfPaperContexts: rawPdfPaperContexts.length
      ? rawPdfPaperContexts.map((paper) => ({
          ...paper,
          contentSourceMode: "pdf" as const,
        }))
      : undefined,
    localDocuments,
    fullTextPaperContexts: enrichedFullTextPapers,
    citationPaperContexts: normalizePaperContexts(params.citationPaperContexts),
    selectedCollectionContexts: normalizeCollectionContexts(
      params.selectedCollectionContexts,
    ),
    selectedTagContexts: normalizeTagContexts(params.selectedTagContexts),
    attachedConversations: attachedConversations.length
      ? attachedConversations
      : undefined,
    deliveredConversations: deliveredConversations.length
      ? deliveredConversations
      : undefined,
    attachedConversationScope: attachedConversationScope.length
      ? attachedConversationScope
      : undefined,
    availableAttachmentResources: attachmentResourcePool.resources,
    attachmentResourceSummaries: attachmentResourcePool.summaries,
    attachments: params.attachments,
    screenshots: params.screenshots,
    forcedSkillIds: params.forcedSkillIds,
    model: params.effectiveRequestConfig.model,
    apiBase: params.effectiveRequestConfig.apiBase,
    apiKey: params.effectiveRequestConfig.apiKey,
    authMode: params.effectiveRequestConfig.authMode,
    providerProtocol: params.effectiveRequestConfig.providerProtocol,
    reasoning: params.effectiveRequestConfig.reasoning,
    claudeEffortLevel:
      typeof params.effectiveRequestConfig.reasoning?.level === "string"
        ? ((params.effectiveRequestConfig.reasoning.level === "xhigh"
            ? surfaceChoices.claudeReasoningMode.get(
                params.surface || resolveSurfaceForMountedItem(params.item),
              ) === "max"
              ? "max"
              : "xhigh"
            : params.effectiveRequestConfig.reasoning.level) as
            | "low"
            | "medium"
            | "high"
            | "xhigh"
            | "max")
        : undefined,
    codexServiceTier: params.effectiveRequestConfig.codexServiceTier,
    claudeFastMode:
      surfaceChoices.claudeFastMode.get(
        params.surface || resolveSurfaceForMountedItem(params.item),
      ) || undefined,
    advanced: params.effectiveRequestConfig.advanced,
    // The reader model and its thinking level, picked for this runtime in
    // the composer's model menu.
    readerSelection:
      getReaderSelectionForSurface(readerRuntime, readerSurface) || undefined,
    readerLevel: getReaderLevelForSurface(readerRuntime, readerSurface),
    history: params.history,
    item: params.item,
    systemPrompt: memory.instructions || undefined,
    userMemory: memory.memory || undefined,
    modelProviderLabel: params.effectiveRequestConfig.modelProviderLabel,
    libraryID: params.item.libraryID,
    activeNoteContext: buildActiveNoteRuntimeContext(params.conversationKey),
    metadata: {
      sourceMessageTimestamp: params.sourceMessageTimestamp,
      claudeAutoCompactEligible:
        params.effectiveRequestConfig.modelProviderLabel === "Claude Code" &&
        isClaudeAutoCompactEnabled() &&
        !isCompactCommandText(params.userText),
      claudeAutoCompactThresholdPercent:
        params.effectiveRequestConfig.modelProviderLabel === "Claude Code"
          ? getClaudeAutoCompactThresholdPercent()
          : undefined,
      claudeHistoryLength: params.history.length,
      notesDirectoryConfig: getNotesDirectoryConfig() || undefined,
      conversationInstanceID,
    },
  };
}

function buildAgentEngineDeps(
  currentItem?: Zotero.Item,
  conversationSystem?: ConversationSystem,
  conversationGeneration?: number,
  panelBody?: Element,
  ownershipLease?: PanelOperationLease | null,
): AgentEngineDeps {
  const effectiveConversationSystem: ConversationSystem =
    conversationSystem ||
    (currentItem
      ? resolveEffectiveConversationSystem({ item: currentItem })
      : "upstream");
  const getEffectiveConversationSystem = () => effectiveConversationSystem;
  const canUpdateCapturedPanel = (operation: string): boolean =>
    !currentItem ||
    !panelBody ||
    (Boolean(ownershipLease) &&
      isPanelOperationLeaseCurrent(ownershipLease) &&
      requireCurrentPanelOwnership(panelBody, currentItem, operation));
  return {
    conversationGeneration,
    chatHistory,
    agentRunTraceCache,
    cancelledRequestId: (ck: number) => getCancelledRequestId(ck),
    currentAbortController: (ck: number) => getAbortController(ck),
    getAbortControllerCtor,
    nextRequestId,
    tryBeginRequest,
    isRequestOwner,
    finishRequest: (conversationKey, requestId) => {
      const finished = finishRequest(conversationKey, requestId);
      if (finished) syncRequestUIForConversation(conversationKey);
      return finished;
    },
    transferRequest: (fromConversationKey, toConversationKey, requestId) => {
      if (
        !transferPanelRequest(
          getEffectiveConversationSystem(),
          fromConversationKey,
          toConversationKey,
          requestId,
        )
      ) {
        return false;
      }
      syncRequestUIForConversation(fromConversationKey, null, null);
      syncRequestUIForConversation(toConversationKey, null, null);
      return true;
    },
    getPanelRequestUI,
    setRequestUIBusy,
    restoreRequestUIIdle: (body, conversationKey, requestId) => {
      if (!canUpdateCapturedPanel("agent-request-finish")) return;
      restoreRequestUIIdle(body, conversationKey, requestId);
    },
    scheduleQueuedInputDrain: (body, scope) => {
      if (!canUpdateCapturedPanel("agent-queue-drain")) return;
      scheduleQueuedInputDrain(body, scope);
    },
    createPanelUpdateHelpers,
    ensureConversationLoaded: (targetItem) =>
      ensureConversationLoaded(targetItem, { body: panelBody }),
    getConversationKey,
    buildLLMHistoryMessages,
    buildAgentRuntimeRequest: async (requestParams) => {
      const runtimeRequest = await buildAgentRuntimeRequest({
        ...requestParams,
        conversationSystem: effectiveConversationSystem,
        ...(panelBody && !requestParams.surface
          ? { surface: resolveSelectionSurfaceForBody(panelBody) }
          : {}),
      });
      // The agent turn's papers are final here: read their PDF page text
      // while the agent works, so its quote cards can be checked at the end.
      void prewarmQuoteSourcePageText({
        conversationKey: runtimeRequest.conversationKey,
        paperContexts: [
          runtimeRequest.selectedTextPaperContexts?.filter(
            (paper): paper is PaperContextRef => Boolean(paper),
          ),
          runtimeRequest.selectedPaperContexts,
          runtimeRequest.fullTextPaperContexts,
          runtimeRequest.citationPaperContexts,
        ],
      });
      return runtimeRequest;
    },
    resolveLocalPdfResources: (paperContexts) =>
      createLocalPdfResourceResolver().resolve(paperContexts),
    preflightLocalPdfCapability: async () => {
      if (getEffectiveConversationSystem() === "claude_code") {
        await preflightClaudeBridgeLocalPdfCapability();
      }
    },
    resolveEffectiveRequestConfig,
    getConversationSystem: () => getEffectiveConversationSystem(),
    accumulateSessionTokens,
    getContextUsageSnapshot: (conversationKey: number) =>
      contextUsageSnapshots.get(conversationKey),
    setContextUsageSnapshot: (
      conversationKey: number,
      snapshot: ContextUsageSnapshot,
    ) => {
      setContextUsageSnapshot(conversationKey, snapshot);
    },
    setTokenUsage,
    normalizeSelectedTexts,
    normalizeSelectedTextSources,
    normalizeSelectedTextPaperContextsByIndex,
    normalizeSelectedTextNoteContextsByIndex,
    normalizePaperContexts,
    includeAutoLoadedPaperContext,
    findLatestRetryPair,
    detachRuntimeSessionForResend: (conversationKey: number) =>
      currentItem
        ? detachRuntimeSessionForResend({
            conversationKey,
            conversationGeneration:
              conversationGeneration ??
              getConversationWriteGeneration(conversationKey),
            storageSystem:
              resolveConversationStorageSystemForItem({
                item: currentItem,
                conversationSystem: effectiveConversationSystem,
              }) || effectiveConversationSystem,
            kind:
              resolveDisplayConversationKind(currentItem) === "paper"
                ? "paper"
                : "global",
          })
        : Promise.resolve(false),
    reconstructRetryPayload,
    isReasoningExpandedByDefault,
    createQueuedRefresh: (refresh) => createQueuedRefresh(refresh, panelBody),
    waitForUiStep,
    finalizeCancelledAssistantMessage,
    sanitizeText,
    resetAssistantQuoteDisplay,
    finalizeAssistantQuoteCitations: async (
      assistantMessage,
      pairedUserMessage,
      runtimeRequest,
    ) => {
      await finalizeAssistantMessageQuoteCitations(assistantMessage, {
        pairedUserMessage,
        runtimeRequest,
        paperContexts: runtimeRequest?.selectedPaperContexts,
        fullTextPaperContexts: runtimeRequest?.fullTextPaperContexts,
        citationPaperContexts: runtimeRequest?.citationPaperContexts,
        conversationKey: currentItem
          ? getConversationKey(currentItem)
          : undefined,
      });
    },
    appendReasoningPart,
    persistConversationMessage: async (conversationKey, message) => {
      // A dispatched turn owns its captured conversation, not the panel that
      // happened to start it. Navigation may retire that panel while work
      // continues. Scope validation and the generation-fenced store below
      // prevent cross-conversation writes and resurrection after deletion.
      const guardedMessage = {
        ...message,
        conversationGeneration:
          message.conversationGeneration ?? conversationGeneration,
      };
      const system = getEffectiveConversationSystem();
      const storageSystem = currentItem
        ? resolveConversationStorageSystemForItem({
            item: currentItem,
            conversationSystem: system,
          })
        : system;
      if (
        currentItem &&
        !(await validateConversationScopeForItem({
          item: currentItem,
          conversationKey,
          conversationSystem: system,
        }))
      ) {
        return;
      }
      await persistConversationMessage(
        conversationKey,
        guardedMessage,
        storageSystem,
      );
    },
    updateStoredLatestUserMessage: async (conversationKey, data) => {
      const guardedData = {
        ...data,
        conversationGeneration:
          data.conversationGeneration ?? conversationGeneration,
      };
      const system = getEffectiveConversationSystem();
      const storageSystem = currentItem
        ? resolveConversationStorageSystemForItem({
            item: currentItem,
            conversationSystem: system,
          })
        : system;
      if (
        currentItem &&
        !(await validateConversationScopeForItem({
          item: currentItem,
          conversationKey,
          conversationSystem: system,
        }))
      ) {
        return;
      }
      await updateStoredLatestUserMessageByConversation(
        conversationKey,
        guardedData as Parameters<
          typeof updateStoredLatestUserMessageByConversation
        >[1],
        storageSystem,
      );
    },
    updateStoredLatestAssistantMessage: async (conversationKey, data) => {
      const guardedData = {
        ...data,
        conversationGeneration:
          data.conversationGeneration ?? conversationGeneration,
      };
      const system = getEffectiveConversationSystem();
      const storageSystem = currentItem
        ? resolveConversationStorageSystemForItem({
            item: currentItem,
            conversationSystem: system,
          })
        : system;
      if (
        currentItem &&
        !(await validateConversationScopeForItem({
          item: currentItem,
          conversationKey,
          conversationSystem: system,
        }))
      ) {
        return;
      }
      await updateStoredLatestAssistantMessageByConversation(
        conversationKey,
        guardedData as Parameters<
          typeof updateStoredLatestAssistantMessageByConversation
        >[1],
        storageSystem,
      );
    },
    sendChatFallback: sendQuestion,
    // The turn's own system decides, not the saved one: the other chat
    // surface may have switched backend since (surfaceChoices.ts).
    getAgentRuntime: () => {
      const coreRuntime = getCoreAgentRuntime();
      switch (getEffectiveConversationSystem()) {
        case "claude_code":
          return bindClaudeBridgeConversationSystem(
            getClaudeBridgeRuntime(coreRuntime),
            "claude_code",
          ) as unknown as typeof coreRuntime;
        case "antigravity":
          return getAntigravityRuntime(
            coreRuntime,
          ) as unknown as typeof coreRuntime;
        default:
          // Codex turns run natively and never reach the agent engine.
          return coreRuntime;
      }
    },
    maxSelectedImages: MAX_SELECTED_IMAGES,
  };
}

export const buildAgentEngineDepsForTests = buildAgentEngineDeps;

/**
 * Re-runs the latest user→assistant pair in agent mode.
 * Unlike `retryLatestAssistantResponse` (chat mode only), this function calls
 * `runTurn` so the agent can use tools for the retry.
 * It reuses the existing message objects rather than pushing new ones, so the
 * conversation history stays clean.
 */
async function retryLatestAgentResponse(
  body: Element,
  item: Zotero.Item,
  model?: string,
  apiBase?: string,
  apiKey?: string,
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat",
  providerProtocol?: ProviderProtocol,
  modelEntryId?: string,
  modelProviderLabel?: string,
  reasoning?: LLMReasoningConfig,
  advanced?: AdvancedModelParams,
  modelAttachmentsOverride?: ChatAttachment[],
  requestId?: number,
  onProviderDispatch?: () => void,
  activePaperContextOverride?: PaperContextRef,
): Promise<true> {
  const ownershipLease = capturePanelOperationLease(body);
  const isOwnershipCurrent = (operation: string) =>
    Boolean(
      ownershipLease &&
      isPanelOperationLeaseCurrent(ownershipLease) &&
      requireCurrentPanelOwnership(body, item, operation),
    );
  if (!isOwnershipCurrent("retry-agent-response")) return true;
  const conversationSystem = resolveEffectiveConversationSystem({
    item,
    authMode,
    providerProtocol,
    modelProviderLabel,
  });
  // Retry must act on the state the user SEES (see retryLatestAssistantResponse);
  // callers that already finalized and restored make this a cheap no-op. Turn
  // entries only — a pending conversation deletion is the callers' concern.
  const agentRetryConversationKey = getConversationKey(item);
  if (agentRetryConversationKey) {
    await awaitPendingTurnFinalize(
      pendingDeletionStore.finalizeTurnsForConversation(
        agentRetryConversationKey,
        "retry",
      ),
    );
  }
  const retryIsActive = () =>
    requestId === undefined ||
    isRequestActive(getConversationKey(item), requestId);
  if (!retryIsActive()) return true;
  await initAgentSubsystem();
  if (!retryIsActive()) return true;
  // A retry streams a new answer into this panel's latest turn; follow it
  // like a send does.
  const retryChatBox = getPanelRequestUI(body).chatBox;
  if (agentRetryConversationKey && retryChatBox) {
    setFollowBottomChatScrollSnapshot(agentRetryConversationKey, retryChatBox);
  }
  await retryAgentTurn(
    body,
    item,
    model,
    apiBase,
    apiKey,
    authMode,
    providerProtocol,
    modelEntryId,
    modelProviderLabel,
    reasoning,
    advanced,
    modelAttachmentsOverride,
    buildAgentEngineDeps(
      item,
      conversationSystem,
      getConversationWriteGeneration(getConversationKey(item)),
      body,
      ownershipLease,
    ),
    requestId,
    onProviderDispatch,
    activePaperContextOverride,
  );
  return true;
}

async function sendAgentQuestion(opts: {
  body: Element;
  item: Zotero.Item;
  requestId?: number;
  onProviderDispatch?: () => void;
  contextSource?: ResolvedContextSource | null;
  question: string;
  images?: string[];
  model?: string;
  apiBase?: string;
  apiKey?: string;
  authMode?:
    | "api_key"
    | "codex_auth"
    | "codex_app_server"
    | "copilot_auth"
    | "webchat";
  providerProtocol?: ProviderProtocol;
  modelEntryId?: string;
  modelProviderLabel?: string;
  reasoning?: LLMReasoningConfig;
  advanced?: AdvancedModelParams;
  displayQuestion?: string;
  selectedTextContexts?: SelectedTextContext[];
  resolvedSelectedTextAnchors?: ResolvedSelectedTextAnchor[];
  selectedTexts?: string[];
  selectedTextSources?: SelectedTextSource[];
  selectedTextPaperContexts?: (PaperContextRef | undefined)[];
  selectedTextNoteContexts?: (NoteContextRef | undefined)[];
  paperContexts?: PaperContextRef[];
  pdfPaperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
  selectedCollectionContexts?: CollectionContextRef[];
  selectedTagContexts?: TagContextRef[];
  attachedConversations?: AttachedConversationRef[];
  attachments?: ChatAttachment[];
  modelAttachments?: ChatAttachment[];
  localDocuments?: readonly import("../../shared/types").LocalDocumentResource[];
  forcedSkillIds?: string[];
  pdfUploadSystemMessages?: string[];
  conversationSystem?: ConversationSystem;
}): Promise<void> {
  const ownershipLease = capturePanelOperationLease(opts.body);
  const isOwnershipCurrent = (operation: string) =>
    Boolean(
      ownershipLease &&
      isPanelOperationLeaseCurrent(ownershipLease) &&
      requireCurrentPanelOwnership(opts.body, opts.item, operation),
    );
  if (!isOwnershipCurrent("send-agent-question")) return;
  const conversationKey = getConversationKey(opts.item);
  const requestIsStillActive = () =>
    opts.requestId === undefined ||
    isRequestActive(conversationKey, opts.requestId);
  if (!requestIsStillActive()) return;
  const safeConversationScope = await validateConversationScopeForItem({
    item: opts.item,
    conversationKey,
    conversationSystem: opts.conversationSystem,
  });
  if (!requestIsStillActive()) return;
  if (!safeConversationScope) {
    const ui = getPanelRequestUI(opts.body);
    const helpers = createPanelUpdateHelpers(
      opts.body,
      opts.item,
      conversationKey,
      ui,
    );
    helpers.setStatusSafely(
      "Conversation identity mismatch; open a new chat.",
      "error",
    );
    return;
  }
  await initAgentSubsystem();
  if (!requestIsStillActive()) return;
  await sendAgentTurn(
    opts,
    buildAgentEngineDeps(
      opts.item,
      opts.conversationSystem,
      getConversationWriteGeneration(getConversationKey(opts.item)),
      opts.body,
      ownershipLease,
    ),
  );
}

export async function sendQuestion(
  opts: import("./types").SendQuestionOptions,
) {
  const {
    body,
    item,
    contextSource,
    question,
    images,
    model,
    apiBase,
    apiKey,
    reasoning,
    advanced,
    displayQuestion,
    selectedTextContexts,
    resolvedSelectedTextAnchors,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    paperContexts,
    pdfPaperContexts,
    fullTextPaperContexts,
    selectedCollectionContexts,
    selectedTagContexts,
    attachedConversations,
    attachments,
    modelAttachments,
    localDocuments,
    runtimeMode = "chat",
    agentRunId,
    skipAgentDispatch = false,
  } = opts;
  const ownershipLease = capturePanelOperationLease(body);
  if (
    !ownershipLease ||
    !requireCurrentPanelOwnership(body, item, "send-question")
  ) {
    return;
  }
  const initialConversationKey = getConversationKey(item);
  const claimedHere = opts.requestId === undefined;
  let thisRequestId: number;
  if (opts.requestId !== undefined) {
    thisRequestId = opts.requestId;
    if (!isRequestOwner(initialConversationKey, thisRequestId)) return;
  } else {
    const claimed = beginPanelRequest(body, item, "Preparing request...");
    if (!claimed) return;
    thisRequestId = claimed.requestId;
  }
  // Switching the panel to another conversation never stops the request
  // (#481): only the user's cancel does. The entry gate above required
  // ownership; rendering is keyed by conversation from here on.
  const requestIsActive = (conversationKey: number) =>
    isRequestActive(conversationKey, thisRequestId);
  const finishBeforeDispatch = () => {
    if (!claimedHere) return false;
    const currentConversationKey = getConversationKey(item);
    if (finishPanelRequest(body, item, currentConversationKey, thisRequestId)) {
      return true;
    }
    if (currentConversationKey === initialConversationKey) return false;
    return finishPanelRequest(
      body,
      item,
      initialConversationKey,
      thisRequestId,
    );
  };
  {
    // The durable deletion intents must be loaded before any write. If startup
    // could not read them, retry now: a transient database error at launch
    // then self-heals instead of silently dropping the fence and writing into
    // a conversation the user already deleted in an earlier session.
    if (!(await pendingDeletionStore.ensurePersistedFenceLoaded())) {
      const ui = getPanelRequestUI(body);
      if (ui.status) {
        setStatus(
          ui.status,
          t("Chat storage is unavailable; check the log"),
          "error",
        );
      }
      finishBeforeDispatch();
      return;
    }
    if (!requestIsActive(initialConversationKey)) {
      finishBeforeDispatch();
      return;
    }
    // A new send is the user moving on: complete any pending turn deletion so
    // the hidden turn is neither included in the prompt nor resurrected later.
    const pendingKey = getConversationKey(item);
    if (pendingKey) {
      await awaitPendingTurnFinalize(
        pendingDeletionStore.finalizeTurnsForConversation(pendingKey, "send"),
      );
      // A send cannot become an implicit Undo. Freeze the exact instance until
      // the user explicitly withdraws the intent from the Undo control.
      if (pendingDeletionStore.isConversationPendingDeletion(pendingKey)) {
        const ui = getPanelRequestUI(body);
        if (ui.status) {
          setStatus(
            ui.status,
            t("Deletion pending; retrying safely"),
            "warning",
          );
        }
        finishBeforeDispatch();
        return;
      }
    }
    if (!requestIsActive(initialConversationKey)) {
      finishBeforeDispatch();
      return;
    }
  }
  const effectiveConversationSystem = resolveEffectiveConversationSystem({
    item,
    authMode: opts.authMode,
    providerProtocol: opts.providerProtocol,
    modelProviderLabel: opts.modelProviderLabel,
  });
  const effectiveStorageSystem =
    resolveConversationStorageSystemForItem({
      item,
      conversationSystem: effectiveConversationSystem,
    }) || effectiveConversationSystem;
  const effectiveRuntimeMode = resolveConversationSystemRuntimeMode(
    effectiveConversationSystem,
    runtimeMode,
  );
  if (effectiveRuntimeMode === "agent" && !skipAgentDispatch) {
    try {
      await sendAgentQuestion({
        body,
        item,
        contextSource: opts.contextSource,
        question,
        images,
        model,
        apiBase,
        apiKey,
        authMode: opts.authMode,
        providerProtocol: opts.providerProtocol,
        modelEntryId: opts.modelEntryId,
        modelProviderLabel: opts.modelProviderLabel,
        reasoning,
        advanced,
        displayQuestion,
        selectedTextContexts,
        resolvedSelectedTextAnchors,
        selectedTexts,
        selectedTextSources,
        selectedTextPaperContexts,
        selectedTextNoteContexts,
        paperContexts,
        pdfPaperContexts,
        fullTextPaperContexts,
        selectedCollectionContexts,
        selectedTagContexts,
        attachedConversations,
        attachments,
        modelAttachments,
        localDocuments,
        forcedSkillIds: opts.forcedSkillIds,
        pdfUploadSystemMessages: opts.pdfUploadSystemMessages,
        conversationSystem: effectiveConversationSystem,
        requestId: thisRequestId,
        onProviderDispatch: opts.onProviderDispatch,
      });
    } finally {
      if (claimedHere) {
        finishPanelRequest(body, item, getConversationKey(item), thisRequestId);
      }
    }
    return;
  }
  const ui = getPanelRequestUI(body);
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (
    panelRoot &&
    (opts.providerProtocol === "web_sync" || opts.authMode === "webchat")
  ) {
    panelRoot.dataset.webchatMode = "true";
  }

  // Show cancel, hide send
  setRequestUIBusy(body, ui, initialConversationKey, "Preparing request...");

  const shownQuestion = displayQuestion || question;
  try {
    await ensureConversationLoaded(item, { body });
  } catch (error) {
    finishBeforeDispatch();
    throw error;
  }
  const provisionalConversationKey = getConversationKey(item);
  if (provisionalConversationKey !== initialConversationKey) {
    if (
      !transferPanelRequest(
        resolveConversationSystemForItem(item),
        initialConversationKey,
        provisionalConversationKey,
        thisRequestId,
      )
    ) {
      finishBeforeDispatch();
      return;
    }
    syncRequestUIForConversation(initialConversationKey, body, item);
    syncRequestUIForConversation(provisionalConversationKey, body, item);
  }
  if (!requestIsActive(provisionalConversationKey)) {
    finishBeforeDispatch();
    return;
  }
  if (!chatHistory.has(provisionalConversationKey)) {
    chatHistory.set(provisionalConversationKey, []);
  }
  const provisionalHistory = chatHistory.get(provisionalConversationKey)!;
  const reuseAgentFallbackPlaceholder =
    effectiveRuntimeMode === "agent" && skipAgentDispatch;
  const existingFallbackUser =
    reuseAgentFallbackPlaceholder && provisionalHistory.length >= 2
      ? provisionalHistory[provisionalHistory.length - 2]
      : null;
  const existingFallbackAssistant =
    reuseAgentFallbackPlaceholder && provisionalHistory.length >= 1
      ? provisionalHistory[provisionalHistory.length - 1]
      : null;
  const optimisticUserMessage: Message = existingFallbackUser || {
    role: "user",
    text: shownQuestion,
    timestamp: Date.now(),
    runMode: effectiveRuntimeMode,
    agentRunId: agentRunId || undefined,
  };
  const optimisticAssistantMessage: Message = existingFallbackAssistant || {
    role: "assistant",
    text: "",
    timestamp: Date.now(),
    runMode: effectiveRuntimeMode,
    agentRunId: agentRunId || undefined,
    modelName: model,
    streaming: true,
    waitingAnimationStartedAt: Date.now(),
    reasoningOpen: isReasoningExpandedByDefault(),
  };
  if (!reuseAgentFallbackPlaceholder) {
    provisionalHistory.push(optimisticUserMessage, optimisticAssistantMessage);
    // A send moves this panel to the new turn; a panel left in manual mode
    // would otherwise draw it below the fold. Other surfaces keep their own
    // position, and the reader can still scroll away while the answer streams.
    if (ui.chatBox) {
      setFollowBottomChatScrollSnapshot(provisionalConversationKey, ui.chatBox);
    }
  }
  const optimisticHelpers = createPanelUpdateHelpers(
    body,
    item,
    provisionalConversationKey,
    ui,
  );
  optimisticHelpers.setStatusSafely(
    "Checking the request against the attached context.",
    "sending",
  );
  optimisticHelpers.refreshChatSafely();

  const conversationKey = getConversationKey(item);
  const conversationGeneration =
    getConversationWriteGeneration(conversationKey);
  const safeConversationScope = await validateConversationScopeForItem({
    item,
    conversationKey,
    conversationSystem: effectiveConversationSystem,
  });
  if (!requestIsActive(conversationKey)) {
    removeMessageReference(provisionalHistory, optimisticUserMessage);
    removeMessageReference(provisionalHistory, optimisticAssistantMessage);
    optimisticHelpers.refreshChatSafely();
    finishBeforeDispatch();
    return;
  }
  if (!safeConversationScope) {
    removeMessageReference(provisionalHistory, optimisticUserMessage);
    removeMessageReference(provisionalHistory, optimisticAssistantMessage);
    optimisticHelpers.refreshChatSafely();
    optimisticHelpers.setStatusSafely(
      "Conversation identity mismatch; open a new chat.",
      "error",
    );
    if (claimedHere)
      finishPanelRequest(body, item, conversationKey, thisRequestId);
    return;
  }

  // Add user message with attached selected text / screenshots metadata
  if (!chatHistory.has(conversationKey)) {
    chatHistory.set(conversationKey, []);
  }
  const history = chatHistory.get(conversationKey)!;
  const reuseOptimisticPair =
    !reuseAgentFallbackPlaceholder &&
    conversationKey === provisionalConversationKey &&
    history === provisionalHistory &&
    history.length >= 2 &&
    history[history.length - 2] === optimisticUserMessage &&
    history[history.length - 1] === optimisticAssistantMessage;
  // finalizeTurnsForConversation above is best-effort; when a finalizer fails
  // the turn is still queued (and hidden), so the prompt must exclude it here.
  const historyForLLM = modelWindowOf(
    filterMessagesInPendingTurns(
      conversationKey,
      reuseOptimisticPair ? history.slice(0, -2) : history.slice(),
    ),
  );
  const effectiveRequestConfig = resolveEffectiveRequestConfig({
    item,
    model,
    apiBase,
    apiKey,
    authMode: opts.authMode,
    providerProtocol: opts.providerProtocol,
    modelEntryId: opts.modelEntryId,
    modelProviderLabel: opts.modelProviderLabel,
    reasoning,
    advanced,
    surface: resolveSelectionSurfaceForBody(body),
  });
  const shouldPersistTurn =
    effectiveRequestConfig.providerProtocol !== "web_sync";
  const isCodexNativeTurn =
    effectiveConversationSystem === "codex" &&
    effectiveRequestConfig.authMode === "codex_app_server";
  const isCodexNativeCompactCommand =
    isCodexNativeTurn && isCompactCommandText(question);
  if (isCodexNativeCompactCommand) {
    removeMessageReference(provisionalHistory, optimisticUserMessage);
    removeMessageReference(provisionalHistory, optimisticAssistantMessage);
    if (history !== provisionalHistory) {
      removeMessageReference(history, optimisticUserMessage);
      removeMessageReference(history, optimisticAssistantMessage);
    }

    const compactMessage = optimisticAssistantMessage;
    compactMessage.role = "assistant";
    compactMessage.text = "Compacting context...";
    compactMessage.timestamp = Date.now();
    compactMessage.runMode = "agent";
    compactMessage.agentRunId = agentRunId || undefined;
    compactMessage.modelName = effectiveRequestConfig.model;
    compactMessage.modelEntryId = effectiveRequestConfig.modelEntryId;
    compactMessage.modelProviderLabel =
      effectiveRequestConfig.modelProviderLabel;
    compactMessage.streaming = true;
    compactMessage.compactMarker = true;
    compactMessage.waitingAnimationStartedAt = Date.now();
    compactMessage.reasoningSummary = undefined;
    compactMessage.reasoningDetails = undefined;
    compactMessage.reasoningOpen = false;
    compactMessage.quoteCitations = undefined;
    history.push(compactMessage);

    const { refreshChatSafely, setStatusSafely } = createPanelUpdateHelpers(
      body,
      item,
      conversationKey,
      ui,
    );
    setStatusSafely("Compacting Codex context...", "sending");
    refreshChatSafely();

    const removeCompactMessage = () => {
      removeMessageReference(history, compactMessage);
      refreshChatSafely();
    };
    const persistCompactError = async (errMsg: string) => {
      compactMessage.text = `Error: ${errMsg}`;
      compactMessage.streaming = false;
      compactMessage.compactMarker = false;
      compactMessage.timestamp = Date.now();
      refreshChatSafely();
      await persistConversationMessage(
        conversationKey,
        {
          role: "assistant",
          text: compactMessage.text,
          timestamp: compactMessage.timestamp,
          runMode: compactMessage.runMode,
          agentRunId: compactMessage.agentRunId,
          modelName: compactMessage.modelName,
          modelEntryId: compactMessage.modelEntryId,
          modelProviderLabel: compactMessage.modelProviderLabel,
        },
        effectiveStorageSystem,
      );
    };

    try {
      if (
        !notifyProviderDispatch(
          body,
          ui,
          item,
          ownershipLease,
          opts.onProviderDispatch,
        )
      ) {
        return;
      }
      await compactCodexAppServerConversation({
        conversationKey,
        codexPath: getEffectiveCodexAppServerBinaryPath(
          effectiveRequestConfig.apiBase,
        ),
        signal: getAbortController(conversationKey)?.signal,
      });
      if (
        getCancelledRequestId(conversationKey) >= thisRequestId ||
        Boolean(getAbortController(conversationKey)?.signal.aborted)
      ) {
        removeCompactMessage();
        setStatusSafely("Cancelled", "ready");
        return;
      }

      compactMessage.text = "Context compacted";
      compactMessage.streaming = false;
      compactMessage.timestamp = Date.now();
      refreshChatSafely();
      await persistConversationMessage(
        conversationKey,
        {
          role: "assistant",
          text: compactMessage.text,
          timestamp: compactMessage.timestamp,
          runMode: compactMessage.runMode,
          agentRunId: compactMessage.agentRunId,
          modelName: compactMessage.modelName,
          modelEntryId: compactMessage.modelEntryId,
          modelProviderLabel: compactMessage.modelProviderLabel,
          compactMarker: true,
        },
        effectiveStorageSystem,
      );
      setStatusSafely("Ready", "ready");
    } catch (err) {
      const isCancelled =
        getCancelledRequestId(conversationKey) >= thisRequestId ||
        Boolean(getAbortController(conversationKey)?.signal.aborted) ||
        (err as { name?: string }).name === "AbortError";
      if (isCancelled) {
        removeCompactMessage();
        setStatusSafely("Cancelled", "ready");
        return;
      }
      const errMsg = (err as Error).message || "Error";
      if (errMsg === NO_CODEX_APP_SERVER_THREAD_TO_COMPACT_MESSAGE) {
        removeCompactMessage();
        setStatusSafely(errMsg, "error");
        return;
      }
      await persistCompactError(errMsg);
      setStatusSafely(`Error: ${errMsg.slice(0, 40)}`, "error");
    } finally {
      if (
        clearPendingRequestIdAndSync(conversationKey, body, item, thisRequestId)
      ) {
        restoreRequestUIIdle(body, conversationKey, thisRequestId);
        scheduleQueuedInputDrain(body, {
          conversationSystem:
            resolveConversationSystemForItem(item) || "upstream",
          conversationKey,
        });
      }
    }
    return;
  }
  const requestFileAttachments = normalizeModelFileAttachments(
    modelAttachments ?? attachments,
    {
      authMode: effectiveRequestConfig.authMode,
      runtimeMode: effectiveRuntimeMode,
    },
  );
  const selectedTextContextsForMessage = synthesizeSelectedTextContexts({
    selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts,
    selectedTextNoteContexts,
    sanitizeText,
  });
  const selectedTextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.text,
  );
  const selectedTextSourcesForMessage = selectedTextContextsForMessage.map(
    (context) => context.source,
  );
  const selectedTextPaperContextsForMessage =
    selectedTextContextsForMessage.map((context) => context.paperContext);
  const selectedTextNoteContextsForMessage = selectedTextContextsForMessage.map(
    (context) => context.noteContext,
  );
  const selectedTextForMessage = selectedTextsForMessage[0] || "";
  const normalizedPaperContexts = normalizePaperContexts([
    ...(paperContexts || []),
    ...selectedTextPaperContextsForMessage.filter(
      (paper): paper is PaperContextRef => Boolean(paper),
    ),
  ]);
  const normalizedPdfPaperContexts = normalizePaperContexts(
    pdfPaperContexts,
  ).map((paper) => ({ ...paper, contentSourceMode: "pdf" as const }));
  const normalizedWebChatPdfPaperContexts = normalizePaperContexts(
    opts.webchatPdfPaperContexts ?? normalizedPdfPaperContexts,
  ).map((paper) => ({ ...paper, contentSourceMode: "pdf" as const }));
  const pdfModePaperKeys = new Set(
    normalizedPdfPaperContexts.map((paper) =>
      completePaperContextKey(paper, item.libraryID),
    ),
  );
  const normalizedFullTextPaperContexts = normalizePaperContexts(
    fullTextPaperContexts,
  );
  const selectedCollectionContextsForMessage = normalizeCollectionContexts(
    selectedCollectionContexts,
  );
  const selectedTagContextsForMessage =
    normalizeTagContexts(selectedTagContexts);
  const attachedConversationsForMessage = normalizeAttachedConversations(
    attachedConversations,
  );
  let {
    paperContexts: paperContextsForMessage,
    fullTextPaperContexts: fullTextPaperContextsForMessage,
  } = includeAutoLoadedPaperContext(
    item,
    normalizedPaperContexts,
    normalizedFullTextPaperContexts,
    pdfModePaperKeys.size > 0 ? pdfModePaperKeys : undefined,
    contextSource,
  );
  if (shouldUseCodexNativeLightContext({ isCodexNativeTurn })) {
    const [enrichedPaperContexts, enrichedFullTextPaperContexts] =
      await Promise.all([
        enrichPaperContextsWithMineruCache(paperContextsForMessage),
        enrichPaperContextsWithMineruCache(fullTextPaperContextsForMessage),
      ]);
    if (!requestIsActive(conversationKey)) {
      removeMessageReference(provisionalHistory, optimisticUserMessage);
      removeMessageReference(provisionalHistory, optimisticAssistantMessage);
      optimisticHelpers.refreshChatSafely();
      finishBeforeDispatch();
      return;
    }
    paperContextsForMessage = enrichedPaperContexts || paperContextsForMessage;
    fullTextPaperContextsForMessage =
      enrichedFullTextPaperContexts || fullTextPaperContextsForMessage;
  }
  const citationPaperContextsForMessage = mergeCitationPaperContexts(
    selectedTextPaperContextsForMessage,
    paperContextsForMessage,
    fullTextPaperContextsForMessage,
  );
  const screenshotImagesForMessage = Array.isArray(images)
    ? images
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, MAX_SELECTED_IMAGES)
    : [];
  const imageCount = screenshotImagesForMessage.length;
  const userMessageText = shownQuestion;
  const userMessage: Message = {
    conversationGeneration,
    role: "user",
    text: userMessageText,
    timestamp: optimisticUserMessage.timestamp,
    runMode: effectiveRuntimeMode,
    agentRunId: agentRunId || undefined,
    selectedText: selectedTextForMessage || undefined,
    selectedTextExpanded: false,
    selectedTextContexts: selectedTextContextsForMessage.length
      ? selectedTextContextsForMessage
      : undefined,
    selectedTexts: selectedTextsForMessage.length
      ? selectedTextsForMessage
      : undefined,
    selectedTextSources: selectedTextSourcesForMessage.length
      ? selectedTextSourcesForMessage
      : undefined,
    selectedTextPaperContexts: selectedTextPaperContextsForMessage.some(
      (entry) => Boolean(entry),
    )
      ? selectedTextPaperContextsForMessage
      : undefined,
    selectedTextNoteContexts: selectedTextNoteContextsForMessage.some((entry) =>
      Boolean(entry),
    )
      ? selectedTextNoteContextsForMessage
      : undefined,
    selectedTextExpandedIndex: -1,
    paperContexts: paperContextsForMessage.length
      ? paperContextsForMessage
      : undefined,
    pdfPaperContexts: normalizedPdfPaperContexts.length
      ? normalizedPdfPaperContexts
      : undefined,
    fullTextPaperContexts: fullTextPaperContextsForMessage.length
      ? fullTextPaperContextsForMessage
      : undefined,
    citationPaperContexts: citationPaperContextsForMessage.length
      ? citationPaperContextsForMessage
      : undefined,
    selectedCollectionContexts: selectedCollectionContextsForMessage.length
      ? selectedCollectionContextsForMessage
      : undefined,
    selectedTagContexts: selectedTagContextsForMessage.length
      ? selectedTagContextsForMessage
      : undefined,
    attachedConversations: attachedConversationsForMessage.length
      ? attachedConversationsForMessage
      : undefined,
    forcedSkillIds: opts.forcedSkillIds?.length
      ? opts.forcedSkillIds.slice()
      : undefined,
    paperContextsExpanded: false,
    screenshotImages: screenshotImagesForMessage.length
      ? screenshotImagesForMessage
      : undefined,
    screenshotExpanded: false,
    screenshotActiveIndex: 0,
    attachments: attachments?.length ? attachments : undefined,
    modelName: effectiveRequestConfig.model,
    modelEntryId: effectiveRequestConfig.modelEntryId,
    modelProviderLabel: effectiveRequestConfig.modelProviderLabel,
  };
  if (modelAttachments !== undefined) {
    userMessage.modelAttachments = modelAttachments;
  }
  if (reuseOptimisticPair) {
    history[history.length - 2] = userMessage;
  } else {
    history.push(userMessage);
  }
  if (shouldPersistTurn) {
    void persistConversationMessage(
      conversationKey,
      {
        conversationGeneration,
        role: "user",
        text: userMessage.text,
        timestamp: userMessage.timestamp,
        runMode: userMessage.runMode,
        agentRunId: userMessage.agentRunId,
        selectedText: userMessage.selectedText,
        selectedTextContexts: userMessage.selectedTextContexts,
        selectedTexts: userMessage.selectedTexts,
        selectedTextSources: userMessage.selectedTextSources,
        selectedTextPaperContexts: userMessage.selectedTextPaperContexts,
        selectedTextNoteContexts: userMessage.selectedTextNoteContexts,
        forcedSkillIds: userMessage.forcedSkillIds,
        paperContexts: userMessage.paperContexts,
        pdfPaperContexts: userMessage.pdfPaperContexts,
        fullTextPaperContexts: userMessage.fullTextPaperContexts,
        citationPaperContexts: userMessage.citationPaperContexts,
        selectedCollectionContexts: userMessage.selectedCollectionContexts,
        selectedTagContexts: userMessage.selectedTagContexts,
        attachedConversations: userMessage.attachedConversations,
        screenshotImages: userMessage.screenshotImages,
        attachments: userMessage.attachments,
        modelAttachments: userMessage.modelAttachments,
        modelName: userMessage.modelName,
        modelEntryId: userMessage.modelEntryId,
        modelProviderLabel: userMessage.modelProviderLabel,
      },
      effectiveStorageSystem,
    );
  }

  const assistantMessage: Message = {
    conversationGeneration,
    ...optimisticAssistantMessage,
    timestamp: optimisticAssistantMessage.timestamp,
    runMode: isCodexNativeTurn ? "agent" : effectiveRuntimeMode,
    agentRunId: agentRunId || undefined,
    modelName: effectiveRequestConfig.model,
    modelEntryId: effectiveRequestConfig.modelEntryId,
    modelProviderLabel: effectiveRequestConfig.modelProviderLabel,
    waitingAnimationStartedAt: isRuntimeProviderLabel(
      effectiveRequestConfig.modelProviderLabel,
    )
      ? optimisticAssistantMessage.waitingAnimationStartedAt || Date.now()
      : undefined,
    reasoningOpen: isReasoningExpandedByDefault(),
  };
  if (reuseOptimisticPair) {
    history[history.length - 1] = assistantMessage;
  } else {
    history.push(assistantMessage);
  }
  const {
    refreshChatSafely,
    refreshAssistantMessageSafely,
    refreshCompletedAssistantTurnSafely,
    setStatusSafely,
  } = createPanelUpdateHelpers(body, item, conversationKey, ui);
  refreshChatSafely();

  // Local usage ledger for this turn: one question, one row.
  const usageRecorder = createTurnUsageRecorder({
    conversationKey,
    conversationGeneration,
    runtime: isCodexNativeTurn ? "codex" : "chat",
    model: effectiveRequestConfig.model,
    provider: effectiveRequestConfig.modelProviderLabel,
  });
  // Streaming flushes only mutate this assistant message, so re-render just
  // its bubble; refreshChat falls back to a full rebuild if the wrapper is
  // not in the DOM yet.
  const assistantTurn = createAssistantTurn({
    message: assistantMessage,
    conversationKey,
    conversationGeneration,
    requestId: thisRequestId,
    isCodexNativeTurn,
    usageRecorder,
    refreshMessage: () => refreshAssistantMessageSafely(assistantMessage),
    refreshChat: refreshChatSafely,
    refreshCompletedTurn: () =>
      refreshCompletedAssistantTurnSafely(assistantMessage),
    setStatus: setStatusSafely,
    createQueuedRefresh: (refresh) => createQueuedRefresh(refresh, body),
    resolveRetryHint: resolveMultimodalRetryHint,
  });
  let assistantPersisted = false;
  const writeAssistantRow = async (options?: { rethrow?: boolean }) => {
    // Like the retry rows, the send row stores the context-usage snapshot,
    // so a reopened chat shows this turn's context count.
    const latestContextSnapshot = contextUsageSnapshots.get(conversationKey);
    await persistConversationMessage(
      conversationKey,
      {
        ...toStoredAssistantRow(assistantMessage, conversationGeneration),
        role: "assistant",
        documentId: assistantMessage.documentId,
        planDocumentId: assistantMessage.planDocumentId,
        completionStatus: assistantMessage.completionStatus,
        completionReason: assistantMessage.completionReason,
        webchatRunState: assistantMessage.webchatRunState,
        webchatCompletionReason: assistantMessage.webchatCompletionReason,
        webchatChatUrl: assistantMessage.webchatChatUrl,
        webchatChatId: assistantMessage.webchatChatId,
        contextTokens: latestContextSnapshot?.contextTokens,
        contextWindow: latestContextSnapshot?.contextWindow,
      },
      effectiveStorageSystem,
      options,
    );
  };
  const persistAssistantOnce = async (
    status?: import("../../agent/types").AgentRunStatus,
  ) => {
    if (assistantPersisted) return;
    assistantPersisted = true;
    if (!shouldPersistTurn) return;
    await assistantTurn.persistTrace(status);
    await writeAssistantRow();
  };
  // The completed answer's save, under the same once-guard. A failed save is
  // the turn owner's to handle, not a stream failure. The row is appended,
  // so before the second attempt a row the first attempt already stored
  // (its failure came after the append) counts as saved: no duplicate row.
  const persistCompletedAssistantOnce = async (): Promise<boolean> => {
    if (assistantPersisted) return true;
    assistantPersisted = true;
    if (!shouldPersistTurn) return true;
    await assistantTurn.persistTrace();
    return assistantTurn.saveCompletion(async (attempt) => {
      if (
        attempt > 0 &&
        (await isAssistantRowStored(
          conversationKey,
          assistantMessage.timestamp,
          effectiveStorageSystem,
        ))
      ) {
        return;
      }
      await writeAssistantRow({ rethrow: true });
    });
  };
  // The send repaints before it writes, and its once-guarded persist writes
  // the cancelled trace together with the row.
  const markCancelled = () =>
    assistantTurn.cancel({
      order: "refresh-first",
      persist: persistAssistantOnce,
    });
  const stopInactiveRequest = async () => {
    if (requestIsActive(conversationKey)) return false;
    if (isRequestOwner(conversationKey, thisRequestId)) {
      await markCancelled();
    }
    return true;
  };

  // [webchat] Dedicated pipeline — bypass context assembly, send raw PDF + question
  if (effectiveRequestConfig.providerProtocol === "web_sync") {
    const webChatQueueRefresh = createQueuedRefresh(
      () => refreshAssistantMessageSafely(assistantMessage),
      body,
    );
    const reportWebChatSendOutcome = (
      outcome: "success" | "failed" | "cancelled",
    ) => {
      opts.onWebChatSendOutcome?.(outcome);
    };
    try {
      // Determine webchat target from the model name (e.g., "chatgpt.com" → "chatgpt", "chat.deepseek.com" → "deepseek")
      const { getWebChatTargetByModelName } =
        await import("../../webchat/types");
      const webchatTargetEntry = getWebChatTargetByModelName(
        effectiveRequestConfig.model || "",
      );
      const webchatTarget = webchatTargetEntry?.id || "chatgpt";
      const webchatLabel = webchatTargetEntry?.label || "ChatGPT";
      const previousWebChatAssistant = historyForLLM
        .slice()
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            message.modelName === effectiveRequestConfig.model &&
            Boolean(message.webchatChatUrl || message.webchatChatId),
        );
      setStatusSafely(`Sending to ${webchatLabel}…`, "sending");
      const { selectWebChatExpectedConversation, sendWebChatQuestion } =
        await import("../../webchat/pipeline");
      if (await stopInactiveRequest()) {
        reportWebChatSendOutcome("cancelled");
        return;
      }

      // Note: `question` already includes selected text context via
      // buildQuestionWithSelectedTextContexts() — no need to prepend again.

      // [webchat] Mode switching disabled — users control thinking mode on chatgpt.com
      const chatgptMode: string | undefined = undefined;

      // [webchat] Send PDF only when the caller explicitly requests it via chip state.
      // Always use dynamic port for the embedded relay server
      const { getRelayBaseUrl } = await import("../../webchat/relayServer");
      const expectedConversation = selectWebChatExpectedConversation({
        explicitUrl: opts.webchatExpectedChatUrl,
        explicitId: opts.webchatExpectedChatId,
        historicalUrl: previousWebChatAssistant?.webchatChatUrl,
        historicalId: previousWebChatAssistant?.webchatChatId,
      });
      if (
        !notifyProviderDispatch(
          body,
          ui,
          item,
          ownershipLease,
          opts.onProviderDispatch,
        )
      ) {
        reportWebChatSendOutcome("cancelled");
        return;
      }
      const answer = await sendWebChatQuestion({
        item,
        question,
        host: getRelayBaseUrl(),
        sendPdf: opts.webchatSendPdf === true,
        pdfPaperContexts: normalizedWebChatPdfPaperContexts,
        forceNewChat: opts.webchatForceNewChat === true,
        images:
          screenshotImagesForMessage.length > 0
            ? screenshotImagesForMessage
            : undefined,
        chatgptMode,
        target: webchatTarget,
        ...expectedConversation,
        signal: getAbortController(conversationKey)?.signal,
        onAnswerSnapshot: (text, snapshot) => {
          applyWebChatAnswerSnapshot(assistantMessage, text, snapshot);
          webChatQueueRefresh();
        },
        onThinkingSnapshot: (text, snapshot) => {
          applyWebChatThinkingSnapshot(assistantMessage, text, snapshot);
          webChatQueueRefresh();
        },
      });

      if (
        getCancelledRequestId(conversationKey) >= thisRequestId ||
        Boolean(getAbortController(conversationKey)?.signal.aborted)
      ) {
        await markCancelled();
        reportWebChatSendOutcome("cancelled");
        return;
      }

      assistantMessage.text =
        sanitizeText(answer.text) || assistantMessage.text || "No response.";
      assistantMessage.reasoningDetails =
        sanitizeText(answer.thinking || "") ||
        assistantMessage.reasoningDetails;
      assistantMessage.reasoningOpen = assistantMessage.reasoningDetails
        ? isReasoningExpandedByDefault()
        : false;
      assistantMessage.webchatRunState =
        answer.runState === "incomplete" || answer.runState === "error"
          ? answer.runState
          : "done";
      assistantMessage.webchatCompletionReason =
        answer.completionReason ||
        (answer.runState === "done" ? "settled" : null);
      // [webchat] Persist the ChatGPT conversation URL so refresh can navigate back
      if (answer.remoteChatUrl)
        assistantMessage.webchatChatUrl = answer.remoteChatUrl;
      if (answer.remoteChatId)
        assistantMessage.webchatChatId = answer.remoteChatId;
      assistantMessage.streaming = false;

      refreshChatSafely();
      await persistAssistantOnce();
      setStatusSafely(
        answer.runState === "incomplete"
          ? "Captured partial response — final answer not verified"
          : "Ready",
        answer.runState === "incomplete" ? "error" : "ready",
      );
      reportWebChatSendOutcome("success");
    } catch (err) {
      const isCancelled =
        getCancelledRequestId(conversationKey) >= thisRequestId ||
        Boolean(getAbortController(conversationKey)?.signal.aborted) ||
        (err as { name?: string }).name === "AbortError";
      if (isCancelled) {
        await markCancelled();
        reportWebChatSendOutcome("cancelled");
        return;
      }
      const errMsg = (err as Error).message || "Error";
      const hasSnapshot = Boolean(
        sanitizeText(assistantMessage.text || "") ||
        sanitizeText(assistantMessage.reasoningDetails || ""),
      );
      if (hasSnapshot) {
        assistantMessage.webchatRunState = "incomplete";
        assistantMessage.webchatCompletionReason = "error";
      } else {
        assistantMessage.text = `Error: ${errMsg}`;
        assistantMessage.webchatRunState = "error";
        assistantMessage.webchatCompletionReason = "error";
      }
      assistantMessage.streaming = false;
      refreshChatSafely();
      await persistAssistantOnce();
      setStatusSafely(errMsg, "error");
      reportWebChatSendOutcome("failed");
    } finally {
      if (
        clearPendingRequestIdAndSync(conversationKey, body, item, thisRequestId)
      ) {
        restoreRequestUIIdle(body, conversationKey, thisRequestId);
      }
    }
    return;
  }

  try {
    const rawLLMHistory = buildLLMHistoryMessages(historyForLLM);
    // Apply auto-summary compression when the history grows long.
    const compressedLLMHistory =
      applyHistoryCompression(conversationKey, rawLLMHistory) ?? rawLLMHistory;
    // Attached past chats go into the model messages only, never into
    // historyForLLM or the summary input. The question being sent is the
    // prompt, so its own chats go last in the history; a native Codex turn
    // puts them into its turn input instead (codexPastChatText).
    const pastChatReadAvailable = shouldUseCodexNativeLightContext({
      isCodexNativeTurn,
    });
    const llmHistory = await addAttachedPastChatsToSimpleChatHistory({
      conversationKey,
      conversationSystem: effectiveConversationSystem,
      includeCodex: isCodexNativeTurn,
      pastChatReadAvailable,
      libraryID: item.libraryID,
      messages: historyForLLM,
      rawHistory: rawLLMHistory,
      history: compressedLLMHistory,
      currentMessage: pastChatHistoryCurrentMessage(
        isCodexNativeTurn,
        userMessage,
      ),
      effectiveRequestConfig,
    });
    const codexPastChatText = isCodexNativeTurn
      ? await renderCodexCurrentTurnPastChatText({
          conversationKey,
          libraryID: item.libraryID,
          message: userMessage,
          pastChatReadAvailable,
          effectiveRequestConfig,
        })
      : null;
    if (await stopInactiveRequest()) return;
    const recentPaperContexts = collectRecentPaperContexts(historyForLLM);

    if (effectiveConversationSystem === "upstream") {
      await preflightRequestModelCapabilities({
        prompt: question,
        model: effectiveRequestConfig.model,
        apiBase: effectiveRequestConfig.apiBase,
        apiKey: effectiveRequestConfig.apiKey,
        authMode: effectiveRequestConfig.authMode,
        providerProtocol: effectiveRequestConfig.providerProtocol,
        profileOverride: effectiveRequestConfig.advanced?.profileOverride,
      });
      if (await stopInactiveRequest()) return;
    }

    const contextPlan = shouldUseCodexNativeLightContext({ isCodexNativeTurn })
      ? buildLightCodexNativeMcpContextPlan({
          paperContexts: paperContextsForMessage,
          fullTextPaperContexts: fullTextPaperContextsForMessage,
          selectedCollectionContexts: selectedCollectionContextsForMessage,
          selectedTagContexts: selectedTagContextsForMessage,
          recentPaperContexts,
          setStatusSafely,
        })
      : await buildContextPlanForRequest({
          item,
          contextSource,
          question,
          images,
          selectedTextSources: selectedTextSourcesForMessage,
          resolvedSelectedTextAnchors,
          paperContexts: paperContextsForMessage,
          fullTextPaperContexts: fullTextPaperContextsForMessage,
          selectedCollectionContexts: selectedCollectionContextsForMessage,
          selectedTagContexts: selectedTagContextsForMessage,
          recentPaperContexts,
          history: llmHistory,
          effectiveRequestConfig,
          pdfPaperContexts: normalizedPdfPaperContexts,
          pdfUploadSystemMessages: opts.pdfUploadSystemMessages,
          signal: getAbortController(conversationKey)?.signal,
          setStatusSafely,
        });
    if (await stopInactiveRequest()) return;
    const combinedContext = contextPlan.combinedContext;
    assistantMessage.quoteCitations = mergeQuoteCitations(
      assistantMessage.quoteCitations,
      contextPlan.quoteCitations,
    );
    userMessage.paperContexts = contextPlan.paperContexts.length
      ? contextPlan.paperContexts
      : undefined;
    userMessage.fullTextPaperContexts = contextPlan.fullTextPaperContexts.length
      ? contextPlan.fullTextPaperContexts
      : undefined;
    userMessage.citationPaperContexts = mergeCitationPaperContexts(
      userMessage.selectedTextPaperContexts,
      contextPlan.citationPaperContexts,
    );
    // The turn's papers are final: read their PDF page text while the model
    // answers, so its quote cards can be checked the moment it ends.
    void prewarmQuoteSourcePageText({
      conversationKey,
      paperContexts: [
        userMessage.selectedTextPaperContexts?.filter(
          (paper): paper is PaperContextRef => Boolean(paper),
        ),
        contextPlan.paperContexts,
        contextPlan.fullTextPaperContexts,
        userMessage.citationPaperContexts,
      ],
    });
    await updateStoredLatestUserMessageByConversation(
      conversationKey,
      toStoredUserRowPatch(userMessage, { conversationGeneration }),
      effectiveStorageSystem,
    );

    if (await stopInactiveRequest()) return;

    const queueRefresh = assistantTurn.queueRefresh;
    assistantTurn.attachCodexTrace(opts.forcedSkillIds);
    assistantTurn.start();

    if (await stopInactiveRequest()) return;

    // Models resolved as image-disabled reject image_url content, so drop all images.
    const allSendImages = supportsImageInputs(effectiveRequestConfig)
      ? [...(images || []), ...(contextPlan.modelImages || [])]
      : [];
    const requestParams = {
      prompt: question,
      context: combinedContext,
      contextPlacement: contextPlan.contextPlacement,
      history: llmHistory,
      signal: getAbortController(conversationKey)?.signal,
      images: allSendImages.length ? allSendImages : undefined,
      attachments: requestFileAttachments,
      model: effectiveRequestConfig.model,
      apiBase: effectiveRequestConfig.apiBase,
      apiKey: effectiveRequestConfig.apiKey,
      authMode: effectiveRequestConfig.authMode,
      providerProtocol: effectiveRequestConfig.providerProtocol,
      reasoning: effectiveRequestConfig.reasoning,
      serviceTier: effectiveRequestConfig.codexServiceTier,
      temperature: effectiveRequestConfig.advanced?.temperature,
      outputTokenLimit: effectiveRequestConfig.advanced?.outputTokenLimit,
      inputTokenCap: effectiveRequestConfig.advanced?.inputTokenCap,
      profileOverride: effectiveRequestConfig.advanced?.profileOverride,
      inputMode: effectiveRequestConfig.advanced?.inputMode,
      contextCache: contextPlan.contextCache,
      requestScope: createProviderRequestScope(conversationKey),
    };
    const { finalPrepared, systemMessages, workflowTestIntercepted } =
      await prepareFinalContextPlanChatRequest({
        requestParams,
        contextPlan,
        combinedContext,
        conversationKey,
      });
    if (await stopInactiveRequest()) return;
    if (workflowTestIntercepted) {
      assistantMessage.text = "Workflow request intercepted before dispatch.";
      assistantMessage.streaming = false;
      refreshChatSafely();
      setStatusSafely("Workflow request captured", "ready");
      return;
    }
    const estimatedContextSnapshot = setContextUsageSnapshot(conversationKey, {
      contextTokens: finalPrepared.inputCap.estimatedAfterTokens,
      contextWindow: finalPrepared.inputCap.limitTokens,
      inputLimitSource: finalPrepared.inputCap.limitSource,
      estimated: true,
      source: "estimated",
    });
    renderContextUsageSnapshot(body, ui.tokenUsageEl, estimatedContextSnapshot);

    const handleReasoning = createStreamReasoningHandler({
      assistantMessage,
      flushResponseStream: assistantTurn.flush,
      queueRefresh,
    });
    const handleUsage = createStreamUsageHandler({
      body,
      tokenUsageEl: ui.tokenUsageEl,
      conversationKey,
      conversationGeneration,
      fallbackContextWindow: finalPrepared.inputCap.limitTokens,
      fallbackInputLimitSource: finalPrepared.inputCap.limitSource,
      usageRecorder,
    });
    const codexScope = isCodexNativeTurn
      ? await enrichCodexNativeConversationScopeWithMineruCache(
          resolveCodexNativeConversationScope({
            item,
            contextSource,
            conversationKey,
            title: shownQuestion,
          }),
        )
      : null;
    // Read at each use, so the request and the skill context see the flow's
    // locals when they are built, as the inline literals did.
    const codexSendRequestSite = (): CodexSendRequestSite => ({
      conversationKey,
      conversationGeneration,
      userMessage,
      item,
      shownQuestion,
      selectedTextContextsForMessage,
      resolvedSelectedTextAnchors,
      selectedTextsForMessage,
      selectedTextSourcesForMessage,
      selectedTextPaperContextsForMessage,
      selectedTextNoteContextsForMessage,
      contextPlan,
      normalizedPdfPaperContexts,
      selectedCollectionContextsForMessage,
      selectedTagContextsForMessage,
      modelAttachments,
      attachments,
      localDocuments,
      allSendImages,
      opts,
      effectiveRequestConfig,
      llmHistory,
    });
    const codexExecutionRequest = isCodexNativeTurn
      ? await initAgentSubsystem().then(async (runtime) => {
          const planRequest = await buildAgentRuntimeRequest(
            codexSendRequestParams(codexSendRequestSite()),
          );
          return runtime.prepareExecutionRequest(planRequest, {
            signal: getAbortController(conversationKey)?.signal,
            permissionOwner: "external_runtime",
          });
        })
      : undefined;
    if (await stopInactiveRequest()) return;
    if (
      !notifyProviderDispatch(
        body,
        ui,
        item,
        ownershipLease,
        opts.onProviderDispatch,
      )
    ) {
      return;
    }
    // The request is going out: from here the provider bills whatever it
    // produces, including on abort, so the turn owes a usage row.
    assistantTurn.dispatched();
    const modelOutcome: ModelTurnOutcome = isCodexNativeTurn
      ? await runCodexNativePanelTurn(
          {
            executionRequest: codexExecutionRequest!,
            scope: codexScope!,
            conversationGeneration,
            model: effectiveRequestConfig.model,
            messages: finalPrepared.messages,
            attachedPastChatText: codexPastChatText || undefined,
            reasoning: effectiveRequestConfig.reasoning,
            serviceTier: effectiveRequestConfig.codexServiceTier,
            signal: getAbortController(conversationKey)?.signal,
            codexPath: getEffectiveCodexAppServerBinaryPath(
              effectiveRequestConfig.apiBase,
            ),
            skillContext: codexSendSkillContext(codexSendRequestSite()),
          },
          {
            body,
            item,
            assistantMessage,
            codexActivityTrace: assistantTurn.codexTrace,
            flushResponseStream: assistantTurn.flush,
            setStatusSafely,
            handleDelta: assistantTurn.push,
            handleReasoning,
            handleUsage,
            conversationKey,
            conversationGeneration,
            skillRoutingReceipt: codexExecutionRequest?.skillRoutingReceipt,
          },
        )
      : await callDirectChatTurnWithRecovery({
          request: {
            ...requestParams,
            systemMessages,
          },
          onDelta: assistantTurn.push,
          onReasoning: handleReasoning,
          onUsage: handleUsage,
        });
    if (assistantTurn.wasCancelled()) {
      assistantTurn.noteUsageOutcome("abort");
      await markCancelled();
      return;
    }

    const emptyOutputText = assistantTurn.beginCompletion(modelOutcome);
    // The send's own text policy: a reused agent placeholder can already hold
    // text, so it is the fallback before the empty-output notice.
    assistantMessage.text =
      sanitizeText(modelOutcome.text) ||
      assistantMessage.text ||
      emptyOutputText;
    await assistantTurn.recordCompletion(modelOutcome, {
      pairedUserMessage: userMessage,
      paperContexts: contextPlan.paperContexts,
      fullTextPaperContexts: contextPlan.fullTextPaperContexts,
      citationPaperContexts: contextPlan.citationPaperContexts,
      conversationKey,
    });
    assistantMessage.runMode = isCodexNativeTurn
      ? "agent"
      : effectiveRuntimeMode;
    assistantMessage.agentRunId = agentRunId || assistantMessage.agentRunId;
    assistantTurn.presentCompletion({
      compactMarker: isCompactCommandText(question),
    });
    const saved = await persistCompletedAssistantOnce();
    if (resolveConversationSystemForItem(item) === "claude_code") {
      const conversationKind = resolveDisplayConversationKind(item);
      const baseItem = resolveConversationBaseItem(item);
      await captureClaudeSessionInfo(
        conversationKey,
        buildClaudeScope({
          libraryID: Number(item.libraryID || baseItem?.libraryID || 0),
          kind: conversationKind === "global" ? "global" : "paper",
          paperItemID:
            conversationKind === "paper"
              ? Number(baseItem?.id || 0) || undefined
              : undefined,
          paperTitle:
            conversationKind === "paper"
              ? String(baseItem?.getField?.("title") || "").trim() || undefined
              : undefined,
        }),
        conversationGeneration,
      ).catch(() => null);
    }

    // Codex app-server owns model-visible history in native mode, so avoid a
    // background summarizer that would spin up a second app-server request.
    if (!isCodexNativeTurn) {
      scheduleLLMSummary(conversationKey, rawLLMHistory, {
        model: effectiveRequestConfig.model,
        apiBase: effectiveRequestConfig.apiBase,
        apiKey: effectiveRequestConfig.apiKey,
        authMode: effectiveRequestConfig.authMode,
        providerProtocol: effectiveRequestConfig.providerProtocol,
        profileOverride: effectiveRequestConfig.advanced?.profileOverride,
      });
    }

    if (saved) setStatusSafely("Ready", "ready");
  } catch (err) {
    const isCancelled = assistantTurn.wasCancelled(err);
    assistantTurn.noteUsageOutcome(isCancelled ? "abort" : "error");
    if (isCancelled) {
      await markCancelled();
      return;
    }

    // Preserve whatever streamed before the connection dropped instead of
    // discarding it. The streamed text includes the last, not-yet-flushed
    // chunk.
    const outcome = assistantTurn.readInterruption(err, {
      codexLabel: "Native conversation failed",
      imageCount,
    });
    const errMsg = outcome.errorMessage;
    const retryHint = outcome.retryHint;
    assistantMessage.text = outcome.text;
    assistantMessage.interrupted = outcome.interrupted;
    assistantMessage.streaming = false;
    assistantTurn.codexTrace?.flushBufferedProgress("error");
    refreshChatSafely();
    await persistAssistantOnce();

    setStatusSafely(`Error: ${`${errMsg}${retryHint}`.slice(0, 40)}`, "error");
  } finally {
    // Same end of life as the retry flow: stop the trace and write the one
    // usage row (unawaited) before the request UI goes idle, so nothing the
    // trace buffered can arrive later.
    assistantTurn.end();
    if (
      clearPendingRequestIdAndSync(conversationKey, body, item, thisRequestId)
    ) {
      restoreRequestUIIdle(body, conversationKey, thisRequestId);
      scheduleQueuedInputDrain(body, {
        conversationSystem:
          resolveConversationSystemForItem(item) || "upstream",
        conversationKey,
      });
    }
  }
}

/**
 * A turn started elsewhere ended this panel's edit. The edited text becomes
 * the conversation's draft, like anything typed in its composer (every panel
 * showing the conversation shares that draft), and the panel repaints without
 * the edit widget. This waits a turn: the panel that started the turn clears
 * the draft (its sent text) right after its request starts, and the request
 * start already synced every panel's composer to that draft.
 */
function keepSupersededInlineEditText(
  body: Element,
  item: Zotero.Item,
  inputBoxEl: HTMLTextAreaElement | null,
  conversationKey: number | undefined,
): void {
  const win = body.ownerDocument?.defaultView;
  if (!win) return;
  const text = inputBoxEl?.value || "";
  win.setTimeout(() => {
    if (!body.isConnected || getInlineEditTarget(body)) return;
    if (
      text.trim() &&
      conversationKey &&
      conversationKey > 0 &&
      getConversationKey(item) === conversationKey
    ) {
      const nextDraft = mergeSupersededEditIntoDraft(
        draftInputCache.get(conversationKey) || "",
        text,
      );
      draftInputCache.set(conversationKey, nextDraft);
      if (inputBoxEl && inputBoxEl.value !== nextDraft) {
        inputBoxEl.value = nextDraft;
        resizeTextareaToContent(inputBoxEl);
      }
    }
    refreshConversationPanels(body, item);
  }, 0);
}

/** Build the inline edit textarea + action bar that replaces a user bubble. */
function buildInlineEditWidget(
  doc: Document,
  body: Element,
  item: Zotero.Item,
  _userMsg: Message,
  _assistantMsg: Message,
  _conversationKey: number,
): HTMLDivElement {
  const widgetRoot = doc.createElement("div") as HTMLDivElement;
  widgetRoot.className = "llm-inline-edit-wrapper";

  // On first entry, grab this panel's real input section and inputBox.
  // Subsequent refreshes (e.g. streaming) reuse the saved reference so the
  // already-detached element can be re-attached into the new widget root.
  // The edit and its borrowed section belong to this panel body only.
  const borrowedSection = getInlineEditBorrowedInputSection(body);
  const isFirstEntry = !borrowedSection.el;
  let inputSectionEl = borrowedSection.el;
  if (isFirstEntry) {
    inputSectionEl = body.querySelector(
      ".llm-input-section",
    ) as HTMLElement | null;
    if (inputSectionEl) {
      setInlineEditBorrowedInputSection(
        body,
        inputSectionEl,
        inputSectionEl.parentElement,
        inputSectionEl.nextSibling,
      );
    }
  }

  // The real input <textarea>
  const inputBoxEl =
    (body.querySelector("#llm-input") as HTMLTextAreaElement | null) ??
    (inputSectionEl?.querySelector("#llm-input") as HTMLTextAreaElement | null);

  // On first entry: save draft and pre-fill with the user message
  if (isFirstEntry) {
    setInlineEditSavedDraft(body, inputBoxEl?.value ?? "");
    const editTarget = getInlineEditTarget(body);
    if (inputBoxEl && editTarget) {
      inputBoxEl.value = editTarget.currentText;
    }
  }

  // Keep the edit target's currentText in sync with what the user types
  // (so text is preserved if chatBox rebuilds while still in edit mode).
  // Use a one-time marker to avoid stacking duplicate listeners.
  if (inputBoxEl && !inputBoxEl.dataset.inlineEditListening) {
    inputBoxEl.dataset.inlineEditListening = "1";
    inputBoxEl.addEventListener("input", () => {
      const editTarget = getInlineEditTarget(body);
      if (editTarget) editTarget.currentText = inputBoxEl.value;
    });
  }

  // Register cleanup (idempotent — only set once per edit session).
  if (!getInlineEditCleanup(body)) {
    setInlineEditCleanup(body, () => {
      const editConversationKey = getInlineEditTarget(body)?.conversationKey;
      const superseded = isInlineEditSuperseded(body);
      // Restore input section to its original position in the panel.
      const { el, parent, nextSib } = getInlineEditBorrowedInputSection(body);
      if (el && parent) {
        parent.insertBefore(el, nextSib);
      }
      // Restore the draft text (the edited text when a turn started
      // elsewhere ended the edit).
      if (inputBoxEl) {
        inputBoxEl.value = getInlineEditSavedDraft(body);
        resizeTextareaToContent(inputBoxEl);
        delete inputBoxEl.dataset.inlineEditListening;
        delete inputBoxEl.dataset.inlineEditFocused;
      }
      setInlineEditBorrowedInputSection(body, null, null, null);
      setInlineEditSavedDraft(body, "");
      // The chips' questions belong to the turn that was edited; they must not
      // ride along with the next message.
      let composerChanged = stripSelectedTextQuestionsForItem(
        editConversationKey ?? getConversationKey(item),
      );
      // Past chats are one-shot like the questions: the edit restored them
      // into the composer, and they must not attach to the next message.
      if (composeContextStore.attachedConversations.has(item.id)) {
        composeContextStore.attachedConversations.delete(item.id);
        composerChanged = true;
      }
      if (composerChanged) {
        activeContextPanelStateSync.get(body)?.();
      }
      if (superseded) {
        keepSupersededInlineEditText(
          body,
          item,
          inputBoxEl,
          editConversationKey,
        );
      }
    });
  }

  const doCancel = () => {
    endInlineEdit(body);
    const win = body.ownerDocument?.defaultView;
    if (win) win.setTimeout(() => refreshConversationPanels(body, item), 0);
  };

  // Header: "Editing" label + Cancel button
  const header = doc.createElement("div") as HTMLDivElement;
  header.className = "llm-inline-edit-header";
  const headerLabel = doc.createElement("span") as HTMLSpanElement;
  headerLabel.className = "llm-inline-edit-header-label";
  headerLabel.textContent = "Editing";
  const cancelBtn = doc.createElementNS(HTML_NS, "button") as HTMLButtonElement;
  cancelBtn.type = "button";
  cancelBtn.className = "llm-inline-edit-header-cancel";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("mousedown", (e: Event) => {
    (e as MouseEvent).preventDefault();
    (e as MouseEvent).stopPropagation();
    doCancel();
  });
  cancelBtn.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  });
  header.append(headerLabel, cancelBtn);
  widgetRoot.appendChild(header);

  // Move the real input section into the widget
  if (inputSectionEl) widgetRoot.appendChild(inputSectionEl);

  // Measure after the widget has been attached so scrollHeight reflects the
  // inline editor's actual width and rendered wrapping.
  const win = body.ownerDocument?.defaultView;
  if (win && inputBoxEl) {
    const shouldFocus = isFirstEntry && !inputBoxEl.dataset.inlineEditFocused;
    if (shouldFocus) inputBoxEl.dataset.inlineEditFocused = "1";
    win.setTimeout(() => {
      resizeTextareaToContent(inputBoxEl);
      if (shouldFocus) {
        inputBoxEl.focus({ preventScroll: true });
        inputBoxEl.setSelectionRange(
          inputBoxEl.value.length,
          inputBoxEl.value.length,
        );
      }
    }, 0);
  }

  return widgetRoot;
}

export function renderCompactMarkerInto(
  bubble: HTMLElement,
  text: string,
  doc: Document,
  pending: boolean,
  /** A quieter line under the divider (an /autocompact answer's hint). */
  hint = "",
): void {
  bubble.textContent = "";
  bubble.classList.add("llm-compact-marker");
  bubble.classList.toggle("llm-compact-marker-pending", pending);

  const leftRule = doc.createElement("span") as HTMLSpanElement;
  leftRule.className = "llm-compact-marker-rule";
  const icon = doc.createElement("span") as HTMLSpanElement;
  icon.className = "llm-compact-marker-icon";
  icon.setAttribute("aria-hidden", "true");
  const label = doc.createElement("span") as HTMLSpanElement;
  label.className = "llm-compact-marker-label";
  label.textContent =
    text || (pending ? "Compacting context..." : "Context compacted");
  const rightRule = doc.createElement("span") as HTMLSpanElement;
  rightRule.className = "llm-compact-marker-rule";

  bubble.append(leftRule, icon, label, rightRule);
  if (hint) {
    const hintEl = doc.createElement("span") as HTMLSpanElement;
    hintEl.className = "llm-compact-marker-hint";
    hintEl.textContent = hint;
    bubble.append(hintEl);
  }
}

export function renderForkSourceMarkerInto(
  bubble: HTMLElement,
  body: Element,
  doc: Document,
  link: ConversationForkLink,
): void {
  bubble.textContent = "";
  bubble.classList.add("llm-fork-source-marker");

  const leftRule = doc.createElement("span") as HTMLSpanElement;
  leftRule.className = "llm-fork-source-marker-rule";
  const button = doc.createElementNS(HTML_NS, "button") as HTMLButtonElement;
  button.type = "button";
  button.className = "llm-fork-source-marker-button";
  button.title = t("Open original conversation");
  const icon = doc.createElement("span") as HTMLSpanElement;
  icon.className = "llm-fork-source-marker-icon";
  icon.setAttribute("aria-hidden", "true");
  const label = doc.createElement("span") as HTMLSpanElement;
  label.className = "llm-fork-source-marker-label";
  label.textContent = t("Forked from conversation");
  const rightRule = doc.createElement("span") as HTMLSpanElement;
  rightRule.className = "llm-fork-source-marker-rule";

  button.append(icon, label);
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const runner = getForkSourceNavigationRunner(body);
    if (!runner) return;
    button.disabled = true;
    try {
      await runner(link);
    } finally {
      button.disabled = false;
    }
  });

  bubble.append(leftRule, button, rightRule);
}

type MountedAssistantView = {
  wrapper: HTMLElement;
  bubble: HTMLElement;
  trace: HTMLElement | null;
  reasoningSummary?: string;
  reasoningDetails?: string;
  runMode?: Message["runMode"];
  modelName?: string;
  modelProviderLabel?: string;
  actionSummaryHost: HTMLElement;
  user: Message | null;
  runId?: string;
  text: string;
  quoteCitations?: Message["quoteCitations"];
  quoteOverride?: Message["quoteDisplayOverride"];
  /** The web markers the answer was drawn with (see webSourceAnchorsKey). */
  webSourceAnchorsKey: string;
  /** The figures the answer was drawn with (see answerFigureIndexKey). */
  answerFiguresKey: string;
  answer?: HTMLElement;
  streaming?: boolean;
  documentId?: string;
  reasoning?: MountedReasoningPanel;
};
const mountedAssistantViews = new WeakMap<
  HTMLElement,
  Map<Message, MountedAssistantView>
>();

type ReasoningPart = "summary" | "details";
type MountedReasoningPanel = {
  panel: HTMLDetailsElement;
  bodyWrap: HTMLElement;
  text: Partial<Record<ReasoningPart, HTMLElement>>;
};

function disposeMountedAssistantView(view: MountedAssistantView): void {
  if (view.trace) disposeAgentTrace(view.trace);
  if (view.answer) disposeStreamingMarkdown(view.answer);
  for (const text of Object.values(view.reasoning?.text || {})) {
    if (text) disposeStreamingMarkdown(text);
  }
}

function createReasoningPanel(
  doc: Document,
  msg: Message,
  mutateWithScrollGuard: (fn: () => void) => void,
): MountedReasoningPanel {
  const details = doc.createElement("details") as HTMLDetailsElement;
  details.className = "llm-agent-reasoning";
  details.open = Boolean(msg.reasoningOpen);

  const summary = doc.createElement("summary") as HTMLElement;
  summary.className = "llm-agent-reasoning-summary";
  summary.textContent = "Thinking";
  const toggleReasoning = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    mutateWithScrollGuard(() => {
      const next = !msg.reasoningOpen;
      msg.reasoningOpen = next;
      details.open = next;
      setLastReasoningExpanded(next);
    });
  };
  summary.addEventListener("mousedown", toggleReasoning);
  summary.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  });
  summary.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      toggleReasoning(e);
    }
  });
  details.appendChild(summary);

  const bodyWrap = doc.createElement("div") as HTMLDivElement;
  bodyWrap.className = "llm-agent-reasoning-body";
  details.appendChild(bodyWrap);
  return { panel: details, bodyWrap, text: {} };
}

/**
 * Streaming chunks reparse only the unfinished Markdown tail, matching the
 * answer text, instead of rebuilding the whole message per thinking chunk.
 */
function renderReasoningPart(
  reasoning: MountedReasoningPanel,
  part: ReasoningPart,
  msg: Message,
  doc: Document,
  onStreamingResize?: () => void,
): void {
  let text = reasoning.text[part];
  if (!text) {
    const block = doc.createElement("div") as HTMLDivElement;
    block.className = "llm-agent-reasoning-block";
    const label = doc.createElement("div") as HTMLDivElement;
    label.className = "llm-agent-reasoning-label";
    label.textContent = part === "summary" ? "Summary" : "Details";
    text = doc.createElement("div") as HTMLDivElement;
    text.className = "llm-agent-reasoning-text";
    block.append(label, text);
    // The summary block always precedes the details block.
    const detailsBlock =
      part === "summary" ? reasoning.text.details?.parentElement : null;
    reasoning.bodyWrap.insertBefore(block, detailsBlock || null);
    reasoning.text[part] = text;
  }
  const markdown = buildAssistantDisplayMarkdownForRender({
    text:
      (part === "summary" ? msg.reasoningSummary : msg.reasoningDetails) || "",
    quoteCitations: msg.quoteCitations,
  });
  if (onStreamingResize) {
    renderStreamingMarkdownInto(text, markdown, doc, onStreamingResize);
    return;
  }
  try {
    renderRenderedMarkdownInto(text, markdown, doc);
  } catch (err) {
    appLogger.warn("LLM reasoning render error:", err);
    text.textContent = markdown;
  }
}

function updateMountedReasoningPanel(
  view: MountedAssistantView,
  message: Message,
  item: Zotero.Item,
  box: HTMLDivElement,
): void {
  const doc = box.ownerDocument;
  const conversationKey = getConversationKey(item);
  const parts: [ReasoningPart, string | undefined, string | undefined][] = [
    ["summary", message.reasoningSummary, view.reasoningSummary],
    ["details", message.reasoningDetails, view.reasoningDetails],
  ];
  for (const [part, next, previous] of parts) {
    if (next === previous || !next?.trim()) continue;
    if (!view.reasoning) {
      view.reasoning = createReasoningPanel(doc, message, (fn) =>
        withScrollGuard(box, conversationKey, fn),
      );
      const header = Array.from(view.bubble.children).find((child) =>
        child.classList.contains("llm-model-header"),
      );
      view.bubble.insertBefore(
        view.reasoning.panel,
        header ? header.nextSibling : view.bubble.firstChild,
      );
    }
    renderReasoningPart(view.reasoning, part, message, doc, () =>
      scheduleChatScrollReconciliation(conversationKey, box),
    );
  }
  view.reasoningSummary = message.reasoningSummary;
  view.reasoningDetails = message.reasoningDetails;
}

/**
 * What the answer's web markers depend on. An old chat's answers are drawn
 * before their run traces load, so the markers arrive later with the same
 * answer text: this tells an in-place refresh to redraw the answer then.
 */
function webSourceAnchorsKey(anchors: readonly WebSourceAnchor[]): string {
  return anchors
    .map(
      (anchor) =>
        `${anchor.offset}:${anchor.placement || ""}:${anchor.sources
          .map((source) => source.url)
          .join(",")}`,
    )
    .join("|");
}

/** Text/activity refreshes never rebuild the conversation or restore its scroll snapshot. */
function updateMountedAssistantViews(
  body: Element,
  item: Zotero.Item,
  box: HTMLDivElement,
  messages: ReadonlySet<Message>,
): boolean {
  const views = mountedAssistantViews.get(box);
  if (!views || !messages.size) return false;
  for (const message of messages) {
    const view = views.get(message);
    if (
      !view ||
      view.wrapper.parentElement !== box ||
      Boolean(message.streaming) !== Boolean(view.streaming) ||
      message.compactMarker ||
      (message.documentId || message.planDocumentId) !== view.documentId ||
      message.agentRunId !== view.runId ||
      message.generatedImages?.length ||
      // Ordinary Chat updates its answer and growing thinking text in place.
      // Model changes, or thinking text being cleared, use the full renderer.
      (!view.trace &&
        ((view.reasoningSummary?.trim() && !message.reasoningSummary?.trim()) ||
          (view.reasoningDetails?.trim() &&
            !message.reasoningDetails?.trim()) ||
          message.runMode !== view.runMode ||
          message.modelName !== view.modelName ||
          message.modelProviderLabel !== view.modelProviderLabel))
    )
      return false;
  }
  const answerFigures = getConversationAnswerFigures(
    chatHistory.get(getConversationKey(item)) || [],
  );
  for (const message of messages) {
    const view = views.get(message)!;
    // As the full render: the live events stand in until the run is cached.
    const cachedEvents = getCachedAgentRunEvents(message.agentRunId);
    const events = cachedEvents.length
      ? cachedEvents
      : message.pendingAgentTraceEvents || [];
    const webSourceAnchors = getMessageWebSourceAnchors(message, events);
    const anchorsKey = webSourceAnchorsKey(webSourceAnchors);
    const messageFigures = answerFiguresForMessage(message, answerFigures);
    const figuresKey = answerFiguresKeyForText(message.text, messageFigures);
    let interleaved = false;
    if (view.trace) {
      const trace = renderAgentTrace({
        doc: box.ownerDocument,
        panelItem: item,
        message,
        userMessage: view.user,
        events,
        previous: view.trace,
        readOnly: isChatPanelReadOnly(body),
        actionSummaryHost: view.actionSummaryHost,
        answerFigures: messageFigures,
        onInterleavedText: () => {
          interleaved = true;
        },
      });
      if (trace && trace !== view.trace) {
        view.trace.replaceWith(trace);
        view.trace = trace;
      }
    } else {
      updateMountedReasoningPanel(view, message, item, box);
    }
    if (
      message.text !== view.text ||
      message.quoteCitations !== view.quoteCitations ||
      message.quoteDisplayOverride !== view.quoteOverride ||
      anchorsKey !== view.webSourceAnchorsKey ||
      figuresKey !== view.answerFiguresKey
    ) {
      const expandedQuoteCards = collectExpandedQuoteCardKeys(view.answer);
      if (!view.answer) {
        view.answer = box.ownerDocument.createElement("div");
        view.answer.className = `llm-assistant-answer ${CONTENT_FLAT_SCOPE_CLASS}`;
        view.bubble.insertBefore(
          view.answer,
          view.actionSummaryHost.parentElement === view.bubble
            ? view.actionSummaryHost
            : null,
        );
      }
      // Task progress's "Show in answer" finds the run's answer by it.
      const answerRunId = message.agentRunId?.trim();
      if (answerRunId) view.answer.dataset.agentRunId = answerRunId;
      renderAssistantRichText({
        body,
        panelItem: item,
        bubble: view.answer as HTMLDivElement,
        assistantMessage: message,
        pairedUserMessage: view.user,
        webSourceAnchors,
        answerFigures: messageFigures,
        incremental: true,
        onContentRendered: () =>
          scheduleChatScrollReconciliation(getConversationKey(item), box),
      });
      restoreExpandedQuoteCards(view.answer, expandedQuoteCards);
      view.text = message.text;
      view.quoteCitations = message.quoteCitations;
      view.quoteOverride = message.quoteDisplayOverride;
      view.webSourceAnchorsKey = anchorsKey;
      view.answerFiguresKey = figuresKey;
      updateStreamingTurnNavigator(body, message);
      if (message.text) {
        view.bubble.classList.toggle("streaming", Boolean(message.streaming));
        view.bubble.querySelector(".llm-typing")?.remove();
      }
    }
    if (view.answer) view.answer.hidden = interleaved;
  }
  scheduleChatScrollReconciliation(getConversationKey(item), box);
  return true;
}

export type RefreshChatOptions = {
  rerenderAssistantMessages?: ReadonlySet<Message>;
  /**
   * Only the conversation's messages changed since the panel last drew it:
   * a turn was added, replaced, removed or updated, and nothing else the
   * drawing reads. The render keeps the drawn messages it would draw the
   * same way and draws the rest (see keepUnchangedDrawnMessages).
   */
  messagesOnly?: boolean;
};

/**
 * What each drawn message wrapper was drawn from: the message, a snapshot of
 * its data, and the rest of what its drawing read (see messageRenderContext
 * in renderChatForPanel).
 */
const drawnMessageRecords = new WeakMap<
  HTMLElement,
  { message: Message; content: DrawnInputSnapshot; context: string }
>();

/**
 * Keeps the leading drawn messages whose drawing would not change, removes
 * everything after them, and returns where the kept run starts and its
 * wrappers (none: the caller draws the whole chat). The drawn messages of a
 * long chat start where the reader has scrolled to; older ones are not drawn
 * yet. A message's drawing can read the messages before it, so only an
 * unbroken run from the first drawn message is kept.
 */
function keepUnchangedDrawnMessages(
  chatBox: HTMLDivElement,
  history: readonly Message[],
  contextOf: (index: number, message: Message) => string,
): { first: number; wrappers: HTMLElement[] } {
  const wrappers = (Array.from(chatBox.children) as HTMLElement[]).filter(
    (child) => child.dataset.messageIndex !== undefined,
  );
  const first = Number(wrappers[0]?.dataset.messageIndex);
  if (!Number.isInteger(first) || first < 0) return { first: 0, wrappers: [] };
  let kept = 0;
  while (kept < wrappers.length && first + kept < history.length) {
    const wrapper = wrappers[kept];
    const index = first + kept;
    const record = drawnMessageRecords.get(wrapper);
    if (
      !record ||
      wrapper.dataset.messageIndex !== `${index}` ||
      record.message !== history[index] ||
      record.context !== contextOf(index, history[index]) ||
      !matchesDrawnInput(record.content, history[index])
    ) {
      break;
    }
    kept += 1;
  }
  if (!kept) return { first: 0, wrappers: [] };
  // A kept message's fork marker stays with it.
  let node: ChildNode | null = wrappers[kept - 1].nextSibling;
  while (
    (node as HTMLElement | null)?.classList?.contains(
      "llm-fork-source-marker-wrapper",
    )
  ) {
    node = node!.nextSibling;
  }
  const keptMessages = new Set<Message>(history.slice(first, first + kept));
  const mounted = mountedAssistantViews.get(chatBox);
  for (const [message, view] of mounted || []) {
    if (keptMessages.has(message)) continue;
    disposeMountedAssistantView(view);
    mounted!.delete(message);
  }
  while (node) {
    const next: ChildNode | null = node.nextSibling;
    node.remove();
    node = next;
  }
  return { first, wrappers: wrappers.slice(0, kept) };
}

export function refreshChat(
  body: Element,
  item?: Zotero.Item | null,
  options: RefreshChatOptions = {},
) {
  renderChatForPanel(body, item, options);
  if (isLiveDocument(body.ownerDocument)) {
    mountDeletedElsewhereNote(body, syncedChatShown(body, item));
  }
  const afterRender = getChatPanelExtensions(body)?.afterRender;
  if (!afterRender || !isLiveDocument(body.ownerDocument)) return;
  const chatBox = body.querySelector("#llm-chat-box") as HTMLDivElement | null;
  if (!chatBox) return;
  try {
    afterRender(chatBox);
  } catch (err) {
    appLogger.warn("LLM: chat panel afterRender failed", err);
  }
}

/**
 * The stored chat a panel shows, for the "deleted on another computer"
 * note: none for a read-only or side chat, a WebChat, or no chat.
 */
function syncedChatShown(
  body: Element,
  item: Zotero.Item | null | undefined,
): { system: ConversationSystem; conversationKey: number } | null {
  if (!item) return null;
  const extensions = getChatPanelExtensions(body);
  if (extensions?.readOnly || extensions?.sideChat) return null;
  const conversationKey = getConversationKey(item);
  if (isEphemeralConversationKey(conversationKey)) return null;
  if (webChatIsolatedConversationKeys.has(conversationKey)) return null;
  const system = resolveConversationStorageSystemForItem({ item });
  return system ? { system, conversationKey } : null;
}

function renderChatForPanel(
  body: Element,
  item?: Zotero.Item | null,
  options: RefreshChatOptions = {},
) {
  // A closed window's body draws nothing (writing into it crashes Zotero).
  if (!isLiveDocument(body.ownerDocument)) return;
  if (item && !isPanelConversationCurrent(body, item)) return;
  const chatBox = body.querySelector("#llm-chat-box") as HTMLDivElement | null;
  if (!chatBox) return;
  if (item) initializeChatScrollViewport(getConversationKey(item), chatBox);
  const pendingRender = getPendingChatRender(chatBox);
  if (
    item &&
    options.rerenderAssistantMessages?.size &&
    pendingRender?.conversationKey === getConversationKey(item)
  ) {
    // A message still waiting to be drawn is drawn from its current state
    // when its turn comes; only the drawn ones need the targeted update.
    const drawnRerenders = new Set(
      Array.from(options.rerenderAssistantMessages).filter(
        (message) => !pendingRender.isPending(message),
      ),
    );
    if (!drawnRerenders.size) return;
    options = { ...options, rerenderAssistantMessages: drawnRerenders };
  }
  if (item && options.rerenderAssistantMessages) {
    const rerenderConversationKey = getConversationKey(item);
    let updatedInPlace = false;
    // The reader's view is anchored across the in-place update: a message
    // changing height above the viewport must not move what they are reading.
    withScrollGuard(chatBox, rerenderConversationKey, () => {
      updatedInPlace = updateMountedAssistantViews(
        body,
        item,
        chatBox,
        options.rerenderAssistantMessages!,
      );
    });
    if (updatedInPlace) return;
  }
  const doc = body.ownerDocument!;
  const panelExtensions = getChatPanelExtensions(body);
  // A read-only body shows a conversation without any control that writes
  // to it or starts an edit; display toggles, copy, note, and expand stay.
  const readOnly = panelExtensions?.readOnly === true;
  // A side chat's turns are in memory only: no inline edit, retry, or fork.
  const sideChat = panelExtensions?.sideChat === true;
  const turnRewriteDisabled = readOnly || sideChat;
  const extraAssistantActions = panelExtensions?.extraAssistantActions || [];
  setPromptMenuTarget(body, null);
  const paperContextDisplayCache: PaperContextDisplayCache = new Map();
  const resolvePaperContextForCardDisplay = (
    paperContext: PaperContextRef,
  ): PaperContextRef =>
    resolvePaperContextDisplayRef(paperContext, paperContextDisplayCache);

  wireStartPageTipActions(chatBox, body);
  if (!item) {
    cancelPendingChatRender(chatBox);
    setChatBoxConversation(chatBox, null);
    chatBox.innerHTML = getPaperChatStartPageHtml();
    mountSyncJoinNotice(chatBox);
    const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
    if (panelRoot) panelRoot.dataset.startPageActive = "true";
    writeChatScrollTop(chatBox, 0);
    const tokenUsageEl = body.querySelector(
      "#llm-token-usage",
    ) as HTMLElement | null;
    if (tokenUsageEl) tokenUsageEl.style.display = "none";
    syncConversationTurnNavigator(body, [], { conversationKey: null });
    return;
  }

  const conversationKey = getConversationKey(item);
  // Sync token counter for this conversation
  const tokenUsageEl = body.querySelector(
    "#llm-token-usage",
  ) as HTMLElement | null;
  const panelRoot = body.querySelector("#llm-main") as HTMLDivElement | null;
  const isGlobalConversation =
    isGlobalPortalItem(item) ||
    panelRoot?.dataset.conversationKind === "global";
  const mutateChatWithScrollGuard = (fn: () => void) => {
    withScrollGuard(chatBox, conversationKey, fn);
  };
  const baselineSnapshot = captureChatScrollForRender(
    conversationKey,
    chatBox,
    body,
  );
  const rawHistory = chatHistory.get(conversationKey) || [];
  // Turns queued for deletion stay in memory and DB until the undo window
  // closes; they are only hidden from the render.
  const history = filterMessagesInPendingTurns(conversationKey, rawHistory);
  preloadWebSourceAnchors(body, item, history);
  const answerFigures = getConversationAnswerFigures(rawHistory);
  const requestedRerenders = options.rerenderAssistantMessages;
  const renderedWrappers = requestedRerenders?.size
    ? (Array.from(chatBox.children) as HTMLElement[])
    : [];
  const { useTargetedRerender, targetedMessageWrappers } =
    resolveTargetedAssistantRerenders(
      history,
      requestedRerenders,
      renderedWrappers,
    );
  const forkLink = conversationForkLinks.get(conversationKey) || null;
  if (tokenUsageEl && !useTargetedRerender) {
    const snapshot = contextUsageSnapshots.get(conversationKey);
    const recomputedSnapshot = estimateHistoryContextUsageSnapshot(
      item,
      history,
      resolveSelectionSurfaceForBody(body),
      conversationKey,
    );
    const configuredLimitIsUserAuthoritative =
      recomputedSnapshot?.inputLimitSource === "advanced" ||
      recomputedSnapshot?.inputLimitSource === "user";
    const providerWindowRemainsEligible = shouldPreserveContextUsageWindow(
      snapshot,
      resolveConversationSystemForItem(item) === "codex",
      configuredLimitIsUserAuthoritative,
    );
    const reconciledSnapshot =
      snapshot && recomputedSnapshot && !providerWindowRemainsEligible
        ? setContextUsageSnapshot(conversationKey, {
            ...snapshot,
            contextWindow: recomputedSnapshot.contextWindow,
            inputLimitSource: recomputedSnapshot.inputLimitSource,
            contextWindowIsAuthoritative: false,
            estimated: true,
            source: "estimated",
          })
        : snapshot;
    renderContextUsageSnapshot(
      body,
      tokenUsageEl,
      reconciledSnapshot || recomputedSnapshot,
    );
  } else if (tokenUsageEl) {
    // Targeted streaming refreshes reach every panel showing the conversation,
    // but mid-stream usage events render only into the initiating panel's
    // counter. Sync the others from the live snapshot when one exists — never
    // the O(history) estimate, which would defeat the targeted render.
    const snapshot = contextUsageSnapshots.get(conversationKey);
    if (snapshot && snapshot.source !== "persisted") {
      renderContextUsageSnapshot(body, tokenUsageEl, snapshot);
    }
  }

  // This panel's own open message edit. A turn started in the conversation
  // from elsewhere (another panel's send, a writer with no panel) ends it as
  // the turn starts (see tryBeginRequest), keeping the edited text in this
  // panel's composer; a newer prompt that shows up here without that (a turn
  // added with no request) ends it the same way. Once its prompt can no
  // longer be shown here (deleted, or the panel shows another conversation)
  // the edit ends too. Either way it ends before the chat box is rebuilt, so
  // the composer it borrowed goes back to its place instead of being dropped.
  const supersededEditTarget = getInlineEditTarget(body);
  if (
    supersededEditTarget?.conversationKey === conversationKey &&
    !useTargetedRerender &&
    hasNewerUserTurnThanInlineEdit(supersededEditTarget, history)
  ) {
    endInlineEditSuperseded(body);
  }
  const panelEditTarget = getInlineEditTarget(body);
  const panelEditIndex =
    panelEditTarget?.conversationKey === conversationKey
      ? history.findIndex(
          (message, index) =>
            message.role === "user" &&
            message.timestamp === panelEditTarget.userTimestamp &&
            canEditUserPromptTurn({
              isUser: true,
              hasItem: Boolean(item),
              conversationIsIdle: true,
              assistantPair: history[index + 1],
              providerProtocol: resolveEffectiveRequestConfig({
                item,
                surface: resolveSelectionSurfaceForBody(body),
              }).providerProtocol,
            }),
        )
      : -1;
  if (panelEditTarget && panelEditIndex < 0 && !useTargetedRerender) {
    endInlineEdit(body);
  }

  if (!useTargetedRerender) {
    // A full rebuild replaces whatever an earlier render still had to draw,
    // and from here the box shows this conversation.
    cancelPendingChatRender(chatBox);
    setChatBoxConversation(chatBox, conversationKey);
  }
  if (history.length === 0) {
    // [webchat] Show webchat-specific welcome instead of generic instructions
    const effectiveRequestConfig = resolveEffectiveRequestConfig({
      item,
      surface: resolveSelectionSurfaceForBody(body),
    });
    if (effectiveRequestConfig.providerProtocol === "web_sync") {
      const targetEntry = getWebChatTargetByModelName(
        effectiveRequestConfig.model || "",
      );
      chatBox.innerHTML = getWebChatWelcomeHtml(
        targetEntry?.label,
        targetEntry?.modelName,
      );
      if (panelRoot) panelRoot.dataset.startPageActive = "true";
    } else {
      if (isGlobalConversation) {
        // Library chat has one start page on every surface; the paper page
        // tells the user their paper is pre-loaded, which is false here.
        chatBox.innerHTML = getStandaloneLibraryChatStartPageHtml();
        if (panelRoot) panelRoot.dataset.startPageActive = "true";
      } else {
        chatBox.innerHTML = getPaperChatStartPageHtml();
        if (panelRoot) panelRoot.dataset.startPageActive = "true";
      }
      mountSyncJoinNotice(chatBox);
    }
    syncConversationTurnNavigator(body, [], { conversationKey });
    return;
  }

  // Animate transition from start page to chat mode
  const wasStartPage = panelRoot?.dataset.startPageActive === "true";
  if (wasStartPage && panelRoot) {
    panelRoot.classList.add("llm-start-page-transitioning");
    delete panelRoot.dataset.startPageActive;
    const win = body.ownerDocument?.defaultView;
    if (win) {
      win.setTimeout(() => {
        panelRoot.classList.remove("llm-start-page-transitioning");
      }, 450);
    }
  }
  const latestRetryPair = findLatestRetryPair(history);
  const latestAssistantIndex = latestRetryPair
    ? latestRetryPair.userIndex + 1
    : -1;
  // [webchat] Resolve provider protocol once for editability checks
  const renderProviderProtocol = resolveEffectiveRequestConfig({
    item,
    surface: resolveSelectionSurfaceForBody(body),
  }).providerProtocol;
  // Older messages of a long conversation can be drawn on later frames; they
  // read the conversation's busy state when they are drawn.
  let conversationIsIdle = !history.some((m) => m.streaming);
  const canEditPromptAt = (index: number) =>
    !turnRewriteDisabled &&
    canEditUserPromptTurn({
      isUser: history[index]?.role === "user",
      hasItem: Boolean(item),
      conversationIsIdle,
      assistantPair: history[index + 1],
      providerProtocol: renderProviderProtocol,
    });
  // A prompt's edit button shows only while the conversation is idle; the
  // prompts a render keeps get the button's current state here.
  const syncKeptPromptEditButtons = (wrappers: readonly HTMLElement[]) => {
    for (const wrapper of wrappers) {
      if (wrapper.dataset.messageRole !== "user") continue;
      const editable = canEditPromptAt(Number(wrapper.dataset.messageIndex));
      const editButton = wrapper.querySelector(
        ".llm-message-action-edit",
      ) as HTMLElement | null;
      if (editButton) editButton.hidden = !editable;
    }
  };
  // Completion unlocks every paired prompt, including wrappers retained from
  // the busy render.
  if (useTargetedRerender) syncKeptPromptEditButtons(renderedWrappers);
  /**
   * Everything a message's drawing reads besides the message itself and the
   * messages before it (keepUnchangedDrawnMessages keeps only an unbroken
   * leading run): the turn after it and this render's panel state. The
   * conversation's busy state is left out for prompts, whose edit button
   * syncKeptPromptEditButtons updates in place.
   */
  const messageRenderContext = (index: number, msg: Message): string => {
    const next = history[index + 1];
    let nextUserTimestamp: number | null = null;
    if (msg.role === "assistant") {
      for (let cursor = index + 1; cursor < history.length; cursor += 1) {
        if (history[cursor].role !== "user") continue;
        nextUserTimestamp = Number(history[cursor].timestamp) || 0;
        break;
      }
    }
    const previous = history[index - 1];
    const runId = msg.agentRunId?.trim();
    return JSON.stringify([
      conversationKey,
      item?.id ?? 0,
      index,
      previous ? [previous.role, previous.timestamp] : null,
      next ? [next.role, next.timestamp, Boolean(next.streaming)] : null,
      nextUserTimestamp,
      index === latestAssistantIndex,
      // Only the latest answer's Continue button reads the busy state.
      index === latestAssistantIndex ? conversationIsIdle : null,
      forkLink?.targetAnchorAssistantTimestamp ?? null,
      renderProviderProtocol,
      readOnly,
      sideChat,
      extraAssistantActions.length,
      runId
        ? [agentRunTraceCache.has(runId), getCachedAgentRunEvents(runId).length]
        : null,
      answerFiguresKeyForText(
        msg.text,
        answerFiguresForMessage(msg, answerFigures),
      ),
    ]);
  };
  // A full render empties the box. When only the messages changed, the
  // leading messages it would draw the same way stay and the rest is drawn.
  let kept: { first: number; wrappers: HTMLElement[] } = {
    first: 0,
    wrappers: [],
  };
  if (!useTargetedRerender) {
    kept =
      options.messagesOnly &&
      !wasStartPage &&
      panelEditIndex < 0 &&
      !panelExtensions?.afterRender &&
      !readOnly &&
      !sideChat
        ? keepUnchangedDrawnMessages(chatBox, history, messageRenderContext)
        : kept;
    if (kept.wrappers.length) {
      syncKeptPromptEditButtons(kept.wrappers);
    } else {
      for (const view of mountedAssistantViews.get(chatBox)?.values() || [])
        disposeMountedAssistantView(view);
      mountedAssistantViews.delete(chatBox);
      chatBox.innerHTML = "";
    }
  }
  // Prompts lined up with their context rows, as this render draws them;
  // only these need their widths measured (syncUserContextAlignmentWidths).
  const alignedPromptsDrawn: HTMLElement[] = [];
  const renderMessageInto = (
    index: number,
    msg: Message,
    target: Node,
  ): void => {
    const isUser = msg.role === "user";
    const assistantPairMsg = history[index + 1];
    const hasAssistantPair = isUser && assistantPairMsg?.role === "assistant";
    const canEditUserPrompt = canEditPromptAt(index);
    const isInlineEditBubble =
      !turnRewriteDisabled && panelEditIndex >= 0 && index === panelEditIndex;
    let hasUserContext = false;
    const wrapper = doc.createElement("div") as HTMLDivElement;
    wrapper.className = `llm-message-wrapper ${isUser ? "user" : "assistant"}`;
    wrapper.dataset.messageRole = msg.role;
    wrapper.dataset.messageIndex = `${index}`;
    wrapper.dataset.messageTimestamp = `${Math.floor(
      Number(msg.timestamp) || 0,
    )}`;
    if (!isUser && msg.compactMarker) {
      wrapper.classList.add("llm-compact-marker-wrapper");
    }

    const bubble = doc.createElement("div") as HTMLDivElement;
    bubble.className = `llm-bubble ${isUser ? "user" : "assistant"}`;
    if (!isUser) {
      applyStableAnimationPhase(
        bubble,
        msg.waitingAnimationStartedAt || msg.timestamp,
      );
    }
    let inlineEditEl: HTMLElement | null = null;
    // Opens the turn's inline edit; set for every prompt that has an answer.
    let startPromptInlineEdit: ((e: Event) => void) | null = null;
    let promptEditable = false;
    let responseWebSourceAnchors: readonly WebSourceAnchor[] = [];

    if (isUser) {
      const contextBadgesRow = doc.createElement("div") as HTMLDivElement;
      contextBadgesRow.className = "llm-user-context-badges";
      let hasContextBadge = false;

      const screenshotImages = Array.isArray(msg.screenshotImages)
        ? msg.screenshotImages.filter(
            (entry) =>
              Boolean(entry) && !entry.startsWith("data:application/pdf"),
          )
        : [];
      let screenshotExpanded: HTMLDivElement | null = null;
      let papersExpanded: HTMLDivElement | null = null;
      let collectionsExpanded: HTMLDivElement | null = null;
      let tagsExpanded: HTMLDivElement | null = null;
      let attachedConversationsExpanded: HTMLDivElement | null = null;
      let filesExpanded: HTMLDivElement | null = null;
      const selectedTexts = getMessageSelectedTexts(msg);
      const selectedTextSources = normalizeSelectedTextSources(
        msg.selectedTextSources,
        selectedTexts.length,
      );
      const selectedTextPaperContexts =
        normalizeSelectedTextPaperContextsByIndex(
          msg.selectedTextPaperContexts,
          selectedTexts.length,
        );
      const hasScreenshotContext = screenshotImages.length > 0;
      const hasSelectedTextContext = selectedTexts.length > 0;
      const selectedTextQueries = selectedTexts.map((selectedText, index) =>
        getMessageSelectedTextQuery(msg, index, selectedText),
      );
      // An empty-composer turn's text is only the chip questions; when the
      // chip bars show every one of them, the body would repeat them.
      const hideDerivedBodyText =
        isMessageTextDerivedFromChipQuestions(msg) &&
        normalizeComparableQuestionText(
          selectedTextQueries.filter(Boolean).join("\n\n"),
        ) === normalizeComparableQuestionText(msg.text || "");
      const selectedCollectionContexts = normalizeCollectionContexts(
        msg.selectedCollectionContexts,
      );
      const selectedTagContexts = normalizeTagContexts(msg.selectedTagContexts);
      const attachedConversationRefs = normalizeAttachedConversations(
        msg.attachedConversations,
      );
      hasUserContext =
        hasScreenshotContext ||
        hasSelectedTextContext ||
        selectedCollectionContexts.length > 0 ||
        selectedTagContexts.length > 0 ||
        attachedConversationRefs.length > 0;
      if (hasScreenshotContext) {
        const screenshotBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        screenshotBar.type = "button";
        screenshotBar.className = "llm-user-screenshots-bar";

        const screenshotIcon = createContextIcon(
          doc,
          "image",
          "llm-user-screenshots-icon",
        );

        const screenshotLabel = doc.createElement("span") as HTMLSpanElement;
        screenshotLabel.className = "llm-user-screenshots-label";
        screenshotLabel.textContent = formatFigureCountLabel(
          screenshotImages.length,
        );

        screenshotBar.append(screenshotIcon, screenshotLabel);

        const screenshotExpandedEl = doc.createElement("div") as HTMLDivElement;
        screenshotExpandedEl.className = "llm-user-screenshots-expanded";
        screenshotExpanded = screenshotExpandedEl;

        const thumbStrip = doc.createElement("div") as HTMLDivElement;
        thumbStrip.className = "llm-user-screenshots-thumbs";

        const previewWrap = doc.createElement("div") as HTMLDivElement;
        previewWrap.className = "llm-user-screenshots-preview";
        const previewImg = doc.createElement("img") as HTMLImageElement;
        previewImg.className = "llm-user-screenshots-preview-img";
        previewImg.alt = "Screenshot preview";
        previewWrap.appendChild(previewImg);

        const thumbButtons: HTMLButtonElement[] = [];
        const thumbImages: HTMLImageElement[] = [];
        let thumbSourcesSet = false;
        screenshotImages.forEach((_imageUrl, index) => {
          const thumbBtn = doc.createElementNS(
            HTML_NS,
            "button",
          ) as HTMLButtonElement;
          thumbBtn.type = "button";
          thumbBtn.className = "llm-user-screenshot-thumb";
          thumbBtn.title = `Screenshot ${index + 1}`;

          const thumbImg = doc.createElement("img") as HTMLImageElement;
          thumbImg.className = "llm-user-screenshot-thumb-img";
          // The source is set on first expand (see applyScreenshotState):
          // decoding base64 images for a collapsed strip slowed every render.
          thumbImg.alt = `Screenshot ${index + 1}`;
          thumbImages.push(thumbImg);
          thumbBtn.appendChild(thumbImg);

          const activateScreenshotThumb = (e: Event) => {
            const mouse = e as MouseEvent;
            if (typeof mouse.button === "number" && mouse.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            mutateChatWithScrollGuard(() => {
              msg.screenshotActiveIndex = index;
              if (!msg.screenshotExpanded) {
                msg.screenshotExpanded = true;
              }
              applyScreenshotState();
            });
          };
          thumbBtn.addEventListener("mousedown", activateScreenshotThumb);
          thumbBtn.addEventListener("click", (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
          });
          thumbBtn.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            activateScreenshotThumb(e);
          });
          thumbButtons.push(thumbBtn);
          thumbStrip.appendChild(thumbBtn);
        });

        screenshotExpandedEl.append(thumbStrip, previewWrap);

        const applyScreenshotState = () => {
          const expanded = Boolean(msg.screenshotExpanded);
          let activeIndex =
            typeof msg.screenshotActiveIndex === "number"
              ? Math.floor(msg.screenshotActiveIndex)
              : 0;
          if (activeIndex < 0 || activeIndex >= screenshotImages.length) {
            activeIndex = 0;
            msg.screenshotActiveIndex = 0;
          }
          screenshotBar.classList.toggle("expanded", expanded);
          screenshotBar.setAttribute(
            "aria-expanded",
            expanded ? "true" : "false",
          );
          screenshotExpandedEl.hidden = !expanded;
          screenshotExpandedEl.style.display = expanded ? "flex" : "none";
          if (expanded) {
            if (!thumbSourcesSet) {
              thumbSourcesSet = true;
              thumbImages.forEach((thumbImg, index) => {
                thumbImg.src = screenshotImages[index];
              });
            }
            previewImg.src = screenshotImages[activeIndex];
          }
          thumbButtons.forEach((btn, index) => {
            btn.classList.toggle("active", index === activeIndex);
          });
          screenshotBar.title = expanded
            ? "Collapse figures"
            : "Expand figures";
        };

        const toggleScreenshotsExpanded = () => {
          mutateChatWithScrollGuard(() => {
            msg.screenshotExpanded = !msg.screenshotExpanded;
            applyScreenshotState();
          });
        };
        applyScreenshotState();
        screenshotBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          mouse.preventDefault();
          mouse.stopPropagation();
          toggleScreenshotsExpanded();
        });
        screenshotBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        screenshotBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          toggleScreenshotsExpanded();
        });

        contextBadgesRow.appendChild(screenshotBar);
        hasContextBadge = true;
      }

      if (selectedCollectionContexts.length) {
        const collectionsBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        collectionsBar.type = "button";
        collectionsBar.className =
          "llm-user-papers-bar llm-user-collections-bar";

        const collectionsIcon = createContextIcon(
          doc,
          "collection",
          "llm-user-papers-icon",
        );

        const collectionsLabel = doc.createElement("span") as HTMLSpanElement;
        collectionsLabel.className = "llm-user-papers-label";
        collectionsLabel.textContent =
          selectedCollectionContexts.length === 1
            ? "Collection"
            : "Collections";
        collectionsLabel.title = selectedCollectionContexts
          .map((entry) => entry.name)
          .join("\n");
        collectionsBar.append(collectionsIcon, collectionsLabel);

        const collectionsExpandedEl = doc.createElement(
          "div",
        ) as HTMLDivElement;
        collectionsExpandedEl.className =
          "llm-user-papers-expanded llm-user-collections-expanded";
        collectionsExpanded = collectionsExpandedEl;
        const collectionsList = doc.createElement("div") as HTMLDivElement;
        collectionsList.className =
          "llm-user-papers-list llm-user-collections-list";
        for (const collectionContext of selectedCollectionContexts) {
          const collectionItem = doc.createElement("div") as HTMLDivElement;
          collectionItem.className =
            "llm-user-papers-item llm-user-collections-item";

          const collectionTitle = doc.createElement("span") as HTMLSpanElement;
          collectionTitle.className = "llm-user-papers-item-title";
          collectionTitle.textContent = collectionContext.name;
          collectionTitle.title = collectionContext.name;

          const collectionMeta = doc.createElement("span") as HTMLSpanElement;
          collectionMeta.className = "llm-user-papers-item-meta";
          collectionMeta.textContent = `collectionId=${collectionContext.collectionId}`;
          collectionMeta.title = collectionMeta.textContent;

          collectionItem.append(collectionTitle, collectionMeta);
          collectionsList.appendChild(collectionItem);
        }
        collectionsExpandedEl.appendChild(collectionsList);

        const applyCollectionsState = () => {
          const expanded = Boolean(msg.collectionContextsExpanded);
          collectionsBar.classList.toggle("expanded", expanded);
          collectionsBar.setAttribute(
            "aria-expanded",
            expanded ? "true" : "false",
          );
          collectionsExpandedEl.hidden = !expanded;
          collectionsExpandedEl.style.display = expanded ? "block" : "none";
          collectionsBar.title = expanded
            ? "Collapse collections"
            : "Expand collections";
        };
        const toggleCollectionsExpanded = () => {
          msg.collectionContextsExpanded = !msg.collectionContextsExpanded;
          applyCollectionsState();
        };
        applyCollectionsState();
        collectionsBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          toggleCollectionsExpanded();
        });
        collectionsBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        collectionsBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          toggleCollectionsExpanded();
        });

        contextBadgesRow.appendChild(collectionsBar);
        hasContextBadge = true;
      }

      if (selectedTagContexts.length) {
        const tagsBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        tagsBar.type = "button";
        tagsBar.className = "llm-user-papers-bar llm-user-tags-bar";

        const tagsIcon = createContextIcon(doc, "tag", "llm-user-papers-icon");
        const tagsLabel = doc.createElement("span") as HTMLSpanElement;
        tagsLabel.className = "llm-user-papers-label";
        tagsLabel.textContent =
          selectedTagContexts.length === 1 ? "Tag" : "Tags";
        tagsLabel.title = selectedTagContexts
          .map((entry) => entry.name)
          .join("\n");
        tagsBar.append(tagsIcon, tagsLabel);

        const tagsExpandedEl = doc.createElement("div") as HTMLDivElement;
        tagsExpandedEl.className =
          "llm-user-papers-expanded llm-user-tags-expanded";
        tagsExpanded = tagsExpandedEl;
        const tagsList = doc.createElement("div") as HTMLDivElement;
        tagsList.className = "llm-user-papers-list llm-user-tags-list";
        for (const tagContext of selectedTagContexts) {
          const tagItem = doc.createElement("div") as HTMLDivElement;
          tagItem.className = "llm-user-papers-item llm-user-tags-item";

          const tagTitle = doc.createElement("span") as HTMLSpanElement;
          tagTitle.className = "llm-user-papers-item-title";
          tagTitle.textContent = tagContext.name;
          tagTitle.title = tagContext.name;

          const tagMeta = doc.createElement("span") as HTMLSpanElement;
          tagMeta.className = "llm-user-papers-item-meta";
          tagMeta.textContent = tagContext.scope
            ? `tagScope=${tagContext.scope}`
            : "tag";
          tagMeta.title = tagMeta.textContent;

          tagItem.append(tagTitle, tagMeta);
          tagsList.appendChild(tagItem);
        }
        tagsExpandedEl.appendChild(tagsList);

        const applyTagsState = () => {
          const expanded = Boolean(msg.tagContextsExpanded);
          tagsBar.classList.toggle("expanded", expanded);
          tagsBar.setAttribute("aria-expanded", expanded ? "true" : "false");
          tagsExpandedEl.hidden = !expanded;
          tagsExpandedEl.style.display = expanded ? "block" : "none";
          tagsBar.title = expanded ? "Collapse tags" : "Expand tags";
        };
        const toggleTagsExpanded = () => {
          msg.tagContextsExpanded = !msg.tagContextsExpanded;
          applyTagsState();
        };
        applyTagsState();
        tagsBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          toggleTagsExpanded();
        });
        tagsBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        tagsBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          toggleTagsExpanded();
        });

        contextBadgesRow.appendChild(tagsBar);
        hasContextBadge = true;
      }

      if (attachedConversationRefs.length) {
        const conversationsBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        conversationsBar.type = "button";
        conversationsBar.className =
          "llm-user-papers-bar llm-user-conversations-bar";

        const conversationsIcon = createContextIcon(
          doc,
          "model",
          "llm-user-papers-icon",
        );
        const conversationsLabel = doc.createElement("span") as HTMLSpanElement;
        conversationsLabel.className = "llm-user-papers-label";
        conversationsLabel.textContent =
          attachedConversationRefs.length === 1 ? "Past chat" : "Past chats";
        const conversationTexts = attachedConversationRefs.map(
          formatAttachedConversationLabel,
        );
        conversationsLabel.title = conversationTexts.join("\n");
        conversationsBar.append(conversationsIcon, conversationsLabel);

        const conversationsExpandedEl = doc.createElement(
          "div",
        ) as HTMLDivElement;
        conversationsExpandedEl.className =
          "llm-user-papers-expanded llm-user-conversations-expanded";
        attachedConversationsExpanded = conversationsExpandedEl;
        const conversationsList = doc.createElement("div") as HTMLDivElement;
        conversationsList.className =
          "llm-user-papers-list llm-user-conversations-list";
        conversationTexts.forEach((text) => {
          const conversationItem = doc.createElement("div") as HTMLDivElement;
          conversationItem.className =
            "llm-user-papers-item llm-user-conversations-item";
          const conversationTitle = doc.createElement(
            "span",
          ) as HTMLSpanElement;
          conversationTitle.className = "llm-user-papers-item-title";
          conversationTitle.textContent = text;
          conversationTitle.title = text;
          conversationItem.append(conversationTitle);
          conversationsList.appendChild(conversationItem);
        });
        conversationsExpandedEl.appendChild(conversationsList);

        const applyConversationsState = () => {
          const expanded = Boolean(msg.attachedConversationsExpanded);
          conversationsBar.classList.toggle("expanded", expanded);
          conversationsBar.setAttribute(
            "aria-expanded",
            expanded ? "true" : "false",
          );
          conversationsExpandedEl.hidden = !expanded;
          conversationsExpandedEl.style.display = expanded ? "block" : "none";
          conversationsBar.title = expanded
            ? "Collapse past chats"
            : "Expand past chats";
        };
        const toggleConversationsExpanded = () => {
          msg.attachedConversationsExpanded =
            !msg.attachedConversationsExpanded;
          applyConversationsState();
        };
        applyConversationsState();
        conversationsBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          toggleConversationsExpanded();
        });
        conversationsBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        conversationsBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          toggleConversationsExpanded();
        });

        contextBadgesRow.appendChild(conversationsBar);
        hasContextBadge = true;
      }

      const paperContexts = getMessageDisplayPaperContexts(msg);
      hasUserContext = hasUserContext || paperContexts.length > 0;
      if (paperContexts.length) {
        const displayPaperContexts = paperContexts.map(
          resolvePaperContextForCardDisplay,
        );
        const papersBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        papersBar.type = "button";
        papersBar.className = "llm-user-papers-bar";

        const papersIcon = createContextIcon(
          doc,
          "paper",
          "llm-user-papers-icon",
        );

        const papersLabel = doc.createElement("span") as HTMLSpanElement;
        papersLabel.className = "llm-user-papers-label";
        papersLabel.textContent = formatPaperCountLabel(paperContexts.length);
        papersLabel.title = displayPaperContexts
          .map((entry) => entry.title)
          .join("\n");
        papersBar.append(papersIcon, papersLabel);

        const papersExpandedEl = doc.createElement("div") as HTMLDivElement;
        papersExpandedEl.className = "llm-user-papers-expanded";
        papersExpanded = papersExpandedEl;
        const papersList = doc.createElement("div") as HTMLDivElement;
        papersList.className = "llm-user-papers-list";
        for (const paperContext of displayPaperContexts) {
          const paperItem = doc.createElement("div") as HTMLDivElement;
          paperItem.className = "llm-user-papers-item";
          paperItem.classList.toggle(
            "llm-user-papers-item-pdf",
            paperContext.contentSourceMode === "pdf",
          );

          const paperTitle = doc.createElement("span") as HTMLSpanElement;
          paperTitle.className = "llm-user-papers-item-title";
          paperTitle.textContent = paperContext.title;
          paperTitle.title = paperContext.title;

          const paperMeta = doc.createElement("span") as HTMLSpanElement;
          paperMeta.className = "llm-user-papers-item-meta";
          const metaParts = [
            paperContext.firstCreator || "",
            paperContext.year || "",
          ].filter(Boolean);
          paperMeta.textContent = metaParts.join(" · ") || "Supplemental paper";
          paperMeta.title = paperMeta.textContent;

          const attachmentTitle =
            paperContext.attachmentTitle ||
            (paperContext.contentSourceMode === "pdf" ? "PDF file" : "");
          const paperAttachment = doc.createElement("span") as HTMLSpanElement;
          paperAttachment.className = "llm-user-papers-item-attachment";
          paperAttachment.textContent = attachmentTitle;
          paperAttachment.title = attachmentTitle;

          paperItem.append(paperTitle, paperMeta);
          if (attachmentTitle) {
            paperItem.appendChild(paperAttachment);
          }
          papersList.appendChild(paperItem);
        }
        papersExpandedEl.appendChild(papersList);

        const applyPapersState = () => {
          const expanded = Boolean(msg.paperContextsExpanded);
          papersBar.classList.toggle("expanded", expanded);
          papersBar.setAttribute("aria-expanded", expanded ? "true" : "false");
          papersExpandedEl.hidden = !expanded;
          papersExpandedEl.style.display = expanded ? "block" : "none";
          papersBar.title = expanded ? "Collapse papers" : "Expand papers";
        };
        const togglePapersExpanded = () => {
          msg.paperContextsExpanded = !msg.paperContextsExpanded;
          applyPapersState();
        };
        applyPapersState();
        papersBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          mouse.preventDefault();
          mouse.stopPropagation();
          togglePapersExpanded();
        });
        papersBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        papersBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          togglePapersExpanded();
        });

        contextBadgesRow.appendChild(papersBar);
        hasContextBadge = true;
      }

      const fileAttachments = Array.isArray(msg.attachments)
        ? msg.attachments.filter(
            (entry) =>
              entry &&
              typeof entry === "object" &&
              entry.category !== "image" &&
              typeof entry.name === "string" &&
              // Exclude PDF-paper attachments (shown under paper context instead)
              !(
                typeof entry.id === "string" &&
                entry.id.startsWith("pdf-paper-")
              ),
          )
        : [];
      hasUserContext = hasUserContext || fileAttachments.length > 0;
      if (fileAttachments.length) {
        const filesBar = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        filesBar.type = "button";
        filesBar.className = "llm-user-files-bar";

        const filesIcon = createContextIcon(doc, "file", "llm-user-files-icon");

        const filesLabel = doc.createElement("span") as HTMLSpanElement;
        filesLabel.className = "llm-user-files-label";
        filesLabel.textContent = `Files (${fileAttachments.length})`;
        filesLabel.title = fileAttachments.map((f) => f.name).join("\n");

        filesBar.append(filesIcon, filesLabel);

        const filesExpandedEl = doc.createElement("div") as HTMLDivElement;
        filesExpandedEl.className = "llm-user-files-expanded";
        filesExpanded = filesExpandedEl;
        const filesList = doc.createElement("div") as HTMLDivElement;
        filesList.className = "llm-user-files-list";

        for (const attachment of fileAttachments) {
          const canOpen = Boolean(toFileUrl(attachment.storedPath));
          const fileItem = (
            canOpen
              ? doc.createElementNS(HTML_NS, "button")
              : doc.createElement("div")
          ) as HTMLButtonElement | HTMLDivElement;
          fileItem.className = "llm-user-files-item";
          if (canOpen) {
            fileItem.classList.add("llm-user-files-item-openable");
            (fileItem as HTMLButtonElement).type = "button";
            (fileItem as HTMLButtonElement).title = `Open ${attachment.name}`;
            fileItem.addEventListener("mousedown", (e: Event) => {
              const mouse = e as MouseEvent;
              if (mouse.button !== 0) return;
              mouse.preventDefault();
              mouse.stopPropagation();
              openStoredAttachmentFromMessage(attachment);
            });
            fileItem.addEventListener("click", (e: Event) => {
              e.preventDefault();
              e.stopPropagation();
            });
            fileItem.addEventListener("keydown", (event: Event) => {
              const keyEvent = event as KeyboardEvent;
              if (keyEvent.key !== "Enter" && keyEvent.key !== " ") return;
              keyEvent.preventDefault();
              keyEvent.stopPropagation();
              openStoredAttachmentFromMessage(attachment);
            });
          }

          const fileType = doc.createElement("span") as HTMLSpanElement;
          fileType.className = "llm-user-files-item-type";
          fileType.textContent = getAttachmentTypeLabel(attachment);
          fileType.title = attachment.mimeType || attachment.category || "file";

          const fileInfo = doc.createElement("div") as HTMLDivElement;
          fileInfo.className = "llm-user-files-item-text";

          const fileName = doc.createElement("span") as HTMLSpanElement;
          fileName.className = "llm-user-files-item-name";
          fileName.textContent = attachment.name;
          fileName.title = attachment.name;

          const fileMeta = doc.createElement("span") as HTMLSpanElement;
          fileMeta.className = "llm-user-files-item-meta";
          fileMeta.textContent = `${attachment.mimeType || "application/octet-stream"} · ${(attachment.sizeBytes / 1024 / 1024).toFixed(2)} MB`;

          fileInfo.append(fileName, fileMeta);
          fileItem.append(fileType, fileInfo);
          filesList.appendChild(fileItem);
        }
        filesExpandedEl.appendChild(filesList);

        const applyFilesState = () => {
          const expanded = Boolean(msg.attachmentsExpanded);
          filesBar.classList.toggle("expanded", expanded);
          filesBar.setAttribute("aria-expanded", expanded ? "true" : "false");
          filesExpandedEl.hidden = !expanded;
          filesExpandedEl.style.display = expanded ? "block" : "none";
          filesBar.title = expanded ? "Collapse files" : "Expand files";
        };
        const toggleFilesExpanded = () => {
          msg.attachmentsExpanded = !msg.attachmentsExpanded;
          applyFilesState();
        };
        applyFilesState();
        filesBar.addEventListener("mousedown", (e: Event) => {
          const mouse = e as MouseEvent;
          if (mouse.button !== 0) return;
          mouse.preventDefault();
          mouse.stopPropagation();
          toggleFilesExpanded();
        });
        filesBar.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        });
        filesBar.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          toggleFilesExpanded();
        });

        contextBadgesRow.appendChild(filesBar);
        hasContextBadge = true;
      }

      if (hasContextBadge) {
        wrapper.appendChild(contextBadgesRow);
      }
      if (screenshotExpanded) {
        wrapper.appendChild(screenshotExpanded);
      }
      if (collectionsExpanded) {
        wrapper.appendChild(collectionsExpanded);
      }
      if (tagsExpanded) {
        wrapper.appendChild(tagsExpanded);
      }
      if (attachedConversationsExpanded) {
        wrapper.appendChild(attachedConversationsExpanded);
      }
      if (papersExpanded) {
        wrapper.appendChild(papersExpanded);
      }
      if (filesExpanded) {
        wrapper.appendChild(filesExpanded);
      }

      if (hasSelectedTextContext) {
        const selectedTextHasQuestion = selectedTextQueries.map((query) =>
          Boolean(query),
        );
        // A chip with a question shows its card at all times, and
        // "expanded" unclamps its selection; every card starts clamped.
        let selectedTextExpandedIndices = getMessageSelectedTextExpandedIndices(
          msg,
          selectedTextHasQuestion,
          { openQuestionChips: false },
        );
        const syncSelectedTextExpandedState = () => {
          // The legacy single index tracks the open chip without a question.
          const plainIndex = selectedTextExpandedIndices.find(
            (index) => !selectedTextHasQuestion[index],
          );
          msg.selectedTextExpandedIndex = plainIndex ?? -1;
          msg.selectedTextExpanded = plainIndex === 0;
        };
        syncSelectedTextExpandedState();
        const applySelectedTextStates: Array<() => void> = [];
        const renderSelectedTextStates = () => {
          for (const applyState of applySelectedTextStates) {
            applyState();
          }
        };

        selectedTexts.forEach((selectedText, contextIndex) => {
          const selectedSource = selectedTextSources[contextIndex] || "pdf";
          const selectedTextPaperContext =
            selectedTextPaperContexts[contextIndex];
          const selectedTextPaperLabel =
            isGlobalConversation &&
            selectedSource === "pdf" &&
            selectedTextPaperContext
              ? formatPaperCitationLabel(selectedTextPaperContext)
              : "";
          const expandedText = selectedTextPaperLabel
            ? `${selectedTextPaperLabel}\n\n${selectedText}`
            : selectedText;
          const selectedTextQuery = selectedTextQueries[contextIndex];
          const toggleSelectedTextExpanded = () => {
            mutateChatWithScrollGuard(() => {
              selectedTextExpandedIndices = toggleSelectedTextExpandedIndex(
                selectedTextExpandedIndices,
                contextIndex,
                selectedTextHasQuestion,
              );
              msg.selectedTextExpandedIndices = selectedTextExpandedIndices;
              syncSelectedTextExpandedState();
              renderSelectedTextStates();
            });
          };

          if (selectedTextQuery) {
            // One card, no bar: the source icon and "Selected text" label,
            // the clamped selection, a divider, and the question.
            const questionCard = doc.createElement("div") as HTMLDivElement;
            questionCard.className = "llm-user-selected-text-expanded";
            questionCard.dataset.contextSource = selectedSource;
            questionCard.dataset.contextIndex = String(contextIndex);
            const cardIcon = createSelectedTextSourceIcon(
              doc,
              selectedSource,
              "llm-user-selected-text-icon",
            );
            const selectionBlock = appendSelectedTextSections(
              doc,
              questionCard,
              expandedText,
              selectedTextQuery,
              { leading: cardIcon },
            );
            const labelRow = questionCard.querySelector(
              ".llm-selected-context-label-row",
            ) as HTMLElement | null;
            selectionBlock.tabIndex = 0;
            selectionBlock.setAttribute("role", "button");
            const applyCardState = () => {
              const unclamped =
                selectedTextExpandedIndices.includes(contextIndex);
              selectionBlock.classList.toggle("is-unclamped", unclamped);
              selectionBlock.setAttribute(
                "aria-expanded",
                unclamped ? "true" : "false",
              );
              const hint = unclamped
                ? t("Show less of the selected text")
                : t("Show all of the selected text");
              selectionBlock.title = hint;
              if (labelRow) labelRow.title = hint;
            };
            applySelectedTextStates.push(applyCardState);
            const onToggleClick = (e: Event) => {
              const mouse = e as MouseEvent;
              if (mouse.button !== 0) return;
              // A drag that selected text is a copy, not a toggle.
              const selection = doc.defaultView?.getSelection?.();
              if (selection && !selection.isCollapsed) return;
              e.preventDefault();
              e.stopPropagation();
              toggleSelectedTextExpanded();
            };
            selectionBlock.addEventListener("click", onToggleClick);
            labelRow?.addEventListener("click", onToggleClick);
            selectionBlock.addEventListener("keydown", (e: KeyboardEvent) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              e.stopPropagation();
              toggleSelectedTextExpanded();
            });
            wrapper.appendChild(questionCard);
            return;
          }

          const selectedBar = doc.createElementNS(
            HTML_NS,
            "button",
          ) as HTMLButtonElement;
          selectedBar.type = "button";
          selectedBar.className = "llm-user-selected-text";
          selectedBar.dataset.contextSource = selectedSource;
          selectedBar.dataset.contextIndex = String(contextIndex);

          const selectedIcon = createSelectedTextSourceIcon(
            doc,
            selectedSource,
            "llm-user-selected-text-icon",
          );

          const selectedContent = doc.createElement("span") as HTMLSpanElement;
          selectedContent.className = "llm-user-selected-text-content";
          selectedContent.textContent = selectedTextPaperLabel
            ? `${selectedTextPaperLabel} - ${selectedText}`
            : selectedText;

          const selectedExpanded = doc.createElement("div") as HTMLDivElement;
          selectedExpanded.className = "llm-user-selected-text-expanded";
          selectedExpanded.dataset.contextIndex = String(contextIndex);
          selectedExpanded.textContent = expandedText;

          selectedBar.append(selectedIcon, selectedContent);
          const applySelectedTextState = () => {
            const expanded = selectedTextExpandedIndices.includes(contextIndex);
            selectedBar.classList.toggle("expanded", expanded);
            selectedBar.setAttribute(
              "aria-expanded",
              expanded ? "true" : "false",
            );
            selectedExpanded.hidden = !expanded;
            selectedExpanded.style.display = expanded ? "block" : "none";
            selectedBar.title = expanded
              ? "Collapse selected text"
              : "Expand selected text";
          };
          applySelectedTextStates.push(applySelectedTextState);
          selectedBar.addEventListener("mousedown", (e: Event) => {
            const mouse = e as MouseEvent;
            if (mouse.button !== 0) return;
            mouse.preventDefault();
            mouse.stopPropagation();
            toggleSelectedTextExpanded();
          });
          selectedBar.addEventListener("click", (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
          });
          selectedBar.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            e.stopPropagation();
            toggleSelectedTextExpanded();
          });
          wrapper.appendChild(selectedBar);
          wrapper.appendChild(selectedExpanded);
        });
        renderSelectedTextStates();
      }
      const hasPromptTurnPair = Boolean(assistantPairMsg?.role === "assistant");
      const canDeletePromptTurn = Boolean(
        hasPromptTurnPair && !assistantPairMsg?.streaming,
      );
      const startInlineEditFromClick = (e: Event) => {
        if (
          !item ||
          !isPanelConversationCurrent(body, item) ||
          chatHistory.get(conversationKey)?.some((message) => message.streaming)
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        const win = body.ownerDocument?.defaultView;
        if (!win) return;
        try {
          syncComposeContextForInlineEdit(body, item, msg);
        } catch (syncErr) {
          appLogger.warn(
            "LLM: Failed to sync compose context for inline edit",
            syncErr,
          );
        }
        setInlineEditTarget(body, {
          conversationKey,
          userTimestamp: msg.timestamp,
          assistantTimestamp: Math.floor(assistantPairMsg!.timestamp),
          currentText: getInlineEditPrefillText(msg),
          latestUserTimestamp: getLatestUserTurnTimestamp(
            chatHistory.get(conversationKey) || [],
          ),
        });
        win.setTimeout(() => refreshConversationPanels(body, item), 0);
      };
      if (isInlineEditBubble) {
        inlineEditEl = buildInlineEditWidget(
          doc,
          body,
          item,
          msg,
          assistantPairMsg!,
          conversationKey,
        );
      } else if (hideDerivedBodyText) {
        // Each question already shows under its own selection above.
        bubble.hidden = true;
        bubble.style.display = "none";
      } else {
        renderUserBubbleContent(bubble, sanitizeText(msg.text || ""), doc);
      }
      // Editing starts only from the footer edit button, so the prompt text
      // stays free to select and copy.
      // A busy turn hides the button; completion shows it again.
      if (!isInlineEditBubble && hasAssistantPair && !turnRewriteDisabled) {
        startPromptInlineEdit = startInlineEditFromClick;
        promptEditable = canEditUserPrompt;
      }
      if (hasPromptTurnPair && !readOnly) {
        // A hidden body leaves the turn's chips as the prompt surface.
        const promptMenuSurface = bubble.hidden ? wrapper : bubble;
        promptMenuSurface.addEventListener("contextmenu", (e: Event) => {
          const me = e as MouseEvent;
          // Keep the native menu on the quoted text and the question.
          if (
            (me.target as Element | null)?.closest?.(
              ".llm-user-selected-text-expanded",
            )
          )
            return;
          me.preventDefault();
          me.stopPropagation();
          if (typeof me.stopImmediatePropagation === "function") {
            me.stopImmediatePropagation();
          }
          const promptMenu = body.querySelector(
            "#llm-prompt-menu",
          ) as HTMLDivElement | null;
          const responseMenu = body.querySelector(
            "#llm-response-menu",
          ) as HTMLDivElement | null;
          const exportMenu = body.querySelector(
            "#llm-export-menu",
          ) as HTMLDivElement | null;
          const retryModelMenu = body.querySelector(
            "#llm-retry-model-menu",
          ) as HTMLDivElement | null;
          const promptMenuDeleteBtn = promptMenu?.querySelector(
            "#llm-prompt-menu-delete",
          ) as HTMLButtonElement | null;
          const promptMenuForkBtn = promptMenu?.querySelector(
            "#llm-prompt-menu-fork",
          ) as HTMLButtonElement | null;
          if (!promptMenu) return;
          const canForkPromptTurn =
            canDeletePromptTurn &&
            canShowForkActionForAssistantTurn(
              body,
              item,
              conversationKey,
              assistantPairMsg?.timestamp,
              assistantPairMsg,
            );
          if (promptMenuDeleteBtn) {
            promptMenuDeleteBtn.disabled = !canDeletePromptTurn;
          }
          if (promptMenuForkBtn) {
            promptMenuForkBtn.disabled = !canForkPromptTurn;
            promptMenuForkBtn.style.display = canForkPromptTurn ? "" : "none";
          }
          if (!canDeletePromptTurn) return;
          if (responseMenu) responseMenu.style.display = "none";
          if (exportMenu) exportMenu.style.display = "none";
          if (retryModelMenu) {
            retryModelMenu.classList.remove("llm-model-menu-open");
            retryModelMenu.style.display = "none";
          }
          setResponseMenuTarget(body, null);
          setPromptMenuTarget(body, {
            item,
            conversationKey,
            userTimestamp: Math.floor(msg.timestamp),
            assistantTimestamp: hasPromptTurnPair
              ? Math.floor(assistantPairMsg?.timestamp || 0)
              : 0,
            editable: false,
          });
          positionMenuAtPointer(body, promptMenu, me.clientX, me.clientY);
        });
      }
    } else {
      const hasModelName = Boolean(msg.modelName?.trim());
      const generatedImages = normalizeGeneratedChatImages(msg.generatedImages);
      const hasGeneratedImages = generatedImages.length > 0;
      const hasAnswerText = Boolean(msg.text) || Boolean(msg.compactMarker);
      const previousUserMessage =
        index > 0 && history[index - 1]?.role === "user"
          ? history[index - 1]
          : null;
      const isClaudeStreamingConversation =
        resolveConversationSystemForItem(item) === "claude_code";
      const agentRunId = msg.agentRunId?.trim();
      const hasCachedTrace = agentRunId
        ? agentRunTraceCache.has(agentRunId)
        : false;
      const cachedTraceEvents = agentRunId
        ? getCachedAgentRunEvents(agentRunId)
        : [];
      const traceEvents = cachedTraceEvents.length
        ? cachedTraceEvents
        : msg.pendingAgentTraceEvents || [];
      const webSourceAnchors = getMessageWebSourceAnchors(msg, traceEvents);
      responseWebSourceAnchors = webSourceAnchors;
      const messageFigures = answerFiguresForMessage(msg, answerFigures);
      let agentUsesInterleavedText = false;
      const actionSummaryHost = doc.createElement("div");
      actionSummaryHost.className = "llm-assistant-actions";
      const agentTraceEl =
        msg.runMode === "agent" && !msg.compactMarker
          ? renderAgentTrace({
              doc,
              panelItem: item,
              message: msg,
              userMessage: previousUserMessage,
              events: traceEvents,
              readOnly: isChatPanelReadOnly(body),
              actionSummaryHost,
              answerFigures: messageFigures,
              onTraceMissing:
                agentRunId && !hasCachedTrace
                  ? () => {
                      void ensureAgentRunTraceLoaded(agentRunId, body, item);
                    }
                  : undefined,
              onInterleavedText: () => {
                agentUsesInterleavedText = true;
              },
            })
          : null;
      const agentTraceReplacesAssistantTurn =
        agentTraceEl?.dataset.llmAssistantTurnReplacement === "true";
      let answerHost: HTMLElement | undefined;
      // renderAssistantRichText decorates citations inside the answer host;
      // the whole-bubble pass below is only needed for other content.
      let answerCitationsDecorated = false;
      if (hasAnswerText && !agentUsesInterleavedText) {
        // The rich renderer prepares its own display text. Only compact
        // markers and the plain-text fallback need to prepare it here.
        const fallbackText = () =>
          buildAssistantDisplayMarkdownForRender(msg, webSourceAnchors);
        answerHost = doc.createElement("div");
        answerHost.className = `llm-assistant-answer ${CONTENT_FLAT_SCOPE_CLASS}`;
        // Task progress's "Show in answer" finds the run's answer by it.
        if (agentRunId) answerHost.dataset.agentRunId = agentRunId;
        bubble.appendChild(answerHost);
        if (msg.streaming) bubble.classList.add("streaming");
        if (msg.compactMarker) {
          const [label, ...hint] = (
            fallbackText() ||
            (msg.streaming ? "Compacting context..." : "Context compacted")
          ).split("\n");
          renderCompactMarkerInto(
            bubble,
            label,
            doc,
            Boolean(msg.streaming),
            hint.join(" ").trim(),
          );
        } else
          try {
            renderAssistantRichText({
              body,
              panelItem: item,
              bubble: answerHost as HTMLDivElement,
              assistantMessage: msg,
              pairedUserMessage: previousUserMessage,
              webSourceAnchors,
              answerFigures: messageFigures,
              onContentRendered: () => {
                scheduleChatScrollReconciliation(conversationKey, chatBox);
              },
            });
            answerCitationsDecorated = true;
          } catch (err) {
            appLogger.warn("LLM render error:", err);
            answerHost.textContent = fallbackText();
          }
        if (!answerCitationsDecorated) {
          decorateWebSourceIndicators(answerHost, doc, webSourceAnchors);
        }
      }

      const bubbleHeaderNodes: HTMLElement[] = [];

      if (
        hasModelName &&
        !msg.compactMarker &&
        !agentTraceReplacesAssistantTurn
      ) {
        const modelHeader = doc.createElement("div") as HTMLDivElement;
        modelHeader.className = "llm-model-header";

        const modelName = doc.createElement("div") as HTMLDivElement;
        modelName.className = "llm-model-name";
        modelName.textContent = formatDisplayModelName(
          msg.modelName,
          msg.modelProviderLabel,
          {
            suppressProviderPrefix:
              resolveConversationSystemForItem(item) === "claude_code",
          },
        );
        modelHeader.appendChild(modelName);

        if (!hasAnswerText && msg.streaming && isClaudeStreamingConversation) {
          const roseLoader = doc.createElement("span") as HTMLSpanElement;
          roseLoader.className = "llm-rose-loader llm-rose-loader-inline";
          mountClaudeRoseThreeLoader(
            roseLoader,
            msg.waitingAnimationStartedAt || msg.timestamp || Date.now(),
          );
          modelHeader.appendChild(roseLoader);
        }

        bubbleHeaderNodes.push(modelHeader);
      }

      const hasReasoningSummary = Boolean(msg.reasoningSummary?.trim());
      const hasReasoningDetails = Boolean(msg.reasoningDetails?.trim());
      const showTopReasoningPanel =
        !agentTraceReplacesAssistantTurn &&
        (hasReasoningSummary || hasReasoningDetails) &&
        msg.runMode !== "agent";
      let mountedReasoning: MountedReasoningPanel | undefined;
      if (showTopReasoningPanel) {
        mountedReasoning = createReasoningPanel(
          doc,
          msg,
          mutateChatWithScrollGuard,
        );
        if (hasReasoningSummary) {
          renderReasoningPart(mountedReasoning, "summary", msg, doc);
        }
        if (hasReasoningDetails) {
          renderReasoningPart(mountedReasoning, "details", msg, doc);
        }
        bubbleHeaderNodes.push(mountedReasoning.panel);
      }

      if (agentTraceEl) {
        bubbleHeaderNodes.push(agentTraceEl);
      }
      if (
        agentTraceEl ||
        (msg.streaming &&
          msg.runMode !== "agent" &&
          !msg.compactMarker &&
          !hasGeneratedImages &&
          !isClaudeStreamingConversation &&
          renderProviderProtocol !== "web_sync")
      ) {
        let views = mountedAssistantViews.get(chatBox);
        if (!views) {
          views = new Map();
          mountedAssistantViews.set(chatBox, views);
        }
        views.set(msg, {
          wrapper,
          bubble,
          trace: agentTraceEl,
          reasoningSummary: msg.reasoningSummary,
          reasoningDetails: msg.reasoningDetails,
          runMode: msg.runMode,
          modelName: msg.modelName,
          modelProviderLabel: msg.modelProviderLabel,
          actionSummaryHost,
          user: previousUserMessage,
          runId: msg.agentRunId,
          text: msg.text,
          answer: answerHost,
          streaming: msg.streaming,
          documentId: msg.documentId || msg.planDocumentId,
          quoteCitations: msg.quoteCitations,
          quoteOverride: msg.quoteDisplayOverride,
          webSourceAnchorsKey: webSourceAnchorsKey(webSourceAnchors),
          answerFiguresKey: answerFiguresKeyForText(msg.text, messageFigures),
          reasoning: mountedReasoning,
        });
      }

      for (let i = bubbleHeaderNodes.length - 1; i >= 0; i -= 1) {
        bubble.insertBefore(bubbleHeaderNodes[i], bubble.firstChild);
      }

      if (hasGeneratedImages) {
        if (!agentTraceReplacesAssistantTurn) {
          renderAssistantGeneratedImagesInto(bubble, generatedImages, doc, {
            // Part of the answer: the flat style, like the answer text.
            flatChrome: true,
            onImageLoaded: () => {
              scheduleChatScrollReconciliation(conversationKey, chatBox);
            },
            onImageActionStatus: (message, level) => {
              const status = body.querySelector(
                "#llm-status",
              ) as HTMLElement | null;
              if (status) setStatus(status, message, level);
            },
          });
        }
      }

      // A second, whole-bubble pass covers citations that live outside the
      // answer host: trace text (including interleaved answer text), the
      // reasoning panel, and generated images. When the answer host is the
      // only content, it was already decorated while it rendered.
      const bubbleHasOnlyDecoratedAnswer =
        answerCitationsDecorated &&
        !agentTraceEl &&
        !mountedReasoning &&
        !hasGeneratedImages;
      if (!agentTraceReplacesAssistantTurn && !bubbleHasOnlyDecoratedAnswer) {
        decorateCompletedAssistantCitationLinks({
          body,
          panelItem: item,
          bubble,
          assistantMessage: msg,
          pairedUserMessage: previousUserMessage,
          webSourceAnchors,
        });
      }

      if (
        !hasAnswerText &&
        !hasGeneratedImages &&
        !agentTraceReplacesAssistantTurn &&
        !(msg.streaming && isClaudeStreamingConversation)
      ) {
        const typing = doc.createElement("div") as HTMLDivElement;
        typing.className = "llm-typing";
        typing.innerHTML =
          '<span class="llm-typing-dot"></span><span class="llm-typing-dot"></span><span class="llm-typing-dot"></span>';
        bubble.appendChild(typing);
      }

      if (!msg.compactMarker && !agentTraceReplacesAssistantTurn) {
        attachAssistantResponseCopy({
          bubble,
          item,
          message: msg,
          pairedUserMessage: previousUserMessage,
          conversationKey,
        });
      }
      if (!msg.compactMarker && !agentTraceReplacesAssistantTurn && !readOnly) {
        attachAssistantResponseContextMenu({
          body,
          doc,
          bubble,
          item,
          message: msg,
          pairedUserMessage: previousUserMessage,
          conversationKey,
        });
      }
      // Files the finished turn saved to disk, as cards under the answer.
      if (!msg.streaming && !msg.compactMarker && hasAnswerText) {
        const savedFilesHost = doc.createElement("div");
        savedFilesHost.className = "llm-saved-files";
        savedFilesHost.hidden = true;
        bubble.appendChild(savedFilesHost);
        const nextUserMessage = history
          .slice(index + 1)
          .find((entry) => entry.role === "user");
        void mountSavedFileCards(savedFilesHost, {
          target: resolveAgentFilesTargetForPanelItem(item),
          conversationKey,
          assistantTimestamp: msg.timestamp,
          text: msg.text,
          window: buildTurnWindow({
            userTimestamp: previousUserMessage?.timestamp || 0,
            assistantTimestamp: msg.timestamp,
            nextUserTimestamp: nextUserMessage?.timestamp,
          }),
          homeDir: resolveHomeDir(),
          openViewer: (source, anchor) =>
            openHtmlPreviewViewer(doc, source, anchor),
          renderMarkdown: (target, markdown) =>
            renderRenderedMarkdownInto(
              target,
              markdown,
              target.ownerDocument || doc,
            ),
          onMounted: () =>
            scheduleChatScrollReconciliation(conversationKey, chatBox),
        }).catch((err) => appLogger.warn("LLM: saved file cards failed", err));
        // Memory files the turn changed, with View changes and Undo.
        const memoryNoteHost = doc.createElement("div");
        memoryNoteHost.className = "llm-memory-note-host";
        memoryNoteHost.hidden = true;
        bubble.appendChild(memoryNoteHost);
        void mountMemoryChangeNote(memoryNoteHost, {
          conversationKey,
          assistantTimestamp: msg.timestamp,
          window: buildTurnWindow({
            userTimestamp: previousUserMessage?.timestamp || 0,
            assistantTimestamp: msg.timestamp,
            nextUserTimestamp: nextUserMessage?.timestamp,
          }),
          onMounted: () =>
            scheduleChatScrollReconciliation(conversationKey, chatBox),
        }).catch((err) => appLogger.warn("LLM: memory note failed", err));
      }
      if (agentTraceEl) bubble.appendChild(actionSummaryHost);
    }

    const meta = doc.createElement("div") as HTMLDivElement;
    meta.className = "llm-message-meta";

    const time = doc.createElement("span") as HTMLSpanElement;
    time.className = "llm-message-time";
    time.textContent = formatTime(msg.timestamp);
    meta.appendChild(time);
    if (
      isUser &&
      (shouldShowUserFooterCopyAction(msg) || startPromptInlineEdit)
    ) {
      const actions = doc.createElement("div") as HTMLDivElement;
      actions.className = "llm-message-actions";
      appendUserMessageCopyAction({
        body,
        doc,
        actions,
        message: msg,
      });
      if (startPromptInlineEdit) {
        const startEdit = startPromptInlineEdit;
        const editButton = appendMessageMetaActionButton({
          doc,
          actions,
          className: "llm-message-action-edit",
          title: "Edit query",
        });
        editButton.dataset.userAction = "edit";
        editButton.hidden = !promptEditable;
        editButton.addEventListener("click", (e: Event) => {
          if (editButton.hidden) return;
          startEdit(e);
        });
      }
      if (actions.childElementCount > 0) {
        meta.appendChild(actions);
      }
    }
    if (!isUser && shouldShowAssistantFooterActions(msg)) {
      const pairedUserForActions =
        index > 0 && history[index - 1]?.role === "user"
          ? history[index - 1]
          : null;
      const actionContent = resolveAssistantResponseMenuContent(msg);
      const actionConversationKey = conversationKey;
      const actionUserTimestamp =
        pairedUserForActions?.role === "user"
          ? Math.floor(pairedUserForActions.timestamp)
          : 0;
      const actionAssistantTimestamp = Math.floor(msg.timestamp);
      const actionResponseTarget = buildAssistantResponseActionTarget({
        item,
        message: msg,
        pairedUserMessage: pairedUserForActions,
        conversationKey: actionConversationKey,
        webSourceAnchors: responseWebSourceAnchors,
      });
      const actionDeleteTarget = buildAssistantResponseDeleteTarget({
        item,
        message: msg,
        pairedUserMessage: pairedUserForActions,
        conversationKey: actionConversationKey,
        contentTarget: actionResponseTarget,
      });
      const actions = doc.createElement("div") as HTMLDivElement;
      actions.className = "llm-message-actions";

      const overflow = doc.createElement("span") as HTMLSpanElement;
      overflow.className = "llm-message-actions-overflow";

      if (
        !turnRewriteDisabled &&
        index === latestAssistantIndex &&
        msg.text.trim() &&
        msg.runMode !== "agent" &&
        renderProviderProtocol !== "web_sync" // [webchat] no retry in webchat mode
      ) {
        appendMessageMetaActionButton({
          body,
          doc,
          actions,
          className: "llm-message-action-retry llm-retry-latest",
          title: "Retry response with another model",
        });
      }

      if (actionContent && actionUserTimestamp > 0) {
        appendMessageMetaActionButton({
          body,
          doc,
          actions,
          className: "llm-message-action-copy",
          title: "Copy response",
          responseAction: "copy",
          responseTarget: actionResponseTarget,
          conversationKey: actionConversationKey,
          userTimestamp: actionUserTimestamp,
          assistantTimestamp: actionAssistantTimestamp,
        });
        appendMessageMetaActionButton({
          body,
          doc,
          actions: sideChat ? overflow : actions,
          className: "llm-message-action-note",
          title: "Save as note",
          responseAction: "note",
          responseTarget: actionResponseTarget,
          conversationKey: actionConversationKey,
          userTimestamp: actionUserTimestamp,
          assistantTimestamp: actionAssistantTimestamp,
        });
      }

      const canShowForkAction =
        !readOnly &&
        actionUserTimestamp > 0 &&
        canShowForkActionForAssistantTurn(
          body,
          item,
          conversationKey,
          actionAssistantTimestamp,
          msg,
        );
      if (canShowForkAction) {
        appendMessageMetaActionButton({
          body,
          doc,
          actions: overflow,
          className: "llm-message-action-fork",
          title: "Fork this turn",
          responseAction: "fork",
          responseTarget: actionDeleteTarget,
          conversationKey: actionConversationKey,
          userTimestamp: actionUserTimestamp,
          assistantTimestamp: actionAssistantTimestamp,
        });
      }
      if (!readOnly && actionUserTimestamp > 0) {
        appendMessageMetaActionButton({
          body,
          doc,
          actions: overflow,
          className: "llm-message-action-delete",
          title: "Delete this turn",
          responseAction: "delete",
          responseTarget: actionDeleteTarget,
          conversationKey: actionConversationKey,
          userTimestamp: actionUserTimestamp,
          assistantTimestamp: actionAssistantTimestamp,
        });
      }
      const extraActionInfo: ChatPanelAssistantActionInfo | null =
        actionContent?.contentText
          ? {
              contentText: actionContent.contentText,
              conversationKey: actionConversationKey,
              timestamp: actionAssistantTimestamp,
            }
          : null;
      // The side chat's handoff takes the note button's place on the footer.
      if (extraAssistantActions.length && extraActionInfo) {
        appendExtraAssistantActionButtons({
          doc,
          actions: sideChat ? actions : overflow,
          extraActions: extraAssistantActions,
          info: extraActionInfo,
        });
      }

      if (actionResponseTarget) {
        appendAssistantResponseExpandAction({
          body,
          doc,
          actions: overflow,
          target: actionResponseTarget,
        });
      }

      appendMessageActionsOverflow(doc, actions, overflow);

      if (actions.childElementCount > 0) {
        meta.appendChild(actions);
      }
    }

    // [webchat] Collect status row data — rendered after meta, below the timestamp
    let webchatStatusRow: HTMLDivElement | null = null;
    if (!isUser) {
      const webchatStateLabel = getWebChatRunStateLabel(msg);
      if (webchatStateLabel) {
        webchatStatusRow = doc.createElement("div") as HTMLDivElement;
        webchatStatusRow.className = "llm-message-webchat-status-row";

        const status = doc.createElement("span") as HTMLSpanElement;
        status.className = "llm-message-webchat-status";
        status.textContent = webchatStateLabel;
        webchatStatusRow.appendChild(status);

        // [webchat] Refresh icon — re-scrape current ChatGPT conversation
        const refreshBtn = doc.createElementNS(
          HTML_NS,
          "button",
        ) as HTMLButtonElement;
        refreshBtn.className = "llm-message-webchat-refresh";
        refreshBtn.textContent = "\u21BB";
        refreshBtn.title = "Re-fetch this conversation from webchat";
        refreshBtn.addEventListener("click", async () => {
          refreshBtn.disabled = true;
          try {
            const { refreshCurrentConversation } =
              await import("../../webchat/client");
            const { getRelayBaseUrl } =
              await import("../../webchat/relayServer");
            const scraped = await refreshCurrentConversation(
              getRelayBaseUrl(),
              msg.webchatChatUrl || null,
              msg.webchatChatId || null,
            );
            if (
              scraped.length > 0 &&
              !pendingDeletionStore.isConversationPendingDeletion(
                conversationKey,
              ) &&
              !isConversationKeyRetiredInMemory(conversationKey)
            ) {
              const refreshed: Message[] = scraped.map((m) => ({
                role: (m.kind === "user" ? "user" : "assistant") as
                  | "user"
                  | "assistant",
                text: m.text || "",
                timestamp: Date.now(),
                modelName:
                  m.kind === "bot" ? msg.modelName || "chatgpt.com" : undefined,
                modelProviderLabel: m.kind === "bot" ? "WebChat" : undefined,
                reasoningDetails: m.thinking || undefined,
              }));
              chatHistory.set(conversationKey, refreshed);
              refreshConversationPanels(body, item);
            } else {
              refreshBtn.title =
                "No messages found — chat site may be on a different page";
              setTimeout(() => {
                refreshBtn.title = "Re-fetch this conversation from webchat";
                refreshBtn.disabled = false;
              }, 2000);
            }
          } catch {
            refreshBtn.title = "Refresh failed";
            setTimeout(() => {
              refreshBtn.title = "Re-fetch this conversation from webchat";
              refreshBtn.disabled = false;
            }, 2000);
          }
        });
        // Re-fetching replaces the stored history, so a read-only body
        // leaves it out.
        if (!readOnly) webchatStatusRow.appendChild(refreshBtn);
      }
    }

    // Interrupted footer — a streamed reply was cut off before completion (e.g.
    // a connectivity drop); the partial content above is preserved. Distinct
    // from the webchat status row above.
    let interruptedRow: HTMLDivElement | null = null;
    if (!isUser && msg.interrupted) {
      interruptedRow = doc.createElement("div") as HTMLDivElement;
      interruptedRow.className = "llm-message-interrupted-row";
      const note = doc.createElement("span") as HTMLSpanElement;
      note.className = "llm-message-interrupted-note";
      note.textContent = `⚠ ${getStreamInterruptionLabel()}`;
      interruptedRow.appendChild(note);
    }

    let outputLimitRow: HTMLDivElement | null = null;
    if (
      !isUser &&
      msg.completionStatus === "incomplete" &&
      msg.completionReason === "output_limit"
    ) {
      outputLimitRow = doc.createElement("div") as HTMLDivElement;
      outputLimitRow.className = "llm-message-interrupted-row";
      const note = doc.createElement("span") as HTMLSpanElement;
      note.className = "llm-message-interrupted-note";
      note.textContent = "⚠ Response reached the model’s output limit";
      outputLimitRow.appendChild(note);

      const originalEntry = getAvailableModelEntries().find(
        (entry) =>
          (msg.modelEntryId && entry.entryId === msg.modelEntryId) ||
          (!msg.modelEntryId &&
            entry.model === msg.modelName &&
            entry.providerLabel === msg.modelProviderLabel),
      );
      const continueButton = doc.createElementNS(
        HTML_NS,
        "button",
      ) as HTMLButtonElement;
      continueButton.type = "button";
      continueButton.className =
        "llm-message-action llm-message-output-limit-continue";
      continueButton.textContent = "Continue";
      const isLatestIncomplete = index === latestAssistantIndex;
      continueButton.disabled =
        !item || !originalEntry || !conversationIsIdle || !isLatestIncomplete;
      continueButton.title = !isLatestIncomplete
        ? "Only the latest response can be continued"
        : originalEntry
          ? "Continue with the original model profile"
          : "The original model profile is no longer available";
      continueButton.addEventListener("click", (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!item || !originalEntry || continueButton.disabled) return;
        const continueReasoning = getSelectedReasoningForItem(
          item.id,
          originalEntry.model,
          originalEntry.apiBase,
          originalEntry.providerProtocol,
          originalEntry.advanced?.profileOverride,
          resolveSelectionSurfaceForBody(body),
        );
        void retryLatestAssistantResponse(
          body,
          item,
          originalEntry.model,
          originalEntry.apiBase,
          originalEntry.apiKey,
          originalEntry.authMode,
          originalEntry.providerProtocol,
          originalEntry.entryId,
          originalEntry.providerLabel,
          continueReasoning,
          originalEntry.advanced,
          undefined,
          undefined,
          undefined,
          undefined,
          { continueIncomplete: true },
        );
      });
      if (!readOnly) outputLimitRow.appendChild(continueButton);
    }

    if (isUser && inlineEditEl) {
      wrapper.appendChild(inlineEditEl);
    } else {
      wrapper.appendChild(bubble);
    }
    wrapper.appendChild(meta);
    if (webchatStatusRow) wrapper.appendChild(webchatStatusRow);
    if (interruptedRow) wrapper.appendChild(interruptedRow);
    if (outputLimitRow) wrapper.appendChild(outputLimitRow);
    const existingTargetedWrapper = targetedMessageWrappers.get(msg);
    if (useTargetedRerender && existingTargetedWrapper) {
      const previousTrace = existingTargetedWrapper.querySelector<HTMLElement>(
        ".llm-agent-activity",
      );
      if (previousTrace) disposeAgentTrace(previousTrace);
      const previousAnswer = existingTargetedWrapper.querySelector<HTMLElement>(
        ".llm-assistant-answer",
      );
      if (previousAnswer) disposeStreamingMarkdown(previousAnswer);
      existingTargetedWrapper
        .querySelectorAll<HTMLElement>(".llm-agent-reasoning-text")
        .forEach((text) => disposeStreamingMarkdown(text));
      const expandedQuoteCards = collectExpandedQuoteCardKeys(
        existingTargetedWrapper,
      );
      // A completed ordinary Chat turn is no longer a streaming view.
      // Do not retain its retired wrapper when a targeted refresh finalizes it.
      const mounted = mountedAssistantViews.get(chatBox);
      if (mounted?.get(msg)?.wrapper === existingTargetedWrapper)
        mounted.delete(msg);
      existingTargetedWrapper.replaceWith(wrapper);
      restoreExpandedQuoteCards(wrapper, expandedQuoteCards);
    } else {
      target.appendChild(wrapper);
    }
    drawnMessageRecords.set(wrapper, {
      message: msg,
      content: snapshotDrawnInput(msg),
      context: messageRenderContext(index, msg),
    });
    if (
      !useTargetedRerender &&
      forkLink &&
      !isUser &&
      Number(msg.timestamp) === forkLink.targetAnchorAssistantTimestamp
    ) {
      const markerWrapper = doc.createElement("div") as HTMLDivElement;
      markerWrapper.className =
        "llm-message-wrapper llm-fork-source-marker-wrapper";
      const markerBubble = doc.createElement("div") as HTMLDivElement;
      markerBubble.className = "llm-bubble";
      renderForkSourceMarkerInto(markerBubble, body, doc, forkLink);
      markerWrapper.appendChild(markerBubble);
      target.appendChild(markerWrapper);
    }
    if (isUser && hasUserContext) {
      wrapper.classList.add("llm-user-context-aligned");
      alignedPromptsDrawn.push(wrapper);
    }
  };

  // A long conversation draws the messages at the reading position (the
  // newest ones, or the ones around a restored scroll anchor) now and the
  // rest on later frames (see progressiveChatRender.ts).
  // Messages [drawnFrom, drawnTo) are in the DOM. The others wait to be
  // drawn until the reader scrolls near them or something needs one of them
  // (see drawWaitingMessages).
  const total = history.length;
  let drawnFrom = 0;
  let drawnTo = total;
  const messageWrapperAt = (index: number): HTMLElement | null => {
    for (const child of Array.from(chatBox.children) as HTMLElement[]) {
      if (child.dataset.messageIndex === `${index}`) return child;
    }
    return null;
  };
  // Older messages go before the first drawn one; newer ones after the
  // last drawn one and its fork marker, before any card that follows.
  const insertionPoint = (
    side: "above" | "below",
  ): { parent: HTMLDivElement; before: ChildNode | null } | null => {
    if (side === "above") {
      const first = messageWrapperAt(drawnFrom);
      return first ? { parent: chatBox, before: first } : null;
    }
    const last = messageWrapperAt(drawnTo - 1);
    if (!last) return null;
    let before = last.nextElementSibling;
    while (before?.classList.contains("llm-fork-source-marker-wrapper")) {
      before = before.nextElementSibling;
    }
    return { parent: chatBox, before };
  };

  const renderMessagesProgressively = (): void => {
    const anchorIndex =
      baselineSnapshot.mode === "manual"
        ? resolveAnchorMessageIndex(history, baselineSnapshot.anchor)
        : -1;
    const firstPassRange = planProgressiveChatRenderRange({
      total,
      allowed:
        !panelExtensions?.afterRender &&
        !panelExtensions?.readOnly &&
        !panelExtensions?.sideChat,
      scrollMode: baselineSnapshot.mode,
      anchorIndex,
      requiredIndices: panelEditIndex >= 0 ? [panelEditIndex] : [],
    });
    const firstPass = doc.createDocumentFragment();
    for (
      let index = firstPassRange.start;
      index < firstPassRange.end;
      index += 1
    ) {
      renderMessageInto(index, history[index], firstPass);
    }
    chatBox.appendChild(firstPass);
    drawnFrom = firstPassRange.start;
    drawnTo = firstPassRange.end;
    if (drawnFrom <= 0 && drawnTo >= total) return;
    const drawRange = (from: number, to: number, side: "above" | "below") => {
      const point = insertionPoint(side);
      if (!point) return false;
      const fragment = doc.createDocumentFragment();
      for (let index = from; index < to; index += 1) {
        renderMessageInto(index, history[index], fragment);
      }
      point.parent.insertBefore(fragment, point.before);
      return true;
    };
    // The first paint has two viewports of messages on each side of the
    // reading position (the bottom, or the restored anchor), so the position
    // lands exactly and a short scroll never reaches an edge before the
    // next frame adds more.
    const readingTop = (): number | null => {
      if (anchorIndex < 0) return null;
      const anchor = messageWrapperAt(anchorIndex);
      return anchor ? anchor.getBoundingClientRect().top : null;
    };
    const heightAbove = (): number => {
      const first = messageWrapperAt(drawnFrom);
      const top = readingTop();
      if (!first) return Number.POSITIVE_INFINITY;
      if (top === null) return chatBox.scrollHeight;
      return top - first.getBoundingClientRect().top;
    };
    const heightBelow = (): number => {
      const last = messageWrapperAt(drawnTo - 1);
      const top = readingTop();
      if (!last || top === null) return Number.POSITIVE_INFINITY;
      return last.getBoundingClientRect().bottom - top;
    };
    const wanted = () => chatBox.clientHeight * 2;
    while (
      drawnTo < total &&
      chatBox.clientHeight > 0 &&
      heightBelow() < wanted()
    ) {
      const to = Math.min(total, drawnTo + PROGRESSIVE_CHAT_RENDER_FILL_STEP);
      if (!drawRange(drawnTo, to, "below")) break;
      drawnTo = to;
    }
    while (
      drawnFrom > 0 &&
      chatBox.clientHeight > 0 &&
      heightAbove() < wanted()
    ) {
      const from = Math.max(0, drawnFrom - PROGRESSIVE_CHAT_RENDER_FILL_STEP);
      if (!drawRange(from, drawnFrom, "above")) break;
      drawnFrom = from;
    }
    drawWaitingMessages();
  };

  /**
   * Draws the messages outside [drawnFrom, drawnTo) as the reader scrolls
   * within two viewports of them, a frame's budget at a time; every one at
   * once when something needs them (flushPendingChatRender: the turn rail,
   * "Show in answer"). Drawing a long answer costs a frame or more, so
   * drawing them all on later frames kept Zotero busy for seconds after a
   * long chat opened, for messages the reader had not scrolled to.
   */
  const drawWaitingMessages = (): void => {
    if (drawnFrom <= 0 && drawnTo >= total) return;
    const win = doc.defaultView;
    const now = () => win?.performance?.now?.() ?? Date.now();
    const rawHistoryAtRender = rawHistory;
    const rawLengthAtRender = rawHistory.length;
    const waiting = new Set<Message>([
      ...history.slice(0, drawnFrom),
      ...history.slice(drawnTo),
    ]);
    let frameHandle: number | null = null;
    let done = false;
    const stop = () => {
      done = true;
      if (frameHandle !== null) win?.cancelAnimationFrame(frameHandle);
      frameHandle = null;
      waiting.clear();
      chatBox.removeEventListener("scroll", schedule);
      clearPendingChatRender(chatBox, pending);
    };
    const reach = () => chatBox.clientHeight * 2;
    const nearDrawnTop = () => drawnFrom > 0 && chatBox.scrollTop < reach();
    const nearDrawnBottom = () =>
      drawnTo < total &&
      chatBox.scrollHeight - chatBox.clientHeight - chatBox.scrollTop < reach();
    const isStillShown = () =>
      isLivePanelBody(chatBox) &&
      Number(panelRoot?.dataset.itemId || 0) === conversationKey;
    // `all`: draw every waiting message, wherever the reader is.
    const drawWaiting = (budgetMs: number, all: boolean) => {
      frameHandle = null;
      if (done) return;
      if (
        !isStillShown() ||
        chatHistory.get(conversationKey) !== rawHistoryAtRender ||
        rawHistoryAtRender.length !== rawLengthAtRender
      ) {
        // The history changed under the waiting messages without a full
        // render of this panel; draw it again from the current history.
        const redraw = isStillShown();
        stop();
        if (redraw) refreshChat(body, item);
        return;
      }
      const drawBelow = drawnTo < total && (all || nearDrawnBottom());
      const drawAbove = drawnFrom > 0 && (all || nearDrawnTop());
      if (!drawBelow && !drawAbove) return;
      conversationIsIdle = !history.some((m) => m.streaming);
      const started = now();
      const overBudget = () => now() - started >= budgetMs;
      let inserted = true;
      const firstPromptDrawn = alignedPromptsDrawn.length;
      withScrollGuard(chatBox, conversationKey, () => {
        // Newer messages first: the end of the conversation is where new
        // turns and their cards arrive.
        if (drawBelow) {
          const point = insertionPoint("below");
          if (!point) {
            inserted = false;
            return;
          }
          const fragment = doc.createDocumentFragment();
          let to = drawnTo;
          do {
            renderMessageInto(to, history[to], fragment);
            waiting.delete(history[to]);
            to += 1;
          } while (to < total && !overBudget());
          // A render started while these were built owns the box now.
          if (
            done ||
            (point.before && point.before.parentNode !== point.parent)
          ) {
            inserted = false;
            return;
          }
          point.parent.insertBefore(fragment, point.before);
          drawnTo = to;
        }
        if (drawAbove && !overBudget()) {
          const point = insertionPoint("above");
          if (!point) {
            inserted = false;
            return;
          }
          const fragment = doc.createDocumentFragment();
          let from = drawnFrom;
          do {
            from -= 1;
            const messageNodes = doc.createDocumentFragment();
            renderMessageInto(from, history[from], messageNodes);
            fragment.insertBefore(messageNodes, fragment.firstChild);
            waiting.delete(history[from]);
          } while (from > 0 && !overBudget());
          if (
            done ||
            (point.before && point.before.parentNode !== point.parent)
          ) {
            inserted = false;
            return;
          }
          point.parent.insertBefore(fragment, point.before);
          drawnFrom = from;
        }
        syncUserContextAlignmentWidths(
          body,
          alignedPromptsDrawn.slice(firstPromptDrawn),
        );
      });
      if (!inserted) {
        stop();
        return;
      }
      if (drawnFrom > 0 || drawnTo < total) {
        schedule();
        return;
      }
      stop();
      syncConversationTurnNavigator(body, history, { conversationKey });
    };
    const schedule = () => {
      if (done || frameHandle !== null) return;
      if (win?.requestAnimationFrame) {
        frameHandle = win.requestAnimationFrame(() =>
          drawWaiting(PROGRESSIVE_CHAT_RENDER_FRAME_BUDGET_MS, false),
        );
      } else {
        drawWaiting(Number.POSITIVE_INFINITY, false);
      }
    };
    const pending: PendingChatRender = {
      conversationKey,
      isPending: (message) => waiting.has(message as Message),
      flush: () => {
        if (done) return;
        if (frameHandle !== null) win?.cancelAnimationFrame(frameHandle);
        frameHandle = null;
        drawWaiting(Number.POSITIVE_INFINITY, true);
      },
      cancel: stop,
    };
    setPendingChatRender(chatBox, pending);
    chatBox.addEventListener("scroll", schedule, { passive: true });
    schedule();
  };

  if (useTargetedRerender) {
    for (const [index, msg] of history.entries()) {
      if (targetedMessageWrappers.has(msg)) {
        renderMessageInto(index, msg, chatBox);
      }
    }
  } else if (kept.wrappers.length) {
    drawnFrom = kept.first;
    const fragment = doc.createDocumentFragment();
    for (
      let index = kept.first + kept.wrappers.length;
      index < total;
      index += 1
    ) {
      renderMessageInto(index, history[index], fragment);
    }
    chatBox.appendChild(fragment);
    // Older messages the reader has not scrolled to stay waiting.
    drawWaitingMessages();
    syncEarlierMessagesLine(chatBox, conversationKey);
  } else {
    renderMessagesProgressively();
    // A full render emptied the box; the staged render adds older messages
    // after the line, before the first drawn one.
    syncEarlierMessagesLine(chatBox, conversationKey);
  }

  syncTaskProgressPanel(body);
  syncUserContextAlignmentWidths(body, alignedPromptsDrawn);
  syncConversationTurnNavigator(body, history, {
    conversationKey,
    targetedMessages: useTargetedRerender ? requestedRerenders : undefined,
  });

  restoreChatScrollAfterRender(conversationKey, chatBox, baselineSnapshot);
}

export function refreshConversationPanels(
  primaryBody: Element,
  primaryItem?: Zotero.Item | null,
  options: {
    includeChat?: boolean;
    includePanelState?: boolean;
    chatOptions?: RefreshChatOptions;
  } = {},
): void {
  const {
    includeChat = true,
    includePanelState = false,
    chatOptions,
  } = options;
  if (!primaryItem) {
    if (includeChat) {
      refreshChat(primaryBody, primaryItem, chatOptions);
    }
    if (includePanelState) {
      activeContextPanelStateSync.get(primaryBody)?.();
    }
    return;
  }

  const conversationKey = getConversationKey(primaryItem);
  const refreshedPanels = new Set<Element>();
  const refreshOne = (body: Element, item: Zotero.Item) => {
    // A closed sending window is skipped (the loop below unregisters it);
    // the panels that remain still get every chunk and the final answer.
    if (!isLivePanelBody(body)) return;
    if (!isPanelConversationCurrent(body, item)) return;
    const chatBox = body.querySelector(
      "#llm-chat-box",
    ) as HTMLDivElement | null;
    if (includeChat && !chatBox) return;
    const syncPanelState = activeContextPanelStateSync.get(body);
    const updatePanel = () => {
      if (includeChat) {
        refreshChat(body, item, chatOptions);
      }
      if (includePanelState && syncPanelState) {
        // Panel-state refreshes can run on a later frame, outside the event's
        // scroll guard. Resizing the composer and rebuilding previews must
        // preserve this viewport's reading position too, including mirrors.
        withScrollGuard(chatBox, conversationKey, syncPanelState);
      }
    };
    updatePanel();
    refreshedPanels.add(body);
  };

  refreshOne(primaryBody, primaryItem);

  for (const [body, getItem] of activeContextPanels.entries()) {
    if (!isLivePanelBody(body)) {
      unregisterContextPanel(body);
      continue;
    }
    if (refreshedPanels.has(body)) continue;
    const item = getItem();
    if (!item) continue;
    if (getConversationKey(item) !== conversationKey) continue;
    refreshOne(body, item);
  }
}
