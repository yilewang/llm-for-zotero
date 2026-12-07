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
  return [
    `${column("timestamp")} ${direction}`,
    `${storedMessageRoleOrderSql(column("role"))} ${direction}`,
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
 * A stored message's place in its conversation's display order. A page read
 * hands the oldest message it returned back as the cursor of the next, older
 * page. All three parts are needed: two rows can share a timestamp, and a
 * user row and its assistant row can too.
 */
export type StoredMessageCursor = {
  timestamp: number;
  role: "user" | "assistant" | (string & {});
  id: number;
};

/** The cursor of a loaded message; null when the row has no identity. */
export function storedMessageCursorOf(message: {
  timestamp: number;
  role: "user" | "assistant" | (string & {});
  id?: number;
}): StoredMessageCursor | null {
  const id = Number(message.id);
  const timestamp = Number(message.timestamp);
  if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(timestamp)) {
    return null;
  }
  return { timestamp, role: message.role, id };
}

/** Bound parameters of the "before this message" condition, in order. */
export function storedMessageCursorParams(
  cursor: StoredMessageCursor,
): [number, number, number] {
  const roleOrder =
    cursor.role === "user" ? 0 : cursor.role === "assistant" ? 1 : 2;
  return [cursor.timestamp, roleOrder, cursor.id];
}

/**
 * Which `limit` messages of a conversation a bounded read returns: its
 * newest ones by default, the ones just before a message (an older page), or
 * its first ones.
 */
export type StoredMessagePage =
  | { before: StoredMessageCursor; fromStart?: undefined }
  | { fromStart: true; before?: undefined };

/**
 * The newest `LIMIT ?` messages of a conversation, oldest first. With
 * `before`, only messages that come earlier in display order than the cursor
 * bound after the selector's parameters (storedMessageCursorParams): this is
 * how an older page is read. With `fromStart`, the first messages instead.
 */
export function buildLatestStoredMessagesQuery(params: {
  tableName: string;
  selectColumnsSql: string;
  whereSql: string;
  before?: boolean;
  fromStart?: boolean;
}): string {
  const beforeSql = params.before
    ? ` AND (timestamp, ${storedMessageRoleOrderSql()}, id) < (?, ?, ?)`
    : "";
  return `SELECT *
    FROM (
      SELECT ${params.selectColumnsSql}
      FROM ${params.tableName}
      WHERE ${params.whereSql}${beforeSql}
      ORDER BY ${storedMessageDisplayOrderSql({
        direction: params.fromStart ? "asc" : "desc",
      })}
      LIMIT ?
    )
    ORDER BY ${storedMessageDisplayOrderSql({ direction: "asc" })}`;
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
 * The attachment lists of every message of a conversation that has one. A
 * narrow read for attachment bookkeeping, which must see the whole
 * conversation and needs nothing else from it.
 */
export function buildStoredMessageAttachmentsQuery(params: {
  tableName: string;
  whereSql: string;
}): string {
  return `SELECT attachments_json AS attachmentsJson
    FROM ${params.tableName}
    WHERE ${params.whereSql}
      AND attachments_json IS NOT NULL
      AND attachments_json <> ''
      AND attachments_json <> '[]'`;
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
