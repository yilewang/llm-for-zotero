/**
 * Live: a user's ordinary session on each runtime, through the panel's own
 * composer and buttons, against the real models.
 *
 * One paper chat per runtime (built-in agent, Claude Code, Codex,
 * Antigravity), in this order:
 *
 *   1. memory: the user gives a code word;
 *   2. paper: a question only the open paper's text answers;
 *   3. stop: a long answer is stopped while it streams; the panel goes idle;
 *   4. after stop: the chat still recalls the code word;
 *   5. steer: while a long answer runs, a queued message is steered in,
 *      and the chat ends on its answer;
 *   6. new chat mid-turn: the user starts a new chat while a turn runs;
 *      that turn's answer lands in the chat it was asked in, and the new
 *      chat answers on its own.
 *
 *   ZOTERO_PLUGIN_ZOTERO_BIN_PATH=<zotero binary> \
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=journey \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with the built-in model> \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<built-in agent model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *   node scripts/run-workflow-tests.mjs --agent-live
 *
 * (LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS names none of the folder's other live
 * tests, so only this one runs.) Optional: LLM_FOR_ZOTERO_LIVE_JOURNEY_SYSTEMS (a subset of upstream,
 * claude_code, codex, antigravity), LLM_FOR_ZOTERO_LIVE_CODEX_MODEL,
 * LLM_FOR_ZOTERO_LIVE_CLAUDE_MODEL.
 */
import { assert } from "chai";
import {
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  randomTag,
  withPrefs,
  workflowApi,
} from "./runtimeLiveShared";
import {
  resolveCodexDirectCredentials,
  resolveLiveAgentCredentials,
} from "../agent/liveAgentCredentials";
import { sendTurn } from "../../test/helpers/panelTurnActions";

declare const Zotero: any;

type JourneySystem = "upstream" | "claude_code" | "codex" | "antigravity";
const JOURNEY_SYSTEMS: readonly JourneySystem[] = [
  "upstream",
  "claude_code",
  "codex",
  "antigravity",
];
const MODEL_ENTRY_ID = "live-journey-model";
const TURN_TIMEOUT_MS = 300_000;

function journeySystems(): JourneySystem[] {
  const requested = env("LLM_FOR_ZOTERO_LIVE_JOURNEY_SYSTEMS")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return requested.length
    ? JOURNEY_SYSTEMS.filter((system) => requested.includes(system))
    : [...JOURNEY_SYSTEMS];
}

async function journeyPrefs(
  system: JourneySystem,
): Promise<Record<string, unknown>> {
  const codexPath = env("LLM_FOR_ZOTERO_LIVE_CODEX_PATH");
  const codexModel = env("LLM_FOR_ZOTERO_LIVE_CODEX_MODEL");
  const claudeModel = env("LLM_FOR_ZOTERO_LIVE_CLAUDE_MODEL");
  const prefs: Record<string, unknown> = {
    conversationSystem: system,
    enableClaudeCodeMode: true,
    enableCodexAppServerMode: true,
    enableAntigravityMode: true,
    ...(codexPath ? { codexAppServerPath: codexPath } : {}),
    ...(codexModel ? { codexAppServerModel: codexModel } : {}),
    codexAppServerReasoning:
      env("LLM_FOR_ZOTERO_LIVE_CODEX_REASONING") || "low",
    ...(claudeModel ? { claudeCodeModel: claudeModel } : {}),
  };
  if (system === "upstream") {
    // A listed provider of the model, else Codex Direct with it.
    const credentials =
      (await resolveLiveAgentCredentials()) ??
      (await resolveCodexDirectCredentials(env("LLM_FOR_ZOTERO_LIVE_MODEL")));
    assert.isOk(
      credentials,
      "Configure LLM_FOR_ZOTERO_LIVE_MODEL in the live profile; this test must not silently skip.",
    );
    prefs.modelProviderGroups = JSON.stringify([
      {
        id: "live-journey-provider",
        apiBase: credentials!.apiBase,
        apiKey: credentials!.apiKey,
        providerProtocol: credentials!.providerProtocol,
        ...(credentials!.authMode ? { authMode: credentials!.authMode } : {}),
        models: [
          { id: MODEL_ENTRY_ID, model: credentials!.model, maxTokens: 8192 },
        ],
      },
    ]);
    prefs.modelProviderGroupsMigrationVersion = 3;
    prefs.lastUsedModelEntryId = MODEL_ENTRY_ID;
    // The built-in agent, not plain chat.
    prefs.enableAgentMode = true;
    prefs.lastUsedRuntimeMode = "agent";
  }
  return prefs;
}

function panelElement(panelId: string): HTMLElement {
  const element = Zotero.getMainWindow().document.querySelector(
    `[data-workflow-panel-id="${panelId}"]`,
  ) as HTMLElement | null;
  if (!element) throw new Error(`Panel ${panelId} is not in the document`);
  return element;
}

function panelBusy(panelId: string): boolean {
  const stop = panelElement(panelId).querySelector(
    "#llm-cancel",
  ) as HTMLElement | null;
  return Boolean(stop && stop.style.display !== "none");
}

function streamedText(panelId: string): string {
  const wrappers = Array.from(
    panelElement(panelId).querySelectorAll(
      "#llm-chat-box .llm-message-wrapper.assistant",
    ),
  ) as HTMLElement[];
  return String(wrappers.at(-1)?.textContent || "").trim();
}

async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Zotero.Promise.delay(200);
  }
}

/** Types into the composer and presses Send, without waiting for a turn. */
function pressSend(panelId: string, text: string): void {
  const body = panelElement(panelId);
  const input = body.querySelector("#llm-input") as HTMLTextAreaElement;
  const send = body.querySelector("#llm-send") as HTMLButtonElement;
  input.value = text;
  const eventCtor = body.ownerDocument.defaultView?.Event ?? Event;
  input.dispatchEvent(new eventCtor("input", { bubbles: true }));
  Zotero.LLMForZotero.api.workflowTest.passPanelSendsThrough();
  send.click();
}

function queuedCount(panelId: string): number {
  return panelElement(panelId).querySelectorAll(".llm-queued-input-item")
    .length;
}

async function deleteConversation(panelId: string, key: number) {
  const api = workflowApi();
  if (!key) return;
  await api.startNewPanelConversation(panelId);
  await api.deletePanelHistoryConversation(panelId, key);
}

describe("live: a user's session on each runtime", function () {
  this.timeout(2_400_000);

  before(async function () {
    await ensureOwnZoteroHttpServer();
    Zotero.Debug.setStore?.(true);
  });

  for (const system of journeySystems()) {
    it(`${system}: memory, a paper question, Stop, steering and a new chat mid-turn`, async function () {
      const api = workflowApi();
      await api.reset();
      const step = { name: "setup" };
      const log: string[] = [];
      const chats: number[] = [];
      let panelId = "";
      let fixture: Awaited<
        ReturnType<typeof api.createPaperWithPdfFixture>
      > | null = null;
      const marker = `MARKER-${randomTag().toUpperCase()}`;
      const prefs = await journeyPrefs(system);
      try {
        await withPrefs(prefs, async () => {
          fixture = await api.createPaperWithPdfFixture({
            title: `Live journey ${system}`,
            pages: [
              `This field study reports one finding. The marker substance found at every site was ${marker}.`,
            ],
          });
          const panel = await api.renderPanelForItem(fixture.parentItemId);
          panelId = panel.panelId;
          if (system === "upstream")
            await api.selectPanelModelEntry(panelId, MODEL_ENTRY_ID);
          const diag = await api.getDiagnostics(panelId);
          assert.equal(diag.conversationSystem, system, "panel system");
          if (system === "upstream")
            assert.equal(diag.runtimeMode, "agent", "the built-in agent");
          chats.push(Number(diag.conversationKey));

          const codeWord = `CW-${randomTag().toUpperCase()}`;
          step.name = "1 memory";
          const first = await sendTurn(
            panelId,
            `Remember the code word ${codeWord} for later. Reply with only OK. Do not use any tools.`,
            TURN_TIMEOUT_MS,
          );
          log.push(`1: ${first.text}`);
          assert.match(first.text, /\bOK\b/i, "the first turn answers");

          step.name = "2 paper";
          const paper = await sendTurn(
            panelId,
            "What marker substance does the open paper report? Read the paper and reply with the substance only.",
            TURN_TIMEOUT_MS,
          );
          log.push(`2: ${paper.text}`);
          assert.include(paper.text, marker, "the answer comes from the paper");

          step.name = "3 stop";
          pressSend(
            panelId,
            "Write a detailed 1500-word essay on the history of soil science. Do not use any tools.",
          );
          await until(() => panelBusy(panelId), 30_000, "the turn starts");
          await until(
            () => streamedText(panelId).length > 40 || !panelBusy(panelId),
            120_000,
            "the answer streams",
          );
          const stillRunning = panelBusy(panelId);
          (
            panelElement(panelId).querySelector(
              "#llm-cancel",
            ) as HTMLButtonElement | null
          )?.click();
          await until(() => !panelBusy(panelId), 60_000, "Stop ends the turn");
          log.push(`3: stopped while running=${stillRunning}`);
          assert.isTrue(stillRunning, "Stop ends a turn that is still running");

          step.name = "4 after stop";
          const recall = await sendTurn(
            panelId,
            "What code word did I ask you to remember? Reply with the code word only. Do not use any tools.",
            TURN_TIMEOUT_MS,
          );
          log.push(`4: ${recall.text}`);
          assert.include(recall.text, codeWord, "the chat survives a Stop");

          step.name = "5 steer";
          pressSend(
            panelId,
            "Count from 1 to 400, one number per line, with no other text. Do not use any tools.",
          );
          await until(() => panelBusy(panelId), 30_000, "the turn starts");
          await Zotero.Promise.delay(1_500);
          pressSend(
            panelId,
            "Stop counting. Reply with only the word STEERED.",
          );
          await until(() => queuedCount(panelId) > 0, 10_000, "it is queued");
          (
            panelElement(panelId).querySelector(
              ".llm-queued-input-steer",
            ) as HTMLButtonElement | null
          )?.click();
          // A runtime takes the message into the running turn; the built-in
          // agent, between model calls only, sends one it could not take as
          // the next turn. Either way the chat ends on its answer.
          const steeredKey = Number(
            (await api.getDiagnostics(panelId)).conversationKey,
          );
          let steeredText = "";
          await until(
            async () => {
              const last = (
                await api.getConversationHistoryTexts(steeredKey)
              ).memory.at(-1);
              steeredText =
                last?.role === "assistant" ? String(last.text || "") : "";
              return (
                /STEERED/.test(steeredText) &&
                !panelBusy(panelId) &&
                queuedCount(panelId) === 0
              );
            },
            TURN_TIMEOUT_MS,
            "the chat ends on the steered message's answer",
          );
          log.push(`5: ${steeredText.slice(-200)}`);

          step.name = "6 new chat mid-turn";
          const askedIn = Number(
            (await api.getDiagnostics(panelId)).conversationKey,
          );
          pressSend(
            panelId,
            "Reply with exactly three short sentences about rivers. Do not use any tools.",
          );
          await until(() => panelBusy(panelId), 30_000, "the turn starts");
          await api.startNewPanelConversation(panelId);
          const newChat = Number(
            (await api.getDiagnostics(panelId)).conversationKey,
          );
          chats.push(newChat);
          assert.notEqual(newChat, askedIn, "a new chat is open");
          let riversAnswer = "";
          await until(
            async () => {
              // The chat's messages as the panel holds them, for every
              // runtime (the stored rows of a runtime chat live elsewhere).
              const history = await api.getConversationHistoryTexts(askedIn);
              const last = history.memory.at(-1) as
                | { role?: string; text?: string }
                | undefined;
              riversAnswer =
                last?.role === "assistant" ? String(last.text || "") : "";
              return /river/i.test(riversAnswer);
            },
            TURN_TIMEOUT_MS,
            "the turn's answer lands in the chat it was asked in",
          );
          log.push(`6 old chat: ${riversAnswer.slice(0, 200)}`);
          await until(() => !panelBusy(panelId), TURN_TIMEOUT_MS, "idle");
          const fresh = await sendTurn(
            panelId,
            "Reply with only the word READY. Do not use any tools.",
            TURN_TIMEOUT_MS,
          );
          log.push(`6 new chat: ${fresh.text}`);
          assert.include(fresh.text, "READY", "the new chat answers");
          const newHistory = await api.getConversationHistoryTexts(newChat);
          assert.notMatch(
            JSON.stringify(newHistory.memory),
            /river/i,
            "the other chat's answer does not land in the new chat",
          );
        });
      } catch (error) {
        // What the panel showed when the step failed.
        let state = "";
        try {
          if (panelId) {
            const key = Number(
              (await api.getDiagnostics(panelId)).conversationKey,
            );
            const memory = (await api.getConversationHistoryTexts(key)).memory;
            const queued = (
              Array.from(
                panelElement(panelId).querySelectorAll(
                  ".llm-queued-input-item",
                ),
              ) as HTMLElement[]
            ).map((node) => String(node.textContent || "").trim());
            const status = String(
              panelElement(panelId).querySelector("#llm-status")?.textContent ||
                "",
            ).trim();
            state = `--- panel: busy=${panelBusy(panelId)} status=${JSON.stringify(status)} queued=${JSON.stringify(queued)}\n${memory
              .slice(-6)
              .map(
                (m) => `${m.role}: ${m.text.slice(0, 120).replace(/\n/g, " ")}`,
              )
              .join("\n")}`;
          }
        } catch (stateError) {
          state = `--- no panel state: ${String(stateError)}`;
        }
        assert.fail(
          `${system} failed at ${step.name}: ${describeError(error)}\n${log.join("\n")}\n${state}`,
        );
      } finally {
        if (panelId) {
          await withPrefs(prefs, async () => {
            for (const key of chats)
              await deleteConversation(panelId, key).catch(() => undefined);
            await api.sweepPendingDeletionsAsRestart().catch(() => undefined);
          });
        }
        await api.reset();
        if (fixture) await api.cleanupFixture(fixture);
      }
      Zotero.debug(`[live journey ${system}]\n${log.join("\n")}`);
    });
  }
});
