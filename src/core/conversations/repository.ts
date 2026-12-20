import { pendingDeletionStore } from "./pendingDeletionStore";
import { antigravityConversationStore } from "../../antigravity/store";
import {
  appendClaudeMessage,
  writeClaudeSyncedMessages,
  clearClaudeConversationSessionMetadata,
  createClaudeGlobalConversation,
  createClaudePaperConversation,
  deleteClaudeConversationLocalRows,
  deleteClaudeConversation,
  deleteClaudeTurnMessages,
  ensureClaudeGlobalConversation,
  ensureClaudePaperConversation,
  getClaudeConversationSummary,
  hasClaudeStoredConversationTitle,
  loadClaudeConversation,
  loadClaudeConversationFilesJson,
  loadClaudeConversationTexts,
  listAllClaudePaperConversationsByLibrary,
  countClaudeConversations,
  listClaudeGlobalConversations,
  listClaudePaperConversations,
  preflightDeleteClaudeConversationLocalRows,
  setClaudeConversationTitle,
  getClaudeConversationTitleAt,
  touchClaudeConversationTitle,
  upsertClaudeConversationSummary,
} from "../../claudeCode/store";
import {
  appendCodexMessage,
  writeCodexSyncedMessages,
  clearCodexConversationSessionMetadata,
  createCodexGlobalConversation,
  createCodexPaperConversation,
  deleteCodexConversationLocalRows,
  deleteCodexConversation,
  deleteCodexTurnMessages,
  ensureCodexGlobalConversation,
  ensureCodexPaperConversation,
  forkCodexConversationMessages,
  getLatestCodexForkableAssistantTimestamp,
  getCodexConversationSummary,
  hasCodexStoredConversationTitle,
  loadCodexConversation,
  loadCodexConversationFilesJson,
  loadCodexConversationTexts,
  listAllCodexPaperConversationsByLibrary,
  countCodexConversations,
  listCodexGlobalConversations,
  listCodexPaperConversations,
  preflightDeleteCodexConversationLocalRows,
  setCodexConversationTitle,
  getCodexConversationTitleAt,
  touchCodexConversationTitle,
  upsertCodexConversationSummary,
} from "../../codexAppServer/store";
import { isConversationKeyForKind } from "../../shared/conversationKeySpace";
import {
  canMigrateLegacyAmbiguousPaperRegistryScope,
  getRegisteredConversationScope,
  getCatalogInstanceIDForScope,
  repairRegisteredConversationScope,
  syncCatalogInstanceID,
} from "../../shared/conversationRegistry";
import type {
  ClaudeConversationSummary,
  CodexConversationSummary,
  ConversationCatalogOrder,
  ConversationSystem,
  GlobalConversationSummary,
  PaperConversationSummary,
  StoredMessageText,
} from "../../shared/types";
import type { SyncedMessagesBatch } from "../../shared/conversationStore/syncedMessageWrites";
import {
  loadMessageRemovals,
  type CarriedMessage,
  type MessageDeletion,
} from "../../shared/conversationStore/messageRemovals";
import { loadChatRevisions } from "../../shared/conversationStore/chatRevisions";
import {
  appendMessage as appendUpstreamMessage,
  writeSyncedMessages as writeUpstreamSyncedMessages,
  clearConversationTitle,
  createGlobalConversation,
  createPaperConversation,
  deleteUpstreamConversationLocalRows,
  deleteGlobalConversation,
  deletePaperConversation,
  deleteTurnMessages as deleteUpstreamTurnMessages,
  ensureGlobalConversationExists,
  ensurePaperV1Conversation,
  forkUpstreamConversationMessages,
  getConversationTitleAt,
  getGlobalConversation,
  getPaperConversation,
  hasStoredConversationTitle,
  loadConversation as loadUpstreamConversation,
  loadConversationFilesJson as loadUpstreamConversationFilesJson,
  loadConversationTexts as loadUpstreamConversationTexts,
  listAllPaperConversationsByLibrary,
  listGlobalConversations,
  countAllPaperConversationsByLibrary,
  countGlobalConversations,
  countPaperConversations,
  listPaperConversations,
  preflightDeleteUpstreamConversationLocalRows,
  setGlobalConversationTitle,
  setPaperConversationTitle,
  touchEmptyGlobalConversation,
  touchEmptyPaperConversation,
  touchGlobalConversationTitle,
  touchPaperConversationTitle,
  type StoredChatMessage,
} from "../../utils/chatStore";
import {
  RECENT_MESSAGE_WINDOW,
  storedMessageCursorOf,
  type StoredMessageCursor,
  type StoredMessageFilesJson,
  type StoredMessagePage,
} from "./conversationMessageSql";
import type { GeneratedChatImage } from "../../shared/types";
import { codexAppServerForkService } from "../../codexAppServer/forkService";
import { getCodexProfileSignature } from "../../codexAppServer/constants";
import { getConversationKeyLedgerEntry } from "../../shared/conversationKeyLedger";
import { releaseConversationScopeToken } from "../../agent/mcp/server";
import {
  areConversationWritesFrozen,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
  withConversationWriteLock,
} from "../../shared/conversationWriteFence";
import {
  deleteConversationForkLink,
  recordConversationForkLink,
  type ConversationForkLink,
} from "../../shared/conversationForkLinks";
import {
  enqueueConversationCleanupJobInTransaction,
  initConversationCleanupJobs,
  scheduleConversationCleanupJobsChangedNotification,
  type ConversationCleanupProviderScope,
} from "./conversationCleanupJobs";
import { copyPlanDocumentOwnersForFork } from "../../agent/documents/store";
import { notifyBackgroundCleanupNeeded } from "../maintenance/backgroundCleanupSignals";
import {
  isRuntimeConversationSystem,
  type RuntimeConversationSystem,
} from "./conversationSystems";
import { positiveIntOrZero, trimmedStringOrUndefined } from "../values";

/**
 * Sync's write of another computer's messages into one chat (see
 * writeSyncedMessages): rows to remove by permanent ID, and messages to
 * store with their own ID, order and stamp.
 */
export type SyncedMessagesWrite = SyncedMessagesBatch<StoredChatMessage>;

export type ConversationCatalogKind = "global" | "paper";

export type ConversationCatalogEntry = {
  /** Cryptographically random immutable identity for this catalog instance. */
  instanceID?: string;
  conversationID: string;
  conversationKey: number;
  system: ConversationSystem;
  kind: ConversationCatalogKind;
  libraryID: number;
  createdAt: number;
  lastActivityAt: number;
  title?: string;
  userTurnCount: number;
  paperItemID?: number;
  sessionVersion?: number;
  providerSessionId?: string;
  scopedConversationKey?: string;
  scopeType?: string;
  scopeId?: string;
  scopeLabel?: string;
  cwd?: string;
  model?: string;
  effort?: string;
  /** Ephemeral webchat session row: hidden from history, swept at startup. */
  webchatSession?: boolean;
};

export type ConversationCatalogIdentityWitness = {
  instanceID: string;
  catalogCreatedAt: number;
  conversationID: string;
};

export type ConversationCatalogScope = {
  system: ConversationSystem;
  kind: ConversationCatalogKind;
  libraryID: number;
  paperItemID?: number;
};

type ConversationCatalogListParams = ConversationCatalogScope & {
  /** Rows to read, newest first; null reads every row. */
  limit?: number | null;
  includeEmpty?: boolean;
  /** Newest by latest activity (the default), or by when each was made. */
  order?: ConversationCatalogOrder;
};

type ConversationCatalogCountParams = ConversationCatalogScope & {
  includeEmpty?: boolean;
};

/**
 * A library-wide read of one runtime (both kinds). `includeEmpty` keeps a
 * runtime's empty library chats (drafts); the built-in runtime's
 * library-wide read never lists drafts.
 */
type ConversationCatalogLibraryReadOptions = {
  includeEmpty?: boolean;
};

type ConversationCatalogMutationTarget = {
  instanceID?: string;
  conversationID?: string;
  system: ConversationSystem;
  conversationKey: number;
  kind?: ConversationCatalogKind;
  providerSessionId?: string | null;
  libraryID?: number;
  paperItemID?: number;
  providerScope?: ConversationCleanupProviderScope;
  /**
   * Provider sessions captured by pending turn intents that are being folded
   * into this whole-conversation deletion.  They are inserted into the
   * cleanup queue in the same transaction as the local delete, so purging the
   * turn intents can never discard the last exact provider witness.
   */
  additionalProviderCleanup?: Array<{
    operation: "codex_archive" | "claude_invalidate";
    system: RuntimeConversationSystem;
    providerSessionId: string;
    providerScope?: ConversationCleanupProviderScope;
  }>;
  onBeforeCommit?: () => Promise<void>;
  expectedGeneration?: number;
  /** DML is already enclosed by the caller's owning transaction. */
  inTransaction?: boolean;
};

type ConversationMessageTarget = {
  system: ConversationSystem;
  conversationKey: number;
};

/**
 * Runs inside a turn deletion's transaction, before it commits, with the
 * agent runs and plan documents the deleted rows named (the store kernel's
 * `TurnDeletionBeforeCommit`, restated here so core does not import it).
 */
type TurnDeletionBeforeCommit = (deleted: {
  agentRunIds: string[];
  documentIds: string[];
}) => Promise<void>;

/**
 * Why a turn's rows go: the user deleted them, or a failed write is undone
 * (the store kernel's `TurnDeletionReason`).
 */
type TurnDeletionReason = "user" | "rollback";

type DeleteTurnMessagesParams = ConversationMessageTarget & {
  /** Whether the user deleted the turn or a failed write is undone. */
  reason: TurnDeletionReason;
  userTimestamp: number;
  assistantTimestamp: number;
  /** Immutable row IDs captured when the turn was selected. */
  userMessageID?: number;
  assistantMessageID?: number;
  /**
   * Runs inside the provider's message-delete transaction before commit, with
   * the agent runs the deleted rows named.
   */
  onBeforeCommit?: TurnDeletionBeforeCommit;
};

type EnsureCatalogEntryParams = ConversationCatalogScope & {
  conversationKey?: number;
  title?: string;
};

type CreateCatalogEntryParams = ConversationCatalogScope & {
  /**
   * Upstream only: create the row as an ephemeral webchat session. Flagged
   * rows are hidden from catalog listings and swept at startup unless a
   * persisted message adopts them into a normal conversation.
   */
  webchatSession?: boolean;
  /**
   * Provisioning-only witness for preserving an existing canonical default
   * key on its first issuance. Ordinary creation must leave this unset so
   * the permanent allocator issues a fresh key.
   */
  preferredConversationKey?: number;
};

type ForkConversationParams = ConversationCatalogScope & {
  sourceConversationKey: number;
  throughAssistantTimestamp: number;
  title?: string;
};

export type ForkConversationResult = {
  entry: ConversationCatalogEntry;
  copiedMessageCount: number;
  targetAnchorAssistantTimestamp: number;
  forkLink: ConversationForkLink;
};

export { RECENT_MESSAGE_WINDOW };

/** What attachment bookkeeping needs to know about a stored attachment. */
/** The files one message names (loadMessageFiles). */
export type StoredMessageFiles = {
  attachments: StoredMessageAttachment[];
  generatedImages: GeneratedChatImage[];
};

export type StoredMessageAttachment = {
  category?: string;
  contentHash?: string;
  storedPath?: string;
};

function normalizeLimit(value: unknown, fallback = 50): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function normalizeTimestamp(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

async function hydrateCatalogEntryInstanceID(
  entry: ConversationCatalogEntry | null,
): Promise<ConversationCatalogEntry | null> {
  if (!entry || entry.instanceID) return entry;
  const ledger = await getConversationKeyLedgerEntry(entry.conversationKey);
  if (ledger?.instanceID) return { ...entry, instanceID: ledger.instanceID };
  const scope = await getRegisteredConversationScope(entry.conversationKey);
  if (scope?.instanceID) return { ...entry, instanceID: scope.instanceID };
  return entry;
}

function isUpstreamGlobalConversationKey(conversationKey: number): boolean {
  return isConversationKeyForKind("upstream", "global", conversationKey);
}

function isUpstreamPaperConversationKey(conversationKey: number): boolean {
  return isConversationKeyForKind("upstream", "paper", conversationKey);
}

function fromUpstreamGlobalSummary(
  summary: GlobalConversationSummary | null | undefined,
): ConversationCatalogEntry | null {
  if (!summary) return null;
  const conversationKey = positiveIntOrZero(summary.conversationKey);
  const libraryID = positiveIntOrZero(summary.libraryID);
  const createdAt = normalizeTimestamp(summary.createdAt);
  if (
    !conversationKey ||
    !isUpstreamGlobalConversationKey(conversationKey) ||
    !libraryID ||
    !createdAt
  ) {
    return null;
  }
  const lastActivityAt = normalizeTimestamp(summary.lastActivityAt, createdAt);
  return {
    conversationID: summary.conversationID,
    conversationKey,
    system: "upstream",
    kind: "global",
    libraryID,
    createdAt,
    lastActivityAt,
    title: trimmedStringOrUndefined(summary.title),
    userTurnCount: positiveIntOrZero(summary.userTurnCount),
    ...(summary.webchatSession === true ? { webchatSession: true } : {}),
  };
}

function fromUpstreamPaperSummary(
  summary: PaperConversationSummary | null | undefined,
): ConversationCatalogEntry | null {
  if (!summary) return null;
  const conversationKey = positiveIntOrZero(summary.conversationKey);
  const libraryID = positiveIntOrZero(summary.libraryID);
  const paperItemID = positiveIntOrZero(summary.paperItemID);
  const sessionVersion = positiveIntOrZero(summary.sessionVersion);
  const createdAt = normalizeTimestamp(summary.createdAt);
  if (
    !conversationKey ||
    !isUpstreamPaperConversationKey(conversationKey) ||
    !libraryID ||
    !paperItemID ||
    !sessionVersion ||
    !createdAt
  ) {
    return null;
  }
  const lastActivityAt = normalizeTimestamp(summary.lastActivityAt, createdAt);
  return {
    conversationID: summary.conversationID,
    conversationKey,
    system: "upstream",
    kind: "paper",
    libraryID,
    paperItemID,
    sessionVersion,
    createdAt,
    lastActivityAt,
    title: trimmedStringOrUndefined(summary.title),
    userTurnCount: positiveIntOrZero(summary.userTurnCount),
    ...(summary.webchatSession === true ? { webchatSession: true } : {}),
  };
}

/** A runtime store summary as a catalog entry; null when it is incomplete. */
function fromRuntimeSummary(
  system: RuntimeConversationSystem,
  summary:
    | ClaudeConversationSummary
    | CodexConversationSummary
    | null
    | undefined,
): ConversationCatalogEntry | null {
  if (!summary) return null;
  const conversationKey = positiveIntOrZero(summary.conversationKey);
  const libraryID = positiveIntOrZero(summary.libraryID);
  const createdAt = normalizeTimestamp(summary.createdAt);
  const paperItemID = positiveIntOrZero(summary.paperItemID);
  if (!conversationKey || !libraryID || !createdAt) return null;
  if (summary.kind === "paper" && !paperItemID) return null;
  return {
    instanceID: summary.instanceID,
    conversationID: summary.conversationID,
    conversationKey,
    system,
    kind: summary.kind,
    libraryID,
    paperItemID: summary.kind === "paper" ? paperItemID : undefined,
    createdAt,
    lastActivityAt: normalizeTimestamp(summary.updatedAt, createdAt),
    title: trimmedStringOrUndefined(summary.title),
    userTurnCount: positiveIntOrZero(summary.userTurnCount),
    providerSessionId: trimmedStringOrUndefined(summary.providerSessionId),
    scopedConversationKey: trimmedStringOrUndefined(
      summary.scopedConversationKey,
    ),
    scopeType: trimmedStringOrUndefined(summary.scopeType),
    scopeId: trimmedStringOrUndefined(summary.scopeId),
    scopeLabel: trimmedStringOrUndefined(summary.scopeLabel),
    cwd: trimmedStringOrUndefined(summary.cwd),
    model: trimmedStringOrUndefined(summary.model),
    effort: trimmedStringOrUndefined(summary.effort),
  };
}

async function repairRuntimeRegistryFromSummary(
  system: RuntimeConversationSystem,
  summary: ClaudeConversationSummary | CodexConversationSummary,
): Promise<void> {
  const existing = await getRegisteredConversationScope(
    summary.conversationKey,
  );
  if (
    existing &&
    !existing.valid &&
    !canMigrateLegacyAmbiguousPaperRegistryScope(existing, {
      system,
      kind: summary.kind,
      libraryID: summary.libraryID,
      paperItemID: summary.paperItemID,
    })
  ) {
    return;
  }
  await repairRegisteredConversationScope({
    conversationID: summary.conversationID,
    conversationKey: summary.conversationKey,
    system,
    kind: summary.kind,
    libraryID: summary.libraryID,
    paperItemID: summary.paperItemID,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    title: summary.title,
  });
}

async function repairUpstreamRuntimeRegistryFromEntry(
  entry: ConversationCatalogEntry,
): Promise<boolean> {
  if (entry.system !== "upstream") return true;
  if (
    !isConversationKeyForKind("upstream", entry.kind, entry.conversationKey)
  ) {
    return false;
  }
  return await repairRegisteredConversationScope({
    conversationID: entry.conversationID,
    conversationKey: entry.conversationKey,
    system: "upstream",
    kind: entry.kind,
    libraryID: entry.libraryID,
    paperItemID: entry.paperItemID,
    createdAt: entry.createdAt,
    updatedAt: entry.lastActivityAt,
    title: entry.title,
  });
}

function sortCatalogEntries(
  entries: ConversationCatalogEntry[],
): ConversationCatalogEntry[] {
  return entries.sort((a, b) => {
    if (b.lastActivityAt !== a.lastActivityAt) {
      return b.lastActivityAt - a.lastActivityAt;
    }
    return b.conversationKey - a.conversationKey;
  });
}

function catalogEntryMatchesScope(
  entry: ConversationCatalogEntry | null,
  scope: ConversationCatalogScope,
): entry is ConversationCatalogEntry {
  if (!entry) return false;
  if (entry.system !== scope.system) return false;
  if (entry.kind !== scope.kind) return false;
  if (entry.libraryID !== positiveIntOrZero(scope.libraryID)) return false;
  if (scope.kind === "paper") {
    return (
      positiveIntOrZero(entry.paperItemID) ===
      positiveIntOrZero(scope.paperItemID)
    );
  }
  return true;
}

async function attachCatalogInstanceIdentity(
  entry: ConversationCatalogEntry | null,
): Promise<ConversationCatalogEntry | null> {
  if (!entry) return null;
  try {
    const registered = await getRegisteredConversationScope(
      entry.conversationKey,
    );
    if (
      registered?.valid &&
      registered.instanceID &&
      registered.system === entry.system &&
      registered.kind === entry.kind &&
      registered.libraryID === entry.libraryID &&
      (registered.paperItemID || null) === (entry.paperItemID || null)
    ) {
      return { ...entry, instanceID: registered.instanceID };
    }
  } catch {
    // Identity enrichment is best-effort for non-destructive catalog reads.
  }
  return entry;
}

async function touchRuntimeEmptyCatalogActivity(
  entry: ConversationCatalogEntry,
  timestamp: number,
  upsertSummary: typeof upsertClaudeConversationSummary,
): Promise<void> {
  if (entry.userTurnCount > 0) return;
  const updatedAt = normalizeTimestamp(timestamp, Date.now());
  await upsertSummary({
    conversationKey: entry.conversationKey,
    libraryID: entry.libraryID,
    kind: entry.kind,
    paperItemID: entry.paperItemID,
    createdAt: entry.createdAt,
    updatedAt,
    title: entry.title,
    providerSessionId: entry.providerSessionId,
    scopedConversationKey: entry.scopedConversationKey,
    scopeType: entry.scopeType,
    scopeId: entry.scopeId,
    scopeLabel: entry.scopeLabel,
    cwd: entry.cwd,
    model: entry.model,
    effort: entry.effort,
  });
}

type CatalogTitleIdentity = {
  instanceID?: string;
  conversationID?: string;
  inTransaction?: boolean;
  /** The title's time as sync carries it (titleTime.ts). */
  titleAt?: number;
};

type LocalRowDeletionIdentity = {
  instanceID?: string;
  conversationID?: string;
  onBeforeCommit?: () => Promise<void>;
  onCommit?: () => Promise<void>;
};

/**
 * One conversation store as the repository drives it.  Each method body is
 * the store's former branch of the matching repository method; the
 * repository normalizes its arguments and runs the shared part (identity
 * enrichment, write locks, provider cleanup jobs) around the call.
 */
type ConversationStoreAdapter = {
  getCatalogEntry(
    conversationKey: number,
    kind: ConversationCatalogKind | undefined,
  ): Promise<ConversationCatalogEntry | null>;
  /** The newest `limit` messages, or the page that `page` names. */
  loadMessages(
    conversationKey: number,
    limit: number,
    page?: StoredMessagePage,
  ): Promise<StoredChatMessage[]>;
  /** The attachment and generated-image lists of every message naming files. */
  loadFilesJson(conversationKey: number): Promise<StoredMessageFilesJson[]>;
  /** Every message as text, oldest first, before `beforeTimestamp`. */
  loadMessageTexts(
    conversationKey: number,
    beforeTimestamp?: number,
  ): Promise<StoredMessageText[]>;
  deleteTurnMessages(
    reason: TurnDeletionReason,
    conversationKey: number,
    userTimestamp: number,
    assistantTimestamp: number,
    userMessageID?: number,
    assistantMessageID?: number,
    onBeforeCommit?: TurnDeletionBeforeCommit,
  ): Promise<void>;
  ensureCatalogEntry(
    params: EnsureCatalogEntryParams,
    normalized: {
      libraryID: number;
      paperItemID: number;
      conversationKey: number;
    },
  ): Promise<ConversationCatalogEntry | null>;
  createCatalogEntry(
    params: CreateCatalogEntryParams,
    normalized: { libraryID: number; paperItemID: number },
  ): Promise<ConversationCatalogEntry | null>;
  /** Absent for a store that cannot fork (Claude Code). */
  fork?: {
    /**
     * Codex only: a fork must start from the latest forkable assistant turn,
     * because the native thread fork copies the whole provider thread.
     */
    getLatestForkableAssistantTimestamp?: typeof getLatestCodexForkableAssistantTimestamp;
    copyMessages: typeof forkUpstreamConversationMessages;
  };
  listCatalogEntries(
    params: ConversationCatalogListParams,
    normalized: {
      libraryID: number;
      paperItemID: number;
      limit: number | null;
    },
  ): Promise<ConversationCatalogEntry[]>;
  listAllCatalogEntries(
    libraryID: number,
    limit: number | null,
    options: ConversationCatalogLibraryReadOptions,
  ): Promise<ConversationCatalogEntry[]>;
  /** How many rows listCatalogEntries reads with no limit. */
  countCatalogEntries(
    params: ConversationCatalogCountParams,
    normalized: { libraryID: number; paperItemID: number },
  ): Promise<number>;
  /** How many rows listAllCatalogEntries reads with no limit. */
  countAllCatalogEntries(
    libraryID: number,
    options: ConversationCatalogLibraryReadOptions,
  ): Promise<number>;
  /** `titleAt` as sync carries it; without it, a user's rename now. */
  setCatalogTitle(
    conversationKey: number,
    kind: ConversationCatalogKind | undefined,
    title: string,
    titleAt?: number,
  ): Promise<void>;
  clearCatalogTitle(
    conversationKey: number,
    identity: CatalogTitleIdentity,
  ): Promise<void>;
  /** When the chat's title was set (titleTime.ts); 0 when unknown. */
  loadTitleAt(conversationKey: number): Promise<number>;
  /** Writes the title only while the row has no title of its own. */
  touchCatalogTitle(
    conversationKey: number,
    kind: ConversationCatalogKind | undefined,
    title: string,
    expectedGeneration?: number,
  ): Promise<void>;
  /** Whether the row has a title of its own, not the first-message one. */
  hasStoredCatalogTitle(conversationKey: number): Promise<boolean>;
  touchEmptyCatalogActivity(
    target: ConversationCatalogMutationTarget,
    conversationKey: number,
    expectedGeneration: number,
    timestamp: number,
  ): Promise<void>;
  /** The pre-ledger deletion, for a row without an instance witness. */
  deleteLegacyConversation(
    conversationKey: number,
    kind: ConversationCatalogKind | undefined,
  ): Promise<void>;
  deleteLocalConversationRows(
    conversationKey: number,
    kind: ConversationCatalogKind | undefined,
    identity: LocalRowDeletionIdentity,
  ): Promise<void>;
  preflightDeleteLocalConversationRows(conversationKey: number): Promise<void>;
  /** Adds one message as given: no pruning, no activity touch. */
  appendMessage(
    conversationKey: number,
    message: StoredChatMessage,
    instanceID: string | undefined,
  ): Promise<void>;
  /** Sync's write of another computer's messages, in one transaction. */
  writeSyncedMessages(
    conversationKey: number,
    params: SyncedMessagesWrite,
  ): Promise<void>;
  /** Runs after either deletion (Codex releases the MCP scope token). */
  afterDelete?(conversationKey: number, instanceID: string | undefined): void;
  /** The provider job a deleted conversation queues (runtime stores only). */
  providerCleanup?: {
    operation: "codex_archive" | "claude_invalidate";
    system: RuntimeConversationSystem;
    /** A Claude scope alone (without a session) witnesses a provider session. */
    scopeIsSessionWitness: boolean;
  };
};

const UPSTREAM_STORE: ConversationStoreAdapter = {
  async getCatalogEntry(conversationKey, kind) {
    if (kind === "global" || isUpstreamGlobalConversationKey(conversationKey)) {
      return fromUpstreamGlobalSummary(
        await getGlobalConversation(conversationKey),
      );
    }
    if (kind === "paper" || isUpstreamPaperConversationKey(conversationKey)) {
      return fromUpstreamPaperSummary(
        await getPaperConversation(conversationKey),
      );
    }
    return null;
  },

  loadMessages(conversationKey, limit, page) {
    return loadUpstreamConversation(conversationKey, limit, page);
  },

  loadFilesJson(conversationKey) {
    return loadUpstreamConversationFilesJson(conversationKey);
  },

  loadMessageTexts(conversationKey, beforeTimestamp) {
    return loadUpstreamConversationTexts(conversationKey, beforeTimestamp);
  },

  async deleteTurnMessages(
    reason,
    conversationKey,
    userTimestamp,
    assistantTimestamp,
    userMessageID,
    assistantMessageID,
    onBeforeCommit,
  ) {
    await deleteUpstreamTurnMessages(
      reason,
      conversationKey,
      userTimestamp,
      assistantTimestamp,
      userMessageID,
      assistantMessageID,
      onBeforeCommit,
    );
  },

  async ensureCatalogEntry(
    params,
    { libraryID, paperItemID, conversationKey },
  ) {
    if (params.kind === "global") {
      if (!conversationKey) return null;
      const ensured = await ensureGlobalConversationExists(
        libraryID,
        conversationKey,
      );
      if (!ensured) return null;
      const entry = fromUpstreamGlobalSummary(
        await getGlobalConversation(conversationKey),
      );
      if (!catalogEntryMatchesScope(entry, params)) return null;
      return (await repairUpstreamRuntimeRegistryFromEntry(entry))
        ? entry
        : null;
    }
    if (!paperItemID) return null;
    const entry = fromUpstreamPaperSummary(
      conversationKey
        ? await getPaperConversation(conversationKey)
        : await ensurePaperV1Conversation(libraryID, paperItemID),
    );
    if (!catalogEntryMatchesScope(entry, params)) return null;
    return (await repairUpstreamRuntimeRegistryFromEntry(entry)) ? entry : null;
  },

  async createCatalogEntry(params, { libraryID, paperItemID }) {
    if (params.kind === "paper") {
      return hydrateCatalogEntryInstanceID(
        fromUpstreamPaperSummary(
          paperItemID
            ? await createPaperConversation(libraryID, paperItemID, {
                webchatSession: params.webchatSession === true,
                conversationKey: params.preferredConversationKey,
              })
            : null,
        ),
      );
    }
    const conversationKey = await createGlobalConversation(libraryID, {
      webchatSession: params.webchatSession === true,
      conversationKey: params.preferredConversationKey,
    });
    return hydrateCatalogEntryInstanceID(
      conversationKey
        ? fromUpstreamGlobalSummary(
            await getGlobalConversation(conversationKey),
          )
        : null,
    );
  },

  fork: {
    copyMessages: (params) => forkUpstreamConversationMessages(params),
  },

  async listCatalogEntries(params, { libraryID, paperItemID, limit }) {
    const rows =
      params.kind === "paper"
        ? await listPaperConversations(
            libraryID,
            paperItemID,
            limit,
            Boolean(params.includeEmpty),
            params.order,
          )
        : await listGlobalConversations(
            libraryID,
            limit,
            Boolean(params.includeEmpty),
            params.order,
          );
    return rows
      .map((row) =>
        params.kind === "paper"
          ? fromUpstreamPaperSummary(row as PaperConversationSummary)
          : fromUpstreamGlobalSummary(row as GlobalConversationSummary),
      )
      .filter((row): row is ConversationCatalogEntry => Boolean(row));
  },

  async countCatalogEntries(params, { libraryID, paperItemID }) {
    return params.kind === "paper"
      ? await countPaperConversations(
          libraryID,
          paperItemID,
          Boolean(params.includeEmpty),
        )
      : await countGlobalConversations(libraryID, Boolean(params.includeEmpty));
  },

  async countAllCatalogEntries(libraryID) {
    const [paperCount, globalCount] = await Promise.all([
      countAllPaperConversationsByLibrary(libraryID),
      countGlobalConversations(libraryID, false),
    ]);
    return paperCount + globalCount;
  },

  async listAllCatalogEntries(libraryID, limit) {
    const [paperRows, globalRows] = await Promise.all([
      listAllPaperConversationsByLibrary(libraryID, limit),
      listGlobalConversations(libraryID, limit, false),
    ]);
    return sortCatalogEntries([
      ...paperRows
        .map((row) => fromUpstreamPaperSummary(row))
        .filter((row): row is ConversationCatalogEntry => Boolean(row)),
      ...globalRows
        .map((row) => fromUpstreamGlobalSummary(row))
        .filter((row): row is ConversationCatalogEntry => Boolean(row)),
    ]);
  },

  async setCatalogTitle(conversationKey, kind, title, titleAt) {
    if (kind === "paper" || isUpstreamPaperConversationKey(conversationKey)) {
      await setPaperConversationTitle(conversationKey, title, titleAt);
      return;
    }
    await setGlobalConversationTitle(conversationKey, title, titleAt);
  },

  async clearCatalogTitle(conversationKey, identity) {
    await clearConversationTitle(conversationKey, identity);
  },

  loadTitleAt(conversationKey) {
    return getConversationTitleAt(conversationKey);
  },

  async touchCatalogTitle(conversationKey, kind, title, expectedGeneration) {
    if (kind === "paper" || isUpstreamPaperConversationKey(conversationKey)) {
      await touchPaperConversationTitle(
        conversationKey,
        title,
        expectedGeneration,
      );
      return;
    }
    await touchGlobalConversationTitle(
      conversationKey,
      title,
      expectedGeneration,
    );
  },

  hasStoredCatalogTitle(conversationKey) {
    return hasStoredConversationTitle(conversationKey);
  },

  async touchEmptyCatalogActivity(
    target,
    conversationKey,
    expectedGeneration,
    timestamp,
  ) {
    if (
      target.kind === "paper" ||
      isUpstreamPaperConversationKey(conversationKey)
    ) {
      await withConversationWriteLock(conversationKey, async () => {
        if (
          areConversationWritesFrozen(conversationKey) ||
          !isConversationWriteGenerationCurrent(
            conversationKey,
            expectedGeneration,
          )
        ) {
          return;
        }
        await touchEmptyPaperConversation(conversationKey, timestamp);
      });
      return;
    }
    await withConversationWriteLock(conversationKey, async () => {
      if (
        areConversationWritesFrozen(conversationKey) ||
        !isConversationWriteGenerationCurrent(
          conversationKey,
          expectedGeneration,
        )
      ) {
        return;
      }
      await touchEmptyGlobalConversation(conversationKey, timestamp);
    });
  },

  async deleteLegacyConversation(conversationKey, kind) {
    if (kind === "paper" || isUpstreamPaperConversationKey(conversationKey)) {
      await deletePaperConversation(conversationKey);
      return;
    }
    await deleteGlobalConversation(conversationKey);
  },

  async deleteLocalConversationRows(conversationKey, kind, identity) {
    await deleteUpstreamConversationLocalRows(conversationKey, kind, identity);
  },

  async preflightDeleteLocalConversationRows(conversationKey) {
    await preflightDeleteUpstreamConversationLocalRows(conversationKey);
  },

  async appendMessage(conversationKey, message, instanceID) {
    await appendUpstreamMessage(conversationKey, message, instanceID);
  },

  async writeSyncedMessages(conversationKey, params) {
    await writeUpstreamSyncedMessages(conversationKey, params);
  },
};

/** The store functions a runtime backend (Claude Code, Codex) exports. */
type RuntimeStoreFunctions = {
  system: RuntimeConversationSystem;
  fromSummary(
    summary: ClaudeConversationSummary | null | undefined,
  ): ConversationCatalogEntry | null;
  getSummary: typeof getClaudeConversationSummary;
  loadConversation: typeof loadClaudeConversation;
  loadConversationFilesJson: typeof loadClaudeConversationFilesJson;
  loadConversationTexts: typeof loadClaudeConversationTexts;
  deleteTurnMessages: typeof deleteClaudeTurnMessages;
  ensureGlobalConversation: typeof ensureClaudeGlobalConversation;
  ensurePaperConversation: typeof ensureClaudePaperConversation;
  createGlobalConversation: typeof createClaudeGlobalConversation;
  createPaperConversation: typeof createClaudePaperConversation;
  listGlobalConversations: typeof listClaudeGlobalConversations;
  listPaperConversations: typeof listClaudePaperConversations;
  listAllPaperConversationsByLibrary: typeof listAllClaudePaperConversationsByLibrary;
  countConversations: typeof countClaudeConversations;
  setConversationTitle: typeof setClaudeConversationTitle;
  getTitleAt: typeof getClaudeConversationTitleAt;
  touchConversationTitle: typeof touchClaudeConversationTitle;
  hasStoredConversationTitle: typeof hasClaudeStoredConversationTitle;
  upsertSummary: typeof upsertClaudeConversationSummary;
  deleteConversation: typeof deleteClaudeConversation;
  deleteConversationLocalRows: typeof deleteClaudeConversationLocalRows;
  preflightDeleteConversationLocalRows: typeof preflightDeleteClaudeConversationLocalRows;
  appendMessage: typeof appendClaudeMessage;
  writeSyncedMessages: typeof writeClaudeSyncedMessages;
  clearConversationSessionMetadata: typeof clearClaudeConversationSessionMetadata;
};

/**
 * A runtime store's adapter.  Claude Code and Codex ran the same branch
 * bodies against their own store functions; Codex adds the fork capability,
 * the MCP scope-token release after a deletion, and its own cleanup job.
 */
function createRuntimeStoreAdapter(
  store: RuntimeStoreFunctions,
  extra: Pick<
    ConversationStoreAdapter,
    "fork" | "afterDelete" | "providerCleanup"
  >,
): ConversationStoreAdapter {
  return {
    async getCatalogEntry(conversationKey) {
      return store.fromSummary(await store.getSummary(conversationKey));
    },

    loadMessages(conversationKey, limit, page) {
      return store.loadConversation(conversationKey, limit, page);
    },

    loadFilesJson(conversationKey) {
      return store.loadConversationFilesJson(conversationKey);
    },

    loadMessageTexts(conversationKey, beforeTimestamp) {
      return store.loadConversationTexts(conversationKey, beforeTimestamp);
    },

    async deleteTurnMessages(
      reason,
      conversationKey,
      userTimestamp,
      assistantTimestamp,
      userMessageID,
      assistantMessageID,
      onBeforeCommit,
    ) {
      await store.deleteTurnMessages(
        reason,
        conversationKey,
        userTimestamp,
        assistantTimestamp,
        userMessageID,
        assistantMessageID,
        onBeforeCommit,
      );
    },

    async ensureCatalogEntry(
      params,
      { libraryID, paperItemID, conversationKey },
    ) {
      if (conversationKey) {
        const existing = await store.getSummary(conversationKey);
        if (existing) {
          const entry = store.fromSummary(existing);
          if (!catalogEntryMatchesScope(entry, params)) return null;
          await repairRuntimeRegistryFromSummary(store.system, existing);
          return entry;
        }
        // An explicit key is a lookup witness, never an instruction to create
        // a row. Recreating a missing key here would allow a stale history
        // read to resurrect a retired conversation; new conversations must go
        // through createCatalogEntry().
        return null;
      }
      return store.fromSummary(
        params.kind === "paper"
          ? await store.ensurePaperConversation(libraryID, paperItemID)
          : await store.ensureGlobalConversation(libraryID),
      );
    },

    async createCatalogEntry(params, { libraryID, paperItemID }) {
      return hydrateCatalogEntryInstanceID(
        store.fromSummary(
          params.kind === "paper"
            ? await store.createPaperConversation(libraryID, paperItemID, {
                conversationKey: params.preferredConversationKey,
              })
            : await store.createGlobalConversation(libraryID, {
                conversationKey: params.preferredConversationKey,
              }),
        ),
      );
    },

    async listCatalogEntries(params, { libraryID, paperItemID, limit }) {
      const rows =
        params.kind === "paper"
          ? await store.listPaperConversations(libraryID, paperItemID, limit, {
              includeEmpty: params.includeEmpty,
              order: params.order,
            })
          : await store.listGlobalConversations(libraryID, limit, {
              includeEmpty: params.includeEmpty,
              order: params.order,
            });
      return rows
        .map((row) => store.fromSummary(row))
        .filter((row): row is ConversationCatalogEntry => Boolean(row));
    },

    async countCatalogEntries(params, { libraryID, paperItemID }) {
      return params.kind === "paper"
        ? await store.countConversations(
            { libraryID, kind: "paper", paperItemID },
            { includeEmpty: params.includeEmpty },
          )
        : await store.countConversations(
            { libraryID, kind: "global" },
            { includeEmpty: params.includeEmpty },
          );
    },

    async countAllCatalogEntries(libraryID, options) {
      const [paperCount, globalCount] = await Promise.all([
        store.countConversations({
          libraryID,
          kind: "paper",
          allPapers: true,
        }),
        store.countConversations(
          { libraryID, kind: "global" },
          { includeEmpty: options.includeEmpty },
        ),
      ]);
      return paperCount + globalCount;
    },

    async listAllCatalogEntries(libraryID, limit, options) {
      const [paperRows, globalRows] = await Promise.all([
        store.listAllPaperConversationsByLibrary(libraryID, limit),
        store.listGlobalConversations(libraryID, limit, {
          includeEmpty: options.includeEmpty,
        }),
      ]);
      return sortCatalogEntries(
        [...paperRows, ...globalRows]
          .map((row) => store.fromSummary(row))
          .filter((row): row is ConversationCatalogEntry => Boolean(row)),
      );
    },

    async setCatalogTitle(conversationKey, _kind, title, titleAt) {
      await store.setConversationTitle(conversationKey, title, { titleAt });
    },

    async clearCatalogTitle(conversationKey, identity) {
      await store.setConversationTitle(conversationKey, "", identity);
    },

    loadTitleAt(conversationKey) {
      return store.getTitleAt(conversationKey);
    },

    async touchCatalogTitle(conversationKey, _kind, title, expectedGeneration) {
      await store.touchConversationTitle(
        conversationKey,
        title,
        expectedGeneration,
      );
    },

    hasStoredCatalogTitle(conversationKey) {
      return store.hasStoredConversationTitle(conversationKey);
    },

    async touchEmptyCatalogActivity(
      target,
      conversationKey,
      expectedGeneration,
      timestamp,
    ) {
      const entry = await conversationRepository.getCatalogEntry(target);
      if (!entry) return;
      await withConversationWriteLock(conversationKey, async () => {
        if (
          areConversationWritesFrozen(conversationKey) ||
          !isConversationWriteGenerationCurrent(
            conversationKey,
            expectedGeneration,
          )
        ) {
          return;
        }
        const current = await conversationRepository.getCatalogEntry(target);
        if (!current || current.instanceID !== entry.instanceID) return;
        await touchRuntimeEmptyCatalogActivity(
          current,
          timestamp,
          store.upsertSummary,
        );
      });
    },

    async deleteLegacyConversation(conversationKey) {
      await store.deleteConversation(conversationKey);
    },

    async deleteLocalConversationRows(conversationKey, _kind, identity) {
      await store.deleteConversationLocalRows(conversationKey, identity);
    },

    async preflightDeleteLocalConversationRows(conversationKey) {
      await store.preflightDeleteConversationLocalRows(conversationKey);
    },

    async appendMessage(conversationKey, message, instanceID) {
      await store.appendMessage(conversationKey, message, instanceID);
    },

    async writeSyncedMessages(conversationKey, params) {
      await store.writeSyncedMessages(conversationKey, params);
    },

    ...extra,
  };
}

const CLAUDE_CODE_STORE = createRuntimeStoreAdapter(
  {
    system: "claude_code",
    fromSummary: (summary) => fromRuntimeSummary("claude_code", summary),
    getSummary: getClaudeConversationSummary,
    loadConversation: loadClaudeConversation,
    loadConversationFilesJson: loadClaudeConversationFilesJson,
    loadConversationTexts: loadClaudeConversationTexts,
    deleteTurnMessages: deleteClaudeTurnMessages,
    ensureGlobalConversation: ensureClaudeGlobalConversation,
    ensurePaperConversation: ensureClaudePaperConversation,
    createGlobalConversation: createClaudeGlobalConversation,
    createPaperConversation: createClaudePaperConversation,
    listGlobalConversations: listClaudeGlobalConversations,
    listPaperConversations: listClaudePaperConversations,
    listAllPaperConversationsByLibrary:
      listAllClaudePaperConversationsByLibrary,
    countConversations: countClaudeConversations,
    setConversationTitle: setClaudeConversationTitle,
    getTitleAt: getClaudeConversationTitleAt,
    touchConversationTitle: touchClaudeConversationTitle,
    hasStoredConversationTitle: hasClaudeStoredConversationTitle,
    upsertSummary: upsertClaudeConversationSummary,
    deleteConversation: deleteClaudeConversation,
    deleteConversationLocalRows: deleteClaudeConversationLocalRows,
    preflightDeleteConversationLocalRows:
      preflightDeleteClaudeConversationLocalRows,
    appendMessage: appendClaudeMessage,
    writeSyncedMessages: writeClaudeSyncedMessages,
    clearConversationSessionMetadata: clearClaudeConversationSessionMetadata,
  },
  {
    providerCleanup: {
      operation: "claude_invalidate",
      system: "claude_code",
      scopeIsSessionWitness: true,
    },
  },
);

const CODEX_STORE = createRuntimeStoreAdapter(
  {
    system: "codex",
    fromSummary: (summary) => fromRuntimeSummary("codex", summary),
    getSummary: getCodexConversationSummary,
    loadConversation: loadCodexConversation,
    loadConversationFilesJson: loadCodexConversationFilesJson,
    loadConversationTexts: loadCodexConversationTexts,
    deleteTurnMessages: deleteCodexTurnMessages,
    ensureGlobalConversation: ensureCodexGlobalConversation,
    ensurePaperConversation: ensureCodexPaperConversation,
    createGlobalConversation: createCodexGlobalConversation,
    createPaperConversation: createCodexPaperConversation,
    listGlobalConversations: listCodexGlobalConversations,
    listPaperConversations: listCodexPaperConversations,
    listAllPaperConversationsByLibrary: listAllCodexPaperConversationsByLibrary,
    countConversations: countCodexConversations,
    setConversationTitle: setCodexConversationTitle,
    getTitleAt: getCodexConversationTitleAt,
    touchConversationTitle: touchCodexConversationTitle,
    hasStoredConversationTitle: hasCodexStoredConversationTitle,
    upsertSummary: upsertCodexConversationSummary,
    deleteConversation: deleteCodexConversation,
    deleteConversationLocalRows: deleteCodexConversationLocalRows,
    preflightDeleteConversationLocalRows:
      preflightDeleteCodexConversationLocalRows,
    appendMessage: appendCodexMessage,
    writeSyncedMessages: writeCodexSyncedMessages,
    clearConversationSessionMetadata: clearCodexConversationSessionMetadata,
  },
  {
    fork: {
      getLatestForkableAssistantTimestamp: (sourceConversationKey) =>
        getLatestCodexForkableAssistantTimestamp(sourceConversationKey),
      copyMessages: (params) => forkCodexConversationMessages(params),
    },
    afterDelete(conversationKey, instanceID) {
      releaseConversationScopeToken({
        profileSignature: getCodexProfileSignature(),
        conversationKey,
        instanceID,
      });
    },
    providerCleanup: {
      operation: "codex_archive",
      system: "codex",
      scopeIsSessionWitness: false,
    },
  },
);

/**
 * The conversation stores, by system.  A value that names neither runtime
 * store is served by the upstream store, as the repository always did.
 */
const ANTIGRAVITY_STORE = createRuntimeStoreAdapter(
  {
    system: "antigravity",
    fromSummary: (summary) => fromRuntimeSummary("antigravity", summary),
    getSummary: antigravityConversationStore.getSummary,
    loadConversation: antigravityConversationStore.loadConversation,
    loadConversationFilesJson:
      antigravityConversationStore.loadConversationFilesJson,
    loadConversationTexts: antigravityConversationStore.loadConversationTexts,
    deleteTurnMessages: antigravityConversationStore.deleteTurnMessages,
    ensureGlobalConversation:
      antigravityConversationStore.ensureGlobalConversation,
    ensurePaperConversation:
      antigravityConversationStore.ensurePaperConversation,
    createGlobalConversation:
      antigravityConversationStore.createGlobalConversation,
    createPaperConversation:
      antigravityConversationStore.createPaperConversation,
    listGlobalConversations:
      antigravityConversationStore.listGlobalConversations,
    listPaperConversations: antigravityConversationStore.listPaperConversations,
    listAllPaperConversationsByLibrary:
      antigravityConversationStore.listAllPaperConversationsByLibrary,
    countConversations: antigravityConversationStore.countConversations,
    setConversationTitle: antigravityConversationStore.setConversationTitle,
    getTitleAt: antigravityConversationStore.getTitleAt,
    touchConversationTitle: antigravityConversationStore.touchConversationTitle,
    hasStoredConversationTitle:
      antigravityConversationStore.hasStoredConversationTitle,
    upsertSummary: antigravityConversationStore.upsertSummary,
    deleteConversation: antigravityConversationStore.deleteConversation,
    deleteConversationLocalRows:
      antigravityConversationStore.deleteConversationLocalRows,
    preflightDeleteConversationLocalRows:
      antigravityConversationStore.preflightDeleteConversationLocalRows,
    appendMessage: antigravityConversationStore.appendMessage,
    writeSyncedMessages: antigravityConversationStore.writeSyncedMessages,
    clearConversationSessionMetadata:
      antigravityConversationStore.clearConversationSessionMetadata,
  },
  // No fork (ACP has none) and no provider cleanup (ACP cannot delete a
  // session; it stays in the agy data folder the plugin runs agy on).
  {},
);

const STORES: Readonly<
  Record<RuntimeConversationSystem, ConversationStoreAdapter>
> = {
  claude_code: CLAUDE_CODE_STORE,
  codex: CODEX_STORE,
  antigravity: ANTIGRAVITY_STORE,
};

function storeFor(system: ConversationSystem): ConversationStoreAdapter {
  return isRuntimeConversationSystem(system) ? STORES[system] : UPSTREAM_STORE;
}

/**
 * True when `target` expects no title time, or the chat's title was still
 * set at `expectedTitleAt` (0: no time recorded). Read under the chat's
 * write lock, so a rename cannot land between this and the write.
 */
async function titleStillAt(
  target: { system: ConversationSystem; expectedTitleAt?: number },
  conversationKey: number,
): Promise<boolean> {
  if (target.expectedTitleAt === undefined) return true;
  const now = await storeFor(target.system).loadTitleAt(conversationKey);
  return (now || 0) === target.expectedTitleAt;
}

export const conversationRepository = {
  async getCatalogEntry(
    target: ConversationCatalogMutationTarget,
  ): Promise<ConversationCatalogEntry | null> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return null;
    const entry = await storeFor(target.system).getCatalogEntry(
      conversationKey,
      target.kind,
    );
    return entry ? attachCatalogInstanceIdentity(entry) : null;
  },

  // The permanent key ledger and immutable instance ID identify the row. The
  // catalog-created timestamp remains a migration witness for legacy pending
  // intents. Returns null when no witness can be read — callers must treat that
  // as "unverifiable", never as "proceed".
  async getCatalogIdentityWitness(
    target: ConversationCatalogMutationTarget,
  ): Promise<ConversationCatalogIdentityWitness | null> {
    try {
      const entry = await conversationRepository.getCatalogEntry(target);
      if (!entry) return null;
      const catalogCreatedAt = normalizeTimestamp(entry.createdAt);
      if (!catalogCreatedAt) return null;
      const registered = await getRegisteredConversationScope(
        entry.conversationKey,
      );
      if (
        !registered ||
        !registered.valid ||
        registered.system !== entry.system ||
        registered.kind !== entry.kind ||
        registered.libraryID !== entry.libraryID ||
        (registered.paperItemID || null) !== (entry.paperItemID || null) ||
        !registered.instanceID
      ) {
        return null;
      }
      let catalogInstanceID = await getCatalogInstanceIDForScope({
        conversationKey: entry.conversationKey,
        system: entry.system,
        kind: entry.kind,
      });
      if (!catalogInstanceID) {
        // Legacy rows may have the new column but no value yet.  The registry
        // witness is already scope-validated, so backfill this one row before
        // allowing a destructive intent to be persisted.  If the write cannot
        // be observed, fail closed and quarantine rather than falling back to
        // the numeric key or deterministic conversation ID.
        await syncCatalogInstanceID({
          instanceID: registered.instanceID,
          conversationKey: entry.conversationKey,
          system: entry.system,
          kind: entry.kind,
        });
        catalogInstanceID = await getCatalogInstanceIDForScope({
          conversationKey: entry.conversationKey,
          system: entry.system,
          kind: entry.kind,
        });
      }
      if (catalogInstanceID !== registered.instanceID) return null;
      return {
        instanceID: registered.instanceID,
        catalogCreatedAt,
        conversationID:
          typeof entry.conversationID === "string"
            ? entry.conversationID.trim()
            : "",
      };
    } catch {
      // A witness that cannot be read is not a witness.
      return null;
    }
  },

  /**
   * One page of a conversation, oldest first: its newest `limit` messages
   * (RECENT_MESSAGE_WINDOW when not given), with `before` the `limit`
   * messages just before that one, or with `fromStart` its first ones.
   * This is the bounded read for the screen and for what a model is sent; a
   * reader that needs the whole conversation uses loadAllMessages or
   * loadMessageTexts.
   */
  async loadMessages(
    target: ConversationMessageTarget & {
      limit?: number;
      before?: StoredMessageCursor;
      fromStart?: boolean;
    },
  ): Promise<StoredChatMessage[]> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return [];
    const limit = normalizeLimit(target.limit, RECENT_MESSAGE_WINDOW);
    return storeFor(target.system).loadMessages(
      conversationKey,
      limit,
      target.before
        ? { before: target.before }
        : target.fromStart
          ? { fromStart: true }
          : undefined,
    );
  },

  /**
   * Every message of a conversation, oldest first, read a page at a time so
   * no single query grows with the conversation. For readers that need whole
   * messages; text-only readers use loadMessageTexts, which is cheaper.
   */
  async loadAllMessages(
    target: ConversationMessageTarget,
  ): Promise<StoredChatMessage[]> {
    const pages: StoredChatMessage[][] = [];
    let before: StoredMessageCursor | undefined;
    for (;;) {
      const page = await this.loadMessages({
        ...target,
        limit: RECENT_MESSAGE_WINDOW,
        before,
      });
      if (page.length) pages.unshift(page);
      const cursor = page.length ? storedMessageCursorOf(page[0]) : null;
      if (page.length < RECENT_MESSAGE_WINDOW || !cursor) break;
      before = cursor;
    }
    return pages.flat();
  },

  /**
   * The files every message of a conversation names: its attachments and
   * the images an agent generated. The bookkeeping of stored files reads
   * this: a file is in use while any message, however old, still names it.
   */
  async loadMessageFiles(
    target: ConversationMessageTarget,
  ): Promise<StoredMessageFiles[]> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return [];
    const rows = await storeFor(target.system).loadFilesJson(conversationKey);
    // An unreadable list names no file; the message loader drops it too.
    const list = <T>(json: string | undefined): T[] => {
      if (!json) return [];
      try {
        const parsed = JSON.parse(json) as unknown;
        return Array.isArray(parsed)
          ? parsed.filter(
              (entry): entry is T =>
                Boolean(entry) && typeof entry === "object",
            )
          : [];
      } catch {
        return [];
      }
    };
    return rows.map((row) => ({
      attachments: list<StoredMessageAttachment>(row.attachmentsJson),
      generatedImages: list<GeneratedChatImage>(row.generatedImagesJson),
    }));
  },

  /**
   * Every message of a conversation as text, oldest first, before
   * `beforeTimestamp` when given: what a past-chat reader needs, without
   * the screenshot, attachment and context data of loadMessages.
   */
  async loadMessageTexts(
    target: ConversationMessageTarget & { beforeTimestamp?: number },
  ): Promise<StoredMessageText[]> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return [];
    return storeFor(target.system).loadMessageTexts(
      conversationKey,
      target.beforeTimestamp,
    );
  },

  async deleteTurnMessages(target: DeleteTurnMessagesParams): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    const userTimestamp = normalizeTimestamp(target.userTimestamp);
    const assistantTimestamp = normalizeTimestamp(target.assistantTimestamp);
    await storeFor(target.system).deleteTurnMessages(
      target.reason,
      conversationKey,
      userTimestamp,
      assistantTimestamp,
      target.userMessageID,
      target.assistantMessageID,
      target.onBeforeCommit,
    );
  },

  async ensureCatalogEntry(
    params: EnsureCatalogEntryParams,
  ): Promise<ConversationCatalogEntry | null> {
    const libraryID = positiveIntOrZero(params.libraryID);
    const paperItemID = positiveIntOrZero(params.paperItemID);
    const conversationKey = positiveIntOrZero(params.conversationKey);
    if (!libraryID) return null;
    return storeFor(params.system).ensureCatalogEntry(params, {
      libraryID,
      paperItemID,
      conversationKey,
    });
  },

  async createCatalogEntry(
    params: CreateCatalogEntryParams,
  ): Promise<ConversationCatalogEntry | null> {
    const libraryID = positiveIntOrZero(params.libraryID);
    const paperItemID = positiveIntOrZero(params.paperItemID);
    if (!libraryID) return null;
    return storeFor(params.system).createCatalogEntry(params, {
      libraryID,
      paperItemID,
    });
  },

  async forkConversation(
    params: ForkConversationParams,
  ): Promise<ForkConversationResult | null> {
    if (params.system !== "upstream" && params.system !== "codex") {
      return null;
    }
    const fork = storeFor(params.system).fork;
    if (!fork) return null;
    const libraryID = positiveIntOrZero(params.libraryID);
    const paperItemID = positiveIntOrZero(params.paperItemID);
    const sourceConversationKey = positiveIntOrZero(
      params.sourceConversationKey,
    );
    const throughAssistantTimestamp = normalizeTimestamp(
      params.throughAssistantTimestamp,
    );
    if (!libraryID || !sourceConversationKey || !throughAssistantTimestamp) {
      return null;
    }
    if (params.kind === "paper" && !paperItemID) return null;

    // Forking reads a source snapshot and then performs several asynchronous
    // target/provider writes.  Serialize the whole lifecycle with Clear and
    // other conversation-owned writes; generation checks inside the copy
    // helper remain a defense-in-depth barrier for callers that bypass this
    // repository method.
    return withConversationWriteLock(sourceConversationKey, async () => {
      const sourceEntry = await conversationRepository.getCatalogEntry({
        system: params.system,
        kind: params.kind,
        conversationKey: sourceConversationKey,
      });
      if (!catalogEntryMatchesScope(sourceEntry, params)) return null;
      const sourceProviderSessionId =
        trimmedStringOrUndefined(sourceEntry.providerSessionId) || "";

      if (fork.getLatestForkableAssistantTimestamp) {
        const latestForkableAssistantTimestamp =
          await fork.getLatestForkableAssistantTimestamp(sourceConversationKey);
        if (latestForkableAssistantTimestamp !== throughAssistantTimestamp) {
          return null;
        }
      }

      const entry = await conversationRepository.createCatalogEntry({
        system: params.system,
        kind: params.kind,
        libraryID,
        paperItemID,
      });
      if (!entry) return null;

      // The catalog entry is created first so the fork can be told which
      // conversation it belongs to. Codex binds the Zotero scope header when it
      // creates the target conversation, and resume never rebinds it, so a fork
      // that inherits the source header would stay bound to the source scope.
      let forkedCodexThreadId: string | null = null;
      let forkedCodexPermissionRecord: string | undefined;
      if (params.system === "codex" && sourceProviderSessionId) {
        const discardForkEntry = async () => {
          await conversationRepository
            .deleteCatalogEntry({
              system: "codex",
              kind: entry.kind,
              conversationKey: entry.conversationKey,
              instanceID: entry.instanceID,
              conversationID: entry.conversationID,
            })
            .catch(() => {});
        };
        try {
          const forked = await codexAppServerForkService.forkThread({
            threadId: sourceProviderSessionId,
            targetConversationKey: entry.conversationKey,
            targetInstanceID: entry.instanceID,
          });
          forkedCodexThreadId = forked.threadId;
          forkedCodexPermissionRecord = forked.providerPermissionRecord;
        } catch (err) {
          await discardForkEntry();
          throw err;
        }
        if (!forkedCodexThreadId) {
          await discardForkEntry();
          return null;
        }
      }
      if (params.system === "codex" && forkedCodexThreadId) {
        const persistedProviderSession = await upsertCodexConversationSummary({
          conversationKey: entry.conversationKey,
          libraryID,
          kind: entry.kind,
          paperItemID: entry.paperItemID,
          createdAt: entry.createdAt,
          updatedAt: Date.now(),
          title: entry.title,
          providerSessionId: forkedCodexThreadId,
          // The fork keeps the Zotero write approval mode it was created
          // with; storing it keeps the first turn from replacing the fork.
          providerPermissionState: forkedCodexPermissionRecord,
          instanceID: entry.instanceID,
        });
        if (!persistedProviderSession) {
          await conversationRepository.deleteCatalogEntry({
            system: "codex",
            kind: entry.kind,
            conversationKey: entry.conversationKey,
            instanceID: entry.instanceID,
            conversationID: entry.conversationID,
            providerSessionId: forkedCodexThreadId,
          });
          await codexAppServerForkService
            .archiveThread({ threadId: forkedCodexThreadId })
            .catch(() => {});
          return null;
        }
      }

      const cleanupForkEntry = async () => {
        await conversationRepository.deleteCatalogEntry({
          system: params.system,
          kind: entry.kind,
          conversationKey: entry.conversationKey,
          instanceID: entry.instanceID,
          conversationID: entry.conversationID,
          providerSessionId: forkedCodexThreadId || undefined,
        });
        if (params.system === "codex" && forkedCodexThreadId) {
          await codexAppServerForkService
            .archiveThread({ threadId: forkedCodexThreadId })
            .catch(() => {});
        }
      };
      let copiedMessageCount = 0;
      let targetAnchorAssistantTimestamp = 0;
      try {
        const copyResult = await fork.copyMessages({
          sourceConversationKey,
          sourceInstanceID: sourceEntry.instanceID,
          sourceConversationID: sourceEntry.conversationID,
          targetConversationKey: entry.conversationKey,
          throughAssistantTimestamp,
          timestampBase: Date.now(),
        });
        copiedMessageCount = copyResult.copiedMessageCount;
        targetAnchorAssistantTimestamp =
          copyResult.targetAnchorAssistantTimestamp;
      } catch (err) {
        await cleanupForkEntry();
        throw err;
      }
      if (copiedMessageCount <= 0 || targetAnchorAssistantTimestamp <= 0) {
        await cleanupForkEntry();
        return null;
      }
      // Every answer of both conversations, as text rows: only the role
      // and the timestamp are used.
      const [sourceMessages, targetMessages] = await Promise.all([
        conversationRepository.loadMessageTexts({
          system: params.system,
          conversationKey: sourceConversationKey,
        }),
        conversationRepository.loadMessageTexts({
          system: params.system,
          conversationKey: entry.conversationKey,
        }),
      ]);
      const sourceAssistantTimestamps = sourceMessages
        .filter(
          (message) =>
            message.role === "assistant" &&
            message.timestamp <= throughAssistantTimestamp,
        )
        .map((message) => message.timestamp);
      const targetAssistantTimestamps = targetMessages
        .filter((message) => message.role === "assistant")
        .map((message) => message.timestamp);
      await copyPlanDocumentOwnersForFork({
        sourceConversationKey,
        targetConversationKey: entry.conversationKey,
        throughAssistantTimestamp,
        sourceAssistantTimestamps,
        targetAssistantTimestamps,
      });

      const titleSeed =
        trimmedStringOrUndefined(params.title) ||
        trimmedStringOrUndefined(sourceEntry?.title) ||
        "Forked chat";
      await conversationRepository.setCatalogTitle({
        system: params.system,
        kind: entry.kind,
        conversationKey: entry.conversationKey,
        title: `Fork: ${titleSeed}`,
      });

      const refreshed = await conversationRepository.getCatalogEntry({
        system: params.system,
        kind: entry.kind,
        conversationKey: entry.conversationKey,
      });
      const resultEntry = refreshed || entry;
      const forkLink = await recordConversationForkLink({
        targetConversationKey: resultEntry.conversationKey,
        targetInstanceID: resultEntry.instanceID,
        targetConversationID: resultEntry.conversationID,
        targetSystem: params.system,
        targetKind: resultEntry.kind,
        sourceConversationKey,
        sourceInstanceID: sourceEntry.instanceID,
        sourceConversationID: sourceEntry.conversationID,
        sourceSystem: params.system,
        sourceKind: sourceEntry.kind,
        sourceLibraryID: sourceEntry.libraryID,
        sourcePaperItemID: sourceEntry.paperItemID,
        sourceAssistantTimestamp: throughAssistantTimestamp,
        targetAnchorAssistantTimestamp,
        createdAt: Date.now(),
      }).catch(async (err) => {
        await cleanupForkEntry();
        throw err;
      });
      return {
        entry: resultEntry,
        copiedMessageCount,
        targetAnchorAssistantTimestamp,
        forkLink,
      };
    });
  },

  async listCatalogEntries(
    params: ConversationCatalogListParams,
  ): Promise<ConversationCatalogEntry[]> {
    const libraryID = positiveIntOrZero(params.libraryID);
    const paperItemID = positiveIntOrZero(params.paperItemID);
    const limit = params.limit === null ? null : normalizeLimit(params.limit);
    if (!libraryID) return [];
    return storeFor(params.system).listCatalogEntries(params, {
      libraryID,
      paperItemID,
      limit,
    });
  },

  /** How many rows listCatalogEntries reads for this scope with no limit. */
  async countCatalogEntries(
    params: ConversationCatalogCountParams,
  ): Promise<number> {
    const libraryID = positiveIntOrZero(params.libraryID);
    const paperItemID = positiveIntOrZero(params.paperItemID);
    if (!libraryID) return 0;
    return storeFor(params.system).countCatalogEntries(params, {
      libraryID,
      paperItemID,
    });
  },

  /**
   * One runtime's chats of a library, both kinds, newest first.
   * `includeEmpty` (default true) keeps a runtime's empty library chats; the
   * built-in runtime never lists them here.
   */
  async listAllCatalogEntries(params: {
    system: ConversationSystem;
    libraryID: number;
    limit?: number | null;
    includeEmpty?: boolean;
  }): Promise<ConversationCatalogEntry[]> {
    const libraryID = positiveIntOrZero(params.libraryID);
    const limit =
      params.limit === null ? null : normalizeLimit(params.limit, 100);
    if (!libraryID) return [];
    return storeFor(params.system).listAllCatalogEntries(libraryID, limit, {
      includeEmpty: params.includeEmpty !== false,
    });
  },

  /** How many rows listAllCatalogEntries reads with no limit. */
  async countAllCatalogEntries(params: {
    system: ConversationSystem;
    libraryID: number;
    includeEmpty?: boolean;
  }): Promise<number> {
    const libraryID = positiveIntOrZero(params.libraryID);
    if (!libraryID) return 0;
    return storeFor(params.system).countAllCatalogEntries(libraryID, {
      includeEmpty: params.includeEmpty !== false,
    });
  },

  /**
   * Sets a chat's title: a user's rename, stamped now, or with `titleAt` a
   * title sync carries with its own time (titleTime.ts). With
   * `expectedTitleAt` (sync), only while the title is still the one set at
   * that time: a rename made since is later and wins.
   */
  async setCatalogTitle(
    target: ConversationCatalogMutationTarget & {
      title: string;
      titleAt?: number;
      expectedTitleAt?: number;
    },
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    await withConversationWriteLock(conversationKey, async () => {
      if (areConversationWritesFrozen(conversationKey)) return;
      if (
        target.expectedGeneration !== undefined &&
        !isConversationWriteGenerationCurrent(
          conversationKey,
          target.expectedGeneration,
        )
      ) {
        return;
      }
      if (!(await titleStillAt(target, conversationKey))) return;
      await storeFor(target.system).setCatalogTitle(
        conversationKey,
        target.kind,
        target.title,
        target.titleAt,
      );
    });
  },

  /**
   * Removes a chat's title, for sync: `titleAt` is that version's time, and
   * `expectedTitleAt` as for setCatalogTitle.
   */
  async clearCatalogTitle(
    target: ConversationCatalogMutationTarget & {
      titleAt?: number;
      expectedTitleAt?: number;
    },
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    await withConversationWriteLock(conversationKey, async () => {
      if (!(await titleStillAt(target, conversationKey))) return;
      await storeFor(target.system).clearCatalogTitle(conversationKey, {
        instanceID: target.instanceID,
        conversationID: target.conversationID,
        inTransaction: target.inTransaction,
        titleAt: target.titleAt,
      });
    });
  },

  /**
   * Every chat's change counter (chatRevisions.ts), by conversation key
   * (keys are unique across all stores): it moves whenever anything a chat
   * sends to other computers changes.
   */
  loadChatChangeCounters(): Promise<Map<number, number>> {
    return loadChatRevisions();
  },

  /** When a chat's title was set (titleTime.ts); 0 when unknown. */
  async loadCatalogTitleAt(target: ConversationMessageTarget): Promise<number> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return 0;
    return storeFor(target.system).loadTitleAt(conversationKey);
  },

  async touchCatalogTitle(
    target: ConversationCatalogMutationTarget & { title: string },
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    await storeFor(target.system).touchCatalogTitle(
      conversationKey,
      target.kind,
      target.title,
      target.expectedGeneration,
    );
  },

  /**
   * Whether the conversation has a title of its own (generated, seeded or
   * typed). Without one, its catalog title is the first user message.
   */
  async hasStoredCatalogTitle(
    target: ConversationMessageTarget,
  ): Promise<boolean> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return false;
    return storeFor(target.system).hasStoredCatalogTitle(conversationKey);
  },

  async touchEmptyCatalogActivity(
    target: ConversationCatalogMutationTarget & { timestamp?: number },
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    const expectedGeneration =
      target.expectedGeneration ??
      getConversationWriteGeneration(conversationKey);
    // The upstream variants of this touch rewrite created_at, which is the
    // immutable identity witness a queued deletion is verified against. Moving
    // it would make the finalizer classify the user's own deletion as "stale"
    // and silently abandon it, so a conversation awaiting deletion is never
    // touched. (Nothing should be adopting such a conversation anyway — see
    // resolveFreshConversationDraft — this is the backstop.)
    if (pendingDeletionStore.isConversationPendingDeletion(conversationKey)) {
      return;
    }
    const timestamp = normalizeTimestamp(target.timestamp, Date.now());
    await storeFor(target.system).touchEmptyCatalogActivity(
      target,
      conversationKey,
      expectedGeneration,
      timestamp,
    );
  },

  async deleteCatalogEntry(
    target: ConversationCatalogMutationTarget,
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    // Once the permanent ledger is active, even internal rollback paths must
    // use the same identity-bound local deletion primitive as user deletion.
    // The legacy direct helpers remain only for pre-migration test/upgrade
    // databases that have no ledger witness yet.
    if (target.instanceID) {
      await conversationRepository.deleteLocalConversationRows({
        ...target,
        conversationKey,
      });
      scheduleConversationCleanupJobsChangedNotification();
      return;
    }
    const store = storeFor(target.system);
    await store.deleteLegacyConversation(conversationKey, target.kind);
    store.afterDelete?.(conversationKey, target.instanceID);
    await deleteConversationForkLink(conversationKey).catch(() => {});
  },

  async deleteLocalConversationRows(
    target: ConversationCatalogMutationTarget,
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    const store = storeFor(target.system);
    const providerCleanup = store.providerCleanup;
    const providerSessionId = String(target.providerSessionId || "").trim();
    const hasClaudeScopeWitness =
      Boolean(providerCleanup?.scopeIsSessionWitness) &&
      Boolean(target.providerScope?.scopeType && target.providerScope.scopeId);
    const cleanupParams =
      (providerSessionId || hasClaudeScopeWitness) && providerCleanup
        ? [
            {
              operation: providerCleanup.operation,
              system: providerCleanup.system,
              conversationKey,
              instanceID: target.instanceID,
              conversationKind: target.kind,
              libraryID: target.libraryID,
              paperItemID: target.paperItemID,
              providerScope: target.providerScope,
              providerSessionId,
            },
          ]
        : [];
    for (const cleanup of target.additionalProviderCleanup || []) {
      const allowEmptyClaudeWitness =
        cleanup.system === "claude_code" &&
        Boolean(
          cleanup.providerScope?.scopeType &&
          cleanup.providerScope.scopeId &&
          target.instanceID,
        );
      if (!cleanup.providerSessionId.trim() && !allowEmptyClaudeWitness)
        continue;
      if (
        cleanupParams.some(
          (existing) =>
            existing.operation === cleanup.operation &&
            existing.system === cleanup.system &&
            existing.providerSessionId === cleanup.providerSessionId,
        )
      ) {
        continue;
      }
      cleanupParams.push({
        operation: cleanup.operation,
        system: cleanup.system,
        conversationKey,
        instanceID: target.instanceID,
        conversationKind: target.kind,
        libraryID: target.libraryID,
        paperItemID: target.paperItemID,
        providerScope: cleanup.providerScope,
        providerSessionId: cleanup.providerSessionId.trim(),
      });
    }
    if (cleanupParams.length) await initConversationCleanupJobs();
    const onCommit = cleanupParams.length
      ? async () => {
          for (const cleanup of cleanupParams) {
            const job =
              await enqueueConversationCleanupJobInTransaction(cleanup);
            if (!job) {
              throw new Error(
                "Provider cleanup job could not be persisted with local deletion",
              );
            }
          }
        }
      : undefined;
    await store.deleteLocalConversationRows(conversationKey, target.kind, {
      instanceID: target.instanceID,
      conversationID: target.conversationID,
      onBeforeCommit: target.onBeforeCommit,
      onCommit,
    });
    store.afterDelete?.(conversationKey, target.instanceID);
    notifyBackgroundCleanupNeeded();
  },

  /**
   * The messages that left a chat with a reason (messageRemovals.ts): the
   * user's deletions, and the messages the length limit trimmed, as stored.
   */
  async loadMessageRemovals(target: ConversationMessageTarget): Promise<{
    deletions: MessageDeletion[];
    carried: CarriedMessage<StoredChatMessage>[];
  }> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return { deletions: [], carried: [] };
    return loadMessageRemovals<StoredChatMessage>(
      target.system,
      conversationKey,
    );
  },

  /**
   * Writes a chat's messages as multi-device sync decided them, under the
   * chat's write lock and in one database transaction: the messages named by
   * `removeSyncIds` go, `messages` are stored with their own ID, order and
   * stamp, `deletions` are recorded, and `inTransaction` (sync's own
   * bookkeeping) commits with them.
   * A runtime chat whose messages came from another computer no longer
   * matches its local provider session, so the store detaches the session
   * in the same transaction and the next turn starts a fresh one with the
   * history replayed. `beforeWrite`
   * runs inside the lock just before the write; it may throw to leave the
   * chat as it is. `afterWrite` runs inside the lock after the commit.
   */
  async writeSyncedMessages(
    params: SyncedMessagesWrite & {
      system: ConversationSystem;
      conversationKey: number;
      beforeWrite?: () => Promise<void>;
      afterWrite?: () => Promise<void>;
    },
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(params.conversationKey);
    if (!conversationKey) throw new Error("No conversation to write");
    const store = storeFor(params.system);
    await withConversationWriteLock(conversationKey, async () => {
      if (
        areConversationWritesFrozen(conversationKey) ||
        pendingDeletionStore.isConversationPendingDeletion(conversationKey)
      ) {
        throw new Error(
          `Conversation ${conversationKey} is being deleted or changed`,
        );
      }
      await params.beforeWrite?.();
      await store.writeSyncedMessages(conversationKey, {
        removeSyncIds: params.removeSyncIds,
        highlightUpdates: params.highlightUpdates,
        messages: params.messages,
        deletions: params.deletions,
        instanceID: params.instanceID,
        inTransaction: params.inTransaction,
      });
      await params.afterWrite?.();
    });
  },

  /**
   * Deletes a chat as multi-device sync decided (the user deleted it on
   * another computer), under the chat's write lock. `beforeDelete` runs
   * inside the lock just before; it may throw to leave the chat as it is.
   */
  async deleteSyncedConversation(params: {
    target: ConversationCatalogMutationTarget;
    beforeDelete?: () => Promise<void>;
  }): Promise<void> {
    const conversationKey = positiveIntOrZero(params.target.conversationKey);
    if (!conversationKey) return;
    await withConversationWriteLock(conversationKey, async () => {
      if (
        areConversationWritesFrozen(conversationKey) ||
        pendingDeletionStore.isConversationPendingDeletion(conversationKey)
      ) {
        throw new Error(
          `Conversation ${conversationKey} is being deleted or changed`,
        );
      }
      await params.beforeDelete?.();
      await conversationRepository.deleteCatalogEntry(params.target);
    });
  },

  async preflightDeleteLocalConversationRows(
    target: ConversationCatalogMutationTarget,
  ): Promise<void> {
    const conversationKey = positiveIntOrZero(target.conversationKey);
    if (!conversationKey) return;
    await storeFor(target.system).preflightDeleteLocalConversationRows(
      conversationKey,
    );
  },
};
