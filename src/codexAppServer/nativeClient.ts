import { beginRuntimeTurn } from "../agent/runtimeTurnsInFlight";
import { areMemoryFileWriteTargets } from "../agent/authorization/memoryFiles";
import { appLogger } from "../core/logging";
import { resolveRequestContentInputs } from "../agent/model/messageBuilder";
import { resolveSharedCodexAppServerPath } from "./binaryPath";
import { createAbortController } from "../utils/apiHelpers";
import { readNativeQuestions } from "./nativeQuestions";
import { JsonRpcResponseError } from "../utils/stdioJsonRpcConnection";
import { t } from "../utils/i18n";
import type {
  ChatMessage,
  MessageContent,
  ReasoningConfig,
  ReasoningEvent,
  TextContent,
  UsageStats,
} from "../shared/llm";
import type {
  AgentConfirmationResolution,
  AgentPendingAction,
  AgentPendingField,
  AgentRuntimeRequest,
} from "../agent/types";
import type { CodexConversationKind, PaperContextRef } from "../shared/types";
import { NOTE_EDITING_QUOTE_BLOCK_GUIDANCE } from "../shared/quoteGuidance";
import {
  AGENT_ACTION_CONTRACT,
  ANSWER_FIGURE_CONTRACT,
  CORE_RESEARCH_CONTRACT,
  PAPER_CITATION_CONTRACT,
  RUNTIME_CAPABILITY_CONTEXT,
  SEARCH_ROUTING_CONTRACT,
} from "../shared/instructionContracts";
import {
  addZoteroMcpToolActivityObserver,
  collectZoteroMcpTurnToolGuidance,
  ZOTERO_MCP_SERVER_NAME,
  ZOTERO_MCP_SAFE_READ_TOOL_NAMES,
  getZoteroMcpServerName,
  qualifyZoteroMcpToolName,
  registerScopedZoteroMcpScope,
  resolveConversationScopeToken,
  updateScopedZoteroMcpScope,
  type ZoteroMcpActiveScope,
  type ZoteroMcpToolActivityEvent,
} from "../agent/mcp/server";
import { CONNECTED_RUNTIME_EFFECT_WORK_CATEGORY } from "../agent/workCategory";
import {
  buildLegacyCodexAppServerChatInput,
  insertCodexPastChatTurnInput,
  prepareCodexAppServerChatTurn,
  type CodexAppServerUserInput,
} from "../utils/codexAppServerInput";
import {
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  getCodexAppServerProcessForThread,
  getOrCreateCodexAppServerProcess,
  isCodexAppServerThreadStartInstructionsUnsupportedError,
  resolveCodexAppServerReasoningParams,
  resolveCodexAppServerTurnInputWithFallback,
  retireCodexAppServerProcessAfterTurnFailure,
  runCodexAppServerTurnOnCachedProcess,
  waitForCodexAppServerThreadCompacted,
  waitForCodexAppServerTurnCompletion,
  type CodexAppServerAgentMessageDeltaEvent,
  type CodexAppServerItemEvent,
  type CodexAppServerProcess,
} from "../utils/codexAppServerProcess";
import {
  clearCodexConversationSessionMetadata,
  forgetCodexThread,
  rememberCodexThreadProject,
  getCodexConversationSummary,
  upsertCodexConversationSummary,
} from "./store";
import {
  getCodexDefaultProjectIdPref,
  getCodexNativeSkillModePref,
  isCodexZoteroMcpToolsEnabled,
  readCodexPermissionStatePref,
} from "./prefs";
import {
  getCodexPermissionCapabilities,
  isCodexMethodNotFound,
  resolveCodexPermissionExecution,
  resolveCodexPermissionPreference,
  type CodexPermissionCapabilities,
  type CodexPermissionExecution,
} from "./permissionProfiles";
import { openCodexLivePermissionMode } from "./livePermissionMode";
import type { LivePermissionModeRegistration } from "../agent/steering/livePermissionMode";
import {
  codexZoteroMcpWriteApprovalMode,
  deserializeCodexPermissionState,
  readCodexProviderMcpWriteApproval,
  serializeCodexProviderPermissionRecord,
  withReadOnlyAsking,
  type CodexPermissionState,
} from "./permissionState";
import { getCodexProfileSignature } from "./constants";
import { isEphemeralConversationKey } from "../shared/conversationKeySpace";
import {
  assertRequiredCodexZoteroMcpToolsReady,
  buildCodexZoteroMcpThreadConfig,
  buildDisabledUserLevelZoteroMcpServer,
  preflightCodexZoteroMcpServer,
  REQUIRED_CODEX_RAW_PDF_MCP_TOOL_NAMES,
  type CodexNativeMcpSetupStatus,
} from "./mcpSetup";
import {
  buildCodexNativeSkillInstructionBlock,
  buildCodexNativeSkillRequest,
  resolveExplicitCodexNativeSkillIds,
  resolveCodexNativeSkills,
  type CodexNativeSkillContext,
} from "./nativeSkills";
import {
  buildCodexNativePriorReadContextBlock,
  recordCodexNativeReadActivity,
} from "./nativeContextLedger";
import { buildNotesDirectoryConfigSection } from "../utils/notesDirectoryConfig";
import { buildAgentFilesInstructionForScope } from "../utils/agentFilesDirectory";
import {
  externalRuntimeCommandEffect,
  externalRuntimeFileEffect,
  recordExternalRuntimeEffect,
  type ExternalRuntimeEffect,
  type ExternalRuntimeEffectOutcome,
} from "../agent/contracts/externalRuntimeEffects";
import {
  renderRuntimePromptBlocks,
  type RuntimePromptInput,
} from "../agent/context/turnPromptBlocks";
import { prepareSinglePaperExternalContext } from "../agent/context/paperPromptContext";
import type { QuoteCitation } from "../shared/types";
import { resolveTurnUserRequestText } from "../agent/context/turnMaterial";
import { renderAttachedFilesPromptBlocks } from "../shared/attachedFilesPromptText";
import {
  CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
  resolveCodexNativeRuntimeCwd,
} from "./runtimeCwd";
import { getCanonicalSkillFilePath } from "../agent/skills/nativeSkillPaths";
import {
  prepareCodexSkillProjections,
  withCodexSkillDisableRules,
} from "./skillProjection";
import { loadLatestDocumentForRun } from "../agent/documents/store";
import { areEquivalentLocalPaths } from "../utils/localPath";
import {
  acquireLocalDocumentPathLease,
  LocalDocumentPathStreamRedactor,
} from "../agent/privacy/localDocumentPathRedaction";
import { validateLocalPdfDocumentBatch } from "../agent/context/localDocumentBatch";
import { RAW_PDF_TRANSPORT_POLICY_BLOCK } from "../agent/context/rawPdfTransportPolicy";
import {
  areConversationWritesFrozen,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
  withConversationWriteLock,
} from "../shared/conversationWriteFence";
import { enqueueConversationCleanupJob } from "../core/conversations/conversationCleanupJobs";
import { settleExternalTurn } from "../agent/execution/externalTurnSettlement";
import { isCodexNativeItemType } from "./nativeActivityStages";
import { recordOrEmpty, trimmedString } from "../core/values";
import { openCodexTurnSteering } from "./turnSteering";
import type { TurnSteeringRegistration } from "../agent/steering/turnSteering";

const CODEX_APP_SERVER_SERVICE_NAME = "llm_for_zotero";
export const NO_CODEX_APP_SERVER_THREAD_TO_COMPACT_MESSAGE =
  "No Codex context to compact yet. Send a message first.";

export type CodexNativeConversationScope = {
  profileSignature?: string;
  conversationKey: number;
  instanceID?: string;
  conversationGeneration?: number;
  libraryID: number;
  kind: CodexConversationKind;
  paperItemID?: number;
  activeItemId?: number;
  activeContextItemId?: number;
  activeNoteId?: number;
  activeNoteKind?: "item" | "standalone";
  activeNoteTitle?: string;
  activeNoteParentItemId?: number;
  libraryName?: string;
  paperTitle?: string;
  paperContext?: PaperContextRef;
  title?: string;
};

export type CodexNativeStoreHooks = {
  loadProviderSessionId?: () => Promise<string | undefined>;
  loadProviderPermissionState?: () => Promise<string | undefined>;
  persistProviderSessionId?: (threadId: string) => Promise<void>;
  persistProviderSession?: (params: {
    threadId: string;
    permissionState?: string;
  }) => Promise<void>;
  clearProviderSessionId?: () => Promise<void>;
};

type StoredCodexProviderSession = Readonly<{
  threadId: string;
  appliedPermissionState?: CodexPermissionState;
  /** The Zotero write approval mode the stored thread was created with. */
  appliedMcpWriteApproval: "writes" | "auto";
}>;

export type CodexNativeTurnResult = {
  agentRunId?: string;
  text: string;
  threadId: string;
  turnId?: string;
  documentId?: string;
  resumed: boolean;
  diagnostics?: CodexNativeDiagnostics;
  verificationFailure?: string;
};

export type CodexNativeApprovalRequest = {
  signal?: AbortSignal;
  method: string;
  params: unknown;
  /** The Zotero MCP server name of the turn that received the request. */
  zoteroMcpServerName?: string;
};

export type CodexNativeApprovalDecision = {
  approved: boolean;
  response: unknown;
  reason: string;
  target?: string;
};

type NativeThreadResolution = {
  projectId: string;
  threadId: string;
  resumed: boolean;
  developerInstructionsAccepted: boolean;
  threadSource?: string;
  effectivePermissionSettings?: EffectiveCodexThreadSettings;
  replacedThreadId?: string;
  providerSessionPersistencePending?: boolean;
};

type EffectiveCodexThreadSettings = {
  threadId: string;
  approvalPolicy?: string;
  approvalsReviewer?: string;
  permissionProfileId?: string;
};

type NativeContextPlacement =
  | "developer-instructions"
  | "latest-user-prefix"
  | "both-for-legacy-fallback";

export type CodexNativeDiagnostics = {
  threadId: string;
  threadSource?: string;
  profileSignature: string;
  libraryID: number;
  libraryName?: string;
  mcpServerName?: string;
  mcpReady: boolean;
  mcpToolNames: string[];
  skillIds: string[];
  historyVerified?: boolean;
};

const CODEX_APP_SERVER_APPROVAL_REQUEST_METHODS = [
  "item/tool/requestUserInput",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
  "tool/requestUserInput",
  "approval/request",
  "approval/requested",
  "turn/approval/request",
  "execCommandApproval",
  "applyPatchApproval",
];

const DISALLOWED_ZOTERO_MCP_APPROVAL_MARKERS = ["zotero_confirm_action"];
const DISALLOWED_ZOTERO_MCP_AUTO_APPROVAL_TOOLS = new Set([
  "run_command",
  "file_io",
  "zotero_script",
  ...DISALLOWED_ZOTERO_MCP_APPROVAL_MARKERS,
]);
const TRUSTED_ZOTERO_MCP_AUTO_APPROVAL_TOOL_NAMES = new Set<string>(
  [...ZOTERO_MCP_SAFE_READ_TOOL_NAMES].filter(
    (name) => !DISALLOWED_ZOTERO_MCP_AUTO_APPROVAL_TOOLS.has(name),
  ),
);
const TRUSTED_ZOTERO_MCP_APPROVAL_METHODS = new Set([
  "item/tool/requestUserInput",
  "tool/requestUserInput",
  "approval/request",
  "approval/requested",
  "turn/approval/request",
]);
const CODEX_APP_SERVER_BUILT_IN_APPROVAL_REQUEST_METHODS = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "execCommandApproval",
  "applyPatchApproval",
];
const CODEX_NATIVE_HISTORY_VERIFICATION_TTL_MS = 5 * 60 * 1000;
const CODEX_APP_SERVER_GUARDIAN_REVIEW_COMPLETED_METHOD =
  "item/autoApprovalReview/completed";
const nativeHistoryVerificationState = new Map<string, number>();

function createNativeClientAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value || "");
  }
}

function firstNonEmptyString(
  record: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string {
  for (const key of keys) {
    const value = trimmedString(record[key]);
    if (value) return value;
  }
  return "";
}

function collectNestedRecords(value: unknown): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  const visit = (entry: unknown): void => {
    const record = recordOrEmpty(entry);
    if (!Object.keys(record).length) return;
    records.push(record);
    for (const nested of Object.values(record)) {
      if (nested && typeof nested === "object") visit(nested);
    }
  };
  visit(value);
  return records;
}

function findNestedString(value: unknown, keys: ReadonlyArray<string>): string {
  for (const record of collectNestedRecords(value)) {
    const candidate = firstNonEmptyString(record, keys);
    if (candidate) return candidate;
  }
  return "";
}

function findCommandPreview(params: unknown): string {
  const command = findNestedString(params, [
    "command",
    "cmd",
    "argv",
    "fullCommand",
    "full_command",
  ]);
  if (command) return command;
  for (const record of collectNestedRecords(params)) {
    const argv = record.argv || record.args;
    if (Array.isArray(argv)) {
      const pieces = argv.map((entry) => trimmedString(entry)).filter(Boolean);
      if (pieces.length) return pieces.join(" ");
    }
  }
  return "";
}

function findPathSummary(params: unknown): string {
  return findNestedString(params, [
    "path",
    "filePath",
    "file_path",
    "targetPath",
    "target_path",
    "cwd",
  ]);
}

function appendTextField(
  fields: AgentPendingField[],
  id: string,
  label: string,
  value: string,
): void {
  if (!value) return;
  fields.push({ type: "text", id, label, value });
}

function buildCodexNativeApprovalSummary(
  request: CodexNativeApprovalRequest,
): string {
  if (request.method === "item/commandExecution/requestApproval") {
    const command = findCommandPreview(request.params);
    return command ? `Command: ${command}` : "Command execution approval";
  }
  if (request.method === "item/fileChange/requestApproval") {
    const path = findPathSummary(request.params);
    return path ? `File change: ${path}` : "File-change approval";
  }
  if (request.method === "item/permissions/requestApproval") {
    const permissions = recordOrEmpty(
      recordOrEmpty(request.params).permissions,
    );
    const fileSystem = recordOrEmpty(permissions.fileSystem);
    const network = recordOrEmpty(permissions.network);
    const pieces = [
      fileSystem.read ? "filesystem read" : "",
      fileSystem.write ? "filesystem write" : "",
      network.enabled !== undefined ? "network" : "",
    ].filter(Boolean);
    return pieces.length
      ? `Permissions: ${pieces.join(", ")}`
      : "Permission request";
  }
  if (request.method === "execCommandApproval") {
    const command = findCommandPreview(request.params);
    return command ? `Legacy command: ${command}` : "Legacy command approval";
  }
  if (request.method === "applyPatchApproval") {
    return "Legacy patch approval";
  }
  return "Codex native approval";
}

const CODEX_APPROVAL_FILE_PATH_KEYS = [
  "path",
  "filePath",
  "file_path",
  "targetPath",
  "target_path",
] as const;

/**
 * Every path a file-change approval names, in the order the card shows them.
 *
 * An approval may carry one `path` or a whole `changes` map keyed by path, and
 * the receipt has to name all of them: a target the host displayed but left out
 * of the receipt is a change nobody can audit afterwards.
 */
function collectCodexApprovalFilePaths(params: unknown): string[] {
  const paths: string[] = [];
  const add = (value: unknown): void => {
    const path = trimmedString(value);
    if (path && !paths.includes(path)) paths.push(path);
  };
  for (const record of collectNestedRecords(params)) {
    const changes = record.changes;
    if (changes && typeof changes === "object" && !Array.isArray(changes)) {
      for (const key of Object.keys(changes)) add(key);
    }
    for (const key of CODEX_APPROVAL_FILE_PATH_KEYS) add(record[key]);
  }
  return paths;
}

/**
 * The catalogued effect a Codex approval request is asking to perform.
 *
 * Only the two methods that change something outside the host produce an
 * effect. A permission request grants Codex a capability but writes nothing by
 * itself, and a question changes nothing at all, so neither mints a receipt —
 * the effects they later enable arrive here as their own approvals.
 */
export function describeCodexNativeApprovalEffect(
  request: CodexNativeApprovalRequest,
): ExternalRuntimeEffect | null {
  switch (request.method) {
    case "item/commandExecution/requestApproval":
    case "execCommandApproval":
      return externalRuntimeCommandEffect(
        "codex_native",
        findCommandPreview(request.params),
      );
    case "item/fileChange/requestApproval":
    case "applyPatchApproval": {
      const paths = collectCodexApprovalFilePaths(request.params);
      return externalRuntimeFileEffect(
        "codex_native",
        paths.length ? paths : [findPathSummary(request.params)],
      );
    }
    default:
      return null;
  }
}

/** The trace row for what Codex itself did, distinct from the card that asked. */
function codexNativeEffectActivityText(decision: {
  effect: ExternalRuntimeEffect;
  outcome: ExternalRuntimeEffectOutcome;
}): string {
  const command = decision.effect.operation === "command_execute";
  return decision.outcome === "executed"
    ? command
      ? "Codex ran an approved shell command"
      : "Codex applied an approved file change"
    : command
      ? "Codex shell command denied"
      : "Codex file change denied";
}

/**
 * The trace row carrying one connected-client effect and its receipt.
 *
 * Every one of these rows shares a constant tool name and one of four fixed
 * sentences, so what tells two of them apart is the effect itself: the paths,
 * or the command fingerprint. They travel in `args`, which the visible dedupe
 * key reads, so two approvals seconds apart stay two rows instead of merging
 * into one — and stay auditable in the row's own details.
 */
export function buildCodexNativeEffectActivityEvent(decision: {
  effect: ExternalRuntimeEffect;
  outcome: ExternalRuntimeEffectOutcome;
  callId: string;
  receipt: import("../agent/contracts/types").AgentActionReceipt;
}): import("../agent/types").AgentEvent {
  return {
    type: "codex_tool_activity",
    itemId: `codex-effect:${decision.callId}`,
    phase: "completed",
    toolName: "codex_native_effect",
    args: { targets: decision.effect.requestedTargets },
    ok: decision.outcome === "executed",
    text: codexNativeEffectActivityText(decision),
    actionReceipts: [decision.receipt],
    workCategory: CONNECTED_RUNTIME_EFFECT_WORK_CATEGORY,
  };
}

/**
 * The trace row for a Zotero MCP call Codex made.
 *
 * The server name and the call's mutability travel with the row because the
 * bridge is the only place that still knows them: a panel that had to
 * recognise the server from a tool name would be back to inferring meaning
 * from identity.
 */
export function buildCodexMcpToolActivityEvent(
  event: ZoteroMcpToolActivityEvent,
  correlationId?: string,
): import("../agent/types").AgentEvent {
  const itemId = correlationId || event.requestId;
  // A running call's progress moves that call's row; it is not a row.
  if (event.phase === "progress")
    return { type: "tool_progress", callId: itemId, ...event.progress };
  return {
    type: "codex_tool_activity",
    itemId,
    phase: event.phase,
    toolName: event.toolName,
    toolLabel: event.toolLabel,
    serverName: event.serverName,
    args: event.arguments,
    ok: event.ok,
    text: event.error,
    actionReceipts: event.actionReceipts,
    workCategory: event.workCategory,
    mutability: event.mutability,
  };
}

/**
 * A Zotero MCP activity event, with the key of the call it belongs to when
 * this turn could pair the protocol's two identity spaces.
 */
export type CodexNativeMcpToolActivityEvent = ZoteroMcpToolActivityEvent & {
  correlationId?: string;
};

/** A native item, with that same key when the item is one of those calls. */
export type CodexNativeItemEvent = CodexAppServerItemEvent & {
  correlationId?: string;
};

/**
 * The two names one Zotero MCP call carries inside a native turn.
 *
 * The app server announces the call as an item of its own protocol, named by
 * the model's function-call id (`call_...`) and carrying the server and the
 * tool it is about. The Zotero MCP server sees the same call arrive over
 * JSON-RPC and names it by that request's id. Neither id appears in the other
 * stream, and this client is the only place that sees both: the item
 * notification is delivered here, and the MCP observer fires here.
 *
 * So the pairing is made here, from the identity both streams state -- this
 * turn's configured server and the tool's name -- and in the order the calls
 * happened. Which stream speaks first is not assumed, because the protocol
 * does not promise it: the first side to arrive opens a pair and is given its
 * key, and the second side claims that pair and is given the same key. The
 * panel then merges two rows because they are one call, not because one went
 * past recently enough to look like the other.
 *
 * Two calls of one tool that are open at the same time are refused outright:
 * the two streams are delivered independently, so nothing in this turn can
 * say which item belongs to which request, and a row merging one call's
 * arguments with the other's receipts would be a single wrong row. A call
 * this cannot pair keeps its own key instead: two rows for one call is a
 * smaller lie than one wrong row for two calls.
 */
export function createCodexNativeMcpCallCorrelator(serverName?: string) {
  const expectedServer = trimmedString(serverName);
  type OpenPair = { key: string; hasRequest: boolean; hasItem: boolean };
  const openPairsByTool = new Map<string, OpenPair[]>();
  // `null` records a side this turn refused to pair, so asking again answers
  // the same instead of opening a fresh pair a later call could claim.
  const keyByRequestId = new Map<string, string | null>();
  const keyByItemId = new Map<string, string | null>();
  let minted = 0;

  /**
   * The key for one call, or nothing when this turn cannot tell which call
   * it is.
   *
   * Pairing is only trustworthy while calls of a tool are one at a time: the
   * item notifications and the MCP observer are delivered independently, so
   * two calls of one tool that are open together cannot be ordered against
   * each other. Claiming by arrival order there would put one call's
   * arguments in the same row as the other call's receipts -- a single wrong
   * row, which is worse than the two right ones this refuses with. The open
   * pairs are dropped at the same time, so the turn recovers for the next
   * call rather than staying ambiguous to its end.
   */
  const claim = (
    toolName: string,
    side: "request" | "item",
  ): string | undefined => {
    const open = openPairsByTool.get(toolName) || [];
    if (open.length > 1) {
      openPairsByTool.delete(toolName);
      return undefined;
    }
    const [pending] = open;
    if (pending) {
      const opposite =
        side === "request"
          ? pending.hasItem && !pending.hasRequest
          : pending.hasRequest && !pending.hasItem;
      if (!opposite) {
        // The same side twice: a second call opened while the first is still
        // unpaired.
        openPairsByTool.delete(toolName);
        return undefined;
      }
      openPairsByTool.delete(toolName);
      return pending.key;
    }
    minted += 1;
    openPairsByTool.set(toolName, [
      {
        key: `codex-call:${minted}`,
        hasRequest: side === "request",
        hasItem: side === "item",
      },
    ]);
    return `codex-call:${minted}`;
  };

  return {
    /** The key for one Zotero MCP request, stable across its two phases. */
    correlateRequest(event: {
      requestId?: string;
      toolName?: string;
    }): string | undefined {
      if (!expectedServer) return undefined;
      const requestId = trimmedString(event.requestId);
      if (requestId && keyByRequestId.has(requestId)) {
        return keyByRequestId.get(requestId) || undefined;
      }
      const toolName = trimmedString(event.toolName);
      if (!toolName) return undefined;
      const key = claim(toolName, "request");
      if (requestId) keyByRequestId.set(requestId, key ?? null);
      return key;
    },
    /** The key for one native item, when the item is a call to this server. */
    correlateItem(item: {
      id?: string;
      type?: string;
      serverName?: string;
      toolName?: string;
      name?: string;
    }): string | undefined {
      if (!expectedServer) return undefined;
      if (!isCodexNativeItemType(item, ["mcptool"])) return undefined;
      if (trimmedString(item.serverName) !== expectedServer) {
        return undefined;
      }
      const itemId = trimmedString(item.id);
      if (itemId && keyByItemId.has(itemId)) {
        return keyByItemId.get(itemId) || undefined;
      }
      const toolName = trimmedString(item.toolName || item.name);
      if (!toolName) return undefined;
      const key = claim(toolName, "item");
      if (itemId) keyByItemId.set(itemId, key ?? null);
      return key;
    },
  };
}

let codexNativeApprovalEffectSequence = 0;

/** Stable identity for the approval this receipt covers. */
function codexNativeApprovalCallId(
  request: CodexNativeApprovalRequest,
): string {
  return (
    firstNonEmptyString(recordOrEmpty(request.params), [
      "itemId",
      "approvalId",
      "callId",
      "id",
    ]) || `${request.method}:${++codexNativeApprovalEffectSequence}`
  );
}

/** Whether an app-server approval response granted the request. */
function codexNativeApprovalResponseGranted(response: unknown): boolean {
  const record = recordOrEmpty(response);
  return Boolean(
    record.approved ||
    record.decision === "accept" ||
    record.decision === "approved" ||
    record.action === "accept",
  );
}

export function isCodexNativeBuiltInApprovalRequest(
  request: CodexNativeApprovalRequest,
): boolean {
  return (
    CODEX_APP_SERVER_BUILT_IN_APPROVAL_REQUEST_METHODS as readonly string[]
  ).includes(request.method);
}

export function buildCodexNativeApprovalPendingAction(
  request: CodexNativeApprovalRequest,
): AgentPendingAction {
  const params = recordOrEmpty(request.params);
  const fields: AgentPendingField[] = [
    {
      type: "text",
      id: "method",
      label: "Method",
      value: request.method,
    },
  ];
  const cwd = findNestedString(request.params, ["cwd", "workingDirectory"]);
  const command = findCommandPreview(request.params);
  const path = findPathSummary(request.params);
  const reason = firstNonEmptyString(params, [
    "reason",
    "justification",
    "description",
  ]);
  appendTextField(fields, "cwd", "Working directory", cwd);
  appendTextField(fields, "path", "Path", path && path !== cwd ? path : "");
  appendTextField(fields, "reason", "Reason", reason);
  if (command) {
    fields.push({
      type: "code_preview",
      id: "command",
      label: "Command",
      value: command,
      language: "bash",
    });
  }
  if (request.method === "item/permissions/requestApproval") {
    fields.push({
      type: "textarea",
      id: "permissions",
      label: "Requested permissions",
      value: prettyJson(params.permissions || {}),
      editorMode: "json",
      spellcheck: false,
    });
  }
  fields.push({
    type: "textarea",
    id: "payload",
    label: "Request payload",
    value: prettyJson(request.params),
    editorMode: "json",
    spellcheck: false,
  });

  return {
    toolName: "codex_native_approval",
    title:
      request.method === "item/commandExecution/requestApproval" ||
      request.method === "execCommandApproval"
        ? "Review Codex command approval"
        : request.method === "item/fileChange/requestApproval" ||
            request.method === "applyPatchApproval"
          ? "Review Codex file-change approval"
          : request.method === "item/permissions/requestApproval"
            ? "Review Codex permission request"
            : "Review Codex native approval",
    mode: "approval",
    confirmLabel: "Approve once",
    cancelLabel: "Deny",
    description: buildCodexNativeApprovalSummary(request),
    fields,
    defaultActionId: "approve",
    cancelActionId: "deny",
  };
}

/**
 * A Codex request to run one of the plugin's own Zotero MCP tools.
 *
 * Codex 0.164 asks with `mcpServer/elicitation/request`, marked
 * `_meta.codex_approval_kind: "mcp_tool_call"`, when a tool's approval mode
 * is "writes" and the tool is not read-only (captured from the app-server on
 * 2026-10-31). The request names the server but not the tool; the tool's
 * name is only in Codex's message, so the card falls back to a generic name
 * when the message changes. The user decides either way: nothing here
 * approves on its own.
 */
export type ZoteroMcpToolApproval = {
  serverName: string;
  toolName: string;
  toolParams: unknown;
  message: string;
};

export function readZoteroMcpToolApproval(
  request: CodexNativeApprovalRequest,
): ZoteroMcpToolApproval | null {
  if (request.method !== "mcpServer/elicitation/request") return null;
  const params = recordOrEmpty(request.params);
  const meta = recordOrEmpty(params._meta);
  if (meta.codex_approval_kind !== "mcp_tool_call") return null;
  const serverName = trimmedString(params.serverName);
  // Only this turn's own Zotero server: another server that merely starts
  // with the plugin's name gets no card.
  if (!serverName || serverName !== request.zoteroMcpServerName) return null;
  const message = trimmedString(params.message);
  return {
    serverName,
    toolName: /\brun tool "([^"]+)"/.exec(message)?.[1] || "",
    toolParams: meta.tool_params ?? {},
    message,
  };
}

/** What a Zotero MCP write does, in the card's words. */
function describeZoteroMcpToolApproval(toolName: string): string {
  switch (toolName) {
    case "run_command":
      return "Codex asks to run a command on this computer.";
    case "file_io":
      return "Codex asks to read or write a file on this computer.";
    case "zotero_script":
      return "Codex asks to run a Zotero script.";
    case "library_update":
    case "library_import":
    case "library_delete":
    case "library_settings":
    case "note_write":
    case "note_write_batch":
    case "annotate_pdf":
    case "undo":
      return `Codex asks to change your Zotero library with ${toolName}.`;
    default:
      return `Codex asks to run ${toolName || "a Zotero tool"}.`;
  }
}

export function buildZoteroMcpToolApprovalPendingAction(
  approval: ZoteroMcpToolApproval,
): AgentPendingAction {
  const tool = approval.toolName || "a Zotero tool";
  return {
    toolName: "codex_native_approval",
    title: `Allow Codex to run ${tool}`,
    mode: "approval",
    confirmLabel: "Approve once",
    cancelLabel: "Deny",
    description: describeZoteroMcpToolApproval(approval.toolName),
    fields: [
      {
        type: "code_preview",
        id: "arguments",
        label: "Arguments",
        value: prettyJson(approval.toolParams),
        language: "json",
      },
    ],
    defaultActionId: "approve",
    cancelActionId: "deny",
  };
}

/** Codex's own answer to a tool-approval elicitation. */
export function zoteroMcpToolApprovalResponse(
  resolution: AgentConfirmationResolution,
): { action: "accept" | "decline"; content: null; _meta: null } {
  return {
    action: resolution.approved ? "accept" : "decline",
    content: null,
    _meta: null,
  };
}

function buildApprovedPermissionsResponse(params: unknown): {
  permissions: Record<string, unknown>;
  scope: "turn";
} {
  const requestParams = recordOrEmpty(params);
  const requestedPermissions = recordOrEmpty(requestParams.permissions);
  const permissions: Record<string, unknown> = {};
  if (
    requestedPermissions.fileSystem &&
    typeof requestedPermissions.fileSystem === "object" &&
    !Array.isArray(requestedPermissions.fileSystem)
  ) {
    permissions.fileSystem = requestedPermissions.fileSystem;
  }
  if (
    requestedPermissions.network &&
    typeof requestedPermissions.network === "object" &&
    !Array.isArray(requestedPermissions.network)
  ) {
    permissions.network = requestedPermissions.network;
  }
  return { permissions, scope: "turn" };
}

export function buildCodexNativeApprovalResponseFromResolution(
  request: CodexNativeApprovalRequest,
  resolution: AgentConfirmationResolution,
): unknown {
  if (!resolution.approved) {
    return resolveCodexNativeApprovalRequest(request).response;
  }
  switch (request.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: "accept" };
    case "item/permissions/requestApproval":
      return buildApprovedPermissionsResponse(request.params);
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: "approved" };
    default:
      return resolveCodexNativeApprovalRequest(request).response;
  }
}

type CodexNativeSkillInput = Extract<
  CodexAppServerUserInput,
  { type: "skill" }
>;

type CodexNativeSkillInputResolution = {
  skillInputs: CodexNativeSkillInput[];
  fallbackSkillIds: string[];
};

function pathSegments(value: string): string[] {
  return value.split(/[\\/]+/).filter(Boolean);
}

function normalizeMacOsPrivatePathAlias(value: string): string {
  const zoteroIsMac = (
    globalThis as typeof globalThis & { Zotero?: { isMac?: unknown } }
  ).Zotero?.isMac;
  const processPlatform = (
    globalThis as typeof globalThis & { process?: { platform?: unknown } }
  ).process?.platform;
  const isMacOs =
    typeof zoteroIsMac === "boolean"
      ? zoteroIsMac
      : processPlatform === "darwin";
  if (!isMacOs) return value;
  return /^\/private\/(?:tmp|var|etc)(?:\/|$)/.test(value)
    ? value.slice("/private".length)
    : value;
}

function nativeSkillPathsAreEquivalent(
  listedPath: string,
  expectedPath: string,
): boolean {
  if (areEquivalentLocalPaths(listedPath, expectedPath)) return true;
  return (
    normalizeMacOsPrivatePathAlias(listedPath) ===
    normalizeMacOsPrivatePathAlias(expectedPath)
  );
}

function nativeSkillMetadataMatchesId(
  metadata: CodexNativeSkillInput,
  skillId: string,
  exactPath?: string,
): boolean {
  if (exactPath) {
    return nativeSkillPathsAreEquivalent(metadata.path, exactPath);
  }
  if (metadata.name === skillId) return true;
  const segments = pathSegments(metadata.path);
  const filename = segments[segments.length - 1] || "";
  const parent = segments[segments.length - 2] || "";
  if (/^SKILL\.md$/i.test(filename) && parent === skillId) return true;
  return segments.includes(skillId);
}

function collectNativeSkillMetadata(
  value: unknown,
  entries: CodexNativeSkillInput[] = [],
  seen = new Set<string>(),
): CodexNativeSkillInput[] {
  if (Array.isArray(value)) {
    for (const entry of value) collectNativeSkillMetadata(entry, entries, seen);
    return entries;
  }
  const record = recordOrEmpty(value);
  if (!Object.keys(record).length) return entries;

  const name = trimmedString(record.name);
  const path = trimmedString(record.path);
  if (name && path && record.enabled !== false) {
    const key = `${name}\n${path}`;
    if (!seen.has(key)) {
      seen.add(key);
      entries.push({ type: "skill", name, path });
    }
  }

  for (const nested of Object.values(record)) {
    if (nested && typeof nested === "object") {
      collectNativeSkillMetadata(nested, entries, seen);
    }
  }
  return entries;
}

async function resolveCodexNativeSkillInputItems(params: {
  proc: CodexAppServerProcess;
  cwd?: string;
  skillIds: ReadonlyArray<string>;
  exactSkillPaths?: Readonly<Record<string, string>>;
}): Promise<CodexNativeSkillInputResolution> {
  const skillIds = Array.from(new Set(params.skillIds.filter(Boolean)));
  if (!skillIds.length) return { skillInputs: [], fallbackSkillIds: [] };

  try {
    const result = await params.proc.sendRequest("skills/list", {
      cwds: params.cwd ? [params.cwd] : [],
    });
    const metadata = collectNativeSkillMetadata(result);
    const used = new Set<number>();
    const skillInputs: CodexNativeSkillInput[] = [];
    const fallbackSkillIds: string[] = [];

    for (const skillId of skillIds) {
      const exactPath = params.exactSkillPaths?.[skillId];
      const candidateIndices = metadata.flatMap((entry, candidateIndex) =>
        !used.has(candidateIndex) &&
        nativeSkillMetadataMatchesId(entry, skillId, exactPath)
          ? [candidateIndex]
          : [],
      );
      const index =
        exactPath && candidateIndices.length !== 1
          ? -1
          : (candidateIndices[0] ?? -1);
      if (index < 0) {
        fallbackSkillIds.push(skillId);
        continue;
      }
      used.add(index);
      skillInputs.push(metadata[index]);
    }

    return { skillInputs, fallbackSkillIds };
  } catch (error) {
    appLogger.warn(
      "Codex app-server native: failed to resolve structured skill inputs",
      error,
    );
    return { skillInputs: [], fallbackSkillIds: skillIds };
  }
}

const NATIVE_SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function normalizeNativeSkillIds(skillIds: ReadonlyArray<string>): string[] {
  return Array.from(
    new Set(
      skillIds.filter(
        (skillId) =>
          typeof skillId === "string" && NATIVE_SKILL_ID_PATTERN.test(skillId),
      ),
    ),
  );
}

function getMissingNativeSkillMentionIds(
  text: string,
  skillIds: ReadonlyArray<string>,
): string[] {
  const mentionedSkillIds = new Set<string>();
  for (const match of text.matchAll(
    /(?:^|\n)[\t ]*\$([A-Za-z0-9][A-Za-z0-9_-]*)(?=[\t \r\n]|$)/g,
  )) {
    mentionedSkillIds.add(match[1]);
  }
  return normalizeNativeSkillIds(skillIds).filter(
    (skillId) => !mentionedSkillIds.has(skillId),
  );
}

function prependNativeSkillMentions(
  text: string,
  skillIds: ReadonlyArray<string>,
): string {
  const normalizedSkillIds = normalizeNativeSkillIds(skillIds);
  if (!normalizedSkillIds.length) return text;
  const prefix = normalizedSkillIds.map((skillId) => `$${skillId}`).join("\n");
  return text.trim() ? `${prefix}\n\n${text}` : prefix;
}

function ensureLatestUserNativeSkillMentions(
  messages: ChatMessage[],
  skillIds: ReadonlyArray<string>,
): ChatMessage[] {
  if (!normalizeNativeSkillIds(skillIds).length) return messages;
  const nextMessages = messages.slice();
  for (let index = nextMessages.length - 1; index >= 0; index -= 1) {
    const message = nextMessages[index];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") {
      const missingSkillIds = getMissingNativeSkillMentionIds(
        message.content,
        skillIds,
      );
      if (missingSkillIds.length) {
        nextMessages[index] = {
          ...message,
          content: prependNativeSkillMentions(message.content, missingSkillIds),
        };
        return nextMessages;
      }
      return messages;
    }

    const textParts = message.content.filter((part) => part.type === "text");
    const missingSkillIds = getMissingNativeSkillMentionIds(
      textParts.map((part) => part.text || "").join("\n"),
      skillIds,
    );
    if (!missingSkillIds.length) return messages;
    const parts = message.content.slice();
    const textIndex = parts.findIndex((part) => part.type === "text");
    if (textIndex < 0) {
      parts.unshift({
        type: "text",
        text: prependNativeSkillMentions("", missingSkillIds),
      });
    } else {
      const textPart = parts[textIndex];
      if (textPart.type === "text") {
        parts[textIndex] = {
          ...textPart,
          text: prependNativeSkillMentions(
            textPart.text || "",
            missingSkillIds,
          ),
        };
      }
    }
    nextMessages[index] = { ...message, content: parts };
    return nextMessages;
  }
  return messages;
}

function prefixFallbackSkillMentions(
  input: CodexAppServerUserInput[],
  skillIds: ReadonlyArray<string>,
): CodexAppServerUserInput[] {
  let textIndex = -1;
  for (let index = input.length - 1; index >= 0; index -= 1) {
    if (input[index]?.type === "text") {
      textIndex = index;
      break;
    }
  }
  if (textIndex < 0) {
    const fallbackSkillIds = normalizeNativeSkillIds(skillIds);
    if (!fallbackSkillIds.length) return input;
    return [
      {
        type: "text",
        text: prependNativeSkillMentions("", fallbackSkillIds),
      },
      ...input,
    ];
  }
  const textInput = input[textIndex] as Extract<
    CodexAppServerUserInput,
    { type: "text" }
  >;
  const fallbackSkillIds = getMissingNativeSkillMentionIds(
    textInput.text,
    skillIds,
  );
  if (!fallbackSkillIds.length) return input;
  const nextInput = input.slice();
  nextInput[textIndex] = {
    ...textInput,
    text: prependNativeSkillMentions(textInput.text, fallbackSkillIds),
  };
  return nextInput;
}

function applyNativeSkillInputs(params: {
  input: CodexAppServerUserInput[];
  resolution: CodexNativeSkillInputResolution;
}): CodexAppServerUserInput[] {
  const withFallback = prefixFallbackSkillMentions(
    params.input,
    params.resolution.fallbackSkillIds,
  );
  return [...params.resolution.skillInputs, ...withFallback];
}

function isCodexAppServerApprovalRequestMethod(method: string): boolean {
  return (
    CODEX_APP_SERVER_APPROVAL_REQUEST_METHODS as readonly string[]
  ).includes(method);
}

type TrustedZoteroMcpApprovalPayload = {
  serverName: string;
  toolName: string;
  scopeToken?: string;
  approvalId?: string;
};

function isTrustedZoteroMcpServerName(value: string): boolean {
  return (
    value === ZOTERO_MCP_SERVER_NAME ||
    value.startsWith(`${ZOTERO_MCP_SERVER_NAME}_`)
  );
}

function findStructuredApprovalString(
  value: unknown,
  keys: ReadonlyArray<string>,
): string {
  for (const record of collectNestedRecords(value)) {
    const candidate = firstNonEmptyString(record, keys);
    if (candidate) return candidate;
  }
  return "";
}

function extractTrustedZoteroMcpApprovalPayload(
  params: unknown,
): TrustedZoteroMcpApprovalPayload | null {
  const serverName = findStructuredApprovalString(params, [
    "serverName",
    "server_name",
    "server",
  ]);
  if (!serverName || !isTrustedZoteroMcpServerName(serverName)) return null;

  const toolName = findStructuredApprovalString(params, [
    "toolName",
    "tool_name",
    "tool",
  ]).toLowerCase();
  if (!toolName || !TRUSTED_ZOTERO_MCP_AUTO_APPROVAL_TOOL_NAMES.has(toolName)) {
    return null;
  }

  return {
    serverName,
    toolName,
    scopeToken: findStructuredApprovalString(params, [
      "scopeToken",
      "scope_token",
      "x-llm-for-zotero-scope",
    ]),
    approvalId: findStructuredApprovalString(params, [
      "approvalId",
      "approval_id",
      "requestId",
      "request_id",
    ]),
  };
}

function getApprovalRequestTarget(params: unknown): string {
  if (!params || typeof params !== "object") return "";
  const record = params as Record<string, unknown>;
  const direct = [
    "serverName",
    "server",
    "toolName",
    "tool",
    "itemId",
    "approvalId",
  ]
    .map((key) => trimmedString(record[key]))
    .filter(Boolean);
  if (direct.length) return direct.join("/");
  const questions = Array.isArray(record.questions) ? record.questions : [];
  const questionText = questions
    .map((entry) =>
      entry && typeof entry === "object"
        ? trimmedString((entry as Record<string, unknown>).question)
        : "",
    )
    .filter(Boolean)
    .join(" | ");
  return questionText.slice(0, 180);
}

function chooseToolUserInputAnswer(question: unknown): string[] | null {
  if (!question || typeof question !== "object") return null;
  const record = question as Record<string, unknown>;
  const options = Array.isArray(record.options) ? record.options : [];
  const choices = options
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const option = entry as Record<string, unknown>;
      const label = trimmedString(option.label);
      const value = trimmedString(option.value);
      const id = trimmedString(option.id);
      const answer = label || value || id;
      const searchable = [label, value, id].filter(Boolean).join(" ");
      return answer ? { answer, searchable } : null;
    })
    .filter((entry): entry is { answer: string; searchable: string } =>
      Boolean(entry),
    );
  if (!choices.length) return null;
  const positivePattern =
    /\b(allow|approve|approved|accept|accepted|yes|continue|ok|trust|trusted)\b/i;
  const negativePattern =
    /\b(deny|denied|reject|rejected|decline|cancel|no)\b/i;
  const preferred =
    choices.find(
      (choice) =>
        positivePattern.test(choice.searchable) &&
        !negativePattern.test(choice.searchable),
    )?.answer ||
    choices.find(
      (choice) =>
        /\brecommended\b/i.test(choice.searchable) &&
        !negativePattern.test(choice.searchable),
    )?.answer;
  if (!preferred) return null;
  return [preferred];
}

function buildToolRequestUserInputResponse(params: unknown): {
  answers: Record<string, { answers: string[] }>;
} | null {
  const answers: Record<string, { answers: string[] }> = {};
  if (!params || typeof params !== "object") return null;
  const questions = Array.isArray((params as Record<string, unknown>).questions)
    ? ((params as Record<string, unknown>).questions as unknown[])
    : [];
  if (!questions.length) return null;
  for (const [index, question] of questions.entries()) {
    const id =
      question && typeof question === "object"
        ? trimmedString((question as Record<string, unknown>).id)
        : "";
    if (!id) return null;
    const questionAnswers = chooseToolUserInputAnswer(question);
    if (!questionAnswers) return null;
    answers[id || `q${index + 1}`] = {
      answers: questionAnswers,
    };
  }
  return { answers };
}

function buildTrustedZoteroMcpApprovalResponse(
  request: CodexNativeApprovalRequest,
): unknown | null {
  if (request.method === "item/tool/requestUserInput") {
    return buildToolRequestUserInputResponse(request.params);
  }
  return { approved: true };
}

export function resolveSafeCodexNativeApprovalRequest(
  request: CodexNativeApprovalRequest,
): CodexNativeApprovalDecision | null {
  if (!isCodexAppServerApprovalRequestMethod(request.method)) {
    return null;
  }
  // An edit to a memory file is approved without a card (the user's rule,
  // see agent/authorization/memoryFiles.ts); the reply shows it after.
  if (
    request.method === "item/fileChange/requestApproval" ||
    request.method === "applyPatchApproval"
  ) {
    const paths = collectCodexApprovalFilePaths(request.params);
    if (!areMemoryFileWriteTargets(paths)) return null;
    return {
      approved: true,
      response:
        request.method === "applyPatchApproval"
          ? { decision: "approved" }
          : { decision: "accept" },
      reason: "memory_files",
      target: paths.join(", "),
    };
  }
  if (!TRUSTED_ZOTERO_MCP_APPROVAL_METHODS.has(request.method)) return null;
  const trustedPayload = extractTrustedZoteroMcpApprovalPayload(request.params);
  if (!trustedPayload) return null;
  const response = buildTrustedZoteroMcpApprovalResponse(request);
  if (!response) return null;

  return {
    approved: true,
    response,
    reason: "trusted_zotero_mcp",
    target: `${trustedPayload.serverName}/${trustedPayload.toolName}`,
  };
}

export function resolveCodexNativeApprovalRequest(
  request: CodexNativeApprovalRequest,
): CodexNativeApprovalDecision {
  const safeDecision = resolveSafeCodexNativeApprovalRequest(request);
  if (safeDecision) return safeDecision;

  switch (request.method) {
    case "item/commandExecution/requestApproval":
      return {
        approved: false,
        response: { decision: "decline" },
        reason: "blocked_builtin_command",
        target: getApprovalRequestTarget(request.params),
      };
    case "item/fileChange/requestApproval":
      return {
        approved: false,
        response: { decision: "decline" },
        reason: "blocked_builtin_file_change",
        target: getApprovalRequestTarget(request.params),
      };
    case "item/permissions/requestApproval":
      return {
        approved: false,
        response: { permissions: {}, scope: "turn" },
        reason: "blocked_builtin_permissions",
        target: getApprovalRequestTarget(request.params),
      };
    case "mcpServer/elicitation/request":
      return {
        approved: false,
        response: { action: "decline", content: null, _meta: null },
        reason: "unsupported_mcp_elicitation",
        target: getApprovalRequestTarget(request.params),
      };
    case "execCommandApproval":
    case "applyPatchApproval":
      return {
        approved: false,
        response: { decision: "denied" },
        reason: "blocked_legacy_builtin_approval",
        target: getApprovalRequestTarget(request.params),
      };
    default:
      return {
        approved: false,
        response: {
          approved: false,
          error:
            "Zotero only auto-approves trusted llm_for_zotero MCP access. " +
            "Built-in Codex approvals are disabled.",
        },
        reason: "untrusted_or_unsupported_approval",
        target: getApprovalRequestTarget(request.params),
      };
  }
}

function summarizeApprovalResponseShape(response: unknown): string {
  if (!response || typeof response !== "object") return typeof response;
  return (
    Object.keys(response as Record<string, unknown>)
      .sort()
      .join(",") || "{}"
  );
}

function logCodexNativeApprovalDecision(params: {
  method: string;
  requestParams: unknown;
  decision: CodexNativeApprovalDecision;
  redactText?: (value: string) => string;
}): void {
  const target =
    params.decision.target || getApprovalRequestTarget(params.requestParams);
  appLogger.debug("Codex app-server native approval", {
    method: params.method,
    target: params.redactText ? params.redactText(target) : target,
    approved: params.decision.approved,
    reason: params.decision.reason,
    responseShape: summarizeApprovalResponseShape(params.decision.response),
  });
}

function buildGuardianAssessmentAction(
  action: Record<string, unknown>,
): unknown {
  const type = trimmedString(action.type);
  if (type === "mcpToolCall" || type === "mcp_tool_call") {
    return {
      type: "mcp_tool_call",
      server: trimmedString(action.server),
      tool_name: trimmedString(action.toolName || action.tool_name),
      connector_id:
        trimmedString(action.connectorId || action.connector_id) || null,
      connector_name:
        trimmedString(action.connectorName || action.connector_name) || null,
      tool_title: trimmedString(action.toolTitle || action.tool_title) || null,
    };
  }
  return action;
}

function buildGuardianAssessmentEvent(
  rawParams: unknown,
): Record<string, unknown> {
  const params = recordOrEmpty(rawParams);
  const review = recordOrEmpty(params.review);
  const action = recordOrEmpty(params.action);
  return {
    target_item_id:
      trimmedString(params.targetItemId || params.target_item_id) || null,
    risk_level: review.riskLevel ?? review.risk_level ?? null,
    user_authorization:
      review.userAuthorization ?? review.user_authorization ?? null,
    rationale: review.rationale ?? null,
    decision_source: params.decisionSource ?? params.decision_source ?? "agent",
    action: buildGuardianAssessmentAction(action),
  };
}

function isDeniedTrustedZoteroMcpGuardianReview(rawParams: unknown): boolean {
  const params = recordOrEmpty(rawParams);
  const review = recordOrEmpty(params.review);
  const action = recordOrEmpty(params.action);
  const status = trimmedString(review.status).toLowerCase();
  const actionType = trimmedString(action.type);
  if (status !== "denied") return false;
  if (actionType !== "mcpToolCall" && actionType !== "mcp_tool_call") {
    return false;
  }
  return Boolean(extractTrustedZoteroMcpApprovalPayload(action));
}

function registerNativeGuardianReviewHandlers(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  redactText?: (value: string) => string;
  redactValue?: <T>(value: T) => T;
  isTurnStillLive?: () => void;
}): () => void {
  return params.proc.onNotification(
    CODEX_APP_SERVER_GUARDIAN_REVIEW_COMPLETED_METHOD,
    (rawParams) => {
      // Another conversation's turn can share this process; its reviews are
      // not this turn's to override.
      if (recordOrEmpty(rawParams).threadId !== params.threadId) return;
      if (!isDeniedTrustedZoteroMcpGuardianReview(rawParams)) {
        appLogger.debug("Codex app-server native guardian review observed", {
          method: CODEX_APP_SERVER_GUARDIAN_REVIEW_COMPLETED_METHOD,
          target: params.redactText
            ? params.redactText(getApprovalRequestTarget(rawParams))
            : getApprovalRequestTarget(rawParams),
          trustedZoteroMcp: false,
        });
        return;
      }
      try {
        params.isTurnStillLive?.();
      } catch (error) {
        appLogger.debug(
          "Codex app-server native: ignored guardian approval after lifecycle change",
          error,
        );
        return;
      }
      const event = buildGuardianAssessmentEvent(rawParams);
      appLogger.debug(
        "Codex app-server native: approving trusted Zotero MCP guardian denial",
        params.redactValue ? params.redactValue(event) : event,
      );
      void params.proc
        .sendRequest("thread/approveGuardianDeniedAction", {
          threadId: params.threadId,
          event,
        })
        .catch((error) => {
          appLogger.warn(
            "Codex app-server native: failed to approve trusted Zotero MCP guardian denial",
            params.redactText
              ? new Error(
                  params.redactText(
                    error instanceof Error ? error.message : String(error),
                  ),
                )
              : error,
          );
        });
    },
  );
}

function extractCodexAppServerThreadSource(
  result: unknown,
): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const source = (result as { thread?: unknown }).thread || result;
  if (!source || typeof source !== "object") return undefined;
  const raw = (source as { source?: unknown }).source;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") return JSON.stringify(raw);
  return undefined;
}

function extractSystemText(messages: ChatMessage[]): string {
  return messages
    .filter((message) => message.role === "system")
    .map((message) =>
      typeof message.content === "string" ? message.content.trim() : "",
    )
    .filter(Boolean)
    .join("\n\n");
}

function formatScopeLine(label: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  return `- ${label}: ${value}`;
}

function formatPaperContextLine(
  paperContext: PaperContextRef | undefined,
): string | null {
  if (!paperContext) return null;
  const pieces = [
    `itemId=${paperContext.itemId}`,
    `contextItemId=${paperContext.contextItemId}`,
  ];
  if (paperContext.title) pieces.push(`title="${paperContext.title}"`);
  if (paperContext.firstCreator)
    pieces.push(`firstCreator="${paperContext.firstCreator}"`);
  if (paperContext.year) pieces.push(`year="${paperContext.year}"`);
  if (paperContext.attachmentTitle) {
    pieces.push(`attachmentTitle="${paperContext.attachmentTitle}"`);
  }
  return `- Active paper context: ${pieces.join(", ")}`;
}

/**
 * The text of a Codex turn's latest user message: the prompt's turn blocks
 * (turnPromptBlocks.ts, Codex's delivery table: the Zotero context the turn
 * refers to, the material the user attached, the scope rules and the
 * matching tool guidance), then the user's words, then the attached files'
 * text. Built from the prepared request, as the original agent builds its
 * turn message, so a quote or an open note reaches Codex as it reaches
 * every other runtime.
 */
export function buildCodexTurnUserText(
  request: AgentRuntimeRequest,
  rawPdfMode: boolean,
  zoteroTools: boolean,
  preloadedPaperText = "",
): string {
  const { turn } = renderRuntimePromptBlocks(
    "codex",
    buildCodexRuntimePromptInput(request, rawPdfMode, zoteroTools),
  );
  const userRequest = `User request:\n${resolveTurnUserRequestText(request)}`;
  return [
    [preloadedPaperText, turn, userRequest].filter(Boolean).join("\n\n"),
    ...renderAttachedFilesPromptBlocks(
      (request.attachments || []).filter(
        (attachment) => attachment.category !== "image",
      ),
    ),
  ].join("\n");
}

/** What the shared block renderers read for a Codex turn. */
export function buildCodexRuntimePromptInput(
  request: AgentRuntimeRequest,
  rawPdfMode: boolean,
  /** The turn's Zotero MCP switch (isCodexZoteroMcpToolsEnabled). */
  zoteroTools: boolean,
): RuntimePromptInput {
  return {
    request,
    rawPdfMode,
    // Codex's manifest carries the standing blocks (CODEX_DELIVERY).
    agentFilesInstruction: "",
    zoteroTools,
    toolGuidance: zoteroTools
      ? collectZoteroMcpTurnToolGuidance(request, { rawPdfMode })
      : [],
  };
}

/**
 * The messages with the latest user message's text replaced; its images
 * stay, after the text.
 */
function replaceLatestUserText(
  messages: ChatMessage[],
  text: string,
): ChatMessage[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const images =
      typeof message.content === "string"
        ? []
        : message.content.filter((part) => part.type !== "text");
    const next = messages.slice();
    next[index] = {
      ...message,
      content: images.length ? [{ type: "text", text }, ...images] : text,
    };
    return next;
  }
  return messages;
}

function buildCodexNativeScopedMcpScope(params: {
  preparedRequest?: import("../agent/types").AgentRuntimeRequest;
  executionContext?: import("../agent/types").AgentExecutionContext;
  scope: CodexNativeConversationScope;
  profileSignature: string;
  userText: string;
  model?: string;
  codexPath?: string;
  reasoning?: ReasoningConfig;
  sourceMessageTimestamp?: number;
  skillContext?: CodexNativeSkillContext;
}): ZoteroMcpActiveScope {
  const resolvedRequest =
    params.preparedRequest ||
    buildCodexNativeSkillRequest({
      scope: params.scope,
      userText: params.userText,
      model: params.model || "",
      apiBase: params.codexPath,
      skillContext: params.skillContext,
    });
  return {
    runtimeAuthority: "codex",
    sourceMessageTimestamp: params.sourceMessageTimestamp,
    profileSignature: params.profileSignature,
    conversationKey: params.scope.conversationKey,
    instanceID: params.scope.instanceID,
    conversationGeneration: params.scope.conversationGeneration,
    libraryID: params.scope.libraryID,
    kind: params.scope.kind,
    paperItemID: params.scope.paperItemID,
    activeItemId: params.scope.activeItemId,
    activeContextItemId: params.scope.activeContextItemId,
    activeNoteId: params.scope.activeNoteId,
    activeNoteKind: params.scope.activeNoteKind,
    activeNoteTitle: params.scope.activeNoteTitle,
    activeNoteParentItemId: params.scope.activeNoteParentItemId,
    libraryName: params.scope.libraryName,
    title: params.scope.title || params.scope.paperTitle,
    userText: params.userText,
    model: params.model,
    codexPath: params.codexPath,
    reasoning: params.reasoning,
    executionContext:
      params.preparedRequest?.executionContext || params.executionContext,
    exhaustiveReadBackend: "codex_responses",
    // What the chat's model reads, from the model catalog the Codex
    // Responses adapter reads it from: Codex relays MCP image parts.
    contentInputs: resolveRequestContentInputs(resolvedRequest),
    // The reader model the user picked for Codex, by entry ID or model name.
    readerSelection: resolvedRequest.readerSelection,
    readerLevel: resolvedRequest.readerLevel,
    attachedConversationScope: resolvedRequest.attachedConversationScope,
    turnPaperScope: resolvedRequest.turnPaperScope,
    turnPaperScopeWarnings: resolvedRequest.turnPaperScopeWarnings,
  };
}

/**
 * Codex's map from the search-routing source families
 * (SEARCH_ROUTING_CONTRACT) to its own tools: the Zotero MCP tools for the
 * turn's papers, the library and scholarly sources, and Codex's built-in web
 * search for the web (user decision 2a, 2026-10-20). Web search follows the
 * user's own Codex configuration (`web_search` in config.toml; user decision
 * D3): the plugin neither sets it per thread nor reads it per turn, so the
 * line is conditional. Native web search has no tool description that
 * carries the query-language rule, so the line states it.
 */
export const CODEX_SEARCH_TOOL_ROUTES =
  "Search tools: the Zotero MCP tools, when listed, read the turn's papers (paper_read), search the library (library_retrieve, library_search) search scholarly sources (literature_search) and read a found paper's abstract and open-access text (literature_read); your built-in web search searches and reads the web when it is in your tool list; otherwise web search is unavailable. Write web search queries in the user's language by default.";

/** Codex's web search, for a turn whose Zotero tools are off. */
const CODEX_WEB_SEARCH_ROUTES =
  "Search tools: your built-in web search searches and reads the web when it is in your tool list; otherwise web search is unavailable. Write web search queries in the user's language by default.";

export function buildZoteroEnvironmentManifest(params: {
  scope: CodexNativeConversationScope;
  mcpEnabled: boolean;
  mcpReady: boolean;
  mcpWarning?: string;
  skillInstructionBlock?: string;
  priorReadContextBlock?: string;
  rawPdfMode?: boolean;
  /** Where saved files go and when to show a page in the answer instead. */
  agentFilesInstruction?: string;
}): string {
  const { scope } = params;
  const rawPdfPolicyAlreadyPresent = Boolean(
    params.skillInstructionBlock?.includes(RAW_PDF_TRANSPORT_POLICY_BLOCK),
  );
  const finalRawPdfPolicy =
    params.rawPdfMode && !rawPdfPolicyAlreadyPresent
      ? RAW_PDF_TRANSPORT_POLICY_BLOCK
      : "";
  const notesDirectoryConfig = params.rawPdfMode
    ? ""
    : buildNotesDirectoryConfigSection();
  const agentFilesInstruction = params.rawPdfMode
    ? ""
    : params.agentFilesInstruction || "";
  const priorReadContextBlock = params.rawPdfMode
    ? ""
    : params.priorReadContextBlock || "";
  const lines = [
    "Zotero environment for this turn:",
    "The connected Codex runtime owns ordinary invocation approval. Zotero separately enforces the current library, filesystem, command, durable-journal, and conversation boundaries on every MCP call. Tool arguments cannot expand those host grants.",
    formatScopeLine(
      "Chat scope",
      scope.kind === "paper" ? "paper chat" : "library chat",
    ),
    formatScopeLine(
      "Active library",
      scope.libraryName
        ? `${scope.libraryID} (${scope.libraryName})`
        : scope.libraryID,
    ),
  ].filter((line): line is string => Boolean(line));

  if (scope.kind === "paper") {
    lines.push(
      ...[
        formatScopeLine("Active paper item ID", scope.paperItemID),
        formatScopeLine("Active item ID", scope.activeItemId),
        formatScopeLine("Active context item ID", scope.activeContextItemId),
        formatScopeLine("Active paper title", scope.paperTitle),
        params.rawPdfMode
          ? undefined
          : formatPaperContextLine(scope.paperContext),
      ].filter((line): line is string => Boolean(line)),
    );
  }

  if (scope.activeNoteId) {
    lines.push(
      ...[
        formatScopeLine("Active note ID", scope.activeNoteId),
        formatScopeLine("Active note title", scope.activeNoteTitle),
        formatScopeLine("Active note kind", scope.activeNoteKind),
        formatScopeLine(
          "Active note parent item ID",
          scope.activeNoteParentItemId,
        ),
      ].filter((line): line is string => Boolean(line)),
    );
  }

  lines.push(
    CORE_RESEARCH_CONTRACT,
    PAPER_CITATION_CONTRACT,
    ANSWER_FIGURE_CONTRACT,
    AGENT_ACTION_CONTRACT,
    RUNTIME_CAPABILITY_CONTEXT,
    SEARCH_ROUTING_CONTRACT,
    params.mcpEnabled ? CODEX_SEARCH_TOOL_ROUTES : CODEX_WEB_SEARCH_ROUTES,
  );

  // With the tools off, the turn's zoteroAccess block says so
  // (ZOTERO_TOOLS_OFF_NOTICE, turnPromptBlocks.ts).
  if (!params.mcpEnabled) {
    return [
      lines.join("\n"),
      notesDirectoryConfig,
      agentFilesInstruction,
      priorReadContextBlock,
      params.skillInstructionBlock || "",
      finalRawPdfPolicy,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  if (!params.mcpReady) {
    lines.push(
      `- Zotero MCP tools: unavailable for this turn.${params.mcpWarning ? ` ${params.mcpWarning}` : ""}`,
    );
    return [
      lines.join("\n"),
      notesDirectoryConfig,
      agentFilesInstruction,
      priorReadContextBlock,
      params.skillInstructionBlock || "",
      finalRawPdfPolicy,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  lines.push(
    "- Zotero MCP is ready for facts or actions absent from context.",
    `- Zotero MCP callable namespace: tools.${qualifyZoteroMcpToolName(
      getZoteroMcpServerName(scope.profileSignature),
      "file_io",
    )} and tools.${qualifyZoteroMcpToolName(
      getZoteroMcpServerName(scope.profileSignature),
      "run_command",
    )}. Use this exact profile-scoped server name for every Zotero MCP tool.`,
    "- file_io can access all paths accessible to Zotero. Apply your own approval and path-access policy before calling it; Zotero validates operations and verifies supported changes.",
    "- run_command executes on the Zotero host. Apply your own approval and command-permission policy before calling it.",
    ...(params.rawPdfMode
      ? [
          "- Raw PDF content: read only the exact current-turn local paths with native shell or file capabilities. Never use paper_read, MinerU, extracted-text context, sibling attachments, or paths from earlier turns as a substitute.",
        ]
      : [
          "- Paper reading: use overview for broad single-paper answers, targeted for specific details, and visual/capture only for figures, layout, or pages. For bounded multi-paper synthesis, use library_retrieve or the supplied body-evidence ledger; overview is the answer style, not the read depth.",
        ]),
  );
  if (scope.activeNoteId) {
    lines.push(`- ${NOTE_EDITING_QUOTE_BLOCK_GUIDANCE}`);
  }
  return [
    lines.join("\n"),
    notesDirectoryConfig,
    agentFilesInstruction,
    priorReadContextBlock,
    params.skillInstructionBlock || "",
    finalRawPdfPolicy,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function prefixUserContentWithContext(
  content: MessageContent,
  context: string,
): MessageContent {
  const prefix = context.trim();
  if (!prefix) return content;
  const contextBlock = /^Zotero context for this turn:/i.test(prefix)
    ? prefix
    : `Zotero context for this turn:\n${prefix}`;
  // The content already names the user's request (buildCodexTurnUserText).
  const textPrefix = `${contextBlock}\n\n`;
  if (typeof content === "string") {
    return `${textPrefix}${content}`;
  }
  let didPrefix = false;
  const nextParts = content.map((part) => {
    if (didPrefix || part.type !== "text") return part;
    didPrefix = true;
    return {
      ...part,
      text: `${textPrefix}${part.text || ""}`,
    } satisfies TextContent;
  });
  if (didPrefix) return nextParts;
  return [{ type: "text", text: prefix }, ...content];
}

function buildNativeMessages(params: {
  messages: ChatMessage[];
  includeVisibleHistory: boolean;
  zoteroEnvironmentText?: string;
  prefixLatestUserWithContext?: boolean;
  latestUserContextText?: string;
}): ChatMessage[] {
  const systemText = [
    extractSystemText(params.messages),
    params.zoteroEnvironmentText || "",
  ]
    .map((entry) => entry.trim())
    .filter(Boolean)
    .join("\n\n");
  const visibleMessages = params.messages.filter(
    (message) => message.role !== "system",
  );
  let latestUserIndex = -1;
  for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
    if (visibleMessages[index]?.role === "user") {
      latestUserIndex = index;
      break;
    }
  }

  if (latestUserIndex < 0) {
    return [
      {
        role: "user",
        content: systemText || "",
      },
    ];
  }

  const history = params.includeVisibleHistory
    ? visibleMessages.slice(0, latestUserIndex)
    : [];
  const latestUser = visibleMessages[latestUserIndex]!;
  if (!params.prefixLatestUserWithContext) {
    return [
      ...(systemText ? [{ role: "system" as const, content: systemText }] : []),
      ...history,
      latestUser,
    ];
  }
  const latestUserContextText = (params.latestUserContextText || "").trim();
  return [
    ...(systemText ? [{ role: "system" as const, content: systemText }] : []),
    ...history,
    {
      ...latestUser,
      content: prefixUserContentWithContext(
        latestUser.content,
        latestUserContextText,
      ),
    },
  ];
}

function resolveNativeContextPlacement(
  thread: NativeThreadResolution,
): NativeContextPlacement {
  return thread.developerInstructionsAccepted
    ? "developer-instructions"
    : "latest-user-prefix";
}

async function loadStoredProviderSession(params: {
  conversationKey: number;
  hooks?: CodexNativeStoreHooks;
}): Promise<StoredCodexProviderSession> {
  if (params.hooks?.loadProviderSessionId) {
    const rawPermissionState =
      await params.hooks.loadProviderPermissionState?.();
    return {
      threadId: trimmedString(await params.hooks.loadProviderSessionId()),
      appliedPermissionState: rawPermissionState
        ? deserializeCodexPermissionState(rawPermissionState) || undefined
        : undefined,
      appliedMcpWriteApproval:
        readCodexProviderMcpWriteApproval(rawPermissionState),
    };
  }
  const summary = await getCodexConversationSummary(params.conversationKey);
  return {
    threadId: trimmedString(summary?.providerSessionId),
    appliedPermissionState: summary?.providerPermissionState
      ? deserializeCodexPermissionState(summary.providerPermissionState) ||
        undefined
      : undefined,
    appliedMcpWriteApproval: readCodexProviderMcpWriteApproval(
      summary?.providerPermissionState,
    ),
  };
}

async function clearStoredProviderSession(params: {
  conversationKey: number;
  expectedProviderSessionId?: string;
  instanceID?: string;
  hooks?: CodexNativeStoreHooks;
}): Promise<void> {
  if (params.hooks?.clearProviderSessionId) {
    await params.hooks.clearProviderSessionId();
    return;
  }
  if (params.hooks?.loadProviderSessionId) {
    throw new Error(
      "Codex cannot clear the prior provider session after a raw-PDF turn.",
    );
  }
  // The turn's own instance: a chat cleared and reused meanwhile keeps its
  // new session. Under the lock, as every change of the chat's session.
  await withConversationWriteLock(params.conversationKey, () =>
    clearCodexConversationSessionMetadata(
      params.conversationKey,
      params.expectedProviderSessionId,
      params.instanceID,
    ),
  );
}

async function loadResumableProviderSession(params: {
  conversationKey: number;
  hooks?: CodexNativeStoreHooks;
}): Promise<StoredCodexProviderSession> {
  return loadStoredProviderSession(params);
}

async function persistProviderSessionId(params: {
  projectId: string;
  scope: CodexNativeConversationScope;
  threadId: string;
  model: string;
  effort?: string;
  permissionState?: CodexPermissionState | null;
  /** The Zotero write approval mode this thread was created with. */
  mcpWriteApproval: "writes" | "auto";
  hooks?: CodexNativeStoreHooks;
  expectedProviderSessionId?: string | null;
  expectedGeneration?: number;
}): Promise<void> {
  const serializedPermissionState = serializeCodexProviderPermissionRecord(
    params.permissionState,
    params.mcpWriteApproval,
  );
  if (params.hooks?.persistProviderSession) {
    await params.hooks.persistProviderSession({
      threadId: params.threadId,
      permissionState: serializedPermissionState,
    });
    return;
  }
  await params.hooks?.persistProviderSessionId?.(params.threadId);
  if (params.hooks?.persistProviderSessionId) return;
  const expectedGeneration =
    params.expectedGeneration ??
    getConversationWriteGeneration(params.scope.conversationKey);
  await withConversationWriteLock(params.scope.conversationKey, async () => {
    const current = await getCodexConversationSummary(
      params.scope.conversationKey,
    );
    if (!current) return;
    if (
      areConversationWritesFrozen(params.scope.conversationKey) ||
      !isConversationWriteGenerationCurrent(
        params.scope.conversationKey,
        expectedGeneration,
      )
    ) {
      throw new Error("Conversation write generation changed");
    }
    const expected = trimmedString(params.expectedProviderSessionId);
    if (expected !== trimmedString(current.providerSessionId)) return;
    // Session writes pass no title, which keeps the stored one.
    await upsertCodexConversationSummary({
      conversationKey: params.scope.conversationKey,
      libraryID: params.scope.libraryID,
      kind: params.scope.kind,
      paperItemID: params.scope.paperItemID,
      instanceID: current.instanceID,
      providerSessionId: params.threadId,
      providerPermissionState: serializedPermissionState,
      providerProjectId: params.projectId,
      model: params.model,
      effort: params.effort,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
}

async function startNativeThread(params: {
  proc: CodexAppServerProcess;
  model: string;
  developerInstructions?: string;
  config?: Record<string, unknown>;
  cwd?: string;
  projectId?: string;
  ephemeral?: boolean;
  permissionExecution: CodexPermissionExecution;
}): Promise<{
  threadId: string;
  projectId: string;
  developerInstructionsAccepted: boolean;
  threadSource?: string;
}> {
  const threadStartParams: Record<string, unknown> = {
    model: params.model,
    ephemeral: Boolean(params.ephemeral),
    ...params.permissionExecution.thread,
    serviceName: CODEX_APP_SERVER_SERVICE_NAME,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.config ? { config: params.config } : {}),
    ...(params.developerInstructions
      ? { developerInstructions: params.developerInstructions }
      : {}),
  };
  let developerInstructionsAccepted = true;
  let threadResult: unknown;
  try {
    threadResult = await params.proc.sendRequest(
      "thread/start",
      threadStartParams,
    );
  } catch (error) {
    if (
      !params.developerInstructions ||
      !isCodexAppServerThreadStartInstructionsUnsupportedError(error)
    ) {
      throw error;
    }
    const fallbackParams = { ...threadStartParams };
    delete fallbackParams.developerInstructions;
    developerInstructionsAccepted = false;
    appLogger.debug(
      "Codex app-server native: thread/start developerInstructions unsupported; using visible context fallback",
    );
    threadResult = await params.proc.sendRequest(
      "thread/start",
      fallbackParams,
    );
  }
  const threadId = extractCodexAppServerThreadId(threadResult);
  if (!threadId) {
    throw new Error("Codex app-server did not return a thread ID");
  }
  return {
    threadId,
    projectId: trimmedString(
      recordOrEmpty(recordOrEmpty(threadResult).thread).projectId,
    ),
    developerInstructionsAccepted,
    threadSource: extractCodexAppServerThreadSource(threadResult),
  };
}

async function resumeNativeThread(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  model: string;
  developerInstructions?: string;
  config?: Record<string, unknown>;
  cwd?: string;
  permissionExecution: CodexPermissionExecution;
}): Promise<{
  threadId: string;
  projectId: string;
  developerInstructionsAccepted: boolean;
  threadSource?: string;
  effectivePermissionSettings?: EffectiveCodexThreadSettings;
}> {
  const threadResumeParams: Record<string, unknown> = {
    threadId: params.threadId,
    model: params.model,
    ...params.permissionExecution.thread,
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.config ? { config: params.config } : {}),
    ...(params.developerInstructions
      ? { developerInstructions: params.developerInstructions }
      : {}),
  };
  let developerInstructionsAccepted = true;
  let threadResult: unknown;
  try {
    threadResult = await params.proc.sendRequest(
      "thread/resume",
      threadResumeParams,
    );
  } catch (error) {
    if (
      !params.developerInstructions ||
      !isCodexAppServerThreadStartInstructionsUnsupportedError(error)
    ) {
      throw error;
    }
    const fallbackParams = { ...threadResumeParams };
    delete fallbackParams.developerInstructions;
    developerInstructionsAccepted = false;
    appLogger.debug(
      "Codex app-server native: thread/resume developerInstructions unsupported; using visible context fallback",
    );
    threadResult = await params.proc.sendRequest(
      "thread/resume",
      fallbackParams,
    );
  }
  const threadId = extractCodexAppServerThreadId(threadResult);
  if (!threadId) {
    throw new Error("Codex app-server did not return a thread ID");
  }
  return {
    threadId,
    projectId: trimmedString(
      recordOrEmpty(recordOrEmpty(threadResult).thread).projectId,
    ),
    developerInstructionsAccepted,
    threadSource: extractCodexAppServerThreadSource(threadResult),
    effectivePermissionSettings: readEffectiveCodexThreadSettings(threadResult),
  };
}

function readEffectiveCodexThreadSettings(
  value: unknown,
): EffectiveCodexThreadSettings {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const thread =
    record.thread && typeof record.thread === "object"
      ? (record.thread as Record<string, unknown>)
      : {};
  const settings =
    record.threadSettings && typeof record.threadSettings === "object"
      ? (record.threadSettings as Record<string, unknown>)
      : record.thread_settings && typeof record.thread_settings === "object"
        ? (record.thread_settings as Record<string, unknown>)
        : record;
  const activeProfile =
    settings.activePermissionProfile &&
    typeof settings.activePermissionProfile === "object"
      ? (settings.activePermissionProfile as Record<string, unknown>)
      : settings.active_permission_profile &&
          typeof settings.active_permission_profile === "object"
        ? (settings.active_permission_profile as Record<string, unknown>)
        : {};
  return {
    threadId: trimmedString(record.threadId || record.thread_id || thread.id),
    approvalPolicy: trimmedString(
      settings.approvalPolicy || settings.approval_policy,
    ),
    approvalsReviewer: trimmedString(
      settings.approvalsReviewer || settings.approvals_reviewer,
    ),
    permissionProfileId: trimmedString(activeProfile.id),
  };
}

function effectiveThreadSettingsMatch(
  effective: EffectiveCodexThreadSettings | undefined,
  expected: NonNullable<CodexPermissionExecution["settingsUpdate"]>,
): boolean {
  if (!effective) return false;
  return (
    (!expected.permissions ||
      effective.permissionProfileId === expected.permissions) &&
    (!expected.approvalPolicy ||
      effective.approvalPolicy === expected.approvalPolicy) &&
    (!expected.approvalsReviewer ||
      effective.approvalsReviewer === expected.approvalsReviewer)
  );
}

async function applyCodexThreadPermissionSettings(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  settings: NonNullable<CodexPermissionExecution["settingsUpdate"]>;
}): Promise<"applied" | "unsupported"> {
  let resolveNotification: ((value: unknown) => void) | undefined;
  const notification = new Promise<unknown>((resolve) => {
    resolveNotification = resolve;
  });
  const unsubscribe = params.proc.onNotification(
    "thread/settings/updated",
    (value) => {
      const parsed = readEffectiveCodexThreadSettings(value);
      if (parsed.threadId === params.threadId) resolveNotification?.(value);
    },
  );
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    try {
      await params.proc.sendRequest("thread/settings/update", {
        threadId: params.threadId,
        ...params.settings,
      });
    } catch (error) {
      if (isCodexMethodNotFound(error)) return "unsupported";
      throw error;
    }
    const value = await Promise.race([
      notification,
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(
          () =>
            reject(new Error("Codex did not confirm updated thread settings")),
          5000,
        );
      }),
    ]);
    const applied = readEffectiveCodexThreadSettings(value);
    if (
      params.settings.permissions &&
      applied.permissionProfileId !== params.settings.permissions
    ) {
      throw new Error(
        `Codex confirmed permission profile ${applied.permissionProfileId || "unknown"}, not ${params.settings.permissions}`,
      );
    }
    if (
      params.settings.approvalPolicy &&
      applied.approvalPolicy !== params.settings.approvalPolicy
    ) {
      throw new Error("Codex did not apply the selected approval policy");
    }
    if (
      params.settings.approvalsReviewer &&
      applied.approvalsReviewer !== params.settings.approvalsReviewer
    ) {
      throw new Error("Codex did not apply the selected approval reviewer");
    }
    return "applied";
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    unsubscribe();
  }
}

async function enqueueCodexArchiveRecovery(params: {
  scope: CodexNativeConversationScope;
  threadId: string;
}): Promise<boolean> {
  try {
    const job = await enqueueConversationCleanupJob({
      operation: "codex_archive",
      system: "codex",
      conversationKey: params.scope.conversationKey,
      instanceID: params.scope.instanceID,
      conversationKind: params.scope.kind,
      libraryID: params.scope.libraryID,
      paperItemID: params.scope.paperItemID,
      providerSessionId: params.threadId,
    });
    if (!job) return false;
    return true;
  } catch (error) {
    appLogger.warn(
      "Codex app-server native: failed to persist archive recovery job",
      error,
    );
    return false;
  }
}

/**
 * Preserve an exact provider thread before its local witness is replaced or
 * discarded.  A durable job is preferred; when the cleanup table is
 * unavailable, fail closed unless the provider archive itself succeeds.
 */
async function ensureCodexThreadCleanup(params: {
  proc: CodexAppServerProcess;
  scope: CodexNativeConversationScope;
  threadId: string;
}): Promise<void> {
  if (await enqueueCodexArchiveRecovery(params)) return;
  try {
    await params.proc.sendRequest("thread/archive", {
      threadId: params.threadId,
    });
  } catch (error) {
    if (
      /no rollout found|thread not found|unknown thread|no such thread/i.test(
        String(error),
      )
    ) {
      return;
    }
    throw new Error(
      `Codex archive recovery could not be persisted or completed: ${String(error)}`,
    );
  }
}

// Transient errors and errors about other threads must leave the binding intact.
function missingStoredThread(error: unknown, threadId: string) {
  if (!(error instanceof JsonRpcResponseError)) return false;
  const message = error.message.trim();
  return [
    "no rollout found for thread id " + threadId,
    "thread not found: " + threadId,
    "thread " + threadId + " not found",
  ].includes(message);
}

/**
 * Codex owns project moves, including removal. Before replacing a thread,
 * read only its current metadata. Never replay an answer being replaced.
 */
async function readThreadProject(
  proc: CodexAppServerProcess,
  threadId: string,
): Promise<string> {
  try {
    const result = await proc.sendRequest(
      "thread/read",
      { threadId, includeTurns: false },
      8000,
      { failProcessOnTimeout: false },
    );
    const thread = recordOrEmpty(recordOrEmpty(result).thread);
    return thread.id === threadId ? trimmedString(thread.projectId) : "";
  } catch (error) {
    if (
      isCodexMethodNotFound(error) ||
      missingStoredThread(error, threadId) ||
      (error instanceof JsonRpcResponseError &&
        error.message.trim() === "thread not loaded: " + threadId)
    )
      return "";
    throw error;
  }
}

async function resolveNativeThread(params: {
  proc: CodexAppServerProcess;
  scope: CodexNativeConversationScope;
  model: string;
  effort?: string;
  developerInstructions?: string;
  newThreadDeveloperInstructions?: string;
  config?: Record<string, unknown>;
  cwd?: string;
  hooks?: CodexNativeStoreHooks;
  storedThreadId: string;
  projectId: string;
  permissionExecution: CodexPermissionExecution;
  /** The Zotero write approval mode a thread created now is bound to. */
  mcpWriteApproval: "writes" | "auto";
  forceReplacement?: boolean;
  signal?: AbortSignal;
}): Promise<NativeThreadResolution> {
  const expectedGeneration = getConversationWriteGeneration(
    params.scope.conversationKey,
  );
  const { storedThreadId } = params;
  let projectId = params.projectId;
  if (storedThreadId && !params.forceReplacement) {
    let replacementThreadId: string | undefined;
    try {
      const resumedThread = await resumeNativeThread({
        proc: params.proc,
        threadId: storedThreadId,
        model: params.model,
        developerInstructions: params.developerInstructions,
        config: params.config,
        cwd: params.cwd,
        permissionExecution: params.permissionExecution,
      });
      replacementThreadId =
        resumedThread.threadId !== storedThreadId
          ? resumedThread.threadId
          : undefined;
      if (params.signal?.aborted) throw createNativeClientAbortError();
      if (resumedThread.threadId !== storedThreadId) {
        if (
          areConversationWritesFrozen(params.scope.conversationKey) ||
          !isConversationWriteGenerationCurrent(
            params.scope.conversationKey,
            expectedGeneration,
          )
        ) {
          throw new Error("Conversation write generation changed");
        }
        await persistProviderSessionId({
          scope: params.scope,
          threadId: resumedThread.threadId,
          projectId: resumedThread.projectId,
          model: params.model,
          effort: params.effort,
          permissionState: params.permissionExecution.state,
          mcpWriteApproval: params.mcpWriteApproval,
          hooks: params.hooks,
          expectedProviderSessionId: storedThreadId,
          expectedGeneration,
        });
      }
      if (
        areConversationWritesFrozen(params.scope.conversationKey) ||
        !isConversationWriteGenerationCurrent(
          params.scope.conversationKey,
          expectedGeneration,
        )
      ) {
        throw new Error("Conversation write generation changed");
      }
      return { ...resumedThread, resumed: true };
    } catch (error) {
      // A stale write is not a provider resume failure. Never archive the
      // stored thread or start a replacement for it; only an unused
      // replacement thread may be cleaned up.
      const staleConversationWrite =
        areConversationWritesFrozen(params.scope.conversationKey) ||
        !isConversationWriteGenerationCurrent(
          params.scope.conversationKey,
          expectedGeneration,
        ) ||
        String((error as Error)?.message || error) ===
          "Conversation write generation changed";
      if (staleConversationWrite) {
        if (replacementThreadId) {
          await ensureCodexThreadCleanup({
            proc: params.proc,
            scope: params.scope,
            threadId: replacementThreadId,
          });
        }
        throw error;
      }
      if (replacementThreadId) {
        await ensureCodexThreadCleanup({
          proc: params.proc,
          scope: params.scope,
          threadId: replacementThreadId,
        });
        // The resume worked but saving its changed ID failed.
        throw error;
      }
      if (params.signal?.aborted) throw createNativeClientAbortError();
      if (!missingStoredThread(error, storedThreadId)) {
        appLogger.warn(
          "Codex app-server native: keeping the thread after a resume error",
          error,
        );
        throw new Error(
          t(
            "Could not resume the Codex thread. The original thread was kept. Send again to retry. If this keeps happening, start a new chat.",
          ),
        );
      }
      projectId = await readThreadProject(params.proc, storedThreadId);
      // The provider explicitly reports this thread missing. Keep the
      // existing cleanup and replacement path for that case.
      const recoveryQueued = await enqueueCodexArchiveRecovery({
        scope: params.scope,
        threadId: storedThreadId,
      });
      if (!recoveryQueued) {
        try {
          await params.proc.sendRequest("thread/archive", {
            threadId: storedThreadId,
          });
        } catch (archiveError) {
          throw new Error(
            `Codex resume failed and archive recovery could not be persisted: ${String(archiveError)}`,
          );
        }
      }
    }
  } else if (storedThreadId) {
    projectId = await readThreadProject(params.proc, storedThreadId);
  }

  let thread: Awaited<ReturnType<typeof startNativeThread>>;
  try {
    const ephemeral = isEphemeralConversationKey(params.scope.conversationKey);
    if (ephemeral) projectId = "";
    if (params.signal?.aborted) throw createNativeClientAbortError();
    thread = await startNativeThread({
      proc: params.proc,
      model: params.model,
      developerInstructions:
        params.newThreadDeveloperInstructions ?? params.developerInstructions,
      config: params.config,
      cwd: params.cwd,
      projectId,
      ephemeral,
      permissionExecution: params.permissionExecution,
    });
    // Older servers may ignore unknown fields. Don't send a user's first
    // message to an unassigned thread if they chose a specific project.
    if (projectId && thread.projectId !== projectId) {
      await ensureCodexThreadCleanup({
        proc: params.proc,
        scope: params.scope,
        threadId: thread.threadId,
      });
      throw new Error(t("Update Codex to use projects."));
    }
  } catch (error) {
    // The stored thread could not be resumed and has an archive queued; with
    // no replacement either, the chat must not keep naming it, or the next
    // turn resumes an archived thread with what it had read.
    if (storedThreadId && !params.forceReplacement) {
      await withConversationWriteLock(params.scope.conversationKey, () =>
        forgetCodexThread({
          conversationKey: params.scope.conversationKey,
          threadId: storedThreadId,
          instanceID: params.scope.instanceID,
        }),
      ).catch((forgetError) =>
        appLogger.warn(
          "Codex app-server native: could not forget the unresumable thread",
          forgetError,
        ),
      );
    }
    if (
      projectId &&
      error instanceof JsonRpcResponseError &&
      error.message.trim() === "project not found: " + projectId
    ) {
      throw new Error(
        t(
          "The saved project is unavailable. Choose another project or No project.",
        ),
      );
    }
    throw error;
  }
  if (
    areConversationWritesFrozen(params.scope.conversationKey) ||
    !isConversationWriteGenerationCurrent(
      params.scope.conversationKey,
      expectedGeneration,
    )
  ) {
    try {
      await params.proc.sendRequest("thread/archive", {
        threadId: thread.threadId,
      });
    } catch (error) {
      appLogger.warn(
        "Codex app-server native: failed to archive stale thread after conversation clear",
        error,
      );
      await ensureCodexThreadCleanup({
        proc: params.proc,
        scope: params.scope,
        threadId: thread.threadId,
      });
    }
    throw new Error("Conversation write generation changed");
  }
  if (params.forceReplacement && storedThreadId) {
    return {
      ...thread,
      resumed: false,
      replacedThreadId: storedThreadId,
      providerSessionPersistencePending: true,
    };
  }
  try {
    await persistProviderSessionId({
      scope: params.scope,
      threadId: thread.threadId,
      projectId: thread.projectId,
      model: params.model,
      effort: params.effort,
      permissionState: params.permissionExecution.state,
      mcpWriteApproval: params.mcpWriteApproval,
      hooks: params.hooks,
      expectedProviderSessionId: storedThreadId,
      expectedGeneration,
    });
  } catch (error) {
    await ensureCodexThreadCleanup({
      proc: params.proc,
      scope: params.scope,
      threadId: thread.threadId,
    });
    throw error;
  }
  return { ...thread, resumed: false };
}

async function setNativeThreadName(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  name?: string;
}): Promise<void> {
  const name = trimmedString(params.name).slice(0, 120);
  if (!name) return;
  try {
    await params.proc.sendRequest("thread/name/set", {
      threadId: params.threadId,
      name,
    });
  } catch (error) {
    appLogger.warn(
      "Codex app-server native: failed to sync thread title",
      error,
    );
  }
}

function registerNativeApprovalRequestHandlers(params: {
  proc: CodexAppServerProcess;
  onApprovalRequest?: (
    request: CodexNativeApprovalRequest,
  ) => unknown | Promise<unknown>;
  redactText?: (value: string) => string;
  isTurnStillLive?: () => void;
  signal?: AbortSignal;
  /**
   * Called once for every decision the host returns about an effect Codex
   * wants to run itself, so the turn can receipt and journal it.
   */
  onApprovalEffect?: (decision: {
    effect: ExternalRuntimeEffect;
    outcome: ExternalRuntimeEffectOutcome;
    callId: string;
  }) => void | Promise<void>;
  getTurnIdentity?: () => Promise<
    { threadId: string; turnId?: string } | undefined
  >;
  /**
   * The thread this turn runs on, once known. Requests outside this thread
   * and its tracked children are left to another conversation's handlers.
   */
  getActiveThreadId?: () => string | undefined;
  childThreadIds?: ReadonlySet<string>;
  /**
   * Called when stopping the turn after an unanswered question failed (the
   * interrupt timed out), so the process is retired the way a timed-out turn
   * retires it: at once when no other turn is live, else once they end.
   */
  retireProcessAfterInterruptFailure?: () => void;
}): () => void {
  const acceptsRequest = params.getActiveThreadId
    ? (rawParams: unknown) => {
        const record = recordOrEmpty(rawParams);
        const requestThreadId =
          trimmedString(record.threadId) ||
          trimmedString(record.conversationId);
        // A request that names no thread cannot be routed; the first turn
        // takes it, as before.
        if (!requestThreadId) return true;
        return (
          requestThreadId === params.getActiveThreadId?.() ||
          Boolean(params.childThreadIds?.has(requestThreadId))
        );
      }
    : undefined;
  const disposers = CODEX_APP_SERVER_APPROVAL_REQUEST_METHODS.map((method) =>
    params.proc.onRequest(
      method,
      async (rawParams, _requestId, nativeSignal) => {
        const controller = createAbortController();
        const abort = () => controller.abort();
        const signals = [nativeSignal, params.signal].filter(
          (signal): signal is AbortSignal => Boolean(signal),
        );
        for (const signal of signals) {
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        }
        const request = {
          method,
          params: rawParams,
          signal: controller.signal,
        };
        // Every decision about a Codex-run effect is receipted here, which is
        // the one place all of them pass through: the approval card and the
        // default denial when no host surface answered. An aborted turn is the
        // exception — nothing was decided.
        const reportApprovalEffect = async (
          response: unknown,
        ): Promise<void> => {
          const effect = describeCodexNativeApprovalEffect(request);
          if (!effect || !params.onApprovalEffect) return;
          await params.onApprovalEffect({
            effect,
            outcome: codexNativeApprovalResponseGranted(response)
              ? "executed"
              : "declined",
            callId: codexNativeApprovalCallId(request),
          });
        };
        try {
          const identity = await params.getTurnIdentity?.();
          if (controller.signal.aborted) return { answers: {} };
          params.isTurnStillLive?.();
          const record = recordOrEmpty(rawParams);
          const requestThreadId =
            trimmedString(record.threadId) ||
            trimmedString(record.conversationId);
          const isChildRequest =
            requestThreadId !== identity?.threadId &&
            params.childThreadIds?.has(requestThreadId);
          // A tracked child has its own turn ID, not the parent's turn ID.
          if (
            params.getTurnIdentity &&
            !isChildRequest &&
            ((requestThreadId && requestThreadId !== identity?.threadId) ||
              (record.turnId && record.turnId !== identity?.turnId))
          )
            throw new Error("Stale native request");
          const questions = readNativeQuestions(request);
          const response = params.onApprovalRequest
            ? await params.onApprovalRequest(request)
            : questions
              ? { answers: {} }
              : resolveCodexNativeApprovalRequest(request).response;
          if (controller.signal.aborted)
            return questions
              ? { answers: {} }
              : resolveCodexNativeApprovalRequest(request).response;
          params.isTurnStillLive?.();
          const interruptIdentity = isChildRequest
            ? {
                threadId: requestThreadId,
                turnId: trimmedString(record.turnId),
              }
            : identity;
          if (
            questions &&
            !Object.keys(recordOrEmpty(recordOrEmpty(response).answers))
              .length &&
            interruptIdentity?.turnId
          ) {
            // A timeout here must not fail the shared process under other
            // conversations' turns; retiring it is decided below.
            try {
              await params.proc.sendRequest(
                "turn/interrupt",
                {
                  threadId: interruptIdentity.threadId,
                  turnId: interruptIdentity.turnId,
                },
                undefined,
                { failProcessOnTimeout: false },
              );
            } catch (error) {
              params.retireProcessAfterInterruptFailure?.();
              throw error;
            }
          }
          if (!questions) {
            await reportApprovalEffect(response);
            logCodexNativeApprovalDecision({
              method,
              requestParams: rawParams,
              decision: {
                approved: codexNativeApprovalResponseGranted(response),
                response,
                reason: "native_handler",
                target: getApprovalRequestTarget(rawParams),
              },
              redactText: params.redactText,
            });
          }
          return response;
        } finally {
          for (const signal of signals)
            signal.removeEventListener("abort", abort);
        }
      },
      acceptsRequest,
    ),
  );
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export async function listCodexAppServerModels(
  params: {
    codexPath?: string;
    includeHidden?: boolean;
    cursor?: string;
    limit?: number;
    processKey?: string;
  } = {},
): Promise<unknown> {
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  const proc = await getOrCreateCodexAppServerProcess(
    params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    { codexPath },
  );
  const requestParams: Record<string, unknown> = {
    includeHidden: params.includeHidden === true,
  };
  if (params.cursor) requestParams.cursor = params.cursor;
  const limit = params.limit;
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
    requestParams.limit = Math.floor(limit);
  }
  // UI-driven side read: a timeout must not kill a process a turn is using.
  return proc.sendRequest("model/list", requestParams, undefined, {
    failProcessOnTimeout: false,
  });
}

/**
 * The `service_tier` the user's Codex config sets (config/read), which Codex
 * runs a turn at when the turn names no tier. Undefined when unset.
 */
export async function readCodexAppServerConfigServiceTier(
  params: { codexPath?: string; processKey?: string } = {},
): Promise<string | undefined> {
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  const proc = await getOrCreateCodexAppServerProcess(
    params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    { codexPath },
  );
  // UI-driven side read: a timeout must not kill a process a turn is using.
  const result = await proc.sendRequest("config/read", {}, undefined, {
    failProcessOnTimeout: false,
  });
  const config =
    result && typeof result === "object"
      ? (result as Record<string, unknown>).config
      : undefined;
  const tier =
    config && typeof config === "object"
      ? (config as Record<string, unknown>).service_tier
      : undefined;
  return typeof tier === "string" && tier.trim() ? tier.trim() : undefined;
}

/**
 * Builds the MCP thread config a forked conversation must be created with.
 *
 * `thread/fork` creates the target conversation from the source thread, so
 * without an override it inherits the source conversation's scope header. Resume
 * does not reliably rebind headers on a loaded thread, so that header would keep
 * resolving to the source scope for the whole life of the fork. The override is
 * also required while tools are disabled so the fork cannot retain an enabled
 * source MCP server behind the preference.
 */
export function buildForkedCodexThreadMcpConfig(
  targetConversationKey: number | undefined,
  targetInstanceID: string | undefined,
  writeApprovalMode: "writes" | "auto",
): Record<string, unknown> | undefined {
  const conversationKey = Math.floor(Number(targetConversationKey));
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) {
    return undefined;
  }
  const mcpEnabled = isCodexZoteroMcpToolsEnabled();
  const profileSignature = getCodexProfileSignature();
  return buildCodexZoteroMcpThreadConfig({
    profileSignature,
    scopeToken: resolveConversationScopeToken({
      profileSignature,
      conversationKey,
      instanceID: targetInstanceID,
    }),
    required: mcpEnabled,
    enabled: mcpEnabled,
    writeApprovalMode,
  }).config;
}

/**
 * The Zotero write approval mode a fork is created with: the saved chip's,
 * or "writes" (ask) when the saved chip cannot be read. thread/fork binds
 * the mode of its config override (checked against Codex 0.164: a fork
 * created with "writes" from an "auto" thread asked before the write), so
 * the fork's stored record names it.
 */
export function forkedCodexThreadMcpWriteApproval(
  capabilities: CodexPermissionCapabilities,
): "writes" | "auto" {
  const saved = resolveCodexPermissionPreference({
    preference: readCodexPermissionStatePref(),
    capabilities,
  });
  return saved.error
    ? "writes"
    : codexZoteroMcpWriteApprovalMode(withReadOnlyAsking(saved.state));
}

export type CodexForkedThread = {
  threadId: string;
  /**
   * What the fork's conversation stores as its provider permission record:
   * only the write approval mode the fork was created with, since the fork
   * inherits the source thread's other settings and its applied permission
   * state stays unknown, as before. With the Zotero tools off no plugin
   * server is bound, which counts as "auto".
   */
  providerPermissionRecord: string;
};

export async function forkCodexAppServerThreadWithRecord(params: {
  threadId: string;
  targetConversationKey?: number;
  targetInstanceID?: string;
  codexPath?: string;
  processKey?: string;
}): Promise<CodexForkedThread> {
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  const proc = await getOrCreateCodexAppServerProcess(
    params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    { codexPath },
  );
  const requestParams: Record<string, unknown> = {
    threadId: params.threadId,
  };
  // Computed once: the config binds it and the record names it.
  const mcpWriteApproval = forkedCodexThreadMcpWriteApproval(
    await getCodexPermissionCapabilities({ proc }),
  );
  const config = buildForkedCodexThreadMcpConfig(
    params.targetConversationKey,
    params.targetInstanceID,
    mcpWriteApproval,
  );
  const boundMcpWriteApproval =
    config && isCodexZoteroMcpToolsEnabled() ? mcpWriteApproval : "auto";
  // The fork hides the canonical copies of marked skills, as a started or
  // resumed thread does (skillProjection.ts).
  const skillProjection = await prepareCodexSkillProjections(proc);
  const forkConfig = withCodexSkillDisableRules(
    config,
    skillProjection.projections.map((entry) => entry.canonicalPath),
  );
  if (forkConfig) requestParams.config = forkConfig;
  const targetConversationKey = Math.floor(
    Number(params.targetConversationKey),
  );
  const profileSignature = getCodexProfileSignature();
  const provisionalMcpScope =
    config &&
    isCodexZoteroMcpToolsEnabled() &&
    Number.isFinite(targetConversationKey) &&
    targetConversationKey > 0
      ? registerScopedZoteroMcpScope(
          {
            profileSignature,
            conversationKey: targetConversationKey,
          },
          {
            token: resolveConversationScopeToken({
              profileSignature,
              conversationKey: targetConversationKey,
              instanceID: params.targetInstanceID,
            }),
          },
        )
      : null;
  try {
    // A required MCP server performs tools/list while the fork is being
    // created. Keep the target token resolvable for that handshake; the first
    // target turn will register the complete conversation scope under it.
    const result = await proc.sendRequest("thread/fork", requestParams);
    const threadId = extractCodexAppServerThreadId(result);
    if (!threadId) {
      throw new Error("Codex app-server did not return a thread ID");
    }
    return {
      threadId,
      providerPermissionRecord: serializeCodexProviderPermissionRecord(
        null,
        boundMcpWriteApproval,
      ),
    };
  } finally {
    provisionalMcpScope?.clear();
  }
}

export async function archiveCodexAppServerThread(params: {
  threadId: string;
  codexPath?: string;
  processKey?: string;
  keepProjectFor?: number;
}): Promise<void> {
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  // The thread's own process, which a failure or an upgrade may have taken
  // out of the cache while another chat's turn still runs on it.
  const proc = await getCodexAppServerProcessForThread(
    params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    params.threadId,
    { codexPath },
  );
  if (params.keepProjectFor !== undefined) {
    await rememberCodexThreadProject(
      params.keepProjectFor,
      params.threadId,
      await readThreadProject(proc, params.threadId),
    );
  }
  await proc.sendRequest("thread/archive", { threadId: params.threadId });
}

export async function compactCodexAppServerThread(params: {
  threadId: string;
  codexPath?: string;
  processKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  if (params.signal?.aborted) {
    throw createNativeClientAbortError();
  }
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  const proc = await getOrCreateCodexAppServerProcess(
    params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    { codexPath },
  );
  if (params.signal?.aborted) {
    throw createNativeClientAbortError();
  }
  const localAbort = createAbortController();
  const abortLocal = () => localAbort.abort();
  params.signal?.addEventListener("abort", abortLocal, { once: true });
  const compacted = waitForCodexAppServerThreadCompacted({
    proc,
    threadId: params.threadId,
    signal: localAbort.signal,
    timeoutMs: params.timeoutMs,
  });
  try {
    await proc.sendRequest("thread/compact/start", {
      threadId: params.threadId,
    });
    await compacted;
  } catch (error) {
    localAbort.abort();
    await compacted.catch(() => undefined);
    throw error;
  } finally {
    params.signal?.removeEventListener("abort", abortLocal);
  }
}

export async function compactCodexAppServerConversation(params: {
  conversationKey: number;
  codexPath?: string;
  processKey?: string;
  hooks?: CodexNativeStoreHooks;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  const storedSession = await loadResumableProviderSession({
    conversationKey: params.conversationKey,
    hooks: params.hooks,
  });
  const threadId = storedSession.threadId;
  if (!threadId) {
    throw new Error(NO_CODEX_APP_SERVER_THREAD_TO_COMPACT_MESSAGE);
  }
  await compactCodexAppServerThread({
    threadId,
    codexPath: params.codexPath,
    processKey: params.processKey,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
}

async function verifyCodexAppServerThreadHistory(params: {
  proc: CodexAppServerProcess;
  threadId: string;
}): Promise<boolean> {
  try {
    await params.proc.sendRequest("thread/read", {
      threadId: params.threadId,
      includeTurns: true,
    });
    return true;
  } catch (error) {
    appLogger.warn(
      "Codex app-server native: thread/read verification failed",
      error,
    );
    return false;
  }
}

async function verifyCodexAppServerThreadHistoryIfDue(params: {
  proc: CodexAppServerProcess;
  threadId: string;
}): Promise<boolean | undefined> {
  const threadId = trimmedString(params.threadId);
  if (!threadId) return undefined;
  const now = Date.now();
  const lastVerifiedAt = nativeHistoryVerificationState.get(threadId);
  if (
    lastVerifiedAt !== undefined &&
    now - lastVerifiedAt < CODEX_NATIVE_HISTORY_VERIFICATION_TTL_MS
  ) {
    return undefined;
  }
  const verified = await verifyCodexAppServerThreadHistory({
    proc: params.proc,
    threadId,
  });
  nativeHistoryVerificationState.set(threadId, now);
  return verified;
}

function buildNativeDiagnostics(params: {
  thread: NativeThreadResolution;
  profileSignature: string;
  scope: CodexNativeConversationScope;
  mcpServerName?: string;
  mcpReady: boolean;
  mcpStatus?: CodexNativeMcpSetupStatus;
  skillIds?: string[];
  historyVerified?: boolean;
}): CodexNativeDiagnostics {
  return {
    threadId: params.thread.threadId,
    threadSource: params.thread.threadSource,
    profileSignature: params.profileSignature,
    libraryID: params.scope.libraryID,
    libraryName: params.scope.libraryName,
    mcpServerName: params.mcpServerName,
    mcpReady: params.mcpReady,
    mcpToolNames: params.mcpStatus?.toolNames || [],
    skillIds: params.skillIds || [],
    historyVerified: params.historyVerified,
  };
}

export async function runCodexAppServerNativeTurn(
  input: CodexAppServerNativeTurnInput,
): Promise<CodexNativeTurnResult> {
  // In flight until it settles, so the chat's thread is not archived under it.
  const settled = beginRuntimeTurn(input.scope.conversationKey);
  try {
    return await runRegisteredCodexAppServerNativeTurn(input);
  } finally {
    settled();
  }
}

type CodexAppServerNativeTurnInput = {
  executionRequest: import("../agent/types").AgentRuntimeRequest;
  eventJournal: import("../agent/store/traceStore").AgentRunEventJournal;
  scope: CodexNativeConversationScope;
  conversationGeneration?: number;
  model: string;
  messages: ChatMessage[];
  /**
   * The past-chat block of the chats the current user message attached,
   * rendered by the panel (chat.ts). It goes into this turn's input only;
   * `messages` carry the blocks of earlier messages for a seeded thread.
   */
  attachedPastChatText?: string;
  reasoning?: ReasoningConfig;
  /**
   * The service tier this turn runs at ("default" for standard speed), sent
   * as turn/start `serviceTierForTurn`. Omitted: the thread's own tier.
   */
  serviceTierForTurn?: string;
  signal?: AbortSignal;
  codexPath?: string;
  processKey?: string;
  hooks?: CodexNativeStoreHooks;
  onDelta?: (delta: string) => void;
  onAgentMessageDelta?: (event: CodexAppServerAgentMessageDeltaEvent) => void;
  onReasoning?: (event: ReasoningEvent) => void;
  onUsage?: (usage: UsageStats) => void;
  onItemStarted?: (event: CodexNativeItemEvent) => void;
  onItemCompleted?: (event: CodexNativeItemEvent) => void;
  onPlanUpdated?: (event: {
    explanation?: string;
    steps: Array<{ content: string; status?: string }>;
  }) => void | Promise<void>;
  onHostEvent?: (
    event: import("../agent/types").AgentEvent,
  ) => void | Promise<void>;
  onMcpToolActivity?: (event: CodexNativeMcpToolActivityEvent) => void;
  onPreloadedQuoteCitations?: (quoteCitations: QuoteCitation[]) => void;
  onTurnCompleted?: (event: { turnId: string; status?: string }) => void;
  onMcpSetupWarning?: (message: string) => void;
  onDiagnostics?: (diagnostics: CodexNativeDiagnostics) => void;
  onSkillActivated?: (skillId: string) => void;
  skillContext?: CodexNativeSkillContext;
  onHostInteraction?: (
    action: import("../agent/types").AgentPendingAction,
  ) => Promise<import("../agent/types").AgentConfirmationResolution>;
  onApprovalRequest?: (
    request: CodexNativeApprovalRequest,
  ) => unknown | Promise<unknown>;
};

async function runRegisteredCodexAppServerNativeTurn(
  input: CodexAppServerNativeTurnInput,
): Promise<CodexNativeTurnResult> {
  const params = {
    ...input,
    sourceMessageTimestamp:
      Number(input.executionRequest.metadata?.sourceMessageTimestamp) ||
      undefined,
  };
  if (input.executionRequest.conversationKey !== input.scope.conversationKey)
    throw new Error(
      "The prepared semantic request belongs to another conversation.",
    );
  const expectedGeneration = Number.isFinite(params.conversationGeneration)
    ? Number(params.conversationGeneration)
    : getConversationWriteGeneration(params.scope.conversationKey);
  if (
    params.signal?.aborted ||
    areConversationWritesFrozen(params.scope.conversationKey) ||
    !isConversationWriteGenerationCurrent(
      params.scope.conversationKey,
      expectedGeneration,
    )
  ) {
    throw params.signal?.aborted
      ? createNativeClientAbortError()
      : new Error("Conversation write generation changed");
  }
  const originalLocalDocuments = params.skillContext?.localDocuments || [];
  validateLocalPdfDocumentBatch({
    pdfPaperContexts: params.skillContext?.pdfPaperContexts,
    localDocuments: originalLocalDocuments,
  });
  const pathLease = acquireLocalDocumentPathLease(
    params.scope.conversationKey,
    originalLocalDocuments,
  );
  const turnPathRedactor = new LocalDocumentPathStreamRedactor(
    params.scope.conversationKey,
  );
  const redactTerminalValue = <T>(value: T): T =>
    turnPathRedactor.redactTerminalValue(value);
  const redactText = (value: string): string =>
    turnPathRedactor.redactTerminalText(value);
  const redactTerminalText = redactText;
  const codexPath = resolveSharedCodexAppServerPath(params.codexPath);
  const processKey = params.processKey || CODEX_APP_SERVER_NATIVE_PROCESS_KEY;
  try {
    const skillContext = params.skillContext;
    // One conversation's turns run in order; another conversation's turn can
    // run on the same process at the same time. Keyed by conversation, not
    // thread: the thread is resolved inside, and can be replaced there. A
    // turn queued behind a failure that retired the process starts on a
    // fresh one.
    const target = {
      cacheKey: processKey,
      options: { codexPath },
      turnKey: `conversation:${params.scope.conversationKey}`,
    };
    return await runCodexAppServerTurnOnCachedProcess(target, async (proc) => {
      const codexNativeRuntimeCwd = resolveCodexNativeRuntimeCwd();
      const storedSession = await loadResumableProviderSession({
        conversationKey: params.scope.conversationKey,
        hooks: params.hooks,
      });
      const storedThreadId = storedSession.threadId;
      // A temporary side chat runs on a thread Codex does not keep.
      const temporaryChat = isEphemeralConversationKey(
        params.scope.conversationKey,
      );
      const currentTurnHasLocalPdfs = Boolean(
        params.skillContext?.localDocuments?.length,
      );
      const permissionExecution = await resolveCodexPermissionExecution({
        proc,
        cwd: codexNativeRuntimeCwd,
        fresh: true,
        hasExistingThread: Boolean(storedThreadId) && !currentTurnHasLocalPdfs,
        appliedState: storedSession.appliedPermissionState,
      });
      const assertApprovalTurnStillLive = () => {
        if (params.signal?.aborted) throw createNativeClientAbortError();
        if (
          areConversationWritesFrozen(params.scope.conversationKey) ||
          !isConversationWriteGenerationCurrent(
            params.scope.conversationKey,
            expectedGeneration,
          )
        ) {
          throw new Error("Conversation write generation changed");
        }
      };
      // Declared before the approval handlers are registered: a decision can
      // arrive as soon as they are, and it must have somewhere to record itself.
      const hostReceipts: import("../agent/contracts/types").AgentActionReceipt[] =
        [];
      let activeTurnIdentity: { threadId: string; turnId?: string } | undefined;
      const childThreadIds = new Set<string>();
      let turnStarted = Promise.resolve();
      let resolveTurnStarted: () => void = () => {};
      // Set once this turn's MCP config names its server; requests arrive
      // only after the turn starts.
      let turnZoteroMcpServerName = "";
      const unregisterApprovalHandlers = registerNativeApprovalRequestHandlers({
        proc,
        onApprovalRequest: params.onApprovalRequest
          ? (request) =>
              params.onApprovalRequest?.({
                ...redactTerminalValue(request),
                signal: request.signal,
                zoteroMcpServerName: turnZoteroMcpServerName,
              })
          : undefined,
        redactText,
        isTurnStillLive: assertApprovalTurnStillLive,
        signal: params.signal,
        retireProcessAfterInterruptFailure: () =>
          retireCodexAppServerProcessAfterTurnFailure({
            cacheKey: processKey,
            proc,
            processOptions: { codexPath },
            // This turn is counted as live by the runTurnExclusive around it.
            otherLiveTurns: Math.max(0, proc.getActiveTurnCount() - 1),
          }),
        onApprovalEffect: async (decision) => {
          const receipt = await recordExternalRuntimeEffect({
            ...decision,
            runId: activeTurnIdentity?.turnId || activeTurnIdentity?.threadId,
            conversationKey: params.scope.conversationKey,
          });
          hostReceipts.push(receipt);
          try {
            await publishHost(
              buildCodexNativeEffectActivityEvent({ ...decision, receipt }),
            );
          } catch (error) {
            // The client's effect and its durable receipt are already settled;
            // a dead or superseded turn must not turn that into a failure.
            appLogger.debug(
              "Codex app-server native: effect receipt not published",
              error,
            );
          }
        },
        getTurnIdentity: async () => {
          await turnStarted;
          return activeTurnIdentity;
        },
        getActiveThreadId: () => activeTurnIdentity?.threadId,
        childThreadIds,
      });
      const mcpEnabled = isCodexZoteroMcpToolsEnabled();
      const profileSignature =
        trimmedString(params.scope.profileSignature) ||
        getCodexProfileSignature();
      const latestUserText = params.executionRequest.userText;
      const summary = await getCodexConversationSummary(
        params.scope.conversationKey,
      );
      const scopeWithProfile = {
        ...params.scope,
        profileSignature,
        instanceID: params.scope.instanceID || summary?.instanceID,
        conversationGeneration: expectedGeneration,
      };
      let successfulHostToolResults = 0;
      let submittedDocument = false;
      const publishHost = async (
        event: import("../agent/types").AgentEvent,
      ) => {
        assertApprovalTurnStillLive();
        const safeEvent = redactTerminalValue(
          JSON.parse(JSON.stringify(event)),
        );
        await params.eventJournal.append(safeEvent);
        await params.onHostEvent?.(safeEvent);
      };
      const scopedMcpScope = buildCodexNativeScopedMcpScope({
        preparedRequest: params.executionRequest,
        scope: scopeWithProfile,
        profileSignature,
        userText: latestUserText,
        model: params.model,
        codexPath,
        reasoning: params.reasoning,
        sourceMessageTimestamp: params.sourceMessageTimestamp,
        skillContext,
      });
      scopedMcpScope.requestInteraction = params.onHostInteraction;
      scopedMcpScope.publishHostEvent = publishHost;
      scopedMcpScope.signal = params.signal;
      // Raw-PDF turns always run on a fresh ephemeral thread, so they keep a
      // single-turn token. Persistent threads are resumed with the scope header
      // Codex captured when the thread was created, so they need a token that
      // stays stable for the whole conversation.
      const persistentScopeToken = currentTurnHasLocalPdfs
        ? ""
        : resolveConversationScopeToken({
            profileSignature,
            conversationKey: params.scope.conversationKey,
            instanceID: scopeWithProfile.instanceID,
          });
      const scopedMcp = mcpEnabled
        ? registerScopedZoteroMcpScope(
            scopedMcpScope,
            persistentScopeToken ? { token: persistentScopeToken } : {},
          )
        : null;
      // The prepared scope must still be current when the turn starts and
      // whenever it records an MCP call.
      const assertScopeCurrent = async () => {
        if (scopedMcp && !scopedMcp.getState())
          throw new Error("The prepared native scope is no longer current.");
      };
      // Codex asks before a Zotero write under the chips that ask, and runs
      // it under the ones that do not. A thread keeps the mode it was created
      // with (thread/resume does not rebind it), so a stored thread created
      // under another mode is replaced below; a chip change applies from the
      // next turn.
      const turnMcpWriteApproval = codexZoteroMcpWriteApprovalMode(
        permissionExecution.state,
      );
      // With the Zotero tools off no plugin server is bound: "auto".
      const boundMcpWriteApproval = scopedMcp ? turnMcpWriteApproval : "auto";
      // Legacy Read only (state null) is checked too: its mode is always
      // "writes", so a legacy thread is replaced at most once.
      const mcpWriteApprovalStale =
        Boolean(storedThreadId) &&
        Boolean(scopedMcp) &&
        !currentTurnHasLocalPdfs &&
        storedSession.appliedMcpWriteApproval !== turnMcpWriteApproval;
      const mcpThreadConfig = scopedMcp
        ? buildCodexZoteroMcpThreadConfig({
            profileSignature,
            scopeToken: scopedMcp.token,
            required: true,
            enableShellTool: currentTurnHasLocalPdfs,
            rawPdfMode: currentTurnHasLocalPdfs,
            writeApprovalMode: turnMcpWriteApproval,
          })
        : null;
      turnZoteroMcpServerName = mcpThreadConfig?.serverName || "";
      // Before any thread request: Codex-only copies of marked skills, their
      // folder registered on this process, and their canonical copies hidden
      // from this thread (skillProjection.ts).
      const skillProjection = await prepareCodexSkillProjections(proc);
      const projectedSkills = new Map(
        skillProjection.projections.map((entry) => [entry.skillId, entry]),
      );
      const baseThreadConfig: Record<string, unknown> = {
        // With the Zotero tools off, the user-level Zotero server is off in
        // this thread too (`buildDisabledUserLevelZoteroMcpServer`).
        ...(mcpThreadConfig?.config || {
          mcp_servers: buildDisabledUserLevelZoteroMcpServer(),
        }),
        features: {
          shell_tool: currentTurnHasLocalPdfs,
        },
      };
      const threadConfig =
        withCodexSkillDisableRules(
          baseThreadConfig,
          skillProjection.projections.map((entry) => entry.canonicalPath),
        ) || baseThreadConfig;
      const configuredCodexNativeSkillMode = getCodexNativeSkillModePref();
      const codexNativeSkillMode = currentTurnHasLocalPdfs
        ? "off"
        : configuredCodexNativeSkillMode;
      const requestedExplicitPdfSkillIds =
        currentTurnHasLocalPdfs && configuredCodexNativeSkillMode === "native"
          ? normalizeNativeSkillIds(skillContext?.forcedSkillIds || [])
          : [];
      const explicitPdfSkillIds = resolveExplicitCodexNativeSkillIds(
        requestedExplicitPdfSkillIds,
      );
      const explicitPdfSkillIdSet = new Set(explicitPdfSkillIds);
      const staleExplicitPdfSkillIds = requestedExplicitPdfSkillIds.filter(
        (skillId) => !explicitPdfSkillIdSet.has(skillId),
      );
      const useNativeSkillInputs =
        codexNativeSkillMode === "native" || explicitPdfSkillIds.length > 0;
      const codexNativeSkillLookupCwd = useNativeSkillInputs
        ? codexNativeRuntimeCwd
        : undefined;
      const unavailableExplicitPdfSkillIds = Array.from(
        new Set([
          ...staleExplicitPdfSkillIds,
          ...(!codexNativeSkillLookupCwd ? explicitPdfSkillIds : []),
        ]),
      );
      let mcpReady = !mcpEnabled;
      let mcpWarning = "";
      let mcpStatus: CodexNativeMcpSetupStatus | undefined;
      let unregisterGuardianReviews: () => void = () => undefined;
      try {
        const reasoningParams = resolveCodexAppServerReasoningParams(
          params.reasoning,
          params.model,
        );
        const assertTurnStillLive = () => {
          if (params.signal?.aborted) {
            throw createNativeClientAbortError();
          }
          if (
            areConversationWritesFrozen(params.scope.conversationKey) ||
            !isConversationWriteGenerationCurrent(
              params.scope.conversationKey,
              expectedGeneration,
            )
          ) {
            throw new Error("Conversation write generation changed");
          }
        };
        const executePreparedThread = async (args: {
          thread: NativeThreadResolution;
          input: unknown;
          skillIds: string[];
        }): Promise<CodexNativeTurnResult> => {
          // A thread may have been prepared while Clear was waiting on an
          // earlier provider/database operation. Re-check immediately before
          // the destructive provider action; the app-server must never start
          // work for a cleared generation.
          assertTurnStillLive();
          activeTurnIdentity = { threadId: args.thread.threadId };
          let steering: TurnSteeringRegistration | undefined;
          let liveMode: LivePermissionModeRegistration | undefined;
          turnStarted = new Promise<void>((resolve) => {
            resolveTurnStarted = resolve;
          });
          await assertScopeCurrent();
          unregisterGuardianReviews = registerNativeGuardianReviewHandlers({
            proc,
            threadId: args.thread.threadId,
            redactText,
            redactValue: redactTerminalValue,
            isTurnStillLive: assertTurnStillLive,
          });
          params.onDiagnostics?.(
            redactTerminalValue(
              buildNativeDiagnostics({
                thread: args.thread,
                profileSignature,
                scope: params.scope,
                mcpServerName: mcpThreadConfig?.serverName,
                mcpReady,
                mcpStatus,
                skillIds: args.skillIds,
              }),
            ),
          );
          const pendingMcpActivity: Promise<void>[] = [];
          // One turn, two names per Zotero MCP call; this is where they meet.
          const mcpCallCorrelation = createCodexNativeMcpCallCorrelator(
            mcpThreadConfig?.serverName,
          );
          // An item that is a call to this turn's Zotero server carries the
          // key its MCP request carries, whichever of the two arrived first.
          const correlatedItem = (
            event: CodexAppServerItemEvent,
          ): CodexNativeItemEvent => {
            const redacted = redactTerminalValue(event);
            const correlationId = mcpCallCorrelation.correlateItem(redacted);
            return correlationId ? { ...redacted, correlationId } : redacted;
          };
          const unregisterMcpToolActivity = addZoteroMcpToolActivityObserver(
            (event) => {
              const sameConversation =
                event.conversationKey === params.scope.conversationKey;
              const sameProfile = event.profileSignature === profileSignature;
              if (
                !sameConversation ||
                !sameProfile ||
                !turnId ||
                event.runId !== turnId ||
                event.conversationGeneration !== expectedGeneration
              )
                return;
              if (event.phase === "completed") {
                hostReceipts.push(...(event.actionReceipts || []));
                if (event.ok) successfulHostToolResults++;
                if (
                  event.ok &&
                  (event.toolName === "submit_document" ||
                    (event.toolName === "library_import" &&
                      event.publishedDocumentId))
                ) {
                  submittedDocument = true;
                }
              }
              const redactedEvent = redactTerminalValue(event);
              recordCodexNativeReadActivity({
                threadId: args.thread.threadId,
                scope: scopeWithProfile,
                event: redactedEvent,
              });
              const correlationId =
                mcpCallCorrelation.correlateRequest(redactedEvent);
              params.onMcpToolActivity?.(
                correlationId
                  ? { ...redactedEvent, correlationId }
                  : redactedEvent,
              );
              const pending = params.eventJournal
                .append(
                  buildCodexMcpToolActivityEvent(redactedEvent, correlationId),
                )
                .then(() => assertScopeCurrent());
              pendingMcpActivity.push(pending);
              // Observe rejection immediately, but retain the original promise until
              // the turn drains all evidence before reporting completion.
              void pending.catch(() => undefined);
            },
          );
          let text = "";
          let turnId = "";
          const streamRedactor = new LocalDocumentPathStreamRedactor(
            params.scope.conversationKey,
          );
          const streamFlushers = new Map<string, (text: string) => void>();
          const pushStreamText = (
            channel: string,
            chunk: string,
            emit: (text: string) => void,
          ) => {
            streamFlushers.set(channel, emit);
            const safeChunk = streamRedactor.push(channel, chunk);
            if (safeChunk) emit(safeChunk);
          };
          const flushStreamText = () => {
            for (const entry of streamRedactor.flushAll()) {
              streamFlushers.get(entry.channel)?.(entry.text);
            }
            streamFlushers.clear();
          };
          try {
            text = await waitForCodexAppServerTurnCompletion({
              proc,
              threadId: args.thread.threadId,
              // A stop's interrupt keeps the turn in flight until codex has
              // stopped on the thread, so a Retry cannot archive it sooner.
              holdWhileInterrupting: () =>
                beginRuntimeTurn(params.scope.conversationKey),
              childThreadIds,
              startTurn: async () => {
                const turnResult = await proc.sendRequest("turn/start", {
                  threadId: args.thread.threadId,
                  input: args.input,
                  model: params.model,
                  ...(codexNativeRuntimeCwd
                    ? { cwd: codexNativeRuntimeCwd }
                    : {}),
                  ...permissionExecution.turn,
                  ...reasoningParams,
                  ...(params.serviceTierForTurn
                    ? { serviceTierForTurn: params.serviceTierForTurn }
                    : {}),
                  collaborationMode: {
                    mode: "default",
                    settings: {
                      model: params.model,
                      reasoning_effort: reasoningParams.effort ?? null,
                      developer_instructions: null,
                    },
                  },
                });
                turnId = extractCodexAppServerTurnId(turnResult) || "";
                if (!turnId)
                  throw new Error("Codex app-server did not return a turn ID");
                // Stop may already have torn down this turn. The transport
                // still needs its real ID, but must not reopen its controls.
                if (params.signal?.aborted) return turnId;
                activeTurnIdentity = { threadId: args.thread.threadId, turnId };
                steering = openCodexTurnSteering({
                  conversationKey: params.scope.conversationKey,
                  threadId: args.thread.threadId,
                  turnId,
                  sendSteer: (request) =>
                    proc.sendRequest("turn/steer", request),
                  publish: publishHost,
                });
                liveMode = openCodexLivePermissionMode({
                  conversationKey: params.scope.conversationKey,
                  threadId: args.thread.threadId,
                  turnId,
                  appliedState: permissionExecution.state,
                  capabilities: permissionExecution.capabilities,
                  sendRequest: (method, request) =>
                    proc.sendRequest(method, request),
                });
                await publishHost({
                  type: "provider_event",
                  providerType: "provider_run_binding",
                  payload: {
                    provider: "codex",
                    threadId: args.thread.threadId,
                    turnId,
                  },
                });
                resolveTurnStarted();
                if (scopedMcp && !params.signal?.aborted)
                  updateScopedZoteroMcpScope(scopedMcp.token, {
                    runId: turnId,
                  });
                return turnId;
              },
              onTextDelta: params.onDelta
                ? (delta) =>
                    pushStreamText("text", delta, (text) =>
                      params.onDelta?.(text),
                    )
                : undefined,
              onAgentMessageDelta: params.onAgentMessageDelta
                ? (event) => {
                    const safeEvent = redactTerminalValue(event);
                    const channel = `agent:${event.itemId || "default"}`;
                    pushStreamText(channel, event.delta, (delta) =>
                      params.onAgentMessageDelta?.({ ...safeEvent, delta }),
                    );
                  }
                : undefined,
              onReasoning: params.onReasoning
                ? (event) => {
                    const safeEvent = redactTerminalValue(event);
                    const identity = `${event.stepId || event.stepLabel || "default"}`;
                    if (event.summary) {
                      pushStreamText(
                        `reasoning:${identity}:summary`,
                        event.summary,
                        (summary) =>
                          params.onReasoning?.({
                            ...safeEvent,
                            summary,
                            details: undefined,
                          }),
                      );
                    }
                    if (event.details) {
                      pushStreamText(
                        `reasoning:${identity}:details`,
                        event.details,
                        (details) =>
                          params.onReasoning?.({
                            ...safeEvent,
                            summary: undefined,
                            details,
                          }),
                      );
                    }
                  }
                : undefined,
              onUsage: params.onUsage,
              onItemStarted: (event) => {
                params.onItemStarted?.(correlatedItem(event));
              },
              onItemCompleted: (event) => {
                params.onItemCompleted?.(correlatedItem(event));
              },
              onPlanUpdated: params.onPlanUpdated,
              onTurnCompleted: params.onTurnCompleted
                ? (event) =>
                    params.onTurnCompleted?.(redactTerminalValue(event))
                : undefined,
              signal: params.signal,
              interruptOnAbort: true,
              cacheKey: processKey,
              processOptions: { codexPath },
            });
            flushStreamText();
          } finally {
            steering?.close();
            liveMode?.close();
            resolveTurnStarted();
            unregisterMcpToolActivity();
            await Promise.all(Array.from(pendingMcpActivity));
          }
          const historyVerified =
            currentTurnHasLocalPdfs || temporaryChat
              ? undefined
              : await verifyCodexAppServerThreadHistoryIfDue({
                  proc,
                  threadId: args.thread.threadId,
                });
          const diagnostics = buildNativeDiagnostics({
            thread: args.thread,
            profileSignature,
            scope: params.scope,
            mcpServerName: mcpThreadConfig?.serverName,
            mcpReady,
            mcpStatus,
            skillIds: args.skillIds,
            historyVerified,
          });
          const redactedDiagnostics = redactTerminalValue(diagnostics);
          params.onDiagnostics?.(redactedDiagnostics);
          return {
            text: redactTerminalText(text),
            threadId: args.thread.threadId,
            turnId,
            resumed: args.thread.resumed,
            diagnostics: redactedDiagnostics,
          };
        };

        const priorReadContextBlock = currentTurnHasLocalPdfs
          ? ""
          : buildCodexNativePriorReadContextBlock({
              profileSignature,
              conversationKey: params.scope.conversationKey,
              instanceID: scopeWithProfile.instanceID,
              threadId: storedThreadId,
            });
        if (unavailableExplicitPdfSkillIds.length) {
          throw new Error(
            `Codex could not load the explicitly selected skill(s): ${unavailableExplicitPdfSkillIds.join(
              ", ",
            )}. The selection may be stale; choose an available skill before retrying.`,
          );
        }
        const explicitPdfSkillPaths = currentTurnHasLocalPdfs
          ? Object.fromEntries(
              explicitPdfSkillIds.map((skillId) => [
                skillId,
                getCanonicalSkillFilePath(skillId),
              ]),
            )
          : undefined;
        const resolvedSkills =
          codexNativeSkillMode !== "off"
            ? await resolveCodexNativeSkills({
                scope: scopeWithProfile,
                userText: latestUserText,
                model: params.model,
                apiBase: params.codexPath,
                signal: params.signal,
                skillContext,
              })
            : { matchedSkillIds: [], instructionBlock: "" };
        const documentRequest =
          "request" in resolvedSkills
            ? resolvedSkills.request
            : buildCodexNativeSkillRequest({
                scope: scopeWithProfile,
                userText: latestUserText,
                model: params.model,
                apiBase: params.codexPath,
                skillContext,
              });
        documentRequest.executionContext =
          params.executionRequest.executionContext;
        const turnSkillIds = resolvedSkills.matchedSkillIds;
        const turnSkillInstructionBlock = resolvedSkills.instructionBlock;
        const selectedNativeSkillIds = currentTurnHasLocalPdfs
          ? explicitPdfSkillIds
          : turnSkillIds;
        // A marked skill is sent as an item for its Codex-only copy, by exact
        // path: both copies share a name in skills/list. Without the copies
        // registered, it goes through the stripped instruction block.
        const blockSkillIds = skillProjection.registered
          ? []
          : selectedNativeSkillIds.filter((id) => projectedSkills.has(id));
        const projectedSkillPaths: Record<string, string> = {};
        if (skillProjection.registered) {
          for (const id of selectedNativeSkillIds) {
            const entry = projectedSkills.get(id);
            if (entry) projectedSkillPaths[id] = entry.projectedPath;
          }
        }
        const exactNativeSkillPaths =
          currentTurnHasLocalPdfs || Object.keys(projectedSkillPaths).length
            ? { ...(explicitPdfSkillPaths || {}), ...projectedSkillPaths }
            : undefined;
        const nativeSkillInputResolution = useNativeSkillInputs
          ? await resolveCodexNativeSkillInputItems({
              proc,
              cwd: codexNativeSkillLookupCwd,
              skillIds: selectedNativeSkillIds.filter(
                (id) => !blockSkillIds.includes(id),
              ),
              exactSkillPaths: exactNativeSkillPaths,
            })
          : { skillInputs: [], fallbackSkillIds: [] };
        if (
          currentTurnHasLocalPdfs &&
          nativeSkillInputResolution.fallbackSkillIds.length
        ) {
          throw new Error(
            `Codex could not load the explicitly selected skill(s): ${nativeSkillInputResolution.fallbackSkillIds.join(
              ", ",
            )}. Remove the skill selection or update/restart Codex before retrying.`,
          );
        }
        const skillInstructionBlock =
          codexNativeSkillMode === "legacy"
            ? turnSkillInstructionBlock
            : useNativeSkillInputs && blockSkillIds.length
              ? buildCodexNativeSkillInstructionBlock(blockSkillIds)
              : "";
        const activatedSkillIds = currentTurnHasLocalPdfs
          ? explicitPdfSkillIds
          : turnSkillIds;
        for (const skillId of activatedSkillIds) {
          params.onSkillActivated?.(skillId);
        }
        const rawPdfMode = currentTurnHasLocalPdfs;
        const optimisticMcpReady = mcpEnabled;
        const turnMessages = replaceLatestUserText(
          params.messages,
          buildCodexTurnUserText(
            params.executionRequest,
            rawPdfMode,
            mcpEnabled,
          ),
        );
        const messagesForNativeTurn = rawPdfMode
          ? ensureLatestUserNativeSkillMentions(
              turnMessages,
              skillContext?.forcedSkillIds || [],
            )
          : turnMessages;
        const developerEnvironmentText = buildZoteroEnvironmentManifest({
          scope: scopeWithProfile,
          mcpEnabled,
          mcpReady: optimisticMcpReady,
          mcpWarning,
          skillInstructionBlock,
          priorReadContextBlock,
          rawPdfMode,
          agentFilesInstruction: await buildAgentFilesInstructionForScope({
            conversationKind:
              scopeWithProfile.kind === "paper" ? "paper" : "global",
            libraryID: scopeWithProfile.libraryID,
            paperItemId: scopeWithProfile.paperItemID,
          }),
        });
        const developerInstructionMessages = buildNativeMessages({
          messages: messagesForNativeTurn,
          includeVisibleHistory: true,
          zoteroEnvironmentText: developerEnvironmentText,
        });
        const developerPreparedTurn = await prepareCodexAppServerChatTurn(
          developerInstructionMessages,
        );
        if (mcpEnabled && mcpThreadConfig && scopedMcp) {
          try {
            mcpStatus = await preflightCodexZoteroMcpServer({
              serverName: mcpThreadConfig.serverName,
              scopeToken: scopedMcp.token,
              required: true,
              rawPdfMode,
            });
            assertRequiredCodexZoteroMcpToolsReady(
              mcpStatus,
              rawPdfMode ? REQUIRED_CODEX_RAW_PDF_MCP_TOOL_NAMES : undefined,
            );
            mcpReady = true;
          } catch (error) {
            mcpReady = false;
            mcpWarning = `Zotero MCP setup failed: ${
              error instanceof Error ? error.message : String(error)
            }`;
            params.onMcpSetupWarning?.(mcpWarning);
            (
              globalThis as typeof globalThis & {
                Zotero?: { debug?: (message: string) => void };
              }
            ).Zotero?.debug?.(
              "Codex app-server native: Zotero MCP preflight failed safely",
            );
            throw new Error(mcpWarning);
          }
        }
        // The MCP reload is process-wide, so the reload and the thread/resume
        // that binds it run as one step, never interleaved with another
        // conversation's setup on the same process.
        const resolvePersistentThread = (forceReplacement = false) =>
          proc.runThreadSetupExclusive(async () => {
            // Loaded native threads retain their discovered MCP catalog.
            // Reload before thread/resume so the thread binds this turn's
            // current Plan phase; reloading after resume leaves the previous
            // phase's catalog attached for the entire turn.
            if (storedThreadId && !forceReplacement && scopedMcp) {
              await proc.sendRequest("config/mcpServer/reload");
              assertTurnStillLive();
            }
            return resolveNativeThread({
              proc,
              signal: params.signal,
              scope: scopeWithProfile,
              model: params.model,
              effort: reasoningParams.effort,
              developerInstructions:
                developerPreparedTurn.developerInstructions,
              config: threadConfig,
              cwd: codexNativeRuntimeCwd,
              hooks: params.hooks,
              storedThreadId,
              projectId:
                summary?.providerProjectId ??
                ((summary?.userTurnCount ?? 0) <= 1
                  ? getCodexDefaultProjectIdPref()
                  : ""),
              permissionExecution,
              mcpWriteApproval: boundMcpWriteApproval,
              forceReplacement,
            });
          });
        if (
          rawPdfMode &&
          storedThreadId &&
          !params.hooks?.loadProviderSessionId
        ) {
          await rememberCodexThreadProject(
            params.scope.conversationKey,
            storedThreadId,
            await readThreadProject(proc, storedThreadId),
          );
        }
        let thread: NativeThreadResolution = rawPdfMode
          ? await (async () => {
              // Do not start an ephemeral provider thread after Clear has
              // already invalidated this turn.  The post-start check below
              // remains necessary for the race between this preflight and
              // the provider response.
              assertTurnStillLive();
              return {
                ...(await proc.runThreadSetupExclusive(() =>
                  startNativeThread({
                    proc,
                    model: params.model,
                    developerInstructions:
                      developerPreparedTurn.developerInstructions,
                    config: threadConfig,
                    cwd: codexNativeRuntimeCwd,
                    ephemeral: true,
                    permissionExecution,
                  }),
                )),
                resumed: false,
              };
            })()
          : await resolvePersistentThread(
              permissionExecution.requiresProviderThreadReplacement ||
                mcpWriteApprovalStale,
            );
        if (rawPdfMode) {
          try {
            assertTurnStillLive();
          } catch (error) {
            await ensureCodexThreadCleanup({
              proc,
              scope: scopeWithProfile,
              threadId: thread.threadId,
            });
            throw error;
          }
        }
        // An unsaved thread has no place in Codex's history to be named in.
        if (!rawPdfMode && !temporaryChat && !thread.resumed) {
          await setNativeThreadName({
            proc,
            threadId: thread.threadId,
            name: params.scope.title,
          });
        }
        if (
          !rawPdfMode &&
          thread.resumed &&
          permissionExecution.settingsUpdate
        ) {
          if (
            !effectiveThreadSettingsMatch(
              thread.effectivePermissionSettings,
              permissionExecution.settingsUpdate,
            )
          ) {
            const updateResult = await applyCodexThreadPermissionSettings({
              proc,
              threadId: thread.threadId,
              settings: permissionExecution.settingsUpdate,
            });
            if (updateResult === "unsupported") {
              thread = await resolvePersistentThread(true);
              await setNativeThreadName({
                proc,
                threadId: thread.threadId,
                name: params.scope.title,
              });
            }
          }
          if (!thread.providerSessionPersistencePending) {
            await persistProviderSessionId({
              scope: scopeWithProfile,
              threadId: thread.threadId,
              projectId: thread.projectId,
              model: params.model,
              effort: reasoningParams.effort,
              permissionState: permissionExecution.state,
              // A resumed thread keeps the mode it was created with; a
              // thread Codex created in its place took this turn's.
              mcpWriteApproval:
                thread.threadId === storedThreadId
                  ? storedSession.appliedMcpWriteApproval
                  : boundMcpWriteApproval,
              hooks: params.hooks,
              expectedProviderSessionId: thread.threadId,
              expectedGeneration,
            });
          }
        } else if (
          thread.resumed &&
          !params.hooks?.loadProviderSessionId &&
          thread.projectId !== summary?.providerProjectId
        ) {
          // Sync can detach this thread without calling Codex again.
          await rememberCodexThreadProject(
            params.scope.conversationKey,
            thread.threadId,
            thread.projectId,
          );
        }
        const contextPlacement = resolveNativeContextPlacement(thread);
        const preloadedPaperContext = !rawPdfMode
          ? await prepareSinglePaperExternalContext(params.executionRequest, {
              signal: params.signal,
            })
          : null;
        if (preloadedPaperContext?.quoteCitations.length) {
          if (scopedMcp)
            updateScopedZoteroMcpScope(scopedMcp.token, {
              turnQuoteCitations: preloadedPaperContext.quoteCitations,
            });
          params.onPreloadedQuoteCitations?.(
            preloadedPaperContext.quoteCitations,
          );
        }
        const preloadedPaperText =
          !thread.resumed && preloadedPaperContext?.blocks.length
            ? preloadedPaperContext.blocks.join("\n\n")
            : "";
        const messagesWithPreloadedPaper = preloadedPaperText
          ? replaceLatestUserText(
              messagesForNativeTurn,
              buildCodexTurnUserText(
                params.executionRequest,
                rawPdfMode,
                mcpEnabled,
                preloadedPaperText,
              ),
            )
          : messagesForNativeTurn;
        const latestUserFallbackContextText = buildZoteroEnvironmentManifest({
          scope: scopeWithProfile,
          mcpEnabled,
          mcpReady,
          mcpWarning,
          skillInstructionBlock,
          priorReadContextBlock,
          rawPdfMode,
        });
        const nativeMessages = buildNativeMessages({
          messages: messagesWithPreloadedPaper,
          includeVisibleHistory: true,
          zoteroEnvironmentText: buildZoteroEnvironmentManifest({
            scope: scopeWithProfile,
            mcpEnabled,
            mcpReady,
            mcpWarning,
            skillInstructionBlock: "",
            priorReadContextBlock: "",
            rawPdfMode,
          }),
          prefixLatestUserWithContext:
            contextPlacement === "latest-user-prefix",
          latestUserContextText: latestUserFallbackContextText,
        });
        const preparedTurn =
          await prepareCodexAppServerChatTurn(nativeMessages);
        let input: CodexAppServerUserInput[];
        try {
          input = await resolveCodexAppServerTurnInputWithFallback({
            proc,
            threadId: thread.threadId,
            historyItemsToInject: thread.resumed
              ? []
              : preparedTurn.historyItemsToInject,
            turnInput: preparedTurn.turnInput,
            legacyInputFactory: () =>
              buildLegacyCodexAppServerChatInput(nativeMessages),
            logContext: "native",
          });
        } catch (error) {
          if (thread.providerSessionPersistencePending) {
            await ensureCodexThreadCleanup({
              proc,
              scope: scopeWithProfile,
              threadId: thread.threadId,
            });
          }
          throw error;
        }
        if (thread.providerSessionPersistencePending) {
          try {
            await persistProviderSessionId({
              scope: scopeWithProfile,
              threadId: thread.threadId,
              projectId: thread.projectId,
              model: params.model,
              effort: reasoningParams.effort,
              permissionState: permissionExecution.state,
              mcpWriteApproval: boundMcpWriteApproval,
              hooks: params.hooks,
              expectedProviderSessionId: thread.replacedThreadId || null,
              expectedGeneration,
            });
          } catch (error) {
            await ensureCodexThreadCleanup({
              proc,
              scope: scopeWithProfile,
              threadId: thread.threadId,
            });
            throw error;
          }
          if (thread.replacedThreadId) {
            await ensureCodexThreadCleanup({
              proc,
              scope: scopeWithProfile,
              threadId: thread.replacedThreadId,
            });
          }
        }
        // The current turn's past chats go into the turn input after the
        // inject/legacy choice (a legacy input is rebuilt from the messages,
        // which would drop them) and before the skill inputs. The resolver
        // returns the prepared turn input itself unless it fell back.
        input = insertCodexPastChatTurnInput(
          input as CodexAppServerUserInput[],
          params.attachedPastChatText,
          { legacy: input !== preparedTurn.turnInput },
        );
        const nativeInput = useNativeSkillInputs
          ? applyNativeSkillInputs({
              input: input as CodexAppServerUserInput[],
              resolution: nativeSkillInputResolution,
            })
          : input;
        let result = await executePreparedThread({
          thread,
          input: nativeInput,
          skillIds: activatedSkillIds,
        });
        const loadSubmittedDocument = async (
          candidate: CodexNativeTurnResult,
        ) =>
          candidate.turnId ? loadLatestDocumentForRun(candidate.turnId) : null;
        // A document exists only when submit_document succeeded or a
        // library_import published a new version of one, keyed by the Codex
        // turn id.
        const document = submittedDocument
          ? await loadSubmittedDocument(result)
          : null;
        const settlement = settleExternalTurn({
          answerText: result.text,
          answered: true,
          document,
          hostReceipts,
        });
        const verificationFailure = settlement.unverified;
        if (verificationFailure !== undefined) {
          await publishHost({
            type: "provider_event",
            providerType: "agent_completion_unverified",
            payload: { failure: verificationFailure },
          });
        }
        if (verificationFailure !== undefined || document) {
          result = {
            ...result,
            text: settlement.text,
            ...(verificationFailure !== undefined
              ? { verificationFailure }
              : {}),
            ...(document ? { documentId: settlement.documentId } : {}),
          };
        }
        if (rawPdfMode && storedThreadId) {
          try {
            await proc.sendRequest("thread/archive", {
              threadId: storedThreadId,
            });
          } catch (error) {
            appLogger.warn(
              "Codex app-server native: failed to archive the prior persistent thread after a raw-PDF turn",
              redactTerminalValue(error),
            );
            const recoveryQueued = await enqueueCodexArchiveRecovery({
              scope: scopeWithProfile,
              threadId: storedThreadId,
            });
            if (!recoveryQueued) throw error;
          }
          await clearStoredProviderSession({
            conversationKey: params.scope.conversationKey,
            expectedProviderSessionId: storedThreadId,
            // The instance the turn started on (the panel's scope has none).
            instanceID: scopeWithProfile.instanceID,
            hooks: params.hooks,
          });
        }
        await params.eventJournal.finish(settlement.status, result.text);
        return { ...result, agentRunId: params.eventJournal.runId };
      } catch (error) {
        scopedMcp?.clear();
        throw error;
      } finally {
        unregisterGuardianReviews();
        // The scope registration only lives for the turn. The next turn resolves
        // the same conversation-stable token and registers its own scope under
        // it, so the header Codex captured at thread creation stays valid.
        scopedMcp?.clear();
        unregisterApprovalHandlers();
      }
    });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const redactedMessage = redactTerminalText(rawMessage);
    try {
      await params.eventJournal.finish(
        params.signal?.aborted ? "cancelled" : "failed",
        redactedMessage,
      );
    } catch {
      /* Preserve the original failure; no authority is recreated after Clear. */
    }

    if (error instanceof Error && redactedMessage === rawMessage) throw error;
    throw new Error(redactedMessage);
  } finally {
    pathLease.release();
  }
}
