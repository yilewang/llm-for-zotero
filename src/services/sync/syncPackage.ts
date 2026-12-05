/**
 * The sync file: one zip per computer part, holding that computer's complete
 * view of every synced section.
 *
 *   header.json              who wrote it, which revision, which account
 *   sections/<section>.json  { section, records: SyncRecord[] }
 *   files/<sha256>           the bytes of one file a record names (stored,
 *                            not compressed: pictures are compressed already)
 *
 * A file is read in full and checked before anything in it is used: a file
 * that fails a check of its structure is ignored as a whole, never applied
 * in part. A file entry whose bytes do not match its name is left out, so
 * the record naming it is not applied.
 *
 * Pure functions only: they run in the sync worker (syncWorker.ts), off
 * Zotero's main thread, and in tests.
 */
import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from "fflate";
import { isValidSyncRecord } from "./syncRecords";

export const SYNC_PACKAGE_KIND = "llm-for-zotero/sync";
/** Raise when the file changes in a way an older plugin must not apply. */
export const SYNC_PACKAGE_FORMAT = 1;

const HEADER_ENTRY = "header.json";
const SECTION_ENTRY = /^sections\/([a-z][a-z0-9-]*)\.json$/;
const FILE_ENTRY = /^files\/([a-f0-9]{64})$/;

/**
 * Bound on what the compressed entries may unpack to, so a damaged or
 * hostile file cannot exhaust memory. Far above any real history; a file
 * over it is reported, not cut. File entries are stored uncompressed, so
 * they unpack to exactly their size in the zip and need no bound.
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
  files: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  const entries: Zippable = {
    [HEADER_ENTRY]: strToU8(JSON.stringify(header)),
  };
  for (const section of sections) {
    entries[`sections/${section.id}.json`] = strToU8(sectionEntryText(section));
  }
  for (const [id, bytes] of files) {
    entries[`files/${id}`] = [bytes, { level: 0 }];
  }
  return zipSync(entries, { level: 6 });
}

export type SyncPackageProblem =
  | { kind: "damaged"; detail: string }
  | { kind: "newer-format"; format: number };

export type ParsedSyncPackage =
  | {
      ok: true;
      header: SyncPackageHeader;
      /** Per section, each record as JSON text (its shape checked). */
      sections: Map<string, string[]>;
      /** The files whose bytes match their name, by name. */
      files: Map<string, Uint8Array>;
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
  let badFileEntry = "";
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (options.headerOnly) return file.name === HEADER_ENTRY;
        if (FILE_ENTRY.test(file.name)) {
          if (file.compression !== 0 || file.originalSize !== file.size) {
            badFileEntry = file.name;
          }
          return !badFileEntry;
        }
        unpackedTotal += file.originalSize;
        if (unpackedTotal > MAX_UNPACKED_BYTES) tooLarge = true;
        return !tooLarge;
      },
    });
  } catch (err) {
    return damaged(`not a readable zip (${String(err)})`);
  }
  if (tooLarge) return damaged("unpacks to more than 1 GB");
  if (badFileEntry) return damaged(`${badFileEntry} is compressed`);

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

  const sections = new Map<string, string[]>();
  const files = new Map<string, Uint8Array>();
  if (options.headerOnly) return { ok: true, header, sections, files };
  for (const [name, content] of Object.entries(entries)) {
    if (name === HEADER_ENTRY) continue;
    const file = FILE_ENTRY.exec(name);
    if (file) {
      if ((await sha256Hex(content)) === file[1]) files.set(file[1], content);
      continue;
    }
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
  return { ok: true, header, sections, files };
}
