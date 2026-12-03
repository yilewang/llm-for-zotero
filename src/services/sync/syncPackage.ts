/**
 * The sync file: one zip per computer, holding that computer's complete view
 * of every synced section.
 *
 *   header.json              who wrote it, which revision, which account
 *   sections/<section>.json  { section, records: SyncRecord[] }
 *
 * A file is read in full and checked before anything in it is used: a file
 * that fails any check is ignored as a whole, never applied in part.
 */
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { isValidSyncRecord, type SyncRecord } from "./syncRecords";

export const SYNC_PACKAGE_KIND = "llm-for-zotero/sync";
/** Raise when the file changes in a way an older plugin must not apply. */
export const SYNC_PACKAGE_FORMAT = 1;

const HEADER_ENTRY = "header.json";
const SECTION_ENTRY = /^sections\/([a-z][a-z0-9-]*)\.json$/;

/**
 * Bound on what one file may unpack to, so a damaged or hostile file cannot
 * exhaust memory. Far above any real history; a file over it is reported,
 * not cut.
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

export type SyncPackage = {
  header: SyncPackageHeader;
  sections: Map<string, SyncRecord[]>;
};

export function buildSyncPackage(pkg: SyncPackage): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    [HEADER_ENTRY]: strToU8(JSON.stringify(pkg.header)),
  };
  for (const [section, records] of pkg.sections) {
    entries[`sections/${section}.json`] = strToU8(
      JSON.stringify({ section, records }),
    );
  }
  return zipSync(entries, { level: 6 });
}

export type SyncPackageProblem =
  | { kind: "damaged"; detail: string }
  | { kind: "newer-format"; format: number };

export type ParsedSyncPackage =
  | { ok: true; package: SyncPackage }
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

/** Reads and checks a whole sync file. */
export function parseSyncPackage(bytes: Uint8Array): ParsedSyncPackage {
  let unpackedTotal = 0;
  let tooLarge = false;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        unpackedTotal += file.originalSize;
        if (unpackedTotal > MAX_UNPACKED_BYTES) tooLarge = true;
        return !tooLarge;
      },
    });
  } catch (err) {
    return damaged(`not a readable zip (${String(err)})`);
  }
  if (tooLarge) return damaged("unpacks to more than 1 GB");

  const headerBytes = files[HEADER_ENTRY];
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

  const sections = new Map<string, SyncRecord[]>();
  for (const [name, content] of Object.entries(files)) {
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
    for (const record of body.records) {
      if (!isValidSyncRecord(record)) {
        return damaged(`${name} holds a malformed record`);
      }
      if (ids.has(record.id)) {
        return damaged(`${name} holds record ${record.id} twice`);
      }
      ids.add(record.id);
    }
    sections.set(match[1], body.records as SyncRecord[]);
  }
  return { ok: true, package: { header, sections } };
}
