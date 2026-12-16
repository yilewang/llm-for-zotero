/**
 * "Deleted on <computer>, but it was continued afterwards." at the top of
 * the composer, with Keep and Delete.
 *
 * Sync keeps a chat that one computer deleted while it was continued (on
 * that computer or another), and every computer that has it asks once
 * (chatSection.ts `getChatDeletedOn`). Keep stops the question everywhere
 * (`keepDeletedChat`); Delete is the panel's ordinary chat deletion, with
 * its Undo. The note sits inside the composer so the floating composer's
 * measured height includes it, and stays in view whatever the scroll.
 */
import { appLogger } from "../../core/logging";
import {
  getChatDeletedOn,
  keepDeletedChat,
  type ChatDeletedOn,
} from "../../services/sync/sections/chatSection";
import {
  getComputerId,
  getSyncComputers,
} from "../../services/sync/syncEngine";
import type { ConversationSystem } from "../../shared/types";
import { t } from "../../utils/i18n";
import { getPanelHandle } from "./panelHandle";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const NOTE_CLASS = "llm-sync-deleted-note";

type ShownChat = { system: ConversationSystem; conversationKey: number };

/**
 * One lookup per chat, reused by every render until the chat's sync state
 * changes (`forgetChatDeletedElsewhere`): renders are frequent while an
 * answer streams, and the answer changes only with a sync or a Keep.
 */
const lookups = new Map<string, Promise<ChatDeletedOn | null>>();
/** The chat each panel shows now; a late lookup for another one is dropped. */
const shownChat = new WeakMap<Element, string>();

function lookupKey(chat: ShownChat): string {
  return `${chat.conversationKey}:${chat.system}`;
}

/** The chat's sync state changed: look it up again at the next render. */
export function forgetChatDeletedElsewhere(conversationKey: number): void {
  const prefix = `${conversationKey}:`;
  for (const key of [...lookups.keys()]) {
    if (key.startsWith(prefix)) lookups.delete(key);
  }
}

function lookup(chat: ShownChat): Promise<ChatDeletedOn | null> {
  const key = lookupKey(chat);
  let found = lookups.get(key);
  if (!found) {
    found = getChatDeletedOn(chat.system, chat.conversationKey).catch((err) => {
      appLogger.warn("LLM sync: reading a chat's sync note failed", err);
      lookups.delete(key);
      return null;
    });
    lookups.set(key, found);
  }
  return found;
}

function computerLabel(by: string): string {
  if (by === getComputerId()) return t("this computer");
  const name = getSyncComputers().find((computer) => computer.id === by)?.name;
  return name ? `“${name}”` : t("another computer");
}

function buildNote(
  doc: Document,
  body: Element,
  chat: ShownChat,
  deletedOn: ChatDeletedOn,
): HTMLElement {
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = "",
    text?: string,
  ) => {
    const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const note = make("div", NOTE_CLASS);
  note.setAttribute("role", "status");
  note.dataset.chat = lookupKey(chat);
  note.dataset.at = String(deletedOn.at);
  const [before, after] = t(
    "Deleted on {computer}, but it was continued afterwards.",
  ).split("{computer}");
  const text = make("span", `${NOTE_CLASS}-text`);
  text.append(
    make("b", "", `${before}${computerLabel(deletedOn.by)}`),
    doc.createTextNode(after ?? ""),
  );
  const keep = make("button", "", t("Keep"));
  keep.type = "button";
  const remove = make("button", "", t("Delete"));
  remove.type = "button";
  keep.addEventListener("click", () => {
    keep.disabled = true;
    remove.disabled = true;
    void keepDeletedChat(chat.system, chat.conversationKey)
      .then(() => {
        forgetChatDeletedElsewhere(chat.conversationKey);
        note.remove();
      })
      .catch((err) => {
        appLogger.error("LLM sync: keeping a chat failed", err);
        keep.disabled = false;
        remove.disabled = false;
      });
  });
  remove.addEventListener("click", () => {
    void getPanelHandle(body)?.deleteCurrentConversation();
  });
  note.append(text, keep, remove);
  return note;
}

/**
 * Shows the note for the chat a panel now draws, or removes it (`chat` null
 * for no chat). Called on every render; the lookup is asynchronous, and its
 * result is used only if the panel still shows the same chat.
 */
export function mountDeletedElsewhereNote(
  body: Element,
  chat: ShownChat | null,
): void {
  const want = chat ? lookupKey(chat) : "";
  shownChat.set(body, want);
  const current = body.querySelector<HTMLElement>(`.${NOTE_CLASS}`);
  if (current && current.dataset.chat !== want) current.remove();
  if (!chat) return;
  void lookup(chat).then((deletedOn) => {
    if (shownChat.get(body) !== want || !body.isConnected) return;
    const shown = body.querySelector<HTMLElement>(`.${NOTE_CLASS}`);
    if (!deletedOn) {
      shown?.remove();
      return;
    }
    if (shown?.dataset.at === String(deletedOn.at)) return;
    shown?.remove();
    const composer = body.querySelector(".llm-input-section");
    const doc = body.ownerDocument;
    if (!composer || !doc) return;
    composer.insertBefore(
      buildNote(doc, body, chat, deletedOn),
      composer.firstChild,
    );
  });
}
