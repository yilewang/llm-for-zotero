/**
 * The temporary side chats open beside a main chat, for that main chat's
 * model to read when the user asks (past_chat_read, chat "sidechat").
 *
 * A side chat lives only in its window's memory, so the window registers a
 * source here: which main chat it shows now, and its side chats as they are
 * at the moment of the call. Nothing is copied or stored.
 */
export type OpenSideChatMessage = {
  role: "user" | "assistant";
  text: string;
};

export type OpenSideChat = {
  /** The tab's title: the side chat's first question, or "Side chat". */
  title: string;
  /** Finished turns, oldest first; an answer still streaming is left out. */
  messages: OpenSideChatMessage[];
};

export type SideChatSource = {
  /** The main chat the window shows now. */
  mainConversationKey(): number;
  /** The window's side chats, in tab order. */
  list(): OpenSideChat[];
};

const sources = new Set<SideChatSource>();

/** Registers a window's side chats; the returned function removes it. */
export function registerSideChatSource(source: SideChatSource): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

/**
 * The side chats open beside `mainConversationKey`, in tab order; null when
 * no window that can hold side chats shows that chat.
 */
export function listOpenSideChats(
  mainConversationKey: number,
): OpenSideChat[] | null {
  const key = Math.floor(Number(mainConversationKey));
  if (!(key > 0)) return null;
  let found: OpenSideChat[] | null = null;
  for (const source of sources) {
    try {
      if (Math.floor(Number(source.mainConversationKey())) !== key) continue;
      found = [...(found || []), ...source.list()];
    } catch {
      // A window that is closing has nothing to read.
    }
  }
  return found;
}
