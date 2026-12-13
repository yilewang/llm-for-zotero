/**
 * Native acceptance fixtures for the built-in agent's context compaction:
 * multi-turn chats through the panel's real send flow and the real runtime,
 * with only the model scripted. Each scenario reports what the model was sent
 * at the start of every turn, so a test can check that earlier details reach
 * the model and that the prompt's conversation prefix stays stable.
 */
import { stopRuleTurn } from "./stopRulesReplay";
import { contentText } from "./longJobReplay";
import {
  getOriginalAgentPermissionMode,
  setOriginalAgentPermissionMode,
} from "../../agent/originalAgentPermissionMode";
import { estimateContextMessagesTokens } from "../../utils/modelInputCap";
import type { AutoCompactThreshold } from "../../agent/context/autoCompactThreshold";
import type { ReaderCompletion } from "../../shared/readerCompletion";
import type {
  AgentModelMessage,
  AgentModelStep,
  AgentToolCall,
} from "../../agent/types";

export type CompactionScenario =
  /** A provider "prompt too long" retry in one turn, then small turns. */
  | "sticky_after_retry"
  /** A retrieval result from one turn, asked about in the next. */
  | "tool_result_carry"
  /** A small input cap that the chat fills: one summary, then stable turns. */
  | "fills_and_compacts"
  /** The same chat while every summary call fails. */
  | "summary_fails"
  /** /compact, then a question about the first turn. */
  | "manual_compact"
  /** Every turn retrieves a large passage until the chat is full. */
  | "results_fill"
  /** The fills_and_compacts chat with /autocompact set to a small size. */
  | "autocompact_tokens"
  /** The fills_and_compacts chat with /autocompact off. */
  | "autocompact_off";

/** The input cap that the long-chat scenarios fill within a few turns. */
const SMALL_INPUT_CAP = 24_000;
const factOf = (turn: number) =>
  `FACT-${turn}: sample ${turn} weighed ${turn * 7}.${turn} mg`;

/** A detail placed deep in a long user message, past any short excerpt. */
export const USER_DETAIL = "calibration constant is 7.3814 kelvin";
/** A detail placed deep in a long assistant answer. */
export const ANSWER_DETAIL = "ANSWER-ONE: the drift window is 19 sessions";
/** A detail only a retrieval tool's result carries. */
export const TOOL_DETAIL = "QUARTZ-PASSAGE: synaptic turnover was 31 percent";

const finalStep = (text: string): AgentModelStep => ({
  kind: "final",
  text,
  assistantMessage: { role: "assistant", content: text },
});

const toolStep = (calls: AgentToolCall[]): AgentModelStep => ({
  kind: "tool_calls",
  calls,
  assistantMessage: { role: "assistant", content: "", tool_calls: calls },
});

/** A retrieval tool whose only copy of TOOL_DETAIL is its result. */
function evidenceProbeTool(results: { count: number; padding: number }) {
  return {
    spec: {
      name: "evidence_probe",
      description: "Read one passage",
      inputSchema: { type: "object" },
      executionClass: "read",
      workCategory: "retrieval",
    },
    validate: (args: unknown) => ({ ok: true, value: args as never }),
    execute: async () => ({
      passages: [
        {
          text: `${"Methods context. ".repeat(results.padding)}${TOOL_DETAIL}. RESULT-${++results.count}. ${"Further discussion. ".repeat(results.padding)}`,
          sectionLabel: "Results",
          pageLabel: "4",
        },
      ],
    }),
  };
}

type TurnView = {
  question: string;
  stopRule?: string;
  contextBudget: Array<Record<string, unknown>>;
  /** Every message of the turn's first model request, as text. */
  firstRequest: string[];
  firstRequestTokens: number;
  steps: number;
  chatText?: string;
  retries: Array<Record<string, unknown>>;
};

/** How many leading messages two requests share, byte for byte. */
function sharedPrefix(a: string[], b: string[]): number {
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index])
    index += 1;
  return index;
}

function describeTurns(turns: TurnView[]) {
  return turns.map((turn, index) => {
    const text = turn.firstRequest.join("\n");
    return {
      question: turn.question.slice(0, 60),
      messages: turn.firstRequest.length,
      tokens: turn.firstRequestTokens,
      steps: turn.steps,
      retries: turn.retries.map((entry) => entry.action),
      stopRule: turn.stopRule,
      answered: turn.chatText?.slice(0, 80),
      suggestsCompact: Boolean(turn.chatText?.includes("/compact")),
      budget: turn.contextBudget.map((entry) => entry.action),
      facts: Array.from({ length: 40 }, (_, i) => i + 1).filter((n) =>
        text.includes(factOf(n)),
      ),
      results: Array.from({ length: 40 }, (_, i) => i + 1).filter((n) =>
        text.includes(`RESULT-${n}.`),
      ),
      summaryIndex: turn.firstRequest.findIndex((line) =>
        line.startsWith("user: Conversation summary"),
      ),
      hasUserDetail: text.includes(USER_DETAIL),
      hasAnswerDetail: text.includes(ANSWER_DETAIL),
      hasToolDetail: text.includes(TOOL_DETAIL),
      compactCheckpoint:
        /compact checkpoint|continuation checkpoint|context checkpoint/i.test(
          text,
        ),
      // Messages this request shares with the previous turn's first request.
      prefixWithPrevious:
        index > 0
          ? sharedPrefix(turns[index - 1].firstRequest, turn.firstRequest)
          : 0,
    };
  });
}

export async function exerciseAgentCompaction(
  panel: { body: HTMLElement; item: Zotero.Item },
  input: { scenario: CompactionScenario },
): Promise<Record<string, unknown>> {
  const { body } = panel;
  body.style.left = "0";
  body.style.width = "420px";
  body.style.zIndex = "99999";
  const previousMode = getOriginalAgentPermissionMode();
  setOriginalAgentPermissionMode("auto");
  const turns: TurnView[] = [];
  const summaryCalls: Array<{ prompt: string; ok: boolean }> = [];
  let summaryFails = false;
  /** A faithful summarizer: it keeps every fact the transcript states. */
  const writeSummary: ReaderCompletion = async (prompt) => {
    if (summaryFails) {
      summaryCalls.push({ prompt, ok: false });
      throw new Error("503 Service Unavailable");
    }
    summaryCalls.push({ prompt, ok: true });
    const facts = Array.from(
      new Set(prompt.match(/FACT-\d+: sample \d+ weighed [\d.]+ mg/g) || []),
    );
    return {
      text: `1. User goals: record lab samples.\n2. Facts and constraints the user stated:\n${facts.map((fact) => `- ${fact}`).join("\n")}`,
    };
  };
  let inputTokenCap: number | undefined;
  let autoCompact: AutoCompactThreshold | undefined;
  const probeResults = { count: 0, padding: 40 };
  const turn = async (
    question: string,
    script: (
      messages: AgentModelMessage[],
      index: number,
    ) => AgentModelStep | Promise<AgentModelStep>,
  ) => {
    let firstRequest: AgentModelMessage[] | undefined;
    const record = await stopRuleTurn(panel, {
      question,
      summarize: writeSummary,
      inputTokenCap,
      autoCompact,
      extraTools: [evidenceProbeTool(probeResults)],
      step: (messages, _params, index) => {
        firstRequest ??= messages.map((message) => ({ ...message }));
        return script(messages, index);
      },
    });
    turns.push({
      question,
      firstRequest: (firstRequest || []).map(
        (message) => `${message.role}: ${contentText(message)}`,
      ),
      firstRequestTokens: estimateContextMessagesTokens(firstRequest || []),
      steps: record.steps,
      chatText: record.chatText,
      stopRule: record.stopRule,
      retries: record.retries,
      contextBudget: record.contextBudget,
    });
    return record;
  };
  try {
    switch (input.scenario) {
      case "sticky_after_retry": {
        await turn(
          `Here are my lab notes for later questions. ${"The rig was cleaned and the probes were checked before each recording session. ".repeat(6)}Please remember that the ${USER_DETAIL}. Reply briefly.`,
          () =>
            finalStep(
              `Noted. ${"I will keep the recording conditions in mind for the analysis that follows. ".repeat(6)}${ANSWER_DETAIL}.`,
            ),
        );
        // A provider that calls one prompt too long: the runtime compacts
        // and retries once, as it does for a real 400 "prompt is too long".
        await turn("Summarize the earlier discussion.", (_messages, index) => {
          if (index === 1)
            throw new Error(
              "400 Bad Request - prompt is too long: 230000 tokens > 200000 maximum",
            );
          return finalStep("The summary.");
        });
        for (const question of [
          "What should I check first tomorrow?",
          "Any other preparation?",
          "Thanks, one more small thing: how long should warm-up take?",
        ])
          await turn(question, () => finalStep("A short answer."));
        await turn(
          "What calibration constant did I give you, and what drift window did you note?",
          () => finalStep("Recalled."),
        );
        return { turns: describeTurns(turns) };
      }
      case "fills_and_compacts":
      case "summary_fails":
      case "autocompact_tokens":
      case "autocompact_off": {
        inputTokenCap = SMALL_INPUT_CAP;
        summaryFails = input.scenario === "summary_fails";
        if (input.scenario === "autocompact_tokens")
          autoCompact = { kind: "tokens", tokens: 9_000 };
        if (input.scenario === "autocompact_off") autoCompact = { kind: "off" };
        for (let n = 1; n <= 18; n += 1)
          await turn(
            `Lab entry ${n}. ${"The balance was tared and the sample was dried before weighing. ".repeat(60)}Record this: ${factOf(n)}.`,
            () =>
              finalStep(
                `Recorded entry ${n}. ${"The drying and taring steps are noted for the record. ".repeat(60)}`,
              ),
          );
        return {
          turns: describeTurns(turns),
          summaryCalls: summaryCalls.map((call) => ({
            ok: call.ok,
            facts: (call.prompt.match(/FACT-\d+:/g) || []).length,
          })),
        };
      }
      case "manual_compact": {
        for (let n = 1; n <= 4; n += 1)
          await turn(
            `Lab entry ${n}. ${"The balance was tared and the sample was dried before weighing. ".repeat(12)}Record this: ${factOf(n)}.`,
            () => finalStep(`Recorded entry ${n}.`),
          );
        const compact = await stopRuleTurn(panel, {
          question: "/compact",
          summarize: writeSummary,
          step: () => finalStep("unused"),
        });
        await turn("What did sample 1 weigh?", () => finalStep("Recalled."));
        return {
          compactText: compact.chatText,
          turns: describeTurns(turns),
          summaryCalls: summaryCalls.length,
        };
      }
      case "results_fill": {
        inputTokenCap = SMALL_INPUT_CAP;
        probeResults.padding = 300;
        for (let n = 1; n <= 14; n += 1)
          await turn(
            `Question ${n}: what does passage ${n} say?`,
            (_m, index) =>
              index === 1
                ? toolStep([
                    {
                      id: `probe-${n}`,
                      name: "evidence_probe",
                      arguments: { query: `passage ${n}` },
                    },
                  ])
                : finalStep(`Passage ${n} is about turnover.`),
          );
        return {
          turns: describeTurns(turns),
          summaryCalls: summaryCalls.length,
        };
      }
      case "tool_result_carry": {
        await turn("What does the paper report about turnover?", (_m, index) =>
          index === 1
            ? toolStep([
                {
                  id: "probe-1",
                  name: "evidence_probe",
                  arguments: { query: "turnover" },
                },
              ])
            : finalStep("The paper reports a turnover figure in Results."),
        );
        await turn("Quote the exact turnover number again.", () =>
          finalStep("Recalled."),
        );
        return { turns: describeTurns(turns) };
      }
    }
  } finally {
    setOriginalAgentPermissionMode(previousMode);
  }
}
