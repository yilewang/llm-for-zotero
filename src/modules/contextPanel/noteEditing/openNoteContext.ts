/**
 * The note the user has open, attached to the chat beside it.
 *
 * An open note has no chat of its own: a child note shows its paper's chats
 * and a standalone note its library's. Each of those chats carries the open
 * note as a removable whole-note chip (a child note's paper chat also has the
 * paper's own chip), so the model reads it. Library chat carries any open note
 * of its library; a paper chat carries the open notes of its paper. While the note is open
 * the chip's text follows the note as the user writes, and the chip stays in
 * the composer after a send, so every message carries the note. A chip the
 * user removes stays removed for that note in that conversation; opening
 * another note attaches that one instead.
 *
 * Once the note is no longer open, its chip is an ordinary chip: it goes
 * with the next message. Opening the note again attaches it again.
 *
 * The note selection tracker calls this after each selection change and on
 * its interval, with the note open in the window.
 */
import type {
  NoteContextRef,
  SelectedTextContext,
} from "../../../shared/types";
import { readNoteSnapshot } from "../../../services/notes/noteSnapshot";
import { resolveNoteEditingParentItem } from "../../../services/notes/scope";
import { positiveIntOrNull } from "../../../core/values";
import { activeContextPanelStateSync } from "../state";
import {
  appendOpenNoteContextForItem,
  getSelectedTextContextEntries,
  setSelectedTextContextEntries,
} from "../contextResolution";

/**
 * Per conversation: the note open beside it last, whether that note is still
 * open, whether its chip has been in the composer since it was last opened
 * (an empty note gets one once it has text), whether the user removed it,
 * and whether the user removed the paper chip of a child note's paper chat.
 */
const attachedNotes = new Map<
  number,
  {
    noteId: number;
    open: boolean;
    carried: boolean;
    removed: boolean;
    paperRemoved: boolean;
  }
>();

const isOpenNoteEntry = (
  entry: { source?: string; noteContext?: NoteContextRef },
  noteId: number,
) => entry.source === "note" && entry.noteContext?.noteItemId === noteId;

/**
 * True for the chip of the note open beside this conversation, which this
 * module keeps current: a send leaves it in the composer.
 */
export function isOpenNoteContext(
  conversationKey: number,
  context: SelectedTextContext,
): boolean {
  const attached = attachedNotes.get(conversationKey);
  return attached?.open === true && isOpenNoteEntry(context, attached.noteId);
}

/**
 * The note a chat window was opened from. The window is a chat of its own,
 * apart from the note's tab, so the note tracker cannot read the note from
 * the window; the window names it here and carries it as the sidebar does.
 */
const notesBesideChats = new WeakMap<Element, number>();

export function setNoteBesideChat(
  body: Element,
  noteItem: Zotero.Item | null | undefined,
): void {
  const noteId = (noteItem as any)?.isNote?.()
    ? positiveIntOrNull(noteItem!.id)
    : null;
  if (noteId) notesBesideChats.set(body, noteId);
  else notesBesideChats.delete(body);
}

export function getNoteBesideChat(body: Element): Zotero.Item | null {
  const noteId = notesBesideChats.get(body);
  const note = noteId ? Zotero.Items.get(noteId) || null : null;
  return (note as any)?.isNote?.() ? note : null;
}

/**
 * Attaches (or keeps current) the note a chat window was opened from, and
 * refreshes the window's chat when its chips changed.
 */
export function syncNoteBesideChat(body: Element): void {
  const noteItem = getNoteBesideChat(body);
  const root = body.querySelector("#llm-main") as HTMLElement | null;
  const conversationKey = Number(root?.dataset.itemId || 0);
  if (!noteItem || !root || !(conversationKey > 0)) return;
  const changed = syncOpenNoteContext({
    noteItem,
    panels: [{ conversationKey, root }],
  });
  if (changed.length) activeContextPanelStateSync.get(body)?.();
}

/**
 * Whether a mounted chat sits beside the open note: its library's Library
 * chat, or, for a child note, its paper's Paper chat.
 */
export function chatShowsOpenNote(
  root: HTMLElement,
  noteItem: Zotero.Item | null | undefined,
): boolean {
  if (!(noteItem as any)?.isNote?.()) return false;
  const kind = root.dataset.conversationKind;
  if (kind === "global") {
    return Number(root.dataset.libraryId || 0) === Number(noteItem!.libraryID);
  }
  const parent = resolveNoteEditingParentItem(noteItem);
  return (
    kind === "paper" &&
    Boolean(parent) &&
    Number(root.dataset.basePaperItemId || 0) === parent!.id
  );
}

/**
 * The open note this conversation carries: its chip is in the composer and
 * the note is still open. The agent edits this note and reads its HTML; a
 * removed chip takes the note out of the turn.
 */
export function getAttachedOpenNote(
  conversationKey: number,
): Zotero.Item | null {
  const attached = attachedNotes.get(conversationKey);
  if (!attached?.open || attached.removed) return null;
  const noteId = positiveIntOrNull(attached.noteId);
  const note = noteId ? Zotero.Items.get(noteId) || null : null;
  if (!(note as any)?.isNote?.()) return null;
  // An empty note has no chip yet, but it is still the note to write into.
  const empty = !readNoteSnapshot(note)?.text.trim();
  const inComposer = getSelectedTextContextEntries(conversationKey).some(
    (entry) => isOpenNoteEntry(entry, attached.noteId),
  );
  return empty || inComposer ? note : null;
}

/**
 * A child note's paper chat carries the paper too; while the note is open the
 * user may remove that paper chip. Like the note's chip, it stays removed for
 * that note in that conversation. Once the note is closed the chat is an
 * ordinary paper chat again and carries its paper.
 */
export function canRemoveOpenNotePaper(conversationKey: number): boolean {
  const attached = attachedNotes.get(conversationKey);
  if (!attached?.open) return false;
  const note = Zotero.Items.get(attached.noteId) || null;
  return Boolean(resolveNoteEditingParentItem(note));
}

export function removeOpenNotePaper(conversationKey: number): boolean {
  if (!canRemoveOpenNotePaper(conversationKey)) return false;
  attachedNotes.get(conversationKey)!.paperRemoved = true;
  return true;
}

export function isOpenNotePaperRemoved(conversationKey: number): boolean {
  const attached = attachedNotes.get(conversationKey);
  return attached?.open === true && attached.paperRemoved;
}

/**
 * Attaches (or keeps current) the open note in each chat beside it.
 * Returns the conversations whose chips changed.
 */
export function syncOpenNoteContext(params: {
  noteItem: Zotero.Item | null;
  /** The mounted chats: their conversation key and panel root. */
  panels: Array<{ conversationKey: number; root: HTMLElement }>;
}): number[] {
  const { noteItem } = params;
  const snapshot = noteItem ? readNoteSnapshot(noteItem) : null;
  const changed: number[] = [];
  for (const { conversationKey, root } of params.panels) {
    const attached = attachedNotes.get(conversationKey);
    if (!noteItem || !snapshot || !chatShowsOpenNote(root, noteItem)) {
      // No note this chat carries is open any more; a removed paper chip
      // comes back.
      if (attached?.open && attached.paperRemoved)
        changed.push(conversationKey);
      if (attached) attached.open = false;
      continue;
    }
    const noteContext: NoteContextRef = {
      libraryID: snapshot.libraryID,
      noteItemKey: snapshot.noteItemKey || "",
      noteItemId: snapshot.noteId,
      parentItemId: snapshot.parentItemId,
      parentItemKey: snapshot.parentItemKey,
      noteKind: snapshot.noteKind,
      title: snapshot.title || `Note ${snapshot.noteId}`,
    };
    const hasText = Boolean(snapshot.text.trim());
    const attach = () =>
      appendOpenNoteContextForItem(
        conversationKey,
        snapshot.text,
        noteContext,
        snapshot.noteId,
      );
    const entries = getSelectedTextContextEntries(conversationKey);
    if (attached?.noteId !== noteItem.id) {
      // Another note is open now: its chip replaces the one attached before.
      const kept = attached
        ? entries.filter((entry) => !isOpenNoteEntry(entry, attached.noteId))
        : entries;
      if (kept.length !== entries.length)
        setSelectedTextContextEntries(conversationKey, kept);
      const present = kept.some((entry) => isOpenNoteEntry(entry, noteItem.id));
      // An empty note is attached once it has text.
      attachedNotes.set(conversationKey, {
        noteId: noteItem.id,
        open: true,
        carried: present || (hasText && attach()),
        removed: false,
        paperRemoved: false,
      });
      changed.push(conversationKey);
      continue;
    }
    const wasOpen = attached.open;
    attached.open = true;
    if (!wasOpen) {
      attached.carried = false;
      if (attached.paperRemoved) changed.push(conversationKey);
    }
    const index = entries.findIndex((entry) =>
      isOpenNoteEntry(entry, noteItem.id),
    );
    if (index < 0) {
      // A send keeps the chip while the note is open, so only the user took
      // it away: it stays removed. A chip that went with a message while the
      // note was closed comes back now that the note is open again, and an
      // empty note's chip comes once it has text.
      if (attached.carried) attached.removed = true;
      else if (!attached.removed && hasText && attach()) {
        attached.carried = true;
        changed.push(conversationKey);
      }
      continue;
    }
    attached.carried = true;
    // Kept current while the user writes.
    if (entries[index].text === snapshot.text) continue;
    const next = entries.slice();
    next[index] = { ...entries[index], text: snapshot.text };
    setSelectedTextContextEntries(conversationKey, next);
    changed.push(conversationKey);
  }
  return changed;
}
