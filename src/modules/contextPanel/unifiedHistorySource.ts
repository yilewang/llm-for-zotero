/**
 * One history list for Agent, Codex and Claude Code chats.
 *
 * Each runtime keeps its own catalog, but conversation keys never overlap
 * across runtimes (shared/conversationKeySpace.ts), so rows of several
 * runtimes can share one list and every cache keyed by conversation key.
 *
 * The rules, decided with the user (2026-10-18):
 * - The list shows the built-in runtime plus the runtimes that are on in
 *   Preferences; rows of a runtime that is off are hidden.
 * - Only the panel's own runtime shows its empty "Draft" row.
 * - Note sessions and side chats list only the panel's own runtime.
 *
 * The "Add past conversation" picker (pastConversationSource.ts) has its own
 * list rules (no drafts, no search fallbacks) and does not use this file.
 */
import { appLogger } from "../../core/logging";
import { listChatFamilyItemIDs } from "../../services/notes/scope";
import {
  conversationRepository,
  type ConversationCatalogEntry,
} from "../../core/conversations/repository";
import type {
  ConversationCatalogOrder,
  ConversationSystem,
} from "../../shared/types";
import {
  isRuntimeConversationSystem,
  type RuntimeConversationSystem,
} from "../../core/conversations/conversationSystems";

/**
 * How many chats a history list reads at first, and how many more each
 * "Show older chats" adds. A list reads (and a reload re-reads) only the
 * chats it shows, so a change to one chat costs the same however many chats
 * the library has.
 */
export const HISTORY_PAGE_SIZE = 50;

/** The chats a history list shows, and how many older ones it leaves out. */
export type HistoryPage<T> = {
  entries: T[];
  /**
   * Chats past the shown ones: zero only when none is left. The number is
   * the catalog's count, which can hold a chat the list never shows (one
   * being deleted, or one a runtime's scope check drops), so it can be a
   * little high; whether it is zero is exact.
   */
  remaining: number;
};

/**
 * Rows a page read asks each source for: one past the page, so a page
 * knows whether a listable chat is left without trusting a count.
 */
export function historyPageReadLimit(limit: number | null): number | null {
  return limit === null ? null : limit + 1;
}

/**
 * The first `limit` entries of a list sorted newest first and read with
 * historyPageReadLimit, given the catalog's count of the full list; a null
 * limit keeps every entry.
 */
export function takeHistoryPage<T>(
  sorted: readonly T[],
  limit: number | null,
  total: number,
): HistoryPage<T> {
  if (limit === null) return { entries: sorted.slice(), remaining: 0 };
  const entries = sorted.slice(0, limit);
  return {
    entries,
    remaining: sorted.length > limit ? Math.max(1, total - entries.length) : 0,
  };
}

/** Display order of the runtimes; it never decides a row's position. */
export const UNIFIED_HISTORY_SYSTEM_ORDER: readonly ConversationSystem[] = [
  "upstream",
  "codex",
  "claude_code",
  "antigravity",
];

/**
 * The runtimes whose chats a history list shows.
 * `singleSystem` (a note session or a side chat) keeps only the panel's own.
 * The panel's own runtime is always included, so the chat it shows stays
 * listed even if its runtime was just turned off in Preferences.
 */
export function resolveUnifiedHistorySystems(params: {
  activeSystem: ConversationSystem;
  runtimeEnabled: Record<RuntimeConversationSystem, boolean>;
  singleSystem: boolean;
}): ConversationSystem[] {
  if (params.singleSystem) return [params.activeSystem];
  const runtimeEnabled = params.runtimeEnabled;
  return UNIFIED_HISTORY_SYSTEM_ORDER.filter(
    (system) =>
      system === "upstream" ||
      system === params.activeSystem ||
      (isRuntimeConversationSystem(system) && runtimeEnabled[system]),
  );
}

/**
 * True when a row from another runtime may be listed: it has a user turn.
 * Rows of the panel's own runtime are always kept (its draft rules apply).
 */
export function isUnifiedHistoryRowListed(
  row: { system: ConversationSystem; userTurnCount?: number | null },
  activeSystem: ConversationSystem,
): boolean {
  if (row.system === activeSystem) return true;
  return Number(row.userTurnCount || 0) > 0;
}

/**
 * Merges the catalog rows of several runtimes into one list.
 * Drops web chat session rows, empty rows of other runtimes, rows queued for
 * deletion, and repeats; then sorts newest first by `order` (latest activity
 * unless "created"; the larger key breaks a tie).
 */
export function mergeUnifiedHistoryCatalogEntries(
  perSystem: ReadonlyArray<{
    system: ConversationSystem;
    rows: readonly ConversationCatalogEntry[];
  }>,
  options: {
    activeSystem: ConversationSystem;
    isPendingDeletion?: (conversationKey: number) => boolean;
    order?: ConversationCatalogOrder;
  },
): ConversationCatalogEntry[] {
  const seen = new Set<number>();
  const merged: ConversationCatalogEntry[] = [];
  for (const { system, rows } of perSystem) {
    for (const row of rows) {
      const conversationKey = Number(row.conversationKey);
      if (!Number.isFinite(conversationKey) || conversationKey <= 0) continue;
      const key = Math.floor(conversationKey);
      if (row.webchatSession === true) continue;
      // A row is listed under the runtime whose catalog returned it.
      const entry = row.system === system ? row : { ...row, system };
      if (!isUnifiedHistoryRowListed(entry, options.activeSystem)) continue;
      if (options.isPendingDeletion?.(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  const activity = (row: ConversationCatalogEntry) =>
    Number(row.lastActivityAt || row.createdAt || 0) || 0;
  const created = (row: ConversationCatalogEntry) =>
    Number(row.createdAt || row.lastActivityAt || 0) || 0;
  const time = options.order === "created" ? created : activity;
  merged.sort((a, b) => {
    const delta = time(b) - time(a);
    if (delta !== 0) return delta;
    return b.conversationKey - a.conversationKey;
  });
  return merged;
}

/**
 * Catalog rows of one history scope (library chats, or one paper's chats)
 * from every runtime in `systems`, merged newest first by `order`: the first
 * `limit` of them (null reads every chat), and how many are left. Each
 * runtime reads only its own first `limit` rows, which hold every row the
 * merged page can show. Only the panel's own runtime reads its empty
 * drafts. A runtime whose catalog cannot be read adds no rows. Rows keep
 * their `system`.
 */
export async function listUnifiedHistoryEntries(params: {
  libraryID: number;
  scope: "global" | "paper";
  paperItemID?: number;
  systems: readonly ConversationSystem[];
  activeSystem: ConversationSystem;
  limit: number | null;
  order?: ConversationCatalogOrder;
  isPendingDeletion?: (conversationKey: number) => boolean;
}): Promise<HistoryPage<ConversationCatalogEntry>> {
  const none = { entries: [], remaining: 0 };
  if (!(params.libraryID > 0)) return none;
  if (params.scope === "paper" && !(Number(params.paperItemID) > 0)) {
    return none;
  }
  // A paper's history also lists the chats of its notes (and a child note's
  // history its paper's), so a note chat stays reachable from its paper.
  const paperItemIDs =
    params.scope === "paper" ? listChatFamilyItemIDs(params.paperItemID) : [];
  const perSystem = await Promise.all(
    params.systems.map(async (system) => {
      try {
        const includeEmpty = system === params.activeSystem;
        const readScope = async (paperItemID?: number) => {
          const scope = {
            system,
            kind: params.scope,
            libraryID: params.libraryID,
            ...(paperItemID ? { paperItemID } : {}),
            includeEmpty,
          };
          const [rows, total] = await Promise.all([
            conversationRepository.listCatalogEntries({
              ...scope,
              limit: historyPageReadLimit(params.limit),
              order: params.order,
            }),
            params.limit === null
              ? Promise.resolve(0)
              : conversationRepository.countCatalogEntries(scope),
          ]);
          return {
            rows: paperItemID
              ? rows.filter((row) => Number(row.paperItemID) === paperItemID)
              : rows,
            total,
          };
        };
        const reads =
          params.scope === "paper"
            ? await Promise.all(paperItemIDs.map(readScope))
            : [await readScope()];
        return {
          system,
          rows: reads.flatMap((read) => read.rows),
          total: reads.reduce((sum, read) => sum + read.total, 0),
        };
      } catch (err) {
        appLogger.warn("LLM: Failed to load history rows of a runtime", {
          system,
          scope: params.scope,
          error: err,
        });
        return { system, rows: [] as ConversationCatalogEntry[], total: 0 };
      }
    }),
  );
  const merged = mergeUnifiedHistoryCatalogEntries(perSystem, {
    activeSystem: params.activeSystem,
    order: params.order,
  });
  const page = takeHistoryPage(
    merged,
    params.limit,
    perSystem.reduce((sum, read) => sum + read.total, 0),
  );
  const isPendingDeletion = params.isPendingDeletion;
  if (!isPendingDeletion) return page;
  // A chat being deleted is left out of the page but not of the count of
  // older chats, which the page's own cut decides.
  return {
    entries: page.entries.filter(
      (row) => !isPendingDeletion(Number(row.conversationKey)),
    ),
    remaining: page.remaining,
  };
}

/**
 * A page's rows, plus the chat the list is on when the page's cut left it
 * out (an old chat opened from search or a link): a list always shows its
 * open chat. That row sorts to the page's end, as it is older than every
 * shown row.
 */
export async function withActiveHistoryRow(
  page: HistoryPage<ConversationCatalogEntry>,
  active: {
    system: ConversationSystem;
    kind: "global" | "paper";
    conversationKey: number | null | undefined;
  },
): Promise<ConversationCatalogEntry[]> {
  const conversationKey = Math.floor(Number(active.conversationKey));
  if (
    !(conversationKey > 0) ||
    page.remaining <= 0 ||
    page.entries.some((row) => row.conversationKey === conversationKey)
  ) {
    return page.entries;
  }
  try {
    const row = await conversationRepository.getCatalogEntry({
      system: active.system,
      kind: active.kind,
      conversationKey,
    });
    if (!row || row.webchatSession === true) return page.entries;
    return [
      ...page.entries,
      row.system === active.system ? row : { ...row, system: active.system },
    ];
  } catch (err) {
    appLogger.warn("LLM: Failed to load the open chat's history row", err);
    return page.entries;
  }
}
