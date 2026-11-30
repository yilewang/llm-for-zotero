import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import {
  PREFERENCES_PANE_ID,
  getSelectTextExpandedLabel,
  getScreenshotExpandedLabel,
  SCREENSHOT_COMPACT_LABEL,
  SELECT_TEXT_COMPACT_LABEL,
  formatFigureCountLabel,
  formatFileCountLabel,
} from "./constants";
import type { ActionDropdownSpec } from "./types";
import {
  getBaseSlashMenuItems,
  resolveSlashActionChatMode,
  type SlashBaseMenuItem,
} from "./slashMenuBehavior";
import {
  resolveConversationBaseItem,
  resolveActiveNoteSession,
  resolveDisplayConversationKind,
  resolvePreferredConversationSystem,
} from "./portalScope";
import { getConversationKey } from "./conversationIdentity";
import {
  resolveSidebarChatModeToggleState,
  type SidebarChatModeTab,
} from "./sidebarChatModeToggle";
import { createSidebarModeSwitch } from "./sidebarModeSwitch";
import { resolveSelectionSurfaceForBody } from "./panelHostOwnership";
import { buildContextUsagePresentation } from "./textUtils";
import { createChatLatestButton } from "./chatLatestButton";
import {
  SIDE_CHAT_SLASH_ITEM_ID,
  SIDE_CHAT_SLASH_SEPARATOR_ATTR,
  SIDE_QUESTION_COMMAND,
  SIDE_QUESTION_SLASH_ITEM_ID,
} from "./sideChatSlashItem";
import { MORE_BUTTON_GLYPH } from "./selectionPrompt/textSizeMenu";
import { createTaskProgressToggleButton } from "./taskProgress/toggleButton";
import { createTaskProgressCurtain } from "./taskProgress/view";

function createActionDropdown(doc: Document, spec: ActionDropdownSpec) {
  const slot = createElement(
    doc,
    "div",
    `llm-action-slot ${spec.slotClassName}`.trim(),
    { id: spec.slotId },
  );
  const button = createElement(doc, "button", spec.buttonClassName, {
    id: spec.buttonId,
    textContent: spec.buttonText,
    disabled: spec.disabled,
  });
  const menu = createElement(doc, "div", spec.menuClassName, {
    id: spec.menuId,
  });
  menu.style.display = "none";
  slot.append(button, menu);
  return { slot, button, menu };
}

const SVG_NS = "http://www.w3.org/2000/svg";

// The arc is concentric with the composer section's 16px corner, 4.5px outside
// it, with 6px tails along both edges. The corner sits at (12, 12) in the 18px
// view box.
const RESIZE_ARC_PATH = "M16.5 -10V-4A20.5 20.5 0 0 1 -4 16.5H-10";

/** The arc a corner handle shows on hover. */
function createResizeArc(doc: Document): Element {
  const arc = createElement(doc, "div", "llm-resize-arc");
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.5");
  svg.setAttribute("stroke-linecap", "round");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", RESIZE_ARC_PATH);
  svg.appendChild(path);
  arc.appendChild(svg);
  return arc;
}

function buildUI(body: Element, item?: Zotero.Item | null) {
  // Read before the rebuild clears the old panel root, which may carry it.
  const selectionSurface = resolveSelectionSurfaceForBody(body);
  // Clear this section body before rebuilding.
  if (typeof (body as any).replaceChildren === "function") {
    (body as any).replaceChildren();
  } else {
    body.textContent = "";
  }
  const doc = body.ownerDocument!;
  const hasItem = Boolean(item);
  const activeNoteSession = resolveActiveNoteSession(item);
  const displayConversationKind = resolveDisplayConversationKind(item);
  const isGlobalMode = displayConversationKind === "global";
  const isPaperMode = displayConversationKind === "paper";
  const conversationItemId = hasItem && item ? getConversationKey(item) : 0;
  const basePaperItemId =
    hasItem && item
      ? activeNoteSession
        ? activeNoteSession.parentItemId || 0
        : isPaperMode
          ? Number(resolveConversationBaseItem(item)?.id || 0)
          : 0
      : 0;

  // Disable CSS scroll anchoring on the Zotero-provided panel body so that
  // Gecko doesn't fight with our programmatic scroll management.
  if (body instanceof (doc.defaultView?.HTMLElement || HTMLElement)) {
    const hostBody = body as HTMLElement;
    hostBody.style.overflowAnchor = "none";
    // Keep panel host width-bound: descendants (e.g., long KaTeX blocks)
    // must never raise the side panel's minimum width.
    hostBody.style.minWidth = "0";
    hostBody.style.width = "100%";
    hostBody.style.maxWidth = "100%";
    // `clip`, not `hidden`: one-axis `hidden` forces computed overflow-y to
    // `auto`, making the host a scroll container that can paint a second
    // scrollbar beside the .llm-messages one.
    hostBody.style.overflowX = "clip";
    // Room for the composer's corner arc, which reaches past the panel edge
    // into the item pane's padding. The margin does not affect layout.
    hostBody.style.overflowClipMargin = "8px";
    hostBody.style.boxSizing = "border-box";
  }

  // Main container
  const container = createElement(doc, "div", "llm-panel", { id: "llm-main" });
  container.dataset.itemId =
    conversationItemId > 0 ? `${conversationItemId}` : "";
  container.dataset.libraryId = hasItem && item ? `${item.libraryID}` : "";
  container.dataset.conversationKind = activeNoteSession
    ? activeNoteSession.conversationKind
    : hasItem
      ? isGlobalMode
        ? "global"
        : "paper"
      : "";
  container.dataset.conversationSystem = resolvePreferredConversationSystem({
    item,
    surface: selectionSurface,
  });
  container.dataset.basePaperItemId =
    basePaperItemId > 0 ? `${basePaperItemId}` : "";
  container.dataset.noteKind = activeNoteSession?.noteKind || "";
  container.dataset.noteId = activeNoteSession?.noteId
    ? `${activeNoteSession.noteId}`
    : "";
  container.dataset.noteTitle = activeNoteSession?.title || "";
  container.dataset.noteParentItemId = activeNoteSession?.parentItemId
    ? `${activeNoteSession.parentItemId}`
    : "";

  // Header section
  const header = createElement(doc, "div", "llm-header");
  const headerTop = createElement(doc, "div", "llm-header-top");
  const headerInfo = createElement(doc, "div", "llm-header-info");
  // const headerIcon = createElement(doc, "img", "llm-header-icon", {
  //   alt: "LLM",
  //   src: iconUrl,
  // });
  // const title = createElement(doc, "div", "llm-title", {
  //   textContent: "LLM Assistant",
  // });
  const title = createElement(doc, "div", "llm-title", {
    id: "llm-title-static",
    textContent: t("LLM-for-Zotero"),
  });
  if (hasItem) {
    title.style.display = "none";
  }
  const historyBar = createElement(doc, "div", "llm-history-bar", {
    id: "llm-history-bar",
  });
  historyBar.style.display = hasItem ? "inline-flex" : "none";
  const historyNewBtn = createElement(doc, "button", "llm-history-new", {
    id: "llm-history-new",
    type: "button",
    textContent: "",
    title: t("Start a new chat"),
  });
  historyNewBtn.setAttribute("aria-label", t("Start a new chat"));
  historyNewBtn.style.display = "";

  // History toggle button (clock icon)
  const historyToggle = createElement(doc, "button", "llm-history-toggle", {
    id: "llm-history-toggle",
    type: "button",
    title: t("Conversation history"),
  });
  historyToggle.setAttribute("aria-label", t("Conversation history"));
  historyToggle.setAttribute("aria-haspopup", "menu");
  historyToggle.setAttribute("aria-expanded", "false");
  historyToggle.style.display = "";

  const isStandaloneBody = (body as HTMLElement).dataset?.standalone === "true";
  // Paper chat or Library chat: the Independent toggle row and the Stacked
  // chip show the same state.
  const chatModeToggle = resolveSidebarChatModeToggleState({
    isGlobalMode: hasItem && isGlobalMode,
    isNoteSession: Boolean(activeNoteSession),
    isWebChat: false,
  });
  // In the Stacked layout the mode chip follows the history button; CSS shows
  // it from the root layout attribute. Runtimes are picked from the composer's
  // runtime menu, not the header.
  const headerRuntimeControls = createElement(
    doc,
    "div",
    "llm-header-runtime-controls",
    {
      id: "llm-header-runtime-controls",
    },
  );
  const modeSwitch = createSidebarModeSwitch(
    doc,
    {
      activeTab: chatModeToggle.activeTab,
      paperLabel: t(chatModeToggle.paperTabLabel),
      libraryLabel: t(chatModeToggle.libraryTabLabel),
      disabled: chatModeToggle.disabled,
    },
    {
      ariaLabel: t("Chat mode"),
      fitLabels: [t("Paper chat"), t("Library chat"), t("Note chat")],
    },
  );

  headerRuntimeControls.append(modeSwitch);

  // Paper chat | Library chat, sharing the standalone window's segmented tabs.
  const chatModeTabs = createElement(
    doc,
    "div",
    "llm-standalone-tab-group llm-header-mode-tabs",
    { id: "llm-chat-mode-tabs" },
  );
  chatModeTabs.dataset.mode = chatModeToggle.activeTab;
  const createChatModeTab = (
    tab: SidebarChatModeTab,
    id: string,
    label: string,
  ): HTMLButtonElement => {
    const button = createElement(
      doc,
      "button",
      "llm-standalone-tab llm-header-mode-tab",
      { id, type: "button", title: label },
    );
    button.dataset.tab = tab;
    const labelEl = createElement(doc, "span", "llm-header-mode-tab-label", {
      textContent: label,
    });
    button.appendChild(labelEl);
    const active = chatModeToggle.activeTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
    button.disabled = chatModeToggle.disabled;
    if (chatModeToggle.disabled) button.setAttribute("aria-disabled", "true");
    return button;
  };
  chatModeTabs.append(
    createChatModeTab(
      "paper",
      "llm-paper-chat-tab",
      t(chatModeToggle.paperTabLabel),
    ),
    createChatModeTab(
      "library",
      "llm-library-chat-tab",
      t(chatModeToggle.libraryTabLabel),
    ),
  );

  // Row 1 (Independent): the mode toggle, centered. It is laid out whenever
  // the history bar is, which CSS keeps always: no code path writes its
  // display. The Stacked layout drops it for the chip in row 2.
  const toggleRow = createElement(doc, "div", "llm-header-toggle-row", {
    id: "llm-header-toggle-row",
  });
  toggleRow.append(chatModeTabs);
  historyBar.append(historyNewBtn, historyToggle, headerRuntimeControls);

  headerInfo.append(title, historyBar);
  // Row 2: new chat, history, and runtime systems on the left, panel actions
  // on the right.
  const headerNavRow = createElement(doc, "div", "llm-header-nav-row");
  headerNavRow.appendChild(headerInfo);

  const headerActions = createElement(doc, "div", "llm-header-actions");
  // Shows or hides the Task progress row; setupHandlers binds it, except in
  // the standalone window, which hides this header and has its own button.
  const taskProgressBtn = createTaskProgressToggleButton(
    doc,
    "llm-btn-icon llm-task-progress-btn",
  );
  taskProgressBtn.id = "llm-task-progress-toggle";
  const popoutBtn = createElement(
    doc,
    "button",
    "llm-btn-icon llm-popout-btn",
    {
      id: "llm-popout",
      type: "button",
      title: t("Open in Window"),
    },
  );
  popoutBtn.setAttribute("aria-label", t("Open chat in a standalone window"));
  const settingsBtn = createElement(
    doc,
    "button",
    "llm-btn-icon llm-settings-btn",
    {
      id: "llm-settings",
      type: "button",
      title: t("Settings"),
    },
  );
  settingsBtn.setAttribute("aria-label", t("Open plugin settings"));
  settingsBtn.dataset.preferencesPaneId = PREFERENCES_PANE_ID;
  const exportBtn = createElement(
    doc,
    "button",
    "llm-btn-icon llm-export-btn",
    {
      id: "llm-export",
      type: "button",
      title: t("Export"),
      disabled: !hasItem,
    },
  );
  exportBtn.setAttribute("aria-label", t("Export"));
  const clearBtn = createElement(doc, "button", "llm-btn-icon llm-clear-btn", {
    id: "llm-clear",
    type: "button",
    title: t("Delete conversation"),
  });
  clearBtn.setAttribute("aria-label", t("Delete conversation"));
  // Stacked only: when the row runs out of room, Settings, Export and Delete
  // fold into this menu button. It stays hidden until the row is collapsed.
  const moreBtn = createElement(
    doc,
    "button",
    "llm-btn-icon llm-header-more-btn",
    {
      id: "llm-header-more",
      type: "button",
      title: t("More actions"),
    },
  );
  moreBtn.setAttribute("aria-label", t("More actions"));
  moreBtn.setAttribute("aria-haspopup", "menu");
  moreBtn.setAttribute("aria-expanded", "false");
  headerActions.append(
    taskProgressBtn,
    popoutBtn,
    settingsBtn,
    exportBtn,
    clearBtn,
    moreBtn,
  );
  headerNavRow.appendChild(headerActions);
  headerTop.append(toggleRow, headerNavRow);
  if (body.closest(".llm-dedicated-chat-pane")) {
    title.style.display = "none";
  }
  header.appendChild(headerTop);
  const historyMenu = createElement(doc, "div", "llm-history-menu", {
    id: "llm-history-menu",
  });
  historyMenu.style.display = "none";
  header.appendChild(historyMenu);

  const historyRowMenu = createElement(doc, "div", "llm-history-row-menu", {
    id: "llm-history-row-menu",
  });
  historyRowMenu.style.display = "none";
  const historyRowRenameBtn = createElement(
    doc,
    "button",
    "llm-history-row-menu-item",
    {
      id: "llm-history-row-rename",
      type: "button",
      textContent: t("Rename"),
      title: t("Rename chat"),
    },
  );
  historyRowMenu.append(historyRowRenameBtn);
  header.appendChild(historyRowMenu);

  const historyUndo = createElement(doc, "div", "llm-history-undo", {
    id: "llm-history-undo",
  });
  historyUndo.style.display = "none";
  const historyUndoText = createElement(doc, "span", "llm-history-undo-text", {
    id: "llm-history-undo-text",
    textContent: "",
  });
  const historyUndoBtn = createElement(doc, "button", "llm-history-undo-btn", {
    id: "llm-history-undo-btn",
    type: "button",
    textContent: t("Undo"),
    title: t("Restore deleted conversation"),
  });
  historyUndo.append(historyUndoText, historyUndoBtn);
  header.appendChild(historyUndo);

  const topToast = createElement(doc, "div", "llm-top-toast", {
    id: "llm-top-toast",
    textContent: "",
  });
  topToast.style.display = "none";
  topToast.setAttribute("role", "status");
  topToast.setAttribute("aria-live", "polite");
  topToast.setAttribute("aria-hidden", "true");
  header.appendChild(topToast);

  container.appendChild(header);

  // Chat display area
  const chatShell = createElement(doc, "div", "llm-chat-shell", {
    id: "llm-chat-shell",
  });
  const chatBox = createElement(doc, "div", "llm-messages", {
    id: "llm-chat-box",
  });
  // The Task progress card sits at the top of the shell: its header row, and
  // the drawer that unrolls inside the same card. It lowers from under the
  // header in its curtain once it has something to show, and rises back.
  chatShell.append(
    createTaskProgressCurtain(doc),
    chatBox,
    createChatLatestButton(doc),
  );
  container.appendChild(chatShell);

  // Shortcuts row
  const shortcutsRow = createElement(doc, "div", "llm-shortcuts", {
    id: "llm-shortcuts",
  });
  container.appendChild(shortcutsRow);

  // Shortcut context menu
  const shortcutMenu = createElement(doc, "div", "llm-shortcut-menu", {
    id: "llm-shortcut-menu",
  });
  shortcutMenu.style.display = "none";
  const menuEditBtn = createElement(doc, "button", "llm-shortcut-menu-item", {
    id: "llm-shortcut-menu-edit",
    type: "button",
    textContent: t("Edit"),
  });
  const menuDeleteBtn = createElement(doc, "button", "llm-shortcut-menu-item", {
    id: "llm-shortcut-menu-delete",
    type: "button",
    textContent: t("Delete"),
  });
  const menuAddBtn = createElement(doc, "button", "llm-shortcut-menu-item", {
    id: "llm-shortcut-menu-add",
    type: "button",
    textContent: t("Add"),
  });
  const menuMoveBtn = createElement(doc, "button", "llm-shortcut-menu-item", {
    id: "llm-shortcut-menu-move",
    type: "button",
    textContent: t("Move"),
  });
  const menuResetBtn = createElement(doc, "button", "llm-shortcut-menu-item", {
    id: "llm-shortcut-menu-reset",
    type: "button",
    textContent: t("Reset"),
  });
  shortcutMenu.append(
    menuEditBtn,
    menuDeleteBtn,
    menuAddBtn,
    menuMoveBtn,
    menuResetBtn,
  );
  container.appendChild(shortcutMenu);

  // Response context menu
  const responseMenu = createElement(doc, "div", "llm-response-menu", {
    id: "llm-response-menu",
  });
  responseMenu.style.display = "none";
  const responseMenuCopyBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-response-menu-copy",
      type: "button",
      textContent: t("Copy"),
    },
  );
  const responseMenuNoteBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-response-menu-note",
      type: "button",
      textContent: t("Save as note"),
    },
  );
  const responseMenuDeleteBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-response-menu-delete",
      type: "button",
      textContent: t("Delete this turn"),
      title: t("Delete this prompt and response"),
    },
  );
  const responseMenuForkBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-response-menu-fork",
      type: "button",
      textContent: t("Fork this turn"),
      title: t("Start a new chat from this turn"),
    },
  );
  responseMenu.append(
    responseMenuCopyBtn,
    responseMenuNoteBtn,
    responseMenuForkBtn,
    responseMenuDeleteBtn,
  );
  container.appendChild(responseMenu);

  // Prompt context menu
  const promptMenu = createElement(doc, "div", "llm-response-menu", {
    id: "llm-prompt-menu",
  });
  promptMenu.style.display = "none";
  const promptMenuDeleteBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-prompt-menu-delete",
      type: "button",
      textContent: t("Delete this turn"),
      title: t("Delete this prompt and response"),
    },
  );
  const promptMenuForkBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-prompt-menu-fork",
      type: "button",
      textContent: t("Fork this turn"),
      title: t("Start a new chat from this turn"),
    },
  );
  promptMenu.append(promptMenuForkBtn, promptMenuDeleteBtn);
  container.appendChild(promptMenu);

  // Export menu
  const exportMenu = createElement(doc, "div", "llm-response-menu", {
    id: "llm-export-menu",
  });
  exportMenu.style.display = "none";
  const exportMenuCopyBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-export-copy",
      type: "button",
      textContent: t("Copy chat as md"),
    },
  );
  const exportMenuNoteBtn = createElement(
    doc,
    "button",
    "llm-response-menu-item",
    {
      id: "llm-export-note",
      type: "button",
      textContent: t("Save chat as note"),
    },
  );
  exportMenu.append(exportMenuCopyBtn, exportMenuNoteBtn);
  container.appendChild(exportMenu);

  // More menu: the actions the collapsed Stacked header folds away. It looks
  // like the standalone window's More menu and sits in the panel, outside the
  // header, whose size containment would anchor a fixed menu to the header.
  const headerMoreMenu = createElement(doc, "div", "llm-header-more-menu", {
    id: "llm-header-more-menu",
  });
  headerMoreMenu.setAttribute("role", "menu");
  headerMoreMenu.style.display = "none";
  // Icon buttons only; the glyph comes from the item's own id (CSS) and the
  // controller copies the real button's title and aria-label when it opens.
  const createHeaderMoreItem = (
    id: string,
    label: string,
    glyph: string,
    extraClass = "",
  ) => {
    const item = createElement(
      doc,
      "button",
      `llm-header-more-item llm-header-more-item-${glyph}${extraClass ? ` ${extraClass}` : ""}`,
      { id, type: "button", title: label },
    );
    item.setAttribute("aria-label", label);
    item.setAttribute("role", "menuitem");
    return item;
  };
  // Task progress and Open in window join the strip in the tight stage only;
  // the controller shows these two items and their separator then.
  const headerMoreTopSeparator = createElement(
    doc,
    "div",
    "llm-header-more-separator",
    { id: "llm-header-more-top-separator" },
  );
  headerMoreTopSeparator.setAttribute("role", "separator");
  headerMoreTopSeparator.style.display = "none";
  const headerMoreTaskItem = createHeaderMoreItem(
    "llm-header-more-task-progress",
    t("Show task progress"),
    "task-progress",
  );
  const headerMorePopoutItem = createHeaderMoreItem(
    "llm-header-more-popout",
    t("Open in Window"),
    "popout",
  );
  headerMoreTaskItem.style.display = "none";
  headerMorePopoutItem.style.display = "none";
  headerMoreMenu.append(
    headerMoreTaskItem,
    headerMorePopoutItem,
    headerMoreTopSeparator,
    createHeaderMoreItem("llm-header-more-settings", t("Settings"), "settings"),
    createHeaderMoreItem("llm-header-more-export", t("Export"), "export"),
    createHeaderMoreItem(
      "llm-header-more-delete",
      t("Delete conversation"),
      "delete",
    ),
  );
  container.appendChild(headerMoreMenu);

  const slashMenu = createElement(
    doc,
    "div",
    "llm-response-menu llm-slash-menu",
    {
      id: "llm-slash-menu",
    },
  );
  slashMenu.style.display = "none";
  const slashList = createElement(doc, "div", "llm-action-picker-list", {});
  const makeSlashItem = (id: string, title: string, desc: string) => {
    const btn = createElement(doc, "button", "llm-action-picker-item", {
      id,
      type: "button",
      title: desc,
    });
    btn.setAttribute("data-slash-base-item", "true");
    const titleEl = createElement(doc, "span", "llm-action-picker-title", {
      textContent: title,
    });
    btn.append(titleEl);
    return btn;
  };
  const slashUploadBtn = makeSlashItem(
    "llm-slash-upload-option",
    t("Upload files"),
    t("Add documents or images"),
  );
  const slashReferenceBtn = makeSlashItem(
    "llm-slash-reference-option",
    t("Select references"),
    t("Add papers from your library"),
  );
  const slashPastConversationBtn = makeSlashItem(
    "llm-slash-past-conversation-option",
    t("Add past conversation"),
    t("Use an earlier chat as context"),
  );
  const slashPdfPageBtn = makeSlashItem(
    "llm-slash-pdf-page-option",
    t("Send current PDF page"),
    t("Capture the visible page as an image"),
  );
  const slashPdfMultiplePagesBtn = makeSlashItem(
    "llm-slash-pdf-multiple-pages-option",
    t("Send multiple PDF pages"),
    t("Select pages from the open PDF"),
  );
  const slashBaseButtons: Record<SlashBaseMenuItem, HTMLButtonElement> = {
    upload: slashUploadBtn,
    reference: slashReferenceBtn,
    pastConversation: slashPastConversationBtn,
    pdfPage: slashPdfPageBtn,
    pdfMultiplePages: slashPdfMultiplePagesBtn,
  };
  slashList.append(
    ...getBaseSlashMenuItems(
      resolveSlashActionChatMode(displayConversationKind),
    ).map((entry) => slashBaseButtons[entry]),
  );
  // "Add side chat" sits after the base items. It stays hidden until the
  // panel registers a side-chat provider; syncSideChatSlashItem sets its
  // visibility, disabled state, and hint each time the menu opens.
  const slashSideChatSeparator = createElement(
    doc,
    "div",
    "llm-slash-menu-separator",
    {},
  );
  slashSideChatSeparator.setAttribute("data-slash-base-item", "true");
  slashSideChatSeparator.setAttribute(SIDE_CHAT_SLASH_SEPARATOR_ATTR, "true");
  slashSideChatSeparator.setAttribute("aria-hidden", "true");
  slashSideChatSeparator.style.display = "none";
  const slashSideChatBtn = makeSlashItem(
    SIDE_CHAT_SLASH_ITEM_ID,
    t("Add side chat"),
    t("Start a side chat first"),
  );
  slashSideChatBtn.classList.add("llm-action-picker-item-stacked");
  slashSideChatBtn.append(
    createElement(doc, "span", "llm-action-picker-hint", {
      textContent: t("Start a side chat first"),
    }),
  );
  slashSideChatBtn.disabled = true;
  slashSideChatBtn.setAttribute("aria-disabled", "true");
  slashSideChatBtn.style.display = "none";
  // "/btw" asks the next message in a new side chat; shown with "Add side
  // chat" (syncSideChatSlashItem).
  const slashSideQuestionBtn = makeSlashItem(
    SIDE_QUESTION_SLASH_ITEM_ID,
    SIDE_QUESTION_COMMAND,
    t("Ask a side question in a new side chat"),
  );
  slashSideQuestionBtn.classList.add("llm-action-picker-item-stacked");
  slashSideQuestionBtn.append(
    createElement(doc, "span", "llm-action-picker-hint", {
      textContent: t("Ask a side question in a new side chat"),
    }),
  );
  slashSideQuestionBtn.style.display = "none";
  slashList.append(
    slashSideChatSeparator,
    slashSideQuestionBtn,
    slashSideChatBtn,
  );
  slashMenu.append(slashList);
  // slashMenu is appended to composeArea below (after composeArea is created)

  // Retry model menu (opened from latest assistant retry action)
  const retryModelMenu = createElement(doc, "div", "llm-model-menu", {
    id: "llm-retry-model-menu",
  });
  retryModelMenu.style.display = "none";
  container.appendChild(retryModelMenu);

  // Runtime menu (opened from the runtime badge). It reuses the permission
  // menu look, so it carries the permission menu classes and no CSS of its own.
  const runtimeMenu = createElement(doc, "div", "llm-permission-menu", {
    id: "llm-runtime-menu",
  });
  runtimeMenu.setAttribute("role", "menu");
  runtimeMenu.style.display = "none";
  container.appendChild(runtimeMenu);

  // Input section
  const inputSection = createElement(doc, "div", "llm-input-section");
  const contextPreviews = createElement(doc, "div", "llm-context-previews", {
    id: "llm-context-previews",
  });
  const runtimeModeBtn = createElement(
    doc,
    "button",
    "llm-context-agent-toggle llm-agent-process-summary",
    {
      id: "llm-runtime-mode-toggle",
      type: "button",
      title: t("Agent"),
      disabled: !hasItem,
    },
  );
  runtimeModeBtn.setAttribute("aria-label", t("Agent"));
  runtimeModeBtn.setAttribute("aria-haspopup", "menu");
  runtimeModeBtn.setAttribute("aria-expanded", "false");
  const runtimeModeLabel = createElement(
    doc,
    "span",
    "llm-agent-toggle-label llm-agent-process-summary-label",
    {
      textContent: t("Agent"),
    },
  );
  const runtimeModeIcon = createElement(doc, "span", "llm-runtime-icon", {});
  runtimeModeIcon.dataset.system = "upstream";
  runtimeModeIcon.setAttribute("aria-hidden", "true");
  runtimeModeBtn.append(runtimeModeIcon, runtimeModeLabel);
  contextPreviews.appendChild(runtimeModeBtn);
  const selectedContextList = createElement(
    doc,
    "div",
    "llm-selected-context-list",
    {
      id: "llm-selected-context-list",
    },
  );
  selectedContextList.style.display = "none";
  contextPreviews.appendChild(selectedContextList);

  const paperPreview = createElement(doc, "div", "llm-paper-context-inline", {
    id: "llm-paper-context-preview",
  });
  paperPreview.style.display = "none";
  const paperPreviewList = createElement(
    doc,
    "div",
    "llm-paper-context-inline-list",
    {
      id: "llm-paper-context-list",
    },
  );
  paperPreview.append(paperPreviewList);
  contextPreviews.appendChild(paperPreview);

  // Image preview area (shows selected screenshot)
  const imagePreview = createElement(doc, "div", "llm-image-preview", {
    id: "llm-image-preview",
  });
  imagePreview.style.display = "none";

  const imagePreviewMeta = createElement(
    doc,
    "button",
    "llm-image-preview-meta",
    {
      id: "llm-image-preview-meta",
      type: "button",
      textContent: formatFigureCountLabel(0),
      title: t("Expand figures"),
    },
  );
  const imagePreviewHeader = createElement(
    doc,
    "div",
    "llm-image-preview-header",
    {
      id: "llm-image-preview-header",
    },
  );
  const removeImgBtn = createElement(doc, "button", "llm-remove-img-btn", {
    id: "llm-remove-img",
    type: "button",
    textContent: "×",
    title: t("Clear selected screenshots"),
  });
  removeImgBtn.setAttribute("aria-label", t("Clear selected screenshots"));
  imagePreviewHeader.append(imagePreviewMeta, removeImgBtn);

  const imagePreviewExpanded = createElement(
    doc,
    "div",
    "llm-image-preview-expanded",
    {
      id: "llm-image-preview-expanded",
    },
  );
  const previewStrip = createElement(doc, "div", "llm-image-preview-strip", {
    id: "llm-image-preview-strip",
  });
  const previewLargeWrap = createElement(
    doc,
    "div",
    "llm-image-preview-selected",
    {
      id: "llm-image-preview-selected",
    },
  );
  const previewLargeImg = createElement(
    doc,
    "img",
    "llm-image-preview-selected-img",
    {
      id: "llm-image-preview-selected-img",
      alt: t("Selected screenshot preview"),
    },
  ) as HTMLImageElement;
  previewLargeWrap.appendChild(previewLargeImg);

  imagePreviewExpanded.append(previewStrip, previewLargeWrap);
  imagePreview.append(imagePreviewHeader, imagePreviewExpanded);
  contextPreviews.appendChild(imagePreview);

  const filePreview = createElement(doc, "div", "llm-image-preview", {
    id: "llm-file-context-preview",
  });
  filePreview.style.display = "none";
  const filePreviewMeta = createElement(
    doc,
    "button",
    "llm-image-preview-meta llm-file-context-meta",
    {
      id: "llm-file-context-meta",
      type: "button",
      textContent: formatFileCountLabel(0),
      title: t("Expand files"),
    },
  );
  const filePreviewHeader = createElement(
    doc,
    "div",
    "llm-image-preview-header",
    {
      id: "llm-file-context-header",
    },
  );
  const filePreviewClear = createElement(doc, "button", "llm-remove-img-btn", {
    id: "llm-file-context-clear",
    type: "button",
    textContent: "×",
    title: t("Clear uploaded files"),
  });
  filePreviewHeader.append(filePreviewMeta, filePreviewClear);
  const filePreviewExpanded = createElement(
    doc,
    "div",
    "llm-image-preview-expanded llm-file-context-expanded",
    {
      id: "llm-file-context-expanded",
    },
  );
  const filePreviewList = createElement(doc, "div", "llm-file-context-list", {
    id: "llm-file-context-list",
  });
  filePreviewExpanded.append(filePreviewList);
  filePreview.append(filePreviewHeader, filePreviewExpanded);
  contextPreviews.appendChild(filePreview);

  const paperPicker = createElement(doc, "div", "llm-paper-picker", {
    id: "llm-paper-picker",
  });
  paperPicker.style.display = "none";
  const paperPickerList = createElement(doc, "div", "llm-paper-picker-list", {
    id: "llm-paper-picker-list",
  });
  paperPickerList.setAttribute("role", "listbox");
  paperPicker.appendChild(paperPickerList);
  inputSection.appendChild(paperPicker);

  inputSection.appendChild(contextPreviews);

  const composeArea = createElement(doc, "div", "llm-compose-area", {
    id: "llm-compose-area",
  });
  inputSection.appendChild(composeArea);

  const actionPicker = createElement(doc, "div", "llm-action-picker", {
    id: "llm-action-picker",
  });
  actionPicker.style.display = "none";
  const actionPickerList = createElement(doc, "div", "llm-action-picker-list", {
    id: "llm-action-picker-list",
  });
  actionPickerList.setAttribute("role", "listbox");
  actionPicker.appendChild(actionPickerList);
  composeArea.appendChild(actionPicker);
  composeArea.appendChild(slashMenu);

  const actionHitlPanel = createElement(doc, "div", "llm-action-hitl-panel", {
    id: "llm-action-hitl-panel",
  });
  actionHitlPanel.style.display = "none";
  composeArea.appendChild(actionHitlPanel);

  // Command row — shows active skill/action badge above textarea
  // Uses the exact same chip DOM as paper context chips
  const commandRow = createElement(
    doc,
    "div",
    "llm-command-row llm-selected-context",
    { id: "llm-command-row" },
  );
  const commandRowHeader = createElement(
    doc,
    "div",
    "llm-image-preview-header llm-selected-context-header llm-paper-context-chip-header",
  );
  const commandRowLabel = createElement(
    doc,
    "span",
    "llm-paper-context-chip-label",
    { id: "llm-command-row-badge" },
  );
  const commandRowClear = createElement(
    doc,
    "button",
    "llm-remove-img-btn llm-paper-context-clear",
    {
      type: "button",
      textContent: "\u00d7",
      title: t("Clear"),
    },
  );
  commandRowHeader.appendChild(commandRowLabel);
  commandRowHeader.appendChild(commandRowClear);
  commandRow.appendChild(commandRowHeader);
  composeArea.appendChild(commandRow);

  const queueBar = createElement(doc, "div", "llm-queued-input-bar", {
    id: "llm-queued-input-bar",
  });
  queueBar.style.display = "none";
  composeArea.appendChild(queueBar);

  const inputBox = createElement(doc, "textarea", "llm-input", {
    id: "llm-input",
    placeholder: hasItem
      ? isGlobalMode
        ? t("Ask anything... Type / for actions, @ to add papers")
        : t("Ask about this paper... Type / for actions, @ to add papers")
      : t("Open a PDF first"),
    disabled: !hasItem,
  });
  inputBox.rows = 1;
  composeArea.appendChild(inputBox);

  // The sidebar's corner handle wraps the composer section's outer
  // bottom-right corner and resizes the chat area. The standalone window has
  // none: users resize the window itself.
  if (!isStandaloneBody) {
    const shellResizeHandle = createElement(
      doc,
      "div",
      "llm-chat-shell-resize-handle",
    );
    shellResizeHandle.dataset.resizeTarget = "shell";
    shellResizeHandle.setAttribute("aria-hidden", "true");
    shellResizeHandle.appendChild(createResizeArc(doc));
    inputSection.appendChild(shellResizeHandle);
  }

  // Actions row
  const actionsRow = createElement(doc, "div", "llm-actions");
  const actionsLeft = createElement(doc, "div", "llm-actions-left");
  const actionsRight = createElement(doc, "div", "llm-actions-right");

  const selectTextBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-action-btn-secondary llm-select-text-btn llm-action-icon-only",
    {
      id: "llm-select-text",
      textContent: SELECT_TEXT_COMPACT_LABEL,
      title: t("Include selected reader text"),
      disabled: !hasItem,
    },
  );
  selectTextBtn.setAttribute("aria-label", getSelectTextExpandedLabel());
  const selectTextSlot = createElement(doc, "div", "llm-action-slot");
  selectTextSlot.appendChild(selectTextBtn);

  // Screenshot button
  const screenshotBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-action-btn-secondary llm-screenshot-btn llm-action-icon-only",
    {
      id: "llm-screenshot",
      textContent: SCREENSHOT_COMPACT_LABEL,
      title: t("Select figure screenshot"),
      disabled: !hasItem,
    },
  );
  screenshotBtn.setAttribute("aria-label", getScreenshotExpandedLabel());
  const screenshotSlot = createElement(doc, "div", "llm-action-slot");
  screenshotSlot.appendChild(screenshotBtn);

  const uploadBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-action-btn-secondary llm-upload-file-btn llm-slash-menu-btn",
    {
      id: "llm-upload-file",
      type: "button",
      textContent: "/",
      title: t("Slash commands"),
      disabled: !hasItem,
    },
  );
  uploadBtn.setAttribute("aria-haspopup", "menu");
  uploadBtn.setAttribute("aria-expanded", "false");
  uploadBtn.setAttribute("aria-label", t("Slash commands"));
  const uploadInput = createElement(doc, "input", "", {
    id: "llm-upload-input",
    type: "file",
  }) as HTMLInputElement;
  uploadInput.multiple = true;
  uploadInput.style.display = "none";
  const uploadSlot = createElement(doc, "div", "llm-action-slot");
  uploadSlot.append(uploadBtn, uploadInput);

  const { slot: modelDropdown } = createActionDropdown(doc, {
    slotId: "llm-model-dropdown",
    slotClassName: "llm-model-dropdown",
    buttonId: "llm-model-toggle",
    buttonClassName:
      "llm-shortcut-btn llm-action-btn llm-action-btn-secondary llm-model-btn",
    buttonText: "Model: ...",
    menuId: "llm-model-menu",
    menuClassName: "llm-model-menu",
    disabled: !hasItem,
  });

  const { slot: reasoningDropdown } = createActionDropdown(doc, {
    slotId: "llm-reasoning-dropdown",
    slotClassName: "llm-reasoning-dropdown",
    buttonId: "llm-reasoning-toggle",
    buttonClassName:
      "llm-shortcut-btn llm-action-btn llm-action-btn-secondary llm-reasoning-btn",
    buttonText: t("Reasoning"),
    menuId: "llm-reasoning-menu",
    menuClassName: "llm-reasoning-menu",
    disabled: !hasItem,
  });

  const sendBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-send-btn llm-action-icon-only",
    {
      id: "llm-send",
      title: t("Send"),
      disabled: !hasItem,
    },
  );
  const cancelBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-send-btn llm-cancel-btn llm-action-icon-only",
    {
      id: "llm-cancel",
      title: t("Cancel"),
    },
  );
  sendBtn.setAttribute("aria-label", t("Send"));
  cancelBtn.setAttribute("aria-label", t("Cancel"));
  cancelBtn.style.display = "none";
  const sendSlot = createElement(doc, "div", "llm-action-slot");
  sendSlot.append(sendBtn, cancelBtn);

  // More: opens the Text size menu, as on the Inline Ask card. The action
  // row's layout hides it first when the row runs out of room.
  const textSizeBtn = createElement(
    doc,
    "button",
    "llm-shortcut-btn llm-action-btn llm-text-size-btn",
    {
      id: "llm-text-size",
      type: "button",
      textContent: MORE_BUTTON_GLYPH,
      title: t("More"),
    },
  );
  textSizeBtn.setAttribute("aria-label", t("More"));
  textSizeBtn.setAttribute("aria-haspopup", "menu");
  textSizeBtn.setAttribute("aria-expanded", "false");
  const textSizeSlot = createElement(
    doc,
    "div",
    "llm-action-slot llm-text-size-slot",
  );
  textSizeSlot.appendChild(textSizeBtn);

  const statusBar = createElement(doc, "div", "llm-status-bar");
  const statusLine = createElement(doc, "div", "llm-status", {
    id: "llm-status",
    textContent: hasItem
      ? isGlobalMode
        ? t("No active paper context. Type / to add papers.")
        : t("Ready")
      : t("Select an item or open a PDF"),
  });
  const footerControls = createElement(doc, "div", "llm-footer-controls");
  const permissionControl = createElement(
    doc,
    "div",
    "llm-permission-control",
    { id: "llm-permission-control" },
  );
  permissionControl.style.display = "none";
  const permissionButton = createElement(
    doc,
    "button",
    "llm-permission-toggle",
    {
      id: "llm-permission-toggle",
      type: "button",
      title: t("Permission mode"),
    },
  );
  permissionButton.setAttribute("aria-haspopup", "menu");
  permissionButton.setAttribute("aria-expanded", "false");
  const permissionMenu = createElement(doc, "div", "llm-permission-menu", {
    id: "llm-permission-menu",
  });
  permissionMenu.setAttribute("role", "menu");
  permissionMenu.style.display = "none";
  permissionControl.append(permissionButton, permissionMenu);

  const contextUsageControl = createElement(
    doc,
    "span",
    "llm-context-usage-control",
  );
  const contextUsagePresentation = buildContextUsagePresentation({
    sessionTokens: 0,
  });
  const contextGauge = createElement(doc, "span", "llm-context-gauge", {
    id: "llm-context-gauge",
    title: contextUsagePresentation.title,
  });
  contextGauge.setAttribute("role", "img");
  contextGauge.setAttribute("tabindex", "0");
  contextGauge.setAttribute("aria-label", contextUsagePresentation.title);
  contextGauge.setAttribute("aria-describedby", "llm-token-usage");
  const tokenUsage = createElement(doc, "span", "llm-token-usage", {
    id: "llm-token-usage",
  });
  tokenUsage.setAttribute("role", "tooltip");
  tokenUsage.dataset.label = contextUsagePresentation.label;
  tokenUsage.dataset.summary = contextUsagePresentation.summary;
  tokenUsage.dataset.detail = contextUsagePresentation.detail;
  contextUsageControl.append(contextGauge, tokenUsage);
  footerControls.append(permissionControl, contextUsageControl);
  const providerQuota = createElement(doc, "button", "llm-provider-quota", {
    id: "llm-provider-quota",
    type: "button",
  });
  providerQuota.style.display = "none";
  footerControls.append(providerQuota);
  statusBar.append(statusLine, footerControls);

  actionsLeft.append(
    uploadSlot,
    selectTextSlot,
    screenshotSlot,
    modelDropdown,
    reasoningDropdown,
  );
  // Hide PDF-reader-specific buttons in standalone library chat
  if (isStandaloneBody && isGlobalMode) {
    selectTextSlot.style.display = "none";
    screenshotSlot.style.display = "none";
  }
  actionsRight.append(textSizeSlot, sendSlot);
  actionsRow.append(actionsLeft, actionsRight);
  composeArea.appendChild(actionsRow);
  container.appendChild(inputSection);
  container.appendChild(statusBar);
  body.appendChild(container);
}

export { buildUI };
