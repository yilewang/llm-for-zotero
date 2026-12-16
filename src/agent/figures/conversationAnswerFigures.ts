import {
  listAgentRunEventsForRuns,
  listAgentRunsForConversation,
} from "../store/traceStore";
import {
  collectAnswerFigures,
  indexAnswerFigures,
  type AnswerFigureIndex,
} from "./answerFigures";

/** The figures every recorded run of a conversation returned. */
export async function readConversationAnswerFigures(
  conversationKey: number | undefined,
): Promise<AnswerFigureIndex> {
  const key = Math.floor(Number(conversationKey));
  if (!(key > 0)) return new Map();
  const runs = await listAgentRunsForConversation(key);
  if (!runs.length) return new Map();
  const events = await listAgentRunEventsForRuns(
    runs.map((run) => run.runId),
    ["tool_result", "codex_tool_activity"],
  );
  return indexAnswerFigures(collectAnswerFigures(events));
}

/** The figures one recorded run returned. */
export async function readRunAnswerFigures(
  runId: string | undefined,
): Promise<AnswerFigureIndex> {
  if (!runId) return new Map();
  const events = await listAgentRunEventsForRuns(
    [runId],
    ["tool_result", "codex_tool_activity"],
  );
  return indexAnswerFigures(collectAnswerFigures(events));
}
