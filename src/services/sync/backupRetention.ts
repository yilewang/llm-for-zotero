/**
 * Which sync backups to keep (gate-decisions.md, "Backups"). A backup is
 * written before a merge changes this computer's data; they are kept by
 * age, count and total size:
 *
 * - the newest KEEP_NEWEST are kept however old, and any younger than
 *   KEEP_DAYS;
 * - all kept backups together stay under MAX_BYTES, the newest first: once
 *   one would go over, it and every older one go;
 * - the newest KEEP_ALWAYS are kept whatever their size, so a restore is
 *   always possible.
 */
export const BACKUP_KEEP_DAYS = 30;
export const BACKUP_KEEP_NEWEST = 20;
export const BACKUP_KEEP_MAX_BYTES = 200 * 1024 * 1024;
export const BACKUP_KEEP_ALWAYS = 3;

export type BackupSize = {
  /** When it was written (ms since 1970). */
  at: number;
  /** Its bytes, with each picture counted for the newest backup naming it. */
  bytes: number;
};

/**
 * `older` newest first, all older than the backup just written (of
 * `newBytes`, always kept). Returns the indexes in `older` to remove.
 */
export function backupsToRemove(
  older: ReadonlyArray<BackupSize>,
  newBytes: number,
  now: number,
): Set<number> {
  const cutoff = now - BACKUP_KEEP_DAYS * 24 * 60 * 60 * 1000;
  const remove = new Set<number>();
  let total = newBytes;
  let overLimit = false;
  for (const [index, backup] of older.entries()) {
    // The new backup holds the first place among the newest.
    const place = index + 1;
    const young = place < BACKUP_KEEP_NEWEST || backup.at >= cutoff;
    if (place >= BACKUP_KEEP_ALWAYS) {
      if (overLimit || !young || total + backup.bytes > BACKUP_KEEP_MAX_BYTES) {
        if (young) overLimit = true;
        remove.add(index);
        continue;
      }
    }
    total += backup.bytes;
  }
  return remove;
}
