/**
 * Local annotations are kept outside chat messages. They are never replayed
 * as model context or written into PDF annotations. Conversation keys are
 * global within a store, including when an item changes libraries.
 */
export type ReaderScope = { system: string; key: number; library: number };
export type ReaderRecord = {
  id: string;
  timestamp: number;
  text: string;
  anchor?: { root: number; start: number; selected: string };
};
const table = "llm_for_zotero_reader_records";
let ready: Promise<unknown> | undefined;
let existing: Promise<boolean> | undefined;
/** Opening a chat is read-only. Create the optional table on the first save. */
async function hasTable() {
  if (ready) {
    await ready;
    return true;
  }
  if (!existing) {
    existing = Zotero.DB.queryAsync(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
      [table],
    )
      .then((rows) => Boolean(rows?.length))
      .catch((error: unknown) => {
        existing = undefined;
        throw error;
      });
  }
  return existing;
}

function ensureTable() {
  if (!ready) {
    ready = Zotero.DB.queryAsync(
      "CREATE TABLE IF NOT EXISTS " +
        table +
        " (" +
        "system TEXT NOT NULL, library_id INTEGER NOT NULL, conversation_key INTEGER NOT NULL, " +
        "record_id TEXT NOT NULL, message_time INTEGER NOT NULL, body TEXT NOT NULL, " +
        "PRIMARY KEY(system, library_id, conversation_key, record_id))",
    ).catch((error: unknown) => {
      ready = undefined;
      throw error;
    });
  }
  return ready;
}
const cache = new Map<string, Promise<ReaderRecord[]>>();
const cacheKey = (scope: ReaderScope) =>
  [scope.system, scope.key, scope.library].join("/");
const bind = (scope: ReaderScope) => [scope.system, scope.library, scope.key];
const where = "system=? AND library_id=? AND conversation_key=?";
function decode(body: unknown) {
  try {
    const record = JSON.parse(String(body)) as ReaderRecord;
    if (
      typeof record?.id !== "string" ||
      !Number.isSafeInteger(record.timestamp) ||
      typeof record.text !== "string"
    )
      return [];
    if (
      record.anchor &&
      (!Number.isInteger(record.anchor.root) ||
        !Number.isInteger(record.anchor.start) ||
        !record.anchor.selected ||
        typeof record.anchor.selected !== "string")
    )
      return [];
    return [record];
  } catch {
    return [];
  }
}

export function readerRecords(scope: ReaderScope): Promise<ReaderRecord[]> {
  const key = cacheKey(scope);
  let reading = cache.get(key);
  if (!reading) {
    reading = (async () => {
      if (!(await hasTable())) return [];
      const rows = (await Zotero.DB.queryAsync(
        "SELECT body FROM " +
          table +
          " WHERE " +
          where +
          " ORDER BY message_time, record_id",
        bind(scope),
      )) as Array<{ body: string }>;
      return rows.flatMap((row) => decode(row.body));
    })();
    cache.set(key, reading);
    if (cache.size > 24) cache.delete(cache.keys().next().value!);
    reading.catch(() => {
      if (cache.get(key) === reading) cache.delete(key);
    });
  }
  return reading;
}

export async function saveReaderRecord(
  scope: ReaderScope,
  record: ReaderRecord,
) {
  await ensureTable();
  await Zotero.DB.queryAsync(
    "INSERT OR REPLACE INTO " +
      table +
      " (system,library_id,conversation_key,record_id,message_time,body) VALUES (?,?,?,?,?,?)",
    [...bind(scope), record.id, record.timestamp, JSON.stringify(record)],
  );
  cache.delete(cacheKey(scope));
}

export async function removeReaderRecord(scope: ReaderScope, id: string) {
  if (!(await hasTable())) return;
  await Zotero.DB.queryAsync(
    "DELETE FROM " + table + " WHERE " + where + " AND record_id=?",
    [...bind(scope), id],
  );
  cache.delete(cacheKey(scope));
}

export async function deleteReaderRecordsInTransaction(
  system: string,
  key: number,
  timestamp?: number,
) {
  if (!(await hasTable())) return;
  await Zotero.DB.queryAsync(
    "DELETE FROM " +
      table +
      " WHERE system=? AND conversation_key=?" +
      (timestamp === undefined ? "" : " AND message_time=?"),
    timestamp === undefined ? [system, key] : [system, key, timestamp],
  );
  for (const id of cache.keys())
    if (id.startsWith(system + "/" + key + "/")) cache.delete(id);
}
