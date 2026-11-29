import type { RuntimeModelEntry } from "../utils/modelProviders";
import { DEFAULT_TEMPERATURE } from "../utils/llmDefaults";
import {
  buildCodexReasoningChoices,
  buildCodexRuntimeModelCandidates,
  formatCodexReasoningLabel,
  reconcileCodexReasoningChoice,
  type CodexReasoningChoice,
} from "../codex/catalogSelection";
import { CODEX_REASONING_OPTIONS } from "./constants";
import {
  listCodexAppServerModels,
  readCodexAppServerConfigServiceTier,
} from "./nativeClient";
import {
  getCodexRuntimeModelPref,
  setCodexCatalogDefaultModelPref,
  setCodexRuntimeModelPref,
} from "./prefs";
import { trimmedString } from "../core/values";

/** Escape hatch in the model picker: the user names a model by hand. */
export const CODEX_CUSTOMIZED_MODEL_OPTION_KEY = "customized";

const DEFAULT_MODEL_LIST_LIMIT = 100;
const CODEX_APP_SERVER_GROUP_ID = "codex_app_server";
const CODEX_APP_SERVER_PROVIDER_LABEL = "Codex";

export type CodexAppServerModelCatalogEntry = {
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  supportedReasoningEfforts: string[];
  defaultReasoningEffort?: string;
  /** Codex's own default model (model/list `isDefault`). */
  isDefault: boolean;
  /**
   * Speeds beyond standard the model offers (model/list `serviceTiers`).
   * Absent or empty: the model runs at standard speed only.
   */
  serviceTiers?: CodexServiceTier[];
  /** The tier Codex runs the model at by default; none means standard. */
  defaultServiceTier?: string;
};

/** One speed Codex offers for a model, such as Fast (id "priority"). */
export type CodexServiceTier = {
  id: string;
  name: string;
  description: string;
};

/**
 * The service tier choice that asks Codex for standard speed. The user's
 * choice is "" (Codex's default: the model's catalog default or the user's
 * Codex config), this value, or a tier id the model reports.
 */
export const CODEX_STANDARD_SERVICE_TIER = "default";

export type CodexAppServerModelCatalog = {
  models: CodexAppServerModelCatalogEntry[];
  /**
   * The service tier the user's Codex config sets (`service_tier`). Codex
   * runs a turn that names no tier at this tier, over a model's own default.
   */
  configServiceTier?: string;
};

export type CodexAppServerReasoningChoice = CodexReasoningChoice;

export type ListCodexAppServerModelsParams = {
  codexPath?: string;
  includeHidden?: boolean;
  cursor?: string;
  limit?: number;
  processKey?: string;
};

export type ListCodexAppServerModelsFn = (
  params: ListCodexAppServerModelsParams,
) => Promise<unknown>;

/** This session's catalog per Codex binary, loaded by the first Codex turn. */
const sessionCatalogs = new Map<string, Promise<CodexAppServerModelCatalog>>();

let catalogLoaderForTests:
  | ((params: { codexPath?: string }) => Promise<CodexAppServerModelCatalog>)
  | undefined;

export function setCodexAppServerModelCatalogLoaderForTests(
  loader?: typeof catalogLoaderForTests,
): void {
  catalogLoaderForTests = loader;
  // A new catalog source: the next Codex turn asks it again.
  sessionCatalogs.clear();
}

function normalizeReasoningEfforts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const efforts: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const effort = entry.trim();
      if (effort) efforts.push(effort);
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const effort = trimmedString(
      (entry as Record<string, unknown>).reasoningEffort,
    );
    if (effort) efforts.push(effort);
  }
  return efforts;
}

function normalizeServiceTiers(value: unknown): CodexServiceTier[] {
  if (!Array.isArray(value)) return [];
  const tiers: CodexServiceTier[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = trimmedString(record.id);
    if (!id || tiers.some((tier) => tier.id === id)) continue;
    tiers.push({
      id,
      name: trimmedString(record.name) || id,
      description: trimmedString(record.description),
    });
  }
  return tiers;
}

function normalizeCatalogModel(
  value: unknown,
): CodexAppServerModelCatalogEntry | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const model = trimmedString(record.model);
  if (!model) return null;
  const displayName = trimmedString(record.displayName) || model;
  const id = trimmedString(record.id) || model;
  const defaultReasoningEffort = trimmedString(record.defaultReasoningEffort);
  const serviceTiers = normalizeServiceTiers(record.serviceTiers);
  const defaultServiceTier = trimmedString(record.defaultServiceTier);
  return {
    id,
    model,
    displayName,
    description: trimmedString(record.description),
    hidden: record.hidden === true,
    supportedReasoningEfforts: normalizeReasoningEfforts(
      record.supportedReasoningEfforts,
    ),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    isDefault: record.isDefault === true,
    ...(serviceTiers.length ? { serviceTiers } : {}),
    ...(serviceTiers.some((tier) => tier.id === defaultServiceTier)
      ? { defaultServiceTier }
      : {}),
  };
}

/** Codex's default model in a catalog: the one it marks, else its first. */
export function getCodexCatalogDefaultModel(
  models: CodexAppServerModelCatalogEntry[],
): string {
  return (models.find((entry) => entry.isDefault) ?? models[0])?.model ?? "";
}

/**
 * The model this plugin used to save as every user's Codex pick when none
 * was chosen. Codex no longer offers it to ChatGPT sign-ins, so a saved copy
 * that the loaded catalog does not offer is dropped for Codex's default.
 */
const RETIRED_PLUGIN_DEFAULT_CODEX_MODEL = "gpt-5.4";

/** Remembers a loaded catalog's default and retires the old plugin default. */
function recordLoadedCodexCatalog(
  models: CodexAppServerModelCatalogEntry[],
): void {
  const defaultModel = getCodexCatalogDefaultModel(models);
  if (!defaultModel) return;
  setCodexCatalogDefaultModelPref(defaultModel);
  const offered = (model: string) =>
    models.some((entry) => entry.model.toLowerCase() === model.toLowerCase());
  if (
    getCodexRuntimeModelPref() === RETIRED_PLUGIN_DEFAULT_CODEX_MODEL &&
    !offered(RETIRED_PLUGIN_DEFAULT_CODEX_MODEL)
  ) {
    setCodexRuntimeModelPref("");
  }
}

function normalizeCatalogPage(value: unknown): {
  models: CodexAppServerModelCatalogEntry[];
  nextCursor?: string;
} {
  if (!value || typeof value !== "object") {
    return { models: [] };
  }
  const record = value as Record<string, unknown>;
  const rawData = Array.isArray(record.data) ? record.data : [];
  const models = rawData
    .map((entry) => normalizeCatalogModel(entry))
    .filter((entry): entry is CodexAppServerModelCatalogEntry =>
      Boolean(entry),
    );
  const nextCursor = trimmedString(record.nextCursor);
  return {
    models,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export async function loadCodexAppServerModelCatalog(params: {
  codexPath?: string;
  includeHidden?: boolean;
  limit?: number;
  processKey?: string;
  listModels?: ListCodexAppServerModelsFn;
  readConfigServiceTier?: typeof readCodexAppServerConfigServiceTier;
}): Promise<CodexAppServerModelCatalog> {
  if (catalogLoaderForTests && !params.listModels) {
    const catalog = await catalogLoaderForTests(params);
    recordLoadedCodexCatalog(catalog.models);
    return catalog;
  }
  const listModels = params.listModels || listCodexAppServerModels;
  const includeHidden = params.includeHidden === true;
  const limit = params.limit ?? DEFAULT_MODEL_LIST_LIMIT;
  const models: CodexAppServerModelCatalogEntry[] = [];
  const seenModels = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (;;) {
    const page = normalizeCatalogPage(
      await listModels({
        codexPath: params.codexPath,
        includeHidden,
        limit,
        cursor,
        processKey: params.processKey,
      }),
    );
    for (const model of page.models) {
      if (!includeHidden && model.hidden) continue;
      const key = model.model.toLowerCase();
      if (seenModels.has(key)) continue;
      seenModels.add(key);
      models.push(model);
    }
    if (!page.nextCursor || seenCursors.has(page.nextCursor)) break;
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  recordLoadedCodexCatalog(models);
  // The models load without it: a config Codex cannot read sets no tier.
  const readConfigServiceTier =
    params.readConfigServiceTier ||
    (params.listModels ? undefined : readCodexAppServerConfigServiceTier);
  const configServiceTier = await readConfigServiceTier?.({
    codexPath: params.codexPath,
    processKey: params.processKey,
  }).catch(() => undefined);
  return { models, ...(configServiceTier ? { configServiceTier } : {}) };
}

/**
 * The model a Codex turn runs. The first turn of a session asks Codex for
 * its catalog (later turns reuse it), which refreshes Codex's default and
 * retires the old plugin default. A turn without a model, or with the
 * retired default Codex does not offer, runs Codex's default; a catalog that
 * cannot load leaves the model as it is, and Codex reports any problem.
 */
export async function resolveCodexTurnModel(params: {
  model: string;
  codexPath?: string;
}): Promise<string> {
  const models = await loadSessionCatalogModels(params.codexPath);
  const model = params.model.trim();
  const retired =
    model.toLowerCase() === RETIRED_PLUGIN_DEFAULT_CODEX_MODEL &&
    models.length > 0 &&
    !models.some((entry) => entry.model.toLowerCase() === model.toLowerCase());
  if (model && !retired) return model;
  return getCodexCatalogDefaultModel(models) || model;
}

/** This session's catalog for a Codex binary; [] when it cannot load. */
function loadSessionCatalogModels(
  codexPath?: string,
): Promise<CodexAppServerModelCatalogEntry[]> {
  const key = codexPath || "";
  let pending = sessionCatalogs.get(key);
  if (!pending) {
    pending = loadCodexAppServerModelCatalog({ codexPath });
    sessionCatalogs.set(key, pending);
    pending.catch(() => sessionCatalogs.delete(key));
  }
  return pending.then(
    (catalog) => catalog.models,
    () => [] as CodexAppServerModelCatalogEntry[],
  );
}

function findCatalogModel(
  models: CodexAppServerModelCatalogEntry[],
  model: string,
): CodexAppServerModelCatalogEntry | undefined {
  const wanted = model.trim().toLowerCase();
  return models.find((entry) => entry.model.toLowerCase() === wanted);
}

/** The speeds beyond standard the selected model offers. */
export function getCodexServiceTierChoices(params: {
  models: CodexAppServerModelCatalogEntry[];
  selectedModel: string;
}): CodexServiceTier[] {
  return (
    findCatalogModel(params.models, params.selectedModel)?.serviceTiers ?? []
  );
}

/**
 * The tier a choice runs the model at: a tier id, or "" for standard speed.
 * Codex's default (choice "", or a tier the model does not offer) is the
 * tier the user's Codex config sets, else the model's catalog default.
 */
export function resolveCodexServiceTier(params: {
  choice: string;
  model?: CodexAppServerModelCatalogEntry;
  configServiceTier?: string;
}): string {
  const choice = params.choice.trim();
  if (choice === CODEX_STANDARD_SERVICE_TIER) return "";
  const tiers = params.model?.serviceTiers ?? [];
  const offered = (id: string) => tiers.some((tier) => tier.id === id);
  if (offered(choice)) return choice;
  if (params.configServiceTier) {
    return offered(params.configServiceTier) ? params.configServiceTier : "";
  }
  return params.model?.defaultServiceTier ?? "";
}

/**
 * The `serviceTierForTurn` a Codex turn sends for the user's speed choice.
 * Standard sends Codex's standard value, so a model whose catalog default is
 * a faster tier still runs at standard speed; a tier the model offers sends
 * its id. Codex's default, and a stored tier this model does not offer, send
 * nothing, so Codex applies its own default. The value applies to this turn
 * only and leaves the thread's own tier as Codex holds it.
 */
export async function resolveCodexTurnServiceTier(params: {
  choice: string;
  model: string;
  codexPath?: string;
}): Promise<string | undefined> {
  const choice = params.choice.trim();
  if (!choice) return undefined;
  if (choice === CODEX_STANDARD_SERVICE_TIER) return choice;
  const models = await loadSessionCatalogModels(params.codexPath);
  const offered = findCatalogModel(models, params.model)?.serviceTiers ?? [];
  return offered.some((tier) => tier.id === choice) ? choice : undefined;
}

export function formatCodexAppServerReasoningLabel(value: string): string {
  return formatCodexReasoningLabel(value);
}

export function getCodexAppServerReasoningChoices(params: {
  models: CodexAppServerModelCatalogEntry[];
  selectedModel: string;
}): CodexAppServerReasoningChoice[] {
  const selectedModel = params.selectedModel.trim().toLowerCase();
  const catalogModel = params.models.find(
    (model) => model.model.toLowerCase() === selectedModel,
  );
  const efforts = catalogModel
    ? catalogModel.supportedReasoningEfforts
    : CODEX_REASONING_OPTIONS;
  return buildCodexReasoningChoices({ efforts });
}

export function reconcileCodexAppServerReasoningMode(
  mode: string,
  choices: CodexAppServerReasoningChoice[],
): string {
  return reconcileCodexReasoningChoice(mode, choices);
}

export function resolveCodexAppServerReasoningSelection(params: {
  mode: string;
  choices: CodexAppServerReasoningChoice[];
  catalogReady: boolean;
}): {
  mode: string;
  choices: CodexAppServerReasoningChoice[];
} {
  if (params.catalogReady) {
    return {
      mode: reconcileCodexAppServerReasoningMode(params.mode, params.choices),
      choices: params.choices,
    };
  }

  const normalizedMode = params.mode.trim();
  if (!normalizedMode || normalizedMode.toLowerCase() === "auto") {
    return { mode: "auto", choices: params.choices };
  }
  const existingChoice = params.choices.find(
    (choice) => choice.value.toLowerCase() === normalizedMode.toLowerCase(),
  );
  if (existingChoice) {
    return { mode: existingChoice.value, choices: params.choices };
  }
  return {
    mode: normalizedMode,
    choices: [
      ...params.choices,
      {
        value: normalizedMode,
        label: formatCodexAppServerReasoningLabel(normalizedMode),
      },
    ],
  };
}

function createRuntimeModelEntry(params: {
  model: string;
  displayModelLabel: string;
  codexPath?: string;
}): RuntimeModelEntry {
  return {
    entryId: `${CODEX_APP_SERVER_GROUP_ID}::${params.model}`,
    groupId: CODEX_APP_SERVER_GROUP_ID,
    model: params.model,
    apiBase: params.codexPath || "",
    apiKey: "",
    authMode: "codex_app_server",
    providerProtocol: "codex_responses",
    providerLabel: CODEX_APP_SERVER_PROVIDER_LABEL,
    providerOrder: -1,
    displayModelLabel: params.displayModelLabel,
    advanced: {
      temperature: DEFAULT_TEMPERATURE,
      outputTokenLimit: { mode: "auto" },
    },
  };
}

export function buildCodexRuntimeModelEntries(params: {
  models: CodexAppServerModelCatalogEntry[];
  selectedModel: string;
  codexPath?: string;
}): RuntimeModelEntry[] {
  return buildCodexRuntimeModelCandidates({
    catalogModels: params.models,
    selectedModel: params.selectedModel,
  }).map((candidate) =>
    createRuntimeModelEntry({
      model: candidate.model,
      displayModelLabel: candidate.displayName,
      codexPath: params.codexPath,
    }),
  );
}
