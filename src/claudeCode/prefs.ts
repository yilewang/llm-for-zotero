import {
  isRuntimeConversationSystemEnabled,
  setRuntimeConversationSystemEnabled,
} from "../shared/conversationSystemPrefs";
import {
  normalizeClaudePermissionMode,
  type ClaudePermissionMode,
} from "../shared/claudePermissionMode";
import {
  DEFAULT_CLAUDE_RUNTIME_MODEL,
  CLAUDE_REASONING_OPTIONS,
  getClaudeAllocatedConversationKeyRange,
  getClaudeGlobalConversationKeyRange,
  getClaudePaperConversationKeyRange,
  type ClaudeReasoningMode,
  type ClaudeRuntimeModel,
} from "./constants";
import { buildClaudeLibraryStateKey } from "./state";
import { getClaudeProfileSignature } from "./projectSkills";
import { getManagedClaudeBridgeBaseUrl } from "./bridgeEndpoint";
import {
  forgetPaperRestoreTarget,
  getPaperRestoreTarget,
  rememberPaperRestoreTarget,
} from "../shared/paperConversationRestore";
import {
  getZoteroPrefs,
  prefKey,
  readPositiveIntMapPref,
  readPositiveIntPref,
  readStringMapPref,
  readStringPref,
  writePref,
} from "../utils/pluginPrefs";

function setJsonPref(key: string, value: Record<string, number>): void {
  writePref(key, JSON.stringify(value));
}

function setJsonStringPref(key: string, value: Record<string, string>): void {
  writePref(key, JSON.stringify(value));
}

export function getLastUsedClaudeConversationMode(
  libraryID: number,
): "global" | "paper" | null {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return null;
  const map = readStringMapPref("claudeCodeConversationModeMap");
  const value = map[buildGlobalConversationMapKey(libraryID)];
  return value === "global" || value === "paper" ? value : null;
}

export function setLastUsedClaudeConversationMode(
  libraryID: number,
  mode: "global" | "paper",
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const normalizedMode = mode === "global" ? "global" : "paper";
  const map = readStringMapPref("claudeCodeConversationModeMap");
  map[buildGlobalConversationMapKey(libraryID)] = normalizedMode;
  setJsonStringPref("claudeCodeConversationModeMap", map);
}

export function removeLastUsedClaudeConversationMode(libraryID: number): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const map = readStringMapPref("claudeCodeConversationModeMap");
  delete map[buildGlobalConversationMapKey(libraryID)];
  setJsonStringPref("claudeCodeConversationModeMap", map);
}

export function isClaudeCodeModeEnabled(): boolean {
  return isRuntimeConversationSystemEnabled("claude_code");
}

export function setClaudeCodeModeEnabled(enabled: boolean): void {
  setRuntimeConversationSystemEnabled("claude_code", enabled);
}

export const DEFAULT_CLAUDE_BRIDGE_URL = "http://127.0.0.1:19787";

export type ClaudeBridgeMode = "managed" | "custom";

function normalizeCustomClaudeBridgeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_CLAUDE_BRIDGE_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function isDefaultClaudeBridgeUrl(raw: string): boolean {
  const normalized = normalizeCustomClaudeBridgeUrl(raw)
    .replace(/\/+$/, "")
    .toLowerCase();
  return (
    normalized === "http://127.0.0.1:19787" ||
    normalized === "http://localhost:19787"
  );
}

/**
 * "managed": the plugin starts its own bridge. "custom": the user runs a
 * bridge themselves (WSL, another machine, development) at the Bridge URL.
 * Until the user chooses, someone who had pointed the Bridge URL somewhere
 * other than the old default keeps their own bridge.
 */
export function getClaudeBridgeMode(): ClaudeBridgeMode {
  const explicit = readStringPref("claudeCodeBridgeMode").trim();
  if (explicit === "managed" || explicit === "custom") return explicit;
  return isDefaultClaudeBridgeUrl(readStringPref("agentBackendBridgeUrl"))
    ? "managed"
    : "custom";
}

/** True while the user has not chosen a mode and it comes from the URL. */
export function isClaudeBridgeModeImplicit(): boolean {
  const explicit = readStringPref("claudeCodeBridgeMode").trim();
  return explicit !== "managed" && explicit !== "custom";
}

export function setClaudeBridgeMode(mode: ClaudeBridgeMode): void {
  writePref("claudeCodeBridgeMode", mode);
}

/** The Bridge URL the user typed, used only in "custom" mode. */
export function getCustomClaudeBridgeUrl(): string {
  return normalizeCustomClaudeBridgeUrl(
    readStringPref("agentBackendBridgeUrl"),
  );
}

export function getClaudeBridgeUrl(): string {
  if (getClaudeBridgeMode() === "managed") {
    return getManagedClaudeBridgeBaseUrl();
  }
  return getCustomClaudeBridgeUrl();
}

export function getClaudeBridgeNodePathPref(): string {
  return readStringPref("claudeCodeNodePath").trim();
}

export function setClaudeBridgeNodePathPref(path: string): void {
  writePref("claudeCodeNodePath", path.trim());
}

export function getClaudeCliPathPref(): string {
  return readStringPref("claudeCodeCliPath").trim();
}

export function setClaudeCliPathPref(path: string): void {
  writePref("claudeCodeCliPath", path.trim());
}

/** Extra command-line options passed to the managed bridge unchanged. */
export function getClaudeBridgeExtraArgsPref(): string {
  return readStringPref("claudeCodeBridgeExtraArgs").trim();
}

export function setClaudeBridgeExtraArgsPref(value: string): void {
  writePref("claudeCodeBridgeExtraArgs", value.trim());
}

export function hasShownClaudeLegacyDaemonNotice(): boolean {
  return (
    getZoteroPrefs()?.get?.(
      prefKey("claudeCodeLegacyDaemonNoticeShown"),
      true,
    ) === true
  );
}

/** Hidden kill switch for the probe of the old bridge on port 19787. */
export function isClaudeLegacyDaemonCheckEnabled(): boolean {
  return (
    getZoteroPrefs()?.get?.(prefKey("claudeCodeLegacyDaemonCheck"), true) !==
    false
  );
}

export function markClaudeLegacyDaemonNoticeShown(): void {
  writePref("claudeCodeLegacyDaemonNoticeShown", true);
}

export function setClaudeBridgeUrl(url: string): void {
  // While no mode is saved, the mode comes from the URL. Save the current
  // mode first so that typing a URL never changes it.
  if (!readStringPref("claudeCodeBridgeMode").trim()) {
    setClaudeBridgeMode(getClaudeBridgeMode());
  }
  writePref("agentBackendBridgeUrl", url.trim());
}

export function getClaudeConfigSourcePref():
  | "default"
  | "user-only"
  | "zotero-only" {
  const raw = readStringPref("agentClaudeConfigSource").trim().toLowerCase();
  if (raw === "user-level" || raw === "user-only") return "user-only";
  if (raw === "zotero-specific" || raw === "zotero-only") return "zotero-only";
  return "default";
}

export function getClaudeSettingSourcesByPref(): Array<
  "user" | "project" | "local"
> {
  const source = getClaudeConfigSourcePref();
  if (source === "user-only") return ["user"];
  if (source === "zotero-only") return ["project", "local"];
  return ["user", "project", "local"];
}

export function getClaudeSettingSourcesCsvByPref(): string {
  return getClaudeSettingSourcesByPref().join(",");
}

export function getClaudePermissionModePref(): ClaudePermissionMode {
  return normalizeClaudePermissionMode(
    readStringPref("claudeCodePermissionMode"),
  );
}

export function setClaudePermissionModePref(mode: ClaudePermissionMode): void {
  writePref("claudeCodePermissionMode", normalizeClaudePermissionMode(mode));
}

export function getClaudeRuntimeModelPref(): ClaudeRuntimeModel {
  return (
    readStringPref("claudeCodeModel").trim() || DEFAULT_CLAUDE_RUNTIME_MODEL
  );
}

export function setClaudeRuntimeModelPref(model: string): void {
  const normalized = model.trim();
  if (!normalized) return;
  writePref("claudeCodeModel", normalized);
}

export function getClaudeReasoningModePref(): ClaudeReasoningMode {
  const raw = readStringPref("claudeCodeReasoning").trim().toLowerCase();
  return CLAUDE_REASONING_OPTIONS.includes(raw as ClaudeReasoningMode)
    ? (raw as ClaudeReasoningMode)
    : "auto";
}

export function setClaudeReasoningModePref(mode: ClaudeReasoningMode): void {
  if (!CLAUDE_REASONING_OPTIONS.includes(mode)) return;
  writePref("claudeCodeReasoning", mode);
}

/** Whether Claude Code runs in fast mode on models that support it. */
export function getClaudeFastModePref(): boolean {
  return getZoteroPrefs()?.get?.(prefKey("claudeCodeFastMode"), true) === true;
}

export function setClaudeFastModePref(on: boolean): void {
  writePref("claudeCodeFastMode", on);
}

export function isClaudeBlockStreamingEnabled(): boolean {
  const value = getZoteroPrefs()?.get?.(
    prefKey("claudeCodeBlockStreaming"),
    true,
  );
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return false;
}

export function setClaudeBlockStreamingEnabled(enabled: boolean): void {
  writePref("claudeCodeBlockStreaming", Boolean(enabled));
}

export function isClaudeAutoCompactEnabled(): boolean {
  const value = getZoteroPrefs()?.get?.(prefKey("claudeCodeAutoCompact"), true);
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return false;
}

export function setClaudeAutoCompactEnabled(enabled: boolean): void {
  writePref("claudeCodeAutoCompact", Boolean(enabled));
}

export function getClaudeAutoCompactThresholdPercent(): number {
  const value = getZoteroPrefs()?.get?.(
    prefKey("claudeCodeAutoCompactThreshold"),
    true,
  );
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(80, Math.max(30, Math.round(parsed)));
}

export function setClaudeAutoCompactThresholdPercent(value: number): void {
  const normalized = Math.min(80, Math.max(30, Math.round(value)));
  writePref("claudeCodeAutoCompactThreshold", normalized);
}

export function getClaudeManagedInstructionTemplatePref(): string {
  return readStringPref("claudeCodeManagedInstructionTemplate").replace(
    /\r\n?/g,
    "\n",
  );
}

export function setClaudeManagedInstructionTemplatePref(value: string): string {
  const normalized = String(value || "")
    .replace(/\r\n?/g, "\n")
    .trim();
  writePref("claudeCodeManagedInstructionTemplate", normalized);
  return normalized;
}

function buildLegacyGlobalConversationMapKey(libraryID: number): string {
  return String(Math.floor(libraryID));
}

function buildGlobalConversationMapKey(libraryID: number): string {
  return buildClaudeLibraryStateKey(libraryID);
}

export function isConversationKeyInRange(
  value: number,
  kind: "global" | "paper",
): boolean {
  if (!Number.isFinite(value) || value <= 0) return false;
  const range =
    kind === "global"
      ? getClaudeGlobalConversationKeyRange()
      : getClaudePaperConversationKeyRange();
  return value >= range.start && value < range.endExclusive;
}

function isConversationKeyInAllocatedRange(
  value: number,
  kind: "global" | "paper",
): boolean {
  if (!Number.isFinite(value) || value <= 0) return false;
  const range = getClaudeAllocatedConversationKeyRange(kind);
  return value >= range.start && value < range.endExclusive;
}

function getScopedLegacyAllocatedConversationKey(
  kind: "global" | "paper",
): number | null {
  const value = readPositiveIntPref(
    kind === "global"
      ? "claudeCodeLastAllocatedGlobalConversationKey"
      : "claudeCodeLastAllocatedPaperConversationKey",
  );
  return value && isConversationKeyInAllocatedRange(value, kind) ? value : null;
}

export function getLastUsedClaudeGlobalConversationKey(
  libraryID: number,
): number | null {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return null;
  const map = readPositiveIntMapPref("claudeCodeGlobalConversationMap");
  const scopedValue = Number(map[buildGlobalConversationMapKey(libraryID)]);
  if (Number.isFinite(scopedValue) && scopedValue > 0) {
    return isConversationKeyInRange(scopedValue, "global")
      ? Math.floor(scopedValue)
      : null;
  }
  const legacyValue = Number(
    map[buildLegacyGlobalConversationMapKey(libraryID)],
  );
  if (!Number.isFinite(legacyValue) || legacyValue <= 0) return null;
  return isConversationKeyInRange(legacyValue, "global")
    ? Math.floor(legacyValue)
    : null;
}

export function setLastUsedClaudeGlobalConversationKey(
  libraryID: number,
  conversationKey: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  if (!isConversationKeyInRange(conversationKey, "global")) return;
  const map = readPositiveIntMapPref("claudeCodeGlobalConversationMap");
  map[buildGlobalConversationMapKey(libraryID)] = Math.floor(conversationKey);
  setJsonPref("claudeCodeGlobalConversationMap", map);
}

export function removeLastUsedClaudeGlobalConversationKey(
  libraryID: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  const map = readPositiveIntMapPref("claudeCodeGlobalConversationMap");
  const scopedKey = buildGlobalConversationMapKey(libraryID);
  const removed = Number(map[scopedKey]);
  delete map[scopedKey];
  // The getter falls back to the pre-scope entry when the scoped one is
  // gone, so the entry it would read must go too. A pre-scope entry that
  // names a different chat is left alone, as is another profile's key
  // (outside this range).
  const legacyKey = buildLegacyGlobalConversationMapKey(libraryID);
  const legacy = Number(map[legacyKey]);
  if (
    isConversationKeyInRange(legacy, "global") &&
    (!(removed > 0) || legacy === removed)
  ) {
    delete map[legacyKey];
  }
  setJsonPref("claudeCodeGlobalConversationMap", map);
}

export function getLastUsedClaudePaperConversationKey(
  libraryID: number,
  paperItemID: number,
): number | null {
  return getPaperRestoreTarget({
    system: "claude_code",
    libraryID,
    paperItemID,
  });
}

export function setLastUsedClaudePaperConversationKey(
  libraryID: number,
  paperItemID: number,
  conversationKey: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(paperItemID) || paperItemID <= 0) return;
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  if (!isConversationKeyInRange(conversationKey, "paper")) return;
  rememberPaperRestoreTarget(
    { system: "claude_code", libraryID, paperItemID },
    conversationKey,
  );
}

export function removeLastUsedClaudePaperConversationKey(
  libraryID: number,
  paperItemID: number,
): void {
  if (!Number.isFinite(libraryID) || libraryID <= 0) return;
  if (!Number.isFinite(paperItemID) || paperItemID <= 0) return;
  forgetPaperRestoreTarget({ system: "claude_code", libraryID, paperItemID });
}

function buildLastAllocatedMapKey(kind: "global" | "paper"): string {
  return `${getClaudeProfileSignature()}:${kind}`;
}

export function getLastAllocatedClaudeGlobalConversationKey(): number | null {
  const map = readPositiveIntMapPref(
    "claudeCodeLastAllocatedConversationKeyMap",
  );
  const value = Number(map[buildLastAllocatedMapKey("global")]);
  if (
    Number.isFinite(value) &&
    isConversationKeyInAllocatedRange(value, "global")
  ) {
    return Math.floor(value);
  }
  return getScopedLegacyAllocatedConversationKey("global");
}

export function setLastAllocatedClaudeGlobalConversationKey(
  conversationKey: number,
): void {
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  if (!isConversationKeyInAllocatedRange(conversationKey, "global")) return;
  const current = getLastAllocatedClaudeGlobalConversationKey() || 0;
  const normalized = Math.floor(conversationKey);
  if (normalized <= current) return;
  const map = readPositiveIntMapPref(
    "claudeCodeLastAllocatedConversationKeyMap",
  );
  map[buildLastAllocatedMapKey("global")] = normalized;
  setJsonPref("claudeCodeLastAllocatedConversationKeyMap", map);
  writePref("claudeCodeLastAllocatedGlobalConversationKey", normalized);
}

export function getLastAllocatedClaudePaperConversationKey(): number | null {
  const map = readPositiveIntMapPref(
    "claudeCodeLastAllocatedConversationKeyMap",
  );
  const value = Number(map[buildLastAllocatedMapKey("paper")]);
  if (
    Number.isFinite(value) &&
    isConversationKeyInAllocatedRange(value, "paper")
  ) {
    return Math.floor(value);
  }
  return getScopedLegacyAllocatedConversationKey("paper");
}

export function setLastAllocatedClaudePaperConversationKey(
  conversationKey: number,
): void {
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  if (!isConversationKeyInAllocatedRange(conversationKey, "paper")) return;
  const current = getLastAllocatedClaudePaperConversationKey() || 0;
  const normalized = Math.floor(conversationKey);
  if (normalized <= current) return;
  const map = readPositiveIntMapPref(
    "claudeCodeLastAllocatedConversationKeyMap",
  );
  map[buildLastAllocatedMapKey("paper")] = normalized;
  setJsonPref("claudeCodeLastAllocatedConversationKeyMap", map);
  writePref("claudeCodeLastAllocatedPaperConversationKey", normalized);
}
