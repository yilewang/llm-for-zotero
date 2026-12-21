/**
 * Which model reads a paper for the host, and through which runtime.
 *
 * Per-paper reading (digests now; full-read batches and a user-chosen reader
 * model later) calls one `ReaderCompletion`. This module picks it from the
 * request: by default the main model of the current runtime, through that
 * runtime's own tool-free route.
 *
 * - Plugin Agent: the turn's provider, through `callUtilityLLM`.
 * - Codex: the Codex Responses endpoint, with the chat's model.
 * - Claude Code: the bridge's structured completion, with the chat's model.
 * - Antigravity: a tool-free agy session, with the chat's model.
 *
 * An explicit `choice` overrides the default; it is the seam a reader picker
 * plugs into. Nothing here reads preferences.
 *
 * A reader thinks at the level the user picked for it above its model list
 * (`request.readerLevel`, Low when unset), never at the chat's: reading is
 * bounded extraction for a later answer, and at the chat's level a chat set
 * high spends most of a full read thinking. Each route reads at that level,
 * or the nearest lower one its model has, else its lowest
 * (`pickReaderLevel`), as the subagent page shows it. Auto sends no level on
 * the routes that have one (Codex, Claude Code, agy's Default).
 */
import type {
  ReaderCompletion,
  ReaderRoute,
} from "../../shared/readerCompletion";
import {
  createUtilityReaderCompletion,
  utilityReaderOutputCeiling,
  type UtilityReaderConfig,
} from "../../utils/utilityReaderCompletion";
import { createCodexResponsesCompletion } from "../../codexAppServer/readerCompletion";
import { resolveReaderReasoningPlan } from "../../utils/utilityLLM";
import {
  AUTO_READER_LEVEL,
  normalizeReaderLevel,
  pickReaderLevel,
  sortReaderLevels,
  type ReaderLevel,
} from "../../shared/readerSelection";
import { getLoadedCodexModelEfforts } from "../../codexAppServer/loadedCatalog";
import { buildCodexReasoningConfig } from "../../codex/catalogSelection";
import type { ReasoningConfig } from "../../shared/llm";
import type { ReasoningLevel } from "../../utils/reasoningProfiles";
import { createClaudeBridgeCompletion } from "../../claudeCode/structuredCompletion";
import {
  ANTIGRAVITY_DEFAULT_READER_MODEL,
  createAntigravityReaderCompletion,
} from "../../antigravity/readerCompletion";
import { resolveModelInputTokenLimit } from "../../utils/modelInputCap";
import { isLocalModelApiBase } from "../../utils/providerPresets";
import { DEFAULT_INPUT_TOKEN_CAP } from "../../utils/llmDefaults";
import type { AgentRuntimeRequest } from "../types";

/** Claude Code's efforts, least first; every model it lists accepts them. */
const CLAUDE_READER_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

/** The placeholder model name of a Codex chat with no model picked. */
const CODEX_PLACEHOLDER_MODEL = "codex-app-server";

/**
 * `complete` at the reader's reasoning level, whatever level a caller asks
 * for; `undefined` sends none, so the route reads at its own default.
 */
function atReaderReasoning(
  complete: ReaderCompletion,
  reasoning: ReasoningConfig | undefined,
): ReaderCompletion {
  return (prompt, options) => complete(prompt, { ...options, reasoning });
}

/** An explicit reader, as a picker would name it. */
export type ReaderChoice =
  | ({
      route: "turn_model";
      model: string;
    } & Omit<UtilityReaderConfig, "llmCall">)
  | { route: "codex_responses"; model: string }
  | { route: "claude_bridge"; model: string }
  | { route: "antigravity_session"; model: string };

export type ResolvedReader = {
  route: ReaderRoute;
  /** The concrete model that reads; recorded on each digest. */
  model: string;
  complete: ReaderCompletion;
  /** The reader model's context window in tokens, for batch sizing. */
  windowTokens: number;
  /**
   * The most output tokens one call may ask for, when the route honors an
   * output budget (the turn model); undefined otherwise.
   */
  maxOutputTokens?: number;
  /**
   * True when each call is one request to a remote provider on the user's
   * own API key, so only that provider's rate limit bounds how many run at
   * once. Unset for every other reader: a query in the Claude bridge
   * process, an agy session, a request on a subscription login (Codex,
   * Copilot), a model server on this computer or network, or a connection
   * the request does not name. The reader call limit reads it
   * (`readerLimiter.ts`).
   */
  apiKeyed?: boolean;
};

export type ReaderResolution =
  | { ok: true; reader: ResolvedReader }
  | {
      ok: false;
      /** Why no reader could be picked; shown to the model as given. */
      detail: string;
    };

/** The request fields the resolver reads. */
export type ReaderRequest = Pick<
  AgentRuntimeRequest,
  | "model"
  | "apiBase"
  | "apiKey"
  | "authMode"
  | "providerProtocol"
  | "advanced"
  | "runtimeContextBudget"
  | "exhaustiveReadBackend"
  | "readerLevel"
>;

/** Test seams: each route's adapter factory. */
export type ReaderAdapterFactories = {
  turnModel?: (config: UtilityReaderConfig) => ReaderCompletion;
  codexResponses?: () => ReaderCompletion;
  claudeBridge?: () => ReaderCompletion;
  antigravity?: () => ReaderCompletion;
};

/** The route a request reads through when no reader is chosen. */
export function defaultReaderRoute(request: ReaderRequest): ReaderRoute {
  if (request.exhaustiveReadBackend === "claude_bridge") return "claude_bridge";
  if (request.exhaustiveReadBackend === "antigravity_session")
    return "antigravity_session";
  if (
    request.exhaustiveReadBackend === "codex_responses" ||
    request.authMode === "codex_app_server"
  )
    return "codex_responses";
  return "turn_model";
}

type RegistryIdentity = NonNullable<
  Parameters<typeof resolveModelInputTokenLimit>[2]
>;

function registryWindowTokens(
  model: string,
  identity: RegistryIdentity,
  inputTokenCap?: number,
): number {
  return (
    resolveModelInputTokenLimit(model, inputTokenCap, identity).limitTokens ||
    DEFAULT_INPUT_TOKEN_CAP
  );
}

/** The request's own registry identity, as paper_read's full mode sizes it. */
function requestIdentity(request: ReaderRequest): RegistryIdentity {
  return {
    apiBase: request.apiBase,
    protocol: request.providerProtocol,
    authMode: request.authMode,
    profileOverride: request.advanced?.profileOverride,
  };
}

/**
 * Whether a turn-model connection is a remote provider reached with the
 * user's own API key: it names its API URL and its key, signs in with
 * neither Codex nor Copilot, and is not a model server on this computer or
 * network.
 */
function isApiKeyedConnection(config: UtilityReaderConfig): boolean {
  const apiBase = `${config.apiBase || ""}`.trim();
  return (
    (config.authMode === undefined || config.authMode === "api_key") &&
    Boolean(apiBase) &&
    Boolean(`${config.apiKey || ""}`.trim()) &&
    !isLocalModelApiBase(apiBase)
  );
}

/**
 * The reader for one request. `choice`, when given, names the reader
 * outright; otherwise the request's runtime picks it. Fails, never
 * defaults, when the route has no concrete model or (MCP without a native
 * runtime) no reader at all.
 */
export function resolveReaderCompletion(params: {
  request: ReaderRequest;
  choice?: ReaderChoice;
  /** Test seam forwarded to the turn-model adapter. */
  llmCall?: UtilityReaderConfig["llmCall"];
  factories?: ReaderAdapterFactories;
}): ReaderResolution {
  const { request, choice } = params;
  const factories = params.factories || {};
  if (
    !choice &&
    request.exhaustiveReadBackend === "unavailable" &&
    request.authMode !== "codex_app_server"
  ) {
    return {
      ok: false,
      detail:
        "No reader model is available for this MCP client; per-paper reading runs only inside a Codex or Claude Code chat in Zotero.",
    };
  }
  const route = choice?.route || defaultReaderRoute(request);
  const model = `${choice?.model ?? request.model ?? ""}`.trim();
  const level: ReaderLevel = normalizeReaderLevel(request.readerLevel);

  if (route === "codex_responses") {
    const profileOverride = choice
      ? undefined
      : request.advanced?.profileOverride;
    if (!model || model === CODEX_PLACEHOLDER_MODEL) {
      return {
        ok: false,
        detail: "The Codex reader has no selected model.",
      };
    }
    // The level the subagent page shows for this model, from the levels
    // the loaded Codex catalog lists for it, sent as the Codex effort the
    // request names; Auto sends none.
    const effort = pickReaderLevel(
      level,
      sortReaderLevels(getLoadedCodexModelEfforts(model), (value) => value),
      true,
    );
    return {
      ok: true,
      reader: {
        route,
        model,
        complete: atReaderReasoning(
          factories.codexResponses
            ? factories.codexResponses()
            : createCodexResponsesCompletion({ profileOverride }),
          effort && effort !== AUTO_READER_LEVEL
            ? buildCodexReasoningConfig(effort)
            : undefined,
        ),
        windowTokens: choice
          ? registryWindowTokens(model, {
              authMode: "codex_auth",
              protocol: "codex_responses",
            })
          : registryWindowTokens(
              model,
              requestIdentity(request),
              request.advanced?.inputTokenCap,
            ),
      },
    };
  }

  if (route === "claude_bridge") {
    if (!model) {
      return { ok: false, detail: "The Claude reader has no selected model." };
    }
    const effort = pickReaderLevel(level, CLAUDE_READER_LEVELS, true);
    return {
      ok: true,
      reader: {
        route,
        model,
        complete: atReaderReasoning(
          factories.claudeBridge
            ? factories.claudeBridge()
            : createClaudeBridgeCompletion(),
          effort === AUTO_READER_LEVEL || !effort
            ? undefined
            : { provider: "anthropic", level: effort as ReasoningLevel },
        ),
        windowTokens: choice
          ? registryWindowTokens(model, { protocol: "anthropic_messages" })
          : registryWindowTokens(
              model,
              requestIdentity(request),
              request.advanced?.inputTokenCap,
            ),
      },
    };
  }

  if (route === "antigravity_session") {
    // agy's own pick when the chat names no model ("Default").
    const agyModel = model || ANTIGRAVITY_DEFAULT_READER_MODEL;
    return {
      ok: true,
      reader: {
        route,
        model: agyModel,
        // agy reads the level as its thinking level, the nearest the model
        // has (`readerCompletion.ts`); Auto keeps the model's own default.
        complete: atReaderReasoning(
          factories.antigravity
            ? factories.antigravity()
            : createAntigravityReaderCompletion(),
          level === AUTO_READER_LEVEL
            ? undefined
            : { provider: "gemini", level: level as ReasoningLevel },
        ),
        windowTokens: registryWindowTokens(
          agyModel,
          requestIdentity(request),
          choice ? undefined : request.advanced?.inputTokenCap,
        ),
      },
    };
  }

  // The turn's own provider, or a chosen API model entry's.
  const config: UtilityReaderConfig =
    choice && choice.route === "turn_model"
      ? {
          apiBase: choice.apiBase,
          apiKey: choice.apiKey,
          authMode: choice.authMode,
          providerProtocol: choice.providerProtocol,
          profileOverride: choice.profileOverride,
          llmCall: params.llmCall,
        }
      : {
          apiBase: request.apiBase,
          apiKey: request.apiKey,
          authMode: request.authMode,
          providerProtocol: request.providerProtocol,
          profileOverride: request.advanced?.profileOverride,
          llmCall: params.llmCall,
        };
  const windowTokens = choice
    ? registryWindowTokens(model, {
        apiBase: config.apiBase,
        protocol: config.providerProtocol,
        authMode: config.authMode,
        profileOverride: config.profileOverride,
      })
    : request.runtimeContextBudget?.contextWindowTokens ||
      DEFAULT_INPUT_TOKEN_CAP;
  const maxOutputTokens = model
    ? utilityReaderOutputCeiling({ ...config, model }, level)
    : undefined;
  const reasoning = model
    ? resolveReaderReasoningPlan(
        {
          model,
          apiBase: config.apiBase,
          authMode: config.authMode,
          providerProtocol: config.providerProtocol,
          profileOverride: config.profileOverride,
        },
        level,
      )?.reasoning
    : undefined;
  const turnComplete = factories.turnModel
    ? factories.turnModel(config)
    : createUtilityReaderCompletion(config);
  // An unconfigured turn model still resolves: the utility layer reports it
  // as not configured on the first call, as digests always have.
  return {
    ok: true,
    reader: {
      route: "turn_model",
      model,
      complete: reasoning
        ? atReaderReasoning(turnComplete, reasoning)
        : turnComplete,
      windowTokens,
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(isApiKeyedConnection(config) ? { apiKeyed: true } : {}),
    },
  };
}

/**
 * The same reader behind another completion (a call limiter, a retry). It
 * keeps the reader's own properties live: a reader that changes its model
 * (the chosen reader falling back to the main model) is still read at the
 * time of use, not copied once.
 */
export function mapReaderCompletion(
  reader: ResolvedReader,
  map: (complete: ReaderCompletion) => ReaderCompletion,
): ResolvedReader {
  return Object.create(reader, {
    complete: { value: map(reader.complete), enumerable: true },
  }) as ResolvedReader;
}
