import { appLogger } from "../../core/logging";
import { unzipSync, zipSync } from "fflate";
import { config, version as addonVersion } from "../../../package.json";
import { joinLocalPath, getLocalParentPath } from "../../utils/localPath";
import {
  getIOUtils,
  getOSFile,
  pathExists,
  writeFileBytes,
} from "../../utils/geckoFs";
import { isMineruSyncEnabled } from "../../utils/mineruConfig";
import {
  buildAndWriteManifest,
  ensureManifest,
  finalizeExistingMineruCache,
  finalizeMineruCacheFiles,
  getMineruCacheDir,
  getMineruItemDir,
  hasCachedMineruMd,
  hasPendingCacheWrite,
  invalidateMineruMd,
  isDurableMineruCacheArtifactPath,
  MINERU_SOURCE_PROVENANCE_FILE,
  readMineruSourceProvenance,
  writeMineruSourceProvenanceForAttachment,
  withMineruCacheWrite,
  type MineruCacheFile,
  getAttachmentFilename,
  getParentItem,
  getItemKey,
} from "./mineruCache";
import { paperTextStore } from "../paperContent/paperTextStore";
import { escapeRegExp, positiveIntOrNull } from "../../core/values";

export const MINERU_SYNC_PACKAGE_KIND = "llm-for-zotero/mineru-cache";
export const MINERU_SYNC_PACKAGE_VERSION = 1;
export const MINERU_SYNC_ATTACHMENT_TITLE_PREFIX =
  "[LLM for Zotero] MinerU cache";
export const MINERU_SYNC_METADATA_FILE = "_llm_sync.json";
export const MINERU_LOCAL_SYNC_STATE_FILE = "_llm_sync_state.json";
export const MINERU_CACHE_VERSION = "mineru-cache-v1";

export type MineruSyncMetadata = {
  kind: typeof MINERU_SYNC_PACKAGE_KIND;
  version: typeof MINERU_SYNC_PACKAGE_VERSION;
  createdAt: string;
  generatedAt?: string;
  updatedAt?: string;
  addonName: string;
  addonVersion: string;
  mineruCacheVersion?: string;
  cacheContentHash?: string;
  attachmentId?: number;
  attachmentKey?: string;
  sourceAttachmentKey: string;
  sourceAttachmentFilename?: string;
  /**
   * MD5 of the PDF file the cache was made from, as Zotero computes it.
   * Proves a package belongs to a PDF whose key has changed (a copy to
   * another library, or an export and import) once Zotero's copy link is
   * gone. Packages made before this field existed have none.
   */
  sourcePdfMd5?: string;
  parentItemKey?: string;
  parsedAt?: string;
};

export type MineruAvailabilityStatus = "missing" | "local" | "synced" | "both";

export type MineruAvailability = {
  status: MineruAvailabilityStatus;
  localCached: boolean;
  syncedPackage: boolean;
  attachmentId: number;
};

export type MineruAvailabilityOptions = {
  /**
   * When false, a correctly named package attachment is enough to mark sync
   * availability. UI scans use this cheap path; restore/repair still validate
   * package bytes before writing local cache files.
   */
  validateSyncedPackage?: boolean;
};

export type MineruSyncPublishResult = {
  status:
    | "published"
    | "up_to_date"
    | "disabled"
    | "not_found"
    | "not_pdf"
    | "missing_key"
    | "no_cache"
    | "unsupported_io"
    | "error";
  attachmentId: number;
  packageAttachmentId?: number;
  reason?: string;
};

export type MineruSyncRestoreResult = {
  status:
    | "restored"
    | "disabled"
    | "already_cached"
    | "busy"
    | "not_pdf"
    | "missing_key"
    | "not_found"
    | "no_package"
    | "invalid_package"
    | "error";
  attachmentId: number;
  packageAttachmentId?: number;
  localContentHash?: string;
  packageContentHash?: string;
  diverged?: boolean;
  reason?: string;
};

export type MineruSyncRestoreOptions = {
  ignoreSyncPreference?: boolean;
};

export type MineruSyncMigrationResult = {
  scanned: number;
  published: number;
  restored: number;
  upToDate: number;
  diverged: number;
  skipped: number;
  failed: number;
};

export type MineruSyncMigrationOptions = {
  batchSize?: number;
  yieldMs?: number;
  onProgress?: (result: MineruSyncMigrationResult) => void;
};

export type MineruSyncCleanupResult = {
  deleted: number;
  failed: number;
};

export type MineruCacheRepairResult = {
  checked: number;
  restored: number;
  /** Older sync packages given their PDF's fingerprint. */
  fingerprinted: number;
  removedOrphanCaches: number;
  removedOrphanSyncPackages: number;
  failed: number;
};

export type MineruCacheRepairOptions = {
  batchSize?: number;
  yieldMs?: number;
  onProgress?: (result: MineruCacheRepairResult) => void;
};

export type MineruAttachmentCleanupResult = {
  attachmentId: number;
  localCacheDeleted: boolean;
  removedSyncPackages: number;
  failed: number;
  skippedReason?:
    | "invalid_attachment_id"
    | "not_attachment"
    | "not_pdf"
    | "live_attachment_not_removed"
    | "sync_package_attachment"
    | "no_artifacts";
};

type AttachmentImportApi = {
  importFromFile?: (options: {
    file: nsIFile | string;
    libraryID?: number;
    parentItemID?: number;
    title?: string;
    fileBaseName?: string;
    contentType?: string;
  }) => Promise<Zotero.Item>;
};

type MineruLocalSyncState = {
  kind: typeof MINERU_SYNC_PACKAGE_KIND;
  restoredAt: string;
  sourceAttachmentKey: string;
  packageAttachmentId?: number;
  cacheContentHash: string;
};

type ExtractedMineruSyncPackage = {
  metadata: MineruSyncMetadata;
  mdContent: string;
  files: MineruCacheFile[];
  contentHash: string;
};

type MineruPackageCandidate = {
  item: Zotero.Item;
  metadata?: MineruSyncMetadata;
  bytes?: Uint8Array;
  extracted?: ExtractedMineruSyncPackage;
  contentHash?: string;
  timestampMs: number;
  titleMatched: boolean;
};

async function ensureDir(path: string): Promise<void> {
  const io = getIOUtils();
  if (io?.makeDirectory) {
    await io.makeDirectory(path, {
      createAncestors: true,
      ignoreExisting: true,
    });
    return;
  }
  const osFile = getOSFile();
  if (osFile?.makeDir) {
    await osFile.makeDir(path, {
      from: getLocalParentPath(path),
      ignoreExisting: true,
    });
  }
}

function coerceToUint8Array(
  data: Uint8Array | ArrayBuffer | null | undefined,
): Uint8Array | null {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  const buf = data as unknown as { byteLength?: unknown };
  if (typeof buf.byteLength === "number") {
    try {
      return new Uint8Array(data as unknown as ArrayBuffer);
    } catch {
      return null;
    }
  }
  return null;
}

async function readFileBytes(path: string): Promise<Uint8Array | null> {
  const io = getIOUtils();
  if (io?.read) {
    try {
      return coerceToUint8Array(await io.read(path));
    } catch {
      /* fall through */
    }
  }
  const osFile = getOSFile();
  if (osFile?.read) {
    try {
      return coerceToUint8Array(await osFile.read(path));
    } catch {
      return null;
    }
  }
  return null;
}

function updateFnv1a(hash: number, byte: number): number {
  hash ^= byte & 0xff;
  return Math.imul(hash, 0x01000193) >>> 0;
}

function hashBytes(hash: number, bytes: Uint8Array): number {
  let next = hash >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    next = updateFnv1a(next, bytes[i]);
  }
  return next;
}

function isMineruManifestEntryPath(relativePath: string): boolean {
  const normalized = normalizePackagePath(relativePath);
  if (!normalized) return false;
  const parts = normalized.split("/");
  return parts[parts.length - 1] === "manifest.json";
}

/**
 * Content hash of a MinerU cache. `manifest.json` is excluded: it is derived
 * from `full.md` plus the content list and is rebuilt whenever the plugin's
 * manifest format changes, so hashing it would report every synced cache as
 * divergent after an upgrade — deleting the local cache, restoring the stale
 * package and republishing a new attachment for every paper.
 *
 * `includeDerivedManifest` reproduces the older formula, so packages published
 * by a previous version still validate.
 */
function computeCacheEntriesContentHash(
  entries: Record<string, Uint8Array>,
  options: {
    includeSourceProvenance?: boolean;
    includeDerivedManifest?: boolean;
  } = {},
): string {
  const encoder = new TextEncoder();
  let hash = 0x811c9dc5;
  for (const path of Object.keys(entries).sort()) {
    const normalizedPath = normalizePackagePath(path);
    if (!normalizedPath) continue;
    if (
      normalizedPath === MINERU_SYNC_METADATA_FILE ||
      normalizedPath === MINERU_LOCAL_SYNC_STATE_FILE ||
      (!options.includeDerivedManifest &&
        isMineruManifestEntryPath(normalizedPath)) ||
      (!options.includeSourceProvenance &&
        isMineruSourceProvenanceEntryPath(normalizedPath))
    ) {
      continue;
    }
    hash = hashBytes(hash, encoder.encode(normalizedPath));
    hash = updateFnv1a(hash, 0);
    hash = hashBytes(hash, entries[path]);
    hash = updateFnv1a(hash, 0xff);
  }
  return `fnv1a32-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

async function removePath(path: string): Promise<void> {
  const io = getIOUtils();
  if (io?.remove) {
    try {
      await io.remove(path, { recursive: true, ignoreAbsent: true });
      return;
    } catch {
      /* fall through */
    }
  }
  const osFile = getOSFile();
  if (osFile?.remove) {
    try {
      await osFile.remove(path, { ignoreAbsent: true });
    } catch {
      /* ignore */
    }
  }
}

function normalizePackagePath(value: string): string | null {
  const raw = (value || "").trim();
  if (!raw) return null;
  if (/^(?:[A-Za-z]:|[\\/]{2}|[\\/])/.test(raw)) return null;
  const parts = raw.replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length) return null;
  if (parts.some((part) => part === "." || part === "..")) return null;
  return parts.join("/");
}

function isMineruContentListPackageBasename(value: string): boolean {
  return value === "content_list.json" || value.endsWith("_content_list.json");
}

function isLegacyMineruContentListPackageEntry(relativePath: string): boolean {
  const parts = relativePath.split("/").filter(Boolean);
  if (!parts.length) return false;
  if (parts[0]?.toLowerCase() === "__macosx") return false;
  if (parts.includes(".DS_Store")) return false;
  if (parts.length === 1) {
    return isMineruContentListPackageBasename(parts[0]);
  }
  return (
    parts.length === 2 &&
    parts[0]?.toLowerCase() === "auto" &&
    isMineruContentListPackageBasename(parts[1])
  );
}

export function shouldIncludeMineruCachePackageEntry(
  relativePath: string,
): boolean {
  const normalized = normalizePackagePath(relativePath);
  if (!normalized) return false;
  if (normalized === MINERU_LOCAL_SYNC_STATE_FILE) return false;
  return (
    isDurableMineruCacheArtifactPath(normalized) ||
    isLegacyMineruContentListPackageEntry(normalized)
  );
}

function isMineruSourceProvenanceEntryPath(relativePath: string): boolean {
  const normalized = normalizePackagePath(relativePath);
  if (!normalized) return false;
  const parts = normalized.split("/");
  return parts[parts.length - 1] === MINERU_SOURCE_PROVENANCE_FILE;
}

function normalizeAbsolutePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/g, "");
}

function toRelativePath(rootPath: string, filePath: string): string | null {
  const root = normalizeAbsolutePath(rootPath);
  const file = normalizeAbsolutePath(filePath);
  if (file === root) return null;
  const prefix = `${root}/`;
  if (!file.startsWith(prefix)) return null;
  return file.slice(prefix.length);
}

async function listCacheFiles(
  rootPath: string,
): Promise<Array<{ absolutePath: string; relativePath: string }>> {
  const io = getIOUtils();
  if (!io?.getChildren) return [];

  const out: Array<{ absolutePath: string; relativePath: string }> = [];
  const visit = async (dirPath: string): Promise<void> => {
    let children: string[];
    try {
      children = await io.getChildren!(dirPath);
    } catch {
      return;
    }

    for (const childPath of children) {
      const bytes = await readFileBytes(childPath);
      if (bytes) {
        const relativePath = toRelativePath(rootPath, childPath);
        if (relativePath) {
          out.push({ absolutePath: childPath, relativePath });
        }
        continue;
      }
      await visit(childPath);
    }
  };

  await visit(rootPath);
  return out;
}

function getAttachmentTitle(item: Zotero.Item): string {
  try {
    const title = item.getField?.("title");
    if (typeof title === "string" && title.trim()) return title.trim();
  } catch {
    /* ignore */
  }
  return getAttachmentFilename(item) || `Attachment ${item.id}`;
}

export function isPdfAttachment(item: Zotero.Item | null | undefined): boolean {
  return Boolean(
    item?.isAttachment?.() && item.attachmentContentType === "application/pdf",
  );
}

function isDeletedItem(item: Zotero.Item | null | undefined): boolean {
  return Boolean(
    (item as unknown as { deleted?: unknown } | null | undefined)?.deleted,
  );
}

function getKnownLibraryIds(): number[] {
  const ids = new Set<number>();
  const librariesApi = (
    Zotero as unknown as {
      Libraries?: {
        getAll?: () => Array<{ libraryID?: unknown }>;
        userLibraryID?: unknown;
      };
    }
  ).Libraries;

  try {
    for (const library of librariesApi?.getAll?.() || []) {
      const id = Number(library.libraryID);
      if (Number.isFinite(id) && id > 0) ids.add(Math.floor(id));
    }
  } catch {
    /* fall through to user library */
  }

  const userLibraryID = Number(librariesApi?.userLibraryID);
  if (Number.isFinite(userLibraryID) && userLibraryID > 0) {
    ids.add(Math.floor(userLibraryID));
  }
  return [...ids];
}

function findItemByLibraryAndKey(key: string): Zotero.Item | null {
  const normalizedKey = key.trim();
  if (!normalizedKey) return null;
  for (const libraryID of getKnownLibraryIds()) {
    try {
      const item = Zotero.Items.getByLibraryAndKey(libraryID, normalizedKey);
      if (item) return item;
    } catch {
      /* ignore lookup failures */
    }
  }
  return null;
}

function buildPackageTitle(sourceAttachmentKey: string): string {
  return `${MINERU_SYNC_ATTACHMENT_TITLE_PREFIX} ${sourceAttachmentKey}.zip`;
}

const MINERU_SYNC_PACKAGE_TITLE_PATTERN = new RegExp(
  `^${escapeRegExp(MINERU_SYNC_ATTACHMENT_TITLE_PREFIX)} (\\S+)\\.zip$`,
);

/**
 * The source attachment key that a package title built by
 * `buildPackageTitle` names, or null for any other title. Package title and
 * metadata are written from the same key, so a title naming another key
 * rules the package out without reading its bytes.
 */
export function parseMineruSyncPackageTitleKey(title: string): string | null {
  const match = MINERU_SYNC_PACKAGE_TITLE_PATTERN.exec(title.trim());
  return match ? match[1] : null;
}

function getPackageTitleSourceKey(item: Zotero.Item): string | null {
  return parseMineruSyncPackageTitleKey(getAttachmentTitle(item));
}

function getPackageAttachmentSearchText(item: Zotero.Item): string {
  return `${getAttachmentTitle(item)} ${getAttachmentFilename(item)}`.trim();
}

export function isMineruSyncPackageTitle(value: string): boolean {
  return value.trim().startsWith(MINERU_SYNC_ATTACHMENT_TITLE_PREFIX);
}

export function isMineruSyncPackageAttachment(item: Zotero.Item): boolean {
  if (!item?.isAttachment?.()) return false;
  return isMineruSyncPackageTitle(getPackageAttachmentSearchText(item));
}

async function createMetadata(
  sourceAttachment: Zotero.Item,
  cacheContentHash: string,
): Promise<MineruSyncMetadata> {
  const parentItem = getParentItem(sourceAttachment);
  const now = new Date().toISOString();
  const localProvenance = await readMineruSourceProvenance(sourceAttachment.id);
  return {
    kind: MINERU_SYNC_PACKAGE_KIND,
    version: MINERU_SYNC_PACKAGE_VERSION,
    createdAt: now,
    generatedAt: now,
    updatedAt: now,
    addonName: config.addonName,
    addonVersion,
    mineruCacheVersion: MINERU_CACHE_VERSION,
    cacheContentHash,
    attachmentId: sourceAttachment.id,
    attachmentKey: getItemKey(sourceAttachment),
    sourceAttachmentKey: getItemKey(sourceAttachment),
    sourceAttachmentFilename: getAttachmentFilename(sourceAttachment),
    sourcePdfMd5: (await getPdfMd5(sourceAttachment)) || undefined,
    parentItemKey: getItemKey(parentItem),
    parsedAt: localProvenance?.parsedAt,
  };
}

function parseMineruSyncMetadata(data: Uint8Array): MineruSyncMetadata | null {
  try {
    const parsed = JSON.parse(
      new TextDecoder("utf-8").decode(data),
    ) as Partial<MineruSyncMetadata>;
    if (
      parsed.kind !== MINERU_SYNC_PACKAGE_KIND ||
      parsed.version !== MINERU_SYNC_PACKAGE_VERSION ||
      typeof parsed.sourceAttachmentKey !== "string" ||
      !parsed.sourceAttachmentKey.trim()
    ) {
      return null;
    }
    return parsed as MineruSyncMetadata;
  } catch {
    return null;
  }
}

export function readMineruSyncMetadataFromPackageBytes(
  zipBytes: Uint8Array,
): MineruSyncMetadata | null {
  try {
    // Inflate only the metadata entry, not the cache files.
    const entries = unzipSync(zipBytes, {
      filter: (file) => file.name === MINERU_SYNC_METADATA_FILE,
    });
    const metadataBytes = entries[MINERU_SYNC_METADATA_FILE];
    return metadataBytes ? parseMineruSyncMetadata(metadataBytes) : null;
  } catch {
    return null;
  }
}

async function collectMineruCachePackageEntries(
  sourceAttachment: Zotero.Item,
): Promise<Record<string, Uint8Array> | null> {
  const sourceKey = getItemKey(sourceAttachment);
  if (!sourceKey || (await hasPendingCacheWrite(sourceAttachment.id)))
    return null;

  const itemDir = getMineruItemDir(sourceAttachment.id);
  if (!(await pathExists(itemDir))) return null;

  try {
    await ensureManifest(sourceAttachment.id);
  } catch {
    try {
      await buildAndWriteManifest(sourceAttachment.id);
    } catch {
      /* manifest remains best-effort */
    }
  }

  const entries: Record<string, Uint8Array> = {};

  for (const file of await listCacheFiles(itemDir)) {
    const normalized = normalizePackagePath(file.relativePath);
    if (!normalized || !shouldIncludeMineruCachePackageEntry(normalized)) {
      continue;
    }
    const bytes = await readFileBytes(file.absolutePath);
    if (!bytes) continue;
    entries[normalized] = bytes;
  }

  if (!entries["full.md"]) return null;
  if (!entries["manifest.json"]) {
    try {
      await buildAndWriteManifest(sourceAttachment.id);
      const manifestBytes = await readFileBytes(
        joinLocalPath(itemDir, "manifest.json"),
      );
      if (manifestBytes) entries["manifest.json"] = manifestBytes;
    } catch {
      /* non-critical */
    }
  }

  if (await hasPendingCacheWrite(sourceAttachment.id)) return null;
  return entries["full.md"] ? entries : null;
}

type MineruSyncPackageContent = {
  entries: Record<string, Uint8Array>;
  contentHash: string;
};

async function collectMineruSyncPackageContent(
  sourceAttachment: Zotero.Item,
): Promise<MineruSyncPackageContent | null> {
  const entries = await collectMineruCachePackageEntries(sourceAttachment);
  if (!entries) return null;
  return { entries, contentHash: computeCacheEntriesContentHash(entries) };
}

/**
 * Zips the cache with its metadata. Kept apart from collecting the content
 * so a package that is already up to date is never zipped, and its PDF
 * never hashed for the metadata.
 */
async function packMineruSyncPackage(
  sourceAttachment: Zotero.Item,
  content: MineruSyncPackageContent,
): Promise<Uint8Array> {
  const metadata = await createMetadata(sourceAttachment, content.contentHash);
  return zipSync(
    {
      ...content.entries,
      [MINERU_SYNC_METADATA_FILE]: new TextEncoder().encode(
        JSON.stringify(metadata, null, 2),
      ),
    },
    { level: 6 },
  );
}

export async function buildMineruSyncPackageBytes(
  sourceAttachment: Zotero.Item,
): Promise<Uint8Array | null> {
  const content = await collectMineruSyncPackageContent(sourceAttachment);
  return content ? packMineruSyncPackage(sourceAttachment, content) : null;
}

function getTempRootDir(): string {
  const tempPath =
    (
      Zotero as unknown as {
        getTempDirectory?: () => { path?: string } | null;
      }
    ).getTempDirectory?.()?.path || "";
  return joinLocalPath(
    tempPath || getMineruCacheDir(),
    "llm-for-zotero-mineru-sync",
  );
}

async function writeTempPackageFile(
  sourceAttachmentKey: string,
  bytes: Uint8Array,
): Promise<string> {
  const dir = getTempRootDir();
  await ensureDir(dir);
  const safeKey = sourceAttachmentKey.replace(/[^A-Za-z0-9_-]/g, "_");
  const filePath = joinLocalPath(
    dir,
    `${MINERU_SYNC_ATTACHMENT_TITLE_PREFIX.replace(/[^A-Za-z0-9_-]+/g, "-")}-${safeKey}-${Date.now()}.zip`,
  );
  await writeFileBytes(filePath, bytes);
  return filePath;
}

function pathToNsIFile(filePath: string): nsIFile | string {
  const zoteroFile = (
    Zotero as unknown as {
      File?: { pathToFile?: (pathOrFile: string) => nsIFile };
    }
  ).File;
  if (zoteroFile?.pathToFile) {
    try {
      return zoteroFile.pathToFile(filePath);
    } catch {
      /* fall through */
    }
  }

  const components = (
    globalThis as unknown as {
      Components?: {
        classes?: Record<
          string,
          { createInstance: (iface: unknown) => nsIFile }
        >;
        interfaces?: { nsIFile?: unknown };
      };
    }
  ).Components;
  const localFileClass = components?.classes?.["@mozilla.org/file/local;1"];
  const nsIFileIface = components?.interfaces?.nsIFile;
  if (localFileClass && nsIFileIface) {
    try {
      const file = localFileClass.createInstance(nsIFileIface);
      file.initWithPath(filePath);
      return file;
    } catch {
      /* fall through */
    }
  }

  return filePath;
}

async function deletePackageAttachment(item: Zotero.Item): Promise<void> {
  clearPackageTitleIndexes();
  const eraseTx = (item as unknown as { eraseTx?: () => Promise<void> })
    .eraseTx;
  if (typeof eraseTx === "function") {
    await eraseTx.call(item);
    return;
  }
  (item as unknown as { deleted?: boolean }).deleted = true;
  await item.saveTx();
}

async function readAttachmentFileBytes(
  item: Zotero.Item,
): Promise<Uint8Array | null> {
  const path = await (
    item as unknown as { getFilePathAsync?: () => Promise<string | false> }
  ).getFilePathAsync?.();
  if (!path) return null;
  return readFileBytes(path);
}

async function computeLocalMineruCacheContentHash(
  attachmentId: number,
): Promise<string | null> {
  const itemDir = getMineruItemDir(attachmentId);
  if (!(await pathExists(itemDir))) return null;
  const entries: Record<string, Uint8Array> = {};
  for (const file of await listCacheFiles(itemDir)) {
    const normalized = normalizePackagePath(file.relativePath);
    if (!normalized || !shouldIncludeMineruCachePackageEntry(normalized)) {
      continue;
    }
    const bytes = await readFileBytes(file.absolutePath);
    if (bytes) entries[normalized] = bytes;
  }
  return entries["full.md"] ? computeCacheEntriesContentHash(entries) : null;
}

function mayBeMineruSyncPackageAttachment(item: Zotero.Item): boolean {
  const filename = getAttachmentFilename(item).toLowerCase();
  const contentType = String(
    (item as unknown as { attachmentContentType?: unknown })
      .attachmentContentType || "",
  ).toLowerCase();
  return (
    filename.endsWith(".zip") ||
    contentType.includes("zip") ||
    isMineruSyncPackageAttachment(item)
  );
}

async function packageAttachmentHasMetadata(
  item: Zotero.Item,
): Promise<boolean> {
  if (!mayBeMineruSyncPackageAttachment(item)) return false;
  const bytes = await readAttachmentFileBytes(item);
  return Boolean(bytes && readMineruSyncMetadataFromPackageBytes(bytes));
}

function getPackageTimestampMs(metadata?: MineruSyncMetadata): number {
  if (!metadata) return 0;
  for (const value of [
    metadata.updatedAt,
    metadata.generatedAt,
    metadata.createdAt,
  ]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return 0;
}

async function packageProvenanceMatchesSource(
  metadata: MineruSyncMetadata | undefined,
  sourceAttachment: Zotero.Item,
): Promise<boolean> {
  if (!metadata) return true;
  const metadataKey = String(
    metadata.sourceAttachmentKey || metadata.attachmentKey || "",
  ).trim();
  const sourceKey = getItemKey(sourceAttachment);
  if (metadataKey && sourceKey && metadataKey !== sourceKey) {
    appLogger.warn(
      "LLM: MinerU sync package source key mismatch",
      metadataKey,
      sourceAttachment.id,
    );
    return false;
  }
  return true;
}

/**
 * Decides whether a package belongs to one PDF.
 */
type PackageSourceMatcher = {
  /** The PDF's own key, the one a package published for it names. */
  sourceKey: string;
  /** Whether `packageItem` sits beside the PDF, under the same parent. */
  isBeside(packageItem: Zotero.Item): boolean;
  /**
   * Whether `packageItem`, naming `key`, belongs to the PDF. Pass the
   * package's metadata to let its PDF fingerprint decide when the key and
   * Zotero's copy link do not.
   */
  accepts(
    key: string,
    packageItem: Zotero.Item,
    metadata?: MineruSyncMetadata | null,
  ): Promise<boolean>;
};

/** MD5 of the PDF's file as Zotero computes it, or null without a file. */
async function getPdfMd5(pdf: Zotero.Item): Promise<string | null> {
  try {
    const hash = await (
      pdf as unknown as { attachmentHash?: Promise<string | false | undefined> }
    ).attachmentHash;
    return typeof hash === "string" && hash ? hash : null;
  } catch {
    return null;
  }
}

/**
 * Whether the PDF with `key` in another library is the one Zotero copied
 * `sourceAttachment` from or to. Copying an item to another library gives
 * the PDF and its package new keys but keeps the package's title and
 * metadata, and Zotero links each copy to its original.
 */
async function isLinkedCopyOfSource(
  key: string,
  sourceAttachment: Zotero.Item,
): Promise<boolean> {
  const sourceLibraryID = getLibraryIdOf(sourceAttachment);
  if (sourceLibraryID === null) return false;
  for (const libraryID of getKnownLibraryIds()) {
    if (libraryID === sourceLibraryID) continue;
    try {
      const original = Zotero.Items.getByLibraryAndKey(libraryID, key);
      if (!original) continue;
      const linked = await original.getLinkedItem(sourceLibraryID, true);
      if (linked && linked.id === sourceAttachment.id) return true;
    } catch {
      /* ignore lookup failures */
    }
  }
  return false;
}

/**
 * A package belongs to a PDF when it names the PDF's key. A package beside
 * the PDF that names another key also belongs to it when Zotero links the
 * PDF with that key as this one's copy, or when the package records this
 * PDF file's fingerprint: a copy whose original was deleted, or an export
 * and import, leaves no link. Only packages beside the PDF get these
 * checks, so a library-wide scan never runs them per package. Each check
 * runs at most once per matcher.
 */
function packageSourceMatcher(
  sourceKey: string,
  sourceAttachment?: Zotero.Item,
): PackageSourceMatcher {
  const copyChecks = new Map<string, Promise<boolean>>();
  let pdfMd5: Promise<string | null> | null = null;
  const isBeside = (packageItem: Zotero.Item) =>
    Boolean(
      sourceAttachment?.parentID &&
      packageItem.parentID === sourceAttachment.parentID,
    );
  return {
    sourceKey,
    isBeside,
    async accepts(key, packageItem, metadata) {
      if (key === sourceKey) return true;
      if (!sourceAttachment || !isBeside(packageItem)) return false;
      let copyCheck = copyChecks.get(key);
      if (!copyCheck) {
        copyCheck = isLinkedCopyOfSource(key, sourceAttachment);
        copyChecks.set(key, copyCheck);
      }
      if (await copyCheck) return true;
      if (!metadata?.sourcePdfMd5) return false;
      pdfMd5 ??= getPdfMd5(sourceAttachment);
      return metadata.sourcePdfMd5 === (await pdfMd5);
    },
  };
}

/**
 * A stored hash may come from any formula this plugin has shipped. Older
 * versions hashed the raw package entries instead of the finalized cache
 * entries (69e3af5b), included the source provenance file (6ab0e06e), and
 * included the derived manifest (7402f810). Any of them proves the package.
 * Each formula hashes every entry, so they are tried one at a time, and only
 * after the current formula has not matched.
 */
function matchesShippedContentHashFormula(
  storedHash: string,
  entrySets: Array<Record<string, Uint8Array>>,
): boolean {
  for (const entrySet of entrySets) {
    for (const includeSourceProvenance of [false, true]) {
      for (const includeDerivedManifest of [false, true]) {
        const hash = computeCacheEntriesContentHash(entrySet, {
          includeSourceProvenance,
          includeDerivedManifest,
        });
        if (hash === storedHash) return true;
      }
    }
  }
  return false;
}

function extractPackageFiles(
  zipBytes: Uint8Array,
): ExtractedMineruSyncPackage | null {
  try {
    const zipEntries = unzipSync(zipBytes);
    const metadataBytes = zipEntries[MINERU_SYNC_METADATA_FILE];
    const metadata = metadataBytes
      ? parseMineruSyncMetadata(metadataBytes)
      : null;
    const fullMdBytes = zipEntries["full.md"];
    if (!metadata || !fullMdBytes) return null;

    const hashEntries: Record<string, Uint8Array> = {};
    const rawHashEntries: Record<string, Uint8Array> = {};
    const files: MineruCacheFile[] = [];
    for (const [entryPath, data] of Object.entries(zipEntries)) {
      if (entryPath === MINERU_SYNC_METADATA_FILE) continue;
      const normalized = normalizePackagePath(entryPath);
      if (!normalized) continue;
      if (
        normalized.split("/")[0]?.toLowerCase() !== "__macosx" &&
        !normalized.split("/").includes(".DS_Store")
      ) {
        rawHashEntries[normalized] = data;
      }
      if (shouldIncludeMineruCachePackageEntry(normalized)) {
        if (normalized !== "full.md") {
          files.push({ relativePath: normalized, data });
        }
      }
    }

    const finalized = finalizeMineruCacheFiles(
      new TextDecoder("utf-8").decode(fullMdBytes),
      files,
    );
    hashEntries["full.md"] = new TextEncoder().encode(finalized.mdContent);
    for (const file of finalized.files) {
      if (shouldIncludeMineruCachePackageEntry(file.relativePath)) {
        hashEntries[file.relativePath] = file.data;
      }
    }
    hashEntries["manifest.json"] = new TextEncoder().encode(
      JSON.stringify(finalized.manifest),
    );

    const contentHash = computeCacheEntriesContentHash(hashEntries);
    if (
      typeof metadata.cacheContentHash === "string" &&
      metadata.cacheContentHash.trim() &&
      metadata.cacheContentHash !== contentHash &&
      !matchesShippedContentHashFormula(metadata.cacheContentHash, [
        hashEntries,
        rawHashEntries,
      ])
    ) {
      return null;
    }

    return {
      metadata,
      mdContent: finalized.sourceMdContent,
      files: finalized.files,
      contentHash,
    };
  } catch {
    return null;
  }
}

/**
 * Attachments in `libraryID` whose title matches, through one DB query.
 * Children of a trashed parent are kept, so a write can still move or delete
 * them; attachments that are themselves in the trash are dropped. Never
 * throws.
 */
async function searchAttachmentsByTitle(
  libraryID: number,
  operator: "is" | "beginsWith",
  title: string,
): Promise<Zotero.Item[]> {
  if (typeof Zotero.Search !== "function") return [];
  try {
    const search = new Zotero.Search({ libraryID });
    search.addCondition("itemType", "is", "attachment");
    search.addCondition("title", operator, title);
    // Zotero.Search leaves out the trash and its children by default.
    search.addCondition("includeDeleted", "true");
    const items = await Zotero.Items.getAsync(await search.search());
    return items.filter(
      (item) => item?.isAttachment?.() && !isDeletedItem(item),
    );
  } catch {
    return [];
  }
}

function getLibraryIdOf(item: Zotero.Item): number | null {
  const libraryID = Number(item.libraryID);
  return Number.isFinite(libraryID) && libraryID > 0
    ? Math.floor(libraryID)
    : null;
}

async function searchPackageAttachmentsByTitle(
  libraryID: number,
  sourceAttachmentKey: string,
): Promise<Zotero.Item[]> {
  return searchAttachmentsByTitle(
    libraryID,
    "is",
    buildPackageTitle(sourceAttachmentKey),
  );
}

// Availability is checked once per PDF across a library, so read-only lookups
// share one title query per library for a few seconds instead of one query
// per PDF. This module clears it whenever it adds, moves, or deletes a package.
const PACKAGE_TITLE_INDEX_TTL_MS = 5000;
const packageTitleIndexes = new Map<
  number,
  { builtAt: number; idsByKey: Promise<Map<string, number[]>> }
>();

function clearPackageTitleIndexes(): void {
  packageTitleIndexes.clear();
  fingerprintVerdicts.clear();
}

async function buildPackageTitleIndex(
  libraryID: number,
): Promise<Map<string, number[]>> {
  const idsByKey = new Map<string, number[]>();
  for (const item of await searchAttachmentsByTitle(
    libraryID,
    "beginsWith",
    MINERU_SYNC_ATTACHMENT_TITLE_PREFIX,
  )) {
    const key = getPackageTitleSourceKey(item);
    if (!key) continue;
    idsByKey.set(key, [...(idsByKey.get(key) || []), item.id]);
  }
  return idsByKey;
}

async function getIndexedPackageAttachments(
  libraryID: number,
  sourceAttachmentKey: string,
): Promise<Zotero.Item[]> {
  const now = Date.now();
  let index = packageTitleIndexes.get(libraryID);
  if (!index || now - index.builtAt > PACKAGE_TITLE_INDEX_TTL_MS) {
    index = { builtAt: now, idsByKey: buildPackageTitleIndex(libraryID) };
    packageTitleIndexes.set(libraryID, index);
  }
  const items: Zotero.Item[] = [];
  for (const id of (await index.idsByKey).get(sourceAttachmentKey) || []) {
    const item = Zotero.Items.get(id);
    if (item?.isAttachment?.() && !isDeletedItem(item)) items.push(item);
  }
  return items;
}

async function collectPackageAttachmentCandidates(
  sourceAttachment: Zotero.Item,
  options: { readOnly?: boolean } = {},
): Promise<Zotero.Item[]> {
  const sourceKey = getItemKey(sourceAttachment);
  if (!sourceKey) return [];

  const candidates: Zotero.Item[] = [];
  const parentItem = getParentItem(sourceAttachment);
  if (parentItem?.getAttachments) {
    for (const attachmentId of parentItem.getAttachments()) {
      const item = Zotero.Items.get(attachmentId);
      if (
        item?.isAttachment?.() &&
        !(item as unknown as { deleted?: boolean }).deleted
      ) {
        candidates.push(item);
      }
    }
    // Retrieve Metadata and drag and drop move the PDF but not its package,
    // so packages titled for the PDF are also found anywhere in the library.
    const libraryID = getLibraryIdOf(sourceAttachment);
    if (libraryID !== null) {
      const seenIds = new Set(candidates.map((item) => item.id));
      const titled = options.readOnly
        ? await getIndexedPackageAttachments(libraryID, sourceKey)
        : await searchPackageAttachmentsByTitle(libraryID, sourceKey);
      for (const item of titled) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        candidates.push(item);
      }
    }
  } else {
    const libraryID = Number(sourceAttachment.libraryID);
    if (Number.isFinite(libraryID) && libraryID > 0) {
      try {
        const items = await Zotero.Items.getAll(
          Math.floor(libraryID),
          false,
          false,
          false,
        );
        for (const item of items) {
          if (
            item?.isAttachment?.() &&
            !(item as unknown as { deleted?: boolean }).deleted
          ) {
            candidates.push(item);
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  return candidates;
}

// Availability lookups read no package and run for every PDF a view lists,
// so a fingerprint verdict is read and hashed once per package and PDF.
const fingerprintVerdicts = new Map<string, Promise<boolean>>();

function packageMatchesByFingerprint(
  matcher: PackageSourceMatcher,
  key: string,
  packageItem: Zotero.Item,
  sourceAttachment: Zotero.Item,
): Promise<boolean> {
  const memoKey = `${sourceAttachment.id}:${packageItem.id}`;
  let verdict = fingerprintVerdicts.get(memoKey);
  if (!verdict) {
    verdict = readAttachmentFileBytes(packageItem)
      .then((bytes) =>
        matcher.accepts(
          key,
          packageItem,
          bytes ? readMineruSyncMetadataFromPackageBytes(bytes) : null,
        ),
      )
      .catch(() => false);
    fingerprintVerdicts.set(memoKey, verdict);
  }
  return verdict;
}

async function findPackageCandidatesForSource(
  sourceAttachment: Zotero.Item,
  options: {
    loadBytes?: boolean;
    requireReadable?: boolean;
    readOnly?: boolean;
  } = {},
): Promise<MineruPackageCandidate[]> {
  const sourceKey = getItemKey(sourceAttachment);
  if (!sourceKey) return [];

  const matches: MineruPackageCandidate[] = [];
  const matcher = packageSourceMatcher(sourceKey, sourceAttachment);
  const candidates = await collectPackageAttachmentCandidates(
    sourceAttachment,
    { readOnly: options.readOnly },
  );
  for (const item of candidates) {
    // A package titled for another source belongs to this one only through
    // the matcher's copy link or its fingerprint.
    const titleKey = getPackageTitleSourceKey(item);
    const shouldRead = Boolean(options.loadBytes || options.requireReadable);
    let bytes: Uint8Array | null = null;
    if (titleKey && !(await matcher.accepts(titleKey, item))) {
      // Only a package beside the PDF can prove it by its fingerprint.
      if (!matcher.isBeside(item)) continue;
      if (shouldRead) {
        bytes = await readAttachmentFileBytes(item).catch(() => null);
        const metadata = bytes
          ? readMineruSyncMetadataFromPackageBytes(bytes)
          : null;
        if (!(await matcher.accepts(titleKey, item, metadata))) continue;
      } else if (
        !(await packageMatchesByFingerprint(
          matcher,
          titleKey,
          item,
          sourceAttachment,
        ))
      ) {
        continue;
      }
    }
    const titleMatched =
      titleKey !== null ||
      (isMineruSyncPackageAttachment(item) &&
        getPackageAttachmentSearchText(item).includes(sourceKey));
    const filename = getAttachmentFilename(item).toLowerCase();
    const contentType = String(
      (item as unknown as { attachmentContentType?: unknown })
        .attachmentContentType || "",
    ).toLowerCase();
    const zipish = filename.endsWith(".zip") || contentType.includes("zip");
    if (!titleMatched && !zipish) continue;

    try {
      if (!titleMatched && !shouldRead) continue;
      if (shouldRead) bytes ??= await readAttachmentFileBytes(item);
      // A library-wide scan reaches every ZIP attachment, so one whose title
      // does not name the source is extracted only after its metadata does.
      if (
        !titleMatched &&
        (!bytes ||
          readMineruSyncMetadataFromPackageBytes(bytes)?.sourceAttachmentKey !==
            sourceKey)
      ) {
        continue;
      }
      const extracted = bytes ? extractPackageFiles(bytes) : null;
      const metadata = extracted?.metadata;
      if (
        metadata &&
        !(await matcher.accepts(metadata.sourceAttachmentKey, item, metadata))
      ) {
        continue;
      }
      if (options.requireReadable && !extracted) continue;
      if (!titleMatched && !extracted) continue;
      matches.push({
        item,
        metadata,
        bytes: bytes || undefined,
        extracted: extracted || undefined,
        contentHash: extracted?.contentHash,
        timestampMs: getPackageTimestampMs(metadata),
        titleMatched,
      });
    } catch {
      /* ignore unreadable non-package attachments */
    }
  }
  return matches;
}

function selectBestPackageCandidate(
  candidates: MineruPackageCandidate[],
): MineruPackageCandidate | null {
  const readable = candidates.filter((candidate) => candidate.extracted);
  if (!readable.length) return null;
  readable.sort((a, b) => {
    const byTime = b.timestampMs - a.timestampMs;
    if (byTime !== 0) return byTime;
    return b.item.id - a.item.id;
  });
  return readable[0];
}

async function prunePackageCandidates(
  candidates: MineruPackageCandidate[],
  keepAttachmentId?: number,
): Promise<void> {
  for (const candidate of candidates) {
    if (candidate.item.id === keepAttachmentId) continue;
    try {
      await deletePackageAttachment(candidate.item);
    } catch {
      appLogger.warn(
        "LLM: Failed to prune duplicate MinerU sync package",
        candidate.item.id,
      );
    }
  }
}

/**
 * Moves a kept package beside its PDF: under the PDF's current parent, or
 * standalone when the PDF has none. Skips a package that cannot or should
 * not move. Never throws.
 */
async function movePackageBesideSource(
  packageItem: Zotero.Item,
  sourceAttachment: Zotero.Item,
): Promise<void> {
  try {
    const targetParent = getParentItem(sourceAttachment);
    if (sourceAttachment.parentID && !targetParent) return;
    const targetParentId = targetParent ? targetParent.id : false;
    if (
      (packageItem.parentID || false) === targetParentId ||
      isDeletedItem(packageItem) ||
      isDeletedItem(targetParent) ||
      packageItem.isEditable?.() === false ||
      getLibraryIdOf(packageItem) !== getLibraryIdOf(sourceAttachment)
    ) {
      return;
    }
    packageItem.parentID = targetParentId;
    await packageItem.saveTx();
    clearPackageTitleIndexes();
  } catch (error) {
    // A failed save has already reloaded the item and dropped the change.
    appLogger.warn(
      "LLM: Failed to move MinerU sync package beside its PDF",
      packageItem.id,
      error,
    );
  }
}

export async function hasSyncedMineruPackageForAttachment(
  sourceAttachment: Zotero.Item,
  options: MineruAvailabilityOptions = {},
): Promise<boolean> {
  if (!isPdfAttachment(sourceAttachment)) return false;
  const validateSyncedPackage = options.validateSyncedPackage !== false;
  const candidates = await findPackageCandidatesForSource(sourceAttachment, {
    loadBytes: validateSyncedPackage,
    requireReadable: validateSyncedPackage,
    readOnly: true,
  });
  return candidates.length > 0;
}

export async function getMineruAvailabilityForAttachment(
  sourceAttachment: Zotero.Item,
  options: MineruAvailabilityOptions = {},
): Promise<MineruAvailability> {
  const attachmentId = sourceAttachment.id;
  if (!isPdfAttachment(sourceAttachment)) {
    return {
      status: "missing",
      localCached: false,
      syncedPackage: false,
      attachmentId,
    };
  }
  const syncEnabled = isMineruSyncEnabled();
  const [localCached, syncedPackage] = await Promise.all([
    hasCachedMineruMd(attachmentId),
    syncEnabled
      ? hasSyncedMineruPackageForAttachment(sourceAttachment, options)
      : Promise.resolve(false),
  ]);
  return {
    status: localCached
      ? syncedPackage
        ? "both"
        : "local"
      : syncedPackage
        ? "synced"
        : "missing",
    localCached,
    syncedPackage,
    attachmentId,
  };
}

export async function getMineruAvailabilityForAttachmentId(
  attachmentId: number,
  options: MineruAvailabilityOptions = {},
): Promise<MineruAvailability> {
  const item = Zotero.Items.get(attachmentId);
  if (!item) {
    return {
      status: "missing",
      localCached: false,
      syncedPackage: false,
      attachmentId,
    };
  }
  return getMineruAvailabilityForAttachment(item, options);
}

async function importPackageAttachment(params: {
  sourceAttachment: Zotero.Item;
  packageBytes: Uint8Array;
}): Promise<Zotero.Item | null> {
  const attachmentsApi = (
    Zotero as unknown as { Attachments?: AttachmentImportApi }
  ).Attachments;
  if (!attachmentsApi?.importFromFile) return null;

  const sourceKey = getItemKey(params.sourceAttachment);
  const tempPath = await writeTempPackageFile(sourceKey, params.packageBytes);
  const parentItem = getParentItem(params.sourceAttachment);
  const title = buildPackageTitle(sourceKey);
  const filename = title.replace(/^\[/, "").replace(/[^A-Za-z0-9._-]+/g, "-");

  try {
    const imported = await attachmentsApi.importFromFile({
      file: pathToNsIFile(tempPath),
      libraryID: parentItem ? undefined : params.sourceAttachment.libraryID,
      parentItemID: parentItem?.id,
      title,
      fileBaseName: filename.replace(/\.zip$/i, ""),
      contentType: "application/zip",
    });

    try {
      imported.setField?.("title", title);
      await imported.saveTx();
    } catch {
      /* imported item may already have the title */
    }
    clearPackageTitleIndexes();
    return imported;
  } finally {
    void removePath(tempPath);
  }
}

async function writeLocalSyncState(params: {
  attachmentId: number;
  sourceAttachmentKey: string;
  packageAttachmentId?: number;
  cacheContentHash: string;
}): Promise<void> {
  const state: MineruLocalSyncState = {
    kind: MINERU_SYNC_PACKAGE_KIND,
    restoredAt: new Date().toISOString(),
    sourceAttachmentKey: params.sourceAttachmentKey,
    packageAttachmentId: params.packageAttachmentId,
    cacheContentHash: params.cacheContentHash,
  };
  await writeFileBytes(
    joinLocalPath(
      getMineruItemDir(params.attachmentId),
      MINERU_LOCAL_SYNC_STATE_FILE,
    ),
    new TextEncoder().encode(JSON.stringify(state, null, 2)),
  );
}

function parseMineruLocalSyncState(
  value: unknown,
): MineruLocalSyncState | null {
  const record = value as Partial<MineruLocalSyncState> | null | undefined;
  if (
    !record ||
    record.kind !== MINERU_SYNC_PACKAGE_KIND ||
    typeof record.sourceAttachmentKey !== "string" ||
    !record.sourceAttachmentKey.trim() ||
    typeof record.cacheContentHash !== "string" ||
    !record.cacheContentHash.trim()
  ) {
    return null;
  }
  const packageAttachmentId = Number(record.packageAttachmentId);
  return {
    kind: MINERU_SYNC_PACKAGE_KIND,
    restoredAt: typeof record.restoredAt === "string" ? record.restoredAt : "",
    sourceAttachmentKey: record.sourceAttachmentKey.trim(),
    packageAttachmentId:
      Number.isFinite(packageAttachmentId) && packageAttachmentId > 0
        ? Math.floor(packageAttachmentId)
        : undefined,
    cacheContentHash: record.cacheContentHash.trim(),
  };
}

async function readLocalSyncState(
  attachmentId: number,
): Promise<MineruLocalSyncState | null> {
  const bytes = await readFileBytes(
    joinLocalPath(getMineruItemDir(attachmentId), MINERU_LOCAL_SYNC_STATE_FILE),
  );
  if (!bytes) return null;
  try {
    return parseMineruLocalSyncState(
      JSON.parse(new TextDecoder("utf-8").decode(bytes)),
    );
  } catch {
    return null;
  }
}

async function writeRestoredSourceProvenance(params: {
  sourceAttachment: Zotero.Item;
  packageAttachmentId?: number;
  cacheContentHash?: string;
}): Promise<void> {
  await writeMineruSourceProvenanceForAttachment(params.sourceAttachment, {
    origin: "restored",
    packageAttachmentId: params.packageAttachmentId,
    cacheContentHash: params.cacheContentHash,
  });
}

async function invalidateMineruRuntimeCache(
  attachmentId: number,
): Promise<void> {
  paperTextStore.invalidateMineruRuntimeText(attachmentId);
}

function cloneMigrationResult(
  result: MineruSyncMigrationResult,
): MineruSyncMigrationResult {
  return { ...result };
}

function yieldToUi(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, delayMs));
  });
}

export async function publishMineruCachePackageForAttachment(
  attachmentId: number,
): Promise<MineruSyncPublishResult> {
  if (!isMineruSyncEnabled()) {
    return { status: "disabled", attachmentId };
  }

  try {
    const sourceAttachment = Zotero.Items.get(attachmentId);
    if (!sourceAttachment) return { status: "not_found", attachmentId };
    if (!isPdfAttachment(sourceAttachment)) {
      return { status: "not_pdf", attachmentId };
    }
    const sourceKey = getItemKey(sourceAttachment);
    if (!sourceKey) return { status: "missing_key", attachmentId };

    const content = await collectMineruSyncPackageContent(sourceAttachment);
    if (!content) return { status: "no_cache", attachmentId };

    const existing = await findPackageCandidatesForSource(sourceAttachment, {
      loadBytes: true,
      requireReadable: false,
    });
    const equivalent = selectBestPackageCandidate(
      existing.filter(
        (candidate) => candidate.contentHash === content.contentHash,
      ),
    );
    if (equivalent) {
      await prunePackageCandidates(existing, equivalent.item.id);
      await movePackageBesideSource(equivalent.item, sourceAttachment);
      return {
        status: "up_to_date",
        attachmentId,
        packageAttachmentId: equivalent.item.id,
      };
    }

    const imported = await importPackageAttachment({
      sourceAttachment,
      packageBytes: await packMineruSyncPackage(sourceAttachment, content),
    });
    if (!imported) {
      return {
        status: "unsupported_io",
        attachmentId,
        reason: "Zotero attachment import is unavailable",
      };
    }
    await prunePackageCandidates(existing, imported.id);
    return {
      status: "published",
      attachmentId,
      packageAttachmentId: imported.id,
    };
  } catch (error) {
    return {
      status: "error",
      attachmentId,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function ensureMineruRuntimeCacheForAttachment(
  sourceAttachment: Zotero.Item,
  options: MineruSyncRestoreOptions = {},
): Promise<MineruSyncRestoreResult> {
  const result = await restoreMineruRuntimeCacheFromPackage(
    sourceAttachment,
    options,
  );
  const packageItem =
    result.status === "restored" && result.packageAttachmentId
      ? Zotero.Items.get(result.packageAttachmentId)
      : null;
  // Chat and agent reads come through here: they do not wait on Zotero's DB
  // transaction queue for the move.
  if (packageItem) void movePackageBesideSource(packageItem, sourceAttachment);
  return result;
}

async function restoreMineruRuntimeCacheFromPackage(
  sourceAttachment: Zotero.Item,
  options: MineruSyncRestoreOptions = {},
): Promise<MineruSyncRestoreResult> {
  const attachmentId = sourceAttachment.id;
  if (!options.ignoreSyncPreference && !isMineruSyncEnabled()) {
    return { status: "disabled", attachmentId };
  }
  if (!isPdfAttachment(sourceAttachment))
    return { status: "not_pdf", attachmentId };
  const sourceKey = getItemKey(sourceAttachment);
  if (!sourceKey) return { status: "missing_key", attachmentId };

  try {
    return (
      (await withMineruCacheWrite<MineruSyncRestoreResult>(
        attachmentId,
        async (write) => {
          if (await hasCachedMineruMd(attachmentId)) {
            return { status: "already_cached", attachmentId };
          }

          const candidates = await findPackageCandidatesForSource(
            sourceAttachment,
            {
              loadBytes: true,
              requireReadable: false,
            },
          );
          if (!candidates.length) return { status: "no_package", attachmentId };

          const selected = selectBestPackageCandidate(candidates);
          if (!selected?.extracted) {
            return { status: "invalid_package", attachmentId };
          }

          const packageContentHash = selected.extracted.contentHash;

          await removePath(getMineruItemDir(attachmentId));
          await write(selected.extracted.mdContent, selected.extracted.files);
          await writeRestoredSourceProvenance({
            sourceAttachment,
            packageAttachmentId: selected.item.id,
            cacheContentHash: packageContentHash,
          });
          await writeLocalSyncState({
            attachmentId,
            sourceAttachmentKey: sourceKey,
            packageAttachmentId: selected.item.id,
            cacheContentHash: packageContentHash,
          });
          await invalidateMineruRuntimeCache(attachmentId);
          return {
            status: "restored",
            attachmentId,
            packageAttachmentId: selected.item.id,
            packageContentHash,
          };
        },
        { skipIfBusy: true },
      )) ?? { status: "busy", attachmentId }
    );
  } catch (error) {
    return {
      status: "error",
      attachmentId,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function ensureMineruCacheDirForAttachment(
  sourceAttachment: Zotero.Item | null | undefined,
): Promise<string | undefined> {
  if (!sourceAttachment || !isPdfAttachment(sourceAttachment)) return undefined;
  const attachmentId = sourceAttachment.id;
  try {
    if (await hasCachedMineruMd(attachmentId)) {
      return getMineruItemDir(attachmentId);
    }

    const restored =
      await ensureMineruRuntimeCacheForAttachment(sourceAttachment);
    if (
      (restored.status === "restored" ||
        restored.status === "already_cached") &&
      (await hasCachedMineruMd(attachmentId))
    ) {
      return getMineruItemDir(attachmentId);
    }
  } catch {
    /* fall back to existing non-MinerU paths */
  }
  return undefined;
}

export async function repairSyncedMineruCacheForAttachment(
  sourceAttachment: Zotero.Item,
  options: MineruSyncRestoreOptions = {},
): Promise<MineruSyncRestoreResult> {
  // The package moves after the cache write lock is released.
  const result = await repairSyncedMineruCacheFromPackage(
    sourceAttachment,
    options,
  );
  const packageItem =
    (result.status === "restored" || result.status === "already_cached") &&
    result.packageAttachmentId
      ? Zotero.Items.get(result.packageAttachmentId)
      : null;
  if (packageItem) await movePackageBesideSource(packageItem, sourceAttachment);
  return result;
}

async function repairSyncedMineruCacheFromPackage(
  sourceAttachment: Zotero.Item,
  options: MineruSyncRestoreOptions = {},
): Promise<MineruSyncRestoreResult> {
  const attachmentId = sourceAttachment.id;
  if (!options.ignoreSyncPreference && !isMineruSyncEnabled()) {
    return { status: "disabled", attachmentId };
  }
  if (!isPdfAttachment(sourceAttachment))
    return { status: "not_pdf", attachmentId };
  const sourceKey = getItemKey(sourceAttachment);
  if (!sourceKey) return { status: "missing_key", attachmentId };

  try {
    return (
      (await withMineruCacheWrite<MineruSyncRestoreResult>(
        attachmentId,
        async (write) => {
          const candidates = await findPackageCandidatesForSource(
            sourceAttachment,
            {
              loadBytes: true,
              requireReadable: false,
            },
          );
          if (!candidates.length) return { status: "no_package", attachmentId };

          const selected = selectBestPackageCandidate(candidates);
          if (!selected?.extracted) {
            return { status: "invalid_package", attachmentId };
          }
          await prunePackageCandidates(candidates, selected.item.id);

          const uniqueHashes = new Set(
            candidates
              .map((candidate) => candidate.contentHash)
              .filter((hash): hash is string => Boolean(hash)),
          );
          const diverged = uniqueHashes.size > 1;
          if (diverged) {
            appLogger.warn(
              "LLM: MinerU sync package divergence detected",
              sourceKey,
              [...uniqueHashes],
            );
          }
          const packageContentHash = selected.extracted.contentHash;
          const localContentHash =
            await computeLocalMineruCacheContentHash(attachmentId);

          if (localContentHash && localContentHash === packageContentHash) {
            await writeLocalSyncState({
              attachmentId,
              sourceAttachmentKey: sourceKey,
              packageAttachmentId: selected.item.id,
              cacheContentHash: packageContentHash,
            });
            return {
              status: "already_cached",
              attachmentId,
              packageAttachmentId: selected.item.id,
              localContentHash,
              packageContentHash,
              diverged,
            };
          }

          await removePath(getMineruItemDir(attachmentId));
          await write(selected.extracted.mdContent, selected.extracted.files);
          await writeRestoredSourceProvenance({
            sourceAttachment,
            packageAttachmentId: selected.item.id,
            cacheContentHash: packageContentHash,
          });
          await writeLocalSyncState({
            attachmentId,
            sourceAttachmentKey: sourceKey,
            packageAttachmentId: selected.item.id,
            cacheContentHash: packageContentHash,
          });
          await invalidateMineruRuntimeCache(attachmentId);
          return {
            status: "restored",
            attachmentId,
            packageAttachmentId: selected.item.id,
            localContentHash: localContentHash || undefined,
            packageContentHash,
            diverged,
          };
        },
        { skipIfBusy: true },
      )) ?? { status: "busy", attachmentId }
    );
  } catch (error) {
    return {
      status: "error",
      attachmentId,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function normalizeAttachmentId(value: number): number | null {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? Math.floor(id) : null;
}

function getParentItemFromProvenance(
  parentItemKey: string | undefined,
): Zotero.Item | null {
  return parentItemKey ? findItemByLibraryAndKey(parentItemKey) : null;
}

async function packageAttachmentMatchesRemovedSource(
  item: Zotero.Item | null | undefined,
  matcher: PackageSourceMatcher,
): Promise<boolean> {
  if (!item?.isAttachment?.() || isDeletedItem(item)) return false;

  const sourceAttachmentKey = matcher.sourceKey;
  const expectedTitle = buildPackageTitle(sourceAttachmentKey);
  if (
    isMineruSyncPackageAttachment(item) &&
    getPackageAttachmentSearchText(item).includes(expectedTitle)
  ) {
    return true;
  }
  const titleKey = getPackageTitleSourceKey(item);
  if (titleKey && titleKey !== sourceAttachmentKey) {
    if (await matcher.accepts(titleKey, item)) return true;
    // Only a package beside the PDF can still prove it by its fingerprint.
    if (!matcher.isBeside(item)) return false;
  }
  if (!mayBeMineruSyncPackageAttachment(item)) return false;

  try {
    const bytes = await readAttachmentFileBytes(item);
    const metadata = bytes
      ? readMineruSyncMetadataFromPackageBytes(bytes)
      : null;
    return metadata
      ? matcher.accepts(metadata.sourceAttachmentKey, item, metadata)
      : false;
  } catch {
    return false;
  }
}

async function packageAttachmentIsPluginOwned(
  item: Zotero.Item | null | undefined,
  matcher?: PackageSourceMatcher,
): Promise<boolean> {
  if (!item?.isAttachment?.() || isDeletedItem(item)) return false;
  if (matcher) {
    return packageAttachmentMatchesRemovedSource(item, matcher);
  }
  if (isMineruSyncPackageAttachment(item)) return true;
  return packageAttachmentHasMetadata(item);
}

async function deleteMatchingPackageAttachment(
  item: Zotero.Item | null | undefined,
  matcher: PackageSourceMatcher | undefined,
  seenPackageIds: Set<number>,
): Promise<"deleted" | "skipped" | "failed"> {
  if (!item?.isAttachment?.()) return "skipped";
  if (seenPackageIds.has(item.id)) return "skipped";
  seenPackageIds.add(item.id);
  if (!(await packageAttachmentIsPluginOwned(item, matcher))) {
    return "skipped";
  }
  try {
    await deletePackageAttachment(item);
    return "deleted";
  } catch {
    return "failed";
  }
}

async function deleteMatchingPackageAttachmentsInParent(params: {
  parentItem: Zotero.Item | null;
  matcher: PackageSourceMatcher | undefined;
  sourceAttachmentId: number;
  seenPackageIds: Set<number>;
}): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  if (!params.parentItem?.getAttachments || !params.matcher) {
    return result;
  }

  for (const attachmentId of params.parentItem.getAttachments()) {
    if (attachmentId === params.sourceAttachmentId) continue;
    const item = Zotero.Items.get(attachmentId);
    const deleted = await deleteMatchingPackageAttachment(
      item,
      params.matcher,
      params.seenPackageIds,
    );
    if (deleted === "deleted") result.deleted += 1;
    if (deleted === "failed") result.failed += 1;
  }
  return result;
}

async function deleteMatchingPackageAttachmentsForSource(params: {
  sourceAttachment: Zotero.Item;
  matcher: PackageSourceMatcher | undefined;
  seenPackageIds: Set<number>;
}): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  if (!params.matcher) return result;

  for (const item of await collectPackageAttachmentCandidates(
    params.sourceAttachment,
  )) {
    if (item.id === params.sourceAttachment.id) continue;
    const deleted = await deleteMatchingPackageAttachment(
      item,
      params.matcher,
      params.seenPackageIds,
    );
    if (deleted === "deleted") result.deleted += 1;
    if (deleted === "failed") result.failed += 1;
  }
  return result;
}

async function deleteMatchingPackageAttachmentsByTitle(params: {
  libraryIds: number[];
  matcher: PackageSourceMatcher | undefined;
  seenPackageIds: Set<number>;
}): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  if (!params.matcher) return result;

  for (const libraryID of params.libraryIds) {
    for (const item of await searchPackageAttachmentsByTitle(
      libraryID,
      params.matcher.sourceKey,
    )) {
      const deleted = await deleteMatchingPackageAttachment(
        item,
        params.matcher,
        params.seenPackageIds,
      );
      if (deleted === "deleted") result.deleted += 1;
      if (deleted === "failed") result.failed += 1;
    }
  }
  return result;
}

export async function deleteMineruCacheArtifactsForAttachment(
  attachmentId: number,
): Promise<MineruAttachmentCleanupResult> {
  const normalizedAttachmentId = normalizeAttachmentId(attachmentId);
  if (normalizedAttachmentId === null) {
    return {
      attachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "invalid_attachment_id",
    };
  }

  const liveItem = Zotero.Items.get(normalizedAttachmentId);
  if (!liveItem) {
    return cleanupMineruArtifactsForRemovedAttachment(normalizedAttachmentId);
  }
  if (!liveItem.isAttachment?.()) {
    return {
      attachmentId: normalizedAttachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "not_attachment",
    };
  }
  if (isMineruSyncPackageAttachment(liveItem)) {
    return {
      attachmentId: normalizedAttachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "sync_package_attachment",
    };
  }
  if (!isPdfAttachment(liveItem)) {
    return {
      attachmentId: normalizedAttachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "not_pdf",
    };
  }

  const localCacheExisted = await pathExists(
    getMineruItemDir(normalizedAttachmentId),
  );
  const sourceProvenance = await readMineruSourceProvenance(
    normalizedAttachmentId,
  );
  const localSyncState = await readLocalSyncState(normalizedAttachmentId);
  const sourceAttachmentKey =
    getItemKey(liveItem) ||
    sourceProvenance?.attachmentKey ||
    localSyncState?.sourceAttachmentKey;
  const matcher = sourceAttachmentKey
    ? packageSourceMatcher(sourceAttachmentKey, liveItem)
    : undefined;
  const packageAttachmentId = positiveIntOrNull(
    sourceProvenance?.packageAttachmentId ??
      localSyncState?.packageAttachmentId,
  );
  const seenPackageIds = new Set<number>();
  let removedSyncPackages = 0;
  let failed = 0;

  if (packageAttachmentId !== null) {
    const deleted = await deleteMatchingPackageAttachment(
      Zotero.Items.get(packageAttachmentId),
      matcher,
      seenPackageIds,
    );
    if (deleted === "deleted") removedSyncPackages += 1;
    if (deleted === "failed") failed += 1;
  }

  const sourceCleanup = await deleteMatchingPackageAttachmentsForSource({
    sourceAttachment: liveItem,
    matcher,
    seenPackageIds,
  });
  removedSyncPackages += sourceCleanup.deleted;
  failed += sourceCleanup.failed;

  await invalidateMineruMd(normalizedAttachmentId);
  await invalidateMineruRuntimeCache(normalizedAttachmentId);

  return {
    attachmentId: normalizedAttachmentId,
    localCacheDeleted: localCacheExisted,
    removedSyncPackages,
    failed,
  };
}

/**
 * Removes the local cache and the sync packages of a PDF that was trashed
 * or erased. `removedFrom` is the library an erased PDF was in, as Zotero's
 * delete notification gives it.
 */
export async function cleanupMineruArtifactsForRemovedAttachment(
  attachmentId: number,
  removedFrom?: { libraryID?: number },
): Promise<MineruAttachmentCleanupResult> {
  const normalizedAttachmentId = normalizeAttachmentId(attachmentId);
  if (normalizedAttachmentId === null) {
    return {
      attachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "invalid_attachment_id",
    };
  }

  const liveItem = Zotero.Items.get(normalizedAttachmentId);
  if (liveItem) {
    if (!liveItem.isAttachment?.()) {
      return {
        attachmentId: normalizedAttachmentId,
        localCacheDeleted: false,
        removedSyncPackages: 0,
        failed: 0,
        skippedReason: "not_attachment",
      };
    }
    if (isMineruSyncPackageAttachment(liveItem)) {
      return {
        attachmentId: normalizedAttachmentId,
        localCacheDeleted: false,
        removedSyncPackages: 0,
        failed: 0,
        skippedReason: "sync_package_attachment",
      };
    }
    if (!isPdfAttachment(liveItem)) {
      return {
        attachmentId: normalizedAttachmentId,
        localCacheDeleted: false,
        removedSyncPackages: 0,
        failed: 0,
        skippedReason: "not_pdf",
      };
    }
    if (!isDeletedItem(liveItem)) {
      return {
        attachmentId: normalizedAttachmentId,
        localCacheDeleted: false,
        removedSyncPackages: 0,
        failed: 0,
        skippedReason: "live_attachment_not_removed",
      };
    }
  }

  const localCacheExisted = await pathExists(
    getMineruItemDir(normalizedAttachmentId),
  );
  const runtimeCacheExisted = paperTextStore.isCachedOrLoading(
    normalizedAttachmentId,
  );
  const sourceProvenance = await readMineruSourceProvenance(
    normalizedAttachmentId,
  );
  const localSyncState = await readLocalSyncState(normalizedAttachmentId);

  if (
    !liveItem &&
    !localCacheExisted &&
    !runtimeCacheExisted &&
    !sourceProvenance &&
    !localSyncState
  ) {
    return {
      attachmentId: normalizedAttachmentId,
      localCacheDeleted: false,
      removedSyncPackages: 0,
      failed: 0,
      skippedReason: "no_artifacts",
    };
  }

  const sourceAttachmentKey =
    (liveItem ? getItemKey(liveItem) : "") ||
    sourceProvenance?.attachmentKey ||
    localSyncState?.sourceAttachmentKey;
  const matcher = sourceAttachmentKey
    ? packageSourceMatcher(sourceAttachmentKey, liveItem || undefined)
    : undefined;
  const parentItem =
    (liveItem ? getParentItem(liveItem) : null) ||
    getParentItemFromProvenance(sourceProvenance?.parentItemKey);
  const packageAttachmentId = positiveIntOrNull(
    sourceProvenance?.packageAttachmentId ??
      localSyncState?.packageAttachmentId,
  );
  const seenPackageIds = new Set<number>();
  let removedSyncPackages = 0;
  let failed = 0;

  if (packageAttachmentId !== null) {
    const deleted = await deleteMatchingPackageAttachment(
      Zotero.Items.get(packageAttachmentId),
      matcher,
      seenPackageIds,
    );
    if (deleted === "deleted") removedSyncPackages += 1;
    if (deleted === "failed") failed += 1;
  }

  const parentCleanup = await deleteMatchingPackageAttachmentsInParent({
    parentItem,
    matcher,
    sourceAttachmentId: normalizedAttachmentId,
    seenPackageIds,
  });
  removedSyncPackages += parentCleanup.deleted;
  failed += parentCleanup.failed;

  // A package left behind when the PDF moved to another parent. A PDF never
  // moves between libraries, so the search stays in the PDF's own library:
  // a copy in another library keeps a package with the same title.
  const sourceLibraryId = liveItem
    ? getLibraryIdOf(liveItem)
    : positiveIntOrNull(removedFrom?.libraryID);
  if (sourceLibraryId !== null) {
    const titleCleanup = await deleteMatchingPackageAttachmentsByTitle({
      libraryIds: [sourceLibraryId],
      matcher,
      seenPackageIds,
    });
    removedSyncPackages += titleCleanup.deleted;
    failed += titleCleanup.failed;
  }

  await invalidateMineruMd(normalizedAttachmentId);
  await invalidateMineruRuntimeCache(normalizedAttachmentId);

  return {
    attachmentId: normalizedAttachmentId,
    localCacheDeleted: localCacheExisted,
    removedSyncPackages,
    failed,
  };
}

async function getAllLibraryPdfAttachments(): Promise<Zotero.Item[]> {
  const libraryID = Number(Zotero.Libraries.userLibraryID);
  if (!Number.isFinite(libraryID) || libraryID <= 0) return [];
  let allItems: Zotero.Item[];
  try {
    allItems = await Zotero.Items.getAll(
      Math.floor(libraryID),
      true,
      false,
      false,
    );
  } catch {
    return [];
  }

  const out: Zotero.Item[] = [];
  const seen = new Set<number>();
  const addPdf = (item: Zotero.Item | null | undefined) => {
    if (!item || !isPdfAttachment(item) || seen.has(item.id)) return;
    seen.add(item.id);
    out.push(item);
  };

  for (const item of allItems) {
    if (item?.isRegularItem?.()) {
      for (const attachmentId of item.getAttachments?.() || []) {
        addPdf(Zotero.Items.get(attachmentId));
      }
    } else {
      addPdf(item);
    }
  }
  return out;
}

function cloneRepairResult(
  result: MineruCacheRepairResult,
): MineruCacheRepairResult {
  return { ...result };
}

function basenameOf(path: string): string {
  return normalizeAbsolutePath(path).split("/").pop() || "";
}

function numericCacheIdFromPath(path: string): number | null {
  const basename = basenameOf(path);
  if (!/^\d+$/.test(basename)) return null;
  const id = Number(basename);
  return Number.isFinite(id) && id > 0 ? Math.floor(id) : null;
}

async function listLocalNumericCacheIds(): Promise<number[]> {
  const io = getIOUtils();
  if (!io?.getChildren) return [];
  const cacheDir = getMineruCacheDir();
  try {
    if (!(await pathExists(cacheDir))) return [];
    const children = await io.getChildren(cacheDir);
    const ids: number[] = [];
    for (const child of children) {
      const id = numericCacheIdFromPath(child);
      if (id !== null) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

async function cleanupOrphanSyncedMineruPackages(
  currentPdfByKey: Map<string, Zotero.Item>,
): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  const libraryID = Number(Zotero.Libraries.userLibraryID);
  if (!Number.isFinite(libraryID) || libraryID <= 0) return result;

  let items: Zotero.Item[];
  try {
    items = await Zotero.Items.getAll(
      Math.floor(libraryID),
      false,
      false,
      false,
    );
  } catch {
    return result;
  }

  for (const item of items) {
    if (!item?.isAttachment?.()) continue;
    if ((item as unknown as { deleted?: boolean }).deleted) continue;
    if (!isMineruSyncPackageAttachment(item)) continue;

    let metadata: MineruSyncMetadata | null = null;
    try {
      const bytes = await readAttachmentFileBytes(item);
      metadata = bytes ? readMineruSyncMetadataFromPackageBytes(bytes) : null;
    } catch {
      metadata = null;
    }
    if (!metadata) continue;

    const sourceAttachment = currentPdfByKey.get(metadata.sourceAttachmentKey);
    if (!sourceAttachment) {
      try {
        await deletePackageAttachment(item);
        result.deleted += 1;
      } catch {
        result.failed += 1;
      }
      continue;
    }

    await packageProvenanceMatchesSource(metadata, sourceAttachment);
  }

  return result;
}

/**
 * Gives this PDF's sync packages that predate `sourcePdfMd5` the PDF's
 * fingerprint, so they still match after Zotero's copy link is gone. Only
 * packages the matcher proves are the PDF's own (its key, or a copy link)
 * are rewritten, in place; Zotero uploads each changed file on its next
 * file sync. Returns how many packages were rewritten.
 */
async function addPdfFingerprintToPackages(
  sourceAttachment: Zotero.Item,
): Promise<number> {
  const candidates = await findPackageCandidatesForSource(sourceAttachment, {
    loadBytes: true,
    requireReadable: true,
  });
  const stale = candidates.filter(
    (candidate) => candidate.metadata && !candidate.metadata.sourcePdfMd5,
  );
  if (!stale.length) return 0;
  const pdfMd5 = await getPdfMd5(sourceAttachment);
  if (!pdfMd5) return 0;

  let rewritten = 0;
  for (const candidate of stale) {
    if (!candidate.bytes || !candidate.metadata) continue;
    const libraryID = getLibraryIdOf(candidate.item);
    const library = libraryID !== null ? Zotero.Libraries.get(libraryID) : null;
    if (!library || !library.filesEditable) continue;
    const path = await (
      candidate.item as unknown as {
        getFilePathAsync?: () => Promise<string | false>;
      }
    ).getFilePathAsync?.();
    if (!path) continue;
    const entries = unzipSync(candidate.bytes);
    entries[MINERU_SYNC_METADATA_FILE] = new TextEncoder().encode(
      JSON.stringify({ ...candidate.metadata, sourcePdfMd5: pdfMd5 }, null, 2),
    );
    await writeFileBytes(path, zipSync(entries, { level: 6 }));
    clearPackageTitleIndexes();
    rewritten += 1;
  }
  return rewritten;
}

/**
 * The PDFs Zotero linked to `pdf` as its copies in other libraries. Repair
 * walks My Library only, and a copy's older package can be proven only
 * while this link exists.
 */
async function getLinkedPdfCopies(pdf: Zotero.Item): Promise<Zotero.Item[]> {
  const pdfLibraryID = getLibraryIdOf(pdf);
  const copies: Zotero.Item[] = [];
  for (const libraryID of getKnownLibraryIds()) {
    if (libraryID === pdfLibraryID) continue;
    try {
      const copy = await pdf.getLinkedItem(libraryID, true);
      if (copy && isPdfAttachment(copy) && !isDeletedItem(copy)) {
        copies.push(copy);
      }
    } catch {
      /* ignore lookup failures */
    }
  }
  return copies;
}

export async function repairMineruCaches(
  options: MineruCacheRepairOptions = {},
): Promise<MineruCacheRepairResult> {
  const result: MineruCacheRepairResult = {
    checked: 0,
    restored: 0,
    fingerprinted: 0,
    removedOrphanCaches: 0,
    removedOrphanSyncPackages: 0,
    failed: 0,
  };
  const batchSize =
    Number.isFinite(options.batchSize) && Number(options.batchSize) > 0
      ? Math.floor(Number(options.batchSize))
      : 20;
  const yieldMs =
    Number.isFinite(options.yieldMs) && Number(options.yieldMs) >= 0
      ? Math.floor(Number(options.yieldMs))
      : 10;

  const pdfAttachments = await getAllLibraryPdfAttachments();
  const currentPdfIds = new Set(pdfAttachments.map((item) => item.id));
  const currentPdfByKey = new Map<string, Zotero.Item>();
  for (const item of pdfAttachments) {
    const key = getItemKey(item);
    if (key) currentPdfByKey.set(key, item);
  }

  for (const cacheId of await listLocalNumericCacheIds()) {
    if (currentPdfIds.has(cacheId)) continue;
    try {
      await removePath(getMineruItemDir(cacheId));
      result.removedOrphanCaches += 1;
    } catch {
      result.failed += 1;
    }
  }

  for (const item of pdfAttachments) {
    result.checked += 1;
    try {
      if (await hasCachedMineruMd(item.id)) {
        const migrated = await finalizeExistingMineruCache(item.id);
        if (migrated) {
          await invalidateMineruRuntimeCache(item.id);
        }
      } else {
        const restored = await repairSyncedMineruCacheForAttachment(item, {
          ignoreSyncPreference: true,
        });
        if (restored.status === "restored") {
          result.restored += 1;
        } else if (restored.status === "error") {
          result.failed += 1;
        }
      }
      result.fingerprinted += await addPdfFingerprintToPackages(item);
      for (const copy of await getLinkedPdfCopies(item)) {
        result.fingerprinted += await addPdfFingerprintToPackages(copy);
      }
    } catch (error) {
      result.failed += 1;
      appLogger.warn("LLM: MinerU cache repair failed", item.id, error);
    }

    if (result.checked % batchSize === 0) {
      options.onProgress?.(cloneRepairResult(result));
      await yieldToUi(yieldMs);
    }
  }

  const orphanPackages =
    await cleanupOrphanSyncedMineruPackages(currentPdfByKey);
  result.removedOrphanSyncPackages += orphanPackages.deleted;
  result.failed += orphanPackages.failed;

  options.onProgress?.(cloneRepairResult(result));
  return result;
}

export async function publishExistingMineruCaches(
  options: MineruSyncMigrationOptions = {},
): Promise<MineruSyncMigrationResult> {
  const result: MineruSyncMigrationResult = {
    scanned: 0,
    published: 0,
    restored: 0,
    upToDate: 0,
    diverged: 0,
    skipped: 0,
    failed: 0,
  };
  if (!isMineruSyncEnabled()) return result;

  const batchSize =
    Number.isFinite(options.batchSize) && Number(options.batchSize) > 0
      ? Math.floor(Number(options.batchSize))
      : 5;
  const yieldMs =
    Number.isFinite(options.yieldMs) && Number(options.yieldMs) >= 0
      ? Math.floor(Number(options.yieldMs))
      : 25;

  for (const item of await getAllLibraryPdfAttachments()) {
    result.scanned += 1;
    try {
      const restored = await repairSyncedMineruCacheForAttachment(item);
      if (restored.status === "restored") result.restored += 1;
      if (restored.diverged) result.diverged += 1;
      if (restored.status === "error") {
        result.failed += 1;
      } else {
        const published = await publishMineruCachePackageForAttachment(item.id);
        if (published.status === "published") {
          result.published += 1;
        } else if (published.status === "up_to_date") {
          result.upToDate += 1;
        } else if (published.status === "error") {
          result.failed += 1;
        } else {
          result.skipped += 1;
        }
      }
    } catch {
      result.failed += 1;
    }

    if (result.scanned % batchSize === 0) {
      options.onProgress?.(cloneMigrationResult(result));
      await yieldToUi(yieldMs);
    }
  }

  options.onProgress?.(cloneMigrationResult(result));
  return result;
}

export async function repairMineruSyncPackages(
  options: MineruSyncMigrationOptions = {},
): Promise<MineruSyncMigrationResult> {
  return publishExistingMineruCaches(options);
}

function getLibraryIdsForCleanup(): number[] {
  return getKnownLibraryIds();
}

export async function cleanSyncedMineruPackages(): Promise<MineruSyncCleanupResult> {
  const result: MineruSyncCleanupResult = { deleted: 0, failed: 0 };
  for (const libraryID of getLibraryIdsForCleanup()) {
    let items: Zotero.Item[];
    try {
      items = await Zotero.Items.getAll(libraryID, false, false, false);
    } catch {
      continue;
    }
    for (const item of items) {
      if (!item?.isAttachment?.()) continue;
      let shouldDelete = isMineruSyncPackageAttachment(item);
      if (!shouldDelete) {
        try {
          shouldDelete = await packageAttachmentHasMetadata(item);
        } catch {
          shouldDelete = false;
        }
      }
      if (!shouldDelete) continue;
      try {
        await deletePackageAttachment(item);
        result.deleted += 1;
      } catch {
        result.failed += 1;
      }
    }
  }
  return result;
}
