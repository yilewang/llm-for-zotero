/**
 * The reader model a user picked in the composer's model menu.
 *
 * One selection per runtime (plugin Agent, Codex, Claude Code), kept across
 * chats. The selection holds no credentials: an API reader is named by its
 * model entry ID and the host looks the entry up when a paper is read, so a
 * deleted entry simply reads as "Same as main". A runtime's own reader is
 * named by model name.
 *
 * Stored as one string per runtime: "" (Same as main), "entry:<entryId>" or
 * "model:<name>".
 */
import type { ConversationSystem } from "./types";
import {
  isRuntimeConversationSystem,
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
} from "../core/conversations/conversationSystems";

export type ReaderSelection =
  | { kind: "entry"; entryId: string }
  | { kind: "model"; model: string };

/** The runtimes that keep a reader selection of their own. */
export type ReaderRuntimeKey = "agent" | "codex" | "claude" | "antigravity";

export const READER_RUNTIME_KEYS: readonly ReaderRuntimeKey[] = [
  "agent",
  "codex",
  "claude",
  "antigravity",
];

export function isReaderRuntimeKey(value: unknown): value is ReaderRuntimeKey {
  return (
    typeof value === "string" &&
    (READER_RUNTIME_KEYS as readonly string[]).includes(value)
  );
}

/** The reader slot a conversation system uses. */
export function readerRuntimeKeyForSystem(
  system: ConversationSystem | null | undefined,
): ReaderRuntimeKey {
  return isRuntimeConversationSystem(system)
    ? RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS[system].readerRuntimeKey
    : "agent";
}

const ENTRY_PREFIX = "entry:";
const MODEL_PREFIX = "model:";

/** The stored form; "" for no selection (Same as main). */
export function encodeReaderSelection(
  selection: ReaderSelection | null | undefined,
): string {
  if (!selection) return "";
  if (selection.kind === "entry") {
    const entryId = selection.entryId.trim();
    return entryId ? `${ENTRY_PREFIX}${entryId}` : "";
  }
  const model = selection.model.trim();
  return model ? `${MODEL_PREFIX}${model}` : "";
}

/** The selection a stored string names; null for "" and anything unknown. */
export function decodeReaderSelection(raw: unknown): ReaderSelection | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.startsWith(ENTRY_PREFIX)) {
    const entryId = value.slice(ENTRY_PREFIX.length).trim();
    return entryId ? { kind: "entry", entryId } : null;
  }
  if (value.startsWith(MODEL_PREFIX)) {
    const model = value.slice(MODEL_PREFIX.length).trim();
    return model ? { kind: "model", model } : null;
  }
  return null;
}

/** A stored string in its canonical form; "" when it names nothing. */
export function normalizeStoredReaderSelection(raw: unknown): string {
  return encodeReaderSelection(decodeReaderSelection(raw));
}

export function sameReaderSelection(
  a: ReaderSelection | null | undefined,
  b: ReaderSelection | null | undefined,
): boolean {
  return encodeReaderSelection(a) === encodeReaderSelection(b);
}

/**
 * How hard the reader thinks, picked on the subagent page next to its model:
 * one level per runtime, kept across chats. Low is each reader model's
 * lowest level it is safe to send (none for a model whose levels are not
 * known), so a reader is fast unless the user asks for more; Medium and High
 * are that level, or the nearest lower one the model has.
 */
export type ReaderLevel = "low" | "medium" | "high";

export const READER_LEVELS: readonly ReaderLevel[] = ["low", "medium", "high"];

export const DEFAULT_READER_LEVEL: ReaderLevel = "low";

export function isReaderLevel(value: unknown): value is ReaderLevel {
  return (
    typeof value === "string" &&
    (READER_LEVELS as readonly string[]).includes(value)
  );
}

/** A stored level in its canonical form; Low for anything unknown. */
export function normalizeReaderLevel(raw: unknown): ReaderLevel {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return isReaderLevel(value) ? value : DEFAULT_READER_LEVEL;
}
