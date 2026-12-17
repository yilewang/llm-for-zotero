import { CONVERSATION_STORE_TABLES_BY_SYSTEM } from "./storeTables";
import { getZoteroDb } from "../../core/zoteroDb";

/**
 * Session versions of upstream paper chats.
 *
 * The upstream paper catalog is unique on (paper_item_id, session_version).
 * A new chat of a paper takes the paper's lowest free version at or above a
 * minimum (webchat sessions start at 2, so version 1 stays the paper's first
 * ordinary chat).  Creating a chat and moving a chat onto a paper both use
 * this rule.
 */
export async function findLowestMissingUpstreamPaperSessionVersion(
  paperItemID: number,
  minimumVersion = 1,
): Promise<number> {
  const rows = (await getZoteroDb()?.queryAsync(
    `SELECT session_version AS sessionVersion
     FROM ${CONVERSATION_STORE_TABLES_BY_SYSTEM.upstream.catalogTables.paper}
     WHERE paper_item_id = ?
     ORDER BY session_version ASC`,
    [paperItemID],
  )) as Array<{ sessionVersion?: unknown }> | undefined;
  const used = new Set<number>();
  for (const row of rows || []) {
    const version = Math.floor(Number(row.sessionVersion));
    if (Number.isFinite(version) && version > 0) used.add(version);
  }
  let candidate = Math.max(1, Math.floor(minimumVersion));
  while (used.has(candidate)) {
    candidate += 1;
  }
  return candidate;
}
