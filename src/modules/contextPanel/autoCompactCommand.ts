/**
 * The `/autocompact` composer command: reads or changes when the current
 * runtime compacts a chat on its own, and says what the setting means for
 * the model in use. It is handled by the panel and never reaches a model.
 *
 * The built-in agent keeps the setting as typed (autoCompactThreshold);
 * Claude Code keeps its existing on/off and percent preferences, the same
 * ones its Settings slider shows; Codex and Antigravity compact on their
 * own and have nothing to set.
 */
import {
  MAX_PERCENT,
  MIN_PERCENT,
  parseAutoCompactArgument,
  readAutoCompactThreshold,
  resolveCompactTrigger,
  writeAutoCompactThreshold,
  type AutoCompactThreshold,
} from "../../agent/context/autoCompactThreshold";
import {
  getClaudeAutoCompactThresholdPercent,
  isClaudeAutoCompactEnabled,
  setClaudeAutoCompactEnabled,
  setClaudeAutoCompactThresholdPercent,
} from "../../claudeCode/prefs";
import {
  assertNeverConversationSystem,
  type ConversationSystem,
} from "../../core/conversations/conversationSystems";
import { formatTokenCount } from "./textUtils";

/** Claude Code's own range for the plugin's early compaction. */
const CLAUDE_MIN_PERCENT = 30;
const CLAUDE_MAX_PERCENT = 80;

const COMMAND = /^\/autocompact(?:\s+([\s\S]*))?$/i;

export function isAutoCompactCommandText(text: string): boolean {
  return COMMAND.test(text.trim());
}

export type AutoCompactNotice = {
  /** One line: the setting and what it means for this model. */
  text: string;
  /** A second, quieter line. */
  hint?: string;
  /** The value was not accepted; nothing changed. */
  rejected?: boolean;
};

export type AutoCompactCommandContext = {
  system: ConversationSystem;
  /** The model name shown to the user, e.g. gpt-6.2-sol. */
  modelLabel: string;
  /** The model's context window and the prompt's input budget, in tokens. */
  limits: { contextWindow: number; inputBudgetTokens: number };
};

const INVALID: AutoCompactNotice = {
  text: `Use a size like 120k, a share from ${MIN_PERCENT}% to ${MAX_PERCENT}%, or off`,
  rejected: true,
};
const OFF_HINT = "When the chat no longer fits, it stops and suggests /compact";
const CHANGE_HINT = "Change it with /autocompact 150k, 70% or off";

const percentOf = (tokens: number, window: number) =>
  Math.round((tokens / window) * 100);

/** Runs `/autocompact …` for the runtime in use; returns what to show. */
export function runAutoCompactCommand(
  text: string,
  context: AutoCompactCommandContext,
): AutoCompactNotice {
  const argument = parseAutoCompactArgument(
    text.trim().match(COMMAND)?.[1] || "",
  );
  switch (context.system) {
    case "upstream":
      return runForBuiltInAgent(argument, context);
    case "claude_code":
      return runForClaudeCode(argument, context);
    case "codex":
      return {
        text: "Codex compacts on its own; there is no threshold to set",
      };
    case "antigravity":
      return {
        text: "Antigravity manages its own context; there is no threshold to set",
      };
    default:
      return assertNeverConversationSystem(context.system);
  }
}

function runForBuiltInAgent(
  argument: ReturnType<typeof parseAutoCompactArgument>,
  context: AutoCompactCommandContext,
): AutoCompactNotice {
  if (argument.kind === "invalid") return INVALID;
  if (argument.kind === "show")
    return describeBuiltIn(readAutoCompactThreshold(), context, false);
  writeAutoCompactThreshold(argument.threshold);
  return describeBuiltIn(argument.threshold, context, true);
}

function describeBuiltIn(
  threshold: AutoCompactThreshold,
  context: AutoCompactCommandContext,
  changed: boolean,
): AutoCompactNotice {
  const { contextWindow } = context.limits;
  const trigger = resolveCompactTrigger(threshold, context.limits);
  if (!trigger) return { text: "Auto-compact off", hint: OFF_HINT };
  const model = context.modelLabel || "this model";
  const share = `${percentOf(trigger.tokens, contextWindow)}% of ${model}’s ${formatTokenCount(contextWindow)} context`;
  const hint = changed ? undefined : CHANGE_HINT;
  const typed =
    threshold.kind === "percent"
      ? `${threshold.percent}%`
      : threshold.kind === "tokens"
        ? formatTokenCount(threshold.tokens)
        : "";
  if (threshold.kind === "default")
    return {
      text: changed
        ? `Auto-compact back to the default: ${formatTokenCount(trigger.tokens)} · ${share}`
        : `Auto-compact at ${formatTokenCount(trigger.tokens)} (default) · ${share}`,
      hint,
    };
  const lead = changed
    ? `Auto-compact set to ${typed}`
    : `Auto-compact at ${typed}`;
  if (trigger.held === "lowered")
    return {
      text: `${lead} · ${model} holds ${formatTokenCount(contextWindow)}, so it compacts near ${formatTokenCount(trigger.tokens)}`,
      hint,
    };
  if (trigger.held === "raised")
    return {
      text: `${lead} · the lowest for ${model} is ${formatTokenCount(trigger.tokens)} (${MIN_PERCENT}%), so it compacts there`,
      hint,
    };
  return {
    text:
      threshold.kind === "percent"
        ? `${lead} · ${formatTokenCount(trigger.tokens)} of ${model}’s ${formatTokenCount(contextWindow)} context`
        : `${lead} · ${share}`,
    hint,
  };
}

function runForClaudeCode(
  argument: ReturnType<typeof parseAutoCompactArgument>,
  context: AutoCompactCommandContext,
): AutoCompactNotice {
  const { contextWindow } = context.limits;
  if (argument.kind === "invalid") return INVALID;
  if (argument.kind === "show")
    return describeClaude(
      isClaudeAutoCompactEnabled()
        ? getClaudeAutoCompactThresholdPercent()
        : null,
      contextWindow,
      false,
    );
  const threshold = argument.threshold;
  if (threshold.kind === "off" || threshold.kind === "default") {
    // Claude Code's own default: the plugin does not compact early.
    setClaudeAutoCompactEnabled(false);
    return describeClaude(null, contextWindow, true);
  }
  const wanted =
    threshold.kind === "percent"
      ? threshold.percent
      : percentOf(threshold.tokens, contextWindow);
  const percent = Math.min(
    CLAUDE_MAX_PERCENT,
    Math.max(CLAUDE_MIN_PERCENT, wanted),
  );
  setClaudeAutoCompactThresholdPercent(percent);
  setClaudeAutoCompactEnabled(true);
  const notice = describeClaude(percent, contextWindow, true);
  if (threshold.kind === "tokens" && percent === wanted)
    return {
      ...notice,
      text: `Auto-compact set to ${formatTokenCount(threshold.tokens)} · ${percent}% of Claude Code’s ${formatTokenCount(contextWindow)} context`,
    };
  if (percent !== wanted)
    return {
      ...notice,
      hint: `Claude Code takes ${CLAUDE_MIN_PERCENT}% to ${CLAUDE_MAX_PERCENT}%; above that it compacts on its own`,
    };
  return notice;
}

function describeClaude(
  percent: number | null,
  contextWindow: number,
  changed: boolean,
): AutoCompactNotice {
  if (percent === null)
    return {
      text: "Auto-compact off",
      hint: "Claude Code still compacts on its own when its context is full",
    };
  const tokens = Math.floor((contextWindow * percent) / 100);
  return {
    text: `Auto-compact ${changed ? "set to" : "at"} ${percent}% · ${formatTokenCount(tokens)} of Claude Code’s ${formatTokenCount(contextWindow)} context`,
    hint: changed ? undefined : CHANGE_HINT,
  };
}
