import { appLogger } from "../core/logging";
import {
  parsePdfWithMineru,
  publishMineruParsedResult,
} from "../services/mineru/mineruParser";
import {
  MineruRateLimitError,
  MineruCancelledError,
  MineruPageLimitError,
} from "../utils/mineruClient";
import { invalidateCachedContextText } from "../services/paperContent/pdfContext";
import {
  setItemProcessing,
  setItemCached,
  setItemFailed,
  getAllProcessingIds,
  clearItemStatus,
  runMineruTaskOnce,
  cancelMineruTaskAndWait,
} from "./mineruProcessingStatus";
import {
  cleanSyncedMineruPackages,
  deleteMineruCacheArtifactsForAttachment,
  ensureMineruRuntimeCacheForAttachment,
  getMineruAvailabilityForAttachment,
  publishMineruCachePackageForAttachment,
  type MineruAvailabilityStatus,
  isPdfAttachment,
} from "../services/mineru/sync";
import { normalizeMineruTagName } from "./mineruTagIndex";
import {
  getMineruParseEligibility,
  updateMineruPdfPageCount,
  type MineruParseExclusionReason,
} from "./mineruParseEligibility";
import {
  buildMineruFilenameMatcher,
  getMineruMaxAutoPages,
  type MineruFilenameMatcher,
} from "../utils/mineruConfig";
import { readLibraryItems } from "../utils/zoteroLibraryItems";
import { getAbortControllerCtor, getPdfAttachments } from "./mineruAutoWatch";

// ── Types ────────────────────────────────────────────────────────────────────

export type MineruBatchState = {
  running: boolean;
  paused: boolean;
  currentItemId: number | null;
  currentItemTitle: string;
  statusMessage: string;
  processedCount: number;
  totalCount: number;
  /** The library `processedCount` and `totalCount` count; null before any run. */
  libraryID: number | null;
  error: string | null;
  rateLimited: boolean;
  /** ID of the last item that failed processing (null if last item succeeded) */
  lastFailedItemId: number | null;
  /** Human-readable reason for the most recent failure (persists across items) */
  lastFailedMessage: string | null;
  /** Number of items that failed during the current batch run */
  failedCount: number;
};

type QueueEntry = {
  parentItemId: number;
  attachmentId: number;
  title: string;
  overrideEligibility: boolean;
};

// ── Singleton state ──────────────────────────────────────────────────────────

const state: MineruBatchState = {
  running: false,
  paused: false,
  currentItemId: null,
  currentItemTitle: "",
  statusMessage: "",
  processedCount: 0,
  totalCount: 0,
  libraryID: null,
  error: null,
  rateLimited: false,
  lastFailedItemId: null,
  lastFailedMessage: null,
  failedCount: 0,
};

let queue: QueueEntry[] = [];
/** The library the queued entries belong to; null while no queue is built. */
let queueLibraryID: number | null = null;
const listeners = new Set<(s: MineruBatchState) => void>();
let currentAbort: AbortController | null = null;

// ── Helpers ──────────────────────────────────────────────────────────────────

function snapshot(): MineruBatchState {
  return { ...state };
}

function notify(): void {
  const s = snapshot();
  for (const fn of listeners) {
    try {
      fn(s);
    } catch {
      /* ignore */
    }
  }
}

function getParentItemForPdf(pdfAtt: Zotero.Item): Zotero.Item | null {
  const parentId = Number(pdfAtt.parentID);
  if (!Number.isFinite(parentId) || parentId <= 0) return null;
  const parentItem = Zotero.Items.get(Math.floor(parentId));
  return parentItem?.isRegularItem?.() ? parentItem : null;
}

type ZoteroTagLike = string | { tag?: unknown; name?: unknown; type?: unknown };

function getItemTagNames(item: Zotero.Item | null | undefined): {
  manual: string[];
  automatic: string[];
} {
  const manual = new Set<string>();
  const automatic = new Set<string>();
  try {
    const tags = (
      item as { getTags?: () => ZoteroTagLike[] } | null
    )?.getTags?.();
    if (!Array.isArray(tags)) return { manual: [], automatic: [] };
    for (const raw of tags) {
      const rawName =
        typeof raw === "string" ? raw : (raw?.tag ?? raw?.name ?? "");
      const name = normalizeMineruTagName(rawName);
      if (!name) continue;
      const type = typeof raw === "string" ? undefined : Number(raw.type);
      if (type === 1) automatic.add(name);
      else manual.add(name);
    }
  } catch {
    /* ignore */
  }
  return {
    manual: [...manual].sort((a, b) => a.localeCompare(b)),
    automatic: [...automatic].sort((a, b) => a.localeCompare(b)),
  };
}

function getCandidateTagNames(
  parentItem: Zotero.Item | null,
  pdfAtt: Zotero.Item,
): { manual: string[]; automatic: string[] } {
  const parentTags = getItemTagNames(parentItem);
  if (parentTags.manual.length > 0 || parentTags.automatic.length > 0) {
    return parentTags;
  }
  return getItemTagNames(pdfAtt);
}

type MineruPdfCandidate = {
  parentItem: Zotero.Item | null;
  pdfAtt: Zotero.Item;
  siblingPdfs: Zotero.Item[];
};

function collectMineruPdfCandidates(
  allItems: Zotero.Item[],
): MineruPdfCandidate[] {
  const candidates: MineruPdfCandidate[] = [];
  const seenAttachmentIds = new Set<number>();
  const addCandidate = (
    parentItem: Zotero.Item | null,
    pdfAtt: Zotero.Item,
    siblingPdfs?: Zotero.Item[],
  ) => {
    if (seenAttachmentIds.has(pdfAtt.id)) return;
    seenAttachmentIds.add(pdfAtt.id);
    candidates.push({
      parentItem,
      pdfAtt,
      siblingPdfs: siblingPdfs?.length ? siblingPdfs : [pdfAtt],
    });
  };

  for (const item of allItems) {
    if (item.isRegularItem?.()) {
      const pdfs = getPdfAttachments(item);
      for (const pdfAtt of pdfs) {
        addCandidate(item, pdfAtt, pdfs);
      }
      continue;
    }

    if (isPdfAttachment(item)) {
      const parentItem = getParentItemForPdf(item);
      addCandidate(
        parentItem,
        item,
        parentItem ? getPdfAttachments(parentItem) : [item],
      );
    }
  }

  return candidates;
}

function getPdfAttachmentDisplayTitle(pdfAtt: Zotero.Item): string {
  return (
    pdfAtt.getField?.("title") ||
    (pdfAtt as unknown as { attachmentFilename?: string }).attachmentFilename ||
    `PDF ${pdfAtt.id}`
  );
}

// ── Queue building ───────────────────────────────────────────────────────────

async function getLibraryPdfCandidates(
  libraryID: number,
): Promise<MineruPdfCandidate[]> {
  return collectMineruPdfCandidates(
    await readLibraryItems(libraryID, { topLevelOnly: true }),
  );
}

/** Queues every PDF of one library that still needs parsing. */
async function buildQueue(libraryID: number): Promise<void> {
  const candidates = await getLibraryPdfCandidates(libraryID);

  // Sort newest-first by dateAdded
  candidates.sort((a, b) => {
    const da =
      a.parentItem?.getField("dateAdded") ||
      a.pdfAtt.getField("dateAdded") ||
      "";
    const db =
      b.parentItem?.getField("dateAdded") ||
      b.pdfAtt.getField("dateAdded") ||
      "";
    return db > da ? 1 : db < da ? -1 : 0;
  });

  // Build queue — skip items already cached or excluded by parse filters
  queue = [];
  let processed = 0;
  let totalEligible = 0;
  const filenameMatcher = buildMineruFilenameMatcher();
  for (const { parentItem, pdfAtt, siblingPdfs } of candidates) {
    const eligibility = await getMineruParseEligibility(parentItem, pdfAtt, {
      filenameMatcher,
    });
    if (eligibility.excluded) continue;
    totalEligible++;
    const availability = await getMineruAvailabilityForAttachment(pdfAtt, {
      validateSyncedPackage: false,
    });
    const cached = availability.status !== "missing";
    const parentTitle =
      parentItem?.getField("title") ||
      getPdfAttachmentDisplayTitle(pdfAtt) ||
      `PDF ${pdfAtt.id}`;
    const title =
      siblingPdfs.length > 1
        ? `${parentTitle} [${getPdfAttachmentDisplayTitle(pdfAtt)}]`
        : parentTitle;
    if (cached) {
      processed++;
    } else {
      queue.push({
        parentItemId: parentItem?.id || pdfAtt.id,
        attachmentId: pdfAtt.id,
        title,
        overrideEligibility: false,
      });
    }
  }

  state.totalCount = totalEligible;
  state.processedCount = processed;
  state.libraryID = libraryID;
  queueLibraryID = libraryID;
  notify();
}

// ── Processing loop ──────────────────────────────────────────────────────────

async function processNext(): Promise<void> {
  if (state.paused || queue.length === 0) {
    state.running = false;
    state.currentItemId = null;
    state.currentItemTitle = "";
    currentAbort = null;
    notify();
    return;
  }

  const entry = queue.shift()!;
  state.currentItemId = entry.attachmentId;
  state.currentItemTitle = entry.title;
  state.statusMessage = `Starting: ${entry.title}`;
  state.error = null;
  notify();

  // Create an AbortController for this item so pause/stop can cancel it
  const AbortCtor = getAbortControllerCtor();
  const abort = AbortCtor ? new AbortCtor() : null;
  currentAbort = abort;

  try {
    const pdfItem = Zotero.Items.get(entry.attachmentId);
    if (!pdfItem) {
      appLogger.debug(
        `MinerU batch: item ${entry.attachmentId} not found, skipping`,
      );
      setItemFailed(entry.attachmentId, "Item not found");
      scheduleNext();
      return;
    }

    const pdfPath = await (
      pdfItem as unknown as { getFilePathAsync?: () => Promise<string | false> }
    ).getFilePathAsync?.();

    if (!pdfPath) {
      appLogger.debug(
        `MinerU batch: no file path for ${entry.attachmentId}, skipping`,
      );
      setItemFailed(entry.attachmentId, "No file path");
      scheduleNext();
      return;
    }

    // A synced result made from this PDF makes the parse unnecessary. The
    // queue's quick check reads no package, so only this restore can prove
    // one by its PDF fingerprint.
    const restored = await ensureMineruRuntimeCacheForAttachment(pdfItem);
    if (restored.status === "restored") {
      setItemCached(entry.attachmentId);
      invalidateCachedContextText(entry.attachmentId);
      state.processedCount++;
      state.lastFailedItemId = null;
      currentAbort = null;
      scheduleNext();
      return;
    }

    let lastProgressStage = "";
    const { value: result } = await runMineruTaskOnce(
      entry.attachmentId,
      async (report, sharedSignal) => {
        setItemProcessing(entry.attachmentId);
        const parsed = await parsePdfWithMineru(
          pdfPath as string,
          report,
          sharedSignal,
          {
            attachmentId: entry.attachmentId,
            ...(entry.overrideEligibility
              ? {}
              : { maxPages: getMineruMaxAutoPages() }),
          },
        );
        if (sharedSignal?.aborted) throw new MineruCancelledError();
        if (!parsed?.mdContent) return parsed;

        await publishMineruParsedResult(pdfItem, parsed, sharedSignal);
        setItemCached(entry.attachmentId);
        void publishMineruCachePackageForAttachment(entry.attachmentId).then(
          (published) => {
            if (published.status === "error") {
              appLogger.warn(
                "LLM: MinerU sync package publish failed",
                published,
              );
            }
          },
        );
        // Flush the stale in-memory text cache so the next query picks up
        // MinerU-quality chunks.
        invalidateCachedContextText(entry.attachmentId);
        return parsed;
      },
      (stage) => {
        lastProgressStage = stage;
        state.statusMessage = stage;
        notify();
      },
      abort?.signal,
    );
    if (result?.mdContent) {
      state.processedCount++;
      state.lastFailedItemId = null;
    } else {
      const failReason = lastProgressStage || "No content returned";
      appLogger.warn(
        `MinerU batch: no content returned for "${entry.title}", skipping`,
      );
      setItemFailed(entry.attachmentId, failReason);
      state.lastFailedItemId = entry.attachmentId;
      state.lastFailedMessage = failReason;
      state.failedCount++;
    }
  } catch (e) {
    if (e instanceof MineruCancelledError) {
      appLogger.debug(`MinerU batch: cancelled "${entry.title}"`);
      setItemFailed(entry.attachmentId, "Cancelled");
      // Put the item back so it can be retried on resume
      queue.unshift(entry);
      state.running = false;
      state.currentItemId = null;
      state.currentItemTitle = "";
      state.statusMessage = "Paused";
      // Signal the UI that this item did NOT succeed — prevents green dot
      state.lastFailedItemId = entry.attachmentId;
      state.lastFailedMessage = "Cancelled";
      currentAbort = null;
      notify();
      return;
    }
    if (e instanceof MineruRateLimitError) {
      state.rateLimited = true;
      state.paused = true;
      state.running = false;
      state.error = e.message || "Daily limit reached. Resume tomorrow.";
      setItemFailed(entry.attachmentId, e.message || "Rate limited");
      state.lastFailedItemId = entry.attachmentId;
      state.lastFailedMessage = e.message || "Daily limit reached";
      state.failedCount++;
      state.currentItemId = null;
      state.currentItemTitle = "";
      // Put entry back at front so it retries next time
      queue.unshift(entry);
      currentAbort = null;
      notify();
      return;
    }
    if (e instanceof MineruPageLimitError) {
      updateMineruPdfPageCount(entry.attachmentId, e.pageCount);
      clearItemStatus(entry.attachmentId);
      state.totalCount--;
      appLogger.debug(`MinerU batch: skipped "${entry.title}" - ${e.message}`);
      currentAbort = null;
      scheduleNext();
      return;
    }
    const errMsg = (e as Error).message || String(e);
    appLogger.warn(`MinerU batch: error processing "${entry.title}":`, e);
    setItemFailed(entry.attachmentId, errMsg);
    state.lastFailedItemId = entry.attachmentId;
    state.lastFailedMessage = errMsg;
    state.failedCount++;
  }

  currentAbort = null;
  scheduleNext();
}

function scheduleNext(): void {
  state.currentItemId = null;
  state.currentItemTitle = "";
  state.statusMessage = "";
  notify();
  setTimeout(() => void processNext(), 500);
}

// ── Public API ───────────────────────────────────────────────────────────────

export function getMineruBatchState(): MineruBatchState {
  return snapshot();
}

/**
 * Parses one library's backlog. A paused run in the same library resumes
 * where it stopped; anything else starts from that library's current backlog.
 */
export async function startBatchProcessing(libraryID: number): Promise<void> {
  if (state.running) return;

  state.paused = false;
  state.rateLimited = false;
  state.error = null;
  state.running = true;
  state.failedCount = 0;
  state.lastFailedMessage = null;
  state.lastFailedItemId = null;
  notify();

  if (queueLibraryID !== libraryID || queue.length === 0) {
    await buildQueue(libraryID);
  }

  if (queue.length === 0) {
    state.running = false;
    notify();
    return;
  }

  void processNext();
}

/**
 * Process only the given attachment IDs (manual selection).
 */
export async function processSelectedItems(
  attachmentIds: number[],
  options: {
    filenameMatcher?: MineruFilenameMatcher;
    overrideEligibility?: boolean;
  } = {},
): Promise<void> {
  if (state.running) return;
  if (attachmentIds.length === 0) return;

  // Build a queue from the selected IDs. Manager-confirmed selections can
  // override parse filters; bulk/filter actions should keep them.
  queue = [];
  // A selection comes from one library's list in the manager.
  queueLibraryID = null;
  const filenameMatcher =
    options.filenameMatcher || buildMineruFilenameMatcher();
  for (const attId of attachmentIds) {
    const pdfItem = Zotero.Items.get(attId);
    if (!pdfItem) continue;
    const parentId = pdfItem.parentID;
    const parentItem = parentId ? Zotero.Items.get(parentId) : null;
    const eligibility = await getMineruParseEligibility(parentItem, pdfItem, {
      filenameMatcher,
    });
    if (eligibility.excluded && !options.overrideEligibility) continue;
    const title = parentItem?.getField?.("title") || `Item ${attId}`;
    queue.push({
      parentItemId: parentId || attId,
      attachmentId: attId,
      title,
      overrideEligibility: options.overrideEligibility === true,
    });
    queueLibraryID ??= pdfItem.libraryID;
  }

  state.libraryID = queueLibraryID;
  state.paused = false;
  state.rateLimited = false;
  state.error = null;
  state.running = true;
  state.totalCount = queue.length;
  state.processedCount = 0;
  state.failedCount = 0;
  state.lastFailedMessage = null;
  state.lastFailedItemId = null;
  notify();

  void processNext();
}

export function pauseBatchProcessing(): void {
  state.paused = true;
  // Abort the in-flight operation so pause takes effect immediately
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  notify();
}

async function resetBatchQueue(libraryID: number): Promise<void> {
  state.paused = true;
  state.running = false;
  state.currentItemId = null;
  state.currentItemTitle = "";
  state.error = null;
  state.rateLimited = false;
  queueLibraryID = null;
  queue = [];
  notify();

  // Rebuild queue to get fresh counts
  await buildQueue(libraryID);
}

/**
 * Deletes the MinerU cache of every PDF in one library: local files, partial
 * progress and the synced packages stored in that library. Other libraries
 * keep theirs.
 */
export async function deleteMineruCacheForLibrary(
  libraryID: number,
): Promise<void> {
  // A run in another library keeps going: none of its PDFs are touched.
  const ownsQueue = queueLibraryID === libraryID;
  if (ownsQueue) pauseBatchProcessing();
  const attachmentIds = (await getLibraryPdfCandidates(libraryID)).map(
    ({ pdfAtt }) => pdfAtt.id,
  );
  const inLibrary = new Set(attachmentIds);
  await Promise.all(
    getAllProcessingIds()
      .filter((id) => inLibrary.has(id))
      .map(cancelMineruTaskAndWait),
  );

  for (const attachmentId of attachmentIds) {
    await deleteMineruCacheArtifactsForAttachment(attachmentId);
    clearItemStatus(attachmentId);
  }
  // Packages whose PDF is gone have no attachment to delete them through.
  await cleanSyncedMineruPackages([libraryID]);
  if (ownsQueue) await resetBatchQueue(libraryID);
}

export async function deleteMineruCacheForItem(itemId: number): Promise<void> {
  await cancelMineruTaskAndWait(itemId);
  await deleteMineruCacheArtifactsForAttachment(itemId);
  clearItemStatus(itemId);
  // If this item's library has a queue, the item has to re-enter it.
  // Simplest approach: reset and rebuild
  if (
    queueLibraryID !== null &&
    Zotero.Items.get(itemId)?.libraryID === queueLibraryID
  ) {
    const wasRunning = state.running;
    await buildQueue(queueLibraryID);
    // Don't auto-resume if it was running — let the user restart
    if (wasRunning && !state.paused) {
      state.running = false;
      notify();
    }
  }
}

export function onBatchStateChange(
  listener: (s: MineruBatchState) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type MineruItemEntry = {
  parentItemId: number;
  attachmentId: number;
  title: string;
  pdfTitle: string;
  firstCreator: string;
  year: string;
  dateAdded: string;
  cached: boolean;
  localCached: boolean;
  syncedPackage: boolean;
  availability: MineruAvailabilityStatus;
  excluded: boolean;
  exclusionReason: MineruParseExclusionReason | null;
  exclusionLabel: string;
  pageCount: number | null;
  libraryID: number;
  collectionIds: number[];
  tags: string[];
  tagsAuto: string[];
};

export type MineruParentGroup = {
  parentItemId: number;
  title: string;
  firstCreator: string;
  year: string;
  dateAdded: string;
  collectionIds: number[];
  children: MineruItemEntry[];
};

export function groupByParent(items: MineruItemEntry[]): MineruParentGroup[] {
  const map = new Map<number, MineruParentGroup>();
  for (const item of items) {
    let group = map.get(item.parentItemId);
    if (!group) {
      group = {
        parentItemId: item.parentItemId,
        title: item.title,
        firstCreator: item.firstCreator,
        year: item.year,
        dateAdded: item.dateAdded,
        collectionIds: item.collectionIds,
        children: [],
      };
      map.set(item.parentItemId, group);
    }
    group.children.push(item);
  }
  return [...map.values()];
}

export type MineruCollectionNode = {
  collectionId: number;
  name: string;
  parentId: number;
  children: MineruCollectionNode[];
};

export type MineruLibraryNode = {
  libraryID: number;
  name: string;
  isGroup: boolean;
  collections: MineruCollectionNode[];
};

/**
 * My Library first, then the group libraries by name. Feeds are left out:
 * they hold no stored PDFs.
 */
function getMineruLibraries(): Array<Omit<MineruLibraryNode, "collections">> {
  return Zotero.Libraries.getAll()
    .filter(
      (library) =>
        library.libraryType === "user" || library.libraryType === "group",
    )
    .map((library) => ({
      libraryID: library.libraryID,
      name: library.name,
      isGroup: library.libraryType === "group",
    }))
    .sort(
      (a, b) =>
        Number(a.isGroup) - Number(b.isGroup) || a.name.localeCompare(b.name),
    );
}

/**
 * Returns every PDF attachment of one library with its MinerU cache status.
 * Used by the manager window to render the items list.
 */
export async function getMineruItemList(
  libraryID: number,
): Promise<MineruItemEntry[]> {
  const results: MineruItemEntry[] = [];
  const filenameMatcher = buildMineruFilenameMatcher();

  for (const { parentItem, pdfAtt } of await getLibraryPdfCandidates(
    libraryID,
  )) {
    try {
      let collectionIds: number[] = [];
      try {
        collectionIds = ((parentItem || pdfAtt).getCollections?.() || [])
          .map((id: unknown) => Number(id))
          .filter((id: number) => Number.isFinite(id) && id > 0);
      } catch {
        /* ignore */
      }
      let parentTitle = parentItem
        ? `Item ${parentItem.id}`
        : getPdfAttachmentDisplayTitle(pdfAtt);
      let firstCreator = "";
      let year = "";
      let dateAdded = "";
      try {
        parentTitle =
          parentItem?.getField("title") ||
          getPdfAttachmentDisplayTitle(pdfAtt) ||
          parentTitle;
      } catch {
        /* ignore */
      }
      try {
        firstCreator = parentItem?.getField("firstCreator") || "";
      } catch {
        /* ignore */
      }
      try {
        year = parentItem?.getField("year") || "";
      } catch {
        /* ignore */
      }
      try {
        dateAdded =
          parentItem?.getField("dateAdded") ||
          pdfAtt.getField("dateAdded") ||
          "";
      } catch {
        /* ignore */
      }
      const availability = await getMineruAvailabilityForAttachment(pdfAtt, {
        validateSyncedPackage: false,
      });
      const cached = availability.status !== "missing";
      const pdfTitle = getPdfAttachmentDisplayTitle(pdfAtt);
      // Keep manager opening cheap. Page-count checks read PDF bytes, so they
      // are deferred to enqueue/processing paths instead of every row load.
      const eligibility = await getMineruParseEligibility(parentItem, pdfAtt, {
        filenameMatcher,
        inspectPageCount: false,
      });
      const tagNames = getCandidateTagNames(parentItem, pdfAtt);
      results.push({
        parentItemId: parentItem?.id || pdfAtt.id,
        attachmentId: pdfAtt.id,
        title: parentTitle,
        pdfTitle,
        firstCreator,
        year,
        dateAdded,
        cached,
        localCached: availability.localCached,
        syncedPackage: availability.syncedPackage,
        availability: availability.status,
        excluded: eligibility.excluded,
        exclusionReason: eligibility.primaryReason,
        exclusionLabel: eligibility.reasonLabel,
        pageCount: eligibility.pageCount,
        libraryID,
        collectionIds,
        tags: tagNames.manual,
        tagsAuto: tagNames.automatic,
      });
    } catch (err) {
      appLogger.warn("LLM MinerU: Failed to process item", pdfAtt?.id, err);
    }
  }

  // Sort newest-first
  results.sort((a, b) =>
    b.dateAdded > a.dateAdded ? 1 : b.dateAdded < a.dateAdded ? -1 : 0,
  );

  return results;
}

/**
 * Returns My Library and the group libraries, each with its collection tree.
 */
export function getMineruLibraryTree(): MineruLibraryNode[] {
  return getMineruLibraries().map((library) => ({
    ...library,
    collections: getLibraryCollectionTree(library.libraryID),
  }));
}

function getLibraryCollectionTree(libraryID: number): MineruCollectionNode[] {
  let collections: Zotero.Collection[];
  try {
    collections = Zotero.Collections.getByLibrary(libraryID, true) || [];
  } catch {
    return [];
  }

  const byId = new Map<number, MineruCollectionNode>();
  for (const col of collections) {
    byId.set(col.id, {
      collectionId: col.id,
      name: col.name || `Collection ${col.id}`,
      parentId:
        Number.isFinite(Number(col.parentID)) && Number(col.parentID) > 0
          ? Math.floor(Number(col.parentID))
          : 0,
      children: [],
    });
  }

  const roots: MineruCollectionNode[] = [];
  for (const node of byId.values()) {
    if (node.parentId > 0 && byId.has(node.parentId)) {
      byId.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Sort children alphabetically
  const sortChildren = (nodes: MineruCollectionNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of nodes) sortChildren(n.children);
  };
  sortChildren(roots);

  return roots;
}
