import { appLogger } from "../../core/logging";
import type {
  AnswerFigureRecipe,
  FigureCropRegion,
} from "../../shared/answerFigureRecipes";
import { joinLocalPath } from "../../utils/localPath";
import {
  getAnswerFigureRenderDir,
  getStandalonePdfFigureCropCacheDirForAttachmentId,
  readPdfFigureCropCacheFromDir,
} from "../../services/pdf/pdfFigureCropCache";
import { getMineruItemDir } from "../../services/mineru/mineruCache";
import { hashTextInWorker } from "../../services/sync/syncWorkerClient";
import {
  contentHashOfFile,
  forgetFileContentHashesForTests,
} from "../../services/fileContentHash";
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
 * 1. a crop on this computer with the same content: in the paper's figure
 *    index (a MinerU package synced from the other computer, or this
 *    computer's own extraction) under the same label and page;
 * 2. else, when this computer's PDF has the same content as the one the
 *    figure was cut from, that one region is cut from it with the plugin's
 *    PDF tools (no figure search, no AI, nothing uploaded) and kept;
 * 3. else the caption stays, with the reason.
 *
 * One figure is worked on at a time in the whole app; asking for one that
 * is already being worked on waits for the same result. Files are read and
 * hashed off the main thread. A figure that could not be shown is looked at
 * again when an answer asks for it after a while (its PDF may have arrived
 * or changed), and, while an answer shows it, every so often. Listeners are
 * told only when a figure's state changed.
 */

type Settled =
  | {
      state: "ready";
      path: string;
      /**
       * For a crop of the paper's figure index: its size and change time
       * when its content was checked. A new extraction writes over that
       * file under the same name, so it is checked again when it changed
       * (a figure this resolver cut is named by what it was cut from, and
       * never changes).
       */
      stamp?: string;
    }
  | { state: Exclude<AnswerFigureUnresolved, "finding">; checkedAt: number };

type Entry = {
  recipe: AnswerFigureRecipe;
  settled?: Settled;
  /** When an answer last asked for this figure. */
  seenAt: number;
};

/** How long a figure that could not be shown waits before a new look. */
const RECHECK_MS = 30_000;
/** A figure no answer asked for in this long is not looked at by the timer. */
const STILL_SHOWN_MS = 5 * 60_000;
/** Figures remembered; the least recently asked for go first. */
const MAX_ENTRIES = 500;
/** Cut figures kept on disk; the oldest go first. */
const MAX_RENDERED_FILES = 300;
/**
 * How long saving or copying an answer waits for its figures: cutting a
 * region is a few seconds at most; past this a figure leaves its caption.
 */
const SETTLE_WAIT_MS = 15_000;

let cutRegion: typeof cropPdfFigureRegion = cropPdfFigureRegion;

const entries = new Map<string, Entry>();
const queue: string[] = [];
let working = false;
/** The figure being worked on now. */
let workingKey: string | null = null;
/** Who waits for a figure to be worked on (settleAnswerFigures). */
const waiters = new Map<string, Array<() => void>>();
/** The entry each figure handed out stands for. */
const figureKeys = new WeakMap<AnswerFigure, string>();
let recheckTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function entryKey(recipe: AnswerFigureRecipe): string {
  return JSON.stringify([
    recipe.figureId,
    recipe.cropHash || "",
    recipe.sourceHash || "",
    recipe.paper?.contextItemId || 0,
    recipe.pageIndex ?? null,
    recipe.crop || null,
  ]);
}

/** Called after a figure's state changed, so the chats showing it redraw. */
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
  const now = Date.now();
  let look = false;
  if (!entry) {
    entry = { recipe, seenAt: now };
    look = true;
  } else {
    entries.delete(key);
    entry.seenAt = now;
    const settled = entry.settled;
    look = Boolean(
      settled &&
      (settled.state === "ready"
        ? // A file stat, off the main thread: see settle.
          settled.stamp !== undefined
        : now - settled.checkedAt >= RECHECK_MS),
    );
  }
  // Most recently asked for last, so the oldest is first to go; a figure
  // an answer still shows is kept, or showing many would never settle.
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) {
    const [oldest, first] = entries.entries().next().value as [string, Entry];
    if (now - first.seenAt < STILL_SHOWN_MS) break;
    entries.delete(oldest);
  }
  if (look) enqueue(key);
  const figure = figureFrom(recipe, entry.settled);
  figureKeys.set(figure, key);
  return figure;
}

function wake(key: string): void {
  const waiting = waiters.get(key);
  if (!waiting) return;
  waiters.delete(key);
  for (const resolve of waiting) resolve();
}

function workedOn(key: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const waiting = waiters.get(key) || [];
    waiting.push(resolve);
    waiters.set(key, waiting);
  });
}

/**
 * The figures of `figures` as they stand once every one of them still
 * waiting to be worked on has been (or after `timeoutMs`). Showing an
 * answer can draw "finding" and redraw later; text saved to a note or
 * copied cannot, so it waits. Nothing blocks while it waits.
 */
export async function settleAnswerFigures(
  figures: AnswerFigureIndex,
  timeoutMs: number = SETTLE_WAIT_MS,
): Promise<AnswerFigureIndex> {
  const pending = new Set<string>();
  for (const figure of figures.values()) {
    const key = figureKeys.get(figure);
    if (key && (key === workingKey || queue.includes(key))) pending.add(key);
  }
  if (pending.size) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([...pending].map(workedOn)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
  // Rebuilt from the figures as they stand now, waited for or not: the
  // index may have been taken earlier (an answer's footer actions), while
  // they were still being found.
  const settled = new Map<string, AnswerFigure>();
  for (const [id, figure] of figures) {
    const key = figureKeys.get(figure);
    const entry = key ? entries.get(key) : undefined;
    if (!key || !entry) {
      settled.set(id, figure);
      continue;
    }
    const now = figureFrom(entry.recipe, entry.settled);
    figureKeys.set(now, key);
    settled.set(id, now);
  }
  return settled;
}

/**
 * answerFiguresForMessage, once the figures it starts working on are
 * done: for text that leaves the chat (a saved note, a copy).
 */
export function settledAnswerFiguresForMessage(
  message: { figureRecipes?: readonly AnswerFigureRecipe[] } | null | undefined,
  conversation: AnswerFigureIndex,
): Promise<AnswerFigureIndex> {
  return settleAnswerFigures(answerFiguresForMessage(message, conversation));
}

function enqueue(key: string): void {
  if (!queue.includes(key)) queue.push(key);
  void drain();
}

function sameState(a: Settled | undefined, b: Settled): boolean {
  if (!a || a.state !== b.state) return false;
  return a.state !== "ready" || a.path === (b as { path: string }).path;
}

async function drain(): Promise<void> {
  if (working) return;
  working = true;
  try {
    for (let key = queue.shift(); key; key = queue.shift()) {
      const entry = entries.get(key);
      if (!entry) {
        wake(key);
        continue;
      }
      workingKey = key;
      let settled: Settled;
      try {
        settled = await settle(entry.recipe, entry.settled);
      } catch (err) {
        appLogger.warn("LLM: could not show an answer figure", err);
        settled = { state: "notFound", checkedAt: Date.now() };
      }
      const changed = !sameState(entry.settled, settled);
      entry.settled = settled;
      workingKey = null;
      wake(key);
      // Each change is shown as soon as it is known, not after the queue.
      if (changed) notify();
    }
  } finally {
    working = false;
    workingKey = null;
  }
  scheduleRecheck();
}

/** Figures that could not be shown are looked at again while still shown. */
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
        Date.now() - entry.settled.checkedAt >= RECHECK_MS
      ) {
        enqueue(key);
      }
    }
    scheduleRecheck();
  }, RECHECK_MS);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return Boolean(path) && (await IOUtils.exists(path));
  } catch {
    return false;
  }
}

function sameLabel(a: string, b: string): boolean {
  const norm = (value: string) =>
    value.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

/**
 * A crop of this figure in the paper's figure index on this computer with
 * the same content.
 */
async function findIndexedCrop(
  recipe: AnswerFigureRecipe,
  attachmentId: number,
): Promise<{ path: string; stamp: string } | null> {
  const cropHash = recipe.cropHash;
  if (!cropHash || !(attachmentId > 0)) return null;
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
      // Taken before the hash: a write after it changes the stamp, and the
      // crop is checked again (settle).
      const stamp = await fileStamp(entry.cropPath);
      if ((await contentHashOfFile(entry.cropPath)) === cropHash) {
        return { path: entry.cropPath, stamp };
      }
    }
  }
  return null;
}

/**
 * Where a figure cut by this resolver is kept: named by what it was cut
 * from (the PDF's content, the page and the region), so a file is only
 * ever reused for the same cut.
 */
async function renderedCropPath(recipe: AnswerFigureRecipe): Promise<string> {
  const inputs = JSON.stringify([
    recipe.sourceHash,
    recipe.pageIndex ?? 0,
    recipe.crop,
  ]);
  return joinLocalPath(
    getAnswerFigureRenderDir(),
    `${await hashTextInWorker(inputs)}.png`,
  );
}

/**
 * Keeps the newest cut figures only. `justCut` is the file just written for
 * a figure being shown: its entry is not ready yet, so it is kept by name.
 */
async function pruneRenderedCrops(justCut: string): Promise<void> {
  const dir = getAnswerFigureRenderDir();
  let children: string[];
  try {
    children = (await IOUtils.getChildren(dir)).filter((path) =>
      path.endsWith(".png"),
    );
  } catch {
    return;
  }
  if (children.length <= MAX_RENDERED_FILES) return;
  const dated: { path: string; at: number }[] = [];
  for (const path of children) {
    try {
      const stat = (await IOUtils.stat(path)) as { lastModified?: number };
      dated.push({ path, at: stat.lastModified || 0 });
    } catch {
      // Gone already.
    }
  }
  dated.sort((a, b) => a.at - b.at);
  // A figure an answer still shows keeps its file; a figure whose file
  // goes is looked for again when an answer next asks for it.
  const now = Date.now();
  const shown = new Set<string>([justCut]);
  for (const entry of entries.values())
    if (entry.settled?.state === "ready" && now - entry.seenAt < STILL_SHOWN_MS)
      shown.add(entry.settled.path);
  const gone = new Set<string>();
  let extra = dated.length - MAX_RENDERED_FILES;
  for (const { path } of dated) {
    if (extra <= 0) break;
    if (shown.has(path)) continue;
    await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => undefined);
    gone.add(path);
    extra--;
  }
  for (const [key, entry] of entries)
    if (entry.settled?.state === "ready" && gone.has(entry.settled.path))
      entries.delete(key);
}

/** A file's size and change time, or "" when it cannot be read. */
async function fileStamp(path: string): Promise<string> {
  try {
    const info = (await IOUtils.stat(path)) as {
      size?: number;
      lastModified?: number;
    };
    return `${info.size ?? ""}:${info.lastModified ?? ""}`;
  } catch {
    return "";
  }
}

/**
 * Finds the figure for a recipe. A crop of the figure index found before
 * (`previous`) is kept while its file is unchanged; once changed, it is
 * looked for again, hash and all.
 */
async function settle(
  recipe: AnswerFigureRecipe,
  previous?: Settled,
): Promise<Settled> {
  if (previous?.state === "ready" && previous.stamp) {
    if ((await fileStamp(previous.path)) === previous.stamp) return previous;
  }
  const now = Date.now();
  const attachmentId = Math.floor(Number(recipe.paper?.contextItemId)) || 0;
  const indexed = await findIndexedCrop(recipe, attachmentId);
  if (indexed) return { state: "ready", ...indexed };
  if (!recipe.sourceHash || !recipe.crop) {
    return { state: "notFound", checkedAt: now };
  }
  const rendered = await renderedCropPath(recipe);
  if (await fileExists(rendered)) return { state: "ready", path: rendered };
  const attachment = attachmentId > 0 ? Zotero.Items.get(attachmentId) : null;
  if (!attachment) return { state: "notFound", checkedAt: now };
  const pdfPath = await attachment.getFilePathAsync?.();
  if (!pdfPath || !(await fileExists(pdfPath))) {
    return { state: "needsPdf", checkedAt: now };
  }
  if ((await contentHashOfFile(pdfPath)) !== recipe.sourceHash) {
    return { state: "notFound", checkedAt: now };
  }
  const crop = await cutRegion({
    pdfPath,
    pageIndex: recipe.pageIndex ?? 0,
    crop: recipe.crop,
  });
  if (!crop?.bytes?.length) return { state: "notFound", checkedAt: now };
  await IOUtils.makeDirectory(getAnswerFigureRenderDir(), {
    ignoreExisting: true,
    createAncestors: true,
  });
  await IOUtils.write(rendered, crop.bytes, { tmpPath: `${rendered}.tmp` });
  await pruneRenderedCrops(rendered);
  return { state: "ready", path: rendered };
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
  for (const key of [...waiters.keys()]) wake(key);
  forgetFileContentHashesForTests();
  if (recheckTimer) clearTimeout(recheckTimer);
  recheckTimer = null;
}

function sameRegion(
  a: FigureCropRegion | undefined,
  b: FigureCropRegion,
): boolean {
  return Boolean(
    a &&
    a.rect.left === b.rect.left &&
    a.rect.top === b.rect.top &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.pageSize.width === b.pageSize.width &&
    a.pageSize.height === b.pageSize.height &&
    a.dpi === b.dpi,
  );
}

/**
 * Whether a local figure shows what a recipe recorded: by the crop's
 * content when the recipe has it; else by what it was cut from (the PDF's
 * content and the page region), as far as the recipe recorded them. The
 * figure ID names only the paper, label and page, so two answers can place
 * one ID with different regions.
 */
function sameContent(local: AnswerFigure, recipe: AnswerFigureRecipe): boolean {
  if (recipe.cropHash) return local.cropHash === recipe.cropHash;
  if (recipe.sourceHash && local.sourceHash !== recipe.sourceHash) return false;
  if (
    recipe.pageIndex !== undefined &&
    local.pageIndex !== undefined &&
    local.pageIndex !== recipe.pageIndex
  )
    return false;
  return !recipe.crop || sameRegion(local.crop, recipe.crop);
}

/**
 * The figures one message can place: the conversation's own (the runs this
 * computer has traces of), except where the message recorded a recipe. A
 * recipe is the answer's own record and wins unless the local figure is the
 * same crop of the same paper. Figure IDs are minted from this computer's
 * item numbers, so another computer's ID can match a figure of a different
 * paper here.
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
    const samePaper =
      Number(local?.paperContext?.contextItemId) ===
      Number(recipe.paper?.contextItemId);
    const sameCrop =
      local && !local.unresolved && samePaper && sameContent(local, recipe);
    if (!sameCrop) {
      figures.set(recipe.figureId, resolveAnswerFigureRecipe(recipe));
    }
  }
  return figures;
}
