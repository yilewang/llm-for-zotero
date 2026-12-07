/**
 * The sync worker: everything bulky the sync does, off Zotero's main thread
 * so the window never freezes. It reads and writes the sync files and the
 * chat pictures (IOUtils works in chrome workers), packs and unpacks the
 * zips, hashes, and turns pictures into and out of base64.
 *
 * Bundled as its own script (zotero-plugin.config.ts) and driven by
 * syncWorkerClient.ts. No Zotero globals here.
 */
import {
  buildSyncPackage,
  parseSyncPackage,
  recordInPieces,
  sha256Hex,
  type ParsedSyncPackage,
  type RecordPieces,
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

/**
 * Texts the client sent ahead of the request that uses them (sendTexts in
 * syncWorkerClient.ts), by id: each text as its pieces, in order.
 */
const receivedTexts = new Map<number, string[][]>();

/**
 * Texts a request answered with, by id, for the client to fetch in
 * messages of bounded size (giveTexts): what is fetched so far is the
 * number of texts given whole and the characters given of the next.
 */
const textsToGive = new Map<
  number,
  { texts: string[]; index: number; at: number }
>();
let nextTextsToGive = 0;

/** Keeps texts for the client to fetch (fetchTexts in the client). */
function giveTexts(texts: string[]): { texts: number; count: number } {
  const id = ++nextTextsToGive;
  textsToGive.set(id, { texts, index: 0, at: 0 });
  return { texts: id, count: texts.length };
}

/** The texts sent under `id`, which no other request can take again. */
function takeTexts(id: number): string[][] {
  const texts = receivedTexts.get(id);
  if (!texts) throw new Error(`Sync worker has no texts ${id}`);
  receivedTexts.delete(id);
  return texts;
}

/** A text's UTF-8 bytes, from its pieces, never joined as text. */
function utf8Of(pieces: ReadonlyArray<string>): Uint8Array {
  const encoder = new TextEncoder();
  const parts = pieces.map((piece) => encoder.encode(piece));
  const bytes = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

export type PackRequest = {
  /** Where the zip goes; written atomically through `${out}.part`. */
  out: string;
  header: SyncPackageHeader;
  /** Each section's id and its number of records, in order. */
  sections: Array<{ id: string; records: number }>;
  /** The records' texts, every section's in order (sendTexts). */
  texts: number;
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
            sections: Array<[string, Array<string | RecordPieces>]>;
          }
        | Extract<ParsedSyncPackage, { ok: false }>;
    };

/**
 * A record of a read file as the worker answers it: its text, or its
 * pieces (RecordPieces), each text named by its place among the texts
 * the client fetches.
 */
export type RecordTextsAt =
  | number
  | { head: number; lists: Array<[string, number[]]> };

/** ReadResult as the worker answers it, its texts to be fetched. */
export type ReadAnswer =
  | Extract<ReadResult, { same: true }>
  | {
      checksum: string;
      same: false;
      parsed:
        | {
            ok: true;
            header: SyncPackageHeader;
            sections: Array<[string, RecordTextsAt[]]>;
            texts: number;
            count: number;
          }
        | Extract<ParsedSyncPackage, { ok: false }>;
    };

const actions: Record<
  string,
  (data: any) => Promise<{ result: unknown; transfer?: Transferable[] }>
> = {
  /**
   * Reads a sync file: its checksum, and unless it is `known`, its content.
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
      return { result: { checksum, same: false, parsed } satisfies ReadAnswer };
    }
    // The records' texts are fetched apart, in messages of bounded size.
    const texts: string[] = [];
    const at = (text: string) => texts.push(text) - 1;
    const sections = [...parsed.sections].map(
      ([id, records]): [string, RecordTextsAt[]] => [
        id,
        records.map((text) => {
          const record = recordInPieces(text);
          return typeof record === "string"
            ? at(record)
            : {
                head: at(record.head),
                lists: record.lists.map(([key, pieces]): [string, number[]] => [
                  key,
                  pieces.map(at),
                ]),
              };
        }),
      ],
    );
    return {
      result: {
        checksum,
        same: false,
        parsed: {
          ok: true,
          header: parsed.header,
          sections,
          ...giveTexts(texts),
        },
      } satisfies ReadAnswer,
    };
  },

  /**
   * Which of `hashes` the records of a sync file name anywhere in their
   * text (a picture reference holds its hash); null when the file cannot
   * be read or is of a newer format. A file too old to be applied names
   * none: nothing in it is ever used.
   */
  async findNames(data: { path: string; hashes: string[] }) {
    let bytes: Uint8Array;
    try {
      bytes = await IOUtils.read(data.path);
    } catch {
      return { result: null };
    }
    const parsed = await parseSyncPackage(bytes);
    if (!parsed.ok) {
      return {
        result: parsed.problem.kind === "older-format" ? [] : null,
      };
    }
    const found = new Set<string>();
    for (const texts of parsed.sections.values()) {
      for (const text of texts) {
        for (const hash of data.hashes) {
          if (!found.has(hash) && text.includes(hash)) found.add(hash);
        }
      }
    }
    return { result: [...found] };
  },

  /**
   * A file's bytes when they match `hash` (a chat picture named by its
   * content), else null: a damaged or wrong file is never used.
   */
  async readChecked(data: { path: string; hash: string }) {
    let bytes: Uint8Array;
    try {
      bytes = await IOUtils.read(data.path);
    } catch {
      return { result: null };
    }
    if ((await sha256Hex(bytes)) !== data.hash) return { result: null };
    return { result: bytes, transfer: [bytes.buffer] };
  },

  /** The SHA-256 and type of a picture stored as a data URL. */
  async hashDataUrl(data: { texts: number }) {
    const decoded = decodeDataUrl(takeTexts(data.texts)[0].join(""));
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
      return {
        result: giveTexts([`data:${data.mime};base64,${toBase64(bytes)}`]),
      };
    } catch {
      return { result: null };
    }
  },

  /** A file's content as base64, or null when it cannot be read. */
  async readBase64(data: { path: string }) {
    try {
      return {
        result: giveTexts([toBase64(await IOUtils.read(data.path))]),
      };
    } catch {
      return { result: null };
    }
  },

  /**
   * The next texts kept under `id` (giveTexts), up to `chars` characters,
   * as pieces: [index of the text, piece]. A text longer than that comes
   * in several pieces, cut between characters; `done` with the last.
   */
  async giveTexts(data: { id: number; chars: number }) {
    const giving = textsToGive.get(data.id);
    if (!giving) throw new Error(`Sync worker has no texts ${data.id} to give`);
    const pieces: Array<[number, string]> = [];
    let room = data.chars;
    while (giving.index < giving.texts.length && room > 1) {
      const text = giving.texts[giving.index];
      let end = Math.min(text.length, giving.at + room);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      pieces.push([giving.index, text.slice(giving.at, end)]);
      room -= end - giving.at;
      giving.at = end;
      if (giving.at >= text.length) {
        giving.index++;
        giving.at = 0;
      }
    }
    const done = giving.index >= giving.texts.length;
    if (done) textsToGive.delete(data.id);
    return { result: { pieces, done } };
  },

  /**
   * Copies a file (from a path or a data URL) to `out`, checking that its
   * bytes match `hash`. False when it cannot be read or does not match.
   */
  async saveFile(data: {
    /** A path, or a data URL sent ahead (sendTexts in the client). */
    source: { path: string } | { texts: number };
    hash: string;
    out: string;
  }) {
    let bytes: Uint8Array | null = null;
    try {
      bytes =
        "path" in data.source
          ? await IOUtils.read(data.source.path)
          : (decodeDataUrl(takeTexts(data.source.texts)[0].join(""))?.bytes ??
            null);
    } catch {
      bytes = null;
    }
    if (!bytes || (await sha256Hex(bytes)) !== data.hash) {
      return { result: false };
    }
    await IOUtils.write(data.out, bytes, { tmpPath: `${data.out}.part` });
    return { result: true };
  },

  /** The SHA-256 of a file's bytes, or null when it cannot be read. */
  async hashFile(data: { path: string }) {
    try {
      return { result: await sha256Hex(await IOUtils.read(data.path)) };
    } catch {
      return { result: null };
    }
  },

  /**
   * Pieces of texts the client sends ahead of a request; `count`, with the
   * last of them, says how many texts there are.
   */
  async receiveTexts(data: {
    id: number;
    pieces: Array<[number, string]>;
    count?: number;
  }) {
    let texts = receivedTexts.get(data.id);
    if (!texts) {
      texts = [];
      receivedTexts.set(data.id, texts);
    }
    for (const [index, piece] of data.pieces) {
      (texts[index] ??= []).push(piece);
    }
    if (data.count !== undefined) {
      for (let index = 0; index < data.count; index++) texts[index] ??= [];
    }
    return { result: true };
  },

  /** The SHA-256 of the UTF-8 bytes of a text sent as pieces. */
  async hashText(data: { texts: number }) {
    const [pieces] = takeTexts(data.texts);
    return { result: await sha256Hex(utf8Of(pieces)) };
  },

  /** Writes a text sent as pieces as UTF-8, whole or not at all. */
  async writeText(data: { path: string; texts: number }) {
    const [pieces] = takeTexts(data.texts);
    await IOUtils.write(data.path, utf8Of(pieces), {
      tmpPath: `${data.path}.part`,
    });
    return { result: true };
  },

  /** Whether every text sent is valid base64. */
  async checkBase64(data: { texts: number }) {
    return {
      result: takeTexts(data.texts).every((pieces) => {
        const text = pieces.join("");
        return text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text);
      }),
    };
  },

  /** Writes base64 sent as a text to a file; false when it is not valid. */
  async writeBase64(data: { path: string; texts: number }) {
    const bytes = fromBase64(takeTexts(data.texts)[0].join(""));
    if (!bytes) return { result: false };
    await IOUtils.write(data.path, bytes);
    return { result: true };
  },

  /** Builds and writes a sync file. */
  async pack(data: PackRequest) {
    const texts = takeTexts(data.texts);
    let next = 0;
    const sections = data.sections.map((section) => ({
      id: section.id,
      records: texts
        .slice(next, (next += section.records))
        .map((pieces) => pieces.join("")),
    }));
    const zip = buildSyncPackage(data.header, sections);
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
        return { result: { checksum, size: 0, changed: true } };
      }
    }
    await IOUtils.move(part, data.out);
    // Right after the move: what this computer wrote, not a later download.
    const stamp = await stampOf(data.out).catch(() => "");
    return { result: { checksum, size: zip.byteLength, stamp } };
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
