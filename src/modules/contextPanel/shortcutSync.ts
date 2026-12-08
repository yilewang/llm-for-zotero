/**
 * Sync section for the paper-chat shortcuts: one record per value, by the
 * shortcut's stable ID, so two computers that change different shortcuts
 * both keep their changes.
 *
 * - `shortcut:<custom id>`           `{label, prompt}`: a shortcut the user made.
 * - `shortcut-prompt:<built-in id>`  the user's prompt for a built-in shortcut.
 * - `shortcut-label:<built-in id>`   the user's label for a built-in shortcut.
 * - `shortcut-hidden:<built-in id>`  `true`: the user removed it from the row.
 * - `shortcut-order`                 the order of the row.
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
import { BUILTIN_SHORTCUT_FILES } from "./constants";
import {
  getCustomShortcuts,
  getDeletedShortcutIds,
  getShortcutLabelOverrides,
  getShortcutOrder,
  getShortcutOverrides,
  normalizeShortcutOrderForVisibleIds,
  setCustomShortcuts,
  setDeletedShortcutIds,
  setShortcutLabelOverrides,
  setShortcutOrder,
  setShortcutOverrides,
} from "./prefHelpers";
import type { CustomShortcut } from "./types";

const SECTION_ID = "shortcuts";
const CUSTOM_ID = "shortcut:";
const PROMPT_ID = "shortcut-prompt:";
const LABEL_ID = "shortcut-label:";
const HIDDEN_ID = "shortcut-hidden:";
const ORDER_ID = "shortcut-order";

type BuiltinEdit = "prompt" | "label" | "hidden";
const BUILTIN_EDIT_IDS: Record<BuiltinEdit, string> = {
  prompt: PROMPT_ID,
  label: LABEL_ID,
  hidden: HIDDEN_ID,
};

const BUILTIN_IDS: ReadonlySet<string> = new Set(
  BUILTIN_SHORTCUT_FILES.map((shortcut) => shortcut.id),
);

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** The built-in shortcut and the edit a record holds, if it holds one. */
function builtinEditOf(
  id: string,
): { shortcutId: string; edit: BuiltinEdit } | null {
  for (const [edit, prefix] of Object.entries(BUILTIN_EDIT_IDS)) {
    if (!id.startsWith(prefix)) continue;
    const shortcutId = id.slice(prefix.length);
    return BUILTIN_IDS.has(shortcutId)
      ? { shortcutId, edit: edit as BuiltinEdit }
      : null;
  }
  return null;
}

function customIdOf(id: string): string | null {
  if (!id.startsWith(CUSTOM_ID)) return null;
  const shortcutId = id.slice(CUSTOM_ID.length);
  return isText(shortcutId) && !BUILTIN_IDS.has(shortcutId) ? shortcutId : null;
}

/**
 * The user deleted these custom shortcuts, or reset these built-in ones:
 * the other computers do the same.
 */
export function recordShortcutsDeletedByUser(shortcutIds: string[]): void {
  void recordUserDeletion(
    SECTION_ID,
    shortcutIds.flatMap((id) =>
      BUILTIN_IDS.has(id)
        ? Object.values(BUILTIN_EDIT_IDS).map((prefix) => `${prefix}${id}`)
        : [`${CUSTOM_ID}${id}`],
    ),
  );
}

/** The user cleared these edits of a built-in shortcut. */
export function recordShortcutEditsClearedByUser(
  shortcutId: string,
  edits: Array<"prompt" | "label">,
): void {
  void recordUserDeletion(
    SECTION_ID,
    edits.map((edit) => `${BUILTIN_EDIT_IDS[edit]}${shortcutId}`),
  );
}

export const shortcutsSyncSection: SyncSection = {
  id: SECTION_ID,
  rereadBeforeApply: true,

  async readLocal(): Promise<LocalSyncSnapshot> {
    const items = new Map<string, LocalSyncItem>();
    const prompts = getShortcutOverrides();
    const labels = getShortcutLabelOverrides();
    const hidden = new Set(getDeletedShortcutIds());
    const visibleIds: string[] = [];
    for (const { id } of BUILTIN_SHORTCUT_FILES) {
      if (isText(prompts[id]))
        items.set(`${PROMPT_ID}${id}`, {
          data: prompts[id],
          changedAt: prefChangedAt("shortcuts"),
        });
      if (isText(labels[id]))
        items.set(`${LABEL_ID}${id}`, {
          data: labels[id],
          changedAt: prefChangedAt("shortcutLabels"),
        });
      if (hidden.has(id))
        items.set(`${HIDDEN_ID}${id}`, {
          data: true,
          changedAt: prefChangedAt("shortcutDeleted"),
        });
      else visibleIds.push(id);
    }
    for (const shortcut of getCustomShortcuts()) {
      visibleIds.push(shortcut.id);
      items.set(`${CUSTOM_ID}${shortcut.id}`, {
        data: { label: shortcut.label, prompt: shortcut.prompt },
        changedAt: prefChangedAt("customShortcuts"),
      });
    }
    const order = getShortcutOrder();
    if (order.length) {
      const natural = normalizeShortcutOrderForVisibleIds([], visibleIds);
      const isNatural =
        order.length === natural.length &&
        order.every((id, index) => id === natural[index]);
      items.set(ORDER_ID, {
        data: order,
        changedAt: isNatural ? 0 : prefChangedAt("shortcutOrder"),
      });
    }
    return { items, complete: true };
  },

  isKnownRecord(id: string): boolean {
    return id === ORDER_ID || Boolean(builtinEditOf(id) || customIdOf(id));
  },

  isValidData(id: string, data: unknown): boolean {
    if (id === ORDER_ID) {
      return Array.isArray(data) && data.every((entry) => isText(entry));
    }
    const builtin = builtinEditOf(id);
    if (builtin)
      return builtin.edit === "hidden" ? data === true : isText(data);
    if (!customIdOf(id)) return false;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const fields = data as Record<string, unknown>;
    return (
      Object.keys(fields).every((key) => key === "label" || key === "prompt") &&
      isText(fields.label) &&
      isText(fields.prompt)
    );
  },

  async apply(changes: SyncChange[]): Promise<void> {
    let prompts: Record<string, string> | null = null;
    let labels: Record<string, string> | null = null;
    let hidden: Set<string> | null = null;
    let customs: CustomShortcut[] | null = null;
    let order: string[] | null = null;

    for (const change of changes) {
      if (change.id === ORDER_ID) {
        if (change.kind === "write") order = change.data as string[];
        continue;
      }
      const builtin = builtinEditOf(change.id);
      if (builtin) {
        const { shortcutId, edit } = builtin;
        if (edit === "hidden") {
          hidden ??= new Set(getDeletedShortcutIds());
          if (change.kind === "write") hidden.add(shortcutId);
          else hidden.delete(shortcutId);
          continue;
        }
        const map =
          edit === "prompt"
            ? (prompts ??= getShortcutOverrides())
            : (labels ??= getShortcutLabelOverrides());
        if (change.kind === "write") map[shortcutId] = String(change.data);
        else delete map[shortcutId];
        continue;
      }
      const shortcutId = customIdOf(change.id);
      if (!shortcutId) continue;
      customs ??= getCustomShortcuts();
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

    if (prompts) setShortcutOverrides(prompts);
    if (labels) setShortcutLabelOverrides(labels);
    if (hidden) setDeletedShortcutIds([...hidden]);
    if (customs) setCustomShortcuts(customs);
    if (order) setShortcutOrder(order);
  },
};
