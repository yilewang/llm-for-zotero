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
import { version as pluginVersion } from "../../../package.json";
import { appLogger } from "../../core/logging";
import { ensureDir, writeFileBytes, readFileBytes } from "../../utils/geckoFs";
import {
  prefHasUserValue,
  readStringPref,
  writePref,
  getZoteroPrefs,
  prefKey,
} from "../../utils/pluginPrefs";
import { computeSHA256Hex } from "../attachmentStorage";
import {
  buildSyncPackage,
  parseSyncPackage,
  SYNC_PACKAGE_FORMAT,
  SYNC_PACKAGE_KIND,
  type SyncPackage,
  type SyncPackageHeader,
} from "./syncPackage";
import {
  loadLocalSyncRecords,
  saveLocalSyncRecords,
  type LocalSyncRecord,
  type SyncRecord,
} from "./syncRecords";
import {
  hashSyncData,
  planSectionMerge,
  refreshLocalRecords,
  userDeletionRecords,
  type PeerRecords,
  type SectionMergePlan,
} from "./syncMerge";
import {
  getSyncSections,
  SyncSectionBusyError,
  type LocalSyncSnapshot,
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
  readSyncItemFile,
  restoreSyncItem,
  rewriteSyncItemFile,
  syncAttachmentTitle,
  syncItemNeedsDownload,
  syncItemWaitsForUpload,
  trashSyncItem,
  SYNC_FILE_PARTS,
  type SyncFilePart,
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
  /** Hash of the content last written, to skip unchanged writes. */
  contentHash: string;
  zoteroUserId: number;
  sizeBytes: number;
  writtenAt: number;
};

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
   * The sections this plugin had when it applied the file. A plugin update
   * that adds a section reads the file again, for that section's records.
   */
  sections?: string;
};

function sectionsSignature(): string {
  return getSyncSections()
    .map((section) => section.id)
    .sort()
    .join(",");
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

export function isSyncApiKeysEnabled(): boolean {
  return getZoteroPrefs()?.get?.(prefKey("syncIncludeApiKeys"), true) !== false;
}

const OWN_FILE_PREFS: Record<SyncFilePart, string> = {
  data: "syncOwnFile",
  files: "syncOwnFilesFile",
};

function getOwnFileState(part: SyncFilePart = "data"): OwnFileState | null {
  return readJsonPref<OwnFileState>(OWN_FILE_PREFS[part]);
}

function setOwnFileState(part: SyncFilePart, state: OwnFileState | null): void {
  writePref(OWN_FILE_PREFS[part], state ? JSON.stringify(state) : "");
}

function forgetOwnFiles(): void {
  for (const part of SYNC_FILE_PARTS) setOwnFileState(part, null);
}

function ownSyncItems(): Zotero.Item[] {
  const items: Zotero.Item[] = [];
  for (const part of SYNC_FILE_PARTS) {
    const own = getOwnFileState(part);
    const item = own ? getSyncItemByKey(own.itemKey) : null;
    if (item) items.push(item);
  }
  return items;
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

export type SyncPauseReason = "trashed" | "account";

function getPauseReason(): SyncPauseReason | null {
  const value = readStringPref("syncPaused");
  return value === "trashed" || value === "account" ? value : null;
}

function setPauseReason(reason: SyncPauseReason | null): void {
  writePref("syncPaused", reason || "");
}

/**
 * Whether this computer's own file was written by a copy of this profile: a
 * readable file under this computer's ID with a later revision than the last
 * one written here. A newer file format cannot be read, and only a newer
 * plugin running as this computer writes one, so it counts as a copy too.
 */
function writtenByCopy(bytes: Uint8Array, state: OwnFileState): boolean {
  const parsed = parseSyncPackage(bytes);
  if (!parsed.ok) return parsed.problem.kind === "newer-format";
  const { header } = parsed.package;
  return (
    header.computerId === getComputerId() && header.revision > state.revision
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
  if (!isSyncEnabled()) return { state: "off" };
  const readiness = getZoteroSyncReadiness();
  if (!readiness.ready) return { state: "not-ready", reason: readiness.reason };
  const paused = getPauseReason();
  if (paused) return { state: "paused", reason: paused };
  const last = readJsonPref<LastResult>("syncLastResult");
  if (last && !last.ok) {
    return { state: "problem", message: last.message || "" };
  }
  const own = getOwnFileState();
  if (!own && !hasZoteroSyncedLibrary()) return { state: "first-sync" };
  const at = last?.at || own?.writtenAt || 0;
  if (
    !readiness.autoSync ||
    ownSyncItems().some((item) => syncItemWaitsForUpload(item))
  ) {
    return { state: "waiting", at };
  }
  return { state: "synced", at };
}

export function getSyncComputers(): SyncComputer[] {
  const owns = SYNC_FILE_PARTS.map((part) => getOwnFileState(part)).filter(
    (state): state is OwnFileState => Boolean(state),
  );
  const computers: SyncComputer[] = [
    {
      id: getComputerId(),
      name: getComputerName(),
      self: true,
      writtenAt: Math.max(0, ...owns.map((own) => own.writtenAt)),
      sizeBytes: owns.length
        ? owns.reduce((sum, own) => sum + own.sizeBytes, 0)
        : undefined,
    },
  ];
  // A computer's two files are one computer. Files in the trash (removed
  // here or elsewhere) no longer count.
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
  const own = new Set(ownSyncItems().map((item) => item.key));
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

/** Saves the current local content of every record a merge will change. */
async function writeBackup(
  reason: string,
  entries: ReadonlyArray<{
    section: string;
    ids: string[];
    localData: ReadonlyMap<string, unknown>;
  }>,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folder = PathUtils.join(backupsRoot(), stamp);
  await ensureDir(folder);
  const encoder = new TextEncoder();
  await writeFileBytes(
    PathUtils.join(folder, "backup.json"),
    encoder.encode(
      JSON.stringify({ reason, at: Date.now(), computer: getComputerName() }),
    ),
  );
  for (const entry of entries) {
    const backup: SectionBackup = { section: entry.section, items: {} };
    for (const id of entry.ids) {
      backup.items[id] = entry.localData.has(id)
        ? entry.localData.get(id)
        : null;
    }
    await writeFileBytes(
      PathUtils.join(folder, `${entry.section}.json`),
      encoder.encode(JSON.stringify(backup)),
      { atomic: true },
    );
  }
  return folder;
}

export type SyncBackupInfo = { folder: string; at: number; reason: string };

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
    if (current.length) await writeBackup("before restoring a backup", current);
    for (const { section, changes } of plans) {
      await section.apply(changes, [], context);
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
  header: SyncPackageHeader;
  checksum: string;
  sections: Map<string, SyncRecord[]>;
};

/**
 * Reads the other computers' files that changed since they were last
 * applied. Asks Zotero for files it has not downloaded in "as needed" mode.
 */
async function readChangedPeerFiles(
  ownItemKeys: ReadonlySet<string>,
  userId: number,
  downloadOnDemand: boolean,
  peers: Record<string, PeerState>,
): Promise<IncomingFile[]> {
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
    const bytes = await readSyncItemFile(item);
    if (!bytes) continue;
    const checksum = await computeSHA256Hex(bytes);
    const known = peers[item.key];
    if (
      known &&
      known.checksum === checksum &&
      !known.problem &&
      known.sections === sectionsSignature()
    ) {
      continue;
    }
    const parsed = parseSyncPackage(bytes);
    if (!parsed.ok) {
      const problem =
        parsed.problem.kind === "newer-format"
          ? "made by a newer version of the plugin; update the plugin here"
          : `damaged (${parsed.problem.detail})`;
      peers[item.key] = {
        ...(known || {
          itemKey: item.key,
          computerId: "",
          name: String(item.getField("title") || ""),
          revision: 0,
          writtenAt: 0,
        }),
        checksum,
        problem,
      };
      appLogger.warn(`LLM sync: file ${item.key} not applied: ${problem}`);
      continue;
    }
    const header = parsed.package.header;
    if (header.zoteroUserId !== userId) {
      appLogger.warn(
        `LLM sync: file ${item.key} belongs to another Zotero account; ignored`,
      );
      continue;
    }
    if (header.computerId === getComputerId()) continue;
    incoming.push({
      itemKey: item.key,
      header,
      checksum,
      sections: parsed.package.sections,
    });
  }
  return incoming;
}

type SectionWork = {
  section: SyncSection;
  snapshot: LocalSyncSnapshot;
  records: Map<string, LocalSyncRecord>;
  changedRecords: LocalSyncRecord[];
  localData: Map<string, unknown>;
  plan: SectionMergePlan;
};

async function runCycle(reason: string): Promise<void> {
  if (!isSyncEnabled() || !isSyncDataEnabled()) return;
  const readiness = getZoteroSyncReadiness();
  if (!readiness.ready) {
    notifyStatus();
    return;
  }
  if (getPauseReason()) {
    notifyStatus();
    return;
  }
  const own: Record<SyncFilePart, OwnFileState | null> = {
    data: getOwnFileState("data"),
    files: getOwnFileState("files"),
  };
  if (
    SYNC_FILE_PARTS.some((part) => {
      const userId = own[part]?.zoteroUserId;
      return Boolean(userId) && userId !== readiness.userId;
    })
  ) {
    setPauseReason("account");
    notifyStatus();
    return;
  }

  // This computer's own files: in the trash means pause. Holding a newer
  // file under this computer's ID that it did not write means a copied
  // profile writes as this computer: those files then belong to the other
  // copy and are read like any other. Any other bytes it did not write
  // (damage, an older copy) are replaced by a fresh write.
  const ownItems: Record<SyncFilePart, Zotero.Item | null> = {
    data: null,
    files: null,
  };
  for (const part of SYNC_FILE_PARTS) {
    const state = own[part];
    const item = state ? getSyncItemByKey(state.itemKey) : null;
    if (!state || !item) continue;
    if (item.deleted) {
      setPauseReason("trashed");
      notifyStatus();
      return;
    }
    if (readiness.downloadOnDemand && syncItemNeedsDownload(item)) {
      await downloadSyncItemFile(item).catch(() => undefined);
    }
    const bytes = await readSyncItemFile(item);
    const checksum = bytes ? await computeSHA256Hex(bytes) : "";
    if (bytes && checksum !== state.checksum && !writtenByCopy(bytes, state)) {
      appLogger.warn(
        "LLM sync: this computer's file does not hold what it wrote; writing it again",
      );
      own[part] = { ...state, contentHash: "" };
    } else if (bytes && checksum !== state.checksum) {
      appLogger.warn(
        "LLM sync: this computer's file holds data it did not write; taking a new computer ID",
      );
      writePref("syncComputerId", newComputerId());
      writePref(
        "syncCloneNotice",
        JSON.stringify({ at: Date.now(), previousItemKey: item.key }),
      );
      forgetOwnFiles();
      own.data = null;
      own.files = null;
      ownItems.data = null;
      ownItems.files = null;
      break;
    }
    ownItems[part] = item;
  }

  const peers = getPeerStates();
  const incoming = await readChangedPeerFiles(
    new Set(
      SYNC_FILE_PARTS.map((part) => own[part]?.itemKey || "").filter(Boolean),
    ),
    readiness.userId,
    readiness.downloadOnDemand,
    peers,
  );
  const names: Record<string, string> = {};
  for (const file of incoming) {
    names[file.header.computerId] = file.header.computerName;
  }
  const context = buildContext(names);

  // Check every incoming file in full before anything is applied.
  const sections = getSyncSections();
  const accepted = incoming.filter((file) => {
    for (const section of sections) {
      for (const record of file.sections.get(section.id) || []) {
        if (!record.deleted && !section.isValidData(record.id, record.data)) {
          peers[file.itemKey] = {
            itemKey: file.itemKey,
            computerId: file.header.computerId,
            name: file.header.computerName,
            revision: file.header.revision,
            checksum: file.checksum,
            writtenAt: file.header.writtenAt,
            problem: `holds content this plugin cannot use (${section.id}: ${record.id})`,
          };
          return false;
        }
      }
    }
    return true;
  });

  const now = Date.now();
  const locations = getSectionLocations();
  const work: SectionWork[] = [];
  for (const section of sections) {
    const snapshot = await section.readLocal(context);
    const stored = await loadLocalSyncRecords(section.id);
    const sameLocation =
      snapshot.location === undefined ||
      locations[section.id] === undefined ||
      locations[section.id] === snapshot.location;
    const { records, changed } = await refreshLocalRecords(
      section,
      snapshot,
      stored,
      sameLocation,
      context,
      now,
    );
    const localData = new Map<string, unknown>();
    for (const [id, item] of snapshot.items) localData.set(id, item.data);
    const peerRecords: PeerRecords[] = accepted.map((file) => ({
      computerId: file.header.computerId,
      records: file.sections.get(section.id) || [],
    }));
    const plan = await planSectionMerge(
      section,
      records,
      localData,
      peerRecords,
      context,
    );
    work.push({
      section,
      snapshot,
      records,
      changedRecords: changed,
      localData,
      plan,
    });
  }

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
    for (const record of entry.plan.records) {
      entry.records.set(record.id, record);
      const change = entry.plan.changes.find((c) => c.id === record.id);
      if (change?.kind === "write") entry.localData.set(record.id, change.data);
      if (change?.kind === "delete") entry.localData.delete(record.id);
    }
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
    peers[file.itemKey] = {
      itemKey: file.itemKey,
      computerId: file.header.computerId,
      name: file.header.computerName,
      revision: file.header.revision,
      checksum: file.checksum,
      writtenAt: file.header.writtenAt,
      sections: sectionsSignature(),
    };
  }
  setPeerStates(peers);

  for (const part of SYNC_FILE_PARTS) {
    await writeOwnFile(
      part,
      work.filter((entry) => (entry.section.part || "data") === part),
      context,
      readiness.userId,
      own[part],
      ownItems[part],
    );
  }
  setLastResult({ at: Date.now(), ok: true });
  notifyStatus();
  // What one section received can let another use more of its data (a
  // picture arrives for a chat that already arrived): look again soon. A
  // cycle with nothing new writes nothing.
  if (work.some((entry) => entry.plan.changes.length)) {
    scheduleSync("after applying changes", FOLLOW_UP_DELAY_MS);
  }
}

async function writeOwnFile(
  part: SyncFilePart,
  work: SectionWork[],
  context: SyncSectionContext,
  userId: number,
  own: OwnFileState | null,
  ownItem: Zotero.Item | null,
): Promise<void> {
  const sections = new Map<string, SyncRecord[]>();
  for (const entry of work) {
    const records: SyncRecord[] = [];
    for (const record of entry.records.values()) {
      if (entry.section.isWithheld?.(record.id, context)) continue;
      if (record.deleted) {
        records.push({
          id: record.id,
          vv: record.vv,
          at: record.at,
          by: record.by,
          deleted: true,
        });
      } else if (entry.localData.has(record.id)) {
        records.push({
          id: record.id,
          vv: record.vv,
          at: record.at,
          by: record.by,
          data: entry.localData.get(record.id),
        });
      }
    }
    records.sort((a, b) => (a.id < b.id ? -1 : 1));
    sections.set(entry.section.id, records);
  }
  // The files file is made only once there is something to put in it.
  if (
    part !== "data" &&
    !ownItem &&
    [...sections.values()].every((records) => !records.length)
  ) {
    return;
  }
  const computerName = getComputerName();
  const contentHash = await hashSyncData({
    name: computerName,
    sections: [...sections.entries()],
  });
  if (own && ownItem && own.contentHash === contentHash) return;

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
  const pkg: SyncPackage = { header, sections };
  const bytes = buildSyncPackage(pkg);
  const checksum = await computeSHA256Hex(bytes);
  const title = syncAttachmentTitle(computerName, part);
  let collectionKey = own?.collectionKey || "";
  if (ownItem) {
    await rewriteSyncItemFile(ownItem, bytes, title);
  } else {
    const collection = await ensureSyncCollection(collectionKey);
    // Zotero has not synced this library yet: write after its first sync.
    if (!collection) return;
    collectionKey = collection.key;
    ownItem = await createSyncItem(bytes, title, collection, part);
  }
  setOwnFileState(part, {
    itemKey: ownItem.key,
    collectionKey,
    revision,
    checksum,
    contentHash,
    zoteroUserId: userId,
    sizeBytes: bytes.byteLength,
    writtenAt: header.writtenAt,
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
 * The user deleted these records of a section whose deletions are explicit
 * (a provider, a custom shortcut): the other computers delete them too.
 * Waits for a cycle that is running, so the deletion is not overwritten.
 * The change that removed the data schedules the next cycle. While sync is
 * off nothing is recorded, and the other computers keep their copies.
 */
export function recordUserDeletion(
  sectionId: string,
  ids: string[],
): Promise<void> {
  if (!isSyncEnabled() || !ids.length) return Promise.resolve();
  return runExclusive(async () => {
    const stored = await loadLocalSyncRecords(sectionId);
    await saveLocalSyncRecords(
      userDeletionRecords(stored, ids, getComputerId(), Date.now()),
    );
  }).catch((err) => {
    appLogger.error("LLM sync: could not record a deletion", err);
  });
}

/** Takes this computer's sync file out of the trash and resumes. */
export async function restoreOwnSyncFile(): Promise<void> {
  for (const item of ownSyncItems()) {
    if (item.deleted) await restoreSyncItem(item);
  }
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
    const bytes = await readSyncItemFile(item);
    if (!bytes) {
      const title = String(item.getField("title") || "");
      names.push(computerNameFromSyncTitle(title));
      continue;
    }
    const parsed = parseSyncPackage(bytes);
    if (parsed.ok && parsed.package.header.computerId !== getComputerId()) {
      names.push(parsed.package.header.computerName);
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
