/**
 * What one Claude Code turn used, read from its `result` message.
 *
 * The result carries the whole prompt's total, tool rounds included, in the
 * Anthropic API's own fields. The `usage` events before it repeat one
 * request's numbers while it streams, and `modelUsage` in the same message
 * adds up the session, so neither is a turn's bill.
 */

import {
  anthropicPromptTokens,
  extractContextCacheUsage,
} from "../contextCache/manager";
import { positiveIntOrZero } from "../core/values";
import type { UsageStats } from "../shared/llm";

export function readClaudeResultUsage(result: unknown): UsageStats | null {
  const usage = (result as { usage?: unknown } | null | undefined)?.usage;
  if (!usage || typeof usage !== "object") return null;
  const promptTokens = anthropicPromptTokens(usage);
  const completionTokens = positiveIntOrZero(
    (usage as { output_tokens?: unknown }).output_tokens,
  );
  if (!promptTokens && !completionTokens) return null;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...extractContextCacheUsage(usage),
  };
}
