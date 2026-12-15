/**
 * The records multi-device sync keeps for each piece of synced data, and the
 * local table that remembers what this computer last exported.
 *
 * Every record carries a version vector: for each computer, how many changes
 * of that computer the record includes. One version includes another when
 * none of its counters is lower; two versions where each has a change the
 * other lacks were changed on two computers at once (a conflict).
 */

/** `{computerId: number of that computer's changes included}`. */
export type VersionVector = Record<string, number>;

/** One piece of synced data as it travels in a sync file. */
export type SyncRecord = {
  id: string;
  vv: VersionVector;
  /** When the last change was made (ms since epoch), for newest-wins. */
  at: number;
  /** The computer that made the last change. */
  by: string;
  /** The user deleted it. Then `data` is absent. */
  deleted?: true;
  data?: unknown;
  /**
   * The hash of `data`, as its author stored it. Two versions with the same
   * counters can differ only when a copied profile changed both under one
   * computer ID; the hash shows it.
   */
  h?: string;
};

export type VersionOrder = "same" | "newer" | "older" | "conflict";

/** How version `a` relates to version `b`. */
export function compareVersions(
  a: VersionVector,
  b: VersionVector,
): VersionOrder {
  let aAhead = false;
  let bAhead = false;
  for (const computer of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = a[computer] || 0;
    const right = b[computer] || 0;
    if (left > right) aAhead = true;
    if (right > left) bAhead = true;
  }
  if (aAhead && bAhead) return "conflict";
  if (aAhead) return "newer";
  if (bAhead) return "older";
  return "same";
}

/** The version that includes every change of both. */
export function mergeVersions(
  a: VersionVector,
  b: VersionVector,
): VersionVector {
  const merged: VersionVector = { ...a };
  for (const [computer, count] of Object.entries(b)) {
    merged[computer] = Math.max(merged[computer] || 0, count);
  }
  return merged;
}

/** Newest change first; equal times are ordered by computer ID. */
export function isNewerChange(a: SyncRecord, b: SyncRecord): boolean {
  if (a.at !== b.at) return a.at > b.at;
  if (a.by !== b.by) return a.by > b.by;
  // Two copies of one profile: the same author. Every computer still
  // picks the same version.
  return (a.h || "") > (b.h || "");
}

/**
 * Whether two versions with the same counters hold different content: both
 * copies of a copied profile changed it under one computer ID. A version
 * without a hash (an older file) is taken as the same.
 */
export function differsAtSameVersion(a: SyncRecord, b: SyncRecord): boolean {
  if (Boolean(a.deleted) !== Boolean(b.deleted)) return true;
  return Boolean(!a.deleted && a.h && b.h && a.h !== b.h);
}

export function isValidVersionVector(value: unknown): value is VersionVector {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([computer, count]) =>
      computer.length > 0 &&
      typeof count === "number" &&
      Number.isInteger(count) &&
      count > 0,
  );
}

/** Whether a value from a sync file has the shape of a record. */
export function isValidSyncRecord(value: unknown): value is SyncRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<SyncRecord>;
  return (
    typeof record.id === "string" &&
    record.id.length > 0 &&
    isValidVersionVector(record.vv) &&
    typeof record.at === "number" &&
    Number.isFinite(record.at) &&
    typeof record.by === "string" &&
    record.by.length > 0 &&
    (record.deleted === undefined || record.deleted === true) &&
    (record.deleted ? record.data === undefined : "data" in record) &&
    (record.h === undefined || typeof record.h === "string")
  );
}

// ---------------------------------------------------------------------------
// Local table: what this computer knows of each record
// ---------------------------------------------------------------------------

const SYNC_RECORDS_TABLE = "llm_for_zotero_sync_records";
/**
 * Deletions the user made that no sync cycle has recorded yet. Written at
 * once and kept across restarts, so a deletion made while a cycle runs, or
 * just before Zotero closes, still reaches the other computers.
 */
const SYNC_QUEUED_DELETIONS_TABLE = "llm_for_zotero_sync_queued_deletions";

/** What this computer last exported or applied for one record. */
export type LocalSyncRecord = {
  section: string;
  id: string;
  /** Hash of the content as last exported or applied ("" when deleted). */
  hash: string;
  vv: VersionVector;
  at: number;
  by: string;
  deleted: boolean;
};

let tableReady: Promise<void> | null = null;

async function ensureSyncRecordsTable(): Promise<void> {
  if (!tableReady) {
    const task = Zotero.DB.queryAsync(
      `CREATE TABLE IF NOT EXISTS ${SYNC_RECORDS_TABLE} (
        section TEXT NOT NULL,
        record_id TEXT NOT NULL,
        hash TEXT NOT NULL,
        vv_json TEXT NOT NULL,
        changed_at INTEGER NOT NULL,
        changed_by TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(section, record_id)
      )`,
    )
      .then(() =>
        Zotero.DB.queryAsync(
          `CREATE TABLE IF NOT EXISTS ${SYNC_QUEUED_DELETIONS_TABLE} (
            section TEXT NOT NULL,
            record_id TEXT NOT NULL,
            deleted_at INTEGER NOT NULL,
            PRIMARY KEY(section, record_id)
          )`,
        ),
      )
      .then(() => undefined);
    tableReady = task;
    task.catch(() => {
      if (tableReady === task) tableReady = null;
    });
  }
  await tableReady;
}

type SyncRecordRow = {
  record_id: string;
  hash: string;
  vv_json: string;
  changed_at: number;
  changed_by: string;
  deleted: number;
};

/** Every record this computer knows in one section, by record ID. */
export async function loadLocalSyncRecords(
  section: string,
): Promise<Map<string, LocalSyncRecord>> {
  await ensureSyncRecordsTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT record_id, hash, vv_json, changed_at, changed_by, deleted
     FROM ${SYNC_RECORDS_TABLE} WHERE section = ?`,
    [section],
  )) || []) as SyncRecordRow[];
  const records = new Map<string, LocalSyncRecord>();
  for (const row of rows) {
    let vv: unknown;
    try {
      vv = JSON.parse(row.vv_json);
    } catch {
      continue;
    }
    if (!isValidVersionVector(vv)) continue;
    records.set(row.record_id, {
      section,
      id: row.record_id,
      hash: row.hash,
      vv,
      at: Number(row.changed_at),
      by: row.changed_by,
      deleted: Boolean(row.deleted),
    });
  }
  return records;
}

/**
 * Forgets records of one section: this computer no longer holds their data
 * and has never deleted them (its data moved), so another computer's copy
 * is taken as new when it comes.
 */
export async function forgetLocalSyncRecords(
  section: string,
  ids: ReadonlyArray<string>,
): Promise<void> {
  if (!ids.length) return;
  await ensureSyncRecordsTable();
  await Zotero.DB.executeTransaction(async () => {
    for (const id of ids) {
      await Zotero.DB.queryAsync(
        `DELETE FROM ${SYNC_RECORDS_TABLE} WHERE section = ? AND record_id = ?`,
        [section, id],
      );
    }
  });
}

/** Of `ids`, those with a stored record that is not a deletion. */
export async function knownSyncRecordIds(
  section: string,
  ids: ReadonlyArray<string>,
): Promise<string[]> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (!unique.length) return [];
  await ensureSyncRecordsTable();
  const known: string[] = [];
  for (let start = 0; start < unique.length; start += 400) {
    const chunk = unique.slice(start, start + 400);
    const rows = ((await Zotero.DB.queryAsync(
      `SELECT record_id FROM ${SYNC_RECORDS_TABLE}
       WHERE section = ? AND deleted = 0
         AND record_id IN (${chunk.map(() => "?").join(", ")})`,
      [section, ...chunk],
    )) || []) as Array<{ record_id: string }>;
    for (const row of rows) known.push(String(row.record_id));
  }
  return known;
}

/** A deletion the user made, waiting for the next sync cycle. */
export type QueuedDeletion = { section: string; id: string; at: number };

/** Keeps the user's deletion of `ids` until a sync cycle records it. */
export async function queueUserDeletions(
  section: string,
  ids: ReadonlyArray<string>,
  at: number,
): Promise<void> {
  if (!ids.length) return;
  await ensureSyncRecordsTable();
  await Zotero.DB.executeTransaction(async () => {
    for (const id of new Set(ids)) {
      await Zotero.DB.queryAsync(
        `INSERT OR REPLACE INTO ${SYNC_QUEUED_DELETIONS_TABLE}
         (section, record_id, deleted_at) VALUES (?, ?, ?)`,
        [section, id, at],
      );
    }
  });
}

export async function loadQueuedUserDeletions(): Promise<QueuedDeletion[]> {
  await ensureSyncRecordsTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT section, record_id, deleted_at FROM ${SYNC_QUEUED_DELETIONS_TABLE}`,
  )) || []) as Array<{
    section: string;
    record_id: string;
    deleted_at: number;
  }>;
  return rows.map((row) => ({
    section: String(row.section),
    id: String(row.record_id),
    at: Number(row.deleted_at),
  }));
}

/**
 * Saves records, all in one transaction, and takes the queued deletions
 * they record (`settled`) off the queue in the same transaction.
 */
export async function saveLocalSyncRecords(
  records: ReadonlyArray<LocalSyncRecord>,
  settled: ReadonlyArray<QueuedDeletion> = [],
): Promise<void> {
  if (!records.length && !settled.length) return;
  await ensureSyncRecordsTable();
  await Zotero.DB.executeTransaction(async () => {
    for (const entry of settled) {
      await Zotero.DB.queryAsync(
        `DELETE FROM ${SYNC_QUEUED_DELETIONS_TABLE}
         WHERE section = ? AND record_id = ? AND deleted_at = ?`,
        [entry.section, entry.id, entry.at],
      );
    }
    for (const record of records) {
      await Zotero.DB.queryAsync(
        `INSERT OR REPLACE INTO ${SYNC_RECORDS_TABLE}
         (section, record_id, hash, vv_json, changed_at, changed_by, deleted)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          record.section,
          record.id,
          record.hash,
          JSON.stringify(record.vv),
          record.at,
          record.by,
          record.deleted ? 1 : 0,
        ],
      );
    }
  });
}
