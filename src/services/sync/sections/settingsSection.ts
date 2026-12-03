/**
 * Sync section for plugin settings and API keys.
 *
 * Only settings classed `synced` or `secret` in prefClassification.ts take
 * part; a setting from another computer that is not one of them is refused.
 * A setting at its default is not offered, so a new computer never sends
 * defaults over the user's choices; setting one back to its default on one
 * computer does the same on the others.
 *
 * Model providers (modelProviderGroups) are split per provider entry:
 * - `provider:<id>`      the entry without its key
 * - `provider-key:<id>`  its API key (a secret)
 * - `provider-order`     the order of the synced entries
 * An entry that only makes sense on this computer (a local Codex program, a
 * local model server) never leaves it, and a GitHub Copilot sign-in token
 * never syncs: on another computer the entry arrives without it.
 */
import { config } from "../../../../package.json";
import {
  getModelProviderGroups,
  setModelProviderGroups,
  type ModelProviderGroup,
} from "../../../utils/modelProviders";
import {
  getZoteroPrefs,
  prefHasUserValue,
  prefKey,
} from "../../../utils/pluginPrefs";
import { PREF_SYNC_CLASSES } from "../prefClassification";
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncSection,
  SyncSectionContext,
} from "../syncSection";

const PROVIDER_GROUPS_PREF = "modelProviderGroups";
const PREF_ID = "pref:";
const PROVIDER_ID = "provider:";
const PROVIDER_KEY_ID = "provider-key:";
const PROVIDER_ORDER_ID = "provider-order";

declare const Services: {
  prefs: {
    getPrefType(name: string): number;
    PREF_STRING: number;
    PREF_INT: number;
    PREF_BOOL: number;
  };
};

function syncedPrefClass(name: string): "synced" | "secret" | null {
  if (name === PROVIDER_GROUPS_PREF) return null;
  const cls = PREF_SYNC_CLASSES[name];
  return cls === "synced" || cls === "secret" ? cls : null;
}

function isLocalAddress(apiBase: string): boolean {
  const text = apiBase.trim();
  if (!text) return false;
  if (!/^https?:\/\//i.test(text)) return true; // a program path
  try {
    const host = new URL(text).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "::1" ||
      host === "0.0.0.0" ||
      /^127\./.test(host)
    );
  } catch {
    return true;
  }
}

/** A provider entry that belongs to this computer only. */
function isDeviceOnlyGroup(group: ModelProviderGroup): boolean {
  if (group.authMode === "codex_app_server") return true;
  if (group.authMode === "webchat" || group.authMode === "codex_auth") {
    return false;
  }
  return isLocalAddress(group.apiBase || "");
}

function groupWithoutKey(group: ModelProviderGroup): Record<string, unknown> {
  const { apiKey: _key, ...rest } = group as ModelProviderGroup & {
    apiKey?: string;
  };
  return rest;
}

/**
 * An empty value says nothing worth sending: the plugin writes "[]" and "{}"
 * on a fresh install, and a fresh computer's empty lists must never replace
 * another computer's real ones. Emptying a list the other computers have
 * still reaches them, as a deletion that resets them to the default.
 */
function isEmptyValue(value: unknown): boolean {
  return typeof value === "string" && ["", "[]", "{}"].includes(value.trim());
}

/**
 * The provider entry a fresh install creates, with no address and no key.
 * Each computer makes its own (with its own random ID), so sending it would
 * leave every computer with one empty provider per computer.
 */
function isUnsetGroup(group: ModelProviderGroup): boolean {
  return (
    group.authMode === "api_key" &&
    !(group.apiBase || "").trim() &&
    !(group.apiKey || "").trim()
  );
}

function hasSyncableKey(group: ModelProviderGroup): boolean {
  return group.authMode === "api_key" && Boolean(group.apiKey);
}

function isSecretId(id: string): boolean {
  if (id.startsWith(PROVIDER_KEY_ID)) return true;
  return (
    id.startsWith(PREF_ID) &&
    syncedPrefClass(id.slice(PREF_ID.length)) === "secret"
  );
}

function readPref(name: string): unknown {
  return getZoteroPrefs()?.get?.(prefKey(name), true);
}

/** Whether `value` may be stored in the preference without a type clash. */
function fitsPrefType(name: string, value: unknown): boolean {
  if (!["string", "number", "boolean"].includes(typeof value)) return false;
  if (typeof value === "number" && !Number.isInteger(value)) return false;
  let type = 0;
  try {
    type = Services.prefs.getPrefType(`${config.prefsPrefix}.${name}`);
  } catch {
    return false;
  }
  if (!type) return true;
  if (type === Services.prefs.PREF_STRING) return typeof value === "string";
  if (type === Services.prefs.PREF_INT) return typeof value === "number";
  if (type === Services.prefs.PREF_BOOL) return typeof value === "boolean";
  return false;
}

function isValidProviderGroup(id: string, data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const group = data as Partial<ModelProviderGroup> & { apiKey?: unknown };
  if (group.id !== id || group.apiKey !== undefined) return false;
  if (!Array.isArray(group.models)) return false;
  if (
    !["api_key", "codex_auth", "copilot_auth", "webchat"].includes(
      String(group.authMode),
    )
  ) {
    return false;
  }
  return !isDeviceOnlyGroup(group as ModelProviderGroup);
}

export const settingsSyncSection: SyncSection = {
  id: "settings",

  isWithheld(id: string, context: SyncSectionContext): boolean {
    return !context.includeApiKeys && isSecretId(id);
  },

  async readLocal(): Promise<LocalSyncSnapshot> {
    const items = new Map<string, LocalSyncItem>();
    for (const name of Object.keys(PREF_SYNC_CLASSES)) {
      if (!syncedPrefClass(name) || !prefHasUserValue(name)) continue;
      const value = readPref(name);
      if (value === undefined || isEmptyValue(value)) continue;
      items.set(`${PREF_ID}${name}`, { data: value });
    }
    // Providers still at their defaults never beat another computer's.
    const providersChanged = prefHasUserValue(PROVIDER_GROUPS_PREF);
    const changedAt = providersChanged ? undefined : 0;
    const order: string[] = [];
    for (const group of getModelProviderGroups()) {
      if (isDeviceOnlyGroup(group) || isUnsetGroup(group)) continue;
      order.push(group.id);
      items.set(`${PROVIDER_ID}${group.id}`, {
        data: groupWithoutKey(group),
        changedAt,
      });
      if (hasSyncableKey(group)) {
        items.set(`${PROVIDER_KEY_ID}${group.id}`, {
          data: group.apiKey,
          changedAt,
        });
      }
    }
    if (order.length) {
      items.set(PROVIDER_ORDER_ID, { data: order, changedAt });
    }
    return { items, complete: true };
  },

  isValidData(id: string, data: unknown): boolean {
    if (id.startsWith(PREF_ID)) {
      const name = id.slice(PREF_ID.length);
      return Boolean(syncedPrefClass(name)) && fitsPrefType(name, data);
    }
    if (id.startsWith(PROVIDER_KEY_ID)) return typeof data === "string";
    if (id.startsWith(PROVIDER_ID)) {
      return isValidProviderGroup(id.slice(PROVIDER_ID.length), data);
    }
    if (id === PROVIDER_ORDER_ID) {
      return (
        Array.isArray(data) && data.every((entry) => typeof entry === "string")
      );
    }
    return false;
  },

  async apply(changes: SyncChange[]): Promise<void> {
    const prefs = getZoteroPrefs();
    let groups: ModelProviderGroup[] | null = null;
    const loadGroups = () => (groups ??= getModelProviderGroups());
    let order: string[] | null = null;

    for (const change of changes) {
      const { id } = change;
      if (id.startsWith(PREF_ID)) {
        const key = prefKey(id.slice(PREF_ID.length));
        if (change.kind === "write") prefs?.set?.(key, change.data, true);
        else prefs?.clear?.(key, true);
      } else if (id.startsWith(PROVIDER_KEY_ID)) {
        loadGroups(); // applied below, once every entry is in place
      } else if (id.startsWith(PROVIDER_ID)) {
        const groupId = id.slice(PROVIDER_ID.length);
        const list = loadGroups();
        const index = list.findIndex((group) => group.id === groupId);
        if (change.kind === "delete") {
          if (index >= 0) list.splice(index, 1);
        } else {
          // The key stays this computer's until a key record says otherwise.
          const localKey = index >= 0 ? list[index].apiKey : undefined;
          const incoming = {
            ...(change.data as Record<string, unknown>),
            ...(localKey !== undefined ? { apiKey: localKey } : {}),
          } as ModelProviderGroup;
          // A new entry arrives without a key or Copilot sign-in token; it
          // has an empty one until a key record or the user fills it in.
          if (
            incoming.authMode !== "webchat" &&
            incoming.apiKey === undefined
          ) {
            (incoming as { apiKey: string }).apiKey = "";
          }
          if (index >= 0) list[index] = incoming;
          else list.push(incoming);
        }
      } else if (id === PROVIDER_ORDER_ID && change.kind === "write") {
        order = change.data as string[];
      }
    }
    // A key may come before its entry in the batch, so keys go in last.
    for (const change of changes) {
      if (!change.id.startsWith(PROVIDER_KEY_ID)) continue;
      const groupId = change.id.slice(PROVIDER_KEY_ID.length);
      const group = loadGroups().find((entry) => entry.id === groupId);
      if (group && group.authMode === "api_key") {
        (group as { apiKey: string }).apiKey =
          change.kind === "write" ? String(change.data) : "";
      }
    }
    if (order) {
      const list = loadGroups();
      const position = new Map(order.map((id, index) => [id, index]));
      const synced = list
        .filter((group) => position.has(group.id))
        .sort((a, b) => position.get(a.id)! - position.get(b.id)!);
      let next = 0;
      groups = list.map((group) =>
        position.has(group.id) ? synced[next++] : group,
      );
    }
    if (groups) setModelProviderGroups(groups);
  },
};
