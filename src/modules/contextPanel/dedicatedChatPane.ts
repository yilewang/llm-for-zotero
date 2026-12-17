import {
  getSidebarLayout,
  installSidebarLayoutPreference,
  syncSidebarSectionLayout,
} from "./sidebarLayout";
import { getZoteroPrefs, prefKey, writePref } from "../../utils/pluginPrefs";
import { installPersistentLibraryChatPane } from "./persistentLibraryChatPane";
import { installLibraryHeaderRowAlignment } from "./libraryHeaderRowAlignment";
import { getReaderContextPanelForTab } from "./readerPopupPanelRouting";
import { appLogger } from "../../core/logging";

type TabSelectionObserver = {
  registerObserver: (
    observer: { notify: (event: string) => void },
    types: ["tab"],
    id: string,
  ) => string;
  unregisterObserver: (id: string) => void;
};

type ReaderItemDetails = Element & {
  sidenav?: Element & { _collapsed?: boolean };
};

/**
 * Whether the user last left the Independent item pane on the chat (true) or
 * on Zotero's item details (false). Read once per window start, so the chat
 * a user left open shows again at the next Zotero start. Per computer: it is
 * window layout.
 */
const SIDEBAR_CHAT_VIEW_OPEN_PREF = "sidebarChatViewOpen";

/** Whether a panel root takes up space on screen now. */
function isChatPanelRootShown(root: Element | null | undefined): boolean {
  if (!root?.isConnected) return false;
  const rect = root.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Opens the reader tab's chat the way its rail icon does: a click on the
 * chat pane's icon in the tab's item-pane side navigation, which expands a
 * collapsed pane and shows the chat view. Returns false, doing nothing, when
 * the chat already shows or the tab has no chat icon.
 */
export function revealReaderChatPane(
  doc: Document,
  tabID: string | number | null | undefined,
): boolean {
  const details = getReaderContextPanelForTab(
    doc,
    tabID,
  ) as ReaderItemDetails | null;
  const section = details?.querySelector(".llm-dedicated-chat-pane") as
    | (Element & { dataset?: DOMStringMap })
    | null;
  const sidenav = details?.sidenav;
  if (!details || !section || !sidenav) return false;
  if (!sidenav._collapsed) {
    // An open chat view: the icon would close it (see closeChatView).
    if (doc.documentElement.getAttribute("data-llm-pane-view") === "chat")
      return false;
    if (isChatPanelRootShown(details.querySelector("#llm-main"))) return false;
  }
  const paneID = section.getAttribute("data-pane");
  const button = paneID
    ? (Array.from(sidenav.querySelectorAll("[data-pane]")) as Element[]).find(
        (node) => node.getAttribute("data-pane") === paneID,
      )
    : null;
  const MouseEventCtor = doc.defaultView?.MouseEvent;
  if (!button || !MouseEventCtor) return false;
  // Zotero's side navigation acts on a primary click with detail 1.
  button.dispatchEvent(
    new MouseEventCtor("click", { bubbles: true, detail: 1, button: 0 }),
  );
  return true;
}

/**
 * Keep the native per-tab item-details host (and its render/ownership hooks),
 * but make chat and item details mutually exclusive views of the right pane.
 * Window-level presentation survives reader tab changes without owning chat
 * mode, conversation identity, drafts, or the library-chat lock.
 */
export function installDedicatedChatPane(
  doc: Document,
  notifier?: TabSelectionObserver,
): () => void {
  const root = doc.documentElement;
  const win = doc.defaultView;
  let refreshTimer: number | undefined;
  const refreshSelectedPane = () => {
    if (!win) return;
    if (refreshTimer !== undefined) win.clearTimeout(refreshTimer);
    // Native tab selection first updates its retained deck and skipRender
    // flags. Then ask the existing section lifecycle to reconcile mode/owner;
    // a cached native render otherwise leaves another tab's old Paper chat.
    refreshTimer = win.setTimeout(() => {
      refreshTimer = undefined;
      libraryPane.refresh();
      if (
        !["chat", "stacked"].includes(
          root.getAttribute("data-llm-pane-view") || "",
        )
      )
        return;
      const tabs = (win as Window & { Zotero_Tabs?: { selectedID?: string } })
        .Zotero_Tabs;
      const host =
        getReaderContextPanelForTab(doc, tabs?.selectedID) ||
        doc.querySelector('item-details[tabType="library"]');
      const section = host?.querySelector(".llm-dedicated-chat-pane") as
        | (Element & { _forceRenderAll?: () => Promise<void> })
        | null;
      void section?._forceRenderAll?.().catch((error: unknown) => {
        appLogger.warn(
          `LLM: dedicated pane reconciliation failed: ${String(error)}`,
        );
      });
    }, 0);
  };
  // The rail icon's choice of view outlives the window: a chat left open in
  // the Independent layout opens again, Zotero's item details otherwise.
  const rememberChatView = (open: boolean) => {
    if (getSidebarLayout() === "independent") {
      writePref(SIDEBAR_CHAT_VIEW_OPEN_PREF, open);
    }
  };
  const chatViewWasOpen =
    getSidebarLayout() === "independent" &&
    getZoteroPrefs()?.get?.(prefKey(SIDEBAR_CHAT_VIEW_OPEN_PREF), true) ===
      true;
  root.setAttribute("data-llm-pane-view", chatViewWasOpen ? "chat" : "details");
  const disposeLayout = installSidebarLayoutPreference(doc);
  const libraryPane = installPersistentLibraryChatPane(doc);
  const disposeHeaderRows = installLibraryHeaderRowAlignment(doc);
  type ChatSidenav = Element & {
    _collapsed: boolean;
    container?: { getPane: (id: string) => Element | null };
  };
  // Close the full-pane chat without unmounting it: its conversation and
  // draft stay with the native host, exactly as the rail icon leaves them.
  const closeChatView = (event: Event, sidenav: ChatSidenav) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    root.setAttribute("data-llm-pane-view", "details");
    sidenav._collapsed = true;
    rememberChatView(false);
  };
  const onClick = (event: Event) => {
    if ((event as MouseEvent).button !== 0) return;
    const target = event.target as Element | null;
    const button = target?.closest?.("[data-pane]");
    const sidenav = button?.closest("item-pane-sidenav") as
      | (Element & {
          _collapsed: boolean;
          container?: { getPane: (id: string) => Element | null };
        })
      | null;
    if (!sidenav) return;
    if (button?.hasAttribute("disabled")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const pane = button?.getAttribute("data-pane");
    if (!pane) return;
    const chatPane = sidenav.container
      ?.getPane(pane)
      ?.classList.contains("llm-dedicated-chat-pane");
    if (
      chatPane &&
      root.getAttribute("data-llm-pane-view") === "chat" &&
      !sidenav._collapsed
    ) {
      // Native pane navigation always expands after scrolling. Intercept the
      // close click before it can reopen the retained conversation host.
      closeChatView(event, sidenav);
      return;
    }
    root.setAttribute("data-llm-pane-view", chatPane ? "chat" : "details");
    rememberChatView(Boolean(chatPane));
    const libraryPane = doc.getElementById("zotero-item-pane");
    const emptyLibrary =
      sidenav.id === "zotero-view-item-sidenav" &&
      libraryPane?.getAttribute("view-type") !== "item";
    if (
      root.getAttribute("data-llm-sidebar-layout") === "stacked" &&
      (!emptyLibrary || root.getAttribute("data-llm-pane-view") !== "chat")
    ) {
      root.setAttribute("data-llm-pane-view", "stacked");
    }
    syncSidebarSectionLayout(doc);
    refreshSelectedPane();
  };
  // Change layout before Zotero scrolls, expands, and focuses its native pane.
  // Keyboard activation also dispatches a click through the native sidenav.
  doc.addEventListener("click", onClick, true);
  const observerID = notifier?.registerObserver(
    {
      notify: (event) => {
        if (event === "select") refreshSelectedPane();
      },
    },
    ["tab"],
    "llm-dedicated-chat-pane",
  );
  return () => {
    disposeHeaderRows();
    libraryPane.dispose();
    disposeLayout();
    if (observerID) notifier?.unregisterObserver(observerID);
    if (refreshTimer !== undefined) win?.clearTimeout(refreshTimer);
    doc.removeEventListener("click", onClick, true);
    root.removeAttribute("data-llm-pane-view");
  };
}
