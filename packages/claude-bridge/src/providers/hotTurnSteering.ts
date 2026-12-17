import { randomUUID } from "node:crypto";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderEvent } from "../runtime.js";

/**
 * Steering a running hot turn: a message the user sends while Claude works is
 * pushed into the live input stream with priority "next". The CLI queues it
 * and folds it into the running turn at its next step, reporting each step
 * of that through `command_lifecycle` messages keyed by the message's uuid:
 *
 * - `queued`: the CLI holds it.
 * - `started`: it entered the conversation, so Claude has it; the plugin is
 *   told it was delivered and shows it in the turn.
 * - `completed`: the work it joined is done.
 * - `cancelled`: it never ran.
 *
 * A message still queued when the running command writes its result is not
 * lost: the CLI starts it right away as the next command, which ends with its
 * own result (its `completed` follows that result, as a command's always
 * does). The bridge keeps the plugin's turn open past a result while any
 * steered message is still queued, so that work stays part of the turn the
 * user steered, and its answer joins this turn's answer.
 */

export type HotTurnSteerResult =
  | { status: "delivered" }
  | {
      status: "rejected";
      reason: "no_active_turn" | "turn_ended" | "failed";
      message?: string;
    };

export type HotTurnSteer = {
  text: string;
  state: "queued" | "started";
  settle: (result: HotTurnSteerResult) => void;
};

export type HotTurnSteeringState = {
  steers: Map<string, HotTurnSteer>;
  /** Answers of commands that ended while steered messages were pending. */
  deferredFinalTexts: string[];
};

export function createHotTurnSteeringState(): HotTurnSteeringState {
  return { steers: new Map(), deferredFinalTexts: [] };
}

/** The CLI capability that reports `command_lifecycle` messages. */
export const STEERING_LIFECYCLE_CAPABILITY = "msg_lifecycle_v1";

export function buildSteerUserMessage(params: {
  text: string;
  sessionId?: string;
}): SDKUserMessage {
  return {
    type: "user",
    parent_tool_use_id: null,
    session_id: params.sessionId || "",
    message: { role: "user", content: params.text },
    uuid: randomUUID(),
    priority: "next",
  };
}

/** Registers a steered message; resolves once the CLI started or dropped it. */
export function trackSteer(
  state: HotTurnSteeringState,
  uuid: string,
  text: string,
): Promise<HotTurnSteerResult> {
  return new Promise((resolve) => {
    let settled = false;
    state.steers.set(uuid, {
      text,
      state: "queued",
      settle(result) {
        if (settled) return;
        settled = true;
        resolve(result);
      },
    });
  });
}

/**
 * Applies one SDK message to the turn's steered messages. Returns the events
 * the turn should emit (the `user_steering` event, when a message started),
 * or null when the message is not a lifecycle report about a steered one.
 */
export function observeSteerLifecycle(
  state: HotTurnSteeringState,
  raw: unknown,
): ProviderEvent[] | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.type !== "command_lifecycle") return null;
  const uuid =
    typeof record.command_uuid === "string" ? record.command_uuid : "";
  const steer = uuid ? state.steers.get(uuid) : undefined;
  if (!steer) return null;
  switch (record.state) {
    case "started":
      if (steer.state === "started") return [];
      steer.state = "started";
      steer.settle({ status: "delivered" });
      return [{ type: "user_steering", payload: { text: steer.text } }];
    case "completed":
      state.steers.delete(uuid);
      steer.settle({ status: "delivered" });
      return [];
    case "cancelled":
    case "failed":
      state.steers.delete(uuid);
      steer.settle({ status: "rejected", reason: "turn_ended" });
      return [];
    default:
      return [];
  }
}

/**
 * Whether a steered message has not started yet: the CLI will run it after
 * the result being written, so the turn is not over.
 */
export function hasQueuedSteers(state: HotTurnSteeringState): boolean {
  for (const steer of state.steers.values()) {
    if (steer.state === "queued") return true;
  }
  return false;
}

/**
 * The turn's answer: what earlier commands of the turn answered before the
 * steered work ran, then the final command's answer.
 */
export function mergeDeferredFinalText(
  state: HotTurnSteeringState,
  output: string,
): string {
  const parts = [...state.deferredFinalTexts, output]
    .map((part) => part.trim())
    .filter(Boolean);
  state.deferredFinalTexts = [];
  return parts.join("\n\n");
}

/** The turn is over: a steered message it never started did not reach it. */
export function settleUnstartedSteers(state: HotTurnSteeringState): void {
  for (const steer of state.steers.values()) {
    steer.settle({ status: "rejected", reason: "turn_ended" });
  }
  state.steers.clear();
}
