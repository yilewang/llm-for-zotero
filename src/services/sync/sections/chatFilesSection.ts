/**
 * Sync section for the pictures and files of chats. It lives in each
 * computer's second file ("Sync files – <computer>"), so a new chat message
 * does not upload every picture again.
 *
 * A record is one file, named by the SHA-256 of its bytes, so two computers
 * can never disagree about its content. The record holds only the file's
 * name, type and size; the bytes travel beside it in the sync file, packed
 * and checked by the sync worker (fileSource). Reading this computer's
 * files therefore reads no bytes: the section offers exactly the files the
 * synced chats name (read by the chats section just before), from this
 * computer's attachment store or from pictures stored inside messages.
 * Arriving files go into the same content-addressed store the chat panel
 * uses; the chats section then completes the chats that were waiting for
 * them. A file no chat names any more is left where it is: the store's own
 * clean-up owns removing files.
 */
import {
  findAttachmentBlobPath,
  persistAttachmentBlob,
} from "../../attachmentStorage";
import { getIOUtils } from "../../../utils/geckoFs";
import { yieldWhenBusy } from "../../../utils/mainThreadTurns";
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncSection,
  SyncSectionContext,
} from "../syncSection";
import type { SyncFileSource } from "../syncWorkerClient";
import { getChatBlobReferences, getInlineChatFile } from "./chatSection";

/**
 * Files larger than this stay on the computer that has them: one such file
 * would take a large share of a free Zotero storage plan.
 */
export const MAX_SYNCED_CHAT_FILE_BYTES = 50 * 1024 * 1024;

type ChatFileData = {
  name: string;
  mime: string;
  size: number;
};

function extensionFor(mime: string): string {
  const sub = mime.split("/")[1] || "bin";
  return sub === "jpeg" ? "jpg" : sub.replace(/[^a-z0-9]/gi, "") || "bin";
}

/** Where the files offered by the last read are, for the engine to pack. */
const sources = new Map<string, SyncFileSource>();

/** A stored file's size, or null when it cannot be seen. */
async function storedSize(path: string): Promise<number | null> {
  try {
    const info = await getIOUtils()?.stat?.(path);
    return typeof info?.size === "number" ? info.size : null;
  } catch {
    return null;
  }
}

export const chatFilesSyncSection: SyncSection = {
  id: "chat-files",
  part: "files",

  async readLocal(): Promise<LocalSyncSnapshot> {
    sources.clear();
    const items = new Map<string, LocalSyncItem>();
    for (const [hash, reference] of getChatBlobReferences()) {
      await yieldWhenBusy();
      const path = await findAttachmentBlobPath(hash);
      const inline = path ? undefined : getInlineChatFile(hash);
      const size = path ? await storedSize(path) : (inline?.size ?? null);
      // Not here (it has not arrived yet) or too large: not this
      // computer's to offer.
      if (size === null || size > MAX_SYNCED_CHAT_FILE_BYTES) continue;
      const mime = reference.mime || inline?.mime || "application/octet-stream";
      const data: ChatFileData = {
        // Made from the content only: every computer must offer the same
        // file the same way, whatever name it was stored under here (two
        // computers that stored it under different names would otherwise
        // each see the other's offer as a change, every cycle).
        name: `${hash.slice(0, 12)}.${extensionFor(mime)}`,
        mime,
        size,
      };
      items.set(hash, { data });
      sources.set(hash, path ? { path } : { dataUrl: inline!.dataUrl });
    }
    return { items, complete: true };
  },

  async fileSource(id: string): Promise<SyncFileSource | null> {
    const known = sources.get(id);
    if (known) return known;
    // Applied from another computer after readLocal: in the store now. Or
    // a picture inside a message of a chat read since (a backup made while
    // restoring one).
    const path = await findAttachmentBlobPath(id);
    if (path) return { path };
    const inline = getInlineChatFile(id);
    return inline ? { dataUrl: inline.dataUrl } : null;
  },

  fileSize(data: unknown): number {
    return (data as ChatFileData).size;
  },

  afterCycle(): void {
    sources.clear();
  },

  isValidData(id: string, data: unknown): boolean {
    if (!/^[a-f0-9]{64}$/.test(id)) return false;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const file = data as Partial<ChatFileData>;
    return (
      typeof file.name === "string" &&
      typeof file.mime === "string" &&
      typeof file.size === "number" &&
      file.size >= 0 &&
      file.size <= MAX_SYNCED_CHAT_FILE_BYTES
    );
  },

  async apply(
    changes: SyncChange[],
    _copies: unknown[],
    context: SyncSectionContext,
  ): Promise<void> {
    for (const change of changes) {
      if (change.kind !== "write") continue;
      await yieldWhenBusy();
      if (await findAttachmentBlobPath(change.id)) continue;
      // A backup being restored: the bytes come only with a sync file, and
      // a file already stored is never changed.
      if (!context.readIncomingFile) continue;
      // Checked against its name by the worker when the file was read.
      const bytes = await context.readIncomingFile(change.id);
      if (!bytes) throw new Error(`Chat file ${change.id} did not arrive`);
      await persistAttachmentBlob((change.data as ChatFileData).name, bytes);
    }
  },
};
