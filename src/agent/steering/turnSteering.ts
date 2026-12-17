/**
 * Steering: delivering a message the user sends while a turn is running into
 * that turn, instead of queueing it behind the turn.
 *
 * This module is the one owner of "which conversation has a turn that can be
 * steered right now". Each runtime opens a steering handle when its turn can
 * accept input and closes it when the turn stops accepting input; the
 * composer only ever talks to this registry, never to a runtime.
 *
 * Every runtime delivers steering its own way:
 * - the plugin's own agent drains the message before its next model call;
 * - Codex sends `turn/steer` for the active turn;
 * - Claude Code pushes the message into the bridge's live input stream;
 * - Antigravity sends a second `session/prompt`, which agy folds into the
 *   running turn.
 *
 * A handle resolves `delivered` only once the runtime accepted the message
 * into the turn, and emits a `user_steering` trace event at that moment. Any
 * other answer means the message did not reach the turn, and the caller keeps
 * it (the composer puts it back in the follow-up queue).
 */

export type TurnSteerRejection =
  /** No turn of this conversation is accepting steering input. */
  | "no_active_turn"
  /** The turn finished before the message reached the model. */
  | "turn_ended"
  /** The runtime refused or failed to deliver the message. */
  | "failed";

export type TurnSteerResult =
  | { status: "delivered" }
  | { status: "rejected"; reason: TurnSteerRejection; message?: string };

export type TurnSteeringHandle = {
  steer(text: string): Promise<TurnSteerResult>;
};

export type TurnSteeringRegistration = {
  /** Stop accepting steering input for this turn; idempotent. */
  close(): void;
};

type SteeringListener = (conversationKey: number) => void;

const handles = new Map<
  number,
  { token: symbol; handle: TurnSteeringHandle }
>();
const listeners = new Set<SteeringListener>();

function normalizeConversationKey(value: unknown): number | null {
  const key = Number(value);
  return Number.isFinite(key) && key > 0 ? Math.floor(key) : null;
}

function notify(conversationKey: number): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(conversationKey);
    } catch (_err) {
      void _err;
    }
  }
}

/**
 * Makes a running turn steerable. A later registration for the same
 * conversation replaces this one; closing a replaced registration does
 * nothing.
 */
export function openTurnSteering(
  conversationKey: number,
  handle: TurnSteeringHandle,
): TurnSteeringRegistration {
  const key = normalizeConversationKey(conversationKey);
  if (key === null) return { close: () => undefined };
  const token = Symbol("turnSteering");
  handles.set(key, { token, handle });
  notify(key);
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      if (handles.get(key)?.token !== token) return;
      handles.delete(key);
      notify(key);
    },
  };
}

export function canSteerTurn(
  conversationKey: number | null | undefined,
): boolean {
  const key = normalizeConversationKey(conversationKey);
  return key !== null && handles.has(key);
}

export async function steerTurn(
  conversationKey: number | null | undefined,
  text: string,
): Promise<TurnSteerResult> {
  const key = normalizeConversationKey(conversationKey);
  const normalized = text.trim();
  const handle = key === null ? undefined : handles.get(key)?.handle;
  if (!handle || !normalized) {
    return { status: "rejected", reason: "no_active_turn" };
  }
  try {
    return await handle.steer(normalized);
  } catch (error) {
    return {
      status: "rejected",
      reason: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Called whenever a conversation's steerability changes. */
export function subscribeTurnSteering(listener: SteeringListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shutdown: no turn is steerable any more. Subscribers stay registered. */
export function clearTurnSteeringState(): void {
  handles.clear();
}
