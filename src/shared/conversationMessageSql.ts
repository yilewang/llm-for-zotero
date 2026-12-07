import type { StoredMessageText } from "./types";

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
 * The latest `?` messages of a conversation, oldest first: each result row
 * is a JSON array of up to MESSAGES_PER_RESULT_ROW messages (`rowsJson`;
 * read them with storedMessageRows).
 *
 * A few values per chat, not one per column of every message: Zotero hands
 * each value over as its own object, and freeing those for a chat of
 * thousands of messages held the main thread for about 50 ms at a time.
 * One statement, so the rows are one consistent reading of the chat.
 */
export function buildLatestStoredMessagesQuery(params: {
  tableName: string;
  selectColumnsSql: string;
  whereSql: string;
}): string {
  const fields = selectedColumnNames(params.selectColumnsSql)
    .map((name) => `'${name}', ${name}`)
    .join(", ");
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
            WHERE ${params.whereSql}
            ORDER BY ${storedMessageDisplayOrderSql({ direction: "desc" })}
            LIMIT ?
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
 * the write targets the latest user row.
 */
export function latestUserRowFilter(options: UpdateLatestUserMessageOptions): {
  exact: boolean;
  sql: string;
  params: unknown[];
} {
  const expected = Number(options.expectedTimestamp);
  if (options.expectedTimestamp === undefined || !Number.isFinite(expected)) {
    return { exact: false, sql: "", params: [] };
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
