/**
 * When a chat's title was set (`title_at` on the catalog row), so sync can
 * tell which of two titles is the later one (chatSection.ts `ta`).
 *
 * - A user's rename stamps the current time, never earlier than the title
 *   it replaces, so a rename made after seeing another always wins.
 * - An automatic title (the first question, a generated title) stamps the
 *   chat's creation time, so any rename, on any computer, is later.
 * - A title written by sync keeps the time it travelled with.
 */

declare const Zotero: any;

export const TITLE_AT_COLUMN = "title_at";
export const TITLE_AT_DEFINITION = "title_at INTEGER";

/** For an automatic title, in the same UPDATE that writes it. */
export const AUTO_TITLE_AT_SQL = "title_at = COALESCE(created_at, 0)";

/**
 * The SET clause and its parameter for a title being written: the time it
 * came with from another computer, or a user's rename now.
 */
export function titleAtAssignment(titleAt?: number): {
  sql: string;
  params: number[];
} {
  if (titleAt !== undefined) {
    return { sql: "title_at = ?", params: [Math.max(0, Math.floor(titleAt))] };
  }
  return {
    sql: "title_at = MAX(?, COALESCE(title_at, 0) + 1)",
    params: [Date.now()],
  };
}

/** A chat's title time; 0 when it has none (a title set before it). */
export async function loadTitleAt(
  catalogTable: string,
  conversationKey: number,
): Promise<number> {
  const rows = (await Zotero.DB.queryAsync(
    `SELECT title_at AS titleAt FROM ${catalogTable}
     WHERE conversation_key = ?`,
    [conversationKey],
  )) as Array<{ titleAt?: unknown }> | undefined;
  const value = Number(rows?.[0]?.titleAt);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
