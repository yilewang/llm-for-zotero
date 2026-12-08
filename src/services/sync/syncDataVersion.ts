/**
 * Which version of the synced data this plugin reads and writes in full.
 *
 * A computer that once ran a newer plugin holds data this version cannot
 * read (a column a newer chat store added, say). Were it to sync, it would
 * send those chats on without that data, as if unchanged, and the newer
 * data would be gone everywhere. So each computer records in its Zotero
 * database the highest version that ever ran there, and sync pauses while
 * an older version runs (see the engine's cycle). Computers on different
 * versions sync with each other as before: one that receives a field it
 * does not know keeps the message as it arrived and sends that on.
 *
 * Raise SYNC_DATA_VERSION in the release that adds anything that syncs: a
 * stored message field, a record field, a section (test/sync/dataVersion
 * fails until it is raised).
 */

export const SYNC_DATA_VERSION = 1;

/**
 * The version this plugin runs as. Always SYNC_DATA_VERSION, except in the
 * sync harness, which plays other plugin versions with it.
 */
export const runningSyncDataVersion = { value: SYNC_DATA_VERSION };

const SYNC_META_TABLE = "llm_for_zotero_sync_meta";
const HIGHEST_KEY = "highestDataVersion";

/** The highest version recorded here, once read; null before. */
let highest: number | null = null;
/** The running version the record was last brought up to date for. */
let notedFor: number | null = null;

/**
 * Records the running version here when it is the highest so far, and
 * learns the highest one. Reads the database once per running version.
 */
export async function noteSyncDataVersion(): Promise<void> {
  const running = runningSyncDataVersion.value;
  if (notedFor === running) return;
  await Zotero.DB.queryAsync(
    `CREATE TABLE IF NOT EXISTS ${SYNC_META_TABLE} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  );
  const stored = Number(
    await Zotero.DB.valueQueryAsync(
      `SELECT value FROM ${SYNC_META_TABLE} WHERE key = ?`,
      [HIGHEST_KEY],
    ),
  );
  const recorded = Number.isInteger(stored) && stored > 0 ? stored : 0;
  if (running > recorded) {
    await Zotero.DB.queryAsync(
      `INSERT OR REPLACE INTO ${SYNC_META_TABLE} (key, value) VALUES (?, ?)`,
      [HIGHEST_KEY, String(running)],
    );
  }
  highest = Math.max(recorded, running);
  notedFor = running;
}

/** Whether a newer plugin than this one has run on this computer. */
export function newerSyncDataVersionRanHere(): boolean {
  return highest !== null && highest > runningSyncDataVersion.value;
}
