/**
 * Which chats were last continued on another computer, for the small
 * computer icon on history rows.
 *
 * Multi-device sync fills this (chatSection's startChatOriginTracking);
 * the history lists read it. A chat counts as from another computer while
 * the newest change sync knows of was made there and nothing was added here
 * since: a message sent here moves the chat's activity time past that change,
 * so the icon goes at once, before this computer's next sync records it.
 */
import type { ConversationSystem } from "./conversationSystems";
import { notifyConversationCatalogChanged } from "./conversationCatalogEvents";

export type ConversationOrigin = {
  /** The other computer's name. */
  computerName: string;
  /** When that computer made the change (ms since epoch). */
  changedAt: number;
};

let origins = new Map<string, ConversationOrigin>();

function originKey(system: ConversationSystem, conversationKey: number) {
  return `${system}:${conversationKey}`;
}

/** Replaces every origin; history lists of the chats that changed redraw. */
export function setConversationOrigins(
  next: ReadonlyArray<
    ConversationOrigin & {
      system: ConversationSystem;
      conversationKey: number;
    }
  >,
): void {
  const map = new Map<string, ConversationOrigin>();
  const keys = new Map<string, number>();
  for (const { system, conversationKey, computerName, changedAt } of next) {
    const key = originKey(system, conversationKey);
    map.set(key, { computerName, changedAt });
    keys.set(key, conversationKey);
  }
  const changed = new Set<number>();
  for (const [key, origin] of map) {
    const before = origins.get(key);
    if (
      before?.computerName !== origin.computerName ||
      before.changedAt !== origin.changedAt
    ) {
      changed.add(keys.get(key)!);
    }
  }
  for (const key of origins.keys()) {
    if (!map.has(key)) changed.add(Number(key.slice(key.indexOf(":") + 1)));
  }
  origins = map;
  for (const conversationKey of changed) {
    notifyConversationCatalogChanged("origin", conversationKey);
  }
}

/**
 * The name of the other computer a chat was last continued on, or "" when
 * it was last continued here.
 */
export function getConversationOrigin(
  system: ConversationSystem,
  conversationKey: number,
  lastActivityAt: number,
): string {
  const origin = origins.get(originKey(system, conversationKey));
  if (!origin) return "";
  return lastActivityAt > origin.changedAt ? "" : origin.computerName;
}
