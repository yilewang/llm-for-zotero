import type { ConversationSystem } from "../../shared/types";
import {
  steerTurn,
  subscribeTurnSteering,
  type TurnSteerResult,
} from "../../agent/steering/turnSteering";

export type QueuedFollowUpInput = {
  id: number;
  text: string;
  /** Being steered into the running turn; not sent by the queue meanwhile. */
  steering?: boolean;
};

export type QueuedFollowUpBodySync = (body: Element) => void;

export const SCHEDULE_QUEUED_FOLLOW_UP_DRAIN_PROPERTY =
  "__llmScheduleQueuedFollowUpDrain";
export const SCHEDULE_QUEUED_FOLLOW_UP_THREAD_DRAIN_PROPERTY =
  "__llmScheduleQueuedFollowUpThreadDrain";

let queuedFollowUpInputSeq = 0;
const queuedFollowUpsByThread = new Map<string, QueuedFollowUpInput[]>();
const queuedFollowUpBodiesByThread = new Map<string, Set<Element>>();
const transferredQueuedFollowUpThreads = new Map<string, string>();
let syncRegisteredBody: QueuedFollowUpBodySync = () => undefined;

function resolveTransferredQueuedFollowUpThread(threadKey: string): string {
  let resolved = threadKey;
  let next = transferredQueuedFollowUpThreads.get(resolved);
  while (next) {
    resolved = next;
    next = transferredQueuedFollowUpThreads.get(resolved);
  }
  return resolved;
}

export function setQueuedFollowUpBodySyncCallback(
  callback: QueuedFollowUpBodySync,
): void {
  syncRegisteredBody = callback;
}

export function buildQueuedFollowUpThreadKey(params: {
  conversationSystem?: ConversationSystem | null;
  conversationKey?: number | null;
  webChatActive?: boolean;
}): string | null {
  if (params.webChatActive) return null;
  const rawKey = Number(params.conversationKey);
  if (!Number.isFinite(rawKey) || rawKey <= 0) return null;
  const system = params.conversationSystem || "upstream";
  return `${system}:${Math.floor(rawKey)}`;
}

export function getQueuedFollowUps(
  threadKey: string | null,
): QueuedFollowUpInput[] {
  if (!threadKey) return [];
  return queuedFollowUpsByThread.get(threadKey) || [];
}

export function setQueuedFollowUps(
  threadKey: string | null,
  entries: QueuedFollowUpInput[],
): void {
  if (!threadKey) return;
  if (!entries.length) {
    queuedFollowUpsByThread.delete(threadKey);
  } else {
    queuedFollowUpsByThread.set(threadKey, entries.slice());
  }
  syncQueuedFollowUpBodies(threadKey);
}

export function enqueueQueuedFollowUp(
  threadKey: string | null,
  text: string,
): QueuedFollowUpInput[] {
  const normalized = text.trim();
  if (!threadKey || !normalized) return getQueuedFollowUps(threadKey);
  const nextQueue = [
    ...getQueuedFollowUps(threadKey),
    {
      id: ++queuedFollowUpInputSeq,
      text: normalized,
    },
  ];
  setQueuedFollowUps(threadKey, nextQueue);
  return nextQueue;
}

export function removeQueuedFollowUp(
  threadKey: string | null,
  id: number,
): void {
  if (!threadKey) return;
  setQueuedFollowUps(
    threadKey,
    getQueuedFollowUps(threadKey).filter((entry) => entry.id !== id),
  );
}

export function shiftQueuedFollowUp(
  threadKey: string | null,
): QueuedFollowUpInput | null {
  if (!threadKey) return null;
  const [next, ...rest] = getQueuedFollowUps(threadKey);
  // A message being steered is the turn's until its steer answers.
  if (!next || next.steering) return null;
  setQueuedFollowUps(threadKey, rest);
  return next;
}

export function restoreQueuedFollowUp(
  threadKey: string | null,
  entry: QueuedFollowUpInput,
): void {
  if (!threadKey) return;
  const resolvedThreadKey = resolveTransferredQueuedFollowUpThread(threadKey);
  setQueuedFollowUps(
    resolvedThreadKey,
    [
      entry,
      ...getQueuedFollowUps(resolvedThreadKey).filter(
        (candidate) => candidate.id !== entry.id,
      ),
    ].sort((left, right) => left.id - right.id),
  );
}

export function transferQueuedFollowUpThreadState(
  fromThreadKey: string | null,
  toThreadKey: string | null,
): void {
  if (!fromThreadKey || !toThreadKey || fromThreadKey === toThreadKey) return;
  const resolvedFromThreadKey =
    resolveTransferredQueuedFollowUpThread(fromThreadKey);
  const resolvedToThreadKey =
    resolveTransferredQueuedFollowUpThread(toThreadKey);
  if (resolvedFromThreadKey === resolvedToThreadKey) return;
  transferredQueuedFollowUpThreads.set(fromThreadKey, resolvedToThreadKey);
  transferredQueuedFollowUpThreads.set(
    resolvedFromThreadKey,
    resolvedToThreadKey,
  );

  const fromQueue = queuedFollowUpsByThread.get(resolvedFromThreadKey) || [];
  if (fromQueue.length) {
    const merged = [
      ...(queuedFollowUpsByThread.get(resolvedToThreadKey) || []),
      ...fromQueue,
    ].sort((left, right) => left.id - right.id);
    queuedFollowUpsByThread.set(resolvedToThreadKey, merged);
    queuedFollowUpsByThread.delete(resolvedFromThreadKey);
  }

  const fromBodies = queuedFollowUpBodiesByThread.get(resolvedFromThreadKey);
  if (fromBodies?.size) {
    const toBodies =
      queuedFollowUpBodiesByThread.get(resolvedToThreadKey) ||
      new Set<Element>();
    fromBodies.forEach((body) => toBodies.add(body));
    queuedFollowUpBodiesByThread.set(resolvedToThreadKey, toBodies);
    queuedFollowUpBodiesByThread.delete(resolvedFromThreadKey);
  }

  syncQueuedFollowUpBodies(resolvedToThreadKey);
}

export function registerQueuedFollowUpBody(
  threadKey: string | null,
  body: Element,
): void {
  if (!threadKey) return;
  const existing =
    queuedFollowUpBodiesByThread.get(threadKey) || new Set<Element>();
  existing.add(body);
  queuedFollowUpBodiesByThread.set(threadKey, existing);
}

export function unregisterQueuedFollowUpBody(
  threadKey: string | null,
  body: Element,
): void {
  if (!threadKey) return;
  const existing = queuedFollowUpBodiesByThread.get(threadKey);
  if (!existing) return;
  existing.delete(body);
  if (!existing.size) {
    queuedFollowUpBodiesByThread.delete(threadKey);
  }
}

export function syncQueuedFollowUpBodies(threadKey: string | null): void {
  if (!threadKey) return;
  const bodies = queuedFollowUpBodiesByThread.get(threadKey);
  if (!bodies?.size) return;
  for (const body of Array.from(bodies)) {
    if (isDisconnected(body)) {
      bodies.delete(body);
      continue;
    }
    try {
      syncRegisteredBody(body);
    } catch (_err) {
      void _err;
    }
  }
  if (!bodies.size) {
    queuedFollowUpBodiesByThread.delete(threadKey);
  }
}

export function scheduleQueuedFollowUpDrainForThread(
  threadKey: string | null,
): boolean {
  if (!threadKey) return false;
  const bodies = queuedFollowUpBodiesByThread.get(threadKey);
  if (!bodies?.size) return false;
  for (const body of Array.from(bodies)) {
    if (isDisconnected(body)) {
      bodies.delete(body);
      continue;
    }
    const schedule = (body as unknown as Record<string, unknown>)[
      SCHEDULE_QUEUED_FOLLOW_UP_DRAIN_PROPERTY
    ];
    if (typeof schedule === "function") {
      (schedule as () => void)();
      return true;
    }
  }
  if (!bodies.size) {
    queuedFollowUpBodiesByThread.delete(threadKey);
  }
  return false;
}

/** The conversation key a thread key names (`<system>:<key>`). */
function threadConversationKey(threadKey: string): number | null {
  const key = Number(threadKey.slice(threadKey.lastIndexOf(":") + 1));
  return Number.isFinite(key) && key > 0 ? key : null;
}

function setQueuedFollowUpSteering(
  threadKey: string,
  id: number,
  steering: boolean,
): void {
  const resolved = resolveTransferredQueuedFollowUpThread(threadKey);
  const queue = getQueuedFollowUps(resolved);
  if (!queue.some((entry) => entry.id === id)) return;
  setQueuedFollowUps(
    resolved,
    queue.map((entry) =>
      entry.id === id
        ? steering
          ? { ...entry, steering: true }
          : { id: entry.id, text: entry.text }
        : entry,
    ),
  );
}

/**
 * Steers one queued message into the thread's running turn. Delivered, it
 * leaves the queue (the turn shows it); otherwise it stays queued, in its
 * place, and the queue sends it when the turn ends.
 */
export async function steerQueuedFollowUp(
  threadKey: string | null,
  id: number,
): Promise<TurnSteerResult> {
  const conversationKey = threadKey ? threadConversationKey(threadKey) : null;
  const entry = threadKey
    ? getQueuedFollowUps(
        resolveTransferredQueuedFollowUpThread(threadKey),
      ).find((candidate) => candidate.id === id)
    : undefined;
  if (!threadKey || conversationKey === null || !entry || entry.steering) {
    return { status: "rejected", reason: "no_active_turn" };
  }
  setQueuedFollowUpSteering(threadKey, id, true);
  const result = await steerTurn(conversationKey, entry.text);
  if (result.status === "delivered") {
    removeQueuedFollowUp(resolveTransferredQueuedFollowUpThread(threadKey), id);
  } else {
    setQueuedFollowUpSteering(threadKey, id, false);
    // The turn may have ended while the steer was out: the queue sends it.
    scheduleQueuedFollowUpDrainForThread(
      resolveTransferredQueuedFollowUpThread(threadKey),
    );
  }
  return result;
}

// A turn becoming steerable, or no longer, changes the composers showing its
// thread: their Steer buttons follow it.
subscribeTurnSteering((conversationKey) => {
  for (const threadKey of Array.from(queuedFollowUpBodiesByThread.keys())) {
    if (threadConversationKey(threadKey) === conversationKey)
      syncQueuedFollowUpBodies(threadKey);
  }
});

export function clearQueuedFollowUpState(): void {
  queuedFollowUpInputSeq = 0;
  queuedFollowUpsByThread.clear();
  queuedFollowUpBodiesByThread.clear();
  transferredQueuedFollowUpThreads.clear();
}

function isDisconnected(body: Element): boolean {
  return (body as unknown as { isConnected?: boolean }).isConnected === false;
}
