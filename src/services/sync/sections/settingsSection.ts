/**
 * Sync section for plugin settings and API keys.
 *
 * Only settings classed `synced` or `secret` in prefClassification.ts take
 * part; a setting from another computer that is not one of them is refused.
 * The shortcut settings travel in their own section (shortcutSync.ts).
 *
 * A setting is never deleted on another computer: code resets and empties
 * settings on its own (a fresh install, a migration), so a setting that is
 * gone or empty here says nothing. A setting at its default is offered as
 * dated before any change, so a new computer's defaults never replace
 * another computer's choices, while setting one back to its default on one
 * computer does the same on the others. An empty value is never offered.
 *
 * Model providers (modelProviderGroups) are split per provider entry:
 * - `provider:<id>`      the entry without its key
 * - `provider-key:<id>`  its API key (a secret)
 * - `provider-order`     the order of the synced entries
 * An entry that only makes sense on this computer (a local Codex program, a
 * local model server) never leaves it, and a GitHub Copilot sign-in token
 * never syncs: on another computer the entry arrives without it. An entry
 * leaves the other computers only when the user removes it in Settings
 * (recordProviderRemovedByUser), by its ID.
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
import {
  isSyncApiKeysEnabled,
  prefChangedAt,
  recordUserDeletion,
} from "../syncEngine";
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
/** Synced in the shortcuts section (shortcutSync.ts), by shortcut ID. */
const SHORTCUT_PREFS = new Set([
  "shortcuts",
  "shortcutLabels",
  "shortcutDeleted",
  "shortcutOrder",
  "customShortcuts",
  "libraryShortcuts",
  "libraryShortcutLabels",
  "libraryShortcutDeleted",
  "libraryShortcutOrder",
  "libraryCustomShortcuts",
]);

declare const Services: {
  prefs: {
    getPrefType(name: string): number;
    PREF_STRING: number;
    PREF_INT: number;
    PREF_BOOL: number;
  };
};

/**
 * The provider order as last received from another computer. Computers can
 * hold different entries (one removed here while sync was off stays on the
 * others), so an order made from this computer's own list alone leaves out
 * entries the others hold, and theirs puts them back: the computers would
 * rewrite the order back and forth forever. This computer sends the received
 * order instead, changed only where its own entries moved or were added.
 */
const RECEIVED_ORDER_PREF = "syncProviderOrderReceived";

function readReceivedOrder(): string[] {
  try {
    const value = JSON.parse(String(readPref(RECEIVED_ORDER_PREF) || "[]"));
    return Array.isArray(value) && value.every((id) => typeof id === "string")
      ? value
      : [];
  } catch {
    return [];
  }
}

/**
 * The order to send: the received one, with this computer's entries in
 * their local order in the places they hold there, and entries the received
 * order does not have yet at the end.
 */
function orderToSend(received: string[], local: string[]): string[] {
  const localIds = new Set(local);
  const receivedIds = new Set(received);
  const placed = local.filter((id) => receivedIds.has(id));
  let next = 0;
  return [
    ...received.map((id) => (localIds.has(id) ? placed[next++] : id)),
    ...local.filter((id) => !receivedIds.has(id)),
  ];
}

function syncedPrefClass(name: string): "synced" | "secret" | null {
  if (name === PROVIDER_GROUPS_PREF || SHORTCUT_PREFS.has(name)) return null;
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

/** Where a provider's requests go: its scheme, host and port. */
function addressOrigin(apiBase: string): string {
  const text = apiBase.trim();
  try {
    return new URL(text).origin.toLowerCase();
  } catch {
    return text.toLowerCase();
  }
}

/**
 * Whether this computer's own key may stay with an entry another computer
 * changed: only while its requests still go to the same place, the same
 * way. A key the user keeps on this computer is never sent to an address
 * chosen elsewhere.
 */
function keyStaysWith(
  local: ModelProviderGroup,
  incoming: ModelProviderGroup,
): boolean {
  return (
    local.authMode === incoming.authMode &&
    addressOrigin(local.apiBase || "") === addressOrigin(incoming.apiBase || "")
  );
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
 * on a fresh install, and an empty value must never replace another
 * computer's real one.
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

const KNOWN_AUTH_MODES = ["api_key", "codex_auth", "copilot_auth", "webchat"];

function isValidProviderGroup(id: string, data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const group = data as Partial<ModelProviderGroup> & { apiKey?: unknown };
  if (group.id !== id || group.apiKey !== undefined) return false;
  if (!Array.isArray(group.models)) return false;
  if (!KNOWN_AUTH_MODES.includes(String(group.authMode))) {
    return false;
  }
  return !isDeviceOnlyGroup(group as ModelProviderGroup);
}

/** The user removed a provider in Settings: remove it everywhere. */
export function recordProviderRemovedByUser(groupId: string): void {
  void recordUserDeletion("settings", [
    `${PROVIDER_ID}${groupId}`,
    `${PROVIDER_KEY_ID}${groupId}`,
  ]);
}

export const settingsSyncSection: SyncSection = {
  id: "settings",
  rereadBeforeApply: true,

  isWithheld(id: string, context: SyncSectionContext): boolean {
    return !context.includeApiKeys && isSecretId(id);
  },

  async readLocal(): Promise<LocalSyncSnapshot> {
    const items = new Map<string, LocalSyncItem>();
    for (const name of Object.keys(PREF_SYNC_CLASSES)) {
      if (!syncedPrefClass(name)) continue;
      const value = readPref(name);
      if (value === undefined || isEmptyValue(value)) continue;
      items.set(`${PREF_ID}${name}`, {
        data: value,
        changedAt:
          prefChangedAt(name) ?? (prefHasUserValue(name) ? undefined : 0),
      });
    }
    // Providers still at their defaults never beat another computer's.
    const providersChanged = prefHasUserValue(PROVIDER_GROUPS_PREF);
    const changedAt =
      prefChangedAt(PROVIDER_GROUPS_PREF) ?? (providersChanged ? undefined : 0);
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
      items.set(PROVIDER_ORDER_ID, {
        data: orderToSend(readReceivedOrder(), order),
        changedAt,
      });
    }
    return { items, complete: true };
  },

  isKnownRecord(id: string, data: unknown): boolean {
    if (id.startsWith(PREF_ID)) {
      return Boolean(syncedPrefClass(id.slice(PREF_ID.length)));
    }
    if (id.startsWith(PROVIDER_KEY_ID) || id === PROVIDER_ORDER_ID) return true;
    if (id.startsWith(PROVIDER_ID)) {
      // A kind of provider a newer version added.
      const authMode = (data as { authMode?: unknown } | null)?.authMode;
      return KNOWN_AUTH_MODES.includes(String(authMode));
    }
    return false;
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
        // A deletion of a setting comes only from a file of an earlier build.
        if (change.kind === "write") {
          prefs?.set?.(prefKey(id.slice(PREF_ID.length)), change.data, true);
        }
      } else if (id.startsWith(PROVIDER_KEY_ID)) {
        loadGroups(); // applied below, once every entry is in place
      } else if (id.startsWith(PROVIDER_ID)) {
        const groupId = id.slice(PROVIDER_ID.length);
        const list = loadGroups();
        const index = list.findIndex((group) => group.id === groupId);
        if (change.kind === "delete") {
          if (index >= 0) list.splice(index, 1);
        } else {
          // The key stays this computer's until a key record says otherwise,
          // and while keys stay here, only for the same address.
          const local = index >= 0 ? list[index] : undefined;
          const keyStays =
            local !== undefined &&
            (isSyncApiKeysEnabled() ||
              keyStaysWith(local, change.data as ModelProviderGroup));
          const localKey = keyStays ? local.apiKey : undefined;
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
        prefs?.set?.(prefKey(RECEIVED_ORDER_PREF), JSON.stringify(order), true);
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
