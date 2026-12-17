declare const Zotero: any;

import type { ActiveNoteSession } from "../../shared/types";
import { positiveIntOrNull, trimmedString } from "../../core/values";

export type NoteEditingScope = ActiveNoteSession;

function resolveActiveTabTitleForNote(
  item: Zotero.Item | null | undefined,
): string {
  const noteId = positiveIntOrNull(item?.id);
  if (!noteId) return "";
  const tabsCandidates = [
    (Zotero as unknown as { Tabs?: unknown }).Tabs,
    (Zotero.getMainWindow?.() as { Zotero?: { Tabs?: unknown } } | undefined)
      ?.Zotero?.Tabs,
    (Zotero.getActiveZoteroPane?.() as { document?: Document } | undefined)
      ?.document?.defaultView &&
      (
        (Zotero.getActiveZoteroPane?.() as { document?: Document } | undefined)
          ?.document?.defaultView as { Zotero?: { Tabs?: unknown } }
      ).Zotero?.Tabs,
  ];
  for (const candidate of tabsCandidates) {
    const tabs = candidate as
      | {
          selectedID?: string | number;
          _tabs?: Array<Record<string, unknown>>;
        }
      | undefined;
    const selectedId =
      tabs?.selectedID === undefined || tabs?.selectedID === null
        ? ""
        : `${tabs.selectedID}`;
    const activeTab = Array.isArray(tabs?._tabs)
      ? tabs!._tabs!.find((tab) => `${tab?.id || ""}` === selectedId)
      : null;
    if (!activeTab) continue;
    const data = (activeTab.data || {}) as Record<string, unknown>;
    const candidateItemId = positiveIntOrNull(
      data.itemID || data.itemId || data.id,
    );
    if (candidateItemId && candidateItemId !== noteId) continue;
    const titleCandidates = [
      activeTab.title,
      activeTab.label,
      activeTab.name,
      data.title,
      data.label,
      data.name,
      data.noteTitle,
      data.itemTitle,
    ];
    for (const raw of titleCandidates) {
      const title = trimmedString(raw);
      if (title) return title;
    }
  }
  return "";
}

export function resolveNoteEditingParentItem(
  item: Zotero.Item | null | undefined,
): Zotero.Item | null {
  if (!(item as any)?.isNote?.()) return null;
  const parentID = positiveIntOrNull(item?.parentID);
  if (!parentID) return null;
  const parentItem = Zotero.Items.get(parentID) || null;
  return parentItem?.isRegularItem?.() ? parentItem : null;
}

/** The paper whose chats an item shows: a child note shows its paper's. */
export function resolveChatFamilyItemID(itemID: unknown): number {
  const id = positiveIntOrNull(itemID);
  if (!id) return 0;
  const item = Zotero.Items.get(id) || null;
  return positiveIntOrNull(resolveNoteEditingParentItem(item)?.id) || id;
}

export function resolveNoteEditingTitle(
  item: Zotero.Item | null | undefined,
): string {
  if (!(item as any)?.isNote?.()) return "";
  const activeTabTitle = resolveActiveTabTitleForNote(item);
  if (activeTabTitle) return activeTabTitle;
  try {
    const raw = trimmedString((item as any).getDisplayTitle?.());
    if (raw) return raw;
  } catch (_err) {
    void _err;
  }
  try {
    const raw = trimmedString((item as any).getField?.("title"));
    if (raw) return raw;
  } catch (_err) {
    void _err;
  }
  try {
    const raw = trimmedString((item as any).getNoteTitle?.());
    if (raw) return raw;
  } catch (_err) {
    void _err;
  }
  return "";
}

export function resolveNoteEditingScope(
  item: Zotero.Item | null | undefined,
): NoteEditingScope | null {
  if (!(item as any)?.isNote?.()) return null;
  const noteId = positiveIntOrNull(item?.id);
  const libraryID = positiveIntOrNull(item?.libraryID);
  if (!noteId || !libraryID) return null;
  const parentItem = resolveNoteEditingParentItem(item);
  const title = resolveNoteEditingTitle(item);
  return {
    noteKind: parentItem ? "item" : "standalone",
    noteId,
    libraryID,
    title,
    parentItemId: parentItem?.id,
  };
}
