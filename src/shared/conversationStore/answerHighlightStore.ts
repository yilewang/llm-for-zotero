import { pendingDeletionStore } from "../../core/conversations/pendingDeletionStore";
import {
  areConversationWritesFrozen,
  withConversationWriteLock,
} from "../conversationWriteFence";
import { getZoteroDb } from "../../core/zoteroDb";
import type { ConversationSystem } from "../types";
import { getConversationStoreTables } from "./storeTables";
import {
  resolveMessageConversationSelector,
  type MessageConversationSelector,
} from "./messageConversationSelector";
import {
  isActiveHighlight,
  mergeAnswerHighlights,
  readAnswerHighlights,
  type AnswerHighlight,
  type AnswerPassage,
  type HighlightColor,
} from "./answerHighlights";

export type AnswerHighlightEdit = {
  conversationKey: number;
  system: ConversationSystem;
  libraryID: number;
  message: { syncId?: string; id?: number; timestamp: number; text: string };
  change:
    | { passage: AnswerPassage; color: HighlightColor }
    | { id: string; color?: HighlightColor };
};

export type HighlightUpdate = { syncId: string; highlights: AnswerHighlight[] };

/** Patch only these rows. An annotation does not invalidate a provider
 * session, change the answer's edit stamp or replace local attachment IDs. */
export async function updateHighlightsInTransaction(
  table: string,
  selector: MessageConversationSelector,
  updates?: readonly HighlightUpdate[],
): Promise<void> {
  if (!updates?.length) return;
  const db = getZoteroDb();
  if (!db) throw new Error("No chat database");
  for (const { syncId, highlights } of updates) {
    await db.queryAsync(
      `UPDATE ${table} SET answer_highlights_json = ?
       WHERE ${selector.whereSql} AND role = 'assistant' AND sync_id = ?`,
      [JSON.stringify(highlights), ...selector.params, syncId],
    );
  }
}

/** Called under the chat's write lock. A selection can outlive the answer
 * it came from. Check the saved text too, so a retry is never annotated. */
export async function changeAnswerHighlight(
  edit: AnswerHighlightEdit,
): Promise<HighlightUpdate> {
  const key = edit.conversationKey;
  if (!Number.isSafeInteger(key) || key <= 0)
    throw new Error("No conversation to annotate");
  return withConversationWriteLock(key, async () => {
    if (
      areConversationWritesFrozen(key) ||
      pendingDeletionStore.isConversationPendingDeletion(key)
    ) {
      throw new Error("Conversation is being deleted or changed");
    }
    return editAnswerHighlight(edit);
  });
}

async function editAnswerHighlight(
  edit: AnswerHighlightEdit,
): Promise<HighlightUpdate> {
  const { conversationKey, system, libraryID, message, change } = edit;
  const table = getConversationStoreTables(system)?.messageTable;
  const db = getZoteroDb();
  if (!db || !table) throw new Error("No chat database");
  return db.executeTransaction(async () => {
    const selector = await resolveMessageConversationSelector(conversationKey);
    const owner = selector.registered;
    if (
      !owner?.conversationID ||
      owner.system !== system ||
      owner.libraryID !== libraryID
    ) {
      throw new Error("Conversation changed");
    }
    // A just-completed answer may not have its permanent ID in memory yet.
    // Accept a timestamp match only when it names exactly one saved row.
    const identity = message.syncId
      ? "sync_id = ?"
      : message.id
        ? "id = ?"
        : "timestamp = ?";
    const rows = (await db.queryAsync(
      `SELECT sync_id AS syncId, text, timestamp, answer_highlights_json AS marks
       FROM ${table} WHERE conversation_id = ? AND role = 'assistant' AND ${identity} LIMIT 2`,
      [owner.conversationID, message.syncId || message.id || message.timestamp],
    )) as Array<{
      syncId: string;
      text: string;
      timestamp: number;
      marks?: string;
    }>;
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row.syncId ||
      row.text !== message.text ||
      Number(row.timestamp) !== message.timestamp
    ) {
      throw new Error("Answer changed");
    }
    const current = readAnswerHighlights(row.marks);
    if (row.marks && !current)
      throw new Error("Unrecognised answer highlights");
    let next: AnswerHighlight;
    if ("passage" in change) {
      next = {
        ...change.passage,
        id: crypto.randomUUID(),
        rev: 1,
        color: change.color,
      };
    } else {
      const old = current?.find((mark) => mark.id === change.id);
      if (!old || !isActiveHighlight(old))
        throw new Error("Highlight no longer exists");
      const rev = old.rev + 1;
      next = change.color
        ? { ...old, rev, color: change.color }
        : { id: old.id, rev, removed: true };
    }
    const update = {
      syncId: row.syncId,
      highlights: mergeAnswerHighlights(current || [], [next]),
    };
    await updateHighlightsInTransaction(table, selector, [update]);
    return update;
  });
}
