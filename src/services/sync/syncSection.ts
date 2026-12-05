/**
 * What one kind of synced data (a "section": settings, memory files, skills,
 * chats) gives the sync engine. Each section is written by the code that
 * owns that data and registered at startup (src/hooks.ts), so the engine
 * never reaches into another subsystem.
 *
 * The engine owns everything generic: version vectors, deciding which
 * version wins, backups, validation of incoming files and the file itself.
 * A section only reads its data, checks incoming data, and writes changes.
 *
 * Deletions are explicit in every section: a record missing from a snapshot
 * was not deleted (it moved, could not be read, or code reset it). Only a
 * deletion the user made, reported with recordUserDeletion, removes a record
 * on the other computers.
 */
import type { SyncRecord } from "./syncRecords";
import type { SyncFileSource } from "./syncWorkerClient";

export type LocalSyncItem = {
  /** JSON-safe content. Equal content must serialize the same way. */
  data: unknown;
  /**
   * When the content last changed, if known. Used only for content this
   * computer has never exported, so on a first join an old local copy does
   * not beat a newer copy from another computer. Unknown means "now".
   */
  changedAt?: number;
  /**
   * hashSyncData(data), when the section has it already; saves hashing
   * large content twice.
   */
  hash?: string;
};

export type LocalSyncSnapshot = {
  items: Map<string, LocalSyncItem>;
  /**
   * Where the data was read from (a folder path, for example). When it
   * differs from the place of the last cycle, the data moved (a moved
   * profile, a new folder setting): this computer joins that section afresh,
   * and the other computers' copies of what is missing here come back.
   */
  location?: string;
  /**
   * False when the data could not be read in full. Then a changed location
   * does not bring the other computers' copies back.
   */
  complete: boolean;
  /**
   * Records that exist here but cannot be read now (a chat whose paper is
   * gone or that is being deleted, a file that could not be read). Changes
   * from other computers to them wait for a cycle that can read them, so
   * nothing here is overwritten unseen and without a backup.
   */
  present?: ReadonlySet<string>;
};

export type SyncSectionContext = {
  computerId: string;
  /** The name of a computer, for labels such as "from Office PC". */
  computerName: (computerId: string) => string;
  includeApiKeys: boolean;
  /**
   * During a cycle: the checked bytes of a file another computer's file
   * carries (sections with fileSource), or null when none carries it.
   * Absent outside a cycle (a backup being restored).
   */
  readIncomingFile?: (id: string) => Promise<Uint8Array | null>;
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
  /** Records the section leaves out now (API keys while that box is off). */
  isWithheld?(id: string, context: SyncSectionContext): boolean;
  readLocal(context: SyncSectionContext): Promise<LocalSyncSnapshot>;
  /**
   * The section's data is quick to read: just before a merge changes it,
   * the engine reads it again, and when what the merge would replace was
   * edited meanwhile it waits for the next cycle. (The chats section checks
   * each chat itself, under the chat's write lock.)
   */
  readonly rereadBeforeApply?: boolean;
  /**
   * For sections whose records each carry one file (chat pictures): where
   * the file of a record is now, including a file applied from another
   * computer during this cycle; null when it is not on this computer. The
   * engine packs it in the worker; the section never reads the bytes.
   * Incoming records of such a section are applied only with their file.
   */
  fileSource?(id: string): Promise<SyncFileSource | null>;
  /**
   * With fileSource: the size a record says its file has. An incoming
   * record is used only when its file arrived whole, with that size.
   */
  fileSize?(data: unknown): number;
  /**
   * The files (records of the section with fileSource) a record's data
   * names. A backup of the record keeps a copy of them, so restoring it
   * never names a picture that is gone.
   */
  fileReferences?(data: unknown): string[];
  /** Lets go of what readLocal kept for the cycle. */
  afterCycle?(): void;
  /**
   * Whether content from another computer may be applied. Quick: it runs
   * on every incoming record. A record that fails it makes its whole file
   * unusable (damaged), unless isKnownRecord says this version does not
   * know that kind of record (then only the record is left out).
   */
  isValidData(id: string, data: unknown): boolean;
  /**
   * For sections whose records a newer plugin may add (settings): false for
   * a kind of record this version does not know (a new setting, a new kind
   * of provider). Without it every record is of a known kind.
   */
  isKnownRecord?(id: string, data: unknown): boolean;
  /**
   * A deeper check of content about to be taken from another computer, too
   * long for isValidData (it may run in the sync worker). Runs only on
   * records newer than this computer's, before anything is applied.
   */
  checkData?(id: string, data: unknown): Promise<boolean>;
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
