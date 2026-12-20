/**
 * The fields every stored chat message carries so that the same message can
 * be recognised on every computer, whatever happens to it here. Both chat
 * stores (the plugin's own and the runtime store of Claude Code, Codex and
 * Antigravity) own these columns and keep them right on every write; sync
 * only reads them, and writes them when it stores another computer's
 * messages.
 *
 * - `sync_id`: the message's permanent ID, made once when the message is
 *   first stored and never changed. Unique within one chat (a fork of a chat
 *   keeps the IDs of the start it shares with the chat).
 * - `parent_sync_id`: the message that came before it when it was stored.
 *   Two messages with the same parent are two continuations of one chat.
 * - `order_at`: the fixed order key: the message's creation time, raised
 *   past the chat's last message when a slow clock would put it earlier.
 *   Chats are shown, paired into turns and trimmed in this order; the
 *   visible timestamp can move (a retry re-stamps its answer) but never
 *   reorders a chat.
 * - `edit_stamp`: changes whenever the user's content of the message
 *   changes, to max(now, previous + 1). Of two versions of one message, the
 *   one with the larger stamp is the later edit, and an edit made after
 *   seeing another always has the larger stamp.
 * - `answer_highlights_json`: optional annotations with their own
 *   revisions. Applying them leaves the message's edit stamp intact.
 */
import type { MessageConversationSelector } from "./messageConversationSelector";
import { readAnswerHighlights, type AnswerHighlight } from "./answerHighlights";
import { ensureChatRowRevisionTriggers } from "./chatRevisions";

declare const Zotero: any;

export const MESSAGE_SYNC_COLUMNS = [
  ["sync_id", "sync_id TEXT"],
  ["parent_sync_id", "parent_sync_id TEXT"],
  ["order_at", "order_at INTEGER"],
  ["edit_stamp", "edit_stamp INTEGER"],
  ["answer_highlights_json", "answer_highlights_json TEXT"],
] as const;

/** The columns as StoredChatMessage fields, for a message SELECT. */
export const MESSAGE_SYNC_SELECT_SQL = `sync_id AS syncId,
            parent_sync_id AS parentSyncId,
            order_at AS orderAt,
            edit_stamp AS editStamp,
            answer_highlights_json AS answerHighlightsJson`;

export type MessageSyncFields = {
  syncId: string;
  parentSyncId: string;
  orderAt: number;
  editStamp: number;
};

/** The SET clause that marks a user edit of a message row. */
export const EDIT_STAMP_SET_SQL =
  "edit_stamp = MAX(?, COALESCE(edit_stamp, 0) + 1)";

export function newMessageSyncId(): string {
  return crypto.randomUUID();
}

/** The fields read from a message row, or none when the row has no ID. */
export function readMessageSyncFields(
  row: Record<string, unknown>,
): Partial<MessageSyncFields> & { answerHighlights?: AnswerHighlight[] } {
  if (typeof row.syncId !== "string" || !row.syncId) return {};
  return {
    syncId: row.syncId,
    parentSyncId: typeof row.parentSyncId === "string" ? row.parentSyncId : "",
    orderAt: Number(row.orderAt) || 0,
    editStamp: Number(row.editStamp) || 0,
    ...(row.answerHighlightsJson
      ? { answerHighlights: readAnswerHighlights(row.answerHighlightsJson) }
      : {}),
  };
}

/**
 * Adds the columns to a message table and fills them for rows that have
 * none: the ID from the role and time (with the row number when two rows of
 * one chat share both), the order and stamp from the time, and the parent
 * from the row before in the chat's order. The statements run on Zotero's
 * database thread; nothing loops over rows here.
 */
export async function ensureMessageSyncColumns(
  tableName: string,
  columns: Array<{ name?: unknown }> | undefined,
  atomically: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<void> {
  const present = new Set(
    (columns || [])
      .map((column) => (typeof column?.name === "string" ? column.name : ""))
      .filter(Boolean),
  );
  for (const [name, definition] of MESSAGE_SYNC_COLUMNS) {
    if (present.has(name)) continue;
    await Zotero.DB.queryAsync(
      `ALTER TABLE ${tableName}
       ADD COLUMN ${definition}`,
    );
  }
  await Zotero.DB.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${tableName}_sync_id_idx
     ON ${tableName} (conversation_key, sync_id)`,
  );
  await Zotero.DB.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${tableName}_order_idx
     ON ${tableName} (conversation_key, order_at)`,
  );
  // A page of a chat (conversationMessageSql.ts) is read in this order, by
  // the chat's permanent ID: without it each page sorts the whole chat.
  await Zotero.DB.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${tableName}_conversation_id_order_idx
     ON ${tableName} (conversation_id, order_at)`,
  );
  const missing = Number(
    await Zotero.DB.valueQueryAsync(
      `SELECT COUNT(*) FROM ${tableName} WHERE sync_id IS NULL`,
    ),
  );
  if (missing) await atomically(() => backfillMessageSyncColumns(tableName));
  // After the backfill, which needs no counting row by row.
  await ensureChatRowRevisionTriggers(tableName);
}

async function backfillMessageSyncColumns(tableName: string): Promise<void> {
  await Zotero.DB.queryAsync(
    `UPDATE ${tableName}
     SET order_at = COALESCE(order_at, timestamp),
         edit_stamp = COALESCE(edit_stamp, timestamp),
         sync_id = role || ':' || timestamp
     WHERE sync_id IS NULL`,
  );
  // Two rows of one chat with the same role and time: the later row takes
  // its row number too.
  await Zotero.DB.queryAsync(
    `UPDATE ${tableName}
     SET sync_id = sync_id || '#' || id
     WHERE id IN (
       SELECT later.id
       FROM ${tableName} later
       JOIN ${tableName} earlier
         ON earlier.conversation_key = later.conversation_key
        AND earlier.sync_id = later.sync_id
        AND earlier.id < later.id
     )`,
  );
  await Zotero.DB.queryAsync(
    `UPDATE ${tableName}
     SET parent_sync_id = (
       SELECT ordered.previous
       FROM (
         SELECT id,
                LAG(sync_id) OVER (
                  PARTITION BY conversation_key
                  ORDER BY order_at,
                           CASE role WHEN 'user' THEN 0 ELSE 1 END,
                           id
                ) AS previous
         FROM ${tableName}
       ) ordered
       WHERE ordered.id = ${tableName}.id
     )
     WHERE parent_sync_id IS NULL`,
  );
}

/**
 * The fields of a message about to be appended to a chat: its parent is the
 * chat's last message, and its order follows that message. With `given`
 * (sync storing another computer's message) the given fields are kept.
 * Runs inside the append's transaction, so two appends never take the same
 * parent unseen.
 */
export async function messageSyncFieldsForAppend(params: {
  tableName: string;
  selector: MessageConversationSelector;
  timestamp: number;
  given?: Partial<MessageSyncFields>;
}): Promise<MessageSyncFields> {
  const { given } = params;
  if (given?.syncId) {
    const orderAt = Math.floor(Number(given.orderAt)) || params.timestamp;
    return {
      syncId: given.syncId,
      parentSyncId: given.parentSyncId || "",
      orderAt,
      editStamp: Math.floor(Number(given.editStamp)) || orderAt,
    };
  }
  const rows = (await Zotero.DB.queryAsync(
    `SELECT sync_id AS syncId, order_at AS orderAt
     FROM ${params.tableName}
     WHERE ${params.selector.whereSql}
     ORDER BY order_at DESC,
              CASE role WHEN 'user' THEN 0 ELSE 1 END DESC,
              sync_id DESC,
              id DESC
     LIMIT 1`,
    params.selector.params,
  )) as Array<{ syncId?: unknown; orderAt?: unknown }> | undefined;
  const last = rows?.[0];
  const lastOrder = Number(last?.orderAt) || 0;
  const orderAt = Math.max(params.timestamp, lastOrder + 1);
  return {
    syncId: newMessageSyncId(),
    parentSyncId: typeof last?.syncId === "string" ? last.syncId : "",
    orderAt,
    editStamp: orderAt,
  };
}

/** Deletes a chat's rows by permanent ID, inside the caller's transaction. */
export async function deleteMessagesBySyncIdInTransaction(
  tableName: string,
  selector: MessageConversationSelector,
  syncIds: ReadonlyArray<string>,
): Promise<void> {
  const ids = [...new Set(syncIds)].filter(Boolean);
  for (let start = 0; start < ids.length; start += 400) {
    const chunk = ids.slice(start, start + 400);
    await Zotero.DB.queryAsync(
      `DELETE FROM ${tableName}
       WHERE ${selector.whereSql}
         AND sync_id IN (${chunk.map(() => "?").join(", ")})`,
      [...selector.params, ...chunk],
    );
  }
}
