/**
 * Sync section for the memory files (user.md, AGENTS.md, library.md).
 *
 * A file that is still empty is not offered, so a new computer never sends
 * blank files over the user's real ones. Changes from another computer are
 * saved through the memory module, so they enter the file's history as
 * "From <computer>"; when two computers edited a file at once, the newer edit
 * stays and the other is kept in the history, where Undo brings it back.
 */
import {
  getMemoryDirectory,
  getMemoryFileChangedAt,
  MEMORY_FILE_IDS,
  readMemoryFile,
  recordMemoryTextFromAnotherComputer,
  writeMemoryFile,
  type MemoryFileId,
} from "../../../utils/memoryFiles";
import type {
  LocalSyncSnapshot,
  SyncChange,
  SyncConflictCopy,
  SyncSection,
  SyncSectionContext,
} from "../syncSection";

function isMemoryFileId(id: string): id is MemoryFileId {
  return (MEMORY_FILE_IDS as readonly string[]).includes(id);
}

export const memorySyncSection: SyncSection = {
  id: "memory",

  async readLocal(): Promise<LocalSyncSnapshot> {
    const directory = getMemoryDirectory();
    const items = new Map();
    if (!directory) return { items, complete: false };
    for (const id of MEMORY_FILE_IDS) {
      const text = await readMemoryFile(id);
      if (!text) continue;
      items.set(id, {
        data: text,
        changedAt: await getMemoryFileChangedAt(id),
      });
    }
    return { items, location: directory, complete: true };
  },

  isValidData(id: string, data: unknown): boolean {
    return isMemoryFileId(id) && typeof data === "string";
  },

  async apply(
    changes: SyncChange[],
    copies: SyncConflictCopy[],
    context: SyncSectionContext,
  ): Promise<void> {
    for (const change of changes) {
      if (!isMemoryFileId(change.id)) continue;
      const text = change.kind === "write" ? String(change.data) : "";
      await writeMemoryFile(
        change.id,
        text,
        "sync",
        context.computerName(change.fromComputer),
      );
    }
    for (const copy of copies) {
      if (!isMemoryFileId(copy.id) || typeof copy.data !== "string") continue;
      // This computer's own losing text is already in the history: saving
      // the winner above recorded it as the text before.
      if (copy.wasLocal) continue;
      await recordMemoryTextFromAnotherComputer(
        copy.id,
        copy.data,
        copy.at,
        context.computerName(copy.computerId),
      );
    }
  },
};
