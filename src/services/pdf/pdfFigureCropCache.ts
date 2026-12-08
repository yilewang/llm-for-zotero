import { fnv1a32 } from "../../utils/fnv1a";
import {
  ensureDir,
  getIOUtils,
  getOSFile,
  readFileBytes,
  removePathQuietly,
  writeFileBytes,
} from "../../utils/geckoFs";
import { joinLocalPath } from "../../utils/localPath";
import type { PaperContextRef } from "../../shared/types";
import type {
  PdfFigureCandidateSource,
  PdfFigureRect,
} from "./pdfFigureGeometry";
import { positiveIntOrZero } from "../../core/values";
import type { FigureCropRegion } from "../../shared/answerFigureRecipes";

export const PDF_FIGURE_CROP_CACHE_VERSION = 2;
export const PDF_FIGURE_CROP_ALGORITHM_VERSION = 14;
export const PDF_FIGURE_CROP_DIR = "figure_crops";
export const PDF_FIGURE_CROP_METADATA_FILE = "figure_geometry.json";
export const PDF_FIGURE_CROP_STANDALONE_ROOT_DIR =
  "llm-for-zotero-pdf-figure-crops";

export type ExtractedPdfFigure = {
  id: string;
  label: string;
  baseLabel: string;
  pageNumber: number;
  captionPageNumber?: number;
  cropPath: string;
  captionText?: string;
  panelHint?: string;
  rect: PdfFigureRect;
  /**
   * The crop's final box, margin included, in the page geometry's own
   * coordinates, with that page's size and the render resolution: enough to
   * cut the same region from the same PDF on any computer. Missing for crops
   * made before it was recorded.
   */
  crop?: FigureCropRegion;
  confidence: number;
  source: PdfFigureCandidateSource;
  warnings: string[];
  mineruBlockId?: string;
  mineruImagePaths: string[];
};

export type ExpectedPdfFigure = {
  label: string;
  baseLabel: string;
  pageNumber?: number;
  captionPageNumber?: number;
  status?: string;
  cropPath?: string;
  source?: string;
  confidence?: number;
};

/**
 * A paper's figure index, `figure_crops/figure_geometry.json` in its cache
 * folder. The folder can be a MinerU folder that MinerU sync carries to the
 * user's other computers, so on disk the index names its PDF by attachment
 * key and its crops relative to the folder; in memory crop paths are
 * absolute, as every reader expects.
 */
export type PdfFigureCropCache = {
  version: number;
  /** This computer's item ID of the PDF when the index was written. */
  attachmentId: number;
  /** The PDF's item key: the same on every computer. */
  attachmentKey?: string;
  manifestHash: string;
  pdfFingerprint: string;
  /**
   * "sha256:<hex>" of the PDF the figures were cut from. An index without
   * it, or with another PDF's, is extracted again when the PDF is here.
   */
  sourceHash?: string;
  renderScale: number;
  algorithmVersion: number;
  generatedAt: number;
  expectedFigures?: ExpectedPdfFigure[];
  missingFigures?: ExpectedPdfFigure[];
  entries: ExtractedPdfFigure[];
};

export type PdfFigureCropFreshnessReason =
  | "missing"
  | "invalid"
  | "version"
  | "algorithm"
  | "manifest"
  | "attachment";

export type PdfFigureCropFreshness =
  | { ok: true }
  | { ok: false; reason: PdfFigureCropFreshnessReason };

type PdfFigureCropFingerprintInput = Pick<
  PaperContextRef,
  "itemId" | "contextItemId" | "attachmentTitle" | "title"
>;

function getBaseWritableDir(): string {
  const zotero = (
    globalThis as unknown as {
      Zotero?: {
        DataDirectory?: { dir?: string };
        Profile?: { dir?: string };
        getTempDirectory?: () => { path?: string } | null;
      };
    }
  ).Zotero;
  const dataDir = zotero?.DataDirectory?.dir;
  if (typeof dataDir === "string" && dataDir.trim()) {
    return dataDir.trim();
  }
  const profileDir = zotero?.Profile?.dir;
  if (typeof profileDir === "string" && profileDir.trim()) {
    return profileDir.trim();
  }
  const tempDirObj = zotero?.getTempDirectory?.();
  if (typeof tempDirObj?.path === "string" && tempDirObj.path.trim()) {
    return tempDirObj.path.trim();
  }
  throw new Error(
    "Cannot resolve writable data directory for PDF figure crops",
  );
}

/**
 * Where crops cut for answers whose figure was found on another computer
 * are kept (agent/figures/answerFigureResolver.ts), named by content.
 */
export function getAnswerFigureRenderDir(): string {
  return joinLocalPath(getBaseWritableDir(), "llm-for-zotero-answer-figures");
}

export function getStandalonePdfFigureCropCacheDirForAttachmentId(
  attachmentId: number,
): string {
  const normalizedAttachmentId = positiveIntOrZero(attachmentId);
  if (!normalizedAttachmentId) {
    throw new Error("Cannot resolve PDF figure cache without an attachment ID");
  }
  return joinLocalPath(
    getBaseWritableDir(),
    PDF_FIGURE_CROP_STANDALONE_ROOT_DIR,
    `${normalizedAttachmentId}`,
  );
}

export function buildPdfFigureCropStableHash(value: string): string {
  return `fnv1a32-${fnv1a32(value)}`;
}

/** The manifest fields a figure crop actually depends on. */
type FigureCropRelevantManifest = {
  figureBlocks?: unknown;
  allFigures?: unknown;
  allTables?: unknown;
  totalPages?: unknown;
  sections?: unknown;
};

/**
 * Freshness key for a paper's figure crops: the figure inventory the crop
 * pipeline reads, and nothing else. Section levels, heading paths and the
 * parse-health block describe prose structure, so a manifest rebuild that adds
 * or reshapes them must not throw away every crop of every paper.
 */
export function buildPdfFigureCropManifestHash(manifest: unknown): string {
  const source = (manifest || {}) as FigureCropRelevantManifest;
  const sections = Array.isArray(source.sections) ? source.sections : [];
  return buildPdfFigureCropStableHash(
    JSON.stringify({
      figureBlocks: source.figureBlocks ?? null,
      allFigures: source.allFigures ?? null,
      allTables: source.allTables ?? null,
      totalPages: source.totalPages ?? null,
      sections: sections.map((section) => {
        const entry = (section || {}) as {
          figures?: unknown;
          tables?: unknown;
        };
        return {
          figures: entry.figures ?? null,
          tables: entry.tables ?? null,
        };
      }),
    }),
  );
}

export function buildPdfFigureCropPdfFingerprint(
  paperContext: PdfFigureCropFingerprintInput,
): string {
  return buildPdfFigureCropStableHash(
    [
      paperContext.itemId,
      paperContext.contextItemId,
      paperContext.attachmentTitle,
      paperContext.title,
    ].join("|"),
  );
}

/**
 * Whether an index belongs to this PDF. An index another computer wrote
 * names the PDF by key, since item IDs differ between computers; an index
 * written before keys were recorded names it by this computer's ID.
 */
export function pdfFigureCropCacheIsForAttachment(
  cache: Pick<PdfFigureCropCache, "attachmentId" | "attachmentKey">,
  attachment: { id: number; key?: string },
): boolean {
  const key = `${attachment.key || ""}`.trim();
  if (key && cache.attachmentKey) return cache.attachmentKey === key;
  return positiveIntOrZero(cache.attachmentId) === attachment.id;
}

export function getPdfFigureCropCacheFreshness(
  cache: PdfFigureCropCache | null | undefined,
  params: {
    manifest?: unknown;
    paperContext?: PdfFigureCropFingerprintInput;
    /** The PDF's item key, when known. */
    attachmentKey?: string;
  } = {},
): PdfFigureCropFreshness {
  if (!cache) return { ok: false, reason: "missing" };
  if (!Array.isArray(cache.entries)) return { ok: false, reason: "invalid" };
  if (cache.version !== PDF_FIGURE_CROP_CACHE_VERSION) {
    return { ok: false, reason: "version" };
  }
  if (cache.algorithmVersion !== PDF_FIGURE_CROP_ALGORITHM_VERSION) {
    return { ok: false, reason: "algorithm" };
  }
  if (cache.manifestHash !== buildPdfFigureCropManifestHash(params.manifest)) {
    return { ok: false, reason: "manifest" };
  }
  const contextItemId = positiveIntOrZero(params.paperContext?.contextItemId);
  if (
    contextItemId &&
    !pdfFigureCropCacheIsForAttachment(cache, {
      id: contextItemId,
      key: params.attachmentKey,
    })
  ) {
    return { ok: false, reason: "attachment" };
  }
  // Do not hard-reject on pdfFingerprint mismatch here. The fingerprint
  // includes display metadata such as title/attachmentTitle, which can drift
  // between extraction and later reads even when the stable attachment id and
  // MinerU manifest still match.
  return { ok: true };
}

export function getPdfFigureCropDirForCacheDir(cacheDir: string): string {
  return joinLocalPath(cacheDir, PDF_FIGURE_CROP_DIR);
}

export function getPdfFigureCropImageDirForCacheDir(cacheDir: string): string {
  return joinLocalPath(getPdfFigureCropDirForCacheDir(cacheDir), "crops");
}

export function getPdfFigureCropCachePathForCacheDir(cacheDir: string): string {
  return joinLocalPath(
    getPdfFigureCropDirForCacheDir(cacheDir),
    PDF_FIGURE_CROP_METADATA_FILE,
  );
}

export async function removePdfFigureCropCacheDir(
  cacheDir: string,
): Promise<void> {
  await removePathQuietly(getPdfFigureCropDirForCacheDir(cacheDir));
}

function slashed(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** A crop path as the index stores it: relative when inside the folder. */
function storedCropPath(cacheDir: string, path: string): string {
  const root = slashed(cacheDir);
  const file = slashed(path);
  return root && file.startsWith(`${root}/`)
    ? file.slice(root.length + 1)
    : path;
}

/**
 * A crop path from an index, as this computer uses it: absolute, and only
 * when it lies inside the folder's own `figure_crops/` folder. An index can
 * come from another computer (MinerU sync), so any other path, or one that
 * climbs out with "..", is refused ("").
 */
export function figureCropPathInFolder(cacheDir: string, path: string): string {
  const text = `${path || ""}`.trim();
  if (!text) return "";
  const root = slashed(cacheDir);
  const file = slashed(text);
  const relative = /^(?:[A-Za-z]:|\/)/.test(file)
    ? file.startsWith(`${root}/`)
      ? file.slice(root.length + 1)
      : ""
    : file;
  const parts = relative.split("/").filter(Boolean);
  if (
    parts.length < 2 ||
    parts[0] !== PDF_FIGURE_CROP_DIR ||
    parts.some((part) => part === "." || part === "..")
  ) {
    return "";
  }
  return joinLocalPath(cacheDir, ...parts);
}

function mapCropPaths(
  cache: PdfFigureCropCache,
  map: (path: string) => string,
): PdfFigureCropCache {
  const figure = <T extends { cropPath?: string }>(entry: T): T =>
    typeof entry?.cropPath === "string" && entry.cropPath
      ? { ...entry, cropPath: map(entry.cropPath) }
      : entry;
  return {
    ...cache,
    entries: cache.entries.map(figure),
    ...(Array.isArray(cache.expectedFigures)
      ? { expectedFigures: cache.expectedFigures.map(figure) }
      : {}),
    ...(Array.isArray(cache.missingFigures)
      ? { missingFigures: cache.missingFigures.map(figure) }
      : {}),
  };
}

export async function readPdfFigureCropCacheFromDir(
  cacheDir: string,
): Promise<PdfFigureCropCache | null> {
  const bytes = await readFileBytes(
    getPdfFigureCropCachePathForCacheDir(cacheDir),
  );
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(
      new TextDecoder("utf-8").decode(bytes),
    ) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<PdfFigureCropCache>;
    if (!Array.isArray(record.entries)) return null;
    return mapCropPaths(record as PdfFigureCropCache, (path) =>
      figureCropPathInFolder(cacheDir, path),
    );
  } catch {
    return null;
  }
}

export async function pdfFigureCropFileExists(path: string): Promise<boolean> {
  const normalized = `${path || ""}`.trim();
  if (!normalized) return false;
  const io = getIOUtils();
  if (io?.exists) {
    try {
      return Boolean(await io.exists(normalized));
    } catch {
      // Fall through to read-based probing.
    }
  }
  const osFile = getOSFile();
  if (osFile?.exists) {
    try {
      return Boolean(await osFile.exists(normalized));
    } catch {
      // Fall through to read-based probing.
    }
  }
  return Boolean(await readFileBytes(normalized));
}

export async function writePdfFigureCropCacheToDir(
  cacheDir: string,
  cache: PdfFigureCropCache,
): Promise<void> {
  await ensureDir(getPdfFigureCropDirForCacheDir(cacheDir));
  const stored = mapCropPaths(cache, (path) => storedCropPath(cacheDir, path));
  await writeFileBytes(
    getPdfFigureCropCachePathForCacheDir(cacheDir),
    new TextEncoder().encode(JSON.stringify(stored)),
  );
}
