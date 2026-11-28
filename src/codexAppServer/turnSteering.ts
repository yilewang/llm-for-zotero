import type { AgentEvent } from "../agent/types";
import {
  openTurnSteering,
  type TurnSteerResult,
  type TurnSteeringRegistration,
} from "../agent/steering/turnSteering";

export type CodexTurnSteerRequest = {
  threadId: string;
  expectedTurnId: string;
  input: Array<{ type: "text"; text: string }>;
};

/**
 * Steering for a running Codex turn: the app-server's `turn/steer` adds the
 * message to the active turn, which shows it as a user message item and goes
 * on. A turn that already ended answers "no active turn to steer".
 */
export function openCodexTurnSteering(params: {
  conversationKey: number;
  threadId: string;
  turnId: string;
  sendSteer: (request: CodexTurnSteerRequest) => Promise<unknown>;
  publish: (event: AgentEvent) => Promise<void>;
}): TurnSteeringRegistration {
  return openTurnSteering(params.conversationKey, {
    steer: async (text): Promise<TurnSteerResult> => {
      try {
        await params.sendSteer({
          threadId: params.threadId,
          expectedTurnId: params.turnId,
          input: [{ type: "text", text }],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return /no active turn|turn.*(mismatch|not active)|expected.*turn/i.test(
          message,
        )
          ? { status: "rejected", reason: "turn_ended", message }
          : { status: "rejected", reason: "failed", message };
      }
      await params.publish({ type: "user_steering", text });
      return { status: "delivered" };
    },
  });
}
