/**
 * Papers the user took out of a conversation's scope from Task progress, and
 * putting one back ("Undo" on the paper's card).
 *
 * A paper that came with a folder or a tag is excluded from it, and the
 * exclusion on that folder or tag is all Undo needs. A paper added on its own
 * leaves the context bar, so what it was is kept here for the session. Both
 * read the context bar as it is now: a paper the user added again is no
 * longer taken out.
 */
import type { PaperContextRef } from "../../../shared/types";
import {
  paperContextModeOverrides,
  removedPaperContextCache,
  selectedCollectionContextCache,
  selectedPaperContextCache,
  selectedTagContextCache,
  type RemovedPaperContext,
} from "../state";
import { ownerScopedPaperKey } from "../../../shared/paperKey";

const holdsPaper = (ownerId: number, itemId: number) =>
  (selectedPaperContextCache.get(ownerId) || []).some(
    (paper) => paper.itemId === itemId,
  );

/** Keep what `papers` (the context bar's, in order) hold of a removed one. */
export function noteRemovedTaskPaper(
  ownerId: number,
  itemId: number,
  papers: readonly PaperContextRef[],
): void {
  const removed: RemovedPaperContext[] = papers.flatMap((paper, index) => {
    if (paper.itemId !== itemId) return [];
    const sendMode = paperContextModeOverrides.get(
      ownerScopedPaperKey(ownerId, paper),
    );
    return [{ paper, index, ...(sendMode ? { sendMode } : {}) }];
  });
  if (!removed.length) return;
  const known = removedPaperContextCache.get(ownerId) || new Map();
  known.set(itemId, removed);
  removedPaperContextCache.set(ownerId, known);
}

/** The papers that are out of the scope and can be put back. */
export function listRemovedTaskPapers(ownerId: number): number[] {
  const ids = new Set<number>();
  for (const itemId of removedPaperContextCache.get(ownerId)?.keys() || [])
    if (!holdsPaper(ownerId, itemId)) ids.add(itemId);
  for (const ref of [
    ...(selectedCollectionContextCache.get(ownerId) || []),
    ...(selectedTagContextCache.get(ownerId) || []),
  ])
    for (const itemId of ref.excludedItemIds || []) ids.add(itemId);
  return [...ids];
}

/** Put a removed paper back where it was. False when nothing changed. */
export function restoreRemovedTaskPaper(
  ownerId: number,
  itemId: number,
): boolean {
  let changed = false;
  const known = removedPaperContextCache.get(ownerId);
  const removed = known?.get(itemId) || [];
  if (removed.length && !holdsPaper(ownerId, itemId)) {
    const next = [...(selectedPaperContextCache.get(ownerId) || [])];
    for (const { paper, index, sendMode } of removed) {
      next.splice(Math.min(index, next.length), 0, paper);
      if (sendMode)
        paperContextModeOverrides.set(
          ownerScopedPaperKey(ownerId, paper),
          sendMode,
        );
    }
    selectedPaperContextCache.set(ownerId, next);
    changed = true;
  }
  known?.delete(itemId);
  const include = <T extends { excludedItemIds?: number[] }>(ref: T): T => {
    if (!ref.excludedItemIds?.includes(itemId)) return ref;
    changed = true;
    const { excludedItemIds, ...rest } = ref;
    const left = excludedItemIds.filter((id) => id !== itemId);
    return (left.length ? { ...rest, excludedItemIds: left } : rest) as T;
  };
  const collections = selectedCollectionContextCache.get(ownerId);
  if (collections)
    selectedCollectionContextCache.set(ownerId, collections.map(include));
  const tags = selectedTagContextCache.get(ownerId);
  if (tags) selectedTagContextCache.set(ownerId, tags.map(include));
  return changed;
}
