/**
 * The Claude Code chats whose session a Retry or Edit reset, and whose next
 * turn has not yet started fresh at the bridge.
 *
 * The plugin's record of a chat's session can be behind the bridge's own
 * mapping: the end-of-turn report of the session may be late or lost, and a
 * keep-warm request can map the session again after the reset dropped it.
 * The reset therefore does not rely on the record alone: the chat's next turn
 * asks the bridge for a fresh session, and the bridge drops whatever it maps
 * for the chat and starts fresh in one step (forceFreshSession). That turn
 * settles the reset once the bridge has started it; a reset that lands while
 * the turn is starting keeps the chat owed for the turn after.
 *
 * Process memory is enough: a Zotero restart ends the bridge with it.
 */

const resetsByConversation = new Map<number, number>();
const owedSinceReset = new Map<number, number>();

function normalizeKey(conversationKey: number): number {
  const key = Math.floor(Number(conversationKey)) || 0;
  return key > 0 ? key : 0;
}

/** Records a reset of the chat's session; its next turn starts fresh. */
export function noteClaudeSessionReset(conversationKey: number): void {
  const key = normalizeKey(conversationKey);
  if (!key) return;
  const count = (resetsByConversation.get(key) || 0) + 1;
  resetsByConversation.set(key, count);
  owedSinceReset.set(key, count);
}

/**
 * When the chat's next turn must start fresh: the reset it settles, to pass
 * to settleClaudeFreshStart once the bridge has started it. Null otherwise.
 */
export function claudeFreshStartOwed(conversationKey: number): number | null {
  return owedSinceReset.get(normalizeKey(conversationKey)) ?? null;
}

/** The bridge started the fresh turn that `reset` asked for. */
export function settleClaudeFreshStart(
  conversationKey: number,
  reset: number,
): void {
  const key = normalizeKey(conversationKey);
  if (owedSinceReset.get(key) === reset) owedSinceReset.delete(key);
}
