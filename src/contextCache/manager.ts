import { fnv1a32 } from "../utils/fnv1a";
import type { UsageStats } from "../shared/llm";
import type { PaperContextRef } from "../shared/types";
import { estimateTextTokens } from "../utils/modelInputCap";
import { detectProviderPreset } from "../utils/providerPresets";
import type { ProviderProtocol } from "../utils/providerProtocol";
import type {
  ProviderParams,
  ProviderPromptCacheCapability,
  ProviderPromptCacheProvider,
} from "../providers/types";
import { lowerTrimmedString } from "../core/values";

export type ContextCacheAssemblyMode = "full" | "retrieval";
export type ContextCacheAssemblyStrategy =
  | "paper-first-full"
  | "paper-cache-full"
  | "paper-manual-full"
  | "paper-explicit-retrieval"
  | "paper-followup-retrieval"
  | "agent-stable-resources"
  | "general-full"
  | "general-retrieval";

export type ContextCachePlanMode =
  | "disabled"
  | "retrieval_fallback"
  | "stable_prefix"
  | "anthropic_block"
  | "opaque_prefix";

export type AnthropicPromptCacheControl = {
  type: "ephemeral";
  ttl?: "5m" | "1h";
};

export type ContextCachePlan = {
  enabled: boolean;
  mode: ContextCachePlanMode;
  provider: ProviderPromptCacheProvider;
  providerLabel: string;
  telemetry: ProviderPromptCacheCapability["telemetry"];
  cacheKey?: string;
  contentHash?: string;
  contextTokens?: number;
  statusLabel?: string;
  reason?: string;
  requestHints?: {
    promptCacheKey?: string;
    promptCacheRetention?: "in_memory" | "24h";
    anthropicBlockCacheControl?: AnthropicPromptCacheControl;
    anthropicToolCacheControl?: AnthropicPromptCacheControl;
    anthropicRequestCacheControl?: AnthropicPromptCacheControl;
  };
};

const CACHE_MIN_TOKENS = 1024;

export function resolvePromptCacheCapability(
  params: ProviderParams,
): ProviderPromptCacheCapability {
  const authMode = lowerTrimmedString(params.authMode);
  const protocol = lowerTrimmedString(params.protocol);
  const preset = detectProviderPreset(params.apiBase || "");

  if (authMode === "codex_app_server") {
    return {
      kind: "opaque",
      provider: "codex",
      label: "Codex app-server",
      telemetry: "opaque",
      stablePrefix: true,
    };
  }

  if (authMode === "codex_auth" || protocol === "codex_responses") {
    return {
      kind: "automatic_prefix",
      provider: "codex",
      label: "Codex / ChatGPT",
      telemetry: "openai_cached_tokens",
      stablePrefix: true,
    };
  }

  if (preset === "openai") {
    return {
      kind: "automatic_prefix",
      provider: "openai",
      label: "OpenAI prompt cache",
      telemetry: "openai_cached_tokens",
      stablePrefix: true,
      supportsPromptCacheKey: true,
      supportsRetentionHint: true,
    };
  }

  if (preset === "anthropic" && protocol === "anthropic_messages") {
    return {
      kind: "explicit_blocks",
      provider: "anthropic",
      label: "Anthropic prompt cache",
      telemetry: "anthropic_read_write",
      stablePrefix: true,
      supportsAnthropicBlockCacheControl: true,
      supportsAnthropicToolCacheControl: true,
      supportsAnthropicRequestCacheControl: true,
      supportsAnthropicCacheTtl1h: true,
    };
  }

  if (preset === "minimax" && protocol === "anthropic_messages") {
    return {
      kind: "explicit_blocks",
      provider: "minimax",
      label: "MiniMax prompt cache",
      telemetry: "anthropic_read_write",
      stablePrefix: true,
      supportsAnthropicBlockCacheControl: true,
      supportsAnthropicToolCacheControl: true,
    };
  }

  if (preset === "deepseek") {
    return {
      kind: "automatic_prefix",
      provider: "deepseek",
      label: "DeepSeek KV cache",
      telemetry: "deepseek_hit_miss",
      stablePrefix: true,
    };
  }

  if (preset === "gemini") {
    return {
      kind: "automatic_prefix",
      provider: "gemini",
      label: "Gemini context cache",
      telemetry: "gemini_cached_content",
      stablePrefix: true,
    };
  }

  if (preset === "kimi") {
    return {
      kind: "automatic_prefix",
      provider: "kimi",
      label: "Kimi context cache",
      telemetry: "kimi_cached_tokens",
      stablePrefix: true,
    };
  }

  return {
    kind: "none",
    provider: "unknown",
    label: "No prompt cache support",
    telemetry: "none",
    stablePrefix: false,
  };
}

function stableHash(input: string): string {
  return fnv1a32(input);
}

function paperContextKey(ref: PaperContextRef): string {
  return `${Math.floor(Number(ref.itemId) || 0)}:${Math.floor(Number(ref.contextItemId) || 0)}`;
}

function normalizeModelForCacheKey(model: string | undefined): string {
  return (model || "").trim().toLowerCase() || "unknown-model";
}

function buildContextCacheKey(params: {
  capability: ProviderPromptCacheCapability;
  model?: string;
  contextText: string;
  paperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
}): { cacheKey: string; contentHash: string } {
  const papers = [
    ...(params.paperContexts || []),
    ...(params.fullTextPaperContexts || []),
  ]
    .map(paperContextKey)
    .filter(Boolean)
    .sort()
    .join(",");
  const contentHash = stableHash(params.contextText);
  return {
    cacheKey: [
      params.capability.provider,
      normalizeModelForCacheKey(params.model),
      papers || "no-papers",
      contentHash,
    ].join(":"),
    contentHash,
  };
}

function supportsProviderRequestHints(
  capability: ProviderPromptCacheCapability,
): boolean {
  return Boolean(
    capability.supportsPromptCacheKey ||
    capability.supportsRetentionHint ||
    capability.supportsAnthropicBlockCacheControl ||
    capability.supportsAnthropicToolCacheControl ||
    capability.supportsAnthropicRequestCacheControl,
  );
}

function shouldUseRetentionHint(model: string | undefined): boolean {
  const normalized = normalizeModelForCacheKey(model);
  return /^(?:gpt-5|o[134])(?:$|[-._])/.test(normalized);
}

export function planContextCacheReuse(params: {
  model?: string;
  apiBase?: string;
  authMode?: string;
  protocol?: ProviderProtocol;
  mode: ContextCacheAssemblyMode;
  strategy: ContextCacheAssemblyStrategy;
  contextText: string;
  paperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
}): ContextCachePlan {
  const capability = resolvePromptCacheCapability({
    model: params.model || "",
    apiBase: params.apiBase,
    authMode: params.authMode,
    protocol: params.protocol,
  });
  const contextText = params.contextText || "";
  const contextTokens = estimateTextTokens(contextText);

  const disabled = (reason: string): ContextCachePlan => ({
    enabled: false,
    mode: params.mode === "retrieval" ? "retrieval_fallback" : "disabled",
    provider: capability.provider,
    providerLabel: capability.label,
    telemetry: capability.telemetry,
    contextTokens,
    reason,
  });

  // An Anthropic agent request re-sends its fixed prompt and tool list
  // (~11.5k tokens) every round, above every Claude cache minimum, so its
  // breakpoints pay off whatever the resource context adds. Other providers
  // cache a prefix on their own and keep the resource-context gate.
  const cachesFixedAgentPrefix =
    capability.provider === "anthropic" &&
    params.strategy === "agent-stable-resources";

  if (capability.kind === "none") return disabled("provider-unsupported");
  if (!cachesFixedAgentPrefix && !contextText.trim()) {
    return disabled("empty-context");
  }
  if (params.mode !== "full") return disabled("retrieval-mode");
  if (!cachesFixedAgentPrefix && contextTokens < CACHE_MIN_TOKENS)
    return disabled("below-cache-threshold");

  const { cacheKey, contentHash } = buildContextCacheKey({
    capability,
    model: params.model,
    contextText,
    paperContexts: params.paperContexts,
    fullTextPaperContexts: params.fullTextPaperContexts,
  });
  const requestHints: ContextCachePlan["requestHints"] = {};
  if (capability.supportsPromptCacheKey) {
    requestHints.promptCacheKey = cacheKey.slice(0, 128);
  }
  if (
    capability.supportsRetentionHint &&
    shouldUseRetentionHint(params.model)
  ) {
    requestHints.promptCacheRetention = "24h";
  }
  // A reader often pauses longer than the default 5-minute lifetime between
  // questions, which would rebuild the whole prefix on every question. The
  // 1-hour entry costs 2x the input price to write instead of 1.25x, and one
  // read within the hour repays it.
  const anthropicCacheControl: AnthropicPromptCacheControl = {
    type: "ephemeral",
    ...(capability.supportsAnthropicCacheTtl1h ? { ttl: "1h" as const } : {}),
  };
  if (capability.supportsAnthropicBlockCacheControl) {
    requestHints.anthropicBlockCacheControl = anthropicCacheControl;
  }
  if (capability.supportsAnthropicToolCacheControl) {
    requestHints.anthropicToolCacheControl = anthropicCacheControl;
  }
  if (
    capability.supportsAnthropicRequestCacheControl &&
    params.strategy === "agent-stable-resources"
  ) {
    requestHints.anthropicRequestCacheControl = anthropicCacheControl;
  }

  const mode: ContextCachePlanMode =
    capability.kind === "explicit_blocks"
      ? "anthropic_block"
      : capability.kind === "opaque"
        ? "opaque_prefix"
        : "stable_prefix";

  return {
    enabled: true,
    mode,
    provider: capability.provider,
    providerLabel: capability.label,
    telemetry: capability.telemetry,
    cacheKey,
    contentHash,
    contextTokens,
    statusLabel:
      capability.kind === "opaque"
        ? "Using cache-aware stable context"
        : supportsProviderRequestHints(capability)
          ? "Using provider prompt cache"
          : "Using cache-aware stable context",
    requestHints: Object.keys(requestHints).length ? requestHints : undefined,
  };
}

export function shouldPreferCacheAwareFullContext(params: {
  model?: string;
  apiBase?: string;
  authMode?: string;
  protocol?: ProviderProtocol;
  candidateContextText: string;
}): boolean {
  const capability = resolvePromptCacheCapability({
    model: params.model || "",
    apiBase: params.apiBase,
    authMode: params.authMode,
    protocol: params.protocol,
  });
  if (capability.kind === "none") return false;
  if (!capability.stablePrefix) return false;
  return estimateTextTokens(params.candidateContextText) >= CACHE_MIN_TOKENS;
}

function readNumber(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function readNestedNumber(
  obj: Record<string, unknown>,
  key: string,
  nestedKey: string,
): number {
  const nested = obj[key];
  if (!nested || typeof nested !== "object" || Array.isArray(nested)) return 0;
  return readNumber(nested as Record<string, unknown>, nestedKey);
}

/**
 * The whole prompt of an Anthropic Messages usage payload.
 *
 * Anthropic's `input_tokens` counts only the uncached part: the tokens read
 * from and written to the cache come on top, in their own fields. Every
 * other provider's prompt count already includes its cached tokens, so this
 * total is what a prompt count and the context meter mean. A proxy that
 * reports an OpenAI-style `prompt_tokens` beside the Anthropic fields counts
 * the cached tokens in already, so that count wins.
 */
export function anthropicPromptTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return 0;
  const u = usage as Record<string, unknown>;
  return (
    readNumber(u, "prompt_tokens") ||
    readNumber(u, "input_tokens") +
      readNumber(u, "cache_read_input_tokens") +
      readNumber(u, "cache_creation_input_tokens")
  );
}

export function extractContextCacheUsage(usage: unknown): Partial<UsageStats> {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return {};
  const u = usage as Record<string, unknown>;
  const inputTokens =
    readNumber(u, "prompt_tokens") ||
    readNumber(u, "input_tokens") ||
    readNumber(u, "promptTokenCount") ||
    readNumber(u, "prompt_token_count") ||
    readNumber(u, "inputTokens");

  const deepseekHit = readNumber(u, "prompt_cache_hit_tokens");
  const deepseekMiss = readNumber(u, "prompt_cache_miss_tokens");
  if (deepseekHit > 0 || deepseekMiss > 0) {
    const denominator = inputTokens || deepseekHit + deepseekMiss;
    return {
      cacheReadTokens: deepseekHit,
      cacheMissTokens: deepseekMiss,
      cacheHitRatio: denominator > 0 ? deepseekHit / denominator : undefined,
      cacheProvider: "deepseek",
    };
  }

  const anthropicRead = readNumber(u, "cache_read_input_tokens");
  const anthropicWrite = readNumber(u, "cache_creation_input_tokens");
  if (anthropicRead > 0 || anthropicWrite > 0) {
    const total = anthropicPromptTokens(usage);
    return {
      cacheReadTokens: anthropicRead,
      cacheWriteTokens: anthropicWrite,
      cacheMissTokens: Math.max(0, total - anthropicRead),
      cacheHitRatio: total > 0 ? anthropicRead / total : undefined,
      cacheProvider: "anthropic",
    };
  }

  const openAiCached =
    readNestedNumber(u, "prompt_tokens_details", "cached_tokens") ||
    readNestedNumber(u, "input_tokens_details", "cached_tokens") ||
    readNestedNumber(u, "promptTokensDetails", "cachedTokens") ||
    readNestedNumber(u, "inputTokensDetails", "cachedTokens");
  if (openAiCached > 0) {
    const denominator = inputTokens || openAiCached;
    return {
      cacheReadTokens: openAiCached,
      cacheMissTokens: Math.max(0, inputTokens - openAiCached),
      cacheHitRatio: denominator > 0 ? openAiCached / denominator : undefined,
      cacheProvider: "openai",
    };
  }

  const geminiCached =
    readNumber(u, "cachedContentTokenCount") ||
    readNumber(u, "cached_content_token_count");
  if (geminiCached > 0) {
    const denominator = inputTokens || geminiCached;
    return {
      cacheReadTokens: geminiCached,
      cacheMissTokens: Math.max(0, inputTokens - geminiCached),
      cacheHitRatio: denominator > 0 ? geminiCached / denominator : undefined,
      cacheProvider: "gemini",
    };
  }

  const genericRead =
    readNumber(u, "cacheReadTokens") || readNumber(u, "cache_read_tokens");
  const genericWrite =
    readNumber(u, "cacheWriteTokens") || readNumber(u, "cache_write_tokens");
  const genericMiss =
    readNumber(u, "cacheMissTokens") || readNumber(u, "cache_miss_tokens");
  if (genericRead > 0 || genericWrite > 0 || genericMiss > 0) {
    const denominator = inputTokens || genericRead + genericMiss;
    return {
      cacheReadTokens: genericRead,
      cacheWriteTokens: genericWrite,
      cacheMissTokens: genericMiss,
      cacheHitRatio: denominator > 0 ? genericRead / denominator : undefined,
      cacheProvider: "codex",
    };
  }

  const kimiCached = readNumber(u, "cached_tokens");
  if (kimiCached > 0) {
    const denominator = inputTokens || kimiCached;
    return {
      cacheReadTokens: kimiCached,
      cacheMissTokens: Math.max(0, inputTokens - kimiCached),
      cacheHitRatio: denominator > 0 ? kimiCached / denominator : undefined,
      cacheProvider: "kimi",
    };
  }

  return {};
}
