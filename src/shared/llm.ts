import type {
  ReasoningLevel,
  ReasoningProvider,
} from "../utils/reasoningProfiles";

/** Image content for vision-capable models. */
export type ImageContent = {
  type: "image_url";
  image_url: {
    url: string;
    detail?: "low" | "high" | "auto";
  };
};

export type TextContent = {
  type: "text";
  text: string;
};

export type MessageContent = string | (TextContent | ImageContent)[];

export type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: MessageContent;
};

export type ReasoningConfig = {
  provider: ReasoningProvider;
  level: ReasoningLevel;
  effort?: string;
};

export type ReasoningEvent = {
  summary?: string;
  details?: string;
  /**
   * Adapter-provided reasoning item identity. App-server emits multiple
   * reasoning items inside one runtime round; preserving this lets the UI
   * render them as separate legacy-like thinking steps.
   */
  stepId?: string;
  stepLabel?: string;
};

export type UsageStats = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** True when these counters are increments rather than a cumulative snapshot. */
  tokenCountsAreDelta?: true;
  /** Input tokens served from a provider-side prompt/context cache. */
  cacheReadTokens?: number;
  /** Input tokens written to a provider-side prompt/context cache. */
  cacheWriteTokens?: number;
  /** Input tokens billed/processed as non-cached prompt tokens when reported. */
  cacheMissTokens?: number;
  /** cacheReadTokens divided by prompt/input tokens, when computable. */
  cacheHitRatio?: number;
  /** Provider/runtime that emitted normalized cache telemetry. */
  cacheProvider?: string;
  /** Active input/context tokens for the current model request. */
  contextTokens?: number;
  /** Input context window used for the current model request. */
  contextWindow?: number;
  /** True when contextTokens/contextWindow came from the provider/runtime. */
  contextWindowIsAuthoritative?: boolean;
};

export type ModelTurnCompletion =
  | { status: "complete"; providerReason?: never }
  | {
      status: "incomplete";
      reason: "output_limit" | "context_limit" | "provider_pause";
      providerReason?: string;
    }
  | {
      status: "blocked";
      reason: "safety" | "refusal" | "malformed_tool_call" | "other";
      providerReason?: string;
    };

/**
 * Provider-independent terminal result for one model response. Hidden
 * reasoning is deliberately excluded; continuationState may contain only the
 * opaque, non-secret provider material needed to resume the current response.
 */
export type ModelTurnOutcome = {
  text: string;
  completion: ModelTurnCompletion;
  continuationState?: unknown;
};
