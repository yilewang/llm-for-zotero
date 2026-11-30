import { config } from "../../package.json";

const CODEX_DIRECT_REASONING_PREF_KEY = `${config.prefsPrefix}.codexDirectReasoningSelections`;
const CODEX_DIRECT_SERVICE_TIER_PREF_KEY = `${config.prefsPrefix}.codexDirectServiceTier`;

type ZoteroPrefsAPI = {
  get?: (key: string, global?: boolean) => unknown;
  set?: (key: string, value: unknown, global?: boolean) => void;
};

function getPrefs(): ZoteroPrefsAPI | undefined {
  return (Zotero as unknown as { Prefs?: ZoteroPrefsAPI } | undefined)?.Prefs;
}

function selectionKey(model: string): string {
  return model.trim().toLowerCase();
}

function readSelections(): Record<string, string> {
  const raw = getPrefs()?.get?.(CODEX_DIRECT_REASONING_PREF_KEY, true);
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const entries = Object.entries(parsed);
    const selections: Record<string, string> = {};
    let migrated = false;
    for (const [key, value] of entries) {
      if (key.includes("\u0000")) continue;
      if (typeof value === "string" && value.trim()) {
        selections[selectionKey(key)] = value.trim();
      }
    }
    for (const [key, value] of entries) {
      const separator = key.indexOf("\u0000");
      if (separator < 0) continue;
      migrated = true;
      const modelKey = selectionKey(key.slice(separator + 1));
      if (
        modelKey &&
        selections[modelKey] === undefined &&
        typeof value === "string" &&
        value.trim()
      ) {
        selections[modelKey] = value.trim();
      }
    }
    if (migrated) {
      getPrefs()?.set?.(
        CODEX_DIRECT_REASONING_PREF_KEY,
        JSON.stringify(selections),
        true,
      );
    }
    return selections;
  } catch (_error) {
    return {};
  }
}

/** Every model's Codex Direct reasoning selection, keyed by normalized model. */
export function getCodexDirectReasoningSelections(): Record<string, string> {
  return readSelections();
}

export function getCodexDirectReasoningSelection(model: string): string {
  return readSelections()[selectionKey(model)] || "auto";
}

export function setCodexDirectReasoningSelection(
  model: string,
  selection: string,
): void {
  const key = selectionKey(model);
  const value = selection.trim() || "auto";
  const selections = readSelections();
  if (selections[key] === value) return;
  selections[key] = value;
  getPrefs()?.set?.(
    CODEX_DIRECT_REASONING_PREF_KEY,
    JSON.stringify(selections),
    true,
  );
}

/**
 * The speed Codex Direct requests run at: "" for the model's catalog
 * default, "default" for standard speed, or a tier id such as "priority".
 * A tier the selected model does not offer runs at its catalog default.
 */
export function getCodexDirectServiceTierPref(): string {
  const raw = getPrefs()?.get?.(CODEX_DIRECT_SERVICE_TIER_PREF_KEY, true);
  return typeof raw === "string" ? raw.trim() : "";
}

export function setCodexDirectServiceTierPref(tier: string): void {
  getPrefs()?.set?.(CODEX_DIRECT_SERVICE_TIER_PREF_KEY, tier.trim(), true);
}
