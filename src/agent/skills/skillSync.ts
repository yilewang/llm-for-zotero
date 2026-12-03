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
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncConflictCopy,
  SyncSection,
  SyncSectionContext,
} from "../../services/sync/syncSection";
import { setUserSkills } from "./catalog";
import { NATIVE_SKILL_FILE_NAME } from "./nativeSkillPaths";
import {
  getSkillListing,
  getUserSkillsDir,
  loadUserSkills,
  restoreSkillToDefault,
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

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function folderName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() || path;
}

/** Every file under `folder`, by path relative to it. */
async function readFolderFiles(
  folder: string,
): Promise<Record<string, string>> {
  const io = getIOUtils();
  const files: Record<string, string> = {};
  const walk = async (dir: string, prefix: string) => {
    for (const child of (await io!.getChildren!(dir)).sort()) {
      const name = folderName(child);
      const relative = prefix ? `${prefix}/${name}` : name;
      const info = await io!.stat!(child);
      if (info.type === "directory") await walk(child, relative);
      else {
        const data = await io!.read!(child);
        files[relative] = toBase64(
          data instanceof Uint8Array ? data : new Uint8Array(data),
        );
      }
    }
  };
  await walk(folder, "");
  return files;
}

/** Writes a skill's files into a new folder, which must not exist yet. */
async function writeFolderFiles(
  folder: string,
  files: Record<string, string>,
): Promise<void> {
  const io = getIOUtils()!;
  for (const [relative, content] of Object.entries(files)) {
    const path = joinLocalPath(folder, ...relative.split("/"));
    const parent = path.replace(/[\\/][^\\/]*$/, "");
    await io.makeDirectory!(parent, {
      createAncestors: true,
      ignoreExisting: true,
    });
    await io.write!(path, fromBase64(content));
  }
}

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Replaces a skill folder with new content: the new folder is written aside
 * and moved into place only once complete. The old content was saved in the
 * sync backup before this runs.
 */
async function replaceSkillFolder(
  target: string,
  files: Record<string, string>,
): Promise<void> {
  const io = getIOUtils()!;
  const staging = joinLocalPath(
    target.replace(/[\\/][^\\/]*[\\/][^\\/]*$/, ""),
    `.skill-sync-${uniqueSuffix()}`,
  );
  await writeFolderFiles(staging, files);
  if (await io.exists!(target)) {
    await io.remove!(target, { recursive: true });
  }
  await io.move!(staging, target, { noOverwrite: true });
}

export const skillsSyncSection: SyncSection = {
  id: "skills",

  async readLocal(): Promise<LocalSyncSnapshot> {
    const io = getIOUtils();
    const dir = getUserSkillsDir();
    const items = new Map<string, LocalSyncItem>();
    if (!io?.exists || !io.getChildren || !io.stat || !io.read) {
      return { items, complete: false };
    }
    if (!(await io.exists(dir)))
      return { items, location: dir, complete: false };
    const unedited = new Set(
      (await getSkillListing())
        .filter((entry) => entry.source === "system")
        .map((entry) =>
          folderName(entry.filePath.replace(/[\\/][^\\/]*$/, "")),
        ),
    );
    let complete = true;
    for (const child of await io.getChildren(dir)) {
      const name = folderName(child);
      const skillFile = joinLocalPath(child, NATIVE_SKILL_FILE_NAME);
      if (!SAFE_FOLDER.test(name)) continue;
      try {
        if (!(await io.exists(skillFile))) continue;
        if (unedited.has(name)) {
          items.set(name, { data: { builtin: true }, changedAt: 0 });
          continue;
        }
        const info = await io.stat(skillFile);
        items.set(name, {
          data: { files: await readFolderFiles(child) },
          changedAt: info.lastModified || undefined,
        });
      } catch (err) {
        complete = false;
        appLogger.warn(`LLM sync: could not read skill folder ${name}`, err);
      }
    }
    return { items, location: dir, complete };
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
      paths.every(
        (path) =>
          isSafeRelativePath(path) &&
          typeof files[path] === "string" &&
          /^[A-Za-z0-9+/]*={0,2}$/.test(files[path]),
      )
    );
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
      if (change.kind === "delete") {
        await io.remove!(target, { recursive: true, ignoreAbsent: true });
      } else if ((change.data as BuiltinMarker).builtin) {
        await restoreSkillToDefault(change.id);
      } else {
        await replaceSkillFolder(target, (change.data as SkillFiles).files);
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
