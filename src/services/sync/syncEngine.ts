/**
 * Multi-device sync: one cycle reads the other computers' files, merges them
 * into this computer's data, and writes this computer's own file.
 *
 * Rules from the design (tmp/sync-design/sync-design-v2.2.md):
 * - Each computer writes only its own file. Before each write it checks that
 *   the file is not in the trash and still holds the bytes it last wrote;
 *   otherwise another copy of this profile writes as this computer, so it
 *   takes a new computer ID and a new file (nothing is lost: the local data
 *   is the real copy).
 * - Every incoming file is checked in full before anything is applied; a
 *   file from another Zotero account or a newer format is never applied.
 * - Local data that a merge overwrites or removes is backed up first.
 * - Nothing new means no write and no upload.
 */
import { backupsToRemove, type BackupSize } from "./backupRetention";
import { version as pluginVersion } from "../../../package.json";
import { appLogger } from "../../core/logging";
import {
  ensureDir,
  getIOUtils,
  writeFileBytes,
  readFileBytes,
} from "../../utils/geckoFs";
import { jsonTextPieces } from "../../utils/jsonWithTurns";
import { yieldWhenBusy } from "../../utils/mainThreadTurns";
import {
  findAttachmentBlobPath,
  persistAttachmentBlob,
} from "../attachmentStorage";
import {
  prefHasUserValue,
  readStringPref,
  writePref,
  getZoteroPrefs,
  prefKey,
} from "../../utils/pluginPrefs";
import {
  joinRecordPieces,
  SYNC_PACKAGE_FORMAT,
  SYNC_PACKAGE_KIND,
  type SyncPackageHeader,
} from "./syncPackage";
import {
  newerSyncDataVersionRanHere,
  noteSyncDataVersion,
} from "./syncDataVersion";
import {
  hashTextInWorker,
  hashTextPiecesInWorker,
  packSyncFileInWorker,
  findNamesInSyncFileInWorker,
  readSyncFileInWorker,
  saveFileInWorker,
  writeTextInWorker,
  type PackSection,
} from "./syncWorkerClient";
import {
  chatPictureSource,
  chatPicturesWaitForUpload,
  fetchChatPictures,
  forgetChatPictures,
  namedChatPictures,
  settleChatPictures,
} from "./chatPictures";
import type { ReadResult } from "./syncWorker";
import {
  compareVersions,
  differsAtSameVersion,
  forgetLocalSyncRecords,
  knownSyncRecordIds,
  loadLocalSyncRecords,
  loadQueuedUserDeletions,
  queueUserDeletions,
  saveLocalSyncRecords,
  type QueuedDeletion,
  type LocalSyncRecord,
  type SyncRecord,
} from "./syncRecords";
import {
  hashSyncData,
  planSectionMerge,
  recordsAfterMove,
  refreshLocalRecords,
  userDeletionRecords,
  type PeerRecords,
  type SectionMergePlan,
} from "./syncMerge";
import {
  getSyncSections,
  SyncSectionBusyError,
  type LocalSyncSnapshot,
  type NamedSyncFile,
  type SyncChange,
  type SyncSection,
  type SyncSectionContext,
} from "./syncSection";
import {
  computerNameFromSyncTitle,
  createSyncItem,
  downloadSyncItemFile,
  ensureSyncCollection,
  getSyncItemByKey,
  getZoteroSyncReadiness,
  hasZoteroSyncedLibrary,
  listSyncItems,
  markSyncItemRewritten,
  newSyncFileTempPath,
  restoreSyncItem,
  syncAttachmentTitle,
  syncFileStamp,
  syncItemFilePath,
  syncItemRewritePath,
  syncItemNeedsDownload,
  syncItemWaitsForUpload,
  trashSyncItem,
} from "./zoteroSyncFiles";

// ---------------------------------------------------------------------------
// Local state (all per computer, never synced)
// ---------------------------------------------------------------------------

type OwnFileState = {
  itemKey: string;
  collectionKey: string;
  revision: number;
  /** SHA-256 of the bytes this computer last wrote. */
  checksum: string;
  /**
   * Hash of what was last written, made from the records' own hashes, to
   * skip unchanged writes without reading or packing anything.
   */
  contentHash: string;
  zoteroUserId: number;
  sizeBytes: number;
  writtenAt: number;
  /**
   * Size and modified time of the file as last written or checked. While
   * they are the same, the file still holds those bytes and is not read.
   */
  stamp?: string;
  /**
   * The file format of that write. A file written in another format (by a
   * newer plugin, before this one was installed again) is read, never
   * taken on its stamp: this version must not write over it.
   */
  format?: number;
  /**
   * Checksums of this computer's last writes of the file, newest first: a
   * file under this computer's ID with none of them was written by a copy
   * of this profile, whatever its revision.
   */
  recent?: string[];
};

/** How many of this computer's own writes are remembered (recent). */
const RECENT_OWN_WRITES = 20;

type PeerState = {
  itemKey: string;
  computerId: string;
  name: string;
  revision: number;
  checksum: string;
  writtenAt: number;
  /** Why the file was not applied, when it was not. */
  problem?: string;
  /**
   * The sections this plugin had when it applied the file, and whether API
   * keys were synced then. A plugin update that adds a section, or ticking
   * API keys, reads the file again, for the records skipped before.
   */
  sections?: string;
  /**
   * Some of its records wait for data here that could not be read (a chat
   * being deleted, for example): the file is read again next cycle.
   */
  waiting?: boolean;
  /**
   * Size and modified time of the file when it was last read. Zotero gives
   * every downloaded version the writer's time, so the same stamp means
   * the same file, and it is not read again.
   */
  stamp?: string;
  /** The plugin version that read it; an update reads it again. */
  plugin?: string;
};

function sectionsSignature(): string {
  const sections = getSyncSections()
    .map((section) => section.id)
    .sort()
    .join(",");
  return isSyncApiKeysEnabled() ? `${sections};keys` : sections;
}

function readJsonPref<T>(key: string): T | null {
  const raw = readStringPref(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function isSyncEnabled(): boolean {
  return getZoteroPrefs()?.get?.(prefKey("syncEnabled"), true) === true;
}

export function isSyncDataEnabled(): boolean {
  return getZoteroPrefs()?.get?.(prefKey("syncData"), true) !== false;
}

/** API keys travel only when the user chose so (off unless saved on). */
export function isSyncApiKeysEnabled(): boolean {
  return getZoteroPrefs()?.get?.(prefKey("syncIncludeApiKeys"), true) === true;
}

function getOwnFileState(): OwnFileState | null {
  return readJsonPref<OwnFileState>("syncOwnFile");
}

function setOwnFileState(state: OwnFileState | null): void {
  writePref("syncOwnFile", state ? JSON.stringify(state) : "");
}

/**
 * The pictures file of the first format 2 builds ("Sync files"), kept only
 * until its pictures are published as items (retireLegacyFilesItem).
 */
const LEGACY_FILES_PREF = "syncOwnFilesFile";

/**
 * Forgets which sync items are this computer's (a copied profile, another
 * account): they belong to the other copy, or to the other library.
 */
function forgetOwnFiles(): void {
  setOwnFileState(null);
  writePref(LEGACY_FILES_PREF, "");
  forgetChatPictures();
}

function ownSyncItem(): Zotero.Item | null {
  const own = getOwnFileState();
  return own ? getSyncItemByKey(own.itemKey) : null;
}

/** Moves this computer's old pictures file to the trash, once. */
async function retireLegacyFilesItem(): Promise<void> {
  const legacy = readJsonPref<{ itemKey?: string }>(LEGACY_FILES_PREF);
  if (!legacy) return;
  const item = getSyncItemByKey(legacy.itemKey || "");
  if (item && !item.deleted) await trashSyncItem(item);
  writePref(LEGACY_FILES_PREF, "");
}

function getPeerStates(): Record<string, PeerState> {
  return readJsonPref<Record<string, PeerState>>("syncPeers") || {};
}

function setPeerStates(peers: Record<string, PeerState>): void {
  writePref("syncPeers", JSON.stringify(peers));
}

/**
 * When the user last changed each synced setting on this computer, recorded
 * as it happens, also while sync is off. A record is stamped with this time,
 * not the later moment a sync cycle notices the change, so an edit made
 * earlier does not beat a newer one made elsewhere.
 */
export function recordPrefChange(name: string, at: number): void {
  const times =
    readJsonPref<Record<string, number>>("syncPrefChangeTimes") || {};
  times[name] = at;
  writePref("syncPrefChangeTimes", JSON.stringify(times));
}

/** When the user last changed a setting here; undefined when not known. */
export function prefChangedAt(name: string): number | undefined {
  const at = readJsonPref<Record<string, number>>("syncPrefChangeTimes")?.[
    name
  ];
  return typeof at === "number" ? at : undefined;
}

/** The latest known change time of several settings; undefined if none. */
export function prefsChangedAt(names: readonly string[]): number | undefined {
  const times = names
    .map((name) => prefChangedAt(name))
    .filter((at): at is number => at !== undefined);
  return times.length ? Math.max(...times) : undefined;
}

function getSectionLocations(): Record<string, string> {
  return readJsonPref<Record<string, string>>("syncSectionLocations") || {};
}

function setSectionLocations(locations: Record<string, string>): void {
  writePref("syncSectionLocations", JSON.stringify(locations));
}

/**
 * Why sync waits: this computer's file is in the trash, Zotero is signed in
 * to another account, or a newer plugin ran here ("newer-data", see
 * syncDataVersion; it ends by itself once that version runs again).
 */
export type SyncPauseReason = "trashed" | "account" | "newer-data";

function getPauseReason(): SyncPauseReason | null {
  const value = readStringPref("syncPaused");
  return value === "trashed" || value === "account" ? value : null;
}

function setPauseReason(reason: SyncPauseReason | null): void {
  writePref("syncPaused", reason || "");
}

/**
 * Whether this computer's own file, which no longer holds what was last
 * written here, was written by a copy of this profile: a readable file
 * under this computer's ID with the revision last written here or a later
 * one (two copies may each write the next revision). A newer file format
 * cannot be read, and only a newer plugin running as this computer writes
 * one, so it counts as a copy too.
 */
function writtenByCopy(
  read: Extract<ReadResult, { same: false }>,
  state: OwnFileState,
): boolean {
  const { parsed } = read;
  if (!parsed.ok) return parsed.problem.kind === "newer-format";
  const { header } = parsed;
  if (header.computerId !== getComputerId()) return false;
  // Before the list was kept: a copy writes the next revision.
  if (!state.recent) return header.revision >= state.revision;
  return (
    read.checksum !== state.checksum && !state.recent.includes(read.checksum)
  );
}

function newComputerId(): string {
  return crypto.randomUUID();
}

/** This computer's sync ID, made on first use. */
export function getComputerId(): string {
  let id = readStringPref("syncComputerId");
  if (!id) {
    id = newComputerId();
    writePref("syncComputerId", id);
  }
  return id;
}

/** The computer's network name without ".local", or a plain fallback. */
function systemComputerName(): string {
  try {
    const dns = (
      Components.classes as unknown as Record<
        string,
        { getService: (iface: unknown) => { myHostName?: string } }
      >
    )["@mozilla.org/network/dns-service;1"].getService(
      Components.interfaces.nsIDNSService,
    );
    const host = String(dns.myHostName || "")
      .replace(/\.(local|lan|home|localdomain)$/i, "")
      .trim();
    if (host) return host;
  } catch {
    /* */
  }
  return Zotero.isMac
    ? "Mac"
    : Zotero.isWin
      ? "Windows PC"
      : Zotero.isLinux
        ? "Linux PC"
        : "Computer";
}

export function getComputerName(): string {
  let name = readStringPref("syncComputerName");
  if (!name) {
    name = systemComputerName();
    writePref("syncComputerName", name);
  }
  return name;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export type SyncComputer = {
  id: string;
  name: string;
  self: boolean;
  /** When its file was last written; for this computer, last write. */
  writtenAt: number;
  sizeBytes?: number;
  problem?: string;
};

export type SyncStatus =
  | { state: "off" }
  | { state: "not-ready"; reason: "not-signed-in" | "file-sync-off" }
  | { state: "paused"; reason: SyncPauseReason }
  | { state: "problem"; message: string }
  /** A new computer: Zotero has not yet synced the library here. */
  | { state: "first-sync" }
  | { state: "waiting"; at: number }
  | { state: "synced"; at: number };

type LastResult = { at: number; ok: boolean; message?: string };

function setLastResult(result: LastResult): void {
  writePref("syncLastResult", JSON.stringify(result));
}

const statusListeners = new Set<() => void>();

/** Called whenever the status may have changed. */
export function onSyncStatusChanged(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function notifyStatus(): void {
  for (const listener of statusListeners) {
    try {
      listener();
    } catch (err) {
      appLogger.warn("LLM sync: status listener failed", err);
    }
  }
}

export function getSyncStatus(): SyncStatus {
  // Readiness comes first: while Zotero sync is not set up, sync cannot be
  // turned on, so the panel shows how to set it up with the switch disabled
  // rather than a switch that turns on into a warning.
  const readiness = getZoteroSyncReadiness();
  if (!readiness.ready) return { state: "not-ready", reason: readiness.reason };
  if (!isSyncEnabled()) return { state: "off" };
  if (newerSyncDataVersionRanHere()) {
    return { state: "paused", reason: "newer-data" };
  }
  const paused = getPauseReason();
  if (paused) return { state: "paused", reason: paused };
  const last = readJsonPref<LastResult>("syncLastResult");
  if (last && !last.ok) {
    return { state: "problem", message: last.message || "" };
  }
  const own = getOwnFileState();
  if (!own && !hasZoteroSyncedLibrary()) return { state: "first-sync" };
  const at = last?.at || own?.writtenAt || 0;
  const ownItem = ownSyncItem();
  if (
    !readiness.autoSync ||
    (ownItem && syncItemWaitsForUpload(ownItem)) ||
    chatPicturesWaitForUpload()
  ) {
    return { state: "waiting", at };
  }
  return { state: "synced", at };
}

export function getSyncComputers(): SyncComputer[] {
  const own = getOwnFileState();
  const computers: SyncComputer[] = [
    {
      id: getComputerId(),
      name: getComputerName(),
      self: true,
      writtenAt: own?.writtenAt || 0,
      sizeBytes: own?.sizeBytes,
    },
  ];
  // A computer listed under several files (older builds wrote two) is one
  // computer. Files in the trash (removed here or elsewhere) no longer
  // count.
  const byComputer = new Map<string, SyncComputer>();
  for (const peer of Object.values(getPeerStates())) {
    const item = getSyncItemByKey(peer.itemKey);
    if (!item || item.deleted) continue;
    const id = peerComputerId(peer);
    const known = byComputer.get(id);
    byComputer.set(id, {
      id,
      name: peer.name,
      self: false,
      writtenAt: Math.max(known?.writtenAt || 0, peer.writtenAt),
      problem: known?.problem || peer.problem,
    });
  }
  computers.push(...byComputer.values());
  return computers;
}

function peerComputerId(peer: PeerState): string {
  return peer.computerId || peer.itemKey;
}

/**
 * Moves another computer's sync files to the Zotero trash, for a computer
 * no longer in use. Returns their keys, for Undo. If that computer is
 * still in use, it finds its files in the trash and pauses, offering to
 * restore them (see the "trashed" pause).
 */
export async function removeSyncComputer(id: string): Promise<string[]> {
  if (!id || id === getComputerId()) return [];
  const own = new Set([ownSyncItem()?.key || ""]);
  const keys: string[] = [];
  for (const peer of Object.values(getPeerStates())) {
    if (peerComputerId(peer) !== id || own.has(peer.itemKey)) continue;
    const item = getSyncItemByKey(peer.itemKey);
    if (!item || item.deleted) continue;
    await trashSyncItem(item);
    keys.push(item.key);
  }
  notifyStatus();
  return keys;
}

/** Undoes removeSyncComputer: takes those files back out of the trash. */
export async function restoreSyncComputer(keys: string[]): Promise<void> {
  for (const key of keys) {
    const item = getSyncItemByKey(key);
    if (item?.deleted) await restoreSyncItem(item);
  }
  notifyStatus();
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

function backupsRoot(): string {
  return PathUtils.join(
    Zotero.DataDirectory.dir,
    "llm-for-zotero-sync",
    "backups",
  );
}

type SectionBackup = {
  section: string;
  /** The content before the change; null where there was none. */
  items: Record<string, unknown>;
};

/**
 * Saves the current local content of every record a merge will change. A
 * backup holding exactly what the newest one holds (a merge retried after
 * a busy chat, for example) is not written again.
 */
async function writeBackup(
  reason: string,
  entries: ReadonlyArray<{
    section: string;
    ids: string[];
    localData: ReadonlyMap<string, unknown>;
  }>,
): Promise<void> {
  // SectionBackup as text, in pieces with turns, never joined here: a
  // backup of a long chat is a long text.
  const texts: Array<[string, string[]]> = [];
  for (const entry of entries) {
    const pieces = [`{"section":${JSON.stringify(entry.section)},"items":{`];
    for (let index = 0; index < entry.ids.length; index++) {
      const id = entry.ids[index];
      const data = entry.localData.has(id) ? entry.localData.get(id) : null;
      pieces.push(`${index ? "," : ""}${JSON.stringify(id)}:`);
      for (const piece of await jsonTextPieces(data ?? null)) {
        pieces.push(piece);
      }
    }
    pieces.push("}}");
    texts.push([entry.section, pieces]);
  }
  // Hashed and written in the worker: encoding a long text here would
  // hold the window.
  const sectionHashes: string[] = [];
  for (const [section, pieces] of texts) {
    sectionHashes.push(`${section}:${await hashTextPiecesInWorker(pieces)}`);
  }
  const fingerprint = await hashTextInWorker(sectionHashes.join("\n"));
  const backups = await listSyncBackups();
  if (backups[0]?.fingerprint === fingerprint) return;
  const files = await keepBackupFiles(entries);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folder = PathUtils.join(backupsRoot(), stamp);
  await ensureDir(folder);
  for (const [section, pieces] of texts) {
    await writeTextInWorker(PathUtils.join(folder, `${section}.json`), pieces);
  }
  // Written last: a folder without it is not listed as a backup.
  await writeFileBytes(
    PathUtils.join(folder, "backup.json"),
    new TextEncoder().encode(
      JSON.stringify({
        reason,
        at: Date.now(),
        computer: getComputerName(),
        fingerprint,
        files,
      }),
    ),
  );
  await removeOldBackups(backups, folder, files);
}

function backupFilesFolder(): string {
  return PathUtils.join(backupsRoot(), "files");
}

/**
 * Copies the files (chat pictures) the backed-up records name into the
 * backups' own files folder, once for all backups: the picture store may
 * clean up a picture no chat holds any more, and the chat it was taken
 * from may be gone. Returns [hash, name] of each file kept.
 */
async function keepBackupFiles(
  entries: ReadonlyArray<{
    section: string;
    ids: string[];
    localData: ReadonlyMap<string, unknown>;
  }>,
): Promise<Array<[string, string]>> {
  const sections = getSyncSections();
  const hashes = new Set<string>();
  for (const entry of entries) {
    const section = sections.find((each) => each.id === entry.section);
    if (!section?.fileReferences) continue;
    for (const id of entry.ids) {
      const data = entry.localData.get(id);
      if (data === undefined || data === null) continue;
      await yieldWhenBusy();
      for (const hash of section.fileReferences(data)) hashes.add(hash);
    }
  }
  if (!hashes.size) return [];
  const folder = backupFilesFolder();
  await ensureDir(folder);
  const io = getIOUtils();
  const kept: Array<[string, string]> = [];
  for (const hash of hashes) {
    const source = await chatPictureSource(hash);
    const name =
      source && "path" in source
        ? PathUtils.filename(source.path)
        : `${hash.slice(0, 12)}.bin`;
    const out = PathUtils.join(folder, hash);
    // A file whose bytes are not here, or do not match their name, has
    // nothing to keep. One that cannot be copied stops the backup (and the
    // merge it is for): it is never written without a file it could keep.
    if (
      (await io?.exists?.(out)) ||
      (source && (await saveFileInWorker(source, hash, out)))
    ) {
      kept.push([hash, name]);
    } else {
      appLogger.warn(`LLM sync: file ${hash} is not here to keep in a backup`);
    }
  }
  return kept;
}

/** Bytes of the files directly in a folder; 0 where it cannot be read. */
async function folderBytes(folder: string): Promise<number> {
  const io = getIOUtils();
  let bytes = 0;
  try {
    for (const path of (await io?.getChildren?.(folder)) || []) {
      bytes += (await io?.stat?.(path))?.size || 0;
    }
  } catch {
    // An unreadable folder counts as empty: the age rule still applies.
  }
  return bytes;
}

/**
 * `backups` newest first, before the one just written (`newFolder`, which
 * keeps `newFiles`). Removes what backupsToRemove picks, then each kept
 * file no remaining backup names.
 */
async function removeOldBackups(
  backups: ReadonlyArray<SyncBackupInfo>,
  newFolder: string,
  newFiles: ReadonlyArray<[string, string]>,
): Promise<void> {
  const io = getIOUtils();
  const filesFolder = backupFilesFolder();
  // Each kept file counts once, for the newest backup naming it.
  const counted = new Set<string>();
  const sizeOf = async (
    folder: string,
    files: ReadonlyArray<[string, string]>,
  ): Promise<number> => {
    let bytes = await folderBytes(folder);
    for (const [hash] of files) {
      if (counted.has(hash)) continue;
      counted.add(hash);
      bytes += (await io?.stat?.(PathUtils.join(filesFolder, hash)))?.size || 0;
    }
    return bytes;
  };
  const newBytes = await sizeOf(newFolder, newFiles);
  const sizes: BackupSize[] = [];
  for (const backup of backups) {
    await yieldWhenBusy();
    sizes.push({
      at: backup.at,
      bytes: await sizeOf(backup.folder, backup.files || []),
    });
  }
  const remove = backupsToRemove(sizes, newBytes, Date.now());
  const named = new Set(newFiles.map(([hash]) => hash));
  for (const [index, backup] of backups.entries()) {
    if (!remove.has(index)) {
      for (const [hash] of backup.files || []) named.add(hash);
      continue;
    }
    try {
      await io?.remove?.(backup.folder, {
        recursive: true,
        ignoreAbsent: true,
      });
    } catch (err) {
      appLogger.warn(
        `LLM sync: could not remove old backup ${backup.folder}`,
        err,
      );
      for (const [hash] of backup.files || []) named.add(hash);
    }
  }
  try {
    if (!(await io?.exists?.(filesFolder))) return;
    for (const path of (await io?.getChildren?.(filesFolder)) || []) {
      if (named.has(PathUtils.filename(path))) continue;
      await io?.remove?.(path, { ignoreAbsent: true });
    }
  } catch (err) {
    appLogger.warn("LLM sync: could not clean up backup files", err);
  }
}

export type SyncBackupInfo = {
  folder: string;
  at: number;
  reason: string;
  /** Hash of the content, to skip writing the same backup twice. */
  fingerprint?: string;
  /** [hash, name] of the files it keeps in the backups' files folder. */
  files?: Array<[string, string]>;
};

export async function listSyncBackups(): Promise<SyncBackupInfo[]> {
  const root = backupsRoot();
  const io = (globalThis as { IOUtils?: typeof IOUtils }).IOUtils;
  if (!io || !(await io.exists(root))) return [];
  const backups: SyncBackupInfo[] = [];
  for (const folder of await io.getChildren(root)) {
    const bytes = await readFileBytes(PathUtils.join(folder, "backup.json"));
    if (!bytes) continue;
    try {
      const info = JSON.parse(new TextDecoder().decode(bytes));
      backups.push({
        folder,
        at: Number(info.at) || 0,
        reason: String(info.reason || ""),
        ...(typeof info.fingerprint === "string"
          ? { fingerprint: info.fingerprint }
          : {}),
        ...(Array.isArray(info.files) ? { files: info.files } : {}),
      });
    } catch {
      /* not a backup */
    }
  }
  return backups.sort((a, b) => b.at - a.at);
}

/**
 * Puts the content saved in a backup back in place. A later sync sends the
 * restored content to the other computers as a change made here.
 */
export async function restoreSyncBackup(folder: string): Promise<void> {
  await runExclusive(async () => {
    const context = buildContext({});
    const plans: Array<{ section: SyncSection; changes: SyncChange[] }> = [];
    for (const section of getSyncSections()) {
      const bytes = await readFileBytes(
        PathUtils.join(folder, `${section.id}.json`),
      );
      if (!bytes) continue;
      const backup = JSON.parse(
        new TextDecoder().decode(bytes),
      ) as SectionBackup;
      const changes: SyncChange[] = [];
      for (const [id, data] of Object.entries(backup.items)) {
        if (data === null) {
          changes.push({ kind: "delete", id, fromComputer: "backup" });
        } else if (section.isValidData(id, data)) {
          changes.push({ kind: "write", id, data, fromComputer: "backup" });
        }
      }
      if (changes.length) plans.push({ section, changes });
    }
    // What the restore replaces is itself kept, so a restore can be undone.
    const current: Array<Parameters<typeof writeBackup>[1][number]> = [];
    for (const { section, changes } of plans) {
      const snapshot = await section.readLocal(context);
      const localData = new Map<string, unknown>();
      for (const [id, item] of snapshot.items) localData.set(id, item.data);
      current.push({
        section: section.id,
        ids: changes.map((change) => change.id),
        localData,
      });
    }
    // The pictures its chats name go back into the picture store first
    // (before the backup below, whose clean-up could drop them).
    const info = (await listSyncBackups()).find(
      (backup) => backup.folder === folder,
    );
    for (const [hash, name] of info?.files || []) {
      if (await findAttachmentBlobPath(hash)) continue;
      const bytes = await readFileBytes(
        PathUtils.join(backupFilesFolder(), hash),
      );
      if (bytes) {
        await persistAttachmentBlob(name, bytes);
      } else {
        appLogger.warn(`LLM sync: backup file ${hash} is missing`);
      }
    }
    try {
      if (current.length) {
        await writeBackup("before restoring a backup", current);
      }
      for (const { section, changes } of plans) {
        await section.apply(changes, [], context);
        // What the restore removed is the user's deletion, made here: it
        // travels like one, or the other computers keep it for good.
        await recordUserDeletion(
          section.id,
          changes
            .filter((change) => change.kind === "delete")
            .map((change) => change.id),
        );
      }
    } finally {
      for (const section of getSyncSections()) section.afterCycle?.();
    }
  });
  scheduleSync("backup restored");
}

// ---------------------------------------------------------------------------
// The cycle
// ---------------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task);
  chain = next.catch(() => undefined);
  return next;
}

function buildContext(names: Record<string, string>): SyncSectionContext {
  const peers = getPeerStates();
  return {
    computerId: getComputerId(),
    computerName: (id) =>
      names[id] ||
      Object.values(peers).find((peer) => peer.computerId === id)?.name ||
      (id === getComputerId() ? getComputerName() : "another computer"),
    includeApiKeys: isSyncApiKeysEnabled(),
  };
}

type IncomingFile = {
  itemKey: string;
  path: string;
  stamp: string;
  header: SyncPackageHeader;
  checksum: string;
  sections: Map<string, SyncRecord[]>;
};

/**
 * Reads the other computers' files that changed since they were last
 * applied. Asks Zotero for files it has not downloaded in "as needed" mode.
 * `othersListed`: whether any other computer's file is in the library, read
 * now or not (unchanged, not downloaded yet, damaged).
 */
async function readChangedPeerFiles(
  ownItemKeys: ReadonlySet<string>,
  userId: number,
  downloadOnDemand: boolean,
  peers: Record<string, PeerState>,
  readAll: boolean,
): Promise<{ files: IncomingFile[]; othersListed: boolean }> {
  const incoming: IncomingFile[] = [];
  const items = (await listSyncItems()).filter(
    (item) => !ownItemKeys.has(item.key),
  );
  for (const item of items) {
    if (downloadOnDemand && syncItemNeedsDownload(item)) {
      try {
        await downloadSyncItemFile(item);
      } catch (err) {
        appLogger.warn(`LLM sync: download of ${item.key} failed`, err);
      }
    }
    const path = await syncItemFilePath(item);
    if (!path) continue;
    let stamp: string;
    try {
      stamp = await syncFileStamp(path);
    } catch {
      continue;
    }
    if (!stamp) continue;
    const known = peers[item.key];
    // Read again only what may have changed: a new version of the file, a
    // plugin update, or records that waited for data here.
    const settled =
      !readAll &&
      known &&
      !known.waiting &&
      known.sections === sectionsSignature() &&
      known.plugin === pluginVersion;
    if (settled && known.stamp === stamp) continue;
    let read: ReadResult;
    try {
      read = await readSyncFileInWorker(path, {
        known: settled && !known.problem ? known.checksum : undefined,
      });
    } catch (err) {
      appLogger.warn(`LLM sync: could not read file ${item.key}`, err);
      continue;
    }
    const checksum = read.checksum;
    if (read.same) {
      peers[item.key] = { ...known!, stamp };
      continue;
    }
    const parsed = read.parsed;
    if (!parsed.ok) {
      const problem =
        parsed.problem.kind === "newer-format"
          ? "made by a newer version of the plugin; update the plugin here"
          : parsed.problem.kind === "older-format"
            ? "made by an older version of the plugin; update the plugin on that computer"
            : `damaged (${parsed.problem.detail})`;
      peers[item.key] = {
        ...(known || {
          itemKey: item.key,
          computerId: "",
          name: String(item.getField("title") || ""),
          revision: 0,
          writtenAt: 0,
        }),
        ...(parsed.problem.kind === "older-format"
          ? {
              computerId: parsed.problem.computerId,
              name: parsed.problem.computerName,
            }
          : {}),
        checksum,
        problem,
        stamp,
        sections: sectionsSignature(),
        plugin: pluginVersion,
      };
      appLogger.warn(`LLM sync: file ${item.key} not applied: ${problem}`);
      continue;
    }
    const header = parsed.header;
    if (header.zoteroUserId !== userId) {
      appLogger.warn(
        `LLM sync: file ${item.key} belongs to another Zotero account; ignored`,
      );
      continue;
    }
    if (header.computerId === getComputerId()) continue;
    // Each record as an object, giving Zotero turns between records and
    // between the pieces of a large one.
    const sections = new Map<string, SyncRecord[]>();
    for (const [sectionId, texts] of parsed.sections) {
      const records: SyncRecord[] = [];
      for (const text of texts) {
        await yieldWhenBusy();
        records.push(
          (await joinRecordPieces(text, yieldWhenBusy)) as SyncRecord,
        );
      }
      sections.set(sectionId, records);
    }
    incoming.push({
      itemKey: item.key,
      path,
      stamp,
      header,
      checksum,
      sections,
    });
  }
  return { files: incoming, othersListed: items.length > 0 };
}

type SectionWork = {
  section: SyncSection;
  snapshot: LocalSyncSnapshot;
  records: Map<string, LocalSyncRecord>;
  changedRecords: LocalSyncRecord[];
  /** Records dropped because their data moved away (recordsAfterMove). */
  forgotten: string[];
  localData: Map<string, unknown>;
  plan: SectionMergePlan;
};

/**
 * Whether the sync choices the cycle runs under still hold: data sync on,
 * and API keys included exactly when the cycle began with them. A change
 * schedules its own cycle (setSyncChoice).
 */
function choicesStillHold(context: SyncSectionContext): boolean {
  return (
    isSyncEnabled() &&
    isSyncDataEnabled() &&
    isSyncApiKeysEnabled() === context.includeApiKeys
  );
}

/**
 * Whether an item the merge replaces or copies differs now from the read
 * the merge was made from.
 */
async function changedSinceRead(
  entry: SectionWork,
  names: Record<string, string>,
): Promise<boolean> {
  const again = await entry.section.readLocal(buildContext(names));
  for (const id of [
    ...entry.plan.changes.map((change) => change.id),
    ...entry.plan.copies.map((copy) => copy.id),
  ]) {
    const before = entry.snapshot.items.get(id);
    const now = again.items.get(id);
    if (
      Boolean(before) !== Boolean(now) ||
      entry.snapshot.present?.has(id) !== again.present?.has(id) ||
      (before &&
        now &&
        (before.hash ?? (await hashSyncData(before.data))) !==
          (now.hash ?? (await hashSyncData(now.data))))
    ) {
      return true;
    }
  }
  return false;
}

async function runCycle(reason: string): Promise<void> {
  if (!isSyncEnabled() || !isSyncDataEnabled()) return;
  // An older plugin than one that ran here reads nothing and writes
  // nothing: what it cannot read would be left out of what it sends.
  await noteSyncDataVersion();
  if (newerSyncDataVersionRanHere()) {
    notifyStatus();
    return;
  }
  const readiness = getZoteroSyncReadiness();
  if (!readiness.ready) {
    notifyStatus();
    return;
  }
  await recordQueuedDeletions();
  if (getPauseReason()) {
    notifyStatus();
    return;
  }
  let own = getOwnFileState();
  // Before Zotero's first sync of this library nothing is known about the
  // other computers: this computer's data would be recorded as if it were
  // the only one, and win over theirs.
  if (!own && !hasZoteroSyncedLibrary()) {
    notifyStatus();
    return;
  }
  if (own?.zoteroUserId && own.zoteroUserId !== readiness.userId) {
    setPauseReason("account");
    notifyStatus();
    return;
  }

  // This computer's own file: in the trash means pause. Holding a newer
  // file under this computer's ID that it did not write means a copied
  // profile writes as this computer: that file then belongs to the other
  // copy and is read like any other. Any other bytes it did not write
  // (damage, an older copy) are replaced by a fresh write.
  let ownItem: Zotero.Item | null = own ? getSyncItemByKey(own.itemKey) : null;
  if (own && ownItem) {
    const state = own;
    const item = ownItem;
    if (item.deleted) {
      setPauseReason("trashed");
      notifyStatus();
      return;
    }
    if (readiness.downloadOnDemand && syncItemNeedsDownload(item)) {
      await downloadSyncItemFile(item).catch(() => undefined);
    }
    const path = await syncItemFilePath(item);
    const stamp = path ? await syncFileStamp(path).catch(() => "") : "";
    if (!path || !stamp) {
      // Not here yet: wait for Zotero to fetch it, since a copy of this
      // profile may have written it (see writtenByCopy).
      if (syncItemNeedsDownload(item)) {
        notifyStatus();
        return;
      }
      // Gone from the storage folder: write it again this cycle.
      own = { ...state, contentHash: "" };
    } else if (
      // The same size and time as when written or last checked, by this
      // format: the same file.
      stamp !== state.stamp ||
      state.format !== SYNC_PACKAGE_FORMAT
    ) {
      // Written in another format: its header says by whom, whatever bytes
      // were remembered with it.
      const sameFormat = state.format === SYNC_PACKAGE_FORMAT;
      const read = await readSyncFileInWorker(path, {
        ...(sameFormat ? { known: state.checksum } : {}),
        headerOnly: true,
      });
      if (
        read.same ||
        (read.parsed.ok &&
          read.parsed.header.format === SYNC_PACKAGE_FORMAT &&
          read.checksum === state.checksum)
      ) {
        own = { ...state, stamp, format: SYNC_PACKAGE_FORMAT };
        setOwnFileState(own);
      } else if (!writtenByCopy(read, state)) {
        appLogger.warn(
          "LLM sync: this computer's file does not hold what it wrote; writing it again",
        );
        own = { ...state, contentHash: "", stamp };
      } else {
        appLogger.warn(
          "LLM sync: this computer's file holds data it did not write; taking a new computer ID",
        );
        writePref("syncComputerId", newComputerId());
        writePref(
          "syncCloneNotice",
          JSON.stringify({ at: Date.now(), previousItemKey: item.key }),
        );
        forgetOwnFiles();
        own = null;
        ownItem = null;
      }
    }
  }

  // This computer's data first: a section whose data moved needs every
  // other computer's file again, also the ones already applied.
  const sections = getSyncSections();
  const locations = getSectionLocations();
  const snapshots = new Map<string, LocalSyncSnapshot>();
  const moved = new Set<string>();
  for (const section of sections) {
    const snapshot = await section.readLocal(buildContext({}));
    snapshots.set(section.id, snapshot);
    if (
      snapshot.location !== undefined &&
      locations[section.id] !== undefined &&
      locations[section.id] !== snapshot.location
    ) {
      moved.add(section.id);
    }
  }

  const peers = getPeerStates();
  const { files: incoming, othersListed } = await readChangedPeerFiles(
    new Set(own?.itemKey ? [own.itemKey] : []),
    readiness.userId,
    readiness.downloadOnDemand,
    peers,
    moved.size > 0,
  );
  const names: Record<string, string> = {};
  for (const file of incoming) {
    names[file.header.computerId] = file.header.computerName;
  }
  // Check every incoming record before anything is applied. A record this
  // version does not know (a setting a newer version added) is left out and
  // the rest of the file applies; an updated plugin reads the file again
  // and takes the record then. Any other record that cannot be used (bad
  // content) means the file is damaged: nothing in it is applied.
  const skipped = new Map<string, string>();
  const accepted: IncomingFile[] = [];
  const storedBySection = new Map<string, Map<string, LocalSyncRecord>>();
  const isNewerHere = async (section: SyncSection, record: SyncRecord) => {
    let stored = storedBySection.get(section.id);
    if (!stored) {
      stored = await loadLocalSyncRecords(section.id);
      storedBySection.set(section.id, stored);
    }
    // Moved data is compared afresh (recordsAfterMove): check it all.
    if (moved.has(section.id)) return true;
    const known = stored.get(record.id);
    if (!known) return true;
    const order = compareVersions(record.vv, known.vv);
    if (order === "same") {
      // Changed apart under one computer ID: decided like a conflict.
      return differsAtSameVersion(record, {
        ...record,
        h: known.hash,
        deleted: known.deleted ? true : undefined,
      });
    }
    return order === "newer" || order === "conflict";
  };
  for (const file of incoming) {
    const sectionsOk = new Map<string, SyncRecord[]>();
    let damage = "";
    for (const section of sections) {
      const records: SyncRecord[] = [];
      for (const record of file.sections.get(section.id) || []) {
        await yieldWhenBusy();
        if (record.deleted) {
          records.push(record);
          continue;
        }
        // A check that throws on what another computer sent counts the
        // record as unusable (the file is damaged); it never stops the cycle.
        let known: boolean;
        try {
          known =
            !section.isKnownRecord ||
            section.isKnownRecord(record.id, record.data);
        } catch {
          known = true;
        }
        if (!known) {
          if (!skipped.has(file.itemKey)) {
            skipped.set(
              file.itemKey,
              `holds content this plugin cannot use yet (${section.id}: ${record.id}); update the plugin here`,
            );
          }
          continue;
        }
        let usable: boolean;
        try {
          usable = section.isValidData(record.id, record.data);
        } catch (err) {
          appLogger.warn(
            `LLM sync: checking ${section.id}/${record.id} failed`,
            err,
          );
          usable = false;
        }
        if (
          usable &&
          section.checkData &&
          (await isNewerHere(section, record))
        ) {
          try {
            usable = await section.checkData(record.id, record.data);
          } catch (err) {
            appLogger.warn(
              `LLM sync: checking ${section.id}/${record.id} failed`,
              err,
            );
            usable = false;
          }
        }
        if (!usable) {
          damage = `${section.id}: ${record.id}`;
          break;
        }
        records.push(record);
      }
      if (damage) break;
      sectionsOk.set(section.id, records);
    }
    if (damage) {
      appLogger.warn(`LLM sync: file ${file.itemKey} not applied: ${damage}`);
      // Read again only once the file changes (or this plugin does).
      peers[file.itemKey] = {
        itemKey: file.itemKey,
        computerId: file.header.computerId,
        name: file.header.computerName,
        revision: file.header.revision,
        checksum: file.checksum,
        writtenAt: file.header.writtenAt,
        sections: sectionsSignature(),
        stamp: file.stamp,
        plugin: pluginVersion,
        problem: `damaged (${damage})`,
      };
      continue;
    }
    accepted.push({ ...file, sections: sectionsOk });
  }
  const context: SyncSectionContext = buildContext(names);

  // The pictures the chats name, here and arriving, come into this
  // computer's store before the chats are applied, so arriving chats are
  // written whole. A picture not found yet stays waiting in its chat.
  const localPictures = namedChatPictures();
  const incomingPictures = new Map<string, NamedSyncFile>();
  for (const file of accepted) {
    for (const section of sections) {
      if (!section.fileReferences) continue;
      for (const record of file.sections.get(section.id) || []) {
        if (record.deleted) continue;
        await yieldWhenBusy();
        for (const hash of section.fileReferences(record.data)) {
          incomingPictures.set(hash, localPictures.get(hash) || {});
        }
      }
    }
  }
  const fetched = await fetchChatPictures(
    localPictures,
    incomingPictures,
    readiness.downloadOnDemand,
  );
  const pictures = new Map([...incomingPictures, ...localPictures]);

  const now = Date.now();
  const work: SectionWork[] = [];
  for (const section of sections) {
    const snapshot = snapshots.get(section.id)!;
    const stored = await loadLocalSyncRecords(section.id);
    const peerRecords: PeerRecords[] = accepted.map((file) => ({
      computerId: file.header.computerId,
      records: file.sections.get(section.id) || [],
    }));
    // A section this computer never synced joins when other computers'
    // files exist, even ones not read in this cycle (unchanged since an
    // earlier read, or not downloaded yet): their data is already shared.
    const joining =
      stored.size === 0 &&
      (othersListed || peerRecords.some((peer) => peer.records.length));
    // Data that moved and was read in full joins again: what it holds meets
    // the others' versions as a conflict, and what is missing at the new
    // place is forgotten, so the others' copies come back.
    const rejoining = moved.has(section.id) && snapshot.complete;
    const refreshed = await refreshLocalRecords(
      section,
      snapshot,
      stored,
      context,
      now,
      joining,
      rejoining,
    );
    const records = rejoining
      ? recordsAfterMove(refreshed.records, snapshot)
      : refreshed.records;
    const forgotten = [...refreshed.records.keys()].filter(
      (id) => !records.has(id),
    );
    const localData = new Map<string, unknown>();
    for (const [id, item] of snapshot.items) localData.set(id, item.data);
    const plan = await planSectionMerge(
      section,
      records,
      localData,
      snapshot.present || new Set(),
      peerRecords,
      context,
    );
    work.push({
      section,
      snapshot,
      records,
      changedRecords: refreshed.changed,
      forgotten,
      localData,
      plan,
    });
  }

  // The user may have turned data sync off since the cycle began.
  if (!choicesStillHold(context)) return;
  // Back up whatever the merge overwrites or removes, then apply.
  const overwritten = work
    .map((entry) => ({
      section: entry.section.id,
      ids: entry.plan.changes
        .map((change) => change.id)
        .filter((id) => entry.localData.has(id)),
      localData: entry.localData,
    }))
    .filter((entry) => entry.ids.length);
  if (overwritten.length) {
    await writeBackup(`before merging (${reason})`, overwritten);
  }
  for (const entry of work) {
    if (entry.plan.changes.length || entry.plan.copies.length) {
      // What the merge replaces must still be what was read, checked just
      // before it is replaced: an edit made meanwhile (while files
      // downloaded, or the backup was written) waits for the next cycle.
      if (
        entry.section.rereadBeforeApply &&
        (await changedSinceRead(entry, names))
      ) {
        appLogger.info(
          `LLM sync: ${entry.section.id} changed while syncing; trying again soon`,
        );
        scheduleSync("retry after a local change", BUSY_RETRY_MS);
        return;
      }
      try {
        await entry.section.apply(
          entry.plan.changes,
          entry.plan.copies,
          context,
        );
      } catch (err) {
        if (err instanceof SyncSectionBusyError) {
          appLogger.info(
            `LLM sync: ${entry.section.id} changed while syncing; trying again soon`,
          );
          scheduleSync("retry after a local change", BUSY_RETRY_MS);
          return;
        }
        appLogger.error(`LLM sync: applying ${entry.section.id} failed`, err);
        setLastResult({
          at: Date.now(),
          ok: false,
          message: `Could not apply ${entry.section.id} from another computer`,
        });
        notifyStatus();
        return;
      }
    }
    // A "merge" change has no record yet: the next read sends it.
    const changes = new Map(
      entry.plan.changes
        .filter((change) => change.kind !== "merge")
        .map((change) => [change.id, change]),
    );
    for (const record of entry.plan.records) {
      entry.records.set(record.id, record);
      const change = changes.get(record.id);
      if (change?.kind === "write") entry.localData.set(record.id, change.data);
      if (change?.kind === "delete") entry.localData.delete(record.id);
    }
    await forgetLocalSyncRecords(entry.section.id, entry.forgotten);
    await saveLocalSyncRecords([
      ...entry.changedRecords.filter(
        (record) => !entry.plan.records.some((r) => r.id === record.id),
      ),
      ...entry.plan.records,
    ]);
    if (entry.snapshot.location !== undefined) {
      locations[entry.section.id] = entry.snapshot.location;
    }
  }
  setSectionLocations(locations);
  for (const file of accepted) {
    const waiting = work.some((entry) =>
      (file.sections.get(entry.section.id) || []).some((record) =>
        entry.plan.waiting.has(record.id),
      ),
    );
    peers[file.itemKey] = {
      itemKey: file.itemKey,
      computerId: file.header.computerId,
      name: file.header.computerName,
      revision: file.header.revision,
      checksum: file.checksum,
      writtenAt: file.header.writtenAt,
      sections: sectionsSignature(),
      stamp: file.stamp,
      plugin: pluginVersion,
      ...(waiting ? { waiting: true } : {}),
      ...(skipped.has(file.itemKey)
        ? { problem: skipped.get(file.itemKey) }
        : {}),
    };
  }
  setPeerStates(peers);

  // Nothing goes out under choices the user changed during the cycle (API
  // keys turned off while the backup was written, for example).
  if (!choicesStillHold(context)) return;
  try {
    await writeOwnFile(work, context, readiness.userId, own, ownItem);
  } catch (err) {
    if (!(err instanceof SyncSectionBusyError)) throw err;
    appLogger.info(`LLM sync: ${err.message}; trying again soon`);
    scheduleSync("retry after own file changed", BUSY_RETRY_MS);
    notifyStatus();
    return;
  }

  // Pictures: publish the ones no computer has published yet, and clean up.
  // A problem here (a picture that cannot be read) leaves the chats synced.
  let morePictures = fetched.more;
  try {
    const settled = await settleChatPictures({
      named: pictures,
      allRead: work.every(
        (entry) =>
          !entry.section.fileReferences ||
          (entry.snapshot.complete && !entry.snapshot.present?.size),
      ),
      namedElsewhere: (hashes) =>
        picturesNamedElsewhere(
          hashes,
          getOwnFileState()?.itemKey || "",
          readiness.downloadOnDemand,
        ),
      collectionKey: getOwnFileState()?.collectionKey || "",
      computerName: getComputerName(),
      downloadOnDemand: readiness.downloadOnDemand,
    });
    morePictures ||= settled.more;
    if (settled.published) await retireLegacyFilesItem();
  } catch (err) {
    appLogger.warn("LLM sync: chat pictures could not be published", err);
  }
  setLastResult({ at: Date.now(), ok: true });
  notifyStatus();
  // What one section received can let another use more of its data (a
  // picture arrives for a chat that already arrived): look again soon. A
  // cycle with nothing new writes nothing.
  if (
    work.some((entry) => entry.plan.changes.length) ||
    fetched.arrived ||
    morePictures
  ) {
    scheduleSync("after applying changes", FOLLOW_UP_DELAY_MS);
  }
}

/**
 * Which of these pictures another computer still syncing (its data file in
 * the library, not in the trash) names in its latest file. A file that
 * cannot be read here (not downloaded, damaged, a newer format) counts as
 * naming them all; one too old to be applied here names none.
 */
async function picturesNamedElsewhere(
  hashes: string[],
  ownItemKey: string,
  downloadOnDemand: boolean,
): Promise<Set<string>> {
  const named = new Set<string>();
  for (const item of await listSyncItems()) {
    if (item.key === ownItemKey) continue;
    if (downloadOnDemand && syncItemNeedsDownload(item)) {
      await downloadSyncItemFile(item).catch(() => undefined);
    }
    const path = await syncItemFilePath(item);
    const found = path
      ? await findNamesInSyncFileInWorker(path, hashes).catch(() => null)
      : null;
    if (!found) return new Set(hashes);
    for (const hash of found) named.add(hash);
  }
  return named;
}

/**
 * Bump to make every computer write its file again once, after a change
 * to how records are laid out in it.
 */
const FILE_LAYOUT = 3;

type ExportedSection = { entry: SectionWork; records: LocalSyncRecord[] };

/**
 * What a file holds, from the records' own hashes: deciding whether the
 * file changed reads no content (no picture, no message).
 */
function fileFingerprint(
  computerName: string,
  exported: ExportedSection[],
): Promise<string> {
  return hashSyncData({
    layout: FILE_LAYOUT,
    // A new file format is written at once, even where nothing in the file
    // changed (an unchanged file would stay in the old format, which the
    // other computers no longer apply).
    format: SYNC_PACKAGE_FORMAT,
    name: computerName,
    sections: exported.map(({ entry, records }) => [
      entry.section.id,
      records.map((record) => [
        record.id,
        record.vv,
        record.at,
        record.by,
        record.deleted ? null : record.hash,
      ]),
    ]),
  });
}

type DataText = { hash: string; pieces: string[] };

/**
 * The JSON text of each record's data in this computer's file as last
 * written (as pieces), by section and record id, with the hash it was
 * written from. A chat is one record and can be a hundred megabytes: a
 * file rewritten for a small change elsewhere reuses the text of every
 * record whose content did not change, instead of writing it again. Holds
 * only what the last file held.
 */
let writtenDataText = new Map<string, DataText>();

async function recordDataPieces(
  sectionId: string,
  record: LocalSyncRecord,
  data: unknown,
  next: Map<string, DataText>,
): Promise<string[]> {
  const key = `${sectionId}\u0000${record.id}`;
  const known = writtenDataText.get(key);
  // The text is written with turns and never joined here: JSON.stringify
  // of a long chat, or joining its pieces, holds the window as it runs.
  const pieces =
    known && record.hash && known.hash === record.hash
      ? known.pieces
      : await jsonTextPieces(data);
  if (record.hash) next.set(key, { hash: record.hash, pieces });
  return pieces;
}

async function writeOwnFile(
  work: SectionWork[],
  context: SyncSectionContext,
  userId: number,
  own: OwnFileState | null,
  ownItem: Zotero.Item | null,
): Promise<void> {
  const exported: ExportedSection[] = [];
  for (const entry of work) {
    const records: LocalSyncRecord[] = [];
    const section = entry.section;
    for (const record of entry.records.values()) {
      if (section.isWithheld?.(record.id, context)) continue;
      if (!record.deleted && !entry.localData.has(record.id)) continue;
      records.push(record);
    }
    records.sort((a, b) => (a.id < b.id ? -1 : 1));
    exported.push({ entry, records });
  }
  const computerName = getComputerName();
  const contentHash = await fileFingerprint(computerName, exported);
  if (own && ownItem && own.contentHash === contentHash) return;

  // Each record as text, one at a time so Zotero keeps its turns; the
  // worker packs, adds the files and writes.
  const sections: PackSection[] = [];
  const dataTexts = new Map<string, DataText>();
  for (const { entry, records } of exported) {
    const packed: PackSection["records"] = [];
    for (const record of records) {
      await yieldWhenBusy();
      const base = {
        id: record.id,
        vv: record.vv,
        at: record.at,
        by: record.by,
      };
      if (record.deleted) {
        packed.push([JSON.stringify({ ...base, deleted: true })]);
        continue;
      }
      // As JSON.stringify writes {...base, h, data}: data comes last.
      const head = JSON.stringify({ ...base, h: record.hash });
      packed.push([
        `${head.slice(0, -1)},"data":`,
        ...(await recordDataPieces(
          entry.section.id,
          record,
          entry.localData.get(record.id),
          dataTexts,
        )),
        "}",
      ]);
    }
    sections.push({ id: entry.section.id, records: packed });
  }
  writtenDataText = dataTexts;

  const revision = (own?.revision || 0) + 1;
  const header: SyncPackageHeader = {
    kind: SYNC_PACKAGE_KIND,
    format: SYNC_PACKAGE_FORMAT,
    computerId: context.computerId,
    computerName,
    pluginVersion,
    zoteroUserId: userId,
    revision,
    writtenAt: Date.now(),
  };
  if (!choicesStillHold(context)) {
    throw new SyncSectionBusyError("the sync choices changed meanwhile");
  }
  const title = syncAttachmentTitle(computerName);
  let collectionKey = own?.collectionKey || "";
  let written: {
    checksum: string;
    size: number;
    changed?: true;
    stamp?: string;
  };
  let path: string;
  if (ownItem) {
    path = await syncItemRewritePath(ownItem);
    // The file must still be the one checked at the start of the cycle: a
    // version Zotero brought in since (from a copy of this profile) is
    // never overwritten unseen; the next cycle checks it. Checked here and
    // again by the worker at the moment it replaces the file.
    const now = await syncFileStamp(path).catch(() => "");
    if (
      syncItemNeedsDownload(ownItem) ||
      // A file that appeared since the cycle began, or one this computer
      // has no stamp of, is checked first (next cycle): it may be a copy's.
      (now && now !== own?.stamp)
    ) {
      throw new SyncSectionBusyError("this computer's file changed meanwhile");
    }
    written = await packSyncFileInWorker(
      path,
      header,
      sections,
      // Not in the storage folder: it must still be absent.
      now || null,
    );
    if (written.changed) {
      throw new SyncSectionBusyError("this computer's file changed meanwhile");
    }
    // A newer version Zotero is about to bring in is never marked over:
    // this write is remembered, and the next cycle checks what arrives.
    if (!syncItemNeedsDownload(ownItem)) {
      await markSyncItemRewritten(ownItem, title);
    }
  } else {
    const collection = await ensureSyncCollection(collectionKey);
    // Zotero has not synced this library yet: write after its first sync.
    if (!collection) return;
    collectionKey = collection.key;
    const tempPath = newSyncFileTempPath();
    written = await packSyncFileInWorker(tempPath, header, sections);
    ownItem = await createSyncItem(tempPath, title, collection);
    path = (await syncItemFilePath(ownItem)) || "";
  }
  setOwnFileState({
    itemKey: ownItem.key,
    collectionKey,
    revision,
    checksum: written.checksum,
    contentHash,
    zoteroUserId: userId,
    sizeBytes: written.size,
    writtenAt: header.writtenAt,
    format: SYNC_PACKAGE_FORMAT,
    stamp:
      written.stamp ?? (path ? await syncFileStamp(path).catch(() => "") : ""),
    recent: [
      written.checksum,
      ...(own?.recent || (own?.checksum ? [own.checksum] : [])),
    ].slice(0, RECENT_OWN_WRITES),
  });
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | null = null;
let timerDue = 0;

/**
 * Runs a cycle after `delayMs`; an earlier request wins. Local changes wait
 * a couple of minutes so a burst of changes becomes one write.
 */
export function scheduleSync(reason: string, delayMs = 2000): void {
  if (!isSyncEnabled() || !isSyncDataEnabled()) return;
  const due = Date.now() + delayMs;
  if (timer && timerDue <= due) return;
  if (timer) clearTimeout(timer);
  timerDue = due;
  timer = setTimeout(() => {
    timer = null;
    void syncNow(reason);
  }, delayMs);
}

const BUSY_RETRY_MS = 60 * 1000;
const FOLLOW_UP_DELAY_MS = 5 * 1000;

export function cancelScheduledSync(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Runs one cycle now (after any cycle already running). */
export function syncNow(reason: string): Promise<void> {
  return runExclusive(async () => {
    try {
      await runCycle(reason);
    } catch (err) {
      appLogger.error("LLM sync: cycle failed", err);
      setLastResult({
        at: Date.now(),
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
      notifyStatus();
    } finally {
      for (const section of getSyncSections()) section.afterCycle?.();
    }
  });
}

// ---------------------------------------------------------------------------
// User actions
// ---------------------------------------------------------------------------

export type SyncChoices = {
  data: boolean;
  mineru: boolean;
  apiKeys: boolean;
};

/** Turns sync on with the user's choices and runs the first cycle. */
export async function turnSyncOn(choices: SyncChoices): Promise<void> {
  writePref("syncData", choices.data);
  writePref("syncIncludeApiKeys", choices.apiKeys);
  writePref("mineruSyncEnabled", choices.mineru);
  writePref("syncEnabled", true);
  setPauseReason(null);
  writePref("syncLastResult", "");
  notifyStatus();
  if (choices.data) await syncNow("turned on");
}

/** The choices stay stored, so turning sync on again offers them as they were. */
export function turnSyncOff(): void {
  writePref("syncEnabled", false);
  writtenDataText = new Map();
  cancelScheduledSync();
  notifyStatus();
}

export function setSyncChoice(choice: keyof SyncChoices, value: boolean): void {
  if (choice === "data") writePref("syncData", value);
  if (choice === "apiKeys") writePref("syncIncludeApiKeys", value);
  if (choice === "mineru") writePref("mineruSyncEnabled", value);
  notifyStatus();
  // Turning API keys off rewrites the file without them at once.
  if (choice !== "mineru") scheduleSync(`${choice} changed`, 0);
}

/**
 * The user deleted these records (a provider, a custom shortcut, a chat, a
 * skill): the other computers delete them too.
 * The deletion is kept on disk at once, without waiting for a cycle that is
 * running; the next cycle records it before it reads anything (see
 * recordQueuedDeletions). The change that removed the data schedules that
 * cycle. A deletion made while sync is off is kept the same way and sent
 * once sync is on again. Resolves false if the deletion could not be kept.
 */
export async function recordUserDeletion(
  sectionId: string,
  ids: string[],
): Promise<boolean> {
  if (!ids.length) return true;
  try {
    // Recorded whether sync is on or off, so a deletion made while it was
    // off still reaches the other computers; only items that took part in
    // sync have anything to delete there.
    const known = await knownSyncRecordIds(sectionId, ids);
    if (!known.length) return true;
    await queueUserDeletions(sectionId, known, Date.now());
    return true;
  } catch (err) {
    appLogger.error("LLM sync: could not record a deletion", err);
    return false;
  }
}

/**
 * Turns the deletions the user made since the last cycle into deletion
 * records, before this cycle reads any data: a deleted item that is missing
 * here would otherwise count as only missing, and come back.
 */
async function recordQueuedDeletions(): Promise<void> {
  const queued = await loadQueuedUserDeletions();
  if (!queued.length) return;
  const bySection = new Map<string, QueuedDeletion[]>();
  for (const entry of queued) {
    const list = bySection.get(entry.section) || [];
    list.push(entry);
    bySection.set(entry.section, list);
  }
  const records: LocalSyncRecord[] = [];
  for (const [sectionId, entries] of bySection) {
    const stored = new Map(await loadLocalSyncRecords(sectionId));
    for (const entry of entries) {
      for (const record of userDeletionRecords(
        stored,
        [entry.id],
        getComputerId(),
        entry.at,
      )) {
        stored.set(record.id, record);
        records.push(record);
      }
    }
  }
  await saveLocalSyncRecords(records, queued);
}

/** Takes this computer's sync file out of the trash and resumes. */
export async function restoreOwnSyncFile(): Promise<void> {
  const item = ownSyncItem();
  if (item?.deleted) await restoreSyncItem(item);
  setPauseReason(null);
  notifyStatus();
  await syncNow("restored own file");
}

/**
 * After the profile was signed in to another Zotero account: sync from now
 * on with that account's library. Only the bookkeeping about files in the
 * old account's library is forgotten; nothing on this computer changes, and
 * the old library keeps its file.
 */
export async function useThisZoteroAccount(): Promise<void> {
  forgetOwnFiles();
  setPeerStates({});
  setPauseReason(null);
  writePref("syncLastResult", "");
  notifyStatus();
  await syncNow("switched Zotero account");
}

/** Our cycle, then Zotero's own sync, which carries the file across. */
export async function syncNowWithZotero(): Promise<void> {
  await syncNow("Sync now");
  try {
    const runner = Zotero.Sync.Runner as unknown as {
      sync?: (options?: { background?: boolean }) => Promise<void>;
    };
    void runner.sync?.({ background: true });
  } catch (err) {
    appLogger.warn("LLM sync: could not start Zotero sync", err);
  }
}

/**
 * Sync settings now cover MinerU too. Someone who had only MinerU sync on
 * keeps it on, with the other kinds off until they choose (Wayne).
 */
export function migrateMineruOnlySync(): void {
  if (prefHasUserValue("syncEnabled")) return;
  if (getZoteroPrefs()?.get?.(prefKey("mineruSyncEnabled"), true) !== true) {
    return;
  }
  writePref("syncData", false);
  writePref("syncEnabled", true);
}

/** Other computers' data found while sync is off here (for the notice). */
export async function findOtherComputersData(): Promise<string[]> {
  const names: string[] = [];
  for (const item of await listSyncItems()) {
    const path = await syncItemFilePath(item);
    const read = path
      ? await readSyncFileInWorker(path, { headerOnly: true }).catch(() => null)
      : null;
    if (!read || read.same) {
      const title = String(item.getField("title") || "");
      names.push(computerNameFromSyncTitle(title));
      continue;
    }
    if (read.parsed.ok && read.parsed.header.computerId !== getComputerId()) {
      names.push(read.parsed.header.computerName);
    }
  }
  return [...new Set(names)];
}

/** Whether the user never decided on sync on this computer. */
export function syncNeverDecided(): boolean {
  return !prefHasUserValue("syncEnabled") && !readStringPref("syncJoinNotice");
}

export function markJoinNoticeAnswered(): void {
  writePref("syncJoinNotice", String(Date.now()));
}

/** The one-line note after a copied profile got a new computer ID. */
export function takeCloneNotice(): boolean {
  if (!readStringPref("syncCloneNotice")) return false;
  writePref("syncCloneNotice", "");
  return true;
}
