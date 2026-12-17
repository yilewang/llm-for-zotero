import { conversationRepository } from "../../core/conversations/repository";
import { normalizeHistoryTitle } from "./setupHandlers/controllers/conversationHistoryController";

export type ConversationHistoryScopeMode = "open" | "paper";

export type ConversationHistoryScopeEntry = {
  mode: ConversationHistoryScopeMode;
  conversationID: string;
  conversationKey: number;
  title: string;
  createdAt: number;
  lastActivityAt: number;
  userTurnCount: number;
  isDraft: boolean;
  sessionVersion?: number;
  paperItemID?: number;
};

function normalizeTitle(raw: unknown, isDraft: boolean): string {
  return normalizeHistoryTitle(raw) || (isDraft ? "New chat" : "Untitled chat");
}

/** The built-in runtime's history title and draft rules for one catalog row. */
export function toUpstreamHistoryRowShape(summary: {
  title?: unknown;
  userTurnCount?: unknown;
}): { title: string; isDraft: boolean } {
  const isDraft = isDraftSummary(summary);
  return { title: normalizeTitle(summary.title, isDraft), isDraft };
}

function isDraftSummary(summary: {
  title?: unknown;
  userTurnCount?: unknown;
}): boolean {
  const userTurnCount = Number(summary.userTurnCount || 0);
  const title = normalizeHistoryTitle(summary.title);
  return userTurnCount <= 0 && !title;
}

/** How many chats loadAllConversationHistory lists with no limit. */
export async function countAllConversationHistory(params: {
  libraryID: number;
}): Promise<number> {
  const libraryID =
    Number.isFinite(params.libraryID) && params.libraryID > 0
      ? Math.floor(params.libraryID)
      : 0;
  if (libraryID <= 0) return 0;
  return await conversationRepository.countAllCatalogEntries({
    system: "upstream",
    libraryID,
  });
}

/**
 * Load all conversations (both paper and global) for a library,
 * sorted by lastActivityAt descending. Used by standalone search.
 */
export async function loadAllConversationHistory(params: {
  libraryID: number;
  limit?: number | null;
}): Promise<ConversationHistoryScopeEntry[]> {
  const normalizedLibraryID =
    Number.isFinite(params.libraryID) && params.libraryID > 0
      ? Math.floor(params.libraryID)
      : 0;
  if (normalizedLibraryID <= 0) return [];

  const limit = params.limit === null ? null : (params.limit ?? 100);

  const summaries = await conversationRepository.listAllCatalogEntries({
    system: "upstream",
    libraryID: normalizedLibraryID,
    limit,
  });

  const entries: ConversationHistoryScopeEntry[] = [];

  for (const summary of summaries.filter((entry) => entry.kind === "paper")) {
    const lastActivityAt = Number(
      summary.lastActivityAt || summary.createdAt || 0,
    );
    const createdAt = Number(summary.createdAt || lastActivityAt || 0);
    const userTurnCount = Number(summary.userTurnCount || 0);
    const sessionVersion = Number(summary.sessionVersion || 0);
    const paperItemID = Number(summary.paperItemID || 0);
    const isDraft = isDraftSummary(summary);
    entries.push({
      mode: "paper",
      conversationID: summary.conversationID,
      conversationKey: summary.conversationKey,
      title: normalizeTitle(summary.title, isDraft),
      createdAt: Number.isFinite(createdAt) ? Math.floor(createdAt) : 0,
      lastActivityAt: Number.isFinite(lastActivityAt)
        ? Math.floor(lastActivityAt)
        : 0,
      userTurnCount: Number.isFinite(userTurnCount)
        ? Math.max(0, Math.floor(userTurnCount))
        : 0,
      isDraft,
      sessionVersion:
        Number.isFinite(sessionVersion) && sessionVersion > 0
          ? Math.floor(sessionVersion)
          : undefined,
      paperItemID:
        Number.isFinite(paperItemID) && paperItemID > 0
          ? Math.floor(paperItemID)
          : undefined,
    });
  }

  for (const summary of summaries.filter((entry) => entry.kind === "global")) {
    const lastActivityAt = Number(
      summary.lastActivityAt || summary.createdAt || 0,
    );
    const createdAt = Number(summary.createdAt || lastActivityAt || 0);
    const userTurnCount = Number(summary.userTurnCount || 0);
    const isDraft = isDraftSummary(summary);
    entries.push({
      mode: "open",
      conversationID: summary.conversationID,
      conversationKey: summary.conversationKey,
      title: normalizeTitle(summary.title, isDraft),
      createdAt: Number.isFinite(createdAt) ? Math.floor(createdAt) : 0,
      lastActivityAt: Number.isFinite(lastActivityAt)
        ? Math.floor(lastActivityAt)
        : 0,
      userTurnCount: Number.isFinite(userTurnCount)
        ? Math.max(0, Math.floor(userTurnCount))
        : 0,
      isDraft,
    });
  }

  entries.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return entries;
}
