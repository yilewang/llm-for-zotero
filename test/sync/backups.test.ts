/**
 * Which sync backups stay (src/services/sync/backupRetention.ts): by age,
 * by count and by total size.
 */
import assert from "node:assert/strict";
import {
  BACKUP_KEEP_ALWAYS,
  BACKUP_KEEP_DAYS,
  BACKUP_KEEP_MAX_BYTES,
  BACKUP_KEEP_NEWEST,
  backupsToRemove,
} from "../../src/services/sync/backupRetention";

const DAY = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;
const now = 1_000 * DAY;

describe("sync backups kept", function () {
  it("young backups stay; old ones past the newest twenty go", function () {
    const older = Array.from({ length: 30 }, (_, i) => ({
      at: i < 10 ? now - i * DAY : now - (BACKUP_KEEP_DAYS + i) * DAY,
      bytes: 1024,
    }));
    const removed = backupsToRemove(older, 1024, now);
    // Places 1..19 of the older ones (with the new one, the newest 20)
    // stay; the rest are old and go.
    assert.deepEqual(
      [...removed].sort((a, b) => a - b),
      Array.from({ length: 30 - (BACKUP_KEEP_NEWEST - 1) }, (_, i) => i + 19),
    );
  });

  it("all backups together stay under the size limit, the newest first", function () {
    // Ten young backups of 30 MB: 200 MB holds the new one and five more.
    const older = Array.from({ length: 10 }, (_, i) => ({
      at: now - i * 60_000,
      bytes: 30 * MB,
    }));
    const removed = backupsToRemove(older, 30 * MB, now);
    const kept = older.length - removed.size;
    assert.equal(kept, Math.floor(BACKUP_KEEP_MAX_BYTES / (30 * MB)) - 1);
    // Every removed backup is older than every kept one.
    assert.ok(Math.min(...removed) === kept);
  });

  it("once over the limit, older small backups go too", function () {
    const older = [
      { at: now - 1, bytes: 1 * MB },
      { at: now - 2, bytes: 1 * MB },
      { at: now - 3, bytes: 300 * MB },
      { at: now - 4, bytes: 1 * MB },
    ];
    assert.deepEqual([...backupsToRemove(older, 1 * MB, now)], [2, 3]);
  });

  it("the newest few stay whatever their size", function () {
    const older = Array.from({ length: 5 }, (_, i) => ({
      at: now - i,
      bytes: 500 * MB,
    }));
    const removed = backupsToRemove(older, 500 * MB, now);
    assert.equal(older.length - removed.size, BACKUP_KEEP_ALWAYS - 1);
  });
});
