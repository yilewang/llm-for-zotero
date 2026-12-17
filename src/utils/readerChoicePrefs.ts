import { config } from "../../package.json";
import {
  decodeReaderSelection,
  encodeReaderSelection,
  normalizeReaderLevel,
  type ReaderLevel,
  type ReaderRuntimeKey,
} from "../shared/readerSelection";
import { getZoteroPrefs } from "./pluginPrefs";

const READER_CHOICE_PREF_KEYS: Record<ReaderRuntimeKey, string> = {
  agent: "readerChoiceAgent",
  codex: "readerChoiceCodex",
  claude: "readerChoiceClaude",
  antigravity: "readerChoiceAntigravity",
};

function prefKey(runtime: ReaderRuntimeKey): string {
  return `${config.prefsPrefix}.${READER_CHOICE_PREF_KEYS[runtime]}`;
}

/** The stored string ("" for Same as main). */
export function getReaderChoicePref(runtime: ReaderRuntimeKey): string {
  const value = getZoteroPrefs()?.get?.(prefKey(runtime), true);
  return encodeReaderSelection(decodeReaderSelection(value));
}

export function setReaderChoicePref(
  runtime: ReaderRuntimeKey,
  stored: string,
): void {
  getZoteroPrefs()?.set?.(
    prefKey(runtime),
    encodeReaderSelection(decodeReaderSelection(stored)),
    true,
  );
}

const READER_LEVEL_PREF_KEYS: Record<ReaderRuntimeKey, string> = {
  agent: "readerLevelAgent",
  codex: "readerLevelCodex",
  claude: "readerLevelClaude",
  antigravity: "readerLevelAntigravity",
};

function levelPrefKey(runtime: ReaderRuntimeKey): string {
  return `${config.prefsPrefix}.${READER_LEVEL_PREF_KEYS[runtime]}`;
}

/** The reader's thinking level for `runtime` (Low when unset). */
export function getReaderLevelPref(runtime: ReaderRuntimeKey): ReaderLevel {
  return normalizeReaderLevel(
    getZoteroPrefs()?.get?.(levelPrefKey(runtime), true),
  );
}

export function setReaderLevelPref(
  runtime: ReaderRuntimeKey,
  level: string,
): void {
  getZoteroPrefs()?.set?.(
    levelPrefKey(runtime),
    normalizeReaderLevel(level),
    true,
  );
}
