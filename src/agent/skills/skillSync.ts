/**
 * Sync section for skills: the user's own skills and the built-in skills the
 * user edited, each a whole folder (`.agents/skills/<folder>/...`).
 *
 * An unedited built-in travels only as a marker, so restoring a built-in to
 * its default on one computer restores it on the others, while a new
 * computer's untouched built-ins never beat the user's edits (their change
 * time counts as the oldest possible).
 *
 * When two computers changed a skill at once, the newer change stays and the
 * other is kept in `.agents/skill-conflicts/`, outside the skills folder, so
 * it is never loaded as a second copy of the skill.
 */
import { appLogger } from "../../core/logging";
import { getIOUtils } from "../../utils/geckoFs";
import { joinLocalPath } from "../../utils/localPath";
import { hashSyncData } from "../../services/sync/syncMerge";
import {
  checkBase64InWorker,
  readFileBase64InWorker,
  writeFileBase64InWorker,
} from "../../services/sync/syncWorkerClient";
import {
  SyncSectionBusyError,
  type LocalSyncItem,
  type LocalSyncSnapshot,
  type SyncChange,
  type SyncConflictCopy,
  type SyncSection,
  type SyncSectionContext,
} from "../../services/sync/syncSection";
import { setUserSkills } from "./catalog";
import { NATIVE_SKILL_FILE_NAME } from "./nativeSkillPaths";
import {
  builtinSkillText,
  getSkillListing,
  getUserSkillsDir,
  loadUserSkills,
  noteSkillRestoredToDefault,
} from "./userSkills";

type SkillFiles = { files: Record<string, string> };
type BuiltinMarker = { builtin: true };

const SAFE_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/;

function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;
  return path
    .split("/")
    .every(
      (part) => part && part !== "." && part !== ".." && !part.includes(":"),
    );
}

/**
 * Whether two of the paths differ only in letter case: on a computer whose
 * disk ignores case (macOS, Windows by default) one would overwrite the
 * other.
 */
function hasCaseClash(paths: ReadonlyArray<string>): boolean {
  return new Set(paths.map((path) => path.toLowerCase())).size !== paths.length;
}

function folderName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path;
}

type FolderRead = { files: Record<string, string>; hash: string };

/**
 * The last read of each skill folder, by path, with the size and change time
 * of every file in it. A folder whose files all kept theirs is not read
 * again: a skill may carry large files, and the sync looks every cycle.
 */
const folderReads = new Map<string, FolderRead & { stamp: string }>();

type FolderEntry = { relative: string; path: string; stamp: string };

/**
 * Every file under `folder` with its path relative to it, a stamp made of
 * every file's path, size and change time (equal stamps, same content),
 * and when anything in it last changed: the newest change time of the
 * folder, its subfolders and its files (a removed file changes its
 * folder's time).
 */
async function listFolder(
  folder: string,
): Promise<{ entries: FolderEntry[]; stamp: string; changedAt: number }> {
  const io = getIOUtils();
  const entries: FolderEntry[] = [];
  let changedAt = (await io!.stat!(folder)).lastModified || 0;
  const walk = async (dir: string, prefix: string) => {
    for (const child of (await io!.getChildren!(dir)).sort()) {
      const name = folderName(child);
      const relative = prefix ? `${prefix}/${name}` : name;
      const info = await io!.stat!(child);
      changedAt = Math.max(changedAt, info.lastModified || 0);
      if (info.type === "directory") await walk(child, relative);
      else {
        entries.push({
          relative,
          path: child,
          stamp: `${relative}:${info.size}:${info.lastModified}`,
        });
      }
    }
  };
  await walk(folder, "");
  return {
    entries,
    stamp: entries.map((entry) => entry.stamp).join("\n"),
    changedAt,
  };
}

/**
 * The stamp (listFolder) of each skill folder as the last read found it, by
 * folder name: a folder is replaced or removed only while it still has it.
 */
const readStamps = new Map<string, string>();

/** Every file under `folder`, by path relative to it, and their hash. */
async function readFolderFiles(folder: string): Promise<FolderRead> {
  const { entries, stamp } = await listFolder(folder);
  const known = folderReads.get(folder);
  if (known?.stamp === stamp) return known;
  // Base64 in the worker: encoding a large file here would hold the window.
  const files: Record<string, string> = {};
  for (const entry of entries) {
    const content = await readFileBase64InWorker(entry.path);
    if (content === null) throw new Error(`could not read ${entry.relative}`);
    files[entry.relative] = content;
  }
  const read = { files, hash: await hashSyncData({ files }) };
  folderReads.set(folder, { ...read, stamp });
  return read;
}

/** "#!" as the start of base64: a script, run as a program. */
const SCRIPT_START = "IyE";

/**
 * The permissions a written skill file gets, or null to leave the new
 * file's own. A skill records only its files' bytes, so permissions do not
 * travel: a file this computer already had keeps its own (an update does
 * not take away a helper's execute permission), and a new file starting
 * with "#!" is made executable where it is readable. Windows has no
 * execute permission to keep.
 */
async function writtenFilePermissions(
  path: string,
  content: string,
  previous: string | null,
): Promise<number | null> {
  if (Zotero.isWin) return null;
  const io = getIOUtils()!;
  if (previous && (await io.exists!(previous))) {
    const kept = (await io.stat!(previous)).permissions;
    if (typeof kept === "number") return kept;
  }
  if (!content.startsWith(SCRIPT_START)) return null;
  const own = (await io.stat!(path)).permissions;
  return typeof own === "number" ? own | ((own & 0o444) >> 2) : null;
}

/**
 * Writes a skill's files into a new folder, which must not exist yet. A
 * file that `previous` (the folder it replaces) holds keeps its
 * permissions (writtenFilePermissions).
 */
async function writeFolderFiles(
  folder: string,
  files: Record<string, string>,
  previous: string | null = null,
): Promise<void> {
  const io = getIOUtils()!;
  for (const [relative, content] of Object.entries(files)) {
    const parts = relative.split("/");
    const path = joinLocalPath(folder, ...parts);
    const parent = path.replace(/[\\/][^\\/]*$/, "");
    await io.makeDirectory!(parent, {
      createAncestors: true,
      ignoreExisting: true,
    });
    if (!(await writeFileBase64InWorker(path, content))) {
      throw new Error(`skill file ${relative} is not valid base64`);
    }
    const permissions = await writtenFilePermissions(
      path,
      content,
      previous ? joinLocalPath(previous, ...parts) : null,
    );
    if (permissions !== null) await io.setPermissions!(path, permissions);
  }
}

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Hidden folders a swap uses next to the skills folder (same disk, not
 * listed as skills): `.skill-sync-new~<id>~…` holds a new folder being
 * written, `.skill-sync-old~<id>~…` the old one while it is replaced.
 * Skill IDs never contain "~" (SAFE_FOLDER).
 */
const SWAP_FOLDER = /^\.skill-sync-(new|old)~(.+)~[^~]+$/;

function swapPath(target: string, kind: "new" | "old", id: string): string {
  return joinLocalPath(
    target.replace(/[\\/][^\\/]*[\\/][^\\/]*$/, ""),
    `.skill-sync-${kind}~${id}~${uniqueSuffix()}`,
  );
}

/**
 * Keeps a skill folder that cannot go back to its place (something made
 * the folder again meanwhile) as a conflict copy, where the user sees it.
 */
async function keepAsConflictCopy(folder: string, id: string): Promise<void> {
  const io = getIOUtils()!;
  const conflicts = joinLocalPath(
    getUserSkillsDir().replace(/[\\/][^\\/]*$/, ""),
    "skill-conflicts",
  );
  const kept = joinLocalPath(
    conflicts,
    `${id} (changed while syncing) ${uniqueSuffix()}`,
  );
  try {
    await io.makeDirectory!(conflicts, {
      createAncestors: true,
      ignoreExisting: true,
    });
    await io.move!(folder, kept, { noOverwrite: true });
    appLogger.warn(`LLM sync: skill ${id} kept as a conflict copy in ${kept}`);
  } catch (err) {
    appLogger.warn(`LLM sync: skill ${id} is kept in ${folder}`, err);
  }
}

/**
 * Moves a folder to a path that must be free. A folder made at that path
 * meanwhile is never merged into: IOUtils would move this one inside it,
 * which is found and undone here. Resolves false when the path was taken.
 */
async function moveToFreePath(from: string, to: string): Promise<boolean> {
  const io = getIOUtils()!;
  if (await io.exists!(to)) return false;
  try {
    await io.move!(from, to, { noOverwrite: true });
  } catch {
    return false;
  }
  const nested = joinLocalPath(to, folderName(from));
  if (await io.exists!(nested)) {
    await io.move!(nested, from, { noOverwrite: true });
    return false;
  }
  return true;
}

/** Returns a folder moved aside to its place, or keeps it as a copy. */
async function putBack(aside: string, target: string, id: string) {
  if (!(await moveToFreePath(aside, target).catch(() => false))) {
    await keepAsConflictCopy(aside, id);
  }
}

/**
 * Moves a skill folder aside, in one rename, and checks the moved folder
 * against this cycle's read: after the rename no edit can reach it, so what
 * is checked is what gets replaced. Returns where it went (null when there
 * was no folder). A folder changed since the read is moved back and the
 * sync waits (SyncSectionBusyError): the merge and the backup were made
 * from that read.
 */
async function takeFolderAside(
  name: string,
  target: string,
): Promise<string | null> {
  const io = getIOUtils()!;
  const expected = readStamps.get(name) ?? null;
  if (!(await io.exists!(target))) {
    if (expected !== null) {
      throw new SyncSectionBusyError(`Skill ${name} changed meanwhile`);
    }
    return null;
  }
  if (expected === null) {
    throw new SyncSectionBusyError(`Skill ${name} changed meanwhile`);
  }
  const aside = swapPath(target, "old", name);
  await io.move!(target, aside);
  let same = false;
  try {
    same = (await listFolder(aside)).stamp === expected;
  } finally {
    if (!same) await putBack(aside, target, name);
  }
  if (!same) throw new SyncSectionBusyError(`Skill ${name} changed meanwhile`);
  return aside;
}

/**
 * Replaces (or, with null, removes) a skill folder, only while it is still
 * as this cycle read it. The new folder is written aside first and moved
 * into place once complete; the old one is deleted only after that. Its
 * content was saved in the sync backup before this runs. A swap cut short
 * (Zotero quit, an error) is finished or undone by finishInterruptedSwaps.
 */
async function swapSkillFolder(
  name: string,
  target: string,
  files: Record<string, string> | null,
): Promise<void> {
  const io = getIOUtils()!;
  const staging = files ? swapPath(target, "new", name) : null;
  try {
    if (staging) await writeFolderFiles(staging, files!, target);
    const aside = await takeFolderAside(name, target);
    if (staging && !(await moveToFreePath(staging, target))) {
      // Something made the folder again meanwhile: keep the old one.
      if (aside) await putBack(aside, target, name);
      throw new SyncSectionBusyError(`Skill ${name} changed meanwhile`);
    }
    if (aside) await io.remove!(aside, { recursive: true, ignoreAbsent: true });
  } finally {
    if (staging) {
      await io.remove!(staging, { recursive: true, ignoreAbsent: true });
    }
  }
}

/**
 * Finishes swaps cut short: an old folder whose skill folder is gone goes
 * back to its place (the change is applied again from the other computer's
 * file); one whose place is taken again is kept as a conflict copy, since
 * it may hold the only copy of an edit; a half-written new folder is
 * deleted.
 */
async function finishInterruptedSwaps(skillsDir: string): Promise<void> {
  const io = getIOUtils()!;
  const parent = skillsDir.replace(/[\\/][^\\/]*$/, "");
  let children: string[];
  try {
    children = await io.getChildren!(parent);
  } catch {
    return;
  }
  for (const child of children) {
    const match = SWAP_FOLDER.exec(folderName(child));
    if (!match) continue;
    const [, kind, id] = match;
    try {
      if (kind === "new") {
        await io.remove!(child, { recursive: true, ignoreAbsent: true });
      } else {
        await putBack(child, joinLocalPath(skillsDir, id), id);
      }
    } catch (err) {
      appLogger.warn(
        `LLM sync: could not finish an interrupted skill swap`,
        err,
      );
    }
  }
  // A move cut short after IOUtils nested it inside a skill folder made
  // meanwhile (moveToFreePath undoes that, unless Zotero quit first).
  let skills: string[] = [];
  try {
    if (await io.exists!(skillsDir)) skills = await io.getChildren!(skillsDir);
  } catch {
    return;
  }
  for (const skill of skills) {
    let inner: string[];
    try {
      inner = await io.getChildren!(skill);
    } catch {
      continue;
    }
    for (const child of inner) {
      const match = SWAP_FOLDER.exec(folderName(child));
      if (!match) continue;
      try {
        if (match[1] === "new") {
          await io.remove!(child, { recursive: true, ignoreAbsent: true });
        } else {
          await keepAsConflictCopy(child, match[2]);
        }
      } catch (err) {
        appLogger.warn(
          `LLM sync: could not finish an interrupted skill swap`,
          err,
        );
      }
    }
  }
}

/** A built-in skill's folder as shipped: SKILL.md only, as base64. */
function shippedFolderFiles(id: string): Record<string, string> | null {
  const text = builtinSkillText(id);
  if (text === null) return null;
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { [NATIVE_SKILL_FILE_NAME]: btoa(binary) };
}

/** Whether a skill folder holds only SKILL.md, with exactly `shipped`. */
async function isShippedFolder(
  folder: string,
  skillFile: string,
  shipped: string,
): Promise<boolean> {
  const io = getIOUtils()!;
  const children = await io.getChildren!(folder);
  if (
    children.length !== 1 ||
    folderName(children[0]) !== NATIVE_SKILL_FILE_NAME
  ) {
    return false;
  }
  const bytes = await io.read!(skillFile);
  return new TextDecoder("utf-8").decode(bytes) === shipped;
}

export const skillsSyncSection: SyncSection = {
  id: "skills",
  rereadBeforeApply: true,

  async readLocal(): Promise<LocalSyncSnapshot> {
    const io = getIOUtils();
    const dir = getUserSkillsDir();
    const items = new Map<string, LocalSyncItem>();
    if (!io?.exists || !io.getChildren || !io.stat || !io.read) {
      return { items, complete: false };
    }
    await finishInterruptedSwaps(dir);
    // No folder: no skills here. The other computers keep theirs, and a
    // moved folder brings them back (see LocalSyncSnapshot.location).
    if (!(await io.exists(dir)))
      return { items, location: dir, complete: true };
    // A built-in skill travels as a marker only while its folder holds
    // nothing but the shipped SKILL.md, word for word: any other edit (its
    // settings at the top, an added file) is the user's and travels, and is
    // backed up, as files.
    const unedited = new Map<string, string>();
    for (const entry of await getSkillListing()) {
      if (entry.source !== "system") continue;
      const text = builtinSkillText(entry.id);
      if (text !== null) {
        unedited.set(
          folderName(entry.filePath.replace(/[\\/][^\\/]*$/, "")),
          text,
        );
      }
    }
    // A folder without its SKILL.md (being edited, damaged) or that could
    // not be read is kept as it is: changes from elsewhere wait for it.
    const present = new Set<string>();
    readStamps.clear();
    for (const child of await io.getChildren(dir)) {
      const name = folderName(child);
      const skillFile = joinLocalPath(child, NATIVE_SKILL_FILE_NAME);
      if (!SAFE_FOLDER.test(name)) continue;
      try {
        const listed = await listFolder(child);
        readStamps.set(name, listed.stamp);
        if (!(await io.exists(skillFile))) {
          present.add(name);
          continue;
        }
        const shipped = unedited.get(name);
        if (
          shipped !== undefined &&
          (await isShippedFolder(child, skillFile, shipped))
        ) {
          items.set(name, { data: { builtin: true }, changedAt: 0 });
          continue;
        }
        const read = await readFolderFiles(child);
        // Kept here only when another computer would refuse it (file
        // names differing only in case, a name with ":"): sent, it would
        // mark this computer's whole file damaged there.
        if (!skillsSyncSection.isValidData(name, { files: read.files })) {
          present.add(name);
          appLogger.warn(
            `LLM sync: skill folder ${name} has file names another computer cannot hold; not synced`,
          );
          continue;
        }
        items.set(name, {
          data: { files: read.files },
          hash: read.hash,
          // Any file of the skill may be the edit, not only SKILL.md.
          changedAt: listed.changedAt || undefined,
        });
      } catch (err) {
        present.add(name);
        appLogger.warn(`LLM sync: could not read skill folder ${name}`, err);
      }
    }
    return { items, location: dir, complete: true, present };
  },

  isValidData(id: string, data: unknown): boolean {
    if (!SAFE_FOLDER.test(id) || !data || typeof data !== "object") {
      return false;
    }
    if ((data as BuiltinMarker).builtin === true) return true;
    const files = (data as SkillFiles).files;
    if (!files || typeof files !== "object" || Array.isArray(files)) {
      return false;
    }
    const paths = Object.keys(files);
    return (
      paths.includes(NATIVE_SKILL_FILE_NAME) &&
      !hasCaseClash(paths) &&
      paths.every(
        (path) =>
          isSafeRelativePath(path) &&
          typeof files[path] === "string" &&
          // The characters are checked by checkData, in the worker:
          // scanning a large file's text here would hold the window.
          files[path].length % 4 === 0,
      )
    );
  },

  async checkData(_id: string, data: unknown): Promise<boolean> {
    if ((data as BuiltinMarker).builtin === true) return true;
    return checkBase64InWorker(Object.values((data as SkillFiles).files));
  },

  async apply(
    changes: SyncChange[],
    copies: SyncConflictCopy[],
    context: SyncSectionContext,
  ): Promise<void> {
    const io = getIOUtils()!;
    const dir = getUserSkillsDir();
    await io.makeDirectory!(dir, {
      createAncestors: true,
      ignoreExisting: true,
    });
    for (const change of changes) {
      const target = joinLocalPath(dir, change.id);
      // An edit made since the read is never overwritten (swapSkillFolder).
      if (change.kind === "delete") {
        await swapSkillFolder(change.id, target, null);
      } else if ((change.data as BuiltinMarker).builtin) {
        const files = shippedFolderFiles(change.id);
        if (!files) {
          // A built-in skill of another plugin version: nothing to reset to.
          appLogger.warn(`LLM sync: no built-in skill ${change.id} here`);
          continue;
        }
        await swapSkillFolder(change.id, target, files);
        noteSkillRestoredToDefault(change.id);
      } else {
        await swapSkillFolder(
          change.id,
          target,
          (change.data as SkillFiles).files,
        );
      }
    }
    for (const copy of copies) {
      const files = (copy.data as SkillFiles | undefined)?.files;
      if (!files) continue;
      const from = context
        .computerName(copy.computerId)
        .replace(/[\\/:]/g, "-");
      const conflictFolder = joinLocalPath(
        dir.replace(/[\\/][^\\/]*$/, ""),
        "skill-conflicts",
        `${copy.id} (from ${from}, ${new Date(copy.at).toISOString().slice(0, 10)}) ${uniqueSuffix()}`,
      );
      await writeFolderFiles(conflictFolder, files);
    }
    setUserSkills(await loadUserSkills());
  },
};
