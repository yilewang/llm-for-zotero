/**
 * Sync section for the prompt shortcuts: one record per value, by the
 * shortcut's stable ID, so two computers that change different shortcuts
 * both keep their changes.
 *
 * - `shortcut:<custom id>`           `{label, prompt}`: a shortcut the user made.
 * - `shortcut-prompt:<built-in id>`  the user's prompt for a built-in shortcut.
 * - `shortcut-label:<built-in id>`   the user's label for a built-in shortcut.
 * - `shortcut-hidden:<built-in id>`  `true`: the user removed it from the row.
 * - `shortcut-order`                 the order of the row.
 *
 * These are the paper chat's. The library chat's own row uses the same
 * records with `library-` in front (`library-shortcut:<custom id>`, …), so a
 * plugin from before that row does not know them and leaves them out, instead
 * of adding library shortcuts to its paper chat.
 *
 * A record is deleted only by the user (recordShortcutsDeletedByUser,
 * recordShortcutEditsClearedByUser): a custom shortcut they deleted, an edit
 * they cleared, the shortcuts they reset. A value that is gone for any other
 * reason (an emptied list, a fresh install) leaves the other computers as
 * they are. The order a fresh install writes is offered as dated before any
 * change, so it never replaces another computer's.
 */
import {
  prefChangedAt,
  recordUserDeletion,
} from "../../services/sync/syncEngine";
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncSection,
} from "../../services/sync/syncSection";
import {
  normalizeShortcutOrderForVisibleIds,
  SHORTCUT_LISTS,
  type ShortcutList,
  type ShortcutListKind,
} from "./prefHelpers";
import type { CustomShortcut } from "./types";

const SECTION_ID = "shortcuts";

type BuiltinEdit = "prompt" | "label" | "hidden";
type ShortcutRecord =
  | { list: ShortcutListKind; kind: "order" }
  | { list: ShortcutListKind; kind: "custom"; shortcutId: string }
  | { list: ShortcutListKind; kind: BuiltinEdit; shortcutId: string };

const LIST_KINDS: ShortcutListKind[] = ["paper", "library"];
const LIST_PREFIX: Record<ShortcutListKind, string> = {
  paper: "",
  library: "library-",
};
const BUILTIN_EDITS: BuiltinEdit[] = ["prompt", "label", "hidden"];

const BUILTIN_IDS: Record<ShortcutListKind, ReadonlySet<string>> = {
  paper: new Set(SHORTCUT_LISTS.paper.builtins.map(({ id }) => id)),
  library: new Set(SHORTCUT_LISTS.library.builtins.map(({ id }) => id)),
};

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function orderRecordId(list: ShortcutListKind): string {
  return `${LIST_PREFIX[list]}shortcut-order`;
}

function customRecordId(list: ShortcutListKind, shortcutId: string): string {
  return `${LIST_PREFIX[list]}shortcut:${shortcutId}`;
}

function editRecordId(
  list: ShortcutListKind,
  edit: BuiltinEdit,
  shortcutId: string,
): string {
  return `${LIST_PREFIX[list]}shortcut-${edit}:${shortcutId}`;
}

/** What a record holds; null for one this version does not know. */
function parseRecordId(id: string): ShortcutRecord | null {
  for (const list of LIST_KINDS) {
    if (id === orderRecordId(list)) return { list, kind: "order" };
    for (const edit of BUILTIN_EDITS) {
      const prefix = editRecordId(list, edit, "");
      if (!id.startsWith(prefix)) continue;
      const shortcutId = id.slice(prefix.length);
      return BUILTIN_IDS[list].has(shortcutId)
        ? { list, kind: edit, shortcutId }
        : null;
    }
    const prefix = customRecordId(list, "");
    if (id.startsWith(prefix)) {
      const shortcutId = id.slice(prefix.length);
      const isBuiltin = LIST_KINDS.some((kind) =>
        BUILTIN_IDS[kind].has(shortcutId),
      );
      return isText(shortcutId) && !isBuiltin
        ? { list, kind: "custom", shortcutId }
        : null;
    }
  }
  return null;
}

/**
 * The user deleted these custom shortcuts, or reset these built-in ones:
 * the other computers do the same.
 */
export function recordShortcutsDeletedByUser(
  list: ShortcutListKind,
  shortcutIds: string[],
): void {
  void recordUserDeletion(
    SECTION_ID,
    shortcutIds.flatMap((id) =>
      BUILTIN_IDS[list].has(id)
        ? BUILTIN_EDITS.map((edit) => editRecordId(list, edit, id))
        : [customRecordId(list, id)],
    ),
  );
}

/** The user cleared these edits of a built-in shortcut, or brought it back. */
export function recordShortcutEditsClearedByUser(
  list: ShortcutListKind,
  shortcutId: string,
  edits: BuiltinEdit[],
): void {
  void recordUserDeletion(
    SECTION_ID,
    edits.map((edit) => editRecordId(list, edit, shortcutId)),
  );
}

function readList(
  kind: ShortcutListKind,
  list: ShortcutList,
  items: Map<string, LocalSyncItem>,
): void {
  const prompts = list.getOverrides();
  const labels = list.getLabels();
  const hidden = new Set(list.getDeletedIds());
  const visibleIds: string[] = [];
  for (const { id } of list.builtins) {
    if (isText(prompts[id]))
      items.set(editRecordId(kind, "prompt", id), {
        data: prompts[id],
        changedAt: prefChangedAt(list.prefs.overrides),
      });
    if (isText(labels[id]))
      items.set(editRecordId(kind, "label", id), {
        data: labels[id],
        changedAt: prefChangedAt(list.prefs.labels),
      });
    if (hidden.has(id))
      items.set(editRecordId(kind, "hidden", id), {
        data: true,
        changedAt: prefChangedAt(list.prefs.deleted),
      });
    else visibleIds.push(id);
  }
  for (const shortcut of list.getCustom()) {
    visibleIds.push(shortcut.id);
    items.set(customRecordId(kind, shortcut.id), {
      data: { label: shortcut.label, prompt: shortcut.prompt },
      changedAt: prefChangedAt(list.prefs.custom),
    });
  }
  const order = list.getOrder();
  if (order.length) {
    const natural = normalizeShortcutOrderForVisibleIds([], visibleIds);
    const isNatural =
      order.length === natural.length &&
      order.every((id, index) => id === natural[index]);
    items.set(orderRecordId(kind), {
      data: order,
      changedAt: isNatural ? 0 : prefChangedAt(list.prefs.order),
    });
  }
}

function applyToList(
  list: ShortcutList,
  changes: Array<{ change: SyncChange; record: ShortcutRecord }>,
): void {
  let prompts: Record<string, string> | null = null;
  let labels: Record<string, string> | null = null;
  let hidden: Set<string> | null = null;
  let customs: CustomShortcut[] | null = null;
  let order: string[] | null = null;

  for (const { change, record } of changes) {
    if (record.kind === "order") {
      if (change.kind === "write") order = change.data as string[];
      continue;
    }
    const { shortcutId } = record;
    if (record.kind === "hidden") {
      hidden ??= new Set(list.getDeletedIds());
      if (change.kind === "write") hidden.add(shortcutId);
      else hidden.delete(shortcutId);
      continue;
    }
    if (record.kind !== "custom") {
      const map =
        record.kind === "prompt"
          ? (prompts ??= list.getOverrides())
          : (labels ??= list.getLabels());
      if (change.kind === "write") map[shortcutId] = String(change.data);
      else delete map[shortcutId];
      continue;
    }
    customs ??= list.getCustom();
    const index = customs.findIndex((entry) => entry.id === shortcutId);
    if (change.kind === "delete") {
      if (index >= 0) customs.splice(index, 1);
      continue;
    }
    const data = change.data as { label: string; prompt: string };
    const shortcut = {
      id: shortcutId,
      label: data.label,
      prompt: data.prompt,
    };
    if (index >= 0) customs[index] = shortcut;
    else customs.push(shortcut);
  }

  if (prompts) list.setOverrides(prompts);
  if (labels) list.setLabels(labels);
  if (hidden) list.setDeletedIds([...hidden]);
  if (customs) list.setCustom(customs);
  if (order) list.setOrder(order);
}

export const shortcutsSyncSection: SyncSection = {
  id: SECTION_ID,
  rereadBeforeApply: true,

  async readLocal(): Promise<LocalSyncSnapshot> {
    const items = new Map<string, LocalSyncItem>();
    for (const kind of LIST_KINDS) readList(kind, SHORTCUT_LISTS[kind], items);
    return { items, complete: true };
  },

  isKnownRecord(id: string): boolean {
    return parseRecordId(id) !== null;
  },

  isValidData(id: string, data: unknown): boolean {
    const record = parseRecordId(id);
    if (!record) return false;
    if (record.kind === "order") {
      return Array.isArray(data) && data.every((entry) => isText(entry));
    }
    if (record.kind !== "custom")
      return record.kind === "hidden" ? data === true : isText(data);
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const fields = data as Record<string, unknown>;
    return (
      Object.keys(fields).every((key) => key === "label" || key === "prompt") &&
      isText(fields.label) &&
      isText(fields.prompt)
    );
  },

  async apply(changes: SyncChange[]): Promise<void> {
    const parsed = changes.flatMap((change) => {
      const record = parseRecordId(change.id);
      return record ? [{ change, record }] : [];
    });
    for (const kind of LIST_KINDS)
      applyToList(
        SHORTCUT_LISTS[kind],
        parsed.filter(({ record }) => record.list === kind),
      );
  },
};
