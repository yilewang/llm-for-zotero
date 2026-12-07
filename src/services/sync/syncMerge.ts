/**
 * The generic part of a sync merge, for one section: bring this computer's
 * records up to date with its data, then decide for every record which
 * version stays, given the versions in other computers' files.
 */
import { computeSHA256Hex } from "../attachmentStorage";
import { yieldWhenBusy } from "../../utils/mainThreadTurns";
import { hashTextInWorker } from "./syncWorkerClient";
import {
  compareVersions,
  differsAtSameVersion,
  isNewerChange,
  mergeVersions,
  type LocalSyncRecord,
  type SyncRecord,
  type VersionVector,
} from "./syncRecords";
import type {
  LocalSyncSnapshot,
  SyncChange,
  SyncConflictCopy,
  SyncMergeResult,
  SyncSection,
  SyncSectionContext,
} from "./syncSection";

type StringifyFrame =
  | { list: unknown[]; next: number }
  | { entries: Array<[string, unknown]>; next: number };

/**
 * Texts at least this long (a picture inside a message, a large skill file)
 * stand in the hashed text as their own SHA-256, computed in the sync
 * worker: writing and encoding one of them here would hold the window.
 */
const WORKER_HASHED_TEXT_LENGTH = 1024 * 1024;

/**
 * The text a record's hash is made from: JSON with object keys sorted, so
 * equal content gives equal text, built without recursion so a large value
 * (a chat of thousands of messages) gives Zotero turns on the way. A long
 * text appears as {"$sha256":"<hash of the text>"}.
 */
async function hashedText(value: unknown): Promise<string> {
  const out: string[] = [];
  const stack: StringifyFrame[] = [];
  const open = async (entry: unknown) => {
    if (
      typeof entry === "string" &&
      entry.length >= WORKER_HASHED_TEXT_LENGTH
    ) {
      out.push(`{"$sha256":"${await hashTextInWorker(entry)}"}`);
    } else if (entry === null || typeof entry !== "object") {
      out.push(JSON.stringify(entry) ?? "null");
    } else if (Array.isArray(entry)) {
      out.push("[");
      stack.push({ list: entry, next: 0 });
    } else {
      out.push("{");
      stack.push({
        entries: Object.entries(entry as Record<string, unknown>)
          .filter(([, field]) => field !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        next: 0,
      });
    }
  };
  await open(value);
  let steps = 0;
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if ("list" in frame) {
      if (frame.next >= frame.list.length) {
        out.push("]");
        stack.pop();
        continue;
      }
      if (frame.next > 0) out.push(",");
      await open(frame.list[frame.next++]);
    } else {
      if (frame.next >= frame.entries.length) {
        out.push("}");
        stack.pop();
        continue;
      }
      const [key, field] = frame.entries[frame.next];
      out.push(`${frame.next > 0 ? "," : ""}${JSON.stringify(key)}:`);
      frame.next++;
      await open(field);
    }
    if ((++steps & 1023) === 0) await yieldWhenBusy();
  }
  return out.join("");
}

export async function hashSyncData(data: unknown): Promise<string> {
  return computeSHA256Hex(new TextEncoder().encode(await hashedText(data)));
}

/** A version's counters and content, to tell identical versions apart. */
function contentKey(record: SyncRecord): string {
  const counters = Object.keys(record.vv)
    .sort()
    .map((computer) => `${computer}:${record.vv[computer]}`)
    .join(",");
  return `${counters}|${record.deleted ? "deleted" : record.h || ""}`;
}

function bump(vv: VersionVector, computerId: string): VersionVector {
  return { ...vv, [computerId]: (vv[computerId] || 0) + 1 };
}

/** The deletion of a known record, made on this computer now. */
function deletionOf(
  known: LocalSyncRecord,
  computerId: string,
  now: number,
): LocalSyncRecord {
  return {
    ...known,
    hash: "",
    vv: bump(known.vv, computerId),
    at: now,
    by: computerId,
    deleted: true,
  };
}

/**
 * The deletions of the records `ids` the user deleted on this computer. A
 * record this computer never exported or applied needs none: no other
 * computer has it from here.
 */
export function userDeletionRecords(
  stored: ReadonlyMap<string, LocalSyncRecord>,
  ids: ReadonlyArray<string>,
  computerId: string,
  now: number,
): LocalSyncRecord[] {
  const records: LocalSyncRecord[] = [];
  for (const id of new Set(ids)) {
    const known = stored.get(id);
    if (known && !known.deleted) {
      records.push(deletionOf(known, computerId, now));
    }
  }
  return records;
}

/**
 * Brings the stored records of one section up to date with its data: a new
 * or changed item gets this computer's next counter. A known item that is
 * missing now keeps its record; it was not deleted (see syncSection.ts).
 *
 * `joining`: this computer has never synced the section and other computers
 * have. Its items with no known change time (set before change times were
 * recorded) then count as the oldest possible, so the values the others
 * already share stay, and this computer's are kept in its backup. Otherwise
 * the computer that joins last would win every such item.
 */
export async function refreshLocalRecords(
  section: SyncSection,
  snapshot: LocalSyncSnapshot,
  stored: ReadonlyMap<string, LocalSyncRecord>,
  context: SyncSectionContext,
  now: number,
  joining: boolean,
  moved = false,
): Promise<{
  records: Map<string, LocalSyncRecord>;
  changed: LocalSyncRecord[];
}> {
  const self = context.computerId;
  const records = new Map(stored);
  const changed: LocalSyncRecord[] = [];
  for (const [id, item] of snapshot.items) {
    if (section.isWithheld?.(id, context)) continue;
    await yieldWhenBusy();
    const hash = item.hash ?? (await hashSyncData(item.data));
    const known = stored.get(id);
    if (known && !known.deleted && known.hash === hash) continue;
    if (moved && known) {
      // Found at the new place with other content: not known to be an edit
      // made after any version recorded here (a seeded default, an older
      // copy). Its version carries only this computer's next counter, so
      // every other computer's version meets it as a conflict, decided by
      // its own change time (an unknown time counts as the oldest), in
      // whichever cycle that version arrives.
      const record: LocalSyncRecord = {
        ...known,
        hash,
        vv: { [self]: (known.vv[self] || 0) + 1 },
        at: item.changedAt ?? 0,
        by: self,
        deleted: false,
      };
      records.set(id, record);
      changed.push(record);
      continue;
    }
    const record: LocalSyncRecord = known
      ? {
          ...known,
          hash,
          vv: bump(known.vv, self),
          // When the user made the change, if the section knows it; never
          // earlier than the version it replaces.
          at: Math.max(item.changedAt || now, known.at),
          by: self,
          deleted: false,
        }
      : {
          section: section.id,
          id,
          hash,
          vv: { [self]: 1 },
          at: item.changedAt ?? (joining ? 0 : now),
          by: self,
          deleted: false,
        };
    records.set(id, record);
    changed.push(record);
  }
  return { records, changed };
}

/**
 * The records to merge against when the section's data moved (its location
 * changed) and was read in full: what is missing at the new place is
 * forgotten, so the other computers' copies are taken as new and come back,
 * as for a computer that joins.
 */
export function recordsAfterMove(
  records: ReadonlyMap<string, LocalSyncRecord>,
  snapshot: LocalSyncSnapshot,
): Map<string, LocalSyncRecord> {
  const kept = new Map(records);
  if (!snapshot.complete) return kept;
  for (const [id, record] of records) {
    if (record.deleted) continue;
    if (snapshot.items.has(id) || snapshot.present?.has(id)) continue;
    kept.delete(id);
  }
  return kept;
}

export type PeerRecords = {
  computerId: string;
  records: ReadonlyArray<SyncRecord>;
};

export type SectionMergePlan = {
  changes: SyncChange[];
  copies: SyncConflictCopy[];
  /** Records to store once the changes are applied. */
  records: LocalSyncRecord[];
  /**
   * Incoming records left for a later cycle, because their data exists
   * here but cannot be read now (LocalSyncSnapshot.present).
   */
  waiting: Set<string>;
};

/**
 * Decides, for every record, the version this computer should hold.
 * A version that includes another replaces it; two versions changed on two
 * computers at once are merged by the section, or the newer change wins and
 * the other is kept as a copy. A change beats a deletion made at the same
 * time, so nothing is lost to a conflict.
 */
export async function planSectionMerge(
  section: SyncSection,
  local: ReadonlyMap<string, LocalSyncRecord>,
  localData: ReadonlyMap<string, unknown>,
  unreadable: ReadonlySet<string>,
  peers: ReadonlyArray<PeerRecords>,
  context: SyncSectionContext,
): Promise<SectionMergePlan> {
  const incomingById = new Map<string, SyncRecord[]>();
  for (const peer of [...peers].sort((a, b) =>
    a.computerId < b.computerId ? -1 : 1,
  )) {
    for (const record of peer.records) {
      if (section.isWithheld?.(record.id, context)) continue;
      const list = incomingById.get(record.id) || [];
      list.push(record);
      incomingById.set(record.id, list);
    }
  }

  const plan: SectionMergePlan = {
    changes: [],
    copies: [],
    records: [],
    waiting: new Set(),
  };
  // Records the merges made besides the merged ones, by ID, with the
  // computer whose change gave them.
  const spawned = new Map<string, { data: unknown; by: string }>();
  const addSpawned = async (
    result: SyncMergeResult,
    by: string,
  ): Promise<void> => {
    for (const made of result.spawned || []) {
      const known = spawned.get(made.id);
      if (!known) {
        spawned.set(made.id, { data: made.data, by });
        continue;
      }
      // The same record made twice in one plan: both merged.
      const both = await section.mergeConflict!(
        { id: made.id, vv: {}, at: 0, by: known.by, data: known.data },
        { id: made.id, vv: {}, at: 0, by, data: made.data },
        context,
      );
      spawned.set(made.id, { data: both.data, by });
      await addSpawned({ data: null, spawned: both.spawned }, by);
    }
  };
  records: for (const [id, incoming] of incomingById) {
    await yieldWhenBusy();
    // Data here that cannot be read now is never replaced unseen: it may
    // hold changes this computer has not recorded yet.
    if (unreadable.has(id)) {
      plan.waiting.add(id);
      continue;
    }
    const known = local.get(id);
    let current: SyncRecord | null = known
      ? {
          id,
          vv: known.vv,
          at: known.at,
          by: known.by,
          ...(known.deleted
            ? { deleted: true as const }
            : { data: localData.get(id), h: known.hash }),
        }
      : null;
    // A known record whose data is missing here (it moved, or a sync
    // write was interrupted) has no content to keep: another version wins.
    const localMissing = Boolean(known && !known.deleted && !localData.has(id));
    let currentIsLocal = current !== null;
    // Versions with the same counters but other content (a copied profile
    // changed it under one computer ID) already decided in this merge: the
    // same version passed on by a third computer is no new conflict.
    const decidedAtSameVersion = new Set<string>();
    let decidedSameVersion = false;
    // What this record's merges made besides it, added once it is decided.
    const madeHere: Array<{ result: SyncMergeResult; by: string }> = [];
    for (const candidate of incoming) {
      if (!current) {
        current = candidate;
        currentIsLocal = false;
        continue;
      }
      let order = compareVersions(candidate.vv, current.vv);
      if (
        order === "same" &&
        !decidedAtSameVersion.has(contentKey(candidate)) &&
        (differsAtSameVersion(candidate, current) ||
          // A version merged here from two of them has no hash of its own:
          // any other version at those counters is a third.
          (decidedSameVersion && !current.h && !candidate.deleted))
      ) {
        order = "conflict";
        decidedSameVersion = true;
        decidedAtSameVersion.add(contentKey(candidate));
        decidedAtSameVersion.add(contentKey(current));
      }
      if (order === "newer") {
        current = candidate;
        currentIsLocal = false;
      } else if (order === "conflict") {
        const vv = mergeVersions(candidate.vv, current.vv);
        if (currentIsLocal && localMissing) {
          // No local content to keep: the other version, even a deletion.
          current = { ...candidate, vv };
          currentIsLocal = false;
        } else if (
          !candidate.deleted &&
          !current.deleted &&
          candidate.h &&
          candidate.h === current.h
        ) {
          // The same content changed on two computers: nothing to keep.
          // The later change gives the time, on every computer alike.
          const newer = isNewerChange(candidate, current) ? candidate : current;
          current = { ...current, vv, at: newer.at, by: newer.by };
        } else if (candidate.deleted && current.deleted) {
          current = { ...current, vv };
        } else if (candidate.deleted || current.deleted) {
          if (current.deleted) currentIsLocal = false;
          const [kept, deletion] = candidate.deleted
            ? [current, candidate]
            : [candidate, current];
          current = { ...kept, vv };
          if (section.keepDeleted) {
            current.data = section.keepDeleted(kept, deletion, context);
            delete current.h;
            currentIsLocal = false;
          }
        } else if (section.mergeConflict) {
          const newer = isNewerChange(candidate, current) ? candidate : current;
          const result = await section.mergeConflict(
            current,
            candidate,
            context,
          );
          // A record it makes that cannot be read here now would be
          // written unseen: the whole merge waits for a later cycle.
          if (result.spawned?.some((made) => unreadable.has(made.id))) {
            plan.waiting.add(id);
            continue records;
          }
          madeHere.push({ result, by: newer.by });
          current = {
            id,
            vv,
            at: newer.at,
            by: newer.by,
            data: result.data,
          };
          currentIsLocal = false;
        } else {
          const candidateWins = isNewerChange(candidate, current);
          const [winner, loser] = candidateWins
            ? [candidate, current]
            : [current, candidate];
          plan.copies.push({
            id,
            data: loser.data,
            computerId: loser.by,
            at: loser.at,
            wasLocal: candidateWins && currentIsLocal,
          });
          current = { ...winner, vv };
          if (candidateWins) currentIsLocal = false;
        }
      }
    }
    if (!current) continue;
    for (const made of madeHere) await addSpawned(made.result, made.by);
    if (decidedSameVersion) {
      // The decision carries this computer's next counter, so it replaces
      // both versions everywhere and is never made again.
      current = { ...current, vv: bump(current.vv, context.computerId) };
    }
    if (
      known &&
      currentIsLocal &&
      compareVersions(current.vv, known.vv) === "same"
    ) {
      continue;
    }

    const hash = current.deleted ? "" : await hashSyncData(current.data);
    plan.records.push({
      section: section.id,
      id,
      hash,
      vv: current.vv,
      at: current.at,
      by: current.by,
      deleted: Boolean(current.deleted),
    });
    if (current.deleted) {
      if (known && !known.deleted && localData.has(id)) {
        plan.changes.push({ kind: "delete", id, fromComputer: current.by });
      }
    } else if (!known || known.deleted || known.hash !== hash) {
      plan.changes.push({
        kind: "write",
        id,
        data: current.data,
        fromComputer: current.by,
      });
    }
  }
  for (const [id, made] of spawned) {
    const decided =
      plan.records.find((record) => record.id === id) || local.get(id);
    let data: unknown = made.data;
    if (decided?.deleted) {
      // Its ID was deleted: kept only if the section says the deletion did
      // not cover it.
      const deletion: SyncRecord = {
        id,
        vv: decided.vv,
        at: decided.at,
        by: decided.by,
        deleted: true,
      };
      const kept = section.spawnAfterDeletion?.(data, deletion, context);
      if (kept === null || kept === undefined) continue;
      data = kept;
    }
    plan.changes.push({ kind: "merge", id, data, fromComputer: made.by });
  }
  return plan;
}
