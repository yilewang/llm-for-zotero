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
  return a.by > b.by;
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
    (record.deleted ? record.data === undefined : "data" in record)
  );
}

// ---------------------------------------------------------------------------
// Local table: what this computer knows of each record
// ---------------------------------------------------------------------------

const SYNC_RECORDS_TABLE = "llm_for_zotero_sync_records";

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
    ).then(() => undefined);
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

/** Saves records, all in one transaction. */
export async function saveLocalSyncRecords(
  records: ReadonlyArray<LocalSyncRecord>,
): Promise<void> {
  if (!records.length) return;
  await ensureSyncRecordsTable();
  await Zotero.DB.executeTransaction(async () => {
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
