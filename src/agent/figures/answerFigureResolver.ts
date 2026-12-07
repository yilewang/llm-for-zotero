import { appLogger } from "../../core/logging";
import type { AnswerFigureRecipe } from "../../shared/answerFigureRecipes";
import { joinLocalPath } from "../../utils/localPath";
import {
  getAnswerFigureRenderDir,
  getStandalonePdfFigureCropCacheDirForAttachmentId,
  readPdfFigureCropCacheFromDir,
} from "../../services/pdf/pdfFigureCropCache";
import { getMineruItemDir } from "../../services/mineru/mineruCache";
import { sha256Bytes } from "../store/journalRecoveryBlobStore";
import { cropPdfFigureRegion } from "../services/pdfPageService";
import type {
  AnswerFigure,
  AnswerFigureIndex,
  AnswerFigureUnresolved,
} from "./answerFigures";

/**
 * Shows a figure an answer placed on a computer that has no trace of the run
 * that found it (traces stay on the computer that ran the agent). The
 * answer's recipe names the figure, its page region, and both the crop and
 * the source PDF by content. In order:
 *
 * 1. a crop already on this computer with the same content: one this
 *    resolver cut before, or one in the paper's figure index (a MinerU
 *    package synced from the other computer, or this computer's own
 *    extraction) with the same label and page;
 * 2. else, when this computer's PDF has the same content as the one the
 *    figure was cut from, that one region is cut from it (pdftoppm, a
 *    separate program; no figure search, no AI, nothing uploaded);
 * 3. else the caption stays, with the reason.
 *
 * One figure is worked on at a time in the whole app; asking for one that
 * is already being worked on waits for the same result. Results are
 * remembered for the session. A figure waiting for its PDF is looked at
 * again while an answer still shows it.
 */

type Settled =
  | { state: "ready"; path: string }
  | { state: Exclude<AnswerFigureUnresolved, "finding">; checkedAt: number };

type Entry = {
  recipe: AnswerFigureRecipe;
  settled?: Settled;
  /** When an answer last asked for this figure. */
  seenAt: number;
};

/** How long a figure waits before its PDF is looked for again. */
const PDF_RECHECK_MS = 30_000;
/** A figure no answer asked for in this long is no longer rechecked. */
const STILL_SHOWN_MS = 5 * 60_000;

let cutRegion: typeof cropPdfFigureRegion = cropPdfFigureRegion;

const entries = new Map<string, Entry>();
const queue: string[] = [];
let working = false;
let recheckTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

/** Same PDF file, same content: hashed once per file version. */
const pdfHashes = new Map<string, Promise<string>>();
/** Same crop file, same content. */
const cropHashes = new Map<string, Promise<string>>();

function entryKey(recipe: AnswerFigureRecipe): string {
  return [
    recipe.figureId,
    recipe.cropHash || "",
    recipe.sourceHash || "",
    recipe.paper?.contextItemId || 0,
  ].join("|");
}

/** Called after any figure settles, so the chats showing it redraw. */
export function onAnswerFigureResolved(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (err) {
      appLogger.warn("LLM: answer figure listener failed", err);
    }
  }
}

function figureFrom(
  recipe: AnswerFigureRecipe,
  settled: Settled | undefined,
): AnswerFigure {
  const paper = recipe.paper;
  return {
    figureId: recipe.figureId,
    storedPath: settled?.state === "ready" ? settled.path : "",
    mimeType: "image/png",
    title: recipe.label,
    ...(recipe.pageIndex !== undefined ? { pageIndex: recipe.pageIndex } : {}),
    ...(recipe.pageLabel ? { pageLabel: recipe.pageLabel } : {}),
    ...(paper
      ? {
          paperContext: {
            itemId: paper.itemId,
            contextItemId: paper.contextItemId,
            title: paper.title || "",
          },
        }
      : {}),
    ...(recipe.crop ? { crop: recipe.crop } : {}),
    ...(recipe.sourceHash ? { sourceHash: recipe.sourceHash } : {}),
    ...(recipe.cropHash ? { cropHash: recipe.cropHash } : {}),
    ...(settled?.state === "ready"
      ? {}
      : { unresolved: settled?.state || "finding" }),
  };
}

/**
 * The figure for a recipe as this computer can show it now. A figure not
 * settled yet is "finding", and is worked on in the background.
 */
export function resolveAnswerFigureRecipe(
  recipe: AnswerFigureRecipe,
): AnswerFigure {
  const key = entryKey(recipe);
  let entry = entries.get(key);
  if (!entry) {
    entry = { recipe, seenAt: Date.now() };
    entries.set(key, entry);
    enqueue(key);
  } else {
    entry.seenAt = Date.now();
  }
  return figureFrom(recipe, entry.settled);
}

function enqueue(key: string): void {
  if (!queue.includes(key)) queue.push(key);
  void drain();
}

async function drain(): Promise<void> {
  if (working) return;
  working = true;
  let settledAny = false;
  try {
    for (let key = queue.shift(); key; key = queue.shift()) {
      const entry = entries.get(key);
      if (!entry) continue;
      try {
        entry.settled = await settle(entry.recipe);
      } catch (err) {
        appLogger.warn("LLM: could not show an answer figure", err);
        entry.settled = { state: "notFound", checkedAt: Date.now() };
      }
      settledAny = true;
    }
  } finally {
    working = false;
  }
  if (settledAny) notify();
  scheduleRecheck();
}

/** Figures waiting for their PDF are looked at again while still shown. */
function scheduleRecheck(): void {
  if (recheckTimer) return;
  const waiting = () =>
    [...entries.entries()].filter(
      ([, entry]) =>
        entry.settled?.state === "needsPdf" &&
        Date.now() - entry.seenAt < STILL_SHOWN_MS,
    );
  if (!waiting().length) return;
  recheckTimer = setTimeout(() => {
    recheckTimer = null;
    for (const [key, entry] of waiting()) {
      if (
        entry.settled?.state === "needsPdf" &&
        Date.now() - entry.settled.checkedAt >= PDF_RECHECK_MS
      ) {
        enqueue(key);
      }
    }
    scheduleRecheck();
  }, PDF_RECHECK_MS);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return Boolean(path) && (await IOUtils.exists(path));
  } catch {
    return false;
  }
}

async function contentHashOfFile(
  path: string,
  memo: Map<string, Promise<string>>,
): Promise<string> {
  let stat: { size?: number; lastModified?: number };
  try {
    stat = (await IOUtils.stat(path)) as {
      size?: number;
      lastModified?: number;
    };
  } catch {
    return "";
  }
  const version = `${path}|${stat.size || 0}|${stat.lastModified || 0}`;
  let hash = memo.get(version);
  if (!hash) {
    hash = IOUtils.read(path).then(
      async (bytes) => `sha256:${await sha256Bytes(bytes)}`,
    );
    memo.set(version, hash);
    hash.catch(() => memo.delete(version));
  }
  return hash;
}

function sameLabel(a: string, b: string): boolean {
  const norm = (value: string) =>
    value.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

/** A crop of this figure already on this computer with the same content. */
async function findLocalCrop(
  recipe: AnswerFigureRecipe,
  attachmentId: number,
): Promise<string> {
  const cropHash = recipe.cropHash;
  if (!cropHash) return "";
  const rendered = renderedCropPath(cropHash);
  if (await fileExists(rendered)) return rendered;
  if (!(attachmentId > 0)) return "";
  const folders = [getMineruItemDir(attachmentId)];
  try {
    folders.push(
      getStandalonePdfFigureCropCacheDirForAttachmentId(attachmentId),
    );
  } catch {
    // No data directory: only the MinerU folder is looked at.
  }
  for (const folder of folders) {
    const index = await readPdfFigureCropCacheFromDir(folder);
    for (const entry of index?.entries || []) {
      if (!entry.cropPath || !sameLabel(entry.label, recipe.label)) continue;
      if (
        recipe.pageIndex !== undefined &&
        entry.pageNumber - 1 !== recipe.pageIndex
      ) {
        continue;
      }
      if (!(await fileExists(entry.cropPath))) continue;
      if ((await contentHashOfFile(entry.cropPath, cropHashes)) === cropHash) {
        return entry.cropPath;
      }
    }
  }
  return "";
}

/** Where a figure cut by this resolver is kept: named by the crop's hash. */
function renderedCropPath(cropHash: string): string {
  return joinLocalPath(
    getAnswerFigureRenderDir(),
    `${cropHash.replace(/^sha256:/, "")}.png`,
  );
}

async function settle(recipe: AnswerFigureRecipe): Promise<Settled> {
  const now = Date.now();
  const attachmentId = Math.floor(Number(recipe.paper?.contextItemId)) || 0;
  const local = await findLocalCrop(recipe, attachmentId);
  if (local) return { state: "ready", path: local };
  if (!recipe.sourceHash || !recipe.crop || !recipe.cropHash) {
    return { state: "notFound", checkedAt: now };
  }
  const attachment = attachmentId > 0 ? Zotero.Items.get(attachmentId) : null;
  if (!attachment) return { state: "notFound", checkedAt: now };
  const pdfPath = await attachment.getFilePathAsync?.();
  if (!pdfPath || !(await fileExists(pdfPath))) {
    return { state: "needsPdf", checkedAt: now };
  }
  if ((await contentHashOfFile(pdfPath, pdfHashes)) !== recipe.sourceHash) {
    return { state: "notFound", checkedAt: now };
  }
  const crop = await cutRegion({
    pdfPath,
    pageIndex: recipe.pageIndex ?? 0,
    crop: recipe.crop,
  });
  if (!crop?.bytes?.length) return { state: "notFound", checkedAt: now };
  const path = renderedCropPath(recipe.cropHash);
  await IOUtils.makeDirectory(getAnswerFigureRenderDir(), {
    ignoreExisting: true,
    createAncestors: true,
  });
  await IOUtils.write(path, crop.bytes, { tmpPath: `${path}.tmp` });
  return { state: "ready", path };
}

/**
 * Forgets every result and, with `cutter`, cuts regions with it instead of
 * pdftoppm; for tests, which have no PDF tools.
 */
export function resetAnswerFigureResolverForTests(
  cutter?: typeof cropPdfFigureRegion,
): void {
  cutRegion = cutter || cropPdfFigureRegion;
  entries.clear();
  queue.length = 0;
  pdfHashes.clear();
  cropHashes.clear();
  if (recheckTimer) clearTimeout(recheckTimer);
  recheckTimer = null;
}

/**
 * The figures one message can place: the conversation's own (the runs this
 * computer has traces of), with the message's recipes taking precedence
 * where they name a different crop. Figure IDs are minted from this
 * computer's item numbers, so another computer's ID can match a figure of a
 * different paper here; the recipe's content hash tells them apart.
 */
export function answerFiguresForMessage(
  message: { figureRecipes?: readonly AnswerFigureRecipe[] } | null | undefined,
  conversation: AnswerFigureIndex,
): AnswerFigureIndex {
  const recipes = message?.figureRecipes;
  if (!recipes?.length) return conversation;
  const figures = new Map(conversation);
  for (const recipe of recipes) {
    const local = conversation.get(recipe.figureId);
    const sameCrop =
      local &&
      !local.unresolved &&
      (!recipe.cropHash ||
        !local.cropHash ||
        local.cropHash === recipe.cropHash);
    if (!sameCrop) {
      figures.set(recipe.figureId, resolveAnswerFigureRecipe(recipe));
    }
  }
  return figures;
}
