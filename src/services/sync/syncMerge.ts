/**
 * The generic part of a sync merge, for one section: bring this computer's
 * records up to date with its data, then decide for every record which
 * version stays, given the versions in other computers' files.
 */
import { computeSHA256Hex } from "../attachmentStorage";
import {
  compareVersions,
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
  SyncSection,
  SyncSectionContext,
} from "./syncSection";

/** JSON with object keys sorted, so equal content gives equal text. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
    .join(",")}}`;
}

export async function hashSyncData(data: unknown): Promise<string> {
  return computeSHA256Hex(new TextEncoder().encode(stableStringify(data)));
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
 * The deletions of the records `ids` the user deleted on this computer, for
 * a section whose deletions are explicit. A record this computer never
 * exported or applied needs none: no other computer has it from here.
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
 * or changed item gets this computer's next counter. In a section whose
 * deletions are found by absence, a known item that is gone becomes a
 * deletion, but only when the snapshot is complete and was read from the
 * same place as before.
 */
export async function refreshLocalRecords(
  section: SyncSection,
  snapshot: LocalSyncSnapshot,
  stored: ReadonlyMap<string, LocalSyncRecord>,
  sameLocation: boolean,
  context: SyncSectionContext,
  now: number,
): Promise<{
  records: Map<string, LocalSyncRecord>;
  changed: LocalSyncRecord[];
}> {
  const self = context.computerId;
  const records = new Map(stored);
  const changed: LocalSyncRecord[] = [];
  for (const [id, item] of snapshot.items) {
    if (section.isWithheld?.(id, context)) continue;
    const hash = await hashSyncData(item.data);
    const known = stored.get(id);
    if (known && !known.deleted && known.hash === hash) continue;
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
          at: item.changedAt ?? now,
          by: self,
          deleted: false,
        };
    records.set(id, record);
    changed.push(record);
  }
  if (section.deletions !== "explicit" && snapshot.complete && sameLocation) {
    for (const [id, known] of stored) {
      if (known.deleted || snapshot.items.has(id)) continue;
      if (snapshot.present?.has(id)) continue;
      if (section.isWithheld?.(id, context)) continue;
      const record = deletionOf(known, self, now);
      records.set(id, record);
      changed.push(record);
    }
  }
  return { records, changed };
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

  const plan: SectionMergePlan = { changes: [], copies: [], records: [] };
  for (const [id, incoming] of incomingById) {
    const known = local.get(id);
    let current: SyncRecord | null = known
      ? {
          id,
          vv: known.vv,
          at: known.at,
          by: known.by,
          ...(known.deleted
            ? { deleted: true as const }
            : { data: localData.get(id) }),
        }
      : null;
    // A known record whose data could not be read (it moved) cannot take
    // part: only versions that include it may replace it.
    const localUnreadable = Boolean(
      known && !known.deleted && !localData.has(id),
    );
    let currentIsLocal = current !== null;
    for (const candidate of incoming) {
      if (!current) {
        current = candidate;
        currentIsLocal = false;
        continue;
      }
      const order = compareVersions(candidate.vv, current.vv);
      if (order === "newer") {
        current = candidate;
        currentIsLocal = false;
      } else if (order === "conflict") {
        const vv = mergeVersions(candidate.vv, current.vv);
        if (candidate.deleted && current.deleted) {
          current = { ...current, vv };
        } else if (candidate.deleted || current.deleted) {
          if (current.deleted) currentIsLocal = false;
          const kept = candidate.deleted ? current : candidate;
          current = { ...kept, vv };
        } else if (currentIsLocal && localUnreadable) {
          current = { ...candidate, vv };
          currentIsLocal = false;
        } else if (section.mergeConflict) {
          const newer = isNewerChange(candidate, current) ? candidate : current;
          current = {
            id,
            vv,
            at: newer.at,
            by: newer.by,
            data: section.mergeConflict(current, candidate, context),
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
    if (known && compareVersions(current.vv, known.vv) === "same") continue;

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
  return plan;
}
