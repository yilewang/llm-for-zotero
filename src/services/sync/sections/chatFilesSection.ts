/**
 * Sync section for the pictures and files of chats. It lives in each
 * computer's second file ("Sync files – <computer>"), so a new chat message
 * does not upload every picture again.
 *
 * A record is one file, named by the SHA-256 of its bytes, so two computers
 * can never disagree about its content. The section offers exactly the
 * files the synced chats name (read by the chats section just before), from
 * this computer's attachment store or from pictures stored inside messages.
 * Arriving files go into the same content-addressed store the chat panel
 * uses; the chats section then completes the chats that were waiting for
 * them. A file no chat names any more is left where it is: the store's own
 * clean-up owns removing files.
 */
import {
  computeSHA256Hex,
  findAttachmentBlobPath,
  persistAttachmentBlob,
  readAttachmentBytes,
} from "../../attachmentStorage";
import { appLogger } from "../../../core/logging";
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncSection,
} from "../syncSection";
import { getChatBlobReferences, getInlineChatBlob } from "./chatSection";

/**
 * Files larger than this stay on the computer that has them: one such file
 * would take a large share of a free Zotero storage plan.
 */
export const MAX_SYNCED_CHAT_FILE_BYTES = 50 * 1024 * 1024;

type ChatFileData = {
  name: string;
  mime: string;
  size: number;
  /** The bytes, base64. */
  b64: string;
};

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function extensionFor(mime: string): string {
  const sub = mime.split("/")[1] || "bin";
  return sub === "jpeg" ? "jpg" : sub.replace(/[^a-z0-9]/gi, "") || "bin";
}

/** The file's bytes, and its stored name when it is in the store. */
async function readLocalFile(
  hash: string,
): Promise<{ bytes: Uint8Array; storedName?: string } | null> {
  const path = await findAttachmentBlobPath(hash);
  if (path) {
    try {
      return {
        bytes: await readAttachmentBytes(path),
        storedName: PathUtils.filename(path),
      };
    } catch (err) {
      appLogger.warn(`LLM sync: could not read chat file ${hash}`, err);
    }
  }
  const inline = getInlineChatBlob(hash);
  return inline ? { bytes: inline.bytes } : null;
}

export const chatFilesSyncSection: SyncSection = {
  id: "chat-files",
  part: "files",

  async readLocal(): Promise<LocalSyncSnapshot> {
    const items = new Map<string, LocalSyncItem>();
    const present = new Set<string>();
    for (const [hash, reference] of getChatBlobReferences()) {
      const file = await readLocalFile(hash);
      const bytes = file?.bytes;
      // Not here (it never arrived) or too large: not this computer's to
      // offer, and not deleted either.
      if (!file || !bytes || bytes.byteLength > MAX_SYNCED_CHAT_FILE_BYTES) {
        present.add(hash);
        continue;
      }
      const mime =
        reference.mime ||
        getInlineChatBlob(hash)?.mime ||
        "application/octet-stream";
      const data: ChatFileData = {
        // The stored name first: a picture inside a message has no name of
        // its own, and every computer must offer the file the same way.
        name:
          file.storedName ||
          reference.name ||
          `${hash.slice(0, 12)}.${extensionFor(mime)}`,
        mime,
        size: bytes.byteLength,
        b64: toBase64(bytes),
      };
      items.set(hash, { data });
    }
    return { items, present, complete: true };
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
      file.size <= MAX_SYNCED_CHAT_FILE_BYTES &&
      typeof file.b64 === "string" &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(file.b64)
    );
  },

  async apply(changes: SyncChange[]): Promise<void> {
    // Check every file before storing any.
    const files: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const change of changes) {
      if (change.kind !== "write") continue;
      if (await findAttachmentBlobPath(change.id)) continue;
      const data = change.data as ChatFileData;
      const bytes = fromBase64(data.b64);
      if ((await computeSHA256Hex(bytes)) !== change.id) {
        throw new Error(`Chat file ${change.id} does not match its name`);
      }
      files.push({ name: data.name, bytes });
    }
    for (const file of files) {
      await persistAttachmentBlob(file.name, file.bytes);
    }
  },
};
