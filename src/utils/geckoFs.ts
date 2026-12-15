/**
 * Shared Gecko file-system helpers: IOUtils first, OS.File as the fallback.
 *
 * The getters read the globals on every call and never cache them, because
 * unit tests swap `globalThis.IOUtils` and `globalThis.OS` per test, often
 * with partial stubs. Every helper therefore probes each method before use.
 *
 * Only the copies that behaved identically were moved here. Modules whose
 * helpers differ (throwing readers, fall-through readers, other coercions,
 * other error handling) keep their own private versions.
 */

import { getLocalParentPath } from "./localPath";

export type GeckoIOUtils = {
  exists?: (path: string) => Promise<boolean>;
  read?: (path: string) => Promise<Uint8Array | ArrayBuffer>;
  write?: (
    path: string,
    data: Uint8Array,
    options?: { tmpPath?: string },
  ) => Promise<unknown>;
  makeDirectory?: (
    path: string,
    options?: { createAncestors?: boolean; ignoreExisting?: boolean },
  ) => Promise<void>;
  remove?: (
    path: string,
    options?: { recursive?: boolean; ignoreAbsent?: boolean },
  ) => Promise<void>;
  getChildren?: (path: string) => Promise<string[]>;
  copy?: (
    sourcePath: string,
    destPath: string,
    options?: { recursive?: boolean; noOverwrite?: boolean },
  ) => Promise<void>;
  move?: (
    sourcePath: string,
    destPath: string,
    options?: { noOverwrite?: boolean },
  ) => Promise<void>;
  stat?: (path: string) => Promise<{
    size?: number;
    type?: string;
    lastModified?: number;
    creationTime?: number;
    /** The Unix mode bits (Windows: the read-only flag only). */
    permissions?: number;
  }>;
  setPermissions?: (path: string, permissions: number) => Promise<void>;
};

export type GeckoOSFile = {
  exists?: (path: string) => Promise<boolean>;
  read?: (path: string) => Promise<Uint8Array | ArrayBuffer>;
  writeAtomic?: (
    path: string,
    data: Uint8Array,
    options?: { tmpPath?: string },
  ) => Promise<void>;
  makeDir?: (
    path: string,
    options?: { from?: string; ignoreExisting?: boolean },
  ) => Promise<void>;
  remove?: (
    path: string,
    options?: { ignoreAbsent?: boolean },
  ) => Promise<void>;
  removeDir?: (
    path: string,
    options?: { ignoreAbsent?: boolean; ignorePermissions?: boolean },
  ) => Promise<void>;
  copy?: (sourcePath: string, destPath: string) => Promise<void>;
  setPermissions?: (
    path: string,
    options: { unixMode?: number },
  ) => Promise<void>;
};

/** Reads `globalThis.IOUtils` on every call. */
export function getIOUtils(): GeckoIOUtils | undefined {
  return (globalThis as unknown as { IOUtils?: GeckoIOUtils }).IOUtils;
}

/** Reads `globalThis.OS.File` on every call. */
export function getOSFile(): GeckoOSFile | undefined {
  return (globalThis as { OS?: { File?: GeckoOSFile } }).OS?.File;
}

/**
 * The path with every symbolic link resolved (`realpath`), or null when it
 * does not exist or Gecko cannot resolve it.
 */
export function resolveRealPath(path: string): string | null {
  try {
    const components = (
      globalThis as {
        Components?: {
          classes?: Record<
            string,
            {
              createInstance?: (type: unknown) => {
                initWithPath: (path: string) => void;
                exists: () => boolean;
                normalize: () => void;
                path: string;
              };
            }
          >;
          interfaces?: { nsIFile?: unknown };
        };
      }
    ).Components;
    const file = components?.classes?.[
      "@mozilla.org/file/local;1"
    ]?.createInstance?.(components.interfaces?.nsIFile);
    if (!file) return null;
    file.initWithPath(path);
    if (!file.exists()) return null;
    file.normalize();
    return typeof file.path === "string" ? file.path : null;
  } catch {
    return null;
  }
}

/** True when the path exists; false on any API error or when no API exists. */
export async function pathExists(path: string): Promise<boolean> {
  const io = getIOUtils();
  if (io?.exists) {
    try {
      return Boolean(await io.exists(path));
    } catch {
      return false;
    }
  }
  const osFile = getOSFile();
  if (osFile?.exists) {
    try {
      return Boolean(await osFile.exists(path));
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Reads a file as bytes. Returns null on a read error or when no API exists.
 * An IOUtils error does not fall through to OS.File.
 */
export async function readFileBytes(path: string): Promise<Uint8Array | null> {
  const io = getIOUtils();
  if (io?.read) {
    try {
      const data = await io.read(path);
      return data instanceof Uint8Array
        ? data
        : new Uint8Array(data as ArrayBuffer);
    } catch {
      return null;
    }
  }
  const osFile = getOSFile();
  if (osFile?.read) {
    try {
      const data = await osFile.read(path);
      return data instanceof Uint8Array
        ? data
        : new Uint8Array(data as ArrayBuffer);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Writes bytes to a file. Write errors propagate.
 * With `atomic`, the file is written beside the target and renamed into place.
 * Returns false, without writing, when no API exists.
 */
export async function writeFileBytes(
  path: string,
  bytes: Uint8Array,
  options?: { atomic?: boolean },
): Promise<boolean> {
  const io = getIOUtils();
  if (io?.write) {
    // With a tmpPath, IOUtils writes the temp file and renames it into place,
    // so a failed write never leaves a half-written file at `path`.
    if (options?.atomic)
      await io.write(path, bytes, { tmpPath: `${path}.tmp` });
    else await io.write(path, bytes);
    return true;
  }
  const osFile = getOSFile();
  if (osFile?.writeAtomic) {
    await osFile.writeAtomic(path, bytes);
    return true;
  }
  return false;
}

/**
 * Creates a directory and its ancestors. Errors propagate.
 * The OS.File fallback passes no `from` option.
 * Returns false when no API exists.
 */
export async function ensureDir(path: string): Promise<boolean> {
  const io = getIOUtils();
  if (io?.makeDirectory) {
    await io.makeDirectory(path, {
      createAncestors: true,
      ignoreExisting: true,
    });
    return true;
  }
  const osFile = getOSFile();
  if (osFile?.makeDir) {
    await osFile.makeDir(path, { ignoreExisting: true });
    return true;
  }
  return false;
}

/**
 * Creates a directory and its ancestors. Errors propagate.
 * The OS.File fallback creates the path from its parent directory.
 * Returns false when no API exists, so callers can raise their own error.
 */
export async function ensureDirFromParent(path: string): Promise<boolean> {
  const io = getIOUtils();
  if (io?.makeDirectory) {
    await io.makeDirectory(path, {
      createAncestors: true,
      ignoreExisting: true,
    });
    return true;
  }
  const osFile = getOSFile();
  if (osFile?.makeDir) {
    await osFile.makeDir(path, {
      from: getLocalParentPath(path),
      ignoreExisting: true,
    });
    return true;
  }
  return false;
}

/**
 * Removes a file or directory tree. Ignores every error and a missing path.
 * OS.File uses `removeDir` when present, else `remove`.
 */
export async function removePathQuietly(path: string): Promise<void> {
  const io = getIOUtils();
  if (io?.remove) {
    try {
      await io.remove(path, { recursive: true, ignoreAbsent: true });
    } catch {
      /* ignore */
    }
    return;
  }
  const osFile = getOSFile();
  if (osFile?.removeDir) {
    try {
      await osFile.removeDir(path, {
        ignoreAbsent: true,
        ignorePermissions: false,
      });
    } catch {
      /* ignore */
    }
  } else if (osFile?.remove) {
    try {
      await osFile.remove(path, { ignoreAbsent: true });
    } catch {
      /* ignore */
    }
  }
}
