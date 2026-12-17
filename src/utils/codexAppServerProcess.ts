import { createAbortController } from "./apiHelpers";
import type {
  ReasoningConfig,
  ReasoningEvent,
  UsageStats,
} from "../shared/llm";
import type {
  CodexAppServerHistoryItem,
  CodexAppServerUserInput,
} from "./codexAppServerInput";
import { getIOUtils, pathExists, resolveRealPath } from "./geckoFs";
import { getCodexHomePref } from "./codexHomePref";
import { getRuntimeCpuArch, getRuntimePlatformInfo } from "./runtimePlatform";
import { getReasoningDefaultLevelForModel } from "./reasoningProfiles";
import { extractContextCacheUsage } from "../contextCache/manager";
import { appLogger } from "../core/logging";
import { trimmedString } from "../core/values";
import { KeyedProcessPool } from "./keyedProcessPool";
import {
  hasLaunchFingerprintChanged,
  readLaunchFingerprint,
  type LaunchFingerprint,
} from "./launchFingerprint";
import {
  buildLoopbackNoProxyEnvironment,
  readRuntimeEnvValue,
} from "./childProcessEnvironment";
import {
  loadGeckoSubprocess,
  runGeckoSubprocessForOutput,
} from "./geckoSubprocess";
import {
  buildWindowsStoreCodexLookupScript,
  joinWindowsStoreCodexExecutable,
  parseWindowsStoreCodexInstallLocations,
  parseWindowsStoreCodexPath,
  WINDOWS_STORE_CODEX_PACKAGE_NAME,
  WINDOWS_STORE_CODEX_RELATIVE_PATH,
} from "./codexWindowsStore";
import {
  StdioJsonRpcConnection,
  type StdioJsonRpcChild,
  type StdioJsonRpcIncoming,
} from "./stdioJsonRpcConnection";
import {
  LocalDocumentPathStreamRedactor,
  redactAllRememberedLocalDocumentPathsFromTerminalText,
  redactAllRememberedLocalDocumentPathsFromTerminalValue,
} from "../agent/privacy/localDocumentPathRedaction";

const DEFAULT_CODEX_APP_SERVER_TURN_TIMEOUT_MS = 300_000;
/**
 * How long a finished turn waits for its sub-agents' running turns, so their
 * last tool calls still find the turn's MCP scope.
 */
export const CODEX_APP_SERVER_CHILD_TURN_GRACE_MS = 15_000;
// Threads whose turn started before a spawn named them as this turn's child.
const CODEX_APP_SERVER_UNTRACKED_STARTED_THREADS_MAX = 32;
const DEFAULT_CODEX_APP_SERVER_REQUEST_TIMEOUT_MS = 60_000;
// `Get-AppxPackage` usually answers in well under a second; a stuck
// PowerShell must not hold up resolving a stale Store path forever.
const WINDOWS_STORE_CODEX_LOOKUP_TIMEOUT_MS = 10_000;
const CODEX_ENV_KEYS = [
  "CODEX_PATH",
  "HOME",
  "USERPROFILE",
  "NPM_CONFIG_PREFIX",
  "npm_config_prefix",
  "PREFIX",
  "APPDATA",
  "LOCALAPPDATA",
  "NVM_HOME",
  "NVM_SYMLINK",
  "NVM_DIR",
  "PATH",
  "Path",
  "NO_PROXY",
  "no_proxy",
];

type ActivityHandler = (message: Record<string, unknown>) => void;
type NotificationHandler = (params: unknown) => void;
type RequestHandler = (
  params: unknown,
  id: string | number,
  signal: AbortSignal,
) => unknown | Promise<unknown>;
/**
 * Says whether a request handler owns a server request. Two conversations can
 * have turns on one process at once, each registering handlers for the same
 * methods; the request's thread decides which of them answers it.
 */
type RequestAcceptor = (params: unknown) => boolean;

type RequestRegistration = {
  handler: RequestHandler;
  accepts?: RequestAcceptor;
};

type SendRequestOptions = {
  /**
   * A request that times out marks the whole process unusable by default.
   * Turn interrupts opt out: the turn's own failure handling decides whether
   * the process can go, because another conversation may still be using it.
   */
  failProcessOnTimeout?: boolean;
};

type ServerRequest = {
  registration: RequestRegistration;
  controller: AbortController;
  method: string;
  threadId?: string;
  turnId?: string;
  pending: boolean;
};

export type CodexAppServerItemEvent = {
  id?: string;
  type?: string;
  role?: string;
  status?: string;
  summary?: string;
  details?: string;
  error?: string;
  name?: string;
  toolName?: string;
  title?: string;
  serverName?: string;
  arguments?: unknown;
  query?: string;
  action?: unknown;
  command?: string;
  cwd?: string;
  path?: string;
  result?: unknown;
  savedPath?: string;
  revisedPrompt?: string;
  exitCode?: number;
  durationMs?: number;
  changes?: unknown;
  success?: boolean;
  namespace?: string;
  model?: string;
  receiverThreadIds?: unknown;
  raw?: Record<string, unknown>;
};

export type CodexAppServerAgentMessageDeltaEvent = {
  itemId?: string;
  delta: string;
};

export type CodexAppServerInjectItemsSupport =
  | "unknown"
  | "supported"
  | "unsupported";

export type CodexAppServerProcessOptions = {
  codexPath?: string;
};

export type CodexLaunchInvocation = {
  command: string;
  args: string[];
  environment?: Record<string, string>;
};

function createAbortError(): Error {
  const err = new Error("Aborted");
  (err as { name?: string }).name = "AbortError";
  return err;
}

/**
 * The first Codex release whose app-server is known to tag every turn event
 * and every server request with the thread (and turn) it belongs to. Older or
 * unidentified servers get one process-wide turn queue, as before.
 */
const CODEX_APP_SERVER_CONCURRENT_TURNS_MIN_VERSION: readonly [
  number,
  number,
  number,
] = [0, 156, 1];
const CODEX_APP_SERVER_SETUP_LOCK_KEY = "\u0000setup";

/** Reads the Codex version from the initialize response's `userAgent`. */
export function parseCodexAppServerUserAgentVersion(
  userAgent: unknown,
): [number, number, number] | null {
  if (typeof userAgent !== "string") return null;
  const match = userAgent.trim().match(/^[^\s/]+\/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isVersionAtLeast(
  version: readonly [number, number, number],
  minimum: readonly [number, number, number],
): boolean {
  for (let index = 0; index < 3; index++) {
    if (version[index] !== minimum[index]) {
      return version[index] > minimum[index];
    }
  }
  return true;
}

function extractCodexAppServerRequestThreadId(params: unknown): string {
  if (!params || typeof params !== "object") return "";
  const record = params as { threadId?: unknown; conversationId?: unknown };
  if (typeof record.threadId === "string" && record.threadId) {
    return record.threadId;
  }
  // Legacy v1 approvals (applyPatchApproval, execCommandApproval) name the
  // thread as the conversation.
  if (typeof record.conversationId === "string" && record.conversationId) {
    return record.conversationId;
  }
  return "";
}

function extractCodexAppServerNotificationThreadId(rawParams: unknown): string {
  if (!rawParams || typeof rawParams !== "object") return "";
  const params = rawParams as {
    threadId?: unknown;
    thread?: { id?: unknown };
  };
  if (typeof params.thread?.id === "string" && params.thread.id.trim()) {
    return params.thread.id.trim();
  }
  if (typeof params.threadId === "string" && params.threadId.trim()) {
    return params.threadId.trim();
  }
  return "";
}

/**
 * Thrown before a turn starts on a process that a failure already retired.
 * The turn has not run; it can be started again on a fresh process.
 */
export class CodexAppServerProcessRetiredError extends Error {
  constructor() {
    // Same message as before, for callers and logs that match on it.
    super("CodexAppServerProcess destroyed");
    this.name = "CodexAppServerProcessRetiredError";
  }
}

let launchChildForTests: (() => unknown) | undefined;

/**
 * Workflow-test seam: while set, every app-server spawn talks to the child
 * this returns (a scripted app server) instead of launching codex. The
 * protocol handshake and everything after it run as they do for codex.
 */
export function setCodexAppServerChildForTests(launch?: () => unknown): void {
  launchChildForTests = launch;
}

export class CodexAppServerProcess {
  private readonly connection: StdioJsonRpcConnection;
  private requestHandlers = new Map<string, Set<RequestRegistration>>();
  private notificationHandlers = new Map<string, Set<NotificationHandler>>();
  private serverRequests = new Map<string | number, ServerRequest>();

  hasPendingUserInput(threadId?: string, turnId?: string): boolean {
    return Array.from(this.serverRequests.values()).some(
      (request) =>
        request.pending &&
        !request.controller.signal.aborted &&
        (!threadId || request.threadId === threadId) &&
        (!turnId || request.turnId === turnId) &&
        (request.method.endsWith("/requestUserInput") ||
          request.method.endsWith("/requestApproval") ||
          request.method === "mcpServer/elicitation/request"),
    );
  }
  private turnQueues = new Map<string, Promise<void>>();
  private activeTurnCount = 0;
  private destroyWhenIdleRequested = false;
  private serverVersion: [number, number, number] | null = null;
  private launchFingerprint: LaunchFingerprint | null = null;
  private injectItemsSupport: CodexAppServerInjectItemsSupport = "unknown";
  private protocolInitialized = false;

  private constructor(proc: unknown, launchDescription = "") {
    this.connection = new StdioJsonRpcConnection(proc as StdioJsonRpcChild, {
      label: "codex app-server",
      launchDescription,
      destroyedMessage: "CodexAppServerProcess destroyed",
      redactText: redactAllRememberedLocalDocumentPathsFromTerminalText,
      diagnosticRedactor: new LocalDocumentPathStreamRedactor(0, {
        allConversations: true,
      }),
      onIncoming: (message) => this.handleIncoming(message),
      onClosing: () => {
        for (const request of this.serverRequests.values())
          request.controller.abort();
        this.serverRequests.clear();
      },
    });
  }

  static forTest(proc: unknown, launchDescription = ""): CodexAppServerProcess {
    return new CodexAppServerProcess(proc, launchDescription);
  }

  static async loadSubprocessModule(): Promise<any> {
    return loadGeckoSubprocess();
  }

  static async spawn(
    options: CodexAppServerProcessOptions = {},
  ): Promise<CodexAppServerProcess> {
    if (launchChildForTests) {
      return CodexAppServerProcess.startAndInitialize(
        launchChildForTests(),
        "codex app-server (workflow test)",
      );
    }
    const Subprocess = await CodexAppServerProcess.loadSubprocessModule();
    const info = getRuntimePlatformInfo();
    const binary = await resolveCodexBinary(options.codexPath);
    const invocation = await buildCodexLaunchInvocation(binary, info);
    const { command, args } = invocation;
    // Read before the launch, so an upgrade that lands during startup still
    // counts as a change on the next use.
    const launchFingerprint = await readLaunchFingerprint([binary, command]);
    let environment = invocation.environment;
    const codexHome = getCodexHomePref();
    if (codexHome) await assertCodexHomeFolder(codexHome);
    environment = buildCodexLaunchEnvironment(environment, codexHome);
    let proc: any;
    try {
      proc = await Subprocess.call({
        command,
        arguments: args,
        stderr: "pipe",
        ...(environment ? { environment, environmentAppend: true } : {}),
      });
    } catch (err) {
      throw new Error(
        `Failed to spawn codex app-server (command: ${command} ${args.join(" ")}): ${formatCodexSpawnError(err)}`,
      );
    }

    return CodexAppServerProcess.startAndInitialize(
      proc,
      formatLaunchDescription(command, args),
      launchFingerprint,
    );
  }

  private static async startAndInitialize(
    proc: unknown,
    launchDescription: string,
    launchFingerprint: LaunchFingerprint | null = null,
  ): Promise<CodexAppServerProcess> {
    const instance = new CodexAppServerProcess(proc, launchDescription);
    instance.launchFingerprint = launchFingerprint;
    instance.connection.start();
    try {
      await instance.initialize();
      return instance;
    } catch (error) {
      // spawn() still owns the subprocess until initialization succeeds.
      await instance.destroyAndWait().catch(() => undefined);
      throw error;
    }
  }

  /** Starts reading the child's output; `spawn()` does this itself. */
  startForTest(): void {
    this.connection.start();
  }

  private handleIncoming(message: StdioJsonRpcIncoming): void {
    if (message.kind === "request") {
      this.handleServerRequest(message.id, message.method, message.params);
      return;
    }
    const { method, params } = message;
    if (method === "serverRequest/resolved") {
      const event = params as {
        requestId: string | number;
        threadId?: string;
      };
      const request = this.serverRequests.get(event.requestId);
      if (request && event.threadId === request.threadId)
        request.controller.abort();
    }
    if (method === "turn/completed") {
      const event = params as {
        threadId?: string;
        turnId?: string;
        turn?: { id?: string };
      };
      const turnId = event.turn?.id || event.turnId;
      for (const request of this.serverRequests.values()) {
        if (
          request.turnId === turnId &&
          (!event.threadId || request.threadId === event.threadId)
        )
          request.controller.abort();
      }
    }
    const handlers = this.notificationHandlers.get(method);
    if (!handlers) return;
    for (const handler of handlers) {
      try {
        handler(params);
      } catch {
        /* ignore */
      }
    }
  }

  private handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): void {
    const handlers = this.requestHandlers.get(method);
    if (this.serverRequests.has(id)) return;
    const registration = handlers?.size
      ? selectRequestRegistration(handlers, params)
      : undefined;
    if (!registration) {
      try {
        appLogger.warn("Codex app-server: unhandled server request", {
          method,
          params:
            redactAllRememberedLocalDocumentPathsFromTerminalValue(params),
        });
      } catch {
        /* diagnostics must not affect protocol responses */
      }
      this.connection.respondError(id, {
        code: -32601,
        message: handlers?.size
          ? `No handler accepted ${method} for its thread`
          : `No handler registered for ${method}`,
      });
      return;
    }
    const handler = registration.handler;
    const identity = params as { turnId?: unknown } | undefined;
    const request: ServerRequest = {
      registration,
      controller: createAbortController(),
      method,
      threadId: extractCodexAppServerRequestThreadId(params) || undefined,
      turnId:
        typeof identity?.turnId === "string" ? identity.turnId : undefined,
      pending: true,
    };
    this.serverRequests.set(id, request);
    Promise.resolve()
      .then(() => handler(params, id, request.controller.signal))
      .then((result) => {
        if (request.controller.signal.aborted) return;
        this.connection.respond(id, result);
      })
      .catch((error) => {
        if (request.controller.signal.aborted) return;
        this.connection.respondError(id, {
          code: -32000,
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        request.pending = false;
      });
  }

  async sendRequest(
    method: string,
    params?: unknown,
    timeoutMs = DEFAULT_CODEX_APP_SERVER_REQUEST_TIMEOUT_MS,
    options: SendRequestOptions = {},
  ): Promise<unknown> {
    const result = await this.connection.sendRequest(method, params, {
      timeoutMs,
      failOnTimeout: options.failProcessOnTimeout !== false,
    });
    this.noteThreadOwnership(method, params, result);
    return result;
  }

  /**
   * The threads this process holds: codex lets only the process that opened
   * a thread archive it ("already has an active writer" from another one).
   */
  private readonly heldThreads = new Set<string>();

  private noteThreadOwnership(
    method: string,
    params: unknown,
    result: unknown,
  ): void {
    if (
      method === "thread/start" ||
      method === "thread/resume" ||
      method === "thread/fork"
    ) {
      const threadId = extractCodexAppServerThreadId(result);
      if (threadId) this.heldThreads.add(threadId);
    } else if (method === "thread/archive") {
      const threadId = (params as { threadId?: unknown } | undefined)?.threadId;
      if (typeof threadId === "string") this.heldThreads.delete(threadId);
    }
  }

  /** Whether this process opened the thread and has not archived it. */
  holdsThread(threadId: string): boolean {
    return this.heldThreads.has(threadId);
  }

  sendNotification(method: string, params?: unknown): void {
    this.connection.sendNotification(method, params);
  }

  /**
   * Runs one turn. Turns with the same key (one conversation) run one after
   * another; turns with different keys share the process and run at once.
   * A server that is not known to tag every turn event and request with its
   * thread puts all turns on one queue instead.
   *
   * A turn that reaches the front after a failure retired this process (it
   * is destroyed, or waits to be destroyed once a sibling turn ends) does not
   * start here: it throws CodexAppServerProcessRetiredError, so the caller
   * can start it on a fresh process.
   */
  async runTurnExclusive<T>(callback: () => Promise<T>, key = ""): Promise<T> {
    const queueKey = this.supportsConcurrentTurns() ? `turn:${key}` : "turn:";
    return this.runQueued(queueKey, async () => {
      if (this.connection.isClosed() || this.destroyWhenIdleRequested) {
        throw new CodexAppServerProcessRetiredError();
      }
      const release = this.holdActiveTurn();
      try {
        return await callback();
      } finally {
        release();
      }
    });
  }

  /**
   * Serializes the short, process-wide thread setup of a turn (MCP config
   * reload, thread resume or start) across all conversations.
   */
  async runThreadSetupExclusive<T>(callback: () => Promise<T>): Promise<T> {
    return this.runQueued(CODEX_APP_SERVER_SETUP_LOCK_KEY, callback);
  }

  private async runQueued<T>(
    key: string,
    callback: () => Promise<T>,
  ): Promise<T> {
    const previous = this.turnQueues.get(key) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.turnQueues.set(key, current);
    await previous;
    try {
      return await callback();
    } finally {
      release();
      if (this.turnQueues.get(key) === current) this.turnQueues.delete(key);
    }
  }

  setServerUserAgent(userAgent: unknown): void {
    this.serverVersion = parseCodexAppServerUserAgentVersion(userAgent);
  }

  supportsConcurrentTurns(): boolean {
    return Boolean(
      this.serverVersion &&
      isVersionAtLeast(
        this.serverVersion,
        CODEX_APP_SERVER_CONCURRENT_TURNS_MIN_VERSION,
      ),
    );
  }

  /**
   * Marks a turn as live on this process until the returned release is
   * called. A process that was retired while turns were live is destroyed
   * when the last of them releases.
   */
  holdActiveTurn(): () => void {
    this.activeTurnCount++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeTurnCount--;
      if (this.activeTurnCount <= 0 && this.destroyWhenIdleRequested) {
        this.destroy();
      }
    };
  }

  getActiveTurnCount(): number {
    return this.activeTurnCount;
  }

  /**
   * True when the Codex install this process was started from has changed
   * on disk since, as an upgrade does. The running process then starts the
   * new install's helper programs (`codex-code-mode-host`) from beside its
   * original path, and their protocol no longer matches its own.
   */
  hasLaunchBinaryChanged(): Promise<boolean> {
    return hasLaunchFingerprintChanged(this.launchFingerprint);
  }

  /** Destroys the process now, or as soon as its last live turn ends. */
  destroyWhenIdle(): void {
    if (this.activeTurnCount <= 0) {
      this.destroy();
      return;
    }
    this.destroyWhenIdleRequested = true;
  }

  onNotification(method: string, handler: NotificationHandler): () => void {
    let handlers = this.notificationHandlers.get(method);
    if (!handlers) {
      handlers = new Set();
      this.notificationHandlers.set(method, handlers);
    }
    handlers.add(handler);
    return () => {
      this.notificationHandlers.get(method)?.delete(handler);
    };
  }

  onActivity(handler: ActivityHandler): () => void {
    return this.connection.onActivity(handler);
  }

  /** Whether the app-server connection has closed. */
  isClosed(): boolean {
    return this.connection.isClosed();
  }

  onClose(handler: (reason?: string) => void): () => void {
    return this.connection.onClose(handler);
  }

  /**
   * Codex reports a failed tool call that never reached its tool (its
   * code-mode host would not start, for example) only as an ERROR log line
   * from its tool router, with no item for the turn. The message, for each
   * such line.
   */
  onToolRunnerError(handler: (message: string) => void): () => void {
    return this.connection.onStderrLine((line) => {
      const message = parseCodexToolRouterError(line);
      if (message) handler(message);
    });
  }

  /**
   * Registers a server-request handler. With `accepts`, the handler answers
   * only the requests it accepts; handlers without it answer whatever no
   * accepting handler claimed. Disposing a handler cancels only the requests
   * it took.
   */
  onRequest(
    method: string,
    handler: RequestHandler,
    accepts?: RequestAcceptor,
  ): () => void {
    let handlers = this.requestHandlers.get(method);
    if (!handlers) {
      handlers = new Set();
      this.requestHandlers.set(method, handlers);
    }
    const registration: RequestRegistration = { handler, accepts };
    handlers.add(registration);
    return () => {
      this.requestHandlers.get(method)?.delete(registration);
      for (const [id, request] of this.serverRequests) {
        if (request.registration !== registration) continue;
        request.controller.abort();
        this.serverRequests.delete(id);
      }
    };
  }

  getInjectItemsSupport(): CodexAppServerInjectItemsSupport {
    return this.injectItemsSupport;
  }

  setInjectItemsSupport(value: CodexAppServerInjectItemsSupport): void {
    this.injectItemsSupport = value;
  }

  isProtocolInitialized(): boolean {
    return this.protocolInitialized;
  }

  private async initialize(): Promise<void> {
    const result = await this.sendRequest("initialize", {
      clientInfo: {
        name: "llm-for-zotero",
        title: "LLM for Zotero",
        version: "1.0",
      },
      capabilities: { experimentalApi: true },
    });
    this.setServerUserAgent(
      result && typeof result === "object"
        ? (result as { userAgent?: unknown }).userAgent
        : undefined,
    );
    this.sendNotification("initialized");
    this.protocolInitialized = true;
  }

  destroy(): void {
    this.connection.destroy();
  }

  async destroyAndWait(timeoutMs = 2_000): Promise<boolean> {
    return this.connection.destroyAndWait(timeoutMs);
  }
}

function selectRequestRegistration(
  handlers: Set<RequestRegistration>,
  params: unknown,
): RequestRegistration | undefined {
  for (const registration of handlers) {
    if (!registration.accepts) continue;
    let accepted = false;
    try {
      accepted = registration.accepts(params);
    } catch {
      accepted = false;
    }
    if (accepted) return registration;
  }
  for (const registration of handlers) {
    if (!registration.accepts) return registration;
  }
  return undefined;
}

export function isCodexAppServerInjectItemsUnsupportedError(
  error: unknown,
): boolean {
  const message = error instanceof Error ? error.message : String(error || "");
  const normalized = message.toLowerCase();
  if (!normalized.includes("thread/inject_items")) return false;
  return (
    normalized.includes("unknown variant") ||
    normalized.includes("expected one of") ||
    normalized.includes("method not found") ||
    normalized.includes("unknown method") ||
    normalized.includes("no handler registered") ||
    normalized.includes("-32601")
  );
}

export function isCodexAppServerThreadStartInstructionsUnsupportedError(
  error: unknown,
): boolean {
  const message = error instanceof Error ? error.message : String(error || "");
  const normalized = message.toLowerCase();
  if (
    !normalized.includes("developerinstructions") &&
    !normalized.includes("developer instructions") &&
    !normalized.includes("baseinstructions") &&
    !normalized.includes("base instructions")
  ) {
    return false;
  }
  return (
    normalized.includes("unknown field") ||
    normalized.includes("unknown variant") ||
    normalized.includes("expected one of") ||
    normalized.includes("invalid request") ||
    normalized.includes("invalid params") ||
    normalized.includes("serde")
  );
}

export async function resolveCodexAppServerTurnInputWithFallback(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  historyItemsToInject: CodexAppServerHistoryItem[];
  turnInput: CodexAppServerUserInput[];
  legacyInputFactory: () => Promise<CodexAppServerUserInput[]>;
  logContext: string;
}): Promise<CodexAppServerUserInput[]> {
  const support = params.proc.getInjectItemsSupport();
  if (!params.historyItemsToInject.length) {
    return params.turnInput;
  }
  if (support === "unsupported") {
    return params.legacyInputFactory();
  }

  try {
    await params.proc.sendRequest("thread/inject_items", {
      threadId: params.threadId,
      items: params.historyItemsToInject,
    });
    params.proc.setInjectItemsSupport("supported");
    return params.turnInput;
  } catch (error) {
    if (!isCodexAppServerInjectItemsUnsupportedError(error)) {
      throw error;
    }
    params.proc.setInjectItemsSupport("unsupported");
    appLogger.debug(
      "Codex app-server: thread/inject_items unsupported; using legacy flattened input",
      { context: params.logContext },
    );
    return params.legacyInputFactory();
  }
}

function extractCodexAppServerId(
  result: unknown,
  nestedKey: "thread" | "turn",
): string {
  if (!result || typeof result !== "object") return "";
  const typed = result as {
    id?: unknown;
    thread?: { id?: unknown };
    turn?: { id?: unknown };
  };
  if (typeof typed.id === "string" && typed.id.trim()) {
    return typed.id.trim();
  }
  const nested = typed[nestedKey];
  if (nested && typeof nested.id === "string" && nested.id.trim()) {
    return nested.id.trim();
  }
  return "";
}

export function extractCodexAppServerThreadId(result: unknown): string {
  return extractCodexAppServerId(result, "thread");
}

export function extractCodexAppServerTurnId(result: unknown): string {
  return extractCodexAppServerId(result, "turn");
}

function normalizeCodexAppServerReasoningLevel(
  reasoning: ReasoningConfig,
  modelName?: string,
): "low" | "medium" | "high" | "xhigh" | null {
  const resolvedLevel =
    reasoning.level === "default"
      ? getReasoningDefaultLevelForModel(reasoning.provider, modelName) ||
        reasoning.level
      : reasoning.level;
  if (resolvedLevel === "minimal") return "low";
  if (resolvedLevel === "low") return "low";
  if (resolvedLevel === "medium") return "medium";
  if (resolvedLevel === "high") return "high";
  if (resolvedLevel === "xhigh") return "xhigh";
  return null;
}

export function resolveCodexAppServerReasoningParams(
  reasoning: ReasoningConfig | undefined,
  modelName?: string,
): { effort?: string; summary?: "detailed" } {
  if (!reasoning) return {};
  const effort =
    reasoning.effort?.trim() ||
    normalizeCodexAppServerReasoningLevel(reasoning, modelName);
  return {
    // OpenAI-backed app-server sessions usually expose readable reasoning only
    // through summary events, so request the richer summary mode explicitly.
    summary: "detailed",
    ...(effort ? { effort } : {}),
  };
}

function normalizeCodexAppServerText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeCodexAppServerText(entry)).join("");
  }
  if (!value || typeof value !== "object") return "";
  const row = value as {
    text?: unknown;
    content?: unknown;
    summary?: unknown;
    reasoning?: unknown;
    message?: unknown;
  };
  return (
    normalizeCodexAppServerText(row.text) ||
    normalizeCodexAppServerText(row.content) ||
    normalizeCodexAppServerText(row.summary) ||
    normalizeCodexAppServerText(row.reasoning) ||
    normalizeCodexAppServerText(row.message) ||
    ""
  );
}

function normalizeCodexAppServerFieldText(
  value: unknown,
  maxLength = 240,
): string | undefined {
  const text = normalizeCodexAppServerText(value).replace(/\s+/g, " ").trim();
  return text ? text.slice(0, maxLength) : undefined;
}

function redactCodexAppServerUserMessageTransportContext(
  value: string | undefined,
): string | undefined {
  const text = normalizeCodexAppServerText(value);
  if (!text) return undefined;
  if (!/^Zotero context for this turn:/i.test(text.trimStart())) return text;
  const marker = text.match(/\n\nUser request:\n/i);
  if (!marker || marker.index === undefined) return "User request";
  const requestText = text.slice(marker.index + marker[0].length).trim();
  return requestText || "User request";
}

function normalizeCodexAppServerRawString(
  value: unknown,
  maxLength = 4000,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : undefined;
}

function normalizeCodexAppServerNumber(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function readCodexAppServerObjectName(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return normalizeCodexAppServerFieldText(value);
  }
  const record = value as Record<string, unknown>;
  return (
    normalizeCodexAppServerFieldText(record.name) ||
    normalizeCodexAppServerFieldText(record.toolName) ||
    normalizeCodexAppServerFieldText(record.title) ||
    normalizeCodexAppServerFieldText(record.id)
  );
}

function copyCodexAppServerRawMetadata(
  source: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const keys = [
    "id",
    "type",
    "role",
    "status",
    "name",
    "tool",
    "toolName",
    "tool_name",
    "title",
    "server",
    "serverName",
    "server_name",
    "mcpServerName",
    "arguments",
    "args",
    "input",
    "error",
    "query",
    "action",
    "command",
    "cwd",
    "processId",
    "source",
    "commandActions",
    "aggregatedOutput",
    "exitCode",
    "durationMs",
    "changes",
    "result",
    "savedPath",
    "saved_path",
    "revisedPrompt",
    "revised_prompt",
    "path",
    "success",
    "namespace",
    "prompt",
    "model",
    "reasoningEffort",
    "receiverThreadIds",
    "senderThreadId",
    "agentsStates",
    "contentItems",
  ];
  const raw: Record<string, unknown> = {};
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    raw[key] = source[key];
  }
  return Object.keys(raw).length ? raw : undefined;
}

function extractCodexAppServerItem(
  rawParams: unknown,
): CodexAppServerItemEvent | null {
  if (!rawParams || typeof rawParams !== "object") return null;
  const source =
    rawParams &&
    typeof (rawParams as { item?: unknown }).item === "object" &&
    (rawParams as { item?: unknown }).item
      ? (rawParams as { item: unknown }).item
      : rawParams;
  if (!source || typeof source !== "object") return null;
  const sourceRecord = source as Record<string, unknown>;
  const item = source as {
    id?: unknown;
    type?: unknown;
    role?: unknown;
    status?: unknown;
    summary?: unknown;
    content?: unknown;
    text?: unknown;
    reasoning?: unknown;
    error?: unknown;
    name?: unknown;
    tool?: unknown;
    toolName?: unknown;
    tool_name?: unknown;
    title?: unknown;
    server?: unknown;
    serverName?: unknown;
    server_name?: unknown;
    mcpServerName?: unknown;
    arguments?: unknown;
    args?: unknown;
    input?: unknown;
    query?: unknown;
    action?: unknown;
    command?: unknown;
    cwd?: unknown;
    path?: unknown;
    result?: unknown;
    savedPath?: unknown;
    saved_path?: unknown;
    revisedPrompt?: unknown;
    revised_prompt?: unknown;
    exitCode?: unknown;
    exit_code?: unknown;
    durationMs?: unknown;
    duration_ms?: unknown;
    changes?: unknown;
    success?: unknown;
    namespace?: unknown;
    model?: unknown;
    receiverThreadIds?: unknown;
    receiver_thread_ids?: unknown;
  };
  const status = typeof item.status === "string" ? item.status.trim() : "";
  const type =
    typeof item.type === "string" && item.type.trim()
      ? item.type.trim().toLowerCase()
      : undefined;
  const role =
    typeof item.role === "string" && item.role.trim()
      ? item.role.trim().toLowerCase()
      : undefined;
  const rawSummary = normalizeCodexAppServerText(item.summary) || undefined;
  const rawDetails =
    normalizeCodexAppServerText(item.content) ||
    normalizeCodexAppServerText(item.reasoning) ||
    normalizeCodexAppServerText(item.text) ||
    undefined;
  const isUserMessageItem =
    role === "user" ||
    (type || "").replace(/[-_\s]+/g, "").toLowerCase() === "usermessage";
  const summary = isUserMessageItem
    ? redactCodexAppServerUserMessageTransportContext(rawSummary)
    : rawSummary;
  const details = isUserMessageItem
    ? redactCodexAppServerUserMessageTransportContext(rawDetails)
    : rawDetails;
  return {
    id:
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : undefined,
    type,
    role,
    status: status || undefined,
    summary,
    details,
    error:
      normalizeCodexAppServerFieldText(item.error, 500) ||
      normalizeCodexAppServerFieldText(
        item.error && typeof item.error === "object"
          ? (item.error as Record<string, unknown>).message
          : undefined,
        500,
      ),
    name: normalizeCodexAppServerFieldText(item.name),
    toolName:
      readCodexAppServerObjectName(item.toolName) ||
      readCodexAppServerObjectName(item.tool_name) ||
      readCodexAppServerObjectName(item.tool),
    title: normalizeCodexAppServerFieldText(item.title),
    serverName:
      readCodexAppServerObjectName(item.serverName) ||
      readCodexAppServerObjectName(item.server_name) ||
      readCodexAppServerObjectName(item.mcpServerName) ||
      readCodexAppServerObjectName(item.server),
    arguments: item.arguments ?? item.args ?? item.input,
    query: normalizeCodexAppServerFieldText(item.query, 1000),
    action: item.action,
    command: normalizeCodexAppServerRawString(item.command, 8000),
    cwd: normalizeCodexAppServerRawString(item.cwd, 4000),
    path: normalizeCodexAppServerRawString(item.path, 4000),
    result: item.result,
    savedPath:
      normalizeCodexAppServerRawString(item.savedPath, 4000) ||
      normalizeCodexAppServerRawString(item.saved_path, 4000),
    revisedPrompt:
      normalizeCodexAppServerRawString(item.revisedPrompt, 8000) ||
      normalizeCodexAppServerRawString(item.revised_prompt, 8000),
    exitCode: normalizeCodexAppServerNumber(item.exitCode ?? item.exit_code),
    durationMs: normalizeCodexAppServerNumber(
      item.durationMs ?? item.duration_ms,
    ),
    changes: item.changes,
    success: typeof item.success === "boolean" ? item.success : undefined,
    namespace: normalizeCodexAppServerFieldText(item.namespace, 240),
    model: normalizeCodexAppServerFieldText(item.model, 240),
    receiverThreadIds: item.receiverThreadIds ?? item.receiver_thread_ids,
    raw: copyCodexAppServerRawMetadata(sourceRecord),
  };
}

function extractCodexAppServerMessageItemId(rawParams: unknown): string {
  if (!rawParams || typeof rawParams !== "object") return "";
  const source =
    rawParams &&
    typeof (rawParams as { item?: unknown }).item === "object" &&
    (rawParams as { item?: unknown }).item
      ? (rawParams as { item: unknown }).item
      : rawParams;
  if (!source || typeof source !== "object") return "";
  const typed = source as {
    itemId?: unknown;
    messageId?: unknown;
    outputItemId?: unknown;
    id?: unknown;
    message?: { id?: unknown };
  };
  for (const value of [
    typed.itemId,
    typed.messageId,
    typed.outputItemId,
    typed.id,
    typed.message?.id,
  ]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function isCodexAppServerAgentMessageItem(item: {
  type?: string;
  role?: string;
}): boolean {
  const normalized = (item.type || "").replace(/[-_\s]+/g, "").toLowerCase();
  const role = (item.role || "").replace(/[-_\s]+/g, "").toLowerCase();
  return (
    normalized === "agentmessage" ||
    normalized === "assistantmessage" ||
    (normalized === "message" && (role === "assistant" || role === "agent"))
  );
}

function extractCodexAppServerNotificationTurnId(rawParams: unknown): string {
  if (!rawParams || typeof rawParams !== "object") return "";
  const typed = rawParams as {
    turnId?: unknown;
    turn?: { id?: unknown };
  };
  if (typeof typed.turnId === "string" && typed.turnId.trim()) {
    return typed.turnId.trim();
  }
  if (typeof typed.turn?.id === "string" && typed.turn.id.trim()) {
    return typed.turn.id.trim();
  }
  return "";
}

export type CodexNativePlanDelta = {
  threadId: string;
  turnId: string;
  itemId: string;
  delta: string;
};
export type CodexNativePlanProposal = {
  threadId: string;
  turnId: string;
  itemId: string;
  text: string;
};

/**
 * The error of a Codex tool-router ERROR log line, as Codex writes it:
 * `<time> ERROR codex_core::tools::router: error=<message>` (colored when
 * Codex thinks it writes to a terminal). Empty for any other line.
 */
export function parseCodexToolRouterError(line: string): string {
  const plain = line.replace(/\u001b\[[0-9;]*m/g, "");
  const match = plain.match(
    /\bERROR\s+codex_core::tools::router\s*:\s*(?:error=)?(.+)$/,
  );
  return match ? match[1].trim() : "";
}

export function waitForCodexAppServerTurnCompletion(params: {
  proc: CodexAppServerProcess;
  turnId?: string;
  /** Starts generation only after event listeners are installed. */
  startTurn?: () => Promise<string>;
  threadId?: string;
  /** Shares the children tracked for this turn with its request handlers. */
  childThreadIds?: Set<string>;
  onTextDelta?: (delta: string) => void | Promise<void>;
  onReasoning?: (event: ReasoningEvent) => void | Promise<void>;
  onUsage?: (usage: UsageStats) => void | Promise<void>;
  onAgentMessageDelta?: (
    event: CodexAppServerAgentMessageDeltaEvent,
  ) => void | Promise<void>;
  onItemStarted?: (event: CodexAppServerItemEvent) => void | Promise<void>;
  onItemCompleted?: (event: CodexAppServerItemEvent) => void | Promise<void>;
  onPlanDelta?: (event: CodexNativePlanDelta) => void | Promise<void>;
  onPlanCompleted?: (event: CodexNativePlanProposal) => void | Promise<void>;
  onPlanUpdated?: (event: {
    explanation?: string;
    steps: Array<{ content: string; status?: string }>;
  }) => void | Promise<void>;
  onTurnCompleted?: (event: {
    turnId: string;
    status?: string;
  }) => void | Promise<void>;
  signal?: AbortSignal;
  interruptOnAbort?: boolean;
  /**
   * Called when a stop sends `turn/interrupt`; the result is called once the
   * interrupt settled. The caller keeps the conversation's turn in flight
   * that long: codex runs on the thread until then.
   */
  holdWhileInterrupting?: () => () => void;
  cacheKey?: string;
  processOptions?: CodexAppServerProcessOptions;
  timeoutMs?: number;
  /** Upper bound on the wait for running child turns; tests shorten it. */
  childTurnGraceMs?: number;
}): Promise<string> {
  const {
    proc,
    onTextDelta,
    onReasoning,
    onUsage,
    onAgentMessageDelta,
    onItemStarted,
    onItemCompleted,
    onPlanUpdated,
    onTurnCompleted,
    signal,
    cacheKey,
  } = params;
  const timeoutMs =
    params.timeoutMs ?? DEFAULT_CODEX_APP_SERVER_TURN_TIMEOUT_MS;
  const childTurnGraceMs =
    params.childTurnGraceMs ?? CODEX_APP_SERVER_CHILD_TURN_GRACE_MS;
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let turnId = params.turnId || "";
    const childThreadIds = params.childThreadIds ?? new Set<string>();
    // Running turns per tracked child thread, from their turn/started and
    // turn/completed notifications.
    const runningChildTurns = new Map<string, Set<string>>();
    // A child's turn can start before the spawn item names its thread.
    const startedUntrackedTurns = new Map<string, Set<string>>();
    // Set while the finished turn waits for its running child turns.
    let childGrace: { finish: () => void } | null = null;
    let childGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let proposalText: string | undefined;
    let callbacks = Promise.resolve();
    let callbackError: unknown;
    let unsubscribeClose = () => {};
    const completedProposals = new Set<string>();
    const enqueue = (callback: () => void | Promise<void>) => {
      callbacks = callbacks.then(callback).catch((error) => {
        callbackError ||= error;
      });
    };
    let interruptAfterStart: ((id: string) => void) | undefined;
    const completed = new Set<string>();
    const noteCompletion = (value: unknown) => {
      const thread = extractCodexAppServerNotificationThreadId(value);
      if (thread && params.threadId && thread !== params.threadId) return;
      const id = extractCodexAppServerNotificationTurnId(value);
      if (id && (!turnId || turnId === id)) completed.add(id);
    };
    const buffered: Array<() => void> = [];
    const subscribe = (method: string, callback: (value: unknown) => void) =>
      proc.onNotification(method, (value) => {
        if (method === "turn/completed") noteCompletion(value);
        const deliver = () => {
          if (settled || !value || typeof value !== "object") return;
          const record = value as Record<string, any>;
          const eventThread = record.threadId || record.thread?.id;
          if (params.threadId && eventThread && eventThread !== params.threadId)
            return;
          const eventTurn = extractCodexAppServerNotificationTurnId(value);
          if (eventTurn && eventTurn !== turnId) return;
          callback(value);
        };
        if (!turnId) buffered.push(deliver);
        else deliver();
      });
    let accumulated = "";
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastEmittedUsageTotals: UsageStats | null = null;
    let lastMessageItemId = "";
    const messageTextByItemId = new Map<string, string>();
    const getResolvedMessageText = () => {
      if (proposalText !== undefined) return proposalText;
      if (lastMessageItemId) {
        const text = messageTextByItemId.get(lastMessageItemId);
        if (typeof text === "string") return text;
      }
      return accumulated;
    };
    const reasoningState = new Map<
      string,
      { sawSummaryDelta: boolean; sawDetailsDelta: boolean }
    >();
    const getReasoningState = (itemId: string) => {
      let state = reasoningState.get(itemId);
      if (!state) {
        state = { sawSummaryDelta: false, sawDetailsDelta: false };
        reasoningState.set(itemId, state);
      }
      return state;
    };
    const emitReasoning = (event: ReasoningEvent) => {
      const summary =
        typeof event.summary === "string" && event.summary.length > 0
          ? event.summary
          : undefined;
      const details =
        typeof event.details === "string" && event.details.length > 0
          ? event.details
          : undefined;
      const stepId =
        typeof event.stepId === "string" && event.stepId.trim()
          ? event.stepId.trim()
          : undefined;
      const stepLabel =
        typeof event.stepLabel === "string" && event.stepLabel.trim()
          ? event.stepLabel.trim()
          : undefined;
      if (!summary && !details) return;
      Promise.resolve(
        onReasoning?.({
          summary,
          details,
          ...(stepId ? { stepId } : {}),
          ...(stepLabel ? { stepLabel } : {}),
        }),
      ).catch(() => {
        // Ignore downstream consumer errors so the transport can finish cleanly.
      });
    };
    const emitUsage = (usage: UsageStats) => {
      // Billing counters below are cumulative/delta values. The context gauge
      // instead needs the absolute input size of the most recent model request.
      const contextUsage =
        usage.contextWindowIsAuthoritative === true
          ? {
              contextTokens: usage.contextTokens,
              contextWindow: usage.contextWindow,
              contextWindowIsAuthoritative: true,
            }
          : {};
      const nextUsage: UsageStats = {
        ...contextUsage,
        promptTokens: Math.max(0, usage.promptTokens || 0),
        completionTokens: Math.max(0, usage.completionTokens || 0),
        totalTokens: Math.max(0, usage.totalTokens || 0),
        ...(usage.cacheReadTokens
          ? { cacheReadTokens: usage.cacheReadTokens }
          : {}),
        ...(usage.cacheWriteTokens
          ? { cacheWriteTokens: usage.cacheWriteTokens }
          : {}),
        ...(usage.cacheMissTokens
          ? { cacheMissTokens: usage.cacheMissTokens }
          : {}),
        ...(usage.cacheHitRatio ? { cacheHitRatio: usage.cacheHitRatio } : {}),
        ...(usage.cacheProvider ? { cacheProvider: usage.cacheProvider } : {}),
      };
      if (lastEmittedUsageTotals) {
        const deltaPrompt = Math.max(
          0,
          nextUsage.promptTokens - lastEmittedUsageTotals.promptTokens,
        );
        const deltaCompletion = Math.max(
          0,
          nextUsage.completionTokens - lastEmittedUsageTotals.completionTokens,
        );
        const deltaTotal = Math.max(
          0,
          nextUsage.totalTokens - lastEmittedUsageTotals.totalTokens,
        );
        const deltaCacheRead = Math.max(
          0,
          (nextUsage.cacheReadTokens || 0) -
            (lastEmittedUsageTotals.cacheReadTokens || 0),
        );
        const deltaCacheWrite = Math.max(
          0,
          (nextUsage.cacheWriteTokens || 0) -
            (lastEmittedUsageTotals.cacheWriteTokens || 0),
        );
        const deltaCacheMiss = Math.max(
          0,
          (nextUsage.cacheMissTokens || 0) -
            (lastEmittedUsageTotals.cacheMissTokens || 0),
        );
        const contextChanged =
          nextUsage.contextWindowIsAuthoritative === true &&
          (nextUsage.contextTokens !== lastEmittedUsageTotals.contextTokens ||
            nextUsage.contextWindow !== lastEmittedUsageTotals.contextWindow);
        lastEmittedUsageTotals = nextUsage;
        if (deltaTotal <= 0 && !contextChanged) return;
        Promise.resolve(
          onUsage?.({
            ...contextUsage,
            promptTokens: deltaPrompt,
            completionTokens: deltaCompletion,
            totalTokens: deltaTotal,
            ...(deltaCacheRead ? { cacheReadTokens: deltaCacheRead } : {}),
            ...(deltaCacheWrite ? { cacheWriteTokens: deltaCacheWrite } : {}),
            ...(deltaCacheMiss ? { cacheMissTokens: deltaCacheMiss } : {}),
            ...(nextUsage.cacheHitRatio
              ? { cacheHitRatio: nextUsage.cacheHitRatio }
              : {}),
            ...(nextUsage.cacheProvider
              ? { cacheProvider: nextUsage.cacheProvider }
              : {}),
          }),
        ).catch(() => {
          // Ignore downstream consumer errors so the transport can finish cleanly.
        });
        return;
      }
      lastEmittedUsageTotals = nextUsage;
      if (nextUsage.totalTokens <= 0) return;
      Promise.resolve(onUsage?.(nextUsage)).catch(() => {
        // Ignore downstream consumer errors so the transport can finish cleanly.
      });
    };
    // This turn is normally counted as live by the runTurnExclusive call
    // around it; every other live turn belongs to another conversation.
    const otherLiveTurns = () => Math.max(0, proc.getActiveTurnCount() - 1);
    const retireProcess = () => {
      if (!cacheKey) return;
      retireCodexAppServerProcessAfterTurnFailure({
        cacheKey,
        proc,
        processOptions: params.processOptions,
        otherLiveTurns: otherLiveTurns(),
      });
    };
    const scheduleTimeout = () => {
      // The finished turn's wait for its children has its own bound.
      if (timeoutMs <= 0 || settled || childGrace) return;
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(() => {
        if (
          proc.hasPendingUserInput(params.threadId, turnId) ||
          Array.from(childThreadIds).some((threadId) =>
            proc.hasPendingUserInput(threadId),
          )
        ) {
          scheduleTimeout();
          return;
        }
        if (otherLiveTurns() > 0 && params.threadId && turnId) {
          // Stop only this turn; the process stays up for the others.
          void proc
            .sendRequest(
              "turn/interrupt",
              { threadId: params.threadId, turnId },
              5000,
              { failProcessOnTimeout: false },
            )
            .catch(() => undefined);
        }
        retireProcess();
        settle(() =>
          reject(
            new Error(
              `Timed out waiting for codex app-server turn completion after ${timeoutMs}ms`,
            ),
          ),
        );
      }, timeoutMs);
    };
    const noteTurnBoundary = (
      turns: Map<string, Set<string>>,
      method: unknown,
      threadId: string,
      boundaryTurnId: string,
    ) => {
      if (!boundaryTurnId) return;
      if (method === "turn/started") {
        let running = turns.get(threadId);
        if (!running) {
          if (
            turns === startedUntrackedTurns &&
            turns.size >= CODEX_APP_SERVER_UNTRACKED_STARTED_THREADS_MAX
          ) {
            const oldest = turns.keys().next().value;
            if (oldest !== undefined) turns.delete(oldest);
          }
          running = new Set();
          turns.set(threadId, running);
        }
        running.add(boundaryTurnId);
      } else if (method === "turn/completed") {
        const running = turns.get(threadId);
        running?.delete(boundaryTurnId);
        if (running && !running.size) turns.delete(threadId);
        if (turns === runningChildTurns && !turns.size) childGrace?.finish();
      }
    };
    const trackChildThread = (threadId: string) => {
      childThreadIds.add(threadId);
      const started = startedUntrackedTurns.get(threadId);
      if (!started) return;
      startedUntrackedTurns.delete(threadId);
      runningChildTurns.set(
        threadId,
        new Set([...(runningChildTurns.get(threadId) ?? []), ...started]),
      );
    };
    const interruptRunningChildTurns = () => {
      for (const [childThreadId, turnIds] of runningChildTurns) {
        for (const childTurnId of turnIds) {
          void proc
            .sendRequest(
              "turn/interrupt",
              { threadId: childThreadId, turnId: childTurnId },
              5000,
              { failProcessOnTimeout: false },
            )
            .catch((error) => {
              appLogger.warn(
                "Codex app-server: sub-agent turn/interrupt failed",
                new Error(
                  redactAllRememberedLocalDocumentPathsFromTerminalText(
                    error instanceof Error ? error.message : String(error),
                  ),
                ),
              );
            });
        }
      }
    };
    // The turn itself finished; wait a bounded time for running child turns
    // before releasing what the turn holds open (the caller's MCP scope).
    const finishAfterChildTurns = (finish: () => void) => {
      if (!runningChildTurns.size) {
        finish();
        return;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      childGrace = {
        finish: () => {
          childGrace = null;
          finish();
        },
      };
      childGraceTimer = setTimeout(() => {
        // A straggler's later MCP call would land in the next turn's run.
        interruptRunningChildTurns();
        childGrace?.finish();
      }, childTurnGraceMs);
    };
    const abortHandler = () => {
      if (childGrace) {
        // The turn already finished: stop its children and keep its answer.
        interruptRunningChildTurns();
        childGrace.finish();
        return;
      }
      if (params.interruptOnAbort && params.threadId) {
        interruptRunningChildTurns();
        // The interrupted turn stays live on the server until the interrupt
        // answers, so it keeps its own hold for the decision below.
        const releaseHold = proc.holdActiveTurn();
        const releaseCaller = params.holdWhileInterrupting?.();
        // Observe completion before sending. Codex can finish while the
        // interrupt is still pending, including before an error response.
        let released = false;
        let interruptFailed = false;
        const release = () => {
          if (released) return;
          released = true;
          offCompleted();
          offClose();
          releaseCaller?.();
        };
        const offCompleted = proc.onNotification("turn/completed", (value) => {
          noteCompletion(value);
          if (interruptFailed && completed.has(turnId)) release();
        });
        const offClose = proc.onClose(() => {
          releaseHold();
          release();
        });
        const interrupt = (id: string) => {
          // A failed start has no turn to interrupt. A completed turn cannot
          // be interrupted either, and won't send another completion.
          if (!id || completed.has(id) || proc.isClosed()) {
            releaseHold();
            release();
            return;
          }
          turnId = id;
          void proc
            .sendRequest(
              "turn/interrupt",
              { threadId: params.threadId, turnId },
              5000,
              { failProcessOnTimeout: false },
            )
            .catch((error) => {
              appLogger.warn(
                "Codex app-server: turn/interrupt failed; retiring process",
                new Error(
                  redactAllRememberedLocalDocumentPathsFromTerminalText(
                    error instanceof Error ? error.message : String(error),
                  ),
                ),
              );
              retireProcess();
              interruptFailed = true;
            })
            .finally(() => {
              releaseHold();
              // A retired process can still serve another chat. On failure
              // keep this caller's hold until its own turn ends or it closes.
              if (!interruptFailed || completed.has(id) || proc.isClosed())
                release();
            });
        };
        // Stop the UI immediately. If turn/start is still pending, keep the
        // holds and interrupt the exact turn once its response arrives.
        if (!turnId && params.startTurn) interruptAfterStart = interrupt;
        else interrupt(turnId);
      } else {
        retireProcess();
      }
      settle(() => reject(createAbortError()));
    };

    function settle(fn: () => void) {
      if (settled) return;
      settled = true;
      unsubActivity();
      childThreadIds.clear();
      unsubDelta();
      unsubReasoningSummary();
      unsubReasoningDetails();
      unsubUsage();
      unsubItemStarted();
      unsubItemCompleted();
      unsubToolRunnerError();
      unsubPlanUpdated();
      unsubPlanDelta();
      unsubCompleted();
      unsubscribeClose();
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (childGraceTimer !== null) {
        clearTimeout(childGraceTimer);
      }
      runningChildTurns.clear();
      startedUntrackedTurns.clear();
      signal?.removeEventListener("abort", abortHandler);
      fn();
    }

    // Threads a sub-agent of this turn runs on; their traffic keeps this turn
    // alive, other conversations' traffic on the shared process does not.
    const unsubActivity = proc.onActivity((message) => {
      const messageParams = message.params;
      const messageThreadId =
        extractCodexAppServerNotificationThreadId(messageParams) ||
        extractCodexAppServerRequestThreadId(messageParams);
      const messageTurnId =
        extractCodexAppServerNotificationTurnId(messageParams);
      if (params.threadId && messageThreadId) {
        if (messageThreadId === params.threadId) {
          if (messageTurnId && turnId && messageTurnId !== turnId) return;
          const item = (messageParams as { item?: Record<string, unknown> })
            ?.item;
          const receivers =
            item?.type === "subAgentActivity"
              ? [item.agentThreadId]
              : (item?.receiverThreadIds ?? item?.receiver_thread_ids);
          if (Array.isArray(receivers)) {
            for (const receiver of receivers) {
              if (typeof receiver === "string" && receiver) {
                trackChildThread(receiver);
              }
            }
          }
        } else if (!childThreadIds.has(messageThreadId)) {
          // Another conversation's message, or a child not yet named.
          noteTurnBoundary(
            startedUntrackedTurns,
            message.method,
            messageThreadId,
            messageTurnId,
          );
          return;
        } else {
          noteTurnBoundary(
            runningChildTurns,
            message.method,
            messageThreadId,
            messageTurnId,
          );
        }
      }
      scheduleTimeout();
    });
    scheduleTimeout();

    const unsubDelta = subscribe(
      "item/agentMessage/delta",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        const notification = rawParams as { delta?: unknown; text?: unknown };
        const delta = normalizeCodexAppServerText(
          notification.delta ?? notification.text,
        );
        if (!delta) return;
        const itemId = extractCodexAppServerMessageItemId(rawParams);
        accumulated += delta;
        if (itemId) {
          lastMessageItemId = itemId;
          messageTextByItemId.set(
            itemId,
            `${messageTextByItemId.get(itemId) || ""}${delta}`,
          );
          if (onAgentMessageDelta) {
            Promise.resolve(onAgentMessageDelta({ itemId, delta })).catch(
              () => {
                // Ignore downstream consumer errors so the transport can finish cleanly.
              },
            );
            return;
          }
        } else {
          lastMessageItemId = "";
        }
        try {
          onTextDelta?.(delta);
        } catch {
          // Ignore downstream consumer errors so the transport can finish cleanly.
        }
      },
    );

    const unsubPlanDelta = subscribe("item/plan/delta", (value) => {
      const event = value as Record<string, unknown>;
      if (typeof event.itemId !== "string" || typeof event.delta !== "string")
        return;
      enqueue(() =>
        params.onPlanDelta?.({
          threadId: String(event.threadId || params.threadId || ""),
          turnId,
          itemId: event.itemId as string,
          delta: event.delta as string,
        }),
      );
    });

    const unsubPlanUpdated = subscribe(
      "turn/plan/updated",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        if (!rawParams || typeof rawParams !== "object") return;
        const record = rawParams as Record<string, unknown>;
        const rawSteps = Array.isArray(record.plan)
          ? record.plan
          : Array.isArray(record.steps)
            ? record.steps
            : [];
        const steps = rawSteps
          .map((value) => {
            if (!value || typeof value !== "object") return null;
            const step = value as Record<string, unknown>;
            const content = normalizeCodexAppServerFieldText(
              step.step ?? step.content ?? step.text,
              4000,
            );
            if (!content) return null;
            return {
              content,
              ...(normalizeCodexAppServerFieldText(step.status, 80)
                ? {
                    status: normalizeCodexAppServerFieldText(step.status, 80),
                  }
                : {}),
            };
          })
          .filter((value): value is { content: string; status?: string } =>
            Boolean(value),
          );
        if (!steps.length) return;
        Promise.resolve(
          onPlanUpdated?.({
            explanation: normalizeCodexAppServerFieldText(
              record.explanation,
              8000,
            ),
            steps,
          }),
        ).catch(() => {});
      },
    );

    const unsubReasoningSummary = subscribe(
      "item/reasoning/summaryTextDelta",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        const notification = rawParams as {
          itemId?: unknown;
          delta?: unknown;
          text?: unknown;
        };
        const summary = normalizeCodexAppServerText(
          notification.delta ?? notification.text,
        );
        if (!summary) return;
        const itemId =
          typeof notification.itemId === "string" && notification.itemId.trim()
            ? notification.itemId.trim()
            : undefined;
        if (itemId) {
          getReasoningState(itemId).sawSummaryDelta = true;
        }
        emitReasoning({ summary, stepId: itemId });
      },
    );

    const unsubReasoningDetails = subscribe(
      "item/reasoning/textDelta",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        const notification = rawParams as {
          itemId?: unknown;
          delta?: unknown;
          text?: unknown;
        };
        const details = normalizeCodexAppServerText(
          notification.delta ?? notification.text,
        );
        if (!details) return;
        const itemId =
          typeof notification.itemId === "string" && notification.itemId.trim()
            ? notification.itemId.trim()
            : undefined;
        if (itemId) {
          getReasoningState(itemId).sawDetailsDelta = true;
        }
        emitReasoning({ details, stepId: itemId });
      },
    );

    const unsubUsage = subscribe(
      "thread/tokenUsage/updated",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        const notification = rawParams as {
          turnId?: unknown;
          tokenUsage?: {
            modelContextWindow?: unknown;
            last?: {
              totalTokens?: unknown;
              inputTokens?: unknown;
              outputTokens?: unknown;
              cachedTokens?: unknown;
              cacheReadTokens?: unknown;
              cacheWriteTokens?: unknown;
              cacheMissTokens?: unknown;
            };
            total?: {
              totalTokens?: unknown;
              inputTokens?: unknown;
              outputTokens?: unknown;
              cachedTokens?: unknown;
              cacheReadTokens?: unknown;
              cacheWriteTokens?: unknown;
              cacheMissTokens?: unknown;
            };
          };
        };
        const usage =
          notification.tokenUsage?.total || notification.tokenUsage?.last;
        if (!usage) return;
        const totalTokens =
          typeof usage.totalTokens === "number" ? usage.totalTokens : 0;
        const promptTokens =
          typeof usage.inputTokens === "number" ? usage.inputTokens : 0;
        const completionTokens =
          typeof usage.outputTokens === "number" ? usage.outputTokens : 0;
        if (totalTokens <= 0) return;
        const contextWindow = notification.tokenUsage?.modelContextWindow;
        const contextTokens = notification.tokenUsage?.last?.inputTokens;
        const hasRuntimeContext =
          typeof contextWindow === "number" &&
          Number.isFinite(contextWindow) &&
          contextWindow > 0 &&
          typeof contextTokens === "number" &&
          Number.isFinite(contextTokens) &&
          contextTokens > 0;
        emitUsage({
          promptTokens,
          completionTokens,
          totalTokens,
          ...(hasRuntimeContext
            ? {
                contextTokens,
                contextWindow,
                contextWindowIsAuthoritative: true,
              }
            : {}),
          ...extractContextCacheUsage({
            inputTokens: promptTokens,
            prompt_tokens_details:
              typeof usage.cachedTokens === "number"
                ? { cached_tokens: usage.cachedTokens }
                : undefined,
            cacheReadTokens:
              typeof usage.cacheReadTokens === "number"
                ? usage.cacheReadTokens
                : undefined,
            cacheWriteTokens:
              typeof usage.cacheWriteTokens === "number"
                ? usage.cacheWriteTokens
                : undefined,
            cacheMissTokens:
              typeof usage.cacheMissTokens === "number"
                ? usage.cacheMissTokens
                : undefined,
          }),
        });
      },
    );

    const unsubItemStarted = subscribe("item/started", (rawParams: unknown) => {
      const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
      if (eventTurnId && eventTurnId !== turnId) return;
      const item = extractCodexAppServerItem(rawParams);
      if (!item) return;
      Promise.resolve(onItemStarted?.(item)).catch(() => {
        // Ignore downstream consumer errors so the transport can finish cleanly.
      });
    });

    const unsubItemCompleted = subscribe(
      "item/completed",
      (rawParams: unknown) => {
        const eventTurnId = extractCodexAppServerNotificationTurnId(rawParams);
        if (eventTurnId && eventTurnId !== turnId) return;
        const item = extractCodexAppServerItem(rawParams);
        if (!item) return;
        enqueue(() => onItemCompleted?.(item));
        if (
          item.type === "plan" &&
          item.id &&
          !completedProposals.has(item.id)
        ) {
          completedProposals.add(item.id);
          proposalText = item.details || "";
          const proposal = {
            threadId: String(
              (rawParams as Record<string, unknown>).threadId ||
                params.threadId ||
                "",
            ),
            turnId,
            itemId: item.id,
            text: proposalText,
          };
          enqueue(() => params.onPlanCompleted?.(proposal));
          return;
        }
        if (isCodexAppServerAgentMessageItem(item)) {
          const text = item.details || item.summary || "";
          if (text && item.id) {
            lastMessageItemId = item.id;
            messageTextByItemId.set(item.id, text);
          }
          return;
        }
        if (item.type !== "reasoning") return;
        const state = item.id ? getReasoningState(item.id) : undefined;
        if (item.summary && !state?.sawSummaryDelta) {
          emitReasoning({ summary: item.summary, stepId: item.id });
        }
        if (item.details && !state?.sawDetailsDelta) {
          emitReasoning({ details: item.details, stepId: item.id });
        }
      },
    );

    // The process is shared, but a tool runner that fails, fails for every
    // turn on it, so each live turn shows the failure as a failed tool call.
    let toolRunnerErrorCount = 0;
    const unsubToolRunnerError = proc.onToolRunnerError((message) => {
      if (settled) return;
      toolRunnerErrorCount += 1;
      const item: CodexAppServerItemEvent = {
        id: `codex-tool-runner-error-${toolRunnerErrorCount}`,
        type: "toolCall",
        toolName: "exec",
        title: "Codex tool runner",
        status: "failed",
        error: `Codex could not run this tool: ${message}`,
      };
      enqueue(() => onItemCompleted?.(item));
    });

    const unsubCompleted = subscribe("turn/completed", (rawParams: unknown) => {
      const notification = rawParams as {
        turn?: {
          id?: string;
          status?: string;
          error?: { message?: unknown; additionalDetails?: unknown } | null;
        };
        turnId?: string;
        status?: string;
      };
      const completedTurnId =
        typeof notification.turn?.id === "string"
          ? notification.turn.id
          : typeof notification.turnId === "string"
            ? notification.turnId
            : "";
      if (completedTurnId !== turnId) return;
      const status =
        typeof notification.turn?.status === "string"
          ? notification.turn.status
          : typeof notification.status === "string"
            ? notification.status
            : undefined;
      enqueue(() => onTurnCompleted?.({ turnId: completedTurnId, status }));
      void callbacks.then(() => {
        // A second turn/completed during the grace must not start another.
        if (settled || childGrace) return;
        // Fixed now, so a wait for child turns cannot change the answer.
        const text = getResolvedMessageText();
        const settleNow = () => {
          if (callbackError) {
            settle(() => reject(callbackError));
          } else if (status === "completed") {
            settle(() => resolve(text));
          } else if (status === "interrupted") {
            settle(() => reject(createAbortError()));
          } else {
            // Codex's own reason (turn.error) tells the user what to change;
            // the status alone does not.
            const reason = [
              trimmedString(notification.turn?.error?.message),
              trimmedString(notification.turn?.error?.additionalDetails),
            ]
              .filter(Boolean)
              .join(" — ");
            settle(() =>
              reject(
                new Error(
                  reason || `Turn ended with status: ${status ?? "unknown"}`,
                ),
              ),
            );
          }
        };
        if (status === "completed" && !callbackError) {
          finishAfterChildTurns(settleNow);
        } else {
          // Failed, interrupted or errored: stop the children, do not wait.
          interruptRunningChildTurns();
          settleNow();
        }
      });
    });

    signal?.addEventListener("abort", abortHandler, { once: true });
    unsubscribeClose = proc.onClose((reason) => {
      void callbacks.then(() => {
        // The turn itself finished before the connection closed.
        if (childGrace) {
          childGrace.finish();
          return;
        }
        settle(() =>
          reject(
            new Error(
              reason
                ? `Codex app-server connection closed: ${reason}`
                : "Codex app-server connection closed",
            ),
          ),
        );
      });
    });
    if (!settled && params.startTurn) {
      void params
        .startTurn()
        .then((id) => {
          if (interruptAfterStart) return interruptAfterStart(id);
          if (settled) return;
          if (!id) throw new Error("Codex app-server did not return a turn ID");
          turnId = id;
          for (const deliver of buffered.splice(0)) deliver();
        })
        .catch((error) => {
          if (interruptAfterStart) return interruptAfterStart("");
          settle(() => reject(error));
        });
    }
  });
}

export function waitForCodexAppServerThreadCompacted(params: {
  proc: CodexAppServerProcess;
  threadId: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs =
    params.timeoutMs ?? DEFAULT_CODEX_APP_SERVER_TURN_TIMEOUT_MS;
  const threadId = params.threadId.trim();
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      unsubCompacted();
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      params.signal?.removeEventListener("abort", abortHandler);
      fn();
    };

    const abortHandler = () => {
      settle(() => reject(createAbortError()));
    };

    const unsubCompacted = params.proc.onNotification(
      "thread/compacted",
      (rawParams: unknown) => {
        const compactedThreadId =
          extractCodexAppServerNotificationThreadId(rawParams);
        if (compactedThreadId !== threadId) return;
        settle(() => resolve());
      },
    );

    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        settle(() =>
          reject(
            new Error(
              `Timed out waiting for codex app-server thread compaction after ${timeoutMs}ms`,
            ),
          ),
        );
      }, timeoutMs);
    }

    if (params.signal?.aborted) {
      abortHandler();
      return;
    }
    params.signal?.addEventListener("abort", abortHandler, { once: true });
  });
}

function getNonEmptyEnvValue(
  env: Record<string, string | undefined>,
  key: string,
): string | undefined {
  const value = env[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getCodexRuntimeEnv(): Record<string, string | undefined> {
  const processEnv = (globalThis as any).process?.env ?? {};
  const env: Record<string, string | undefined> = { ...processEnv };
  for (const key of CODEX_ENV_KEYS) {
    env[key] = readRuntimeEnvValue(key);
  }
  return env;
}

async function assertCodexHomeFolder(path: string): Promise<void> {
  let isFolder = await pathExists(path);
  if (isFolder) {
    try {
      const type = (await getIOUtils()?.stat?.(path))?.type;
      if (type) isFolder = type === "directory";
    } catch {
      /* exists() already passed; let Codex report anything else */
    }
  }
  if (!isFolder) {
    throw new Error(
      `The Codex home folder set in Settings > Agent > Codex > Advanced does not exist or is not a folder: ${path}`,
    );
  }
}

function buildCodexLaunchEnvironment(
  invocationEnvironment?: Record<string, string>,
  codexHome?: string,
): Record<string, string> {
  return {
    ...invocationEnvironment,
    ...buildLoopbackNoProxyEnvironment(getCodexRuntimeEnv()),
    // Only the child gets it; an empty setting keeps any inherited CODEX_HOME.
    ...(codexHome ? { CODEX_HOME: codexHome } : {}),
  };
}

function joinRuntimePath(
  separator: "/" | "\\",
  base: string,
  ...parts: string[]
): string {
  let current = base.replace(/[\\/]+$/, "");
  for (const part of parts) {
    const normalized = part.replace(/^[\\/]+|[\\/]+$/g, "");
    if (!normalized) continue;
    current = current ? `${current}${separator}${normalized}` : normalized;
  }
  return current;
}

function resolveListedChildPath(
  separator: "/" | "\\",
  parent: string,
  child: string,
): string {
  const trimmed = child.trim();
  if (!trimmed) return trimmed;
  if (
    trimmed.startsWith(parent) ||
    trimmed.includes(separator) ||
    (separator === "\\" && /^[a-z]:\\/i.test(trimmed))
  ) {
    return trimmed;
  }
  return joinRuntimePath(separator, parent, trimmed);
}

function uniquePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of paths) {
    const normalized = path.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

async function readSubprocessStdout(proc: any): Promise<string> {
  return readSubprocessString(proc.stdout);
}

async function readSubprocessString(stream: any): Promise<string> {
  let out = "";
  try {
    while (true) {
      const chunk = await stream?.readString?.();
      if (!chunk) break;
      out += chunk;
    }
  } catch {
    /* ignore */
  }
  return out;
}

async function waitForSubprocessExitCode(
  proc: any,
): Promise<number | undefined> {
  try {
    const result = await proc.wait?.();
    const exitCode = result?.exitCode;
    return typeof exitCode === "number" ? exitCode : undefined;
  } catch {
    return undefined;
  }
}

async function listChildren(path: string): Promise<string[]> {
  const IOUtils = (globalThis as any).IOUtils;
  if (!IOUtils?.getChildren) return [];
  try {
    const children = await IOUtils.getChildren(path);
    return Array.isArray(children)
      ? children.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function buildPrefixCodexCandidates(params: {
  prefix: string;
  platform: "windows" | "macos" | "linux";
  separator: "/" | "\\";
}): string[] {
  const prefix = params.prefix.trim();
  if (!prefix) return [];
  if (params.platform === "windows") {
    return [
      joinRuntimePath(params.separator, prefix, "codex.cmd"),
      joinRuntimePath(params.separator, prefix, "codex.exe"),
      joinRuntimePath(params.separator, prefix, "bin", "codex.cmd"),
      joinRuntimePath(params.separator, prefix, "bin", "codex.exe"),
    ];
  }
  return [
    joinRuntimePath(params.separator, prefix, "bin", "codex"),
    joinRuntimePath(params.separator, prefix, "codex"),
  ];
}

function buildWindowsShellCommand(binary: string): string {
  return /\s/.test(binary)
    ? `""${binary}" app-server"`
    : `${binary} app-server`;
}

function splitWindowsCommandLine(value: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] || "";
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function isWslAbsolutePath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//");
}

function isUnsupportedWindowsWslCodexReference(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("wsl:codex:")) return true;
  if (isWslAbsolutePath(trimmed)) return true;
  const command = splitWindowsCommandLine(trimmed)[0] || "";
  return /(^|[\\/])wsl(?:\.exe)?$/i.test(command);
}

function createWindowsWslCodexUnsupportedError(): Error {
  return new Error(
    "WSL Codex is not supported on Windows for Zotero Codex App Server. Zotero MCP uses Windows-local loopback, so install native Windows Codex, run `codex login` from PowerShell or Command Prompt, and leave the Codex path blank or set it to a native path such as C:\\Users\\<user>\\AppData\\Roaming\\npm\\codex.cmd.",
  );
}

function formatLaunchDescription(command: string, args: string[]): string {
  return [command, ...args].join(" ");
}

function getPathDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (index < 0) return "";
  return path.slice(0, index) || "/";
}

function getWindowsDirectory(path: string): string {
  return getPathDirectory(path);
}

/** The command, arguments and added environment that start `binary`'s app server. */
export async function buildCodexLaunchInvocation(
  binary: string,
  info: ReturnType<typeof getRuntimePlatformInfo> = getRuntimePlatformInfo(),
): Promise<CodexLaunchInvocation> {
  return info.platform === "windows"
    ? buildWindowsCodexInvocation(binary, info)
    : buildPosixCodexInvocation(binary, info);
}

async function buildWindowsCodexInvocation(
  binary: string,
  info: ReturnType<typeof getRuntimePlatformInfo>,
): Promise<CodexLaunchInvocation> {
  if (isUnsupportedWindowsWslCodexReference(binary)) {
    throw createWindowsWslCodexUnsupportedError();
  }

  const directory = getWindowsDirectory(binary);
  if (directory && /\.cmd$/i.test(binary)) {
    const nativeInvocation =
      await resolveWindowsNpmNativeCodexInvocation(directory);
    if (nativeInvocation) return nativeInvocation;

    const nodePath = joinRuntimePath("\\", directory, "node.exe");
    const codexJsPath = getWindowsNpmCodexJsPath(directory);
    if ((await pathExists(nodePath)) && (await pathExists(codexJsPath))) {
      return {
        command: nodePath,
        args: [codexJsPath, "app-server"],
      };
    }
  }

  if (/\.(exe|com)$/i.test(binary)) {
    return {
      command: binary,
      args: ["app-server"],
    };
  }

  // npm shims are usually batch scripts, and bare `codex` needs PATHEXT lookup.
  return {
    command: info.shellPath,
    args: ["/d", "/s", info.shellFlag, buildWindowsShellCommand(binary)],
  };
}

async function buildPosixCodexInvocation(
  binary: string,
  info: ReturnType<typeof getRuntimePlatformInfo>,
): Promise<CodexLaunchInvocation> {
  const env = getCodexRuntimeEnv();
  const homeDir = getNonEmptyEnvValue(env, "HOME") || "";
  const prefixCandidates = uniquePaths(
    [
      getNonEmptyEnvValue(env, "NPM_CONFIG_PREFIX"),
      getNonEmptyEnvValue(env, "npm_config_prefix"),
      getNonEmptyEnvValue(env, "PREFIX"),
    ]
      .filter((entry): entry is string => Boolean(entry))
      .flatMap((prefix) =>
        buildPrefixCodexCandidates({
          prefix,
          platform: info.platform,
          separator: "/",
        }),
      ),
  );
  const nvmCandidates = homeDir
    ? await listNvmCodexCandidates({
        homeDir,
        nvmDir: getNonEmptyEnvValue(env, "NVM_DIR"),
        separator: "/",
      })
    : [];
  const pathEntries = uniquePaths([
    getPathDirectory(binary),
    ...prefixCandidates.map(getPathDirectory),
    homeDir ? joinRuntimePath("/", homeDir, ".cargo", "bin") : "",
    homeDir ? joinRuntimePath("/", homeDir, ".npm-global", "bin") : "",
    homeDir ? joinRuntimePath("/", homeDir, ".local", "bin") : "",
    homeDir ? joinRuntimePath("/", homeDir, ".volta", "bin") : "",
    homeDir ? joinRuntimePath("/", homeDir, ".asdf", "shims") : "",
    ...nvmCandidates.map(getPathDirectory),
    ...(info.platform === "macos" ? ["/opt/homebrew/bin"] : []),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ]);
  const inheritedPath = getNonEmptyEnvValue(env, "PATH") || "";
  const path = uniquePaths([...pathEntries, ...inheritedPath.split(":")]).join(
    ":",
  );
  const npmNative = await resolvePosixNpmNativeCodex(binary, info);
  return {
    command: npmNative?.command ?? binary,
    args: ["app-server"],
    ...(path || npmNative
      ? {
          environment: {
            ...(path ? { PATH: path } : {}),
            ...npmNative?.environment,
          },
        }
      : {}),
  };
}

/**
 * npm installs `codex` as a Node script, @openai/codex/bin/codex.js, that
 * replaces its own process with the platform package's native binary
 * (`process.execve`, Node 23.11 and later). A Node process that Zotero
 * starts is killed at that execve, before it prints anything, so on macOS
 * and Linux the app server starts the native binary itself, found the way
 * the script finds it and given the environment the script gives it. A
 * missing platform package keeps the script, which names the problem.
 */
async function resolvePosixNpmNativeCodex(
  binary: string,
  info: ReturnType<typeof getRuntimePlatformInfo>,
): Promise<{ command: string; environment: Record<string, string> } | null> {
  const script = resolveRealPath(binary);
  if (!script || !script.endsWith("/@openai/codex/bin/codex.js")) return null;
  const packageRoot = getPathDirectory(getPathDirectory(script));
  const arch = getRuntimeCpuArch();
  if (!arch) return null;
  const triple =
    info.platform === "macos"
      ? `${arch}-apple-darwin`
      : `${arch}-unknown-linux-musl`;
  const platformPackage = `codex-${info.platform === "macos" ? "darwin" : "linux"}-${arch === "aarch64" ? "arm64" : "x64"}`;
  // Node resolves the platform package from the package's own node_modules,
  // then from the node_modules that holds the package; the script falls back
  // to a vendor folder of its own.
  const vendorRoots = [
    joinRuntimePath(
      "/",
      packageRoot,
      "node_modules",
      "@openai",
      platformPackage,
      "vendor",
    ),
    joinRuntimePath(
      "/",
      getPathDirectory(packageRoot),
      platformPackage,
      "vendor",
    ),
    joinRuntimePath("/", packageRoot, "vendor"),
  ];
  for (const vendorRoot of vendorRoots) {
    const native = joinRuntimePath("/", vendorRoot, triple, "bin", "codex");
    if (!(await pathExists(native))) continue;
    return {
      command: resolveRealPath(native) || native,
      environment: {
        CODEX_MANAGED_PACKAGE_ROOT: packageRoot,
        CODEX_MANAGED_BY_NPM: "1",
      },
    };
  }
  return null;
}

function getWindowsNpmCodexJsPath(directory: string): string {
  return joinRuntimePath(
    "\\",
    directory,
    "node_modules",
    "@openai",
    "codex",
    "bin",
    "codex.js",
  );
}

async function resolveWindowsNpmNativeCodexInvocation(
  directory: string,
): Promise<{
  command: string;
  args: string[];
  environment?: Record<string, string>;
} | null> {
  const codexPackageRoot = joinRuntimePath(
    "\\",
    directory,
    "node_modules",
    "@openai",
    "codex",
  );
  const targetTriple = "x86_64-pc-windows-msvc";
  const nativeRoots = [
    joinRuntimePath(
      "\\",
      codexPackageRoot,
      "node_modules",
      "@openai",
      "codex-win32-x64",
      "vendor",
      targetTriple,
    ),
    joinRuntimePath("\\", codexPackageRoot, "vendor", targetTriple),
  ];

  for (const nativeRoot of nativeRoots) {
    const nativeBinary = joinRuntimePath(
      "\\",
      nativeRoot,
      "codex",
      "codex.exe",
    );
    if (!(await pathExists(nativeBinary))) continue;

    const pathDir = joinRuntimePath("\\", nativeRoot, "path");
    const runtimePath =
      readRuntimeEnvValue("PATH") || readRuntimeEnvValue("Path") || "";
    const environment: Record<string, string> = {
      CODEX_MANAGED_BY_NPM: "1",
    };
    if (await pathExists(pathDir)) {
      environment.PATH = runtimePath ? `${pathDir};${runtimePath}` : pathDir;
    }
    return {
      command: nativeBinary,
      args: ["app-server"],
      environment,
    };
  }

  return null;
}

function buildWindowsCodexCandidates(
  env: Record<string, string | undefined>,
): string[] {
  const userProfile = getNonEmptyEnvValue(env, "USERPROFILE");
  // Fall back to %USERPROFILE%\AppData\... when APPDATA / LOCALAPPDATA are
  // missing (some sandboxed runtimes drop them) — but only when USERPROFILE
  // is real, so we never fabricate a fake user name.
  const appData =
    getNonEmptyEnvValue(env, "APPDATA") ??
    (userProfile
      ? joinRuntimePath("\\", userProfile, "AppData", "Roaming")
      : undefined);
  const localAppData =
    getNonEmptyEnvValue(env, "LOCALAPPDATA") ??
    (userProfile
      ? joinRuntimePath("\\", userProfile, "AppData", "Local")
      : undefined);
  const nvmHome = getNonEmptyEnvValue(env, "NVM_HOME");
  const nvmSymlink = getNonEmptyEnvValue(env, "NVM_SYMLINK");
  const candidates: string[] = [];

  if (userProfile) {
    candidates.push(
      joinRuntimePath("\\", userProfile, ".cargo", "bin", "codex.exe"),
    );
  }
  if (appData) {
    candidates.push(
      joinRuntimePath("\\", appData, "npm", "codex.cmd"),
      joinRuntimePath("\\", appData, "npm", "codex.exe"),
    );
  }
  if (localAppData) {
    candidates.push(
      joinRuntimePath("\\", localAppData, "Volta", "bin", "codex.cmd"),
      joinRuntimePath("\\", localAppData, "Volta", "bin", "codex.exe"),
      joinRuntimePath(
        "\\",
        localAppData,
        "Microsoft",
        "WinGet",
        "Links",
        "codex.exe",
      ),
    );
  }
  for (const nvmRoot of [nvmSymlink, nvmHome]) {
    if (!nvmRoot) continue;
    candidates.push(
      joinRuntimePath("\\", nvmRoot, "codex.cmd"),
      joinRuntimePath("\\", nvmRoot, "codex.exe"),
      joinRuntimePath("\\", nvmRoot, "codex"),
    );
  }
  candidates.push("C:\\Program Files\\codex\\codex.exe");
  candidates.push("C:\\Program Files\\WinGet\\Links\\codex.exe");
  return uniquePaths(candidates);
}

export async function listNvmCodexCandidates(params: {
  homeDir: string;
  nvmDir?: string;
  separator: "/";
}): Promise<string[]> {
  const root =
    params.nvmDir?.trim() || joinRuntimePath("/", params.homeDir, ".nvm");
  const versionsDir = joinRuntimePath(
    params.separator,
    root,
    "versions",
    "node",
  );
  const versionDirs = await listChildren(versionsDir);
  return versionDirs
    .map((entry) =>
      resolveListedChildPath(params.separator, versionsDir, entry),
    )
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map((versionDir) =>
      joinRuntimePath(params.separator, versionDir, "bin", "codex"),
    );
}

export function resolveCodexAppServerBinaryPath(
  value?: string | null,
): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return undefined;
  const quoted = trimmed.match(/^(['"])(.*)\1$/);
  if (quoted?.[2]?.trim()) return quoted[2].trim();
  return trimmed;
}

export function selectCodexLookupResult(
  output: string,
  platform: "windows" | "macos" | "linux",
): string {
  const candidates = output
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const first = candidates[0] || "";
  if (platform !== "windows" || !first) return first;
  // Preserve PATH precedence: only swap to a same-directory `.cmd` sibling
  // (e.g. when `where codex` lists `…\codex` and `…\codex.cmd` for the same
  // npm shim, the `.cmd` is the one we know how to dispatch through the
  // npm-native fast path). Never jump to a `.cmd` from a different install
  // that sits later on PATH.
  if (/\.cmd$/i.test(first)) return first;
  const firstDir = getWindowsDirectory(first).toLowerCase();
  const sameDirCmd = candidates.find(
    (candidate) =>
      /\.cmd$/i.test(candidate) &&
      getWindowsDirectory(candidate).toLowerCase() === firstDir,
  );
  return sameDirCmd || first;
}

function createCodexBinaryNotFoundError(
  platform: "windows" | "macos" | "linux",
) {
  const windowsHint =
    platform === "windows"
      ? " On Windows, only native Windows Codex is supported because Zotero MCP uses Windows-local loopback; install Codex from PowerShell or Command Prompt and run `codex login` there. WSL Codex is not supported."
      : "";
  return new Error(
    "codex binary not found. Install Codex CLI (https://github.com/openai/codex) and ensure it is on your PATH, " +
      "set the Codex CLI Path in the plugin's Agent settings to the absolute path of the codex executable, " +
      "or set the CODEX_PATH environment variable." +
      windowsHint,
  );
}

function isWindowsPathLike(path: string): boolean {
  return (
    /^[a-z]:[\\/]/i.test(path) || path.includes("\\") || path.includes("/")
  );
}

/**
 * Gecko's Subprocess rejects with plain objects (e.g. `{ errorCode }`) for
 * some Windows launch failures, not `Error`s, so `error.message` alone loses
 * the reason. Render those fields instead of a bare JSON blob.
 */
export function formatCodexSpawnError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as {
      errorCode?: unknown;
      message?: unknown;
      errorMessage?: unknown;
    };
    const parts: string[] = [];
    const message =
      typeof record.message === "string" && record.message.trim()
        ? record.message.trim()
        : typeof record.errorMessage === "string" && record.errorMessage.trim()
          ? record.errorMessage.trim()
          : "";
    if (message) parts.push(message);
    if (
      typeof record.errorCode === "number" &&
      Number.isFinite(record.errorCode)
    ) {
      const hex = (record.errorCode >>> 0)
        .toString(16)
        .toUpperCase()
        .padStart(8, "0");
      parts.push(`errorCode ${record.errorCode} (0x${hex})`);
    } else if (
      record.errorCode !== undefined &&
      record.errorCode !== null &&
      String(record.errorCode).trim()
    ) {
      parts.push(`errorCode ${String(record.errorCode)}`);
    }
    if (parts.length) return parts.join(": ");
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/** `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, from the shell path. */
function getWindowsPowerShellPath(
  info: ReturnType<typeof getRuntimePlatformInfo>,
): string {
  const systemRoot = getWindowsDirectory(getWindowsDirectory(info.shellPath));
  if (!systemRoot) return "powershell.exe";
  return joinRuntimePath(
    "\\",
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

async function queryWindowsStoreCodexInstallLocations(params: {
  packageName: string;
  info: ReturnType<typeof getRuntimePlatformInfo>;
  Subprocess: any;
}): Promise<string[]> {
  if (!params.Subprocess?.call) return [];
  let script = "";
  try {
    script = buildWindowsStoreCodexLookupScript(params.packageName);
  } catch {
    return [];
  }
  const output = await runGeckoSubprocessForOutput(
    params.Subprocess,
    {
      command: getWindowsPowerShellPath(params.info),
      arguments: ["-NoProfile", "-NonInteractive", "-Command", script],
    },
    WINDOWS_STORE_CODEX_LOOKUP_TIMEOUT_MS,
  );
  return output ? parseWindowsStoreCodexInstallLocations(output) : [];
}

/**
 * The codex.exe inside the Codex package installed now (newest version
 * first). Undefined when no such package is installed or the lookup fails.
 */
async function resolveInstalledWindowsStoreCodexBinary(params: {
  packageName?: string;
  relativePath?: string;
  info: ReturnType<typeof getRuntimePlatformInfo>;
  Subprocess: any;
}): Promise<string | undefined> {
  const locations = await queryWindowsStoreCodexInstallLocations({
    packageName: params.packageName || WINDOWS_STORE_CODEX_PACKAGE_NAME,
    info: params.info,
    Subprocess: params.Subprocess,
  });
  const relativePath = params.relativePath || WINDOWS_STORE_CODEX_RELATIVE_PATH;
  for (const installLocation of locations) {
    const candidate = joinWindowsStoreCodexExecutable(
      installLocation,
      relativePath,
    );
    if (await pathExists(candidate)) return candidate;
  }
  return undefined;
}

function createWindowsStoreCodexStalePathError(
  path: string,
  packageName: string,
): Error {
  return new Error(
    `The configured Codex CLI path no longer exists: ${path}. ` +
      `It points inside a Microsoft Store app package folder (${packageName}), whose folder name changes with every Codex update, and no updated ${packageName} package was found. ` +
      "Clear the Codex CLI path in Zotero settings (LLM for Zotero > Codex > Advanced) so the plugin finds the installed Codex app automatically, or set it to the current codex.exe path.",
  );
}

/**
 * A Windows path the user configured (or CODEX_PATH names). An existing path
 * is returned as is. When it is gone, a path inside a Microsoft Store
 * package follows the installed package to its current version folder (the
 * only case that runs `Get-AppxPackage`); any other missing path is reported
 * by name here instead of as a spawn failure.
 */
async function resolveWindowsCodexPath(
  path: string,
  info: ReturnType<typeof getRuntimePlatformInfo>,
  Subprocess: any,
): Promise<string> {
  const resolved = await resolveWindowsCodexShimPath(path);
  if (!isWindowsPathLike(resolved) || (await pathExists(resolved))) {
    return resolved;
  }
  const storeReference = parseWindowsStoreCodexPath(resolved);
  if (storeReference) {
    const installed = await resolveInstalledWindowsStoreCodexBinary({
      packageName: storeReference.packageName,
      relativePath: storeReference.relativePath,
      info,
      Subprocess,
    });
    if (installed) return installed;
    throw createWindowsStoreCodexStalePathError(
      resolved,
      storeReference.packageName,
    );
  }
  throw new Error(
    `The configured Codex CLI path does not exist: ${resolved}. Set the Codex CLI path in Zotero settings (LLM for Zotero > Codex > Advanced) to the absolute path of the codex executable, or clear it to auto-detect Codex.`,
  );
}

async function resolveWindowsCodexShimPath(path: string): Promise<string> {
  if (!isWindowsPathLike(path)) return path;

  const ps1Match = path.match(/\.ps1$/i);
  const extensionlessMatch = path.match(/[\\/]codex$/i);
  if (!ps1Match && !extensionlessMatch) return path;

  const base = ps1Match ? path.slice(0, -4) : path;
  for (const candidate of [`${base}.cmd`, `${base}.exe`]) {
    if (await pathExists(candidate)) return candidate;
  }
  return path;
}

async function resolveCodexBinaryFromShellPathLookup(
  info: ReturnType<typeof getRuntimePlatformInfo>,
  Subprocess: any,
): Promise<string | undefined> {
  if (!Subprocess?.call) return undefined;
  try {
    const lookupCmd =
      info.platform === "windows" ? "where codex" : "which codex";
    const proc = await Subprocess.call({
      command: info.shellPath,
      arguments: [info.shellFlag, lookupCmd],
    });
    const out = await readSubprocessStdout(proc);
    const exitCode = await waitForSubprocessExitCode(proc);
    const found =
      exitCode === undefined || exitCode === 0
        ? selectCodexLookupResult(out, info.platform)
        : "";
    return found || undefined;
  } catch {
    return undefined;
  }
}

async function resolveWindowsNativeCodexBinary(params: {
  env: Record<string, string | undefined>;
  Subprocess: any;
}): Promise<string | undefined> {
  const info = getRuntimePlatformInfo();
  const lookupResult = await resolveCodexBinaryFromShellPathLookup(
    info,
    params.Subprocess,
  );
  if (lookupResult) {
    const resolvedLookup = await resolveWindowsCodexShimPath(lookupResult);
    if (
      !isWindowsPathLike(resolvedLookup) ||
      (await pathExists(resolvedLookup))
    ) {
      return resolvedLookup;
    }
    const storeReference = parseWindowsStoreCodexPath(resolvedLookup);
    if (storeReference) {
      const installed = await resolveInstalledWindowsStoreCodexBinary({
        packageName: storeReference.packageName,
        relativePath: storeReference.relativePath,
        info,
        Subprocess: params.Subprocess,
      });
      if (installed) return installed;
    }
    // A stale `where codex` hit falls through to the candidates below.
  }

  const prefixCandidates = uniquePaths(
    [
      getNonEmptyEnvValue(params.env, "NPM_CONFIG_PREFIX"),
      getNonEmptyEnvValue(params.env, "npm_config_prefix"),
      getNonEmptyEnvValue(params.env, "PREFIX"),
    ]
      .filter((entry): entry is string => Boolean(entry))
      .flatMap((prefix) =>
        buildPrefixCodexCandidates({
          prefix,
          platform: "windows",
          separator: "\\",
        }),
      ),
  );
  for (const candidate of [
    ...prefixCandidates,
    ...buildWindowsCodexCandidates(params.env),
  ]) {
    if (await pathExists(candidate)) return candidate;
  }

  // Codex installed from the Microsoft Store desktop app: its package folder
  // carries the version, so the Appx repository is the only way to its path.
  return await resolveInstalledWindowsStoreCodexBinary({
    info,
    Subprocess: params.Subprocess,
  });
}

export async function resolveCodexBinary(
  explicitPath?: string,
): Promise<string> {
  const normalizedExplicitPath = resolveCodexAppServerBinaryPath(explicitPath);
  const info = getRuntimePlatformInfo();
  const env = getCodexRuntimeEnv();

  let Subprocess: any;
  try {
    Subprocess = await CodexAppServerProcess.loadSubprocessModule();
  } catch {
    Subprocess = null;
  }

  if (normalizedExplicitPath) {
    if (info.platform === "windows") {
      if (isUnsupportedWindowsWslCodexReference(normalizedExplicitPath)) {
        throw createWindowsWslCodexUnsupportedError();
      }
      return await resolveWindowsCodexPath(
        normalizedExplicitPath,
        info,
        Subprocess,
      );
    }
    return normalizedExplicitPath;
  }

  // 1. CODEX_PATH env var
  const codexPath = resolveCodexAppServerBinaryPath(env.CODEX_PATH);
  if (codexPath) {
    if (info.platform === "windows") {
      if (isUnsupportedWindowsWslCodexReference(codexPath)) {
        throw createWindowsWslCodexUnsupportedError();
      }
      return await resolveWindowsCodexPath(codexPath, info, Subprocess);
    }
    return codexPath;
  }

  // 2. Locate via `which`/`where` using shell
  if (info.platform === "windows") {
    const nativeCodex = await resolveWindowsNativeCodexBinary({
      env,
      Subprocess,
    });
    if (nativeCodex) return nativeCodex;
  } else {
    const found = await resolveCodexBinaryFromShellPathLookup(info, Subprocess);
    if (found) return found;
  }

  if (info.platform === "windows") {
    throw createCodexBinaryNotFoundError(info.platform);
  }

  // 3. Deterministic common install paths
  const homeDir =
    getNonEmptyEnvValue(env, "HOME") ||
    getNonEmptyEnvValue(env, "USERPROFILE") ||
    "";
  const prefixCandidates = uniquePaths(
    [
      getNonEmptyEnvValue(env, "NPM_CONFIG_PREFIX"),
      getNonEmptyEnvValue(env, "npm_config_prefix"),
      getNonEmptyEnvValue(env, "PREFIX"),
    ]
      .filter((entry): entry is string => Boolean(entry))
      .flatMap((prefix) =>
        buildPrefixCodexCandidates({
          prefix,
          platform: info.platform,
          separator: info.pathSeparator,
        }),
      ),
  );
  const commonCandidates = uniquePaths([
    homeDir
      ? joinRuntimePath(info.pathSeparator, homeDir, ".cargo", "bin", "codex")
      : "",
    homeDir
      ? joinRuntimePath(
          info.pathSeparator,
          homeDir,
          ".npm-global",
          "bin",
          "codex",
        )
      : "",
    homeDir
      ? joinRuntimePath(info.pathSeparator, homeDir, ".local", "bin", "codex")
      : "",
    homeDir
      ? joinRuntimePath(info.pathSeparator, homeDir, ".volta", "bin", "codex")
      : "",
    homeDir
      ? joinRuntimePath(info.pathSeparator, homeDir, ".asdf", "shims", "codex")
      : "",
    ...(info.platform === "macos" ? ["/opt/homebrew/bin/codex"] : []),
    "/usr/local/bin/codex",
    "/usr/bin/codex",
  ]);

  const nvmCandidates = !homeDir
    ? []
    : await listNvmCodexCandidates({
        homeDir,
        nvmDir: getNonEmptyEnvValue(env, "NVM_DIR"),
        separator: "/",
      });

  for (const candidate of [
    ...prefixCandidates,
    ...commonCandidates,
    ...nvmCandidates,
  ]) {
    if (await pathExists(candidate)) return candidate;
  }

  throw createCodexBinaryNotFoundError(info.platform);
}

// Per-auth-mode singleton processes
const processPool = new KeyedProcessPool<CodexAppServerProcess>(
  "LLM for Zotero: stop codex app-server",
);

/**
 * Stops every cached app-server. The pool also runs this when Zotero quits,
 * since quitting skips onShutdown; otherwise the process outlives Zotero (or,
 * on a plugin update, keeps running under the old plugin until Zotero exits).
 */
export async function destroyAllCachedCodexAppServerProcesses(): Promise<void> {
  await processPool.destroyAll();
}

function buildProcessCacheKey(
  cacheKey: string,
  options: CodexAppServerProcessOptions = {},
): string {
  const codexPath = resolveCodexAppServerBinaryPath(options.codexPath);
  const codexHome = getCodexHomePref();
  let key = codexPath ? `${cacheKey}\u0000${codexPath}` : cacheKey;
  // A changed home folder must start a fresh app-server, like a changed path.
  if (codexHome) key += `\u0000home=${codexHome}`;
  return key;
}

export function destroyCachedCodexAppServerProcess(
  cacheKey: string,
  proc?: CodexAppServerProcess,
  options: CodexAppServerProcessOptions = {},
): void {
  processPool.destroy(buildProcessCacheKey(cacheKey, options), proc);
}

/**
 * Removes a process from the cache without destroying it, so new turns start
 * on a fresh process while the turns already on this one finish.
 */
export function detachCachedCodexAppServerProcess(
  cacheKey: string,
  proc: CodexAppServerProcess,
  options: CodexAppServerProcessOptions = {},
): void {
  detachUntilClosed(buildProcessCacheKey(cacheKey, options), proc);
}

/**
 * Processes taken out of the cache that still run (other turns finish on
 * them). They still hold the threads they opened, so a thread's archive
 * goes to the one that holds it (getCodexAppServerProcessForThread).
 */
const detachedProcesses = new Map<string, Set<CodexAppServerProcess>>();

function detachUntilClosed(poolKey: string, proc: CodexAppServerProcess) {
  processPool.detach(poolKey, proc);
  if (proc.isClosed()) return;
  let set = detachedProcesses.get(poolKey);
  if (!set) {
    set = new Set();
    detachedProcesses.set(poolKey, set);
  }
  set.add(proc);
  proc.onClose(() => {
    const current = detachedProcesses.get(poolKey);
    current?.delete(proc);
    if (current && !current.size) detachedProcesses.delete(poolKey);
  });
}

/**
 * The process to send a request about this thread to: a process taken out
 * of the cache that is still running and holds the thread, else the cached
 * one. Codex refuses an archive from any process but the thread's own.
 */
export async function getCodexAppServerProcessForThread(
  cacheKey: string,
  threadId: string,
  options: CodexAppServerProcessOptions = {},
): Promise<CodexAppServerProcess> {
  const poolKey = buildProcessCacheKey(cacheKey, options);
  for (const proc of detachedProcesses.get(poolKey) || []) {
    if (!proc.isClosed() && proc.holdsThread(threadId)) return proc;
  }
  return getOrCreateCodexAppServerProcess(cacheKey, options);
}

/**
 * After a turn timed out or could not be stopped, its process is suspect. With
 * no other live turn it is destroyed at once, as it always was. While another
 * conversation still has a turn on it, it is taken out of the cache and
 * destroyed when that turn ends, so the failure never kills a sibling turn.
 */
export function retireCodexAppServerProcessAfterTurnFailure(params: {
  cacheKey: string;
  proc: CodexAppServerProcess;
  processOptions?: CodexAppServerProcessOptions;
  otherLiveTurns: number;
}): void {
  if (params.otherLiveTurns <= 0) {
    destroyCachedCodexAppServerProcess(
      params.cacheKey,
      params.proc,
      params.processOptions,
    );
    return;
  }
  detachCachedCodexAppServerProcess(
    params.cacheKey,
    params.proc,
    params.processOptions,
  );
  params.proc.destroyWhenIdle();
}

/**
 * Runs one turn on the cached process for the cache key, queued behind the
 * same turn key's earlier turns. If a failure retired that process while this
 * turn waited, the turn starts once on a fresh cached process instead.
 */
export async function runCodexAppServerTurnOnCachedProcess<T>(
  target: {
    cacheKey: string;
    options?: CodexAppServerProcessOptions;
    turnKey: string;
  },
  callback: (proc: CodexAppServerProcess) => Promise<T>,
): Promise<T> {
  const runOn = async (proc: CodexAppServerProcess) =>
    proc.runTurnExclusive(() => callback(proc), target.turnKey);
  const proc = await getOrCreateCodexAppServerProcess(
    target.cacheKey,
    target.options,
  );
  try {
    return await runOn(proc);
  } catch (error) {
    if (!(error instanceof CodexAppServerProcessRetiredError)) throw error;
  }
  return runOn(
    await getOrCreateCodexAppServerProcess(target.cacheKey, target.options),
  );
}

/**
 * The cached process for the cache key, started on first use. A process
 * whose Codex install changed on disk (an upgrade) is replaced: new work
 * starts on the upgraded binary, and the old process stops once the turns
 * still running on it end.
 */
export async function getOrCreateCodexAppServerProcess(
  cacheKey: string,
  options: CodexAppServerProcessOptions = {},
): Promise<CodexAppServerProcess> {
  const poolKey = buildProcessCacheKey(cacheKey, options);
  const pooled = processPool.current(poolKey);
  if (pooled && (await pooled.hasLaunchBinaryChanged())) {
    appLogger.info(
      "Codex changed on disk since its app-server started; starting the new version",
    );
    detachUntilClosed(poolKey, pooled);
    pooled.destroyWhenIdle();
  }
  return processPool.get(poolKey, () => CodexAppServerProcess.spawn(options));
}
