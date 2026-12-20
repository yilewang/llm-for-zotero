import type { StoredMessageText } from "../../shared/types";

export type { StoredMessageText };
export type StoredMessageOrderDirection = "asc" | "desc";

export function storedMessageRoleOrderSql(roleColumn = "role"): string {
  return `CASE ${roleColumn} WHEN 'user' THEN 0 WHEN 'assistant' THEN 1 ELSE 2 END`;
}

export function storedMessageDisplayOrderSql(
  options: {
    direction?: StoredMessageOrderDirection;
    tableAlias?: string;
  } = {},
): string {
  const direction = options.direction === "desc" ? "DESC" : "ASC";
  const column = (name: string) =>
    options.tableAlias ? `${options.tableAlias}.${name}` : name;
  // The fixed order key (messageSyncFields.ts), not the visible timestamp: a
  // retry re-stamps its answer, which must not move it past a later turn.
  // Equal keys (two computers' messages made in the same millisecond) fall
  // to the permanent ID, so every computer shows one order; the row number
  // is last only for rows that have no ID yet.
  return [
    `${column("order_at")} ${direction}`,
    `${storedMessageRoleOrderSql(column("role"))} ${direction}`,
    `${column("sync_id")} ${direction}`,
    `${column("id")} ${direction}`,
  ].join(", ");
}

/**
 * How many of a conversation's newest messages a bounded read returns: the
 * first screenful of an opened chat, and the most a model is ever sent.
 * Nothing is deleted to keep a conversation this short; older messages stay
 * stored and are read a page of this size at a time.
 */
export const RECENT_MESSAGE_WINDOW = 200;

/**
 * A stored message's place in its conversation's display order
 * (storedMessageDisplayOrderSql). A page read hands the oldest message it
 * returned back as the cursor of the next, older page. Every part of the
 * order is needed: messages from two computers can share an order key, and
 * a user row and its assistant row can too.
 */
export type StoredMessageCursor = {
  orderAt: number;
  role: "user" | "assistant" | (string & {});
  syncId: string;
  id: number;
};

/** The cursor of a loaded message; null when the row has no identity. */
export function storedMessageCursorOf(message: {
  orderAt?: number;
  syncId?: string;
  role: "user" | "assistant" | (string & {});
  id?: number;
}): StoredMessageCursor | null {
  const id = Number(message.id);
  const orderAt = Number(message.orderAt);
  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    !Number.isFinite(orderAt) ||
    typeof message.syncId !== "string" ||
    !message.syncId
  ) {
    return null;
  }
  return { orderAt, role: message.role, syncId: message.syncId, id };
}

/** Bound parameters of the "before this message" condition, in order. */
export function storedMessageCursorParams(
  cursor: StoredMessageCursor,
): [number, number, string, number] {
  const roleOrder =
    cursor.role === "user" ? 0 : cursor.role === "assistant" ? 1 : 2;
  return [cursor.orderAt, roleOrder, cursor.syncId, cursor.id];
}

/**
 * Which `limit` messages of a conversation a bounded read returns: its
 * newest ones by default, the ones just before a message (an older page), or
 * its first ones.
 */
export type StoredMessagePage =
  | { before: StoredMessageCursor; fromStart?: undefined }
  | { fromStart: true; before?: undefined };

/** The names a select list gives its columns ("expr AS name" or "name"). */
function selectedColumnNames(selectColumnsSql: string): string[] {
  return selectColumnsSql.split(",").map((part) => {
    const text = part.trim();
    const name = /\s+AS\s+(\w+)$/i.exec(text)?.[1] ?? text;
    if (!/^\w+$/.test(name)) {
      throw new Error(`Unsupported message column: ${text}`);
    }
    return name;
  });
}

/**
 * Characters of message JSON per result row of
 * buildLatestStoredMessagesQuery: each row is parsed in one go, so its
 * size, not its number of messages, bounds that step (a million
 * characters parse in a few milliseconds; 500 long answers took 30).
 */
const CHARS_PER_RESULT_ROW = 1024 * 1024;

/**
 * The newest `LIMIT ?` messages of a conversation, oldest first. With
 * `before`, only messages that come earlier in display order than the cursor
 * bound after the selector's parameters (storedMessageCursorParams): this is
 * how an older page is read. With `fromStart`, the first messages instead.
 *
 * Each result row is a JSON array of about CHARS_PER_RESULT_ROW characters
 * (`rowsJson`; read them with storedMessageRows). A few values per page, not
 * one per column of every message: Zotero hands each value over as its own
 * object, and freeing those for thousands of messages held the main thread
 * for about 50 ms at a time. One statement, so the rows are one consistent
 * reading of the chat.
 */
export function buildLatestStoredMessagesQuery(params: {
  tableName: string;
  selectColumnsSql: string;
  whereSql: string;
  before?: boolean;
  fromStart?: boolean;
}): string {
  const fields = selectedColumnNames(params.selectColumnsSql)
    .map((name) => `'${name}', ${name}`)
    .join(", ");
  const beforeSql = params.before
    ? ` AND (order_at, ${storedMessageRoleOrderSql()}, sync_id, id) < (?, ?, ?, ?)`
    : "";
  // Pick the page by primary key first. A legacy-ID fallback can make
  // SQLite sort the entire conversation. Keep large answers, attachments
  // and highlight JSON out of that sort. The window orders the page again.
  // The inner rows carry the order columns under their own names, for the
  // ORDER BY that numbers them (the select list may rename them).
  // A message's part: the characters of the messages before it, in
  // CHARS_PER_RESULT_ROW steps (a longer message has a part of its own).
  return `SELECT json_group_array(json(message)) AS rowsJson
    FROM (
      SELECT message,
             (SUM(LENGTH(message)) OVER (ORDER BY place) - LENGTH(message))
               / ${CHARS_PER_RESULT_ROW} AS part
      FROM (
        SELECT json_object('_n', place, ${fields}) AS message, place
        FROM (
          SELECT *, row_number() OVER (
            ORDER BY ${storedMessageDisplayOrderSql({ direction: "asc" })}
          ) AS place
          FROM (
            SELECT ${params.selectColumnsSql}, order_at, sync_id
            FROM ${params.tableName}
            WHERE id IN (
              SELECT id FROM ${params.tableName}
              WHERE ${params.whereSql}${beforeSql}
              ORDER BY ${storedMessageDisplayOrderSql({
                direction: params.fromStart ? "asc" : "desc",
              })}
              LIMIT ?
            )
          )
        )
      )
    )
    GROUP BY part
    ORDER BY part`;
}

/**
 * The messages of buildLatestStoredMessagesQuery's result, oldest first,
 * each by column name. Each part is read when the loop reaches it.
 */
export function* storedMessageRows(
  rows: ReadonlyArray<{ rowsJson?: unknown }> | undefined,
): Generator<Record<string, unknown>> {
  for (const row of rows || []) {
    const part = JSON.parse(String(row.rowsJson)) as Array<
      Record<string, unknown>
    >;
    // The order inside a group is not SQL's to promise: the number is.
    part.sort((a, b) => Number(a._n) - Number(b._n));
    yield* part;
  }
}

/**
 * Every stored message of a conversation as text, oldest first, before
 * `beforeTimestamp` when given: no screenshot, attachment or context data.
 * `compactMarkerColumn` names the store's compaction-marker column, if any.
 */
export function buildStoredMessageTextsQuery(params: {
  tableName: string;
  whereSql: string;
  compactMarkerColumn?: string;
  before: boolean;
}): string {
  // Every row has the column: a Zotero DB row throws on an unknown one.
  return `SELECT role, text, timestamp, ${
    params.compactMarkerColumn || "0"
  } AS compactMarker
    FROM ${params.tableName}
    WHERE ${params.whereSql}${params.before ? " AND timestamp < ?" : ""}
    ORDER BY ${storedMessageDisplayOrderSql({ direction: "asc" })}`;
}

/**
 * The attachment and generated-image lists of every message of a
 * conversation that has either. A narrow read for the bookkeeping of stored
 * files, which must see the whole conversation and needs nothing else from
 * it.
 */
export function buildStoredMessageFilesQuery(params: {
  tableName: string;
  whereSql: string;
}): string {
  const named = (column: string) =>
    `(${column} IS NOT NULL AND ${column} <> '' AND ${column} <> '[]')`;
  return `SELECT attachments_json AS attachmentsJson,
           generated_images_json AS generatedImagesJson
    FROM ${params.tableName}
    WHERE ${params.whereSql}
      AND (${named("attachments_json")} OR ${named("generated_images_json")})`;
}

/** A row of buildStoredMessageFilesQuery. */
export type StoredMessageFilesJson = {
  attachmentsJson?: string;
  generatedImagesJson?: string;
};

/** Rows of buildStoredMessageFilesQuery as StoredMessageFilesJson. */
export function readStoredMessageFilesJson(
  rows: ReadonlyArray<Record<string, unknown>> | undefined,
): StoredMessageFilesJson[] {
  return (rows || []).map((row) => ({
    ...(typeof row.attachmentsJson === "string"
      ? { attachmentsJson: row.attachmentsJson }
      : {}),
    ...(typeof row.generatedImagesJson === "string"
      ? { generatedImagesJson: row.generatedImagesJson }
      : {}),
  }));
}

/** Rows of buildStoredMessageTextsQuery as StoredMessageText. */
export function readStoredMessageTexts(
  rows: ReadonlyArray<Record<string, unknown>> | undefined,
): StoredMessageText[] {
  return (rows || []).map((row) => ({
    role: String(row.role || ""),
    text: typeof row.text === "string" ? row.text : String(row.text ?? ""),
    timestamp: Number(row.timestamp) || 0,
    ...(Number(row.compactMarker) === 1 ? { compactMarker: true } : {}),
  }));
}

/** Which stored user row an "update latest user message" write targets. */
export type UpdateLatestUserMessageOptions = {
  /**
   * When set, the write targets the user row stored at this timestamp, even
   * when a later user row exists, and writes nothing when no user row has
   * it. Without it the write targets the conversation's latest user row.
   */
  expectedTimestamp?: number;
};

/**
 * The extra WHERE condition, appended after `role = 'user'`, that limits an
 * "update latest user message" write to the expected row. It is empty when
 * the write targets the latest user row. When `expectedTimestamp` is supplied
 * but non-finite (e.g. `NaN`/`Infinity`), fail closed so callers never
 * silently overwrite an unrelated latest row.
 */
export function latestUserRowFilter(options: UpdateLatestUserMessageOptions): {
  exact: boolean;
  sql: string;
  params: unknown[];
} {
  if (options.expectedTimestamp === undefined) {
    return { exact: false, sql: "", params: [] };
  }
  const expected = Number(options.expectedTimestamp);
  if (!Number.isFinite(expected)) {
    return { exact: true, sql: " AND 1 = 0", params: [] };
  }
  return {
    exact: true,
    sql: " AND timestamp = ?",
    params: [Math.floor(expected)],
  };
}

/**
 * Selects one row of `role` (the user row by default) that matches a
 * conversation selector and a filter.
 */
export function buildUserRowExistsQuery(params: {
  tableName: string;
  whereSql: string;
  filterSql: string;
  role?: "user" | "assistant";
}): string {
  return `SELECT id FROM ${params.tableName}
    WHERE ${params.whereSql} AND role = '${params.role === "assistant" ? "assistant" : "user"}'${params.filterSql}
    LIMIT 1`;
}

/**
 * Which stored assistant row an "update latest assistant message" write
 * targets: the row at `expectedTimestamp` when set, the latest otherwise.
 * The filter is `latestUserRowFilter`, which does not depend on the role.
 */
export type UpdateLatestAssistantMessageOptions =
  UpdateLatestUserMessageOptions;
