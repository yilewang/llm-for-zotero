/**
 * The Zotero side of multi-device sync: the plugin's one collection in My
 * Library and one stored-file attachment per computer.
 *
 * This module only ever creates, rewrites, trashes-back (restores) or reads
 * the plugin's own sync attachments and creates its own collection. It never
 * erases an item and never touches any other item or a group library.
 *
 * Writing follows the file-sync tests (tmp/sync-design, T2b): rewrite the
 * file in place, then mark it "needs upload" and save, which starts Zotero's
 * auto-sync within a second or two.
 */
import { ensureDir, getIOUtils } from "../../utils/geckoFs";

export const SYNC_COLLECTION_NAME = "LLM for Zotero sync";
/**
 * Each computer has up to two files: "data" (chats, skills, memory,
 * settings) and "files" (the pictures and files of chats), so a chat edit
 * does not upload every picture again.
 */
export type SyncFilePart = "data" | "files";

export const SYNC_FILE_PARTS: readonly SyncFilePart[] = ["data", "files"];

const SYNC_TITLE_COMMON_PREFIX = "[LLM for Zotero] Sync ";
const SYNC_ATTACHMENT_TITLE_PREFIXES: Record<SyncFilePart, string> = {
  data: "[LLM for Zotero] Sync data – ",
  files: "[LLM for Zotero] Sync files – ",
};

export function syncAttachmentTitle(
  computerName: string,
  part: SyncFilePart = "data",
): string {
  return `${SYNC_ATTACHMENT_TITLE_PREFIXES[part]}${computerName}`;
}

export function isSyncAttachmentTitle(title: string): boolean {
  return SYNC_FILE_PARTS.some((part) =>
    title.startsWith(SYNC_ATTACHMENT_TITLE_PREFIXES[part]),
  );
}

/** The computer name in one of our titles. */
export function computerNameFromSyncTitle(title: string): string {
  for (const part of SYNC_FILE_PARTS) {
    const prefix = SYNC_ATTACHMENT_TITLE_PREFIXES[part];
    if (title.startsWith(prefix)) return title.slice(prefix.length);
  }
  return title;
}

// ---------------------------------------------------------------------------
// Is Zotero's own sync ready?
// ---------------------------------------------------------------------------

export type ZoteroSyncReadiness =
  | {
      ready: true;
      userId: number;
      /** "Download files as needed": other computers' files must be asked for. */
      downloadOnDemand: boolean;
      autoSync: boolean;
    }
  | { ready: false; reason: "not-signed-in" | "file-sync-off" };

export function getZoteroSyncReadiness(): ZoteroSyncReadiness {
  const userId = Zotero.Users?.getCurrentUserID?.();
  const username = Zotero.Prefs.get("sync.server.username");
  if (!userId || !username) return { ready: false, reason: "not-signed-in" };
  if (!Zotero.Prefs.get("sync.storage.enabled")) {
    return { ready: false, reason: "file-sync-off" };
  }
  return {
    ready: true,
    userId: Number(userId),
    downloadOnDemand:
      Zotero.Prefs.get("sync.storage.downloadMode.personal") === "on-demand",
    autoSync: Boolean(Zotero.Prefs.get("sync.autoSync")),
  };
}

/** Opens Zotero's own Sync settings. */
export function openZoteroSyncSettings(): void {
  (
    Zotero.Utilities.Internal as unknown as {
      openPreferences: (paneID: string, options?: object) => void;
    }
  ).openPreferences("zotero-prefpane-sync");
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

function userLibraryID(): number {
  return Zotero.Libraries.userLibraryID;
}

/** When this Zotero started, or null when Gecko does not say. */
function zoteroStartedAt(): number | null {
  try {
    const info = (
      Services as unknown as {
        startup: { getStartupInfo(): { process?: Date } };
      }
    ).startup.getStartupInfo();
    const at = info.process?.getTime();
    return typeof at === "number" && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/**
 * Whether Zotero has synced My Library since it started. Before that, the
 * other computers' sync files may not have arrived yet: on a computer that
 * last synced long ago (or is offline), a file another computer made since
 * is not listed.
 */
export function hasZoteroSyncedLibrary(): boolean {
  const lastSync = Zotero.Libraries.userLibrary.lastSync;
  if (!lastSync) return false;
  const startedAt = zoteroStartedAt();
  return startedAt === null || new Date(lastSync).getTime() >= startedAt;
}

/** An attachment of ours by its saved key, trashed or not. */
export function getSyncItemByKey(key: string): Zotero.Item | null {
  if (!key) return null;
  const item = Zotero.Items.getByLibraryAndKey(userLibraryID(), key);
  if (!item || !item.isAttachment()) return null;
  return item as Zotero.Item;
}

/**
 * The plugin's collection: the one whose key it saved, else the one other
 * computers' sync files are in, else one with its name. Found by saved key
 * first, so a renamed or moved collection still counts. A new collection is
 * made only once Zotero has synced this library at least once; before that
 * the other computers' collection may simply not have arrived yet, and null
 * tells the caller to wait.
 */
export async function ensureSyncCollection(
  savedKey: string,
): Promise<Zotero.Collection | null> {
  const lib = userLibraryID();
  const live = (collection: Zotero.Collection | false | undefined) =>
    collection && !collection.deleted ? collection : null;
  if (savedKey) {
    const saved = live(Zotero.Collections.getByLibraryAndKey(lib, savedKey));
    if (saved) return saved;
  }
  for (const item of await listSyncItems()) {
    for (const id of item.getCollections()) {
      const shared = live(Zotero.Collections.get(id) as Zotero.Collection);
      if (shared && shared.libraryID === lib) return shared;
    }
  }
  const named = Zotero.Collections.getByLibrary(lib).find(
    (collection: Zotero.Collection) =>
      collection.name === SYNC_COLLECTION_NAME && !collection.deleted,
  );
  if (named) return named;
  if (!hasZoteroSyncedLibrary()) return null;
  const collection = new Zotero.Collection({
    libraryID: lib,
    name: SYNC_COLLECTION_NAME,
  });
  await collection.saveTx();
  return collection;
}

/** A place for a new sync file, before it becomes an attachment. */
export function newSyncFileTempPath(): string {
  return PathUtils.join(
    Zotero.getTempDirectory().path,
    `llm-for-zotero-sync-${Date.now()}.zip`,
  );
}

/**
 * Makes this computer's attachment in the collection from the file written
 * at `tempPath`, which is removed afterwards.
 */
export async function createSyncItem(
  tempPath: string,
  title: string,
  collection: Zotero.Collection,
  part: SyncFilePart = "data",
): Promise<Zotero.Item> {
  // `moveFile` and `saveOptions` are real options of Zotero's importFromFile
  // that its type definitions leave out.
  type ImportOptions = Parameters<typeof Zotero.Attachments.importFromFile>[0];
  try {
    const item = await Zotero.Attachments.importFromFile({
      file: tempPath,
      libraryID: userLibraryID(),
      collections: [collection.id],
      title,
      fileBaseName:
        part === "data" ? "llm-for-zotero-sync" : "llm-for-zotero-sync-files",
      contentType: "application/zip",
      // Zotero copies an imported file with a synchronous copy that holds
      // the main thread (about 0.65 s for a 190 MB file); moving the temp
      // file, which sits in Zotero's own folder, is an instant rename.
      moveFile: true,
      // Without this Zotero selects the new item, which takes the user's
      // selection away and redraws the item pane (two ~120 ms stalls).
      saveOptions: { skipSelect: true },
    } as ImportOptions);
    return item as Zotero.Item;
  } finally {
    await getIOUtils()
      ?.remove?.(tempPath, { ignoreAbsent: true })
      .catch(() => undefined);
  }
}

/** The path of one of our attachments' file, or null when it is not on disk. */
export async function syncItemFilePath(
  item: Zotero.Item,
): Promise<string | null> {
  return (await item.getFilePathAsync()) || null;
}

/** "size:modified" of a file; it changes whenever the file is replaced. */
export async function syncFileStamp(path: string): Promise<string> {
  const info = await getIOUtils()?.stat?.(path);
  return info ? `${info.size ?? ""}:${info.lastModified ?? ""}` : "";
}

/**
 * Where this computer's own file is rewritten in place; its folder is made
 * again when it is gone from the storage folder. Refuses an attachment that
 * is not a sync attachment, so a wrong saved key can never overwrite one of
 * the user's files.
 */
export async function syncItemRewritePath(item: Zotero.Item): Promise<string> {
  if (
    !item.isAttachment() ||
    !isSyncAttachmentTitle(String(item.getField("title") || ""))
  ) {
    throw new Error(`Item ${item.key} is not a sync attachment`);
  }
  const path = item.getFilePath();
  if (!path) throw new Error("The sync file has no place on disk");
  await ensureDir(PathUtils.parent(path) || path);
  return path;
}

/**
 * After the own file was rewritten: marks it "needs upload", so Zotero
 * uploads it at once, and keeps the title in step with the name.
 */
export async function markSyncItemRewritten(
  item: Zotero.Item,
  title: string,
): Promise<void> {
  item.attachmentSyncState = Zotero.Sync.Storage.Local.SYNC_STATE_TO_UPLOAD;
  if (item.getField("title") !== title) item.setField("title", title);
  await item.saveTx();
}

/** Takes a sync attachment back out of the trash. */
export async function restoreSyncItem(item: Zotero.Item): Promise<void> {
  item.deleted = false;
  await item.saveTx();
}

/** Moves a sync attachment to the Zotero trash. */
export async function trashSyncItem(item: Zotero.Item): Promise<void> {
  item.deleted = true;
  await item.saveTx();
}

/** Every sync attachment in My Library that is not in the trash. */
export async function listSyncItems(): Promise<Zotero.Item[]> {
  const search = new Zotero.Search({ libraryID: userLibraryID() });
  search.addCondition("itemType", "is", "attachment");
  search.addCondition("title", "beginsWith", SYNC_TITLE_COMMON_PREFIX);
  const ids = (await search.search()) as number[];
  const items = (await Zotero.Items.getAsync(ids)) as Zotero.Item[];
  return items.filter(
    (item) =>
      item.isAttachment() &&
      !item.deleted &&
      isSyncAttachmentTitle(String(item.getField("title") || "")),
  );
}

/**
 * Asks Zotero to fetch one of the other computers' files, for "download
 * files as needed" mode, where Zotero does not fetch a file this computer
 * never had (test T5). Only our own sync attachments are ever asked for.
 */
export async function downloadSyncItemFile(item: Zotero.Item): Promise<void> {
  if (!isSyncAttachmentTitle(String(item.getField("title") || ""))) return;
  await Zotero.Sync.Runner.downloadFile(item);
}

/** Whether Zotero still has to fetch a newer copy of the file. */
export function syncItemNeedsDownload(item: Zotero.Item): boolean {
  const state = item.attachmentSyncState;
  const local = Zotero.Sync.Storage.Local;
  return (
    state === local.SYNC_STATE_TO_DOWNLOAD ||
    state === local.SYNC_STATE_FORCE_DOWNLOAD
  );
}

export function syncItemWaitsForUpload(item: Zotero.Item): boolean {
  const state = item.attachmentSyncState;
  const local = Zotero.Sync.Storage.Local;
  return (
    state === local.SYNC_STATE_TO_UPLOAD ||
    state === local.SYNC_STATE_FORCE_UPLOAD
  );
}
