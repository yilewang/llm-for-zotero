import { t } from "../../utils/i18n";
import type { setStatus } from "./textUtils";

/**
 * What the line under the composer says while an answer runs: short, everyday
 * words. Internal details (thread ids, chunk counts) belong in the debug log.
 */
export type FooterStatus = {
  text: string;
  variant: Parameters<typeof setStatus>[2];
};

export const preparingStatus = (): string => t("Preparing…");

export const readingStatus = (title: string): string =>
  t("Reading {title}").replace("{title}", () => title);

export const readingPapersStatus = (count: number): string =>
  count === 1
    ? t("Reading 1 paper")
    : t("Reading {count} papers").replace("{count}", String(count));

/** What a paper question sends: the whole text, a part of it, or passages. */
export function contextPlanStatus(plan: {
  mode: string;
  strategy: string;
  selectedPaperCount: number;
  fullReadReceipt?: { complete: boolean };
}): string {
  if (
    plan.strategy === "paper-exhaustive-full" &&
    !plan.fullReadReceipt?.complete
  )
    return t("Read only part of the text");
  if (
    plan.mode === "full" ||
    plan.strategy === "paper-cache-full" ||
    plan.strategy === "paper-first-full" ||
    plan.strategy === "paper-exhaustive-full"
  )
    return t("Read the full text");
  return readingPapersStatus(plan.selectedPaperCount);
}

export const usingSkillStatus = (skillId: string): string =>
  t("Using skill: {skill}").replace("{skill}", () => skillId);

/**
 * An answer that failed. The footer points to the chat only when the chat
 * holds the reason; a kept partial or restored answer does not.
 */
export const failedAnswerStatus = (
  error: string,
  reasonIsInChat: boolean,
): string =>
  reasonIsInChat ? t("Failed. See the chat.") : `Error: ${error.slice(0, 40)}`;

/**
 * The footer's words for an agent run's status event, or null when the event
 * is internal and the line keeps its last message. The event itself keeps its
 * full text for the trace.
 */
export function footerStatusForAgentEvent(text: string): FooterStatus | null {
  const retry =
    /^(?:Connection to the model failed; retrying|Response stream interrupted; retrying the unfinished step) \((\d+) of (\d+)\)$/.exec(
      text,
    ) ||
    // Claude Code's own retry notice, from the bridge.
    /^Claude API .*Retrying(?: request)? \(attempt (\d+)\/(\d+)\)\.$/.exec(
      text,
    );
  if (retry)
    return {
      text: t("Retrying {attempt} of {limit}")
        .replace("{attempt}", retry[1])
        .replace("{limit}", retry[2]),
      variant: "attention",
    };
  if (text === "Initializing Claude session")
    return { text: preparingStatus(), variant: "sending" };
  const skill = /^Skill activated: (.+)$/.exec(text);
  if (skill) return { text: usingSkillStatus(skill[1]), variant: "sending" };
  // The external bridge's own confirmation log, sent in debug mode.
  if (/^(?:confirmation_sync \S+ http=|confirm \S+ -> POST )/.test(text))
    return null;
  return { text, variant: "sending" };
}
