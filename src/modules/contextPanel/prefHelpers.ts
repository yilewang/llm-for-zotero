import { appLogger } from "../../core/logging";
import { isValidReasoningLevelId } from "../../modelCapabilities";
import {
  config,
  ASSISTANT_NOTE_MAP_PREF_KEY,
  BUILTIN_LIBRARY_SHORTCUT_FILES,
  BUILTIN_SHORTCUT_FILES,
  type BuiltinShortcut,
  buildDefaultUpstreamGlobalConversationKey,
  CUSTOM_SHORTCUT_ID_PREFIX,
  FONT_SCALE_DEFAULT_PERCENT,
  FONT_SCALE_MIN_PERCENT,
  FONT_SCALE_MAX_PERCENT,
  GLOBAL_CONVERSATION_KEY_BASE,
  MESSAGE_LINE_SPACING_DEFAULT_PERCENT,
  MESSAGE_LINE_SPACING_MIN_PERCENT,
  MESSAGE_LINE_SPACING_MAX_PERCENT,
  MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX,
  MESSAGE_PARAGRAPH_SPACING_MIN_PX,
  MESSAGE_PARAGRAPH_SPACING_MAX_PX,
  MESSAGE_WORD_SPACING_DEFAULT_PX,
  MESSAGE_WORD_SPACING_MIN_PX,
  MESSAGE_WORD_SPACING_MAX_PX,
  isUpstreamGlobalConversationKey,
} from "./constants";
import type {
  ChatRuntimeMode,
  CustomShortcut,
  ReasoningLevelSelection,
} from "./types";
import {
  panelFontScalePercent,
  messageLineSpacingPercent,
  messageParagraphSpacingPx,
  messageWordSpacingPx,
  messageFontFamily,
  webChatIsolatedConversationKeys,
} from "./state";
import {
  getDefaultModelEntry,
  getLastUsedModelEntryId,
  getModelEntryById,
  getRuntimeModelEntries,
  setLastUsedModelEntryId,
  type RuntimeModelEntry,
} from "../../utils/modelProviders";
import {
  clampStandaloneSidebarPreferredWidth,
  STANDALONE_SIDEBAR_DEFAULT_WIDTH_PX,
} from "./standaloneWindowSizing";
import {
  parsePinnedPaperIDs,
  serializePinnedPaperIDs,
} from "./standalonePinnedPapers";
import {
  parseStandaloneSidebarGroupKeys,
  parseStandaloneSidebarGroupOrder,
  parseStandaloneSidebarSectionOptions,
  serializeStandaloneSidebarGroupOrder,
  serializeStandaloneSidebarSectionOptions,
  type StandaloneSidebarGroupKey,
  type StandaloneSidebarSectionOptions,
} from "./standaloneSidebarSort";
import {
  forgetPaperRestoreTarget,
  getPaperRestoreTarget,
  rememberPaperRestoreTarget,
} from "../../shared/paperConversationRestore";
import { collapseWhitespace } from "../../core/values";
import { getZoteroPrefs } from "../../utils/pluginPrefs";

export function getStringPref(key: string): string {
  const value = getZoteroPrefs()?.get?.(`${config.prefsPrefix}.${key}`, true);
  return typeof value === "string" ? value : "";
}

export function setStringPref(key: string, value: string): void {
  getZoteroPrefs()?.set?.(`${config.prefsPrefix}.${key}`, value, true);
}

export function getNumberPref(key: string): number | null {
  const value = getZoteroPrefs()?.get?.(`${config.prefsPrefix}.${key}`, true);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function setNumberPref(key: string, value: number): void {
  getZoteroPrefs()?.set?.(`${config.prefsPrefix}.${key}`, value, true);
}

/** Clears a user value so the pref reads its default again. */
export function clearPref(key: string): void {
  const prefs = getZoteroPrefs();
  const prefName = `${config.prefsPrefix}.${key}`;
  if (typeof prefs?.clear === "function") {
    try {
      prefs.clear(prefName, true);
      return;
    } catch {
      // Fall through: test stubs and older APIs take an empty value.
    }
  }
  prefs?.set?.(prefName, "", true);
}

export function getBoolPref(key: string, defaultValue = false): boolean {
  const value = getZoteroPrefs()?.get?.(`${config.prefsPrefix}.${key}`, true);
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return defaultValue;
}

export function getAgentModeEnabled(): boolean {
  return getBoolPref("enableAgentMode", true);
}

export function getClaudeCodeModeEnabled(): boolean {
  return getBoolPref("enableClaudeCodeMode", false);
}

const LAST_RUNTIME_MODE_PREF_KEY = "lastUsedRuntimeMode";
const LAST_REASONING_LEVEL_PREF_KEY = "lastUsedReasoningLevel";
const LAST_REASONING_LEVEL_BY_PROVIDER_PREF_KEY =
  "lastUsedReasoningLevelByProvider";
const LAST_REASONING_EXPANDED_PREF_KEY = "lastReasoningExpanded";
const LAST_CONVERSATION_MODE_MAP_PREF_KEY = "lastUsedConversationModeMap";
const LAST_GLOBAL_CONVERSATION_MAP_PREF_KEY = "lastUsedGlobalConversationMap";
const PANEL_FONT_SCALE_PREF_KEY = "panelFontScale";
const SIDE_READER_TEXT_SIZE_PREF_KEY = "sideReaderTextSize";
const STANDALONE_SIDEBAR_WIDTH_PREF_KEY = "standaloneSidebarWidth";
const STANDALONE_CHAT_WIDTH_PREF_KEY = "standaloneChatWidth";
const STANDALONE_PINNED_PAPERS_PREF_KEY = "standalonePinnedPapers";
const STANDALONE_SIDEBAR_GROUP_ORDER_PREF_KEY = "standaloneSidebarGroupOrder";
const STANDALONE_SIDEBAR_SECTION_OPTIONS_PREF_KEY =
  "standaloneSidebarSectionOptions";
const STANDALONE_SIDEBAR_PINNED_COLLAPSED_PREF_KEY =
  "standaloneSidebarPinnedCollapsed";
const STANDALONE_SIDEBAR_COLLAPSED_GROUPS_PREF_KEY =
  "standaloneSidebarCollapsedGroups";
const SHORTCUT_DEFAULTS_MIGRATION_PREF_KEY = "shortcutDefaultsMigrationVersion";
const SHORTCUT_DEFAULTS_MIGRATION_VERSION = 2;
const MESSAGE_LINE_SPACING_PREF_KEY = "messageLineSpacing";
const MESSAGE_PARAGRAPH_SPACING_PREF_KEY = "messageParagraphSpacing";
const MESSAGE_WORD_SPACING_PREF_KEY = "messageWordSpacing";
const MESSAGE_FONT_FAMILY_PREF_KEY = "messageFontFamily";
const GENERIC_FONT_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "emoji",
  "math",
  "fangsong",
]);
/**
 * A remembered reasoning level, validated by shape rather than by a fixed list.
 *
 * Providers introduce new effort values (`ultra`, and whatever comes next), and
 * users can define their own levels in the per-model parameter editor. An
 * allowlist of the seven levels the plugin happened to know about would let
 * such a level be selected for one session and then silently forgotten on
 * restart. The shared pattern keeps the sanitising intent — bounded length,
 * safe charset, no injection into the pref store — without freezing the
 * vocabulary, and is the same one the editor warns against, so "will be
 * remembered" means the same thing in both places.
 */
export function isReasoningLevelSelection(
  value: string,
): value is ReasoningLevelSelection {
  return isValidReasoningLevelId(value);
}

const REASONING_LEVEL_SELECTIONS = {
  has: (value: string) => isReasoningLevelSelection(value),
};
const REASONING_PROVIDER_SELECTION_KEYS = new Set([
  "customized",
  "openai",
  "gemini",
  "deepseek",
  "kimi",
  "qwen",
  "grok",
  "anthropic",
  "local",
]);

const BUILTIN_SHORTCUT_IDS = new Set<string>(
  BUILTIN_SHORTCUT_FILES.map((shortcut) => shortcut.id),
);
/** No shortcut the user made may take one of these IDs, in either list. */
const ALL_BUILTIN_SHORTCUT_IDS = new Set<string>(
  [...BUILTIN_SHORTCUT_FILES, ...BUILTIN_LIBRARY_SHORTCUT_FILES].map(
    (shortcut) => shortcut.id,
  ),
);
const BUILTIN_IDS_RESTORED_ON_MIGRATION = new Set<string>(["mermaid-diagram"]);
const KNOWN_OLD_BUILTIN_PROMPTS: Record<string, string[]> = {
  summarize: ["Summarize the document in 3-5 bullet points."],
};

export function buildPaperStateKey(
  libraryID: number,
  paperItemID: number,
): string {
  return `${Math.floor(libraryID)}:${Math.floor(paperItemID)}`;
}

function buildLibraryStateKey(libraryID: number): string {
  return `${Math.floor(libraryID)}`;
}

const RUNTIME_MODES = new Set<ChatRuntimeMode>(["chat", "agent"]);

/**
 * The runtime mode the user last picked explicitly, remembered across
 * conversations and restarts so the Agent toggle stops resetting itself.
 * `null` means the user has never touched the toggle.
 */
export function getLastUsedRuntimeMode(): ChatRuntimeMode | null {
  const raw = getStringPref(LAST_RUNTIME_MODE_PREF_KEY).trim().toLowerCase();
  if (!RUNTIME_MODES.has(raw as ChatRuntimeMode)) return null;
  return raw as ChatRuntimeMode;
}

export function setLastUsedRuntimeMode(mode: ChatRuntimeMode): void {
  if (!RUNTIME_MODES.has(mode)) return;
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_RUNTIME_MODE_PREF_KEY}`,
    mode,
    true,
  );
}

export function getLastUsedReasoningLevel(): ReasoningLevelSelection | null {
  const raw = getStringPref(LAST_REASONING_LEVEL_PREF_KEY).trim().toLowerCase();
  if (!raw || !REASONING_LEVEL_SELECTIONS.has(raw as ReasoningLevelSelection)) {
    return null;
  }
  return raw as ReasoningLevelSelection;
}

export function setLastUsedReasoningLevel(
  level: ReasoningLevelSelection,
): void {
  if (!REASONING_LEVEL_SELECTIONS.has(level)) return;
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_REASONING_LEVEL_PREF_KEY}`,
    level,
    true,
  );
}

function getLastReasoningLevelByProviderMap(): Record<string, string> {
  const raw = getStringPref(LAST_REASONING_LEVEL_BY_PROVIDER_PREF_KEY).trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [provider, level] of Object.entries(parsed)) {
      if (
        REASONING_PROVIDER_SELECTION_KEYS.has(provider) &&
        typeof level === "string" &&
        REASONING_LEVEL_SELECTIONS.has(level as ReasoningLevelSelection)
      ) {
        out[provider] = level;
      }
    }
    return out;
  } catch (_err) {
    return {};
  }
}

/** Every provider's last-used reasoning level, keyed by normalized provider. */
export function getLastUsedReasoningLevelsByProvider(): Record<
  string,
  ReasoningLevelSelection
> {
  return getLastReasoningLevelByProviderMap() as Record<
    string,
    ReasoningLevelSelection
  >;
}

/** The normalized provider key a last-used reasoning level is stored under. */
export function normalizeReasoningProviderSelectionKey(
  provider: string,
): string | null {
  const normalized = provider.trim().toLowerCase();
  return REASONING_PROVIDER_SELECTION_KEYS.has(normalized) ? normalized : null;
}

export function getLastUsedReasoningLevelForProvider(
  provider: string,
): ReasoningLevelSelection | null {
  const normalized = provider.trim().toLowerCase();
  if (!REASONING_PROVIDER_SELECTION_KEYS.has(normalized)) return null;
  const level = getLastReasoningLevelByProviderMap()[normalized];
  if (!level) return null;
  return level as ReasoningLevelSelection;
}

export function setLastUsedReasoningLevelForProvider(
  provider: string,
  level: ReasoningLevelSelection,
): void {
  const normalized = provider.trim().toLowerCase();
  if (
    !REASONING_PROVIDER_SELECTION_KEYS.has(normalized) ||
    !REASONING_LEVEL_SELECTIONS.has(level)
  ) {
    return;
  }
  const map = getLastReasoningLevelByProviderMap();
  map[normalized] = level;
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_REASONING_LEVEL_BY_PROVIDER_PREF_KEY}`,
    JSON.stringify(map),
    true,
  );
}

export function getLastReasoningExpanded(): boolean {
  const value = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${LAST_REASONING_EXPANDED_PREF_KEY}`,
    true,
  );
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return false;
}

export function setLastReasoningExpanded(expanded: boolean): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_REASONING_EXPANDED_PREF_KEY}`,
    Boolean(expanded),
    true,
  );
}

function getLastConversationModeMap(): Record<string, "global" | "paper"> {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${LAST_CONVERSATION_MODE_MAP_PREF_KEY}`,
    true,
  );
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, "global" | "paper"> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== "global" && value !== "paper") continue;
      out[key] = value;
    }
    return out;
  } catch (_err) {
    return {};
  }
}

function setLastConversationModeMap(
  value: Record<string, "global" | "paper">,
): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_CONVERSATION_MODE_MAP_PREF_KEY}`,
    JSON.stringify(value),
    true,
  );
}

function getLastGlobalConversationMap(): Record<string, number> {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${LAST_GLOBAL_CONVERSATION_MAP_PREF_KEY}`,
    true,
  );
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const normalized = Number(value);
      if (!Number.isFinite(normalized) || normalized <= 0) continue;
      const conversationKey = Math.floor(normalized);
      if (!isUpstreamGlobalConversationKey(conversationKey)) continue;
      out[key] = conversationKey;
    }
    return out;
  } catch (_err) {
    return {};
  }
}

function setLastGlobalConversationMap(value: Record<string, number>): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${LAST_GLOBAL_CONVERSATION_MAP_PREF_KEY}`,
    JSON.stringify(value),
    true,
  );
}

export function getLastUsedUpstreamConversationMode(
  libraryID: number,
): "global" | "paper" | null {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return null;
  return getLastConversationModeMap()[buildLibraryStateKey(libraryID)] || null;
}

export function setLastUsedUpstreamConversationMode(
  libraryID: number,
  mode: "global" | "paper",
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const map = getLastConversationModeMap();
  map[buildLibraryStateKey(libraryID)] = mode === "global" ? "global" : "paper";
  setLastConversationModeMap(map);
}

export function removeLastUsedUpstreamConversationMode(
  libraryID: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const map = getLastConversationModeMap();
  const key = buildLibraryStateKey(libraryID);
  if (!(key in map)) return;
  delete map[key];
  setLastConversationModeMap(map);
}

export function getLastUsedUpstreamGlobalConversationKey(
  libraryID: number,
): number | null {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return null;
  const value = Number(
    getLastGlobalConversationMap()[buildLibraryStateKey(libraryID)],
  );
  if (!Number.isFinite(value) || value <= 0) return null;
  const conversationKey = Math.floor(value);
  return isUpstreamGlobalConversationKey(conversationKey)
    ? conversationKey
    : null;
}

export function setLastUsedUpstreamGlobalConversationKey(
  libraryID: number,
  conversationKey: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  const normalizedKey = Math.floor(conversationKey);
  if (!isUpstreamGlobalConversationKey(normalizedKey)) return;
  // Ephemeral webchat session rows are swept at the next startup; persisting
  // one as the restore target would leave the pref dangling. Guarded here —
  // the single chokepoint — because several independent callers (conversation
  // switches, identity sync, history navigation priming) all write this pref.
  if (webChatIsolatedConversationKeys.has(normalizedKey)) return;
  const map = getLastGlobalConversationMap();
  map[buildLibraryStateKey(libraryID)] = normalizedKey;
  setLastGlobalConversationMap(map);
}

export function removeLastUsedUpstreamGlobalConversationKey(
  libraryID: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const map = getLastGlobalConversationMap();
  const key = buildLibraryStateKey(libraryID);
  if (!(key in map)) return;
  delete map[key];
  setLastGlobalConversationMap(map);
}

export function getLastUsedPaperConversationKey(
  libraryID: number,
  paperItemID: number,
): number | null {
  return getPaperRestoreTarget({
    system: "upstream",
    libraryID,
    paperItemID,
  });
}

export function setLastUsedPaperConversationKey(
  libraryID: number,
  paperItemID: number,
  conversationKey: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(paperItemID) || paperItemID <= 0) return;
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  // See setLastUsedUpstreamGlobalConversationKey: webchat session rows must
  // never become restore targets, and this writer is the chokepoint shared by
  // every caller.
  if (webChatIsolatedConversationKeys.has(Math.floor(conversationKey))) return;
  rememberPaperRestoreTarget(
    { system: "upstream", libraryID, paperItemID },
    conversationKey,
  );
}

export function removeLastUsedPaperConversationKey(
  libraryID: number,
  paperItemID: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(paperItemID) || paperItemID <= 0) return;
  forgetPaperRestoreTarget({ system: "upstream", libraryID, paperItemID });
}

export function getAvailableModelEntries(): RuntimeModelEntry[] {
  return getRuntimeModelEntries();
}

export function getSelectedModelEntry(): RuntimeModelEntry | null {
  return resolveSelectedModelEntry(getLastUsedModelEntryId());
}

/**
 * The configured entry for `preferredId`, or the default entry when that one
 * is gone. Each chat surface keeps its own preferred ID (see
 * surfaceChoices.ts); the saved pref is the sidebar's.
 */
export function resolveSelectedModelEntry(
  preferredId: string,
): RuntimeModelEntry | null {
  return getModelEntryById(preferredId) || getDefaultModelEntry();
}

export function setSelectedModelEntry(entryId: string): void {
  const selected = getModelEntryById(entryId);
  if (!selected) return;
  setLastUsedModelEntryId(selected.entryId);
}

export function getAdvancedModelParamsForEntry(
  entryId: string | undefined,
): RuntimeModelEntry["advanced"] | undefined {
  const selected = getModelEntryById(entryId);
  return selected?.advanced;
}

export function applyPanelFontScale(panel: HTMLElement | null): void {
  if (!panel) return;
  panel.style.setProperty("--llm-font-scale", `${panelFontScalePercent / 100}`);
  panel.style.setProperty(
    "--llm-message-line-height",
    `${messageLineSpacingPercent / 100}`,
  );
  panel.style.setProperty(
    "--llm-message-paragraph-spacing",
    `${messageParagraphSpacingPx}px`,
  );
  panel.style.setProperty(
    "--llm-message-word-spacing",
    `${messageWordSpacingPx}px`,
  );
  panel.style.setProperty(
    "--llm-message-font-family",
    formatMessageFontFamilyCssValue(messageFontFamily),
  );
}

export function getFontScalePref(): number {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${PANEL_FONT_SCALE_PREF_KEY}`,
    true,
  );
  const n = Number(raw);
  if (!Number.isFinite(n)) return FONT_SCALE_DEFAULT_PERCENT;
  return Math.max(FONT_SCALE_MIN_PERCENT, Math.min(n, FONT_SCALE_MAX_PERCENT));
}

export function setFontScalePref(value: number): void {
  const clamped = Math.max(
    FONT_SCALE_MIN_PERCENT,
    Math.min(value, FONT_SCALE_MAX_PERCENT),
  );
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${PANEL_FONT_SCALE_PREF_KEY}`,
    clamped,
    true,
  );
}

/** A document read in the side panel: its text size, in percent. */
export const SIDE_READER_TEXT_SIZE_DEFAULT_PERCENT = 100;
export const SIDE_READER_TEXT_SIZE_MIN_PERCENT = 70;
export const SIDE_READER_TEXT_SIZE_MAX_PERCENT = 200;
export const SIDE_READER_TEXT_SIZE_STEP_PERCENT = 10;

function clampSideReaderTextSize(value: number): number {
  return Math.max(
    SIDE_READER_TEXT_SIZE_MIN_PERCENT,
    Math.min(Math.round(value), SIDE_READER_TEXT_SIZE_MAX_PERCENT),
  );
}

export function getSideReaderTextSizePref(): number {
  const raw = Number(
    getZoteroPrefs()?.get?.(
      `${config.prefsPrefix}.${SIDE_READER_TEXT_SIZE_PREF_KEY}`,
      true,
    ),
  );
  if (!Number.isFinite(raw) || raw <= 0)
    return SIDE_READER_TEXT_SIZE_DEFAULT_PERCENT;
  return clampSideReaderTextSize(raw);
}

export function setSideReaderTextSizePref(value: number): number {
  const clamped = clampSideReaderTextSize(value);
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${SIDE_READER_TEXT_SIZE_PREF_KEY}`,
    clamped,
    true,
  );
  return clamped;
}

export function getStandaloneSidebarWidthPref(): number {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_WIDTH_PREF_KEY}`,
    true,
  );
  if (typeof raw !== "number" && typeof raw !== "string") {
    return STANDALONE_SIDEBAR_DEFAULT_WIDTH_PX;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return STANDALONE_SIDEBAR_DEFAULT_WIDTH_PX;
  return clampStandaloneSidebarPreferredWidth(parsed);
}

export function setStandaloneSidebarWidthPref(value: number): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_WIDTH_PREF_KEY}`,
    clampStandaloneSidebarPreferredWidth(value),
    true,
  );
}

/**
 * The widest the standalone window's chat column gets: "" for the default
 * reading width, a width in px, or "full" for the whole window. Validation
 * against the offered steps belongs to standaloneChatWidth.ts.
 */
export function getStandaloneChatWidthPref(): string {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${STANDALONE_CHAT_WIDTH_PREF_KEY}`,
    true,
  );
  return typeof raw === "string" ? raw : "";
}

export function setStandaloneChatWidthPref(value: string): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_CHAT_WIDTH_PREF_KEY}`,
    value,
    true,
  );
}

/** The standalone window's pinned papers (item IDs), oldest first. */
export function getStandalonePinnedPapersPref(): number[] {
  return parsePinnedPaperIDs(
    getZoteroPrefs()?.get?.(
      `${config.prefsPrefix}.${STANDALONE_PINNED_PAPERS_PREF_KEY}`,
      true,
    ),
  );
}

export function setStandalonePinnedPapersPref(ids: readonly number[]): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_PINNED_PAPERS_PREF_KEY}`,
    serializePinnedPaperIDs(ids),
    true,
  );
}

/** Each "Conversations" section's own order and "Show dates" choice. */
export function getStandaloneSidebarSectionOptionsPref(): Map<
  StandaloneSidebarGroupKey,
  StandaloneSidebarSectionOptions
> {
  return parseStandaloneSidebarSectionOptions(
    getZoteroPrefs()?.get?.(
      `${config.prefsPrefix}.${STANDALONE_SIDEBAR_SECTION_OPTIONS_PREF_KEY}`,
      true,
    ),
  );
}

export function setStandaloneSidebarSectionOptionsPref(
  options: ReadonlyMap<
    StandaloneSidebarGroupKey,
    StandaloneSidebarSectionOptions
  >,
): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_SECTION_OPTIONS_PREF_KEY}`,
    serializeStandaloneSidebarSectionOptions(options),
    true,
  );
}

/**
 * Task progress shows above the chat box (its chip and block). The chip's x
 * turns it off; the Task progress button turns it on again.
 */
export function getTaskProgressStripShownPref(): boolean {
  return getBoolPref("taskProgressStripShown", true);
}

export function setTaskProgressStripShownPref(value: boolean): void {
  Zotero.Prefs.set(
    `${config.prefsPrefix}.taskProgressStripShown`,
    value === true,
    true,
  );
}

/** Whether the "Pinned" section is folded closed. */
export function getStandaloneSidebarPinnedCollapsedPref(): boolean {
  return getBoolPref(STANDALONE_SIDEBAR_PINNED_COLLAPSED_PREF_KEY, false);
}

export function setStandaloneSidebarPinnedCollapsedPref(value: boolean): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_PINNED_COLLAPSED_PREF_KEY}`,
    Boolean(value),
    true,
  );
}

/** The order of those sections, as the user last dragged them. */
export function getStandaloneSidebarGroupOrderPref(): StandaloneSidebarGroupKey[] {
  return parseStandaloneSidebarGroupOrder(
    getZoteroPrefs()?.get?.(
      `${config.prefsPrefix}.${STANDALONE_SIDEBAR_GROUP_ORDER_PREF_KEY}`,
      true,
    ),
  );
}

export function setStandaloneSidebarGroupOrderPref(
  order: readonly StandaloneSidebarGroupKey[],
): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_GROUP_ORDER_PREF_KEY}`,
    serializeStandaloneSidebarGroupOrder(order),
    true,
  );
}

/** The "Group by agent" sections the user folded closed. */
export function getStandaloneSidebarCollapsedGroupsPref(): StandaloneSidebarGroupKey[] {
  return parseStandaloneSidebarGroupKeys(
    getZoteroPrefs()?.get?.(
      `${config.prefsPrefix}.${STANDALONE_SIDEBAR_COLLAPSED_GROUPS_PREF_KEY}`,
      true,
    ),
  );
}

export function setStandaloneSidebarCollapsedGroupsPref(
  keys: readonly StandaloneSidebarGroupKey[],
): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${STANDALONE_SIDEBAR_COLLAPSED_GROUPS_PREF_KEY}`,
    parseStandaloneSidebarGroupKeys(keys.join(",")).join(","),
    true,
  );
}

export function getMessageLineSpacingPref(): number {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${MESSAGE_LINE_SPACING_PREF_KEY}`,
    true,
  );
  const n = Number(raw);
  if (!Number.isFinite(n)) return MESSAGE_LINE_SPACING_DEFAULT_PERCENT;
  return Math.max(
    MESSAGE_LINE_SPACING_MIN_PERCENT,
    Math.min(n, MESSAGE_LINE_SPACING_MAX_PERCENT),
  );
}

export function setMessageLineSpacingPref(value: number): void {
  const clamped = Math.max(
    MESSAGE_LINE_SPACING_MIN_PERCENT,
    Math.min(value, MESSAGE_LINE_SPACING_MAX_PERCENT),
  );
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${MESSAGE_LINE_SPACING_PREF_KEY}`,
    clamped,
    true,
  );
}

export function getMessageParagraphSpacingPref(): number {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${MESSAGE_PARAGRAPH_SPACING_PREF_KEY}`,
    true,
  );
  const n = Number(raw);
  if (!Number.isFinite(n)) return MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX;
  return Math.max(
    MESSAGE_PARAGRAPH_SPACING_MIN_PX,
    Math.min(n, MESSAGE_PARAGRAPH_SPACING_MAX_PX),
  );
}

export function setMessageParagraphSpacingPref(value: number): void {
  const clamped = Math.max(
    MESSAGE_PARAGRAPH_SPACING_MIN_PX,
    Math.min(value, MESSAGE_PARAGRAPH_SPACING_MAX_PX),
  );
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${MESSAGE_PARAGRAPH_SPACING_PREF_KEY}`,
    clamped,
    true,
  );
}

export function getMessageWordSpacingPref(): number {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${MESSAGE_WORD_SPACING_PREF_KEY}`,
    true,
  );
  const n = Number(raw);
  if (!Number.isFinite(n)) return MESSAGE_WORD_SPACING_DEFAULT_PX;
  return Math.max(
    MESSAGE_WORD_SPACING_MIN_PX,
    Math.min(n, MESSAGE_WORD_SPACING_MAX_PX),
  );
}

export function setMessageWordSpacingPref(value: number): void {
  const clamped = Math.max(
    MESSAGE_WORD_SPACING_MIN_PX,
    Math.min(value, MESSAGE_WORD_SPACING_MAX_PX),
  );
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${MESSAGE_WORD_SPACING_PREF_KEY}`,
    clamped,
    true,
  );
}

export function getMessageFontFamilyPref(): string {
  const raw = getZoteroPrefs()?.get?.(
    `${config.prefsPrefix}.${MESSAGE_FONT_FAMILY_PREF_KEY}`,
    true,
  );
  return typeof raw === "string" ? raw : "";
}

export function setMessageFontFamilyPref(value: string): void {
  getZoteroPrefs()?.set?.(
    `${config.prefsPrefix}.${MESSAGE_FONT_FAMILY_PREF_KEY}`,
    value,
    true,
  );
}

function stripFontFamilyQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 2) return trimmed;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === `"` && last === `"`) || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function formatFontFamilyToken(raw: string): string | null {
  const token = stripFontFamilyQuotes(
    raw
      .replace(/[\n\r;]/g, " ")
      .replace(/[{}]/g, "")
      .trim(),
  );
  if (!token) return null;
  const lower = token.toLowerCase();
  if (GENERIC_FONT_FAMILIES.has(lower)) return lower;
  if (/^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(token)) return token;
  return `"${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function formatMessageFontFamilyCssValue(value: string): string {
  const tokens = value
    .split(",")
    .map(formatFontFamilyToken)
    .filter((token): token is string => Boolean(token));
  if (!tokens.length) return "inherit";
  const hasGenericFallback = tokens.some((token) =>
    GENERIC_FONT_FAMILIES.has(token.toLowerCase()),
  );
  if (!hasGenericFallback) tokens.push("sans-serif");
  return tokens.join(", ");
}

/** Get/set JSON preferences with error handling */
function getJsonPref(key: string): Record<string, string> {
  const raw =
    (Zotero.Prefs.get(`${config.prefsPrefix}.${key}`, true) as string) || "";
  if (!raw) return {};
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function setJsonPref(key: string, value: Record<string, string>): void {
  Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, JSON.stringify(value), true);
}

/** Which chat a row of prompt shortcuts belongs to. */
export type ShortcutListKind = "paper" | "library";

/** The preferences that hold one chat's shortcuts. */
type ShortcutListPrefs = {
  overrides: string;
  labels: string;
  deleted: string;
  custom: string;
  order: string;
};

function createShortcutList(
  builtins: readonly BuiltinShortcut[],
  prefs: ShortcutListPrefs,
  row: { hiddenPref: string; hiddenByDefault: boolean },
) {
  const hiddenPref = `${config.prefsPrefix}.${row.hiddenPref}`;
  return {
    builtins,
    prefs,
    hiddenByDefault: row.hiddenByDefault,
    /** Whether this chat's row is hidden: the user's last choice, if any. */
    isHidden(): boolean {
      const choice = getZoteroPrefs()?.get?.(hiddenPref, true);
      return typeof choice === "boolean" ? choice : row.hiddenByDefault;
    },
    setHidden: (v: boolean) => getZoteroPrefs()?.set?.(hiddenPref, v, true),
    /** The user's prompts for built-in shortcuts, by ID. */
    getOverrides: () => getJsonPref(prefs.overrides),
    setOverrides: (v: Record<string, string>) =>
      setJsonPref(prefs.overrides, v),
    /** The user's labels for built-in shortcuts, by ID. */
    getLabels: () => getJsonPref(prefs.labels),
    setLabels: (v: Record<string, string>) => setJsonPref(prefs.labels, v),
    /** Built-in shortcuts the user removed from the row. */
    getDeletedIds: () => getStringArrayPref(prefs.deleted),
    setDeletedIds: (v: string[]) => setStringArrayPref(prefs.deleted, v),
    /** Shortcuts the user made. */
    getCustom: () => getCustomShortcutsPref(prefs.custom),
    setCustom: (v: CustomShortcut[]) => setCustomShortcutsPref(prefs.custom, v),
    getOrder: () => getStringArrayPref(prefs.order),
    setOrder: (v: string[]) => setStringArrayPref(prefs.order, v),
    reset(): void {
      clearShortcutPref(prefs.overrides, () => this.setOverrides({}));
      clearShortcutPref(prefs.labels, () => this.setLabels({}));
      clearShortcutPref(prefs.deleted, () => this.setDeletedIds([]));
      clearShortcutPref(prefs.custom, () => this.setCustom([]));
      clearShortcutPref(prefs.order, () => this.setOrder([]));
      logShortcutPrefMaintenance(
        `LLM: Reset shortcuts to defaults (builtins=${builtins.map((shortcut) => shortcut.id).join(",")})`,
      );
    },
  };
}

export type ShortcutList = ReturnType<typeof createShortcutList>;

const SHORTCUTS_PREF = "shortcuts";
const SHORTCUT_LABELS_PREF = "shortcutLabels";
const SHORTCUT_DELETED_PREF = "shortcutDeleted";
const CUSTOM_SHORTCUTS_PREF = "customShortcuts";
const SHORTCUT_ORDER_PREF = "shortcutOrder";
const SHORTCUTS_HIDDEN_PREF = "shortcutsHidden";
const LIBRARY_SHORTCUTS_PREF = "libraryShortcuts";
const LIBRARY_SHORTCUT_LABELS_PREF = "libraryShortcutLabels";
const LIBRARY_SHORTCUT_DELETED_PREF = "libraryShortcutDeleted";
const LIBRARY_CUSTOM_SHORTCUTS_PREF = "libraryCustomShortcuts";
const LIBRARY_SHORTCUT_ORDER_PREF = "libraryShortcutOrder";
const LIBRARY_SHORTCUTS_HIDDEN_PREF = "libraryShortcutsHidden";

/**
 * The two rows of prompt shortcuts. Editing, hiding or showing one never
 * changes the other. Library chat's row waits until the user opens it.
 */
export const SHORTCUT_LISTS: Record<ShortcutListKind, ShortcutList> = {
  paper: createShortcutList(
    BUILTIN_SHORTCUT_FILES,
    {
      overrides: SHORTCUTS_PREF,
      labels: SHORTCUT_LABELS_PREF,
      deleted: SHORTCUT_DELETED_PREF,
      custom: CUSTOM_SHORTCUTS_PREF,
      order: SHORTCUT_ORDER_PREF,
    },
    { hiddenPref: SHORTCUTS_HIDDEN_PREF, hiddenByDefault: false },
  ),
  library: createShortcutList(
    BUILTIN_LIBRARY_SHORTCUT_FILES,
    {
      overrides: LIBRARY_SHORTCUTS_PREF,
      labels: LIBRARY_SHORTCUT_LABELS_PREF,
      deleted: LIBRARY_SHORTCUT_DELETED_PREF,
      custom: LIBRARY_CUSTOM_SHORTCUTS_PREF,
      order: LIBRARY_SHORTCUT_ORDER_PREF,
    },
    { hiddenPref: LIBRARY_SHORTCUTS_HIDDEN_PREF, hiddenByDefault: true },
  ),
};

export function getStringArrayPref(key: string): string[] {
  const raw =
    (Zotero.Prefs.get(`${config.prefsPrefix}.${key}`, true) as string) || "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function setStringArrayPref(key: string, value: string[]): void {
  Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, JSON.stringify(value), true);
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function normalizeShortcutOverridesForMigration(
  overrides: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, prompt] of Object.entries(overrides)) {
    if (!BUILTIN_SHORTCUT_IDS.has(id) || typeof prompt !== "string") continue;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) continue;
    const knownOldPrompts = KNOWN_OLD_BUILTIN_PROMPTS[id] || [];
    const normalizedPrompt = collapseWhitespace(trimmedPrompt);
    if (
      knownOldPrompts.some(
        (oldPrompt) => collapseWhitespace(oldPrompt) === normalizedPrompt,
      )
    ) {
      continue;
    }
    next[id] = trimmedPrompt;
  }
  return next;
}

function normalizeShortcutLabelOverridesForMigration(
  labels: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, label] of Object.entries(labels)) {
    if (!BUILTIN_SHORTCUT_IDS.has(id) || typeof label !== "string") continue;
    const trimmedLabel = label.trim();
    if (!trimmedLabel) continue;
    next[id] = trimmedLabel;
  }
  return next;
}

function normalizeCustomShortcutList(
  customShortcuts: CustomShortcut[],
): CustomShortcut[] {
  const seenIds = new Set<string>();
  const seenContent = new Set<string>();
  const normalized: CustomShortcut[] = [];

  for (const shortcut of customShortcuts) {
    const id = shortcut.id.trim();
    const prompt = shortcut.prompt.trim();
    const label = shortcut.label.trim() || "Custom Shortcut";
    if (!id || !prompt) continue;
    if (ALL_BUILTIN_SHORTCUT_IDS.has(id) || seenIds.has(id)) continue;

    const contentKey = `${label}\u0000${prompt}`;
    if (seenContent.has(contentKey)) continue;
    seenIds.add(id);
    seenContent.add(contentKey);
    normalized.push({ id, label, prompt });
  }

  return normalized;
}

function getCustomShortcutsPref(key: string): CustomShortcut[] {
  const raw =
    (Zotero.Prefs.get(`${config.prefsPrefix}.${key}`, true) as string) || "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const shortcuts: CustomShortcut[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const id =
        typeof (entry as any).id === "string" ? (entry as any).id.trim() : "";
      const label =
        typeof (entry as any).label === "string"
          ? (entry as any).label.trim()
          : "";
      const prompt =
        typeof (entry as any).prompt === "string"
          ? (entry as any).prompt.trim()
          : "";
      if (!id || !prompt) continue;
      shortcuts.push({
        id,
        label: label || "Custom Shortcut",
        prompt,
      });
    }
    return normalizeCustomShortcutList(shortcuts);
  } catch {
    return [];
  }
}

function setCustomShortcutsPref(key: string, value: CustomShortcut[]): void {
  Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, JSON.stringify(value), true);
}

export function createCustomShortcutId(): string {
  const token = Math.random().toString(36).slice(2, 8);
  return `${CUSTOM_SHORTCUT_ID_PREFIX}-${Date.now()}-${token}`;
}

function clearShortcutPref(key: string, fallback: () => void): void {
  const prefName = `${config.prefsPrefix}.${key}`;
  const prefs = getZoteroPrefs();
  if (typeof prefs?.clear === "function") {
    try {
      prefs.clear(prefName, true);
      return;
    } catch {
      // Fall through to the old empty-value behavior for test stubs or older APIs.
    }
  }
  fallback();
}

function logShortcutPrefMaintenance(message: string): void {
  const globalZtoolkit = globalThis as typeof globalThis & {
    ztoolkit?: { log?: (...args: unknown[]) => void };
  };
  try {
    globalZtoolkit.ztoolkit?.log?.(message);
  } catch {
    // Logging must never block pref repair.
  }
}

export function normalizeShortcutOrderForVisibleIds(
  savedOrder: string[],
  currentVisibleIds: string[],
): string[] {
  const visibleSet = new Set(currentVisibleIds);
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const id of savedOrder) {
    if (!visibleSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }

  for (const id of currentVisibleIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }

  return normalized;
}

export function migrateShortcutDefaultsIfNeeded(): void {
  const prefs = getZoteroPrefs();
  const list = SHORTCUT_LISTS.paper;
  const migrationPref = `${config.prefsPrefix}.${SHORTCUT_DEFAULTS_MIGRATION_PREF_KEY}`;
  const currentVersion = Number(prefs?.get?.(migrationPref, true) || 0);
  if (
    Number.isFinite(currentVersion) &&
    currentVersion >= SHORTCUT_DEFAULTS_MIGRATION_VERSION
  ) {
    return;
  }

  const overrides = normalizeShortcutOverridesForMigration(list.getOverrides());
  const labelOverrides = normalizeShortcutLabelOverridesForMigration(
    list.getLabels(),
  );
  const deletedIds = dedupeStrings(list.getDeletedIds())
    .filter((id) => BUILTIN_SHORTCUT_IDS.has(id))
    .filter((id) => !BUILTIN_IDS_RESTORED_ON_MIGRATION.has(id));
  const customShortcuts = normalizeCustomShortcutList(list.getCustom());
  const customIds = customShortcuts.map((shortcut) => shortcut.id);
  const visibleBuiltinIds = BUILTIN_SHORTCUT_FILES.map(
    (shortcut) => shortcut.id,
  ).filter((id) => !deletedIds.includes(id));
  const visibleIds = [...visibleBuiltinIds, ...customIds];
  const shortcutOrder = normalizeShortcutOrderForVisibleIds(
    list.getOrder(),
    visibleIds,
  );

  list.setOverrides(overrides);
  list.setLabels(labelOverrides);
  list.setDeletedIds(deletedIds);
  list.setCustom(customShortcuts);
  list.setOrder(shortcutOrder);
  prefs?.set?.(migrationPref, SHORTCUT_DEFAULTS_MIGRATION_VERSION, true);
  logShortcutPrefMaintenance(
    `LLM: Migrated shortcut defaults to v${SHORTCUT_DEFAULTS_MIGRATION_VERSION} (previous=${currentVersion || 0}, builtins=${BUILTIN_SHORTCUT_FILES.map((shortcut) => shortcut.id).join(",")})`,
  );
}

function getAssistantNoteMap(): Record<string, string> {
  try {
    return getJsonPref(ASSISTANT_NOTE_MAP_PREF_KEY);
  } catch (err) {
    appLogger.warn("LLM: Failed to read assistantNoteMap pref:", err);
    return {};
  }
}

function setAssistantNoteMap(value: Record<string, string>): void {
  try {
    setJsonPref(ASSISTANT_NOTE_MAP_PREF_KEY, value);
  } catch (err) {
    appLogger.warn("LLM: Failed to write assistantNoteMap pref:", err);
  }
}

export function removeAssistantNoteMapEntry(parentItemId: number): void {
  const parentKey = String(parentItemId);
  const map = getAssistantNoteMap();
  if (!(parentKey in map)) return;
  delete map[parentKey];
  setAssistantNoteMap(map);
}

export function getTrackedAssistantNoteForParent(
  parentItemId: number,
): Zotero.Item | null {
  const parentKey = String(parentItemId);
  const map = getAssistantNoteMap();
  const rawNoteId = map[parentKey];
  if (!rawNoteId) return null;
  const noteId = Number.parseInt(rawNoteId, 10);
  if (!Number.isFinite(noteId) || noteId <= 0) {
    removeAssistantNoteMapEntry(parentItemId);
    return null;
  }
  let note: Zotero.Item | null = null;
  try {
    note = Zotero.Items.get(noteId) || null;
  } catch {
    appLogger.warn(`LLM: Failed to get note item ${noteId}`);
    removeAssistantNoteMapEntry(parentItemId);
    return null;
  }
  if (
    !note ||
    !note.isNote?.() ||
    note.deleted ||
    note.parentID !== parentItemId
  ) {
    removeAssistantNoteMapEntry(parentItemId);
    return null;
  }
  return note;
}

export function rememberAssistantNoteForParent(
  parentItemId: number,
  noteId: number,
): void {
  if (!Number.isFinite(noteId) || noteId <= 0) return;
  const map = getAssistantNoteMap();
  map[String(parentItemId)] = String(noteId);
  setAssistantNoteMap(map);
}

// =============================================================================
// Locked Global Conversation Preference
// =============================================================================

const LOCKED_GLOBAL_CONVERSATION_PREF_KEY = "lockedGlobalConversation";

/**
 * Returns the conversation key that is locked as the default open-chat session
 * for the given library, or null if no lock is active.
 */
export function getLockedGlobalConversationKey(
  libraryID: number,
): number | null {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return null;
  const prefKey = `${config.prefsPrefix}.${LOCKED_GLOBAL_CONVERSATION_PREF_KEY}.${Math.floor(libraryID)}`;
  const raw = getZoteroPrefs()?.get?.(prefKey, true);
  const normalized = Number(raw);
  if (!Number.isFinite(normalized) || normalized <= 0) return null;
  const conversationKey = Math.floor(normalized);
  if (conversationKey === GLOBAL_CONVERSATION_KEY_BASE) {
    return buildDefaultUpstreamGlobalConversationKey(libraryID);
  }
  return isUpstreamGlobalConversationKey(conversationKey)
    ? conversationKey
    : null;
}

/**
 * Locks (or unlocks) a global-chat session as the default for the given library.
 * Pass null or 0 to clear the lock.
 */
export function setLockedGlobalConversationKey(
  libraryID: number,
  key: number | null,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const prefKey = `${config.prefsPrefix}.${LOCKED_GLOBAL_CONVERSATION_PREF_KEY}.${Math.floor(libraryID)}`;
  if (key === null || !Number.isFinite(key) || key <= 0) {
    getZoteroPrefs()?.set?.(prefKey, 0, true);
  } else {
    getZoteroPrefs()?.set?.(prefKey, Math.floor(key), true);
  }
}
