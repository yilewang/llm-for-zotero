import { appLogger } from "../../../../core/logging";
import { getWorkflowTestConversationOpenFailure } from "../../workflowTestHooks";
import { createElement } from "../../../../utils/domHelpers";
import { t } from "../../../../utils/i18n";
import { createHistoryActivityIndicator } from "../../historyActivity";
import type { ConversationSystem } from "../../../../shared/types";
import {
  assertNeverConversationSystem,
  isRuntimeConversationSystem as isRuntimeSystem,
} from "../../../../core/conversations/conversationSystems";
import { isEphemeralConversationKey } from "../../../../shared/conversationKeySpace";
import { isConversationKeyForKind } from "../../../../shared/conversationKeySpace";
import {
  loadTruncatedConversationIndexMatches,
  type ConversationSearchIndexMatch,
  type ConversationSearchIndexResult,
} from "../../../../shared/conversationSearchIndex";
import { searchPastConversationIndexBySystem } from "../../../../services/pastConversations/pastConversationSearch";
import {
  conversationRepository,
  type ConversationCatalogEntry,
} from "../../../../core/conversations/repository";
import { resolveFreshConversationDraft } from "../../freshConversationDraft";
import { provisionDefaultPaperConversation } from "../../conversationProvisioning";
import { resolveWebChatSessionConversation } from "../../webchatSessionConversation";
import {
  evaluateConversationForkEligibility,
  type ConversationForkEligibilityReason,
} from "../../../../core/conversations/forkEligibility";
import {
  buildDefaultUpstreamGlobalConversationKey,
  GLOBAL_CONVERSATION_KEY_BASE,
  GLOBAL_HISTORY_LIMIT,
  PERSISTED_HISTORY_LIMIT,
  isUpstreamGlobalConversationKey,
} from "../../constants";
import {
  chatHistory,
  conversationForkLinks,
  loadedConversationKeys,
  webChatIsolatedConversationKeys,
  webChatSessionConversationKeys,
  setForkSourceNavigationRunner,
  isRequestPending,
} from "../../state";
import {
  recordConversationForkLink,
  type ConversationForkLink,
} from "../../../../shared/conversationForkLinks";
import { setStatus } from "../../textUtils";
import {
  positionMenuBelowButton,
  positionMenuAtPointer,
} from "../../menuPositioning";
import { renderShortcuts } from "../../shortcuts";
import {
  canIsolateConversationForWebChat,
  ensureConversationLoaded,
  getConversationKey,
  persistSeededConversationMessages,
} from "../../chat";
import type { StoredChatMessage } from "../../../../utils/chatStore";
import { storeSeededConversation } from "../../seededConversation";
import {
  countAllConversationHistory,
  loadAllConversationHistory,
  toUpstreamHistoryRowShape,
} from "../../historyLoader";
import {
  countAllRuntimeConversationHistory,
  loadAllRuntimeConversationHistory,
  toRuntimeConversationHistoryEntry,
} from "../../../../core/conversations/runtimeHistory";
import {
  isUnifiedHistoryRowListed,
  HISTORY_PAGE_SIZE,
  listUnifiedHistoryEntries,
  historyPageReadLimit,
  takeHistoryPage,
  withActiveHistoryRow,
  type HistoryPage,
} from "../../unifiedHistorySource";
import { createHistoryShowMoreRow } from "../../historyShowMoreRow";
import { touchClaudeConversation } from "../../../../claudeCode/runtime";
import {
  createRuntimeGlobalPortalItem,
  createRuntimePaperPortalItem,
} from "../../../../services/context/runtimePortalItems";
import {
  createGlobalPortalItem,
  createPaperPortalItem,
  resolveConversationBaseItem,
  resolveDisplayConversationKind,
  resolveShortcutMode,
} from "../../portalScope";
import { replaceOwnerAttachmentRefs } from "../../../../utils/attachmentRefStore";
import {
  collectAttachmentHashesFromMessages,
  filterMessagesInPendingTurns,
  findTurnPairByTimestamps,
} from "../../turnMessageUtils";
import { getLockedGlobalConversationKey } from "../../prefHelpers";
import {
  isTornSurface,
  recall,
  recallActive,
  remember,
} from "../../conversationSelection";
import type { AgentRuntime } from "../../../../agent/runtime";
import { clearActiveConversationForPendingDeletion } from "../../conversationDeletionActivation";
import {
  createSerializedConversationDeletionEventQueue,
  resolveConversationDeletionSurfaceAction,
  type ConversationDeletionSurfaceSnapshot,
} from "../../conversationDeletionSurfaceSync";
import { forgetRecentlyDeletedConversation } from "../../../../core/conversations/recentlyDeletedConversations";
import {
  commitConversationRename,
  markCommittedConversationDeletionTombstone,
  queueWitnessedConversationDeletion,
  shouldSeedConversationCatalogEntry,
} from "../../conversationLifecycle";
import {
  pendingDeletionStore,
  type PendingConversationDeletionEntry,
  type PendingDeletionEvent,
} from "../../../../core/conversations/pendingDeletionStore";
import { getConversationWriteGeneration } from "../../../../shared/conversationWriteFence";
import { getRegisteredConversationScope } from "../../../../shared/conversationRegistry";
import {
  formatGlobalHistoryTimestamp,
  formatHistoryRowDisplayTitle,
  formatHistoryPaperScopeLabel,
  getHistoryEntryLabelType,
  getHistoryRowRuntimeLabel,
  groupHistoryEntriesByDay,
  isOrphanHistoryEntry,
  maybeSelectPaperHistoryTarget,
  normalizeHistoryPaperItemID,
  normalizeConversationTitleSeed,
  normalizeHistoryTitle,
  resolveHistoryEntryPaperBaseItem,
  resolveHistoryEntryPaperDisplayMetadata,
  resolveHistoryEntrySourceState,
  resolvePaperHistoryNavigationDecision,
  type ConversationHistoryEntry,
  type HistoryPaperPaneSelector,
  type HistorySwitchTarget,
} from "./conversationHistoryController";
import {
  appendHistorySearchHighlightedText,
  buildHistorySearchResults,
  createHistorySearchDocument,
  createHistorySearchDocumentFingerprint,
  normalizeHistorySearchQuery,
  tokenizeHistorySearchQuery,
  type HistorySearchDocument,
  type HistorySearchResult,
} from "./historySearchController";
import { createHistorySearchPopupController } from "./historySearchPopupController";
import { collapseDuplicateReusableConversationDrafts } from "../../standaloneConversationResolution";
import { showConversationRenameDialog } from "../../conversationRenameDialog";
import {
  isConversationRenameEligible,
  type ConversationRenameIdentity,
} from "../../conversationRenameEligibility";
import { primeHistoryNavigationMode } from "../../historyNavigationModeSync";
import {
  resolveSidebarChatModeTabAction,
  resolveSidebarChatModeToggleState,
  type SidebarChatModeTab,
} from "../../sidebarChatModeToggle";
import { installSidebarModeSwitch } from "../../sidebarModeSwitch";
import { endInlineEdit } from "../../inlineEditState";
import { subscribeConversationCatalogChanges } from "../../../../core/conversations/conversationCatalogEvents";
import { resolveChatFamilyItemID } from "../../../../services/notes/scope";
import {
  createCatalogReloadScheduler,
  watchChatPanelShown,
} from "../../historyCatalogReload";
import { isShownOnScreen } from "../../shownOnScreen";
import {
  canCommitPanelConversation,
  capturePanelOperationLease,
  isPanelHostCompatibleWithPaper,
  isPanelOperationLeaseCurrent,
  requireCurrentPanelOwnership,
  resolveSelectionSurfaceForBody,
} from "../../panelHostOwnership";

type HistorySearchIndexFallbackStatus = Pick<
  ConversationSearchIndexResult,
  "catalogRowCount" | "matches" | "status"
>;

export function shouldFallbackToLoadedConversationHistorySearch(
  indexed: HistorySearchIndexFallbackStatus,
): boolean {
  if (indexed.status === "unavailable" || indexed.status === "stale") {
    return true;
  }
  return (
    indexed.matches.length === 0 &&
    indexed.catalogRowCount > 0 &&
    indexed.status !== "ready"
  );
}

type StatusLevel = "ready" | "warning" | "error";

const pendingDeletionSubscriptionsByBody = new WeakMap<Element, () => void>();
const catalogChangeSubscriptionsByBody = new WeakMap<Element, () => void>();

// Conversations a surface gave up because a deletion was queued, keyed by
// pending-deletion entry id. Kept on the body (not the controller) so a panel
// rebuild inside the same window still knows where to put the user back.
const surrenderedDeletionTargetsByBody = new WeakMap<
  Element,
  Map<string, HistorySwitchTarget>
>();

export function disposePendingDeletionSubscriptionForBody(body: Element): void {
  const unsubscribe = pendingDeletionSubscriptionsByBody.get(body);
  if (unsubscribe) {
    unsubscribe();
    pendingDeletionSubscriptionsByBody.delete(body);
  }
}

export function disposeConversationCatalogSubscriptionForBody(
  body: Element,
): void {
  const unsubscribe = catalogChangeSubscriptionsByBody.get(body);
  if (unsubscribe) {
    unsubscribe();
    catalogChangeSubscriptionsByBody.delete(body);
  }
}

type CachedHistorySearchDocument = {
  fingerprint: string;
  document: HistorySearchDocument;
};
type PendingHistorySearchDocumentTask = {
  fingerprint: string;
  task: Promise<HistorySearchDocument>;
};
type CreateConversationOptions = {
  forceFresh?: boolean;
  excludeConversationKey?: number;
};
type ForkTurnTarget = {
  item: Zotero.Item;
  conversationKey: number;
  userTimestamp: number;
  assistantTimestamp: number;
  userMessageID?: number;
  assistantMessageID?: number;
};

/**
 * A history row to open in another runtime. The panel switches its runtime
 * and opens this conversation directly, without loading the runtime's
 * remembered conversation first.
 */
export type RuntimeHistoryTarget = {
  kind: "paper" | "global";
  conversationKey: number;
  /** A paper chat's paper; the panel's current paper when absent. */
  paperItem?: Zotero.Item | null;
  /** The catalog may file the chat under this paper item (an attachment). */
  allowedCatalogPaperItemID?: number;
};

export type HistoryLifecycleControllerDeps = {
  body: Element;
  inputBox: HTMLTextAreaElement;
  panelRoot: HTMLElement;
  status: HTMLElement | null;
  historyBar: HTMLElement | null;
  titleStatic: HTMLElement | null;
  historyNewBtn: HTMLButtonElement | null;
  historyNewMenu: HTMLDivElement | null;
  historyNewOpenBtn: HTMLButtonElement | null;
  historyNewPaperBtn: HTMLButtonElement | null;
  historyToggleBtn: HTMLButtonElement | null;
  historyMenu: HTMLDivElement | null;
  historyRowMenu: HTMLDivElement | null;
  historyRowRenameBtn: HTMLButtonElement | null;
  historyUndo: HTMLElement | null;
  historyUndoText: HTMLElement | null;
  historyUndoBtn: HTMLButtonElement | null;
  topToast: HTMLElement | null;
  paperChatTabBtn: HTMLButtonElement | null;
  libraryChatTabBtn: HTMLButtonElement | null;
  /** The Stacked layout's mode chip; it picks through the tabs' path. */
  modeSwitch: HTMLElement | null;
  getItem: () => Zotero.Item | null;
  setItem: (item: Zotero.Item | null) => boolean | void;
  getBasePaperItem: () => Zotero.Item | null;
  setBasePaperItem: (item: Zotero.Item | null) => boolean | void;
  getConversationSystem: () => ConversationSystem;
  isClaudeConversationSystem: () => boolean;
  isCodexConversationSystem: () => boolean;
  isRuntimeConversationSystem: () => boolean;
  isNoteSession: () => boolean;
  isGlobalMode: () => boolean;
  isPaperMode: () => boolean;
  isWebChatMode: () => boolean;
  getCurrentLibraryID: () => number;
  resolveCurrentPaperBaseItem: () => Zotero.Item | null;
  getManualPaperContextsForItem: (itemId: number, auto: any) => any[];
  resolveAutoLoadedPaperContext: () => any;
  refreshAutoLoadedPaperContextForCurrentItem: () => void;
  persistDraftInputForCurrentConversation: (options?: {
    resize?: boolean;
  }) => void;
  restoreDraftInputForCurrentConversation: () => void;
  syncConversationIdentity: () => void;
  syncQueuedFollowUpRegistration: () => void;
  updateRuntimeModeButton: () => void;
  refreshChatPreservingScroll: () => void;
  /** Draws only this panel's chat, not the other panels showing it. */
  refreshOwnChatPreservingScroll: () => void;
  resetComposePreviewUI: () => void;
  updateModelButton: () => void;
  updateReasoningButton: () => void;
  updatePaperPreviewPreservingScroll: () => void;
  clearForcedSkill: () => void;
  closePaperPicker: () => void;
  closePromptMenu: () => void;
  closeResponseMenu: () => void;
  closeRetryModelMenu: () => void;
  closeExportMenu: () => void;
  closeHistoryRowMenu: () => void;
  closeHistoryNewMenu: () => void;
  closeHistoryMenu: () => void;
  isHistoryMenuOpen: () => boolean;
  isHistoryNewMenuOpen: () => boolean;
  runWithChatScrollGuard: (fn: () => void) => void;
  clearSelectedImageState: (itemId: number) => void;
  clearSelectedFileState: (itemId: number) => void;
  clearSelectedTextState: (itemId: number) => void;
  clearDraftInputState: (itemId: number) => void;
  clearTransientComposeStateForItem: (itemId: number) => void;
  scheduleAttachmentGc: () => void;
  notifyConversationHistoryChanged: () => void;
  renderWebChatHistoryMenu: () => Promise<void>;
  closeModelMenu: () => void;
  closeReasoningMenu: () => void;
  closeSlashMenu: () => void;
  getSelectedModelInfo: () => {
    selectedEntryId: string;
    selectedEntry: { authMode?: string; entryId?: string } | null;
    currentModel: string;
  };
  markNextWebChatSendAsNewChat: () => void;
  primeFreshWebChatPaperChipState: () => void;
  /**
   * Moves the panel (in WebChat) to the paper's own WebChat session; leaves
   * WebChat if there is none.
   */
  moveToOwnWebChatSession: () => Promise<void>;
  updateImagePreviewPreservingScroll: () => void;
  switchConversationSystem: (
    nextSystem: ConversationSystem,
    options?: { forceFresh?: boolean },
  ) => Promise<boolean | void>;
  /** The runtimes whose chats this panel's history lists. */
  getHistorySystems: () => ConversationSystem[];
  /** True while the panel switches its runtime (badge, header, or row). */
  isRuntimeSystemSwitchInFlight: () => boolean;
  /**
   * Switches the panel to `system` and opens `target` in it, inside the
   * runtime-switch guard. Resolves false when the switch was refused.
   */
  openHistoryEntryInSystem: (
    system: ConversationSystem,
    target: RuntimeHistoryTarget,
  ) => Promise<boolean>;
  /**
   * Saves `system` as this surface's runtime choice, for a panel that is
   * about to be rebuilt for another paper. Returns a function that puts the
   * previous choice back.
   */
  setSurfaceConversationSystem: (system: ConversationSystem) => () => void;
  runExplicitNewChatAction?: (action: () => Promise<void>) => Promise<void>;
  setActiveEditSession: (value: any) => void;
  getCoreAgentRuntime: () => AgentRuntime | Promise<AgentRuntime>;
  clearPendingRequestForConversation?: (conversationKey: number) => void;
  clearAgentToolCaches?: (conversationKey: number) => void;
  clearAgentConversationState?: (conversationKey: number) => Promise<void>;
  setStatusMessage?: (message: string, level: StatusLevel) => void;
  log: (message: string, ...args: unknown[]) => void;
};

export function createHistoryLifecycleController(
  deps: HistoryLifecycleControllerDeps,
) {
  let item = deps.getItem();
  const syncStateFromDeps = () => {
    item = deps.getItem();
  };
  const setCurrentItem = (nextItem: Zotero.Item | null): boolean => {
    if (deps.setItem(nextItem) === false) return false;
    item = nextItem;
    return true;
  };
  const setBasePaperItem = (nextItem: Zotero.Item | null): boolean => {
    if (deps.setBasePaperItem(nextItem) === false) return false;
    return true;
  };
  const captureOwnedPanelOperation = (
    operation: string,
    allowEmpty = false,
  ) => {
    if (
      (!item && !allowEmpty) ||
      !requireCurrentPanelOwnership(deps.body, item, operation)
    ) {
      return null;
    }
    const lease = capturePanelOperationLease(deps.body);
    return lease ? { item, lease } : null;
  };
  const isOwnedPanelOperationCurrent = (
    ownership: ReturnType<typeof captureOwnedPanelOperation>,
    operation: string,
  ): boolean =>
    Boolean(
      ownership &&
      isPanelOperationLeaseCurrent(ownership.lease) &&
      requireCurrentPanelOwnership(deps.body, ownership.item, operation),
    );
  const getForkEligibilityStatusMessage = (
    reason?: ConversationForkEligibilityReason,
  ): string => {
    switch (reason) {
      case "pending_response":
        return t("Wait for the current response to finish before forking");
      case "claude_code":
        return t("Fork is not supported for Claude Code conversations");
      case "codex_older_turn":
        return t("Codex fork is only supported for the latest response");
      case "missing_provider_session":
        return t(
          "Cannot fork this Codex conversation because it has no native thread",
        );
      case "webchat":
      case "compact_marker":
      case "unsupported_system":
        return t("Fork is not supported for this conversation type yet");
      case "invalid_turn":
      default:
        return t("No forkable turn found");
    }
  };
  const getForkEligibilityStatusLevel = (
    reason?: ConversationForkEligibilityReason,
  ): StatusLevel => {
    return reason === "invalid_turn" || reason === "missing_provider_session"
      ? "error"
      : "warning";
  };
  const normalizeCreateConversationOptions = (
    options: boolean | CreateConversationOptions | undefined,
  ): Required<CreateConversationOptions> => {
    if (typeof options === "boolean") {
      return { forceFresh: options, excludeConversationKey: 0 };
    }
    return {
      forceFresh: Boolean(options?.forceFresh),
      excludeConversationKey:
        Number.isFinite(options?.excludeConversationKey) &&
        Number(options?.excludeConversationKey) > 0
          ? Math.floor(Number(options?.excludeConversationKey))
          : 0,
    };
  };
  const {
    body,
    inputBox,
    panelRoot,
    status,
    historyBar,
    titleStatic,
    historyNewBtn,
    historyNewOpenBtn,
    historyNewPaperBtn,
    historyToggleBtn,
    historyMenu,
    historyRowMenu,
    historyRowRenameBtn,
    historyUndo,
    historyUndoText,
    historyUndoBtn,
    topToast,
    paperChatTabBtn,
    libraryChatTabBtn,
    modeSwitch,
  } = deps;
  // This panel's selection surface: the standalone window's own slots, or the
  // ones every sidebar panel shares (see conversationSelection.ts).
  const selectionSurface = () => resolveSelectionSurfaceForBody(body);
  const getConversationSystem = deps.getConversationSystem;
  const isClaudeConversationSystem = deps.isClaudeConversationSystem;
  const isCodexConversationSystem = deps.isCodexConversationSystem;
  const isNoteSession = deps.isNoteSession;
  const isGlobalMode = deps.isGlobalMode;
  const isWebChatMode = deps.isWebChatMode;
  const getCurrentLibraryID = deps.getCurrentLibraryID;
  const resolveCurrentPaperBaseItem = deps.resolveCurrentPaperBaseItem;
  const refreshAutoLoadedPaperContextForCurrentItem =
    deps.refreshAutoLoadedPaperContextForCurrentItem;
  const persistDraftInputForCurrentConversation =
    deps.persistDraftInputForCurrentConversation;
  const restoreDraftInputForCurrentConversation =
    deps.restoreDraftInputForCurrentConversation;
  const syncConversationIdentity = deps.syncConversationIdentity;
  const refreshChatPreservingScroll = deps.refreshChatPreservingScroll;
  const refreshOwnChatPreservingScroll = deps.refreshOwnChatPreservingScroll;
  /** The history a switch target already had in memory, if loaded. */
  const captureLoadedHistory = (conversationKey: number) =>
    loadedConversationKeys.has(conversationKey)
      ? chatHistory.get(conversationKey)
      : undefined;
  /**
   * Draws the chat after a switch. Other panels showing the conversation
   * already show this history unless the load replaced it, so a switch to a
   * loaded conversation draws only this panel.
   */
  const refreshChatAfterSwitchLoad = (
    conversationKeyBefore: number,
    historyBefore: unknown,
  ) => {
    const conversationKey = getConversationKey(item as Zotero.Item);
    if (
      historyBefore &&
      conversationKey === conversationKeyBefore &&
      chatHistory.get(conversationKey) === historyBefore
    ) {
      refreshOwnChatPreservingScroll();
    } else {
      refreshChatPreservingScroll();
    }
  };
  const resetComposePreviewUI = deps.resetComposePreviewUI;
  const updateModelButton = deps.updateModelButton;
  const updateReasoningButton = deps.updateReasoningButton;
  const clearForcedSkill = deps.clearForcedSkill;
  const closePaperPicker = deps.closePaperPicker;
  const closePromptMenu = deps.closePromptMenu;
  const closeResponseMenu = deps.closeResponseMenu;
  const closeRetryModelMenu = deps.closeRetryModelMenu;
  const closeExportMenu = deps.closeExportMenu;
  let historyRowMenuTarget: {
    kind: "paper" | "global";
    conversationKey: number;
  } | null = null;
  const resetHistorySearchState = () => {
    cancelHistorySearchDebounce();
    historySearchLoadSeq += 1;
    historySearchQuery = "";
    historySearchExpanded = false;
    historySearchLoading = false;
    historySearchEntries = [];
    historySearchResultsByKey = new Map();
  };
  const closeHistoryRowMenu = () => {
    deps.closeHistoryRowMenu();
    historyRowMenuTarget = null;
  };
  const closeHistoryNewMenu = deps.closeHistoryNewMenu;
  const closeHistoryMenu = () => {
    deps.closeHistoryMenu();
  };
  const isHistoryMenuOpen = deps.isHistoryMenuOpen;
  const clearTransientComposeStateForItem =
    deps.clearTransientComposeStateForItem;
  const notifyConversationHistoryChanged =
    deps.notifyConversationHistoryChanged;
  const renderWebChatHistoryMenu = deps.renderWebChatHistoryMenu;
  const closeModelMenu = deps.closeModelMenu;
  const closeReasoningMenu = deps.closeReasoningMenu;
  const closeSlashMenu = deps.closeSlashMenu;
  const getSelectedModelInfo = deps.getSelectedModelInfo;
  const markNextWebChatSendAsNewChat = deps.markNextWebChatSendAsNewChat;
  const primeFreshWebChatPaperChipState = deps.primeFreshWebChatPaperChipState;
  const updateImagePreviewPreservingScroll =
    deps.updateImagePreviewPreservingScroll;
  const setActiveEditSession = deps.setActiveEditSession;
  const ensureConversationCatalogEntry = async (params: {
    system: ConversationSystem;
    conversationKey: number;
    libraryID: number;
    kind: "global" | "paper";
    paperItemID?: number;
    title?: string;
  }) => {
    return conversationRepository.ensureCatalogEntry({
      system: params.system,
      conversationKey: params.conversationKey,
      libraryID: params.libraryID,
      kind: params.kind,
      paperItemID: params.paperItemID,
      title: params.title || "",
    });
  };
  // Ambient "keep the mounted conversation listed" seeding. A conversation
  // queued for deletion — or one whose deletion just committed — must never be
  // seeded back: for a global portal item item.id IS the conversation key, so
  // any second panel still mounted on the doomed key would INSERT OR IGNORE a
  // bare row and the chat would reappear as an empty "New chat". Deliberate
  // navigation uses ensureConversationCatalogEntry and lifts the tombstone.
  const ensureActiveConversationCatalogEntry = async (params: {
    system: ConversationSystem;
    conversationKey: number;
    libraryID: number;
    kind: "global" | "paper";
    paperItemID?: number;
  }) => {
    if (!(await shouldSeedConversationCatalogEntry(params))) return null;
    return ensureConversationCatalogEntry(params);
  };
  const touchEmptyDraftActivity = async (
    conversationKey: number,
    kind: "global" | "paper",
  ): Promise<void> => {
    const normalizedKey = Number.isFinite(conversationKey)
      ? Math.floor(conversationKey)
      : 0;
    if (normalizedKey <= 0) return;
    const now = Date.now();
    await conversationRepository.touchEmptyCatalogActivity({
      system: getConversationSystem(),
      conversationKey: normalizedKey,
      kind,
      timestamp: now,
    });
  };
  let latestConversationHistory: ConversationHistoryEntry[] = [];
  // The History menu reads (and each reload re-reads) only the chats it
  // shows: one page when it opens, one more per "Show older chats".
  // `historyPageRemaining` is how many it leaves out; `historyPageScope`
  // names the list the limit belongs to, so another paper or the other tab
  // starts again at one page.
  let historyPageLimit = HISTORY_PAGE_SIZE;
  let historyPageRemaining = 0;
  let historyPageScope = "";
  let explicitNewChatInFlight = false;

  let historySearchQuery = "";
  let historySearchDebounceTimer: number | null = null;
  let historySearchExpanded = false;
  let historySearchLoading = false;
  let historySearchEntries: ConversationHistoryEntry[] = [];
  let historySearchResultsByKey = new Map<number, HistorySearchResult>();
  let historySearchLoadSeq = 0;
  const historySearchDocumentCache = new Map<
    number,
    CachedHistorySearchDocument
  >();
  const historySearchDocumentTasks = new Map<
    number,
    PendingHistorySearchDocumentTask
  >();
  const historySearchDocumentCacheLimit = Math.max(GLOBAL_HISTORY_LIMIT, 200);
  let globalHistoryLoadSeq = 0;
  const TOP_TOAST_TIMEOUT_MS = 2600;
  let topToastTimer: number | null = null;

  const getWindowTimeout = (fn: () => void, delayMs: number): number => {
    const win = body.ownerDocument?.defaultView;
    if (win) return win.setTimeout(fn, delayMs);
    return (setTimeout(fn, delayMs) as unknown as number) || 0;
  };

  const clearWindowTimeout = (timeoutId: number | null) => {
    if (!Number.isFinite(timeoutId)) return;
    const win = body.ownerDocument?.defaultView;
    if (win) {
      win.clearTimeout(timeoutId as number);
      return;
    }
    clearTimeout(timeoutId as unknown as ReturnType<typeof setTimeout>);
  };

  const hideHistoryUndoToast = () => {
    if (historyUndo) historyUndo.style.display = "none";
    if (historyUndoText) historyUndoText.textContent = "";
  };

  const showHistoryUndoToast = () => {
    if (!historyUndo || !historyUndoText) return;
    historyUndoText.textContent = `Conversation deleted — Undo`;
    historyUndo.style.display = "flex";
  };

  const showTurnUndoToast = () => {
    if (!historyUndo || !historyUndoText) return;
    historyUndoText.textContent = t("Deleted one turn");
    historyUndo.style.display = "flex";
  };

  const showTopToast = (message: string): void => {
    if (!topToast) return;
    clearWindowTimeout(topToastTimer);
    topToastTimer = null;
    topToast.textContent = message;
    topToast.style.display = "flex";
    topToast.setAttribute("aria-hidden", "false");
    const win = body.ownerDocument?.defaultView;
    const reveal = () => topToast.classList.add("llm-top-toast-visible");
    if (win?.requestAnimationFrame) {
      win.requestAnimationFrame(reveal);
    } else {
      reveal();
    }
    topToastTimer = getWindowTimeout(() => {
      topToast.classList.remove("llm-top-toast-visible");
      topToast.setAttribute("aria-hidden", "true");
      topToast.style.display = "none";
      topToastTimer = null;
    }, TOP_TOAST_TIMEOUT_MS);
  };

  const isHistoryEntryActive = (
    entry: ConversationHistoryEntry,
    conversationSystem: ConversationSystem = entry.system,
  ): boolean => {
    if (!item) return false;
    if (getConversationSystem() !== conversationSystem) return false;
    const activeConversationKey = getConversationKey(item);
    if (entry.kind === "paper" && !isGlobalMode()) {
      return !isGlobalMode() && activeConversationKey === entry.conversationKey;
    }
    if (entry.kind === "global" && isGlobalMode()) {
      return activeConversationKey === entry.conversationKey;
    }
    return false;
  };

  const resolveHistoryPaperLabel = (paperItemID?: number): string => {
    const metadata = resolveHistoryEntryPaperDisplayMetadata(
      { paperItemID },
      (id) => Zotero.Items.get(id) as Zotero.Item | null,
    );
    return metadata?.title || "Paper chat";
  };

  const resolveHistoryScopeLabel = (
    entry: ConversationHistoryEntry,
  ): string => {
    if (isOrphanHistoryEntry(entry)) return t("Orphan");
    return entry.kind === "paper"
      ? resolveHistoryPaperLabel(entry.paperItemID)
      : t("Library chat");
  };

  const isNoteChatHistoryEntry = (entry: ConversationHistoryEntry): boolean =>
    entry.kind === "paper" &&
    !isOrphanHistoryEntry(entry) &&
    Boolean((Zotero.Items.get(Number(entry.paperItemID)) || null)?.isNote?.());

  const resolveHistoryScopeChipLabel = (
    entry: ConversationHistoryEntry,
  ): string => {
    if (isOrphanHistoryEntry(entry)) return t("Orphan");
    if (entry.kind !== "paper") return t("Library chat");
    if (isNoteChatHistoryEntry(entry)) return t("Note chat");
    return formatHistoryPaperScopeLabel(
      resolveHistoryEntryPaperDisplayMetadata(
        entry,
        (id) => Zotero.Items.get(id) as Zotero.Item | null,
      ),
      t("Paper chat"),
    );
  };

  const createHistorySearchEntry = (params: {
    system: ConversationSystem;
    kind: "paper" | "global";
    conversationID?: string;
    conversationKey: number;
    title?: string;
    createdAt?: number;
    lastActivityAt: number;
    isDraft?: boolean;
    userTurnCount?: number;
    paperItemID?: number;
    sessionVersion?: number;
  }): ConversationHistoryEntry | null => {
    const conversationKey = Number(params.conversationKey);
    if (!Number.isFinite(conversationKey) || conversationKey <= 0) {
      return null;
    }
    const lastActivity = Number(params.lastActivityAt || params.createdAt || 0);
    const normalizedLastActivity = Number.isFinite(lastActivity)
      ? Math.floor(lastActivity)
      : 0;
    const isDraft = Boolean(params.isDraft);
    const paperItemID =
      params.kind === "paper" &&
      Number.isFinite(Number(params.paperItemID)) &&
      Number(params.paperItemID) > 0
        ? Math.floor(Number(params.paperItemID))
        : undefined;
    const sourceState = resolveHistoryEntrySourceState(
      { kind: params.kind, paperItemID },
      (id) => Zotero.Items.get(id) as Zotero.Item | null,
    );
    return {
      system: params.system,
      kind: params.kind,
      sourceState,
      section: params.kind === "paper" ? "paper" : "open",
      sectionTitle:
        params.kind === "paper"
          ? sourceState === "orphan"
            ? "Orphan"
            : resolveHistoryPaperLabel(paperItemID)
          : "Library chat",
      conversationID: params.conversationID,
      conversationKey: Math.floor(conversationKey),
      title:
        normalizeHistoryTitle(params.title) ||
        (isDraft ? "New chat" : "Untitled chat"),
      timestampText: isDraft
        ? "Draft"
        : formatGlobalHistoryTimestamp(normalizedLastActivity) ||
          (params.kind === "paper"
            ? sourceState === "orphan"
              ? "Orphan"
              : "Paper chat"
            : "Library chat"),
      deletable: true,
      isDraft,
      isPendingDelete: pendingDeletionStore.isConversationPendingDeletion(
        Math.floor(conversationKey),
      ),
      lastActivityAt: normalizedLastActivity,
      userTurnCount:
        Number.isFinite(Number(params.userTurnCount)) &&
        Number(params.userTurnCount) >= 0
          ? Math.floor(Number(params.userTurnCount))
          : undefined,
      paperItemID,
      catalogPaperItemID: paperItemID,
      sessionVersion:
        params.kind === "paper" &&
        Number.isFinite(Number(params.sessionVersion)) &&
        Number(params.sessionVersion) > 0
          ? Math.floor(Number(params.sessionVersion))
          : undefined,
    };
  };

  // The chats of the listed runtimes in this library, newest first: the
  // first `limit` (null: every chat) and how many are left. The search
  // popup's list reads a page; the search fallbacks read every chat. Empty
  // chats of other runtimes are left out (only the panel's own runtime shows
  // drafts).
  const loadSearchableConversationHistoryPage = async (
    libraryID: number,
    options: {
      systems?: readonly ConversationSystem[];
      limit: number | null;
    },
  ): Promise<HistoryPage<ConversationHistoryEntry>> => {
    const normalizedLibraryID =
      Number.isFinite(libraryID) && libraryID > 0 ? Math.floor(libraryID) : 0;
    if (!normalizedLibraryID) return { entries: [], remaining: 0 };
    const activeSystem = getConversationSystem();
    const systems = options.systems || deps.getHistorySystems();
    const limit = options.limit;
    const readLimit = historyPageReadLimit(limit);
    const countSystemEntries = (system: ConversationSystem) =>
      limit === null
        ? Promise.resolve(0)
        : isRuntimeSystem(system)
          ? countAllRuntimeConversationHistory(system, {
              libraryID: normalizedLibraryID,
              includeEmpty: system === activeSystem,
            })
          : countAllConversationHistory({ libraryID: normalizedLibraryID });
    const loadSystemEntries = async (
      system: ConversationSystem,
    ): Promise<ConversationHistoryEntry[]> => {
      const entries: ConversationHistoryEntry[] = [];
      if (isRuntimeSystem(system)) {
        const summaries = await loadAllRuntimeConversationHistory(system, {
          libraryID: normalizedLibraryID,
          limit: readLimit,
          includeEmpty: system === activeSystem,
        });
        for (const summary of summaries) {
          const entry = createHistorySearchEntry({
            system,
            kind: summary.kind === "paper" ? "paper" : "global",
            conversationID: summary.conversationID,
            conversationKey: summary.conversationKey,
            title: summary.title,
            createdAt: summary.createdAt,
            lastActivityAt: summary.lastActivityAt,
            isDraft: summary.isDraft,
            userTurnCount: summary.userTurnCount,
            paperItemID: summary.paperItemID,
          });
          if (entry) entries.push(entry);
        }
        return entries;
      }
      const summaries = await loadAllConversationHistory({
        libraryID: normalizedLibraryID,
        limit: readLimit,
      });
      for (const summary of summaries) {
        const entry = createHistorySearchEntry({
          system: "upstream",
          kind: summary.mode === "paper" ? "paper" : "global",
          conversationID: summary.conversationID,
          conversationKey: summary.conversationKey,
          title: summary.title,
          createdAt: summary.createdAt,
          lastActivityAt: summary.lastActivityAt,
          isDraft: summary.isDraft,
          userTurnCount: summary.userTurnCount,
          paperItemID: summary.paperItemID,
          sessionVersion: summary.sessionVersion,
        });
        if (entry) entries.push(entry);
      }
      return entries;
    };
    const perSystem = await Promise.all(
      systems.map(async (system) => {
        try {
          const [entries, total] = await Promise.all([
            loadSystemEntries(system),
            countSystemEntries(system),
          ]);
          return { entries, total };
        } catch (err) {
          appLogger.warn("LLM: Failed to load searchable history rows", {
            system,
            error: err,
          });
          return { entries: [] as ConversationHistoryEntry[], total: 0 };
        }
      }),
    );
    const entries = perSystem
      .flatMap((read) => read.entries)
      .filter((entry) => isUnifiedHistoryRowListed(entry, activeSystem));

    entries.sort((a, b) => {
      if (b.lastActivityAt !== a.lastActivityAt) {
        return b.lastActivityAt - a.lastActivityAt;
      }
      return b.conversationKey - a.conversationKey;
    });
    return takeHistoryPage(
      entries,
      limit,
      perSystem.reduce((sum, read) => sum + read.total, 0),
    );
  };

  // Every chat of the listed runtimes in this library, however many.
  const loadSearchableConversationHistory = async (
    libraryID: number,
    options: { systems?: readonly ConversationSystem[] } = {},
  ): Promise<ConversationHistoryEntry[]> =>
    (
      await loadSearchableConversationHistoryPage(libraryID, {
        ...options,
        limit: null,
      })
    ).entries;

  const runHistorySearchDocumentLoads = async (
    entries: ConversationHistoryEntry[],
    documents: Map<number, HistorySearchDocument>,
  ): Promise<void> => {
    const concurrency = 8;
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, entries.length) },
      async () => {
        for (;;) {
          const index = nextIndex;
          nextIndex += 1;
          const entry = entries[index];
          if (!entry) return;
          documents.set(
            entry.conversationKey,
            await ensureHistorySearchDocument(entry),
          );
        }
      },
    );
    await Promise.all(workers);
  };

  const createHistorySearchEntryFromIndexMatch = (
    match: ConversationSearchIndexMatch,
  ): ConversationHistoryEntry | null => {
    return createHistorySearchEntry({
      system: match.system,
      kind: match.kind,
      conversationID: match.conversationID,
      conversationKey: match.conversationKey,
      title: match.title,
      createdAt: match.lastActivityAt,
      lastActivityAt: match.lastActivityAt,
      isDraft: match.userTurnCount <= 0,
      userTurnCount: match.userTurnCount,
      paperItemID: match.paperItemID,
    });
  };

  const cacheHistorySearchDocument = (
    entry: ConversationHistoryEntry,
    document: HistorySearchDocument,
  ): void => {
    const fingerprint = getHistorySearchDocumentFingerprint(entry);
    historySearchDocumentCache.set(entry.conversationKey, {
      fingerprint,
      document,
    });
    historySearchDocumentTasks.delete(entry.conversationKey);
    pruneHistorySearchDocumentCache();
  };

  // Searches the chat index of every listed runtime. Each runtime keeps the
  // panel's search fallbacks: a runtime whose index cannot answer is searched
  // from its loaded chats, a truncated index also reads its cut-off chats,
  // and a chat with turns queued for deletion is re-scored from the rows
  // it still shows.
  const searchIndexedConversationHistory = async (
    libraryID: number,
    query: string,
  ): Promise<{
    entries: ConversationHistoryEntry[];
    resultsByKey: Map<number, HistorySearchResult>;
  }> => {
    const activeSystem = getConversationSystem();
    const perSystem = await searchPastConversationIndexBySystem({
      libraryID,
      query,
      systems: deps.getHistorySystems(),
    });
    const entryByKey = new Map<number, ConversationHistoryEntry>();
    const documents = new Map<number, HistorySearchDocument>();
    const entriesNeedingVisibleRebuild: ConversationHistoryEntry[] = [];
    const fallbackSystems: ConversationSystem[] = [];
    const truncatedSystems: ConversationSystem[] = [];
    const addIndexedMatch = (match: ConversationSearchIndexMatch): void => {
      const entry = createHistorySearchEntryFromIndexMatch(match);
      if (
        !entry ||
        !isUnifiedHistoryRowListed(entry, activeSystem) ||
        pendingDeletionStore.isConversationPendingDeletion(
          entry.conversationKey,
        )
      ) {
        return;
      }
      entryByKey.set(entry.conversationKey, entry);
      if (
        pendingDeletionStore.getPendingTurnsForConversation(
          entry.conversationKey,
        ).length > 0
      ) {
        // The shared index row still contains text from turns queued for
        // deletion. Rebuild this conversation's document from visible rows
        // and re-score; a conversation whose only hits were hidden text then
        // drops out via the matchCount gate.
        entriesNeedingVisibleRebuild.push(entry);
        return;
      }
      const document = createHistorySearchDocument(entry, [
        { text: match.bodyText },
      ]);
      cacheHistorySearchDocument(entry, document);
      documents.set(entry.conversationKey, document);
    };
    for (const { system, result } of perSystem) {
      if (!result || shouldFallbackToLoadedConversationHistorySearch(result)) {
        fallbackSystems.push(system);
        continue;
      }
      for (const match of result.matches) {
        addIndexedMatch(match);
      }
      if (result.status === "truncated") truncatedSystems.push(system);
    }
    if (entriesNeedingVisibleRebuild.length) {
      await runHistorySearchDocumentLoads(
        entriesNeedingVisibleRebuild,
        documents,
      );
    }
    for (const system of truncatedSystems) {
      const truncatedMatches = await loadTruncatedConversationIndexMatches({
        system,
        libraryID,
      });
      const truncatedEntries: ConversationHistoryEntry[] = [];
      for (const match of truncatedMatches) {
        const entry = createHistorySearchEntryFromIndexMatch(match);
        if (
          !entry ||
          !isUnifiedHistoryRowListed(entry, activeSystem) ||
          pendingDeletionStore.isConversationPendingDeletion(
            entry.conversationKey,
          )
        ) {
          continue;
        }
        entryByKey.set(entry.conversationKey, entry);
        truncatedEntries.push(entry);
      }
      await runHistorySearchDocumentLoads(truncatedEntries, documents);
    }
    if (fallbackSystems.length) {
      const loadedEntries = (
        await loadSearchableConversationHistory(libraryID, {
          systems: fallbackSystems,
        })
      ).filter(
        (entry) =>
          !pendingDeletionStore.isConversationPendingDeletion(
            entry.conversationKey,
          ),
      );
      for (const entry of loadedEntries) {
        entryByKey.set(entry.conversationKey, entry);
      }
      await runHistorySearchDocumentLoads(loadedEntries, documents);
    }
    const entries = Array.from(entryByKey.values());
    const rawResults = buildHistorySearchResults(
      entries,
      normalizeHistorySearchQuery(query),
      documents,
    );
    const resultsByKey = new Map<number, HistorySearchResult>();
    for (const result of rawResults) {
      resultsByKey.set(result.entry.conversationKey, result);
    }
    return {
      entries: rawResults.map((result) => result.entry),
      resultsByKey,
    };
  };

  const searchLoadedConversationHistory = async (
    libraryID: number,
    query: string,
  ): Promise<{
    entries: ConversationHistoryEntry[];
    resultsByKey: Map<number, HistorySearchResult>;
  }> => {
    const entries = (await loadSearchableConversationHistory(libraryID)).filter(
      (entry) =>
        !pendingDeletionStore.isConversationPendingDeletion(
          entry.conversationKey,
        ),
    );
    const documents = new Map<number, HistorySearchDocument>();
    await runHistorySearchDocumentLoads(entries, documents);
    const rawResults = buildHistorySearchResults(
      entries,
      normalizeHistorySearchQuery(query),
      documents,
    );
    const resultsByKey = new Map<number, HistorySearchResult>();
    for (const result of rawResults) {
      resultsByKey.set(result.entry.conversationKey, result);
    }
    return {
      entries: rawResults.map((result) => result.entry),
      resultsByKey,
    };
  };

  const buildHistorySearchDocument = async (
    entry: ConversationHistoryEntry,
  ): Promise<HistorySearchDocument> => {
    const messages = await conversationRepository.loadMessages({
      system: entry.system,
      conversationKey: entry.conversationKey,
      limit: PERSISTED_HISTORY_LIMIT,
    });
    // Rows from turns queued for deletion are still in the DB during the
    // undo window; keep them out of the searchable document so search can
    // never surface text the chat hides.
    const visibleMessages = filterMessagesInPendingTurns(
      entry.conversationKey,
      messages as Array<{
        role?: unknown;
        timestamp?: unknown;
        text?: unknown;
      }>,
    );
    return createHistorySearchDocument(entry, visibleMessages);
  };

  const getHistorySearchDocumentFingerprint = (
    entry: ConversationHistoryEntry,
  ): string => createHistorySearchDocumentFingerprint(entry);

  const getUsableHistorySearchDocument = (
    entry: ConversationHistoryEntry,
  ): HistorySearchDocument | null => {
    const cached = historySearchDocumentCache.get(entry.conversationKey);
    if (!cached) return null;
    if (cached.fingerprint !== getHistorySearchDocumentFingerprint(entry)) {
      return null;
    }
    return cached.document;
  };

  const hasUsableHistorySearchDocument = (
    entry: ConversationHistoryEntry,
  ): boolean => Boolean(getUsableHistorySearchDocument(entry));

  const getHistorySearchDocumentMap = (
    entries: ConversationHistoryEntry[],
  ): Map<number, HistorySearchDocument> => {
    const documents = new Map<number, HistorySearchDocument>();
    for (const entry of entries) {
      const document = getUsableHistorySearchDocument(entry);
      if (document) {
        documents.set(entry.conversationKey, document);
      }
    }
    return documents;
  };

  const pruneHistorySearchDocumentCache = () => {
    if (historySearchDocumentCache.size <= historySearchDocumentCacheLimit) {
      return;
    }
    const retainedKeys = new Set(
      latestConversationHistory
        .slice(0, historySearchDocumentCacheLimit)
        .map((entry) => entry.conversationKey),
    );
    for (const key of Array.from(historySearchDocumentCache.keys())) {
      if (historySearchDocumentCache.size <= historySearchDocumentCacheLimit) {
        return;
      }
      if (!retainedKeys.has(key)) {
        historySearchDocumentCache.delete(key);
      }
    }
    for (const key of Array.from(historySearchDocumentCache.keys())) {
      if (historySearchDocumentCache.size <= historySearchDocumentCacheLimit) {
        return;
      }
      historySearchDocumentCache.delete(key);
    }
  };

  const invalidateHistorySearchDocument = (conversationKey: number) => {
    const normalizedKey = Number.isFinite(conversationKey)
      ? Math.floor(conversationKey)
      : 0;
    if (normalizedKey <= 0) return;
    historySearchDocumentCache.delete(normalizedKey);
    historySearchDocumentTasks.delete(normalizedKey);
  };

  const ensureHistorySearchDocument = async (
    entry: ConversationHistoryEntry,
  ): Promise<HistorySearchDocument> => {
    const fingerprint = getHistorySearchDocumentFingerprint(entry);
    const cached = historySearchDocumentCache.get(entry.conversationKey);
    if (cached?.fingerprint === fingerprint) return cached.document;
    const pending = historySearchDocumentTasks.get(entry.conversationKey);
    if (pending?.fingerprint === fingerprint) return pending.task;
    const task = buildHistorySearchDocument(entry)
      .then((document) => {
        const currentTask = historySearchDocumentTasks.get(
          entry.conversationKey,
        );
        if (currentTask?.task === task) {
          historySearchDocumentCache.set(entry.conversationKey, {
            fingerprint,
            document,
          });
          historySearchDocumentTasks.delete(entry.conversationKey);
          pruneHistorySearchDocumentCache();
        }
        return document;
      })
      .catch((error) => {
        const currentTask = historySearchDocumentTasks.get(
          entry.conversationKey,
        );
        if (currentTask?.task === task) {
          historySearchDocumentTasks.delete(entry.conversationKey);
        }
        appLogger.warn("LLM: Failed to index conversation history for search", {
          conversationKey: entry.conversationKey,
          error,
        });
        const fallback: HistorySearchDocument = {
          conversationKey: entry.conversationKey,
          candidates: [],
        };
        if (currentTask?.task === task) {
          historySearchDocumentCache.set(entry.conversationKey, {
            fingerprint,
            document: fallback,
          });
          pruneHistorySearchDocumentCache();
        }
        return fallback;
      });
    historySearchDocumentTasks.set(entry.conversationKey, {
      fingerprint,
      task,
    });
    return task;
  };

  const renderGlobalHistoryMenu = () => {
    if (!historyMenu) return;
    // A redraw (a reload, or "Show older chats") keeps the reader's place.
    const scrollTop = historyMenu.scrollTop;
    renderGlobalHistoryMenuRows();
    historyMenu.scrollTop = scrollTop;
  };

  const renderGlobalHistoryMenuRows = () => {
    if (!historyMenu) return;
    historyMenu.innerHTML = "";
    const searchQuery = historySearchQuery;
    const normalizedSearchQuery = normalizeHistorySearchQuery(searchQuery);
    const searchTokens = tokenizeHistorySearchQuery(normalizedSearchQuery);
    const searchActive = searchTokens.length > 0;
    const scopedEntries = latestConversationHistory.filter(
      (entry) => !entry.isPendingDelete,
    );
    const allEntries = searchActive
      ? historySearchEntries.filter((entry) => !entry.isPendingDelete)
      : scopedEntries;
    const searchWrap = createElement(
      body.ownerDocument as Document,
      "div",
      "llm-history-menu-search",
    ) as HTMLDivElement;
    if (historySearchExpanded) {
      const searchInput = createElement(
        body.ownerDocument as Document,
        "input",
        "llm-history-menu-search-input",
        {
          type: "text",
          value: searchQuery,
          placeholder: "Search history",
          autocomplete: "off",
          spellcheck: false,
        },
      ) as HTMLInputElement;
      searchInput.setAttribute("aria-label", "Search chat history");
      searchWrap.appendChild(searchInput);
    } else {
      const searchTrigger = createElement(
        body.ownerDocument as Document,
        "button",
        "llm-history-menu-search-trigger",
        {
          type: "button",
          textContent: "Search history",
          title: "Search chat history",
        },
      ) as HTMLButtonElement;
      searchTrigger.dataset.action = "expand-search";
      searchWrap.appendChild(searchTrigger);
    }
    historyMenu.appendChild(searchWrap);

    if (searchActive && historySearchLoading) {
      const loadingRow = createElement(
        body.ownerDocument as Document,
        "div",
        "llm-history-menu-empty",
        {
          textContent: "Searching history...",
        },
      );
      historyMenu.appendChild(loadingRow);
      return;
    }

    if (!allEntries.length) {
      const emptyRow = createElement(
        body.ownerDocument as Document,
        "div",
        "llm-history-menu-empty",
        {
          textContent: searchActive ? "No matching history" : "No history yet",
        },
      );
      historyMenu.appendChild(emptyRow);
      return;
    }

    const hasIndexedSearchResults =
      searchActive && historySearchResultsByKey.size > 0;
    const searchDocumentsReady = searchActive
      ? hasIndexedSearchResults ||
        allEntries.every((entry) => hasUsableHistorySearchDocument(entry))
      : true;
    if (searchActive && !searchDocumentsReady) {
      const loadingRow = createElement(
        body.ownerDocument as Document,
        "div",
        "llm-history-menu-empty",
        {
          textContent: "Searching history...",
        },
      );
      historyMenu.appendChild(loadingRow);
      return;
    }
    const rawSearchResults = searchActive
      ? hasIndexedSearchResults
        ? Array.from(historySearchResultsByKey.values())
        : buildHistorySearchResults(
            allEntries,
            normalizedSearchQuery,
            getHistorySearchDocumentMap(allEntries),
          )
      : [];
    const searchResultsByKey = new Map<number, HistorySearchResult>();
    for (const result of rawSearchResults) {
      const existing = searchResultsByKey.get(result.entry.conversationKey);
      if (!existing || result.matchCount > existing.matchCount) {
        searchResultsByKey.set(result.entry.conversationKey, result);
      }
    }
    const searchResults = Array.from(searchResultsByKey.values());
    const filteredEntries = searchActive
      ? searchResults.map((result) => result.entry)
      : allEntries;
    if (!filteredEntries.length) {
      const emptyRow = createElement(
        body.ownerDocument as Document,
        "div",
        "llm-history-menu-empty",
        {
          textContent: "No matching history",
        },
      );
      historyMenu.appendChild(emptyRow);
      return;
    }
    // Sort entries: by match count when searching, otherwise by recency
    const sortedEntries = searchActive
      ? [...filteredEntries].sort((a, b) => {
          const matchDelta =
            (searchResultsByKey.get(b.conversationKey)?.matchCount || 0) -
            (searchResultsByKey.get(a.conversationKey)?.matchCount || 0);
          if (matchDelta !== 0) return matchDelta;
          if (b.lastActivityAt !== a.lastActivityAt) {
            return b.lastActivityAt - a.lastActivityAt;
          }
          return b.conversationKey - a.conversationKey;
        })
      : [...filteredEntries].sort(
          (a, b) => b.lastActivityAt - a.lastActivityAt,
        );

    // Group by day (matching standalone sidebar style)
    const dayGroups = groupHistoryEntriesByDay(sortedEntries, { translate: t });

    const itemsList = createElement(
      body.ownerDocument as Document,
      "div",
      "llm-history-items-list",
    ) as HTMLDivElement;

    for (const group of dayGroups) {
      const dayLabel = createElement(
        body.ownerDocument as Document,
        "div",
        "llm-history-day-label",
        { textContent: group.label },
      );
      itemsList.appendChild(dayLabel);

      for (const entry of group.items) {
        // Use <div> instead of <button> — Gecko buttons ignore overflow:hidden
        const item = createElement(
          body.ownerDocument as Document,
          "div",
          "llm-history-item",
        ) as HTMLDivElement;
        item.setAttribute("role", "button");
        item.setAttribute("tabindex", "0");
        item.dataset.conversationKey = `${entry.conversationKey}`;
        item.dataset.conversationSystem = entry.system;
        if (entry.isDraft) item.dataset.historyDraft = "true";
        item.dataset.historyKind = entry.kind;
        item.dataset.historySection = entry.section;
        if (entry.paperItemID) {
          item.dataset.paperItemId = `${entry.paperItemID}`;
        }
        if (entry.sessionVersion) {
          item.dataset.sessionVersion = `${entry.sessionVersion}`;
        }
        if (isHistoryEntryActive(entry)) {
          item.classList.add("active");
        }
        if (entry.isPendingDelete) {
          item.classList.add("pending-delete");
        }

        const titleRow = createElement(
          body.ownerDocument as Document,
          "div",
          "llm-history-item-title-row",
        ) as HTMLDivElement;

        // A paper's list also holds its notes' chats; their chip tells them
        // apart even outside a search.
        if (searchActive || isNoteChatHistoryEntry(entry)) {
          const scopeChip = createElement(
            body.ownerDocument as Document,
            "span",
            "llm-history-item-scope-chip",
            { textContent: resolveHistoryScopeChipLabel(entry) },
          ) as HTMLSpanElement;
          scopeChip.dataset.labelType = getHistoryEntryLabelType(entry);
          titleRow.appendChild(scopeChip);
        }

        const titleSpan = createElement(
          body.ownerDocument as Document,
          "span",
          "llm-history-item-title",
        );
        titleRow.appendChild(
          createHistoryActivityIndicator(
            body.ownerDocument as Document,
            entry.conversationKey,
            t("Working"),
          ),
        );
        const displayTitle = formatHistoryRowDisplayTitle(entry.title);
        titleSpan.title = entry.title;
        const searchResult = searchResultsByKey.get(entry.conversationKey);
        if (searchResult?.titleRanges.length) {
          appendHistorySearchHighlightedText(
            titleSpan,
            displayTitle,
            searchResult.titleRanges,
          );
        } else {
          titleSpan.textContent = displayTitle;
        }
        titleRow.appendChild(titleSpan);

        const runtimeLabel = getHistoryRowRuntimeLabel(entry.system);
        if (runtimeLabel) {
          titleRow.appendChild(
            createElement(
              body.ownerDocument as Document,
              "span",
              "llm-history-runtime-label",
              { textContent: runtimeLabel },
            ),
          );
        }

        if (canRenameHistoryEntry(entry)) {
          const renameBtn = createElement(
            body.ownerDocument as Document,
            "span",
            "llm-history-item-rename",
          ) as HTMLSpanElement;
          renameBtn.setAttribute("role", "button");
          renameBtn.setAttribute("aria-label", t("Rename chat"));
          renameBtn.title = t("Rename chat");
          renameBtn.dataset.action = "rename";
          titleRow.appendChild(renameBtn);
        }

        if (entry.deletable) {
          const deleteBtn = createElement(
            body.ownerDocument as Document,
            "span",
            "llm-history-item-delete",
          ) as HTMLSpanElement;
          deleteBtn.setAttribute("role", "button");
          deleteBtn.setAttribute("aria-label", `Delete ${entry.title}`);
          deleteBtn.title = t("Delete conversation");
          deleteBtn.dataset.action = "delete";
          titleRow.appendChild(deleteBtn);
        }

        item.appendChild(titleRow);

        if (searchActive) {
          const metaParts = [
            resolveHistoryScopeLabel(entry),
            entry.timestampText,
          ].filter((part) => Boolean(String(part || "").trim()));
          if (metaParts.length) {
            const meta = createElement(
              body.ownerDocument as Document,
              "div",
              "llm-history-item-meta",
              { textContent: metaParts.join(" · ") },
            );
            item.appendChild(meta);
          }
        }

        // Search preview snippet
        if (searchResult && searchResult.previewText) {
          item.classList.add("has-preview");
          const preview = createElement(
            body.ownerDocument as Document,
            "div",
            "llm-history-item-preview",
          );
          appendHistorySearchHighlightedText(
            preview,
            searchResult.previewText,
            searchResult.previewRanges,
          );
          item.appendChild(preview);
        }

        itemsList.appendChild(item);
      }
    }

    if (!searchActive && historyPageRemaining > 0) {
      itemsList.appendChild(
        createHistoryShowMoreRow(body.ownerDocument as Document, {
          remaining: historyPageRemaining,
          translate: t,
          onShowMore: async () => {
            historyPageLimit += HISTORY_PAGE_SIZE;
            // The same list, longer: the window's list is not told.
            await refreshGlobalHistoryHeader({ quiet: true });
          },
        }),
      );
    }

    historyMenu.appendChild(itemsList);
  };

  const restoreHistorySearchInputFocus = () => {
    if (!historySearchExpanded) return;
    if (!historyMenu || historyMenu.style.display === "none") return;
    const searchInput = historyMenu.querySelector(
      ".llm-history-menu-search-input",
    ) as HTMLInputElement | null;
    if (!searchInput) return;
    const caret = searchInput.value.length;
    searchInput.focus({ preventScroll: true });
    try {
      searchInput.setSelectionRange(caret, caret);
    } catch (_error) {
      void _error;
    }
  };

  const collapseHistorySearch = () => {
    if (!historySearchExpanded && !historySearchQuery) return;
    cancelHistorySearchDebounce();
    historySearchLoadSeq += 1;
    historySearchExpanded = false;
    historySearchQuery = "";
    historySearchLoading = false;
    historySearchResultsByKey = new Map();
    renderGlobalHistoryMenu();
    if (
      historyToggleBtn &&
      historyMenu &&
      historyMenu.style.display !== "none"
    ) {
      positionMenuBelowButton(body, historyMenu, historyToggleBtn);
    }
  };

  const filterHistoryForCurrentNote = (entries: ConversationHistoryEntry[]) => {
    if (!isNoteSession()) return entries;
    // A note chat reaches its own chats and, for a child note, the chats of
    // its paper and that paper's other notes.
    const familyID = resolveChatFamilyItemID(resolveCurrentPaperBaseItem()?.id);
    return entries.filter(
      (entry) =>
        entry.kind === "paper" &&
        resolveChatFamilyItemID(entry.paperItemID) === familyID,
    );
  };

  const refreshHistorySearchMenu = async () => {
    const requestId = ++historySearchLoadSeq;
    const normalizedSearchQuery =
      normalizeHistorySearchQuery(historySearchQuery);
    if (!normalizedSearchQuery) {
      historySearchEntries = [];
      historySearchResultsByKey = new Map();
      historySearchLoading = false;
      renderGlobalHistoryMenu();
      if (
        historyToggleBtn &&
        historyMenu &&
        historyMenu.style.display !== "none"
      ) {
        positionMenuBelowButton(body, historyMenu, historyToggleBtn);
      }
      restoreHistorySearchInputFocus();
      return;
    }
    historySearchLoading = true;
    renderGlobalHistoryMenu();
    if (
      historyToggleBtn &&
      historyMenu &&
      historyMenu.style.display !== "none"
    ) {
      positionMenuBelowButton(body, historyMenu, historyToggleBtn);
    }
    restoreHistorySearchInputFocus();

    const libraryID = getCurrentLibraryID();
    try {
      const indexed = libraryID
        ? await searchIndexedConversationHistory(libraryID, historySearchQuery)
        : { entries: [], resultsByKey: new Map<number, HistorySearchResult>() };
      if (requestId !== historySearchLoadSeq) return;
      historySearchEntries = filterHistoryForCurrentNote(indexed.entries);
      historySearchResultsByKey = indexed.resultsByKey;
      historySearchLoading = false;
      renderGlobalHistoryMenu();
      if (
        historyToggleBtn &&
        historyMenu &&
        historyMenu.style.display !== "none"
      ) {
        positionMenuBelowButton(body, historyMenu, historyToggleBtn);
      }
      restoreHistorySearchInputFocus();
      return;
    } catch (err) {
      appLogger.warn("LLM: DB-backed conversation history search failed", err);
    }

    try {
      const loaded = libraryID
        ? await searchLoadedConversationHistory(libraryID, historySearchQuery)
        : { entries: [], resultsByKey: new Map<number, HistorySearchResult>() };
      if (requestId !== historySearchLoadSeq) return;
      historySearchEntries = filterHistoryForCurrentNote(loaded.entries);
      historySearchResultsByKey = loaded.resultsByKey;
      historySearchLoading = false;
      renderGlobalHistoryMenu();
      if (
        historyToggleBtn &&
        historyMenu &&
        historyMenu.style.display !== "none"
      ) {
        positionMenuBelowButton(body, historyMenu, historyToggleBtn);
      }
      restoreHistorySearchInputFocus();
      return;
    } catch (err) {
      appLogger.warn(
        "LLM: Failed to load searchable conversation history",
        err,
      );
    }
    if (requestId !== historySearchLoadSeq) return;
    historySearchEntries = [];
    historySearchResultsByKey = new Map();
    historySearchLoading = false;
    renderGlobalHistoryMenu();
    if (
      historyToggleBtn &&
      historyMenu &&
      historyMenu.style.display !== "none"
    ) {
      positionMenuBelowButton(body, historyMenu, historyToggleBtn);
    }
    restoreHistorySearchInputFocus();
  };

  function cancelHistorySearchDebounce(): void {
    const win = deps.body.ownerDocument.defaultView;
    if (!win || historySearchDebounceTimer === null) return;
    win.clearTimeout(historySearchDebounceTimer);
    historySearchDebounceTimer = null;
  }

  function scheduleHistorySearchMenuRefresh(): void {
    const win = deps.body.ownerDocument.defaultView;
    if (!win) {
      void refreshHistorySearchMenu();
      return;
    }
    if (historySearchDebounceTimer !== null) {
      win.clearTimeout(historySearchDebounceTimer);
    }
    historySearchDebounceTimer = win.setTimeout(() => {
      historySearchDebounceTimer = null;
      void refreshHistorySearchMenu();
    }, 200);
  }

  // One catalog row as a row of the panel's history list, with the title and
  // draft rules of the row's own runtime.
  const toPanelHistoryEntry = (
    row: ConversationCatalogEntry,
    libraryID: number,
  ): ConversationHistoryEntry | null => {
    const conversationKey = Math.floor(Number(row.conversationKey));
    if (!Number.isFinite(conversationKey) || conversationKey <= 0) return null;
    const kind = row.kind === "paper" ? "paper" : "global";
    const lastActivity = Number(row.lastActivityAt || row.createdAt || 0);
    const lastActivityAt = Number.isFinite(lastActivity)
      ? Math.floor(lastActivity)
      : 0;
    const sessionVersion = Number(row.sessionVersion);
    let shape: { title: string; isDraft: boolean };
    switch (row.system) {
      case "codex":
      case "claude_code":
      case "antigravity":
        shape = toRuntimeConversationHistoryEntry(row.system, row);
        break;
      case "upstream":
        // An upstream paper chat without a session version cannot be opened.
        if (
          kind === "paper" &&
          (!Number.isFinite(sessionVersion) || sessionVersion <= 0)
        ) {
          return null;
        }
        shape = toUpstreamHistoryRowShape(row);
        break;
      default:
        return assertNeverConversationSystem(row.system);
    }
    const isRuntime = isRuntimeSystem(row.system);
    return {
      system: row.system,
      kind,
      sourceState: "active",
      section: kind === "paper" ? "paper" : "open",
      sectionTitle: kind === "paper" ? "Paper Chat" : "Library Chat",
      conversationID: row.conversationID,
      conversationKey,
      libraryID,
      title: shape.title,
      timestampText: shape.isDraft
        ? "Draft"
        : formatGlobalHistoryTimestamp(lastActivityAt) ||
          (kind === "paper" ? "Paper chat" : "Standalone chat"),
      deletable: true,
      isDraft: shape.isDraft,
      isPendingDelete: false,
      lastActivityAt,
      userTurnCount: row.userTurnCount,
      ...(kind === "paper" ? { paperItemID: row.paperItemID } : {}),
      ...(!isRuntime && kind === "paper"
        ? { sessionVersion: Math.floor(sessionVersion) }
        : {}),
      ...(isRuntime
        ? {
            providerSessionId: row.providerSessionId,
            scopedConversationKey: row.scopedConversationKey,
          }
        : {}),
    };
  };

  // Counts this panel's history reloads, so a chat-list change this panel
  // already reloaded for (typically its own write) is not reloaded twice.
  let historyReloadsStarted = 0;
  // A reload that tells the window's list (onConversationHistoryChanged) has
  // started and no reload has told it yet: a newer reload that replaced it
  // tells the list instead, even a quiet one.
  let historyChangeNoticeOwed = false;
  const noticeHistoryChanged = () => {
    if (!historyChangeNoticeOwed) return;
    historyChangeNoticeOwed = false;
    notifyConversationHistoryChanged();
  };
  /**
   * Reloads the panel's history header and menu, then tells the window's
   * list. A quiet reload (`quiet: true`) is the one after a plain
   * conversation switch: the list is the same, so the window's list is not
   * told. It does not count as a reload for a chat-list change either, so a
   * change made meanwhile still reloads, and tells the list, by itself.
   */
  const refreshGlobalHistoryHeader = async (options?: { quiet?: boolean }) => {
    if (options?.quiet !== true) {
      historyReloadsStarted += 1;
      historyChangeNoticeOwed = true;
    }
    if (!historyBar || !titleStatic || !item) {
      if (titleStatic) {
        titleStatic.style.display = body.closest(".llm-dedicated-chat-pane")
          ? "none"
          : "";
      }
      if (historyBar) historyBar.style.display = "none";
      closeHistoryNewMenu();
      closeHistoryMenu();
      // A live pending deletion keeps its undo toast even while the header
      // is unavailable — hiding it here silently withdrew undo mid-window.
      if (!pendingDeletionStore.getLatestPending()) hideHistoryUndoToast();
      noticeHistoryChanged();
      return;
    }
    const libraryID = getCurrentLibraryID();
    const requestId = ++globalHistoryLoadSeq;
    const paperEntries: ConversationHistoryEntry[] = [];
    const globalEntries: ConversationHistoryEntry[] = [];
    const paperItem = resolveCurrentPaperBaseItem();
    const activeSystem = getConversationSystem();
    const historySystems = deps.getHistorySystems();
    const activeHistorySection = isGlobalMode() ? "open" : "paper";
    const isPendingDeletion = (conversationKey: number) =>
      pendingDeletionStore.isConversationPendingDeletion(conversationKey);
    const pageScope = [
      libraryID,
      activeHistorySection,
      activeHistorySection === "paper" ? Number(paperItem?.id || 0) : 0,
      historySystems.join(","),
    ].join(":");
    if (pageScope !== historyPageScope) {
      historyPageScope = pageScope;
      historyPageLimit = HISTORY_PAGE_SIZE;
    }
    const pageLimit = historyPageLimit;
    let pageRemaining = 0;

    if (libraryID && paperItem) {
      const paperItemID = Number(paperItem.id || 0);
      if (paperItemID > 0) {
        try {
          if (activeSystem !== "upstream") {
            const activePaperKey =
              !isGlobalMode() &&
              item &&
              Number.isFinite(getConversationKey(item))
                ? Math.floor(getConversationKey(item))
                : 0;
            if (activePaperKey > 0) {
              await ensureActiveConversationCatalogEntry({
                system: activeSystem,
                conversationKey: activePaperKey,
                libraryID,
                kind: "paper",
                paperItemID,
              });
            }
          }
          if (activeHistorySection === "paper") {
            const page = await listUnifiedHistoryEntries({
              libraryID,
              scope: "paper",
              paperItemID,
              systems: historySystems,
              activeSystem,
              limit: pageLimit,
              isPendingDeletion,
            });
            if (requestId !== globalHistoryLoadSeq) return;
            pageRemaining = page.remaining;
            const rows = await withActiveHistoryRow(page, {
              system: activeSystem,
              kind: "paper",
              conversationKey:
                !isGlobalMode() && item ? getConversationKey(item) : 0,
            });
            if (requestId !== globalHistoryLoadSeq) return;
            for (const row of rows) {
              const entry = toPanelHistoryEntry(row, libraryID);
              if (entry) paperEntries.push(entry);
            }
          }
        } catch (err) {
          appLogger.warn("LLM: Failed to load paper history entries", err);
        }
        paperEntries.sort((a, b) => {
          if (b.lastActivityAt !== a.lastActivityAt) {
            return b.lastActivityAt - a.lastActivityAt;
          }
          return b.conversationKey - a.conversationKey;
        });
        paperEntries.splice(
          0,
          paperEntries.length,
          ...collapseDuplicateReusableConversationDrafts({
            entries: paperEntries,
            activeConversationKey: item ? getConversationKey(item) : null,
          }),
        );
      }
    }

    if (libraryID) {
      let activeGlobalKey = 0;
      if (isGlobalMode() && item && Number.isFinite(item.id) && item.id > 0) {
        activeGlobalKey = Math.floor(item.id);
      } else if (activeSystem === "upstream") {
        // Upstream reads the active map only here, not the pref.
        const remembered = recallActive({
          system: "upstream",
          libraryID,
          kind: "global",
          surface: selectionSurface(),
        });
        if (Number.isFinite(remembered) && remembered > 0) {
          activeGlobalKey =
            remembered === GLOBAL_CONVERSATION_KEY_BASE
              ? buildDefaultUpstreamGlobalConversationKey(libraryID)
              : Math.floor(remembered);
        }
      } else {
        const remembered = Number(
          recall({
            system: activeSystem,
            libraryID,
            kind: "global",
            surface: selectionSurface(),
          }),
        );
        if (Number.isFinite(remembered) && remembered > 0) {
          activeGlobalKey = Math.floor(remembered);
        }
      }
      if (activeGlobalKey > 0) {
        try {
          await ensureActiveConversationCatalogEntry({
            system: activeSystem,
            conversationKey: activeGlobalKey,
            libraryID,
            kind: "global",
          });
        } catch (err) {
          appLogger.warn("LLM: Failed to ensure active global history row", {
            system: activeSystem,
            error: err,
          });
        }
      }
      if (requestId !== globalHistoryLoadSeq) return;

      if (activeHistorySection === "open") {
        let rows: ConversationCatalogEntry[] = [];
        try {
          const page = await listUnifiedHistoryEntries({
            libraryID,
            scope: "global",
            systems: historySystems,
            activeSystem,
            limit: pageLimit,
            isPendingDeletion,
          });
          pageRemaining = page.remaining;
          rows = await withActiveHistoryRow(page, {
            system: activeSystem,
            kind: "global",
            conversationKey: activeGlobalKey,
          });
        } catch (err) {
          appLogger.warn("LLM: Failed to load global history entries", err);
        }
        if (requestId !== globalHistoryLoadSeq) return;
        for (const row of rows) {
          const entry = toPanelHistoryEntry(row, libraryID);
          if (entry) globalEntries.push(entry);
        }
      }

      const dedupedGlobalEntries: ConversationHistoryEntry[] = [];
      const seenGlobalEntryKeys = new Set<number>();
      for (const entry of globalEntries) {
        if (seenGlobalEntryKeys.has(entry.conversationKey)) continue;
        seenGlobalEntryKeys.add(entry.conversationKey);
        dedupedGlobalEntries.push(entry);
      }
      dedupedGlobalEntries.sort((a, b) => {
        if (b.lastActivityAt !== a.lastActivityAt) {
          return b.lastActivityAt - a.lastActivityAt;
        }
        if (a.isDraft !== b.isDraft) {
          return a.isDraft ? 1 : -1;
        }
        return b.conversationKey - a.conversationKey;
      });
      globalEntries.splice(
        0,
        globalEntries.length,
        ...collapseDuplicateReusableConversationDrafts({
          entries: dedupedGlobalEntries,
          activeConversationKey: item ? getConversationKey(item) : null,
        }),
      );
    }

    const allEntries =
      activeHistorySection === "paper" ? paperEntries : globalEntries;
    const visibleEntries = allEntries.filter(
      (entry) =>
        !pendingDeletionStore.isConversationPendingDeletion(
          entry.conversationKey,
        ),
    );
    latestConversationHistory = [...visibleEntries].sort((a, b) => {
      if (b.lastActivityAt !== a.lastActivityAt) {
        return b.lastActivityAt - a.lastActivityAt;
      }
      if (a.isDraft !== b.isDraft) {
        return a.isDraft ? 1 : -1;
      }
      return b.conversationKey - a.conversationKey;
    });
    historyPageRemaining = pageRemaining;
    pruneHistorySearchDocumentCache();

    titleStatic.style.display = "none";
    historyBar.style.display = "inline-flex";
    renderGlobalHistoryMenu();
    noticeHistoryChanged();
  };

  /**
   * `quietHistory`: the caller (the standalone window) keeps its own list
   * current for this switch, so the history reload after it is quiet.
   */
  const switchGlobalConversation = async (
    nextConversationKey: number,
    options?: { quietHistory?: boolean },
  ): Promise<boolean> => {
    if (
      !requireCurrentPanelOwnership(body, null, "switch-global-conversation")
    ) {
      return false;
    }
    const hostLease = capturePanelOperationLease(body);
    if (!hostLease) return false;
    // A note can only navigate within its own item-scoped history.
    if (isNoteSession()) return false;
    persistDraftInputForCurrentConversation({ resize: false });
    const libraryID = getCurrentLibraryID();
    if (!libraryID) return false;
    const normalizedConversationKey = Number.isFinite(nextConversationKey)
      ? Math.floor(nextConversationKey)
      : 0;
    if (normalizedConversationKey <= 0) return false;
    if (
      pendingDeletionStore.isConversationPendingDeletion(
        normalizedConversationKey,
      )
    ) {
      if (status) {
        setStatus(status, t("Deletion pending; retrying safely"), "warning");
      }
      return false;
    }
    const system = getConversationSystem();
    if (
      getWorkflowTestConversationOpenFailure()?.({
        system,
        conversationKey: normalizedConversationKey,
      })
    )
      return false;
    // Deliberate navigation: the user wants this key alive again, so a stale
    // just-deleted tombstone must not keep its catalog row suppressed. It also
    // means this surface has chosen where it sits, so any remembered surrender
    // is void — an abandoned deletion must not yank it off the chat the user
    // just opened.
    forgetRecentlyDeletedConversation(normalizedConversationKey);
    getSurrenderedDeletionTargets().clear();
    const ensured = await ensureConversationCatalogEntry({
      system,
      conversationKey: normalizedConversationKey,
      libraryID,
      kind: "global",
    });
    if (
      !isPanelOperationLeaseCurrent(hostLease) ||
      !requireCurrentPanelOwnership(
        body,
        null,
        "switch-global-conversation-commit",
      )
    ) {
      return false;
    }
    if (
      !ensured ||
      ensured.kind !== "global" ||
      ensured.libraryID !== libraryID
    ) {
      appLogger.warn(
        "LLM: Refused to switch to mismatched global conversation",
        {
          system,
          conversationKey: normalizedConversationKey,
          libraryID,
          registeredLibraryID: ensured?.libraryID,
          registeredKind: ensured?.kind,
        },
      );
      if (status)
        setStatus(status, t("Could not load this conversation"), "error");
      return false;
    }
    let nextItem: ReturnType<
      typeof createRuntimeGlobalPortalItem | typeof createGlobalPortalItem
    >;
    switch (system) {
      case "claude_code":
      case "codex":
      case "antigravity":
        nextItem = createRuntimeGlobalPortalItem(
          system,
          libraryID,
          normalizedConversationKey,
        );
        break;
      case "upstream":
        nextItem = createGlobalPortalItem(libraryID, normalizedConversationKey);
        break;
      default:
        return assertNeverConversationSystem(system);
    }
    if (
      !canCommitPanelConversation(
        body,
        nextItem,
        "switch-global-conversation-commit",
        hostLease,
      )
    ) {
      return false;
    }
    if (!setCurrentItem(nextItem as any)) return false;
    remember(
      { system, libraryID, kind: "global", surface: selectionSurface() },
      normalizedConversationKey,
    );
    if (system === "claude_code") {
      void touchClaudeConversation(normalizedConversationKey, {
        updatedAt: Date.now(),
      });
    }
    syncConversationIdentity();
    void renderShortcuts(body, item as Zotero.Item, resolveShortcutMode(item));
    setActiveEditSession(null);
    endInlineEdit(body);
    clearForcedSkill();
    closePaperPicker();
    closePromptMenu();
    closeResponseMenu();
    closeRetryModelMenu();
    closeExportMenu();
    closeHistoryNewMenu();
    closeHistoryMenu();
    // The panel is on this conversation now, so its own draft goes into the
    // composer before the load below: a switch that overtakes this one must
    // save this conversation's draft, not the last one's text.
    restoreDraftInputForCurrentConversation();
    resetComposePreviewUI();
    const historyBeforeLoad = captureLoadedHistory(normalizedConversationKey);
    await ensureConversationLoaded(item as Zotero.Item, { body });
    if (!isPanelOperationLeaseCurrent(hostLease)) return false;
    invalidateHistorySearchDocument(normalizedConversationKey);
    refreshChatAfterSwitchLoad(normalizedConversationKey, historyBeforeLoad);
    resetComposePreviewUI();
    updateModelButton();
    updateReasoningButton();
    void refreshGlobalHistoryHeader({ quiet: options?.quietHistory === true });
    return true;
  };

  const switchPaperConversation = async (
    nextConversationKey?: number,
    options?: {
      paperItem?: Zotero.Item | null;
      allowedCatalogPaperItemID?: number;
      /** As for switchGlobalConversation. */
      quietHistory?: boolean;
    },
  ): Promise<boolean> => {
    if (
      !item ||
      !requireCurrentPanelOwnership(body, null, "switch-paper-conversation")
    ) {
      return false;
    }
    const paperItem = options?.paperItem || resolveCurrentPaperBaseItem();
    if (!paperItem) return false;
    if (!isPanelHostCompatibleWithPaper(body, paperItem)) {
      return false;
    }
    const hostLease = capturePanelOperationLease(body);
    if (!hostLease) return false;
    persistDraftInputForCurrentConversation({ resize: false });
    const libraryID = getCurrentLibraryID();
    if (!libraryID) return false;
    const paperItemID = Number(paperItem.id || 0);
    if (!Number.isFinite(paperItemID) || paperItemID <= 0) return false;

    const system = getConversationSystem();
    const requestedConversationKey = Number(nextConversationKey || 0);
    const allowedCatalogPaperItemID = normalizeHistoryPaperItemID(
      options?.allowedCatalogPaperItemID,
    );
    const loadPaperCatalogEntry = async (
      conversationKey: number,
    ): Promise<ConversationCatalogEntry | null> => {
      if (!Number.isFinite(conversationKey) || conversationKey <= 0) {
        return null;
      }
      const normalizedConversationKey = Math.floor(conversationKey);
      if (
        pendingDeletionStore.isConversationPendingDeletion(
          normalizedConversationKey,
        )
      ) {
        return null;
      }
      const entry =
        system === "upstream"
          ? await conversationRepository.ensureCatalogEntry({
              system,
              kind: "paper",
              conversationKey: normalizedConversationKey,
              libraryID,
              paperItemID,
            })
          : await conversationRepository.getCatalogEntry({
              system,
              kind: "paper",
              conversationKey: normalizedConversationKey,
            });
      const entryPaperItemID = normalizeHistoryPaperItemID(entry?.paperItemID);
      if (
        !entry ||
        entry.kind !== "paper" ||
        !entryPaperItemID ||
        (entryPaperItemID !== paperItemID &&
          entryPaperItemID !== allowedCatalogPaperItemID)
      ) {
        return null;
      }
      return entry;
    };
    const resolveRememberedPaperConversationKey = (): number =>
      Number(
        recall({
          system,
          libraryID,
          kind: "paper",
          paperItemID,
          surface: selectionSurface(),
        }),
      );

    let targetSummary = await loadPaperCatalogEntry(requestedConversationKey);
    if (!targetSummary) {
      targetSummary = await loadPaperCatalogEntry(
        resolveRememberedPaperConversationKey(),
      );
    }
    if (!targetSummary) {
      targetSummary = await provisionDefaultPaperConversation({
        system,
        libraryID,
        paperItemID,
      });
    }
    if (!targetSummary) return false;

    if (
      !isPanelOperationLeaseCurrent(hostLease) ||
      !requireCurrentPanelOwnership(
        body,
        null,
        "switch-paper-conversation-commit",
      )
    ) {
      return false;
    }
    if (!setBasePaperItem(paperItem)) return false;

    const resolvedConversationKey = Math.floor(targetSummary.conversationKey);
    if (
      pendingDeletionStore.isConversationPendingDeletion(
        resolvedConversationKey,
      )
    ) {
      if (status) {
        setStatus(status, t("Deletion pending; retrying safely"), "warning");
      }
      return false;
    }
    // Deliberate navigation to a different instance may clear only the
    // legacy key-only compatibility tombstone; it never cancels a pending
    // deletion intent.
    forgetRecentlyDeletedConversation(resolvedConversationKey);
    switch (system) {
      case "claude_code":
      case "codex":
      case "antigravity": {
        const nextItem = createRuntimePaperPortalItem(
          system,
          paperItem,
          resolvedConversationKey,
        ) as any;
        if (
          !canCommitPanelConversation(
            body,
            nextItem,
            "switch-paper-conversation-commit",
            hostLease,
          ) ||
          !setCurrentItem(nextItem)
        ) {
          return false;
        }
        break;
      }
      case "upstream": {
        const nextItem =
          resolvedConversationKey === paperItemID && !paperItem.isNote?.()
            ? paperItem
            : createPaperPortalItem(
                paperItem,
                resolvedConversationKey,
                targetSummary.sessionVersion || 1,
              );
        if (
          !canCommitPanelConversation(
            body,
            nextItem,
            "switch-paper-conversation-commit",
            hostLease,
          ) ||
          !setCurrentItem(nextItem as any)
        ) {
          return false;
        }
        break;
      }
      default:
        return assertNeverConversationSystem(system);
    }
    if (isRuntimeSystem(system)) {
      remember(
        {
          system,
          libraryID,
          kind: "paper",
          paperItemID,
          surface: selectionSurface(),
        },
        resolvedConversationKey,
      );
      if (system === "claude_code") {
        void touchClaudeConversation(resolvedConversationKey, {
          updatedAt: Date.now(),
        });
      }
    } else {
      const paperScope = {
        system: "upstream",
        libraryID,
        kind: "paper",
        paperItemID,
        surface: selectionSurface(),
      } as const;
      // Ephemeral webchat session rows (flagged in the catalog) are swept at
      // the next startup, so they must never become the paper's persisted
      // last-used conversation. Registering the key in the isolation set
      // here makes the guard inside setLastUsedPaperConversationKey hold for
      // later writers, including history-navigation priming.
      if (targetSummary.webchatSession === true) {
        remember(paperScope, resolvedConversationKey, {
          persist: false,
        });
        webChatIsolatedConversationKeys.add(resolvedConversationKey);
        webChatSessionConversationKeys.add(resolvedConversationKey);
      } else {
        remember(paperScope, resolvedConversationKey);
      }
    }
    syncConversationIdentity();
    refreshAutoLoadedPaperContextForCurrentItem();
    void renderShortcuts(body, item as Zotero.Item, resolveShortcutMode(item));
    setActiveEditSession(null);
    endInlineEdit(body);
    clearForcedSkill();
    closePaperPicker();
    closePromptMenu();
    closeResponseMenu();
    closeRetryModelMenu();
    closeExportMenu();
    closeHistoryNewMenu();
    closeHistoryMenu();
    // The panel is on this conversation now, so its own draft goes into the
    // composer before any load below: a switch that overtakes this one must
    // save this conversation's draft, not the last one's text.
    restoreDraftInputForCurrentConversation();
    resetComposePreviewUI();
    // In WebChat the panel is only ever on a WebChat session row (isolated
    // above), never on the paper's ordinary chat: WebChat empties the chat it
    // is on, and the other surface (on an API model) may show that chat. On
    // an ordinary chat the panel shows it as it is for a moment and moves to
    // the paper's own WebChat session.
    // (An ordinary chat another panel isolated for WebChat is still not a
    // WebChat session row.)
    const moveToOwnWebChatSession =
      isWebChatMode() &&
      !webChatSessionConversationKeys.has(resolvedConversationKey);
    // A WebChat switch can replace the history; only an ordinary load is
    // checked for an unchanged history.
    const historyBeforeLoad =
      moveToOwnWebChatSession || isWebChatMode()
        ? undefined
        : captureLoadedHistory(resolvedConversationKey);
    if (moveToOwnWebChatSession) {
      // The chat's history stays as it is.
    } else if (isWebChatMode()) {
      const hadWebChatSession =
        webChatIsolatedConversationKeys.has(resolvedConversationKey) &&
        chatHistory.has(resolvedConversationKey);
      webChatIsolatedConversationKeys.add(resolvedConversationKey);
      if (!hadWebChatSession) {
        chatHistory.set(resolvedConversationKey, []);
        markNextWebChatSendAsNewChat();
        primeFreshWebChatPaperChipState();
      }
      loadedConversationKeys.add(resolvedConversationKey);
    } else {
      await ensureConversationLoaded(item as Zotero.Item, { body });
    }
    if (!isPanelOperationLeaseCurrent(hostLease)) return false;
    invalidateHistorySearchDocument(getConversationKey(item as Zotero.Item));
    refreshChatAfterSwitchLoad(resolvedConversationKey, historyBeforeLoad);
    resetComposePreviewUI();
    updateModelButton();
    updateReasoningButton();
    void refreshGlobalHistoryHeader({ quiet: options?.quietHistory === true });
    if (moveToOwnWebChatSession) {
      void deps.moveToOwnWebChatSession().catch((error) => {
        appLogger.warn("LLM: Failed to open the WebChat session", error);
      });
    }
    return true;
  };

  // One history open at a time (row click, fork-source navigation), same
  // runtime or not: a slow open must not be overtaken by a cross-runtime
  // click (it would commit last and put the runtime back to the item's own).
  // Returns null when another open or a runtime switch owns the panel.
  let historyRowOpenInFlight = false;
  const runExclusiveHistoryOpen = async <T>(
    run: () => Promise<T>,
  ): Promise<T | null> => {
    if (historyRowOpenInFlight || deps.isRuntimeSystemSwitchInFlight()) {
      return null;
    }
    historyRowOpenInFlight = true;
    try {
      return await run();
    } finally {
      historyRowOpenInFlight = false;
    }
  };

  const openForkSourceConversation = async (
    link: ConversationForkLink,
  ): Promise<void> => {
    await runExclusiveHistoryOpen(() => runForkSourceOpen(link));
  };

  const runForkSourceOpen = async (
    link: ConversationForkLink,
  ): Promise<void> => {
    syncStateFromDeps();
    const sourceConversationKey = normalizeHistoryPaperItemID(
      link.sourceConversationKey,
    );
    if (!sourceConversationKey) {
      showTopToast(t("Original conversation not found"));
      if (status)
        setStatus(status, t("Original conversation not found"), "warning");
      return;
    }

    if (getConversationSystem() !== link.sourceSystem) {
      await deps.switchConversationSystem(link.sourceSystem);
      syncStateFromDeps();
    }

    const sourceEntry = await conversationRepository.getCatalogEntry({
      system: link.sourceSystem,
      kind: link.sourceKind,
      conversationKey: sourceConversationKey,
    });
    if (!sourceEntry || sourceEntry.kind !== link.sourceKind) {
      showTopToast(t("Original conversation not found"));
      if (status)
        setStatus(status, t("Original conversation not found"), "warning");
      return;
    }

    const libraryID =
      normalizeHistoryPaperItemID(sourceEntry.libraryID) ||
      normalizeHistoryPaperItemID(link.sourceLibraryID) ||
      getCurrentLibraryID();
    const targetModeSnapshot = primeHistoryNavigationMode({
      system: link.sourceSystem,
      libraryID,
      surface: selectionSurface(),
      mode: link.sourceKind,
      conversationKey: sourceConversationKey,
      paperItemID:
        link.sourceKind === "paper"
          ? normalizeHistoryPaperItemID(
              sourceEntry.paperItemID || link.sourcePaperItemID,
            )
          : undefined,
    });
    let loaded = false;
    try {
      if (link.sourceKind === "paper") {
        const paperItemID =
          normalizeHistoryPaperItemID(sourceEntry.paperItemID) ||
          normalizeHistoryPaperItemID(link.sourcePaperItemID);
        const paperItem = paperItemID
          ? (Zotero.Items.get(paperItemID) as Zotero.Item | null)
          : null;
        if (!paperItem) {
          showTopToast(t("This chat's source item was deleted"));
          if (status) {
            setStatus(
              status,
              t("This chat's source item was deleted"),
              "warning",
            );
          }
          return;
        }
        const navigationDecision = resolvePaperHistoryNavigationDecision({
          entryPaperItemID: paperItem.id,
          currentPaperItemID: normalizeHistoryPaperItemID(
            resolveCurrentPaperBaseItem()?.id,
          ),
        });
        if (navigationDecision === "select-target-paper") {
          loaded = await maybeSelectPaperHistoryTarget({
            decision: navigationDecision,
            paperItemID: paperItem.id,
            getPane: () =>
              Zotero.getActiveZoteroPane?.() as
                | HistoryPaperPaneSelector
                | undefined,
          });
          return;
        }
        loaded = await switchPaperConversation(sourceConversationKey, {
          paperItem,
          allowedCatalogPaperItemID: paperItemID,
        });
      } else {
        loaded = await switchGlobalConversation(sourceConversationKey);
      }
      if (!loaded) {
        showTopToast(t("Could not load this conversation"));
        if (status)
          setStatus(status, t("Could not load this conversation"), "error");
      }
    } finally {
      if (!loaded) {
        targetModeSnapshot.restore();
      }
    }
  };

  setForkSourceNavigationRunner(body, openForkSourceConversation);

  const switchToHistoryTarget = async (
    target: HistorySwitchTarget,
  ): Promise<boolean> => {
    if (!target) return false;
    if (target.kind === "paper") {
      return switchPaperConversation(target.conversationKey);
    }
    return switchGlobalConversation(target.conversationKey);
  };

  const resolvePaperItemFromHistoryEntry = (
    entry: ConversationHistoryEntry,
  ): Zotero.Item | null => {
    return resolveHistoryEntryPaperBaseItem(
      entry,
      (paperItemID) => Zotero.Items.get(paperItemID) as Zotero.Item | null,
    );
  };

  const getCurrentHistoryPaperItemID = (): number => {
    return normalizeHistoryPaperItemID(resolveCurrentPaperBaseItem()?.id);
  };

  const maybeSelectHistoryEntryPaperItem = async (
    decision: ReturnType<typeof resolvePaperHistoryNavigationDecision>,
    paperItem: Zotero.Item,
  ): Promise<boolean> => {
    try {
      return await maybeSelectPaperHistoryTarget({
        decision,
        paperItemID: paperItem.id,
        getPane: () =>
          Zotero.getActiveZoteroPane?.() as
            | HistoryPaperPaneSelector
            | undefined,
      });
    } catch (err) {
      appLogger.warn("LLM: Failed to select searched conversation paper", {
        paperItemID: paperItem.id,
        error: err,
      });
      return false;
    }
  };

  const switchToHistoryEntry = async (
    entry: ConversationHistoryEntry,
  ): Promise<boolean> => {
    const result = await runExclusiveHistoryOpen(() => openHistoryRow(entry));
    return result ?? false;
  };

  const openHistoryRow = async (
    entry: ConversationHistoryEntry,
  ): Promise<boolean> => {
    syncStateFromDeps();
    // A runtime switch in flight (badge, header button, or an earlier row of
    // another runtime) owns the panel until it ends; this click is refused.
    if (deps.isRuntimeSystemSwitchInFlight()) return false;
    if (
      !item ||
      !requireCurrentPanelOwnership(body, item, "history-navigation")
    ) {
      return false;
    }
    const sourceLease = capturePanelOperationLease(body);
    if (!sourceLease) return false;
    if (!filterHistoryForCurrentNote([entry]).length) return false;
    // A row of another runtime opens in that runtime. Rows of a runtime this
    // panel does not list (turned off, or a note or side chat) never open.
    const targetSystem = entry.system;
    const crossRuntime = targetSystem !== getConversationSystem();
    if (crossRuntime && !deps.getHistorySystems().includes(targetSystem)) {
      return false;
    }
    if (entry.kind === "paper") {
      if (isOrphanHistoryEntry(entry)) {
        if (status) {
          setStatus(
            status,
            t("This chat's source item was deleted"),
            "warning",
          );
        }
        return false;
      }
      const paperItem = resolvePaperItemFromHistoryEntry(entry);
      if (!paperItem) {
        if (status) {
          setStatus(
            status,
            t("This chat's source item was deleted"),
            "warning",
          );
        }
        return false;
      }
      // A chat of the same paper family (the paper or one of its notes)
      // opens in place; another paper's chat selects that paper.
      const navigationDecision = resolvePaperHistoryNavigationDecision({
        entryPaperItemID: resolveChatFamilyItemID(paperItem.id),
        currentPaperItemID: resolveChatFamilyItemID(
          getCurrentHistoryPaperItemID(),
        ),
      });
      if (navigationDecision === "missing-target-paper") {
        if (status) {
          setStatus(status, t("Could not find this paper"), "error");
        }
        return false;
      }
      const targetModeSnapshot = primeHistoryNavigationMode({
        system: targetSystem,
        libraryID:
          normalizeHistoryPaperItemID(entry.libraryID) ||
          normalizeHistoryPaperItemID(paperItem.libraryID) ||
          getCurrentLibraryID(),
        surface: selectionSurface(),
        mode: "paper",
        conversationKey: entry.conversationKey,
        paperItemID: paperItem.id,
      });
      let restoreRuntimeChoice: (() => void) | null = null;
      let loaded = false;
      try {
        if (navigationDecision === "select-target-paper") {
          // The panel for the other paper is built fresh from this surface's
          // runtime choice and the primed selection, so a row of another
          // runtime only sets that choice; this panel is torn down.
          if (crossRuntime) {
            restoreRuntimeChoice =
              deps.setSurfaceConversationSystem(targetSystem);
          }
          const selected = await maybeSelectHistoryEntryPaperItem(
            navigationDecision,
            paperItem,
          );
          if (!selected) {
            if (status) {
              setStatus(status, t("Could not focus this paper"), "error");
            }
            return false;
          }
          // Selection transfers responsibility to B's Zotero lifecycle.
          // The source controller belongs to A and must never mount B after
          // the asynchronous selection completes.
          loaded = true;
          return true;
        }
        if (!isPanelOperationLeaseCurrent(sourceLease)) return false;
        const allowedCatalogPaperItemID =
          normalizeHistoryPaperItemID(entry.catalogPaperItemID) ||
          normalizeHistoryPaperItemID(entry.paperItemID) ||
          undefined;
        loaded = crossRuntime
          ? await deps.openHistoryEntryInSystem(targetSystem, {
              kind: "paper",
              conversationKey: entry.conversationKey,
              paperItem,
              allowedCatalogPaperItemID,
            })
          : await switchPaperConversation(entry.conversationKey, {
              paperItem,
              allowedCatalogPaperItemID,
            });
        if (!loaded && status) {
          setStatus(status, t("Could not load this conversation"), "error");
        }
        return loaded;
      } finally {
        if (!loaded) {
          targetModeSnapshot.restore();
          restoreRuntimeChoice?.();
        }
      }
    }
    const targetModeSnapshot = primeHistoryNavigationMode({
      system: targetSystem,
      libraryID:
        normalizeHistoryPaperItemID(entry.libraryID) || getCurrentLibraryID(),
      surface: selectionSurface(),
      mode: "global",
      conversationKey: entry.conversationKey,
    });
    let loaded = false;
    try {
      loaded = crossRuntime
        ? await deps.openHistoryEntryInSystem(targetSystem, {
            kind: "global",
            conversationKey: entry.conversationKey,
          })
        : await switchGlobalConversation(entry.conversationKey);
      return loaded;
    } finally {
      if (!loaded) {
        targetModeSnapshot.restore();
      }
    }
  };

  const forkConversationFromTurn = async (
    target: ForkTurnTarget,
  ): Promise<void> => {
    syncStateFromDeps();
    const targetItem = target.item || item;
    const sourceConversationKey = Number.isFinite(target.conversationKey)
      ? Math.floor(target.conversationKey)
      : 0;
    const assistantTimestamp = Number.isFinite(target.assistantTimestamp)
      ? Math.floor(target.assistantTimestamp)
      : 0;
    if (!targetItem || sourceConversationKey <= 0 || assistantTimestamp <= 0) {
      if (status) setStatus(status, t("No forkable turn found"), "error");
      return;
    }
    const ownership = captureOwnedPanelOperation("fork-conversation");
    if (!ownership) return;
    const activeSystem = getConversationSystem();
    const initialEligibility = evaluateConversationForkEligibility({
      system: activeSystem,
      assistantTimestamp,
      pendingResponse: isRequestPending(sourceConversationKey),
      webchatMode: isWebChatMode(),
    });
    if (!initialEligibility.allowed) {
      if (status)
        setStatus(
          status,
          getForkEligibilityStatusMessage(initialEligibility.reason),
          getForkEligibilityStatusLevel(initialEligibility.reason),
        );
      return;
    }

    const overlappingPendingTurns = pendingDeletionStore
      .getPendingTurnsForConversation(sourceConversationKey)
      .filter((pending) => pending.assistantTimestamp <= assistantTimestamp);
    for (const pending of overlappingPendingTurns) {
      const finalized = await pendingDeletionStore.finalize(
        pending.id,
        "fork-overlap",
      );
      if (!finalized) return;
      if (
        !isOwnedPanelOperationCurrent(ownership, "fork-conversation-finalize")
      ) {
        return;
      }
    }

    const sourceHistory = chatHistory.get(sourceConversationKey) || [];
    const turnPair = findTurnPairByTimestamps(
      sourceHistory,
      target.userTimestamp,
      assistantTimestamp,
    );
    if (!turnPair) {
      if (status) setStatus(status, t("No forkable turn found"), "error");
      return;
    }

    const kind = resolveDisplayConversationKind(targetItem);
    if (kind !== "global" && kind !== "paper") {
      if (status) setStatus(status, t("No forkable turn found"), "error");
      return;
    }
    const baseItem = resolveConversationBaseItem(targetItem);
    const libraryID =
      normalizeHistoryPaperItemID(targetItem.libraryID) ||
      normalizeHistoryPaperItemID(baseItem?.libraryID) ||
      getCurrentLibraryID();
    if (!libraryID) {
      if (status)
        setStatus(
          status,
          t("No active library for conversation fork"),
          "error",
        );
      return;
    }

    const paperItemID =
      kind === "paper" ? normalizeHistoryPaperItemID(baseItem?.id) : 0;
    if (kind === "paper" && (!baseItem || !paperItemID)) {
      if (status)
        setStatus(status, t("No active paper for paper chat"), "error");
      return;
    }

    const executionEligibility = evaluateConversationForkEligibility({
      system: activeSystem,
      assistantTimestamp,
      assistantMessage: turnPair.assistantMessage,
      history: sourceHistory,
    });
    if (!executionEligibility.allowed) {
      if (status)
        setStatus(
          status,
          getForkEligibilityStatusMessage(executionEligibility.reason),
          getForkEligibilityStatusLevel(executionEligibility.reason),
        );
      return;
    }

    let result: Awaited<
      ReturnType<typeof conversationRepository.forkConversation>
    > | null = null;
    if (!isOwnedPanelOperationCurrent(ownership, "fork-conversation-commit")) {
      return;
    }
    try {
      result = await conversationRepository.forkConversation({
        system: activeSystem,
        kind,
        libraryID,
        paperItemID: paperItemID || undefined,
        sourceConversationKey,
        throughAssistantTimestamp: assistantTimestamp,
      });
    } catch (err) {
      appLogger.warn("LLM: Failed to fork conversation", err);
    }
    if (!result?.entry?.conversationKey) {
      if (status) setStatus(status, t("Failed to fork conversation"), "error");
      return;
    }
    if (!isOwnedPanelOperationCurrent(ownership, "fork-conversation-result")) {
      return;
    }

    const nextConversationKey = Math.floor(result.entry.conversationKey);
    conversationForkLinks.set(nextConversationKey, result.forkLink);
    chatHistory.delete(nextConversationKey);
    loadedConversationKeys.delete(nextConversationKey);
    invalidateHistorySearchDocument(sourceConversationKey);
    invalidateHistorySearchDocument(nextConversationKey);

    let loaded = false;
    if (kind === "paper") {
      loaded = Boolean(
        await switchPaperConversation(nextConversationKey, {
          paperItem: baseItem,
          allowedCatalogPaperItemID: paperItemID,
        }),
      );
    } else {
      loaded = await switchGlobalConversation(nextConversationKey);
    }
    if (!loaded) {
      if (status)
        setStatus(status, t("Could not load this conversation"), "error");
      return;
    }

    try {
      const forkedHistory = chatHistory.get(nextConversationKey) || [];
      await replaceOwnerAttachmentRefs(
        "conversation",
        nextConversationKey,
        collectAttachmentHashesFromMessages(forkedHistory),
        getConversationWriteGeneration(nextConversationKey),
      );
    } catch (err) {
      appLogger.warn("LLM: Failed to refresh fork attachment refs", err);
    }
    void refreshGlobalHistoryHeader();
    showTopToast(t("Conversation forked"));
    if (status) setStatus(status, t("Conversation forked"), "ready");
  };

  const historySearchPopupController = createHistorySearchPopupController({
    parent: panelRoot || (body as HTMLElement),
    showRuntimeLabel: true,
    loadEntries: async () => {
      const libraryID = getCurrentLibraryID();
      const entries = libraryID
        ? await loadSearchableConversationHistory(libraryID)
        : [];
      return entries.filter(
        (entry) =>
          !pendingDeletionStore.isConversationPendingDeletion(
            entry.conversationKey,
          ),
      );
    },
    loadPage: async (limit) => {
      const libraryID = getCurrentLibraryID();
      if (!libraryID) return { entries: [], remaining: 0 };
      const page = await loadSearchableConversationHistoryPage(libraryID, {
        limit,
      });
      return {
        entries: page.entries.filter(
          (entry) =>
            !pendingDeletionStore.isConversationPendingDeletion(
              entry.conversationKey,
            ),
        ),
        remaining: page.remaining,
      };
    },
    loadDocument: (entry) => ensureHistorySearchDocument(entry),
    searchEntries: async (query) => {
      const libraryID = getCurrentLibraryID();
      if (!libraryID) {
        return {
          entries: [],
          resultsByKey: new Map<number, HistorySearchResult>(),
        };
      }
      try {
        return await searchIndexedConversationHistory(libraryID, query);
      } catch (err) {
        appLogger.warn("LLM: DB-backed history search popup failed", err);
        return await searchLoadedConversationHistory(libraryID, query);
      }
    },
    onSelect: async (entry) => {
      const loaded = await switchToHistoryEntry(entry);
      if (loaded && status)
        setStatus(status, t("Conversation loaded"), "ready");
      return loaded;
    },
    onDelete: async (entry) => {
      await queueHistoryDeletion(entry);
    },
    translate: t,
    log: (...args) => appLogger.warn("LLM: history search popup", args),
    resolveLabel: (entry) => resolveHistoryScopeChipLabel(entry),
    resolveScopeLabel: (entry) => resolveHistoryScopeLabel(entry),
  });

  const clearPendingDeletionCaches = (conversationKey: number) => {
    invalidateHistorySearchDocument(conversationKey);
  };

  const queueTurnDeletion = async (target: {
    conversationKey: number;
    userTimestamp: number;
    assistantTimestamp: number;
    userMessageID?: number;
    assistantMessageID?: number;
  }) => {
    if (!item) return;
    const ownership = captureOwnedPanelOperation("delete-turn");
    if (!ownership) return;
    if (isRequestPending(target.conversationKey)) {
      if (status) {
        setStatus(status, t("Cannot delete while generating"), "ready");
      }
      return;
    }
    const activeConversationKey = getConversationKey(item);
    if (activeConversationKey !== target.conversationKey) {
      if (status) setStatus(status, t("Delete target changed"), "error");
      return;
    }
    await ensureConversationLoaded(item as Zotero.Item, { body });
    if (
      !isOwnedPanelOperationCurrent(ownership, "delete-turn-load") ||
      !item ||
      getConversationKey(item) !== target.conversationKey
    ) {
      if (status) setStatus(status, t("Delete target changed"), "error");
      return;
    }
    const history = chatHistory.get(target.conversationKey) || [];
    const pair = findTurnPairByTimestamps(
      history,
      target.userTimestamp,
      target.assistantTimestamp,
    );
    if (!pair) {
      if (status) setStatus(status, t("No deletable turn found"), "error");
      return;
    }
    // A side chat lives only in memory: drop the turn there, with no
    // write-ahead deletion row and so no Undo.
    if (isEphemeralConversationKey(target.conversationKey)) {
      for (const message of [pair.assistantMessage, pair.userMessage]) {
        const index = history.indexOf(message);
        if (index >= 0) history.splice(index, 1);
      }
      setActiveEditSession(null);
      refreshChatPreservingScroll();
      if (status) setStatus(status, t("Turn deleted"), "ready");
      return;
    }

    const catalog = await conversationRepository.getCatalogEntry({
      system: getConversationSystem(),
      kind:
        resolveDisplayConversationKind(item) === "paper" ? "paper" : "global",
      conversationKey: target.conversationKey,
    });
    if (!isOwnedPanelOperationCurrent(ownership, "delete-turn-commit")) {
      return;
    }
    const turnDeletionInput = {
      conversationKey: target.conversationKey,
      system: getConversationSystem(),
      ...(catalog?.instanceID ? { instanceID: catalog.instanceID } : {}),
      ...(catalog?.kind ? { conversationKind: catalog.kind } : {}),
      ...(catalog?.libraryID ? { libraryID: catalog.libraryID } : {}),
      ...(catalog?.paperItemID ? { paperItemID: catalog.paperItemID } : {}),
      userTimestamp: Math.floor(target.userTimestamp),
      assistantTimestamp: Math.floor(target.assistantTimestamp),
      ...(pair.userMessage.id ? { userMessageID: pair.userMessage.id } : {}),
      ...(pair.assistantMessage.id
        ? { assistantMessageID: pair.assistantMessage.id }
        : {}),
      ...(catalog?.providerSessionId
        ? { providerSessionId: catalog.providerSessionId }
        : {}),
    };
    const queued =
      await pendingDeletionStore.queueTurnDeletion(turnDeletionInput);
    if (!queued) {
      if (status) {
        setStatus(status, t("Failed to queue deletion. Check logs."), "error");
      }
      return;
    }
    if (!isOwnedPanelOperationCurrent(ownership, "delete-turn-result")) {
      return;
    }
    invalidateHistorySearchDocument(target.conversationKey);
    setActiveEditSession(null);
    refreshChatPreservingScroll();
    if (status) setStatus(status, t("Turn deleted. Undo available."), "ready");
  };

  const findHistoryEntryByKey = (
    historyKind: "paper" | "global",
    conversationKey: number,
  ): ConversationHistoryEntry | null => {
    return (
      latestConversationHistory.find(
        (entry) =>
          entry.kind === historyKind &&
          entry.conversationKey === conversationKey,
      ) ||
      historySearchEntries.find(
        (entry) =>
          entry.kind === historyKind &&
          entry.conversationKey === conversationKey,
      ) ||
      null
    );
  };

  const getHistoryEntryRenameIdentity = (
    entry: ConversationHistoryEntry,
    system: ConversationSystem = entry.system,
  ): ConversationRenameIdentity => ({
    system,
    kind: entry.kind,
    conversationKey: entry.conversationKey,
  });

  const canRenameHistoryEntry = (entry: ConversationHistoryEntry): boolean =>
    isConversationRenameEligible({
      identity: getHistoryEntryRenameIdentity(entry),
      pendingDelete:
        entry.isPendingDelete ||
        pendingDeletionStore.isConversationPendingDeletion(
          entry.conversationKey,
        ),
      orphan: isOrphanHistoryEntry(entry),
      requestPending: isRequestPending(entry.conversationKey),
    });

  const getHistoryRowMenuEntry = (): ConversationHistoryEntry | null => {
    if (!historyRowMenuTarget) return null;
    return findHistoryEntryByKey(
      historyRowMenuTarget.kind,
      historyRowMenuTarget.conversationKey,
    );
  };

  const promptConversationRename = async (
    entry: ConversationHistoryEntry,
  ): Promise<string | null> => {
    const suggestedTitle = normalizeHistoryTitle(entry.title) || "";
    const raw = await showConversationRenameDialog(body.ownerDocument, {
      title: t("Rename chat"),
      initialTitle: suggestedTitle,
      confirmLabel: t("Rename"),
      cancelLabel: t("Cancel"),
    });
    if (raw === null) return null;
    const normalized = normalizeConversationTitleSeed(raw);
    if (!normalized) {
      if (status) setStatus(status, t("Chat title cannot be empty"), "error");
      return null;
    }
    return normalized;
  };

  const renameHistoryEntry = async (
    entry: ConversationHistoryEntry,
  ): Promise<void> => {
    const ownership = captureOwnedPanelOperation("rename-conversation");
    if (!ownership) return;
    if (isOrphanHistoryEntry(entry)) {
      if (status) {
        setStatus(status, t("This chat's source item was deleted"), "warning");
      }
      return;
    }
    if (
      entry.isPendingDelete ||
      pendingDeletionStore.isConversationPendingDeletion(entry.conversationKey)
    ) {
      return;
    }
    if (isRequestPending(entry.conversationKey)) {
      if (status) {
        setStatus(
          status,
          t("History is unavailable while generating"),
          "ready",
        );
      }
      return;
    }
    const target = getHistoryEntryRenameIdentity(entry);
    const renameGeneration = getConversationWriteGeneration(
      target.conversationKey,
    );
    const nextTitle = await promptConversationRename(entry);
    if (!nextTitle) return;
    if (
      !isOwnedPanelOperationCurrent(ownership, "rename-conversation-dialog")
    ) {
      return;
    }
    try {
      const renamed = await commitConversationRename({
        target,
        title: nextTitle,
        expectedGeneration: renameGeneration,
        findCurrentEntry: () =>
          findHistoryEntryByKey(target.kind, target.conversationKey),
        toIdentity: (currentEntry) =>
          getHistoryEntryRenameIdentity(currentEntry),
        // The surface guards; the standalone window passes all but the
        // row's own pending-delete flag, which its rows do not have.
        isEntryPendingDelete: (currentEntry) =>
          Boolean(currentEntry.isPendingDelete),
        isOrphan: (currentEntry) => isOrphanHistoryEntry(currentEntry),
        isRequestPending: (conversationKey) =>
          isRequestPending(conversationKey),
        isStillCurrent: () =>
          isOwnedPanelOperationCurrent(ownership, "rename-conversation-commit"),
      });
      if (!renamed) return;
      if (
        !isOwnedPanelOperationCurrent(ownership, "rename-conversation-result")
      ) {
        return;
      }
      invalidateHistorySearchDocument(target.conversationKey);
      await refreshGlobalHistoryHeader();
      if (status) setStatus(status, t("Conversation renamed"), "ready");
    } catch (err) {
      appLogger.warn("LLM: Failed to rename conversation", err);
      if (status)
        setStatus(status, t("Failed to rename conversation"), "error");
    }
  };

  const hydrateHistoryEntryForDeletion = async (
    entry: ConversationHistoryEntry,
    conversationSystem: ConversationSystem,
  ): Promise<ConversationHistoryEntry> => {
    try {
      const summary = await conversationRepository.getCatalogEntry({
        system: conversationSystem,
        kind: entry.kind,
        conversationKey: entry.conversationKey,
      });
      if (!summary || summary.kind !== entry.kind) return entry;
      return {
        ...entry,
        conversationID: summary.conversationID || entry.conversationID,
        libraryID: summary.libraryID || entry.libraryID,
        title: entry.title || summary.title || "",
        userTurnCount: summary.userTurnCount ?? entry.userTurnCount,
        paperItemID: summary.paperItemID || entry.paperItemID,
        catalogPaperItemID: summary.paperItemID || entry.catalogPaperItemID,
        sessionVersion: summary.sessionVersion || entry.sessionVersion,
        providerSessionId: summary.providerSessionId || entry.providerSessionId,
        scopedConversationKey:
          summary.scopedConversationKey || entry.scopedConversationKey,
      };
    } catch (err) {
      appLogger.warn("LLM: Failed to hydrate history row before deletion", {
        conversationKey: entry.conversationKey,
        error: err,
      });
      return entry;
    }
  };

  const rejectConversationDeletionWhileGenerating = (
    conversationKey: number,
  ): boolean => {
    if (!isRequestPending(conversationKey)) return false;
    if (status) {
      setStatus(status, t("Cannot delete while generating"), "ready");
    }
    return true;
  };

  const queueHistoryDeletion = async (
    entry: ConversationHistoryEntry,
    conversationSystem: ConversationSystem = entry.system,
  ): Promise<boolean> => {
    if (!item) return false;
    const ownership = captureOwnedPanelOperation("delete-conversation");
    if (!ownership) return false;
    if (!entry.deletable) return false;
    if (rejectConversationDeletionWhileGenerating(entry.conversationKey)) {
      return false;
    }
    const targetEntry = await hydrateHistoryEntryForDeletion(
      entry,
      conversationSystem,
    );
    if (!isOwnedPanelOperationCurrent(ownership, "delete-conversation-load")) {
      return false;
    }
    if (
      rejectConversationDeletionWhileGenerating(targetEntry.conversationKey)
    ) {
      return false;
    }
    const libraryID =
      normalizeHistoryPaperItemID(targetEntry.libraryID) ||
      getCurrentLibraryID();
    if (!libraryID) {
      if (status)
        setStatus(status, t("No active library for deletion"), "error");
      return false;
    }

    if (
      pendingDeletionStore.isConversationPendingDeletion(
        targetEntry.conversationKey,
      )
    ) {
      return false;
    }

    const wasActive = isHistoryEntryActive(targetEntry, conversationSystem);
    const queueResult = await queueWitnessedConversationDeletion({
      intent: {
        conversationKind: targetEntry.kind,
        conversationID: targetEntry.conversationID,
        conversationKey: targetEntry.conversationKey,
        libraryID,
        system: conversationSystem,
        paperItemID: targetEntry.paperItemID,
        providerSessionId: targetEntry.providerSessionId || undefined,
        title: targetEntry.title,
        wasActive,
      },
      // The panel's final check: it still owns the operation and the
      // conversation is not generating. It runs after the witness read with
      // no await before the queue call.
      finalCheck: () =>
        isOwnedPanelOperationCurrent(ownership, "delete-conversation-commit") &&
        !rejectConversationDeletionWhileGenerating(targetEntry.conversationKey),
    });
    if (queueResult.status === "refused") return false;
    if (queueResult.status === "failed") {
      if (status) {
        setStatus(status, t("Failed to queue deletion. Check logs."), "error");
      }
      await refreshGlobalHistoryHeader();
      return false;
    }
    const queued = queueResult.entry;
    if (
      !isOwnedPanelOperationCurrent(ownership, "delete-conversation-result")
    ) {
      return true;
    }

    // The intent is durable now.  Only after the write-ahead row exists may
    // the local search surface hide the conversation; a crash before this
    // point must not lose the user's deletion decision or leave a silently
    // filtered but otherwise live conversation.
    invalidateHistorySearchDocument(targetEntry.conversationKey);

    appLogger.debug("LLM: Queued history deletion", {
      kind: targetEntry.kind,
      conversationKey: targetEntry.conversationKey,
      libraryID,
      wasActive,
      expiresAt: queued.expiresAt,
    });
    if (wasActive) {
      // We already stepped off this chat above; remember where we came from so
      // an undo or an abandoned deletion can put the user back instead of
      // leaving them stranded on the fresh blank chat.
      getSurrenderedDeletionTargets().set(queued.id, {
        kind: targetEntry.kind,
        conversationKey: targetEntry.conversationKey,
      });
    }
    await refreshGlobalHistoryHeader();
    if (status)
      setStatus(status, t("Conversation deleted. Undo available."), "ready");
    return true;
  };

  /**
   * Delete the conversation currently mounted in this surface through the
   * exact same durable/undoable lifecycle as a history-row Delete action.
   *
   * The system, kind, key, and catalog data are captured before the first
   * await. This prevents a runtime-mode or item switch during hydration from
   * retargeting the destructive action to a different conversation.
   */
  const queueCurrentConversationDeletion = async (): Promise<boolean> => {
    syncStateFromDeps();
    const targetItem = item;
    if (!targetItem) return false;
    const ownership = captureOwnedPanelOperation("delete-current-conversation");
    if (!ownership) return false;

    const conversationSystem = getConversationSystem();
    const conversationKey = Math.floor(Number(getConversationKey(targetItem)));
    const kind = resolveDisplayConversationKind(targetItem);
    if (kind !== "global" && kind !== "paper") return false;
    if (!Number.isFinite(conversationKey) || conversationKey <= 0) {
      return false;
    }
    if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
      if (status) {
        setStatus(status, t("Deletion pending; retrying safely"), "warning");
      }
      return false;
    }
    if (rejectConversationDeletionWhileGenerating(conversationKey)) {
      return false;
    }

    const summary = await conversationRepository.getCatalogEntry({
      system: conversationSystem,
      kind,
      conversationKey,
    });
    if (
      !isOwnedPanelOperationCurrent(
        ownership,
        "delete-current-conversation-load",
      )
    ) {
      return false;
    }
    if (!summary || summary.kind !== kind) {
      if (status) {
        setStatus(status, t("No saved conversation to delete"), "warning");
      }
      return false;
    }

    const entry = createHistorySearchEntry({
      system: conversationSystem,
      kind,
      conversationID: summary.conversationID,
      conversationKey,
      title: summary.title,
      createdAt: summary.createdAt,
      lastActivityAt: summary.lastActivityAt,
      isDraft: summary.userTurnCount === 0,
      userTurnCount: summary.userTurnCount,
      paperItemID: summary.paperItemID,
      sessionVersion: summary.sessionVersion,
    });
    if (!entry) return false;

    return queueHistoryDeletion(
      {
        ...entry,
        libraryID: summary.libraryID,
        providerSessionId: summary.providerSessionId,
        scopedConversationKey: summary.scopedConversationKey,
      },
      conversationSystem,
    );
  };

  const createAndSwitchGlobalConversation = async (
    options: boolean | CreateConversationOptions = false,
  ): Promise<boolean> => {
    const { excludeConversationKey, forceFresh } =
      normalizeCreateConversationOptions(options);
    if (isNoteSession()) return false;
    const ownership = captureOwnedPanelOperation(
      "new-global-conversation",
      true,
    );
    if (!ownership) return false;
    closeHistoryNewMenu();
    const libraryID = getCurrentLibraryID();
    if (!libraryID) {
      if (status) {
        setStatus(
          status,
          t("No active library for global conversation"),
          "error",
        );
      }
      return false;
    }

    let targetConversationKey = 0;
    let reuseReason: "active-draft" | "latest-draft" | null = null;
    const system = getConversationSystem();
    // The conversation on screen may belong to another runtime: entering Codex
    // or Claude Code from a library chat runs this with the upstream chat still
    // mounted. Only a key from the target runtime's own key space may be
    // offered as that runtime's current draft — reusing a foreign key would
    // mount the new runtime on the other runtime's conversation, and the
    // panel's ownership check would then refuse every event aimed at it.
    const currentGlobalConversationKeyForSystem = (
      targetSystem: ConversationSystem,
    ): number => {
      if (!isGlobalMode()) return 0;
      const mountedItem = item;
      if (!mountedItem) return 0;
      const key = Math.floor(Number(getConversationKey(mountedItem) || 0));
      if (!Number.isFinite(key) || key <= 0) return 0;
      return isConversationKeyForKind(targetSystem, "global", key) ? key : 0;
    };
    const currentCandidate = (() => {
      // The active map only: a persisted pointer is not a current draft.
      const activeKey = () =>
        recallActive({
          system,
          libraryID,
          kind: "global",
          surface: selectionSurface(),
        });
      if (isRuntimeSystem(system)) {
        return currentGlobalConversationKeyForSystem(system) || activeKey();
      }
      return item &&
        isGlobalMode() &&
        isUpstreamGlobalConversationKey(Number(getConversationKey(item) || 0))
        ? getConversationKey(item)
        : activeKey();
    })();
    const normalizedCurrentCandidate = Number.isFinite(currentCandidate)
      ? Math.floor(currentCandidate)
      : 0;

    const freshDraft = await resolveFreshConversationDraft({
      system,
      kind: "global",
      libraryID,
      currentConversationKey: normalizedCurrentCandidate,
      excludeConversationKey,
      limit: GLOBAL_HISTORY_LIMIT,
    });
    if (
      !isOwnedPanelOperationCurrent(ownership, "new-global-conversation-load")
    ) {
      return false;
    }
    targetConversationKey = freshDraft.conversationKey;
    reuseReason =
      freshDraft.source === "current"
        ? "active-draft"
        : freshDraft.source === "listed"
          ? "latest-draft"
          : null;

    if (
      Math.floor(Number(targetConversationKey || 0)) === excludeConversationKey
    ) {
      targetConversationKey = 0;
    }
    if (!targetConversationKey) {
      if (status)
        setStatus(status, t("Failed to create conversation"), "error");
      return false;
    }

    appLogger.debug("LLM: + conversation action", {
      libraryID,
      targetConversationKey,
      action: reuseReason ? "reuse" : "create",
      reason: reuseReason || "new",
    });
    if (reuseReason) {
      await touchEmptyDraftActivity(targetConversationKey, "global");
      if (
        !isOwnedPanelOperationCurrent(
          ownership,
          "new-global-conversation-commit",
        )
      ) {
        return false;
      }
    }
    // Claude Code remembers the new key in the active map only here; its
    // pref is written when switchGlobalConversation commits the switch.
    remember(
      { system, libraryID, kind: "global", surface: selectionSurface() },
      targetConversationKey,
      { persist: system !== "claude_code" },
    );
    if (forceFresh) {
      clearTransientComposeStateForItem(targetConversationKey);
    }
    if (!(await switchGlobalConversation(targetConversationKey))) return false;
    if (status) {
      setStatus(
        status,
        reuseReason
          ? t("Reused existing new conversation")
          : t("Started new conversation"),
        "ready",
      );
    }
    inputBox.focus({ preventScroll: true });
    return true;
  };

  const createAndSwitchPaperConversation = async (
    options: boolean | CreateConversationOptions = false,
  ): Promise<boolean> => {
    const { excludeConversationKey, forceFresh } =
      normalizeCreateConversationOptions(options);
    if (!item) return false;
    const ownership = captureOwnedPanelOperation("new-paper-conversation");
    if (!ownership) return false;
    closeHistoryNewMenu();
    const paperItem = resolveCurrentPaperBaseItem();
    if (!paperItem) {
      if (status) {
        setStatus(status, t("Open a paper to start a paper chat"), "error");
      }
      return false;
    }
    setBasePaperItem(paperItem);
    const libraryID = getCurrentLibraryID();
    const paperItemID = Number(paperItem.id || 0);
    if (!libraryID || !Number.isFinite(paperItemID) || paperItemID <= 0) {
      if (status) {
        setStatus(status, t("No active paper for paper chat"), "error");
      }
      return false;
    }

    let targetConversationKey = 0;
    let reuseReason: "active-draft" | "existing-draft" | null = null;

    const system = getConversationSystem();
    const currentKey = Number(getConversationKey(item) || 0);
    const freshDraft = await resolveFreshConversationDraft({
      system,
      kind: "paper",
      libraryID,
      paperItemID,
      currentConversationKey: currentKey,
      excludeConversationKey,
    });
    if (
      !isOwnedPanelOperationCurrent(ownership, "new-paper-conversation-load")
    ) {
      return false;
    }
    targetConversationKey = freshDraft.conversationKey;
    reuseReason =
      freshDraft.source === "current"
        ? "active-draft"
        : freshDraft.source === "listed"
          ? "existing-draft"
          : null;
    if (
      Math.floor(Number(targetConversationKey || 0)) === excludeConversationKey
    ) {
      targetConversationKey = 0;
    }
    if (!targetConversationKey) {
      if (status) setStatus(status, t("Failed to create paper chat"), "error");
      return false;
    }

    appLogger.debug("LLM: + paper conversation action", {
      libraryID,
      paperItemID,
      targetConversationKey,
      action: reuseReason ? "reuse" : "create",
      reason: reuseReason || "new",
    });

    if (reuseReason) {
      await touchEmptyDraftActivity(targetConversationKey, "paper");
      if (
        !isOwnedPanelOperationCurrent(
          ownership,
          "new-paper-conversation-commit",
        )
      ) {
        return false;
      }
    }
    if (forceFresh) {
      clearTransientComposeStateForItem(targetConversationKey);
    }
    if (!(await switchPaperConversation(targetConversationKey))) return false;
    if (status) {
      setStatus(
        status,
        reuseReason
          ? t("Reused existing new chat")
          : t("Started new paper chat"),
        "ready",
      );
    }
    inputBox.focus({ preventScroll: true });
    return true;
  };

  /**
   * A fresh chat that starts with `messages` (Inline Ask's Continue in
   * sidebar, a side chat's Continue as main chat): the draft the panel's own
   * new-chat action would pick (an empty draft of the paper or library, or a
   * new one) gets the messages and a title before the panel opens it, so it
   * is never an empty draft. Like a fork, the rows are written first and the
   * switch loads them. With `forkSourceConversationKey`, the chat records a
   * fork link to that chat, anchored after the last seeded answer.
   */
  const createSeededConversation = async (params: {
    kind: "paper" | "global";
    /** The paper the messages are about; another paper is refused. */
    paperItemID?: number;
    messages: StoredChatMessage[];
    titleSeed: string;
    forkSourceConversationKey?: number;
  }): Promise<
    | { ok: true; conversationKey: number; system: ConversationSystem }
    | { ok: false; reason: "unavailable" | "failed" }
  > => {
    syncStateFromDeps();
    if (!item || !params.messages.length || isNoteSession()) {
      return { ok: false, reason: "unavailable" };
    }
    const ownership = captureOwnedPanelOperation("seeded-conversation");
    if (!ownership) return { ok: false, reason: "unavailable" };
    const libraryID = getCurrentLibraryID();
    if (!libraryID) return { ok: false, reason: "unavailable" };
    const system = getConversationSystem();
    const mountedKey = Math.floor(Number(getConversationKey(item) || 0));
    let paperItem: Zotero.Item | null = null;
    let paperItemID = 0;
    if (params.kind === "paper") {
      paperItem = resolveCurrentPaperBaseItem();
      paperItemID = Number(paperItem?.id || 0);
      const requestedPaperItemID = normalizeHistoryPaperItemID(
        params.paperItemID,
      );
      if (
        !paperItem ||
        !Number.isFinite(paperItemID) ||
        paperItemID <= 0 ||
        (requestedPaperItemID && requestedPaperItemID !== paperItemID)
      ) {
        return { ok: false, reason: "unavailable" };
      }
    }
    const freshDraft = await resolveFreshConversationDraft({
      system,
      kind: params.kind,
      libraryID,
      paperItemID: params.kind === "paper" ? paperItemID : undefined,
      // Only a key of this runtime's own key space may be reused as its draft.
      currentConversationKey: isConversationKeyForKind(
        system,
        params.kind,
        mountedKey,
      )
        ? mountedKey
        : 0,
    });
    const conversationKey = Math.floor(Number(freshDraft.conversationKey));
    if (!conversationKey || conversationKey <= 0) {
      return { ok: false, reason: "failed" };
    }
    if (!isOwnedPanelOperationCurrent(ownership, "seeded-conversation-load")) {
      return { ok: false, reason: "unavailable" };
    }
    // All or nothing for the messages: a failed write removes the rows it
    // stored, so the draft stays empty and a retry cannot make two copies.
    const stored = await storeSeededConversation(
      {
        writeMessage: (message) =>
          persistSeededConversationMessages(conversationKey, [message], system),
        // A frozen or retired conversation drops writes without an error.
        countMessages: async (limit) =>
          (
            await conversationRepository.loadMessages({
              system,
              conversationKey,
              limit,
            })
          ).length,
        deleteTurn: (userTimestamp, assistantTimestamp) =>
          conversationRepository.deleteTurnMessages({
            system,
            conversationKey,
            userTimestamp,
            assistantTimestamp,
          }),
        setTitle: (title) =>
          conversationRepository.touchCatalogTitle({
            system,
            kind: params.kind,
            conversationKey,
            title,
          }),
      },
      params.messages,
      params.titleSeed,
      (message, detail) =>
        appLogger.warn(message, { conversationKey, error: detail }),
    );
    if (!stored.ok) return { ok: false, reason: "failed" };
    // The messages are stored; from here the chat is in history even when
    // the panel cannot open it now. A missing fork link only hides the
    // "Forked from" marker, so its failure is logged, not returned.
    if (params.forkSourceConversationKey) {
      await recordSeededConversationForkLink({
        system,
        kind: params.kind,
        sourceConversationKey: params.forkSourceConversationKey,
        targetConversationKey: conversationKey,
        targetAnchorAssistantTimestamp: lastAssistantTimestamp(params.messages),
      }).catch((err) => {
        appLogger.warn("LLM: seeded chat fork link not recorded", {
          conversationKey,
          error: err,
        });
      });
    }
    // The composer's chips, images and files stay: they are the user's, as
    // the new-chat action keeps them unless it forces a fresh chat.
    chatHistory.delete(conversationKey);
    loadedConversationKeys.delete(conversationKey);
    invalidateHistorySearchDocument(conversationKey);
    const switched =
      params.kind === "global"
        ? await switchGlobalConversation(conversationKey)
        : Boolean(
            await switchPaperConversation(conversationKey, {
              paperItem: paperItem as Zotero.Item,
            }),
          );
    if (!switched) {
      appLogger.warn("LLM: seeded chat stored but not opened", {
        conversationKey,
      });
    }
    void refreshGlobalHistoryHeader();
    return { ok: true, conversationKey, system };
  };

  const lastAssistantTimestamp = (
    messages: readonly Pick<StoredChatMessage, "role" | "timestamp">[],
  ): number => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message?.role === "assistant") {
        return Math.floor(Number(message.timestamp) || 0);
      }
    }
    return 0;
  };

  /**
   * Links a seeded chat to the chat it branched from, as a fork does. Skipped
   * when the source has no answer to anchor on, or is the seeded chat itself
   * (an empty main chat reused as the draft).
   */
  const recordSeededConversationForkLink = async (params: {
    system: ConversationSystem;
    kind: "paper" | "global";
    sourceConversationKey: number;
    targetConversationKey: number;
    targetAnchorAssistantTimestamp: number;
  }): Promise<void> => {
    const sourceKey = Math.floor(Number(params.sourceConversationKey) || 0);
    if (
      sourceKey <= 0 ||
      sourceKey === params.targetConversationKey ||
      params.targetAnchorAssistantTimestamp <= 0
    ) {
      return;
    }
    const [sourceEntry, targetEntry, sourceMessages] = await Promise.all([
      conversationRepository.getCatalogEntry({
        system: params.system,
        kind: params.kind,
        conversationKey: sourceKey,
      }),
      conversationRepository.getCatalogEntry({
        system: params.system,
        kind: params.kind,
        conversationKey: params.targetConversationKey,
      }),
      conversationRepository.loadMessages({
        system: params.system,
        conversationKey: sourceKey,
        limit: 10_000,
      }),
    ]);
    const sourceAssistantTimestamp = lastAssistantTimestamp(sourceMessages);
    if (!sourceEntry || !targetEntry || sourceAssistantTimestamp <= 0) return;
    await recordConversationForkLink({
      targetConversationKey: targetEntry.conversationKey,
      targetInstanceID: targetEntry.instanceID,
      targetConversationID: targetEntry.conversationID,
      targetSystem: params.system,
      targetKind: targetEntry.kind,
      sourceConversationKey: sourceKey,
      sourceInstanceID: sourceEntry.instanceID,
      sourceConversationID: sourceEntry.conversationID,
      sourceSystem: params.system,
      sourceKind: sourceEntry.kind,
      sourceLibraryID: sourceEntry.libraryID,
      sourcePaperItemID: sourceEntry.paperItemID,
      sourceAssistantTimestamp,
      targetAnchorAssistantTimestamp: params.targetAnchorAssistantTimestamp,
      createdAt: Date.now(),
    });
  };

  // [webchat] Entering webchat mode anchors the panel on a dedicated,
  // catalog-hidden session row instead of a normal draft: webchat transcripts
  // live on the provider site, so nothing from the session may surface in the
  // local history list or claim a draft the user created.
  const ensureWebChatSessionPaperConversation = async (): Promise<boolean> => {
    if (!item) return false;
    const ownership = captureOwnedPanelOperation(
      "restore-webchat-conversation",
    );
    if (!ownership) return false;
    closeHistoryNewMenu();
    const paperItem = resolveCurrentPaperBaseItem();
    if (!paperItem) {
      if (status) {
        setStatus(status, t("Open a paper to start a paper chat"), "error");
      }
      return false;
    }
    setBasePaperItem(paperItem);
    const libraryID = getCurrentLibraryID();
    const paperItemID = Number(paperItem.id || 0);
    if (!libraryID || !Number.isFinite(paperItemID) || paperItemID <= 0) {
      if (status) {
        setStatus(status, t("No active paper for paper chat"), "error");
      }
      return false;
    }
    const session = await resolveWebChatSessionConversation({
      libraryID,
      paperItemID,
    });
    if (
      !isOwnedPanelOperationCurrent(
        ownership,
        "restore-webchat-conversation-load",
      )
    ) {
      return false;
    }
    if (!session?.conversationKey) {
      if (status) setStatus(status, t("Failed to create paper chat"), "error");
      return false;
    }
    // The resolve is async: if the user already picked a non-webchat model
    // again, switching now would snap the panel onto the hidden session row
    // and override the conversation they just navigated back to.
    if (!isWebChatMode()) return false;
    appLogger.debug("LLM: webchat session conversation", {
      libraryID,
      paperItemID,
      conversationKey: session.conversationKey,
      action: session.reused ? "reuse" : "create",
    });
    await switchPaperConversation(session.conversationKey);
    return true;
  };

  const runExplicitNewChatAction = async (action: () => Promise<void>) => {
    if (explicitNewChatInFlight) return;
    explicitNewChatInFlight = true;
    try {
      await action();
    } finally {
      explicitNewChatInFlight = false;
    }
  };

  const openHistoryRowMenuAtPointer = (
    entry: ConversationHistoryEntry,
    clientX: number,
    clientY: number,
  ) => {
    if (!historyRowMenu || !historyRowRenameBtn) return;
    historyRowMenuTarget = {
      kind: entry.kind,
      conversationKey: entry.conversationKey,
    };
    const renameDisabled = !canRenameHistoryEntry(entry);
    historyRowRenameBtn.disabled = renameDisabled;
    historyRowRenameBtn.setAttribute(
      "aria-disabled",
      renameDisabled ? "true" : "false",
    );
    positionMenuAtPointer(body, historyRowMenu, clientX, clientY);
    historyRowMenu.style.display = "grid";
  };

  if (historyNewBtn) {
    historyNewBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!item) return;
      // Allow creating new conversations even if another is generating.
      closeModelMenu();
      closeReasoningMenu();
      closeRetryModelMenu();
      closeSlashMenu();
      closeResponseMenu();
      closePromptMenu();
      closeExportMenu();
      closeHistoryMenu();

      // [webchat] In webchat mode, "+" creates a new ChatGPT conversation
      const { selectedEntry: _debugEntry } = getSelectedModelInfo();
      appLogger.debug(
        `[webchat] + clicked: authMode=${_debugEntry?.authMode}, entryId=${_debugEntry?.entryId}, isWebChat=${_debugEntry?.authMode === "webchat"}`,
      );
      if (isWebChatMode()) {
        // Clear local chat panel and mark the relay as needing a new chat.
        // The next send carries an explicit force_new_chat intent to the relay,
        // and we also trigger a remote new-chat command immediately.
        markNextWebChatSendAsNewChat();
        if (item) {
          clearTransientComposeStateForItem(item.id);
          updateImagePreviewPreservingScroll();
        }
        primeFreshWebChatPaperChipState();
        void (async () => {
          try {
            const [{ getRelayBaseUrl }, { sendNewChat }] = await Promise.all([
              import("../../../../webchat/relayServer"),
              import("../../../../webchat/client"),
            ]);
            await sendNewChat(getRelayBaseUrl());
          } catch (err) {
            appLogger.warn(
              "[webchat] Failed to trigger immediate new chat",
              err,
            );
          }
        })();
        const key = getConversationKey(item);
        // Never empty a chat another panel shows outside WebChat (this panel
        // is still moving to its own WebChat session).
        if (canIsolateConversationForWebChat(key, body)) {
          webChatIsolatedConversationKeys.add(key);
          chatHistory.set(key, []);
          loadedConversationKeys.add(key);
        }
        refreshChatPreservingScroll();
        if (status)
          setStatus(status, t("New chat — send a message to start"), "ready");
        return;
      }

      // Reuse an existing blank draft in the active mode, or create one if none
      // exists. Webchat above is the only mode where "+" always requests a new
      // remote conversation.
      void runExplicitNewChatAction(async () => {
        if (isGlobalMode()) {
          await createAndSwitchGlobalConversation(true);
        } else {
          await createAndSwitchPaperConversation(true);
        }
      });
    });
  }

  if (historyNewOpenBtn) {
    historyNewOpenBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (isNoteSession()) return;
      closeHistoryNewMenu();
      void runExplicitNewChatAction(async () => {
        await createAndSwitchGlobalConversation(true);
      });
    });
  }

  if (historyNewPaperBtn) {
    historyNewPaperBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (isNoteSession()) return;
      if (historyNewPaperBtn.disabled) return;
      closeHistoryNewMenu();
      void runExplicitNewChatAction(async () => {
        await createAndSwitchPaperConversation(true);
      });
    });
  }

  if (historyUndoBtn) {
    historyUndoBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const latest = pendingDeletionStore.getLatestPending();
      if (!latest) return;
      void pendingDeletionStore.undo(latest.id).then((undone) => {
        if (!status) return;
        if (undone) {
          setStatus(
            status,
            t(
              undone.kind === "turn"
                ? "Turn restored"
                : "Conversation restored",
            ),
            "ready",
          );
          return;
        }
        setStatus(status, t("Failed to restore. Check logs."), "error");
      });
    });
  }

  const renderPendingDeletionToast = () => {
    const latest = pendingDeletionStore.getLatestPending();
    if (!latest || latest.expiresAt <= Date.now()) {
      hideHistoryUndoToast();
      return;
    }
    if (latest.kind === "turn") {
      showTurnUndoToast();
      return;
    }
    showHistoryUndoToast();
  };

  const getSurrenderedDeletionTargets = (): Map<
    string,
    HistorySwitchTarget
  > => {
    let targets = surrenderedDeletionTargetsByBody.get(body);
    if (!targets) {
      targets = new Map<string, HistorySwitchTarget>();
      surrenderedDeletionTargetsByBody.set(body, targets);
    }
    return targets;
  };

  const getConversationDeletionSurfaceSnapshot =
    async (): Promise<ConversationDeletionSurfaceSnapshot | null> => {
      if (!item) return null;
      const activeConversationKey = Number(getConversationKey(item) || 0);
      if (
        !Number.isFinite(activeConversationKey) ||
        activeConversationKey <= 0
      ) {
        return null;
      }
      const registered = await getRegisteredConversationScope(
        Math.floor(activeConversationKey),
      );
      return {
        conversationKey: Math.floor(activeConversationKey),
        instanceID: registered?.instanceID || undefined,
        kind: isGlobalMode() ? "global" : "paper",
        system: getConversationSystem(),
      };
    };

  const leaveConversationForPendingDeletion = async (
    entry: PendingConversationDeletionEntry,
  ): Promise<boolean> => {
    return clearActiveConversationForPendingDeletion(entry.conversationKind, {
      createFreshGlobalConversation: () =>
        createAndSwitchGlobalConversation({
          forceFresh: true,
          excludeConversationKey: entry.conversationKey,
        }),
      createFreshPaperConversation: () =>
        createAndSwitchPaperConversation({
          forceFresh: true,
          excludeConversationKey: entry.conversationKey,
        }),
      log: (message, ...args) => appLogger.warn(message, ...args),
    });
  };

  const enqueueConversationDeletionEvent =
    createSerializedConversationDeletionEventQueue();

  // Every panel subscribes to the same store, so each one has to decide for
  // itself whether it is the surface showing the doomed chat.
  const handleConversationPendingDeletionEvent = async (
    eventType: PendingDeletionEvent["type"],
    entry: PendingConversationDeletionEntry,
    dropped = false,
  ): Promise<void> => {
    // The mounted item can have changed since this closure was created; the
    // surface snapshot below is only meaningful against the current one.
    syncStateFromDeps();
    const surrendered = getSurrenderedDeletionTargets();
    const action = resolveConversationDeletionSurfaceAction({
      eventType,
      entry,
      surface: await getConversationDeletionSurfaceSnapshot(),
      surrendered: surrendered.has(entry.id),
      dropped,
      // A follower window holds one chat: the panel never leaves it, and the
      // window closes when the deletion is final (standaloneWindow.ts).
      holdsOneChat: isTornSurface(selectionSurface()),
    });
    if (action.type === "leave") {
      const left = await leaveConversationForPendingDeletion(entry);
      if (left && action.remember) {
        surrendered.set(entry.id, {
          kind: entry.conversationKind,
          conversationKey: entry.conversationKey,
        });
      } else if (!action.remember) {
        // Nothing to come back to; drop the memory rather than leaking it.
        surrendered.delete(entry.id);
      }
      if (!left && status) {
        setStatus(
          status,
          t("Cannot delete active conversation right now"),
          "error",
        );
      }
    } else if (action.type === "restore") {
      surrendered.delete(entry.id);
      const restored = await switchToHistoryTarget({
        kind: entry.conversationKind,
        conversationKey: entry.conversationKey,
      });
      if (!restored && status) {
        setStatus(status, t("Could not load this conversation"), "error");
      }
    } else if (action.type === "forget") {
      surrendered.delete(entry.id);
    }
    await refreshGlobalHistoryHeader();
  };

  const onPendingDeletionEvent = (event: PendingDeletionEvent) => {
    // Self-heal: a body whose window is gone can never render again, and its
    // MutationObserver-based cleanup never fires when the whole window closed.
    try {
      if (body.isConnected === false) {
        disposePendingDeletionSubscriptionForBody(body);
        return;
      }
    } catch {
      disposePendingDeletionSubscriptionForBody(body);
      return;
    }
    renderPendingDeletionToast();
    if (event.entry.kind === "conversation") {
      const entry = event.entry;
      clearPendingDeletionCaches(entry.conversationKey);
      // The panel tombstones synchronously, in the subscriber itself, so the
      // key is retired before any queued handler or refresh runs.
      markCommittedConversationDeletionTombstone(event);
      void enqueueConversationDeletionEvent(() =>
        handleConversationPendingDeletionEvent(
          event.type,
          entry,
          Boolean(event.dropped),
        ),
      );
      return;
    }
    invalidateHistorySearchDocument(event.entry.conversationKey);
    if (
      (event.type === "undone" ||
        event.type === "finalized" ||
        event.type === "completed" ||
        event.type === "local-deleted") &&
      item &&
      getConversationKey(item) === event.entry.conversationKey
    ) {
      setActiveEditSession(null);
      refreshChatPreservingScroll();
    }
    void refreshGlobalHistoryHeader();
  };

  disposePendingDeletionSubscriptionForBody(body);
  pendingDeletionSubscriptionsByBody.set(
    body,
    pendingDeletionStore.subscribe(onPendingDeletionEvent),
  );

  // A chat created, renamed, deleted or answered anywhere (the other chat
  // surface, another sidebar panel, the agent API) reloads this panel's
  // history header and menu, and through onConversationHistoryChanged the
  // window's conversation list. One reload per panel per burst of changes;
  // none when this panel has already reloaded since the change. A panel
  // nobody can see (a reader tab not selected, a collapsed pane, a minimized
  // window) reloads once when it is shown again.
  const catalogReload = createCatalogReloadScheduler({
    defer: (run) => {
      const win = body.ownerDocument?.defaultView;
      if (win) win.setTimeout(run, 0);
    },
    isAlive: () => body.isConnected,
    isShown: () => isShownOnScreen(body),
    watchShown: (onMaybeShown) => watchChatPanelShown(body, onMaybeShown),
    reloadsStarted: () => historyReloadsStarted,
    reload: () => {
      // The reload rebuilds an open history menu; someone typing in its
      // search box keeps the focus.
      const active = body.ownerDocument?.activeElement as Element | null;
      const typingInSearch = Boolean(
        active?.classList?.contains("llm-history-menu-search-input") &&
        historyMenu?.contains(active),
      );
      void refreshGlobalHistoryHeader().then(() => {
        if (typingInSearch) restoreHistorySearchInputFocus();
      });
    },
  });
  disposeConversationCatalogSubscriptionForBody(body);
  const unsubscribeCatalogChanges = subscribeConversationCatalogChanges(
    catalogReload.onCatalogChanged,
  );
  catalogChangeSubscriptionsByBody.set(body, () => {
    unsubscribeCatalogChanges();
    catalogReload.dispose();
  });
  renderPendingDeletionToast();
  void pendingDeletionStore.sweepExpired("panel-init");

  // --- Paper chat | Library chat toggle ---
  // A tab click navigates exactly like picking a conversation in the history
  // menu: prime the target mode, switch, and roll the priming back on failure.
  // The library lock is the sidebar's; the standalone window has none.
  const resolveRememberedGlobalConversationKey = (libraryID: number): number =>
    isClaudeConversationSystem()
      ? recall({
          system: "claude_code",
          libraryID,
          kind: "global",
          surface: selectionSurface(),
        })
      : isCodexConversationSystem()
        ? recall({
            system: "codex",
            libraryID,
            kind: "global",
            surface: selectionSurface(),
          })
        : (() => {
            // The library lock is the sidebar's; the window and its side
            // chat have none.
            const lockedKey =
              selectionSurface() !== "embedded"
                ? null
                : getLockedGlobalConversationKey(libraryID);
            if (lockedKey !== null) return lockedKey;
            const activeKey = Number(
              recall({
                system: "upstream",
                libraryID,
                kind: "global",
                surface: selectionSurface(),
              }),
            );
            if (!isUpstreamGlobalConversationKey(activeKey)) return 0;
            return activeKey === GLOBAL_CONVERSATION_KEY_BASE
              ? buildDefaultUpstreamGlobalConversationKey(libraryID)
              : Math.floor(activeKey);
          })();

  const switchSidebarChatMode = async (
    requested: SidebarChatModeTab,
  ): Promise<void> => {
    if (!item) return;
    const paperItem =
      requested === "paper" ? resolveCurrentPaperBaseItem() : null;
    const action = resolveSidebarChatModeTabAction({
      requested,
      state: resolveSidebarChatModeToggleState({
        isGlobalMode: isGlobalMode(),
        isNoteSession: isNoteSession(),
        isWebChat: isWebChatMode(),
      }),
      hasPaper: Boolean(paperItem),
    });
    if (action === "noop") return;
    if (action === "no-paper") {
      if (status) {
        setStatus(status, t("Open a paper to start a paper chat"), "error");
      }
      return;
    }
    const libraryID = getCurrentLibraryID();
    if (action === "switch-library") {
      const targetGlobalKey = resolveRememberedGlobalConversationKey(libraryID);
      if (targetGlobalKey <= 0) {
        await createAndSwitchGlobalConversation();
        return;
      }
      const targetModeSnapshot = primeHistoryNavigationMode({
        system: getConversationSystem(),
        libraryID,
        surface: selectionSurface(),
        mode: "global",
        conversationKey: targetGlobalKey,
      });
      let loaded = false;
      try {
        loaded = await switchGlobalConversation(targetGlobalKey);
      } finally {
        if (!loaded) targetModeSnapshot.restore();
      }
      return;
    }
    const targetModeSnapshot = primeHistoryNavigationMode({
      system: getConversationSystem(),
      libraryID: normalizeHistoryPaperItemID(paperItem?.libraryID) || libraryID,
      surface: selectionSurface(),
      mode: "paper",
      paperItemID: paperItem?.id,
    });
    let loaded = false;
    try {
      loaded = await switchPaperConversation(undefined, { paperItem });
      if (!loaded && status) {
        setStatus(status, t("Could not load this conversation"), "error");
      }
    } finally {
      if (!loaded) targetModeSnapshot.restore();
    }
  };

  for (const tabButton of [paperChatTabBtn, libraryChatTabBtn]) {
    if (!tabButton) continue;
    const requested: SidebarChatModeTab =
      tabButton === libraryChatTabBtn ? "library" : "paper";
    tabButton.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      void switchSidebarChatMode(requested).catch((err) => {
        appLogger.warn("LLM: sidebar chat mode switch failed", err);
      });
    });
  }

  // The Stacked layout's mode chip: its hover switch picks a mode, and the
  // pick takes exactly the tabs' path.
  if (modeSwitch) {
    installSidebarModeSwitch(modeSwitch, (requested) => {
      void switchSidebarChatMode(requested).catch((err) => {
        appLogger.warn("LLM: sidebar chat mode switch failed", err);
      });
    });
  }

  if (historyToggleBtn) {
    historyToggleBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!item) return;
      // Allow history navigation even during generation.
      void (async () => {
        closeModelMenu();
        closeReasoningMenu();
        closeRetryModelMenu();
        closeSlashMenu();
        closeResponseMenu();
        closePromptMenu();
        closeExportMenu();
        closeHistoryNewMenu();

        // [webchat] Show ChatGPT conversation history
        if (isWebChatMode()) {
          if (isHistoryMenuOpen()) {
            closeHistoryMenu();
            return;
          }
          if (!historyMenu) return;
          await renderWebChatHistoryMenu();
          positionMenuBelowButton(body, historyMenu, historyToggleBtn);
          historyMenu.style.display = "flex";
          historyToggleBtn.setAttribute("aria-expanded", "true");
          return;
        }

        // The menu opens on one page of chats, however many it showed when
        // it was last closed.
        if (!isHistoryMenuOpen()) historyPageLimit = HISTORY_PAGE_SIZE;
        await refreshGlobalHistoryHeader();
        if (isHistoryMenuOpen()) {
          closeHistoryMenu();
          return;
        }
        if (!historyMenu) return;
        renderGlobalHistoryMenu();
        positionMenuBelowButton(body, historyMenu, historyToggleBtn);
        historyMenu.style.display = "flex";
        historyToggleBtn.setAttribute("aria-expanded", "true");
      })();
    });
  }

  if (historyMenu) {
    historyMenu.addEventListener("input", (e: Event) => {
      const target = e.target as HTMLInputElement | null;
      if (
        !target ||
        !target.classList.contains("llm-history-menu-search-input")
      )
        return;
      historySearchQuery = target.value || "";
      if (!normalizeHistorySearchQuery(historySearchQuery)) {
        cancelHistorySearchDebounce();
        void refreshHistorySearchMenu();
        return;
      }
      scheduleHistorySearchMenuRefresh();
    });
    historyMenu.addEventListener("keydown", (e: Event) => {
      const keyboardEvent = e as KeyboardEvent;
      const target = e.target as HTMLInputElement | null;
      if (
        !target ||
        !target.classList.contains("llm-history-menu-search-input") ||
        keyboardEvent.key !== "Escape"
      ) {
        return;
      }
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      collapseHistorySearch();
    });

    historyMenu.addEventListener("click", (e: Event) => {
      const target = e.target as Element | null;
      if (!target || !item) return;
      // Allow switching conversations even during generation.
      closeHistoryRowMenu();

      const searchTrigger = target.closest(
        ".llm-history-menu-search-trigger",
      ) as HTMLButtonElement | null;
      if (searchTrigger) {
        e.preventDefault();
        e.stopPropagation();
        closeHistoryMenu();
        historySearchPopupController.open();
        return;
      }

      // Rename button inside a history item
      const renameBtn = target.closest(
        ".llm-history-item-rename",
      ) as HTMLElement | null;
      if (renameBtn) {
        const row = renameBtn.closest(
          ".llm-history-item",
        ) as HTMLButtonElement | null;
        if (!row) return;
        e.preventDefault();
        e.stopPropagation();
        const parsedConversationKey = Number.parseInt(
          row.dataset.conversationKey || "",
          10,
        );
        if (
          !Number.isFinite(parsedConversationKey) ||
          parsedConversationKey <= 0
        ) {
          return;
        }
        const historyKind =
          row.dataset.historyKind === "paper" ? "paper" : "global";
        const entry = findHistoryEntryByKey(historyKind, parsedConversationKey);
        if (!entry) return;
        void renameHistoryEntry(entry);
        return;
      }

      // Delete button inside a history item
      const deleteBtn = target.closest(
        ".llm-history-item-delete",
      ) as HTMLElement | null;
      if (deleteBtn) {
        const row = deleteBtn.closest(
          ".llm-history-item",
        ) as HTMLButtonElement | null;
        if (!row) return;
        e.preventDefault();
        e.stopPropagation();
        const parsedConversationKey = Number.parseInt(
          row.dataset.conversationKey || "",
          10,
        );
        if (
          !Number.isFinite(parsedConversationKey) ||
          parsedConversationKey <= 0
        ) {
          return;
        }
        const historyKind =
          row.dataset.historyKind === "paper" ? "paper" : "global";
        const entry = findHistoryEntryByKey(historyKind, parsedConversationKey);
        if (!entry || !entry.deletable) return;
        void queueHistoryDeletion(entry);
        return;
      }

      // Click on a history item to switch conversation
      const row = target.closest(
        ".llm-history-item",
      ) as HTMLButtonElement | null;
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      const parsedConversationKey = Number.parseInt(
        row.dataset.conversationKey || "",
        10,
      );
      if (
        !Number.isFinite(parsedConversationKey) ||
        parsedConversationKey <= 0
      ) {
        return;
      }
      const historyKind =
        row.dataset.historyKind === "paper" ? "paper" : "global";
      const entry = findHistoryEntryByKey(historyKind, parsedConversationKey);
      void (async () => {
        let loaded = true;
        if (entry) {
          loaded = await switchToHistoryEntry(entry);
        } else {
          loaded =
            (await runExclusiveHistoryOpen(() =>
              historyKind === "paper"
                ? switchPaperConversation(parsedConversationKey)
                : switchGlobalConversation(parsedConversationKey),
            )) ?? false;
        }
        if (loaded && status) {
          setStatus(status, t("Conversation loaded"), "ready");
        }
      })();
    });

    historyMenu.addEventListener("contextmenu", (e: Event) => {
      const target = e.target as Element | null;
      if (!target || !item) return;
      // Allow context menu even during generation.
      const row = target.closest(
        ".llm-history-item",
      ) as HTMLButtonElement | null;
      if (!row) {
        closeHistoryRowMenu();
        return;
      }
      const parsedConversationKey = Number.parseInt(
        row.dataset.conversationKey || "",
        10,
      );
      if (
        !Number.isFinite(parsedConversationKey) ||
        parsedConversationKey <= 0
      ) {
        closeHistoryRowMenu();
        return;
      }
      const historyKind =
        row.dataset.historyKind === "paper" ? "paper" : "global";
      const entry = findHistoryEntryByKey(historyKind, parsedConversationKey);
      if (!entry) {
        closeHistoryRowMenu();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      closeHistoryNewMenu();
      closeModelMenu();
      closeReasoningMenu();
      closeRetryModelMenu();
      closeSlashMenu();
      closeResponseMenu();
      closePromptMenu();
      closeExportMenu();
      const mouse = e as MouseEvent;
      let { clientX, clientY } = mouse;
      if (
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY) ||
        (clientX === 0 && clientY === 0)
      ) {
        const rect = row.getBoundingClientRect();
        clientX = rect.left + Math.min(18, rect.width / 2);
        clientY = rect.top + Math.min(18, rect.height / 2);
      }
      openHistoryRowMenuAtPointer(entry, clientX, clientY);
    });
  }

  if (historyRowRenameBtn) {
    historyRowRenameBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const entry = getHistoryRowMenuEntry();
      closeHistoryRowMenu();
      if (!entry) return;
      void renameHistoryEntry(entry);
    });
  }

  return {
    refreshGlobalHistoryHeader: async () => {
      syncStateFromDeps();
      return refreshGlobalHistoryHeader();
    },
    switchGlobalConversation: async (
      nextConversationKey: number,
      options?: { quietHistory?: boolean },
    ) => {
      syncStateFromDeps();
      return switchGlobalConversation(nextConversationKey, options);
    },
    switchPaperConversation: async (
      nextConversationKey?: number,
      options?: {
        paperItem?: Zotero.Item | null;
        allowedCatalogPaperItemID?: number;
        quietHistory?: boolean;
      },
    ) => {
      syncStateFromDeps();
      return switchPaperConversation(nextConversationKey, options);
    },
    switchToHistoryTarget: async (target: HistorySwitchTarget) => {
      syncStateFromDeps();
      return switchToHistoryTarget(target);
    },
    createAndSwitchGlobalConversation: async (forceFresh = false) => {
      syncStateFromDeps();
      return createAndSwitchGlobalConversation(forceFresh);
    },
    createAndSwitchPaperConversation: async (forceFresh = false) => {
      syncStateFromDeps();
      return createAndSwitchPaperConversation(forceFresh);
    },
    createSeededConversation,
    ensureWebChatSessionPaperConversation: async () => {
      syncStateFromDeps();
      return ensureWebChatSessionPaperConversation();
    },
    runExplicitNewChatAction,
    // Row labels of the history search, for other lists of past chats that
    // must read the same: "(Creator, year)" or "Library chat", then the title.
    resolveHistoryScopeChipLabel,
    resolveHistoryScopeLabel,
    queueCurrentConversationDeletion,
    queueTurnDeletion,
    forkConversationFromTurn,
    isConversationPendingDeletion: (conversationKey: number) =>
      pendingDeletionStore.isConversationPendingDeletion(conversationKey),
    resetHistorySearchState,
    hasPendingTurnDeletionForConversation: (conversationKey: number) =>
      pendingDeletionStore.getPendingTurnsForConversation(conversationKey)
        .length > 0,
    searchConversationHistoryForWorkflowTest: async (query: string) => {
      syncStateFromDeps();
      const libraryID = getCurrentLibraryID();
      if (!libraryID) {
        return {
          entries: [] as Array<{ conversationKey: number; title: string }>,
          previews: [] as string[],
        };
      }
      let result: {
        entries: ConversationHistoryEntry[];
        resultsByKey: Map<number, HistorySearchResult>;
      };
      try {
        result = await searchIndexedConversationHistory(libraryID, query);
      } catch {
        result = await searchLoadedConversationHistory(libraryID, query);
      }
      return {
        entries: result.entries.map((entry) => ({
          conversationKey: entry.conversationKey,
          title: entry.title || "",
        })),
        previews: Array.from(result.resultsByKey.values()).map(
          (searchResult) => searchResult.previewText,
        ),
      };
    },
  };
}
