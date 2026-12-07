import { hashFileInWorker } from "../services/sync/syncWorkerClient";

/** File versions whose hash is remembered; the oldest go first. */
const MAX_REMEMBERED = 500;

/** A file's content hash per file version (path, size, modification time). */
const remembered = new Map<string, Promise<string>>();

/**
 * "sha256:<hex>" of a file's content, read and hashed off the main thread,
 * or "" when the file cannot be read. A file version is hashed once.
 */
export async function contentHashOfFile(path: string): Promise<string> {
  if (!path) return "";
  let stat: { size?: number; lastModified?: number };
  try {
    stat = (await IOUtils.stat(path)) as {
      size?: number;
      lastModified?: number;
    };
  } catch {
    return "";
  }
  const version = `${path}|${stat.size || 0}|${stat.lastModified || 0}`;
  let hash = remembered.get(version);
  if (!hash) {
    hash = hashFileInWorker(path).then((hex) => (hex ? `sha256:${hex}` : ""));
    remembered.set(version, hash);
    // A file that could not be read is read again next time.
    void hash.then(
      (value) => {
        if (!value) remembered.delete(version);
      },
      () => remembered.delete(version),
    );
    while (remembered.size > MAX_REMEMBERED) {
      remembered.delete(remembered.keys().next().value as string);
    }
  }
  return hash;
}

export function forgetFileContentHashesForTests(): void {
  remembered.clear();
}
