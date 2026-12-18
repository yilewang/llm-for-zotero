/**
 * A small stand-in for the parts of Zotero the sync code uses, for one
 * simulated computer. It runs inside that computer's worker thread, so the
 * globals it installs (Zotero, IOUtils, PathUtils, ...) belong to that
 * computer alone.
 *
 * What is real: SQLite (Node's built-in), the file system (a temporary
 * folder per computer), and every line of plugin code that runs on top.
 * What is modelled: Zotero's item library for the sync attachments (data
 * files, and chat pictures as children of a parent item), its preferences,
 * and the Gecko worker (run in the same thread). Zotero's own
 * file sync is modelled by the test's server (server.ts), which talks to
 * this library through exportLibraryChanges / importLibraryChanges.
 */
import { AsyncLocalStorage, createHook } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import * as v8 from "node:v8";

export const SYNC_STATE = {
  TO_UPLOAD: 0,
  TO_DOWNLOAD: 1,
  IN_SYNC: 2,
  FORCE_UPLOAD: 3,
  FORCE_DOWNLOAD: 4,
  IN_CONFLICT: 5,
} as const;

export type LogEntry = { level: string; text: string };

export type StandInOptions = {
  name: string;
  root: string;
  zoteroUserId: number;
  /** "always" fetches files with each Zotero sync; "on-demand" waits to be asked. */
  downloadMode?: "always" | "on-demand";
  /** Seeds item keys, computer IDs and other random choices. */
  seed?: number;
  /** How many times this computer started before; keeps restarts apart. */
  boot?: number;
};

// ---------------------------------------------------------------------------
// Clock: the test decides what time it is, so a seed always replays the same.
// ---------------------------------------------------------------------------

let clock = 1_700_000_000_000;
const realDateNow = Date.now.bind(Date);
export function setClock(at: number): void {
  if (at > clock) clock = at;
}
export function now(): number {
  return clock;
}
function installClock(): void {
  // Each reading moves on by a millisecond, so two events here never share
  // a time unless the test asks for it.
  Date.now = () => ++clock;
}
export { realDateNow };

// ---------------------------------------------------------------------------
// Randomness: seeded, so a run replays exactly (item keys, computer IDs,
// conversation instance IDs).
// ---------------------------------------------------------------------------

function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function installRandom(seed: string): void {
  const random = seededRandom(seed);
  Math.random = random;
  const hex = () => Math.floor(random() * 16).toString(16);
  const uuid = () =>
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) =>
      c === "x" ? hex() : (Math.floor(random() * 4) + 8).toString(16),
    ) as `${string}-${string}-${string}-${string}-${string}`;
  crypto.randomUUID = uuid;
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** Stops this computer at the n-th statement matching the pattern. */
let crashRule: { pattern: RegExp; after: number } | null = null;
export function crashAtStatement(pattern: string, after = 0): void {
  crashRule = { pattern: new RegExp(pattern, "i"), after };
}

/** The statements run while recording (recordStatements), in order. */
let recorded: string[] | null = null;

/** Starts recording every statement run, or stops and returns them. */
/** The searches made, as "field op value; ...", while recording. */
let searchLog: string[] | null = null;
export function recordSearches(on: boolean): string[] {
  const log = searchLog || [];
  searchLog = on ? [] : null;
  return log;
}

export function recordStatements(on: boolean): string[] {
  const done = recorded || [];
  recorded = on ? [] : null;
  return done;
}

/** Time of database statements, which Zotero runs on a thread of its own. */
let offThreadTime = 0;
/** Their CPU time: a statement's file reads and writes take time, not CPU. */
let offThreadCpu = 0;

/** This thread's CPU time so far, in the program and in the system. */
export function threadCpuMs(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

function makeDb(file: string) {
  const db = new DatabaseSync(file);
  let depth = 0;
  const inside = new AsyncLocalStorage<boolean>();
  // Zotero runs one transaction at a time; a second waits for the first.
  let queue: Promise<unknown> = Promise.resolve();
  // Each statement is prepared once, as Zotero's database keeps them: a
  // prepared statement is a native object the engine tracks at every
  // garbage collection, and one per query made those pauses the stand-in's
  // own, not the code's under test.
  const statements = new Map<
    string,
    { stmt: ReturnType<DatabaseSync["prepare"]>; rows: boolean }
  >();
  const prepared = (sql: string) => {
    let known = statements.get(sql);
    if (!known) {
      const stmt = db.prepare(sql);
      known = { stmt, rows: stmt.columns().length > 0 };
      statements.set(sql, known);
    }
    return known;
  };
  const run = (sql: string, params?: unknown) => {
    if (crashRule && crashRule.pattern.test(sql) && --crashRule.after < 0) {
      // The computer stops dead here: an open transaction is never committed.
      process.exit(77);
    }
    const args = (
      params === undefined ? [] : Array.isArray(params) ? params : [params]
    ).map((value) =>
      typeof value === "boolean" ? (value ? 1 : 0) : value,
    ) as never[];
    recorded?.push(sql);
    // Zotero runs each statement on its database thread: its time is left
    // out of the main thread's, as the sync worker's is.
    const start = performance.now();
    const startCpu = threadCpuMs();
    try {
      const { stmt, rows } = prepared(sql);
      if (rows) return stmt.all(...args);
      stmt.run(...args);
      return true;
    } finally {
      offThreadTime += performance.now() - start;
      offThreadCpu += threadCpuMs() - startCpu;
    }
  };
  /**
   * In Zotero a statement's answer comes back as an event of its own, so
   * the main thread can take other turns between two statements (also
   * inside a transaction); a resolved promise alone would not let it.
   */
  const answer = async <T>(value: T): Promise<T> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return value;
  };
  const DB = {
    async queryAsync(sql: string, params?: unknown) {
      return answer(run(sql, params));
    },
    async valueQueryAsync(sql: string, params?: unknown) {
      const rows = run(sql, params) as Record<string, unknown>[];
      const first = Array.isArray(rows) ? rows[0] : undefined;
      return answer(first ? Object.values(first)[0] : false);
    },
    async columnQueryAsync(sql: string, params?: unknown) {
      const rows = run(sql, params) as Record<string, unknown>[];
      return answer(
        Array.isArray(rows) ? rows.map((row) => Object.values(row)[0]) : [],
      );
    },
    async executeTransaction<T>(task: () => Promise<T>): Promise<T> {
      // Zotero makes a second transaction wait for the first to end, so one
      // started from inside another waits on itself until Zotero's timeout.
      // The stand-in fails at once instead; a call from another async chain
      // waits its turn, as in Zotero.
      if (inside.getStore()) {
        throw new Error(
          "Nested Zotero.DB.executeTransaction: Zotero would wait on itself",
        );
      }
      const start = queue.then(async () => {
        depth++;
        db.exec("BEGIN");
        try {
          const result = await inside.run(true, task);
          db.exec("COMMIT");
          return result;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        } finally {
          depth--;
        }
      });
      queue = start.catch(() => undefined);
      return start;
    },
    inTransaction: () => depth > 0,
    tableExists: async (name: string) =>
      Boolean(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          .get(name),
      ),
  };
  return { db, DB };
}

// ---------------------------------------------------------------------------
// Library: items and collections
// ---------------------------------------------------------------------------

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
function newKey(): string {
  let key = "";
  for (let i = 0; i < 8; i++) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  return key;
}

export type ItemMeta = {
  kind: "item";
  key: string;
  itemType: string;
  title: string;
  deleted: boolean;
  collectionKeys: string[];
  fileName?: string;
  /** The parent item's key, for a child attachment. */
  parentKey?: string;
};
export type CollectionMeta = {
  kind: "collection";
  key: string;
  name: string;
  deleted: boolean;
};
export type LibraryObjectMeta = ItemMeta | CollectionMeta;

type Library = {
  items: Map<number, FakeItem>;
  collections: Map<number, FakeCollection>;
  nextId: number;
  dirty: Set<string>;
  lastSync: Date | null;
  /** Zotero's library version: moves on whenever a sync changes the library. */
  version: number;
};

let library: Library;
let storageRoot = "";

class FakeCollection {
  id = 0;
  key = "";
  libraryID = 1;
  name: string;
  deleted = false;
  constructor(init: { libraryID?: number; name: string }) {
    this.name = init.name;
  }
  async saveTx(): Promise<void> {
    if (!this.id) {
      this.id = library.nextId++;
      this.key ||= newKey();
      library.collections.set(this.id, this);
    }
    library.dirty.add(this.key);
    saveState();
  }
}

class FakeItem {
  id = 0;
  key = "";
  libraryID = 1;
  itemType: string;
  deleted = false;
  attachmentSyncState: number = SYNC_STATE.IN_SYNC;
  attachmentContentType = "";
  fileName = "";
  parentKey = "";
  /** The server's version of the file this computer holds. */
  fileVersion = 0;
  collectionKeys = new Set<string>();
  fields = new Map<string, string>();
  constructor(itemType: string) {
    this.itemType = itemType;
  }
  isAttachment(): boolean {
    return this.itemType === "attachment";
  }
  isRegularItem(): boolean {
    return !this.isAttachment() && this.itemType !== "note";
  }
  get parentID(): number | false {
    return (this.parentKey && itemByKey(this.parentKey)?.id) || false;
  }
  set parentID(id: number | false) {
    this.parentKey = (id && library.items.get(id)?.key) || "";
  }
  get parentItemID(): number | false {
    return this.parentID;
  }
  /** The IDs of its child attachments; trashed ones only when asked. */
  getAttachments(includeTrashed = false): number[] {
    if (!this.key) return [];
    return [...library.items.values()]
      .filter(
        (item) =>
          item.parentKey === this.key &&
          item.isAttachment() &&
          (includeTrashed || !item.deleted),
      )
      .map((item) => item.id);
  }
  /** As Zotero: only a top-level item is in collections. */
  setCollections(ids: number[]): void {
    this.collectionKeys = new Set(
      ids.map((id) => library.collections.get(id)?.key || "").filter(Boolean),
    );
  }
  getField(name: string): string {
    return this.fields.get(name) ?? "";
  }
  setField(name: string, value: string): void {
    this.fields.set(name, value);
  }
  getDisplayTitle(): string {
    return this.getField("title");
  }
  getCollections(): number[] {
    return [...library.collections.values()]
      .filter((collection) => this.collectionKeys.has(collection.key))
      .map((collection) => collection.id);
  }
  getFilePath(): string | false {
    if (!this.isAttachment() || !this.fileName) return false;
    return path.join(storageRoot, this.key, this.fileName);
  }
  async getFilePathAsync(): Promise<string | false> {
    const file = this.getFilePath();
    return file && fs.existsSync(file) ? file : false;
  }
  async saveTx(): Promise<void> {
    if (!this.id) {
      this.id = library.nextId++;
      this.key ||= newKey();
      library.items.set(this.id, this);
    }
    library.dirty.add(this.key);
    saveState();
  }
  meta(): ItemMeta {
    return {
      kind: "item",
      key: this.key,
      itemType: this.itemType,
      title: this.getField("title"),
      deleted: this.deleted,
      collectionKeys: [...this.collectionKeys],
      fileName: this.fileName || undefined,
      parentKey: this.parentKey || undefined,
    };
  }
}

// ---------------------------------------------------------------------------
// Persistence: the library and preferences survive a restart, as Zotero's do
// ---------------------------------------------------------------------------

let stateFile = "";

function saveState(): void {
  if (!stateFile) return;
  const state = {
    clock,
    prefs: [...prefs.entries()],
    nextId: library.nextId,
    dirty: [...library.dirty],
    lastSync: library.lastSync?.getTime() ?? null,
    version: library.version,
    collections: [...library.collections.values()].map((c) => ({
      id: c.id,
      key: c.key,
      name: c.name,
      deleted: c.deleted,
    })),
    items: [...library.items.values()].map((item) => ({
      id: item.id,
      key: item.key,
      itemType: item.itemType,
      deleted: item.deleted,
      attachmentSyncState: item.attachmentSyncState,
      attachmentContentType: item.attachmentContentType,
      fileName: item.fileName,
      parentKey: item.parentKey,
      fileVersion: item.fileVersion,
      collectionKeys: [...item.collectionKeys],
      fields: [...item.fields.entries()],
    })),
  };
  const pending = `${stateFile}.part`;
  fs.writeFileSync(pending, JSON.stringify(state));
  // Windows can briefly deny replacing the previous state file. Retry
  // only that rename, keeping the old state intact until it succeeds.
  // saveState is synchronous and runs in this simulated computer's worker.
  for (let retry = 0; ; retry++) {
    try {
      fs.renameSync(pending, stateFile);
      return;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        (error as NodeJS.ErrnoException).code !== "EPERM" ||
        retry === 4
      ) {
        throw error;
      }
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        5 * 2 ** retry,
      );
    }
  }
}

function loadState(): void {
  if (!fs.existsSync(stateFile)) return;
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  clock = Math.max(clock, state.clock);
  for (const [key, value] of state.prefs) prefs.set(key, value);
  library.nextId = state.nextId;
  library.dirty = new Set(state.dirty);
  library.lastSync = state.lastSync ? new Date(state.lastSync) : null;
  library.version = state.version || 0;
  for (const c of state.collections) {
    const collection = new FakeCollection({ name: c.name });
    Object.assign(collection, { id: c.id, key: c.key, deleted: c.deleted });
    library.collections.set(c.id, collection);
  }
  for (const i of state.items) {
    const item = new FakeItem(i.itemType);
    Object.assign(item, {
      id: i.id,
      key: i.key,
      deleted: i.deleted,
      attachmentSyncState: i.attachmentSyncState,
      attachmentContentType: i.attachmentContentType || "",
      fileName: i.fileName,
      parentKey: i.parentKey || "",
      fileVersion: i.fileVersion,
      collectionKeys: new Set(i.collectionKeys),
      fields: new Map(i.fields),
    });
    library.items.set(i.id, item);
  }
}

function itemByKey(key: string): FakeItem | undefined {
  for (const item of library.items.values()) if (item.key === key) return item;
  return undefined;
}
function collectionByKey(key: string): FakeCollection | undefined {
  for (const collection of library.collections.values()) {
    if (collection.key === key) return collection;
  }
  return undefined;
}

/** Every item of the library, trashed or not. */
export function allItems(): FakeItem[] {
  return [...library.items.values()];
}

/** A regular library item (a paper), made by the test. */
export async function addPaper(title: string, key?: string): Promise<number> {
  const item = new FakeItem("journalArticle");
  item.key = key || newKey();
  item.setField("title", title);
  await item.saveTx();
  return item.id;
}

export function paperKeyOf(id: number): string {
  return library.items.get(id)?.key || "";
}

export function paperIdOf(key: string): number {
  return itemByKey(key)?.id || 0;
}

/** What this computer has to send to Zotero's server. */
export function exportLibraryChanges(): {
  objects: LibraryObjectMeta[];
  files: { key: string; bytes: Uint8Array; mtime: number }[];
} {
  const objects: LibraryObjectMeta[] = [];
  const files: { key: string; bytes: Uint8Array; mtime: number }[] = [];
  for (const key of library.dirty) {
    const collection = collectionByKey(key);
    if (collection) {
      objects.push({
        kind: "collection",
        key,
        name: collection.name,
        deleted: collection.deleted,
      });
      continue;
    }
    const item = itemByKey(key);
    if (item) objects.push(item.meta());
  }
  library.dirty.clear();
  for (const item of library.items.values()) {
    if (
      item.attachmentSyncState !== SYNC_STATE.TO_UPLOAD &&
      item.attachmentSyncState !== SYNC_STATE.FORCE_UPLOAD
    ) {
      continue;
    }
    const file = item.getFilePath();
    if (!file || !fs.existsSync(file)) continue;
    files.push({
      key: item.key,
      bytes: new Uint8Array(fs.readFileSync(file)),
      mtime: fs.statSync(file).mtimeMs,
    });
  }
  saveState();
  return { objects, files };
}

/** After the server took the files: they are in sync, at these versions. */
export function markUploaded(versions: Record<string, number>): void {
  for (const [key, version] of Object.entries(versions)) {
    const item = itemByKey(key);
    if (!item) continue;
    item.fileVersion = version;
    item.attachmentSyncState = SYNC_STATE.IN_SYNC;
  }
  // As Zotero: an upload moves the library to the server's new version.
  if (Object.keys(versions).length) library.version++;
  saveState();
}

/** Takes what Zotero's server sent: object changes, and files if fetched. */
export function importLibraryChanges(
  objects: LibraryObjectMeta[],
  files: { key: string; version: number; bytes?: Uint8Array; mtime: number }[],
): void {
  for (const meta of objects) {
    if (meta.kind === "collection") {
      let collection = collectionByKey(meta.key);
      if (!collection) {
        collection = new FakeCollection({ name: meta.name });
        collection.id = library.nextId++;
        collection.key = meta.key;
        library.collections.set(collection.id, collection);
      }
      collection.name = meta.name;
      collection.deleted = meta.deleted;
      continue;
    }
    let item = itemByKey(meta.key);
    if (!item) {
      item = new FakeItem(meta.itemType);
      item.id = library.nextId++;
      item.key = meta.key;
      library.items.set(item.id, item);
    }
    item.setField("title", meta.title);
    item.deleted = meta.deleted;
    item.collectionKeys = new Set(meta.collectionKeys);
    item.parentKey = meta.parentKey || "";
    if (meta.fileName) item.fileName = meta.fileName;
  }
  if (objects.length) library.version++;
  for (const file of files) {
    const item = itemByKey(file.key);
    if (!item || item.fileVersion === file.version) continue;
    if (!file.bytes) {
      item.attachmentSyncState = SYNC_STATE.TO_DOWNLOAD;
      continue;
    }
    writeDownloaded(item, file.bytes, file.mtime, file.version);
  }
  library.lastSync = new Date(now());
  saveState();
}

function writeDownloaded(
  item: FakeItem,
  bytes: Uint8Array,
  mtime: number,
  version: number,
): void {
  const target = item.getFilePath();
  if (!target) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  // Zotero gives a downloaded file its writer's modification time.
  fs.utimesSync(target, mtime / 1000, mtime / 1000);
  item.fileVersion = version;
  item.attachmentSyncState = SYNC_STATE.IN_SYNC;
  saveState();
}

/** Files waiting for download, for "download as needed" mode. */
let fetchFile:
  | ((
      key: string,
    ) => Promise<{ version: number; bytes: Uint8Array; mtime: number } | null>)
  | null = null;
export function setFileFetcher(fetcher: typeof fetchFile): void {
  fetchFile = fetcher;
}

// ---------------------------------------------------------------------------
// IOUtils / PathUtils over the computer's folder
// ---------------------------------------------------------------------------

/**
 * Files get their modification time from the simulated clock, not the real
 * one, so a run replays exactly: the sync engine tells files apart by size
 * and modification time.
 */
function stampWithClock(file: string): void {
  const at = ++clock / 1000;
  fs.utimesSync(file, at, at);
}

const IOUtils = {
  async exists(file: string) {
    return fs.existsSync(file);
  },
  async read(file: string) {
    return new Uint8Array(await fs.promises.readFile(file));
  },
  async write(file: string, data: Uint8Array, options?: { tmpPath?: string }) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    if (options?.tmpPath) {
      await fs.promises.writeFile(options.tmpPath, data);
      await fs.promises.rename(options.tmpPath, file);
    } else {
      await fs.promises.writeFile(file, data);
    }
    stampWithClock(file);
    return data.byteLength;
  },
  async writeUTF8(file: string, text: string) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, text);
    stampWithClock(file);
    return text.length;
  },
  async readUTF8(file: string) {
    return fs.promises.readFile(file, "utf8");
  },
  async makeDirectory(dir: string) {
    await fs.promises.mkdir(dir, { recursive: true });
  },
  async remove(
    file: string,
    options?: { recursive?: boolean; ignoreAbsent?: boolean },
  ) {
    if (!fs.existsSync(file)) {
      if (options?.ignoreAbsent === false)
        throw new Error(`Not found: ${file}`);
      return;
    }
    await fs.promises.rm(file, { recursive: Boolean(options?.recursive) });
  },
  async getChildren(dir: string) {
    if (!fs.existsSync(dir)) return [];
    return (await fs.promises.readdir(dir)).map((name) => path.join(dir, name));
  },
  async copy(from: string, to: string) {
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await fs.promises.cp(from, to, { recursive: true });
  },
  async move(from: string, to: string) {
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await fs.promises.rename(from, to);
  },
  async stat(file: string) {
    const info = await fs.promises.stat(file);
    return {
      size: info.size,
      type: info.isDirectory() ? "directory" : "regular",
      lastModified: Math.floor(info.mtimeMs),
      creationTime: Math.floor(info.birthtimeMs),
      permissions: info.mode & 0o777,
    };
  },
  async setPermissions(file: string, permissions: number) {
    await fs.promises.chmod(file, permissions);
  },
};

const PathUtils = {
  join: (...parts: string[]) => path.join(...parts),
  parent: (file: string) => path.dirname(file),
  filename: (file: string) => path.basename(file),
  normalize: (file: string) => path.normalize(file),
  isAbsolute: (file: string) => path.isAbsolute(file),
};

// ---------------------------------------------------------------------------
// The Gecko worker, run in this thread
// ---------------------------------------------------------------------------

type WorkerHandler = (event: { data: unknown }) => Promise<void> | void;
let workerTime = 0;
let workerCpu = 0;
/** Marks the sync worker's work, across its awaits. */
const inWorker = new AsyncLocalStorage<boolean>();
let sliceStart: number | null = null;
let sliceStartCpu = 0;
/** Times every piece of the worker's work that runs (timeWorker). */
const workerSlices = createHook({
  before() {
    if (!inWorker.getStore()) return;
    sliceStart = performance.now();
    sliceStartCpu = threadCpuMs();
  },
  after() {
    if (sliceStart === null) return;
    workerTime += performance.now() - sliceStart;
    workerCpu += threadCpuMs() - sliceStartCpu;
    sliceStart = null;
  },
});

/** Starts or stops timing the sync worker's work (workerMs). */
export function timeWorker(on: boolean): void {
  if (on) workerSlices.enable();
  else workerSlices.disable();
}

/**
 * Milliseconds spent so far on work that Zotero runs on threads of its own:
 * the sync worker's, and database statements.
 */
export function workerMs(): number {
  return workerTime + offThreadTime;
}

/**
 * The CPU part of workerMs: subtracted from this thread's CPU time, as
 * workerMs is from its time, so a stall's CPU time is the sync code's.
 */
export function workerCpuMs(): number {
  return workerCpu + offThreadCpu;
}
let workerHandler: WorkerHandler | null = null;
let activeWorker: FakeWorker | null = null;
/** Answers from the worker go to the client that sent the request. */
function makeActive(worker: FakeWorker): void {
  activeWorker = worker;
}

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private stopped = false;
  constructor() {
    makeActive(this);
  }
  postMessage(message: unknown): void {
    // A real worker gets a copy, never the caller's objects. As in Gecko,
    // the sender writes the copy and the worker's thread reads it.
    const written = v8.serialize(message);
    setImmediate(() => {
      if (this.stopped || !workerHandler) return;
      makeActive(this);
      // Time a real worker would spend on its own thread (reading the
      // message, and its synchronous part: packing, hashing), so the speed
      // test can leave it out.
      const start = performance.now();
      const startCpu = threadCpuMs();
      inWorker.run(
        true,
        () => void workerHandler!({ data: v8.deserialize(written) }),
      );
      workerTime += performance.now() - start;
      workerCpu += threadCpuMs() - startCpu;
    });
  }
  terminate(): void {
    this.stopped = true;
  }
  deliver(message: unknown): void {
    if (this.stopped) return;
    // Written on the worker's thread, read on the main thread.
    const written = v8.serialize(message);
    setImmediate(() => this.onmessage?.({ data: v8.deserialize(written) }));
  }
}

export async function loadSyncWorker(): Promise<void> {
  const scope = globalThis as unknown as {
    onmessage: WorkerHandler | null;
    postMessage: (message: unknown) => void;
  };
  scope.postMessage = (message) => activeWorker?.deliver(message);
  await import("../../../src/services/sync/syncWorker");
  workerHandler = scope.onmessage;
  if (!workerHandler) throw new Error("syncWorker.ts set no message handler");
}

// ---------------------------------------------------------------------------
// Timers: long timers (scheduled cycles, retries) wait for the test
// ---------------------------------------------------------------------------

type HeldTimer = { id: number; fn: () => void; delay: number };
const heldTimers = new Map<number, HeldTimer>();
let nextTimerId = 1;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
/** Delays at or above this are held for the test instead of run. */
const HOLD_DELAY_MS = 500;

function installTimers(): void {
  globalThis.setTimeout = ((fn: () => void, delay = 0, ...args: unknown[]) => {
    if (Number(delay) >= HOLD_DELAY_MS) {
      const id = nextTimerId++;
      heldTimers.set(id, {
        id,
        fn: () => fn(...(args as [])),
        delay: Number(delay),
      });
      return { held: id, unref() {}, ref() {}, hasRef: () => false } as never;
    }
    return realSetTimeout(fn, delay, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle: unknown) => {
    const held = (handle as { held?: number } | null)?.held;
    if (held) heldTimers.delete(held);
    else realClearTimeout(handle as never);
  }) as typeof clearTimeout;
}

export function heldTimerCount(): number {
  return heldTimers.size;
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

const prefs = new Map<string, unknown>();
export const logs: LogEntry[] = [];

export function installZoteroStandIn(options: StandInOptions): void {
  fs.mkdirSync(options.root, { recursive: true });
  storageRoot = path.join(options.root, "storage");
  fs.mkdirSync(storageRoot, { recursive: true });
  fs.mkdirSync(path.join(options.root, "tmp"), { recursive: true });
  library = {
    items: new Map(),
    collections: new Map(),
    nextId: 1,
    dirty: new Set(),
    lastSync: null,
    version: 0,
  };
  // On disk, so a computer that stops dead keeps what it committed.
  const { DB } = makeDb(path.join(options.root, "zotero.sqlite"));
  installRandom(`${options.seed ?? 0}:${options.name}:${options.boot ?? 0}`);
  installClock();
  installTimers();
  stateFile = path.join(options.root, "state.json");
  loadState();

  prefs.set("sync.server.username", "test-user");
  prefs.set("sync.storage.enabled", true);
  prefs.set(
    "sync.storage.downloadMode.personal",
    options.downloadMode === "on-demand" ? "on-demand" : "on-sync",
  );
  prefs.set("sync.autoSync", false);

  const anything: any = new Proxy(function () {}, {
    get: (_t, key) => (key === Symbol.toPrimitive ? () => "" : anything),
    apply: () => anything,
  });

  const Zotero: Record<string, unknown> = {
    DB,
    // IOUtils uses the host file system, including its permission model.
    isMac: process.platform === "darwin",
    isWin: process.platform === "win32",
    isLinux: process.platform === "linux",
    version: "7.0.0",
    Profile: { dir: path.join(options.root, "profile") },
    DataDirectory: { dir: options.root },
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: unknown) => {
        prefs.set(key, value);
        saveState();
      },
      clear: (key: string) => {
        prefs.delete(key);
        saveState();
      },
    },
    debug: (text: unknown) => logs.push({ level: "debug", text: String(text) }),
    logError: (err: unknown) =>
      logs.push({ level: "error", text: String(err) }),
    getTempDirectory: () => ({ path: path.join(options.root, "tmp") }),
    getMainWindow: () => ({ Worker: FakeWorker }),
    Users: { getCurrentUserID: () => options.zoteroUserId },
    Libraries: {
      userLibraryID: 1,
      get userLibrary() {
        return {
          libraryID: 1,
          libraryType: "user",
          lastSync: library.lastSync,
          libraryVersion: library.version,
        };
      },
      getAll: () => [{ libraryID: 1, libraryType: "user", name: "My Library" }],
      get: (id: number) =>
        id === 1
          ? { libraryID: 1, libraryType: "user", name: "My Library" }
          : false,
      exists: (id: number) => id === 1,
    },
    Groups: {
      getGroupIDFromLibraryID: () => false,
      getLibraryIDFromGroupID: () => false,
      get: () => false,
    },
    Items: {
      get: (id: number | number[]) =>
        Array.isArray(id)
          ? id.map((one) => library.items.get(one)).filter(Boolean)
          : library.items.get(id) || false,
      getAsync: async (ids: number | number[]) =>
        Array.isArray(ids)
          ? ids.map((one) => library.items.get(one)).filter(Boolean)
          : library.items.get(ids) || false,
      getByLibraryAndKey: (_lib: number, key: string) =>
        itemByKey(key) || false,
      getIDFromLibraryAndKey: (_lib: number, key: string) =>
        itemByKey(key)?.id || false,
    },
    Item: FakeItem,
    Collection: FakeCollection,
    Collections: {
      get: (id: number) => library.collections.get(id) || false,
      getByLibrary: () => [...library.collections.values()],
      getByLibraryAndKey: (_lib: number, key: string) =>
        collectionByKey(key) || false,
      getIDFromLibraryAndKey: (_lib: number, key: string) =>
        collectionByKey(key)?.id || false,
    },
    Search: class {
      private conditions: [string, string, string][] = [];
      constructor(_init: unknown) {}
      addCondition(field: string, op: string, value: string) {
        this.conditions.push([field, op, value]);
      }
      async search(): Promise<number[]> {
        searchLog?.push(
          this.conditions.map((condition) => condition.join(" ")).join("; "),
        );
        // As Zotero: items in the trash are left out unless asked for.
        const withTrashed = this.conditions.some(
          ([field, , value]) => field === "deleted" && value === "true",
        );
        return [...library.items.values()]
          .filter((item) => withTrashed || !item.deleted)
          .filter((item) =>
            this.conditions.every(([field, op, value]) => {
              if (field === "deleted") return true;
              const actual =
                field === "itemType" ? item.itemType : item.getField(field);
              if (op === "is") return actual === value;
              if (op === "beginsWith") return actual.startsWith(value);
              return false;
            }),
          )
          .map((item) => item.id);
      }
    },
    Attachments: {
      async importFromFile(options: {
        file: string;
        collections?: number[];
        parentItemID?: number;
        title: string;
        fileBaseName: string;
        contentType?: string;
        moveFile?: boolean;
      }) {
        if (options.parentItemID && options.collections) {
          throw new Error(
            "parentItemID and collections cannot both be provided",
          );
        }
        const item = new FakeItem("attachment");
        item.key = newKey();
        item.setField("title", options.title);
        // As Zotero: the base name with the source file's extension.
        item.fileName = `${options.fileBaseName}${path.extname(options.file)}`;
        item.attachmentContentType = options.contentType || "";
        if (options.parentItemID) item.parentID = options.parentItemID;
        for (const id of options.collections || []) {
          const collection = library.collections.get(id);
          if (collection) item.collectionKeys.add(collection.key);
        }
        await item.saveTx();
        const target = item.getFilePath() as string;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (options.moveFile) fs.renameSync(options.file, target);
        else {
          fs.copyFileSync(options.file, target);
          stampWithClock(target);
        }
        item.attachmentSyncState = SYNC_STATE.TO_UPLOAD;
        saveState();
        return item;
      },
    },
    Sync: {
      Storage: {
        Local: {
          SYNC_STATE_TO_UPLOAD: SYNC_STATE.TO_UPLOAD,
          SYNC_STATE_TO_DOWNLOAD: SYNC_STATE.TO_DOWNLOAD,
          SYNC_STATE_IN_SYNC: SYNC_STATE.IN_SYNC,
          SYNC_STATE_FORCE_UPLOAD: SYNC_STATE.FORCE_UPLOAD,
          SYNC_STATE_FORCE_DOWNLOAD: SYNC_STATE.FORCE_DOWNLOAD,
          SYNC_STATE_IN_CONFLICT: SYNC_STATE.IN_CONFLICT,
        },
      },
      Runner: {
        async downloadFile(item: FakeItem) {
          const fetched = fetchFile ? await fetchFile(item.key) : null;
          if (fetched) {
            writeDownloaded(
              item,
              fetched.bytes,
              fetched.mtime,
              fetched.version,
            );
          }
        },
      },
    },
    Notifier: {
      registerObserver: () => "observer",
      unregisterObserver: () => {},
    },
    Promise: {
      delay: (ms: number) => new Promise((r) => realSetTimeout(r, ms)),
    },
    Utilities: { Internal: anything },
  };

  const g = globalThis as Record<string, unknown>;
  g.Zotero = Zotero;
  g.IOUtils = IOUtils;
  g.PathUtils = PathUtils;
  g.Services = {
    startup: {
      getStartupInfo() {
        throw new Error("no startup info in the harness");
      },
    },
    prefs: {
      PREF_INVALID: 0,
      PREF_STRING: 32,
      PREF_INT: 64,
      PREF_BOOL: 128,
      prefHasUserValue: (key: string) => prefs.has(key),
      getPrefType(key: string) {
        const value = prefs.get(key);
        if (typeof value === "string") return 32;
        if (typeof value === "number") return 64;
        if (typeof value === "boolean") return 128;
        return 0;
      },
    },
  };
  g.Components = anything;
  g.ChromeUtils = anything;
  g.ztoolkit = {
    getGlobal: (name: string) => g[name],
    log: (...args: unknown[]) =>
      logs.push({ level: "log", text: args.map(String).join(" ") }),
  };
  g.addon = {
    data: {
      config: {
        addonRef: "llmforzotero",
        prefsPrefix: "extensions.zotero.llmforzotero",
      },
    },
  };
  g.__env__ = "test";
}

export function setPref(key: string, value: unknown): void {
  prefs.set(key, value);
}
export function getPref(key: string): unknown {
  return prefs.get(key);
}
