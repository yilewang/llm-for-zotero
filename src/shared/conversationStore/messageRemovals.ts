/**
 * What the chat stores remember about messages that left a chat, so that a
 * message the user deleted can be told apart from one that is only missing.
 * Both chat stores own this table and write it in the same transaction as
 * the rows they remove; sync only reads it, and writes the deletions it
 * applies from another computer.
 *
 * Every removal of message rows has a reason:
 * - the user deleted them (delete turn, edit of an earlier question, clear):
 *   one "deleted" entry per message, with the edit stamp the deletion saw
 *   and the turn it belonged to (the question's permanent ID). A later edit
 *   of that message, made without seeing the deletion, has a larger stamp
 *   and outlives it.
 * - the store's own length limit trimmed them: one "carried" entry per
 *   message, holding the message as stored, so it still belongs to the chat
 *   (sync sends it on) although this computer no longer shows it.
 * - a write was rolled back, or sync wrote another computer's version:
 *   nothing is recorded.
 * A whole chat deleted by the user is recorded by sync itself (a deletion
 * record); its entries here go with its rows.
 *
 * Entries are keyed by store, chat key and permanent message ID. Of two
 * deletions of one message the one that saw the larger stamp stays.
 *
 * A message can be both: deleted on some computer, and kept anyway because
 * it (or its turn) was edited after that deletion, then trimmed here. Its
 * entry is then "deleted" and also holds the message (`stored_json`), so
 * this computer sends both facts on, as every other computer does. The
 * user's own deletion of a message drops that copy; a deletion sync
 * applies keeps it (sync removes the messages it deletes itself, first).
 */
import type { MessageConversationSelector } from "./messageConversationSelector";
import { ensureChatRowRevisionTriggers } from "./chatRevisions";
import { yieldWhenBusy } from "../../utils/mainThreadTurns";

declare const Zotero: any;

export const MESSAGE_REMOVALS_TABLE = "llm_for_zotero_message_removals";

export type MessageDeletion = {
  syncId: string;
  /** The edit stamp of the message when it was deleted. */
  editStamp: number;
  /** The permanent ID of the question of the deleted message's turn. */
  turnId: string;
};

export type CarriedMessage<T> = {
  syncId: string;
  editStamp: number;
  orderAt: number;
  message: T;
};

let tableReady: Promise<void> | null = null;

/** Creates the table; run by each store's startup schema pass. */
export async function ensureMessageRemovalsTable(): Promise<void> {
  if (!tableReady) {
    const task = (async () => {
      await Zotero.DB.queryAsync(
        `CREATE TABLE IF NOT EXISTS ${MESSAGE_REMOVALS_TABLE} (
          store TEXT NOT NULL,
          conversation_key INTEGER NOT NULL,
          sync_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          edit_stamp INTEGER NOT NULL,
          turn_id TEXT,
          order_at INTEGER,
          stored_json TEXT,
          removed_at INTEGER NOT NULL,
          PRIMARY KEY (store, conversation_key, sync_id)
        )`,
      );
      await ensureChatRowRevisionTriggers(MESSAGE_REMOVALS_TABLE);
    })();
    tableReady = task;
    task.catch(() => {
      if (tableReady === task) tableReady = null;
    });
  }
  await tableReady;
}

/**
 * Records deletions, inside the caller's transaction. `byUser`: the user
 * deleted these messages here, so a copy kept for a trimmed message goes.
 */
export async function recordMessageDeletionsInTransaction(
  store: string,
  conversationKey: number,
  deletions: ReadonlyArray<MessageDeletion>,
  at: number,
  byUser = false,
): Promise<void> {
  const copy = byUser
    ? "order_at = NULL, stored_json = NULL"
    : "order_at = order_at, stored_json = stored_json";
  for (const deletion of deletions) {
    if (!deletion.syncId) continue;
    await Zotero.DB.queryAsync(
      `INSERT INTO ${MESSAGE_REMOVALS_TABLE}
         (store, conversation_key, sync_id, kind, edit_stamp, turn_id,
          order_at, stored_json, removed_at)
       VALUES (?, ?, ?, 'deleted', ?, ?, NULL, NULL, ?)
       ON CONFLICT (store, conversation_key, sync_id) DO UPDATE SET
         edit_stamp = CASE kind
           WHEN 'deleted' THEN MAX(edit_stamp, excluded.edit_stamp)
           ELSE excluded.edit_stamp
         END,
         turn_id = excluded.turn_id,
         kind = 'deleted',
         ${copy},
         removed_at = excluded.removed_at`,
      [
        store,
        conversationKey,
        deletion.syncId,
        Math.floor(deletion.editStamp) || 0,
        deletion.turnId || deletion.syncId,
        at,
      ],
    );
  }
}

/**
 * Records the user's deletion of the rows a condition selects, read inside
 * the caller's transaction just before it deletes them. Each row's turn is
 * the latest question at or before it in the chat's order, found among all
 * rows of the chat (a deleted answer's question may stay).
 */
export async function recordUserDeletionOfRowsInTransaction(params: {
  store: string;
  conversationKey: number;
  messagesTable: string;
  selector: MessageConversationSelector;
  /** Extra condition on the rows to delete, or "" for all of them. */
  rowsSql: string;
  rowsParams: unknown[];
}): Promise<void> {
  const { messagesTable, selector } = params;
  const deleted = (await Zotero.DB.queryAsync(
    `SELECT sync_id AS syncId, edit_stamp AS editStamp, order_at AS orderAt,
            role
     FROM ${messagesTable}
     WHERE ${selector.whereSql}${params.rowsSql ? ` AND (${params.rowsSql})` : ""}
       AND sync_id IS NOT NULL`,
    [...selector.params, ...params.rowsParams],
  )) as Array<{
    syncId: string;
    editStamp: unknown;
    orderAt: unknown;
    role: unknown;
  }> | null;
  // The whole chat (a clear): the messages the length limit set aside go
  // too, or the other computers would keep exactly those.
  const carried = params.rowsSql
    ? []
    : await carriedMessageRows(params.store, params.conversationKey);
  const all = [...(deleted || []), ...carried];
  if (!all.length) return;
  // The question of each answer: the latest question ordered before it.
  const questions = [
    ...(((await Zotero.DB.queryAsync(
      `SELECT sync_id AS syncId, order_at AS orderAt
       FROM ${messagesTable}
       WHERE ${selector.whereSql} AND role = 'user' AND sync_id IS NOT NULL`,
      selector.params,
    )) || []) as Array<{ syncId: string; orderAt: unknown }>),
    ...carried.filter((row) => row.role === "user"),
  ].sort(
    (a, b) =>
      (Number(a.orderAt) || 0) - (Number(b.orderAt) || 0) ||
      (a.syncId < b.syncId ? -1 : a.syncId > b.syncId ? 1 : 0),
  );
  const turnOf = (row: { syncId: string; orderAt: unknown; role: unknown }) => {
    if (row.role === "user") return row.syncId;
    const order = Number(row.orderAt) || 0;
    let turn = "";
    for (const question of questions) {
      if ((Number(question.orderAt) || 0) > order) break;
      turn = question.syncId;
    }
    return turn || row.syncId;
  };
  await recordMessageDeletionsInTransaction(
    params.store,
    params.conversationKey,
    all.map((row) => ({
      syncId: row.syncId,
      editStamp: Number(row.editStamp) || 0,
      turnId: turnOf(row),
    })),
    Date.now(),
    true,
  );
}

/** The messages a chat keeps aside (trimmed), as the rows a deletion reads. */
async function carriedMessageRows(
  store: string,
  conversationKey: number,
): Promise<
  Array<{ syncId: string; editStamp: unknown; orderAt: unknown; role: unknown }>
> {
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT sync_id AS syncId, kind, edit_stamp AS editStamp,
            order_at AS orderAt, stored_json AS storedJson
     FROM ${MESSAGE_REMOVALS_TABLE}
     WHERE store = ? AND conversation_key = ? AND stored_json IS NOT NULL`,
    [store, conversationKey],
  )) || []) as Array<Record<string, unknown>>;
  // Each copy is a whole message: a long chat keeps thousands of them.
  const carried: Array<{
    syncId: string;
    editStamp: unknown;
    orderAt: unknown;
    role: unknown;
  }> = [];
  for (const row of rows) {
    await yieldWhenBusy();
    let copy: { role?: unknown; editStamp?: unknown } = {};
    try {
      copy = JSON.parse(String(row.storedJson || "{}"));
    } catch {
      // An unreadable copy still has its ID and stamp.
    }
    carried.push({
      syncId: String(row.syncId),
      editStamp: row.kind === "carried" ? row.editStamp : copy.editStamp,
      role: copy.role,
      orderAt: row.orderAt,
    });
  }
  return carried;
}

/**
 * Keeps messages the store trims, inside the caller's transaction. A
 * trimmed message that has a deletion recorded (its row was still here, so
 * the merge kept it) keeps the deletion too, and holds the copy beside it.
 */
export async function carryMessagesInTransaction<T>(
  store: string,
  conversationKey: number,
  messages: ReadonlyArray<CarriedMessage<T>>,
  at: number,
): Promise<void> {
  for (const carried of messages) {
    if (!carried.syncId) continue;
    await Zotero.DB.queryAsync(
      `INSERT INTO ${MESSAGE_REMOVALS_TABLE}
         (store, conversation_key, sync_id, kind, edit_stamp, turn_id,
          order_at, stored_json, removed_at)
       VALUES (?, ?, ?, 'carried', ?, NULL, ?, ?, ?)
       ON CONFLICT (store, conversation_key, sync_id) DO UPDATE SET
         edit_stamp = CASE kind
           WHEN 'carried' THEN excluded.edit_stamp
           ELSE edit_stamp
         END,
         order_at = excluded.order_at,
         stored_json = excluded.stored_json,
         removed_at = excluded.removed_at`,
      [
        store,
        conversationKey,
        carried.syncId,
        Math.floor(carried.editStamp) || 0,
        Math.floor(carried.orderAt) || 0,
        JSON.stringify(carried.message),
        at,
      ],
    );
  }
}

/**
 * Forgets carried messages that sync wrote back as rows or removed, inside
 * the caller's transaction.
 */
export async function forgetCarriedMessagesInTransaction(
  store: string,
  conversationKey: number,
  syncIds: ReadonlyArray<string>,
): Promise<void> {
  const ids = [...new Set(syncIds)].filter(Boolean);
  for (let start = 0; start < ids.length; start += 400) {
    const chunk = ids.slice(start, start + 400);
    const inChunk = `sync_id IN (${chunk.map(() => "?").join(", ")})`;
    await Zotero.DB.queryAsync(
      `DELETE FROM ${MESSAGE_REMOVALS_TABLE}
       WHERE store = ? AND conversation_key = ? AND kind = 'carried'
         AND ${inChunk}`,
      [store, conversationKey, ...chunk],
    );
    await Zotero.DB.queryAsync(
      `UPDATE ${MESSAGE_REMOVALS_TABLE}
       SET order_at = NULL, stored_json = NULL
       WHERE store = ? AND conversation_key = ? AND kind = 'deleted'
         AND stored_json IS NOT NULL AND ${inChunk}`,
      [store, conversationKey, ...chunk],
    );
  }
}

/** Removes every entry of a chat, inside its deletion transaction. */
export async function deleteMessageRemovalsInTransaction(
  store: string,
  conversationKey: number,
): Promise<void> {
  await Zotero.DB.queryAsync(
    `DELETE FROM ${MESSAGE_REMOVALS_TABLE}
     WHERE store = ? AND conversation_key = ?`,
    [store, conversationKey],
  );
}

/**
 * Every message copy the table keeps, in every store and chat: the
 * messages the length limit trimmed, and deleted messages kept anyway.
 * They still belong to their chats, so the files they name stay.
 */
export async function loadAllKeptMessageCopies<T>(): Promise<T[]> {
  await ensureMessageRemovalsTable();
  const rows = (await Zotero.DB.queryAsync(
    `SELECT stored_json AS storedJson
     FROM ${MESSAGE_REMOVALS_TABLE}
     WHERE stored_json IS NOT NULL`,
  )) as Array<Record<string, unknown>> | null;
  const messages: T[] = [];
  for (const row of rows || []) {
    await yieldWhenBusy();
    if (typeof row.storedJson !== "string") continue;
    try {
      messages.push(JSON.parse(row.storedJson) as T);
    } catch {
      // A damaged entry names no files.
    }
  }
  return messages;
}

/** A chat's deletions and carried messages. */
export async function loadMessageRemovals<T>(
  store: string,
  conversationKey: number,
): Promise<{ deletions: MessageDeletion[]; carried: CarriedMessage<T>[] }> {
  await ensureMessageRemovalsTable();
  const rows = (await Zotero.DB.queryAsync(
    `SELECT sync_id AS syncId, kind, edit_stamp AS editStamp,
            turn_id AS turnId, order_at AS orderAt, stored_json AS storedJson
     FROM ${MESSAGE_REMOVALS_TABLE}
     WHERE store = ? AND conversation_key = ?
     ORDER BY sync_id`,
    [store, conversationKey],
  )) as Array<Record<string, unknown>> | null;
  const deletions: MessageDeletion[] = [];
  const carried: CarriedMessage<T>[] = [];
  // A long chat's trimmed messages are thousands of copies to parse.
  for (const row of rows || []) {
    await yieldWhenBusy();
    const syncId = String(row.syncId || "");
    if (!syncId) continue;
    const editStamp = Number(row.editStamp) || 0;
    if (row.kind === "deleted") {
      deletions.push({
        syncId,
        editStamp,
        turnId: typeof row.turnId === "string" ? row.turnId : syncId,
      });
    }
    if (typeof row.storedJson === "string") {
      try {
        const message = JSON.parse(row.storedJson) as T & {
          editStamp?: unknown;
        };
        carried.push({
          syncId,
          // A deletion's column holds the stamp the deletion saw; the
          // copy's own stamp is in the copy.
          editStamp:
            row.kind === "carried" ? editStamp : Number(message.editStamp) || 0,
          orderAt: Number(row.orderAt) || 0,
          message,
        });
      } catch {
        // A damaged entry is skipped: the message is then only missing.
      }
    }
  }
  return { deletions, carried };
}
