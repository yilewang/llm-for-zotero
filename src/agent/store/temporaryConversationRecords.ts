/**
 * The change records of a temporary side chat (an ephemeral conversation
 * key, see conversationKeySpace.ts).
 *
 * A side chat saves no messages, runs or traces, but it can change the
 * library like any chat, and a library change needs its journal rows (they
 * make Undo and crash recovery work) and a batch its job rows. Those rows
 * are kept under the side chat's key while it is open:
 *
 * - they follow the side chat when it moves to another key (the window
 *   switched between Paper and Library chat, or the side chat changed
 *   runtime), and to the saved chat when it continues as a main chat;
 * - they are deleted, as a deleted chat's are, when the side chat closes or
 *   is cleared;
 * - whatever a quit or crash left is deleted at startup, before a new side
 *   chat can reuse the key.
 */
import { appLogger } from "../../core/logging";
import { isEphemeralConversationKey } from "../../shared/conversationKeySpace";
import {
  purgeAgentConversation,
  type AgentConversationPurgeDeps,
} from "./agentConversationPurge";
import { BATCH_JOBS_TABLE } from "./batchJobStore";
import {
  inJournalTransaction,
  JOURNAL_ACTIONS_TABLE,
  LEGACY_JOURNAL_TABLE,
  sweepJournalRecoveryBlobCleanup,
} from "./changeJournal";
import { isMissingTableError } from "./inTransactionDelete";

const KEYED_TABLES = [
  JOURNAL_ACTIONS_TABLE,
  LEGACY_JOURNAL_TABLE,
  BATCH_JOBS_TABLE,
] as const;

type Db = { queryAsync(sql: string, params?: unknown[]): Promise<unknown> };

function getDb(): Db | null {
  const db = (globalThis as { Zotero?: { DB?: Db } }).Zotero?.DB;
  return typeof db?.queryAsync === "function" ? db : null;
}

async function ignoringMissingTable<T>(
  task: Promise<T>,
  fallback: T,
): Promise<T> {
  return task.catch((error) => {
    if (isMissingTableError(error)) return fallback;
    throw error;
  });
}

/** One after another: a move must land before the purge that may follow. */
let queue: Promise<void> = Promise.resolve();
function enqueue(what: string, task: () => Promise<void>): Promise<void> {
  queue = queue.then(task).catch((error) => {
    appLogger.warn(`LLM: side chat change records: ${what} failed`, error);
  });
  return queue;
}

/** Resolves once every move and deletion asked for so far has finished. */
export function whenTemporaryConversationRecordsSettle(): Promise<void> {
  return queue;
}

/**
 * Re-keys a side chat's change records from `fromKey` to `toKey`, which may
 * be another temporary key or the saved chat it continued as.
 */
export function moveTemporaryConversationRecords(
  fromKey: number,
  toKey: number,
): Promise<void> {
  const from = Math.floor(Number(fromKey));
  const to = Math.floor(Number(toKey));
  if (!isEphemeralConversationKey(from) || !(to > 0) || from === to)
    return queue;
  return enqueue("move", async () => {
    const db = getDb();
    if (!db) return;
    await inJournalTransaction(async () => {
      for (const table of KEYED_TABLES) {
        await ignoringMissingTable(
          db.queryAsync(
            `UPDATE ${table} SET conversation_key = ? WHERE conversation_key = ?`,
            [to, from],
          ),
          undefined,
        );
      }
    });
  });
}

/** Deletes a closed or cleared side chat's change records. */
export function deleteTemporaryConversationRecords(
  conversationKey: number,
  deps: AgentConversationPurgeDeps,
): Promise<void> {
  const key = Math.floor(Number(conversationKey));
  if (!isEphemeralConversationKey(key)) return queue;
  return enqueue("delete", () => purgeRecords(key, deps));
}

async function purgeRecords(
  key: number,
  deps: AgentConversationPurgeDeps,
): Promise<void> {
  if (!getDb()) return;
  await inJournalTransaction(() => purgeAgentConversation(key, deps));
  await sweepJournalRecoveryBlobCleanup(key);
}

/**
 * Deletes the change records a previous session's side chats left behind.
 * Runs at startup, before any side chat exists.
 */
export async function sweepTemporaryConversationRecords(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const keys = new Set<number>();
  for (const table of KEYED_TABLES) {
    const rows = (await ignoringMissingTable(
      db.queryAsync(`SELECT DISTINCT conversation_key AS key FROM ${table}`),
      [],
    )) as Array<{ key?: unknown }> | null;
    for (const row of rows || []) {
      const key = Math.floor(Number(row.key));
      if (isEphemeralConversationKey(key)) keys.add(key);
    }
  }
  for (const key of keys) {
    await purgeRecords(key, { clearTaskProgress() {} });
  }
  return keys.size;
}
