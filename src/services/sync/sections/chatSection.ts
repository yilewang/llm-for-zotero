/**
 * Sync section for chats: library chats and paper chats of all four
 * conversation systems (the plugin's own agent, Claude Code, Codex and
 * Antigravity).
 *
 * Identity. A chat travels under a sync ID: its random instance ID when it
 * has one, otherwise a random ID made once (older chats carry a made-up
 * "legacy-instance:" value). The table below maps each sync ID to the chat's
 * local key, which never leaves this computer. A message's ID is its role
 * and time, which every store keeps exactly.
 *
 * Local numbers. Messages name papers, notes, collections and other chats by
 * local numbers. Export turns them into library + key ("u:ABCD1234" in My
 * Library, "g123:ABCD1234" in group 123) and other chats into sync IDs;
 * import turns them back. A reference that cannot be resolved here is left
 * out locally, but the message as it arrived is kept in the table, so this
 * computer sends it on unchanged and nothing is lost on the way.
 *
 * Files. Pictures inside messages travel as "blob:<sha256>:<type>" and
 * attachments by content hash; the chat files section carries the bytes.
 *
 * Holding area. A chat whose library or paper is not on this computer is
 * kept in the table, never under a made-up local number, and placed once the
 * paper arrives (checked at every sync).
 *
 * Deletions. A deleted message is listed in `removed`, so two computers that
 * both changed a chat agree on what is gone. A whole chat the user deleted
 * with the normal delete becomes a deletion record (the engine's tombstone,
 * see recordChatDeletion); a chat that is only missing here does not.
 *
 * Offline on two computers. When both continued the same chat, the branch
 * that started first stays; the other becomes a new chat titled
 * "… (continued on <computer>)". Both computers derive the same new ID from
 * the first message of that branch, so no duplicate appears.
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
import { replaceOwnerAttachmentRefs } from "../../../utils/attachmentRefStore";
import { t } from "../../../utils/i18n";
import { findAttachmentBlobPath } from "../../attachmentStorage";
import { yieldWhenBusy } from "../../../utils/mainThreadTurns";
import { hashSyncData } from "../syncMerge";
import { encodeFileInWorker, hashDataUrlInWorker } from "../syncWorkerClient";
import { isSyncEnabled, recordUserDeletion } from "../syncEngine";
import { isNewerChange, type SyncRecord } from "../syncRecords";
import {
  SyncSectionBusyError,
  type LocalSyncItem,
  type LocalSyncSnapshot,
  type SyncChange,
  type SyncSection,
  type SyncSectionContext,
} from "../syncSection";

// ---------------------------------------------------------------------------
// Data as it travels
// ---------------------------------------------------------------------------

export type PortableMessage = Record<string, unknown> & {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
};

type ChatFork = {
  id: string;
  title: string;
  messages: PortableMessage[];
};

export type ChatData = {
  system: ConversationSystem;
  kind: "global" | "paper";
  /** "u" for My Library, "g<groupID>" for a group library. */
  lib: string;
  /** The paper's item key, for a paper chat. */
  paper?: string;
  title?: string;
  messages: PortableMessage[];
  /** IDs of messages deleted from this chat, sorted. */
  removed?: string[];
  /** Branches split off by a merge, written as chats of their own. */
  forks?: ChatFork[];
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
const DROPPED_MESSAGE_FIELDS = new Set<string>([
  "id",
  "conversationGeneration",
  ...LOCAL_LINK_FIELDS,
]);

function messageSyncId(message: { role: string; timestamp: number }): string {
  return `${message.role}:${Math.floor(Number(message.timestamp) || 0)}`;
}

/** A short tag of a message's text (FNV-1a, 32 bits, hex). */
function textTag(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * The sync ID of every message of a chat: its role and time. Messages of
 * the same role made in the same millisecond also carry a tag of their own
 * text ("#<tag>", then "-2", "-3" … for equal texts), never their position,
 * so deleting one of them never gives another its ID.
 */
export function messageSyncIds(
  messages: ReadonlyArray<{ role: string; timestamp: number; text?: unknown }>,
): string[] {
  const sameTime = new Map<string, number>();
  for (const message of messages) {
    const base = messageSyncId(message);
    sameTime.set(base, (sameTime.get(base) || 0) + 1);
  }
  const used = new Map<string, number>();
  return messages.map((message) => {
    const base = messageSyncId(message);
    if (sameTime.get(base) === 1) return base;
    const tagged = `${base}#${textTag(String(message.text || ""))}`;
    const count = (used.get(tagged) || 0) + 1;
    used.set(tagged, count);
    return count === 1 ? tagged : `${tagged}-${count}`;
  });
}

/** Whether `id` is a sync ID messageSyncIds can give this message. */
function isMessageSyncIdOf(id: unknown, message: PortableMessage): boolean {
  if (typeof id !== "string") return false;
  const base = messageSyncId(message);
  if (id === base) return true;
  const tagged = `${base}#${textTag(message.text)}`;
  if (!id.startsWith(tagged)) return false;
  const rest = id.slice(tagged.length);
  return rest === "" || /^-([2-9]|[1-9][0-9]+)$/.test(rest);
}

// ---------------------------------------------------------------------------
// Local table
// ---------------------------------------------------------------------------

const SYNC_CHATS_TABLE = "llm_for_zotero_sync_chats";

/**
 * The incoming form of messages this computer could not hold exactly, by
 * message ID: `h` is the hash of the message as stored here, `j` the form
 * that arrived, and `w` what it points at that is not here yet (see
 * waitingPointers). Stays on this computer.
 */
type KeptMessages = Record<
  string,
  { h: string; j: PortableMessage; w?: string[] }
>;

type ChatRow = {
  syncId: string;
  system: ConversationSystem;
  conversationKey: number | null;
  held: ChatData | null;
  knownIds: string[];
  removed: string[];
  kept: KeptMessages;
  /**
   * A sync write of the messages started and has not finished. Set only
   * once the write may go ahead (no turn running), so it stays set only
   * when the write was interrupted: the chat may then be half written, is
   * not offered, and the next incoming version rewrites it.
   */
  writing: boolean;
};

let tableReady: Promise<void> | null = null;

async function ensureTable(): Promise<void> {
  if (!tableReady) {
    const task = (async () => {
      await Zotero.DB.queryAsync(
        `CREATE TABLE IF NOT EXISTS ${SYNC_CHATS_TABLE} (
          sync_id TEXT PRIMARY KEY,
          system TEXT NOT NULL,
          conversation_key INTEGER,
          held_json TEXT,
          known_ids_json TEXT,
          removed_json TEXT,
          kept_json TEXT,
          writing INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )`,
      );
      await Zotero.DB.queryAsync(
        `CREATE INDEX IF NOT EXISTS ${SYNC_CHATS_TABLE}_local_idx
         ON ${SYNC_CHATS_TABLE} (system, conversation_key)`,
      );
    })();
    tableReady = task;
    task.catch(() => {
      if (tableReady === task) tableReady = null;
    });
  }
  await tableReady;
}

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string" || !text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

async function loadRows(): Promise<Map<string, ChatRow>> {
  await ensureTable();
  const rows = ((await Zotero.DB.queryAsync(
    `SELECT sync_id, system, conversation_key, held_json, known_ids_json,
            removed_json, kept_json, writing
     FROM ${SYNC_CHATS_TABLE}`,
  )) || []) as Array<Record<string, unknown>>;
  const result = new Map<string, ChatRow>();
  for (const row of rows) {
    const system = row.system;
    if (!isConversationSystem(system)) continue;
    const key = Number(row.conversation_key);
    const held = parseJson<ChatData | null>(row.held_json, null);
    result.set(String(row.sync_id), {
      syncId: String(row.sync_id),
      system,
      conversationKey: Number.isFinite(key) && key > 0 ? key : null,
      held: held && isChatData(held) ? held : null,
      knownIds: parseJson<string[]>(row.known_ids_json, []),
      removed: parseJson<string[]>(row.removed_json, []),
      kept: parseJson<KeptMessages>(row.kept_json, {}),
      writing: Boolean(row.writing),
    });
  }
  return result;
}

async function saveRow(row: ChatRow): Promise<void> {
  await ensureTable();
  await Zotero.DB.queryAsync(
    `INSERT OR REPLACE INTO ${SYNC_CHATS_TABLE}
     (sync_id, system, conversation_key, held_json, known_ids_json,
      removed_json, kept_json, writing, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.syncId,
      row.system,
      row.conversationKey,
      row.held ? JSON.stringify(row.held) : null,
      JSON.stringify(row.knownIds),
      JSON.stringify(row.removed),
      JSON.stringify(row.kept),
      row.writing ? 1 : 0,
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

export type InlineChatFile = { dataUrl: string; mime: string; size: number };

/**
 * Pictures found inline in the messages exported this cycle, by hash, so
 * the chat files section can offer them. Holds the message's own data URL
 * text; the sync worker turns it into bytes only when the files file is
 * written. Emptied after each cycle.
 */
const inlineFiles = new Map<string, InlineChatFile>();

export function getInlineChatFile(hash: string): InlineChatFile | undefined {
  return inlineFiles.get(hash);
}

async function inlineToBlobRef(value: string): Promise<string | null> {
  if (value.length < INLINE_DATA_LIMIT || !value.startsWith("data:")) {
    return null;
  }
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

async function blobRefToInline(value: string): Promise<string | undefined> {
  const match = BLOB_REF.exec(value);
  if (!match) return value;
  const path = await findAttachmentBlobPath(match[1]);
  if (!path) return undefined;
  return (await encodeFileInWorker(path, match[2])) ?? undefined;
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

/** The files named by the chats of the last read, for the files section. */
let lastBlobReferences = new Map<string, ChatBlobReference>();

export function getChatBlobReferences(): ReadonlyMap<
  string,
  ChatBlobReference
> {
  return lastBlobReferences;
}

// ---------------------------------------------------------------------------
// Export and import of one message
// ---------------------------------------------------------------------------

type ChatIdLookup = {
  syncIdFor(system: ConversationSystem, key: number): string;
  localKeyFor(syncId: string): number;
};

async function exportValue(
  value: unknown,
  lookup: ChatIdLookup,
): Promise<unknown> {
  if (typeof value === "string") {
    return (await inlineToBlobRef(value)) ?? value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value) {
      const exported = await exportValue(entry, lookup);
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
      const ref = libraryRefFor(Number(entry));
      if (ref) out[key] = ref;
    } else if (ITEM_ID_FIELDS.has(key)) {
      const ref = itemRefFor(entry);
      if (ref) out[key] = ref;
    } else if (key === "excludedItemIds" && Array.isArray(entry)) {
      out[key] = entry.map(itemRefFor).filter(Boolean);
    } else if (key === "collectionId") {
      const ref = collectionRefFor(entry);
      if (ref) out[key] = ref;
    } else if (key === "conversationKey" && isConversationSystem(system)) {
      const syncId = lookup.syncIdFor(system, Number(entry));
      if (syncId) out[key] = syncId;
    } else {
      out[key] = await exportValue(entry, lookup);
    }
  }
  return out;
}

async function importValue(
  value: unknown,
  lookup: ChatIdLookup,
): Promise<unknown> {
  if (typeof value === "string") return blobRefToInline(value);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value) {
      const imported = await importValue(entry, lookup);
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
      const path = await findAttachmentBlobPath(entry);
      if (path) out.storedPath = path;
    } else {
      const imported = await importValue(entry, lookup);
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
async function collectWaitingPointers(
  value: unknown,
  lookup: ChatIdLookup,
  into: Set<string>,
): Promise<void> {
  if (typeof value === "string") {
    const match = BLOB_REF.exec(value);
    if (match && !(await findAttachmentBlobPath(match[1]))) {
      into.add(`file:${match[1]}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      await collectWaitingPointers(entry, lookup, into);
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
      if (!(await findAttachmentBlobPath(entry))) into.add(`file:${entry}`);
    } else {
      await collectWaitingPointers(entry, lookup, into);
    }
  }
}

async function waitingPointers(
  message: PortableMessage,
  lookup: ChatIdLookup,
): Promise<string[]> {
  const found = new Set<string>();
  await collectWaitingPointers(message, lookup, found);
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

async function exportMessage(
  message: StoredChatMessage,
  id: string,
  lookup: ChatIdLookup,
): Promise<PortableMessage> {
  const exported = (await exportValue(
    withoutLocalOnlyFields(message),
    lookup,
  )) as Record<string, unknown>;
  return {
    ...messageFields(exported),
    text: message.text || "",
    id,
  } as PortableMessage;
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
  const { id: _id, ...rest } = message;
  void _id;
  const imported = (await importValue(rest, lookup)) as Record<string, unknown>;
  return {
    ...imported,
    role: message.role,
    text: message.text,
    timestamp: message.timestamp,
  } as StoredChatMessage;
}

/** Hash of a stored message as this computer holds it. */
function localMessageHash(message: StoredChatMessage): Promise<string> {
  return hashSyncData(withoutLocalOnlyFields(message));
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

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
    isMessageSyncIdOf(message.id, message as PortableMessage)
  );
}

function isMessageList(value: unknown): value is PortableMessage[] {
  return (
    Array.isArray(value) &&
    value.every(isPortableMessage) &&
    new Set(value.map((message) => message.id)).size === value.length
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
  if (!isMessageList(data.messages)) return false;
  if (
    data.removed !== undefined &&
    !(
      Array.isArray(data.removed) &&
      data.removed.every((id) => typeof id === "string")
    )
  ) {
    return false;
  }
  if (data.forks !== undefined) {
    if (!Array.isArray(data.forks)) return false;
    for (const fork of data.forks) {
      if (
        !fork ||
        typeof fork.id !== "string" ||
        typeof fork.title !== "string" ||
        !isMessageList(fork.messages)
      ) {
        return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Merge of a chat changed on two computers at once
// ---------------------------------------------------------------------------

function sortMessages(messages: PortableMessage[]): PortableMessage[] {
  return [...messages].sort((a, b) =>
    a.timestamp !== b.timestamp
      ? a.timestamp - b.timestamp
      : a.role === b.role
        ? a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0
        : a.role === "user"
          ? -1
          : 1,
  );
}

export function forkTitle(title: string | undefined, computer: string): string {
  return t("{title} (continued on {computer})")
    .replace("{title}", title?.trim() || t("Chat"))
    .replace("{computer}", computer);
}

function mergeChats(
  local: SyncRecord,
  incoming: SyncRecord,
  context: SyncSectionContext,
): ChatData {
  const a = local.data as ChatData;
  const b = incoming.data as ChatData;
  const newerRecord = isNewerChange(incoming, local) ? incoming : local;
  const newer = newerRecord.data as ChatData;
  const removed = [...new Set([...(a.removed || []), ...(b.removed || [])])]
    .filter(Boolean)
    .sort();
  const gone = new Set(removed);
  // The newer change's version of a message both have wins.
  const byId = new Map<string, PortableMessage>();
  for (const message of [
    ...(newer === a ? b : a).messages,
    ...newer.messages,
  ]) {
    byId.set(message.id, message);
  }
  const am = a.messages.filter((m) => !gone.has(m.id));
  const bm = b.messages.filter((m) => !gone.has(m.id));
  let common = 0;
  while (
    common < am.length &&
    common < bm.length &&
    am[common].id === bm[common].id
  ) {
    common++;
  }
  const aTail = am.slice(common);
  const bTail = bm.slice(common);
  const forks = new Map<string, ChatFork>();
  for (const fork of [...(a.forks || []), ...(b.forks || [])]) {
    forks.set(fork.id, fork);
  }
  let kept: PortableMessage[];
  if (!aTail.length || !bTail.length) {
    kept = sortMessages(
      [...new Set([...am, ...bm].map((m) => m.id))].map(
        (id) => byId.get(id) as PortableMessage,
      ),
    );
  } else {
    // Both continued: the branch that started first stays here.
    const aFirst =
      aTail[0].timestamp !== bTail[0].timestamp
        ? aTail[0].timestamp < bTail[0].timestamp
        : aTail[0].id < bTail[0].id;
    const [stays, moves, movesRecord] = aFirst
      ? [aTail, bTail, incoming]
      : [bTail, aTail, local];
    const prefix = am.slice(0, common).map((m) => byId.get(m.id)!);
    kept = [...prefix, ...stays.map((m) => byId.get(m.id)!)];
    const forkId = `${local.id}~${moves[0].id}`;
    forks.set(forkId, {
      id: forkId,
      title: forkTitle(newer.title, context.computerName(movesRecord.by)),
      messages: [...prefix, ...moves.map((m) => byId.get(m.id)!)],
    });
  }
  const merged: ChatData = {
    system: newer.system,
    kind: newer.kind,
    lib: newer.lib,
    ...(newer.paper ? { paper: newer.paper } : {}),
    ...(newer.title ? { title: newer.title } : {}),
    messages: kept,
    ...(removed.length ? { removed } : {}),
  };
  if (forks.size) {
    merged.forks = [...forks.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Reading this computer's chats
// ---------------------------------------------------------------------------

type ReadChat = {
  entry: ConversationCatalogEntry;
  hash: string;
  data: ChatData;
  /** Each local message's hash, in order. */
  messageHashes: string[];
};

/** What the last read saw, so apply can tell whether a chat changed since. */
let lastRead = new Map<string, ReadChat>();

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
  // its removed turns must still reach the other computers.
  const listed = new Set(
    entries.map((entry) => localIndexKey(entry.system, entry.conversationKey)),
  );
  for (const row of rows.values()) {
    if (!row.conversationKey) continue;
    if (!row.knownIds.length && !row.removed.length) continue;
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
  const lib = libraryRefFor(entry.libraryID);
  if (!lib) return null;
  let paper: string | undefined;
  if (entry.kind === "paper") {
    const item = entry.paperItemID ? Zotero.Items.get(entry.paperItemID) : null;
    if (!item) return null;
    paper = item.key;
  }
  const stored = await conversationRepository.loadMessages({
    system: entry.system,
    conversationKey: entry.conversationKey,
    limit: ALL_MESSAGES,
  });
  const messages: PortableMessage[] = [];
  const messageHashes: string[] = [];
  const storedIds = messageSyncIds(stored);
  for (let i = 0; i < stored.length; i++) {
    await yieldWhenBusy();
    const message = stored[i];
    const hash = await localMessageHash(message);
    messageHashes.push(hash);
    const id = storedIds[i];
    const kept = row.kept[id];
    messages.push(
      kept && kept.h === hash
        ? kept.j
        : await exportMessage(message, id, lookup),
    );
  }
  const title = entry.title?.trim();
  const ids = messages.map((message) => message.id);
  const present = new Set(ids);
  const removed = [
    ...new Set([
      ...row.removed,
      ...row.knownIds.filter((id) => !present.has(id)),
    ]),
  ]
    .filter((id) => !present.has(id))
    .sort();
  const data: ChatData = {
    system: entry.system,
    kind: entry.kind,
    lib,
    ...(paper ? { paper } : {}),
    ...(title ? { title } : {}),
    messages,
    ...(removed.length ? { removed } : {}),
  };
  return { entry, hash: await hashSyncData(data), data, messageHashes };
}

/** Puts held chats whose library and paper are now here into place. */
async function placeHeldChats(rows: Map<string, ChatRow>): Promise<void> {
  for (const row of [...rows.values()]) {
    if (!row.held || row.conversationKey) continue;
    if (!resolvePlace(row.held)) continue;
    try {
      await writeChat(row.syncId, row.held, rows);
    } catch (err) {
      appLogger.warn(`LLM sync: could not place held chat ${row.syncId}`, err);
    }
  }
}

/**
 * Finishes chats whose messages point at something that was not here when
 * they arrived (a file, another chat, a paper, a collection, a group) and
 * now is: the chat is written again from its kept incoming forms, through
 * the same path as any incoming chat. Only the recorded pointers are
 * checked, so a cycle with nothing waiting does no work. A chat half
 * written by an interrupted sync write is left alone: written from its
 * partial messages, it would send the missing ones out as removed.
 */
async function completeChatsWithArrivedPieces(
  rows: Map<string, ChatRow>,
): Promise<void> {
  const waitingBy = new Map<string, ChatRow[]>();
  for (const row of rows.values()) {
    if (!row.conversationKey || row.writing) continue;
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
  const toWrite = new Set<ChatRow>();
  for (const [pointer, waiting] of waitingBy) {
    await yieldWhenBusy();
    if (waiting.every((row) => toWrite.has(row))) continue;
    if (!(await pointerArrived(pointer, lookup))) continue;
    for (const row of waiting) toWrite.add(row);
  }
  for (const row of toWrite) {
    const entry = await getEntry(row.system, row.conversationKey!);
    if (!entry) continue;
    const chat = await readChat(entry, row, makeLookup(rows));
    if (!chat) continue;
    try {
      await writeChat(row.syncId, chat.data, rows, {
        rewrite: true,
        baseline: chat.hash,
      });
    } catch (err) {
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

async function getEntry(
  system: ConversationSystem,
  conversationKey: number,
): Promise<ConversationCatalogEntry | null> {
  return conversationRepository.getCatalogEntry({ system, conversationKey });
}

async function attachmentHashesOf(
  system: ConversationSystem,
  conversationKey: number,
): Promise<string[]> {
  const messages = await conversationRepository.loadMessages({
    system,
    conversationKey,
    limit: ALL_MESSAGES,
  });
  const hashes = new Set<string>();
  for (const message of messages) {
    for (const attachment of message.attachments || []) {
      if (attachment.contentHash) hashes.add(attachment.contentHash);
    }
  }
  return [...hashes];
}

/**
 * The chat as it is now. Throws SyncSectionBusyError when it differs from
 * the read the change was made from (`baseline`, the hash of that read; by
 * default this cycle's read, which the merge and the backup were made
 * from), or when there is no such read: a chat is never replaced unseen.
 * The one exception is a chat half written by an interrupted sync write
 * (`row.writing`), which the next incoming version rewrites.
 */
async function ensureUnchangedSinceRead(
  syncId: string,
  row: ChatRow,
  entry: ConversationCatalogEntry,
  lookup: ChatIdLookup,
  baseline: string | undefined = lastRead.get(syncId)?.hash,
): Promise<ReadChat | null> {
  const now = await readChat(entry, row, lookup);
  if (baseline === undefined) {
    if (row.writing) return now;
    throw new SyncSectionBusyError(`Chat ${syncId} was not read before`);
  }
  if (!now || now.hash !== baseline) {
    throw new SyncSectionBusyError(`Chat ${syncId} changed meanwhile`);
  }
  return now;
}

type LocalLinks = Partial<StoredChatMessage>;

/**
 * The local links (LOCAL_LINK_FIELDS) of the messages of one chat here that
 * arrive unchanged in `target`. `current`: the chat's messages as they
 * travel, read from its rows now.
 */
async function localLinks(
  system: ConversationSystem,
  conversationKey: number,
  current: ReadonlyArray<PortableMessage>,
  target: ReadonlyArray<PortableMessage>,
): Promise<Map<string, LocalLinks>> {
  const links = new Map<string, LocalLinks>();
  const unchanged = new Map(target.map((m) => [m.id, m]));
  const currentById = new Map(current.map((m) => [m.id, m]));
  const loaded = await conversationRepository.loadMessages({
    system,
    conversationKey,
    limit: ALL_MESSAGES,
  });
  const loadedIds = messageSyncIds(loaded);
  for (let i = 0; i < loaded.length; i++) {
    await yieldWhenBusy();
    const message = loaded[i];
    const id = loadedIds[i];
    const incoming = unchanged.get(id);
    if (!incoming || !stableEquals(currentById.get(id), incoming)) continue;
    const found: LocalLinks = {};
    for (const field of LOCAL_LINK_FIELDS) {
      if (message[field] !== undefined) {
        (found as Record<string, unknown>)[field] = message[field];
      }
    }
    if (Object.keys(found).length) links.set(id, found);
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
  if (!row || row.conversationKey === null) return new Map();
  const entry = await getEntry(row.system, row.conversationKey);
  if (!entry) return new Map();
  const now = await ensureUnchangedSinceRead(
    syncId,
    row,
    entry,
    makeLookup(rows),
  );
  if (!now) return new Map();
  return localLinks(
    row.system,
    row.conversationKey,
    now.data.messages,
    forkMessages,
  );
}

/**
 * The incoming form of every message this computer cannot hold exactly (a
 * paper that is not here, a picture not yet arrived), by message ID, with
 * the hash of the message as stored and what it still waits for. A message
 * that waits is kept even when it round-trips: an attached file without its
 * local copy exports exactly as it arrived. Read right after the write,
 * under the chat's write lock.
 */
async function keptIncomingForms(
  system: ConversationSystem,
  conversationKey: number,
  target: ReadonlyArray<PortableMessage>,
  lookup: ChatIdLookup,
): Promise<KeptMessages> {
  const written = await conversationRepository.loadMessages({
    system,
    conversationKey,
    limit: ALL_MESSAGES,
  });
  const incomingById = new Map(target.map((m) => [m.id, m]));
  const kept: KeptMessages = {};
  const writtenIds = messageSyncIds(written);
  for (let i = 0; i < written.length; i++) {
    await yieldWhenBusy();
    const message = written[i];
    const id = writtenIds[i];
    const incoming = incomingById.get(id);
    if (!incoming) continue;
    const roundTrip = await exportMessage(message, id, lookup);
    const waiting = await waitingPointers(incoming, lookup);
    if (
      waiting.length ||
      !stableEquals(roundTrip, {
        ...messageFields(incoming),
        text: incoming.text,
        id: incoming.id,
      })
    ) {
      kept[id] = {
        h: await localMessageHash(message),
        j: incoming,
        ...(waiting.length ? { w: waiting } : {}),
      };
    }
  }
  return kept;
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
    rewrite?: boolean;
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
    knownIds: [],
    removed: [],
    kept: {},
    writing: false,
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
  // This computer's messages as they travel, to see what is new.
  let currentMessages: PortableMessage[] | null = [];
  if (entry) {
    const now = await ensureUnchangedSinceRead(
      syncId,
      row,
      entry,
      lookup,
      options.baseline ?? lastRead.get(syncId)?.hash,
    );
    currentMessages = now ? now.data.messages : null;
  }

  // Made by this write: there is nothing here to protect, and no read.
  let createdHere = false;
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
  }

  const key = entry.conversationKey;
  const marked: ChatRow = {
    ...row,
    conversationKey: key,
    held: null,
    // A chat made by this write is written by sync until its messages are
    // in (reads skip it); if the write fails, undoNewChat removes it or,
    // when the user already wrote in it, keeps it as their own.
    writing: createdHere || row.writing,
  };
  rows.set(syncId, marked);
  try {
    await writeMessagesAndTitle(syncId, data, rows, row, entry, marked, {
      ...options,
      createdHere,
      currentMessages,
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
  marked: ChatRow,
  options: {
    rewrite?: boolean;
    baseline?: string;
    carriedLinks?: ReadonlyMap<string, LocalLinks>;
    createdHere: boolean;
    currentMessages: PortableMessage[] | null;
    lookup: ChatIdLookup;
  },
): Promise<void> {
  const { createdHere, currentMessages, lookup } = options;
  const key = entry.conversationKey;
  await saveRow(marked);
  const placedLookup = makeLookup(rows);

  // Messages: add the missing tail when this computer's messages are the
  // start of the incoming list, otherwise rewrite the chat.
  const target = sortMessages(data.messages);
  let isPrefix =
    !options.rewrite &&
    currentMessages !== null &&
    currentMessages.length <= target.length;
  for (let i = 0; isPrefix && i < currentMessages!.length; i++) {
    await yieldWhenBusy();
    if (!stableEquals(currentMessages![i], target[i])) isPrefix = false;
  }
  // A rewrite keeps the local links (agent trace, generated document) of
  // every message that arrives unchanged.
  const keptLinks =
    !isPrefix && currentMessages?.length
      ? await localLinks(data.system, key, currentMessages, target)
      : new Map<string, LocalLinks>();
  const imported: StoredChatMessage[] = [];
  const fromIndex = isPrefix ? currentMessages!.length : 0;
  for (const message of target.slice(fromIndex)) {
    await yieldWhenBusy();
    imported.push({
      ...(await importMessage(message, placedLookup)),
      ...(keptLinks.get(message.id) || options.carriedLinks?.get(message.id)),
    });
  }
  const writesMessages = !isPrefix || imported.length > 0;
  const kind = entry.kind;
  let kept: KeptMessages = {};
  await conversationRepository.writeSyncedMessages({
    system: data.system,
    conversationKey: key,
    instanceID: entry.instanceID,
    mode: isPrefix ? "append" : "replace",
    messages: writesMessages ? imported : [],
    beforeWrite: writesMessages
      ? async () => {
          // Again under the lock, before anything else: a reply that
          // finished since the check above is not in this cycle's merge or
          // backup.
          if (!createdHere) {
            await ensureUnchangedSinceRead(
              syncId,
              row,
              entry,
              lookup,
              options.baseline ?? lastRead.get(syncId)?.hash,
            );
          }
          const ready = importHooks
            ? await importHooks.beforeWrite({
                system: data.system,
                conversationKey: key,
                kind,
              })
            : true;
          if (!ready) {
            throw new SyncSectionBusyError(`Chat ${syncId} has a turn running`);
          }
          const writing: ChatRow = { ...marked, writing: true };
          rows.set(syncId, writing);
          await saveRow(writing);
        }
      : undefined,
    // Still under the lock: an edit made right after the write is never
    // taken for a message this computer could not hold exactly.
    afterWrite: async () => {
      kept = await keptIncomingForms(data.system, key, target, placedLookup);
    },
  });

  const title = data.title?.trim() || "";
  if (title !== (entry.title?.trim() || "")) {
    if (title) {
      await conversationRepository.setCatalogTitle({
        system: data.system,
        conversationKey: key,
        kind: entry.kind,
        title,
      });
    } else {
      await conversationRepository.clearCatalogTitle({
        system: data.system,
        conversationKey: key,
        kind: entry.kind,
        instanceID: entry.instanceID,
      });
    }
  }

  const done: ChatRow = {
    ...marked,
    knownIds: target.map((m) => m.id),
    removed: data.removed || [],
    kept,
    writing: false,
  };
  rows.set(syncId, done);
  await saveRow(done);
  await replaceOwnerAttachmentRefs(
    "conversation",
    key,
    await attachmentHashesOf(data.system, key),
  );
  if (writesMessages) await importHooks?.afterWrite(key);
}

/**
 * Undoes a chat that a write made here when that write failed, so the retry
 * starts clean: a chat still empty (no message, no request running) is
 * removed and its mapping goes back to what it was (a held chat keeps its
 * saved copy). A chat the user already wrote in is kept as an ordinary chat
 * of this computer: the next read sends it, and the retry merges the two
 * instead of replacing it.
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
    if (removed) {
      if (hadRow) {
        rows.set(syncId, before);
        await saveRow(before);
      } else {
        rows.delete(syncId);
        await deleteRow(syncId);
      }
      return;
    }
    const kept: ChatRow = {
      ...(rows.get(syncId) || before),
      conversationKey: entry.conversationKey,
      held: null,
      writing: false,
    };
    rows.set(syncId, kept);
    await saveRow(kept);
  } catch (err) {
    appLogger.warn(`LLM sync: could not undo new chat ${syncId}`, err);
  }
}

function stableEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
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
  if (!isSyncEnabled()) return true;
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
        knownIds: [],
        removed: [],
        kept: {},
        writing: false,
      };
      await saveRow(row);
      rows.set(syncId, row);
      bySystemKey.set(index, row);
    }
    const lookup = makeLookup(rows);

    const items = new Map<string, LocalSyncItem>();
    const present = new Set<string>();
    const read = new Map<string, ReadChat>();
    inlineFiles.clear();
    for (const entry of entries) {
      await yieldWhenBusy();
      const row = bySystemKey.get(
        localIndexKey(entry.system, entry.conversationKey),
      )!;
      // Half written by an interrupted sync write: neither offered nor
      // waiting, so the next incoming version rewrites it.
      if (row.writing) continue;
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
      let chat: ReadChat | null = null;
      try {
        chat = await readChat(entry, row, lookup);
      } catch (err) {
        appLogger.warn(`LLM sync: could not read chat ${row.syncId}`, err);
      }
      if (!chat) {
        present.add(row.syncId);
        continue;
      }
      read.set(row.syncId, chat);
      items.set(row.syncId, {
        data: chat.data,
        changedAt: entry.lastActivityAt || undefined,
        hash: chat.hash,
      });
      const ids = chat.data.messages.map((m) => m.id);
      const removed = chat.data.removed || [];
      if (
        ids.join("\n") !== row.knownIds.join("\n") ||
        removed.join("\n") !== row.removed.join("\n")
      ) {
        const updated = { ...row, knownIds: ids, removed };
        rows.set(row.syncId, updated);
        await saveRow(updated);
      }
    }
    for (const row of rows.values()) {
      if (row.held && !row.conversationKey) {
        items.set(row.syncId, { data: row.held });
      } else if (
        !complete &&
        row.conversationKey &&
        !row.writing &&
        !items.has(row.syncId)
      ) {
        // Its library could not be listed: it may well be here, unread.
        present.add(row.syncId);
      }
    }
    lastRead = read;
    const references = new Map<string, ChatBlobReference>();
    for (const item of items.values()) {
      const data = item.data as ChatData;
      for (const message of data.messages) {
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

  afterCycle(): void {
    // What the read kept for this cycle: the chats, and the text of every
    // inline picture.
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
    context: SyncSectionContext,
  ): unknown {
    return mergeChats(local, incoming, context);
  },

  async apply(changes: SyncChange[]): Promise<void> {
    const rows = await loadRows();
    for (const change of changes) {
      if (change.kind === "delete") {
        await deleteChat(change.id, rows);
        continue;
      }
      const data = change.data as ChatData;
      // New forks first: a branch of this computer that moves to a fork
      // takes its local links from this chat's rows, before the chat is
      // rewritten below.
      for (const fork of data.forks || []) {
        const existing = rows.get(fork.id);
        if (
          (existing?.conversationKey && !existing.writing) ||
          existing?.held
        ) {
          continue;
        }
        const forkData: ChatData = {
          system: data.system,
          kind: data.kind,
          lib: data.lib,
          ...(data.paper ? { paper: data.paper } : {}),
          title: fork.title,
          messages: fork.messages,
        };
        await writeChat(fork.id, forkData, rows, {
          carriedLinks: await linksForFork(change.id, rows, fork.messages),
        });
      }
      await writeChat(change.id, data, rows);
    }
  },
};
