import { appLogger } from "../../core/logging";
import {
  closeNoteInlineWritingPopup,
  syncNoteInlineWritingPopup,
} from "./noteEditing/noteInlineWriting";
import {
  syncNoteBesideChat,
  syncOpenNoteContext,
} from "./noteEditing/openNoteContext";
import { getSidebarLayout } from "./sidebarLayout";
/**
 * Context Panel Module
 *
 * This is the main entry point for the LLM context panel, which provides
 * a chat interface in Zotero's reader/library side panel.
 *
 * The module is split into focused sub-modules:
 * - constants.ts   – shared constants
 * - types.ts       – shared type definitions
 * - state.ts       – module-level mutable state
 * - buildUI.ts     – UI construction
 * - setupHandlers.ts – event handler wiring
 * - chat.ts        – conversation logic, send/refresh
 * - shortcuts.ts   – shortcut rendering and management
 * - screenshot.ts  – screenshot capture from PDF reader
 * - pdfContext.ts   – PDF text extraction, chunking, BM25
 * - multiContextPlanner.ts – budget-first adaptive multi-context assembly
 * - notes.ts       – Zotero note creation from chat
 * - contextResolution.ts – tab/reader context resolution
 * - menuPositioning.ts   – dropdown/context menu positioning
 * - prefHelpers.ts – preference access helpers
 * - textUtils.ts   – text sanitization, formatting
 */

import { getLocaleID } from "../../utils/locale";
import { config, PANE_ID } from "./constants";
import type { PaperContextRef } from "./types";
import { isRuntimeConversationSystem } from "../../core/conversations/conversationSystems";
import {
  activeContextPanels,
  unregisterContextPanel,
  activeContextPanelRawItems,
  activeContextPanelStateSync,
  loadedConversationKeys,
  readerContextPanelRegistered,
  setReaderContextPanelRegistered,
  recentReaderSelectionCache,
} from "./state";
import { normalizeSelectedText, setStatus } from "./textUtils";
import { buildUI } from "./buildUI";
import { setupHandlers } from "./setupHandlers";
import { mountPanelShell } from "./panelMount";
import { ensureConversationLoaded, getConversationKey } from "./chat";
import { renderShortcuts } from "./shortcuts";
import { refreshChat } from "./chat";
import { prewarmQuoteSourcePageText } from "./quoteValidation/scheduling";
import {
  installPaperWarmOnIntent,
  type PaperWarmTarget,
} from "./paperWarmOnIntent";
import {
  beginChatRenderCycle,
  beginOwnedChatRenderCycle,
  claimAsyncChatRender,
  claimDeferredChatRender,
  setPanelRenderClaim,
  takePanelRenderClaim,
} from "./chatRenderCycle";
import { persistPendingChatScrollRestoreFromBody } from "./chatScrollSnapshots";
import {
  getActiveContextAttachmentFromTabs,
  getItemSelectionCacheKeys,
  resolvePanelContextLifecycleState,
  getSelectedTextContextQueryForItem,
  updateSelectedTextContextQueryForItem,
  type SelectedTextPageLocation,
} from "./contextResolution";
import { getZoteroTabsState } from "../../services/pdf/zoteroReaderTabs";
import {
  createNoteEditingSelectionTrackingLifecycle,
  type NoteEditingSelectionTrackingLifecycle,
} from "./noteEditing/selectionTrackingLifecycle";
import {
  ensurePDFTextCached,
  ensureNoteTextCached,
} from "../../services/paperContent/pdfContext";
import { getPageLabelForIndex } from "../../services/pdf/livePdfSelectionLocator";
import {
  closeReaderSelectionPopup,
  getFirstSelectionFromReader,
  getSelectionFromDocument,
} from "../../services/pdf/readerSelection";
import {
  createReaderSelectionTrackingLifecycle,
  unregisterReaderSelectionTrackingListener,
  type ReaderSelectionTrackingLifecycle,
  type ReaderSelectionTrackingReader,
} from "./readerSelectionTracking";
import { resolveReaderPopupPaperContext } from "./readerPopup";
import { captureScreenshotSelection, optimizeImageDataUrl } from "./screenshot";
import {
  locateReaderRegion,
  outermostWindowOf,
  rectFromWindowToDocument,
} from "../../services/pdf/readerRegionLocator";
import { getActiveReaderForSelectedTab } from "../../services/pdf/zoteroReaderTabs";
import { resolveReaderPopupPanelTarget } from "./readerPopupPanelRouting";
import {
  includeReaderSelectedText,
  refreshSelectedTextPanels,
  type IncludeReaderSelectedTextResult,
} from "./readerTextInclusion";
import {
  closeAllReaderSelectionPromptOverlays,
  openReaderSelectionPromptForChip,
} from "./selectionPrompt/readerSelectionPromptOverlay";
import {
  closeReaderOverlayForNewSelection,
  type ReaderOverlayAnchor,
} from "./selectionPrompt/readerOverlayShared";
import { selectionPromptAttachHint } from "./selectionPrompt/selectionPromptKeys";
import { sendPanelMessage } from "./panelRequestUI";
import { createInlineAskSparkIcon } from "./selectionPrompt/inlineAskOverlay";
import { openInlineAskCardForReader } from "./selectionPrompt/inlineAskReader";
import type { InlineAskPanelReach } from "./selectionPrompt/inlineAskContinue";
import { revealReaderChatPane } from "./dedicatedChatPane";
import {
  cloneInlineAskAnnotation,
  isInlineAskReader,
  type InlineAskPopupSnapshot,
} from "./selectionPrompt/inlineAskSnapshot";
import { t } from "../../utils/i18n";
import { shortcutText } from "../keyboardShortcuts";
import {
  resolveInitialPanelItemState,
  resolveConversationSystemForItem,
  resolveDisplayConversationKind,
  resolveShortcutMode,
} from "./portalScope";
import { resolveActiveLibraryID } from "../../utils/zoteroLibraryScope";
import { getLockedGlobalConversationKey } from "./prefHelpers";
import { isShownOnScreen } from "./shownOnScreen";
import {
  clearCompletedPanelLifecycleSignature,
  hasCompletedPanelLifecycleSignature,
  markCompletedPanelLifecycleSignature,
  type PanelLifecycleSignature,
} from "./panelLifecycleSignature";
import {
  hasPanelContextOwnerChanged,
  shouldRefreshContextSourceWithoutPanelRebuild,
} from "./panelContextLifecycle";
import { retainClaudeRuntimeForBody } from "../../claudeCode/runtimeRetention";
import {
  bindEmbeddedPanelHost,
  canLifecycleCommitPanelConversation,
  capturePanelOperationLease,
  evaluatePanelOwnership,
  isPanelOperationLeaseCurrent,
  renderPanelOwnershipBlocked,
} from "./panelHostOwnership";
import { getPanelHandle } from "./panelHandle";
import { pluginStylesheetHref } from "../../utils/pluginReload";

export {
  openStandaloneChat,
  getStandaloneActivePaperItemID,
  openYearlyRecapInChatWindow,
} from "./standaloneWindow";
import {
  isStandaloneWindowActive,
  notifyStandaloneItemChanged,
} from "./standaloneWindow";

// =============================================================================
// Public API
// =============================================================================

const LLM_STYLE_LINK_IDS = [
  `${config.addonRef}-styles`,
  `${config.addonRef}-katex-styles`,
];

export function unregisterLLMStyles(doc: Document): void {
  for (const id of LLM_STYLE_LINK_IDS) {
    doc.querySelectorAll(`[id="${id}"]`).forEach((el: Element) => el.remove());
  }
}

export function registerLLMStyles(win: _ZoteroTypes.MainWindow) {
  const doc = win.document;
  // After an in-place update the previous version's links are still here and
  // point at its CSS. Replace them rather than keep them.
  unregisterLLMStyles(doc);

  // Main styles
  const link = doc.createElement("link") as HTMLLinkElement;
  link.id = `${config.addonRef}-styles`;
  link.rel = "stylesheet";
  link.type = "text/css";
  link.href = pluginStylesheetHref("zoteroPane.css");
  doc.documentElement?.appendChild(link);

  // KaTeX styles for math rendering
  const katexLink = doc.createElement("link") as HTMLLinkElement;
  katexLink.id = `${config.addonRef}-katex-styles`;
  katexLink.rel = "stylesheet";
  katexLink.type = "text/css";
  katexLink.href = pluginStylesheetHref("vendor/katex/katex.min.css");
  doc.documentElement?.appendChild(katexLink);
}

function getPanelItemIdKey(item: Zotero.Item | null | undefined): string {
  const id = Math.floor(Number((item as any)?.id || 0));
  return Number.isFinite(id) && id > 0 ? `${id}` : "";
}

function getPanelContextItemIdKey(
  item: Zotero.Item | null | undefined,
): string {
  const state = resolvePanelContextLifecycleState(item);
  const id = state?.requiresAsyncResolution ? 0 : state?.contextItemId || 0;
  return id > 0 ? `${id}` : "";
}

function getPanelContextOwnerItemIdKey(
  item: Zotero.Item | null | undefined,
): string {
  const id = resolvePanelContextLifecycleState(item)?.ownerItemId || 0;
  return id > 0 ? `${id}` : "";
}

function getPanelContextSourceStateKey(
  item: Zotero.Item | null | undefined,
): string {
  const state = resolvePanelContextLifecycleState(item);
  if (!state) return "";
  const contextItemId = state.requiresAsyncResolution ? 0 : state.contextItemId;
  return [
    state.sourceKind,
    contextItemId > 0 ? `${contextItemId}` : "",
    state.supportKind || "",
    state.contentSourceMode || "",
    state.requiresAsyncResolution ? "async" : "sync",
  ].join(":");
}

function writePanelContextDataset(
  panelRoot: HTMLElement | null | undefined,
  rawItem: Zotero.Item | null | undefined,
) {
  if (!panelRoot) return;
  const rawContextItemKey = rawItem
    ? String(Number(rawItem.id || 0) || "")
    : "";
  panelRoot.dataset.contextItemId = getPanelContextItemIdKey(rawItem);
  panelRoot.dataset.contextOwnerItemId = getPanelContextOwnerItemIdKey(rawItem);
  panelRoot.dataset.contextSourceStateKey =
    getPanelContextSourceStateKey(rawItem);
  panelRoot.dataset.rawContextItemId = rawContextItemKey;
}

function buildPanelLifecycleSignature(
  rawItem: Zotero.Item | null | undefined,
  resolvedItem: Zotero.Item | null | undefined,
): PanelLifecycleSignature {
  const rawContextItem = rawItem || resolvedItem;
  return {
    conversationKey: resolvedItem ? `${getConversationKey(resolvedItem)}` : "0",
    rawContextItemId: getPanelContextOwnerItemIdKey(rawContextItem),
    contextItemId: "",
    conversationSystem:
      resolveConversationSystemForItem(resolvedItem) || "upstream",
    conversationKind: resolveDisplayConversationKind(resolvedItem) || "",
    shortcutMode: resolveShortcutMode(resolvedItem),
  };
}

function isPanelRootInitialized(
  panelRoot: HTMLElement | null | undefined,
): boolean {
  return Boolean(panelRoot?.dataset?.handlersInitialized);
}

function isPanelBodyInitialized(body: Element): boolean {
  return isPanelRootInitialized(
    body.querySelector("#llm-main") as HTMLElement | null,
  );
}

function isPanelConversationLoaded(
  resolvedItem: Zotero.Item | null | undefined,
): boolean {
  return (
    !resolvedItem ||
    loadedConversationKeys.has(getConversationKey(resolvedItem))
  );
}

let registeredReaderPaneID: string | false = false;

/**
 * Zotero keeps an item pane section element while a section with its paneID
 * is registered at the pane's next render, and the element keeps the hooks
 * of the plugin scope that created it. An update unregisters and registers
 * the same paneID back to back, so without this every item pane keeps the
 * old version's section, hooks, and chat panel. A render while the paneID is
 * unregistered removes them.
 */
function removeUnregisteredItemPaneSections(): void {
  for (const win of Zotero.getMainWindows()) {
    win.document
      .querySelectorAll("item-details")
      .forEach((details: Element) => {
        try {
          (
            details as Element & { renderCustomSections?: () => void }
          ).renderCustomSections?.();
        } catch (err) {
          appLogger.debug("LLM: item pane section cleanup skipped", err);
        }
      });
  }
}

export function unregisterReaderContextPanel(): void {
  if (registeredReaderPaneID) {
    Zotero.ItemPaneManager.unregisterSection(registeredReaderPaneID);
  }
  registeredReaderPaneID = false;
  setReaderContextPanelRegistered(false);
  removeUnregisteredItemPaneSections();
}

export function registerReaderContextPanel() {
  if (readerContextPanelRegistered) return;
  setReaderContextPanelRegistered(true);
  // Zotero unregistered the previous version's section after its shutdown;
  // drop its elements before this version registers the same paneID.
  removeUnregisteredItemPaneSections();
  // Generation counter: incremented on every onAsyncRender call so stale
  // (superseded) renders can bail out at each await point.
  let renderGeneration = 0;
  const lastItemChangeSignatures = new WeakMap<Element, string>();
  const setupEmbeddedPanelHandlers = (
    body: Element,
    rawItem: Zotero.Item | null | undefined,
  ) => {
    setupHandlers(body, rawItem);
  };
  // Clicking another paper in the library rebinds the same pane body. A
  // mounted paper chat moves to that paper in place instead of rebuilding
  // the whole panel and wiring every handler again; it then draws the chat
  // once, so the lifecycle's own chat renders are claimed up front.
  const switchEmbeddedPanelInPlace = (
    body: Element,
    rawItem: Zotero.Item | null | undefined,
    resolvedState: {
      item: Zotero.Item | null;
      basePaperItem?: Zotero.Item | null;
    },
  ): boolean => {
    const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
    const panelHandle = getPanelHandle(body);
    const nextItem = resolvedState.item;
    if (
      !nextItem ||
      !panelHandle ||
      !panelRoot ||
      !isPanelRootInitialized(panelRoot) ||
      !activeContextPanels.has(body)
    ) {
      return false;
    }
    const previousRawItem = activeContextPanelRawItems.get(body);
    // The panel resolves the next paper from the live raw item.
    activeContextPanelRawItems.set(body, rawItem || null);
    if (
      !panelHandle.switchToPaperItem(
        nextItem,
        resolvedState.basePaperItem || null,
        // A switch that cannot draw the paper falls back to the full remount.
        () => rebuildEmbeddedPanelForHost(body, rawItem, resolvedState),
      )
    ) {
      activeContextPanelRawItems.set(body, previousRawItem || null);
      return false;
    }
    writePanelContextDataset(panelRoot, rawItem || nextItem);
    setPanelRenderClaim(body, {
      kind: "sync-rendered",
      itemKey: getPanelItemIdKey(rawItem || null),
      cycle: beginOwnedChatRenderCycle(body),
    });
    return true;
  };
  const switchEmbeddedPanelForHost = (
    body: Element,
    rawItem: Zotero.Item | null | undefined,
    resolvedState: {
      item: Zotero.Item | null;
      basePaperItem?: Zotero.Item | null;
    },
  ): boolean => {
    const nextItem = resolvedState.item;
    if (!nextItem) return false;
    // A library-wide lock moves the panel to Library chat; that remounts.
    const nextSystem = resolveConversationSystemForItem(nextItem) || "upstream";
    const libraryID = Number(nextItem.libraryID || 0);
    if (
      nextSystem === "upstream" &&
      libraryID > 0 &&
      getLockedGlobalConversationKey(libraryID) !== null
    ) {
      return false;
    }
    const hostLease = capturePanelOperationLease(body);
    if (
      !canLifecycleCommitPanelConversation(
        body,
        nextItem,
        "embedded-switch",
        hostLease,
      )
    ) {
      return false;
    }
    clearCompletedPanelLifecycleSignature(body);
    persistPendingChatScrollRestoreFromBody(body);
    return switchEmbeddedPanelInPlace(body, rawItem, resolvedState);
  };
  const rebuildEmbeddedPanelForHost = (
    body: Element,
    rawItem: Zotero.Item | null | undefined,
    resolvedState: {
      item: Zotero.Item | null;
      basePaperItem?: Zotero.Item | null;
    },
  ) => {
    const hostLease = capturePanelOperationLease(body);
    if (
      !canLifecycleCommitPanelConversation(
        body,
        resolvedState.item,
        "embedded-rebuild",
        hostLease,
      )
    ) {
      renderPanelOwnershipBlocked(body, "embedded-rebuild", "unresolved");
      return;
    }
    clearCompletedPanelLifecycleSignature(body);
    persistPendingChatScrollRestoreFromBody(body);
    mountPanelShell({
      body,
      renderItem: resolvedState.item,
      beforeRegister: (panelRoot) =>
        writePanelContextDataset(panelRoot, rawItem || resolvedState.item),
      getMountedItem: () => resolvedState.item,
      rawItem: rawItem || null,
      retainFor: resolvedState.item,
      setupItem: rawItem,
    });
    const chatRenderCycle = beginChatRenderCycle(body);
    setPanelRenderClaim(body, {
      kind: "sync-rendered",
      itemKey: getPanelItemIdKey(rawItem || null),
      cycle: chatRenderCycle,
    });
    void (async () => {
      try {
        if (resolvedState.item)
          await ensureConversationLoaded(resolvedState.item, { body });
        if (!isPanelOperationLeaseCurrent(hostLease)) return;
        if (!claimDeferredChatRender(body, chatRenderCycle)) return;
        refreshChat(body, resolvedState.item);
      } catch (err) {
        appLogger.warn("LLM: embedded panel reconciliation failed", err);
      }
    })();
  };
  // Zotero draws the head icon in a 16px box and the rail icon at its own
  // size in a 28px button, so each slot gets the icon drawn for its size,
  // as Zotero's own itempane/16 and itempane/20 icons are.
  registeredReaderPaneID = Zotero.ItemPaneManager.registerSection({
    paneID: PANE_ID,
    pluginID: config.addonID,
    header: {
      l10nID: getLocaleID("llm-panel-head"),
      icon: `chrome://${config.addonRef}/content/icons/icon-sidebar-16.svg`,
    },
    sidenav: {
      l10nID: getLocaleID("llm-panel-sidenav-tooltip"),
      icon: `chrome://${config.addonRef}/content/icons/icon-sidebar-20.svg`,
    },
    onInit: ({ body, setEnabled, tabType }) => {
      body
        .closest("item-pane-custom-section")
        ?.classList.add("llm-dedicated-chat-pane");
      // The dedicated view has no accordion header and must stay open even
      // when another Zotero section runs its "collapse other sections" action.
      const section = body.closest("collapsible-section") as
        | (Element & { collapsible: boolean })
        | null;
      if (section) {
        section.collapsible = getSidebarLayout() === "stacked";
        if (!section.collapsible) section.setAttribute("open", "true");
      }
      setEnabled(true);
      appLogger.debug(`LLM: panel init tabType=${tabType}`);
    },
    onItemChange: ({ body, setEnabled, tabType, item }) => {
      setEnabled(true);
      bindEmbeddedPanelHost(body, item || null, tabType);
      const resolvedState = resolveInitialPanelItemState(item);
      const mountedVerdict = evaluatePanelOwnership(body, resolvedState.item);
      if (
        mountedVerdict === "host-mismatch" ||
        (mountedVerdict === "unresolved" && isPanelBodyInitialized(body))
      ) {
        if (!switchEmbeddedPanelForHost(body, item || null, resolvedState)) {
          renderPanelOwnershipBlocked(body, "onItemChange", mountedVerdict);
          rebuildEmbeddedPanelForHost(body, item || null, resolvedState);
        }
      }
      const selectedTabId = getZoteroTabsState()?.selectedID;
      const itemChangeSignature = [
        tabType || "",
        selectedTabId ?? "",
        getPanelItemIdKey(item || null),
      ].join("|");
      if (itemChangeSignature === lastItemChangeSignatures.get(body)) {
        return true;
      }
      lastItemChangeSignatures.set(body, itemChangeSignature);
      if (isStandaloneWindowActive()) {
        notifyStandaloneItemChanged(item || null);
      }
      return true;
    },
    onRender: ({ body, item, tabType }) => {
      bindEmbeddedPanelHost(body, item || null, tabType);
      const lifecycleLease = capturePanelOperationLease(body);
      try {
        const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
        // Treat missing panel root as needing a full render — the body may
        // belong to a tab that onAsyncRender never fired for.
        // Also treat an uninitialized shell as incomplete.  Zotero can fire a
        // superseded async render after buildUI() but before setupHandlers();
        // that leaves a blank chat box and default "Model: ..." controls.
        const needsFullRender =
          !activeContextPanels.has(body) ||
          !panelRoot ||
          !isPanelRootInitialized(panelRoot) ||
          Boolean(panelRoot.dataset.ownershipBlocked);

        const resolvedState = resolveInitialPanelItemState(item);
        const expectedSystem =
          resolveConversationSystemForItem(resolvedState.item) || "upstream";

        // Also check if a global lock requires switching to open chat
        const libraryID =
          resolveActiveLibraryID() ||
          (resolvedState.item
            ? Number(resolvedState.item.libraryID || 0)
            : 0) ||
          (item ? Number(item.libraryID || 0) : 0);
        const lockedKey = isRuntimeConversationSystem(expectedSystem)
          ? null
          : libraryID > 0
            ? getLockedGlobalConversationKey(libraryID)
            : null;
        const currentKind = panelRoot?.dataset?.conversationKind;
        const currentItemKey = panelRoot?.dataset?.itemId;
        const currentSystem = panelRoot?.dataset?.conversationSystem || "";
        const currentContextItemKey = panelRoot?.dataset?.contextItemId || "";
        const currentRawContextItemKey =
          panelRoot?.dataset?.rawContextItemId || "";
        const currentContextOwnerItemKey =
          panelRoot?.dataset?.contextOwnerItemId || "";
        const currentContextSourceStateKey =
          panelRoot?.dataset?.contextSourceStateKey || "";
        // Lock is stale if:
        // - lock active + panel in paper mode (need to switch to global)
        // - lock active + panel shows different global conversation
        // - lock cleared + panel still in global mode (need to switch back to paper)
        const lockStale =
          (lockedKey !== null &&
            (currentKind === "paper" ||
              (currentItemKey !== undefined &&
                currentItemKey !== String(lockedKey)))) ||
          (lockedKey === null && currentKind === "global" && !needsFullRender);

        // Detect if the active item has changed (e.g. user switched reader tabs).
        // If so, the panel must fully re-render to switch conversations.
        const storedItemKey = panelRoot?.dataset?.itemId;
        const newItemKey = resolvedState.item
          ? String(getConversationKey(resolvedState.item))
          : "0";
        const rawContextItem = item || resolvedState.item;
        const rawContextItemKey = rawContextItem
          ? String(Number(rawContextItem.id || 0) || "")
          : "";
        const newContextOwnerItemKey =
          getPanelContextOwnerItemIdKey(rawContextItem);
        const newContextSourceStateKey =
          getPanelContextSourceStateKey(rawContextItem);
        const itemChanged =
          !needsFullRender &&
          storedItemKey !== undefined &&
          storedItemKey !== newItemKey;
        const contextDecision = {
          needsFullRender,
          storedItemKey,
          newItemKey,
          currentKind,
          currentRawContextItemKey,
          rawContextItemKey,
          currentContextOwnerItemKey,
          newContextOwnerItemKey,
          currentContextSourceStateKey:
            currentContextSourceStateKey || currentContextItemKey,
          newContextSourceStateKey,
        };
        const contextOwnerChanged =
          hasPanelContextOwnerChanged(contextDecision);
        const sameOwnerContextSourceChanged =
          shouldRefreshContextSourceWithoutPanelRebuild(contextDecision);
        const systemChanged =
          !needsFullRender && currentSystem !== expectedSystem;

        if (
          needsFullRender ||
          lockStale ||
          itemChanged ||
          contextOwnerChanged ||
          systemChanged
        ) {
          // Build and attach synchronously so host identity is corrected even
          // when Zotero reveals a reused pane without a useful async render.
          // A plain change of paper moves the mounted panel in place instead.
          const onlyPaperChanged =
            !needsFullRender && !lockStale && !systemChanged;
          if (
            !onlyPaperChanged ||
            !switchEmbeddedPanelForHost(body, item, resolvedState)
          ) {
            rebuildEmbeddedPanelForHost(body, item, resolvedState);
          }
        } else {
          // Same item — keep item reference current so delegated handlers
          // (e.g. Add Text) always resolve the active item.
          if (
            !canLifecycleCommitPanelConversation(
              body,
              resolvedState.item,
              "onRender-current-item-commit",
              lifecycleLease,
            )
          ) {
            return;
          }
          activeContextPanels.set(body, () => resolvedState.item);
          activeContextPanelRawItems.set(body, item || null);
          writePanelContextDataset(panelRoot, rawContextItem);
          void retainClaudeRuntimeForBody(body, resolvedState.item);
          if (sameOwnerContextSourceChanged) {
            persistPendingChatScrollRestoreFromBody(body);
            setPanelRenderClaim(body, {
              kind: "context-refresh",
              itemKey: getPanelItemIdKey(item || null),
            });
            const panelHandle = getPanelHandle(body);
            if (panelHandle) {
              panelHandle.refreshContextSourceForCurrentItem();
            } else {
              activeContextPanelStateSync.get(body)?.();
            }
          }
        }
      } catch {
        /* ignore */
      }
    },
    onAsyncRender: async ({ body, item, setEnabled }) => {
      setEnabled(true);
      installPaperWarmOnIntent(
        body,
        resolveIntentPaperWarmTarget(body),
        warmPanelPaper,
      );

      const resolvedInitialState = resolveInitialPanelItemState(item);
      const resolvedItem = resolvedInitialState.item;
      const lifecycleSignature = buildPanelLifecycleSignature(
        item || null,
        resolvedItem,
      );
      const mountedRoot = body.querySelector<HTMLElement>("#llm-main");
      const initialized = isPanelRootInitialized(mountedRoot);
      if (
        initialized &&
        hasCompletedPanelLifecycleSignature(body, lifecycleSignature, {
          conversationLoaded: isPanelConversationLoaded(resolvedItem),
        })
      ) {
        return;
      }

      // Take the latest onRender's claim in this synchronous prefix, before
      // any await AND before bumping renderGeneration. Ownership is bound to
      // the item whose onRender last ran: a mismatch means this async render
      // has been superseded and must bail with zero side effects — bumping
      // the generation first would cancel the rightful in-flight render, and
      // consuming the newer render's claim is how a stale async render used
      // to paint the previous item's conversation into the new panel.
      const renderClaim = takePanelRenderClaim(
        body,
        getPanelItemIdKey(item || null),
      );
      if (renderClaim.outcome === "stale") return;

      const hostLease = capturePanelOperationLease(body);
      if (!hostLease) {
        if (initialized) {
          renderPanelOwnershipBlocked(body, "onAsyncRender", "unresolved");
        }
        return;
      }

      const thisGeneration = ++renderGeneration;
      // The rail and tab selection can request the same pane while the first
      // load is awaiting history. The first request took the one-shot claim.
      // Keep its live composer only for the same item and conversation.
      const syncAlreadyRendered =
        renderClaim.outcome === "sync-rendered" ||
        (renderClaim.outcome === "none" &&
          initialized &&
          !mountedRoot?.dataset.ownershipBlocked &&
          activeContextPanels.has(body) &&
          Boolean(resolvedItem) &&
          mountedRoot?.dataset.rawContextItemId ===
            getPanelItemIdKey(item || resolvedItem) &&
          evaluatePanelOwnership(body, resolvedItem) === "match");
      // The cycle travels inside the claim, so it is exactly the cycle begun
      // by the onRender that left it; claiming is affine to this cycle so a
      // stale async render cannot steal a newer cycle's claim.
      const sharedChatRenderCycle =
        renderClaim.outcome === "sync-rendered" ? renderClaim.cycle : null;
      const contextRefreshOnly =
        renderClaim.outcome === "context-refresh" && Boolean(mountedRoot);
      if (
        !canLifecycleCommitPanelConversation(
          body,
          resolvedItem,
          "onAsyncRender-commit",
          hostLease,
        )
      ) {
        return;
      }
      if (contextRefreshOnly) {
        activeContextPanels.set(body, () => resolvedItem);
        activeContextPanelRawItems.set(body, item || null);
      } else if (!syncAlreadyRendered) {
        persistPendingChatScrollRestoreFromBody(body);
        buildUI(body, resolvedItem);
        const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
        writePanelContextDataset(panelRoot, item || resolvedItem);
        activeContextPanelRawItems.set(body, item || null);
      }

      if (resolvedItem) {
        await ensureConversationLoaded(resolvedItem, { body });
      }
      // Bail if a newer render has started while we were awaiting.
      if (renderGeneration !== thisGeneration) return;
      if (!isPanelOperationLeaseCurrent(hostLease)) return;
      await renderShortcuts(
        body,
        resolvedItem,
        !resolvedItem && body.closest(".llm-dedicated-chat-pane")
          ? "paper"
          : resolveShortcutMode(resolvedItem),
      );
      if (renderGeneration !== thisGeneration) return;
      if (!isPanelOperationLeaseCurrent(hostLease)) return;
      if (!syncAlreadyRendered && !contextRefreshOnly) {
        setupEmbeddedPanelHandlers(body, item);
      }
      if (contextRefreshOnly) {
        const panelHandle = getPanelHandle(body);
        if (panelHandle) {
          panelHandle.refreshContextSourceForCurrentItem();
        } else {
          activeContextPanelStateSync.get(body)?.();
        }
      }
      if (claimAsyncChatRender(body, sharedChatRenderCycle)) {
        refreshChat(body, resolvedItem);
      }
      markCompletedPanelLifecycleSignature(body, lifecycleSignature);
      // The PDF's own text is read when the user starts using this chat
      // (installPaperWarmOnIntent above), never while the PDF opens (#524).
      // A note is small and read straight from Zotero, so it stays eager.
      if (!getActiveContextAttachmentFromTabs() && (item as any)?.isNote?.()) {
        void ensureNoteTextCached(item!);
      }
    },
  });
}

/**
 * The paper a panel's chat would read: the PDF open in the selected reader
 * tab, which is the panel the user is typing in.
 */
function resolveIntentPaperWarmTarget(
  body: Element,
): () => PaperWarmTarget | null {
  return () => {
    const contextItem = getActiveContextAttachmentFromTabs();
    if (!contextItem) return null;
    const panelItem = activeContextPanels.get(body)?.() || null;
    return {
      contextItemId: contextItem.id,
      conversationKey: panelItem ? getConversationKey(panelItem) : 0,
    };
  };
}

function warmPanelPaper(target: PaperWarmTarget): void {
  const contextItem = Zotero.Items.get(target.contextItemId);
  if (!contextItem) return;
  // Context extraction seeds PDF page text when it reads the PDF; the
  // prewarm then fills it from Zotero's full-text cache or PDFWorker when
  // that read came from MinerU or an earlier cache, and re-checks this
  // conversation's quote cards if it added the page text.
  void ensurePDFTextCached(contextItem).finally(() => {
    void prewarmQuoteSourcePageText({
      conversationKey: target.conversationKey,
      contextItemIds: [target.contextItemId],
    });
  });
}

type ReaderTextSelectionPopupHandler =
  _ZoteroTypes.Reader.EventHandler<"renderTextSelectionPopup">;

/** What the reader helpers below read from a reader event: its reader and document. */
type ReaderEventContext = Pick<
  Parameters<ReaderTextSelectionPopupHandler>[0],
  "reader" | "doc"
>;

/** Add Text outcome plus the panel body it targeted, for the follow-up prompt. */
type ReaderPopupAddTextActionResult = {
  result: IncludeReaderSelectedTextResult | null;
  targetBody: Element | null;
  /** The conversation the selection was added to. */
  conversationKey: number | null;
  /** The paper context the chip was stored with. */
  paperContext: PaperContextRef | null;
};

const EMPTY_READER_POPUP_ADD_TEXT_RESULT: ReaderPopupAddTextActionResult = {
  result: null,
  targetBody: null,
  conversationKey: null,
  paperContext: null,
};

/** Reads a boolean popup pref; anything but false (or "false") is on. */
function readPopupTogglePref(name: string): boolean {
  const value = Zotero.Prefs.get(`${config.prefsPrefix}.${name}`, true);
  return value !== false && `${value || ""}`.toLowerCase() !== "false";
}

/** The page of the selection popup's annotation draft. */
function readPopupAnnotationPage(
  annotation: unknown,
  reader: unknown,
): { pageIndex: number | null; pageLabel: string | undefined } {
  const popupAnnotation = annotation as {
    pageIndex?: unknown;
    pageLabel?: unknown;
    position?: {
      pageIndex?: unknown;
      pageLabel?: unknown;
    } | null;
  } | null;
  const rawPopupPageIndex =
    popupAnnotation?.position?.pageIndex ?? popupAnnotation?.pageIndex;
  const parsedPopupPageIndex = Number(rawPopupPageIndex);
  const pageIndex =
    Number.isFinite(parsedPopupPageIndex) && parsedPopupPageIndex >= 0
      ? Math.floor(parsedPopupPageIndex)
      : null;
  const rawPopupPageLabel =
    popupAnnotation?.position?.pageLabel ?? popupAnnotation?.pageLabel;
  const pageLabel =
    typeof rawPopupPageLabel === "string" && rawPopupPageLabel.trim()
      ? rawPopupPageLabel.trim()
      : pageIndex !== null
        ? getPageLabelForIndex(reader as any, pageIndex)
        : undefined;
  return { pageIndex, pageLabel };
}

/**
 * Attaches the reader box's text to the chip that Add Text made (or found)
 * as its question. The chip is found by the same text, source, paper
 * context, and context item that Add Text stored; its page is ignored, so a
 * page that arrived later still matches. Returns false when no chip matches.
 */
function attachReaderSelectionQuestion(input: {
  body: Element;
  conversationKey: number;
  selectedText: string;
  paperContext: PaperContextRef | null;
  contextItemId: number | undefined;
  pageIndex: number | undefined;
  question: string;
}): boolean {
  const { body, conversationKey, selectedText, paperContext } = input;
  const updated = updateSelectedTextContextQueryForItem(
    conversationKey,
    selectedText,
    "pdf",
    paperContext,
    input.question,
    input.contextItemId,
    input.pageIndex,
  );
  if (!updated) return false;
  // The chip stays collapsed; its card shows the question on hover or click.
  refreshSelectedTextPanels(body, conversationKey);
  const status = body.querySelector("#llm-status") as HTMLElement | null;
  if (status) {
    setStatus(status, t("Question attached to the selected text"), "ready");
  }
  const composer = body.querySelector("#llm-input") as HTMLElement | null;
  composer?.focus({ preventScroll: true });
  return true;
}

/**
 * The reader tab's own context panel, as Add Text routes to it: also while
 * the standalone window is open. Null when the tab has no mounted panel.
 */
function resolveReaderPopupPanel(
  event: ReaderEventContext,
): ReturnType<typeof resolveReaderPopupPanelTarget> {
  return resolveReaderPopupPanelTarget({
    preferredDocument: event.doc.defaultView?.top?.document || null,
    documents: collectReaderPopupDocuments(event),
    tabID: readReaderTabID(event),
  });
}

/** The popup's documents and every main window's: where reader panes live. */
function collectReaderPopupDocuments(event: ReaderEventContext): Set<Document> {
  const docs = new Set<Document>();
  const pushDoc = (doc?: Document | null) => {
    if (doc) docs.add(doc);
  };
  pushDoc(event.doc);
  pushDoc(event.doc.defaultView?.top?.document || null);
  try {
    pushDoc(Zotero.getMainWindow()?.document || null);
  } catch (_err) {
    void _err;
  }
  try {
    const wins = Zotero.getMainWindows?.() || [];
    for (const win of wins) {
      pushDoc(win?.document || null);
    }
  } catch (_err) {
    void _err;
  }
  return docs;
}

function readReaderTabID(event: ReaderEventContext): string | number | null {
  const readerWithTab = event.reader as unknown as {
    tabID?: string | number | null;
    _tabID?: string | number | null;
  };
  return readerWithTab.tabID ?? readerWithTab._tabID ?? null;
}

/** How long Continue in sidebar waits for a revealed panel to mount. */
const READER_PANEL_REACH_TIMEOUT_MS = 4000;

/**
 * Continue in sidebar's route to the reader tab's own panel: shows the
 * tab's chat when it is hidden, waits for its panel to publish a handle,
 * and runs the request there. Null when no panel answered in time.
 */
function createReaderPanelReach(
  event: ReaderEventContext,
): InlineAskPanelReach {
  return async (input) => {
    // A collapsed pane still lays the panel out a few pixels wide, so only
    // the tab's side navigation knows whether the chat shows. The tab's
    // pane lives in a main window, not in the reader's own document.
    const tabID = readReaderTabID(event);
    for (const doc of collectReaderPopupDocuments(event)) {
      try {
        if (revealReaderChatPane(doc, tabID)) break;
      } catch (err) {
        appLogger.warn("LLM: could not reveal the reader chat", err);
      }
    }
    const deadline = Date.now() + READER_PANEL_REACH_TIMEOUT_MS;
    for (;;) {
      const current = resolveReaderPopupPanel(event);
      const handle = current ? getPanelHandle(current.body) : undefined;
      if (handle) return handle.startConversationWithTurns(input);
      if (Date.now() >= deadline) {
        appLogger.warn(
          "LLM: Continue in sidebar found no reader panel to take the chat",
        );
        return null;
      }
      await Zotero.Promise.delay(50);
    }
  };
}

/** The conversation key of a reader panel, or null (never 0). */
function readPanelConversationKey(
  target: ReturnType<typeof resolveReaderPopupPanelTarget>,
): number | null {
  const key = Math.floor(Number(target?.root.dataset.itemId || 0));
  return Number.isFinite(key) && key > 0 ? key : null;
}

/**
 * The reader popup's Ask pill: Ask on the left, the screenshot button on
 * the right (approved design B). Ask, like Add Text, acts on the first
 * pointerdown (Zotero may remove the popup before "click") and measures its
 * anchor then. It opens the Inline Ask card with the snapshot taken when the
 * popup appeared.
 *
 * In Zotero's own selection popup the card replaces the popup: the popup
 * closes (the text selection stays) and the card takes its place. If the
 * popup cannot be closed, the card opens below the button row instead.
 */
function createInlineAskPopupButton(input: {
  event: Parameters<ReaderTextSelectionPopupHandler>[0];
  /** The popup row; the card opens below it unless it replaces the popup. */
  getAnchorElement: () => Element | null;
  snapshot: InlineAskPopupSnapshot;
  /** Reads the selection again when the popup had none. */
  resolveSelectedText: () => string;
  reasoningItemId: number;
  /** The reader panel's conversation, read when Save checks or runs. */
  resolveConversationKey: () => number | null;
  /** Runs Continue in sidebar in the reader tab's panel. */
  reachPanel: InlineAskPanelReach;
}): HTMLElement {
  const { event } = input;
  const button = event.doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "button",
  ) as HTMLButtonElement;
  button.type = "button";
  button.setAttribute("data-llm-inline-ask-button", "true");
  button.title = t("Ask about the selected text here");
  // The left half of the Ask pill; the pill draws the outline.
  button.style.cssText = [
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "gap:5px",
    "flex:1 1 0",
    "min-width:0",
    "margin:0",
    "padding:6px 8px",
    "box-sizing:border-box",
    "border:none",
    "border-radius:0",
    "background:transparent",
    "color:inherit",
    "font-size:12px",
    "line-height:1.25",
    "white-space:nowrap",
    "cursor:pointer",
  ].join(";");
  const label = event.doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLSpanElement;
  label.textContent = t("Ask");
  button.append(createInlineAskSparkIcon(event.doc), label);
  let handled = false;
  const open = (e: Event) => {
    if (handled) return;
    handled = true;
    e.preventDefault();
    e.stopPropagation();
    // Measure now: Zotero may remove the popup right after this.
    const rowRect = (
      input.getAnchorElement() || button
    ).getBoundingClientRect();
    const nativePopup = button.closest(".selection-popup");
    const popupRect = nativePopup?.getBoundingClientRect();
    const selectedText =
      normalizeSelectedText(input.snapshot.selectedText) ||
      input.resolveSelectedText();
    if (!selectedText) {
      appLogger.debug("LLM: Inline Ask skipped (no selection)");
      return;
    }
    const replacesPopup =
      nativePopup && popupRect
        ? closeReaderSelectionPopup(event.reader, nativePopup)
        : false;
    const anchor: ReaderOverlayAnchor =
      replacesPopup && nativePopup && popupRect
        ? {
            left: popupRect.left,
            top: popupRect.top,
            right: popupRect.right,
            bottom: popupRect.bottom,
            // Zotero marks a popup placed above the selection with this
            // class; there the card keeps the popup's bottom edge, so it
            // grows away from the selection.
            cover: nativePopup.classList.contains("page-popup-top-center")
              ? "bottom"
              : "top",
          }
        : {
            left: rowRect.left,
            top: rowRect.top,
            right: rowRect.right,
            bottom: rowRect.bottom,
          };
    try {
      openInlineAskCardForReader({
        doc: event.doc,
        anchor,
        snapshot: { ...input.snapshot, selectedText },
        reasoningItemId: input.reasoningItemId,
        resolveConversationKey: input.resolveConversationKey,
        reachPanel: input.reachPanel,
      });
    } catch (err) {
      appLogger.warn("LLM: Inline Ask card failed", err);
    }
  };
  const isPrimaryButton = (e: Event): boolean => {
    const maybeMouse = e as MouseEvent;
    return typeof maybeMouse.button !== "number" || maybeMouse.button === 0;
  };
  button.addEventListener("pointerdown", (e: Event) => {
    if (isPrimaryButton(e)) open(e);
  });
  button.addEventListener("mousedown", (e: Event) => {
    if (isPrimaryButton(e)) open(e);
  });
  button.addEventListener("click", open);
  button.addEventListener("command", open);
  const pill = event.doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLSpanElement;
  pill.setAttribute("data-llm-inline-ask-pill", "true");
  pill.style.cssText = [
    "display:inline-flex",
    "align-items:stretch",
    "flex:1 1 0",
    "min-width:0",
    "box-sizing:border-box",
    "border:1px solid rgba(130,130,130,0.38)",
    "border-radius:6px",
    "background:rgba(255,255,255,0.04)",
    "overflow:hidden",
  ].join(";");
  pill.append(button, createScreenshotAskPopupButton(event));
  return pill;
}

/** "Ask about a screenshot (⇧⌘X)", or without keys when the shortcut is off. */
function screenshotAskTitle(): string {
  const keys = shortcutText("screenshotAsk");
  const label = t("Ask about a screenshot");
  return keys ? `${label} (${keys})` : label;
}

/** A capture frame with a plus: corner brackets around a small cross. */
function createScreenshotAskIcon(doc: Document): Element {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of [
    "M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7",
    "M13 3h2.5A1.5 1.5 0 0 1 17 4.5V7",
    "M17 13v2.5a1.5 1.5 0 0 1-1.5 1.5H13",
    "M7 17H4.5A1.5 1.5 0 0 1 3 15.5V13",
    "M7.5 10h5M10 7.5v5",
  ]) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/**
 * The Ask pill's right half: closes the popup, then starts a screenshot
 * question on this reader (the capture screen, then the card with the
 * picture). The selected text only opened the popup; it is not sent.
 */
function createScreenshotAskPopupButton(
  event: Parameters<ReaderTextSelectionPopupHandler>[0],
): HTMLButtonElement {
  const button = event.doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "button",
  ) as HTMLButtonElement;
  button.type = "button";
  button.setAttribute("data-llm-screenshot-ask-button", "true");
  button.title = screenshotAskTitle();
  button.setAttribute("aria-label", t("Ask about a screenshot"));
  button.style.cssText = [
    "display:inline-flex",
    "align-items:center",
    "justify-content:center",
    "flex:0 0 auto",
    "margin:0",
    "padding:0 7px",
    "box-sizing:border-box",
    "border:none",
    "border-left:1px solid rgba(130,130,130,0.38)",
    "border-radius:0",
    "background:transparent",
    "color:inherit",
    "cursor:pointer",
  ].join(";");
  button.append(createScreenshotAskIcon(event.doc));
  let handled = false;
  const start = (e: Event) => {
    if (handled) return;
    const maybeMouse = e as MouseEvent;
    if (typeof maybeMouse.button === "number" && maybeMouse.button !== 0) {
      return;
    }
    handled = true;
    e.preventDefault();
    e.stopPropagation();
    const nativePopup = button.closest(".selection-popup");
    if (nativePopup) closeReaderSelectionPopup(event.reader, nativePopup);
    void runReaderScreenshotAsk(event.reader);
  };
  button.addEventListener("pointerdown", start);
  button.addEventListener("mousedown", start);
  button.addEventListener("click", start);
  button.addEventListener("command", start);
  return button;
}

/**
 * Asks about a screenshot of a PDF reader: the capture screen the sidebar's
 * camera uses, then an Inline Ask card with the picture, just below (or
 * above) the box drawn. The card files Save and Continue in sidebar under
 * the reader's panel, as the selection card does. Nothing happens when the
 * reader is not a PDF or a capture screen is already up.
 */
async function runReaderScreenshotAsk(reader: unknown): Promise<void> {
  const pdfReader = reader as {
    type?: string;
    itemID?: number;
    _item?: { id?: number };
    _iframeWindow?: Window;
  } | null;
  const doc = pdfReader?._iframeWindow?.document;
  // The capture screen goes on the Zotero window that holds the reader, as
  // the sidebar camera's does. The reader's own top (reader.html) is not it:
  // there the reader's mouse handling takes the drag.
  const topWin = doc ? outermostWindowOf(doc) : null;
  if (!doc || !topWin || pdfReader?.type !== "pdf") return;
  if (topWin.document.getElementById("llm-screenshot-overlay")) return;
  const itemId = pdfReader._item?.id || pdfReader.itemID;
  if (typeof itemId !== "number") return;
  const capture = await captureScreenshotSelection(topWin);
  if (!capture) return;
  const dataUrl = await optimizeImageDataUrl(topWin, capture.dataUrl);
  const region = await locateReaderRegion(reader, capture.rect, topWin);
  const box =
    rectFromWindowToDocument(capture.rect, topWin, doc) || capture.rect;
  const item = Zotero.Items.get(itemId) || null;
  const context: ReaderEventContext = {
    reader: reader as ReaderEventContext["reader"],
    doc,
  };
  try {
    openInlineAskCardForReader({
      doc,
      anchor: {
        left: box.left,
        top: box.top,
        right: box.left + box.width,
        bottom: box.top + box.height,
      },
      snapshot: {
        annotation: null,
        readerItemId: itemId,
        paperContext: resolveReaderPopupPaperContext(
          item,
          getActiveContextAttachmentFromTabs(),
        ),
        selectedText: "",
        pageIndex: region?.pageIndex ?? null,
        pageLabel: region?.pageLabel,
      },
      screenshot: { dataUrl, region },
      reasoningItemId:
        Number((item as { parentItemID?: unknown } | null)?.parentItemID) ||
        itemId,
      resolveConversationKey: () =>
        readPanelConversationKey(resolveReaderPopupPanel(context)) ??
        (item ? getConversationKey(item) : null),
      reachPanel: createReaderPanelReach(context),
    });
  } catch (err) {
    appLogger.warn("LLM: screenshot Inline Ask card failed", err);
  }
}

/** The screenshot shortcut: acts on the PDF in the window's selected tab. */
export async function startReaderScreenshotAsk(_win: Window): Promise<void> {
  await runReaderScreenshotAsk(getActiveReaderForSelectedTab());
}

let readerSelectionTrackingHandler: ReaderTextSelectionPopupHandler | null =
  null;
let readerSelectionTrackingLifecycle: ReaderSelectionTrackingLifecycle | null =
  null;
let readerSelectionTrackingReaderAPI: ReaderSelectionTrackingReader<ReaderTextSelectionPopupHandler> | null =
  null;

function getReaderSelectionTrackingHandler(): ReaderTextSelectionPopupHandler {
  if (readerSelectionTrackingHandler) return readerSelectionTrackingHandler;
  readerSelectionTrackingHandler = (received) => {
    // Zotero hands over the reader's document without its protective wrapper.
    // Its page may then not read what we pass it, such as animation frames.
    const event = {
      ...received,
      doc: Components.utils.unwaiveXrays(received.doc) as Document,
    };
    // A new selection popup replaces any prompt box left from the last one,
    // except an Inline Ask card that holds a conversation.
    closeReaderOverlayForNewSelection(event.doc);
    const selectedText = (() => {
      const fromAnnotation = normalizeSelectedText(
        event.params?.annotation?.text || "",
      );
      if (fromAnnotation) return fromAnnotation;
      const fromPopupDoc = getSelectionFromDocument(
        event.doc,
        normalizeSelectedText,
      );
      if (fromPopupDoc) return fromPopupDoc;
      return getFirstSelectionFromReader(
        event.reader as any,
        normalizeSelectedText,
      );
    })();
    const itemId = event.reader?._item?.id || event.reader?.itemID;
    if (typeof itemId !== "number") return;
    const item = Zotero.Items.get(itemId) || null;
    const cacheKeys = getItemSelectionCacheKeys(item);
    const keys = cacheKeys.length ? cacheKeys : [itemId];
    const showAddTextInPopup = readPopupTogglePref("showPopupAddText");
    const showInlineAskInPopup =
      readPopupTogglePref("showPopupInlineAsk") &&
      isInlineAskReader(event.reader as { type?: unknown }, item);

    const resolveSelectedTextForPopupAction = (): string => {
      const fromPopupDoc = getSelectionFromDocument(
        event.doc,
        normalizeSelectedText,
      );
      if (fromPopupDoc) return fromPopupDoc;
      const fromParams = normalizeSelectedText(
        (event.params as unknown as { text?: string; selectedText?: string })
          ?.text ||
          (event.params as unknown as { text?: string; selectedText?: string })
            ?.selectedText ||
          "",
      );
      if (fromParams) return fromParams;
      const fromAnnotation = normalizeSelectedText(
        event.params?.annotation?.text || "",
      );
      if (fromAnnotation) return fromAnnotation;
      const fromReader = getFirstSelectionFromReader(
        event.reader as any,
        normalizeSelectedText,
      );
      if (fromReader) return fromReader;
      for (const key of keys) {
        const cached = normalizeSelectedText(
          recentReaderSelectionCache.get(key) || "",
        );
        if (cached) return cached;
      }
      return "";
    };

    if (selectedText || showAddTextInPopup || showInlineAskInPopup) {
      let popupSentinelEl: HTMLElement | null = null;
      const addTextToPanel =
        async (): Promise<ReaderPopupAddTextActionResult> => {
          const effectiveSelectedText =
            normalizeSelectedText(selectedText) ||
            resolveSelectedTextForPopupAction();
          if (!effectiveSelectedText) {
            appLogger.debug(
              "LLM: Add Text popup action skipped (no selection)",
            );
            return EMPTY_READER_POPUP_ADD_TEXT_RESULT;
          }
          try {
            // Always the reader tab's own panel, also while the standalone
            // window is open; without one the text is not added anywhere.
            const target = resolveReaderPopupPanel(event);
            if (!target) {
              appLogger.warn(
                "LLM: Add Text popup action skipped (reader panel unavailable)",
              );
              return EMPTY_READER_POPUP_ADD_TEXT_RESULT;
            }

            const readerPaperContext = resolveReaderPopupPaperContext(
              item,
              getActiveContextAttachmentFromTabs(),
            );
            const panelBody = target.body;
            const conversationKey = readPanelConversationKey(target);
            if (conversationKey === null) {
              appLogger.debug(
                "LLM: Add Text popup action skipped (invalid conversation target)",
              );
              return EMPTY_READER_POPUP_ADD_TEXT_RESULT;
            }
            const selectedPaperContext =
              target.root.dataset.conversationKind === "global"
                ? readerPaperContext
                : null;
            const { pageIndex: popupPageIndex, pageLabel: popupPageLabel } =
              readPopupAnnotationPage(event.params?.annotation, event.reader);
            const selectedTextLocation: SelectedTextPageLocation | null =
              popupPageIndex !== null
                ? {
                    contextItemId: itemId,
                    pageIndex: popupPageIndex,
                    pageLabel: popupPageLabel,
                  }
                : null;
            const result = await includeReaderSelectedText({
              body: panelBody,
              conversationKey,
              selectedText: effectiveSelectedText,
              reader: event.reader as any,
              paperContext: selectedPaperContext,
              initialLocation: selectedTextLocation,
              log: (message, ...args) => appLogger.debug(message, ...args),
            });
            return {
              result,
              targetBody: panelBody,
              conversationKey,
              paperContext: selectedPaperContext,
            };
          } catch (err) {
            appLogger.warn("LLM: Add Text popup action failed", err);
            return EMPTY_READER_POPUP_ADD_TEXT_RESULT;
          }
        };
      const stripPopupRowChrome = (
        row: HTMLElement | null,
        hideRow: boolean = false,
      ) => {
        if (!row) return;
        const HTMLElementCtor = event.doc.defaultView?.HTMLElement;
        if (hideRow) {
          row.style.display = "none";
        } else {
          row.style.width = "100%";
          // No side inset: the row's edges are the native highlight /
          // underline toggle's edges, and its buttons split that width.
          row.style.padding = "0";
          row.style.boxSizing = "border-box";
          row.style.margin = "0";
          // The popup puts its own gap between rows; as the first section,
          // cancel the sections box's top padding so the gap above the row
          // equals the gap between the colors and the toggle.
          const sections = row.parentElement;
          if (sections && sections.firstElementChild === row) {
            const topPadding = Number.parseFloat(
              event.doc.defaultView?.getComputedStyle(sections)?.paddingTop ||
                "0",
            );
            if (topPadding > 0) row.style.marginTop = `-${topPadding}px`;
          }
          row.style.borderTop = "none";
          row.style.borderBottom = "none";
          row.style.boxShadow = "none";
          row.style.background = "transparent";
        }
        const isSeparator = (el: Element | null): el is HTMLElement => {
          if (!el || !HTMLElementCtor || !(el instanceof HTMLElementCtor))
            return false;
          const tag = el.tagName.toLowerCase();
          return tag === "hr" || el.getAttribute("role") === "separator";
        };
        const prev = row.previousElementSibling;
        const next = row.nextElementSibling;
        if (isSeparator(prev)) prev.style.display = "none";
        if (isSeparator(next)) next.style.display = "none";
      };
      const popupButtons: HTMLElement[] = [];
      let popupRow: HTMLDivElement | null = null;
      if (showAddTextInPopup) {
        try {
          const addTextBtn = event.doc.createElementNS(
            "http://www.w3.org/1999/xhtml",
            "button",
          ) as HTMLButtonElement;
          addTextBtn.type = "button";
          addTextBtn.textContent = "Add Text";
          addTextBtn.title = "Add selected text to LLM panel";
          addTextBtn.style.cssText = [
            "display:block",
            // Shares the popup row with the Ask pill. No side padding, as
            // the pill has none: flex counts padding before it splits the
            // row, so equal padding keeps the two halves equal.
            "flex:1 1 0",
            "min-width:0",
            "margin:0",
            "padding:6px 0",
            "box-sizing:border-box",
            "border:1px solid rgba(130,130,130,0.38)",
            "border-radius:6px",
            "background:rgba(255,255,255,0.04)",
            // Keep text readable across light/dark themes.
            "color:inherit",
            "font-size:12px",
            "line-height:1.25",
            "text-align:center",
            "cursor:pointer",
          ].join(";");
          let addTextHandled = false;
          const showAddTextUnavailable = () => {
            addTextBtn.textContent = "Unable to add text";
            addTextBtn.title = "The active reader chat panel is unavailable";
            addTextBtn.disabled = true;
            addTextBtn.style.cursor = "not-allowed";
          };
          const handleAddTextAction = (e: Event) => {
            if (addTextHandled) return;
            addTextHandled = true;
            e.preventDefault();
            e.stopPropagation();
            // Measure now: Zotero may remove the popup before the add settles.
            // In Zotero's own popup the question box takes the popup's place
            // (as the Inline Ask card does); otherwise it opens below the
            // button.
            const nativePopup = addTextBtn.closest(".selection-popup");
            const anchorRect = (
              nativePopup || addTextBtn
            ).getBoundingClientRect();
            const anchor: ReaderOverlayAnchor = {
              left: anchorRect.left,
              top: anchorRect.top,
              right: anchorRect.right,
              bottom: anchorRect.bottom,
              ...(nativePopup
                ? {
                    cover: nativePopup.classList.contains(
                      "page-popup-top-center",
                    )
                      ? ("bottom" as const)
                      : ("top" as const),
                  }
                : {}),
            };
            void addTextToPanel().then(
              ({ result, targetBody, conversationKey, paperContext }) => {
                if (
                  !result ||
                  result.outcome === "no-selection" ||
                  result.outcome === "invalid-target"
                ) {
                  showAddTextUnavailable();
                  return;
                }
                if (!targetBody || typeof conversationKey !== "number") {
                  return;
                }
                try {
                  const box = openReaderSelectionPromptForChip({
                    doc: event.doc,
                    anchor,
                    outcome: result.outcome,
                    selectedText: result.selectedText,
                    // A duplicate add reopens the box with the chip's question.
                    existingQuestion: getSelectedTextContextQueryForItem(
                      conversationKey,
                      result.selectedText,
                      "pdf",
                      paperContext,
                      result.location?.contextItemId,
                      result.location?.pageIndex,
                    ),
                    labels: {
                      placeholder: t("Ask about this selection…"),
                      hint: selectionPromptAttachHint(),
                      submit: t("Add"),
                      selectedTextLabel: t("Selected text"),
                      chipGone: t("Selected text is no longer in the context"),
                    },
                    attach: (question) =>
                      attachReaderSelectionQuestion({
                        body: targetBody,
                        conversationKey,
                        selectedText: result.selectedText,
                        paperContext,
                        contextItemId: result.location?.contextItemId,
                        pageIndex: result.location?.pageIndex,
                        question,
                      }),
                    // As the panel's own Send button: the chip's question is
                    // the prompt, plus any draft already in the composer.
                    send: () => sendPanelMessage(targetBody),
                  });
                  // The box now sits where the popup is; close the popup
                  // (the text selection stays). Without a box, or if the
                  // popup cannot be closed, Zotero's popup stays as before.
                  if (box && nativePopup?.isConnected) {
                    closeReaderSelectionPopup(event.reader, nativePopup);
                  }
                } catch (err) {
                  appLogger.warn("LLM: reader selection prompt failed", err);
                }
              },
            );
          };
          const isPrimaryButton = (e: Event): boolean => {
            const maybeMouse = e as MouseEvent;
            return (
              typeof maybeMouse.button !== "number" || maybeMouse.button === 0
            );
          };
          // Reader popup items may be removed before "click" fires.
          // Handle early pointer/mouse down as the primary trigger.
          addTextBtn.addEventListener("pointerdown", (e: Event) => {
            if (!isPrimaryButton(e)) return;
            handleAddTextAction(e);
          });
          addTextBtn.addEventListener("mousedown", (e: Event) => {
            if (!isPrimaryButton(e)) return;
            handleAddTextAction(e);
          });
          addTextBtn.addEventListener("click", handleAddTextAction);
          addTextBtn.addEventListener("command", handleAddTextAction);
          popupButtons.push(addTextBtn);
        } catch (err) {
          appLogger.warn("LLM: failed to create Add Text popup button", err);
        }
      }

      if (showInlineAskInPopup) {
        try {
          popupButtons.push(
            createInlineAskPopupButton({
              event,
              getAnchorElement: () => popupRow,
              snapshot: {
                annotation: cloneInlineAskAnnotation(event.params?.annotation),
                readerItemId: itemId,
                paperContext: resolveReaderPopupPaperContext(
                  item,
                  getActiveContextAttachmentFromTabs(),
                ),
                selectedText,
                ...readPopupAnnotationPage(
                  event.params?.annotation,
                  event.reader,
                ),
              },
              resolveSelectedText: resolveSelectedTextForPopupAction,
              reasoningItemId:
                Number(
                  (item as { parentItemID?: unknown } | null)?.parentItemID,
                ) || itemId,
              // The open panel's conversation, else the paper's own: Save
              // must work with the sidebar closed.
              resolveConversationKey: () =>
                readPanelConversationKey(resolveReaderPopupPanel(event)) ??
                (item ? getConversationKey(item) : null),
              reachPanel: createReaderPanelReach(event),
            }),
          );
        } catch (err) {
          appLogger.warn("LLM: failed to create Inline Ask popup button", err);
        }
      }

      // One append for the row: separate appends stack vertically.
      if (popupButtons.length) {
        try {
          popupRow = event.doc.createElementNS(
            "http://www.w3.org/1999/xhtml",
            "div",
          ) as HTMLDivElement;
          popupRow.setAttribute("data-llm-reader-popup-actions", "true");
          popupRow.style.cssText = [
            "display:flex",
            "gap:8px",
            "width:100%",
            "box-sizing:border-box",
          ].join(";");
          popupRow.append(...popupButtons);
          event.append(popupRow);
          popupSentinelEl = popupRow;
          stripPopupRowChrome(popupRow.parentElement as HTMLElement | null);
        } catch (err) {
          appLogger.warn("LLM: failed to append reader popup buttons", err);
        }
      }

      if (selectedText) {
        for (const key of keys) {
          recentReaderSelectionCache.set(key, selectedText);
        }
      } else {
        for (const key of keys) {
          recentReaderSelectionCache.delete(key);
        }
      }

      if (selectedText) {
        try {
          let sentinel = popupSentinelEl;
          if (!sentinel) {
            const fallback = event.doc.createElementNS(
              "http://www.w3.org/1999/xhtml",
              "span",
            ) as HTMLSpanElement;
            fallback.style.display = "none";
            event.append(fallback);
            stripPopupRowChrome(
              fallback.parentElement as HTMLElement | null,
              true,
            );
            sentinel = fallback;
          }

          // Clean up cache when the selection popup is dismissed.
          // MutationObserver proved unreliable in this Gecko context, so use a
          // delayed connectivity check instead.
          const sentinelEl: HTMLSpanElement | null = sentinel;
          const win = sentinelEl?.ownerDocument?.defaultView;
          if (win && sentinelEl) {
            win.setTimeout(() => {
              if (!sentinelEl.isConnected) {
                for (const key of keys) {
                  if (recentReaderSelectionCache.get(key) === selectedText) {
                    recentReaderSelectionCache.delete(key);
                  }
                }
              }
            }, 30_000);
          }
        } catch (_err) {
          appLogger.warn("LLM: selection popup sentinel failed", _err);
        }
      }
    } else {
      for (const key of keys) {
        recentReaderSelectionCache.delete(key);
      }
    }
  };
  return readerSelectionTrackingHandler;
}

export function registerReaderSelectionTracking() {
  const readerAPI = Zotero.Reader as
    | ReaderSelectionTrackingReader<ReaderTextSelectionPopupHandler>
    | undefined;
  if (!readerAPI || typeof readerAPI.registerEventListener !== "function") {
    return;
  }
  if (
    readerSelectionTrackingLifecycle &&
    readerSelectionTrackingReaderAPI === readerAPI
  ) {
    readerSelectionTrackingLifecycle.ensureRegistered();
    return;
  }

  readerSelectionTrackingLifecycle?.dispose();
  readerSelectionTrackingReaderAPI = readerAPI;
  readerSelectionTrackingLifecycle = createReaderSelectionTrackingLifecycle({
    readerAPI,
    pluginID: config.addonID,
    handler: getReaderSelectionTrackingHandler(),
    timerHost: globalThis,
    intervalDelayMs: __env__ === "test" ? 50 : undefined,
    onError: (error) => {
      appLogger.warn(
        "LLM: reader selection tracking health check failed",
        error,
      );
    },
  });
}

export function unregisterReaderSelectionTracking() {
  const readerAPI = Zotero.Reader as
    | ReaderSelectionTrackingReader<ReaderTextSelectionPopupHandler>
    | undefined;
  if (readerSelectionTrackingLifecycle) {
    readerSelectionTrackingLifecycle.dispose();
  } else if (readerAPI) {
    unregisterReaderSelectionTrackingListener(readerAPI, config.addonID);
  }
  readerSelectionTrackingLifecycle = null;
  readerSelectionTrackingReaderAPI = null;
  readerSelectionTrackingHandler = null;
  // Overlays live in reader documents that outlive the plugin.
  closeAllReaderSelectionPromptOverlays();
}

type MainWindowWithNoteEditingTracker = _ZoteroTypes.MainWindow & {
  __llmNoteEditingSelectionTracking?: NoteEditingSelectionTrackingLifecycle & {
    lastNoteId: number;
  };
};

const noteEditingSelectionTrackingWindows =
  new Set<MainWindowWithNoteEditingTracker>();

/** The note's editors on screen: one in a tab that is not selected is left out. */
function getNoteEditorDocuments(rootDoc: Document, noteId: number): Document[] {
  const result: Document[] = [];
  for (const editor of Array.from(rootDoc.querySelectorAll("note-editor"))) {
    const noteEditor = editor as Element & { item?: Zotero.Item };
    if (noteEditor.item?.id !== noteId || !isShownOnScreen(noteEditor))
      continue;
    const doc = (noteEditor.querySelector("iframe") as HTMLIFrameElement | null)
      ?.contentDocument;
    if (doc) result.push(doc);
  }
  return result;
}

function getActiveNoteItemFromWindow(
  win: _ZoteroTypes.MainWindow,
): Zotero.Item | null {
  try {
    const tabs = (win as unknown as { Zotero?: { Tabs?: any } }).Zotero?.Tabs;
    const selectedId =
      tabs?.selectedID === undefined || tabs?.selectedID === null
        ? ""
        : `${tabs.selectedID}`;
    const activeTab = Array.isArray(tabs?._tabs)
      ? tabs._tabs.find(
          (tab: Record<string, unknown>) => `${tab?.id || ""}` === selectedId,
        )
      : null;
    const data = (activeTab?.data || {}) as Record<string, unknown>;
    const candidateIds = [
      data.itemID,
      data.itemId,
      data.id,
      data.noteID,
      data.noteId,
    ];
    for (const candidateId of candidateIds) {
      const parsed = Number(candidateId);
      if (!Number.isFinite(parsed) || parsed <= 0) continue;
      const item = Zotero.Items.get(Math.floor(parsed)) || null;
      if ((item as any)?.isNote?.()) {
        return item;
      }
    }
  } catch (_err) {
    void _err;
  }

  try {
    const pane = (
      win as unknown as {
        ZoteroPane?: { getSelectedItems?: () => Zotero.Item[] };
      }
    ).ZoteroPane;
    const selectedItems = pane?.getSelectedItems?.() || [];
    const noteItem = selectedItems.find((item: Zotero.Item) =>
      (item as any)?.isNote?.(),
    );
    return noteItem || null;
  } catch (_err) {
    void _err;
  }

  return null;
}

function refreshPanelsForConversationKey(conversationKey: number): void {
  for (const [activeBody, syncPanelState] of activeContextPanelStateSync) {
    if (!(activeBody as Element).isConnected) {
      unregisterContextPanel(activeBody);
      continue;
    }
    const activeRoot = activeBody.querySelector(
      "#llm-main",
    ) as HTMLDivElement | null;
    const activeConversationKey = activeRoot
      ? Number(activeRoot.dataset.itemId || 0)
      : 0;
    if (
      Number.isFinite(activeConversationKey) &&
      activeConversationKey === conversationKey
    ) {
      syncPanelState();
    }
  }
}

function refreshTrackedNoteEditingSelection(
  win: MainWindowWithNoteEditingTracker,
): void {
  const tracker = win.__llmNoteEditingSelectionTracking;
  if (!tracker) return;
  const noteItem = getActiveNoteItemFromWindow(win);
  const noteId = noteItem?.id || 0;
  const docs = noteId ? getNoteEditorDocuments(win.document, noteId) : [];
  // A temporarily unmounted editor has no new selection state to publish.
  if (noteId && noteId === tracker.lastNoteId && !docs.length) return;
  for (const doc of docs) tracker.trackSelectionDocument(doc);
  syncNoteInlineWritingPopup({ win, noteItem, docs });
  const mountedChats: Array<{ conversationKey: number; root: HTMLElement }> =
    [];
  for (const [body] of activeContextPanelStateSync) {
    if (
      !body.isConnected ||
      (body.ownerDocument?.defaultView as unknown) !== win
    )
      continue;
    const root = body.querySelector("#llm-main") as HTMLElement | null;
    const conversationKey = Number(root?.dataset.itemId || 0);
    if (root && conversationKey > 0)
      mountedChats.push({ conversationKey, root });
  }
  // A selection in the note reaches a chat only when the user hands it over
  // (the inline popup's Ask in sidebar), as a PDF selection does.
  for (const key of syncOpenNoteContext({ noteItem, panels: mountedChats }))
    refreshPanelsForConversationKey(key);
  // A chat window opened from a note carries that note (openNoteContext.ts).
  for (const [body] of activeContextPanelStateSync) {
    if (
      body.isConnected &&
      (body.ownerDocument?.defaultView as unknown) !== win
    )
      syncNoteBesideChat(body);
  }
  tracker.lastNoteId = noteId;
}

export function registerNoteEditingSelectionTracking(
  win: _ZoteroTypes.MainWindow,
) {
  const trackedWindow = win as MainWindowWithNoteEditingTracker;
  if (trackedWindow.__llmNoteEditingSelectionTracking) return;
  const refresh = () => {
    refreshTrackedNoteEditingSelection(trackedWindow);
  };
  const handleUnload = () => {
    unregisterNoteEditingSelectionTracking(trackedWindow);
  };
  const lifecycle = createNoteEditingSelectionTrackingLifecycle({
    timerHost: win,
    refresh,
    onDispose: () => {
      win.removeEventListener("unload", handleUnload);
      noteEditingSelectionTrackingWindows.delete(trackedWindow);
      if (
        trackedWindow.__llmNoteEditingSelectionTracking?.dispose ===
        lifecycle.dispose
      ) {
        delete trackedWindow.__llmNoteEditingSelectionTracking;
      }
    },
  });
  trackedWindow.__llmNoteEditingSelectionTracking = {
    ...lifecycle,
    lastNoteId: 0,
  };
  noteEditingSelectionTrackingWindows.add(trackedWindow);
  lifecycle.trackSelectionDocument(win.document);
  win.addEventListener("unload", handleUnload, { once: true });
  refresh();
}

export function unregisterNoteEditingSelectionTracking(win: Window): void {
  closeNoteInlineWritingPopup(win);
  const trackedWindow = win as MainWindowWithNoteEditingTracker;
  trackedWindow.__llmNoteEditingSelectionTracking?.dispose();
}

export function unregisterAllNoteEditingSelectionTracking(): void {
  for (const win of [...noteEditingSelectionTrackingWindows]) {
    unregisterNoteEditingSelectionTracking(win);
  }
}
