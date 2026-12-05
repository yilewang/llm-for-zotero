/**
 * The sync worker: everything bulky the sync does, off Zotero's main thread
 * so the window never freezes. It reads and writes the sync files and the
 * files they carry (IOUtils works in chrome workers), packs and unpacks the
 * zips, hashes, and turns pictures into and out of base64.
 *
 * Bundled as its own script (zotero-plugin.config.ts) and driven by
 * syncWorkerClient.ts. No Zotero globals here.
 */
import {
  buildSyncPackage,
  parseSyncPackage,
  sha256Hex,
  type ParsedSyncPackage,
  type SyncPackageHeader,
} from "./syncPackage";

declare const IOUtils: {
  read(path: string): Promise<Uint8Array>;
  write(
    path: string,
    data: Uint8Array,
    options?: { tmpPath?: string },
  ): Promise<number>;
  stat(path: string): Promise<{ size?: number; lastModified?: number }>;
  exists(path: string): Promise<boolean>;
  move(from: string, to: string): Promise<void>;
  remove(path: string, options?: { ignoreAbsent?: boolean }): Promise<void>;
};

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent) => void;
  onmessageerror: (event: MessageEvent) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

/** Files of the incoming packages read this cycle, by package path. */
const openFiles = new Map<string, Map<string, Uint8Array>>();
/** Pictures sent ahead of a pack, by job. */
const staged = new Map<string, Map<string, Uint8Array>>();

function decodeDataUrl(
  value: string,
): { mime: string; bytes: Uint8Array } | null {
  const match = /^data:([\w.+-]+\/[\w.+-]+);base64,(.*)$/s.exec(value);
  if (!match) return null;
  const bytes = fromBase64(match[2]);
  return bytes ? { mime: match[1], bytes } : null;
}

function fromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export type PackFileSource = { path: string } | { staged: true };

export type PackRecord = { id: string; text: string; file?: PackFileSource };

export type PackRequest = {
  job: string;
  /** Where the zip goes; written atomically through `${out}.part`. */
  out: string;
  header: SyncPackageHeader;
  sections: Array<{ id: string; records: PackRecord[] }>;
  /**
   * The size and change time (`size:lastModified`) `out` must still have
   * when it is replaced, or null when it must still be absent; otherwise
   * nothing is written and the result says `changed`.
   */
  expectStamp?: string | null;
};

export type ReadResult =
  | { checksum: string; same: true }
  | {
      checksum: string;
      same: false;
      parsed:
        | {
            ok: true;
            header: SyncPackageHeader;
            sections: Array<[string, string[]]>;
            /** The files whose bytes match their name, with their sizes. */
            files: Array<[string, number]>;
          }
        | Extract<ParsedSyncPackage, { ok: false }>;
    };

const actions: Record<
  string,
  (data: any) => Promise<{ result: unknown; transfer?: Transferable[] }>
> = {
  /**
   * Reads a sync file: its checksum, and unless it is `known`, its content.
   * The files of a fully read package stay here for `file` until `release`.
   */
  async read(data: { path: string; known?: string; headerOnly?: boolean }) {
    const bytes = await IOUtils.read(data.path);
    const checksum = await sha256Hex(bytes);
    if (data.known && data.known === checksum) {
      return { result: { checksum, same: true } satisfies ReadResult };
    }
    const parsed = await parseSyncPackage(bytes, {
      headerOnly: data.headerOnly,
    });
    if (!parsed.ok) {
      return { result: { checksum, same: false, parsed } satisfies ReadResult };
    }
    if (!data.headerOnly) openFiles.set(data.path, parsed.files);
    return {
      result: {
        checksum,
        same: false,
        parsed: {
          ok: true,
          header: parsed.header,
          sections: [...parsed.sections.entries()],
          files: [...parsed.files].map(([id, bytes]) => [id, bytes.byteLength]),
        },
      } satisfies ReadResult,
    };
  },

  /** One file of a package read with `read`, checked against its name. */
  async file(data: { path: string; id: string }) {
    const bytes = openFiles.get(data.path)?.get(data.id);
    if (!bytes) return { result: null };
    const copy = bytes.slice();
    return { result: copy, transfer: [copy.buffer] };
  },

  async release() {
    openFiles.clear();
    return { result: true };
  },

  /** The SHA-256 and type of a picture stored as a data URL. */
  async hashDataUrl(data: { dataUrl: string }) {
    const decoded = decodeDataUrl(data.dataUrl);
    if (!decoded) return { result: null };
    return {
      result: {
        hash: await sha256Hex(decoded.bytes),
        mime: decoded.mime,
        size: decoded.bytes.byteLength,
      },
    };
  },

  /** A stored file as a data URL, or null when it cannot be read. */
  async encodeFile(data: { path: string; mime: string }) {
    try {
      const bytes = await IOUtils.read(data.path);
      return { result: `data:${data.mime};base64,${toBase64(bytes)}` };
    } catch {
      return { result: null };
    }
  },

  /** A file's content as base64, or null when it cannot be read. */
  async readBase64(data: { path: string }) {
    try {
      return { result: toBase64(await IOUtils.read(data.path)) };
    } catch {
      return { result: null };
    }
  },

  /**
   * Copies a file (from a path or a data URL) to `out`, checking that its
   * bytes match `hash`. False when it cannot be read or does not match.
   */
  async saveFile(data: {
    source: { path: string } | { dataUrl: string };
    hash: string;
    out: string;
  }) {
    let bytes: Uint8Array | null = null;
    try {
      bytes =
        "path" in data.source
          ? await IOUtils.read(data.source.path)
          : (decodeDataUrl(data.source.dataUrl)?.bytes ?? null);
    } catch {
      bytes = null;
    }
    if (!bytes || (await sha256Hex(bytes)) !== data.hash) {
      return { result: false };
    }
    await IOUtils.write(data.out, bytes, { tmpPath: `${data.out}.part` });
    return { result: true };
  },

  /** The SHA-256 of a text's UTF-8 bytes. */
  async hashText(data: { text: string }) {
    return { result: await sha256Hex(new TextEncoder().encode(data.text)) };
  },

  /** Writes a text as UTF-8, whole or not at all. */
  async writeText(data: { path: string; text: string }) {
    await IOUtils.write(data.path, new TextEncoder().encode(data.text), {
      tmpPath: `${data.path}.part`,
    });
    return { result: true };
  },

  /** Whether every text is valid base64. */
  async checkBase64(data: { texts: string[] }) {
    return {
      result: data.texts.every(
        (text) => text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text),
      ),
    };
  },

  /** Writes base64 content to a file; false when it is not valid base64. */
  async writeBase64(data: { path: string; base64: string }) {
    const bytes = fromBase64(data.base64);
    if (!bytes) return { result: false };
    await IOUtils.write(data.path, bytes);
    return { result: true };
  },

  /** Holds the bytes of a picture stored as a data URL for a later pack. */
  async stage(data: { job: string; id: string; dataUrl: string }) {
    const decoded = decodeDataUrl(data.dataUrl);
    if (!decoded) return { result: false };
    const job = staged.get(data.job) || new Map<string, Uint8Array>();
    job.set(data.id, decoded.bytes);
    staged.set(data.job, job);
    return { result: true };
  },

  /**
   * Builds and writes a sync file. A record whose file cannot be read, or
   * whose bytes do not match its name (a record with a file is named by
   * the SHA-256 of its bytes), is left out; its id is returned.
   */
  async pack(data: PackRequest) {
    const jobFiles = staged.get(data.job) || new Map<string, Uint8Array>();
    staged.delete(data.job);
    const files = new Map<string, Uint8Array>();
    const dropped: string[] = [];
    const sections: Array<{ id: string; records: string[] }> = [];
    for (const section of data.sections) {
      const records: string[] = [];
      for (const record of section.records) {
        if (record.file) {
          let bytes: Uint8Array | undefined;
          if ("path" in record.file) {
            try {
              bytes = await IOUtils.read(record.file.path);
            } catch {
              bytes = undefined;
            }
          } else {
            bytes = jobFiles.get(record.id);
          }
          if (!bytes || (await sha256Hex(bytes)) !== record.id) {
            dropped.push(record.id);
            continue;
          }
          files.set(record.id, bytes);
        }
        records.push(record.text);
      }
      sections.push({ id: section.id, records });
    }
    const zip = buildSyncPackage(data.header, sections, files);
    const checksum = await sha256Hex(zip);
    const part = `${data.out}.part`;
    await IOUtils.write(part, zip);
    // At the moment of replacement, not before packing: a version Zotero
    // brought in meanwhile (from a copy of this profile) is never
    // overwritten unseen.
    if (data.expectStamp !== undefined) {
      const now = (await IOUtils.exists(data.out))
        ? await stampOf(data.out)
        : null;
      if (now !== data.expectStamp) {
        await IOUtils.remove(part, { ignoreAbsent: true });
        return { result: { checksum, size: 0, dropped, changed: true } };
      }
    }
    await IOUtils.move(part, data.out);
    // Right after the move: what this computer wrote, not a later download.
    const stamp = await stampOf(data.out).catch(() => "");
    return { result: { checksum, size: zip.byteLength, dropped, stamp } };
  },
};

/** As syncFileStamp: size and change time. */
async function stampOf(path: string): Promise<string> {
  const info = await IOUtils.stat(path);
  return `${info.size ?? ""}:${info.lastModified ?? ""}`;
}

scope.onmessage = async ({ data }) => {
  const { id, action } = data;
  try {
    const handler = actions[action];
    if (!handler) throw new Error(`Unknown sync worker request ${action}`);
    const { result, transfer } = await handler(data.data);
    scope.postMessage({ id, result }, transfer || []);
  } catch (error) {
    scope.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

// A request that could not be received names no request to answer: the
// client fails every pending request and starts a fresh worker.
scope.onmessageerror = () => {
  scope.postMessage({ fatal: "A request could not be received" });
};
