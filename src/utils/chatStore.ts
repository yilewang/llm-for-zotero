import type {
  CollectionContextRef,
  NoteContextRef,
  SelectedTextContext,
  SelectedTextSource,
  PaperContextRef,
  QuoteCitation,
  TagContextRef,
  AttachedConversationRef,
  GeneratedChatImage,
  ConversationCatalogOrder,
  GlobalConversationSummary,
  PaperConversationSummary,
} from "../shared/types";
import {
  normalizeAnswerFigureRecipes,
  type AnswerFigureRecipe,
} from "../shared/answerFigureRecipes";
import { normalizeGeneratedChatImages } from "../shared/generatedImages";
import {
  GLOBAL_CONVERSATION_KEY_BASE,
  PAPER_CONVERSATION_KEY_BASE,
} from "../modules/contextPanel/constants";
import {
  buildDefaultUpstreamGlobalConversationKey,
  isConversationKeyFor,
  isConversationKeyForKind,
  isEphemeralConversationKey,
  UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
} from "../shared/conversationKeySpace";
import {
  buildLatestStoredMessagesQuery,
  storedMessageRows,
  buildStoredMessageTextsQuery,
  readStoredMessageTexts,
  type StoredMessageText,
  buildUserRowExistsQuery,
  latestUserRowFilter,
  storedMessageDisplayOrderSql,
  type UpdateLatestAssistantMessageOptions,
  type UpdateLatestUserMessageOptions,
} from "../shared/conversationMessageSql";
import {
  copyConversationMessagesThroughAssistantAnchor,
  type ForkConversationMessagesResult,
} from "../shared/conversationMessageForkCopy";
import {
  buildConversationID,
  getRegisteredConversationScope,
  getCurrentProfileSignature,
  generateConversationInstanceID,
  initConversationRegistryStore,
  repairRegisteredConversationScope,
  registerConversationScope,
  type PaperContextJsonColumns,
} from "../shared/conversationRegistry";
import { repairRecoverableCatalogMessageConversationIDs } from "../shared/conversationMessageIdentityRepair";
import {
  deleteConversationSearchIndexRowInTransaction,
  initConversationSearchIndexStore,
} from "../shared/conversationSearchIndex";
import {
  CONVERSATION_ID_TRANSITION_MIGRATION_ID,
  CONVERSATION_INSTANCE_ID_MIGRATION_IDS,
  CONVERSATION_KEY_LEDGER_MIGRATION_ID,
  hasConversationSchemaMigration,
  rekeyConversationOwnedRowsInTransaction,
  runConversationSchemaMigrationOnce,
} from "../shared/conversationSchemaMigrations";
import {
  runConversationStoreStartupSchema,
  type StartupSchemaPass,
} from "../shared/startupSchemaFingerprint";
import {
  allocateConversationKeyInTransaction,
  withRetiredKeyErrorMapping,
  nextUnissuedConversationKeyInRange,
  ConversationRetiredError,
  ensureConversationKeyLedgerEntryInTransaction,
  getConversationKeyLedgerEntry,
  initializeConversationKeyCounterInTransaction,
  initConversationKeyLedgerStore,
  refreshConversationKeyLedgerStore,
  isConversationKeyLedgerStoreInitialized,
  installConversationKeyLedgerCatalogTriggers,
  installConversationKeyLedgerMessageTriggers,
  seedConversationKeyLedgerFromCatalogs,
  seedConversationKeyLedgerFromTombstones,
  reserveOrphanConversationMessageKeys,
  retireOrphanedConversationLedgerEntries,
  updateConversationKeyLedgerConversationIDInTransaction,
} from "../shared/conversationKeyLedger";
import {
  migrateUpstreamNoteChatsInTransaction,
  NOTE_CHAT_MIGRATION_DESCRIPTION,
  noteChatMigrationID,
} from "../shared/conversationStore/noteChatMigration";
import { findLowestMissingUpstreamPaperSessionVersion } from "../shared/conversationStore/paperSessionVersion";
import {
  parseForcedSkillIdsJson,
  serializeForcedSkillIds,
} from "../shared/skillIds";
import {
  normalizeSelectedTextNoteContexts,
  normalizeSelectedTextPaperContexts,
  normalizeSelectedTextSource,
  synthesizeSelectedTextContexts,
  normalizePaperContextRefs,
  normalizeCollectionContextRefs,
  normalizeTagContextRefs,
  normalizeAttachedConversationRefs,
} from "../services/context/normalizers";
import { normalizeQuoteCitations } from "../services/quotes/quoteCitations";
import {
  mergeQuoteLocationWritesIntoStoredJson,
  restoreQuoteSourceFileStates,
  type QuoteLocationWrite,
} from "../shared/quoteLocationStorage";
import { pendingDeletionStore } from "../core/conversations/pendingDeletionStore";
import { initRecentlyDeletedConversationTombstones } from "../core/conversations/recentlyDeletedConversations";
import {
  normalizeCatalogTimestamp,
  normalizeConversationKey,
  normalizeLibraryID,
  normalizeLimit,
  normalizeOptionalLimit,
  normalizePaperItemID,
} from "../shared/conversationStore/keyNormalization";
import { logConversationStoreWarning } from "../shared/conversationStore/diagnostics";
import {
  messageJoinCondition,
  resolveRepairingMessageConversationSelector as resolveSharedRepairingMessageConversationSelector,
  type MessageConversationSelector,
} from "../shared/conversationStore/messageConversationSelector";
import { getMessagePaperContextRows } from "../shared/conversationStore/messagePaperContextRows";
import {
  EDIT_STAMP_SET_SQL,
  ensureMessageSyncColumns,
  MESSAGE_SYNC_SELECT_SQL,
  deleteMessagesBySyncIdInTransaction,
  messageSyncFieldsForAppend,
  readMessageSyncFields,
  type MessageSyncFields,
} from "../shared/conversationStore/messageSyncFields";
import {
  AUTO_TITLE_AT_SQL,
  loadTitleAt,
  TITLE_AT_COLUMN,
  TITLE_AT_DEFINITION,
  titleAtAssignment,
} from "../shared/conversationStore/titleTime";
import { ensureCatalogRevisionTrigger } from "../shared/conversationStore/chatRevisions";
import {
  ensureMessageRemovalsTable,
  recordUserDeletionOfRowsInTransaction,
} from "../shared/conversationStore/messageRemovals";
import {
  carryTrimmedMessagesInTransaction,
  deleteMessageRowsByIdInTransaction,
  recordSyncedRemovalsInTransaction,
  type SyncedMessagesBatch,
} from "../shared/conversationStore/syncedMessageWrites";
import {
  deleteStoreConversationSearchIndex,
  refreshStoreConversationSearchIndex,
} from "../shared/conversationStore/searchIndex";
import { clearPersistedAgentConversationRowsInTransaction } from "../modules/contextPanel/agentConversationCleanup";
import {
  deleteConversationLocalRows,
  deleteConversationTurnMessages,
  preflightDeleteConversationLocalRows,
  type ConversationLocalRowDeletionIdentity,
  type ConversationLocalRowStore,
  type TurnDeletionBeforeCommit,
  type TurnDeletionReason,
} from "../shared/conversationStore/localRowDeletion";
import { notifyConversationCatalogChanged } from "../core/conversations/conversationCatalogEvents";
import { deleteUsageEventsForConversation } from "./usageStore";
import { yieldWhenBusy } from "./mainThreadTurns";
import {
  areConversationWritesFrozen,
  isConversationWriteGenerationCurrent,
  withConversationWriteLock,
} from "../shared/conversationWriteFence";

export type StoredChatAttachment = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  category: "image" | "pdf" | "markdown" | "code" | "text" | "file";
  imageDataUrl?: string;
  textContent?: string;
  storedPath?: string;
  contentHash?: string;
};

export type StoredChatMessage = {
  /** Immutable database row identity used by turn-deletion intents. */
  id?: number;
  /** Internal lifecycle witness; never written to a database column. */
  conversationGeneration?: number;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
  runMode?: "chat" | "agent";
  agentRunId?: string;
  /** Durable document artifact identity for rendering after restart. */
  documentId?: string;
  /** @deprecated Legacy session-only Plan document hint. */
  planDocumentId?: string;
  selectedText?: string;
  selectedTextContexts?: SelectedTextContext[];
  selectedTexts?: string[];
  selectedTextSources?: SelectedTextSource[];
  selectedTextPaperContexts?: (PaperContextRef | undefined)[];
  selectedTextNoteContexts?: (NoteContextRef | undefined)[];
  forcedSkillIds?: string[];
  paperContexts?: PaperContextRef[];
  pdfPaperContexts?: PaperContextRef[];
  fullTextPaperContexts?: PaperContextRef[];
  citationPaperContexts?: PaperContextRef[];
  quoteCitations?: QuoteCitation[];
  selectedCollectionContexts?: CollectionContextRef[];
  selectedTagContexts?: TagContextRef[];
  attachedConversations?: AttachedConversationRef[];
  screenshotImages?: string[];
  attachments?: StoredChatAttachment[];
  modelAttachments?: StoredChatAttachment[];
  generatedImages?: GeneratedChatImage[];
  /**
   * The figures the answer places with `[[figure:ID]]`, recorded when it was
   * written, so any computer can show them (answerFigureResolver.ts).
   */
  figureRecipes?: AnswerFigureRecipe[];
  modelName?: string;
  modelEntryId?: string;
  modelProviderLabel?: string;
  /** Streamed reply was cut off before completion; partial text kept. */
  interrupted?: boolean;
  completionStatus?: "complete" | "incomplete" | "blocked";
  completionReason?:
    | "output_limit"
    | "context_limit"
    | "provider_pause"
    | "safety"
    | "refusal"
    | "malformed_tool_call"
    | "other";
  webchatRunState?: "done" | "incomplete" | "error";
  webchatCompletionReason?:
    | "settled"
    | "forced_cancel"
    | "timeout"
    | "error"
    | null;
  webchatChatUrl?: string;
  webchatChatId?: string;
  reasoningSummary?: string;
  reasoningDetails?: string;
  compactMarker?: boolean;
  contextTokens?: number;
  contextWindow?: number;
  runtimeMarkerText?: string;
  modelSwitchMarkerText?: string;
  /**
   * Read only (messageSyncFields.ts): the message's permanent ID, the
   * message before it, its fixed order and its edit stamp. The stores set
   * them; a write never takes them from the message.
   */
  syncId?: string;
  parentSyncId?: string;
  orderAt?: number;
  editStamp?: number;
};

const CHAT_MESSAGES_TABLE = "llm_for_zotero_chat_messages";
const CHAT_MESSAGES_INDEX = "llm_for_zotero_chat_messages_conversation_idx";
const CHAT_MESSAGES_ID_INDEX =
  "llm_for_zotero_chat_messages_conversation_id_idx";
const GLOBAL_CONVERSATIONS_TABLE = "llm_for_zotero_global_conversations";
const GLOBAL_CONVERSATIONS_LIBRARY_INDEX =
  "llm_for_zotero_global_conversations_library_idx";
const GLOBAL_CONVERSATIONS_ACTIVITY_INDEX =
  "llm_for_zotero_global_conversations_activity_idx";
const GLOBAL_CONVERSATIONS_ID_INDEX =
  "llm_for_zotero_global_conversations_id_idx";
const PAPER_CONVERSATIONS_TABLE = "llm_for_zotero_paper_conversations";
const PAPER_CONVERSATIONS_PAPER_INDEX =
  "llm_for_zotero_paper_conversations_paper_idx";
const PAPER_CONVERSATIONS_PAPER_ACTIVITY_INDEX =
  "llm_for_zotero_paper_conversations_paper_activity_idx";
const PAPER_CONVERSATIONS_LIBRARY_ACTIVITY_INDEX =
  "llm_for_zotero_paper_conversations_library_activity_idx";
const PAPER_CONVERSATIONS_CONVERSATION_INDEX =
  "llm_for_zotero_paper_conversations_conversation_idx";
const PAPER_CONVERSATIONS_ID_INDEX =
  "llm_for_zotero_paper_conversations_id_idx";
const LEGACY_CHAT_MESSAGES_TABLE = "zoterollm_chat_messages";
const LEGACY_CHAT_MESSAGES_INDEX = "zoterollm_chat_messages_conversation_idx";

async function runChatStoreTransaction<T>(task: () => Promise<T>): Promise<T> {
  const db = Zotero?.DB;
  return typeof db?.executeTransaction === "function"
    ? db.executeTransaction(task)
    : task();
}
const CHAT_MESSAGE_SELECT_COLUMNS_SQL = `id,
            role,
            text,
            timestamp,
            run_mode AS runMode,
            agent_run_id AS agentRunId,
            document_id AS documentId,
            selected_text AS selectedText,
            selected_text_contexts_json AS selectedTextContextsJson,
            selected_texts_json AS selectedTextsJson,
            selected_text_sources_json AS selectedTextSourcesJson,
            selected_text_paper_contexts_json AS selectedTextPaperContextsJson,
            selected_text_note_contexts_json AS selectedTextNoteContextsJson,
            forced_skill_ids_json AS forcedSkillIdsJson,
            paper_contexts_json AS paperContextsJson,
            pdf_paper_contexts_json AS pdfPaperContextsJson,
            full_text_paper_contexts_json AS fullTextPaperContextsJson,
            citation_paper_contexts_json AS citationPaperContextsJson,
            quote_citations_json AS quoteCitationsJson,
            collection_contexts_json AS collectionContextsJson,
            tag_contexts_json AS tagContextsJson,
            attached_conversations_json AS attachedConversationsJson,
            screenshot_images AS screenshotImages,
            attachments_json AS attachmentsJson,
            model_attachments_json AS modelAttachmentsJson,
            generated_images_json AS generatedImagesJson,
            figure_recipes_json AS figureRecipesJson,
            model_name AS modelName,
            model_entry_id AS modelEntryId,
            model_provider_label AS modelProviderLabel,
            interrupted,
            completion_status AS completionStatus,
            completion_reason AS completionReason,
            webchat_run_state AS webchatRunState,
            webchat_completion_reason AS webchatCompletionReason,
            reasoning_summary AS reasoningSummary,
            reasoning_details AS reasoningDetails,
            context_tokens AS contextTokens,
            context_window AS contextWindow,
            ${MESSAGE_SYNC_SELECT_SQL}`;

async function tableExists(tableName: string): Promise<boolean> {
  const rows = (await Zotero.DB.queryAsync(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName],
  )) as Array<{ name?: unknown }> | undefined;
  return Boolean(rows?.length);
}

async function countRows(tableName: string): Promise<number> {
  const rows = (await Zotero.DB.queryAsync(
    `SELECT COUNT(*) AS count FROM ${tableName}`,
  )) as Array<{ count?: unknown }> | undefined;
  const count = Number(rows?.[0]?.count);
  return Number.isFinite(count) ? count : 0;
}

async function migrateLegacyChatStore(): Promise<void> {
  const hasLegacyTable = await tableExists(LEGACY_CHAT_MESSAGES_TABLE);
  if (!hasLegacyTable) return;

  const hasCurrentTable = await tableExists(CHAT_MESSAGES_TABLE);
  if (!hasCurrentTable) {
    await Zotero.DB.queryAsync(
      `ALTER TABLE ${LEGACY_CHAT_MESSAGES_TABLE}
       RENAME TO ${CHAT_MESSAGES_TABLE}`,
    );
  } else {
    const currentRows = await countRows(CHAT_MESSAGES_TABLE);
    if (currentRows === 0) {
      await Zotero.DB.queryAsync(
        `INSERT INTO ${CHAT_MESSAGES_TABLE}
          (conversation_key, role, text, timestamp, selected_text, screenshot_images, model_name, reasoning_summary, reasoning_details)
         SELECT
           conversation_key,
           role,
           text,
           timestamp,
           selected_text,
           screenshot_images,
           model_name,
           reasoning_summary,
           reasoning_details
         FROM ${LEGACY_CHAT_MESSAGES_TABLE}`,
      );
    }
  }

  await Zotero.DB.queryAsync(
    `DROP INDEX IF EXISTS ${LEGACY_CHAT_MESSAGES_INDEX}`,
  );
}

function normalizeSessionVersion(sessionVersion: number): number | null {
  if (!Number.isFinite(sessionVersion)) return null;
  const normalized = Math.floor(sessionVersion);
  return normalized > 0 ? normalized : null;
}

function normalizeConversationTitleSeed(value: string): string {
  if (typeof value !== "string") return "";
  const normalized = value

    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  return normalized.slice(0, 64);
}

function normalizeStoredAttachments(
  attachments?: StoredChatAttachment[],
): StoredChatAttachment[] {
  return Array.isArray(attachments)
    ? attachments
        .filter(
          (entry) => entry && typeof entry.id === "string" && entry.id.trim(),
        )
        .map((entry) => ({
          ...entry,
          id: entry.id.trim(),
          name:
            typeof entry.name === "string" && entry.name.trim()
              ? entry.name.trim()
              : "Attachment",
          mimeType:
            typeof entry.mimeType === "string" && entry.mimeType.trim()
              ? entry.mimeType.trim()
              : "application/octet-stream",
          sizeBytes: Number.isFinite(Number(entry.sizeBytes))
            ? Math.max(0, Math.floor(Number(entry.sizeBytes)))
            : 0,
          storedPath:
            typeof entry.storedPath === "string" && entry.storedPath.trim()
              ? entry.storedPath.trim()
              : undefined,
          contentHash:
            typeof entry.contentHash === "string" &&
            /^[a-f0-9]{64}$/i.test(entry.contentHash.trim())
              ? entry.contentHash.trim().toLowerCase()
              : undefined,
        }))
    : [];
}

function parseStoredAttachmentsJson(
  value: unknown,
  options: { preserveEmpty?: boolean } = {},
): StoredChatAttachment[] | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const normalized = parsed.reduce<StoredChatAttachment[]>((out, entry) => {
      if (!entry || typeof entry !== "object") return out;
      const typed = entry as Record<string, unknown>;
      const id =
        typeof typed.id === "string" && typed.id.trim()
          ? typed.id.trim()
          : null;
      const name =
        typeof typed.name === "string" && typed.name.trim()
          ? typed.name.trim()
          : null;
      const mimeType =
        typeof typed.mimeType === "string" && typed.mimeType.trim()
          ? typed.mimeType.trim()
          : "application/octet-stream";
      const sizeBytes = Number(typed.sizeBytes);
      const category = typed.category;
      const validCategory =
        category === "image" ||
        category === "pdf" ||
        category === "markdown" ||
        category === "code" ||
        category === "text" ||
        category === "file";
      if (!id || !name || !validCategory) return out;
      out.push({
        id,
        name,
        mimeType,
        sizeBytes: Number.isFinite(sizeBytes) ? Math.max(0, sizeBytes) : 0,
        category,
        imageDataUrl:
          typeof typed.imageDataUrl === "string" && typed.imageDataUrl.trim()
            ? typed.imageDataUrl
            : undefined,
        textContent:
          typeof typed.textContent === "string" && typed.textContent
            ? typed.textContent
            : undefined,
        storedPath:
          typeof typed.storedPath === "string" && typed.storedPath.trim()
            ? typed.storedPath.trim()
            : undefined,
        contentHash:
          typeof typed.contentHash === "string" &&
          /^[a-f0-9]{64}$/i.test(typed.contentHash.trim())
            ? typed.contentHash.trim().toLowerCase()
            : undefined,
      });
      return out;
    }, []);
    return normalized.length || options.preserveEmpty ? normalized : undefined;
  } catch {
    return undefined;
  }
}

function resolveUserLibraryID(): number {
  const normalized = normalizeLibraryID(
    Number(
      (Zotero as unknown as { Libraries?: { userLibraryID?: unknown } })
        .Libraries?.userLibraryID,
    ),
  );
  return normalized || 1;
}

type ConversationCatalogSeedRow = {
  conversationKey?: unknown;
  createdAt?: unknown;
  title?: unknown;
};

const CHAT_MESSAGE_COPY_COLUMNS = [
  "role",
  "text",
  "timestamp",
  "run_mode",
  "agent_run_id",
  "document_id",
  "selected_text",
  "selected_text_contexts_json",
  "selected_texts_json",
  "selected_text_sources_json",
  "selected_text_paper_contexts_json",
  "selected_text_note_contexts_json",
  "forced_skill_ids_json",
  "paper_contexts_json",
  "pdf_paper_contexts_json",
  "full_text_paper_contexts_json",
  "citation_paper_contexts_json",
  "quote_citations_json",
  "collection_contexts_json",
  "tag_contexts_json",
  "attached_conversations_json",
  "screenshot_images",
  "attachments_json",
  "model_attachments_json",
  "generated_images_json",
  "figure_recipes_json",
  "model_name",
  "model_entry_id",
  "model_provider_label",
  "interrupted",
  "completion_status",
  "completion_reason",
  "webchat_run_state",
  "webchat_completion_reason",
  "reasoning_summary",
  "reasoning_details",
  "context_tokens",
  "context_window",
] as const;

function buildUpstreamConversationID(params: {
  conversationKey: number;
  kind: "global" | "paper";
  libraryID: number;
  paperItemID?: number | null;
}): string {
  return buildConversationID({
    conversationKey: params.conversationKey,
    system: "upstream",
    kind: params.kind,
    libraryID: params.libraryID,
    paperItemID: params.paperItemID,
  });
}

async function resolveRegisteredConversationID(
  conversationKey: number,
): Promise<string | null> {
  const registered = await getRegisteredConversationScope(conversationKey);
  return registered?.conversationID || null;
}

async function resolveRegisteredConversationInstanceID(
  conversationKey: number,
): Promise<string | null> {
  const registered = await getRegisteredConversationScope(conversationKey);
  if (registered?.instanceID) return registered.instanceID;
  const ledger = await getConversationKeyLedgerEntry(conversationKey);
  return ledger?.instanceID || null;
}

async function assertUpstreamForkSourceLive(params: {
  conversationKey: number;
  instanceID?: string;
  conversationID?: string;
}): Promise<void> {
  const key = normalizeConversationKey(params.conversationKey);
  if (!key) throw new ConversationRetiredError(0, params.instanceID || "");
  const ledger = await getConversationKeyLedgerEntry(key);
  // A legacy catalog with no immutable witness cannot be strengthened by this
  // helper; its migration path will quarantine it. Preserve the pre-ledger
  // repository behavior until that migration has supplied an instance ID.
  if (!ledger && !params.instanceID) return;
  const instanceID = params.instanceID?.trim() || ledger?.instanceID || "";
  if (!ledger || ledger.retiredAt || ledger.instanceID !== instanceID) {
    throw new ConversationRetiredError(key, instanceID);
  }
  const table = isUpstreamPaperConversationKey(key)
    ? PAPER_CONVERSATIONS_TABLE
    : GLOBAL_CONVERSATIONS_TABLE;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT conversation_id AS conversationID
     FROM ${table}
     WHERE conversation_key = ?
       AND conversation_instance_id = ?
       AND (? = '' OR conversation_id = ?)
     LIMIT 1`,
    [
      key,
      instanceID,
      params.conversationID?.trim() || "",
      params.conversationID?.trim() || "",
    ],
  )) as Array<{ conversationID?: unknown }> | undefined;
  if (!rows?.length) throw new ConversationRetiredError(key, instanceID);
}

async function resolveUpstreamAppendIdentity(
  conversationKey: number,
  requestedInstanceID?: string,
): Promise<{
  instanceID: string | null;
  conversationID: string | null;
  ledgerAvailable: boolean;
}> {
  const ledgerAvailable = isConversationKeyLedgerStoreInitialized();
  const ledger = ledgerAvailable
    ? await getConversationKeyLedgerEntry(conversationKey)
    : undefined;
  // The registry is only consulted as a fallback when the ledger cannot answer.
  // Reading it eagerly cost an extra query on every message append even though
  // the normal path -- ledger initialized, entry present -- never uses it.
  let registeredCache: Awaited<
    ReturnType<typeof getRegisteredConversationScope>
  > | null = null;
  let registeredLoaded = false;
  const registered = async () => {
    if (!registeredLoaded) {
      registeredCache = await getRegisteredConversationScope(conversationKey);
      registeredLoaded = true;
    }
    return registeredCache;
  };
  if (ledgerAvailable) {
    if (!ledger || ledger.retiredAt) {
      throw new ConversationRetiredError(
        conversationKey,
        requestedInstanceID || (await registered())?.instanceID || "",
      );
    }
    if (requestedInstanceID && requestedInstanceID !== ledger.instanceID) {
      throw new Error(
        `Conversation ${conversationKey} instance identity mismatch`,
      );
    }
  }
  if (ledger?.instanceID && ledger?.conversationID) {
    return {
      instanceID: ledger.instanceID,
      conversationID: ledger.conversationID,
      ledgerAvailable,
    };
  }
  const fallback = await registered();
  return {
    instanceID:
      ledger?.instanceID || requestedInstanceID || fallback?.instanceID || null,
    conversationID: ledger?.conversationID || fallback?.conversationID || null,
    ledgerAvailable,
  };
}

const UPSTREAM_MESSAGE_SELECTOR_CONFIG = {
  messagesTable: CHAT_MESSAGES_TABLE,
  storeLabel: "upstream",
  getPaperContextRows: getUpstreamMessagePaperContextRows,
  log: logConversationStoreWarning,
};

async function resolveRepairingMessageConversationSelector(
  conversationKey: number,
  options: { destructive?: boolean } = {},
): Promise<MessageConversationSelector> {
  return await resolveSharedRepairingMessageConversationSelector(
    UPSTREAM_MESSAGE_SELECTOR_CONFIG,
    conversationKey,
    options,
  );
}

async function refreshUpstreamConversationSearchIndex(
  conversationKey: number,
): Promise<void> {
  await refreshStoreConversationSearchIndex({
    system: "upstream",
    storeLabel: "upstream",
    conversationKey,
  });
}

async function deleteUpstreamConversationSearchIndex(
  conversationKey: number,
): Promise<void> {
  await deleteStoreConversationSearchIndex({
    system: "upstream",
    conversationKey,
  });
}

async function getUpstreamMessagePaperContextRows(
  conversationKey: number,
): Promise<PaperContextJsonColumns[]> {
  return await getMessagePaperContextRows(CHAT_MESSAGES_TABLE, conversationKey);
}

async function repairRecoverableUpstreamCatalogMessageConversationIDs(
  conversationKey?: number,
): Promise<{
  checked: number;
  repaired: number;
  refused: number;
}> {
  const queryAsync = Zotero.DB.queryAsync.bind(Zotero.DB);
  const normalizedKey =
    conversationKey === undefined
      ? null
      : normalizeConversationKey(conversationKey);
  if (conversationKey !== undefined && !normalizedKey) {
    return { checked: 0, repaired: 0, refused: 0 };
  }
  const filter = normalizedKey
    ? { filterSql: "c.conversation_key = ?", filterParams: [normalizedKey] }
    : {};
  const globalRepair = await repairRecoverableCatalogMessageConversationIDs({
    queryAsync,
    catalogTable: GLOBAL_CONVERSATIONS_TABLE,
    messageTable: CHAT_MESSAGES_TABLE,
    system: "upstream",
    kindSql: "'global'",
    paperItemIDSql: "NULL",
    getPaperContextRows: getUpstreamMessagePaperContextRows,
    storeLabel: "upstream",
    log: logConversationStoreWarning,
    ...filter,
  });
  const paperRepair = await repairRecoverableCatalogMessageConversationIDs({
    queryAsync,
    catalogTable: PAPER_CONVERSATIONS_TABLE,
    messageTable: CHAT_MESSAGES_TABLE,
    system: "upstream",
    kindSql: "'paper'",
    paperItemIDSql: "c.paper_item_id",
    getPaperContextRows: getUpstreamMessagePaperContextRows,
    storeLabel: "upstream",
    log: logConversationStoreWarning,
    ...filter,
  });
  return {
    checked: globalRepair.checked + paperRepair.checked,
    repaired: globalRepair.repaired + paperRepair.repaired,
    refused: globalRepair.refused + paperRepair.refused,
  };
}

async function refreshUpstreamCatalogSummaryTable(
  tableName: string,
  conversationKey?: number,
): Promise<void> {
  const normalizedKey =
    conversationKey === undefined
      ? null
      : normalizeConversationKey(conversationKey);
  if (conversationKey !== undefined && !normalizedKey) return;
  const whereSql = normalizedKey ? "WHERE conversation_key = ?" : "";
  const params = normalizedKey ? [normalizedKey] : [];
  await Zotero.DB.queryAsync(
    `UPDATE ${tableName}
     SET first_user_title = (
           SELECT m0.text
           FROM ${CHAT_MESSAGES_TABLE} m0
           WHERE ${messageJoinCondition("m0", tableName)}
             AND m0.role = 'user'
           ORDER BY m0.timestamp ASC, m0.id ASC
           LIMIT 1
         ),
         last_activity_at = COALESCE(
           (
             SELECT MAX(m.timestamp)
             FROM ${CHAT_MESSAGES_TABLE} m
             WHERE ${messageJoinCondition("m", tableName)}
           ),
           created_at
         ),
         user_turn_count = COALESCE(
           (
             SELECT SUM(CASE WHEN m.role = 'user' THEN 1 ELSE 0 END)
             FROM ${CHAT_MESSAGES_TABLE} m
             WHERE ${messageJoinCondition("m", tableName)}
           ),
           0
         )
     ${whereSql}`,
    params,
  );
}

async function refreshUpstreamConversationCatalogSummary(
  conversationKey?: number,
): Promise<void> {
  await repairRecoverableUpstreamCatalogMessageConversationIDs(conversationKey);
  await refreshUpstreamCatalogSummaryTable(
    GLOBAL_CONVERSATIONS_TABLE,
    conversationKey,
  );
  await refreshUpstreamCatalogSummaryTable(
    PAPER_CONVERSATIONS_TABLE,
    conversationKey,
  );
}

async function getTableColumns(tableName: string): Promise<Set<string>> {
  const rows = (await Zotero.DB.queryAsync(
    `PRAGMA table_info(${tableName})`,
  )) as Array<{ name?: unknown }> | undefined;
  return new Set(
    (rows || [])
      .map((row) => (typeof row.name === "string" ? row.name : ""))
      .filter(Boolean),
  );
}

async function ensureColumn(
  tableName: string,
  columns: Set<string>,
  columnName: string,
  definition: string,
): Promise<void> {
  if (columns.has(columnName)) return;
  await Zotero.DB.queryAsync(
    `ALTER TABLE ${tableName}
     ADD COLUMN ${definition}`,
  );
  columns.add(columnName);
}

function isUpstreamGlobalConversationKey(conversationKey: number): boolean {
  return isConversationKeyForKind("upstream", "global", conversationKey);
}

function isUpstreamPaperConversationKey(conversationKey: number): boolean {
  return isConversationKeyForKind("upstream", "paper", conversationKey);
}

/**
 * Whether the upstream store owns rows for this key. A key from the reserved
 * ephemeral band (a temporary side chat) never has rows: every read returns
 * nothing and every write is skipped.
 */
function isUpstreamStoreConversationKey(conversationKey: number): boolean {
  return (
    isConversationKeyFor("upstream", conversationKey) &&
    !isEphemeralConversationKey(conversationKey)
  );
}

/** The upstream store as the shared deletion kernel sees it. */
const UPSTREAM_LOCAL_ROW_STORE: ConversationLocalRowStore = {
  system: "upstream",
  storeLabel: "upstream",
  messagesTable: CHAT_MESSAGES_TABLE,
  isStoreConversationKey: isUpstreamStoreConversationKey,
  repairRecoverableCatalogMessageConversationIDs:
    repairRecoverableUpstreamCatalogMessageConversationIDs,
  resolveRepairingMessageConversationSelector,
  // Read at call time: the agent purge module may load after this one.
  clearAgentConversationRowsInTransaction: (conversationKey) =>
    clearPersistedAgentConversationRowsInTransaction(conversationKey),
  refreshCatalogSummary: refreshUpstreamConversationCatalogSummary,
  refreshSearchIndex: refreshUpstreamConversationSearchIndex,
};

async function purgeInvalidGlobalConversationCatalog(): Promise<void> {
  await Zotero.DB.queryAsync(
    `DELETE FROM ${GLOBAL_CONVERSATIONS_TABLE}
     WHERE conversation_key < ?
        OR conversation_key >= ?`,
    [GLOBAL_CONVERSATION_KEY_BASE, UPSTREAM_RUNTIME_CONVERSATION_KEY_END],
  );
}

async function reconcileGlobalConversationCatalog(): Promise<void> {
  if (isConversationKeyLedgerStoreInitialized()) return;
  const libraryID = resolveUserLibraryID();
  const rows = (await Zotero.DB.queryAsync(
    `SELECT m.conversation_key AS conversationKey,
            MIN(m.timestamp) AS createdAt,
            (
              SELECT m0.text
              FROM ${CHAT_MESSAGES_TABLE} m0
              WHERE m0.conversation_key = m.conversation_key
                AND m0.role = 'user'
              ORDER BY m0.timestamp ASC, m0.id ASC
              LIMIT 1
            ) AS title
     FROM ${CHAT_MESSAGES_TABLE} m
     LEFT JOIN ${GLOBAL_CONVERSATIONS_TABLE} gc
       ON gc.conversation_key = m.conversation_key
     WHERE m.conversation_key >= ?
       AND m.conversation_key < ?
       AND gc.conversation_key IS NULL
     GROUP BY m.conversation_key
     ORDER BY m.conversation_key ASC`,
    [GLOBAL_CONVERSATION_KEY_BASE, UPSTREAM_RUNTIME_CONVERSATION_KEY_END],
  )) as ConversationCatalogSeedRow[] | undefined;
  for (const row of rows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    if (!conversationKey) continue;
    const title =
      typeof row.title === "string" && row.title.trim()
        ? normalizeConversationTitleSeed(row.title)
        : "";
    await Zotero.DB.queryAsync(
      `INSERT OR IGNORE INTO ${GLOBAL_CONVERSATIONS_TABLE}
        (conversation_id, conversation_key, library_id, created_at, title)
       VALUES (?, ?, ?, ?, ?)`,
      [
        buildUpstreamConversationID({
          conversationKey,
          kind: "global",
          libraryID,
        }),
        conversationKey,
        libraryID,
        normalizeCatalogTimestamp(row.createdAt),
        title || null,
      ],
    );
  }
}

async function reconcileLegacyPaperV1ConversationCatalog(): Promise<void> {
  if (isConversationKeyLedgerStoreInitialized()) return;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT m.conversation_key AS conversationKey,
            MIN(m.timestamp) AS createdAt,
            (
              SELECT m0.text
              FROM ${CHAT_MESSAGES_TABLE} m0
              WHERE m0.conversation_key = m.conversation_key
                AND m0.role = 'user'
              ORDER BY m0.timestamp ASC, m0.id ASC
              LIMIT 1
            ) AS title
     FROM ${CHAT_MESSAGES_TABLE} m
     LEFT JOIN ${PAPER_CONVERSATIONS_TABLE} pc
       ON pc.conversation_key = m.conversation_key
     WHERE m.conversation_key > 0
       AND m.conversation_key < ?
       AND pc.conversation_key IS NULL
     GROUP BY m.conversation_key
     ORDER BY m.conversation_key ASC`,
    [PAPER_CONVERSATION_KEY_BASE],
  )) as ConversationCatalogSeedRow[] | undefined;
  for (const row of rows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    if (!conversationKey) continue;
    const paperItem = Zotero.Items.get(conversationKey) || null;
    if (!paperItem?.isRegularItem?.()) continue;
    const libraryID =
      normalizeLibraryID(Number(paperItem.libraryID)) || resolveUserLibraryID();
    const title =
      typeof row.title === "string" && row.title.trim()
        ? normalizeConversationTitleSeed(row.title)
        : "";
    await Zotero.DB.queryAsync(
      `INSERT OR IGNORE INTO ${PAPER_CONVERSATIONS_TABLE}
        (conversation_id, conversation_key, library_id, paper_item_id, session_version, created_at, title)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [
        buildUpstreamConversationID({
          conversationKey,
          kind: "paper",
          libraryID,
          paperItemID: conversationKey,
        }),
        conversationKey,
        libraryID,
        conversationKey,
        normalizeCatalogTimestamp(row.createdAt),
        title || null,
      ],
    );
  }
}

export async function reconcileConversationCatalogs(): Promise<void> {
  await purgeInvalidGlobalConversationCatalog();
  await reconcileGlobalConversationCatalog();
  await reconcileLegacyPaperV1ConversationCatalog();
}

async function getGlobalConversationKeyInUse(
  conversationKey: number,
): Promise<boolean> {
  const rows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey
     FROM ${GLOBAL_CONVERSATIONS_TABLE}
     WHERE conversation_key = ?
     LIMIT 1`,
    [conversationKey],
  )) as Array<{ conversationKey?: unknown }> | undefined;
  return Boolean(rows?.length);
}

async function getNextAvailableGlobalConversationKey(
  preferredKey: number,
  currentKey?: number,
): Promise<number> {
  const normalizedPreferred = normalizeConversationKey(preferredKey);
  if (
    normalizedPreferred &&
    normalizedPreferred !== currentKey &&
    isUpstreamGlobalConversationKey(normalizedPreferred) &&
    !isEphemeralConversationKey(normalizedPreferred) &&
    !(await getGlobalConversationKeyInUse(normalizedPreferred)) &&
    !(await getConversationKeyLedgerEntry(normalizedPreferred))
  ) {
    return normalizedPreferred;
  }
  const rows = (await Zotero.DB.queryAsync(
    `SELECT MAX(conversation_key) AS maxConversationKey
     FROM ${GLOBAL_CONVERSATIONS_TABLE}
     WHERE conversation_key >= ?
       AND conversation_key < ?`,
    [
      UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
      UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
    ],
  )) as Array<{ maxConversationKey?: unknown }> | undefined;
  const candidate = Number.isFinite(Number(rows?.[0]?.maxConversationKey))
    ? Math.max(
        UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
        Math.floor(Number(rows?.[0]?.maxConversationKey)) + 1,
      )
    : UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE;
  return nextUnissuedConversationKeyInRange({
    start: UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
    endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
    atLeast: candidate,
  });
}

type ConversationKeyRemap = {
  legacyKey: number;
  targetKey: number;
  /** A retired key may contain an older owner's rows; never adopt them. */
  preserveLegacyRows?: boolean;
};

async function migrateSharedGlobalDefaultConversationKey(): Promise<
  ConversationKeyRemap[]
> {
  const remaps: ConversationKeyRemap[] = [];
  const rows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey,
            library_id AS libraryID
     FROM ${GLOBAL_CONVERSATIONS_TABLE}
     WHERE conversation_key = ?`,
    [GLOBAL_CONVERSATION_KEY_BASE],
  )) as Array<{ conversationKey?: unknown; libraryID?: unknown }> | undefined;
  const row = rows?.[0];
  if (!row) return remaps;
  const libraryID = normalizeLibraryID(Number(row.libraryID));
  if (!libraryID) return remaps;
  // The sentinel key may have been reused after a pre-ledger deletion. Its
  // key-only messages and agent rows are then ambiguous, so leave them under
  // the retired key for quarantine instead of adopting them into the new
  // catalog instance.
  const legacyKeyWasRetired = Boolean(
    (await getConversationKeyLedgerEntry(GLOBAL_CONVERSATION_KEY_BASE))
      ?.retiredAt,
  );
  const targetKey = await getNextAvailableGlobalConversationKey(
    buildDefaultUpstreamGlobalConversationKey(libraryID),
    GLOBAL_CONVERSATION_KEY_BASE,
  );
  if (targetKey === GLOBAL_CONVERSATION_KEY_BASE) return remaps;
  await Zotero.DB.queryAsync(
    `UPDATE ${GLOBAL_CONVERSATIONS_TABLE}
       SET conversation_key = ?
       WHERE conversation_key = ?`,
    [targetKey, GLOBAL_CONVERSATION_KEY_BASE],
  );
  if (!legacyKeyWasRetired) {
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
         SET conversation_key = ?
         WHERE conversation_key = ?`,
      [targetKey, GLOBAL_CONVERSATION_KEY_BASE],
    );
  }
  remaps.push({
    legacyKey: GLOBAL_CONVERSATION_KEY_BASE,
    targetKey,
    preserveLegacyRows: legacyKeyWasRetired,
  });
  return remaps;
}

async function backfillUpstreamConversationIDs(): Promise<void> {
  const globalRows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey,
            library_id AS libraryID
     FROM ${GLOBAL_CONVERSATIONS_TABLE}`,
  )) as Array<{ conversationKey?: unknown; libraryID?: unknown }> | undefined;
  for (const row of globalRows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    const libraryID = normalizeLibraryID(Number(row.libraryID));
    if (!conversationKey || !libraryID) continue;
    const conversationID = buildUpstreamConversationID({
      conversationKey,
      kind: "global",
      libraryID,
    });
    await Zotero.DB.queryAsync(
      `UPDATE ${GLOBAL_CONVERSATIONS_TABLE}
       SET conversation_id = ?
       WHERE conversation_key = ?
         AND (conversation_id IS NULL OR TRIM(conversation_id) = '')`,
      [conversationID, conversationKey],
    );
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
       SET conversation_id = ?
       WHERE conversation_key = ?
         AND (conversation_id IS NULL OR TRIM(conversation_id) = '')`,
      [conversationID, conversationKey],
    );
  }

  const paperRows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey,
            library_id AS libraryID,
            paper_item_id AS paperItemID
     FROM ${PAPER_CONVERSATIONS_TABLE}`,
  )) as
    | Array<{
        conversationKey?: unknown;
        libraryID?: unknown;
        paperItemID?: unknown;
      }>
    | undefined;
  for (const row of paperRows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    const libraryID = normalizeLibraryID(Number(row.libraryID));
    const paperItemID = normalizePaperItemID(Number(row.paperItemID));
    if (!conversationKey || !libraryID || !paperItemID) continue;
    const conversationID = buildUpstreamConversationID({
      conversationKey,
      kind: "paper",
      libraryID,
      paperItemID,
    });
    await Zotero.DB.queryAsync(
      `UPDATE ${PAPER_CONVERSATIONS_TABLE}
       SET conversation_id = ?
       WHERE conversation_key = ?
         AND (conversation_id IS NULL OR TRIM(conversation_id) = '')`,
      [conversationID, conversationKey],
    );
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
       SET conversation_id = ?
       WHERE conversation_key = ?
         AND (conversation_id IS NULL OR TRIM(conversation_id) = '')`,
      [conversationID, conversationKey],
    );
  }
}

async function backfillUpstreamConversationRegistry(
  options: { inTransaction?: boolean } = {},
): Promise<void> {
  const globalRows = (await Zotero.DB.queryAsync(
    `SELECT conversation_id AS conversationID,
            conversation_key AS conversationKey,
            library_id AS libraryID,
            created_at AS createdAt,
            title AS title
     FROM ${GLOBAL_CONVERSATIONS_TABLE}`,
  )) as
    | Array<{
        conversationID?: unknown;
        conversationKey?: unknown;
        libraryID?: unknown;
        createdAt?: unknown;
        title?: unknown;
      }>
    | undefined;
  for (const row of globalRows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    const libraryID = normalizeLibraryID(Number(row.libraryID));
    if (!conversationKey || !libraryID) continue;
    await registerConversationScope(
      {
        conversationID:
          typeof row.conversationID === "string"
            ? row.conversationID
            : undefined,
        conversationKey,
        system: "upstream",
        kind: "global",
        libraryID,
        createdAt: normalizeCatalogTimestamp(row.createdAt),
        updatedAt: normalizeCatalogTimestamp(row.createdAt),
        title: typeof row.title === "string" ? row.title : undefined,
      },
      options,
    );
  }

  const paperRows = (await Zotero.DB.queryAsync(
    `SELECT conversation_id AS conversationID,
            conversation_key AS conversationKey,
            library_id AS libraryID,
            paper_item_id AS paperItemID,
            created_at AS createdAt,
            title AS title
     FROM ${PAPER_CONVERSATIONS_TABLE}`,
  )) as
    | Array<{
        conversationID?: unknown;
        conversationKey?: unknown;
        libraryID?: unknown;
        paperItemID?: unknown;
        createdAt?: unknown;
        title?: unknown;
      }>
    | undefined;
  for (const row of paperRows || []) {
    const conversationKey = normalizeConversationKey(
      Number(row.conversationKey),
    );
    const libraryID = normalizeLibraryID(Number(row.libraryID));
    const paperItemID = normalizePaperItemID(Number(row.paperItemID));
    if (!conversationKey || !libraryID || !paperItemID) continue;
    await registerConversationScope(
      {
        conversationID:
          typeof row.conversationID === "string"
            ? row.conversationID
            : undefined,
        conversationKey,
        system: "upstream",
        kind: "paper",
        libraryID,
        paperItemID,
        createdAt: normalizeCatalogTimestamp(row.createdAt),
        updatedAt: normalizeCatalogTimestamp(row.createdAt),
        title: typeof row.title === "string" ? row.title : undefined,
      },
      options,
    );
  }
}

async function backfillUpstreamConversationInstanceIDs(): Promise<void> {
  for (const table of [GLOBAL_CONVERSATIONS_TABLE, PAPER_CONVERSATIONS_TABLE]) {
    // Prefer an already-registered identity when a legacy catalog row has no
    // instance column yet. This binds the two witnesses to the same existing
    // instance instead of minting a second identity during migration.
    await Zotero.DB.queryAsync(
      `UPDATE ${table}
       SET conversation_instance_id = (
         SELECT r.instance_id
         FROM llm_for_zotero_conversation_registry r
         WHERE r.conversation_id = ${table}.conversation_id
           AND r.instance_id IS NOT NULL
           AND TRIM(r.instance_id) <> ''
         LIMIT 1
       )
       WHERE (conversation_instance_id IS NULL OR TRIM(conversation_instance_id) = '')
         AND conversation_id IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM llm_for_zotero_conversation_registry r
           WHERE r.conversation_id = ${table}.conversation_id
             AND r.instance_id IS NOT NULL
             AND TRIM(r.instance_id) <> ''
         )`,
    );
    const rows = (await Zotero.DB.queryAsync(
      `SELECT conversation_key AS conversationKey
       FROM ${table}
       WHERE conversation_instance_id IS NULL
          OR TRIM(conversation_instance_id) = ''`,
    )) as Array<{ conversationKey?: unknown }> | undefined;
    for (const row of rows || []) {
      const conversationKey = normalizeConversationKey(
        Number(row.conversationKey),
      );
      if (!conversationKey) continue;
      await Zotero.DB.queryAsync(
        `UPDATE ${table}
         SET conversation_instance_id = ?
         WHERE conversation_key = ?
           AND (conversation_instance_id IS NULL OR TRIM(conversation_instance_id) = '')`,
        [generateConversationInstanceID(), conversationKey],
      );
    }
  }
}

/**
 * Migrations the startup schema pass guards with markers.  Their IDs are part
 * of the startup fingerprint, so declaring a new one here forces the next
 * launch back through the transactional pass (see startupSchemaFingerprint).
 */
export const CHAT_STORE_STARTUP_MIGRATION_IDS = [
  CONVERSATION_ID_TRANSITION_MIGRATION_ID,
  CONVERSATION_INSTANCE_ID_MIGRATION_IDS.upstream,
  CONVERSATION_KEY_LEDGER_MIGRATION_ID,
  noteChatMigrationID("upstream"),
] as const;

/**
 * Bump when the startup schema pass changes in a way that must run inside a
 * transaction once (a new multi-statement repair, a table rebuild).
 */
const CHAT_STORE_STARTUP_SCHEMA_REVISION = 1;

export async function initChatStore(): Promise<void> {
  const conversationIDTransitionAlreadyApplied =
    await hasConversationSchemaMigration(
      CONVERSATION_ID_TRANSITION_MIGRATION_ID,
    );
  const applyStartupSchema = async ({
    atomically,
  }: StartupSchemaPass): Promise<void> => {
    await initConversationRegistryStore();
    await migrateLegacyChatStore();

    await Zotero.DB.queryAsync(
      `CREATE TABLE IF NOT EXISTS ${CHAT_MESSAGES_TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT,
        conversation_instance_id TEXT,
        conversation_key INTEGER NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        text TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        run_mode TEXT CHECK(run_mode IN ('chat', 'agent')),
        agent_run_id TEXT,
        document_id TEXT,
        selected_text TEXT,
        selected_text_contexts_json TEXT,
        selected_texts_json TEXT,
        selected_text_sources_json TEXT,
        selected_text_paper_contexts_json TEXT,
        selected_text_note_contexts_json TEXT,
        forced_skill_ids_json TEXT,
        paper_contexts_json TEXT,
        pdf_paper_contexts_json TEXT,
        full_text_paper_contexts_json TEXT,
        citation_paper_contexts_json TEXT,
        quote_citations_json TEXT,
        collection_contexts_json TEXT,
        tag_contexts_json TEXT,
        attached_conversations_json TEXT,
        screenshot_images TEXT,
        attachments_json TEXT,
        model_attachments_json TEXT,
        generated_images_json TEXT,
        figure_recipes_json TEXT,
        model_name TEXT,
        model_entry_id TEXT,
        model_provider_label TEXT,
        interrupted INTEGER,
        completion_status TEXT,
        completion_reason TEXT,
        webchat_run_state TEXT,
        webchat_completion_reason TEXT,
        reasoning_summary TEXT,
        reasoning_details TEXT,
        context_tokens INTEGER,
        context_window INTEGER
      )`,
    );

    const columns = (await Zotero.DB.queryAsync(
      `PRAGMA table_info(${CHAT_MESSAGES_TABLE})`,
    )) as Array<{ name?: unknown }> | undefined;
    const messageColumns = new Set<string>(
      (columns || [])
        .map((column) => (typeof column?.name === "string" ? column.name : ""))
        .filter(Boolean),
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "conversation_instance_id",
      "conversation_instance_id TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "generated_images_json",
      "generated_images_json TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "figure_recipes_json",
      "figure_recipes_json TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "conversation_id",
      "conversation_id TEXT",
    );
    const hasModelNameColumn = Boolean(
      columns?.some((column) => column?.name === "model_name"),
    );
    if (!hasModelNameColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN model_name TEXT`,
      );
    }
    const hasModelEntryIdColumn = Boolean(
      columns?.some((column) => column?.name === "model_entry_id"),
    );
    if (!hasModelEntryIdColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN model_entry_id TEXT`,
      );
    }
    const hasModelProviderLabelColumn = Boolean(
      columns?.some((column) => column?.name === "model_provider_label"),
    );
    if (!hasModelProviderLabelColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN model_provider_label TEXT`,
      );
    }
    const hasWebchatRunStateColumn = Boolean(
      columns?.some((column) => column?.name === "webchat_run_state"),
    );
    if (!hasWebchatRunStateColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN webchat_run_state TEXT`,
      );
    }
    const hasWebchatCompletionReasonColumn = Boolean(
      columns?.some((column) => column?.name === "webchat_completion_reason"),
    );
    if (!hasWebchatCompletionReasonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN webchat_completion_reason TEXT`,
      );
    }
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "interrupted",
      "interrupted INTEGER",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "completion_status",
      "completion_status TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "completion_reason",
      "completion_reason TEXT",
    );
    const hasContextTokensColumn = Boolean(
      columns?.some((column) => column?.name === "context_tokens"),
    );
    if (!hasContextTokensColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN context_tokens INTEGER`,
      );
    }
    const hasContextWindowColumn = Boolean(
      columns?.some((column) => column?.name === "context_window"),
    );
    if (!hasContextWindowColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN context_window INTEGER`,
      );
    }
    await ensureMessageSyncColumns(CHAT_MESSAGES_TABLE, columns, atomically);
    await ensureMessageRemovalsTable();
    const hasRunModeColumn = Boolean(
      columns?.some((column) => column?.name === "run_mode"),
    );
    if (!hasRunModeColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN run_mode TEXT`,
      );
    }
    const hasAgentRunIdColumn = Boolean(
      columns?.some((column) => column?.name === "agent_run_id"),
    );
    if (!hasAgentRunIdColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN agent_run_id TEXT`,
      );
    }
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "document_id",
      "document_id TEXT",
    );
    const hasSelectedTextColumn = Boolean(
      columns?.some((column) => column?.name === "selected_text"),
    );
    if (!hasSelectedTextColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_text TEXT`,
      );
    }
    const hasSelectedTextContextsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "selected_text_contexts_json"),
    );
    if (!hasSelectedTextContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_text_contexts_json TEXT`,
      );
    }
    const hasSelectedTextsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "selected_texts_json"),
    );
    if (!hasSelectedTextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_texts_json TEXT`,
      );
    }
    const hasSelectedTextSourcesJsonColumn = Boolean(
      columns?.some((column) => column?.name === "selected_text_sources_json"),
    );
    if (!hasSelectedTextSourcesJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_text_sources_json TEXT`,
      );
    }
    const hasSelectedTextPaperContextsJsonColumn = Boolean(
      columns?.some(
        (column) => column?.name === "selected_text_paper_contexts_json",
      ),
    );
    if (!hasSelectedTextPaperContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_text_paper_contexts_json TEXT`,
      );
    }
    const hasSelectedTextNoteContextsJsonColumn = Boolean(
      columns?.some(
        (column) => column?.name === "selected_text_note_contexts_json",
      ),
    );
    if (!hasSelectedTextNoteContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN selected_text_note_contexts_json TEXT`,
      );
    }
    const hasPaperContextsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "paper_contexts_json"),
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "forced_skill_ids_json",
      "forced_skill_ids_json TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "pdf_paper_contexts_json",
      "pdf_paper_contexts_json TEXT",
    );
    if (!hasPaperContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN paper_contexts_json TEXT`,
      );
    }
    const hasFullTextPaperContextsJsonColumn = Boolean(
      columns?.some(
        (column) => column?.name === "full_text_paper_contexts_json",
      ),
    );
    if (!hasFullTextPaperContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN full_text_paper_contexts_json TEXT`,
      );
    }
    const hasCitationPaperContextsJsonColumn = Boolean(
      columns?.some(
        (column) => column?.name === "citation_paper_contexts_json",
      ),
    );
    if (!hasCitationPaperContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN citation_paper_contexts_json TEXT`,
      );
    }
    const hasCollectionContextsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "collection_contexts_json"),
    );
    const hasQuoteCitationsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "quote_citations_json"),
    );
    if (!hasQuoteCitationsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN quote_citations_json TEXT`,
      );
    }
    if (!hasCollectionContextsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN collection_contexts_json TEXT`,
      );
    }
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "tag_contexts_json",
      "tag_contexts_json TEXT",
    );
    await ensureColumn(
      CHAT_MESSAGES_TABLE,
      messageColumns,
      "attached_conversations_json",
      "attached_conversations_json TEXT",
    );
    const hasScreenshotImagesColumn = Boolean(
      columns?.some((column) => column?.name === "screenshot_images"),
    );
    if (!hasScreenshotImagesColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN screenshot_images TEXT`,
      );
    }
    const hasAttachmentsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "attachments_json"),
    );
    if (!hasAttachmentsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN attachments_json TEXT`,
      );
    }
    const hasModelAttachmentsJsonColumn = Boolean(
      columns?.some((column) => column?.name === "model_attachments_json"),
    );
    if (!hasModelAttachmentsJsonColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${CHAT_MESSAGES_TABLE}
         ADD COLUMN model_attachments_json TEXT`,
      );
    }

    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${CHAT_MESSAGES_INDEX}
       ON ${CHAT_MESSAGES_TABLE} (conversation_key, timestamp, id)`,
    );
    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${CHAT_MESSAGES_ID_INDEX}
       ON ${CHAT_MESSAGES_TABLE} (conversation_id, timestamp, id)`,
    );

    await Zotero.DB.queryAsync(
      `CREATE TABLE IF NOT EXISTS ${GLOBAL_CONVERSATIONS_TABLE} (
        conversation_id TEXT,
        conversation_instance_id TEXT,
        conversation_key INTEGER PRIMARY KEY,
        library_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_activity_at INTEGER,
        user_turn_count INTEGER NOT NULL DEFAULT 0,
        first_user_title TEXT,
        title TEXT,
        webchat_session INTEGER NOT NULL DEFAULT 0
      )`,
    );

    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${GLOBAL_CONVERSATIONS_LIBRARY_INDEX}
       ON ${GLOBAL_CONVERSATIONS_TABLE} (library_id, created_at DESC, conversation_key DESC)`,
    );
    const globalColumns = await getTableColumns(GLOBAL_CONVERSATIONS_TABLE);
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "conversation_id",
      "conversation_id TEXT",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "conversation_instance_id",
      "conversation_instance_id TEXT",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "last_activity_at",
      "last_activity_at INTEGER",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "user_turn_count",
      "user_turn_count INTEGER NOT NULL DEFAULT 0",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "first_user_title",
      "first_user_title TEXT",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      "webchat_session",
      "webchat_session INTEGER NOT NULL DEFAULT 0",
    );
    await ensureColumn(
      GLOBAL_CONVERSATIONS_TABLE,
      globalColumns,
      TITLE_AT_COLUMN,
      TITLE_AT_DEFINITION,
    );
    await ensureCatalogRevisionTrigger(GLOBAL_CONVERSATIONS_TABLE);
    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${GLOBAL_CONVERSATIONS_ACTIVITY_INDEX}
       ON ${GLOBAL_CONVERSATIONS_TABLE} (library_id, last_activity_at DESC, conversation_key DESC)`,
    );
    await Zotero.DB.queryAsync(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${GLOBAL_CONVERSATIONS_ID_INDEX}
       ON ${GLOBAL_CONVERSATIONS_TABLE} (conversation_id)`,
    );

    await Zotero.DB.queryAsync(
      `CREATE TABLE IF NOT EXISTS ${PAPER_CONVERSATIONS_TABLE} (
        conversation_id TEXT,
        conversation_instance_id TEXT,
        conversation_key INTEGER PRIMARY KEY,
        library_id INTEGER NOT NULL,
        paper_item_id INTEGER NOT NULL,
        session_version INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_activity_at INTEGER,
        user_turn_count INTEGER NOT NULL DEFAULT 0,
        first_user_title TEXT,
        title TEXT,
        webchat_session INTEGER NOT NULL DEFAULT 0,
        UNIQUE(paper_item_id, session_version)
      )`,
    );

    const paperColumns = (await Zotero.DB.queryAsync(
      `PRAGMA table_info(${PAPER_CONVERSATIONS_TABLE})`,
    )) as Array<{ name?: unknown }> | undefined;
    const hasPaperTitleColumn = Boolean(
      paperColumns?.some((column) => column?.name === "title"),
    );
    if (!hasPaperTitleColumn) {
      await Zotero.DB.queryAsync(
        `ALTER TABLE ${PAPER_CONVERSATIONS_TABLE}
         ADD COLUMN title TEXT`,
      );
    }

    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${PAPER_CONVERSATIONS_PAPER_INDEX}
       ON ${PAPER_CONVERSATIONS_TABLE} (paper_item_id, library_id, session_version, created_at DESC, conversation_key DESC)`,
    );
    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${PAPER_CONVERSATIONS_CONVERSATION_INDEX}
       ON ${PAPER_CONVERSATIONS_TABLE} (conversation_key, paper_item_id, session_version)`,
    );
    const paperColumnSet = await getTableColumns(PAPER_CONVERSATIONS_TABLE);
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "conversation_id",
      "conversation_id TEXT",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "conversation_instance_id",
      "conversation_instance_id TEXT",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "last_activity_at",
      "last_activity_at INTEGER",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "user_turn_count",
      "user_turn_count INTEGER NOT NULL DEFAULT 0",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "first_user_title",
      "first_user_title TEXT",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      "webchat_session",
      "webchat_session INTEGER NOT NULL DEFAULT 0",
    );
    await ensureColumn(
      PAPER_CONVERSATIONS_TABLE,
      paperColumnSet,
      TITLE_AT_COLUMN,
      TITLE_AT_DEFINITION,
    );
    await ensureCatalogRevisionTrigger(PAPER_CONVERSATIONS_TABLE);
    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${PAPER_CONVERSATIONS_PAPER_ACTIVITY_INDEX}
       ON ${PAPER_CONVERSATIONS_TABLE} (library_id, paper_item_id, last_activity_at DESC, conversation_key DESC)`,
    );
    await Zotero.DB.queryAsync(
      `CREATE INDEX IF NOT EXISTS ${PAPER_CONVERSATIONS_LIBRARY_ACTIVITY_INDEX}
       ON ${PAPER_CONVERSATIONS_TABLE} (library_id, last_activity_at DESC, conversation_key DESC)`,
    );
    await Zotero.DB.queryAsync(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${PAPER_CONVERSATIONS_ID_INDEX}
       ON ${PAPER_CONVERSATIONS_TABLE} (conversation_id)`,
    );
    // Establish the permanent-key boundary before any legacy reconciliation;
    // reconciliation must never be able to rebuild a catalog from orphaned
    // message rows.
    await initConversationKeyLedgerStore();

    if (!conversationIDTransitionAlreadyApplied) {
      await reconcileConversationCatalogs();
      await backfillUpstreamConversationIDs();
      await backfillUpstreamConversationRegistry({ inTransaction: true });
      await refreshUpstreamConversationCatalogSummary();
    }
    await runConversationSchemaMigrationOnce(
      CONVERSATION_INSTANCE_ID_MIGRATION_IDS.upstream,
      "Backfill immutable conversation instance identities for upstream catalogs and registry rows.",
      async () => {
        await backfillUpstreamConversationIDs();
        await backfillUpstreamConversationInstanceIDs();
        await backfillUpstreamConversationRegistry({ inTransaction: true });
      },
    );
    await refreshConversationKeyLedgerStore();
    await initRecentlyDeletedConversationTombstones();
    // Tombstone-only keys must be burned before legacy migration chooses a
    // target.  Otherwise a pre-ledger tombstone can be mistaken for an
    // available numeric key and later quarantine a newly live catalog row.
    await seedConversationKeyLedgerFromTombstones();
    await reserveOrphanConversationMessageKeys({
      messageTable: CHAT_MESSAGES_TABLE,
      catalogTables: [GLOBAL_CONVERSATIONS_TABLE, PAPER_CONVERSATIONS_TABLE],
      system: "upstream",
      sourceTables: [
        { table: "llm_for_zotero_agent_memory" },
        { table: "llm_for_zotero_agent_transcript" },
        { table: "llm_for_zotero_agent_tool_result_handles" },
        { table: "llm_for_zotero_agent_evidence" },
        { table: "llm_for_zotero_agent_runs" },
        {
          table: "llm_for_zotero_agent_coverage",
          column: "origin_conversation_key",
        },
        {
          table: "llm_for_zotero_attachment_refs",
          column: "owner_id",
          whereSql: "s.owner_type = 'conversation'",
        },
        {
          table: "llm_for_zotero_conversation_registry",
          column: "legacy_conversation_key",
        },
        {
          table: "llm_for_zotero_conversation_search_index",
          column: "legacy_conversation_key",
        },
        { table: "llm_for_zotero_conversation_cleanup_jobs" },
        { table: "llm_for_zotero_pending_deletions" },
        { table: "llm_for_zotero_agent_trace_exports" },
        { table: "llm_for_zotero_agent_trace_file_cleanup" },
        {
          table: "llm_for_zotero_conversation_fork_links",
          column: "source_conversation_key",
        },
        {
          table: "llm_for_zotero_conversation_fork_links",
          column: "target_conversation_key",
        },
      ],
    });
    let migratedKeyRemaps: ConversationKeyRemap[] = [];
    if (!conversationIDTransitionAlreadyApplied) {
      migratedKeyRemaps = await migrateSharedGlobalDefaultConversationKey();
    }
    await runConversationSchemaMigrationOnce(
      CONVERSATION_KEY_LEDGER_MIGRATION_ID,
      "Reserve every existing upstream conversation key permanently and initialize the monotonic allocator.",
      async () => {
        await seedConversationKeyLedgerFromCatalogs([
          {
            table: GLOBAL_CONVERSATIONS_TABLE,
            system: "upstream",
            kind: "global",
          },
          {
            table: PAPER_CONVERSATIONS_TABLE,
            system: "upstream",
            kind: "paper",
          },
        ]);
      },
    );
    await seedConversationKeyLedgerFromCatalogs([
      {
        table: GLOBAL_CONVERSATIONS_TABLE,
        system: "upstream",
        kind: "global",
      },
      {
        table: PAPER_CONVERSATIONS_TABLE,
        system: "upstream",
        kind: "paper",
      },
    ]);
    for (const remap of migratedKeyRemaps) {
      if (remap.preserveLegacyRows) continue;
      await rekeyConversationOwnedRowsInTransaction(
        remap.legacyKey,
        remap.targetKey,
      );
    }
    await seedConversationKeyLedgerFromTombstones();
    await retireOrphanedConversationLedgerEntries({
      system: "upstream",
      kind: "global",
      catalogTables: [GLOBAL_CONVERSATIONS_TABLE, PAPER_CONVERSATIONS_TABLE],
      atomically,
    });
    await retireOrphanedConversationLedgerEntries({
      system: "upstream",
      kind: "paper",
      catalogTables: [GLOBAL_CONVERSATIONS_TABLE, PAPER_CONVERSATIONS_TABLE],
      atomically,
    });
    await initializeConversationKeyCounterInTransaction({
      system: "upstream",
      kind: "paper",
      start: PAPER_CONVERSATION_KEY_BASE,
      endExclusive: GLOBAL_CONVERSATION_KEY_BASE,
    });
    await initializeConversationKeyCounterInTransaction({
      system: "upstream",
      kind: "global",
      start: UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
      endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
    });
    await runConversationSchemaMigrationOnce(
      noteChatMigrationID("upstream"),
      NOTE_CHAT_MIGRATION_DESCRIPTION,
      migrateUpstreamNoteChatsInTransaction,
    );
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
       SET conversation_instance_id = COALESCE(
         (SELECT g.conversation_instance_id
          FROM ${GLOBAL_CONVERSATIONS_TABLE} g
          WHERE g.conversation_key = ${CHAT_MESSAGES_TABLE}.conversation_key),
         (SELECT p.conversation_instance_id
          FROM ${PAPER_CONVERSATIONS_TABLE} p
          WHERE p.conversation_key = ${CHAT_MESSAGES_TABLE}.conversation_key)
       )
       WHERE conversation_instance_id IS NULL
          OR TRIM(conversation_instance_id) = ''`,
    );
    await installConversationKeyLedgerCatalogTriggers([
      GLOBAL_CONVERSATIONS_TABLE,
      PAPER_CONVERSATIONS_TABLE,
    ]);
    await installConversationKeyLedgerMessageTriggers({
      messageTable: CHAT_MESSAGES_TABLE,
    });
  };
  await runConversationStoreStartupSchema({
    storeID: "upstream",
    schemaRevision: CHAT_STORE_STARTUP_SCHEMA_REVISION,
    migrationIDs: CHAT_STORE_STARTUP_MIGRATION_IDS,
    body: applyStartupSchema,
  });
  await cleanupLeakedWebchatGhostTitlesOnce();
  await sweepWebchatSessionConversations();
}

const WEBCHAT_GHOST_TITLE_CLEANUP_MIGRATION_ID =
  "webchat-ghost-title-cleanup-v1";

/**
 * One-time repair for catalogs written before webchat sessions were flagged:
 * webchat sends used to stamp their first message onto a draft row's title
 * while never persisting any messages, leaving titled ghost conversations in
 * the history list. Only the leaked title is cleared — the row survives as a
 * blank draft so no user-created conversation can ever be destroyed here.
 */
async function cleanupLeakedWebchatGhostTitlesOnce(): Promise<void> {
  try {
    await runConversationSchemaMigrationOnce(
      WEBCHAT_GHOST_TITLE_CLEANUP_MIGRATION_ID,
      "Clear titles leaked onto message-less draft rows by pre-flag webchat sends.",
      async () => {
        const refreshKeys: number[] = [];
        for (const tableName of [
          PAPER_CONVERSATIONS_TABLE,
          GLOBAL_CONVERSATIONS_TABLE,
        ]) {
          const ghostWhereSql = `COALESCE(TRIM(${tableName}.title), '') <> ''
             AND COALESCE(${tableName}.user_turn_count, 0) = 0
             AND NOT EXISTS (
               SELECT 1
               FROM ${CHAT_MESSAGES_TABLE} m0
               WHERE ${messageJoinCondition("m0", tableName)}
             )`;
          const rows = (await Zotero.DB.queryAsync(
            `SELECT conversation_key AS conversationKey,
                    title
             FROM ${tableName}
             WHERE ${ghostWhereSql}`,
          )) as
            | Array<{ conversationKey?: unknown; title?: unknown }>
            | undefined;
          const cleared: Array<{ key: number; title: string }> = [];
          for (const row of rows || []) {
            const key = normalizeConversationKey(Number(row.conversationKey));
            if (!key) continue;
            cleared.push({
              key,
              title: typeof row.title === "string" ? row.title : "",
            });
          }
          if (!cleared.length) continue;
          await Zotero.DB.queryAsync(
            `UPDATE ${tableName}
             SET title = NULL
             WHERE ${ghostWhereSql}`,
          );
          // Log every cleared title verbatim: this UPDATE cannot distinguish a
          // webchat-leaked title from a hand-renamed empty draft, so the old
          // value must at least be recoverable from the debug log.
          for (const entry of cleared) {
            logConversationStoreWarning(
              `Cleared leaked webchat title from message-less conversation ${entry.key}: "${entry.title}"`,
            );
          }
          refreshKeys.push(...cleared.map((entry) => entry.key));
        }
        for (const key of refreshKeys) {
          await refreshUpstreamConversationSearchIndex(key);
        }
      },
    );
  } catch (err) {
    logConversationStoreWarning(
      `Failed to clear leaked webchat ghost titles: ${String(err)}`,
    );
  }
}

/**
 * Webchat sessions are ephemeral by design: their transcripts live on the
 * provider site and the local catalog row exists only to anchor the panel
 * while the session is active. Rows still flagged at startup belong to
 * finished sessions, so they are removed before any panel can restore them.
 * A flagged row that somehow owns persisted messages is adopted (flag
 * cleared) instead of deleted — the sweep must never destroy transcripts.
 */
async function sweepWebchatSessionConversations(): Promise<void> {
  const sweepTable = async (tableName: string, kind: "global" | "paper") => {
    const rows = (await Zotero.DB.queryAsync(
      `SELECT conversation_key AS conversationKey,
              conversation_id AS conversationID,
              conversation_instance_id AS instanceID,
              EXISTS (
                SELECT 1
                FROM ${CHAT_MESSAGES_TABLE} m0
                WHERE ${messageJoinCondition("m0", tableName)}
              ) AS hasMessages
       FROM ${tableName}
       WHERE COALESCE(${tableName}.webchat_session, 0) = 1`,
    )) as
      | Array<{
          conversationKey?: unknown;
          conversationID?: unknown;
          instanceID?: unknown;
          hasMessages?: unknown;
        }>
      | undefined;
    for (const row of rows || []) {
      const conversationKey = normalizeConversationKey(
        Number(row.conversationKey),
      );
      if (!conversationKey) continue;
      if (Number(row.hasMessages)) {
        await Zotero.DB.queryAsync(
          `UPDATE ${tableName}
           SET webchat_session = 0
           WHERE conversation_key = ?`,
          [conversationKey],
        );
        await refreshUpstreamConversationSearchIndex(conversationKey);
        logConversationStoreWarning(
          `Adopted webchat session ${conversationKey} instead of sweeping it; the row owns persisted messages.`,
        );
        continue;
      }
      const instanceID =
        typeof row.instanceID === "string" ? row.instanceID.trim() : "";
      const conversationID =
        typeof row.conversationID === "string" ? row.conversationID.trim() : "";
      if (!instanceID || !conversationID) continue;
      try {
        await deleteUpstreamConversationLocalRows(conversationKey, kind, {
          instanceID,
          conversationID,
        });
      } catch (error) {
        // One malformed/locked ephemeral row must not prevent the rest of the
        // startup sweep from adopting or deleting other sessions.  The row
        // remains visible only to this maintenance pass and is retried on the
        // next startup after the underlying local failure is repaired.
        logConversationStoreWarning(
          `Failed to sweep webchat session ${conversationKey}: ${String(error)}`,
        );
      }
    }
  };
  try {
    await sweepTable(PAPER_CONVERSATIONS_TABLE, "paper");
    await sweepTable(GLOBAL_CONVERSATIONS_TABLE, "global");
  } catch (err) {
    logConversationStoreWarning(
      `Failed to sweep webchat session conversations: ${String(err)}`,
    );
  }
}

/**
 * Every message of a conversation as text, oldest first, before
 * `beforeTimestamp` when given (buildStoredMessageTextsQuery).
 */
export async function loadConversationTexts(
  conversationKey: number,
  beforeTimestamp?: number,
): Promise<StoredMessageText[]> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey))
    return [];
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);
  const before = beforeTimestamp !== undefined;
  const rows = (await Zotero.DB.queryAsync(
    buildStoredMessageTextsQuery({
      tableName: CHAT_MESSAGES_TABLE,
      whereSql: selector.whereSql,
      before,
    }),
    [...selector.params, ...(before ? [beforeTimestamp] : [])],
  )) as Array<Record<string, unknown>> | undefined;
  return readStoredMessageTexts(rows);
}

export async function loadConversation(
  conversationKey: number,
  limit: number,
): Promise<StoredChatMessage[]> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey))
    return [];

  const normalizedLimit = normalizeLimit(limit, 200);
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);
  return loadUpstreamMessageRows(
    selector.whereSql,
    selector.params,
    normalizedLimit,
  );
}

/**
 * The newest `limit` rows a condition selects, as stored messages, oldest
 * first.
 */
async function loadUpstreamMessageRows(
  whereSql: string,
  params: unknown[],
  limit: number,
): Promise<StoredChatMessage[]> {
  const rows = (await Zotero.DB.queryAsync(
    buildLatestStoredMessagesQuery({
      tableName: CHAT_MESSAGES_TABLE,
      selectColumnsSql: CHAT_MESSAGE_SELECT_COLUMNS_SQL,
      whereSql,
    }),
    [...params, limit],
  )) as Array<{ rowsJson?: unknown }> | undefined;
  type UpstreamMessageRow = {
    role: unknown;
    id?: unknown;
    text: unknown;
    timestamp: unknown;
    selectedText?: unknown;
    runMode?: unknown;
    agentRunId?: unknown;
    documentId?: unknown;
    selectedTextContextsJson?: unknown;
    selectedTextsJson?: unknown;
    selectedTextSourcesJson?: unknown;
    selectedTextPaperContextsJson?: unknown;
    selectedTextNoteContextsJson?: unknown;
    forcedSkillIdsJson?: unknown;
    paperContextsJson?: unknown;
    pdfPaperContextsJson?: unknown;
    fullTextPaperContextsJson?: unknown;
    citationPaperContextsJson?: unknown;
    quoteCitationsJson?: unknown;
    collectionContextsJson?: unknown;
    tagContextsJson?: unknown;
    attachedConversationsJson?: unknown;
    screenshotImages?: unknown;
    attachmentsJson?: unknown;
    modelAttachmentsJson?: unknown;
    generatedImagesJson?: unknown;
    figureRecipesJson?: unknown;
    modelName?: unknown;
    modelEntryId?: unknown;
    modelProviderLabel?: unknown;
    interrupted?: unknown;
    completionStatus?: unknown;
    completionReason?: unknown;
    webchatRunState?: unknown;
    webchatCompletionReason?: unknown;
    reasoningSummary?: unknown;
    reasoningDetails?: unknown;
    contextTokens?: unknown;
    contextWindow?: unknown;
  };

  if (!rows?.length) return [];

  const messages: StoredChatMessage[] = [];
  for (const found of storedMessageRows(rows)) {
    // A long chat with pictures takes hundreds of milliseconds to convert.
    await yieldWhenBusy();
    const row = found as UpstreamMessageRow;
    const role =
      row.role === "assistant"
        ? "assistant"
        : row.role === "user"
          ? "user"
          : null;
    if (!role) continue;

    const timestamp = Number(row.timestamp);
    let selectedTexts: string[] | undefined;
    if (typeof row.selectedTextsJson === "string" && row.selectedTextsJson) {
      try {
        const parsed = JSON.parse(row.selectedTextsJson) as unknown;
        if (Array.isArray(parsed)) {
          const normalized = parsed.filter(
            (entry): entry is string =>
              typeof entry === "string" && Boolean(entry.trim()),
          );
          if (normalized.length) {
            selectedTexts = normalized;
          }
        }
      } catch (_err) {
        selectedTexts = undefined;
      }
    }
    let selectedTextSources: SelectedTextSource[] | undefined;
    if (
      typeof row.selectedTextSourcesJson === "string" &&
      row.selectedTextSourcesJson
    ) {
      try {
        const parsed = JSON.parse(row.selectedTextSourcesJson) as unknown;
        if (Array.isArray(parsed)) {
          selectedTextSources = parsed.map((entry) =>
            normalizeSelectedTextSource(entry),
          );
        }
      } catch (_err) {
        selectedTextSources = undefined;
      }
    }
    const normalizedTexts = selectedTexts?.length
      ? selectedTexts
      : typeof row.selectedText === "string" && row.selectedText.trim()
        ? [row.selectedText]
        : [];
    let selectedTextPaperContexts: (PaperContextRef | undefined)[] | undefined;
    if (
      typeof row.selectedTextPaperContextsJson === "string" &&
      row.selectedTextPaperContextsJson
    ) {
      try {
        const parsed = JSON.parse(row.selectedTextPaperContextsJson) as unknown;
        const normalized = normalizeSelectedTextPaperContexts(
          parsed,
          normalizedTexts.length,
        );
        if (normalized.some((entry) => Boolean(entry))) {
          selectedTextPaperContexts = normalized;
        }
      } catch (_err) {
        selectedTextPaperContexts = undefined;
      }
    }
    let selectedTextNoteContexts: (NoteContextRef | undefined)[] | undefined;
    if (
      typeof row.selectedTextNoteContextsJson === "string" &&
      row.selectedTextNoteContextsJson
    ) {
      try {
        const parsed = JSON.parse(row.selectedTextNoteContextsJson) as unknown;
        const normalized = normalizeSelectedTextNoteContexts(
          parsed,
          normalizedTexts.length,
        );
        if (normalized.some((entry) => Boolean(entry))) {
          selectedTextNoteContexts = normalized;
        }
      } catch (_err) {
        selectedTextNoteContexts = undefined;
      }
    }
    let selectedTextContextsJson: unknown;
    if (
      typeof row.selectedTextContextsJson === "string" &&
      row.selectedTextContextsJson
    ) {
      try {
        selectedTextContextsJson = JSON.parse(row.selectedTextContextsJson);
      } catch (_err) {
        selectedTextContextsJson = undefined;
      }
    }
    const selectedTextContexts = synthesizeSelectedTextContexts({
      selectedTextContexts: selectedTextContextsJson,
      selectedTexts: normalizedTexts,
      legacySelectedText: row.selectedText,
      selectedTextSources,
      selectedTextPaperContexts,
      selectedTextNoteContexts,
    });
    let paperContexts: PaperContextRef[] | undefined;
    if (typeof row.paperContextsJson === "string" && row.paperContextsJson) {
      try {
        const parsed = JSON.parse(row.paperContextsJson) as unknown;
        const normalized = normalizePaperContextRefs(parsed);
        if (normalized.length) {
          paperContexts = normalized;
        }
      } catch (_err) {
        paperContexts = undefined;
      }
    }
    let fullTextPaperContexts: PaperContextRef[] | undefined;
    let pdfPaperContexts: PaperContextRef[] | undefined;
    if (
      typeof row.pdfPaperContextsJson === "string" &&
      row.pdfPaperContextsJson
    ) {
      try {
        const normalized = normalizePaperContextRefs(
          JSON.parse(row.pdfPaperContextsJson) as unknown,
        ).map((context) => ({
          ...context,
          contentSourceMode: "pdf" as const,
        }));
        if (normalized.length) pdfPaperContexts = normalized;
      } catch (_err) {
        pdfPaperContexts = undefined;
      }
    }
    if (
      typeof row.fullTextPaperContextsJson === "string" &&
      row.fullTextPaperContextsJson
    ) {
      try {
        const parsed = JSON.parse(row.fullTextPaperContextsJson) as unknown;
        const normalized = normalizePaperContextRefs(parsed);
        if (normalized.length) {
          fullTextPaperContexts = normalized;
        }
      } catch (_err) {
        fullTextPaperContexts = undefined;
      }
    }
    let citationPaperContexts: PaperContextRef[] | undefined;
    if (
      typeof row.citationPaperContextsJson === "string" &&
      row.citationPaperContextsJson
    ) {
      try {
        const parsed = JSON.parse(row.citationPaperContextsJson) as unknown;
        const normalized = normalizePaperContextRefs(parsed);
        if (normalized.length) {
          citationPaperContexts = normalized;
        }
      } catch (_err) {
        citationPaperContexts = undefined;
      }
    }
    let quoteCitations: QuoteCitation[] | undefined;
    if (typeof row.quoteCitationsJson === "string" && row.quoteCitationsJson) {
      try {
        const parsed = JSON.parse(row.quoteCitationsJson) as unknown;
        const normalized = restoreQuoteSourceFileStates(
          parsed,
          normalizeQuoteCitations(parsed),
        );
        if (normalized.length) {
          quoteCitations = normalized;
        }
      } catch (_err) {
        quoteCitations = undefined;
      }
    }
    let selectedCollectionContexts: CollectionContextRef[] | undefined;
    if (
      typeof row.collectionContextsJson === "string" &&
      row.collectionContextsJson
    ) {
      try {
        const parsed = JSON.parse(row.collectionContextsJson) as unknown;
        const normalized = normalizeCollectionContextRefs(parsed);
        if (normalized.length) {
          selectedCollectionContexts = normalized;
        }
      } catch (_err) {
        selectedCollectionContexts = undefined;
      }
    }
    let selectedTagContexts: TagContextRef[] | undefined;
    if (typeof row.tagContextsJson === "string" && row.tagContextsJson) {
      try {
        const parsed = JSON.parse(row.tagContextsJson) as unknown;
        const normalized = normalizeTagContextRefs(parsed);
        if (normalized.length) {
          selectedTagContexts = normalized;
        }
      } catch (_err) {
        selectedTagContexts = undefined;
      }
    }
    let attachedConversations: AttachedConversationRef[] | undefined;
    if (
      typeof row.attachedConversationsJson === "string" &&
      row.attachedConversationsJson
    ) {
      try {
        const parsed = JSON.parse(row.attachedConversationsJson) as unknown;
        const normalized = normalizeAttachedConversationRefs(parsed);
        if (normalized.length) {
          attachedConversations = normalized;
        }
      } catch (_err) {
        attachedConversations = undefined;
      }
    }
    let screenshotImages: string[] | undefined;
    if (typeof row.screenshotImages === "string" && row.screenshotImages) {
      try {
        const parsed = JSON.parse(row.screenshotImages) as unknown;
        if (Array.isArray(parsed)) {
          const normalized = parsed.filter(
            (entry): entry is string =>
              typeof entry === "string" && Boolean(entry.trim()),
          );
          if (normalized.length) {
            screenshotImages = normalized;
          }
        }
      } catch (_err) {
        screenshotImages = undefined;
      }
    }
    let attachments = parseStoredAttachmentsJson(row.attachmentsJson);
    const modelAttachments = parseStoredAttachmentsJson(
      row.modelAttachmentsJson,
      { preserveEmpty: true },
    );
    let generatedImages: GeneratedChatImage[] | undefined;
    if (
      typeof row.generatedImagesJson === "string" &&
      row.generatedImagesJson
    ) {
      try {
        const normalized = normalizeGeneratedChatImages(
          JSON.parse(row.generatedImagesJson) as unknown,
        );
        if (normalized.length) generatedImages = normalized;
      } catch (_err) {
        generatedImages = undefined;
      }
    }
    let figureRecipes: AnswerFigureRecipe[] | undefined;
    if (typeof row.figureRecipesJson === "string" && row.figureRecipesJson) {
      try {
        const normalized = normalizeAnswerFigureRecipes(
          JSON.parse(row.figureRecipesJson) as unknown,
        );
        if (normalized.length) figureRecipes = normalized;
      } catch (_err) {
        figureRecipes = undefined;
      }
    }
    if (!attachments?.length && screenshotImages?.length) {
      attachments = screenshotImages.map((url, index) => ({
        id: `legacy-screenshot-${index + 1}`,
        name: `Screenshot ${index + 1}.png`,
        mimeType: "image/png",
        sizeBytes: 0,
        category: "image" as const,
        imageDataUrl: url,
      }));
    }
    const forcedSkillIds = parseForcedSkillIdsJson(row.forcedSkillIdsJson);
    messages.push({
      id:
        Number.isFinite(Number(row.id)) && Number(row.id) > 0
          ? Math.floor(Number(row.id))
          : undefined,
      role,
      text: typeof row.text === "string" ? row.text : "",
      timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
      runMode:
        row.runMode === "agent"
          ? "agent"
          : row.runMode === "chat"
            ? "chat"
            : undefined,
      agentRunId:
        typeof row.agentRunId === "string" && row.agentRunId.trim()
          ? row.agentRunId.trim()
          : undefined,
      documentId:
        typeof row.documentId === "string" && row.documentId.trim()
          ? row.documentId.trim()
          : undefined,
      selectedText:
        selectedTextContexts[0]?.text ||
        (typeof row.selectedText === "string" ? row.selectedText : undefined),
      selectedTextContexts: selectedTextContexts.length
        ? selectedTextContexts
        : undefined,
      selectedTexts: selectedTextContexts.length
        ? selectedTextContexts.map((context) => context.text)
        : undefined,
      selectedTextSources: selectedTextContexts.length
        ? selectedTextContexts.map((context) => context.source)
        : undefined,
      selectedTextPaperContexts: selectedTextContexts.length
        ? selectedTextContexts.map((context) => context.paperContext)
        : undefined,
      selectedTextNoteContexts: selectedTextContexts.length
        ? selectedTextContexts.map((context) => context.noteContext)
        : undefined,
      forcedSkillIds:
        role === "user" && forcedSkillIds.length ? forcedSkillIds : undefined,
      paperContexts,
      pdfPaperContexts,
      fullTextPaperContexts,
      citationPaperContexts,
      quoteCitations,
      selectedCollectionContexts,
      selectedTagContexts,
      attachedConversations,
      screenshotImages,
      attachments,
      modelAttachments,
      generatedImages,
      figureRecipes,
      modelName: typeof row.modelName === "string" ? row.modelName : undefined,
      modelEntryId:
        typeof row.modelEntryId === "string" ? row.modelEntryId : undefined,
      modelProviderLabel:
        typeof row.modelProviderLabel === "string"
          ? row.modelProviderLabel
          : undefined,
      interrupted: Number(row.interrupted) === 1 ? true : undefined,
      completionStatus:
        row.completionStatus === "complete" ||
        row.completionStatus === "incomplete" ||
        row.completionStatus === "blocked"
          ? row.completionStatus
          : undefined,
      completionReason:
        row.completionReason === "output_limit" ||
        row.completionReason === "context_limit" ||
        row.completionReason === "provider_pause" ||
        row.completionReason === "safety" ||
        row.completionReason === "refusal" ||
        row.completionReason === "malformed_tool_call" ||
        row.completionReason === "other"
          ? row.completionReason
          : undefined,
      webchatRunState:
        row.webchatRunState === "done" ||
        row.webchatRunState === "incomplete" ||
        row.webchatRunState === "error"
          ? row.webchatRunState
          : undefined,
      webchatCompletionReason:
        row.webchatCompletionReason === "settled" ||
        row.webchatCompletionReason === "forced_cancel" ||
        row.webchatCompletionReason === "timeout" ||
        row.webchatCompletionReason === "error"
          ? row.webchatCompletionReason
          : undefined,
      reasoningSummary:
        typeof row.reasoningSummary === "string"
          ? row.reasoningSummary
          : undefined,
      reasoningDetails:
        typeof row.reasoningDetails === "string"
          ? row.reasoningDetails
          : undefined,
      contextTokens: Number.isFinite(Number(row.contextTokens))
        ? Math.floor(Number(row.contextTokens))
        : undefined,
      contextWindow: Number.isFinite(Number(row.contextWindow))
        ? Math.floor(Number(row.contextWindow))
        : undefined,
      ...readMessageSyncFields(row as Record<string, unknown>),
    });
  }

  return messages;
}

export async function forkUpstreamConversationMessages(params: {
  sourceConversationKey: number;
  sourceInstanceID?: string;
  sourceConversationID?: string;
  targetConversationKey: number;
  throughAssistantTimestamp: number;
  timestampBase?: number;
}): Promise<ForkConversationMessagesResult> {
  const result = await copyConversationMessagesThroughAssistantAnchor(
    {
      tableName: CHAT_MESSAGES_TABLE,
      copyColumns: CHAT_MESSAGE_COPY_COLUMNS,
      isValidConversationKey: isUpstreamStoreConversationKey,
      resolveSourceSelector: resolveRepairingMessageConversationSelector,
      resolveTargetConversationID: resolveRegisteredConversationID,
      resolveTargetInstanceID: resolveRegisteredConversationInstanceID,
      assertSourceConversationLive: assertUpstreamForkSourceLive,
      refreshCatalogSummary: refreshUpstreamConversationCatalogSummary,
      refreshSearchIndex: refreshUpstreamConversationSearchIndex,
    },
    params,
  );
  notifyConversationCatalogChanged("turns", params.targetConversationKey);
  return result;
}

type UpstreamAppendIdentity = Awaited<
  ReturnType<typeof resolveUpstreamAppendIdentity>
>;

/** Inserts one message row; runs inside the caller's transaction. */
async function insertUpstreamMessageRowInTransaction(
  normalizedKey: number,
  message: StoredChatMessage,
  appendIdentity: UpstreamAppendIdentity,
  fields: MessageSyncFields,
): Promise<void> {
  const timestamp = Number(message.timestamp);
  const selectedTextContexts = synthesizeSelectedTextContexts({
    selectedTextContexts: message.selectedTextContexts,
    selectedTexts: message.selectedTexts,
    legacySelectedText: message.selectedText,
    selectedTextSources: message.selectedTextSources,
    selectedTextPaperContexts: message.selectedTextPaperContexts,
    selectedTextNoteContexts: message.selectedTextNoteContexts,
  });
  const selectedTexts = selectedTextContexts.map((context) => context.text);
  const selectedTextSources = selectedTextContexts.map(
    (context) => context.source,
  );
  const selectedTextPaperContexts = selectedTextContexts.map(
    (context) => context.paperContext,
  );
  const selectedTextNoteContexts = selectedTextContexts.map(
    (context) => context.noteContext,
  );
  const paperContexts = normalizePaperContextRefs(message.paperContexts);
  const pdfPaperContexts = normalizePaperContextRefs(
    message.pdfPaperContexts,
  ).map((context) => ({ ...context, contentSourceMode: "pdf" as const }));
  const fullTextPaperContexts = normalizePaperContextRefs(
    message.fullTextPaperContexts,
  );
  const citationPaperContexts = normalizePaperContextRefs(
    message.citationPaperContexts,
  );
  const quoteCitations = normalizeQuoteCitations(message.quoteCitations);
  const selectedCollectionContexts = normalizeCollectionContextRefs(
    message.selectedCollectionContexts,
  );
  const selectedTagContexts = normalizeTagContextRefs(
    message.selectedTagContexts,
  );
  const attachedConversations = normalizeAttachedConversationRefs(
    message.attachedConversations,
  );
  const screenshotImages = Array.isArray(message.screenshotImages)
    ? message.screenshotImages.filter((entry) => Boolean(entry))
    : [];
  const attachments = normalizeStoredAttachments(message.attachments);
  const hasExplicitModelAttachments = Object.prototype.hasOwnProperty.call(
    message,
    "modelAttachments",
  );
  const modelAttachments = normalizeStoredAttachments(message.modelAttachments);
  const generatedImages = normalizeGeneratedChatImages(message.generatedImages);
  const figureRecipes = normalizeAnswerFigureRecipes(message.figureRecipes);
  const conversationID = appendIdentity.conversationID;
  if (appendIdentity.ledgerAvailable) {
    const catalogTable = isUpstreamPaperConversationKey(normalizedKey)
      ? PAPER_CONVERSATIONS_TABLE
      : GLOBAL_CONVERSATIONS_TABLE;
    const catalogRows = (await Zotero.DB.queryAsync(
      `SELECT conversation_id AS conversationID
         FROM ${catalogTable}
         WHERE conversation_key = ?
           AND conversation_instance_id = ?
         LIMIT 1`,
      [normalizedKey, appendIdentity.instanceID],
    )) as Array<{ conversationID?: unknown }> | undefined;
    if (!catalogRows?.length) {
      throw new ConversationRetiredError(
        normalizedKey,
        appendIdentity.instanceID || "",
      );
    }
  }
  const identityAvailable =
    appendIdentity.ledgerAvailable || Boolean(appendIdentity.instanceID);
  const identityColumn = identityAvailable ? ", conversation_instance_id" : "";
  const identityPlaceholder = identityAvailable ? ", ?" : "";
  await Zotero.DB.queryAsync(
    `INSERT INTO ${CHAT_MESSAGES_TABLE}
        (conversation_id, conversation_key, role, text, timestamp, run_mode, agent_run_id, selected_text, selected_text_contexts_json, selected_texts_json, selected_text_sources_json, selected_text_paper_contexts_json, selected_text_note_contexts_json, forced_skill_ids_json, paper_contexts_json, pdf_paper_contexts_json, full_text_paper_contexts_json, citation_paper_contexts_json, quote_citations_json, collection_contexts_json, tag_contexts_json, attached_conversations_json, screenshot_images, attachments_json, model_attachments_json, generated_images_json, figure_recipes_json, model_name, model_entry_id, model_provider_label, interrupted, completion_status, completion_reason, webchat_run_state, webchat_completion_reason, reasoning_summary, reasoning_details, context_tokens, context_window, document_id, sync_id, parent_sync_id, order_at, edit_stamp${identityColumn})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${identityPlaceholder})`,
    [
      conversationID,
      normalizedKey,
      message.role,
      message.text,
      Number.isFinite(timestamp) ? Math.floor(timestamp) : Date.now(),
      message.runMode || null,
      message.agentRunId || null,
      selectedTexts[0] || message.selectedText || null,
      selectedTextContexts.length ? JSON.stringify(selectedTextContexts) : null,
      selectedTexts.length ? JSON.stringify(selectedTexts) : null,
      selectedTextSources.length ? JSON.stringify(selectedTextSources) : null,
      selectedTextPaperContexts.some((entry) => Boolean(entry))
        ? JSON.stringify(selectedTextPaperContexts)
        : null,
      selectedTextNoteContexts.some((entry) => Boolean(entry))
        ? JSON.stringify(selectedTextNoteContexts)
        : null,
      message.role === "user"
        ? serializeForcedSkillIds(message.forcedSkillIds)
        : null,
      paperContexts.length ? JSON.stringify(paperContexts) : null,
      pdfPaperContexts.length ? JSON.stringify(pdfPaperContexts) : null,
      fullTextPaperContexts.length
        ? JSON.stringify(fullTextPaperContexts)
        : null,
      citationPaperContexts.length
        ? JSON.stringify(citationPaperContexts)
        : null,
      quoteCitations.length ? JSON.stringify(quoteCitations) : null,
      selectedCollectionContexts.length
        ? JSON.stringify(selectedCollectionContexts)
        : null,
      selectedTagContexts.length ? JSON.stringify(selectedTagContexts) : null,
      attachedConversations.length
        ? JSON.stringify(attachedConversations)
        : null,
      screenshotImages.length ? JSON.stringify(screenshotImages) : null,
      attachments.length ? JSON.stringify(attachments) : null,
      hasExplicitModelAttachments ? JSON.stringify(modelAttachments) : null,
      generatedImages.length ? JSON.stringify(generatedImages) : null,
      figureRecipes.length ? JSON.stringify(figureRecipes) : null,
      message.modelName || null,
      message.modelEntryId || null,
      message.modelProviderLabel || null,
      message.interrupted ? 1 : null,
      message.completionStatus || null,
      message.completionReason || null,
      message.webchatRunState || null,
      message.webchatCompletionReason || null,
      message.reasoningSummary || null,
      message.reasoningDetails || null,
      Number.isFinite(Number(message.contextTokens))
        ? Math.floor(Number(message.contextTokens))
        : null,
      Number.isFinite(Number(message.contextWindow))
        ? Math.floor(Number(message.contextWindow))
        : null,
      message.documentId || message.planDocumentId || null,
      fields.syncId,
      fields.parentSyncId || null,
      fields.orderAt,
      fields.editStamp,
      ...(identityAvailable ? [appendIdentity.instanceID] : []),
    ],
  );
}

/** What every message write ends with, inside its transaction. */
async function finishUpstreamMessageWriteInTransaction(
  normalizedKey: number,
): Promise<void> {
  // Adoption: once a real message is persisted into a webchat-flagged row
  // (the user exited webchat mode and kept chatting in the draft), the row
  // is a normal conversation and must become visible in history again.
  await Zotero.DB.queryAsync(
    `UPDATE ${
      isUpstreamPaperConversationKey(normalizedKey)
        ? PAPER_CONVERSATIONS_TABLE
        : GLOBAL_CONVERSATIONS_TABLE
    }
       SET webchat_session = 0
       WHERE conversation_key = ?
         AND COALESCE(webchat_session, 0) = 1`,
    [normalizedKey],
  );
  await refreshUpstreamConversationCatalogSummary(normalizedKey);
}

export async function appendMessage(
  conversationKey: number,
  message: StoredChatMessage,
  instanceID?: string,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) return;
  if (pendingDeletionStore.isConversationPendingDeletion(normalizedKey)) {
    throw new Error(
      `Conversation ${normalizedKey} is frozen by a pending deletion`,
    );
  }
  const timestamp = Number(message.timestamp);
  const appendIdentity = await resolveUpstreamAppendIdentity(
    normalizedKey,
    instanceID,
  );
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);
  // The database fence is the authority on retirement; translate its abort so
  // callers keep the typed error the removed pre-check used to raise.
  await withRetiredKeyErrorMapping(
    normalizedKey,
    appendIdentity.instanceID || "",
    () =>
      Zotero.DB.executeTransaction(async () => {
        const fields = await messageSyncFieldsForAppend({
          tableName: CHAT_MESSAGES_TABLE,
          selector,
          timestamp: Number.isFinite(timestamp)
            ? Math.floor(timestamp)
            : Date.now(),
        });
        await insertUpstreamMessageRowInTransaction(
          normalizedKey,
          message,
          appendIdentity,
          fields,
        );
        await finishUpstreamMessageWriteInTransaction(normalizedKey);
      }),
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

/**
 * Writes messages of another computer into a chat as sync decided, in one
 * transaction: the rows named by `removeSyncIds` go, the given messages are
 * stored with their own ID, order and stamp (a changed message is removed
 * and stored again), and `inTransaction` (sync's own bookkeeping) runs
 * before the commit. A crash leaves the chat as it was before or after,
 * never half written.
 */
export async function writeSyncedMessages(
  conversationKey: number,
  params: SyncedMessagesBatch<StoredChatMessage>,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) return;
  if (pendingDeletionStore.isConversationPendingDeletion(normalizedKey)) {
    throw new Error(
      `Conversation ${normalizedKey} is frozen by a pending deletion`,
    );
  }
  const appendIdentity = await resolveUpstreamAppendIdentity(
    normalizedKey,
    params.instanceID,
  );
  const selector = await resolveRepairingMessageConversationSelector(
    normalizedKey,
    { destructive: true },
  );
  await withRetiredKeyErrorMapping(
    normalizedKey,
    appendIdentity.instanceID || "",
    () =>
      Zotero.DB.executeTransaction(async () => {
        await deleteMessagesBySyncIdInTransaction(
          CHAT_MESSAGES_TABLE,
          selector,
          params.removeSyncIds,
        );
        await recordSyncedRemovalsInTransaction(
          "upstream",
          normalizedKey,
          params,
        );
        for (const { message, fields } of params.messages) {
          await insertUpstreamMessageRowInTransaction(
            normalizedKey,
            message,
            appendIdentity,
            fields,
          );
        }
        await finishUpstreamMessageWriteInTransaction(normalizedKey);
        await params.inTransaction?.();
      }),
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

export type {
  UpdateLatestAssistantMessageOptions,
  UpdateLatestUserMessageOptions,
};

/**
 * Rewrite the conversation's latest user row, or, with
 * `options.expectedTimestamp`, the user row stored at that timestamp.
 * Returns false when nothing was written: the key is not an upstream key,
 * or no user row has the expected timestamp.
 */
export async function updateLatestUserMessage(
  conversationKey: number,
  message: Pick<
    StoredChatMessage,
    | "text"
    | "timestamp"
    | "runMode"
    | "agentRunId"
    | "selectedText"
    | "selectedTextContexts"
    | "selectedTexts"
    | "selectedTextSources"
    | "selectedTextPaperContexts"
    | "selectedTextNoteContexts"
    | "forcedSkillIds"
    | "paperContexts"
    | "pdfPaperContexts"
    | "fullTextPaperContexts"
    | "citationPaperContexts"
    | "selectedCollectionContexts"
    | "selectedTagContexts"
    | "attachedConversations"
    | "screenshotImages"
    | "attachments"
    | "modelAttachments"
    | "generatedImages"
    | "modelName"
    | "modelEntryId"
    | "modelProviderLabel"
  >,
  options: UpdateLatestUserMessageOptions = {},
): Promise<boolean> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) {
    return false;
  }
  const userRowFilter = latestUserRowFilter(options);

  const timestamp = Number(message.timestamp);
  const selectedTextContexts = synthesizeSelectedTextContexts({
    selectedTextContexts: message.selectedTextContexts,
    selectedTexts: message.selectedTexts,
    legacySelectedText: message.selectedText,
    selectedTextSources: message.selectedTextSources,
    selectedTextPaperContexts: message.selectedTextPaperContexts,
    selectedTextNoteContexts: message.selectedTextNoteContexts,
  });
  const selectedTexts = selectedTextContexts.map((context) => context.text);
  const selectedTextSources = selectedTextContexts.map(
    (context) => context.source,
  );
  const selectedTextPaperContexts = selectedTextContexts.map(
    (context) => context.paperContext,
  );
  const selectedTextNoteContexts = selectedTextContexts.map(
    (context) => context.noteContext,
  );
  const paperContexts = normalizePaperContextRefs(message.paperContexts);
  const pdfPaperContexts = normalizePaperContextRefs(
    message.pdfPaperContexts,
  ).map((context) => ({ ...context, contentSourceMode: "pdf" as const }));
  const fullTextPaperContexts = normalizePaperContextRefs(
    message.fullTextPaperContexts,
  );
  const citationPaperContexts = normalizePaperContextRefs(
    message.citationPaperContexts,
  );
  const selectedCollectionContexts = normalizeCollectionContextRefs(
    message.selectedCollectionContexts,
  );
  const selectedTagContexts = normalizeTagContextRefs(
    message.selectedTagContexts,
  );
  const attachedConversations = normalizeAttachedConversationRefs(
    message.attachedConversations,
  );
  const screenshotImages = Array.isArray(message.screenshotImages)
    ? message.screenshotImages.filter((entry) => Boolean(entry))
    : [];
  const attachments = normalizeStoredAttachments(message.attachments);
  const hasExplicitModelAttachments = Object.prototype.hasOwnProperty.call(
    message,
    "modelAttachments",
  );
  const modelAttachments = normalizeStoredAttachments(message.modelAttachments);
  const generatedImages = normalizeGeneratedChatImages(message.generatedImages);
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);

  let matched = true;
  await Zotero.DB.executeTransaction(async () => {
    if (userRowFilter.exact) {
      const rows = (await Zotero.DB.queryAsync(
        buildUserRowExistsQuery({
          tableName: CHAT_MESSAGES_TABLE,
          whereSql: selector.whereSql,
          filterSql: userRowFilter.sql,
        }),
        [...selector.params, ...userRowFilter.params],
      )) as unknown[] | undefined;
      matched = Boolean(rows?.length);
      if (!matched) return;
    }
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
       SET ${EDIT_STAMP_SET_SQL},
           text = ?,
           timestamp = ?,
           run_mode = ?,
           agent_run_id = ?,
           selected_text = ?,
           selected_text_contexts_json = ?,
           selected_texts_json = ?,
           selected_text_sources_json = ?,
           selected_text_paper_contexts_json = ?,
           selected_text_note_contexts_json = ?,
           forced_skill_ids_json = ?,
           paper_contexts_json = ?,
           pdf_paper_contexts_json = ?,
           full_text_paper_contexts_json = ?,
           citation_paper_contexts_json = ?,
           collection_contexts_json = ?,
           tag_contexts_json = ?,
           attached_conversations_json = ?,
           screenshot_images = ?,
           attachments_json = ?,
           model_attachments_json = ?,
           generated_images_json = ?,
           model_name = ?,
           model_entry_id = ?,
           model_provider_label = ?
       WHERE id = (
         SELECT id
         FROM ${CHAT_MESSAGES_TABLE}
         WHERE ${selector.whereSql} AND role = 'user'${userRowFilter.sql}
         ORDER BY order_at DESC, id DESC
         LIMIT 1
       )`,
      [
        Date.now(),
        message.text || "",
        Number.isFinite(timestamp) ? Math.floor(timestamp) : Date.now(),
        message.runMode || null,
        message.agentRunId || null,
        selectedTexts[0] || message.selectedText || null,
        selectedTextContexts.length
          ? JSON.stringify(selectedTextContexts)
          : null,
        selectedTexts.length ? JSON.stringify(selectedTexts) : null,
        selectedTextSources.length ? JSON.stringify(selectedTextSources) : null,
        selectedTextPaperContexts.some((entry) => Boolean(entry))
          ? JSON.stringify(selectedTextPaperContexts)
          : null,
        selectedTextNoteContexts.some((entry) => Boolean(entry))
          ? JSON.stringify(selectedTextNoteContexts)
          : null,
        serializeForcedSkillIds(message.forcedSkillIds),
        paperContexts.length ? JSON.stringify(paperContexts) : null,
        pdfPaperContexts.length ? JSON.stringify(pdfPaperContexts) : null,
        fullTextPaperContexts.length
          ? JSON.stringify(fullTextPaperContexts)
          : null,
        citationPaperContexts.length
          ? JSON.stringify(citationPaperContexts)
          : null,
        selectedCollectionContexts.length
          ? JSON.stringify(selectedCollectionContexts)
          : null,
        selectedTagContexts.length ? JSON.stringify(selectedTagContexts) : null,
        attachedConversations.length
          ? JSON.stringify(attachedConversations)
          : null,
        screenshotImages.length ? JSON.stringify(screenshotImages) : null,
        attachments.length ? JSON.stringify(attachments) : null,
        hasExplicitModelAttachments ? JSON.stringify(modelAttachments) : null,
        generatedImages.length ? JSON.stringify(generatedImages) : null,
        message.modelName || null,
        message.modelEntryId || null,
        message.modelProviderLabel || null,
        ...selector.params,
        ...userRowFilter.params,
      ],
    );
    await refreshUpstreamConversationCatalogSummary(normalizedKey);
  });
  if (!matched) return false;
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
  return true;
}

/**
 * Rewrite the conversation's latest assistant row, or, with
 * `options.expectedTimestamp`, the assistant row stored at that timestamp.
 * Returns false when nothing was written: the key is not an upstream key,
 * or no assistant row has the expected timestamp.
 */
export async function updateLatestAssistantMessage(
  conversationKey: number,
  message: Pick<
    StoredChatMessage,
    | "text"
    | "timestamp"
    | "runMode"
    | "agentRunId"
    | "documentId"
    | "planDocumentId"
    | "modelName"
    | "modelEntryId"
    | "modelProviderLabel"
    | "interrupted"
    | "completionStatus"
    | "completionReason"
    | "webchatRunState"
    | "webchatCompletionReason"
    | "reasoningSummary"
    | "reasoningDetails"
    | "compactMarker"
    | "contextTokens"
    | "contextWindow"
    | "quoteCitations"
    | "generatedImages"
    | "figureRecipes"
  >,
  options: UpdateLatestAssistantMessageOptions = {},
): Promise<boolean> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey))
    return false;
  const rowFilter = latestUserRowFilter(options);

  const timestamp = Number(message.timestamp);
  const quoteCitations = normalizeQuoteCitations(message.quoteCitations);
  const generatedImages = normalizeGeneratedChatImages(message.generatedImages);
  const figureRecipes = normalizeAnswerFigureRecipes(message.figureRecipes);
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);
  let matched = true;
  await Zotero.DB.executeTransaction(async () => {
    if (rowFilter.exact) {
      const rows = (await Zotero.DB.queryAsync(
        buildUserRowExistsQuery({
          tableName: CHAT_MESSAGES_TABLE,
          whereSql: selector.whereSql,
          filterSql: rowFilter.sql,
          role: "assistant",
        }),
        [...selector.params, ...rowFilter.params],
      )) as unknown[] | undefined;
      matched = Boolean(rows?.length);
      if (!matched) return;
    }
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE}
       SET ${EDIT_STAMP_SET_SQL},
           text = ?,
           timestamp = ?,
           run_mode = ?,
           agent_run_id = ?,
           document_id = ?,
           model_name = ?,
           model_entry_id = ?,
           model_provider_label = ?,
           interrupted = ?,
           completion_status = ?,
           completion_reason = ?,
           webchat_run_state = ?,
           webchat_completion_reason = ?,
           reasoning_summary = ?,
           reasoning_details = ?,
           quote_citations_json = ?,
           generated_images_json = ?,
           figure_recipes_json = ?,
           context_tokens = ?,
           context_window = ?
       WHERE id = (
         SELECT id
         FROM ${CHAT_MESSAGES_TABLE}
         WHERE ${selector.whereSql} AND role = 'assistant'${rowFilter.sql}
         ORDER BY order_at DESC, id DESC
         LIMIT 1
       )`,
      [
        Date.now(),
        message.text || "",
        Number.isFinite(timestamp) ? Math.floor(timestamp) : Date.now(),
        message.runMode || null,
        message.agentRunId || null,
        message.documentId || message.planDocumentId || null,
        message.modelName || null,
        message.modelEntryId || null,
        message.modelProviderLabel || null,
        message.interrupted ? 1 : null,
        message.completionStatus || null,
        message.completionReason || null,
        message.webchatRunState || null,
        message.webchatCompletionReason || null,
        message.reasoningSummary || null,
        message.reasoningDetails || null,
        quoteCitations.length ? JSON.stringify(quoteCitations) : null,
        generatedImages.length ? JSON.stringify(generatedImages) : null,
        figureRecipes.length ? JSON.stringify(figureRecipes) : null,
        Number.isFinite(Number(message.contextTokens))
          ? Math.floor(Number(message.contextTokens))
          : null,
        Number.isFinite(Number(message.contextWindow))
          ? Math.floor(Number(message.contextWindow))
          : null,
        ...selector.params,
        ...rowFilter.params,
      ],
    );
    await refreshUpstreamConversationCatalogSummary(normalizedKey);
  });
  if (!matched) return false;
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
  return true;
}

/**
 * Save quote locations that the display gate verified into one stored
 * assistant row. Only `quote_citations_json` of the row at `target.timestamp`
 * (and `target.messageId`, when known) changes; the records the writes do not
 * name, every other column, and the catalog stay as they were. Returns false
 * when nothing was written: no single matching row, no matching record, or
 * the same values already stored.
 */
export async function updateAssistantMessageQuoteLocations(
  conversationKey: number,
  target: { timestamp: number; messageId?: number },
  writes: readonly QuoteLocationWrite[],
): Promise<boolean> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey))
    return false;
  const timestamp = Number(target.timestamp);
  if (!Number.isFinite(timestamp) || !writes.length) return false;
  const messageId = Math.floor(Number(target.messageId));
  const idFilter = Number.isFinite(messageId) && messageId > 0;
  const selector =
    await resolveRepairingMessageConversationSelector(normalizedKey);
  let written = false;
  await Zotero.DB.executeTransaction(async () => {
    const rows = (await Zotero.DB.queryAsync(
      `SELECT id, quote_citations_json AS quoteCitationsJson
       FROM ${CHAT_MESSAGES_TABLE}
       WHERE ${selector.whereSql} AND role = 'assistant' AND timestamp = ?${
         idFilter ? " AND id = ?" : ""
       }
       LIMIT 2`,
      [
        ...selector.params,
        Math.floor(timestamp),
        ...(idFilter ? [messageId] : []),
      ],
    )) as Array<{ id: unknown; quoteCitationsJson: unknown }> | undefined;
    // Two rows at one timestamp cannot be told apart without the row id.
    if (rows?.length !== 1) return;
    const nextJson = mergeQuoteLocationWritesIntoStoredJson(
      rows[0].quoteCitationsJson,
      writes,
    );
    if (nextJson === null) return;
    await Zotero.DB.queryAsync(
      `UPDATE ${CHAT_MESSAGES_TABLE} SET quote_citations_json = ? WHERE id = ?`,
      [nextJson, rows[0].id],
    );
    written = true;
  });
  return written;
}

export async function clearConversation(
  conversationKey: number,
  identity?: { instanceID?: string; conversationID?: string },
  onBeforeCommit?: () => Promise<void>,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) return;

  const catalogTable = isUpstreamPaperConversationKey(normalizedKey)
    ? PAPER_CONVERSATIONS_TABLE
    : GLOBAL_CONVERSATIONS_TABLE;
  const catalogIdentityClause = identity?.instanceID
    ? `AND conversation_instance_id = ?`
    : "";
  const catalogIdentityParams = identity?.instanceID
    ? [identity.instanceID]
    : [];
  const messageIdentityClause = identity?.instanceID
    ? `AND EXISTS (
         SELECT 1
         FROM ${catalogTable} c
         WHERE c.conversation_key = ?
           ${catalogIdentityClause.replaceAll(
             "conversation_instance_id",
             "c.conversation_instance_id",
           )}
       )`
    : "";
  const messageIdentityParams = identity?.instanceID
    ? [normalizedKey, ...catalogIdentityParams]
    : [];

  const selector = await resolveRepairingMessageConversationSelector(
    normalizedKey,
    {
      destructive: true,
    },
  );
  // Remove the old indexed body in the same transaction as the clear.  The
  // post-commit refresh is best-effort, but it must never leave cleared text
  // searchable if that refresh is interrupted or the database is transiently
  // unavailable.
  const searchIndexReady = await initConversationSearchIndexStore();
  await Zotero.DB.executeTransaction(async () => {
    if (identity?.instanceID) {
      const witnessRows = (await Zotero.DB.queryAsync(
        `SELECT 1 AS present
         FROM ${catalogTable}
         WHERE conversation_key = ?
           ${catalogIdentityClause}
         LIMIT 1`,
        [normalizedKey, ...catalogIdentityParams],
      )) as Array<{ present?: unknown }> | undefined;
      if (!witnessRows?.length) {
        throw new Error(
          `Refused to clear upstream conversation ${normalizedKey}: catalog identity changed`,
        );
      }
    }
    // Clearing is the user's deletion of every message.
    await recordUserDeletionOfRowsInTransaction({
      store: "upstream",
      conversationKey: normalizedKey,
      messagesTable: CHAT_MESSAGES_TABLE,
      selector,
      rowsSql: "",
      rowsParams: [],
    });
    await Zotero.DB.queryAsync(
      `DELETE FROM ${CHAT_MESSAGES_TABLE}
       WHERE ${selector.whereSql}
         ${messageIdentityClause}`,
      [...selector.params, ...messageIdentityParams],
    );
    await refreshUpstreamConversationCatalogSummary(normalizedKey);
    if (searchIndexReady) {
      await deleteConversationSearchIndexRowInTransaction({
        system: "upstream",
        conversationKey: normalizedKey,
      });
    }
    await onBeforeCommit?.();
  });
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

export async function deleteTurnMessages(
  reason: TurnDeletionReason,
  conversationKey: number,
  userTimestamp: number,
  assistantTimestamp: number,
  userMessageID?: number,
  assistantMessageID?: number,
  onBeforeCommit?: TurnDeletionBeforeCommit,
): Promise<void> {
  await deleteConversationTurnMessages(
    UPSTREAM_LOCAL_ROW_STORE,
    reason,
    conversationKey,
    userTimestamp,
    assistantTimestamp,
    userMessageID,
    assistantMessageID,
    onBeforeCommit,
  );
  notifyConversationCatalogChanged("turns", conversationKey);
}

export async function pruneConversation(
  conversationKey: number,
  keep: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) return;

  const normalizedKeep = Number.isFinite(keep) ? Math.floor(keep) : 200;
  if (normalizedKeep <= 0) {
    await clearConversation(normalizedKey);
    return;
  }

  const selector = await resolveRepairingMessageConversationSelector(
    normalizedKey,
    {
      destructive: true,
    },
  );
  // What the limit trims stays part of the chat for sync (carried, see
  // messageRemovals.ts): read as stored messages before the transaction, and
  // only those rows are deleted.
  const trimmed = await loadUpstreamMessageRows(
    `${selector.whereSql}
     AND id IN (
       SELECT id
       FROM ${CHAT_MESSAGES_TABLE}
       WHERE ${selector.whereSql}
       ORDER BY ${storedMessageDisplayOrderSql({ direction: "desc" })}
       LIMIT -1 OFFSET ?
     )`,
    [...selector.params, ...selector.params, normalizedKeep],
    Number.MAX_SAFE_INTEGER,
  );
  const searchIndexReady = await initConversationSearchIndexStore();
  await Zotero.DB.executeTransaction(async () => {
    await carryTrimmedMessagesInTransaction("upstream", normalizedKey, trimmed);
    await deleteMessageRowsByIdInTransaction(
      CHAT_MESSAGES_TABLE,
      selector,
      trimmed,
    );
    await refreshUpstreamConversationCatalogSummary(normalizedKey);
    if (searchIndexReady) {
      await deleteConversationSearchIndexRowInTransaction({
        system: "upstream",
        conversationKey: normalizedKey,
      });
    }
  });
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

type GlobalConversationSummaryRow = {
  conversationID?: unknown;
  conversationKey?: unknown;
  libraryID?: unknown;
  createdAt?: unknown;
  title?: unknown;
  lastActivityAt?: unknown;
  userTurnCount?: unknown;
  webchatSession?: unknown;
};

function toGlobalConversationSummary(
  row: GlobalConversationSummaryRow,
): GlobalConversationSummary | null {
  const conversationKey = normalizeConversationKey(Number(row.conversationKey));
  const libraryID = normalizeLibraryID(Number(row.libraryID));
  const createdAt = Number(row.createdAt);
  const lastActivityAt = Number(row.lastActivityAt);
  const userTurnCount = Number(row.userTurnCount);
  if (!conversationKey || !libraryID || !Number.isFinite(createdAt)) {
    return null;
  }
  return {
    conversationID:
      typeof row.conversationID === "string" && row.conversationID.trim()
        ? row.conversationID.trim()
        : buildUpstreamConversationID({
            conversationKey,
            kind: "global",
            libraryID,
          }),
    conversationKey,
    libraryID,
    createdAt: Math.floor(createdAt),
    title:
      typeof row.title === "string" && row.title.trim()
        ? row.title.trim()
        : undefined,
    lastActivityAt: Number.isFinite(lastActivityAt)
      ? Math.floor(lastActivityAt)
      : Math.floor(createdAt),
    userTurnCount: Number.isFinite(userTurnCount)
      ? Math.max(0, Math.floor(userTurnCount))
      : 0,
    ...(Number(row.webchatSession) === 1 ? { webchatSession: true } : {}),
  };
}

type PaperConversationSummaryRow = {
  conversationID?: unknown;
  conversationKey?: unknown;
  libraryID?: unknown;
  paperItemID?: unknown;
  sessionVersion?: unknown;
  createdAt?: unknown;
  title?: unknown;
  lastActivityAt?: unknown;
  userTurnCount?: unknown;
  webchatSession?: unknown;
};

function toPaperConversationSummary(
  row: PaperConversationSummaryRow,
): PaperConversationSummary | null {
  const conversationKey = normalizeConversationKey(Number(row.conversationKey));
  const libraryID = normalizeLibraryID(Number(row.libraryID));
  const paperItemID = normalizePaperItemID(Number(row.paperItemID));
  const sessionVersion = normalizeSessionVersion(Number(row.sessionVersion));
  const createdAt = Number(row.createdAt);
  const lastActivityAt = Number(row.lastActivityAt);
  const userTurnCount = Number(row.userTurnCount);
  if (
    !conversationKey ||
    !libraryID ||
    !paperItemID ||
    !sessionVersion ||
    !Number.isFinite(createdAt)
  ) {
    return null;
  }
  return {
    conversationID:
      typeof row.conversationID === "string" && row.conversationID.trim()
        ? row.conversationID.trim()
        : buildUpstreamConversationID({
            conversationKey,
            kind: "paper",
            libraryID,
            paperItemID,
          }),
    conversationKey,
    libraryID,
    paperItemID,
    sessionVersion,
    createdAt: Math.floor(createdAt),
    title:
      typeof row.title === "string" && row.title.trim()
        ? row.title.trim()
        : undefined,
    lastActivityAt: Number.isFinite(lastActivityAt)
      ? Math.floor(lastActivityAt)
      : Math.floor(createdAt),
    userTurnCount: Number.isFinite(userTurnCount)
      ? Math.max(0, Math.floor(userTurnCount))
      : 0,
    ...(Number(row.webchatSession) === 1 ? { webchatSession: true } : {}),
  };
}

export async function ensurePaperV1Conversation(
  libraryID: number,
  paperItemID: number,
): Promise<PaperConversationSummary | null> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedPaperItemID = normalizePaperItemID(paperItemID);
  if (!normalizedLibraryID || !normalizedPaperItemID) return null;
  await initConversationKeyLedgerStore();
  const rows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey
     FROM ${PAPER_CONVERSATIONS_TABLE}
     WHERE library_id = ?
       AND paper_item_id = ?
       AND session_version = 1
     ORDER BY created_at ASC, conversation_key ASC
     LIMIT 1`,
    [normalizedLibraryID, normalizedPaperItemID],
  )) as Array<{ conversationKey?: unknown }> | undefined;
  const existingKey = normalizeConversationKey(
    Number(rows?.[0]?.conversationKey),
  );
  if (existingKey) {
    const existingLedger = await getConversationKeyLedgerEntry(existingKey);
    if (!existingLedger?.retiredAt) {
      return await getPaperConversation(existingKey);
    }
    // The historical item-ID key is permanently retired.  Keep the old
    // catalog witness immutable and allocate a fresh paper instance instead
    // of returning it to the new-chat/navigation path.
  }
  // The historical paper item ID is only a preferred key for a never-issued
  // conversation.  A key ledger row means that number has already belonged to
  // an instance (live or retired), so a keyless history/restore request must
  // allocate through the monotonic range instead of racing the active-scope
  // provisioner into creating a duplicate deterministic row.
  const defaultLedger = await getConversationKeyLedgerEntry(
    normalizedPaperItemID,
  );
  return await createPaperConversation(
    normalizedLibraryID,
    normalizedPaperItemID,
    defaultLedger ? {} : { conversationKey: normalizedPaperItemID },
  );
}

export async function createPaperConversation(
  libraryID: number,
  paperItemID: number,
  options: { webchatSession?: boolean; conversationKey?: number } = {},
): Promise<PaperConversationSummary | null> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedPaperItemID = normalizePaperItemID(paperItemID);
  if (!normalizedLibraryID || !normalizedPaperItemID) return null;
  await initConversationKeyLedgerStore();
  const created = await runChatStoreTransaction(async () => {
    const nextVersion = await findLowestMissingUpstreamPaperSessionVersion(
      normalizedPaperItemID,
      options.webchatSession ? 2 : 1,
    );
    const createdAt = Date.now();
    const preferredKey = normalizeConversationKey(options.conversationKey || 0);
    if (
      preferredKey &&
      (!isConversationKeyForKind("upstream", "paper", preferredKey) ||
        // The reserved band holds never-persisted side-chat keys only.
        isEphemeralConversationKey(preferredKey))
    ) {
      throw new Error(
        "Preferred upstream paper conversation key is outside its range",
      );
    }
    const allocated = preferredKey
      ? {
          conversationKey: preferredKey,
          instanceID: generateConversationInstanceID(),
          conversationID: buildUpstreamConversationID({
            conversationKey: preferredKey,
            kind: "paper",
            libraryID: normalizedLibraryID,
            paperItemID: normalizedPaperItemID,
          }),
        }
      : await allocateConversationKeyInTransaction({
          range: {
            system: "upstream",
            kind: "paper",
            start: PAPER_CONVERSATION_KEY_BASE,
            endExclusive: GLOBAL_CONVERSATION_KEY_BASE,
          },
          libraryID: normalizedLibraryID,
          paperItemID: normalizedPaperItemID,
          issuedAt: createdAt,
        });
    if (preferredKey) {
      await ensureConversationKeyLedgerEntryInTransaction({
        conversationKey: preferredKey,
        instanceID: allocated.instanceID,
        conversationID: allocated.conversationID,
        system: "upstream",
        kind: "paper",
        profileSignature: getCurrentProfileSignature(),
        libraryID: normalizedLibraryID,
        paperItemID: normalizedPaperItemID,
        issuedAt: createdAt,
      });
    }
    const nextConversationKey = allocated.conversationKey;
    // The allocator uses a temporary identity while it reserves the key.
    // Once the immutable key is known, bind the canonical conversation ID
    // before any catalog or registry row is written.
    const conversationID = buildUpstreamConversationID({
      conversationKey: nextConversationKey,
      kind: "paper",
      libraryID: normalizedLibraryID,
      paperItemID: normalizedPaperItemID,
    });
    if (!preferredKey) {
      await updateConversationKeyLedgerConversationIDInTransaction({
        conversationKey: nextConversationKey,
        instanceID: allocated.instanceID,
        conversationID,
      });
    }
    await Zotero.DB.queryAsync(
      `INSERT INTO ${PAPER_CONVERSATIONS_TABLE}
        (conversation_id, conversation_instance_id, conversation_key, library_id, paper_item_id, session_version, created_at, last_activity_at, user_turn_count, first_user_title, title, webchat_session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
      [
        conversationID,
        allocated.instanceID,
        nextConversationKey,
        normalizedLibraryID,
        normalizedPaperItemID,
        nextVersion,
        createdAt,
        createdAt,
        options.webchatSession ? 1 : 0,
      ],
    );
    await registerConversationScope(
      {
        conversationID,
        instanceID: allocated.instanceID,
        conversationKey: nextConversationKey,
        system: "upstream",
        kind: "paper",
        libraryID: normalizedLibraryID,
        paperItemID: normalizedPaperItemID,
        createdAt,
        updatedAt: createdAt,
      },
      { inTransaction: true },
    );
    return await getPaperConversation(nextConversationKey);
  });
  if (created) {
    notifyConversationCatalogChanged("created", created.conversationKey);
  }
  return created;
}

export async function listPaperConversations(
  libraryID: number,
  paperItemID: number,
  limit: number | null,
  includeEmpty = true,
  order: ConversationCatalogOrder = "recent",
): Promise<PaperConversationSummary[]> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedPaperItemID = normalizePaperItemID(paperItemID);
  if (!normalizedLibraryID || !normalizedPaperItemID) return [];
  const normalizedLimit = normalizeOptionalLimit(limit);
  const params: unknown[] = [normalizedLibraryID, normalizedPaperItemID];
  if (normalizedLimit) params.push(normalizedLimit);

  const rows = (await Zotero.DB.queryAsync(
    `SELECT pc.conversation_id AS conversationID,
            pc.conversation_key AS conversationKey,
            pc.library_id AS libraryID,
            pc.paper_item_id AS paperItemID,
            pc.session_version AS sessionVersion,
            pc.created_at AS createdAt,
            COALESCE(NULLIF(TRIM(pc.title), ''), NULLIF(TRIM(pc.first_user_title), '')) AS title,
            COALESCE(pc.last_activity_at, pc.created_at) AS lastActivityAt,
            COALESCE(pc.user_turn_count, 0) AS userTurnCount,
            COALESCE(pc.webchat_session, 0) AS webchatSession
     FROM ${PAPER_CONVERSATIONS_TABLE} pc
     WHERE pc.library_id = ?
       AND pc.paper_item_id = ?
       AND COALESCE(pc.webchat_session, 0) = 0
       ${includeEmpty ? "" : "AND COALESCE(pc.user_turn_count, 0) > 0"}
     ORDER BY ${order === "created" ? "COALESCE(pc.created_at, pc.last_activity_at)" : "lastActivityAt"} DESC, pc.conversation_key DESC
     ${normalizedLimit ? "LIMIT ?" : ""}`,
    params,
  )) as PaperConversationSummaryRow[] | undefined;

  if (!rows?.length) return [];
  const out: PaperConversationSummary[] = [];
  for (const row of rows) {
    const normalized = toPaperConversationSummary(row);
    if (!normalized) continue;
    out.push(normalized);
  }
  return out;
}

/** How many chats listPaperConversations would list with no limit. */
export async function countPaperConversations(
  libraryID: number,
  paperItemID: number,
  includeEmpty = true,
): Promise<number> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedPaperItemID = normalizePaperItemID(paperItemID);
  if (!normalizedLibraryID || !normalizedPaperItemID) return 0;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT COUNT(*) AS total
     FROM ${PAPER_CONVERSATIONS_TABLE} pc
     WHERE pc.library_id = ?
       AND pc.paper_item_id = ?
       AND COALESCE(pc.webchat_session, 0) = 0
       ${includeEmpty ? "" : "AND COALESCE(pc.user_turn_count, 0) > 0"}`,
    [normalizedLibraryID, normalizedPaperItemID],
  )) as Array<{ total?: unknown }> | undefined;
  return Math.max(0, Math.floor(Number(rows?.[0]?.total) || 0));
}

/**
 * How many chats listAllPaperConversationsByLibrary would list with no
 * limit.
 */
export async function countAllPaperConversationsByLibrary(
  libraryID: number,
): Promise<number> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  if (!normalizedLibraryID) return 0;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT COUNT(*) AS total
     FROM ${PAPER_CONVERSATIONS_TABLE} pc
     WHERE pc.library_id = ?
       AND COALESCE(pc.webchat_session, 0) = 0
       AND COALESCE(pc.user_turn_count, 0) > 0`,
    [normalizedLibraryID],
  )) as Array<{ total?: unknown }> | undefined;
  return Math.max(0, Math.floor(Number(rows?.[0]?.total) || 0));
}

/**
 * List all paper conversations across all papers for a given library.
 * Unlike listPaperConversations, this does NOT filter by paperItemID.
 */
export async function listAllPaperConversationsByLibrary(
  libraryID: number,
  limit: number | null,
): Promise<PaperConversationSummary[]> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  if (!normalizedLibraryID) return [];
  const normalizedLimit = normalizeOptionalLimit(limit);
  const params: unknown[] = [normalizedLibraryID];
  if (normalizedLimit) params.push(normalizedLimit);

  const rows = (await Zotero.DB.queryAsync(
    `SELECT pc.conversation_id AS conversationID,
            pc.conversation_key AS conversationKey,
            pc.library_id AS libraryID,
            pc.paper_item_id AS paperItemID,
            pc.session_version AS sessionVersion,
            pc.created_at AS createdAt,
            COALESCE(NULLIF(TRIM(pc.title), ''), NULLIF(TRIM(pc.first_user_title), '')) AS title,
            COALESCE(pc.last_activity_at, pc.created_at) AS lastActivityAt,
            COALESCE(pc.user_turn_count, 0) AS userTurnCount,
            COALESCE(pc.webchat_session, 0) AS webchatSession
     FROM ${PAPER_CONVERSATIONS_TABLE} pc
     WHERE pc.library_id = ?
       AND COALESCE(pc.webchat_session, 0) = 0
       AND COALESCE(pc.user_turn_count, 0) > 0
     ORDER BY lastActivityAt DESC, pc.conversation_key DESC
     ${normalizedLimit ? "LIMIT ?" : ""}`,
    params,
  )) as PaperConversationSummaryRow[] | undefined;

  if (!rows?.length) return [];
  const out: PaperConversationSummary[] = [];
  for (const row of rows) {
    const normalized = toPaperConversationSummary(row);
    if (!normalized) continue;
    out.push(normalized);
  }
  return out;
}

export async function getPaperConversation(
  conversationKey: number,
): Promise<PaperConversationSummary | null> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamPaperConversationKey(normalizedKey))
    return null;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT pc.conversation_id AS conversationID,
            pc.conversation_key AS conversationKey,
            pc.library_id AS libraryID,
            pc.paper_item_id AS paperItemID,
            pc.session_version AS sessionVersion,
            pc.created_at AS createdAt,
            COALESCE(NULLIF(TRIM(pc.title), ''), NULLIF(TRIM(pc.first_user_title), '')) AS title,
            COALESCE(pc.last_activity_at, pc.created_at) AS lastActivityAt,
            COALESCE(pc.user_turn_count, 0) AS userTurnCount,
            COALESCE(pc.webchat_session, 0) AS webchatSession
     FROM ${PAPER_CONVERSATIONS_TABLE} pc
     WHERE pc.conversation_key = ?
     LIMIT 1`,
    [normalizedKey],
  )) as PaperConversationSummaryRow[] | undefined;
  if (!rows?.length) return null;
  return toPaperConversationSummary(rows[0]);
}

/**
 * Most recent webchat session row for a paper, if one exists. Webchat rows
 * are excluded from every normal listing, so mode entry needs a dedicated
 * lookup to reuse its session row instead of accumulating one per entry.
 */
export async function findWebchatSessionPaperConversationKey(
  libraryID: number,
  paperItemID: number,
): Promise<number | null> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedPaperItemID = normalizePaperItemID(paperItemID);
  if (!normalizedLibraryID || !normalizedPaperItemID) return null;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT conversation_key AS conversationKey
     FROM ${PAPER_CONVERSATIONS_TABLE}
     WHERE library_id = ?
       AND paper_item_id = ?
       AND COALESCE(webchat_session, 0) = 1
     ORDER BY COALESCE(last_activity_at, created_at) DESC, conversation_key DESC
     LIMIT 1`,
    [normalizedLibraryID, normalizedPaperItemID],
  )) as Array<{ conversationKey?: unknown }> | undefined;
  const key = normalizeConversationKey(Number(rows?.[0]?.conversationKey));
  return key || null;
}

export async function deletePaperConversation(
  conversationKey: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamPaperConversationKey(normalizedKey)) return;
  await Zotero.DB.queryAsync(
    `DELETE FROM ${PAPER_CONVERSATIONS_TABLE}
     WHERE conversation_key = ?`,
    [normalizedKey],
  );
  await deleteUpstreamConversationSearchIndex(normalizedKey);
  // Legacy pre-ledger deletion path: cascade the usage ledger here too, so no
  // entry point can leave usage rows for a conversation the user deleted.
  await deleteUsageEventsForConversation(normalizedKey);
  notifyConversationCatalogChanged("deleted", normalizedKey);
}

export async function touchEmptyPaperConversation(
  conversationKey: number,
  timestamp = Date.now(),
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamPaperConversationKey(normalizedKey)) return;
  const normalizedTimestamp = Number.isFinite(timestamp)
    ? Math.floor(timestamp)
    : Date.now();
  const selector = await resolveRepairingMessageConversationSelector(
    normalizedKey,
    {
      destructive: true,
    },
  );
  await Zotero.DB.queryAsync(
    `UPDATE ${PAPER_CONVERSATIONS_TABLE}
     SET created_at = ?,
         last_activity_at = ?
     WHERE conversation_key = ?
       AND NOT EXISTS (
         SELECT 1
         FROM ${CHAT_MESSAGES_TABLE}
         WHERE ${selector.whereSql}
           AND role = 'user'
    )`,
    [
      normalizedTimestamp,
      normalizedTimestamp,
      normalizedKey,
      ...selector.params,
    ],
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

/**
 * Ensure a global conversation row exists in the DB for the given key.
 * Uses INSERT OR IGNORE so it's safe to call repeatedly.
 */
export async function ensureGlobalConversationExists(
  libraryID: number,
  conversationKey: number,
): Promise<boolean> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (
    !normalizedLibraryID ||
    !normalizedKey ||
    !isUpstreamGlobalConversationKey(normalizedKey)
  ) {
    return false;
  }
  const existing = await getGlobalConversation(normalizedKey);
  if (existing) {
    if (normalizeLibraryID(existing.libraryID) !== normalizedLibraryID) {
      logConversationStoreWarning(
        `Refused to ensure global conversation ${normalizedKey} for library ${normalizedLibraryID}; catalog row belongs to library ${existing.libraryID}.`,
      );
      return false;
    }
    return await repairRegisteredConversationScope({
      conversationID: existing.conversationID,
      conversationKey: normalizedKey,
      system: "upstream",
      kind: "global",
      libraryID: normalizedLibraryID,
      createdAt: existing.createdAt,
      updatedAt: existing.lastActivityAt,
      title: existing.title,
    });
  }
  // An explicit key is a lookup identity, never a creation request. Creating
  // a missing key here would allow a stale history read or callback to
  // resurrect a retired conversation. New conversations must use
  // createGlobalConversation(), which allocates a permanently fresh key.
  return false;
}

export async function createGlobalConversation(
  libraryID: number,
  options: { webchatSession?: boolean; conversationKey?: number } = {},
): Promise<number> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  if (!normalizedLibraryID) return 0;

  await initConversationKeyLedgerStore();
  const createdAt = Date.now();
  const createdKey = await runChatStoreTransaction(async () => {
    const preferredKey = normalizeConversationKey(options.conversationKey || 0);
    if (
      preferredKey &&
      (!isConversationKeyForKind("upstream", "global", preferredKey) ||
        // The reserved band holds never-persisted side-chat keys only.
        isEphemeralConversationKey(preferredKey))
    ) {
      throw new Error(
        "Preferred upstream global conversation key is outside its range",
      );
    }
    const allocated = preferredKey
      ? {
          conversationKey: preferredKey,
          instanceID: generateConversationInstanceID(),
          conversationID: buildUpstreamConversationID({
            conversationKey: preferredKey,
            kind: "global",
            libraryID: normalizedLibraryID,
          }),
        }
      : await allocateConversationKeyInTransaction({
          range: {
            system: "upstream",
            kind: "global",
            start: UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
            endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
          },
          libraryID: normalizedLibraryID,
          issuedAt: createdAt,
        });
    if (preferredKey) {
      await ensureConversationKeyLedgerEntryInTransaction({
        conversationKey: preferredKey,
        instanceID: allocated.instanceID,
        conversationID: allocated.conversationID,
        system: "upstream",
        kind: "global",
        profileSignature: getCurrentProfileSignature(),
        libraryID: normalizedLibraryID,
        issuedAt: createdAt,
      });
    }
    const nextConversationKey = allocated.conversationKey;
    const conversationID = buildUpstreamConversationID({
      conversationKey: nextConversationKey,
      kind: "global",
      libraryID: normalizedLibraryID,
    });
    if (!preferredKey) {
      await updateConversationKeyLedgerConversationIDInTransaction({
        conversationKey: nextConversationKey,
        instanceID: allocated.instanceID,
        conversationID,
      });
    }
    await Zotero.DB.queryAsync(
      `INSERT INTO ${GLOBAL_CONVERSATIONS_TABLE}
        (conversation_id, conversation_instance_id, conversation_key, library_id, created_at, last_activity_at, user_turn_count, first_user_title, title, webchat_session)
       VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
      [
        conversationID,
        allocated.instanceID,
        nextConversationKey,
        normalizedLibraryID,
        createdAt,
        createdAt,
        options.webchatSession ? 1 : 0,
      ],
    );
    await registerConversationScope(
      {
        conversationID,
        instanceID: allocated.instanceID,
        conversationKey: nextConversationKey,
        system: "upstream",
        kind: "global",
        libraryID: normalizedLibraryID,
        createdAt,
        updatedAt: createdAt,
      },
      { inTransaction: true },
    );
    return nextConversationKey;
  });
  if (createdKey) notifyConversationCatalogChanged("created", createdKey);
  return createdKey;
}

export async function listGlobalConversations(
  libraryID: number,
  limit: number | null,
  includeEmpty = false,
  order: ConversationCatalogOrder = "recent",
): Promise<GlobalConversationSummary[]> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  if (!normalizedLibraryID) return [];
  const normalizedLimit = normalizeOptionalLimit(limit);
  const params: unknown[] = [
    normalizedLibraryID,
    GLOBAL_CONVERSATION_KEY_BASE,
    UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
  ];
  if (normalizedLimit) params.push(normalizedLimit);

  const rows = (await Zotero.DB.queryAsync(
    `SELECT gc.conversation_id AS conversationID,
            gc.conversation_key AS conversationKey,
            gc.library_id AS libraryID,
            gc.created_at AS createdAt,
            COALESCE(NULLIF(TRIM(gc.title), ''), NULLIF(TRIM(gc.first_user_title), '')) AS title,
            COALESCE(gc.last_activity_at, gc.created_at) AS lastActivityAt,
            COALESCE(gc.user_turn_count, 0) AS userTurnCount,
            COALESCE(gc.webchat_session, 0) AS webchatSession
     FROM ${GLOBAL_CONVERSATIONS_TABLE} gc
     WHERE gc.library_id = ?
       AND gc.conversation_key >= ?
       AND gc.conversation_key < ?
       AND COALESCE(gc.webchat_session, 0) = 0
       ${includeEmpty ? "" : "AND COALESCE(gc.user_turn_count, 0) > 0"}
     ORDER BY ${order === "created" ? "COALESCE(gc.created_at, gc.last_activity_at)" : "lastActivityAt"} DESC, gc.conversation_key DESC
     ${normalizedLimit ? "LIMIT ?" : ""}`,
    params,
  )) as GlobalConversationSummaryRow[] | undefined;

  if (!rows?.length) return [];
  const out: GlobalConversationSummary[] = [];
  for (const row of rows) {
    const normalized = toGlobalConversationSummary(row);
    if (!normalized) continue;
    out.push(normalized);
  }
  return out;
}

/** How many chats listGlobalConversations would list with no limit. */
export async function countGlobalConversations(
  libraryID: number,
  includeEmpty = false,
): Promise<number> {
  const normalizedLibraryID = normalizeLibraryID(libraryID);
  if (!normalizedLibraryID) return 0;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT COUNT(*) AS total
     FROM ${GLOBAL_CONVERSATIONS_TABLE} gc
     WHERE gc.library_id = ?
       AND gc.conversation_key >= ?
       AND gc.conversation_key < ?
       AND COALESCE(gc.webchat_session, 0) = 0
       ${includeEmpty ? "" : "AND COALESCE(gc.user_turn_count, 0) > 0"}`,
    [
      normalizedLibraryID,
      GLOBAL_CONVERSATION_KEY_BASE,
      UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
    ],
  )) as Array<{ total?: unknown }> | undefined;
  return Math.max(0, Math.floor(Number(rows?.[0]?.total) || 0));
}

export async function touchEmptyGlobalConversation(
  conversationKey: number,
  timestamp = Date.now(),
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamGlobalConversationKey(normalizedKey)) return;
  const normalizedTimestamp = Number.isFinite(timestamp)
    ? Math.floor(timestamp)
    : Date.now();
  const selector = await resolveRepairingMessageConversationSelector(
    normalizedKey,
    {
      destructive: true,
    },
  );
  await Zotero.DB.queryAsync(
    `UPDATE ${GLOBAL_CONVERSATIONS_TABLE}
     SET created_at = ?,
         last_activity_at = ?
     WHERE conversation_key = ?
       AND NOT EXISTS (
         SELECT 1
         FROM ${CHAT_MESSAGES_TABLE}
         WHERE ${selector.whereSql}
           AND role = 'user'
       )`,
    [
      normalizedTimestamp,
      normalizedTimestamp,
      normalizedKey,
      ...selector.params,
    ],
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("turns", normalizedKey);
}

export async function getGlobalConversation(
  conversationKey: number,
): Promise<GlobalConversationSummary | null> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamGlobalConversationKey(normalizedKey))
    return null;
  const rows = (await Zotero.DB.queryAsync(
    `SELECT gc.conversation_id AS conversationID,
            gc.conversation_key AS conversationKey,
            gc.library_id AS libraryID,
            gc.created_at AS createdAt,
            COALESCE(NULLIF(TRIM(gc.title), ''), NULLIF(TRIM(gc.first_user_title), '')) AS title,
            COALESCE(gc.last_activity_at, gc.created_at) AS lastActivityAt,
            COALESCE(gc.user_turn_count, 0) AS userTurnCount,
            COALESCE(gc.webchat_session, 0) AS webchatSession
     FROM ${GLOBAL_CONVERSATIONS_TABLE} gc
     WHERE gc.conversation_key = ?
     LIMIT 1`,
    [normalizedKey],
  )) as GlobalConversationSummaryRow[] | undefined;
  if (!rows?.length) return null;
  return toGlobalConversationSummary(rows[0]);
}

export async function touchGlobalConversationTitle(
  conversationKey: number,
  titleSeed: string,
  expectedGeneration?: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamGlobalConversationKey(normalizedKey)) return;
  const title = normalizeConversationTitleSeed(titleSeed);
  if (!title) return;
  await withConversationWriteLock(normalizedKey, async () => {
    if (
      areConversationWritesFrozen(normalizedKey) ||
      (expectedGeneration !== undefined &&
        !isConversationWriteGenerationCurrent(
          normalizedKey,
          expectedGeneration,
        ))
    )
      return;
    await Zotero.DB.queryAsync(
      `UPDATE ${GLOBAL_CONVERSATIONS_TABLE}
     SET title = ?, ${AUTO_TITLE_AT_SQL}
     WHERE conversation_key = ?
       AND (title IS NULL OR TRIM(title) = '')
       AND COALESCE(webchat_session, 0) = 0`,
      [title, normalizedKey],
    );
  });
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("renamed", normalizedKey);
}

/**
 * Renames a library chat. `titleAt` is the title's time as sync carries it;
 * without it this is a user's rename, stamped now (titleTime.ts).
 */
export async function setGlobalConversationTitle(
  conversationKey: number,
  titleSeed: string,
  titleAt?: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamGlobalConversationKey(normalizedKey)) return;
  const title = normalizeConversationTitleSeed(titleSeed);
  if (!title) return;
  const stamp = titleAtAssignment(titleAt);
  await Zotero.DB.queryAsync(
    `UPDATE ${GLOBAL_CONVERSATIONS_TABLE}
     SET title = ?, ${stamp.sql}
     WHERE conversation_key = ?
       AND COALESCE(webchat_session, 0) = 0`,
    [title, ...stamp.params, normalizedKey],
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("renamed", normalizedKey);
}

export async function touchPaperConversationTitle(
  conversationKey: number,
  titleSeed: string,
  expectedGeneration?: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamPaperConversationKey(normalizedKey)) return;
  const title = normalizeConversationTitleSeed(titleSeed);
  if (!title) return;
  await withConversationWriteLock(normalizedKey, async () => {
    if (
      areConversationWritesFrozen(normalizedKey) ||
      (expectedGeneration !== undefined &&
        !isConversationWriteGenerationCurrent(
          normalizedKey,
          expectedGeneration,
        ))
    )
      return;
    await Zotero.DB.queryAsync(
      `UPDATE ${PAPER_CONVERSATIONS_TABLE}
     SET title = ?, ${AUTO_TITLE_AT_SQL}
     WHERE conversation_key = ?
       AND (title IS NULL OR TRIM(title) = '')
       AND COALESCE(webchat_session, 0) = 0`,
      [title, normalizedKey],
    );
  });
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("renamed", normalizedKey);
}

/** Renames a paper chat; `titleAt` as for setGlobalConversationTitle. */
export async function setPaperConversationTitle(
  conversationKey: number,
  titleSeed: string,
  titleAt?: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamPaperConversationKey(normalizedKey)) return;
  const title = normalizeConversationTitleSeed(titleSeed);
  if (!title) return;
  const stamp = titleAtAssignment(titleAt);
  await Zotero.DB.queryAsync(
    `UPDATE ${PAPER_CONVERSATIONS_TABLE}
     SET title = ?, ${stamp.sql}
     WHERE conversation_key = ?
       AND COALESCE(webchat_session, 0) = 0`,
    [title, ...stamp.params, normalizedKey],
  );
  await refreshUpstreamConversationSearchIndex(normalizedKey);
  notifyConversationCatalogChanged("renamed", normalizedKey);
}

/**
 * Removes a chat's title (sync, for a chat another computer holds without
 * one): `titleAt` is that version's title time.
 */
export async function clearConversationTitle(
  conversationKey: number,
  identity?: {
    instanceID?: string;
    conversationID?: string;
    inTransaction?: boolean;
    titleAt?: number;
  },
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) return;
  const catalogTable = isUpstreamPaperConversationKey(normalizedKey)
    ? PAPER_CONVERSATIONS_TABLE
    : GLOBAL_CONVERSATIONS_TABLE;
  const identityClause = identity?.instanceID
    ? `AND conversation_instance_id = ?`
    : "";
  const identityParams = identity?.instanceID ? [identity.instanceID] : [];
  const stamp = titleAtAssignment(identity?.titleAt);
  const clearTitle = async () => {
    await Zotero.DB.queryAsync(
      `UPDATE ${catalogTable}
       SET title = NULL, ${stamp.sql}
       WHERE conversation_key = ?
         ${identityClause}`,
      [...stamp.params, normalizedKey, ...identityParams],
    );
  };
  if (identity?.inTransaction) {
    await clearTitle();
  } else {
    await Zotero.DB.executeTransaction(clearTitle);
  }
  if (!identity?.inTransaction) {
    await refreshUpstreamConversationSearchIndex(normalizedKey);
  }
  notifyConversationCatalogChanged("renamed", normalizedKey);
}

/** When a chat's title was set (titleTime.ts); 0 when unknown. */
export async function getConversationTitleAt(
  conversationKey: number,
): Promise<number> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamStoreConversationKey(normalizedKey)) {
    return 0;
  }
  return loadTitleAt(
    isUpstreamPaperConversationKey(normalizedKey)
      ? PAPER_CONVERSATIONS_TABLE
      : GLOBAL_CONVERSATIONS_TABLE,
    normalizedKey,
  );
}

export async function deleteGlobalConversation(
  conversationKey: number,
): Promise<void> {
  const normalizedKey = normalizeConversationKey(conversationKey);
  if (!normalizedKey || !isUpstreamGlobalConversationKey(normalizedKey)) return;
  await Zotero.DB.queryAsync(
    `DELETE FROM ${GLOBAL_CONVERSATIONS_TABLE}
     WHERE conversation_key = ?`,
    [normalizedKey],
  );
  await deleteUpstreamConversationSearchIndex(normalizedKey);
  // Legacy pre-ledger deletion path: cascade the usage ledger here too, so no
  // entry point can leave usage rows for a conversation the user deleted.
  await deleteUsageEventsForConversation(normalizedKey);
  notifyConversationCatalogChanged("deleted", normalizedKey);
}

export async function preflightDeleteUpstreamConversationLocalRows(
  conversationKey: number,
): Promise<void> {
  await preflightDeleteConversationLocalRows(
    UPSTREAM_LOCAL_ROW_STORE,
    conversationKey,
  );
}

export async function deleteUpstreamConversationLocalRows(
  conversationKey: number,
  kind?: "global" | "paper",
  identity?: ConversationLocalRowDeletionIdentity,
): Promise<void> {
  await deleteConversationLocalRows(
    UPSTREAM_LOCAL_ROW_STORE,
    conversationKey,
    (normalizedKey) =>
      kind === "paper" || isUpstreamPaperConversationKey(normalizedKey)
        ? PAPER_CONVERSATIONS_TABLE
        : GLOBAL_CONVERSATIONS_TABLE,
    identity,
  );
  notifyConversationCatalogChanged("deleted", conversationKey);
}
