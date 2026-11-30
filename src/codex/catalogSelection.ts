import type { ReasoningConfig } from "../shared/llm";

export type CodexReasoningEffort = {
  value: string;
  description?: string;
};

export type CodexReasoningChoice = {
  value: string;
  label: string;
};

export type CodexCatalogModelCandidate = {
  model: string;
  displayName: string;
};

export type CodexRuntimeModelCandidate = CodexCatalogModelCandidate & {
  source: "catalog" | "saved";
};

export function formatCodexReasoningLabel(value: string): string {
  const normalized = value.trim();
  if (normalized.toLowerCase() === "xhigh") return "XHigh";
  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

// The menu names each choice by its level alone; catalog descriptions and the
// default effort are not shown.
export function buildCodexReasoningChoices(params: {
  efforts: readonly (string | CodexReasoningEffort)[];
  excludedEfforts?: readonly string[];
}): CodexReasoningChoice[] {
  const excluded = new Set(
    (params.excludedEfforts || []).map((effort) => effort.trim().toLowerCase()),
  );
  const choices: CodexReasoningChoice[] = [{ value: "auto", label: "Auto" }];
  const seen = new Set<string>(["auto"]);

  for (const rawEffort of params.efforts) {
    const value =
      typeof rawEffort === "string" ? rawEffort.trim() : rawEffort.value.trim();
    const key = value.toLowerCase();
    if (!value || excluded.has(key) || seen.has(key)) continue;
    seen.add(key);
    choices.push({ value, label: formatCodexReasoningLabel(value) });
  }

  return choices;
}

export function reconcileCodexReasoningChoice(
  selection: string,
  choices: CodexReasoningChoice[],
): string {
  const normalized = selection.trim();
  if (!normalized || normalized.toLowerCase() === "auto") return "auto";
  return (
    choices.find(
      (choice) => choice.value.toLowerCase() === normalized.toLowerCase(),
    )?.value || "auto"
  );
}

export function buildCodexRuntimeModelCandidates(params: {
  catalogModels: CodexCatalogModelCandidate[];
  selectedModel: string;
}): CodexRuntimeModelCandidate[] {
  const selectedModel = params.selectedModel.trim();
  const candidates: CodexRuntimeModelCandidate[] = [];
  const seen = new Set<string>();

  if (
    selectedModel &&
    !params.catalogModels.some(
      (model) => model.model.toLowerCase() === selectedModel.toLowerCase(),
    )
  ) {
    candidates.push({
      model: selectedModel,
      displayName: selectedModel,
      source: "saved",
    });
    seen.add(selectedModel.toLowerCase());
  }

  for (const model of params.catalogModels) {
    const modelName = model.model.trim();
    const key = modelName.toLowerCase();
    if (!modelName || seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      model: modelName,
      displayName: model.displayName.trim() || modelName,
      source: "catalog",
    });
  }

  return candidates;
}

export function buildCodexReasoningConfig(
  selection: string,
): ReasoningConfig | undefined {
  const effort = selection.trim();
  if (!effort || effort.toLowerCase() === "auto") return undefined;
  return {
    provider: "openai",
    level: "default",
    effort,
  };
}

/**
 * One speed a Codex catalog offers for a model beyond standard, such as Fast
 * (id "priority"). Codex's app-server (model/list `serviceTiers`) and Codex
 * Direct's model list (`service_tiers`) describe speeds the same way.
 */
export type CodexServiceTier = {
  id: string;
  name: string;
  description: string;
};

/** The speeds a catalog model offers and the one Codex runs it at by default. */
export type CodexServiceTierModel = {
  serviceTiers?: CodexServiceTier[];
  defaultServiceTier?: string;
};

/**
 * The speed choice that asks for standard speed. A user's choice is ""
 * (Codex's default: the user's Codex config, else the model's catalog
 * default), this value, or a tier id the model offers.
 */
export const CODEX_STANDARD_SERVICE_TIER = "default";

export function normalizeCodexServiceTiers(value: unknown): CodexServiceTier[] {
  if (!Array.isArray(value)) return [];
  const tiers: CodexServiceTier[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || tiers.some((tier) => tier.id === id)) continue;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const description =
      typeof record.description === "string" ? record.description.trim() : "";
    tiers.push({ id, name: name || id, description });
  }
  return tiers;
}

/** The model's catalog default speed, kept only when the model offers it. */
export function normalizeCodexDefaultServiceTier(
  value: unknown,
  tiers: CodexServiceTier[],
): string | undefined {
  const id = typeof value === "string" ? value.trim() : "";
  return tiers.some((tier) => tier.id === id) ? id : undefined;
}

/**
 * The tier a choice runs the model at: a tier id, or "" for standard speed.
 * Codex's default (choice "", or a tier the model does not offer) is the
 * tier the user's Codex config sets, else the model's catalog default.
 */
export function resolveCodexServiceTier(params: {
  choice: string;
  model?: CodexServiceTierModel;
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
