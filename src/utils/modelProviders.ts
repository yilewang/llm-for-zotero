import { DEFAULT_TEMPERATURE } from "./llmDefaults";
import {
  normalizeMaxTokens,
  normalizeOptionalInputTokenCap,
  normalizeTemperature,
} from "./normalization";
import { normalizeModelInputModeForRuntime } from "./modelInputMode";
import {
  isProviderProtocol,
  normalizeProviderProtocolForAuthMode,
  type ModelProviderAuthMode,
  type ProviderProtocol,
} from "./providerProtocol";
import {
  detectProviderPreset,
  getProviderPreset,
  normalizeProviderPresetId,
  providerPresetCatalogRequiresApiKey,
  resolveProviderPresetId,
} from "./providerPresets";
import type { ProviderPresetId } from "./providerPresets";
import type { ModelInputMode, OutputTokenLimitSetting } from "../shared/types";
import {
  getModelCatalogRevision,
  getModelCatalogStatus,
  MODEL_MAKERS,
  readCatalogModels,
  recognizeModelMaker,
  refreshModelCatalog,
} from "../modelCapabilities";
import { normalizeProfileOverride } from "../modelCapabilities";
import type {
  DiscoveredModel,
  ModelCatalogIdentity,
  ModelProfileOverride,
} from "../modelCapabilities";
import { CODEX_DIRECT_RESPONSES_URL } from "../codexAuth/auth";
import {
  getCodexDirectCatalogSnapshot,
  loadCodexDirectCatalog,
} from "../codexAuth/modelCatalog";
import { WEBCHAT_TARGETS } from "../webchat/types";
import { trimmedString } from "../core/values";
import {
  getZoteroPrefs,
  prefKey,
  readStringPref,
  writePref,
} from "./pluginPrefs";

export type LegacyModelSlotKey =
  | "primary"
  | "secondary"
  | "tertiary"
  | "quaternary";

export type AdvancedModelConfig = {
  temperature: number;
  outputTokenLimit: OutputTokenLimitSetting;
  inputTokenCap?: number;
  inputMode?: ModelInputMode;
  /**
   * User-authored capability overrides for this model. Absent when the user has
   * not edited anything — never `{}`, so that Reset is indistinguishable from
   * never having edited.
   */
  profileOverride?: ModelProfileOverride;
};

export type ModelProviderModel = AdvancedModelConfig & {
  id: string;
  model: string;
  /** Per-model protocol override. When set, overrides the group-level protocol. */
  providerProtocol?: ProviderProtocol;
};

export type { ModelProviderAuthMode };

export type ConfigurableModelProviderAuthMode = Exclude<
  ModelProviderAuthMode,
  "codex_auth" | "webchat"
>;

/**
 * What the user chose to show or hide in the model picker, by
 * `maker:<maker>` or `model:<model id, lower case>`. A model's own choice wins
 * over its maker's; everything else is shown.
 */
export type ModelVisibility = Record<string, boolean>;

export type StandardModelProviderGroup = {
  id: string;
  apiBase: string;
  apiKey: string;
  authMode: ConfigurableModelProviderAuthMode;
  providerProtocol: ProviderProtocol;
  models: ModelProviderModel[];
  /** When "customized", UI shows Customized and allows editing URL; when undefined, preset is derived from apiBase. */
  presetIdOverride?: ProviderPresetId;
  /** The request format the user chose for the whole provider; absent is automatic. */
  protocolOverride?: ProviderProtocol;
  modelVisibility?: ModelVisibility;
};

export type CodexDirectModelRow = {
  id: string;
  model: string;
};

export type WebChatTargetRow = {
  id: string;
  model: string;
};

export type WebChatProviderGroup = {
  id: string;
  apiBase?: undefined;
  apiKey?: undefined;
  authMode: "webchat";
  providerProtocol: "web_sync";
  models: WebChatTargetRow[];
  presetIdOverride?: undefined;
};

export type CodexDirectProviderGroup = {
  id: string;
  apiBase: typeof CODEX_DIRECT_RESPONSES_URL;
  apiKey: "";
  authMode: "codex_auth";
  providerProtocol: "codex_responses";
  models: CodexDirectModelRow[];
  presetIdOverride?: undefined;
  modelVisibility?: ModelVisibility;
};

export type ModelProviderGroup =
  | StandardModelProviderGroup
  | CodexDirectProviderGroup
  | WebChatProviderGroup;

type RuntimeModelEntryBase = {
  entryId: string;
  groupId: string;
  model: string;
  apiBase: string;
  apiKey: string;
  providerProtocol: ProviderProtocol;
  providerLabel: string;
  providerOrder: number;
  displayModelLabel: string;
  catalogAvailability?: "available" | "unverified" | "saved-unavailable";
  /** Added or adjusted in Settings, rather than only listed by the provider. */
  saved?: boolean;
};

export type RuntimeModelEntry = RuntimeModelEntryBase &
  (
    | {
        authMode: Exclude<ModelProviderAuthMode, "webchat">;
        advanced: AdvancedModelConfig;
      }
    | {
        authMode: "webchat";
        providerProtocol: "web_sync";
        advanced?: never;
      }
  );

/** Display labels can coincide even when the Settings presets differ. */
export function groupModelChoices(entries: readonly RuntimeModelEntry[]) {
  const groups = new Map<string, RuntimeModelEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.groupId);
    if (group) group.push(entry);
    else groups.set(entry.groupId, [entry]);
  }
  return Array.from(groups, ([groupId, entries]) => ({
    groupId,
    providerLabel: entries[0].providerLabel,
    entries,
  }));
}

export type LegacyModelSlot = AdvancedModelConfig & {
  key: LegacyModelSlotKey;
  apiBase: string;
  apiKey: string;
  model: string;
};

export type LegacyMigrationResult = {
  groups: ModelProviderGroup[];
  legacyToEntryId: Partial<Record<LegacyModelSlotKey, string>>;
};

type AdvancedModelConfigInput = {
  temperature?: number | string | null;
  outputTokenLimit?: unknown;
  inputTokenCap?: number | string | null;
  inputMode?: unknown;
  profileOverride?: unknown;
};

const MODEL_PROVIDER_GROUPS_PREF_KEY = "modelProviderGroups";
const MODEL_PROVIDER_GROUPS_MIGRATION_VERSION_PREF_KEY =
  "modelProviderGroupsMigrationVersion";
const OUTPUT_TOKEN_AUTO_MIGRATION_NOTICE_PREF_KEY =
  "outputTokenAutoMigrationNoticePending";
const LAST_USED_MODEL_ENTRY_ID_PREF_KEY = "lastUsedModelEntryId";
const RECENT_MODEL_ENTRY_IDS_PREF_KEY = "recentModelEntryIds";
/** How many models the picker repeats on top of its full list. */
const RECENT_MODEL_COUNT = 5;
const LEGACY_LAST_MODEL_PROFILE_PREF_KEY = "lastUsedModelProfile";
const MODEL_PROVIDER_GROUPS_MIGRATION_VERSION = 9;
const modelProviderGroupListeners = new Set<() => void>();

function getMigrationVersion(): number {
  const value = getZoteroPrefs()?.get?.(
    prefKey(MODEL_PROVIDER_GROUPS_MIGRATION_VERSION_PREF_KEY),
    true,
  );
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
}

function createId(prefix: "provider" | "model"): string {
  const token = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${token}`;
}

function normalizeApiBase(apiBase: string): string {
  return trimmedString(apiBase).replace(/\/+$/, "");
}

function normalizeProviderAuthMode(value: unknown): ModelProviderAuthMode {
  if (value === "codex_auth") return "codex_auth";
  if (value === "codex_app_server") return "codex_app_server";
  if (value === "copilot_auth") return "copilot_auth";
  if (value === "webchat") return "webchat"; // [webchat]
  return "api_key";
}

function normalizeAdvancedModelConfig(
  value?: AdvancedModelConfigInput | null,
  runtimeMode?: unknown,
): AdvancedModelConfig {
  const inputMode = normalizeModelInputModeForRuntime(
    value?.inputMode,
    runtimeMode,
  );
  // Validated but NOT gated by forModel here: this normalization also feeds
  // the storage round-trip, and gating at this layer would silently drop a
  // dormant override from the pref store on the next save. Dormancy is
  // enforced where the override is consumed — `applyProfileOverride` for
  // capabilities, `resolveUserExtraBody` for request parameters.
  const profileOverride = normalizeProfileOverride(value?.profileOverride);
  const rawOutputTokenLimit = value?.outputTokenLimit;
  const outputTokenLimit: OutputTokenLimitSetting =
    rawOutputTokenLimit &&
    typeof rawOutputTokenLimit === "object" &&
    !Array.isArray(rawOutputTokenLimit) &&
    (rawOutputTokenLimit as { mode?: unknown }).mode === "custom"
      ? {
          mode: "custom",
          tokens: normalizeMaxTokens(
            (rawOutputTokenLimit as { tokens?: number | string }).tokens,
          ),
        }
      : { mode: "auto" };
  return {
    temperature: normalizeTemperature(
      `${value?.temperature ?? DEFAULT_TEMPERATURE}`,
    ),
    outputTokenLimit,
    inputTokenCap: normalizeOptionalInputTokenCap(value?.inputTokenCap),
    ...(inputMode ? { inputMode } : {}),
    ...(profileOverride ? { profileOverride } : {}),
  };
}

export function deriveProviderLabel(
  apiBase: string,
  providerIndex?: number,
): string {
  const normalizedBase = normalizeApiBase(apiBase);
  if (!normalizedBase) {
    return `Provider ${providerIndex || 1}`;
  }

  const host = extractProviderHost(normalizedBase);
  if (!host) {
    return `Provider ${providerIndex || 1}`;
  }
  const presetId = detectProviderPreset(normalizedBase);
  if (presetId !== "customized") {
    return getProviderPreset(presetId).label;
  }
  const lowerHost = host.toLowerCase();

  if (
    lowerHost === "generativelanguage.googleapis.com" ||
    lowerHost.endsWith(".generativelanguage.googleapis.com") ||
    lowerHost.includes("gemini")
  ) {
    return "Gemini";
  }
  if (lowerHost.includes("githubcopilot.com")) return "GitHub Copilot";
  if (lowerHost.includes("openai.com") || lowerHost === "chatgpt.com") {
    return "OpenAI";
  }
  if (lowerHost.includes("anthropic.com")) return "Anthropic";
  if (lowerHost.includes("minimax")) return "MiniMax";
  if (lowerHost.includes("bigmodel.cn") || lowerHost.includes("z.ai")) {
    return "GLM";
  }
  if (lowerHost.includes("deepseek.com")) return "DeepSeek";
  if (lowerHost.includes("moonshot.ai") || lowerHost.includes("moonshot.cn")) {
    return "Kimi";
  }
  if (lowerHost.includes("together.ai") || lowerHost.includes("together.xyz")) {
    return "Together.ai";
  }
  if (lowerHost.includes("openrouter.ai")) return "OpenRouter";
  if (lowerHost === "x.ai" || lowerHost.endsWith(".x.ai")) return "Grok";
  if (lowerHost.includes("groq.com")) return "Groq";
  if (lowerHost.includes("dashscope") || lowerHost.includes("aliyuncs.com")) {
    return "Qwen";
  }
  if (lowerHost.includes("siliconflow.")) return "SiliconFlow";

  return host;
}

function extractProviderHost(apiBase: string): string {
  const normalizedBase = normalizeApiBase(apiBase);
  if (!normalizedBase) return "";
  try {
    const parsed = new URL(normalizedBase);
    return parsed.hostname.trim().toLowerCase();
  } catch (_err) {
    const fallback = normalizedBase
      .replace(/^[a-z]+:\/\//i, "")
      .split("/")[0]
      .trim()
      .toLowerCase();
    return fallback;
  }
}

type RawProviderGroup = {
  id?: unknown;
  apiBase?: unknown;
  apiKey?: unknown;
  authMode?: unknown;
  providerProtocol?: unknown;
  models?: unknown;
  codexDirectModel?: unknown;
  selectedModel?: unknown;
  presetIdOverride?: unknown;
  protocolOverride?: unknown;
  modelVisibility?: unknown;
};

function normalizeModelVisibility(value: unknown): {
  modelVisibility?: ModelVisibility;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const choices = Object.entries(value).filter(
    ([key, shown]) =>
      typeof shown === "boolean" && /^(?:maker|model):./.test(key),
  );
  return choices.length ? { modelVisibility: Object.fromEntries(choices) } : {};
}

function normalizeCodexDirectModelRow(
  model: unknown,
): CodexDirectModelRow | null {
  if (!model || typeof model !== "object") return null;
  const rawModel = model as { id?: unknown; model?: unknown };
  return {
    id:
      typeof rawModel.id === "string" && rawModel.id.trim()
        ? rawModel.id.trim()
        : createId("model"),
    model: trimmedString(rawModel.model),
  };
}

function dedupeCodexDirectModelRows(
  rows: CodexDirectModelRow[],
): CodexDirectModelRow[] {
  const seenModels = new Set<string>();
  const seenIds = new Set<string>();
  const result: CodexDirectModelRow[] = [];
  let hasEmptyRow = false;
  for (const row of rows) {
    const modelKey = row.model.toLowerCase();
    if (modelKey && seenModels.has(modelKey)) continue;
    if (!modelKey && hasEmptyRow) continue;
    const id = seenIds.has(row.id) ? createId("model") : row.id;
    seenIds.add(id);
    if (modelKey) {
      seenModels.add(modelKey);
    } else {
      hasEmptyRow = true;
    }
    result.push({ id, model: row.model });
  }
  return result;
}

function normalizeWebChatTargetRows(models: unknown): WebChatTargetRow[] {
  const supportedByName = new Map(
    WEBCHAT_TARGETS.map((target) => [
      target.modelName.toLowerCase(),
      target.modelName,
    ]),
  );
  const rawRows = Array.isArray(models) ? models : [];
  const rows: WebChatTargetRow[] = [];
  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  let firstRowId = "";
  for (const value of rawRows) {
    if (!value || typeof value !== "object") continue;
    const raw = value as { id?: unknown; model?: unknown };
    const rawId = trimmedString(raw.id);
    firstRowId ||= rawId;
    const model = supportedByName.get(trimmedString(raw.model).toLowerCase());
    if (!model || seenTargets.has(model)) continue;
    const id = rawId && !seenIds.has(rawId) ? rawId : createId("model");
    seenIds.add(id);
    seenTargets.add(model);
    rows.push({ id, model });
  }
  if (!rows.length) {
    rows.push({ id: firstRowId || createId("model"), model: "chatgpt.com" });
  }
  return rows;
}

function normalizeGroup(
  group: unknown,
  migrateStoredDefaults: boolean,
): ModelProviderGroup | null {
  if (!group || typeof group !== "object") return null;
  const rawGroup = group as RawProviderGroup;

  const authMode = normalizeProviderAuthMode(rawGroup.authMode);
  const id =
    typeof rawGroup.id === "string" && rawGroup.id.trim()
      ? rawGroup.id.trim()
      : createId("provider");
  if (authMode === "codex_auth") {
    const models = dedupeCodexDirectModelRows(
      Array.isArray(rawGroup.models)
        ? rawGroup.models
            .map(normalizeCodexDirectModelRow)
            .filter((entry): entry is CodexDirectModelRow => Boolean(entry))
        : [],
    );
    const selectedModel =
      trimmedString(rawGroup.selectedModel) ||
      trimmedString(rawGroup.codexDirectModel);
    if (
      selectedModel &&
      !models.some(
        (row) => row.model.toLowerCase() === selectedModel.toLowerCase(),
      )
    ) {
      models.push({ id: createId("model"), model: selectedModel });
    }
    if (!models.length) models.push({ id: createId("model"), model: "" });
    return {
      id,
      apiBase: CODEX_DIRECT_RESPONSES_URL,
      apiKey: "",
      authMode: "codex_auth",
      providerProtocol: "codex_responses",
      models,
      ...normalizeModelVisibility(rawGroup.modelVisibility),
    };
  }

  if (authMode === "webchat") {
    return {
      id,
      authMode: "webchat",
      providerProtocol: "web_sync",
      models: normalizeWebChatTargetRows(rawGroup.models),
    };
  }

  const models = Array.isArray(rawGroup.models)
    ? rawGroup.models
        .map((entry) =>
          normalizeGroupModel(entry, authMode, migrateStoredDefaults),
        )
        .filter((entry): entry is ModelProviderModel => Boolean(entry))
    : [];
  const apiBase = normalizeApiBase(trimmedString(rawGroup.apiBase));
  return {
    id,
    apiBase,
    apiKey: trimmedString(rawGroup.apiKey),
    authMode,
    providerProtocol: normalizeProviderProtocolForAuthMode({
      protocol: rawGroup.providerProtocol,
      authMode,
      apiBase,
    }),
    models,
    presetIdOverride: normalizeProviderPresetId(rawGroup.presetIdOverride),
    ...(isProviderProtocol(rawGroup.protocolOverride)
      ? { protocolOverride: rawGroup.protocolOverride }
      : {}),
    ...normalizeModelVisibility(rawGroup.modelVisibility),
  };
}

function resolveLegacyCodexDirectSelection(raw: unknown[]): {
  preferredModel: string;
  legacySelectedModel: string;
  lastUsedWasDirect: boolean;
} {
  const lastUsedEntryId = readStringPref(LAST_USED_MODEL_ENTRY_ID_PREF_KEY);
  let firstSavedSelection = "";
  let firstMigratedRow = "";
  for (const value of raw) {
    if (!value || typeof value !== "object") continue;
    const group = value as RawProviderGroup;
    if (normalizeProviderAuthMode(group.authMode) !== "codex_auth") continue;
    const groupId = trimmedString(group.id);
    const rows = Array.isArray(group.models)
      ? group.models
          .map(normalizeCodexDirectModelRow)
          .filter((row): row is CodexDirectModelRow => Boolean(row))
      : [];
    const selected =
      trimmedString(group.selectedModel) ||
      trimmedString(group.codexDirectModel);
    firstSavedSelection ||= selected;
    firstMigratedRow ||= rows.find((row) => row.model)?.model || "";

    const rowMatch = rows.find((row) => row.id === lastUsedEntryId);
    if (rowMatch) {
      return {
        preferredModel: rowMatch.model,
        legacySelectedModel: firstSavedSelection,
        lastUsedWasDirect: true,
      };
    }
    const syntheticPrefix = `${groupId}::codex-direct::`;
    if (groupId && lastUsedEntryId.startsWith(syntheticPrefix)) {
      const encodedModel = lastUsedEntryId.slice(syntheticPrefix.length);
      const model =
        rows.find((row) => row.model.toLowerCase() === encodedModel)?.model ||
        (selected.toLowerCase() === encodedModel ? selected : encodedModel);
      return {
        preferredModel: model,
        legacySelectedModel: firstSavedSelection,
        lastUsedWasDirect: true,
      };
    }
  }
  return {
    preferredModel: firstSavedSelection || firstMigratedRow,
    legacySelectedModel: firstSavedSelection,
    lastUsedWasDirect: false,
  };
}

function hasSelectableModelEntryId(
  groups: ModelProviderGroup[],
  entryId: string,
): boolean {
  if (!entryId) return false;
  return groups.some((group) =>
    group.models.some((row) => row.id === entryId && Boolean(row.model.trim())),
  );
}

function normalizeAndCollapseModelProviderGroups(
  raw: unknown[],
  migrateStoredGroups: boolean,
): ModelProviderGroup[] {
  const legacySelection = resolveLegacyCodexDirectSelection(raw);
  const groups: ModelProviderGroup[] = [];
  let directGroup: CodexDirectProviderGroup | null = null;
  for (const value of raw) {
    const group = normalizeGroup(value, migrateStoredGroups);
    if (!group) continue;
    if (group.authMode !== "codex_auth") {
      groups.push(group);
      continue;
    }
    if (!directGroup) {
      directGroup = group;
      groups.push(group);
      continue;
    }
    directGroup.models = dedupeCodexDirectModelRows([
      ...directGroup.models,
      ...group.models,
    ]);
  }
  const selectedModel = legacySelection.preferredModel;
  if (directGroup) {
    if (
      selectedModel &&
      !directGroup.models.some(
        (row) => row.model.toLowerCase() === selectedModel.toLowerCase(),
      )
    ) {
      directGroup.models.push({ id: createId("model"), model: selectedModel });
    }
  }
  if (migrateStoredGroups) {
    const lastUsedEntryId = readStringPref(LAST_USED_MODEL_ENTRY_ID_PREF_KEY);
    const selectedRow = directGroup?.models.find(
      (row) =>
        row.model.toLowerCase() === selectedModel.toLowerCase() &&
        Boolean(row.model),
    );
    const shouldMigrateDirectSelection =
      legacySelection.lastUsedWasDirect ||
      (!hasSelectableModelEntryId(groups, lastUsedEntryId) &&
        Boolean(legacySelection.legacySelectedModel));
    let migratedEntryId = lastUsedEntryId;
    if (selectedRow && shouldMigrateDirectSelection) {
      migratedEntryId = selectedRow.id;
    }
    if (!hasSelectableModelEntryId(groups, migratedEntryId)) {
      migratedEntryId = getFirstSelectableModelEntryId(groups);
    }
    writePref(LAST_USED_MODEL_ENTRY_ID_PREF_KEY, migratedEntryId);
  }
  return groups;
}
function normalizeGroupModel(
  model: unknown,
  authMode: ModelProviderAuthMode,
  migrateStoredDefaults: boolean,
): ModelProviderModel | null {
  if (!model || typeof model !== "object") return null;
  const rawModel = model as {
    id?: unknown;
    model?: unknown;
    temperature?: unknown;
    outputTokenLimit?: unknown;
    inputTokenCap?: unknown;
    inputMode?: unknown;
    providerProtocol?: unknown;
    profileOverride?: unknown;
  };
  const modelName = trimmedString(rawModel.model);
  const advanced = normalizeAdvancedModelConfig(
    {
      temperature: Number(rawModel.temperature),
      // Version 9 deliberately resets every old or explicit cap to Auto.
      // After that migration, newly saved Custom values round-trip normally.
      outputTokenLimit: migrateStoredDefaults
        ? { mode: "auto" }
        : rawModel.outputTokenLimit,
      inputTokenCap: rawModel.inputTokenCap as number | string | undefined,
      inputMode: rawModel.inputMode,
      profileOverride: rawModel.profileOverride,
    },
    authMode,
  );
  const modelProtocol = isProviderProtocol(rawModel.providerProtocol)
    ? rawModel.providerProtocol
    : undefined;
  return {
    id:
      typeof rawModel.id === "string" && rawModel.id.trim()
        ? rawModel.id.trim()
        : createId("model"),
    model: modelName,
    ...advanced,
    ...(modelProtocol ? { providerProtocol: modelProtocol } : {}),
  };
}

/**
 * The request format a model is called with: the user's choice for the model,
 * then for the provider, then what the provider says the model needs, then the
 * provider's own default.
 */
export function resolveModelProtocol(
  group: StandardModelProviderGroup,
  listing: Pick<ProviderModelListing, "protocol" | "row">,
): ProviderProtocol {
  const chosen =
    (listing.row as ModelProviderModel | undefined)?.providerProtocol ||
    group.protocolOverride ||
    listing.protocol;
  const authMode = normalizeProviderAuthMode(group.authMode);
  const presetId = resolveProviderPresetId(group);
  const fallback =
    presetId === "customized"
      ? undefined
      : getProviderPreset(presetId).defaultProtocol;
  if (chosen) {
    return normalizeProviderProtocolForAuthMode({
      protocol: chosen,
      authMode,
      apiBase: group.apiBase,
      ...(fallback ? { fallback } : {}),
    });
  }
  if (fallback) {
    return normalizeProviderProtocolForAuthMode({
      protocol: fallback,
      authMode,
      apiBase: group.apiBase,
      fallback,
    });
  }
  const shouldInferCustomizedProtocol =
    presetId === "customized" &&
    group.providerProtocol === "openai_chat_compat";
  return normalizeProviderProtocolForAuthMode({
    protocol: shouldInferCustomizedProtocol
      ? undefined
      : group.providerProtocol,
    authMode,
    apiBase: group.apiBase,
  });
}

export function normalizeModelProviderGroups(
  raw: unknown,
): ModelProviderGroup[] {
  if (!Array.isArray(raw)) return [];
  return normalizeAndCollapseModelProviderGroups(raw, false);
}

function parseStoredModelProviderGroups(raw: string): ModelProviderGroup[] {
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const shouldMigrateStoredGroups =
      getMigrationVersion() < MODEL_PROVIDER_GROUPS_MIGRATION_VERSION;
    return normalizeAndCollapseModelProviderGroups(
      parsed,
      shouldMigrateStoredGroups,
    );
  } catch (_err) {
    return [];
  }
}

function storeModelProviderGroups(groups: ModelProviderGroup[]): void {
  writePref(MODEL_PROVIDER_GROUPS_PREF_KEY, JSON.stringify(groups));
  writePref(
    MODEL_PROVIDER_GROUPS_MIGRATION_VERSION_PREF_KEY,
    MODEL_PROVIDER_GROUPS_MIGRATION_VERSION,
  );
}

function resolveLegacyModelSlot(
  key: LegacyModelSlotKey,
): LegacyModelSlot | null {
  const suffixMap: Record<
    LegacyModelSlotKey,
    "" | "Primary" | "Secondary" | "Tertiary" | "Quaternary"
  > = {
    primary: "Primary",
    secondary: "Secondary",
    tertiary: "Tertiary",
    quaternary: "Quaternary",
  };
  const suffix = suffixMap[key];
  const modelName =
    key === "primary"
      ? (
          readStringPref(`model${suffix}`) ||
          readStringPref("model") ||
          "gpt-4o-mini"
        ).trim()
      : readStringPref(`model${suffix}`).trim();
  const apiBase =
    key === "primary"
      ? normalizeApiBase(
          readStringPref(`apiBase${suffix}`) || readStringPref("apiBase") || "",
        )
      : normalizeApiBase(readStringPref(`apiBase${suffix}`));
  const apiKey =
    key === "primary"
      ? (
          readStringPref(`apiKey${suffix}`) ||
          readStringPref("apiKey") ||
          ""
        ).trim()
      : readStringPref(`apiKey${suffix}`).trim();
  const temperature = normalizeTemperature(
    readStringPref(`temperature${suffix}`) || `${DEFAULT_TEMPERATURE}`,
  );
  const inputTokenCap = normalizeOptionalInputTokenCap(
    readStringPref(`inputTokenCap${suffix}`),
  );

  if (!apiBase && !apiKey && !modelName) return null;

  return {
    key,
    apiBase,
    apiKey,
    model: modelName,
    temperature,
    outputTokenLimit: { mode: "auto" },
    inputTokenCap,
  };
}

export function buildModelProviderGroupsFromLegacySlots(
  legacySlots: LegacyModelSlot[],
): LegacyMigrationResult {
  const groups: ModelProviderGroup[] = [];
  const groupByCredentials = new Map<string, ModelProviderGroup>();
  const legacyToEntryId: Partial<Record<LegacyModelSlotKey, string>> = {};

  for (const slot of legacySlots) {
    const normalizedBase = normalizeApiBase(slot.apiBase);
    const normalizedKey = slot.apiKey.trim();
    const sharedKey =
      normalizedBase || normalizedKey
        ? `${normalizedBase}\u0000${normalizedKey}`
        : "";

    let group: ModelProviderGroup | undefined;
    if (sharedKey) {
      group = groupByCredentials.get(sharedKey);
    }
    if (!group) {
      group = {
        id: createId("provider"),
        apiBase: normalizedBase,
        apiKey: normalizedKey,
        authMode: "api_key",
        providerProtocol: normalizeProviderProtocolForAuthMode({
          authMode: "api_key",
          apiBase: normalizedBase,
        }),
        models: [],
      };
      groups.push(group);
      if (sharedKey) {
        groupByCredentials.set(sharedKey, group);
      }
    }

    if (!slot.model.trim()) continue;
    const entry: ModelProviderModel = {
      id: createId("model"),
      model: slot.model.trim(),
      ...normalizeAdvancedModelConfig(slot),
    };
    group.models.push(entry);
    legacyToEntryId[slot.key] = entry.id;
  }

  return { groups, legacyToEntryId };
}

function migrateLegacyModelProviderGroups(): ModelProviderGroup[] {
  const hadLegacyOutputTokenSetting = [
    "maxTokensPrimary",
    "maxTokensSecondary",
    "maxTokensTertiary",
    "maxTokensQuaternary",
  ].some((key) => Boolean(readStringPref(key)));
  const legacySlots = (
    ["primary", "secondary", "tertiary", "quaternary"] as LegacyModelSlotKey[]
  )
    .map((key) => resolveLegacyModelSlot(key))
    .filter((slot): slot is LegacyModelSlot => Boolean(slot));
  const migration = buildModelProviderGroupsFromLegacySlots(legacySlots);
  storeModelProviderGroups(migration.groups);
  if (hadLegacyOutputTokenSetting) {
    writePref(OUTPUT_TOKEN_AUTO_MIGRATION_NOTICE_PREF_KEY, true);
  }

  const legacyLastUsedProfile = readStringPref(
    LEGACY_LAST_MODEL_PROFILE_PREF_KEY,
  )
    .trim()
    .toLowerCase();
  if (
    legacyLastUsedProfile &&
    legacyLastUsedProfile in migration.legacyToEntryId &&
    migration.legacyToEntryId[legacyLastUsedProfile as LegacyModelSlotKey]
  ) {
    writePref(
      LAST_USED_MODEL_ENTRY_ID_PREF_KEY,
      migration.legacyToEntryId[legacyLastUsedProfile as LegacyModelSlotKey],
    );
  }

  return migration.groups;
}

function ensureModelProviderGroups(): ModelProviderGroup[] {
  const raw = readStringPref(MODEL_PROVIDER_GROUPS_PREF_KEY);
  if (raw.trim()) {
    const parsed = parseStoredModelProviderGroups(raw);
    if (getMigrationVersion() < MODEL_PROVIDER_GROUPS_MIGRATION_VERSION) {
      storeModelProviderGroups(parsed);
      writePref(OUTPUT_TOKEN_AUTO_MIGRATION_NOTICE_PREF_KEY, true);
    }
    return parsed;
  }
  if (getMigrationVersion() >= MODEL_PROVIDER_GROUPS_MIGRATION_VERSION) {
    return [];
  }
  return migrateLegacyModelProviderGroups();
}

/** Deep copy of plain JSON-shaped data (groups and runtime entries). */
function clonePlainData<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => clonePlainData(entry)) as T;
  }
  if (value && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = clonePlainData(entry);
    }
    return copy as T;
  }
  return value;
}

// One click in a chat panel reads the provider groups 15-25 times. Parsing
// and normalizing the stored JSON each time showed up in click latency, so
// reads reuse the last result while the stored value and its migration
// version are unchanged. Callers get their own copy and may mutate it.
let cachedGroupsKey: string | null = null;
let cachedGroups: ModelProviderGroup[] = [];

function readModelProviderGroupsCacheKey(): string | null {
  // Only a migrated, non-empty value is a pure function of the stored
  // string; the legacy and pre-migration paths write prefs and stay uncached.
  if (getMigrationVersion() < MODEL_PROVIDER_GROUPS_MIGRATION_VERSION) {
    return null;
  }
  const raw = readStringPref(MODEL_PROVIDER_GROUPS_PREF_KEY);
  return raw.trim() ? raw : null;
}

function readModelProviderGroupsShared(): {
  key: string | null;
  groups: ModelProviderGroup[];
} {
  const key = readModelProviderGroupsCacheKey();
  if (key !== null && key === cachedGroupsKey) {
    return { key, groups: cachedGroups };
  }
  const groups = ensureModelProviderGroups();
  // Migration may have rewritten the stored value; key on what is stored now.
  const storedKey = readModelProviderGroupsCacheKey();
  if (storedKey !== null) {
    cachedGroupsKey = storedKey;
    cachedGroups = clonePlainData(groups);
  } else {
    cachedGroupsKey = null;
    cachedGroups = [];
  }
  return { key: storedKey, groups };
}

export function getModelProviderGroups(): ModelProviderGroup[] {
  return clonePlainData(readModelProviderGroupsShared().groups);
}

/** Consume the one-time notice emitted after resetting stored caps to Auto. */
export function consumeOutputTokenAutoMigrationNotice(): boolean {
  const pending =
    getZoteroPrefs()?.get?.(
      prefKey(OUTPUT_TOKEN_AUTO_MIGRATION_NOTICE_PREF_KEY),
      true,
    ) === true;
  if (pending) writePref(OUTPUT_TOKEN_AUTO_MIGRATION_NOTICE_PREF_KEY, false);
  return pending;
}

export function setModelProviderGroups(
  groups: ModelProviderGroup[],
  options: {
    /**
     * False saves now and leaves the notification to a later
     * notifyModelProviderGroupsChanged() (settings text fields coalesce
     * keystrokes this way).
     */
    notify?: boolean;
  } = {},
): void {
  storeModelProviderGroups(normalizeModelProviderGroups(groups));
  if (options.notify !== false) notifyModelProviderGroupsChanged();
}

/** Moves a provider before another one, or to the end. Settings, the picker
 * and the first provider's default model all follow this one order. */
export function moveModelProviderGroup(
  id: string,
  beforeId: string | null,
): void {
  const groups = getModelProviderGroups();
  const from = groups.findIndex((group) => group.id === id);
  if (from < 0 || id === beforeId) return;
  const [moved] = groups.splice(from, 1);
  const to = beforeId
    ? groups.findIndex((group) => group.id === beforeId)
    : groups.length;
  groups.splice(to < 0 ? groups.length : to, 0, moved);
  setModelProviderGroups(groups);
}

export function notifyModelProviderGroupsChanged(): void {
  for (const listener of modelProviderGroupListeners) listener();
}

export function subscribeModelProviderGroups(listener: () => void): () => void {
  modelProviderGroupListeners.add(listener);
  return () => modelProviderGroupListeners.delete(listener);
}

export type NewProviderKind = ProviderPresetId | "webchat" | "codex_auth";

/** A provider as the user adds it, before its key or sign-in. */
export function createProviderGroup(kind: NewProviderKind): ModelProviderGroup {
  const id = createId("provider");
  if (kind === "webchat") {
    return {
      id,
      authMode: "webchat",
      providerProtocol: "web_sync",
      models: WEBCHAT_TARGETS.map(({ modelName }) =>
        createWebChatTargetRow(modelName),
      ),
    };
  }
  if (kind === "codex_auth") {
    return {
      id,
      apiBase: CODEX_DIRECT_RESPONSES_URL,
      apiKey: "",
      authMode: "codex_auth",
      providerProtocol: "codex_responses",
      models: [],
    };
  }
  const preset = kind === "customized" ? null : getProviderPreset(kind);
  return {
    id,
    apiBase: preset?.defaultApiBase || "",
    apiKey: "",
    authMode: kind === "copilot" ? "copilot_auth" : "api_key",
    providerProtocol: preset?.defaultProtocol || "openai_chat_compat",
    models: [],
    ...(kind === "copilot" ? {} : { presetIdOverride: kind }),
  };
}

export function createProviderModelEntry(
  model = "",
  advanced?: Partial<AdvancedModelConfig>,
  providerProtocol?: ProviderProtocol,
): ModelProviderModel {
  return {
    id: createId("model"),
    model: model.trim(),
    ...normalizeAdvancedModelConfig(advanced),
    ...(providerProtocol ? { providerProtocol } : {}),
  };
}

export function createCodexDirectModelRow(model = ""): CodexDirectModelRow {
  return { id: createId("model"), model: model.trim() };
}

export function createWebChatTargetRow(
  model = "chatgpt.com",
): WebChatTargetRow {
  return { id: createId("model"), model: model.trim() };
}

let cachedRuntimeEntriesGroupsKey: string | null = null;
let cachedRuntimeEntriesCodexSnapshot: unknown = null;
let cachedRuntimeEntriesCatalogRevision = -1;
let cachedRuntimeEntries: RuntimeModelEntry[] = [];

/**
 * The models of every provider, hidden ones left out. The entries are shared
 * between callers, which must not change them: there can be a thousand, and
 * the chat reads them often.
 */
export function getRuntimeModelEntries(): RuntimeModelEntry[] {
  return [...readRuntimeModelEntriesShared()];
}

function readRuntimeModelEntriesShared(): readonly RuntimeModelEntry[] {
  const { key, groups } = readModelProviderGroupsShared();
  // Codex Direct rows read the live catalog snapshot, which is replaced (never
  // mutated) when it changes, so its identity is part of the cache key.
  const codexSnapshot = getCodexDirectCatalogSnapshot();
  const catalogRevision = getModelCatalogRevision();
  if (
    key !== null &&
    key === cachedRuntimeEntriesGroupsKey &&
    codexSnapshot === cachedRuntimeEntriesCodexSnapshot &&
    catalogRevision === cachedRuntimeEntriesCatalogRevision
  ) {
    return cachedRuntimeEntries;
  }
  const entries = groups.flatMap((group, index) =>
    listProviderModels(group)
      .filter((model) => isModelShown(group, model.id))
      // Never share nested objects with the cached groups.
      .map((model) =>
        clonePlainData(buildRuntimeModelEntry(group, index, model)),
      ),
  );
  cachedRuntimeEntriesGroupsKey = key;
  cachedRuntimeEntriesCodexSnapshot = codexSnapshot;
  cachedRuntimeEntriesCatalogRevision = catalogRevision;
  cachedRuntimeEntries = key !== null ? entries : [];
  return entries;
}

const CATALOG_ENTRY_SEPARATOR = "::model::";

/**
 * The id of a model the user never added in Settings. It holds the model's
 * name, so a chat that stored it finds its model before the provider's list
 * has loaded, and after the provider stops listing the model.
 */
export function catalogModelEntryId(groupId: string, model: string): string {
  return `${groupId}${CATALOG_ENTRY_SEPARATOR}${model}`;
}

/** One model of a provider: a row from Settings, a model it lists, or both. */
export type ProviderModelListing = {
  id: string;
  /** The provider's own name for the model, when it gives a distinct one. */
  displayName?: string;
  /** The request format the provider says this model needs. */
  protocol?: ProviderProtocol;
  row?: ModelProviderModel | CodexDirectModelRow | WebChatTargetRow;
  /** 2 for the second Settings row of one model, and so on. */
  copy: number;
};

function readProviderCatalog(
  group: ModelProviderGroup,
): Array<Omit<DiscoveredModel, "source">> {
  if (group.authMode === "codex_auth") {
    return getCodexDirectCatalogSnapshot().models.map((model) => ({
      id: model.model,
      displayName: model.displayName,
    }));
  }
  if (group.authMode === "webchat" || group.authMode === "codex_app_server") {
    return [];
  }
  const models = [...readCatalogModels(buildProviderCatalogIdentity(group))];
  // Newest first where the provider dates its models, else its own order.
  if (models.every((model) => (model.created || 0) > 0)) {
    models.sort((left, right) => right.created! - left.created!);
  }
  const presetId = resolveProviderPresetId(group);
  const preferred =
    presetId !== "customized" && getProviderPreset(presetId).preferredModel;
  if (preferred) {
    const index = models.findIndex(({ id }) => id === preferred);
    if (index > 0) models.unshift(...models.splice(index, 1));
  }
  return models;
}

/**
 * Every model of a provider, once each: Settings rows the provider does not
 * list come first, then its list, with a Settings row standing in for the
 * model it names.
 */
export function listProviderModels(
  group: ModelProviderGroup,
): ProviderModelListing[] {
  const rowsByModel = new Map<string, ProviderModelListing[]>();
  for (const row of group.models) {
    const id = row.model.trim();
    if (!id) continue;
    const rows = rowsByModel.get(id.toLowerCase()) || [];
    rows.push({ id, row, copy: rows.length + 1 });
    rowsByModel.set(id.toLowerCase(), rows);
  }
  const catalog = readProviderCatalog(group);
  const nameCounts = new Map<string, number>();
  for (const { displayName } of catalog) {
    if (displayName) {
      nameCounts.set(displayName, (nameCounts.get(displayName) || 0) + 1);
    }
  }
  const listed = catalog.flatMap((model): ProviderModelListing[] => {
    const displayName =
      model.displayName && nameCounts.get(model.displayName) === 1
        ? model.displayName
        : undefined;
    const rows = rowsByModel.get(model.id.toLowerCase());
    rowsByModel.delete(model.id.toLowerCase());
    return (rows || [{ id: model.id, copy: 1 }]).map((listing) => ({
      ...listing,
      ...(displayName ? { displayName } : {}),
      ...(model.protocol ? { protocol: model.protocol } : {}),
    }));
  });
  return [...Array.from(rowsByModel.values()).flat(), ...listed];
}

const makerVisibilityKey = (maker: string) => `maker:${maker}`;
const modelVisibilityKey = (model: string) =>
  `model:${model.trim().toLowerCase()}`;

/** Whether the model picker shows the model. */
export function isModelShown(
  group: ModelProviderGroup,
  model: string,
): boolean {
  if (group.authMode === "webchat") return true;
  const choices = group.modelVisibility;
  if (!choices) return true;
  return (
    choices[modelVisibilityKey(model)] ??
    choices[makerVisibilityKey(recognizeModelMaker(model).maker)] ??
    true
  );
}

/** Show or hide one model. */
export function setModelShown(
  group: StandardModelProviderGroup | CodexDirectProviderGroup,
  model: string,
  shown: boolean,
): void {
  const choices = { ...group.modelVisibility };
  delete choices[modelVisibilityKey(model)];
  group.modelVisibility = choices;
  if (isModelShown(group, model) !== shown) {
    choices[modelVisibilityKey(model)] = shown;
  }
}

/** Show or hide every model of one maker, those listed later included. */
export function setMakerShown(
  group: StandardModelProviderGroup | CodexDirectProviderGroup,
  maker: string,
  shown: boolean,
): void {
  const choices = { ...group.modelVisibility };
  for (const key of Object.keys(choices)) {
    if (
      key.startsWith("model:") &&
      recognizeModelMaker(key.slice("model:".length)).maker === maker
    ) {
      delete choices[key];
    }
  }
  if (shown) delete choices[makerVisibilityKey(maker)];
  else choices[makerVisibilityKey(maker)] = false;
  group.modelVisibility = choices;
}

/**
 * Models by maker, when they come from more than one known maker; else null.
 * The largest maker comes first and the unrecognized models come last.
 */
export function groupByMaker<T>(
  models: readonly T[],
  modelId: (model: T) => string,
): Array<{ maker: string; models: T[] }> | null {
  const groups = new Map<string, T[]>();
  for (const model of models) {
    const { maker } = recognizeModelMaker(modelId(model));
    const group = groups.get(maker);
    if (group) group.push(model);
    else groups.set(maker, [model]);
  }
  const known = groups.size - (groups.has(MODEL_MAKERS.other) ? 1 : 0);
  if (known < 2) return null;
  const isOther = (maker: string) => Number(maker === MODEL_MAKERS.other);
  // By the model's own name, highest version first, whatever tier or owner
  // stands before it. The plain "org/model" leads its "Pro/org/model" twin.
  const ownName = (id: string) => id.slice(id.lastIndexOf("/") + 1);
  return Array.from(groups, ([maker, models]) => ({
    maker,
    models: models.sort(
      (left, right) =>
        ownName(modelId(right)).localeCompare(ownName(modelId(left)), "en", {
          numeric: true,
          sensitivity: "base",
        }) || modelId(left).length - modelId(right).length,
    ),
  })).sort(
    (left, right) =>
      isOther(left.maker) - isOther(right.maker) ||
      right.models.length - left.models.length ||
      left.maker.localeCompare(right.maker),
  );
}

/** A provider's name as the picker and Settings show it. */
export function getProviderGroupLabel(
  group: ModelProviderGroup,
  groupIndex: number,
): string {
  if (group.authMode === "codex_auth") return "Codex Direct (Legacy)";
  if (group.authMode === "webchat") {
    return "WebChat";
  }
  const presetId = resolveProviderPresetId(group);
  const label =
    presetId === "customized"
      ? deriveProviderLabel(group.apiBase, groupIndex + 1)
      : getProviderPreset(presetId).label;
  if (group.authMode === "codex_app_server") return `${label} (app server)`;
  if (group.authMode === "copilot_auth") return `${label} (copilot auth)`;
  return label;
}

function buildRuntimeModelEntry(
  group: ModelProviderGroup,
  groupIndex: number,
  listing: ProviderModelListing,
): RuntimeModelEntry {
  const model = listing.id;
  const base = {
    entryId: listing.row?.id || catalogModelEntryId(group.id, model),
    groupId: group.id,
    model,
    providerLabel: getProviderGroupLabel(group, groupIndex),
    providerOrder: groupIndex,
    saved: Boolean(listing.row),
  };
  if (group.authMode === "webchat") {
    return {
      ...base,
      apiBase: "",
      apiKey: "",
      authMode: "webchat",
      providerProtocol: "web_sync",
      displayModelLabel: `web/${model}`,
    };
  }
  if (group.authMode === "codex_auth") {
    const snapshot = getCodexDirectCatalogSnapshot();
    const listed = snapshot.models.some(
      (entry) => entry.model.toLowerCase() === model.toLowerCase(),
    );
    return {
      ...base,
      apiBase: CODEX_DIRECT_RESPONSES_URL,
      apiKey: "",
      authMode: "codex_auth",
      providerProtocol: "codex_responses",
      displayModelLabel: listing.displayName || model,
      advanced: normalizeAdvancedModelConfig(undefined, group.authMode),
      catalogAvailability:
        snapshot.status !== "ready"
          ? "unverified"
          : listed
            ? "available"
            : "saved-unavailable",
    };
  }
  const row = listing.row as ModelProviderModel | undefined;
  const label =
    group.authMode === "codex_app_server"
      ? `codex-app/${model}`
      : group.authMode === "copilot_auth"
        ? `copilot/${model}`
        : listing.displayName || model;
  return {
    ...base,
    apiBase: normalizeApiBase(group.apiBase),
    apiKey: group.apiKey.trim(),
    authMode: group.authMode,
    providerProtocol: resolveModelProtocol(group, listing),
    displayModelLabel: listing.copy > 1 ? `${label} #${listing.copy}` : label,
    advanced: normalizeAdvancedModelConfig(row),
  };
}

/**
 * Catalog identity for a provider group, shared by the runtime refresh path
 * and the preferences model picker so both read and write the same snapshot.
 */
export function buildProviderCatalogIdentity(
  group: ModelProviderGroup,
): ModelCatalogIdentity {
  const presetId = resolveProviderPresetId(group);
  return {
    provider: presetId === "customized" ? undefined : presetId,
    model: "",
    apiBase: group.apiBase,
    protocol:
      (presetId === "customized" &&
        group.authMode === "api_key" &&
        group.protocolOverride) ||
      group.providerProtocol,
    authMode: group.authMode,
    apiKey: group.apiKey,
    scope: group.id,
  };
}

/** Refreshes the model list of every provider that can be asked for one. */
export async function refreshConfiguredProviderModelCatalogs(options?: {
  force?: boolean;
  timeoutMs?: number;
}): Promise<void> {
  await Promise.allSettled(
    getModelProviderGroups().map((group) =>
      refreshProviderModelCatalog(group, options),
    ),
  );
}

/** Refreshes one provider's model list, however it hands it out. */
export async function refreshProviderModelCatalog(
  group: ModelProviderGroup,
  options?: { force?: boolean; timeoutMs?: number },
): Promise<void> {
  if (!canListProviderModels(group)) return;
  if (group.authMode === "codex_auth") {
    await loadCodexDirectCatalog(options);
    return;
  }
  const identity = buildProviderCatalogIdentity(group);
  if (group.authMode !== "copilot_auth") {
    await refreshModelCatalog(identity, options);
    return;
  }
  await refreshModelCatalog(identity, {
    ...options,
    load: async () => {
      const { fetchCopilotModelList } = await import("./llmClient");
      const models = await fetchCopilotModelList({ githubToken: group.apiKey });
      return models.map(({ id, name, protocol }) => ({
        id,
        displayName: name,
        ...(protocol ? { protocol } : {}),
        source: "live" as const,
      }));
    },
  });
}

/** Whether the provider hands out a model list, and has the key for it. */
export function canListProviderModels(group: ModelProviderGroup): boolean {
  switch (group.authMode) {
    case "webchat":
    case "codex_app_server":
      return false;
    case "codex_auth":
      return true;
    case "copilot_auth":
      return group.apiKey.trim().startsWith("ghu_");
    default:
      return (
        Boolean(group.apiKey.trim()) ||
        !providerPresetCatalogRequiresApiKey(resolveProviderPresetId(group))
      );
  }
}

export function getModelEntryById(
  entryId: string | undefined | null,
): RuntimeModelEntry | null {
  const normalizedId = trimmedString(entryId);
  if (!normalizedId) return null;
  const listed = readRuntimeModelEntriesShared().find(
    (entry) => entry.entryId === normalizedId,
  );
  if (listed) return listed;
  // A hidden model, or one the provider does not list (yet, or any more),
  // still answers in the chats that use it.
  const { groups } = readModelProviderGroupsShared();
  for (const [index, group] of groups.entries()) {
    const prefix = catalogModelEntryId(group.id, "");
    const namedModel =
      normalizedId.startsWith(prefix) &&
      group.authMode !== "webchat" &&
      normalizedId.slice(prefix.length);
    const row = group.models.find(
      (row) =>
        Boolean(row.model.trim()) &&
        (row.id === normalizedId ||
          row.model.trim().toLowerCase() === (namedModel || "").toLowerCase()),
    );
    const model = row?.model.trim() || namedModel;
    if (!model) continue;
    const listing = listProviderModels(group).find(
      (listing) => listing.id === model,
    );
    return clonePlainData(
      buildRuntimeModelEntry(group, index, {
        ...listing,
        id: model,
        copy: 1,
        ...(row ? { row } : {}),
      }),
    );
  }
  return null;
}

/** The model a chat starts with before the user picks one. */
export function getDefaultModelEntry(
  suits: (entry: RuntimeModelEntry) => boolean = () => true,
): RuntimeModelEntry | null {
  // The first provider's own row, if the user added one, before the first
  // model that provider happens to list.
  const entries = readRuntimeModelEntriesShared().filter(suits);
  return (
    entries.find(
      (entry) => entry.saved && entry.groupId === entries[0].groupId,
    ) ||
    entries[0] ||
    null
  );
}

export function getDefaultProviderGroup(): ModelProviderGroup | null {
  const groups = getModelProviderGroups();
  return groups[0] || null;
}

export function getFirstSelectableModelEntryId(
  groups: readonly ModelProviderGroup[],
): string {
  for (const group of groups) {
    const entry = group.models.find((model) => model.model.trim());
    if (entry) return entry.id;
  }
  return "";
}

export function getLastUsedModelEntryId(): string {
  return readStringPref(LAST_USED_MODEL_ENTRY_ID_PREF_KEY).trim();
}

export function setLastUsedModelEntryId(entryId: string): void {
  writePref(LAST_USED_MODEL_ENTRY_ID_PREF_KEY, entryId.trim());
}

/** Why the picker has no API model to show. */
export function explainMissingModels(): "no_key" | "loading" | "failed" {
  const { groups } = readModelProviderGroupsShared();
  const reachable = groups.filter(canListProviderModels);
  if (!reachable.length) return "no_key";
  return reachable.some((group) =>
    group.authMode === "codex_auth"
      ? getCodexDirectCatalogSnapshot().status === "loading"
      : !getModelCatalogStatus(buildProviderCatalogIdentity(group)),
  )
    ? "loading"
    : "failed";
}

function readRecentModelEntryIds(): string[] {
  try {
    const ids = JSON.parse(readStringPref(RECENT_MODEL_ENTRY_IDS_PREF_KEY));
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * The models picked last, latest first. Before the first picks fill it, it is
 * topped up with the models the user added in Settings.
 */
export function getRecentModelEntryIds(selectedEntryId = ""): string[] {
  const entries = readRuntimeModelEntriesShared();
  const listed = new Set(entries.map((entry) => entry.entryId));
  const picked = readRecentModelEntryIds();
  if (selectedEntryId && !picked.includes(selectedEntryId))
    picked.unshift(selectedEntryId);
  const added = entries
    .filter((entry) => entry.saved && entry.authMode !== "webchat")
    .map((entry) => entry.entryId);
  return Array.from(new Set([...picked, ...added]))
    .filter((id) => listed.has(id))
    .slice(0, RECENT_MODEL_COUNT);
}

/** Also keeps the model it replaces, which may never have been picked. */
export function noteRecentModelEntry(entryId: string, replaced = ""): void {
  const ids = Array.from(
    new Set([entryId, replaced, ...readRecentModelEntryIds()]),
  )
    .filter(Boolean)
    .slice(0, RECENT_MODEL_COUNT);
  writePref(RECENT_MODEL_ENTRY_IDS_PREF_KEY, JSON.stringify(ids));
}
