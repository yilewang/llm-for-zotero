import type { NoteContextRef } from "../../../shared/types";
import {
  resolveNoteEditingParentItem,
  resolveNoteEditingScope,
} from "../../../services/notes/scope";
import { trimmedString } from "../../../core/values";

/** The note a selection handed to a chat comes from ("Editing" chip). */
export function buildNoteEditingSelectedTextContext(
  item: Zotero.Item | null | undefined,
): NoteContextRef | null {
  const scope = resolveNoteEditingScope(item);
  if (!scope) return null;
  const parentItem = resolveNoteEditingParentItem(item);
  return {
    libraryID: scope.libraryID,
    noteItemKey: trimmedString((item as any)?.key) || `${scope.noteId}`,
    noteItemId: scope.noteId,
    parentItemId: scope.parentItemId,
    parentItemKey: trimmedString((parentItem as any)?.key) || undefined,
    noteKind: scope.noteKind,
    title: scope.title || `Note ${scope.noteId}`,
  };
}
