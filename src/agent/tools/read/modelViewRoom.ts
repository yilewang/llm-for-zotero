import type { AgentToolContext } from "../../types";
import { resolveAgentPromptBudgetLimits } from "../../context/promptBudget";
import {
  getRuntimeConversationSystemDescriptor,
  isRuntimeConversationSystem,
} from "../../../core/conversations/conversationSystems";

/**
 * The share of the model's input budget one sized tool view may take: a
 * turn also carries its prompt, its history and further reads, and a
 * library question often makes two or three such calls.
 */
export const MODEL_VIEW_ROOM_SHARE = 0.25;

/**
 * The share of a runtime's tool-result limit a sized view may take. A view
 * is measured as compact JSON; what the runtime receives is longer: the
 * evidence refs of the rows it shows are added after it is sized, and the
 * MCP server sends it pretty-printed in its result envelope. A 25-paper
 * library_retrieve view of 6,962 tokens arrived as 10,528 (+51%).
 */
export const TOOL_RESULT_LIMIT_SHARE = 0.6;

/**
 * The largest sized view, in tokens, the call can show its model: the
 * model's share of its input budget, and no more than the calling runtime
 * shows of one tool result (`toolResultTokens`). The plugin Agent has no
 * such runtime limit.
 */
export function modelViewRoomTokens(
  context: Pick<AgentToolContext, "request" | "conversationSystem">,
): number {
  const { request } = context;
  const limits = resolveAgentPromptBudgetLimits({
    ...request,
    inputTokenCap: request.advanced?.inputTokenCap,
    profileOverride: request.advanced?.profileOverride,
    outputTokenLimit: request.advanced?.outputTokenLimit,
  });
  const modelRoom = Math.floor(limits.softLimitTokens * MODEL_VIEW_ROOM_SHARE);
  const runtimeLimit = isRuntimeConversationSystem(context.conversationSystem)
    ? getRuntimeConversationSystemDescriptor(context.conversationSystem)
        .toolResultTokens
    : null;
  return Math.max(
    1,
    runtimeLimit === null
      ? modelRoom
      : Math.min(modelRoom, Math.floor(runtimeLimit * TOOL_RESULT_LIMIT_SHARE)),
  );
}
