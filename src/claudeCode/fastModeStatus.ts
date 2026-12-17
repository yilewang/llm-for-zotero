/**
 * Whether Claude Code actually ran a chat's last turn in fast mode.
 *
 * Turning fast mode on is a request: the account may not allow it (no usage
 * credits, a free plan, an organization policy) or may be paused after a
 * rate limit. Claude Code reports the outcome in each turn's `result`
 * message (`fast_mode_state`, `fast_mode_disabled_reason`). Its `system/init`
 * message is not reliable for this: it can say "on" for a turn whose result
 * says "off". This module keeps the result's report per chat so the effort
 * menu can say why a requested Fast was not used.
 */

export type ClaudeFastModeReport = {
  /** "on", "off" or "cooldown" (paused after a rate limit). */
  state: string;
  /** Why fast mode could not serve; absent when nothing blocked it. */
  reason?: string;
};

const reports = new Map<number, ClaudeFastModeReport>();
const listeners = new Set<() => void>();

/**
 * Records what a turn's `result` message says about fast mode. Only a turn
 * that asked for fast mode is evidence of whether it can serve; any other
 * turn forgets the chat's report. A result without `fast_mode_state` (an
 * older Claude Code) records nothing.
 */
export function recordClaudeFastModeResult(
  conversationKey: number,
  result: unknown,
  requestedFastMode: boolean,
): void {
  if (!requestedFastMode) {
    if (reports.delete(conversationKey)) {
      for (const listener of listeners) listener();
    }
    return;
  }
  if (!result || typeof result !== "object") return;
  const record = result as Record<string, unknown>;
  const state =
    typeof record.fast_mode_state === "string"
      ? record.fast_mode_state.trim()
      : "";
  if (!state) return;
  const reason =
    typeof record.fast_mode_disabled_reason === "string" &&
    record.fast_mode_disabled_reason.trim()
      ? record.fast_mode_disabled_reason.trim()
      : undefined;
  reports.set(conversationKey, { state, ...(reason ? { reason } : {}) });
  for (const listener of listeners) listener();
}

/** The last turn's report for a chat, if Claude Code gave one. */
export function getClaudeFastModeReport(
  conversationKey: number,
): ClaudeFastModeReport | undefined {
  return reports.get(conversationKey);
}

/** Calls `listener` whenever a turn reports its fast mode state. */
export function onClaudeFastModeReport(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Why fast mode was not used, in Claude Code's own words (its CLI shows the
 * same messages); undefined when the report says fast mode served the turn.
 */
export function describeClaudeFastModeUnavailable(
  report: ClaudeFastModeReport | undefined,
): string | undefined {
  if (!report || report.state === "on") return undefined;
  if (report.state === "cooldown") {
    return "Fast mode is paused after a rate limit";
  }
  switch (report.reason) {
    case "free":
      return "Fast mode requires a paid subscription";
    case "preference":
      return "Fast mode has been disabled by your organization";
    case "extra_usage_disabled":
      return "Fast mode requires usage credits";
    case "network_error":
      return "Fast mode unavailable due to network connectivity issues";
    case "not_first_party":
      return "Fast mode is only available when using the Anthropic API directly";
    case "model_not_allowed":
      return "This model is not in your organization's allowed models";
    case "pending":
      return "Checking fast mode availability";
    default:
      return "Fast mode is currently unavailable";
  }
}
