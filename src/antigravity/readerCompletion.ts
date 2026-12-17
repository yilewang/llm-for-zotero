/**
 * Antigravity as a reader completion: one tool-free read of a paper on the
 * user's own agy, so an Antigravity chat reads papers with its own model as
 * Codex (the Responses endpoint) and Claude Code (the bridge) do.
 *
 * Each call opens a fresh session on the reader's agy (`prepareAgyReaderProfile`:
 * no MCP server, so no Zotero tools, and a data folder of its own), gives
 * the read's instructions as the session's system prompt, sends the prompt,
 * and returns the agent's message text. The session is closed afterwards.
 * Should agy still ask to use one of its own tools, the request is declined;
 * agy then ends the turn, and the read fails with that reason (the digest
 * runs a failed paper again later). One agy process serves parallel reads,
 * each in its own session.
 *
 * The read runs at the reader's thinking level (`options.reasoning.level`,
 * the subagent level the user picked): Low is the model's lowest thinking
 * level, Medium and High that level or the nearest lower one it has. agy's
 * own default is High, which a read does not need.
 *
 * Measured on agy 1.5.17 (2026-11-28): a session opens in about 0.6 s and a
 * 100,000-character paper reads in 4 to 9 s, four in parallel, with no tool
 * requests. Measured 2026-11-30 on a 90,000-character paper: gemini-4-neon
 * read it in 49 to 64 s at agy's default level and 32 s at Low;
 * gemini-3.8-flash in 8 s at Low.
 */
import type {
  ReaderCompletion,
  ReaderCompletionOptions,
} from "../shared/readerCompletion";
import { getAbortController } from "../utils/apiHelpers";
import { ensureDir } from "../utils/geckoFs";
import type { AcpClient } from "./acpClient";
import {
  getAntigravityRuntimeCwd,
  prepareAgyReaderProfile,
} from "./agyProfile";
import {
  getOrStartAgyClient,
  holdAgyProcess,
  type AgyLaunchOptions,
} from "./agyProcess";
import {
  ANTIGRAVITY_MODEL_OPTION_ID,
  buildAntigravityModelCatalog,
  type AntigravityModelCatalog,
} from "./modelCatalog";
import { getAntigravityBinaryPathPref } from "./prefs";

/**
 * The reader's model name when the chat uses agy's own pick ("Default"):
 * nothing is set on the session, and digests record this name.
 */
export const ANTIGRAVITY_DEFAULT_READER_MODEL = "antigravity-default";

/** One read: a long paper batch can take minutes. */
export const ANTIGRAVITY_READER_TIMEOUT_MS = 180_000;

/** What every read is told first, ahead of the read's own instructions. */
const READER_INSTRUCTIONS =
  "You are reading a paper for a host program. Answer only from the text in the message. Do not use any tool: no files, terminal, web, or MCP. Reply with exactly what the instructions ask for, and nothing else.";

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

/** The reader's launch: its own profile, permissions answered here. */
async function readerLaunchOptions(): Promise<AgyLaunchOptions> {
  const cwd = getAntigravityRuntimeCwd();
  await ensureDir(cwd);
  const agyPath = getAntigravityBinaryPathPref();
  return {
    cwd,
    skipPermissions: false,
    ...(agyPath ? { agyPath } : {}),
    profile: await prepareAgyReaderProfile(),
  };
}

/** Test seams: where the reader's agy comes from. */
export type AntigravityReaderDeps = {
  launchOptions?: () => Promise<AgyLaunchOptions>;
  getClient?: (options: AgyLaunchOptions) => Promise<AcpClient>;
  hold?: (options: AgyLaunchOptions) => () => void;
};

export function createAntigravityReaderCompletion(
  deps: AntigravityReaderDeps = {},
): ReaderCompletion {
  return async (prompt: string, options: ReaderCompletionOptions) => {
    if (!prompt.trim()) {
      throw new Error("A prompt is required for a reader completion");
    }
    if (options.signal?.aborted) throw abortError();
    const launch = await (deps.launchOptions || readerLaunchOptions)();
    // The pool keeps a held agy running and may stop an idle one.
    const release = (deps.hold || holdAgyProcess)(launch);
    try {
      const client = await (deps.getClient || getOrStartAgyClient)(launch);
      return await readOnce(client, launch.cwd, prompt, options);
    } finally {
      release();
    }
  };
}

async function readOnce(
  client: AcpClient,
  cwd: string,
  prompt: string,
  options: ReaderCompletionOptions,
): Promise<{ text: string }> {
  const instructions = [READER_INSTRUCTIONS, ...(options.systemMessages || [])]
    .map((message) => message.trim())
    .filter(Boolean)
    .join("\n\n");
  const session = await client.newSession({
    cwd,
    mcpServers: [],
    _meta: { antigravity: { systemPrompt: { append: instructions } } },
  });
  const sessionId = session.sessionId;
  let text = "";
  const stopUpdates = client.onSessionUpdate(sessionId, ({ update }) => {
    if (
      update.sessionUpdate === "agent_message_chunk" &&
      update.content.type === "text"
    )
      text += update.content.text || "";
  });
  // No tool is the reader's to use.
  let declinedTool = false;
  const stopPermissions = client.setPermissionHandler(sessionId, async () => {
    declinedTool = true;
    return { outcome: { outcome: "cancelled" } };
  });
  const Controller = getAbortController();
  const controller = Controller ? new Controller() : undefined;
  let timedOut = false;
  const timeoutMs = options.timeoutMs ?? ANTIGRAVITY_READER_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller?.abort();
  }, timeoutMs);
  const onAbort = () => controller?.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const model = options.model.trim();
    const picked = model && model !== ANTIGRAVITY_DEFAULT_READER_MODEL;
    const levelled = antigravityReaderModelId(
      buildAntigravityModelCatalog(session),
      picked ? model : "",
      String(options.reasoning?.level || "low"),
    );
    if (levelled) await client.setModel(sessionId, levelled);
    else if (picked)
      await client.setConfigOption(
        sessionId,
        ANTIGRAVITY_MODEL_OPTION_ID,
        model,
      );
    const result = await client.prompt(
      sessionId,
      [{ type: "text", text: prompt }],
      controller ? { signal: controller.signal } : {},
    );
    if (options.signal?.aborted) throw abortError();
    if (timedOut)
      throw new Error(
        `Antigravity did not answer within ${Math.round(timeoutMs / 1000)} s`,
      );
    if (declinedTool && !text.trim())
      throw new Error(
        "Antigravity asked to use a tool while reading; the request was declined and agy ended the read",
      );
    if (result.stopReason === "cancelled") throw abortError();
    if (!text.trim())
      throw new Error("Antigravity returned no visible text for the read");
    return { text };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    stopPermissions();
    stopUpdates();
    await client.closeSession(sessionId).catch(() => undefined);
  }
}

const READER_LEVEL_ORDER = ["low", "medium", "high"];

/**
 * The model id, level included (`gemini-4-neon-low`), a read at `level` asks
 * agy for: `model` (agy's own default when empty) at its lowest thinking
 * level for Low, else at `level` or the nearest lower level it has. Empty
 * when agy lists no levels for the model: the read keeps the model's own.
 */
export function antigravityReaderModelId(
  catalog: AntigravityModelCatalog | null,
  model: string,
  level: string,
): string {
  if (!catalog) return "";
  const id = model || catalog.defaultModel;
  const levels =
    catalog.models
      .find((entry) => entry.id === id)
      ?.thoughtLevels.map((entry) => entry.value) || [];
  if (!levels.length) return "";
  const wanted = READER_LEVEL_ORDER.indexOf(level);
  const chosen =
    wanted <= 0
      ? levels[0]
      : READER_LEVEL_ORDER.slice(0, wanted + 1)
          .reverse()
          .find((candidate) => levels.includes(candidate)) || levels[0];
  const levelled = `${id}-${chosen}`;
  return catalog.modelIds.includes(levelled) ? levelled : "";
}
