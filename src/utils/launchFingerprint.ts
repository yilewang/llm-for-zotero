/**
 * The identity of the program a long-lived child process was started from.
 *
 * The plugin keeps agent runtimes (Codex app-server, agy) running for the
 * whole Zotero session. When the user upgrades that program, the old process
 * keeps running, but it starts helper programs from beside its original
 * path, which now belong to the new version. The versions disagree and the
 * runtime breaks (Codex's code-mode host failed every tool call this way).
 * A process pool records the fingerprint at launch and compares it before
 * reusing the process, so an upgraded install gets a fresh process.
 */

import { getIOUtils, resolveRealPath } from "./geckoFs";

export type LaunchFingerprint = {
  /** The paths as launched; each is resolved again when read. */
  paths: string[];
  signature: string;
};

/**
 * Where each launch path leads now (following symbolic links, as a
 * Homebrew upgrade relinks them) and that file's size and times, as one
 * comparable signature. A path that does not stat (a bare command name) is
 * recorded as such. Null when this Gecko has no stat, so nothing is ever
 * reported as changed.
 */
export async function readLaunchFingerprint(
  paths: string[],
): Promise<LaunchFingerprint | null> {
  const io = getIOUtils();
  if (!io?.stat) return null;
  const launchPaths = [
    ...new Set(paths.map((path) => path.trim()).filter(Boolean)),
  ];
  const parts: string[] = [];
  for (const path of launchPaths) {
    const target = resolveRealPath(path) || path;
    try {
      const stat = await io.stat(target);
      parts.push(
        [target, stat.size, stat.lastModified, stat.creationTime].join("|"),
      );
    } catch {
      parts.push(`${target}|absent`);
    }
  }
  return { paths: launchPaths, signature: parts.join("\n") };
}

/** True when a program recorded at launch has changed on disk since. */
export async function hasLaunchFingerprintChanged(
  launched: LaunchFingerprint | null | undefined,
): Promise<boolean> {
  if (!launched) return false;
  const current = await readLaunchFingerprint(launched.paths);
  return current !== null && current.signature !== launched.signature;
}
