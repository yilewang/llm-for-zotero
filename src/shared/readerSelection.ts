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
 * How hard the reader thinks, picked on the subagent page above its model
 * list: one level per runtime, kept across chats. It is one of the levels
 * the subagent's model lists ("low", "xhigh", "max", "minimal", ...), or
 * "auto", which sends no level so the route decides. Low by default, so a
 * reader is fast unless the user asks for more.
 *
 * The level is stored as picked. A model that lacks it reads at the nearest
 * lower level it has, else its lowest (`pickReaderLevel`); the subagent page
 * shows that level checked, and switching back to a model that has the
 * stored level uses it again.
 */
export type ReaderLevel = string;

export const AUTO_READER_LEVEL = "auto";

export const DEFAULT_READER_LEVEL: ReaderLevel = "low";

/** The known levels, least thinking first. */
const READER_LEVEL_LADDER = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/** A level's place on the known ladder, least first; -1 for another. */
export function readerLevelRank(level: string): number {
  return (READER_LEVEL_LADDER as readonly string[]).indexOf(level);
}

/**
 * A model's levels least first, when they are all known ones; else as the
 * model lists them (Gemini lists High first).
 */
export function sortReaderLevels<T>(
  levels: readonly T[],
  idOf: (level: T) => string,
): T[] {
  return levels.every((level) => readerLevelRank(idOf(level)) >= 0)
    ? [...levels].sort(
        (a, b) => readerLevelRank(idOf(a)) - readerLevelRank(idOf(b)),
      )
    : [...levels];
}

/** A stored level in its canonical form; Low for anything unusable. */
export function normalizeReaderLevel(raw: unknown): ReaderLevel {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value)
    ? value
    : DEFAULT_READER_LEVEL;
}

/**
 * The levels to try for a stored level, in order: the level itself, then
 * each lower known level, nearest first. Auto and a level outside the known
 * ladder have only themselves.
 */
export function readerLevelPreference(level: ReaderLevel): string[] {
  const value = normalizeReaderLevel(level);
  const index = (READER_LEVEL_LADDER as readonly string[]).indexOf(value);
  return index < 0
    ? [value]
    : READER_LEVEL_LADDER.slice(0, index + 1).reverse();
}

/**
 * The level a reader on a model uses for the stored `level`: Auto when
 * stored and the model has it, else the first of `readerLevelPreference`
 * the model has, else the model's lowest. `levels` are the model's own,
 * least first; empty when it has none, and then so is the result.
 */
export function pickReaderLevel(
  level: ReaderLevel,
  levels: readonly string[],
  hasAuto: boolean,
): ReaderLevel | "" {
  const value = normalizeReaderLevel(level);
  if (value === AUTO_READER_LEVEL && hasAuto) return AUTO_READER_LEVEL;
  return (
    readerLevelPreference(value).find((candidate) =>
      levels.includes(candidate),
    ) ||
    levels[0] ||
    (hasAuto ? AUTO_READER_LEVEL : "")
  );
}
