import { t } from "../../../../utils/i18n";
import {
  copyGeneratedImageToClipboard,
  copyRenderedMarkdownToClipboard,
  copyTextToClipboard,
  getConversationAnswerFiguresForKey,
} from "../../chat";
import {
  buildChatHistoryNotePayload,
  createAssistantResponseNote,
  createNoteFromChatHistory,
  createStandaloneNoteFromChatHistory,
  expandMessagesAnswerFigures,
} from "../../notes";
import { isGlobalPortalItem } from "../../../../services/context/portalItems";
import { isAnyRuntimeGlobalPortalItem } from "../../../../services/context/runtimePortalItems";
import { positionMenuBelowButton } from "../../menuPositioning";
import { showShortcutInMenuItem } from "../../../keyboardShortcuts";
import { renderMermaidSourceToSvg } from "../../renderedMarkdown";
import { setStatus } from "../../textUtils";
import type { ConversationSystem } from "../../../../shared/types";
import type { ChatRuntimeMode, Message } from "../../types";
import {
  setResponseActionRunner,
  type ResponseActionKind,
  type ResponseActionTarget,
} from "../../state";
import { openStandaloneResponseDocument } from "../../standaloneResponseDocumentWindow";
import { positiveIntOrZero } from "../../../../core/values";
import { settleAnswerFigures } from "../../../../agent/figures/answerFigureResolver";

export type ResponseMenuTarget = ResponseActionTarget | null;

const inFlightResponseNoteSaves = new Map<string, Promise<void>>();

type ResponseTurnReference = {
  conversationKey: number;
  userTimestamp: number;
  assistantTimestamp: number;
};

type PromptMenuTarget = {
  item: Zotero.Item;
  conversationKey: number;
  userTimestamp: number;
  assistantTimestamp: number;
  editable?: boolean;
} | null;

type MenuActionControllerDeps = {
  body: Element;
  status: HTMLElement | null;
  responseMenu: HTMLDivElement | null;
  responseMenuCopyBtn: HTMLButtonElement | null;
  responseMenuNoteBtn: HTMLButtonElement | null;
  responseMenuForkBtn: HTMLButtonElement | null;
  responseMenuDeleteBtn: HTMLButtonElement | null;
  promptMenu: HTMLDivElement | null;
  promptMenuForkBtn: HTMLButtonElement | null;
  promptMenuDeleteBtn: HTMLButtonElement | null;
  exportMenu: HTMLDivElement | null;
  exportMenuCopyBtn: HTMLButtonElement | null;
  exportMenuNoteBtn: HTMLButtonElement | null;
  exportBtn: HTMLButtonElement | null;
  popoutBtn: HTMLButtonElement | null;
  settingsBtn: HTMLButtonElement | null;
  preferencesPaneId: string;
  getItem: () => Zotero.Item | null;
  getResponseMenuTarget: () => ResponseMenuTarget;
  getPromptMenuTarget: () => PromptMenuTarget;
  getCurrentLibraryID: () => number;
  getConversationSystem: () => ConversationSystem;
  getCurrentRuntimeModeForItem: (item: Zotero.Item) => ChatRuntimeMode | null;
  isGlobalMode: () => boolean;
  ensureConversationLoaded: (item: Zotero.Item) => Promise<void>;
  getConversationKey: (item: Zotero.Item) => number;
  getHistory: (conversationKey: number) => Message[];
  /** Every message of the conversation, for an export of the whole chat. */
  getWholeHistory: (conversationKey: number) => Promise<Message[]>;
  captureOwnership?: (
    operation: string,
    targetConversationKey?: number,
  ) => (() => boolean) | null;
  closeResponseMenu: () => void;
  closePromptMenu: () => void;
  closeExportMenu: () => void;
  closeRetryModelMenu: () => void;
  closeSlashMenu: () => void;
  closeHistoryNewMenu: () => void;
  closeHistoryMenu: () => void;
  queueTurnDeletion: (target: {
    conversationKey: number;
    userTimestamp: number;
    assistantTimestamp: number;
    userMessageID?: number;
    assistantMessageID?: number;
  }) => Promise<void>;
  forkConversationFromTurn: (target: {
    item: Zotero.Item;
    conversationKey: number;
    userTimestamp: number;
    assistantTimestamp: number;
  }) => Promise<void>;
  logError: (message: string, error: unknown) => void;
};

function captureMenuActionOwnership(
  deps: MenuActionControllerDeps,
  operation: string,
  targetConversationKey?: number,
): (() => boolean) | null {
  return deps.captureOwnership
    ? deps.captureOwnership(operation, targetConversationKey)
    : () => true;
}

function isMenuActionOwnershipCurrent(
  _deps: MenuActionControllerDeps,
  ownership: () => boolean,
  _operation: string,
): boolean {
  return ownership();
}

function stopFloatingMenuPropagation(menu: HTMLDivElement): void {
  menu.addEventListener("pointerdown", (e: Event) => {
    e.stopPropagation();
  });
  menu.addEventListener("mousedown", (e: Event) => {
    e.stopPropagation();
  });
  menu.addEventListener("contextmenu", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  });
}

function normalizeResponseTurnReference(
  input: Partial<ResponseTurnReference> | null | undefined,
): ResponseTurnReference | null {
  const conversationKey = positiveIntOrZero(input?.conversationKey);
  const userTimestamp = positiveIntOrZero(input?.userTimestamp);
  const assistantTimestamp = positiveIntOrZero(input?.assistantTimestamp);
  if (!conversationKey || !userTimestamp || !assistantTimestamp) return null;
  return { conversationKey, userTimestamp, assistantTimestamp };
}

function findResponseTurnPair(
  history: Message[],
  reference: ResponseTurnReference,
): { userMessage: Message; assistantMessage: Message } | null {
  for (let index = 0; index < history.length - 1; index += 1) {
    const userMessage = history[index];
    const assistantMessage = history[index + 1];
    if (
      userMessage?.role !== "user" ||
      assistantMessage?.role !== "assistant"
    ) {
      continue;
    }
    if (
      Math.floor(userMessage.timestamp) === reference.userTimestamp &&
      Math.floor(assistantMessage.timestamp) === reference.assistantTimestamp
    ) {
      return { userMessage, assistantMessage };
    }
  }
  return null;
}

async function copyResponseTarget(
  deps: MenuActionControllerDeps,
  target: ResponseMenuTarget,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
): Promise<void> {
  if (!target) return;
  if (target.contentText.trim()) {
    await copyRenderedMarkdownToClipboard(
      deps.body,
      target.contentText,
      target.quoteCitations,
      target.answerFigures
        ? await settleAnswerFigures(target.answerFigures)
        : undefined,
    );
    setStatusMessage(t("Copied response"), "ready");
  } else if (target.generatedImages?.length) {
    const result = await copyGeneratedImageToClipboard(
      deps.body,
      target.generatedImages[0]!,
    );
    setStatusMessage(
      result === "image" ? "Copied image" : "Copied image source",
      "ready",
    );
  }
}

function buildNoteFigureRenderOptions(deps: MenuActionControllerDeps) {
  const doc = deps.body.ownerDocument || null;
  const body = deps.body as HTMLElement | null;
  return doc
    ? {
        doc,
        omitUnconvertedVisualFences: true,
        renderMermaidSvg: async (
          source: string,
          renderDoc: Document,
          anchor?: HTMLElement,
        ) =>
          findRenderedMermaidSvgForSource(deps.body, source) ||
          renderMermaidSourceToSvg(
            source,
            renderDoc,
            anchor || body || undefined,
            "light",
          ),
      }
    : undefined;
}

function findRenderedMermaidSvgForSource(
  root: ParentNode,
  source: string,
): string | null {
  const normalizedSource = source.trim();
  if (!normalizedSource || typeof root.querySelectorAll !== "function") {
    return null;
  }
  const previews = Array.from(
    root.querySelectorAll(".llm-mermaid-preview[data-llm-mermaid-source]"),
  ) as HTMLElement[];
  for (const preview of previews) {
    if ((preview.dataset.llmMermaidSource || "").trim() !== normalizedSource) {
      continue;
    }
    // Notes are read on a light page; a dark chat's diagram has light text.
    if (preview.dataset.llmMermaidTheme === "dark") continue;
    const renderedSvg = (preview.dataset.llmRenderedSvg || "").trim();
    if (renderedSvg) return renderedSvg;
  }
  return null;
}

function buildResponseNoteSaveKey(
  target: NonNullable<ResponseMenuTarget>,
): string {
  const itemId = Number(target.item?.id || 0);
  const conversationKey = positiveIntOrZero(target.conversationKey);
  const assistantTimestamp = positiveIntOrZero(target.assistantTimestamp);
  if (conversationKey && assistantTimestamp) {
    return `${itemId}:${conversationKey}:${assistantTimestamp}`;
  }
  return [
    itemId,
    target.modelName,
    target.queryText?.slice(0, 80) || "",
    target.contentText.slice(0, 160),
    target.contentText.length,
  ].join(":");
}

async function saveResponseTargetAsNoteOnce(
  deps: MenuActionControllerDeps,
  target: ResponseMenuTarget,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
): Promise<void> {
  if (!target) {
    deps.logError("LLM: Note save - no responseMenuTarget", null);
    return;
  }
  const {
    item: targetItem,
    contentText,
    queryText,
    modelName,
    paperContexts,
    quoteCitations,
    generatedImages,
    answerFigures,
  } = target;
  if (!targetItem || (!contentText && !generatedImages?.length)) {
    deps.logError("LLM: Note save - missing item or response content", null);
    return;
  }
  try {
    const figureRender = buildNoteFigureRenderOptions(deps);
    if (
      deps.isGlobalMode() ||
      isGlobalPortalItem(targetItem) ||
      isAnyRuntimeGlobalPortalItem(targetItem)
    ) {
      const libraryID =
        Number.isFinite(targetItem.libraryID) && targetItem.libraryID > 0
          ? Math.floor(targetItem.libraryID)
          : deps.getCurrentLibraryID();
      const result = await createAssistantResponseNote({
        destination: { kind: "standalone", libraryID },
        contentText,
        queryText,
        modelName,
        paperContexts,
        quoteCitations,
        generatedImages,
        figureRender,
        answerFigures,
      });
      setStatusMessage(
        t(
          result.warnings?.length
            ? "Created a new note with warnings"
            : "Created a new note",
        ),
        result.warnings?.length ? "warning" : "ready",
      );
      return;
    }
    const result = await createAssistantResponseNote({
      destination: { kind: "item", item: targetItem },
      contentText,
      queryText,
      modelName,
      paperContexts,
      quoteCitations,
      generatedImages,
      figureRender,
      answerFigures,
    });
    setStatusMessage(
      t(
        result.warnings?.length
          ? "Created a new note with warnings"
          : "Created a new note",
      ),
      result.warnings?.length ? "warning" : "ready",
    );
  } catch (err) {
    deps.logError("Create note failed:", err);
    setStatusMessage(t("Failed to create note"), "error");
  }
}

async function saveResponseTargetAsNote(
  deps: MenuActionControllerDeps,
  target: ResponseMenuTarget,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
): Promise<void> {
  if (!target) {
    await saveResponseTargetAsNoteOnce(deps, target, setStatusMessage);
    return;
  }
  const key = buildResponseNoteSaveKey(target);
  const existing = inFlightResponseNoteSaves.get(key);
  if (existing) {
    await existing;
    return;
  }
  const pending = saveResponseTargetAsNoteOnce(deps, target, setStatusMessage);
  inFlightResponseNoteSaves.set(key, pending);
  try {
    await pending;
  } finally {
    if (inFlightResponseNoteSaves.get(key) === pending) {
      inFlightResponseNoteSaves.delete(key);
    }
  }
}

async function queueResponseTurnDeletion(
  deps: MenuActionControllerDeps,
  reference: Partial<ResponseTurnReference> | null | undefined,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
): Promise<void> {
  const normalized = normalizeResponseTurnReference(reference);
  const item = deps.getItem();
  if (!normalized || !item) return;
  if (deps.getConversationKey(item) !== normalized.conversationKey) {
    setStatusMessage(t("Delete target changed"), "error");
    return;
  }
  const pair = findResponseTurnPair(
    deps.getHistory(normalized.conversationKey),
    normalized,
  );
  if (!pair) {
    setStatusMessage(t("No deletable turn found"), "error");
    return;
  }
  if (pair.assistantMessage.streaming) {
    setStatusMessage(t("Cannot delete while generating"), "ready");
    return;
  }
  await deps.queueTurnDeletion({
    ...normalized,
    ...(pair.userMessage.id ? { userMessageID: pair.userMessage.id } : {}),
    ...(pair.assistantMessage.id
      ? { assistantMessageID: pair.assistantMessage.id }
      : {}),
  });
}

function normalizeTurnTarget(
  target: Pick<
    NonNullable<ResponseMenuTarget | PromptMenuTarget>,
    "item" | "conversationKey" | "userTimestamp" | "assistantTimestamp"
  > | null,
): {
  item: Zotero.Item;
  conversationKey: number;
  userTimestamp: number;
  assistantTimestamp: number;
} | null {
  if (!target?.item) return null;
  const conversationKey = positiveIntOrZero(target.conversationKey);
  const userTimestamp = positiveIntOrZero(target.userTimestamp);
  const assistantTimestamp = positiveIntOrZero(target.assistantTimestamp);
  if (!conversationKey || !userTimestamp || !assistantTimestamp) return null;
  return {
    item: target.item,
    conversationKey,
    userTimestamp,
    assistantTimestamp,
  };
}

export async function runResponseMenuAction(
  deps: MenuActionControllerDeps,
  action: ResponseActionKind,
  target: ResponseMenuTarget,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
): Promise<void> {
  const targetConversationKey = target?.conversationKey
    ? positiveIntOrZero(target.conversationKey)
    : undefined;
  const ownership = captureMenuActionOwnership(
    deps,
    `response-${action}`,
    targetConversationKey,
  );
  if (!ownership) return;
  try {
    if (action === "copy") {
      await copyResponseTarget(deps, target, setStatusMessage);
      return;
    }
    if (action === "note") {
      await saveResponseTargetAsNote(deps, target, setStatusMessage);
      return;
    }
    if (action === "expand") {
      if (!target || !openStandaloneResponseDocument(deps.body, target)) {
        setStatusMessage(t("The response window could not be opened"), "error");
        return;
      }
      setStatusMessage(t("Opened response in larger view"), "ready");
      return;
    }
    if (action === "fork") {
      const normalized = normalizeTurnTarget(target);
      if (!normalized) {
        setStatusMessage(t("No forkable turn found"), "error");
        return;
      }
      await deps.forkConversationFromTurn(normalized);
      return;
    }
    await queueResponseTurnDeletion(deps, target, setStatusMessage);
  } catch (err) {
    deps.logError("Response action failed:", err);
    setStatusMessage(t("Response action failed"), "error");
  }
}

/**
 * The note each conversation was last saved to and what it held, so the save
 * key can tell that nothing is new. Kept until Zotero closes.
 */
const lastChatNotes = new Map<number, { noteId: number; text: string }>();
const inFlightChatNoteSaves = new Set<number>();

function isChatAlreadySaved(conversationKey: number, text: string): boolean {
  const last = lastChatNotes.get(conversationKey);
  if (!last || last.text !== text) return false;
  const note = Zotero.Items.get(last.noteId);
  return Boolean(note && !note.deleted);
}

/**
 * Saves the whole chat as a new note. With `skipUnchanged` (the save key,
 * which people press out of habit) a chat with nothing new since its last
 * note is left alone, and so is one whose save is still running.
 */
async function saveChatAsNote(
  deps: MenuActionControllerDeps,
  setStatusMessage: (
    message: string,
    level: "ready" | "warning" | "error",
  ) => void,
  options: { skipUnchanged?: boolean } = {},
): Promise<void> {
  const currentItem = deps.getItem();
  const currentLibraryID = deps.getCurrentLibraryID();
  if (!currentItem) return;
  const ownership = captureMenuActionOwnership(deps, "export-note");
  if (!ownership) return;
  const conversationKey = deps.getConversationKey(currentItem);
  if (options.skipUnchanged && inFlightChatNoteSaves.has(conversationKey)) {
    return;
  }
  inFlightChatNoteSaves.add(conversationKey);
  try {
    await deps.ensureConversationLoaded(currentItem);
    if (!isMenuActionOwnershipCurrent(deps, ownership, "export-note-commit")) {
      return;
    }
    const history = await deps.getWholeHistory(conversationKey);
    const payload = buildChatHistoryNotePayload(history);
    if (!payload.noteText) {
      setStatusMessage(t("No chat history detected."), "ready");
      return;
    }
    if (
      options.skipUnchanged &&
      isChatAlreadySaved(conversationKey, payload.noteText)
    ) {
      setStatusMessage(t("Already saved as a note"), "ready");
      return;
    }
    const answerFigures = getConversationAnswerFiguresForKey(conversationKey);
    const noteOptions = {
      figureRender: buildNoteFigureRenderOptions(deps),
      answerFigures,
    };
    const result = deps.isGlobalMode()
      ? await createStandaloneNoteFromChatHistory(
          currentLibraryID,
          history,
          noteOptions,
        )
      : await createNoteFromChatHistory(currentItem, history, noteOptions);
    lastChatNotes.set(conversationKey, {
      noteId: result.noteId,
      text: payload.noteText,
    });
    setStatusMessage(
      t(
        result.warnings?.length
          ? "Saved chat history to new note with warnings"
          : "Saved chat history to new note",
      ),
      result.warnings?.length ? "warning" : "ready",
    );
  } catch (err) {
    deps.logError("Save chat history note failed:", err);
    setStatusMessage(t("Failed to save chat history"), "error");
  } finally {
    inFlightChatNoteSaves.delete(conversationKey);
  }
}

/** Attaches the menus' actions; returns what the save key runs. */
export function attachMenuActionController(deps: MenuActionControllerDeps): {
  saveChatAsNoteFromKey: () => void;
} {
  const setStatusMessage = (
    message: string,
    level: "ready" | "warning" | "error",
  ) => {
    if (deps.status) setStatus(deps.status, message, level);
  };

  setResponseActionRunner(deps.body, (action, target) =>
    runResponseMenuAction(deps, action, target, setStatusMessage),
  );

  if (
    deps.responseMenu &&
    deps.responseMenuCopyBtn &&
    deps.responseMenuNoteBtn &&
    !deps.responseMenu.dataset.listenerAttached
  ) {
    deps.responseMenu.dataset.listenerAttached = "true";
    stopFloatingMenuPropagation(deps.responseMenu);
    deps.responseMenuCopyBtn.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = deps.getResponseMenuTarget();
      deps.closeResponseMenu();
      await runResponseMenuAction(deps, "copy", target, setStatusMessage);
    });
    deps.responseMenuNoteBtn.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = deps.getResponseMenuTarget();
      deps.closeResponseMenu();
      await runResponseMenuAction(deps, "note", target, setStatusMessage);
    });
    deps.responseMenuDeleteBtn?.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = deps.getResponseMenuTarget();
      deps.closeResponseMenu();
      await runResponseMenuAction(deps, "delete", target, setStatusMessage);
    });
    deps.responseMenuForkBtn?.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = deps.getResponseMenuTarget();
      deps.closeResponseMenu();
      await runResponseMenuAction(deps, "fork", target, setStatusMessage);
    });
  }

  if (deps.promptMenu && !deps.promptMenu.dataset.listenerAttached) {
    deps.promptMenu.dataset.listenerAttached = "true";
    stopFloatingMenuPropagation(deps.promptMenu);
    deps.promptMenuDeleteBtn?.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = deps.getPromptMenuTarget();
      deps.closePromptMenu();
      if (!target || !deps.getItem()) return;
      if (
        !Number.isFinite(target.userTimestamp) ||
        target.userTimestamp <= 0 ||
        !Number.isFinite(target.assistantTimestamp) ||
        target.assistantTimestamp <= 0
      ) {
        setStatusMessage(t("No deletable turn found"), "error");
        return;
      }
      const promptPair = findResponseTurnPair(
        deps.getHistory(Math.floor(target.conversationKey)),
        {
          conversationKey: Math.floor(target.conversationKey),
          userTimestamp: Math.floor(target.userTimestamp),
          assistantTimestamp: Math.floor(target.assistantTimestamp),
        },
      );
      await deps.queueTurnDeletion({
        conversationKey: Math.floor(target.conversationKey),
        userTimestamp: Math.floor(target.userTimestamp),
        assistantTimestamp: Math.floor(target.assistantTimestamp),
        ...(promptPair?.userMessage.id
          ? { userMessageID: promptPair.userMessage.id }
          : {}),
        ...(promptPair?.assistantMessage.id
          ? { assistantMessageID: promptPair.assistantMessage.id }
          : {}),
      });
    });
    deps.promptMenuForkBtn?.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const target = normalizeTurnTarget(deps.getPromptMenuTarget());
      deps.closePromptMenu();
      if (!target) {
        setStatusMessage(t("No forkable turn found"), "error");
        return;
      }
      try {
        await deps.forkConversationFromTurn(target);
      } catch (err) {
        deps.logError("Fork conversation failed:", err);
        setStatusMessage(t("Failed to fork conversation"), "error");
      }
    });
  }

  if (
    deps.exportMenu &&
    deps.exportMenuCopyBtn &&
    deps.exportMenuNoteBtn &&
    !deps.exportMenu.dataset.listenerAttached
  ) {
    deps.exportMenu.dataset.listenerAttached = "true";
    stopFloatingMenuPropagation(deps.exportMenu);
    deps.exportMenuCopyBtn.addEventListener("click", async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const item = deps.getItem();
      if (!item) return;
      const ownership = captureMenuActionOwnership(deps, "export-copy");
      if (!ownership) return;
      await deps.ensureConversationLoaded(item);
      if (
        !isMenuActionOwnershipCurrent(deps, ownership, "export-copy-commit")
      ) {
        return;
      }
      const conversationKey = deps.getConversationKey(item);
      const payload = buildChatHistoryNotePayload(
        await expandMessagesAnswerFigures(
          await deps.getWholeHistory(conversationKey),
          getConversationAnswerFiguresForKey(conversationKey),
        ),
      );
      if (!payload.noteText) {
        setStatusMessage(t("No chat history detected."), "ready");
        deps.closeExportMenu();
        return;
      }
      await copyTextToClipboard(deps.body, payload.noteText);
      setStatusMessage(t("Copied chat as md"), "ready");
      deps.closeExportMenu();
    });
    deps.exportMenuNoteBtn.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      deps.closeExportMenu();
      void saveChatAsNote(deps, setStatusMessage);
    });
  }

  deps.exportBtn?.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const item = deps.getItem();
    const exportBtn = deps.exportBtn;
    const exportMenu = deps.exportMenu;
    if (!exportBtn || exportBtn.disabled || !exportMenu || !item) return;
    deps.closeRetryModelMenu();
    deps.closeSlashMenu();
    deps.closeResponseMenu();
    deps.closePromptMenu();
    deps.closeHistoryNewMenu();
    deps.closeHistoryMenu();
    if (exportMenu.style.display !== "none") {
      deps.closeExportMenu();
      return;
    }
    // Collapsed, the header hides this button and the More button stands in.
    const moreBtn = deps.body.querySelector<HTMLElement>("#llm-header-more");
    const anchor =
      !exportBtn.getBoundingClientRect().width &&
      moreBtn?.getBoundingClientRect().width
        ? moreBtn
        : exportBtn;
    if (deps.exportMenuNoteBtn) {
      showShortcutInMenuItem(deps.exportMenuNoteBtn, "saveChatNote");
    }
    positionMenuBelowButton(deps.body, exportMenu, anchor);
  });

  deps.popoutBtn?.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      // Opens the window on this panel's conversation, or only focuses it
      // when it is already open; the window keeps its own conversation.
      const { openStandaloneChat } = require("../../standaloneWindow");
      const item = deps.getItem();
      openStandaloneChat({
        initialItem: item,
        initialConversationSystem: deps.getConversationSystem(),
        initialRuntimeMode: item
          ? deps.getCurrentRuntimeModeForItem(item)
          : null,
        sourceBody: deps.body,
      });
    } catch (err) {
      deps.logError("LLM: Failed to open standalone window", err);
    }
  });

  deps.settingsBtn?.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      deps.closeRetryModelMenu();
      deps.closeSlashMenu();
      deps.closeResponseMenu();
      deps.closePromptMenu();
      deps.closeHistoryNewMenu();
      deps.closeHistoryMenu();
      deps.closeExportMenu();
      const paneId =
        deps.settingsBtn?.dataset.preferencesPaneId || deps.preferencesPaneId;
      Zotero.Utilities.Internal.openPreferences(paneId);
    } catch (error) {
      deps.logError("LLM: Failed to open plugin preferences", error);
      setStatusMessage(t("Could not open plugin settings"), "error");
    }
  });

  return {
    saveChatAsNoteFromKey: () =>
      void saveChatAsNote(deps, setStatusMessage, { skipUnchanged: true }),
  };
}
