/**
 * Sync section for the memory files (user.md, AGENTS.md, library.md).
 *
 * A file that was always empty is not offered, so a new computer never sends
 * blank files over the user's real ones; emptying a file is an edit and is
 * offered. A file that could not be read is left alone, and changes from
 * other computers wait until it can be read. Changes from another computer are
 * saved through the memory module, so they enter the file's history as
 * "From <computer>"; when two computers edited a file at once, the newer edit
 * stays and the other is kept in the history, where Undo brings it back.
 */
import {
  getMemoryDirectory,
  getMemoryFileChangedAt,
  MEMORY_FILE_IDS,
  readMemoryFileForSync,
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
  rereadBeforeApply: true,

  async readLocal(): Promise<LocalSyncSnapshot> {
    const directory = getMemoryDirectory();
    const items = new Map();
    const present = new Set<string>();
    if (!directory) return { items, complete: false };
    for (const id of MEMORY_FILE_IDS) {
      const file = await readMemoryFileForSync(id);
      if (file === "unreadable") {
        present.add(id);
        continue;
      }
      // Not offered: the others keep their copy, and their next change
      // writes the file here again.
      if (file === "absent") continue;
      if (!file.text && !file.everHadText) continue;
      items.set(id, {
        data: file.text,
        changedAt: await getMemoryFileChangedAt(id),
      });
    }
    return { items, location: directory, complete: true, present };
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
