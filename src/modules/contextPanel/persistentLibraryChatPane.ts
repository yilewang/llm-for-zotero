import { syncSidebarSectionLayout } from "./sidebarLayout";
import { installLibraryPaperDrop } from "./libraryPaperDrop";
import { appLogger } from "../../core/logging";
import { getLocaleID } from "../../utils/locale";
type NativeChatSection = Element & {
  item: Zotero.Item | null;
  tabType: string;
  skipRender: boolean;
  _forceRenderAll: () => Promise<void>;
};

/**
 * Set on the root while the library tab's pane shows a note. The chat view
 * then yields the pane to Zotero's note editor and keeps its own state, so
 * selecting an item again shows the chat as it was.
 */
const LIBRARY_NOTE_VIEW_ATTR = "data-llm-library-note-view";

/**
 * Whether a note editor is the library tab's own: there the pane belongs to
 * the note, and no chat sits beside it. Note tabs, reader tabs and note
 * windows keep the chat.
 */
export function isLibraryPaneNoteEditor(editor: Element): boolean {
  return Boolean(editor.closest("#zotero-item-pane"));
}

const RAIL_TOOLTIP_L10N = getLocaleID("llm-panel-sidenav-tooltip");
const RAIL_NOTE_TOOLTIP_L10N = getLocaleID("llm-panel-sidenav-note-tooltip");

/** Keep the library rail available for selected items, including multi-paper drops. */
export function installPersistentLibraryChatPane(doc: Document) {
  const win = doc.defaultView;
  const pane = doc.getElementById("zotero-item-pane") as
    | (Element & { data?: Zotero.Item[] })
    | null;
  const details = doc.getElementById("zotero-item-details") as
    | (Element & { renderCustomSections: () => void; item: Zotero.Item | null })
    | null;
  const nav = doc.getElementById("zotero-view-item-sidenav") as Element | null;
  if (!win || !pane || !details || !nav)
    return { refresh: () => {}, dispose: () => {} };
  const isLibraryTab = () =>
    (win as Window & { Zotero_Tabs?: { selectedID?: string } }).Zotero_Tabs
      ?.selectedID === "zotero-pane";
  let section: NativeChatSection | null = null;
  let lastEmpty = false;
  let wasChat = false;
  // Startup can show the library item count before the first paper. Keep
  // the saved rail choice only until a selection or reader can use it.
  const root = doc.documentElement;
  let restoreInitialChat = root.getAttribute("data-llm-pane-view") === "chat";
  const reconcile = () => {
    details.renderCustomSections();
    section = details.querySelector(".llm-dedicated-chat-pane");
    if (!section) return;
    const paneID = section.getAttribute("data-pane");
    const button = Array.from<Element>(
      nav.querySelectorAll("[data-pane]") as NodeListOf<Element>,
    ).find((node) => node.getAttribute("data-pane") === paneID);
    button?.parentElement?.classList.add("llm-persistent-rail-entry");
    // Zotero shows a selected note (standalone or child) in its own editor.
    const libraryTab = isLibraryTab();
    const noteView = libraryTab && pane.getAttribute("view-type") === "note";
    if (root.hasAttribute(LIBRARY_NOTE_VIEW_ATTR) !== noteView) {
      root.toggleAttribute(LIBRARY_NOTE_VIEW_ATTR, noteView);
    }
    const available =
      !noteView &&
      Boolean(
        pane.data?.some(
          (item) =>
            item.isRegularItem?.() || item.isAttachment?.() || item.isNote?.(),
        ),
      );
    if (button && button.hasAttribute("disabled") === available) {
      if (available) button.removeAttribute("disabled");
      else button.setAttribute("disabled", "true");
    }
    const tooltip = noteView ? RAIL_NOTE_TOOLTIP_L10N : RAIL_TOOLTIP_L10N;
    if (button && button.getAttribute("data-l10n-id") !== tooltip) {
      doc.l10n?.setAttributes(button, tooltip);
    }
    if (restoreInitialChat && (!libraryTab || available || noteView)) {
      restoreInitialChat = false;
      if (
        root.getAttribute("data-llm-sidebar-layout") === "independent" &&
        root.getAttribute("data-llm-pane-view") === "details"
      ) {
        root.setAttribute("data-llm-pane-view", "chat");
        syncSidebarSectionLayout(doc);
      }
    }
    if (!libraryTab) return;
    if (noteView) {
      // The chat keeps its view and conversation behind the note.
      lastEmpty = false;
      return;
    }
    if (!available) {
      if (doc.documentElement.getAttribute("data-llm-pane-view") === "chat") {
        doc.documentElement.setAttribute(
          "data-llm-pane-view",
          doc.documentElement.getAttribute("data-llm-sidebar-layout") ===
            "stacked"
            ? "stacked"
            : "details",
        );
        syncSidebarSectionLayout(doc);
      }
      lastEmpty = true;
      wasChat = false;
      return;
    }
    const empty = pane.getAttribute("view-type") !== "item";
    if (
      !empty &&
      root.getAttribute("data-llm-sidebar-layout") === "stacked" &&
      root.getAttribute("data-llm-pane-view") === "chat"
    ) {
      root.setAttribute("data-llm-pane-view", "stacked");
      syncSidebarSectionLayout(doc);
    }
    const chat =
      doc.documentElement.getAttribute("data-llm-pane-view") === "chat";
    if (empty && (!lastEmpty || (chat && !wasChat))) {
      // Native message/note views retain the old item-details item. Clear it
      // before invoking the existing chat lifecycle, never borrow that paper.
      details.item = null;
      section.tabType = "library";
      section.skipRender = false;
      section.item = null;
      if (chat)
        void section._forceRenderAll().catch((error: unknown) => {
          appLogger.warn(
            `LLM: empty library pane render failed: ${String(error)}`,
          );
        });
    }
    lastEmpty = empty;
    wasChat = chat;
  };
  const disposeDrop = installLibraryPaperDrop(pane, {
    getSection: () => section,
    isLibraryTab,
  });
  const Observer = (
    win as Window & { MutationObserver: typeof MutationObserver }
  ).MutationObserver;
  const observer = new Observer(reconcile);
  observer.observe(pane, { attributes: true, attributeFilter: ["view-type"] });
  observer.observe(nav, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["hidden", "disabled"],
  });
  observer.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["data-llm-pane-view"],
  });
  reconcile();
  return {
    refresh: reconcile,
    dispose: () => {
      disposeDrop();
      observer.disconnect();
      doc.documentElement.removeAttribute(LIBRARY_NOTE_VIEW_ATTR);
      nav
        .querySelectorAll(".llm-persistent-rail-entry")
        .forEach((node) => node.classList.remove("llm-persistent-rail-entry"));
    },
  };
}
