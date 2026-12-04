/**
 * What one kind of synced data (a "section": settings, memory files, skills,
 * chats) gives the sync engine. Each section is written by the code that
 * owns that data and registered at startup (src/hooks.ts), so the engine
 * never reaches into another subsystem.
 *
 * The engine owns everything generic: version vectors, deciding which
 * version wins, backups, validation of incoming files and the file itself.
 * A section only reads its data, checks incoming data, and writes changes.
 */
import type { SyncRecord } from "./syncRecords";

export type LocalSyncItem = {
  /** JSON-safe content. Equal content must serialize the same way. */
  data: unknown;
  /**
   * When the content last changed, if known. Used only for content this
   * computer has never exported, so on a first join an old local copy does
   * not beat a newer copy from another computer. Unknown means "now".
   */
  changedAt?: number;
};

export type LocalSyncSnapshot = {
  items: Map<string, LocalSyncItem>;
  /**
   * Where the data was read from (a folder path, for example). When it
   * differs from the place of the last export, a record that is missing now
   * is not taken as deleted: the data moved, the user did not delete it.
   */
  location?: string;
  /**
   * False when the data could not be read in full. Then nothing missing
   * counts as deleted.
   */
  complete: boolean;
  /**
   * Records that exist here but could not be read now (a chat whose paper
   * is gone, a chat in the middle of a sync write). They are never taken as
   * deleted, and a newer version from another computer replaces them.
   */
  present?: ReadonlySet<string>;
};

export type SyncSectionContext = {
  computerId: string;
  /** The name of a computer, for labels such as "from Office PC". */
  computerName: (computerId: string) => string;
  includeApiKeys: boolean;
};

export type SyncChange =
  | { kind: "write"; id: string; data: unknown; fromComputer: string }
  | { kind: "delete"; id: string; fromComputer: string };

/** A version that lost a conflict; the section keeps it where it can. */
export type SyncConflictCopy = {
  id: string;
  data: unknown;
  computerId: string;
  at: number;
  /** The losing version is the one this computer holds now. */
  wasLocal: boolean;
};

export interface SyncSection {
  /** Lowercase letters, digits and dashes; names the entry in the file. */
  readonly id: string;
  /**
   * Which of the computer's files holds the section: "data" (the default)
   * or "files" for bulky content that rarely changes.
   */
  readonly part?: "data" | "files";
  /**
   * How a deletion arises. "missing" (the default): a record that was here
   * and is gone from a complete snapshot was deleted. "explicit": a record
   * that is gone was not deleted (code resets and empties such data on its
   * own: a fresh install, a migration, a reset to the default); only a
   * deletion the user made, reported with recordUserDeletion, removes it on
   * the other computers.
   */
  readonly deletions?: "missing" | "explicit";
  /** Records the section leaves out now (API keys while that box is off). */
  isWithheld?(id: string, context: SyncSectionContext): boolean;
  readLocal(context: SyncSectionContext): Promise<LocalSyncSnapshot>;
  /** Whether content from another computer may be applied. */
  isValidData(id: string, data: unknown): boolean;
  /**
   * Content for two versions changed on two computers at once. Without it,
   * the newer change wins and the other is passed to apply as a copy.
   */
  mergeConflict?(
    local: SyncRecord,
    incoming: SyncRecord,
    context: SyncSectionContext,
  ): unknown;
  /** Writes the decided changes. Throwing leaves the records unchanged. */
  apply(
    changes: SyncChange[],
    copies: SyncConflictCopy[],
    context: SyncSectionContext,
  ): Promise<void>;
}

/**
 * Thrown by apply when the data changed on this computer after it was read
 * (a reply being written, for example). Nothing of the section is saved and
 * the cycle runs again a little later; it is not shown as a problem.
 */
export class SyncSectionBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncSectionBusyError";
  }
}

const sections = new Map<string, SyncSection>();

export function registerSyncSection(section: SyncSection): () => void {
  if (!/^[a-z][a-z0-9-]*$/.test(section.id)) {
    throw new Error(`Invalid sync section id ${section.id}`);
  }
  sections.set(section.id, section);
  return () => {
    if (sections.get(section.id) === section) sections.delete(section.id);
  };
}

export function getSyncSections(): SyncSection[] {
  return [...sections.values()];
}
