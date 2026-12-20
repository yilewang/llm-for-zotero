/**
 * What a drawn chat message was drawn from, kept so a later render can tell
 * whether drawing it again would give the same result.
 *
 * Messages change in place (a streaming answer grows, a trace gains events),
 * so the message object alone does not say whether it changed. A snapshot
 * copies the message's data down to its strings, which are kept by
 * reference: comparing a snapshot with the message walks its fields without
 * reading long texts or images again unless they were replaced.
 */

import type { Message } from "./types";

export type DrawnInputSnapshot = unknown;

/**
 * What each drawn message wrapper was drawn from: the message, a snapshot of
 * its data, and the rest of what its drawing read (see messageRenderContext
 * in renderChatForPanel).
 */
export const drawnMessageRecords = new WeakMap<
  HTMLElement,
  { message: Message; content: DrawnInputSnapshot; context: string }
>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function snapshotDrawnInput(value: unknown): DrawnInputSnapshot {
  if (Array.isArray(value)) return value.map(snapshotDrawnInput);
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      copy[key] = snapshotDrawnInput(value[key]);
    }
    return copy;
  }
  return value;
}

/** True when `value` still holds what `snapshot` copied from it. */
export function matchesDrawnInput(
  snapshot: DrawnInputSnapshot,
  value: unknown,
): boolean {
  if (Array.isArray(snapshot)) {
    if (!Array.isArray(value) || value.length !== snapshot.length) return false;
    for (let index = 0; index < snapshot.length; index += 1) {
      if (!matchesDrawnInput(snapshot[index], value[index])) return false;
    }
    return true;
  }
  if (isPlainObject(snapshot)) {
    if (!isPlainObject(value)) return false;
    const keys = Object.keys(snapshot);
    if (keys.length !== Object.keys(value).length) return false;
    for (const key of keys) {
      if (!(key in value)) return false;
      if (!matchesDrawnInput(snapshot[key], value[key])) return false;
    }
    return true;
  }
  return Object.is(snapshot, value);
}
