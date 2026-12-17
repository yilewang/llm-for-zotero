import { t } from "../../../utils/i18n";

export type SelectionPromptKeyAction =
  | "submit"
  | "send"
  | "newline"
  | "close"
  | "other";

/**
 * Keyboard contract shared by the reader overlay, the assistant popup and the
 * Inline Ask card (D2). Enter submits, Cmd/Ctrl+Enter submits and sends,
 * Shift+Enter is a new line, Escape closes.
 */
export function classifySelectionPromptKey(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "shiftKey"
    | "metaKey"
    | "ctrlKey"
    | "isComposing"
    | "keyCode"
    | "repeat"
  >,
): SelectionPromptKeyAction {
  // A held key must not submit or close; only a fresh press acts.
  if (event.repeat) return "other";
  // During IME composition Enter and Escape belong to the candidate window.
  if (event.isComposing || event.keyCode === 229) return "other";
  if (event.key === "Escape") return "close";
  if (event.key !== "Enter") return "other";
  if (event.shiftKey) return "newline";
  return event.metaKey || event.ctrlKey ? "send" : "submit";
}

/**
 * Hint line for a box that attaches a question to a selected-text chip:
 * Enter adds it, Cmd/Ctrl+Enter adds it and sends the panel's message.
 */
export function selectionPromptAttachHint(): string {
  return (Zotero as { isMac?: boolean }).isMac
    ? t(
        "Enter to add · ⌘Enter to send · Shift+Enter for a new line · Esc to close",
      )
    : t(
        "Enter to add · Ctrl+Enter to send · Shift+Enter for a new line · Esc to close",
      );
}
