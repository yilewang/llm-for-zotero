/**
 * A change counter per chat, kept by the database itself: triggers on every
 * table that holds what a chat sends to other computers (its message rows,
 * its title and title time, the removals table) raise the chat's counter on
 * any insert, update or delete, whoever writes the row.
 *
 * Sync reads all counters with one query each cycle and reads a chat's
 * messages again only when its counter moved (chatSection.ts), so a cycle
 * in which nothing changed reads no message rows. A change that does not
 * travel (a local link, a quote location) also raises the counter; that
 * costs one extra read of that chat, never a missed change.
 */

import { oncePerDatabase } from "../oncePerDatabase";

declare const Zotero: any;

export const CHAT_REVISIONS_TABLE = "llm_for_zotero_chat_revisions";

export const ensureRevisionsTable = oncePerDatabase(() =>
  Zotero.DB.queryAsync(
    `CREATE TABLE IF NOT EXISTS ${CHAT_REVISIONS_TABLE} (
       conversation_key INTEGER PRIMARY KEY,
       rev INTEGER NOT NULL
     )`,
  ),
);

/**
 * The trigger body that raises the counter of the chat `keyExpr` names.
 * No conflict clause (OR IGNORE, upsert): an outer statement's own conflict
 * handling overrides the one inside a trigger, so an upsert on a watched
 * table would turn OR IGNORE into a failure.
 */
function bump(keyExpr: string): string {
  return `INSERT INTO ${CHAT_REVISIONS_TABLE} (conversation_key, rev)
           SELECT ${keyExpr}, 0
           WHERE NOT EXISTS (SELECT 1 FROM ${CHAT_REVISIONS_TABLE}
                             WHERE conversation_key = ${keyExpr});
         UPDATE ${CHAT_REVISIONS_TABLE} SET rev = rev + 1
           WHERE conversation_key = ${keyExpr};`;
}

/**
 * Triggers on a table whose rows belong to one chat each, by their
 * `conversation_key` (message rows, the removals table): any change raises
 * that chat's counter (both chats, for a row moved between two).
 */
export async function ensureChatRowRevisionTriggers(
  tableName: string,
): Promise<void> {
  await ensureRevisionsTable();
  await Zotero.DB.queryAsync(
    `CREATE TRIGGER IF NOT EXISTS ${tableName}_chat_rev_insert
     AFTER INSERT ON ${tableName}
     BEGIN
       ${bump("NEW.conversation_key")}
     END`,
  );
  await Zotero.DB.queryAsync(
    `CREATE TRIGGER IF NOT EXISTS ${tableName}_chat_rev_update
     AFTER UPDATE ON ${tableName}
     BEGIN
       ${bump("NEW.conversation_key")}
       ${bump("OLD.conversation_key")}
     END`,
  );
  await Zotero.DB.queryAsync(
    `CREATE TRIGGER IF NOT EXISTS ${tableName}_chat_rev_delete
     AFTER DELETE ON ${tableName}
     BEGIN
       ${bump("OLD.conversation_key")}
     END`,
  );
}

/**
 * A trigger on a chat catalog table: a change of the title or its time
 * raises the chat's counter. (Other catalog columns change with every
 * message, or do not travel.)
 */
export async function ensureCatalogRevisionTrigger(
  catalogTable: string,
): Promise<void> {
  await ensureRevisionsTable();
  await Zotero.DB.queryAsync(
    `CREATE TRIGGER IF NOT EXISTS ${catalogTable}_chat_rev_title
     AFTER UPDATE OF title, title_at ON ${catalogTable}
     BEGIN
       ${bump("NEW.conversation_key")}
     END`,
  );
}

/**
 * Drops a deleted chat's counter, last in its deletion transaction (the
 * deletes before it raise the counter). Sync reads only live chats'
 * counters, and a deleted chat's key is never used again.
 */
export async function deleteChatRevisionInTransaction(
  conversationKey: number,
): Promise<void> {
  await Zotero.DB.queryAsync(
    `DELETE FROM ${CHAT_REVISIONS_TABLE} WHERE conversation_key = ?`,
    [conversationKey],
  );
}

/** Every chat's counter, by conversation key. */
export async function loadChatRevisions(): Promise<Map<number, number>> {
  await ensureRevisionsTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey, rev FROM ${CHAT_REVISIONS_TABLE}`,
  )) || []) as Array<{ conversationKey: unknown; rev: unknown }>;
  const revisions = new Map<number, number>();
  for (const row of rows) {
    revisions.set(Number(row.conversationKey), Number(row.rev) || 0);
  }
  return revisions;
}
