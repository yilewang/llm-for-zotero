/**
 * When the built-in agent compacts a chat on its own: the user's
 * `/autocompact` setting, how it is typed, stored and turned into a token
 * count for the model in use.
 *
 * The setting is a token count ("120k"), a share of the model's context
 * window ("70%"), off, or the default. A value the model cannot honour is
 * held within what it can: never below MIN_PERCENT of the window, never
 * above MAX_SHARE_OF_INPUT_BUDGET of the prompt's input budget.
 */
import { readStringPref, writePref } from "../../utils/pluginPrefs";

export type AutoCompactThreshold =
  | { kind: "default" }
  | { kind: "off" }
  | { kind: "percent"; percent: number }
  | { kind: "tokens"; tokens: number };

/** Where a chat compacts when the user set nothing: of the input budget. */
export const DEFAULT_SHARE_OF_INPUT_BUDGET = 0.84;
/** The latest a chat may compact: leaves room for the summary call. */
export const MAX_SHARE_OF_INPUT_BUDGET = 0.95;
/** The allowed share range, of the model's context window. */
export const MIN_PERCENT = 30;
export const MAX_PERCENT = 95;

const PREF = "agentAutoCompact";

export type AutoCompactArgument =
  | { kind: "show" }
  | { kind: "set"; threshold: AutoCompactThreshold }
  | { kind: "invalid" };

/** What the user typed after `/autocompact`. */
export function parseAutoCompactArgument(text: string): AutoCompactArgument {
  const value = text.trim().toLowerCase();
  if (!value) return { kind: "show" };
  if (value === "off") return { kind: "set", threshold: { kind: "off" } };
  if (value === "default")
    return { kind: "set", threshold: { kind: "default" } };
  const sized = value.match(/^(\d+(?:\.\d+)?)\s*([km])$/);
  if (sized) {
    const tokens = Math.round(
      Number(sized[1]) * (sized[2] === "m" ? 1_000_000 : 1_000),
    );
    return tokens > 0
      ? { kind: "set", threshold: { kind: "tokens", tokens } }
      : { kind: "invalid" };
  }
  const numeric = value.match(/^(\d+(?:\.\d+)?)\s*(%?)$/);
  if (!numeric) return { kind: "invalid" };
  const number = Number(numeric[1]);
  // A bare number above 100 can only be a token count.
  if (!numeric[2] && number > 100)
    return {
      kind: "set",
      threshold: { kind: "tokens", tokens: Math.round(number) },
    };
  const percent = Math.round(number);
  return percent >= MIN_PERCENT && percent <= MAX_PERCENT
    ? { kind: "set", threshold: { kind: "percent", percent } }
    : { kind: "invalid" };
}

export function serializeAutoCompactThreshold(
  threshold: AutoCompactThreshold,
): string {
  switch (threshold.kind) {
    case "default":
      return "";
    case "off":
      return "off";
    case "percent":
      return `${threshold.percent}%`;
    case "tokens":
      return String(threshold.tokens);
  }
}

export function deserializeAutoCompactThreshold(
  stored: string,
): AutoCompactThreshold {
  const parsed = parseAutoCompactArgument(stored);
  return parsed.kind === "set" ? parsed.threshold : { kind: "default" };
}

export function readAutoCompactThreshold(): AutoCompactThreshold {
  return deserializeAutoCompactThreshold(readStringPref(PREF));
}

export function writeAutoCompactThreshold(
  threshold: AutoCompactThreshold,
): void {
  writePref(PREF, serializeAutoCompactThreshold(threshold));
}

export type ResolvedCompactTrigger = {
  /** The prompt size, in tokens, at which a turn compacts first. */
  tokens: number;
  /** Set when the user's value was held within what the model allows. */
  held?: "raised" | "lowered";
};

/**
 * The prompt size at which this model's chat compacts, or null when the
 * user turned automatic compaction off.
 */
export function resolveCompactTrigger(
  threshold: AutoCompactThreshold,
  limits: { contextWindow: number; inputBudgetTokens: number },
): ResolvedCompactTrigger | null {
  const highest = Math.floor(
    limits.inputBudgetTokens * MAX_SHARE_OF_INPUT_BUDGET,
  );
  const lowest = Math.min(
    highest,
    Math.ceil((limits.contextWindow * MIN_PERCENT) / 100),
  );
  const hold = (tokens: number): ResolvedCompactTrigger =>
    tokens > highest
      ? { tokens: highest, held: "lowered" }
      : tokens < lowest
        ? { tokens: lowest, held: "raised" }
        : { tokens };
  switch (threshold.kind) {
    case "off":
      return null;
    case "default":
      return {
        tokens: Math.floor(
          limits.inputBudgetTokens * DEFAULT_SHARE_OF_INPUT_BUDGET,
        ),
      };
    case "percent":
      return hold(Math.floor((limits.contextWindow * threshold.percent) / 100));
    case "tokens":
      return hold(threshold.tokens);
  }
}
