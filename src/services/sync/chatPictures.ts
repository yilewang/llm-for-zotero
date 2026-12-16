/**
 * Chat pictures: each file a synced chat names by content hash (a pasted
 * screenshot inside a message, a file in the chat attachment store) travels
 * once, as its own Zotero attachment, and is never uploaded again
 * (tmp/sync-design/picture-storage-design.md).
 *
 * - A picture is an attachment titled with its full hash, a child of a
 *   parent item of the computer that published it. A computer creates,
 *   restores and trashes only the children of its own parent (one writer
 *   per item); the others only read them.
 * - Every computer finds a picture by the hash in its title and checks the
 *   bytes against it before using them.
 * - Pictures go to the Zotero trash only when no chat names them on any
 *   computer still syncing; the plugin never erases one.
 *
 * The sync cycle (syncEngine.ts) calls fetchChatPictures before it applies
 * the other computers' chats, and settleChatPictures after.
 */
import { appLogger } from "../../core/logging";
import { getIOUtils } from "../../utils/geckoFs";
import { yieldWhenBusy } from "../../utils/mainThreadTurns";
import { readStringPref, writePref } from "../../utils/pluginPrefs";
import {
  findAttachmentBlobPath,
  MAX_CHAT_FILE_BYTES,
  persistAttachmentBlob,
} from "../attachmentStorage";
import {
  getSyncSections,
  type NamedSyncFile,
  type SyncSection,
} from "./syncSection";
import {
  readCheckedFileInWorker,
  saveFileInWorker,
  type SyncFileSource,
} from "./syncWorkerClient";
import {
  chatPicturesParentTitle,
  createChatPicturesParent,
  downloadChatPictureFile,
  ensureSyncCollection,
  getChatPicturesParent,
  hashFromChatPictureTitle,
  importChatPicture,
  listChatPictureItems,
  restoreSyncItem,
  syncItemWaitsForUpload,
  trashSyncItem,
  userLibraryVersion,
} from "./zoteroSyncFiles";

/** Per cycle; a later cycle does the rest (a first sync of a long history). */
const PUBLISH_MAX_ITEMS = 10;
const PUBLISH_MAX_BYTES = 20 * 1024 * 1024;
const FETCH_MAX_DOWNLOADS = 10;
const FETCH_MAX_BYTES = 50 * 1024 * 1024;
const DUPLICATE_CHECKS_PER_CYCLE = 10;
/** How long a picture no chat names stays before its item is trashed. */
const UNUSED_DAYS = 7;
/** A picture held back by another computer is checked again after this. */
const ELSEWHERE_CHECK_MS = 60 * 60 * 1000;
/** The index is built again after this, also when nothing announced a change. */
const INDEX_MAX_AGE_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Local state (per computer, never synced)
// ---------------------------------------------------------------------------

type PictureState = {
  /** This computer's pictures parent. */
  parentKey?: string;
  /** Own pictures no chat names, by hash: since when (this computer's time). */
  unused?: Record<string, number>;
};

function readState(): PictureState {
  const raw = readStringPref("syncPictures");
  if (!raw) return {};
  try {
    return JSON.parse(raw) as PictureState;
  } catch {
    return {};
  }
}

function writeState(state: PictureState): void {
  writePref("syncPictures", JSON.stringify(state));
}

type PictureEntry = { item: Zotero.Item; own: boolean };

type PictureIndex = {
  version: number;
  builtAt: number;
  parentKey: string;
  byHash: Map<string, PictureEntry[]>;
};

/** The picture items of the library; see currentIndex. */
let index: PictureIndex | null = null;
/** Own items made or restored this session, until Zotero has uploaded them. */
const uploading = new Set<Zotero.Item>();
let parentTrashedLogged = false;
/** When the other computers' files were last searched for due pictures. */
let elsewhereCheckedAt = 0;

/**
 * Forgets which pictures are this computer's: after a copied profile took a
 * new computer ID (the other copy owns them) or an account switch.
 */
export function forgetChatPictures(): void {
  writePref("syncPictures", "");
  index = null;
  uploading.clear();
}

/** Whether pictures this computer published still wait for Zotero's upload. */
export function chatPicturesWaitForUpload(): boolean {
  for (const item of uploading) {
    if (item.deleted || !syncItemWaitsForUpload(item)) uploading.delete(item);
  }
  return uploading.size > 0;
}

// ---------------------------------------------------------------------------
// Where a picture is on this computer
// ---------------------------------------------------------------------------

function fileSections(): SyncSection[] {
  return getSyncSections().filter((section) => section.fileReferences);
}

/** Every file the sections' last reads name, by hash. */
export function namedChatPictures(): Map<string, NamedSyncFile> {
  const named = new Map<string, NamedSyncFile>();
  for (const section of fileSections()) {
    for (const [hash, file] of section.namedFiles?.() || []) {
      if (!named.has(hash)) named.set(hash, file);
    }
  }
  return named;
}

function inlineInfo(hash: string): { mime: string; size: number } | undefined {
  for (const section of fileSections()) {
    const info = section.inlineFileInfo?.(hash);
    if (info) return info;
  }
  return undefined;
}

/**
 * Where this computer has a picture: its attachment store, or a message
 * that holds it; null when it is not here. Also used for backups.
 */
export async function chatPictureSource(
  hash: string,
): Promise<SyncFileSource | null> {
  const path = await findAttachmentBlobPath(hash);
  if (path) return { path };
  for (const section of fileSections()) {
    const inline = await section.loadInlineFile?.(hash);
    if (inline) return { dataUrl: inline.dataUrl };
  }
  return null;
}

/**
 * Whether this computer has a picture: inside a message of a chat read
 * this cycle (known without reading), or in its attachment store. Never
 * remembered: a chat deleted since takes its pictures with it.
 */
async function isHere(hash: string): Promise<boolean> {
  return Boolean(inlineInfo(hash) || (await findAttachmentBlobPath(hash)));
}

function storeName(hash: string, ext: string): string {
  return `${hash.slice(0, 12)}.${ext}`;
}

/**
 * Puts a picture held inside a message here into the store, where an
 * arriving chat that names it finds it. False when it is not here.
 */
async function storeFromMessage(
  hash: string,
  named: NamedSyncFile | undefined,
): Promise<boolean> {
  if (!inlineInfo(hash)) return false;
  const source = await chatPictureSource(hash);
  if (!source) return false;
  const ext = extensionFor(mimeFor(hash, named));
  const temp = PathUtils.join(Zotero.getTempDirectory().path, `${hash}.${ext}`);
  try {
    if (!(await saveFileInWorker(source, hash, temp))) return false;
    const bytes = await readCheckedFileInWorker(temp, hash);
    if (!bytes) return false;
    await persistAttachmentBlob(storeName(hash, ext), bytes);
    return true;
  } finally {
    await getIOUtils()
      ?.remove?.(temp, { ignoreAbsent: true })
      .catch(() => undefined);
  }
}

/** A picture's size here, or null when it cannot be seen. */
async function sizeHere(hash: string): Promise<number | null> {
  const inline = inlineInfo(hash);
  if (inline) return inline.size;
  const path = await findAttachmentBlobPath(hash);
  if (!path) return null;
  try {
    const info = await getIOUtils()?.stat?.(path);
    return typeof info?.size === "number" ? info.size : null;
  } catch {
    return null;
  }
}

function extensionFor(mime: string): string {
  const sub = mime.split("/")[1] || "bin";
  return sub === "jpeg" ? "jpg" : sub.replace(/[^a-z0-9]/gi, "") || "bin";
}

function mimeFor(hash: string, named: NamedSyncFile | undefined): string {
  return (
    named?.mime ||
    inlineInfo(hash)?.mime ||
    "application/octet-stream"
  ).toLowerCase();
}

// ---------------------------------------------------------------------------
// The index of picture items
// ---------------------------------------------------------------------------

/**
 * The picture items of the library by hash. Built from one title search,
 * and again only when Zotero's sync changed the library, after this
 * computer's own writes, or after an hour (a quiet cycle searches nothing).
 */
async function currentIndex(parent: Zotero.Item | null): Promise<{
  index: PictureIndex;
  fresh: boolean;
}> {
  const version = userLibraryVersion();
  const parentKey = parent?.key || "";
  if (
    index &&
    index.version === version &&
    index.parentKey === parentKey &&
    Date.now() - index.builtAt < INDEX_MAX_AGE_MS
  ) {
    return { index, fresh: false };
  }
  const byHash = new Map<string, PictureEntry[]>();
  for (const item of await listChatPictureItems(parent)) {
    await yieldWhenBusy();
    const hash = hashFromChatPictureTitle(String(item.getField("title") || ""));
    const entries = byHash.get(hash) || [];
    entries.push({
      item,
      own: Boolean(parentKey) && item.parentKey === parentKey,
    });
    byHash.set(hash, entries);
  }
  index = { version, builtAt: Date.now(), parentKey, byHash };
  return { index, fresh: true };
}

function liveEntries(entries: PictureEntry[] | undefined): PictureEntry[] {
  return (entries || []).filter((entry) => !entry.item.deleted);
}

// ---------------------------------------------------------------------------
// Fetch: before the other computers' chats are applied
// ---------------------------------------------------------------------------

/**
 * Brings the pictures the chats name into this computer's store when they
 * are not here: those of the chats here (one waiting for a picture), and
 * those of the arriving chats, which import takes from the store only (a
 * copy inside another message here is put there first). They come from
 * any computer's item with that hash: one whose file is here first, then,
 * in "download files as needed" mode, by asking Zotero for it. Bytes that
 * do not match the hash are never used. A picture not found stays
 * waiting; nothing else waits for it.
 */
export async function fetchChatPictures(
  local: ReadonlyMap<string, NamedSyncFile>,
  incoming: ReadonlyMap<string, NamedSyncFile>,
  downloadOnDemand: boolean,
): Promise<{ arrived: number; more: boolean }> {
  const wanted = new Map([...local, ...incoming]);
  const missing: string[] = [];
  for (const [hash, named] of wanted) {
    await yieldWhenBusy();
    if (incoming.has(hash)) {
      if (await findAttachmentBlobPath(hash)) continue;
      if (await storeFromMessage(hash, named)) continue;
    } else if (await isHere(hash)) {
      continue;
    }
    missing.push(hash);
  }
  if (!missing.length) return { arrived: 0, more: false };
  const parent = getChatPicturesParent(readState().parentKey || "");
  const { index: pictures } = await currentIndex(parent);
  let arrived = 0;
  let downloads = 0;
  let bytesRead = 0;
  let more = false;
  for (const hash of missing) {
    const entries = pictures.byHash.get(hash) || [];
    // Live items, and this computer's own in the trash (their file is
    // still here).
    const candidates = entries.filter(
      (entry) => !entry.item.deleted || entry.own,
    );
    for (const entry of candidates) {
      await yieldWhenBusy();
      if (bytesRead >= FETCH_MAX_BYTES) {
        more = true;
        break;
      }
      let path = (await entry.item.getFilePathAsync()) || "";
      if (!path && downloadOnDemand) {
        if (downloads >= FETCH_MAX_DOWNLOADS) {
          more = true;
          continue;
        }
        downloads++;
        try {
          await downloadChatPictureFile(entry.item);
        } catch (err) {
          appLogger.warn(`LLM sync: download of picture ${hash} failed`, err);
        }
        path = (await entry.item.getFilePathAsync()) || "";
      }
      if (!path) continue;
      const bytes = await readCheckedFileInWorker(path, hash);
      if (!bytes) {
        appLogger.warn(
          `LLM sync: picture item ${entry.item.key} does not hold picture ${hash}`,
        );
        continue;
      }
      bytesRead += bytes.byteLength;
      const ext = PathUtils.filename(path).split(".").pop() || "";
      await persistAttachmentBlob(
        storeName(hash, ext || extensionFor(mimeFor(hash, wanted.get(hash)))),
        bytes,
      );
      arrived++;
      break;
    }
  }
  return { arrived, more };
}

// ---------------------------------------------------------------------------
// Publish, duplicates and clean-up: after the chats are applied
// ---------------------------------------------------------------------------

export type SettleInput = {
  /** Every picture the chats name: those read here and those applied. */
  named: ReadonlyMap<string, NamedSyncFile>;
  /** Every chat could be read this cycle (none skipped or unreadable). */
  allRead: boolean;
  /** Which of these pictures another computer still syncing names. */
  namedElsewhere: (hashes: string[]) => Promise<Set<string>>;
  /** The sync collection's saved key, for a new parent. */
  collectionKey: string;
  /** For a new parent's title. */
  computerName: string;
  downloadOnDemand: boolean;
};

/**
 * Publishes the pictures the chats name that no computer has published
 * (restoring this computer's own copy from the trash where there is one),
 * trashes this computer's duplicate of a picture another computer also
 * published, and trashes this computer's pictures no chat names any more.
 * `published`: every picture named and here has a live item.
 */
export async function settleChatPictures(
  input: SettleInput,
): Promise<{ more: boolean; published: boolean }> {
  const state = readState();
  let parent = getChatPicturesParent(state.parentKey || "");
  if (parent?.deleted) {
    // The user trashed it: never undone here.
    if (!parentTrashedLogged) {
      appLogger.warn(
        "LLM sync: this computer's chat pictures are in the Zotero trash; pictures are not published from here",
      );
      parentTrashedLogged = true;
    }
    return { more: false, published: false };
  }
  parentTrashedLogged = false;
  const { index: pictures, fresh } = await currentIndex(parent);
  let changed = false;

  // Publish.
  let made = 0;
  let madeBytes = 0;
  let more = false;
  let published = true;
  for (const [hash, named] of input.named) {
    await yieldWhenBusy();
    const entries = pictures.byHash.get(hash);
    if (liveEntries(entries).length) continue;
    if (!(await isHere(hash))) continue;
    const ownTrashed = (entries || []).find((entry) => entry.own);
    if (ownTrashed) {
      await restoreSyncItem(ownTrashed.item);
      uploading.add(ownTrashed.item);
      changed = true;
      continue;
    }
    const size = await sizeHere(hash);
    if (size === null || size > MAX_CHAT_FILE_BYTES) continue;
    if (made >= PUBLISH_MAX_ITEMS || madeBytes + size > PUBLISH_MAX_BYTES) {
      if (made > 0) {
        more = true;
        published = false;
        continue;
      }
    }
    if (!parent) {
      const collection = await ensureSyncCollection(input.collectionKey);
      // Zotero has not synced this library yet: publish after its sync.
      if (!collection) return { more: false, published: false };
      parent = await createChatPicturesParent(
        chatPicturesParentTitle(input.computerName),
        collection,
      );
      state.parentKey = parent.key;
      writeState(state);
    }
    const source = await chatPictureSource(hash);
    if (!source) continue;
    const mime = mimeFor(hash, named);
    const temp = PathUtils.join(
      Zotero.getTempDirectory().path,
      `${hash}.${extensionFor(mime)}`,
    );
    if (!(await saveFileInWorker(source, hash, temp))) {
      appLogger.warn(`LLM sync: picture ${hash} could not be read here`);
      continue;
    }
    const item = await importChatPicture(temp, hash, mime, parent);
    uploading.add(item);
    made++;
    madeBytes += size;
    changed = true;
  }

  // Duplicates: of two live copies, the one with the lowest key stays. This
  // computer trashes its own other copy once it has checked the one that
  // stays (from the server, the right bytes).
  if (fresh && parent) {
    let checks = 0;
    for (const [hash, entries] of pictures.byHash) {
      const live = liveEntries(entries);
      if (live.length < 2) continue;
      const own = live.find((entry) => entry.own);
      const stays = live.reduce((a, b) => (a.item.key < b.item.key ? a : b));
      if (!own || stays === own || stays.own) continue;
      if (checks >= DUPLICATE_CHECKS_PER_CYCLE) break;
      checks++;
      await yieldWhenBusy();
      let path = (await stays.item.getFilePathAsync()) || "";
      if (!path && input.downloadOnDemand) {
        await downloadChatPictureFile(stays.item).catch(() => undefined);
        path = (await stays.item.getFilePathAsync()) || "";
      }
      if (!path || !(await readCheckedFileInWorker(path, hash))) continue;
      await trashSyncItem(own.item);
      changed = true;
    }
  }

  // Clean-up of this computer's own pictures no chat names any more: here
  // for 7 days, and in no other computer's latest file (one that was
  // offline names it until it has seen the deletion; one that continued
  // the chat names it for good).
  if (input.allRead && parent) {
    const now = Date.now();
    const unused: Record<string, number> = {};
    const due = new Map<string, PictureEntry>();
    for (const [hash, entries] of pictures.byHash) {
      const own = liveEntries(entries).find((entry) => entry.own);
      if (!own || input.named.has(hash)) continue;
      const since = state.unused?.[hash] ?? now;
      unused[hash] = since;
      if (now - since >= UNUSED_DAYS * 24 * 60 * 60 * 1000) due.set(hash, own);
    }
    if (due.size && now - elsewhereCheckedAt >= ELSEWHERE_CHECK_MS) {
      elsewhereCheckedAt = now;
      const elsewhere = await input.namedElsewhere([...due.keys()]);
      for (const [hash, own] of due) {
        if (elsewhere.has(hash)) continue;
        await yieldWhenBusy();
        await trashSyncItem(own.item);
        delete unused[hash];
        changed = true;
      }
    }
    if (JSON.stringify(unused) !== JSON.stringify(state.unused || {})) {
      state.unused = unused;
      writeState(state);
    }
  }

  // What this computer changed is read again with the next index.
  if (changed) index = null;
  return { more, published };
}
