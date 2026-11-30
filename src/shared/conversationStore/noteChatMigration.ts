/**
 * One-time migration of note-owned chats.
 *
 * A Zotero note used to be able to own a chat: the conversation was stored as
 * an ordinary paper-kind catalog row whose `paper_item_id` was the note's item
 * id.  Notes no longer own chats.  A child note shows its parent paper's
 * chats and a standalone note shows its library's chats, so each store moves
 * its note-owned rows to where the panel now looks:
 *
 * - a child note's chat is re-homed onto the parent paper.  The conversation
 *   key and instance stay; every witness that records the paper id (catalog,
 *   messages' conversation id, key ledger, identity registry, fork links,
 *   search index, runtime scope) is rewritten to the parent.
 * - a standalone note's chat becomes a library chat.  Paper and library
 *   conversations live in different key bands, so it gets a new key and a new
 *   instance from that store's library band; every row the old key owned
 *   moves to the new key, and the old key is retired permanently.
 *
 * This module is the single owner of the migration: resolving a row's note,
 * the per-store migration ids, the upstream (two-catalog) and runtime
 * (one-catalog) rewrites, and the identity satellites outside a store's own
 * tables.  Each store only calls its entry point from its startup pass,
 * guarded by the migration ledger (see chatStore.ts and
 * runtimeConversationStore.ts).  Rows whose item is missing or is not a note,
 * whose key is retired, whose ledger identity disagrees, or that have a
 * queued deletion are left alone.
 */
import type { ConversationSystem } from "../types";
import type { StartupSchemaStoreID } from "../startupSchemaFingerprint";
import {
  buildConversationID,
  CONVERSATION_REGISTRY_TABLE,
  getCurrentProfileSignature,
  registerConversationScope,
} from "../conversationRegistry";
import {
  allocateConversationKeyInTransaction,
  ensureConversationKeyLedgerEntryInTransaction,
  getConversationKeyLedgerEntry,
  rememberConversationKeyRetired,
  rescopeConversationKeyLedgerEntryInTransaction,
  retireConversationKeyInTransaction,
  updateConversationKeyLedgerConversationIDInTransaction,
  type ConversationKeyLedgerEntry,
} from "../conversationKeyLedger";
import {
  UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
} from "../conversationKeySpace";
import {
  buildScopedConversationKey,
  rekeyScopedConversationKey,
} from "../conversationScopedKey";
import { CONVERSATION_STORE_TABLES_BY_SYSTEM } from "./storeTables";
import {
  normalizeConversationKey,
  normalizePaperItemID,
} from "./keyNormalization";
import { findLowestMissingUpstreamPaperSessionVersion } from "./paperSessionVersion";
import {
  CONVERSATION_SCHEMA_MIGRATION_DEFERRED,
  rekeyConversationOwnedRowsInTransaction,
} from "../conversationSchemaMigrations";
import {
  deleteConversationSearchIndexRowInTransaction,
  refreshConversationSearchIndexForConversation,
} from "../conversationSearchIndex";
import { positiveIntOrNull } from "../../core/values";
import { getZoteroDb } from "../../core/zoteroDb";

declare const Zotero: any;

const UPSTREAM_TABLES = CONVERSATION_STORE_TABLES_BY_SYSTEM.upstream;
const FORK_LINKS_TABLE = "llm_for_zotero_conversation_fork_links";
const PENDING_DELETIONS_TABLE = "llm_for_zotero_pending_deletions";

export const NOTE_CHAT_RETIREMENT_REASON = "note-chat-migrated-to-library-chat";

/** The ledger id of one store's note-chat migration. */
export function noteChatMigrationID(storeID: StartupSchemaStoreID): string {
  return `note-chat-rehome-v1:${storeID}`;
}

export const NOTE_CHAT_MIGRATION_DESCRIPTION =
  "Move chats owned by a Zotero note to the parent paper (child note) or the library chat (standalone note).";

type NoteChatOwner =
  | {
      kind: "child";
      noteItemID: number;
      libraryID: number;
      parentItemID: number;
      parentTitle?: string;
    }
  | { kind: "standalone"; noteItemID: number; libraryID: number };

function isMissingTableError(error: unknown): boolean {
  return /no such table|no table/i.test(String(error));
}

function isMissingSchemaError(error: unknown): boolean {
  return /no such table|no table|no such column|unknown column/i.test(
    String(error),
  );
}

function logNoteChatMigration(message: string): void {
  try {
    Zotero?.debug?.(`LLM: note-chat migration: ${message}`);
  } catch {
    // Diagnostics must never break a migration.
  }
}

/**
 * The note a paper-kind row really belongs to, or null when the row's paper
 * item is missing or is not a note (the row is then left alone).
 */
async function resolveNoteChatOwner(
  paperItemID: number,
): Promise<NoteChatOwner | null> {
  const itemID = positiveIntOrNull(paperItemID);
  if (!itemID) return null;
  let item: any = null;
  try {
    item = await Zotero.Items.getAsync(itemID);
  } catch (error) {
    logNoteChatMigration(
      `could not load item ${itemID}; leaving its chats alone: ${String(error)}`,
    );
    return null;
  }
  if (!item || typeof item.isNote !== "function" || !item.isNote()) {
    return null;
  }
  const libraryID = positiveIntOrNull(item.libraryID);
  if (!libraryID) return null;
  const parentItemID = positiveIntOrNull(item.parentItemID);
  if (parentItemID) {
    let parent: any = null;
    try {
      parent = await Zotero.Items.getAsync(parentItemID);
    } catch {
      parent = null;
    }
    if (parent?.isRegularItem?.()) {
      let parentTitle: string | undefined;
      try {
        parentTitle =
          String(parent.getDisplayTitle?.() || "").trim() || undefined;
      } catch {
        parentTitle = undefined;
      }
      return {
        kind: "child",
        noteItemID: itemID,
        libraryID,
        parentItemID,
        parentTitle,
      };
    }
  }
  return { kind: "standalone", noteItemID: itemID, libraryID };
}

/**
 * Rebuild a conversation id for a new scope while keeping the profile
 * signature it was issued under.  An id that does not follow the canonical
 * grammar is rebuilt for the current profile.
 */
function rescopeConversationID(
  conversationID: string,
  target: {
    system: ConversationSystem;
    kind: "global" | "paper";
    conversationKey: number;
    libraryID: number;
    paperItemID?: number | null;
  },
): string {
  const parts = String(conversationID || "").split(":");
  const profileSignature =
    parts.length === 7 && parts[0] === "lfz" && parts[1] ? parts[1] : null;
  return buildConversationID({
    conversationKey: target.conversationKey,
    system: target.system,
    kind: target.kind,
    libraryID: target.libraryID,
    paperItemID: target.paperItemID,
    profileSignature,
  });
}

/**
 * True when a deletion of this conversation (or of one of its turns) is
 * queued.  Such a conversation is in the middle of an operation whose
 * manifest records its current identity, so the migration leaves it alone.
 */
async function hasPendingDeletion(conversationKey: number): Promise<boolean> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return false;
  try {
    const rows = (await db.queryAsync(
      `SELECT 1 AS present FROM ${PENDING_DELETIONS_TABLE}
       WHERE conversation_key = ? LIMIT 1`,
      [conversationKey],
    )) as Array<unknown> | undefined;
    return Boolean(rows?.length);
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

type NoteChatIdentity = {
  conversationKey: number;
  conversationID: string;
  instanceID: string;
};

/**
 * Decide whether a note-owned row may be migrated, given its ledger witness.
 * A retired key is a deleted conversation; a ledger owned by another instance
 * is an identity conflict for the quarantine path.  Both are left alone.
 */
async function readMigratableLedgerEntry(
  identity: NoteChatIdentity,
): Promise<{ ok: boolean; ledger: ConversationKeyLedgerEntry | null }> {
  const ledger = await getConversationKeyLedgerEntry(identity.conversationKey);
  if (ledger?.retiredAt) return { ok: false, ledger };
  if (ledger && ledger.instanceID !== identity.instanceID) {
    logNoteChatMigration(
      `conversation ${identity.conversationKey} has a ledger identity mismatch; leaving it alone`,
    );
    return { ok: false, ledger };
  }
  return { ok: true, ledger };
}

/**
 * Rewrite the identity witnesses that live outside a store's catalog and
 * messages tables: fork links, the identity registry, the search index, and
 * (when the key changes) every row the old key owns.  Runs inside the
 * caller's migration transaction; tables that do not exist yet are skipped.
 *
 * The caller has already updated its catalog row and the key ledger.
 */
async function rebindConversationSatellitesInTransaction(params: {
  system: ConversationSystem;
  from: NoteChatIdentity;
  to: NoteChatIdentity & {
    kind: "global" | "paper";
    libraryID: number;
    paperItemID: number | null;
    profileSignature?: string;
    createdAt?: number;
    updatedAt?: number;
    title?: string | null;
  };
}): Promise<void> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  const { system, from, to } = params;

  // Fork links name both ends by key, id and instance; a paper-kind end also
  // records its paper.  Rewrite by the old key, before the key moves below.
  try {
    await db.queryAsync(
      `UPDATE ${FORK_LINKS_TABLE}
       SET target_conversation_id = ?,
           target_instance_id = ?,
           target_kind = ?
       WHERE target_conversation_key = ?`,
      [to.conversationID, to.instanceID, to.kind, from.conversationKey],
    );
    await db.queryAsync(
      `UPDATE ${FORK_LINKS_TABLE}
       SET source_conversation_id = ?,
           source_instance_id = ?,
           source_kind = ?,
           source_library_id = ?,
           source_paper_item_id = ?
       WHERE source_conversation_key = ?`,
      [
        to.conversationID,
        to.instanceID,
        to.kind,
        to.libraryID,
        to.paperItemID,
        from.conversationKey,
      ],
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  // The registry row is keyed by conversation id; move it to the new identity
  // in place so its creation time and title survive.  A note's chat was its
  // note's restore target; it is not the parent's or the library's.
  let registryMoved = false;
  try {
    await db.queryAsync(
      `UPDATE ${CONVERSATION_REGISTRY_TABLE}
       SET conversation_id = ?,
           instance_id = ?,
           kind = ?,
           library_id = ?,
           paper_item_id = ?,
           profile_signature = COALESCE(?, profile_signature),
           is_paper_restore_target = 0
       WHERE conversation_id = ?
         AND system = ?`,
      [
        to.conversationID,
        to.instanceID,
        to.kind,
        to.libraryID,
        to.paperItemID,
        to.profileSignature || null,
        from.conversationID,
        system,
      ],
    );
    const moved = (await db.queryAsync(
      `SELECT 1 AS present FROM ${CONVERSATION_REGISTRY_TABLE}
       WHERE conversation_id = ? LIMIT 1`,
      [to.conversationID],
    )) as Array<unknown> | undefined;
    registryMoved = Boolean(moved?.length);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    registryMoved = true;
  }

  try {
    await deleteConversationSearchIndexRowInTransaction({
      conversationID: from.conversationID,
    });
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }

  if (from.conversationKey !== to.conversationKey) {
    await rekeyConversationOwnedRowsInTransaction(
      from.conversationKey,
      to.conversationKey,
    );
  }

  if (!registryMoved) {
    await registerConversationScope(
      {
        instanceID: to.instanceID,
        conversationID: to.conversationID,
        conversationKey: to.conversationKey,
        system,
        kind: to.kind,
        libraryID: to.libraryID,
        paperItemID: to.paperItemID,
        profileSignature: to.profileSignature,
        createdAt: to.createdAt,
        updatedAt: to.updatedAt,
        title: to.title,
      },
      { inTransaction: true },
    );
  }

  await refreshConversationSearchIndexForConversation({
    system,
    conversationKey: to.conversationKey,
  });
}

/**
 * Retire the paper key a standalone note's chat moved away from, so no
 * allocator, stale callback or restore path can ever reuse it.
 */
async function retireMigratedNoteChatKeyInTransaction(params: {
  system: ConversationSystem;
  from: NoteChatIdentity;
  ledger: ConversationKeyLedgerEntry | null;
  libraryID: number;
  noteItemID: number;
}): Promise<void> {
  const { from } = params;
  if (params.ledger) {
    await retireConversationKeyInTransaction({
      conversationKey: from.conversationKey,
      instanceID: from.instanceID,
      reason: NOTE_CHAT_RETIREMENT_REASON,
    });
  } else {
    const now = Date.now();
    await ensureConversationKeyLedgerEntryInTransaction({
      conversationKey: from.conversationKey,
      instanceID: from.instanceID,
      conversationID: from.conversationID,
      system: params.system,
      kind: "paper",
      profileSignature: "",
      libraryID: params.libraryID,
      paperItemID: params.noteItemID,
      issuedAt: now,
      retiredAt: now,
      retirementReason: NOTE_CHAT_RETIREMENT_REASON,
    });
  }
  rememberConversationKeyRetired(from.conversationKey);
}

type CatalogRow = Record<string, unknown>;

type NoteChatCandidate = {
  row: CatalogRow;
  from: NoteChatIdentity;
  paperItemID: number;
  owner: NoteChatOwner;
  ledger: ConversationKeyLedgerEntry | null;
};

/**
 * The note-owned rows of a catalog that may be migrated: the row's paper item
 * is a note, its key is live and owned by its own instance, and no deletion
 * of it, or of one of its turns, is queued. A chat with a queued deletion
 * waits for the startup sweep and is counted in `deferred`, so the migration
 * runs again on a later start.
 */
async function* noteChatCandidates(
  system: ConversationSystem,
  catalogRows: CatalogRow[],
  deferred: { count: number },
): AsyncGenerator<NoteChatCandidate> {
  for (const row of catalogRows) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    const paperItemID = normalizePaperItemID(Number(row.paperItemID));
    const conversationID =
      typeof row.conversationID === "string" ? row.conversationID.trim() : "";
    const instanceID =
      typeof row.instanceID === "string" ? row.instanceID.trim() : "";
    if (!conversationKey || !paperItemID || !conversationID || !instanceID) {
      continue;
    }
    const owner = await resolveNoteChatOwner(paperItemID);
    if (!owner) continue;
    const from = { conversationKey, conversationID, instanceID };
    const { ok, ledger } = await readMigratableLedgerEntry(from);
    if (!ok) continue;
    if (await hasPendingDeletion(conversationKey)) {
      logNoteChatMigration(
        `${system} conversation ${conversationKey} has a pending deletion; retrying on a later start`,
      );
      deferred.count += 1;
      continue;
    }
    yield { row, from, paperItemID, owner, ledger };
  }
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function timestampOr(value: unknown, fallback: number): number {
  const numeric = Math.floor(Number(value));
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

/**
 * Upstream store: the note-chat migration over its paper and global catalogs.
 * Runs inside the startup pass's transaction, after the key ledger and its
 * counters are ready, so a standalone note's chat can be issued a library key.
 */
export async function migrateUpstreamNoteChatsInTransaction(): Promise<
  void | typeof CONVERSATION_SCHEMA_MIGRATION_DEFERRED
> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  const paperTable = UPSTREAM_TABLES.catalogTables.paper;
  const globalTable = UPSTREAM_TABLES.catalogTables.global;
  const messageTable = UPSTREAM_TABLES.messageTable;
  const catalogRows = ((await db.queryAsync(
    `SELECT conversation_key AS conversationKey,
            conversation_id AS conversationID,
            conversation_instance_id AS instanceID,
            paper_item_id AS paperItemID,
            created_at AS createdAt,
            last_activity_at AS lastActivityAt,
            user_turn_count AS userTurnCount,
            first_user_title AS firstUserTitle,
            title,
            webchat_session AS webchatSession
     FROM ${paperTable}
     ORDER BY conversation_key ASC`,
  )) || []) as CatalogRow[];
  const deferred = { count: 0 };
  for await (const candidate of noteChatCandidates(
    "upstream",
    catalogRows,
    deferred,
  )) {
    const { row, from, paperItemID, owner, ledger } = candidate;
    const { conversationKey, conversationID, instanceID } = from;
    const createdAt = timestampOr(row.createdAt, Date.now());
    const updatedAt = timestampOr(row.lastActivityAt, createdAt);
    const title = textOrNull(row.title);
    const webchatSession = Number(row.webchatSession) === 1;

    if (owner.kind === "child") {
      // Same key and instance; only the paper changes.  The parent's
      // (paper_item_id, session_version) pairs are unique, so the chat takes
      // the parent's lowest free version, as a new chat of it would.
      const sessionVersion = await findLowestMissingUpstreamPaperSessionVersion(
        owner.parentItemID,
        webchatSession ? 2 : 1,
      );
      const nextConversationID = rescopeConversationID(conversationID, {
        system: "upstream",
        kind: "paper",
        conversationKey,
        libraryID: owner.libraryID,
        paperItemID: owner.parentItemID,
      });
      await db.queryAsync(
        `UPDATE ${paperTable}
         SET paper_item_id = ?,
             library_id = ?,
             session_version = ?,
             conversation_id = ?
         WHERE conversation_key = ?`,
        [
          owner.parentItemID,
          owner.libraryID,
          sessionVersion,
          nextConversationID,
          conversationKey,
        ],
      );
      await rebindStoreMessagesInTransaction(messageTable, from, {
        conversationKey,
        conversationID: nextConversationID,
        instanceID,
      });
      await rehomeChildNoteChatWitnessesInTransaction({
        system: "upstream",
        from,
        ledger,
        owner,
        conversationID: nextConversationID,
        createdAt,
        updatedAt,
        title,
      });
      logNoteChatMigration(
        `upstream conversation ${conversationKey} moved from note ${paperItemID} to paper ${owner.parentItemID}`,
      );
      continue;
    }

    // A standalone note's chat becomes a library chat.  Library keys live in
    // their own band, so it is issued a fresh key (and instance) the way a
    // new library chat is, and every row the paper key owned moves to it.
    const allocated = await allocateConversationKeyInTransaction({
      range: {
        system: "upstream",
        kind: "global",
        start: UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
        endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
      },
      libraryID: owner.libraryID,
      issuedAt: Date.now(),
    });
    const to = {
      conversationKey: allocated.conversationKey,
      instanceID: allocated.instanceID,
      conversationID: buildConversationID({
        conversationKey: allocated.conversationKey,
        system: "upstream",
        kind: "global",
        libraryID: owner.libraryID,
      }),
    };
    await updateConversationKeyLedgerConversationIDInTransaction(to);
    await db.queryAsync(
      `INSERT INTO ${globalTable}
        (conversation_id, conversation_instance_id, conversation_key, library_id, created_at, last_activity_at, user_turn_count, first_user_title, title, webchat_session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        to.conversationID,
        to.instanceID,
        to.conversationKey,
        owner.libraryID,
        createdAt,
        row.lastActivityAt ?? null,
        Math.max(0, Math.floor(Number(row.userTurnCount) || 0)),
        textOrNull(row.firstUserTitle),
        title,
        webchatSession ? 1 : 0,
      ],
    );
    await db.queryAsync(
      `DELETE FROM ${paperTable} WHERE conversation_key = ?`,
      [conversationKey],
    );
    await rebindStoreMessagesInTransaction(messageTable, from, to);
    await convertStandaloneNoteChatWitnessesInTransaction({
      system: "upstream",
      from,
      to,
      ledger,
      owner,
      createdAt,
      updatedAt,
      title,
    });
    logNoteChatMigration(
      `upstream conversation ${conversationKey} of standalone note ${paperItemID} became library conversation ${to.conversationKey}`,
    );
  }
  return deferred.count ? CONVERSATION_SCHEMA_MIGRATION_DEFERRED : undefined;
}

/**
 * The provider scope a migrated runtime row binds to.  A row that never ran
 * a provider turn has no scope and keeps none.  A paper scope id is
 * `<profileSignature>:<libraryID>:<paperItemID>` and an open (library) scope
 * id `<profileSignature>:<libraryID>`; the stored profile signature is kept.
 */
function rescopeRuntimeProviderScope(
  row: { scopeType?: unknown; scopeId?: unknown },
  target: {
    conversationKey: number;
    kind: "global" | "paper";
    libraryID: number;
    paperItemID?: number;
    paperTitle?: string;
    profileSignature: string;
  },
): {
  scopedConversationKey: string;
  scopeType: string;
  scopeId: string;
  scopeLabel: string | null;
} | null {
  const scopeType = typeof row.scopeType === "string" ? row.scopeType : "";
  const scopeId = typeof row.scopeId === "string" ? row.scopeId.trim() : "";
  if (!scopeType || !scopeId) return null;
  const profileSignature =
    /^(.*):\d+:\d+$/.exec(scopeId)?.[1] || target.profileSignature;
  const next =
    target.kind === "paper" && target.paperItemID
      ? {
          scopeType: "paper",
          scopeId: `${profileSignature}:${target.libraryID}:${target.paperItemID}`,
          scopeLabel: target.paperTitle || null,
        }
      : {
          scopeType: "open",
          scopeId: `${profileSignature}:${target.libraryID}`,
          scopeLabel: "Open Chat",
        };
  return {
    ...next,
    scopedConversationKey: buildScopedConversationKey(
      target.conversationKey,
      next,
    ),
  };
}

/**
 * A runtime store (Claude Code, Codex, Antigravity): the note-chat migration
 * over its single catalog.  Runs inside the store's startup pass transaction,
 * after its key ledger and counters are ready.  The row keeps its provider
 * session, model, effort and working directory; its provider scope follows it.
 */
export async function migrateRuntimeNoteChatsInTransaction(params: {
  system: ConversationSystem;
  storeLabel: string;
  tables: { catalog: string; messages: string };
  /** The catalog's activity expression over alias `c`. */
  activityTimestampSqlForAliasC: string;
  /** The store's allocated library-key range (its normal allocator range). */
  globalKeyRange: { start: number; endExclusive: number };
  /** The profile signature the store records on every key it issues. */
  profileSignature: string;
}): Promise<void | typeof CONVERSATION_SCHEMA_MIGRATION_DEFERRED> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  const { system, storeLabel, tables, profileSignature } = params;
  const catalogRows = ((await db.queryAsync(
    `SELECT c.conversation_key AS conversationKey,
            c.conversation_id AS conversationID,
            c.conversation_instance_id AS instanceID,
            c.paper_item_id AS paperItemID,
            c.created_at AS createdAt,
            ${params.activityTimestampSqlForAliasC} AS updatedAt,
            COALESCE(NULLIF(TRIM(c.title), ''), NULLIF(TRIM(c.first_user_title), '')) AS title,
            c.scoped_conversation_key AS scopedConversationKey,
            c.scope_type AS scopeType,
            c.scope_id AS scopeId
     FROM ${tables.catalog} c
     WHERE c.kind = 'paper'
       AND c.paper_item_id IS NOT NULL
     ORDER BY c.conversation_key ASC`,
  )) || []) as CatalogRow[];
  const deferred = { count: 0 };
  for await (const candidate of noteChatCandidates(
    system,
    catalogRows,
    deferred,
  )) {
    const { row, from, paperItemID, owner, ledger } = candidate;
    const { conversationKey, conversationID, instanceID } = from;
    const createdAt = timestampOr(row.createdAt, Date.now());
    const updatedAt = timestampOr(row.updatedAt, createdAt);
    const title = textOrNull(row.title);

    if (owner.kind === "child") {
      // Same key and instance; the paper and the provider scope change.
      const nextConversationID = rescopeConversationID(conversationID, {
        system,
        kind: "paper",
        conversationKey,
        libraryID: owner.libraryID,
        paperItemID: owner.parentItemID,
      });
      const scope = rescopeRuntimeProviderScope(row, {
        conversationKey,
        kind: "paper",
        libraryID: owner.libraryID,
        paperItemID: owner.parentItemID,
        paperTitle: owner.parentTitle,
        profileSignature,
      });
      await db.queryAsync(
        `UPDATE ${tables.catalog}
         SET paper_item_id = ?,
             library_id = ?,
             conversation_id = ?
         WHERE conversation_key = ?`,
        [
          owner.parentItemID,
          owner.libraryID,
          nextConversationID,
          conversationKey,
        ],
      );
      if (scope) {
        await db.queryAsync(
          `UPDATE ${tables.catalog}
           SET scoped_conversation_key = ?,
               scope_type = ?,
               scope_id = ?,
               scope_label = ?
           WHERE conversation_key = ?`,
          [
            scope.scopedConversationKey,
            scope.scopeType,
            scope.scopeId,
            scope.scopeLabel,
            conversationKey,
          ],
        );
      }
      await rebindStoreMessagesInTransaction(tables.messages, from, {
        conversationKey,
        conversationID: nextConversationID,
        instanceID,
      });
      await rehomeChildNoteChatWitnessesInTransaction({
        system,
        from,
        ledger,
        owner,
        conversationID: nextConversationID,
        createdAt,
        updatedAt,
        title,
      });
      logNoteChatMigration(
        `${storeLabel} conversation ${conversationKey} moved from note ${paperItemID} to paper ${owner.parentItemID}`,
      );
      continue;
    }

    // A standalone note's chat becomes a library chat with a key from this
    // store's library range, issued exactly as a new library chat's key is.
    const allocated = await allocateConversationKeyInTransaction({
      range: {
        system,
        kind: "global",
        start: params.globalKeyRange.start,
        endExclusive: params.globalKeyRange.endExclusive,
        profileSignature,
      },
      libraryID: owner.libraryID,
      issuedAt: Date.now(),
    });
    const to = {
      conversationKey: allocated.conversationKey,
      instanceID: allocated.instanceID,
      conversationID: buildConversationID({
        conversationKey: allocated.conversationKey,
        system,
        kind: "global",
        libraryID: owner.libraryID,
      }),
    };
    await updateConversationKeyLedgerConversationIDInTransaction(to);
    const scope = rescopeRuntimeProviderScope(row, {
      conversationKey: to.conversationKey,
      kind: "global",
      libraryID: owner.libraryID,
      profileSignature,
    });
    await db.queryAsync(
      `UPDATE ${tables.catalog}
       SET conversation_key = ?,
           conversation_id = ?,
           conversation_instance_id = ?,
           kind = 'global',
           paper_item_id = NULL,
           library_id = ?,
           scoped_conversation_key = ?,
           scope_type = ?,
           scope_id = ?,
           scope_label = ?
       WHERE conversation_key = ?`,
      [
        to.conversationKey,
        to.conversationID,
        to.instanceID,
        owner.libraryID,
        scope?.scopedConversationKey ??
          rekeyScopedConversationKey(
            textOrNull(row.scopedConversationKey),
            conversationKey,
            to.conversationKey,
          ),
        scope?.scopeType ?? null,
        scope?.scopeId ?? null,
        scope?.scopeLabel ?? null,
        conversationKey,
      ],
    );
    await rebindStoreMessagesInTransaction(tables.messages, from, to);
    await convertStandaloneNoteChatWitnessesInTransaction({
      system,
      from,
      to,
      ledger,
      owner,
      createdAt,
      updatedAt,
      title,
    });
    logNoteChatMigration(
      `${storeLabel} conversation ${conversationKey} of standalone note ${paperItemID} became library conversation ${to.conversationKey}`,
    );
  }
  return deferred.count ? CONVERSATION_SCHEMA_MIGRATION_DEFERRED : undefined;
}

/** Point a store's message rows at the migrated identity. */
async function rebindStoreMessagesInTransaction(
  messageTable: string,
  from: NoteChatIdentity,
  to: NoteChatIdentity,
): Promise<void> {
  await getZoteroDb()?.queryAsync(
    `UPDATE ${messageTable}
     SET conversation_key = ?,
         conversation_id = ?,
         conversation_instance_id = ?
     WHERE conversation_key = ? OR conversation_id = ?`,
    [
      to.conversationKey,
      to.conversationID,
      to.instanceID,
      from.conversationKey,
      from.conversationID,
    ],
  );
}

/** Child note: the key ledger and satellites follow the chat to the parent. */
async function rehomeChildNoteChatWitnessesInTransaction(params: {
  system: ConversationSystem;
  from: NoteChatIdentity;
  ledger: ConversationKeyLedgerEntry | null;
  owner: Extract<NoteChatOwner, { kind: "child" }>;
  conversationID: string;
  createdAt: number;
  updatedAt: number;
  title: string | null;
}): Promise<void> {
  const { from, owner } = params;
  if (params.ledger) {
    await rescopeConversationKeyLedgerEntryInTransaction({
      conversationKey: from.conversationKey,
      instanceID: from.instanceID,
      conversationID: params.conversationID,
      libraryID: owner.libraryID,
      paperItemID: owner.parentItemID,
    });
  }
  await rebindConversationSatellitesInTransaction({
    system: params.system,
    from,
    to: {
      conversationKey: from.conversationKey,
      conversationID: params.conversationID,
      instanceID: from.instanceID,
      kind: "paper",
      libraryID: owner.libraryID,
      paperItemID: owner.parentItemID,
      createdAt: params.createdAt,
      updatedAt: params.updatedAt,
      title: params.title,
    },
  });
}

/**
 * Standalone note: the satellites move to the new library key and the old
 * paper key is retired.
 */
async function convertStandaloneNoteChatWitnessesInTransaction(params: {
  system: ConversationSystem;
  from: NoteChatIdentity;
  to: NoteChatIdentity;
  ledger: ConversationKeyLedgerEntry | null;
  owner: NoteChatOwner;
  createdAt: number;
  updatedAt: number;
  title: string | null;
}): Promise<void> {
  await rebindConversationSatellitesInTransaction({
    system: params.system,
    from: params.from,
    to: {
      ...params.to,
      kind: "global",
      libraryID: params.owner.libraryID,
      paperItemID: null,
      profileSignature: getCurrentProfileSignature(),
      createdAt: params.createdAt,
      updatedAt: params.updatedAt,
      title: params.title,
    },
  });
  await retireMigratedNoteChatKeyInTransaction({
    system: params.system,
    from: params.from,
    ledger: params.ledger,
    libraryID: params.owner.libraryID,
    noteItemID: params.owner.noteItemID,
  });
}
