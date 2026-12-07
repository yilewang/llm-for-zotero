/**
 * The sync file: one zip per computer, holding that computer's complete
 * view of every synced section. Chat pictures are not in it: each travels
 * once as its own attachment (chatPictures.ts).
 *
 *   header.json              who wrote it, which revision, which account
 *   sections/<section>.json  { section, records: SyncRecord[] }
 *
 * A file is read in full and checked before anything in it is used: a file
 * that fails a check of its structure is ignored as a whole, never applied
 * in part.
 *
 * Pure functions only: they run in the sync worker (syncWorker.ts), off
 * Zotero's main thread, and in tests.
 */
import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from "fflate";
import { isValidSyncRecord } from "./syncRecords";

export const SYNC_PACKAGE_KIND = "llm-for-zotero/sync";
/** Raise when the file changes in a way an older plugin must not apply. */
export const SYNC_PACKAGE_FORMAT = 2;
/**
 * The oldest format this plugin applies. Format 1 chats have no message IDs,
 * order keys or edit times, so nothing in a format 1 file is used: an older
 * plugin on another computer is shown as needing an update, and its file
 * never changes anything here.
 */
export const OLDEST_APPLIED_SYNC_PACKAGE_FORMAT = 2;

const HEADER_ENTRY = "header.json";
const SECTION_ENTRY = /^sections\/([a-z][a-z0-9-]*)\.json$/;

/**
 * Bound on what the entries may unpack to, so a damaged or hostile file
 * cannot exhaust memory. Far above any real history; a file over it is
 * reported, not cut.
 */
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;

export type SyncPackageHeader = {
  kind: typeof SYNC_PACKAGE_KIND;
  format: number;
  computerId: string;
  computerName: string;
  pluginVersion: string;
  /** The Zotero account the data belongs to. */
  zoteroUserId: number;
  /** Counts this computer's writes of its file. */
  revision: number;
  writtenAt: number;
};

/** One section: each record already as JSON text. */
export type SyncPackageSection = { id: string; records: string[] };

export function sectionEntryText(section: SyncPackageSection): string {
  return `{"section":${JSON.stringify(section.id)},"records":[${section.records.join(",")}]}`;
}

export function buildSyncPackage(
  header: SyncPackageHeader,
  sections: ReadonlyArray<SyncPackageSection>,
): Uint8Array {
  const entries: Zippable = {
    [HEADER_ENTRY]: strToU8(JSON.stringify(header)),
  };
  for (const section of sections) {
    entries[`sections/${section.id}.json`] = strToU8(sectionEntryText(section));
  }
  return zipSync(entries, { level: 6 });
}

export type SyncPackageProblem =
  | { kind: "damaged"; detail: string }
  | { kind: "newer-format"; format: number }
  | {
      kind: "older-format";
      format: number;
      /** Who wrote it, so the computer is listed under its own name. */
      computerId: string;
      computerName: string;
    };

export type ParsedSyncPackage =
  | {
      ok: true;
      header: SyncPackageHeader;
      /** Per section, each record as JSON text (its shape checked). */
      sections: Map<string, string[]>;
    }
  | { ok: false; problem: SyncPackageProblem };

function damaged(detail: string): ParsedSyncPackage {
  return { ok: false, problem: { kind: "damaged", detail } };
}

function isValidHeader(value: unknown): value is SyncPackageHeader {
  if (!value || typeof value !== "object") return false;
  const header = value as Partial<SyncPackageHeader>;
  return (
    header.kind === SYNC_PACKAGE_KIND &&
    typeof header.format === "number" &&
    typeof header.computerId === "string" &&
    header.computerId.length > 0 &&
    typeof header.computerName === "string" &&
    typeof header.pluginVersion === "string" &&
    typeof header.zoteroUserId === "number" &&
    typeof header.revision === "number" &&
    Number.isInteger(header.revision) &&
    header.revision > 0 &&
    typeof header.writtenAt === "number"
  );
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Reads and checks a sync file. With `headerOnly`, only the header is
 * unpacked (to see who wrote the file).
 */
export async function parseSyncPackage(
  bytes: Uint8Array,
  options: { headerOnly?: boolean } = {},
): Promise<ParsedSyncPackage> {
  let unpackedTotal = 0;
  let tooLarge = false;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (options.headerOnly) return file.name === HEADER_ENTRY;
        unpackedTotal += file.originalSize;
        if (unpackedTotal > MAX_UNPACKED_BYTES) tooLarge = true;
        return !tooLarge;
      },
    });
  } catch (err) {
    return damaged(`not a readable zip (${String(err)})`);
  }
  if (tooLarge) return damaged("unpacks to more than 1 GB");

  const headerBytes = entries[HEADER_ENTRY];
  if (!headerBytes) return damaged("no header");
  let header: unknown;
  try {
    header = JSON.parse(strFromU8(headerBytes));
  } catch {
    return damaged("header is not JSON");
  }
  if (
    header &&
    typeof header === "object" &&
    (header as { kind?: unknown }).kind === SYNC_PACKAGE_KIND &&
    typeof (header as { format?: unknown }).format === "number" &&
    (header as { format: number }).format > SYNC_PACKAGE_FORMAT
  ) {
    return {
      ok: false,
      problem: {
        kind: "newer-format",
        format: (header as { format: number }).format,
      },
    };
  }
  if (!isValidHeader(header)) return damaged("header has the wrong shape");
  if (header.format < OLDEST_APPLIED_SYNC_PACKAGE_FORMAT) {
    return {
      ok: false,
      problem: {
        kind: "older-format",
        format: header.format,
        computerId: header.computerId,
        computerName: header.computerName,
      },
    };
  }

  const sections = new Map<string, string[]>();
  if (options.headerOnly) return { ok: true, header, sections };
  for (const [name, content] of Object.entries(entries)) {
    if (name === HEADER_ENTRY) continue;
    const match = SECTION_ENTRY.exec(name);
    if (!match) return damaged(`unexpected entry ${name}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(content));
    } catch {
      return damaged(`${name} is not JSON`);
    }
    const body = parsed as { section?: unknown; records?: unknown };
    if (body?.section !== match[1] || !Array.isArray(body.records)) {
      return damaged(`${name} has the wrong shape`);
    }
    const ids = new Set<string>();
    const texts: string[] = [];
    for (const record of body.records) {
      if (!isValidSyncRecord(record)) {
        return damaged(`${name} holds a malformed record`);
      }
      if (ids.has(record.id)) {
        return damaged(`${name} holds record ${record.id} twice`);
      }
      ids.add(record.id);
      texts.push(JSON.stringify(record));
    }
    sections.set(match[1], texts);
  }
  return { ok: true, header, sections };
}

/**
 * Records longer than this (characters of JSON) reach the main thread in
 * pieces of about this size: one JSON.parse of a chat of thousands of
 * messages held it for about 45 ms, and a quarter of a million characters
 * parse in about a millisecond.
 */
const RECORD_IN_PIECES_FROM = 256 * 1024;
const PIECE_CHARS = 256 * 1024;

/**
 * A large record as pieces: the record with its long lists under `data`
 * left empty (`head`), and each such list as JSON texts of entries, about
 * PIECE_CHARS each (an entry longer than that is a piece of its own), in
 * order.
 */
export type RecordPieces = { head: string; lists: Array<[string, string[]]> };

/** A record's text, or its pieces when it is large (joinRecordPieces). */
export function recordInPieces(text: string): string | RecordPieces {
  if (text.length < RECORD_IN_PIECES_FROM) return text;
  const record = JSON.parse(text) as { data?: unknown };
  const data = record.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return text;
  const lists: Array<[string, string[]]> = [];
  for (const [key, value] of Object.entries(data)) {
    if (!Array.isArray(value) || value.length < 2) continue;
    const pieces: string[] = [];
    let entries: string[] = [];
    let chars = 0;
    for (const entry of value) {
      const text = JSON.stringify(entry) ?? "null";
      if (entries.length && chars + text.length > PIECE_CHARS) {
        pieces.push(`[${entries.join(",")}]`);
        entries = [];
        chars = 0;
      }
      entries.push(text);
      chars += text.length + 1;
    }
    pieces.push(`[${entries.join(",")}]`);
    if (pieces.length < 2) continue;
    lists.push([key, pieces]);
    (data as Record<string, unknown>)[key] = [];
  }
  return lists.length ? { head: JSON.stringify(record), lists } : text;
}

/**
 * The record recordInPieces cut up, whole again; `turn` runs between
 * pieces, so the caller can give its thread's other work a turn.
 */
export async function joinRecordPieces(
  entry: string | RecordPieces,
  turn: () => Promise<void>,
): Promise<unknown> {
  if (typeof entry === "string") return JSON.parse(entry);
  const record = JSON.parse(entry.head) as { data: Record<string, unknown> };
  for (const [key, pieces] of entry.lists) {
    const list: unknown[] = [];
    for (const piece of pieces) {
      await turn();
      for (const item of JSON.parse(piece) as unknown[]) list.push(item);
    }
    record.data[key] = list;
  }
  return record;
}
