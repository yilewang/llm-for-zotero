/**
 * The turn host for external agent runtimes (Claude Code through its bridge,
 * Antigravity through ACP): everything a turn needs from the plugin that
 * does not depend on how the runtime is reached.
 *
 * For one turn it:
 * - prepares the request under the external runtime's permission owner;
 * - holds the local-document path lease for the turn;
 * - guards every delivery and write on the conversation's write generation,
 *   so a Clear mid-turn stops the turn from touching the conversation;
 * - records the run and its events (events before the run id is known wait,
 *   then land in order), redacting local paths; rows are written in batches
 *   off the stream's path, as the in-plugin runtime writes them, and every
 *   row is written before the run is marked finished;
 * - opens the per-turn Zotero MCP scope: review cards for the tools that ask
 *   the user, tool activity rows, read evidence, paper-ledger updates, and
 *   the scope's closing when the turn ends;
 * - settles the answer against the run's finalized document;
 * - reports a failure as a status and a fallback, and a stop as cancelled.
 *
 * The runtime supplies an `ExternalRuntimeTransport`: how to check and build
 * its request, the Zotero MCP server config it hands its agent, and the call
 * that runs the turn.
 */

import { beginRuntimeTurn } from "./runtimeTurnsInFlight";
import { appLogger } from "../core/logging";
import { resolveAgentRuntimeRequest } from "./context/resolvedAgentRequest";
import { validateLocalPdfDocumentBatch } from "./context/localDocumentBatch";
import {
  renderRuntimePromptBlocks,
  type RenderedRuntimePrompt,
  type RuntimePromptInput,
} from "./context/turnPromptBlocks";
import {
  prepareSinglePaperExternalContext,
  type PaperPromptContext,
} from "./context/paperPromptContext";
import { mergeQuoteCitations } from "../services/quotes/quoteCitations";
import {
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
  type RuntimeConversationSystem,
} from "../core/conversations/conversationSystems";
import { isEphemeralConversationKey } from "../shared/conversationKeySpace";
import type { UsageStats } from "../shared/llm";
import {
  createTurnUsageRecorder,
  type UsageTurnFlushReason,
} from "../utils/usageTurnRecorder";
import { buildAgentFilesInstructionForScope } from "../utils/agentFilesDirectory";
import { loadLatestDocumentForRun } from "./documents/store";
import { rememberOutsidePapers } from "./context/outsidePaperRecords";
import { paperLedgerUpdateFromMcpActivity } from "./context/taskPaperLedgerRecorder";
import {
  getActiveTurnPaper,
  listTurnPapersWithRoles,
  type TurnPaperRole,
} from "./context/turnPaperScope";
import { settleExternalTurn } from "./execution/externalTurnSettlement";
import {
  addZoteroMcpToolActivityObserver,
  collectZoteroMcpTurnToolGuidance,
  registerScopedZoteroMcpScope,
  updateScopedZoteroMcpScope,
  type ZoteroMcpActiveScope,
} from "./mcp/server";
import type { ZoteroMcpToolActivityEvent } from "./mcp/activityTypes";
import {
  AgentEventLocalDocumentStreamRedactor,
  acquireLocalDocumentPathLease,
  LocalDocumentPathStreamRedactor,
} from "./privacy/localDocumentPathRedaction";
import {
  appendAgentRunEvents,
  createAgentRun,
  finishAgentRun,
} from "./store/traceStore";
import {
  createRunEventWriter,
  RUN_EVENT_TYPES_WRITTEN_BEFORE_DELIVERY,
  type RunEventRow,
  type RunEventWriter,
} from "./store/runEventWriter";
import type { AgentRuntime } from "./runtime";
import type {
  AgentConfirmationResolution,
  AgentEvent,
  AgentPendingAction,
  AgentRuntimeOutcome,
  AgentRuntimeRequest,
  AgentRuntimeRequestInput,
} from "./types";
import type { LocalDocumentResource, PaperContextRef } from "../shared/types";
import type { AgentActionReceipt } from "./contracts/types";
import {
  areConversationWritesFrozen,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
  withConversationWriteLock,
} from "../shared/conversationWriteFence";
import { isNativeZoteroMcpToolsEnabled } from "../codexAppServer/prefs";
import {
  openTurnSteering,
  type TurnSteeringHandle,
  type TurnSteeringRegistration,
} from "./steering/turnSteering";
import {
  openLivePermissionMode,
  trackWithdrawableApproval as trackWithdrawableApprovalForConversation,
  type LivePermissionModeHandle,
  type LivePermissionModeRegistration,
} from "./steering/livePermissionMode";
import {
  assertRequiredCodexZoteroMcpToolsReady,
  preflightCodexZoteroMcpServer,
} from "../codexAppServer/mcpSetup";

export type ExternalRunTurnParams = {
  request: AgentRuntimeRequestInput;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  onStart?: (runId: string) => void | Promise<void>;
  /** As for the in-plugin runtime; an external turn never waits, so never called. */
  onWaiting?: (text: string) => void | Promise<void>;
  signal?: AbortSignal;
  /** As for the in-plugin runtime: false when a retry replays a question. */
  usageCountsAsQuestion?: boolean;
};

export type ResolvedExternalRunTurnParams = Omit<
  ExternalRunTurnParams,
  "request"
> & { request: AgentRuntimeRequest };

/** How an external runtime answers: Claude answered or fell back. */
export type ExternalTurnOutcome = Extract<
  AgentRuntimeOutcome,
  { kind: "completed" | "fallback" }
>;

export function makeProfilingEvent(
  stage: string,
  payload?: Record<string, unknown>,
): AgentEvent {
  return {
    type: "provider_event",
    providerType: "profiling",
    ts: Date.now(),
    payload: {
      stage,
      ...(payload || {}),
    },
  };
}

export function requestPaperRefs(
  request: AgentRuntimeRequest,
  roles: readonly TurnPaperRole[],
): PaperContextRef[] {
  return [...listTurnPapersWithRoles(request.turnPaperScope, roles)];
}

export function requestLocalDocuments(
  request: AgentRuntimeRequest,
): readonly LocalDocumentResource[] {
  return (request.localDocuments || []).map((entry) => entry.resource);
}

/**
 * What an external runtime's prompt carries from the plugin, rendered from
 * the shared block list (agent/context/turnPromptBlocks.ts) by the runtime's
 * delivery table: the standing instructions, and the turn's context (the
 * Zotero context the turn refers to, the material the user attached, the
 * scope rules and the matching tool guidance) that goes before the user's
 * words. Claude Code and Antigravity both send it, so each sees what the
 * original agent sees, except where its table records a decision.
 */
export async function renderExternalRuntimePrompt(
  system: RuntimeConversationSystem,
  request: AgentRuntimeRequest,
  options: { zoteroTools: boolean },
): Promise<RenderedRuntimePrompt> {
  return renderRuntimePromptBlocks(
    system,
    await buildExternalRuntimePromptInput(request, options),
  );
}

/**
 * What the shared block renderers read for an external runtime's turn.
 * `zoteroTools` is the turn's own decision (`offersZoteroTools`): whether
 * its Zotero MCP server is attached.
 */
export async function buildExternalRuntimePromptInput(
  request: AgentRuntimeRequest,
  options: { zoteroTools: boolean },
): Promise<RuntimePromptInput> {
  const rawPdfMode = requestLocalDocuments(request).length > 0;
  // A raw-PDF turn saves no files.
  const agentFilesInstruction = rawPdfMode
    ? ""
    : await buildAgentFilesInstructionForScope({
        conversationKind:
          request.turnPaperScope.conversationKind === "paper"
            ? "paper"
            : "global",
        libraryID: request.libraryID || request.turnPaperScope.libraryID,
        paperItemId: (
          getActiveTurnPaper(request.turnPaperScope) ||
          request.turnPaperScope.papers[0]?.paper
        )?.itemId,
      });
  return {
    request,
    rawPdfMode,
    agentFilesInstruction,
    zoteroTools: options.zoteroTools,
    toolGuidance: options.zoteroTools
      ? collectZoteroMcpTurnToolGuidance(request, { rawPdfMode })
      : [],
  };
}

/**
 * Copies what a successful Zotero MCP call an external runtime made attested
 * back into the run's request: its read observations and the outside papers
 * it returned.
 */
export function copyMcpCallEvidenceToRequest(
  request: AgentRuntimeRequest,
  event: ZoteroMcpToolActivityEvent,
): void {
  if (event.phase !== "completed" || !event.ok) return;
  if (event.readObservations?.length) {
    const merged = new Map(
      (request.documentReadObservations || []).map((entry) => [
        entry.observationId,
        entry,
      ]),
    );
    for (const observation of event.readObservations) {
      merged.set(observation.observationId, observation);
    }
    request.documentReadObservations = [...merged.values()];
  }
  rememberOutsidePapers(request, event.outsidePapers || []);
}

/**
 * The trace row for a Zotero MCP call an external runtime made.
 *
 * The receipts travel with the row: they are what the verification chip reads,
 * so a write the connected client ran over MCP would otherwise reach the trace
 * with no verdict at all — indistinguishable from one nobody verified.
 *
 * A completed call's passage citations travel with it too, so the panel adds
 * them to the answer's citations as the Codex panel does, whatever text the
 * client relays as the tool's result.
 */
export function buildMcpToolActivityEvent(
  event: ZoteroMcpToolActivityEvent,
): AgentEvent {
  const itemId = `mcp:${event.requestId || `${event.toolName}:${event.timestamp}`}`;
  // A running call's progress moves that call's row; it is not a row.
  if (event.phase === "progress")
    return { type: "tool_progress", callId: itemId, ...event.progress };
  const quoteCitations =
    event.phase === "completed" && event.ok && event.quoteCitations?.length
      ? event.quoteCitations
      : undefined;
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
    artifacts: event.artifacts,
    actionReceipts: event.actionReceipts,
    workCategory: event.workCategory,
    mutability: event.mutability,
    ...(quoteCitations ? { quoteCitations } : {}),
  };
}

/** What the host hands a transport while it prepares the turn. */
export type ExternalTurnPrepareContext = {
  request: AgentRuntimeRequest;
  /**
   * Whether this turn gives the runtime the Zotero tools (past_chat_read
   * among them); decided once, before the prompt is built.
   */
  offersZoteroTools: boolean;
  /**
   * Preloaded single-paper text (or structural map) and its Q_ quote citations,
   * reused from `preparePaperPromptContext`. Null for multi-paper or raw-PDF turns.
   */
  preloadedPaperContext: PaperPromptContext | null;
  /** Records and delivers a profiling stage before the run exists. */
  recordProfiling(stage: string): Promise<void>;
  writeAllowed(): boolean;
};

/** The Zotero MCP server config a runtime hands its agent for one turn. */
export type ExternalTurnZoteroMcp<TServers> = {
  profileSignature(): string;
  buildScope(
    request: AgentRuntimeRequest,
    profileSignature: string,
  ): ZoteroMcpActiveScope;
  /** A conversation-stable token, so a hot runtime keeps its MCP config. */
  scopeToken(request: AgentRuntimeRequest, profileSignature: string): string;
  buildServerConfig(params: {
    profileSignature: string;
    scopeToken: string;
    rawPdfMode: boolean;
  }): { serverName: string; servers: TServers; allowedTools?: string[] };
  requiredToolNames(rawPdfMode: boolean): readonly string[];
};

/** What the host hands a transport to run the turn. */
export type ExternalTurnRunContext<TPrepared, TServers> = {
  params: ResolvedExternalRunTurnParams;
  request: AgentRuntimeRequest;
  prepared: TPrepared;
  /** Preloaded single-paper text (or map) for fresh sessions and citation resolution. */
  preloadedPaperContext: PaperPromptContext | null;
  /** The turn's Zotero MCP servers, when the native tools are on. */
  zoteroMcp?: { servers: TServers; allowedTools?: string[] };
  /** Records the run and tells the panel the turn started. */
  onStart(runId: string): Promise<void>;
  /** Delivers and records one event (staged and redacted). */
  emit(event: AgentEvent): Promise<void>;
  /**
   * Hands over what the runtime says the turn used, for the usage ledger.
   * Called once per report of a finished prompt; the reports of one turn add
   * up. The `usage` events are not that: they carry the context size, and
   * repeat a request's numbers while it streams.
   */
  reportUsage(usage: UsageStats): void;
  registerPendingConfirmation(
    requestId: string,
    resolve: (resolution: AgentConfirmationResolution) => void,
  ): void;
  /**
   * Shows a review card owned by the host and waits for the answer; a stop,
   * a Clear, or `signal` aborting answers it as declined. `onOpen` gets the
   * open card's `settle`, for a transport that answers it itself when the
   * permission mode changes (Antigravity, livePermissionMode.ts).
   */
  requestInteraction(
    action: AgentPendingAction,
    signal?: AbortSignal,
    options?: {
      onOpen?: (
        settle: (resolution: AgentConfirmationResolution) => void,
      ) => void;
    },
  ): Promise<AgentConfirmationResolution>;
  /**
   * Marks a runtime permission prompt registered with
   * `registerPendingConfirmation` as one a mode change may withdraw. Call
   * the returned function once it is answered.
   */
  trackWithdrawableApproval(requestId: string): () => void;
  writeAllowed(): boolean;
  /**
   * Lets the user steer this turn while it runs. The transport opens it once
   * its runtime can take input mid-turn, and may close it earlier; the host
   * closes it when `run` returns. The transport emits `user_steering` when
   * the runtime has the message.
   */
  openSteering(handle: TurnSteeringHandle): TurnSteeringRegistration;
  /**
   * Lets the user change this turn's permission mode while it runs. The
   * transport opens it once its runtime can take a mode mid-turn; the host
   * closes it when `run` returns.
   */
  openLivePermissionMode(
    handle: LivePermissionModeHandle,
  ): LivePermissionModeRegistration;
};

export type ExternalRuntimeTransport<TPrepared, TServers> = {
  /** The runtime, as its chats and the usage ledger name it. */
  system: RuntimeConversationSystem;
  /** Names the runtime in logs. */
  logLabel: string;
  /** The run id a failure is recorded under when no run started. */
  failureRunIdPrefix: string;
  /** Adjusts the prepared request before anything else runs. */
  adjustRequest?(request: AgentRuntimeRequest): Promise<AgentRuntimeRequest>;
  /**
   * Checks the runtime is reachable and builds what its turn needs. A throw
   * here fails `runTurn` itself, before any run is recorded.
   */
  prepare(ctx: ExternalTurnPrepareContext): Promise<TPrepared>;
  /** Brackets tool calls with trace stages; one event in, events out. */
  createStageTracker?(): (event: AgentEvent) => AgentEvent[];
  zoteroMcp?: ExternalTurnZoteroMcp<TServers>;
  run(
    ctx: ExternalTurnRunContext<TPrepared, TServers>,
  ): Promise<ExternalTurnOutcome>;
  /** The user-facing message for a failed turn. */
  describeFailure(error: unknown, prepared: TPrepared | undefined): string;
};

export async function runExternalRuntimeTurn<TPrepared, TServers>(
  rawParams: ExternalRunTurnParams,
  options: {
    coreRuntime: AgentRuntime;
    transport: ExternalRuntimeTransport<TPrepared, TServers>;
  },
): Promise<AgentRuntimeOutcome> {
  // In flight until it settles, so the chat's session is not reset under it.
  const settled = beginRuntimeTurn(rawParams.request.conversationKey);
  try {
    return await runRegisteredExternalRuntimeTurn(rawParams, options);
  } finally {
    settled();
  }
}

async function runRegisteredExternalRuntimeTurn<TPrepared, TServers>(
  rawParams: ExternalRunTurnParams,
  options: {
    coreRuntime: AgentRuntime;
    transport: ExternalRuntimeTransport<TPrepared, TServers>;
  },
): Promise<AgentRuntimeOutcome> {
  const { coreRuntime, transport } = options;
  const params: ResolvedExternalRunTurnParams = {
    ...rawParams,
    request:
      "turnPaperScope" in rawParams.request
        ? (rawParams.request as AgentRuntimeRequest)
        : resolveAgentRuntimeRequest(rawParams.request),
  };
  params.request.conversationGeneration ??= getConversationWriteGeneration(
    params.request.conversationKey,
  );
  params.request = await coreRuntime.prepareExecutionRequest(params.request, {
    signal: params.signal,
    permissionOwner: "external_runtime",
  });
  if (transport.adjustRequest) {
    params.request = await transport.adjustRequest(params.request);
  }
  validateLocalPdfDocumentBatch({
    pdfPaperContexts: requestPaperRefs(params.request, ["raw_pdf"]),
    localDocuments: requestLocalDocuments(params.request),
  });
  const pathLease = acquireLocalDocumentPathLease(
    params.request.conversationKey,
    requestLocalDocuments(params.request),
  );
  try {
    const writeAllowed = () =>
      !areConversationWritesFrozen(params.request.conversationKey) &&
      (params.request.conversationGeneration === undefined ||
        isConversationWriteGenerationCurrent(
          params.request.conversationKey,
          params.request.conversationGeneration,
        ));
    // writeAllowed() gates delivery to the panel; persistAllowed() gates the
    // durable stores. A temporary side chat (an ephemeral key) receives
    // every event but writes no run or event row, as in the plugin's own
    // runtime.
    const persistAllowed = () =>
      writeAllowed() &&
      !isEphemeralConversationKey(params.request.conversationKey);
    const persistIfLive = async <T>(task: () => Promise<T>) => {
      if (!persistAllowed()) return undefined;
      return withConversationWriteLock(
        params.request.conversationKey,
        async () => {
          if (!persistAllowed()) return undefined;
          return task();
        },
      );
    };
    const notifyIfLive = async (event: AgentEvent): Promise<void> => {
      if (writeAllowed()) await params.onEvent?.(event);
    };
    // Local usage ledger for this turn: one row, written when it settles.
    const usageRecorder = createTurnUsageRecorder({
      conversationKey: params.request.conversationKey,
      conversationGeneration: params.request.conversationGeneration,
      countsAsQuestion: params.usageCountsAsQuestion !== false,
      runtime:
        RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS[transport.system].usageSource,
      model: params.request.model,
      provider: params.request.modelProviderLabel,
    });
    let usageReports = 0;
    let usageFlushReason: UsageTurnFlushReason = "error";
    let persistedRunId = "";
    let persistedRunCreated = false;
    let persistedSeq = 0;
    const pendingEventsBeforeRunId: AgentEvent[] = [];
    const eventStreamRedactor = new AgentEventLocalDocumentStreamRedactor(
      params.request.conversationKey,
    );
    const turnPathRedactor = new LocalDocumentPathStreamRedactor(
      params.request.conversationKey,
    );
    // The run's event rows, batched like the in-plugin runtime's: a delta
    // reaches the panel first and is written with its batch; a durable
    // boundary is written, with every row before it, before the panel sees it.
    let runEvents: RunEventWriter | null = null;
    // The run's `final` rows a failed batch lost; retried once at run end.
    const lostFinalRows: RunEventRow[] = [];
    const openRunEvents = (runId: string): RunEventWriter =>
      createRunEventWriter({
        persist: (rows) =>
          persistIfLive(() => appendAgentRunEvents(runId, rows)).then(
            () => undefined,
          ),
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (handle) =>
          globalThis.clearTimeout(
            handle as ReturnType<typeof globalThis.setTimeout>,
          ),
        onError: (error) =>
          appLogger.warn(
            `LLM Agent: ${transport.logLabel} run event persistence failed`,
            error,
          ),
        onBatchFailed: (rows) => {
          for (const row of rows)
            if (row.event.type === "final") lostFinalRows.push(row);
        },
      });
    /** Writes the rows buffered so far; the writer stays open. */
    const flushRunEvents = async (): Promise<void> => {
      await runEvents?.flush();
    };
    /** Writes every buffered row of the current run; before it ends. */
    const settleRunEvents = async (): Promise<void> => {
      const writer = runEvents;
      runEvents = null;
      if (!writer) return;
      await writer.close();
      const rows = lostFinalRows.splice(0);
      if (!rows.length || !persistedRunId) return;
      const runId = persistedRunId;
      try {
        await persistIfLive(() => appendAgentRunEvents(runId, rows));
      } catch (error) {
        appLogger.warn(
          `LLM Agent: ${transport.logLabel} rewriting the final event failed`,
          error,
        );
      }
    };
    const ensurePersistedRun = async (runId: string): Promise<void> => {
      const normalized = (runId || "").trim();
      if (!normalized) return;
      if (!writeAllowed()) return;
      if (!persistedRunCreated || persistedRunId !== normalized) {
        // A previous run's rows land under that run before the id moves on.
        await settleRunEvents();
        persistedRunId = normalized;
        persistedSeq = 0;
        await persistIfLive(() =>
          createAgentRun({
            runId: persistedRunId,
            conversationKey: params.request.conversationKey,
            mode: "agent",
            model: params.request.model,
            status: "running",
            createdAt: Date.now(),
          }),
        );
        persistedRunCreated = writeAllowed();
        if (!persistedRunCreated) return;
        const writer = openRunEvents(persistedRunId);
        runEvents = writer;
        if (pendingEventsBeforeRunId.length) {
          for (const event of pendingEventsBeforeRunId.splice(0)) {
            persistedSeq += 1;
            writer.enqueue({
              seq: persistedSeq,
              event,
              createdAt: Date.now(),
            });
          }
          // The events from before the run started are written with it.
          await writer.flush();
        }
      }
    };
    const appendPersistedEvent = async (event: AgentEvent): Promise<void> => {
      const redactedEvent = turnPathRedactor.redactTerminalValue(event);
      const writer = runEvents;
      if (!persistedRunCreated || !persistedRunId || !writer) {
        pendingEventsBeforeRunId.push(redactedEvent);
        return;
      }
      persistedSeq += 1;
      writer.enqueue({
        seq: persistedSeq,
        event: redactedEvent,
        createdAt: Date.now(),
      });
      if (RUN_EVENT_TYPES_WRITTEN_BEFORE_DELIVERY.has(redactedEvent.type))
        await writer.flush();
    };
    const recordProfiling = async (stage: string): Promise<void> => {
      const event = makeProfilingEvent(stage);
      await appendPersistedEvent(event);
      await notifyIfLive(makeProfilingEvent(stage));
    };
    await recordProfiling("frontend.run_turn.enter");
    const offersZoteroTools =
      Boolean(transport.zoteroMcp) && isNativeZoteroMcpToolsEnabled();
    const preloadedPaperContext = await prepareSinglePaperExternalContext(
      params.request,
      { signal: params.signal },
    );
    const prepared = await transport.prepare({
      request: params.request,
      offersZoteroTools,
      preloadedPaperContext,
      recordProfiling,
      writeAllowed,
    });
    const stageTurnEvent =
      transport.createStageTracker?.() ?? ((event: AgentEvent) => [event]);
    const emitTurnEvent = async (event: AgentEvent): Promise<void> => {
      for (const staged of stageTurnEvent(event)) {
        for (const redactedEvent of eventStreamRedactor.process(staged)) {
          await appendPersistedEvent(redactedEvent);
          await notifyIfLive(redactedEvent);
        }
      }
    };
    /**
     * Shows a review card and waits for the user's answer. A stop, a
     * Clear, or `signal` aborting answers it as declined.
     */
    const trackWithdrawableApproval = (requestId: string): (() => void) =>
      trackWithdrawableApprovalForConversation(
        params.request.conversationKey,
        (resolution) => coreRuntime.resolveConfirmation(requestId, resolution),
      );
    const requestInteraction = async (
      action: AgentPendingAction,
      signal?: AbortSignal,
      options?: {
        onOpen?: (
          settle: (resolution: AgentConfirmationResolution) => void,
        ) => void;
      },
    ): Promise<AgentConfirmationResolution> => {
      if (!writeAllowed() || params.signal?.aborted || signal?.aborted)
        return { approved: false };
      const requestId = `host-review-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const pending = new Promise<AgentConfirmationResolution>((resolve) =>
        coreRuntime.registerPendingConfirmation(requestId, resolve),
      );
      const abort = () => coreRuntime.resolveConfirmation(requestId, false);
      params.signal?.addEventListener("abort", abort, { once: true });
      signal?.addEventListener("abort", abort, { once: true });
      options?.onOpen?.((resolution) =>
        coreRuntime.resolveConfirmation(requestId, resolution),
      );
      try {
        const event: AgentEvent = {
          type: "confirmation_required",
          requestId,
          action,
        };
        await appendPersistedEvent(event);
        await notifyIfLive(event);
        const resolution = await pending;
        const settled: AgentEvent = {
          type: "confirmation_resolved",
          requestId,
          ...resolution,
        };
        await appendPersistedEvent(settled);
        await notifyIfLive(settled);
        return writeAllowed() ? resolution : { approved: false };
      } finally {
        params.signal?.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
        coreRuntime.resolveConfirmation(requestId, false);
      }
    };
    const pendingMcpActivity: Promise<void>[] = [];
    let zoteroMcp: ExternalTurnRunContext<TPrepared, TServers>["zoteroMcp"];
    let clearScopedMcpScope: () => void = () => undefined;
    let unregisterMcpToolActivity: () => void = () => undefined;
    let scopedMcpToken = "";
    const hostReceipts: AgentActionReceipt[] = [];
    const steeringRegistrations: TurnSteeringRegistration[] = [];
    const openSteering = (
      handle: TurnSteeringHandle,
    ): TurnSteeringRegistration => {
      const registration = openTurnSteering(
        params.request.conversationKey,
        handle,
      );
      steeringRegistrations.push(registration);
      return registration;
    };
    const liveModeRegistrations: LivePermissionModeRegistration[] = [];
    const openLivePermissionModeForTurn = (
      handle: LivePermissionModeHandle,
    ): LivePermissionModeRegistration => {
      const registration = openLivePermissionMode(
        params.request.conversationKey,
        handle,
      );
      liveModeRegistrations.push(registration);
      return registration;
    };
    try {
      if (transport.zoteroMcp && offersZoteroTools) {
        const mcp = transport.zoteroMcp;
        const rawPdfMode = requestLocalDocuments(params.request).length > 0;
        const profileSignature = mcp.profileSignature();
        const mcpScope = mcp.buildScope(params.request, profileSignature);
        mcpScope.turnQuoteCitations = preloadedPaperContext?.quoteCitations;
        mcpScope.publishHostEvent = emitTurnEvent;
        mcpScope.requestInteraction = (action) => requestInteraction(action);
        mcpScope.signal = params.signal;
        const scopedMcp = registerScopedZoteroMcpScope(mcpScope, {
          token: mcp.scopeToken(params.request, profileSignature),
        });
        scopedMcpToken = scopedMcp.token;
        clearScopedMcpScope = scopedMcp.clear;
        unregisterMcpToolActivity = addZoteroMcpToolActivityObserver(
          (event) => {
            if (
              event.conversationKey !== params.request.conversationKey ||
              event.profileSignature !== profileSignature ||
              event.runId !== persistedRunId ||
              event.conversationGeneration !==
                params.request.conversationGeneration
            )
              return;
            if (event.phase === "completed")
              hostReceipts.push(...(event.actionReceipts || []));
            copyMcpCallEvidenceToRequest(params.request, event);
            const pending = (async () => {
              await emitTurnEvent(buildMcpToolActivityEvent(event));
              // What the read read from each paper, persisted right after
              // its row like the in-plugin runtime's tool_result.
              const ledgerUpdate = paperLedgerUpdateFromMcpActivity(event);
              if (ledgerUpdate) await emitTurnEvent(ledgerUpdate);
            })();
            pendingMcpActivity.push(pending);
            // Observe rejection immediately, but retain the original promise until
            // the turn drains all evidence before reporting completion.
            void pending.catch(() => undefined);
          },
        );
        const mcpConfig = mcp.buildServerConfig({
          profileSignature,
          scopeToken: scopedMcp.token,
          rawPdfMode,
        });
        const mcpStatus = await preflightCodexZoteroMcpServer({
          serverName: mcpConfig.serverName,
          scopeToken: scopedMcp.token,
          required: true,
          rawPdfMode,
          runtimeAuthority: mcpScope.runtimeAuthority,
        });
        assertRequiredCodexZoteroMcpToolsReady(
          mcpStatus,
          mcp.requiredToolNames(rawPdfMode),
        );
        zoteroMcp = {
          servers: mcpConfig.servers,
          allowedTools: mcpConfig.allowedTools,
        };
        await emitTurnEvent(
          makeProfilingEvent("frontend.zotero_mcp.ready", {
            serverName: mcpConfig.serverName,
            toolNames: mcpStatus.toolNames,
          }),
        );
      }

      let outcome: ExternalTurnOutcome = await transport.run({
        params,
        request: params.request,
        prepared,
        preloadedPaperContext,
        zoteroMcp,
        onStart: async (runId) => {
          usageRecorder.markDispatched();
          if (scopedMcpToken) {
            updateScopedZoteroMcpScope(scopedMcpToken, { runId });
          }
          await ensurePersistedRun(runId);
          if (writeAllowed()) await params.onStart?.(runId);
        },
        emit: emitTurnEvent,
        reportUsage: (usage) => {
          usageReports += 1;
          usageRecorder.record(usage, { segment: usageReports });
        },
        registerPendingConfirmation: (requestId, resolve) =>
          coreRuntime.registerPendingConfirmation(requestId, resolve),
        requestInteraction,
        trackWithdrawableApproval,
        writeAllowed,
        openSteering,
        openLivePermissionMode: openLivePermissionModeForTurn,
      });
      for (const registration of steeringRegistrations.splice(0))
        registration.close();
      for (const registration of liveModeRegistrations.splice(0))
        registration.close();
      await Promise.all(pendingMcpActivity);
      // Only an answered turn has a finalized document, and it is keyed by
      // the persisted run.
      const finalizedDocument =
        outcome.kind === "completed"
          ? await loadLatestDocumentForRun(persistedRunId)
          : null;
      const settlement = settleExternalTurn({
        answerText:
          outcome.kind === "completed" ? outcome.text : outcome.reason,
        answered: outcome.kind === "completed",
        document: finalizedDocument,
        hostReceipts,
      });
      const terminalRunStatus = settlement.status;
      usageFlushReason = "complete";
      if (settlement.unverified !== undefined) {
        await emitTurnEvent({
          type: "provider_event",
          providerType: "agent_completion_unverified",
          payload: { reason: settlement.unverified },
        });
        // The report replaces the outcome, a fallback included.
        outcome = {
          kind: "completed",
          runId: outcome.runId,
          text: settlement.text,
          documentId: settlement.documentId,
          usedFallback: false,
          ...(terminalRunStatus === "failed"
            ? { runStatus: "failed" as const }
            : {}),
        };
      } else if (outcome.kind === "completed" && finalizedDocument) {
        outcome = {
          ...outcome,
          text: settlement.text,
          documentId: settlement.documentId,
        };
      }

      for (const redactedEvent of eventStreamRedactor.flush()) {
        await appendPersistedEvent(redactedEvent);
        await notifyIfLive(redactedEvent);
      }
      const mergedPreloadedCitations =
        outcome.kind === "completed" &&
        preloadedPaperContext?.quoteCitations.length
          ? mergeQuoteCitations(
              outcome.quoteCitations,
              preloadedPaperContext.quoteCitations,
            )
          : outcome.kind === "completed"
            ? outcome.quoteCitations
            : undefined;
      const safeOutcome: ExternalTurnOutcome =
        outcome.kind === "completed"
          ? {
              ...outcome,
              text: turnPathRedactor.redactTerminalText(outcome.text),
              ...(mergedPreloadedCitations?.length
                ? { quoteCitations: mergedPreloadedCitations }
                : {}),
            }
          : {
              ...outcome,
              reason: turnPathRedactor.redactTerminalText(outcome.reason),
            };
      const finalRunId = persistedRunId || safeOutcome.runId;
      if (finalRunId) {
        await ensurePersistedRun(finalRunId);
        await settleRunEvents();
        await persistIfLive(() =>
          finishAgentRun(
            finalRunId,
            terminalRunStatus,
            safeOutcome.kind === "completed"
              ? safeOutcome.text
              : safeOutcome.reason,
          ),
        );
      }
      return safeOutcome;
    } catch (error) {
      const failedRunStatus = params.signal?.aborted ? "cancelled" : "failed";
      usageFlushReason = params.signal?.aborted ? "abort" : "error";
      if (persistedRunId) {
        // The rows emitted so far are written before the ending is.
        await flushRunEvents();
        await persistIfLive(() =>
          finishAgentRun(
            persistedRunId,
            failedRunStatus,
            turnPathRedactor.redactTerminalText(
              error instanceof Error ? error.message : String(error),
            ),
          ),
        );
      }
      const rawErrorMessage =
        error instanceof Error ? error.message : String(error);
      const safeErrorMessage =
        turnPathRedactor.redactTerminalText(rawErrorMessage);
      const safeError =
        error instanceof Error ? new Error(safeErrorMessage) : safeErrorMessage;
      const message = turnPathRedactor.redactTerminalText(
        transport.describeFailure(safeError, prepared),
      );
      const fallbackRunId =
        persistedRunId || `${transport.failureRunIdPrefix}-${Date.now()}`;
      if (!persistedRunCreated) {
        await ensurePersistedRun(fallbackRunId);
        if (writeAllowed()) await params.onStart?.(fallbackRunId);
      }
      const statusEvent: AgentEvent = {
        type: "status",
        text: message,
      };
      await appendPersistedEvent(statusEvent);
      await notifyIfLive(statusEvent);
      const fallbackEvent: AgentEvent = {
        type: "fallback",
        reason: message,
      };
      await appendPersistedEvent(fallbackEvent);
      await notifyIfLive(fallbackEvent);
      await settleRunEvents();
      await persistIfLive(() =>
        finishAgentRun(fallbackRunId, failedRunStatus, message),
      );
      appLogger.warn(`LLM Agent: ${transport.logLabel} unavailable`, message);
      // The throwing public runTurn rethrows the report as it always has.
      const cause = new Error(message);
      return failedRunStatus === "cancelled"
        ? { kind: "cancelled", runId: fallbackRunId, cause }
        : {
            kind: "failed",
            runId: fallbackRunId,
            message,
            interrupted: false,
            cause,
          };
    } finally {
      for (const registration of steeringRegistrations.splice(0))
        registration.close();
      for (const registration of liveModeRegistrations.splice(0))
        registration.close();
      // Every row is written before the turn counts as settled; closing
      // the writer never throws.
      await settleRunEvents();
      await usageRecorder.flush(usageFlushReason);
      unregisterMcpToolActivity();
      clearScopedMcpScope();
    }
  } finally {
    pathLease.release();
  }
}
