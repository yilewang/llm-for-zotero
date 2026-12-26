/**
 * When Task progress shows above the chat box, and what scope a turn covers.
 *
 * It shows only when it has something to show: the papers, folders and
 * tags the context bar holds (in library chat any of them; in a paper chat a
 * folder, a tag or a paper added to its own), or a run's steps, which keep it for
 * the rest of the conversation, or, in library chat, a paper the agent read
 * in depth (with nothing attached the agent chose it, steps or not). A
 * run's steps are what `planSeen` records: a built-in action's, a plan's,
 * Codex's own checklist, or the outcomes a run declares (a long job's paged
 * parts among them), live or finished, rebuilt from history after a
 * restart. A plain question over the whole library that reads no paper in
 * depth adds nothing to show. It never shows in WebChat. Everything here is
 * pure.
 */
import type { TaskPaperScopeContexts } from "../../../agent/context/taskPaperScopeListing";
import type {
  CollectionContextRef,
  PaperContextRef,
  TagContextRef,
} from "../../../shared/types";

/**
 * A paper chat shows Task progress from this many papers, its own included:
 * one paper added to the chat's own is enough.
 */
export const TASK_PROGRESS_PAPER_THRESHOLD = 2;

export type TaskProgressVisibilityInput = {
  conversationKind: "global" | "paper" | "";
  isWebChat: boolean;
  collectionCount: number;
  tagCount: number;
  paperCount: number;
  /**
   * A run's steps were seen in this conversation: an action, a plan, a Codex
   * checklist or a run's outcomes.
   */
  planSeen: boolean;
  /**
   * A paper was read in depth in this conversation (`taskReadInDepth`). In a
   * Library chat with nothing attached the agent chooses its papers, so the
   * papers it reads are what the row has to show, steps or not.
   */
  readInDepth?: boolean;
};

/**
 * Whether the context bar holds something the row lists: in library chat any
 * paper, folder or tag; in a paper chat a folder, a tag or a paper added to
 * its own.
 */
export function taskProgressContextApplies(
  input: Pick<
    TaskProgressVisibilityInput,
    "conversationKind" | "collectionCount" | "tagCount" | "paperCount"
  >,
): boolean {
  if (input.collectionCount > 0 || input.tagCount > 0) return true;
  return input.conversationKind === "global"
    ? input.paperCount > 0
    : input.paperCount >= TASK_PROGRESS_PAPER_THRESHOLD;
}

export function shouldShowTaskProgress(
  input: TaskProgressVisibilityInput,
): boolean {
  if (input.isWebChat) return false;
  if (input.conversationKind !== "global" && input.conversationKind !== "paper")
    return false;
  return (
    input.planSeen ||
    taskProgressContextApplies(input) ||
    (input.conversationKind === "global" && Boolean(input.readInDepth))
  );
}

/** The contexts a user message attached, as the turn scope reads them. */
export type TaskProgressTurnContexts = {
  paperContexts?: readonly PaperContextRef[];
  fullTextPaperContexts?: readonly PaperContextRef[];
  pdfPaperContexts?: readonly PaperContextRef[];
  selectedCollectionContexts?: readonly CollectionContextRef[];
  selectedTagContexts?: readonly TagContextRef[];
};

export type TaskProgressTurnScope = {
  libraryID: number;
  contexts: TaskPaperScopeContexts;
  /** Distinct papers named, the paper chat's own paper included. */
  paperCount: number;
  collectionCount: number;
  tagCount: number;
  /** Folder and tag names, "Drift + Learning"; empty when none. */
  label: string;
  /** Identity of the contexts, stable across re-renders of the same turn. */
  signature: string;
};

/**
 * The scope of a turn: the paper chat's own paper first, then the papers,
 * folders and tags the user message attached. Library chat with nothing
 * attached is the whole library (empty contexts).
 */
export function resolveTaskProgressTurnScope(params: {
  message: TaskProgressTurnContexts | null | undefined;
  conversationKind: "global" | "paper" | "";
  libraryID: number;
  basePaperItemId?: number;
}): TaskProgressTurnScope {
  const message = params.message || {};
  const papers: Array<{ itemId: number; libraryID?: number }> = [];
  const seenPapers = new Set<number>();
  const addPaper = (itemId: unknown, libraryID?: number) => {
    const id = Math.floor(Number(itemId));
    if (!Number.isFinite(id) || id <= 0 || seenPapers.has(id)) return;
    seenPapers.add(id);
    papers.push(libraryID ? { itemId: id, libraryID } : { itemId: id });
  };
  if (params.conversationKind === "paper") {
    addPaper(params.basePaperItemId, params.libraryID);
  }
  for (const list of [
    message.paperContexts,
    message.fullTextPaperContexts,
    message.pdfPaperContexts,
  ]) {
    for (const paper of list || []) addPaper(paper.itemId, paper.libraryID);
  }
  const collections: Array<{ collectionId: number; libraryID?: number }> = [];
  const names: string[] = [];
  const seenCollections = new Set<number>();
  for (const collection of message.selectedCollectionContexts || []) {
    const id = Math.floor(Number(collection.collectionId));
    if (!Number.isFinite(id) || id <= 0 || seenCollections.has(id)) continue;
    seenCollections.add(id);
    collections.push({ collectionId: id, libraryID: collection.libraryID });
    if (collection.name) names.push(collection.name);
  }
  const tags: Array<NonNullable<TaskPaperScopeContexts["tags"]>[number]> = [];
  const seenTags = new Set<string>();
  for (const tag of message.selectedTagContexts || []) {
    const identity = `${tag.scope || ""}\u0000${tag.normalizedName || tag.name}`;
    if (seenTags.has(identity)) continue;
    seenTags.add(identity);
    tags.push({
      name: tag.name,
      normalizedName: tag.normalizedName,
      libraryID: tag.libraryID,
      scope: tag.scope,
      includeAutomatic: tag.includeAutomatic,
    });
    if (tag.name) names.push(`#${tag.name}`);
  }
  const excludedItemIds = [
    ...new Set(
      [
        ...(message.selectedCollectionContexts || []),
        ...(message.selectedTagContexts || []),
      ].flatMap((context) => context.excludedItemIds || []),
    ),
  ].sort((a, b) => a - b);
  const contexts: TaskPaperScopeContexts = {};
  if (excludedItemIds.length) contexts.excludedItemIds = excludedItemIds;
  if (papers.length) contexts.papers = papers;
  if (collections.length) contexts.collections = collections;
  if (tags.length) contexts.tags = tags;
  return {
    libraryID: params.libraryID,
    contexts,
    paperCount: papers.length,
    collectionCount: collections.length,
    tagCount: tags.length,
    label: names.join(" + "),
    signature: JSON.stringify([
      params.libraryID,
      papers.map((paper) => paper.itemId),
      collections.map((collection) => collection.collectionId),
      tags.map((tag) => [
        tag.scope || "",
        tag.normalizedName || tag.name,
        tag.includeAutomatic === true,
      ]),
      excludedItemIds,
    ]),
  };
}
