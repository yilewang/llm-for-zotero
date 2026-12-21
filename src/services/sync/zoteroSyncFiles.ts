/**
 * The Zotero side of multi-device sync: the plugin's one collection in My
 * Library, one data file (a stored-file attachment) per computer, and the
 * chat pictures, each its own attachment under a parent item per computer.
 *
 * This module only ever creates, rewrites, trashes-back (restores) or reads
 * the plugin's own sync items and creates its own collection. It never
 * erases an item and never touches any other item or a group library.
 *
 * Writing follows the file-sync tests (tmp/sync-design, T2b): rewrite the
 * file in place, then mark it "needs upload" and save, which starts Zotero's
 * auto-sync within a second or two.
 */
import { ensureDir, getIOUtils } from "../../utils/geckoFs";

export const SYNC_COLLECTION_NAME = "LLM for Zotero sync";

const SYNC_ATTACHMENT_TITLE_PREFIX = "[LLM for Zotero] Sync data – ";
/**
 * The pictures file of the first format 2 builds, one per computer. No
 * longer read; this computer trashes its own once its pictures are items.
 */
const LEGACY_FILES_TITLE_PREFIX = "[LLM for Zotero] Sync files – ";
const CHAT_PICTURE_TITLE_PREFIX = "[LLM for Zotero] Chat file ";
const CHAT_PICTURES_PARENT_TITLE_PREFIX = "[LLM for Zotero] Chat files – ";

export function syncAttachmentTitle(computerName: string): string {
  return `${SYNC_ATTACHMENT_TITLE_PREFIX}${computerName}`;
}

export function isSyncAttachmentTitle(title: string): boolean {
  return title.startsWith(SYNC_ATTACHMENT_TITLE_PREFIX);
}

export function isLegacyFilesTitle(title: string): boolean {
  return title.startsWith(LEGACY_FILES_TITLE_PREFIX);
}

/** The computer name in a data file's title. */
export function computerNameFromSyncTitle(title: string): string {
  return title.startsWith(SYNC_ATTACHMENT_TITLE_PREFIX)
    ? title.slice(SYNC_ATTACHMENT_TITLE_PREFIX.length)
    : title;
}

/**
 * A chat picture's title: the full content hash, which Zotero never
 * changes (it may rename the file, never the title).
 */
export function chatPictureTitle(hash: string): string {
  return `${CHAT_PICTURE_TITLE_PREFIX}${hash}`;
}

/** The content hash in a chat picture's title, or "". */
export function hashFromChatPictureTitle(title: string): string {
  if (!title.startsWith(CHAT_PICTURE_TITLE_PREFIX)) return "";
  const hash = title.slice(CHAT_PICTURE_TITLE_PREFIX.length);
  return /^[a-f0-9]{64}$/.test(hash) ? hash : "";
}

export function chatPicturesParentTitle(computerName: string): string {
  return `${CHAT_PICTURES_PARENT_TITLE_PREFIX}${computerName}`;
}

/**
 * Whether an item is one of the plugin's own sync items in My Library, any
 * computer's: a data file, a first-format pictures file, a pictures parent,
 * or a picture under one. They are storage, never a paper to chat about.
 */
export function isPluginSyncItem(
  item: Zotero.Item | null | undefined,
): boolean {
  if (!item || item.libraryID !== Zotero.Libraries.userLibraryID) return false;
  const titleOf = (target: Zotero.Item | null | undefined) =>
    String(target?.getField?.("title") || "");
  if (item.isAttachment?.()) {
    if (!item.parentID) {
      const title = titleOf(item);
      return isSyncAttachmentTitle(title) || isLegacyFilesTitle(title);
    }
    const parent = Zotero.Items.get(item.parentID) || null;
    return titleOf(parent).startsWith(CHAT_PICTURES_PARENT_TITLE_PREFIX);
  }
  return (
    Boolean(item.isRegularItem?.()) &&
    titleOf(item).startsWith(CHAT_PICTURES_PARENT_TITLE_PREFIX)
  );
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

/**
 * Opens Zotero's own Sync settings. Zotero 7 names that pane "sync"; later
 * versions name it "account".
 */
export function openZoteroSyncSettings(): void {
  const panes = (
    Zotero as unknown as {
      PreferencePanes: { builtInPanes: readonly { id: string }[] };
    }
  ).PreferencePanes.builtInPanes;
  const paneID =
    ["zotero-prefpane-account", "zotero-prefpane-sync"].find((id) =>
      panes.some((pane) => pane.id === id),
    ) || "zotero-prefpane-sync";
  (
    Zotero.Utilities.Internal as unknown as {
      openPreferences: (paneID: string, options?: object) => void;
    }
  ).openPreferences(paneID);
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
 * This computer's pictures parent by its saved key, trashed or not; null
 * when it is gone or is not one of ours.
 */
export function getChatPicturesParent(key: string): Zotero.Item | null {
  if (!key) return null;
  const item = Zotero.Items.getByLibraryAndKey(userLibraryID(), key);
  if (!item || !item.isRegularItem()) return null;
  return String(item.getField("title") || "").startsWith(
    CHAT_PICTURES_PARENT_TITLE_PREFIX,
  )
    ? (item as Zotero.Item)
    : null;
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
      fileBaseName: "llm-for-zotero-sync",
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

/** Every computer's data file in My Library that is not in the trash. */
export async function listSyncItems(): Promise<Zotero.Item[]> {
  const search = new Zotero.Search({ libraryID: userLibraryID() });
  search.addCondition("itemType", "is", "attachment");
  search.addCondition("title", "beginsWith", SYNC_ATTACHMENT_TITLE_PREFIX);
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

// ---------------------------------------------------------------------------
// Chat pictures
// ---------------------------------------------------------------------------

/** Makes this computer's pictures parent in the collection. */
export async function createChatPicturesParent(
  title: string,
  collection: Zotero.Collection,
): Promise<Zotero.Item> {
  const item = new Zotero.Item("document");
  item.libraryID = userLibraryID();
  item.setField("title", title);
  item.setCollections([collection.id]);
  // `skipSelect` is a real save option its type definitions leave out.
  await item.saveTx({ skipSelect: true } as Parameters<
    Zotero.Item["saveTx"]
  >[0]);
  return item;
}

/**
 * Makes a picture a child of this computer's parent from the file at
 * `tempPath`, named `<hash>.<ext>` (Zotero keeps the name and extension),
 * which is moved into Zotero's storage.
 */
export async function importChatPicture(
  tempPath: string,
  hash: string,
  mime: string,
  parent: Zotero.Item,
): Promise<Zotero.Item> {
  type ImportOptions = Parameters<typeof Zotero.Attachments.importFromFile>[0];
  try {
    const item = await Zotero.Attachments.importFromFile({
      file: tempPath,
      libraryID: userLibraryID(),
      parentItemID: parent.id,
      title: chatPictureTitle(hash),
      fileBaseName: hash,
      contentType: mime,
      // As createSyncItem: a rename, not a copy, and no selection change.
      moveFile: true,
      saveOptions: { skipSelect: true },
    } as ImportOptions);
    return item as Zotero.Item;
  } finally {
    await getIOUtils()
      ?.remove?.(tempPath, { ignoreAbsent: true })
      .catch(() => undefined);
  }
}

/**
 * Every chat picture in My Library that is not in the trash, and this
 * computer's own in the trash too (the children of its parent).
 */
export async function listChatPictureItems(
  parent: Zotero.Item | null,
): Promise<Zotero.Item[]> {
  const search = new Zotero.Search({ libraryID: userLibraryID() });
  search.addCondition("itemType", "is", "attachment");
  search.addCondition("title", "beginsWith", CHAT_PICTURE_TITLE_PREFIX);
  const ids = new Set((await search.search()) as number[]);
  for (const id of parent?.getAttachments(true) || []) ids.add(id);
  const items = (await Zotero.Items.getAsync([...ids])) as Zotero.Item[];
  return items.filter(
    (item) =>
      item.isAttachment() &&
      Boolean(hashFromChatPictureTitle(String(item.getField("title") || ""))),
  );
}

/** Asks Zotero to fetch one chat picture's file ("as needed" mode). */
export async function downloadChatPictureFile(
  item: Zotero.Item,
): Promise<void> {
  if (!hashFromChatPictureTitle(String(item.getField("title") || ""))) return;
  await Zotero.Sync.Runner.downloadFile(item);
}

/** The library's version: it changes whenever Zotero sync brings changes. */
export function userLibraryVersion(): number {
  return Number(
    (Zotero.Libraries.userLibrary as { libraryVersion?: number })
      .libraryVersion || 0,
  );
}
