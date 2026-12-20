/**
 * Sync section for chats: library chats and paper chats of all four
 * conversation systems (the plugin's own agent, Claude Code, Codex and
 * Antigravity).
 *
 * Identity. A chat travels under a sync ID: its random instance ID when it
 * has one, otherwise a random ID made once (older chats carry a made-up
 * "legacy-instance:" value). The table below maps each sync ID to the chat's
 * local key, which never leaves this computer. A message travels under its
 * permanent ID, with the message before it (`p`), its fixed order key (`o`)
 * and its edit stamp (`e`), all kept by the chat stores
 * (conversationStore/messageSyncFields.ts).
 *
 * Local numbers. Messages name papers, notes, collections and other chats by
 * local numbers. Export turns them into library + key ("u:ABCD1234" in My
 * Library, "g123:ABCD1234" in group 123) and other chats into sync IDs;
 * import turns them back. A reference that cannot be resolved here is left
 * out locally, but the message as it arrived is kept in the table, so this
 * computer sends it on unchanged and nothing is lost on the way.
 *
 * Files. Pictures inside messages travel as "blob:<sha256>:<type>" and
 * attachments by content hash; each file travels once, as a chat picture of
 * its own (chatPictures.ts).
 *
 * Holding area. A chat whose library or paper is not on this computer is
 * kept in the table, never under a made-up local number, and placed once the
 * paper arrives (checked at every sync).
 *
 * Edits. Of two versions of one message, the one with the larger edit stamp
 * wins, whatever else changed in either chat; equal stamps go to the content,
 * so every computer picks the same.
 *
 * Deletions. A message the user deleted travels in `deletes`, with the edit
 * stamp the deletion saw and its turn (the chat stores record it when the
 * user deletes, messageRemovals.ts). A message that is only missing here is
 * not deleted: one the store's length limit trimmed is still sent (it is
 * carried), and two computers that both changed a chat keep everything
 * neither deleted. A later edit of a deleted message, made without seeing
 * the deletion, outlives it, and then its whole turn stays (settleChat).
 * A whole chat the user deleted becomes a deletion record (the engine's
 * tombstone, see recordChatDeletion). When one computer deleted a chat that
 * another continued, the chat stays, marked `deletedOn` that computer, and
 * every computer asks whether to delete it here too (keepDeletedChat).
 *
 * Offline on two computers. When both continued the same chat after the
 * last message they share, the branch that started first stays; the other
 * becomes a chat of its own (a fork, `forkOf` the first chat), titled
 * "… (branch)". Its ID is the first chat's ID and the branch's first
 * message ID, so every computer that makes the same merge makes the same
 * fork, and a fork made twice is merged, never duplicated. Anything else
 * (a delete in the middle, an older message one side lacks) is a union.
 */
import { pendingDeletionStore } from "../../../core/conversations/pendingDeletionStore";
import {
  conversationRepository,
  type ConversationCatalogEntry,
} from "../../../core/conversations/repository";
import {
  CONVERSATION_SYSTEMS,
  isConversationSystem,
  type ConversationSystem,
} from "../../../core/conversations/conversationSystems";
import { appLogger } from "../../../core/logging";
import type { StoredChatMessage } from "../../../utils/chatStore";
import {
  mergeAnswerHighlights,
  readAnswerHighlights,
  type AnswerHighlight,
} from "../../../shared/conversationStore/answerHighlights";
import type { HighlightUpdate } from "../../../shared/conversationStore/answerHighlightStore";
import type { MessageSyncFields } from "../../../shared/conversationStore/messageSyncFields";
import { replaceOwnerAttachmentRefs } from "../../../utils/attachmentRefStore";
import { t } from "../../../utils/i18n";
import {
  adoptLocalFile,
  findAttachmentBlobPath,
  messageFileHashes,
} from "../../attachmentStorage";
import { resolveGeneratedImageLocalPath } from "../../images/generatedImageAssets";
import type { GeneratedChatImage } from "../../../shared/types";
import {
  filterWithTurns,
  sortWithTurns,
  yieldWhenBusy,
} from "../../../utils/mainThreadTurns";
import { stringifyWithTurns } from "../../../utils/jsonWithTurns";
import { hashSyncData } from "../syncMerge";
import { encodeFileInWorker, hashDataUrlInWorker } from "../syncWorkerClient";
import {
  getComputerId,
  getSyncComputers,
  onSyncStatusChanged,
  recordUserDeletion,
  scheduleSync,
} from "../syncEngine";
import {
  isNewerChange,
  loadLocalSyncRecords,
  type SyncRecord,
} from "../syncRecords";
import { setConversationOrigins } from "../../../core/conversations/conversationOrigins";
import {
  SyncSectionBusyError,
  type InlineSyncFile,
  type LocalSyncItem,
  type LocalSyncSnapshot,
  type NamedSyncFile,
  type SyncChange,
  type SyncMergeResult,
  type SyncSection,
  type SyncSectionContext,
} from "../syncSection";
import { oncePerDatabase } from "../../../shared/oncePerDatabase";

// ---------------------------------------------------------------------------
// Data as it travels
// ---------------------------------------------------------------------------

export type PortableMessage = Record<string, unknown> & {
  /** The permanent ID (sync_id). */
  id: string;
  /** The message before it when it was stored; absent for the first. */
  p?: string;
  /** The fixed order key (order_at). */
  o: number;
  /** The edit stamp (edit_stamp). */
  e: number;
  answerHighlights?: AnswerHighlight[];
  role: "user" | "assistant";
  text: string;
  timestamp: number;
};

/** A user's deletion of one message, as it travels. */
export type ChatDelete = {
  /** The message's permanent ID. */
  id: string;
  /** The edit stamp the deletion saw. */
  e: number;
  /** The turn: its question's permanent ID. */
  t: string;
};

/** Which computer deleted a chat that another continued, and when. */
export type ChatDeletedOn = { by: string; at: number };

export type ChatData = {
  system: ConversationSystem;
  kind: "global" | "paper";
  /** "u" for My Library, "g<groupID>" for a group library. */
  lib: string;
  /** The paper's item key, for a paper chat. */
  paper?: string;
  title?: string;
  /**
   * When the title was set (titleTime.ts): the later title wins, whatever
   * happened to the messages. Absent for 0 (unknown, or automatic and old).
   */
  ta?: number;
  messages: PortableMessage[];
  /** The user's deletions of messages of this chat, by message ID. */
  deletes?: ChatDelete[];
  /** Deleted on another computer while continued on one. */
  deletedOn?: ChatDeletedOn;
  /** The `at` of the deletion the user chose to keep the chat after. */
  keptAfter?: number;
  /** For a fork: the ID of the chat it branched from. */
  forkOf?: string;
};

/**
 * A chat travels whole: reading only its newest messages would make a
 * rewrite drop the older ones. The stores hand rows over in turns.
 */
const ALL_MESSAGES = Number.MAX_SAFE_INTEGER;
const LIBRARY_REF = /^(u|g\d+)$/;
const ITEM_REF = /^(u|g\d+):[A-Z0-9]{8}$/;
const BLOB_REF = /^blob:([a-f0-9]{64}):([\w.+-]+\/[\w.+-]+)$/;
/** Inline pictures shorter than this stay inline. */
const INLINE_DATA_LIMIT = 2048;

const ITEM_ID_FIELDS = new Set([
  "itemId",
  "contextItemId",
  "noteItemId",
  "parentItemId",
  "paperItemID",
]);
const DROPPED_FIELDS = new Set([
  "mineruCacheDir",
  "storedPath",
  "conversationGeneration",
  "conversationID",
]);
/** Links that mean something only on the computer that made the message. */
const LOCAL_LINK_FIELDS = [
  "agentRunId",
  "documentId",
  "planDocumentId",
  "modelAttachments",
] as const;
/** The stores' sync columns travel as the message's own id, p, o and e. */
const SYNC_FIELD_NAMES = [
  "syncId",
  "parentSyncId",
  "orderAt",
  "editStamp",
] as const;
const DROPPED_MESSAGE_FIELDS = new Set<string>([
  "id",
  "conversationGeneration",
  ...SYNC_FIELD_NAMES,
  ...LOCAL_LINK_FIELDS,
]);
/** The travelling fields that are not message content. */
const PORTABLE_SYNC_KEYS = ["id", "p", "o", "e"] as const;

// ---------------------------------------------------------------------------
// Local table
// ---------------------------------------------------------------------------

const SYNC_CHATS_TABLE = "llm_for_zotero_sync_chats";

/**
 * The incoming form of messages this computer could not hold exactly, by
 * message ID: `e` is the edit stamp the message was stored with (a local
 * edit changes it, and the kept form no longer applies), `j` the form that
 * arrived, and `w` what it points at that is not here yet (see
 * waitingPointers). Stays on this computer.
 */
type KeptMessages = Record<
  string,
  { e: number; j: PortableMessage; w?: string[] }
>;

type ChatRow = {
  syncId: string;
  system: ConversationSystem;
  conversationKey: number | null;
  held: ChatData | null;
  kept: KeptMessages;
  /**
   * The chat's fields the store does not hold (deletedOn, keptAfter,
   * forkOf), as last written or chosen here.
   */
  note: ChatNote;
};

type ChatNote = {
  deletedOn?: ChatDeletedOn;
  keptAfter?: number;
  forkOf?: string;
};

const ensureTable = oncePerDatabase(async () => {
  await Zotero.DB.queryAsync(
    `CREATE TABLE IF NOT EXISTS ${SYNC_CHATS_TABLE} (
        sync_id TEXT PRIMARY KEY,
        system TEXT NOT NULL,
        conversation_key INTEGER,
        held_json TEXT,
        kept_json TEXT,
        note_json TEXT,
        updated_at INTEGER NOT NULL
      )`,
  );
  const columns = ((await Zotero.DB.queryAsync(
    `PRAGMA table_info(${SYNC_CHATS_TABLE})`,
  )) || []) as Array<{ name?: unknown }>;
  if (!columns.some((column) => column.name === "note_json")) {
    await Zotero.DB.queryAsync(
      `ALTER TABLE ${SYNC_CHATS_TABLE} ADD COLUMN note_json TEXT`,
    );
  }
  await Zotero.DB.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${SYNC_CHATS_TABLE}_local_idx
       ON ${SYNC_CHATS_TABLE} (system, conversation_key)`,
  );
});

function readNote(value: unknown): ChatNote {
  if (!value || typeof value !== "object") return {};
  const note = value as ChatNote;
  return {
    ...(isDeletedOn(note.deletedOn) ? { deletedOn: note.deletedOn } : {}),
    ...(isPositiveInteger(note.keptAfter) ? { keptAfter: note.keptAfter } : {}),
    ...(isChatId(note.forkOf) ? { forkOf: note.forkOf } : {}),
  };
}

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string" || !text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

const ROW_COLUMNS_SQL = `sync_id, system, conversation_key, held_json,
  kept_json, note_json`;

function readRow(row: Record<string, unknown>): ChatRow | null {
  const system = row.system;
  if (!isConversationSystem(system)) return null;
  const key = Number(row.conversation_key);
  const held = parseJson<ChatData | null>(row.held_json, null);
  return {
    syncId: String(row.sync_id),
    system,
    conversationKey: Number.isFinite(key) && key > 0 ? key : null,
    held: held && isChatData(held) ? held : null,
    kept: parseJson<KeptMessages>(row.kept_json, {}),
    note: readNote(parseJson<unknown>(row.note_json, {})),
  };
}

async function loadRows(): Promise<Map<string, ChatRow>> {
  await ensureTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT ${ROW_COLUMNS_SQL} FROM ${SYNC_CHATS_TABLE}`,
  )) || []) as Array<Record<string, unknown>>;
  const result = new Map<string, ChatRow>();
  for (const row of rows) {
    const read = readRow(row);
    if (read) result.set(read.syncId, read);
  }
  return result;
}

async function saveRow(row: ChatRow): Promise<void> {
  await ensureTable();
  await Zotero.DB.queryAsync(
    `INSERT OR REPLACE INTO ${SYNC_CHATS_TABLE}
     (sync_id, system, conversation_key, held_json, kept_json, note_json,
      updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      row.syncId,
      row.system,
      row.conversationKey,
      // A held chat is a whole chat: written with turns for Zotero.
      row.held ? await stringifyWithTurns(row.held) : null,
      await stringifyWithTurns(row.kept),
      JSON.stringify(row.note),
      Date.now(),
    ],
  );
}

async function deleteRow(syncId: string): Promise<void> {
  await ensureTable();
  await Zotero.DB.queryAsync(
    `DELETE FROM ${SYNC_CHATS_TABLE} WHERE sync_id = ?`,
    [syncId],
  );
}

function localIndexKey(system: ConversationSystem, key: number): string {
  return `${system}:${key}`;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

// ---------------------------------------------------------------------------
// Libraries, items, collections
// ---------------------------------------------------------------------------

function libraryRefFor(libraryID: number): string {
  if (libraryID === Zotero.Libraries.userLibraryID) return "u";
  const groupID = Zotero.Groups.getGroupIDFromLibraryID(libraryID);
  return groupID ? `g${groupID}` : "";
}

function libraryIdFor(ref: string): number {
  if (ref === "u") return Zotero.Libraries.userLibraryID;
  const match = /^g(\d+)$/.exec(ref);
  if (!match) return 0;
  const libraryID = Zotero.Groups.getLibraryIDFromGroupID(Number(match[1]));
  return typeof libraryID === "number" ? libraryID : 0;
}

function itemRefFor(itemID: unknown): string {
  const id = Number(itemID);
  if (!Number.isInteger(id) || id <= 0) return "";
  const item = Zotero.Items.get(id);
  if (!item) return "";
  const lib = libraryRefFor(item.libraryID);
  return lib ? `${lib}:${item.key}` : "";
}

function itemIdFor(ref: unknown): number {
  if (typeof ref !== "string" || !ITEM_REF.test(ref)) return 0;
  const [lib, key] = ref.split(":");
  const libraryID = libraryIdFor(lib);
  if (!libraryID) return 0;
  const id = Zotero.Items.getIDFromLibraryAndKey(libraryID, key);
  return typeof id === "number" ? id : 0;
}

function collectionRefFor(collectionID: unknown): string {
  const id = Number(collectionID);
  if (!Number.isInteger(id) || id <= 0) return "";
  const collection = Zotero.Collections.get(id);
  if (!collection) return "";
  const lib = libraryRefFor(collection.libraryID);
  return lib ? `${lib}:${collection.key}` : "";
}

function collectionIdFor(ref: unknown): number {
  if (typeof ref !== "string" || !ITEM_REF.test(ref)) return 0;
  const [lib, key] = ref.split(":");
  const libraryID = libraryIdFor(lib);
  if (!libraryID) return 0;
  const id = Zotero.Collections.getIDFromLibraryAndKey(libraryID, key);
  return typeof id === "number" ? id : 0;
}

// ---------------------------------------------------------------------------
// Inline pictures
// ---------------------------------------------------------------------------

type InlineChatFile = InlineSyncFile;
type InlinePictureInfo = { mime: string; size: number };

/**
 * Pictures found inline in messages exported this cycle, by hash, with the
 * message's own data URL text; the sync worker turns it into bytes only
 * when the picture is published. Emptied after each cycle: a chat whose
 * export is reused (exportCache) keeps only each picture's type and size,
 * and the text is read again from its messages if the file is needed.
 */
const inlineFiles = new Map<string, InlineChatFile>();

/** A picture stored inside a message of a synced chat: its type and size. */
function inlineChatFileInfo(hash: string): InlinePictureInfo | undefined {
  const fresh = inlineFiles.get(hash);
  if (fresh) return { mime: fresh.mime, size: fresh.size };
  for (const cached of exportCache.values()) {
    const info = cached.pictures.get(hash);
    if (info) return info;
  }
  return undefined;
}

/**
 * A picture stored inside a message of a synced chat, with its data URL:
 * from this cycle's exports, or read again from the chat that holds it.
 */
async function loadInlineChatFile(
  hash: string,
): Promise<InlineChatFile | undefined> {
  const fresh = inlineFiles.get(hash);
  if (fresh) return fresh;
  for (const cached of exportCache.values()) {
    if (!cached.pictures.has(hash)) continue;
    const messages = await storedChatMessages(
      cached.system,
      cached.conversationKey,
    );
    // Every picture of the chat is hashed in one pass: a publish that
    // needs one usually needs the others too.
    for (const message of messages) {
      await yieldWhenBusy();
      await collectInlinePictures(message);
    }
    const found = inlineFiles.get(hash);
    if (found) return found;
  }
  return undefined;
}

function isInlinePicture(value: string): boolean {
  return value.length >= INLINE_DATA_LIMIT && value.startsWith("data:");
}

/**
 * The inline pictures in a value, found without a promise per field: a
 * long chat has millions of fields and almost no pictures.
 */
function inlinePicturesIn(value: unknown, found: string[] = []): string[] {
  if (typeof value === "string") {
    if (isInlinePicture(value)) found.push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) inlinePicturesIn(entry, found);
  } else if (value && typeof value === "object") {
    for (const key in value) {
      inlinePicturesIn((value as Record<string, unknown>)[key], found);
    }
  }
  return found;
}

/** Hashes every inline picture of a value into `inlineFiles`. */
async function collectInlinePictures(value: unknown): Promise<void> {
  for (const picture of inlinePicturesIn(value)) {
    await inlineToBlobRef(picture);
  }
}

async function inlineToBlobRef(value: string): Promise<string | null> {
  if (!isInlinePicture(value)) return null;
  // Decoded and hashed in the worker, off Zotero's main thread.
  const info = await hashDataUrlInWorker(value);
  if (!info) return null;
  inlineFiles.set(info.hash, {
    dataUrl: value,
    mime: info.mime,
    size: info.size,
  });
  return `blob:${info.hash}:${info.mime}`;
}

/**
 * The files an incoming value names: its file references in text
 * ("blob:<hash>:<type>") and its contentHash fields. Found without a
 * promise per field: a long chat has millions of fields and few files.
 */
function fileNamesIn(
  value: unknown,
  found: { refs: Set<string>; hashes: Set<string> } = {
    refs: new Set(),
    hashes: new Set(),
  },
): { refs: Set<string>; hashes: Set<string> } {
  if (typeof value === "string") {
    if (BLOB_REF.test(value)) found.refs.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) fileNamesIn(entry, found);
  } else if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    for (const key in source) {
      const entry = source[key];
      if (key === "contentHash" && typeof entry === "string") {
        found.hashes.add(entry);
      } else {
        fileNamesIn(entry, found);
      }
    }
  }
  return found;
}

/** Where the files a value names are kept here, and their inline text. */
type FilesHere = {
  /** By hash: the kept file's path, or "" when it is not here. */
  paths: Map<string, string>;
  /** By file reference: the file as inline data, or undefined. */
  inline: Map<string, string | undefined>;
};

/**
 * Looks up the files a value names (fileNamesIn); with `encode`, reads
 * each referenced file as inline data, in the worker.
 */
async function filesHere(value: unknown, encode: boolean): Promise<FilesHere> {
  const { refs, hashes } = fileNamesIn(value);
  const paths = new Map<string, string>();
  const pathOf = async (hash: string) => {
    let path = paths.get(hash);
    if (path === undefined) {
      path = (await findAttachmentBlobPath(hash)) || "";
      paths.set(hash, path);
    }
    return path;
  };
  for (const hash of hashes) await pathOf(hash);
  const inline = new Map<string, string | undefined>();
  for (const ref of refs) {
    const match = BLOB_REF.exec(ref)!;
    const path = await pathOf(match[1]);
    if (encode) {
      inline.set(
        ref,
        path
          ? ((await encodeFileInWorker(path, match[2])) ?? undefined)
          : undefined,
      );
    }
  }
  return { paths, inline };
}

export type ChatBlobReference = { name?: string; mime?: string };

/** Orders references to one file: a specific type first, then by text. */
function referenceRank(reference: ChatBlobReference): string {
  const mime = reference.mime || "";
  const generic = !mime || mime === "application/octet-stream";
  return `${generic ? 1 : 0}|${mime}|${reference.name || ""}`;
}

/**
 * Keeps one reference per file, the same one on every computer whatever
 * order the chats are read in: the file is offered with its type.
 */
function addReference(
  into: Map<string, ChatBlobReference>,
  hash: string,
  reference: ChatBlobReference,
): void {
  const known = into.get(hash);
  if (!known || referenceRank(reference) < referenceRank(known)) {
    into.set(hash, reference);
  }
}

/** Every file a portable message names, by content hash. */
function collectMessageBlobs(
  value: unknown,
  into: Map<string, ChatBlobReference>,
): void {
  if (typeof value === "string") {
    const match = BLOB_REF.exec(value);
    if (match) addReference(into, match[1], { mime: match[2] });
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectMessageBlobs(entry, into);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const hash = record.contentHash;
  if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) {
    addReference(into, hash, {
      name: typeof record.name === "string" ? record.name : undefined,
      mime: typeof record.mimeType === "string" ? record.mimeType : undefined,
    });
  }
  for (const entry of Object.values(record)) collectMessageBlobs(entry, into);
}

function collectMessageBlobHashes(message: unknown): string[] {
  const found = new Map<string, ChatBlobReference>();
  collectMessageBlobs(message, found);
  return [...found.keys()];
}

/** The files named by the chats of the last read (namedFiles). */
let lastBlobReferences = new Map<string, ChatBlobReference>();

// ---------------------------------------------------------------------------
// Export and import of one message
// ---------------------------------------------------------------------------

type ChatIdLookup = {
  syncIdFor(system: ConversationSystem, key: number): string;
  localKeyFor(syncId: string): number;
  /**
   * When present, every answer an export took from outside the chat's own
   * rows (another chat's sync ID, a library, item or collection reference)
   * is recorded here, so a reused export can be checked against them.
   */
  answers?: Map<string, ExportAnswer>;
};

/** One answer an export used (see ChatIdLookup.answers). */
type ExportAnswer =
  | { k: "chat"; system: ConversationSystem; key: number; out: string }
  | { k: "lib" | "item" | "coll"; in: unknown; out: string };

function syncIdAnswer(
  lookup: ChatIdLookup,
  system: ConversationSystem,
  key: number,
): string {
  const out = lookup.syncIdFor(system, key);
  lookup.answers?.set(`chat|${system}|${key}`, { k: "chat", system, key, out });
  return out;
}

const REF_FUNCTIONS = {
  lib: (value: unknown) => libraryRefFor(Number(value)),
  item: itemRefFor,
  coll: collectionRefFor,
} as const;

function refAnswer(
  lookup: ChatIdLookup,
  kind: keyof typeof REF_FUNCTIONS,
  value: unknown,
): string {
  const out = REF_FUNCTIONS[kind](value);
  lookup.answers?.set(`${kind}|${String(value)}`, { k: kind, in: value, out });
  return out;
}

/** Whether an answer an export used is still the answer now. */
function answerHolds(answer: ExportAnswer, lookup: ChatIdLookup): boolean {
  if (answer.k === "chat") {
    return lookup.syncIdFor(answer.system, answer.key) === answer.out;
  }
  return REF_FUNCTIONS[answer.k](answer.in) === answer.out;
}

async function exportValue(
  value: unknown,
  lookup: ChatIdLookup,
): Promise<unknown> {
  // The pictures are hashed in the worker first; the rest is plain work,
  // done in one synchronous pass with no promise per field.
  const refs = new Map<string, string>();
  for (const picture of inlinePicturesIn(value)) {
    const ref = await inlineToBlobRef(picture);
    if (ref) refs.set(picture, ref);
  }
  return exportValueWith(value, lookup, refs);
}

function exportValueWith(
  value: unknown,
  lookup: ChatIdLookup,
  refs: ReadonlyMap<string, string>,
): unknown {
  if (typeof value === "string") {
    return refs.size ? (refs.get(value) ?? value) : value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value) {
      const exported = exportValueWith(entry, lookup, refs);
      if (exported !== undefined) out.push(exported);
    }
    return out;
  }
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const system = source.system;
  for (const [key, entry] of Object.entries(source)) {
    if (entry === undefined || DROPPED_FIELDS.has(key)) continue;
    if (key === "libraryID") {
      const ref = refAnswer(lookup, "lib", entry);
      if (ref) out[key] = ref;
    } else if (ITEM_ID_FIELDS.has(key)) {
      const ref = refAnswer(lookup, "item", entry);
      if (ref) out[key] = ref;
    } else if (key === "excludedItemIds" && Array.isArray(entry)) {
      out[key] = entry
        .map((id) => refAnswer(lookup, "item", id))
        .filter(Boolean);
    } else if (key === "collectionId") {
      const ref = refAnswer(lookup, "coll", entry);
      if (ref) out[key] = ref;
    } else if (key === "conversationKey" && isConversationSystem(system)) {
      const syncId = syncIdAnswer(lookup, system, Number(entry));
      if (syncId) out[key] = syncId;
    } else {
      out[key] = exportValueWith(entry, lookup, refs);
    }
  }
  return out;
}

async function importValue(
  value: unknown,
  lookup: ChatIdLookup,
): Promise<unknown> {
  // The files are looked up (and read) first; the rest is plain work, done
  // in one synchronous pass with no promise per field.
  return importValueWith(value, lookup, await filesHere(value, true));
}

function importValueWith(
  value: unknown,
  lookup: ChatIdLookup,
  files: FilesHere,
): unknown {
  if (typeof value === "string") {
    return files.inline.has(value) ? files.inline.get(value) : value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value) {
      const imported = importValueWith(entry, lookup, files);
      if (imported !== undefined) out.push(imported);
    }
    return out;
  }
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (entry === undefined) continue;
    if (key === "libraryID") {
      const id = typeof entry === "string" ? libraryIdFor(entry) : 0;
      if (id) out[key] = id;
    } else if (ITEM_ID_FIELDS.has(key)) {
      const id = itemIdFor(entry);
      if (id) out[key] = id;
    } else if (key === "excludedItemIds" && Array.isArray(entry)) {
      out[key] = entry.map(itemIdFor).filter(Boolean);
    } else if (key === "collectionId") {
      const id = collectionIdFor(entry);
      if (id) out[key] = id;
    } else if (key === "conversationKey" && typeof entry === "string") {
      const localKey = lookup.localKeyFor(entry);
      if (localKey) out[key] = localKey;
    } else if (key === "contentHash" && typeof entry === "string") {
      out[key] = entry;
      const path = files.paths.get(entry);
      if (path) out.storedPath = path;
    } else {
      const imported = importValueWith(entry, lookup, files);
      if (imported !== undefined) out[key] = imported;
    }
  }
  return out;
}

/**
 * What an incoming value points at that this computer does not have yet,
 * found the way importValue resolves it: `file:<hash>` (an attached file or
 * a picture), `chat:<syncId>`, `item:<ref>`, `collection:<ref>` and
 * `library:<ref>` (a group not here).
 */
function collectWaitingPointers(
  value: unknown,
  lookup: ChatIdLookup,
  files: FilesHere,
  into: Set<string>,
): void {
  if (typeof value === "string") {
    const match = BLOB_REF.exec(value);
    if (match && !files.paths.get(match[1])) {
      into.add(`file:${match[1]}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectWaitingPointers(entry, lookup, files, into);
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "libraryID") {
      if (typeof entry === "string" && !libraryIdFor(entry)) {
        into.add(`library:${entry}`);
      }
    } else if (ITEM_ID_FIELDS.has(key) || key === "excludedItemIds") {
      for (const ref of Array.isArray(entry) ? entry : [entry]) {
        if (typeof ref === "string" && !itemIdFor(ref)) {
          into.add(`item:${ref}`);
        }
      }
    } else if (key === "collectionId") {
      if (typeof entry === "string" && !collectionIdFor(entry)) {
        into.add(`collection:${entry}`);
      }
    } else if (key === "conversationKey" && typeof entry === "string") {
      if (!lookup.localKeyFor(entry)) into.add(`chat:${entry}`);
    } else if (key === "contentHash" && typeof entry === "string") {
      if (!files.paths.get(entry)) into.add(`file:${entry}`);
    } else {
      collectWaitingPointers(entry, lookup, files, into);
    }
  }
}

async function waitingPointers(
  message: PortableMessage,
  lookup: ChatIdLookup,
): Promise<string[]> {
  const found = new Set<string>();
  collectWaitingPointers(
    message,
    lookup,
    await filesHere(message, false),
    found,
  );
  return [...found].sort();
}

/** Whether a waiting pointer (see waitingPointers) is here now. */
async function pointerArrived(
  pointer: string,
  lookup: ChatIdLookup,
): Promise<boolean> {
  const split = pointer.indexOf(":");
  const kind = pointer.slice(0, split);
  const target = pointer.slice(split + 1);
  switch (kind) {
    case "file":
      return Boolean(await findAttachmentBlobPath(target));
    case "chat":
      return lookup.localKeyFor(target) > 0;
    case "item":
      return itemIdFor(target) > 0;
    case "collection":
      return collectionIdFor(target) > 0;
    case "library":
      return libraryIdFor(target) > 0;
    default:
      return false;
  }
}

function withoutLocalOnlyFields(
  message: StoredChatMessage,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(message)) {
    if (value === undefined || DROPPED_MESSAGE_FIELDS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * The message's sync fields as the store holds them. Every stored row has
 * them (the stores fill them when they start), so a row without them is a
 * fault, not an old message.
 */
function storedSyncFields(message: StoredChatMessage): MessageSyncFields {
  if (!message.syncId) {
    throw new Error("A stored message has no permanent ID");
  }
  return {
    syncId: message.syncId,
    parentSyncId: message.parentSyncId || "",
    orderAt: Math.floor(Number(message.orderAt)) || 0,
    editStamp: Math.floor(Number(message.editStamp)) || 0,
  };
}

/**
 * The hash of a file the message knows only by this computer's path (rows
 * written before files were kept by content when written): the file is
 * put in the store, so it travels like any other. Null when it is not
 * here or too large to travel.
 */
async function adoptedHash(
  path: string,
  name: string,
): Promise<{
  contentHash: string;
  sizeBytes: number;
  mimeType: string;
} | null> {
  const adopted = await adoptLocalFile(path, name || path);
  if (!adopted || !("contentHash" in adopted)) return null;
  const { contentHash, sizeBytes, mimeType } = adopted;
  return { contentHash, sizeBytes, mimeType };
}

/**
 * Images an agent generated, named by content; the path, which means
 * nothing elsewhere, stays here. An image with neither a hash nor a
 * picture address has nothing to show elsewhere and does not travel.
 */
async function portableGeneratedImages(value: unknown): Promise<unknown> {
  if (!Array.isArray(value)) return value;
  const out: unknown[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const image = { ...(entry as Record<string, unknown>) };
    const path = resolveGeneratedImageLocalPath(entry as GeneratedChatImage);
    delete image.path;
    // A file address names this computer's disk, like the path.
    if (typeof image.src === "string" && /^file:/i.test(image.src)) {
      delete image.src;
    }
    if (path && typeof image.contentHash !== "string") {
      const label = typeof image.label === "string" ? image.label : "";
      const adopted = await adoptedHash(path, label);
      if (adopted) Object.assign(image, adopted);
      else if (!image.src) continue;
    }
    out.push(image);
  }
  return out;
}

/**
 * Uploaded files named by content. Pictures pasted into the question are
 * inside the message already; an older upload known only by its path is
 * put in the store first.
 */
async function portableAttachments(value: unknown): Promise<unknown> {
  if (!Array.isArray(value)) return value;
  const out: unknown[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      out.push(entry);
      continue;
    }
    const file = entry as Record<string, unknown>;
    const path = typeof file.storedPath === "string" ? file.storedPath : "";
    if (
      !path ||
      file.category === "image" ||
      typeof file.contentHash === "string"
    ) {
      out.push(file);
      continue;
    }
    const name = typeof file.name === "string" ? file.name : "";
    const adopted = await adoptedHash(path, name);
    out.push(adopted ? { ...file, contentHash: adopted.contentHash } : file);
  }
  return out;
}

/** Generated images as this computer shows them: by a local path. */
function localGeneratedImages(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const image = { ...(entry as Record<string, unknown>) };
    if (typeof image.storedPath === "string") image.path = image.storedPath;
    delete image.storedPath;
    return image;
  });
}

async function exportMessage(
  message: StoredChatMessage,
  lookup: ChatIdLookup,
): Promise<PortableMessage> {
  const local = withoutLocalOnlyFields(message);
  if (local.generatedImages !== undefined) {
    local.generatedImages = await portableGeneratedImages(
      local.generatedImages,
    );
  }
  if (local.attachments !== undefined) {
    local.attachments = await portableAttachments(local.attachments);
  }
  const exported = (await exportValue(local, lookup)) as Record<
    string,
    unknown
  >;
  return withSyncFields(
    messageFields(exported),
    message.text || "",
    storedSyncFields(message),
  );
}

/** A travelling message from its content and the store's sync fields. */
function withSyncFields(
  content: Record<string, unknown>,
  text: string,
  fields: MessageSyncFields,
): PortableMessage {
  const out: Record<string, unknown> = { ...content };
  for (const key of PORTABLE_SYNC_KEYS) delete out[key];
  return {
    ...out,
    text,
    id: fields.syncId,
    ...(fields.parentSyncId ? { p: fields.parentSyncId } : {}),
    o: fields.orderAt,
    e: fields.editStamp,
  } as PortableMessage;
}

/** The store's sync fields of a travelling message. */
function portableSyncFields(message: PortableMessage): MessageSyncFields {
  return {
    syncId: message.id,
    parentSyncId: message.p || "",
    orderAt: message.o,
    editStamp: message.e,
  };
}

/** Token counts are read back as 0 when they were never stored. */
const ZERO_MEANS_UNSET = ["contextTokens", "contextWindow"];

function messageFields(
  message: Record<string, unknown>,
): Record<string, unknown> {
  const out = withoutEmptyValues(message) as Record<string, unknown>;
  for (const key of ZERO_MEANS_UNSET) {
    if (out[key] === 0) delete out[key];
  }
  return out;
}

/**
 * Leaves out values that say nothing (false, null, "", [] and {}): stores
 * read absent fields back as such values, and the travelling form must not
 * depend on that.
 */
function withoutEmptyValues(value: unknown): unknown {
  if (Array.isArray(value)) {
    // Positions matter (selectedTextPaperContexts lines up with
    // selectedTexts), so an empty entry becomes null rather than going.
    return value.map((entry) => {
      const cleaned = withoutEmptyValues(entry);
      return isEmpty(cleaned) ? null : cleaned;
    });
  }
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const cleaned = withoutEmptyValues(entry);
    if (!isEmpty(cleaned)) out[key] = cleaned;
  }
  return out;
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    value === "" ||
    (Array.isArray(value) && value.every((entry) => entry === null)) ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  );
}

async function importMessage(
  message: PortableMessage,
  lookup: ChatIdLookup,
): Promise<StoredChatMessage> {
  const rest: Record<string, unknown> = { ...message };
  for (const key of PORTABLE_SYNC_KEYS) delete rest[key];
  const imported = (await importValue(rest, lookup)) as Record<string, unknown>;
  if (imported.generatedImages !== undefined) {
    imported.generatedImages = localGeneratedImages(imported.generatedImages);
  }
  return {
    ...imported,
    role: message.role,
    text: message.text,
    timestamp: message.timestamp,
  } as StoredChatMessage;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * A permanent message ID: a random UUID, or for a message stored before IDs
 * existed its role and time ("user:1700000000000", "#<row>" added for a
 * duplicate). Plain ASCII, so the stores' SQL order and this file's order
 * of IDs agree.
 */
const MESSAGE_ID = /^[A-Za-z0-9:#._-]{1,200}$/;

/** A chat's sync ID: a UUID, or for a fork a UUID, "~" and a message ID. */
function isChatId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9:#._~-]{1,420}$/.test(value);
}

function isMessageId(value: unknown): value is string {
  return typeof value === "string" && MESSAGE_ID.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isPortableMessage(value: unknown): value is PortableMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const message = value as Partial<PortableMessage>;
  return (
    (message.role === "user" || message.role === "assistant") &&
    typeof message.text === "string" &&
    typeof message.timestamp === "number" &&
    Number.isFinite(message.timestamp) &&
    message.timestamp > 0 &&
    (message.answerHighlights === undefined ||
      (message.role === "assistant" &&
        Array.isArray(message.answerHighlights) &&
        !!readAnswerHighlights(message.answerHighlights))) &&
    isMessageId(message.id) &&
    (message.p === undefined ||
      (isMessageId(message.p) && message.p !== message.id)) &&
    isPositiveInteger(message.o) &&
    isPositiveInteger(message.e)
  );
}

function isMessageList(value: unknown): value is PortableMessage[] {
  return (
    Array.isArray(value) &&
    value.every(isPortableMessage) &&
    new Set(value.map((message) => message.id)).size === value.length
  );
}

function isChatDelete(value: unknown): value is ChatDelete {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entry = value as Partial<ChatDelete>;
  return (
    isMessageId(entry.id) &&
    isPositiveInteger(entry.e) &&
    isMessageId(entry.t) &&
    Object.keys(entry).length === 3
  );
}

function isDeletedOn(value: unknown): value is ChatDeletedOn {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entry = value as Partial<ChatDeletedOn>;
  return (
    typeof entry.by === "string" &&
    entry.by.length > 0 &&
    entry.by.length <= 200 &&
    isPositiveInteger(entry.at) &&
    Object.keys(entry).length === 2
  );
}

export function isChatData(value: unknown): value is ChatData {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const data = value as Partial<ChatData>;
  if (!isConversationSystem(data.system)) return false;
  if (data.kind !== "global" && data.kind !== "paper") return false;
  if (typeof data.lib !== "string" || !LIBRARY_REF.test(data.lib)) return false;
  if (data.kind === "paper") {
    if (typeof data.paper !== "string" || !/^[A-Z0-9]{8}$/.test(data.paper)) {
      return false;
    }
  } else if (data.paper !== undefined) {
    return false;
  }
  if (data.title !== undefined && typeof data.title !== "string") return false;
  if (data.ta !== undefined && !isPositiveInteger(data.ta)) return false;
  if (!isMessageList(data.messages)) return false;
  if (data.deletes !== undefined) {
    if (!Array.isArray(data.deletes)) return false;
    const ids = new Set<string>();
    for (const entry of data.deletes) {
      if (!isChatDelete(entry) || ids.has(entry.id)) return false;
      ids.add(entry.id);
    }
  }
  if (data.deletedOn !== undefined && !isDeletedOn(data.deletedOn)) {
    return false;
  }
  if (data.keptAfter !== undefined && !isPositiveInteger(data.keptAfter)) {
    return false;
  }
  if (data.forkOf !== undefined && !isChatId(data.forkOf)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Merge of a chat changed on two computers at once
// ---------------------------------------------------------------------------

/**
 * A chat's order, the same as the stores' (storedMessageDisplayOrderSql):
 * the fixed order key, a question before its answer, then the ID.
 */
function compareMessages(a: PortableMessage, b: PortableMessage): number {
  if (a.o !== b.o) return a.o - b.o;
  if (a.role !== b.role) return a.role === "user" ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Of two versions of one message, the one every computer keeps: the larger
 * edit stamp, and for equal stamps the larger content, so the pick never
 * depends on which computer merges.
 */
function laterVersion(a: PortableMessage, b: PortableMessage): PortableMessage {
  if (a.e !== b.e) return a.e > b.e ? a : b;
  // The usual case, the same message twice, without serializing it.
  if (sameFields(a, b)) return a;
  const x = JSON.stringify(sortKeys(a));
  const y = JSON.stringify(sortKeys(b));
  const winner = x >= y ? a : b;
  if ((a.answerHighlights || b.answerHighlights) && a.text === b.text) {
    return {
      ...winner,
      answerHighlights: mergeAnswerHighlights(
        a.answerHighlights || [],
        b.answerHighlights || [],
      ),
    };
  }
  return winner;
}

/**
 * The deletions of several versions of one chat together: one per message,
 * the one that saw the larger stamp (a deletion made again after an edit
 * brought the message back), sorted by message ID.
 */
function mergeDeletes(
  ...lists: Array<ReadonlyArray<ChatDelete> | undefined>
): ChatDelete[] {
  const byId = new Map<string, ChatDelete>();
  for (const list of lists) {
    for (const entry of list || []) {
      const known = byId.get(entry.id);
      if (
        !known ||
        entry.e > known.e ||
        (entry.e === known.e && entry.t > known.t)
      ) {
        byId.set(entry.id, entry);
      }
    }
  }
  return [...byId.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
}

/**
 * The messages a chat's deletions remove. A deletion removes its message
 * unless the message was edited after the deletion saw it (it has a larger
 * edit stamp: the edit was made without seeing the deletion). Then the
 * whole turn of that deletion stays, so no answer is left without its
 * question (Wayne's rule, 2026-12-06).
 */
async function deletedIds(
  messages: Iterable<PortableMessage>,
  deletes: ReadonlyArray<ChatDelete>,
): Promise<Set<string>> {
  const stamps = new Map<string, number>();
  for (const message of messages) {
    await yieldWhenBusy();
    stamps.set(message.id, message.e);
  }
  const keptTurns = new Set<string>();
  for (const entry of deletes) {
    await yieldWhenBusy();
    const stamp = stamps.get(entry.id);
    if (stamp !== undefined && stamp > entry.e) keptTurns.add(entry.t);
  }
  const gone = new Set<string>();
  for (const entry of deletes) {
    await yieldWhenBusy();
    if (!keptTurns.has(entry.t)) gone.add(entry.id);
  }
  return gone;
}

/** Of two notes that a chat was deleted elsewhere, the later one. */
function laterDeletedOn(
  a: ChatDeletedOn | undefined,
  b: ChatDeletedOn | undefined,
): ChatDeletedOn | undefined {
  if (!a || !b) return a || b;
  if (a.at !== b.at) return a.at > b.at ? a : b;
  return a.by >= b.by ? a : b;
}

/** The chat's note fields, left out when they say nothing. */
function noteFields(note: ChatNote): ChatNote {
  return {
    ...(note.deletedOn ? { deletedOn: note.deletedOn } : {}),
    ...(note.keptAfter ? { keptAfter: note.keptAfter } : {}),
    ...(note.forkOf ? { forkOf: note.forkOf } : {}),
  };
}

/**
 * A fork's title. It names no computer: every computer that makes the same
 * fork must make the same record.
 */
function forkTitle(title: string | undefined): string {
  return t("{title} (branch)").replace("{title}", title?.trim() || t("Chat"));
}

/**
 * Of two versions' titles, the one every computer keeps: the later title
 * time, and for equal times the larger text, so the pick never depends on
 * which computer merges.
 */
function laterTitle(a: ChatData, b: ChatData): { title?: string; ta?: number } {
  const x = { title: a.title?.trim() || "", ta: a.ta || 0 };
  const y = { title: b.title?.trim() || "", ta: b.ta || 0 };
  const pick =
    x.ta !== y.ta ? (x.ta > y.ta ? x : y) : x.title >= y.title ? x : y;
  return {
    ...(pick.title ? { title: pick.title } : {}),
    ...(pick.ta ? { ta: pick.ta } : {}),
  };
}

/** A fork's ID: its root chat's ID and the first message of its branch. */
function forkId(rootId: string, firstMessageId: string): string {
  return `${rootId}~${firstMessageId}`;
}

type ChatMerge = {
  data: ChatData;
  spawned: Array<{ id: string; data: ChatData }>;
};

/**
 * Two versions of one chat (`id`) together. `newer` (one of the two) gives
 * the chat's place and kind; the title is the later one (laterTitle).
 *
 * Each message both have is its later version (laterVersion); a message one
 * side lacks is gone only if the user deleted it. When both sides hold
 * messages the other never had after the last message they share, both
 * continued the chat: the branch whose first message sorts first stays, and
 * each other branch moves to a fork (with the shared start). Everything else
 * is a union, so a delete in the middle never looks like a fork.
 */
async function mergeChatData(
  id: string,
  a: ChatData,
  b: ChatData,
  newer: ChatData,
): Promise<ChatMerge> {
  // Two long histories: every pass over them gives Zotero its turns.
  const byId = new Map<string, PortableMessage>();
  const aIds = new Set<string>();
  const bIds = new Set<string>();
  for (const [message, ids] of [
    ...a.messages.map((m) => [m, aIds] as const),
    ...b.messages.map((m) => [m, bIds] as const),
  ]) {
    await yieldWhenBusy();
    ids.add(message.id);
    const known = byId.get(message.id);
    byId.set(message.id, known ? laterVersion(known, message) : message);
  }
  const deletes = mergeDeletes(a.deletes, b.deletes);
  const gone = await deletedIds(byId.values(), deletes);
  const all = await sortWithTurns(
    await filterWithTurns(byId.values(), (message) => !gone.has(message.id)),
    compareMessages,
  );
  // The messages only one side has after the last message both share.
  const aNew: PortableMessage[] = [];
  const bNew: PortableMessage[] = [];
  for (const message of all) {
    await yieldWhenBusy();
    const inA = aIds.has(message.id);
    const inB = bIds.has(message.id);
    if (inA && inB) {
      aNew.length = 0;
      bNew.length = 0;
    } else if (inA) aNew.push(message);
    else if (inB) bNew.push(message);
  }
  const rootId = a.forkOf || b.forkOf || id;
  const fields = {
    system: newer.system,
    kind: newer.kind,
    lib: newer.lib,
    ...(newer.paper ? { paper: newer.paper } : {}),
  };
  const titled = laterTitle(a, b);
  const spawned: ChatMerge["spawned"] = [];
  let kept = all;
  if (aNew.length && bNew.length) {
    const [stays, moves] =
      compareMessages(aNew[0], bNew[0]) < 0 ? [aNew, bNew] : [bNew, aNew];
    const staying = new Set(stays.map((m) => m.id));
    const moving = new Set(moves.map((m) => m.id));
    kept = await filterWithTurns(all, (m) => !moving.has(m.id));
    const forkDeletes = await filterWithTurns(
      deletes,
      (entry) => !staying.has(entry.id),
    );
    const forkMessages = await filterWithTurns(all, (m) => !staying.has(m.id));
    spawned.push({
      id: forkId(rootId, moves[0].id),
      data: {
        ...fields,
        // Title time 0: any rename of the fork is later.
        title: forkTitle(titled.title),
        messages: forkMessages,
        ...(forkDeletes.length ? { deletes: forkDeletes } : {}),
        forkOf: rootId,
      },
    });
  }
  const forkOf = newer.forkOf || a.forkOf || b.forkOf;
  return {
    data: {
      ...fields,
      ...titled,
      messages: kept,
      ...(deletes.length ? { deletes } : {}),
      ...noteFields({
        deletedOn: laterDeletedOn(a.deletedOn, b.deletedOn),
        keptAfter: Math.max(a.keptAfter || 0, b.keptAfter || 0),
        forkOf,
      }),
    },
    spawned,
  };
}

// ---------------------------------------------------------------------------
// Reading this computer's chats
// ---------------------------------------------------------------------------

type ReadChat = {
  entry: ConversationCatalogEntry;
  hash: string;
  data: ChatData;
  /** The stored messages the read was made from, by permanent ID. */
  stored: Map<string, StoredChatMessage>;
  /** A trimmed message may travel in the sync log without a row to patch. */
  inRows: ReadonlySet<string | undefined>;
};

/**
 * The hash of each chat the last read offered, by sync ID, so apply can
 * tell whether a chat changed since.
 */
let lastRead = new Map<string, string>();

/**
 * A chat's last export, reused while nothing it was made from changed, so
 * a cycle in which nothing changed reads no message rows and hashes
 * nothing. `key` holds what the export read from the chat's own rows: the
 * chat's change counter (raised by the database on any change of its
 * messages, removals or title), its catalog place and title, and its sync
 * row's kept messages and note. `answers` holds what it took from outside
 * (other chats' sync IDs, library, item and collection references), each
 * checked again every cycle.
 */
type CachedExport = {
  key: string;
  answers: ExportAnswer[];
  system: ConversationSystem;
  conversationKey: number;
  hash: string;
  data: ChatData;
  /** The files the chat names, and its inline pictures' types and sizes. */
  blobs: Map<string, ChatBlobReference>;
  pictures: Map<string, InlinePictureInfo>;
};

/** By sync ID; holds the chats of the last read only. */
let exportCache = new Map<string, CachedExport>();

function exportCacheKey(
  entry: ConversationCatalogEntry,
  row: ChatRow,
  counter: number | undefined,
): string {
  return JSON.stringify([
    counter ?? -1,
    entry.system,
    entry.conversationKey,
    entry.kind,
    entry.libraryID,
    entry.paperItemID || 0,
    entry.title || "",
    row.kept,
    row.note,
  ]);
}

/**
 * The chat's export: the cached one while its key and every answer it used
 * still hold, else read again (and cached).
 */
async function exportChat(
  entry: ConversationCatalogEntry,
  row: ChatRow,
  lookup: ChatIdLookup,
  counters: Map<number, number>,
  next: Map<string, CachedExport>,
): Promise<CachedExport | null> {
  const key = exportCacheKey(entry, row, counters.get(entry.conversationKey));
  const cached = exportCache.get(row.syncId);
  if (
    cached?.key === key &&
    cached.answers.every((answer) => answerHolds(answer, lookup))
  ) {
    next.set(row.syncId, cached);
    return cached;
  }
  const answers = new Map<string, ExportAnswer>();
  const read = await readChat(entry, row, { ...lookup, answers });
  if (!read) return null;
  const blobs = new Map<string, ChatBlobReference>();
  for (const message of read.data.messages) {
    await yieldWhenBusy();
    collectMessageBlobs(message, blobs);
  }
  const pictures = new Map<string, InlinePictureInfo>();
  for (const hash of blobs.keys()) {
    const inline = inlineFiles.get(hash);
    if (inline) pictures.set(hash, { mime: inline.mime, size: inline.size });
  }
  const made: CachedExport = {
    key,
    answers: [...answers.values()],
    system: entry.system,
    conversationKey: entry.conversationKey,
    hash: read.hash,
    data: read.data,
    blobs,
    pictures,
  };
  next.set(row.syncId, made);
  return made;
}

/** A chat's stored messages, with those the length limit trimmed here. */
async function storedChatMessages(
  system: ConversationSystem,
  conversationKey: number,
): Promise<StoredChatMessage[]> {
  const loaded = await conversationRepository.loadMessages({
    system,
    conversationKey,
    limit: ALL_MESSAGES,
  });
  const removals = await conversationRepository.loadMessageRemovals({
    system,
    conversationKey,
  });
  const all = [...loaded];
  const inRows = new Set(loaded.map((message) => message.syncId));
  for (const carried of removals.carried) {
    if (!inRows.has(carried.syncId)) all.push(carried.message);
  }
  return all;
}

function makeLookup(rows: Map<string, ChatRow>): ChatIdLookup {
  const byLocal = new Map<string, string>();
  for (const row of rows.values()) {
    if (row.conversationKey) {
      byLocal.set(localIndexKey(row.system, row.conversationKey), row.syncId);
    }
  }
  return {
    syncIdFor: (system, key) => byLocal.get(localIndexKey(system, key)) || "",
    localKeyFor: (syncId) => rows.get(syncId)?.conversationKey || 0,
  };
}

async function listLocalChats(rows: Map<string, ChatRow>): Promise<{
  entries: ConversationCatalogEntry[];
  complete: boolean;
}> {
  const entries: ConversationCatalogEntry[] = [];
  let complete = true;
  for (const library of Zotero.Libraries.getAll()) {
    const type = library.libraryType;
    if (type !== "user" && type !== "group") continue;
    for (const system of CONVERSATION_SYSTEMS) {
      try {
        const rows = await conversationRepository.listAllCatalogEntries({
          system,
          libraryID: library.libraryID,
          limit: null,
          includeEmpty: false,
        });
        for (const entry of rows) {
          if (entry.webchatSession) continue;
          if (entry.kind !== "global" && entry.kind !== "paper") continue;
          entries.push(entry);
        }
      } catch (err) {
        complete = false;
        appLogger.warn(
          `LLM sync: could not list ${system} chats of library ${library.libraryID}`,
          err,
        );
      }
    }
  }
  // The lists skip empty chats, so a never-synced draft stays here. A chat
  // that took part in sync and then lost its last turn is read by its key:
  // its deletions must still reach the other computers.
  const listed = new Set(
    entries.map((entry) => localIndexKey(entry.system, entry.conversationKey)),
  );
  for (const row of rows.values()) {
    if (!row.conversationKey || row.held) continue;
    if (listed.has(localIndexKey(row.system, row.conversationKey))) continue;
    try {
      const entry = await getEntry(row.system, row.conversationKey);
      if (!entry || entry.webchatSession) continue;
      if (entry.kind !== "global" && entry.kind !== "paper") continue;
      entries.push(entry);
    } catch (err) {
      complete = false;
      appLogger.warn(`LLM sync: could not read chat ${row.syncId}`, err);
    }
  }
  return { entries, complete };
}

async function readChat(
  entry: ConversationCatalogEntry,
  row: ChatRow,
  lookup: ChatIdLookup,
): Promise<ReadChat | null> {
  const lib = refAnswer(lookup, "lib", entry.libraryID);
  if (!lib) return null;
  let paper: string | undefined;
  if (entry.kind === "paper") {
    const ref = entry.paperItemID
      ? refAnswer(lookup, "item", entry.paperItemID)
      : "";
    if (!ref) return null;
    paper = ref.slice(ref.indexOf(":") + 1);
  }
  const loaded = await conversationRepository.loadMessages({
    system: entry.system,
    conversationKey: entry.conversationKey,
    limit: ALL_MESSAGES,
  });
  const removals = await conversationRepository.loadMessageRemovals({
    system: entry.system,
    conversationKey: entry.conversationKey,
  });
  // The chat is its rows and the messages the length limit trimmed here.
  const all = [...loaded];
  const inRows = new Set(loaded.map((message) => message.syncId));
  for (const carried of removals.carried) {
    if (!inRows.has(carried.syncId)) all.push(carried.message);
  }
  const unsorted: PortableMessage[] = [];
  const stored = new Map<string, StoredChatMessage>();
  for (const message of all) {
    await yieldWhenBusy();
    const fields = storedSyncFields(message);
    stored.set(fields.syncId, message);
    const kept = row.kept[fields.syncId];
    unsorted.push(
      kept && kept.e === fields.editStamp
        ? // Kept forms preserve unresolved links. A local annotation changes
          // neither those links nor the edit stamp of the answer.
          message.answerHighlights
          ? { ...kept.j, answerHighlights: message.answerHighlights }
          : kept.j
        : await exportMessage(message, lookup),
    );
  }
  const deletes = mergeDeletes(
    removals.deletions.map((entry) => ({
      id: entry.syncId,
      e: entry.editStamp,
      t: entry.turnId,
    })),
  );
  const gone = await deletedIds(unsorted, deletes);
  const messages = await sortWithTurns(
    await filterWithTurns(unsorted, (m) => !gone.has(m.id)),
    compareMessages,
  );
  const title = entry.title?.trim();
  const ta = await conversationRepository.loadCatalogTitleAt({
    system: entry.system,
    conversationKey: entry.conversationKey,
  });
  const data: ChatData = {
    system: entry.system,
    kind: entry.kind,
    lib,
    ...(paper ? { paper } : {}),
    ...(title ? { title } : {}),
    ...(ta ? { ta } : {}),
    messages,
    ...(deletes.length ? { deletes } : {}),
    ...noteFields(row.note),
  };
  return { entry, hash: await hashSyncData(data), data, stored, inRows };
}

/**
 * Puts held chats whose library and paper are now here into place, and
 * finishes a placement that was interrupted: such a chat has its place
 * here but still holds its saved copy, which is merged into whatever the
 * chat holds now (nothing here is replaced).
 */
async function placeHeldChats(rows: Map<string, ChatRow>): Promise<void> {
  for (const row of [...rows.values()]) {
    if (!row.held) continue;
    try {
      if (row.conversationKey) {
        await finishPlacement(row, rows);
      } else if (resolvePlace(row.held)) {
        await writeChat(row.syncId, row.held, rows);
      }
    } catch (err) {
      if (err instanceof SyncSectionBusyError) continue;
      appLogger.warn(`LLM sync: could not place held chat ${row.syncId}`, err);
    }
  }
}

async function finishPlacement(
  row: ChatRow,
  rows: Map<string, ChatRow>,
): Promise<void> {
  const held = row.held!;
  const entry = await getEntry(row.system, row.conversationKey!);
  if (!entry) {
    // The chat made for it is gone: placed again from the saved copy.
    const unplaced: ChatRow = { ...row, conversationKey: null };
    rows.set(row.syncId, unplaced);
    await saveRow(unplaced);
    if (resolvePlace(held)) await writeChat(row.syncId, held, rows);
    return;
  }
  const now = await readChat(entry, row, makeLookup(rows));
  if (!now) return;
  const byId = new Map<string, PortableMessage>();
  for (const message of [...held.messages, ...now.data.messages]) {
    await yieldWhenBusy();
    const known = byId.get(message.id);
    byId.set(message.id, known ? laterVersion(known, message) : message);
  }
  await writeChat(
    row.syncId,
    {
      ...held,
      messages: await sortWithTurns([...byId.values()], compareMessages),
    },
    rows,
    { baseline: now.hash },
  );
}

/**
 * Finishes chats whose messages point at something that was not here when
 * they arrived (a file, another chat, a paper, a collection, a group) and
 * now is: those messages are written again from their kept incoming forms,
 * through the same path as any incoming chat. Only the recorded pointers
 * are checked, so a cycle with nothing waiting does no work.
 */
async function completeChatsWithArrivedPieces(
  rows: Map<string, ChatRow>,
): Promise<void> {
  const waitingBy = new Map<string, ChatRow[]>();
  for (const row of rows.values()) {
    if (!row.conversationKey || row.held) continue;
    for (const kept of Object.values(row.kept)) {
      for (const pointer of kept.w || []) {
        const list = waitingBy.get(pointer) || [];
        if (!list.includes(row)) list.push(row);
        waitingBy.set(pointer, list);
      }
    }
  }
  if (!waitingBy.size) return;
  const lookup = makeLookup(rows);
  const arrived = new Set<string>();
  const toWrite = new Set<ChatRow>();
  for (const [pointer, waiting] of waitingBy) {
    await yieldWhenBusy();
    if (!(await pointerArrived(pointer, lookup))) continue;
    arrived.add(pointer);
    for (const row of waiting) toWrite.add(row);
  }
  for (const row of toWrite) {
    const rewriteIds = new Set(
      Object.entries(row.kept)
        .filter(([, kept]) => (kept.w || []).some((p) => arrived.has(p)))
        .map(([id]) => id),
    );
    const entry = await getEntry(row.system, row.conversationKey!);
    if (!entry) continue;
    const chat = await readChat(entry, row, makeLookup(rows));
    if (!chat) continue;
    try {
      await writeChat(row.syncId, chat.data, rows, {
        rewriteIds,
        baseline: chat.hash,
      });
    } catch (err) {
      if (err instanceof SyncSectionBusyError) continue;
      appLogger.warn(`LLM sync: could not complete chat ${row.syncId}`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Writing chats from other computers
// ---------------------------------------------------------------------------

function resolvePlace(
  data: ChatData,
): { libraryID: number; paperItemID: number } | null {
  const libraryID = libraryIdFor(data.lib);
  if (!libraryID) return null;
  if (data.kind === "global") return { libraryID, paperItemID: 0 };
  const paperItemID = Zotero.Items.getIDFromLibraryAndKey(
    libraryID,
    data.paper || "",
  );
  return typeof paperItemID === "number" && paperItemID > 0
    ? { libraryID, paperItemID }
    : null;
}

/**
 * What the chat panel adds to writing another computer's turns into a chat.
 * Wired in hooks.ts, because services must not import the panel.
 * `beforeWrite` runs inside the chat's write lock just before the write: it
 * detaches a runtime session that never saw those turns, and returns false
 * while a turn of the chat is still running here (the write then waits for a
 * later cycle). `afterWrite` shows the chat as written in any open panel.
 * `isTurnRunning` keeps a deletion from another computer from removing a
 * chat while a turn of it is running here.
 */
export type ChatImportHooks = {
  isTurnRunning(conversationKey: number): boolean;
  beforeWrite(params: {
    system: ConversationSystem;
    conversationKey: number;
    kind: "paper" | "global";
  }): Promise<boolean>;
  afterWrite(conversationKey: number): Promise<void>;
};

let importHooks: ChatImportHooks | null = null;

export function setChatImportHooks(hooks: ChatImportHooks | null): void {
  importHooks = hooks;
}

/**
 * Keeps the history lists' "last continued on another computer" icons
 * (core/conversations/conversationOrigins.ts) current: read once now and
 * again whenever a sync cycle may have changed what this computer knows.
 * The returned function stops it.
 */
export function startChatOriginTracking(): () => void {
  let running = false;
  let again = false;
  let stopped = false;
  const refresh = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const origins = await loadChatOrigins();
        if (!stopped) setConversationOrigins(origins);
      } while (again && !stopped);
    } catch (err) {
      appLogger.warn("LLM sync: could not read where chats came from", err);
    } finally {
      running = false;
    }
  };
  const unsubscribe = onSyncStatusChanged(() => void refresh());
  void refresh();
  return () => {
    stopped = true;
    unsubscribe();
  };
}

/** Chats here whose newest known change another computer made. */
async function loadChatOrigins() {
  const self = getComputerId();
  const records = await loadLocalSyncRecords(chatSyncSection.id);
  const names = new Map(
    getSyncComputers().map((computer) => [computer.id, computer.name]),
  );
  await ensureTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT sync_id, system, conversation_key FROM ${SYNC_CHATS_TABLE}
     WHERE conversation_key IS NOT NULL`,
  )) || []) as Array<Record<string, unknown>>;
  const origins: Parameters<typeof setConversationOrigins>[0][number][] = [];
  for (const row of rows) {
    const record = records.get(String(row.sync_id));
    const system = row.system;
    const conversationKey = Number(row.conversation_key);
    if (!record || record.deleted || record.by === self) continue;
    if (!isConversationSystem(system) || !(conversationKey > 0)) continue;
    origins.push({
      system,
      conversationKey,
      computerName: names.get(record.by) || t("another computer"),
      changedAt: record.at,
    });
  }
  return origins;
}

async function getEntry(
  system: ConversationSystem,
  conversationKey: number,
): Promise<ConversationCatalogEntry | null> {
  return conversationRepository.getCatalogEntry({ system, conversationKey });
}

async function fileHashesOf(
  system: ConversationSystem,
  conversationKey: number,
): Promise<string[]> {
  return messageFileHashes(
    await conversationRepository.loadMessages({
      system,
      conversationKey,
      limit: ALL_MESSAGES,
    }),
  );
}

/**
 * The chat as it is now. Throws SyncSectionBusyError when it differs from
 * the read the change was made from (`baseline`, the hash of that read; by
 * default this cycle's read, which the merge and the backup were made
 * from), or when there is no such read and the chat holds messages: a chat
 * is never changed unseen. An empty chat (one made by a sync write that was
 * interrupted) has nothing to protect.
 */
async function ensureUnchangedSinceRead(
  syncId: string,
  row: ChatRow,
  entry: ConversationCatalogEntry,
  lookup: ChatIdLookup,
  baseline: string | undefined = lastRead.get(syncId),
): Promise<ReadChat> {
  const now = await readChat(entry, row, lookup);
  if (!now) {
    throw new SyncSectionBusyError(`Chat ${syncId} cannot be read here`);
  }
  if (baseline === undefined) {
    if (!now.data.messages.length) return now;
    throw new SyncSectionBusyError(`Chat ${syncId} was not read before`);
  }
  if (now.hash !== baseline) {
    throw new SyncSectionBusyError(`Chat ${syncId} changed meanwhile`);
  }
  return now;
}

type LocalLinks = Partial<StoredChatMessage>;

/** A stored message's local links (LOCAL_LINK_FIELDS), if it has any. */
function localLinksOf(
  message: StoredChatMessage | undefined,
): LocalLinks | undefined {
  if (!message) return undefined;
  const found: LocalLinks = {};
  for (const field of LOCAL_LINK_FIELDS) {
    if (message[field] !== undefined) {
      (found as Record<string, unknown>)[field] = message[field];
    }
  }
  return Object.keys(found).length ? found : undefined;
}

/**
 * The local links of the messages of a read chat that arrive unchanged in
 * `target`: a message moved to another chat (a fork) keeps its agent trace
 * and documents.
 */
async function unchangedLinks(
  read: ReadChat,
  target: ReadonlyArray<PortableMessage>,
): Promise<Map<string, LocalLinks>> {
  const links = new Map<string, LocalLinks>();
  const current = new Map(read.data.messages.map((m) => [m.id, m]));
  for (const message of target) {
    // Comparing a long chat message by message takes a while: Zotero keeps
    // its turns.
    await yieldWhenBusy();
    if (!stableEquals(current.get(message.id), message)) continue;
    const found = localLinksOf(read.stored.get(message.id));
    if (found) links.set(message.id, found);
  }
  return links;
}

/**
 * The local links a new fork of chat `syncId` takes from that chat's rows:
 * when this computer's own continuation moves to the fork, its messages
 * keep their agent trace and documents.
 */
async function linksForFork(
  syncId: string,
  rows: Map<string, ChatRow>,
  forkMessages: ReadonlyArray<PortableMessage>,
): Promise<Map<string, LocalLinks>> {
  const row = rows.get(syncId);
  if (!row || row.conversationKey === null || row.held) return new Map();
  const entry = await getEntry(row.system, row.conversationKey);
  if (!entry) return new Map();
  const now = await ensureUnchangedSinceRead(
    syncId,
    row,
    entry,
    makeLookup(rows),
  );
  return unchangedLinks(now, forkMessages);
}

/** A travelling message in the form a read gives it, for comparison. */
function normalizedPortable(message: PortableMessage): PortableMessage {
  return withSyncFields(
    messageFields(message),
    message.text,
    portableSyncFields(message),
  );
}

/**
 * Writes one chat as another computer has it, or places a held chat.
 * Throws SyncSectionBusyError when the chat changed here since it was read.
 */
async function writeChat(
  syncId: string,
  data: ChatData,
  rows: Map<string, ChatRow>,
  options: {
    /** Messages to write again even though they read the same. */
    rewriteIds?: ReadonlySet<string>;
    /** The hash of the read of this chat the change was made from. */
    baseline?: string;
    /** Links for unchanged messages taken from another chat here. */
    carriedLinks?: ReadonlyMap<string, LocalLinks>;
  } = {},
): Promise<void> {
  const lookup = makeLookup(rows);
  const hadRow = rows.has(syncId);
  const row: ChatRow = rows.get(syncId) || {
    syncId,
    system: data.system,
    conversationKey: null,
    held: null,
    kept: {},
    note: {},
  };
  if (row.system !== data.system) {
    throw new Error(`Chat ${syncId} changed its system`);
  }

  let entry =
    row.conversationKey !== null
      ? await getEntry(row.system, row.conversationKey)
      : null;
  if (
    row.conversationKey !== null &&
    !entry &&
    (lastRead.has(syncId) ||
      pendingDeletionStore.isConversationPendingDeletion(row.conversationKey))
  ) {
    // Deleted here since the read, or by the user and the deletion is not
    // yet final: not made again from another computer's copy.
    throw new SyncSectionBusyError(`Chat ${syncId} was deleted meanwhile`);
  }
  const baseline = options.baseline ?? lastRead.get(syncId);
  let current: ReadChat | null = null;
  if (entry) {
    current = await ensureUnchangedSinceRead(
      syncId,
      row,
      entry,
      lookup,
      baseline,
    );
  }

  // Made by this write: there is nothing here to protect, and no read.
  let createdHere = false;
  let placed: ChatRow = row;
  if (!entry) {
    const place = resolvePlace(data);
    if (!place) {
      rows.set(syncId, { ...row, conversationKey: null, held: data });
      await saveRow(rows.get(syncId)!);
      return;
    }
    entry = await conversationRepository.createCatalogEntry({
      system: data.system,
      kind: data.kind,
      libraryID: place.libraryID,
      paperItemID: place.paperItemID || undefined,
    });
    if (!entry) throw new Error(`Could not create chat ${syncId}`);
    createdHere = true;
    // The new chat is known before its messages are written, and keeps
    // the copy to write until they are: an interrupted write is finished
    // by the next cycle (placeHeldChats), never left as a chat nobody
    // knows.
    placed = { ...row, conversationKey: entry.conversationKey, held: data };
    rows.set(syncId, placed);
    await saveRow(placed);
  }

  try {
    await writeMessagesAndTitle(syncId, data, rows, placed, entry, {
      ...options,
      baseline,
      createdHere,
      current,
      lookup,
    });
  } catch (err) {
    if (createdHere) await undoNewChat(syncId, rows, row, hadRow, entry);
    throw err;
  }
}

/** The part of writeChat after the chat has its place here. */
async function writeMessagesAndTitle(
  syncId: string,
  data: ChatData,
  rows: Map<string, ChatRow>,
  row: ChatRow,
  entry: ConversationCatalogEntry,
  options: {
    rewriteIds?: ReadonlySet<string>;
    baseline?: string;
    carriedLinks?: ReadonlyMap<string, LocalLinks>;
    createdHere: boolean;
    current: ReadChat | null;
    lookup: ChatIdLookup;
  },
): Promise<void> {
  const { createdHere, current, lookup } = options;
  const key = entry.conversationKey;
  const placedLookup = makeLookup(rows);

  // Only what differs is written: messages missing here are added, those
  // with another version here are replaced (by permanent ID), and those
  // the incoming chat no longer has go (deleted, or moved to a fork).
  // Everything else stays untouched, with its local links. Deletions not
  // recorded here yet are recorded with the write.
  const target = await sortWithTurns(data.messages, compareMessages);
  const knownDeletes = new Map(
    (current?.data.deletes || []).map((entry) => [entry.id, entry.e]),
  );
  const deletions = (data.deletes || [])
    .filter((entry) => (knownDeletes.get(entry.id) ?? -1) < entry.e)
    .map((entry) => ({
      syncId: entry.id,
      editStamp: entry.e,
      turnId: entry.t,
    }));
  const targetIds = new Set(target.map((m) => m.id));
  const currentById = new Map(
    (current?.data.messages || []).map((m) => [m.id, m]),
  );
  const removeSyncIds = [...currentById.keys()].filter(
    (id) => !targetIds.has(id),
  );
  const kept: KeptMessages = {};
  const highlightUpdates: HighlightUpdate[] = [];
  const writes: Array<{
    incoming: PortableMessage;
    message: StoredChatMessage;
    fields: MessageSyncFields;
  }> = [];
  for (const incoming of target) {
    await yieldWhenBusy();
    const here = currentById.get(incoming.id);
    const unchanged = here !== undefined && stableEquals(here, incoming);
    if (unchanged && !options.rewriteIds?.has(incoming.id)) {
      if (row.kept[incoming.id]) kept[incoming.id] = row.kept[incoming.id];
      continue;
    }
    // Keep the row and local provider session when only annotations moved.
    if (
      here &&
      incoming.answerHighlights &&
      current?.inRows.has(incoming.id) &&
      !options.rewriteIds?.has(incoming.id) &&
      stableEquals(
        { ...here, answerHighlights: incoming.answerHighlights },
        incoming,
      )
    ) {
      highlightUpdates.push({
        syncId: incoming.id,
        highlights: incoming.answerHighlights,
      });
      const saved = row.kept[incoming.id];
      if (saved) kept[incoming.id] = { ...saved, j: incoming };
      continue;
    }
    if (here) removeSyncIds.push(incoming.id);
    const links =
      (unchanged ? localLinksOf(current?.stored.get(incoming.id)) : null) ||
      options.carriedLinks?.get(incoming.id);
    writes.push({
      incoming,
      message: {
        ...(await importMessage(incoming, placedLookup)),
        ...links,
      },
      fields: portableSyncFields(incoming),
    });
    // What it points at that is not here yet: the incoming form is kept,
    // so this computer sends it on unchanged until the pieces arrive.
    const waiting = await waitingPointers(incoming, placedLookup);
    if (waiting.length) {
      kept[incoming.id] = { e: incoming.e, j: incoming, w: waiting };
    }
  }
  const writesMessages =
    highlightUpdates.length > 0 ||
    writes.length > 0 ||
    removeSyncIds.length > 0 ||
    deletions.length > 0;
  const note = noteFields({
    deletedOn: data.deletedOn,
    keptAfter: data.keptAfter,
    forkOf: data.forkOf,
  });
  const noteChanged = !stableEquals(note, noteFields(row.note));
  let done: ChatRow = {
    ...row,
    conversationKey: key,
    held: null,
    kept,
    note,
  };

  if (writesMessages) {
    await conversationRepository.writeSyncedMessages({
      system: data.system,
      conversationKey: key,
      instanceID: entry.instanceID,
      removeSyncIds,
      highlightUpdates,
      messages: writes.map(({ message, fields }) => ({ message, fields })),
      deletions,
      beforeWrite: async () => {
        // Again under the lock, before anything else: a reply that
        // finished since the check above is not in this cycle's merge or
        // backup.
        if (!createdHere) {
          await ensureUnchangedSinceRead(
            syncId,
            row,
            entry,
            lookup,
            options.baseline,
          );
        }
        const ready = importHooks
          ? await importHooks.beforeWrite({
              system: data.system,
              conversationKey: key,
              kind: entry.kind,
            })
          : true;
        if (!ready) {
          throw new SyncSectionBusyError(`Chat ${syncId} has a turn running`);
        }
      },
      // The sync row commits with the messages, so the two never disagree.
      inTransaction: () => saveRow(done),
      // Still under the lock: a message the store does not hold exactly as
      // it arrived keeps its incoming form, and an edit made right after
      // the write is never taken for one.
      afterWrite: async () => {
        const normalized = await keptForNormalizedMessages(
          data.system,
          key,
          writes.map((write) => write.incoming),
          kept,
          placedLookup,
        );
        if (normalized) {
          done = { ...done, kept: { ...kept, ...normalized } };
          await saveRow(done);
        }
      },
    });
  } else {
    await saveRow(done);
  }
  rows.set(syncId, done);

  // The title is written apart from the messages, so a rename can land in
  // between: the merged title goes in only while the title here is still
  // the one this merge read. A rename since is later, wins, and goes out in
  // the next cycle.
  const title = data.title?.trim() || "";
  const titleAt = data.ta || 0;
  const readTitleAt = current?.data.ta || 0;
  if (title !== (entry.title?.trim() || "") || titleAt !== readTitleAt) {
    if (title) {
      await conversationRepository.setCatalogTitle({
        system: data.system,
        conversationKey: key,
        kind: entry.kind,
        title,
        titleAt,
        expectedTitleAt: readTitleAt,
      });
    } else {
      await conversationRepository.clearCatalogTitle({
        system: data.system,
        conversationKey: key,
        kind: entry.kind,
        instanceID: entry.instanceID,
        titleAt,
        expectedTitleAt: readTitleAt,
      });
    }
  }

  if (writesMessages) {
    await replaceOwnerAttachmentRefs(
      "conversation",
      key,
      await fileHashesOf(data.system, key),
    );
  }
  if (writesMessages || noteChanged) await importHooks?.afterWrite(key);
}

/**
 * The kept forms of written messages that the store does not give back
 * exactly as they arrived (a field it normalizes), so this computer sends
 * on what it received. Messages already kept for a waiting pointer are
 * skipped. Read right after the write, under the chat's write lock.
 */
async function keptForNormalizedMessages(
  system: ConversationSystem,
  conversationKey: number,
  written: ReadonlyArray<PortableMessage>,
  kept: KeptMessages,
  lookup: ChatIdLookup,
): Promise<KeptMessages | null> {
  const byId = new Map(
    written.filter((m) => !kept[m.id]).map((m) => [m.id, m]),
  );
  if (!byId.size) return null;
  const stored = await conversationRepository.loadMessages({
    system,
    conversationKey,
    limit: ALL_MESSAGES,
  });
  const found: KeptMessages = {};
  for (const message of stored) {
    await yieldWhenBusy();
    const incoming = message.syncId ? byId.get(message.syncId) : undefined;
    if (!incoming) continue;
    const roundTrip = await exportMessage(message, lookup);
    if (!stableEquals(roundTrip, normalizedPortable(incoming))) {
      found[incoming.id] = { e: incoming.e, j: incoming };
    }
  }
  return Object.keys(found).length ? found : null;
}

/**
 * Undoes a chat that a write made here when that write failed, so the retry
 * starts clean: a chat still empty (no message, no request running) is
 * removed and its mapping goes back to what it was (a held chat keeps its
 * saved copy). A chat the user already wrote in is kept, still holding the
 * copy to write: the next cycle merges that copy into it (placeHeldChats).
 */
async function undoNewChat(
  syncId: string,
  rows: Map<string, ChatRow>,
  before: ChatRow,
  hadRow: boolean,
  entry: ConversationCatalogEntry,
): Promise<void> {
  try {
    let removed = false;
    try {
      await conversationRepository.deleteSyncedConversation({
        target: {
          system: entry.system,
          conversationKey: entry.conversationKey,
          kind: entry.kind,
          instanceID: entry.instanceID,
          conversationID: entry.conversationID,
          libraryID: entry.libraryID,
          paperItemID: entry.paperItemID,
          providerSessionId: entry.providerSessionId,
        },
        beforeDelete: async () => {
          const messages = await conversationRepository.loadMessages({
            system: entry.system,
            conversationKey: entry.conversationKey,
            limit: 1,
          });
          // Last, with nothing awaited before the deletion.
          if (
            messages.length ||
            importHooks?.isTurnRunning(entry.conversationKey)
          ) {
            throw new SyncSectionBusyError(`Chat ${syncId} is in use here`);
          }
        },
      });
      removed = true;
    } catch (err) {
      if (!(err instanceof SyncSectionBusyError)) {
        appLogger.warn(`LLM sync: could not remove new chat ${syncId}`, err);
      }
    }
    if (!removed) return;
    if (hadRow) {
      rows.set(syncId, before);
      await saveRow(before);
    } else {
      rows.delete(syncId);
      await deleteRow(syncId);
    }
  } catch (err) {
    appLogger.warn(`LLM sync: could not undo new chat ${syncId}`, err);
  }
}

/**
 * Whether two messages hold the same fields, comparing plain values
 * directly and only nested ones by their text.
 */
function sameFields(a: PortableMessage, b: PortableMessage): boolean {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  const keys = Object.keys(x).filter((key) => x[key] !== undefined);
  if (keys.length !== Object.keys(y).filter((k) => y[k] !== undefined).length) {
    return false;
  }
  for (const key of keys) {
    const u = x[key];
    const v = y[key];
    if (u === v) continue;
    if (!u || !v || typeof u !== "object" || typeof v !== "object") {
      return false;
    }
    if (!stableEquals(u, v)) return false;
  }
  return true;
}

/**
 * Whether two values have the same text once their keys are sorted. Equal
 * values are usually found by walking them, which builds no text; the text
 * is compared only when the walk finds a difference (it is stricter than
 * the text: `undefined` in a list, for example).
 */
function stableEquals(a: unknown, b: unknown): boolean {
  return (
    sameValue(a, b) ||
    JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
  );
}

/**
 * Whether two values are equal key by key, ignoring keys whose value is
 * undefined (as the text does). True only when their sorted texts are
 * equal too.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const list = b as unknown[];
    if (a.length !== list.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === undefined || !sameValue(a[i], list[i])) return false;
    }
    return true;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  let count = 0;
  for (const key in x) {
    if (!Object.prototype.hasOwnProperty.call(x, key)) continue;
    if (x[key] === undefined) continue;
    count++;
    if (!Object.prototype.hasOwnProperty.call(y, key)) return false;
    if (!sameValue(x[key], y[key])) return false;
  }
  for (const key in y) {
    if (Object.prototype.hasOwnProperty.call(y, key) && y[key] !== undefined) {
      count--;
    }
  }
  return count === 0;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([key, entry]) => [key, sortKeys(entry)]),
  );
}

async function deleteChat(
  syncId: string,
  rows: Map<string, ChatRow>,
): Promise<void> {
  const row = rows.get(syncId);
  if (!row) return;
  if (row.conversationKey === null) {
    await deleteRow(syncId);
    rows.delete(syncId);
    return;
  }
  const entry = await getEntry(row.system, row.conversationKey);
  if (entry) {
    await conversationRepository.deleteSyncedConversation({
      target: {
        system: entry.system,
        conversationKey: entry.conversationKey,
        kind: entry.kind,
        instanceID: entry.instanceID,
        conversationID: entry.conversationID,
        libraryID: entry.libraryID,
        paperItemID: entry.paperItemID,
        providerSessionId: entry.providerSessionId,
      },
      beforeDelete: async () => {
        await ensureUnchangedSinceRead(syncId, row, entry, makeLookup(rows));
        // Last, with nothing awaited before the deletion: a request the
        // user started during the check above is seen here.
        if (importHooks?.isTurnRunning(entry.conversationKey)) {
          throw new SyncSectionBusyError(`Chat ${syncId} has a turn running`);
        }
      },
    });
    await replaceOwnerAttachmentRefs("conversation", entry.conversationKey, []);
  }
  // The row stays: its key is retired and never comes back.
}

/**
 * Sends the user's own deletion of a chat to the other computers: called by
 * the chat deletion once the chat's rows are gone here (after the Undo
 * window), it becomes a deletion record. Nothing else deletes a chat
 * elsewhere; a chat that is merely missing here (its group library was
 * removed, for example) stays on the other computers. Resolves false if the
 * deletion could not be kept, so the chat deletion tries again.
 */
export async function recordChatDeletion(
  system: ConversationSystem,
  conversationKey: number,
): Promise<boolean> {
  await ensureTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT sync_id FROM ${SYNC_CHATS_TABLE}
     WHERE system = ? AND conversation_key = ?`,
    [system, conversationKey],
  )) || []) as Array<{ sync_id: string }>;
  return recordUserDeletion(
    "chats",
    rows.map((row) => String(row.sync_id)),
  );
}

/**
 * Whether a chat here was deleted on another computer while it was
 * continued (on this computer or another), and the user has not yet chosen
 * to keep it: `by` is that computer's ID, `at` when it deleted the chat.
 * The chat panel asks "Delete here too?" while this is set.
 */
export async function getChatDeletedOn(
  system: ConversationSystem,
  conversationKey: number,
): Promise<ChatDeletedOn | null> {
  const row = await rowForChat(system, conversationKey);
  const deletedOn = row?.note.deletedOn;
  if (!deletedOn) return null;
  return (row.note.keptAfter || 0) >= deletedOn.at ? null : deletedOn;
}

/**
 * The user keeps a chat that was deleted on another computer: the question
 * goes away here, and on every other computer once this choice syncs.
 * Deleting it instead is the ordinary chat deletion.
 */
export async function keepDeletedChat(
  system: ConversationSystem,
  conversationKey: number,
): Promise<void> {
  const row = await rowForChat(system, conversationKey);
  const deletedOn = row?.note.deletedOn;
  if (!row || !deletedOn) return;
  await saveRow({ ...row, note: { ...row.note, keptAfter: deletedOn.at } });
  scheduleSync("a chat deleted elsewhere was kept", 0);
}

async function rowForChat(
  system: ConversationSystem,
  conversationKey: number,
): Promise<ChatRow | null> {
  await ensureTable();
  const found = ((await Zotero.DB.queryAsync(
    `SELECT ${ROW_COLUMNS_SQL} FROM ${SYNC_CHATS_TABLE}
     WHERE system = ? AND conversation_key = ?`,
    [system, conversationKey],
  )) || []) as Array<Record<string, unknown>>;
  return found.length ? readRow(found[0]) : null;
}

/**
 * A fork a merge made (`data`), merged into the chat of that ID here, or
 * written as a new chat. A fork made from two forks' branches can make
 * another fork; it is merged the same way.
 */
async function mergeIntoChat(
  syncId: string,
  data: ChatData,
  rows: Map<string, ChatRow>,
  carriedLinks?: ReadonlyMap<string, LocalLinks>,
): Promise<void> {
  const row = rows.get(syncId);
  let current: ChatData | null = row?.held || null;
  let baseline: string | undefined;
  if (row && !row.held && row.conversationKey !== null) {
    const entry = await getEntry(row.system, row.conversationKey);
    if (entry) {
      const read = await readChat(entry, row, makeLookup(rows));
      if (!read) {
        throw new SyncSectionBusyError(`Chat ${syncId} cannot be read here`);
      }
      current = read.data;
      baseline = read.hash;
    }
  }
  if (!current) {
    await writeChat(syncId, data, rows, { carriedLinks });
    return;
  }
  // What is here is the newer: a rename of the fork stays.
  const merged = await mergeChatData(syncId, current, data, current);
  // Its own forks first, as in apply: a branch moving out of this chat is
  // in its new chat before this one is rewritten without it.
  for (const made of merged.spawned) {
    await mergeIntoChat(made.id, made.data, rows);
  }
  await writeChat(syncId, merged.data, rows, { baseline, carriedLinks });
}

/**
 * A chat restored from a backup is the user's change, made now: each
 * message gets a new edit stamp, so it outlives deletions and edits made
 * since the backup, here and on the other computers.
 */
function restoredNow(data: ChatData): ChatData {
  const now = Date.now();
  return {
    ...data,
    messages: data.messages.map((message) => ({
      ...message,
      e: Math.max(now, message.e + 1),
    })),
  };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

export const chatSyncSection: SyncSection = {
  id: "chats",

  async readLocal(): Promise<LocalSyncSnapshot> {
    const rows = await loadRows();
    await placeHeldChats(rows);
    await completeChatsWithArrivedPieces(rows);
    const { entries, complete } = await listLocalChats(rows);

    // Every local chat gets its sync ID first, so references between chats
    // can be written as sync IDs.
    const bySystemKey = new Map<string, ChatRow>();
    for (const row of rows.values()) {
      if (row.conversationKey) {
        bySystemKey.set(localIndexKey(row.system, row.conversationKey), row);
      }
    }
    for (const entry of entries) {
      const index = localIndexKey(entry.system, entry.conversationKey);
      if (bySystemKey.has(index)) continue;
      const syncId =
        isUuid(entry.instanceID) && !rows.has(entry.instanceID)
          ? entry.instanceID.toLowerCase()
          : crypto.randomUUID();
      const row: ChatRow = {
        syncId,
        system: entry.system,
        conversationKey: entry.conversationKey,
        held: null,
        kept: {},
        note: {},
      };
      await saveRow(row);
      rows.set(syncId, row);
      bySystemKey.set(index, row);
    }
    const lookup = makeLookup(rows);
    const counters = await conversationRepository.loadChatChangeCounters();

    const items = new Map<string, LocalSyncItem>();
    const present = new Set<string>();
    const read = new Map<string, string>();
    const nextCache = new Map<string, CachedExport>();
    inlineFiles.clear();
    for (const entry of entries) {
      await yieldWhenBusy();
      const row = bySystemKey.get(
        localIndexKey(entry.system, entry.conversationKey),
      )!;
      // A placement not finished yet: its saved copy is offered below.
      if (row.held) continue;
      // Being deleted: changes from elsewhere wait until the deletion is
      // final (then the user's deletion is sent) or undone.
      if (
        pendingDeletionStore.isConversationPendingDeletion(
          entry.conversationKey,
        )
      ) {
        present.add(row.syncId);
        continue;
      }
      let chat: CachedExport | null = null;
      try {
        chat = await exportChat(entry, row, lookup, counters, nextCache);
      } catch (err) {
        appLogger.warn(`LLM sync: could not read chat ${row.syncId}`, err);
      }
      if (!chat) {
        present.add(row.syncId);
        continue;
      }
      read.set(row.syncId, chat.hash);
      items.set(row.syncId, {
        data: chat.data,
        changedAt: entry.lastActivityAt || undefined,
        hash: chat.hash,
      });
    }
    for (const row of rows.values()) {
      if (row.held) {
        items.set(row.syncId, { data: row.held });
      } else if (!complete && row.conversationKey && !items.has(row.syncId)) {
        // Its library could not be listed: it may well be here, unread.
        present.add(row.syncId);
      }
    }
    lastRead = read;
    exportCache = nextCache;
    const references = new Map<string, ChatBlobReference>();
    for (const chat of nextCache.values()) {
      for (const [hash, reference] of chat.blobs) {
        addReference(references, hash, reference);
      }
    }
    for (const row of rows.values()) {
      for (const message of row.held?.messages || []) {
        await yieldWhenBusy();
        collectMessageBlobs(message, references);
      }
    }
    lastBlobReferences = references;
    return { items, complete, present };
  },

  fileReferences(data: unknown): string[] {
    return collectMessageBlobHashes(data);
  },

  namedFiles(): ReadonlyMap<string, NamedSyncFile> {
    return lastBlobReferences;
  },

  inlineFileInfo: inlineChatFileInfo,

  loadInlineFile: loadInlineChatFile,

  afterCycle(): void {
    // What the read kept for this cycle: the chats' hashes, and the text
    // of every inline picture. The exports themselves stay (exportCache).
    inlineFiles.clear();
    lastBlobReferences = new Map();
    lastRead = new Map();
  },

  isValidData(_id: string, data: unknown): boolean {
    return isChatData(data);
  },

  mergeConflict(
    local: SyncRecord,
    incoming: SyncRecord,
  ): Promise<SyncMergeResult> {
    const newer = isNewerChange(incoming, local) ? incoming : local;
    return mergeChatData(
      local.id,
      local.data as ChatData,
      incoming.data as ChatData,
      newer.data as ChatData,
    );
  },

  keepDeleted(kept: SyncRecord, deletion: SyncRecord): unknown {
    const data = kept.data as ChatData;
    return {
      ...data,
      deletedOn: laterDeletedOn(data.deletedOn, {
        by: deletion.by,
        at: deletion.at,
      }),
    };
  },

  spawnAfterDeletion(data: unknown, deletion: SyncRecord): unknown {
    // A fork made again after the user deleted it is kept, and asks. Its
    // messages may hold a turn the deleting computer never saw (made on an
    // offline computer, before or after the deletion), and a deletion does
    // not record which messages it saw: dropping it could lose that turn
    // for good, while asking costs the user one more "Delete".
    const chat = data as ChatData;
    return {
      ...chat,
      deletedOn: laterDeletedOn(chat.deletedOn, {
        by: deletion.by,
        at: deletion.at,
      }),
    };
  },

  async apply(changes: SyncChange[]): Promise<void> {
    const rows = await loadRows();
    // A branch of this computer that moves to a fork keeps its local links
    // (agent trace, documents): taken from the chat it branched from before
    // that chat is rewritten below.
    const forkLinks = new Map<string, Map<string, LocalLinks>>();
    for (const change of changes) {
      if (change.kind !== "merge") continue;
      const data = change.data as ChatData;
      if (data.forkOf && !rows.has(change.id)) {
        forkLinks.set(
          change.id,
          await linksForFork(data.forkOf, rows, data.messages),
        );
      }
    }
    // Forks first: a branch is in its fork before the chat it leaves is
    // rewritten without it, so a stop in between leaves it in both places
    // (merged again next time), never in neither.
    for (const change of changes) {
      if (change.kind !== "merge") continue;
      await mergeIntoChat(
        change.id,
        change.data as ChatData,
        rows,
        forkLinks.get(change.id),
      );
    }
    for (const change of changes) {
      if (change.kind === "delete") {
        await deleteChat(change.id, rows);
      } else if (change.kind === "write") {
        const data = change.data as ChatData;
        await writeChat(
          change.id,
          change.fromComputer === "backup" ? restoredNow(data) : data,
          rows,
        );
      }
    }
  },
};
