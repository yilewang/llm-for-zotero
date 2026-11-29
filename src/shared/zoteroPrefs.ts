import { config } from "../../package.json";

type ZoteroPrefsAPI = {
  get?: (key: string, global?: boolean) => unknown;
  set?: (key: string, value: unknown, global?: boolean) => void;
};

function getZoteroPrefs(): ZoteroPrefsAPI | null {
  return (
    (globalThis as { Zotero?: { Prefs?: ZoteroPrefsAPI } }).Zotero?.Prefs ||
    null
  );
}

export function getNumberPref(key: string): number | null {
  const value = getZoteroPrefs()?.get?.(`${config.prefsPrefix}.${key}`, true);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function setNumberPref(key: string, value: number): void {
  getZoteroPrefs()?.set?.(`${config.prefsPrefix}.${key}`, value, true);
}
