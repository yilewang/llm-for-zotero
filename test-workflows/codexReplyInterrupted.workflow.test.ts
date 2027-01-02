import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServer,
} from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

/**
 * A native Codex reply that is cut off (#646), through the real panel and
 * the real native client against a scripted Codex app server.
 *
 *   (a) A status check that Codex never answers times out by itself: the
 *       reply streaming on the same app-server connection goes on.
 *   (b) A reply cut off while it streams keeps the text it had shown, as
 *       an interrupted answer, in the chat and in the saved message.
 */

const PREFIX = "extensions.zotero.llmforzotero.";
const MODEL: CodexAppServerModelCatalogEntry = {
  id: "gpt-workflow",
  model: "gpt-workflow",
  displayName: "gpt-workflow",
  description: "",
  hidden: false,
  supportedReasoningEfforts: ["low"],
  isDefault: false,
};
const TIMEOUT_MS = 20_000;

describe("workflow: a Codex reply that is cut off", function () {
  this.timeout(90_000);

  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;
  let previous: Map<string, unknown>;
  let openedChats: number[] = [];
  const settings: Record<string, string | boolean> = {
    enableCodexAppServerMode: true,
    conversationSystem: "codex",
    codexAppServerModel: MODEL.model,
    codexAppServerReasoning: "low",
    codexAppServerPath: "/workflow/codex",
    lastUsedRuntimeMode: "chat",
  };

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    api.configureCodexModelCatalogs([{ models: [MODEL] }]);
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
  });

  afterEach(async function () {
    const keys = openedChats;
    openedChats = [];
    await api.clearCleanupJobsForTests(keys);
    await api.useCodexAppServerChildForTests();
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    fixture = null;
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else
        Zotero.Prefs.set(
          PREFIX + key,
          value as string | number | boolean,
          true,
        );
    }
  });

  async function openCodexPanel(server: FakeCodexAppServer) {
    await api.useCodexAppServerChildForTests(server.launch);
    fixture = await api.createPaperWithPdfFixture({
      title: "Codex cut-off fixture",
      pages: ["A page for the panel."],
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const diag = await api.getDiagnostics(panel.panelId);
    const key = Number(diag.conversationKey);
    openedChats.push(key);
    assert.equal(diag.conversationSystem, "codex", "the panel runs Codex");
    return { panelId: panel.panelId, key };
  }

  async function until(check: () => boolean, what: string, ms = 10_000) {
    const deadline = Date.now() + ms;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(50);
    assert.isTrue(check(), what);
  }

  it("a status check Codex never answers does not stop the reply that is streaming", async function () {
    const server = createFakeCodexAppServer({
      answers: ["STATUS-CHECK-SURVIVOR-ANSWER"],
    });
    const { panelId } = await openCodexPanel(server);
    server.setHoldTurns(true);
    const reply = sendTurn(panelId, "Write a long answer.", TIMEOUT_MS);
    await until(
      () => server.turnStarts().length === 1,
      "the turn started on the app server",
    );

    // Preferences asks which MCP servers are connected, and Codex hangs.
    server.withhold("mcpServerStatus/list");
    const status = await api.readCodexMcpSetupStatus({ timeoutMs: 300 });
    assert.isTrue(
      status.errors.some((error) => /mcpServerStatus\/list/.test(error)),
      `the check reports its own timeout: ${JSON.stringify(status.errors)}`,
    );

    server.setHoldTurns(false);
    server.releaseTurns();
    const answer = await reply;
    assert.include(
      answer.text,
      "STATUS-CHECK-SURVIVOR-ANSWER",
      "the reply finished on the same connection",
    );
    assert.equal(server.launches(), 1, "the app server was not restarted");
  });

  it("the setup status read asks Codex only for what it uses", async function () {
    const server = createFakeCodexAppServer({ answers: [] });
    await openCodexPanel(server);
    const status = await api.readCodexMcpSetupStatus({ timeoutMs: 5_000 });
    assert.deepEqual(status.errors, []);
    const methods = server.requests().map((request) => request.method);
    assert.includeMembers(methods, ["config/read", "mcpServerStatus/list"]);
    // Codex can take about a minute to list its plugins and answers nothing
    // else meanwhile; the plugin has no use for that list or the skills one.
    assert.notInclude(methods, "plugin/list");
    assert.notInclude(methods, "skills/list");
  });

  it("a request Codex is slow to answer fails alone while a reply is still streaming", async function () {
    const SHOWN = "STILL-STREAMING-ANSWER part one.";
    const server = createFakeCodexAppServer({
      answers: [`${SHOWN} And part three.`],
    });
    const { panelId } = await openCodexPanel(server);
    server.setPartialTurnChars(SHOWN.length);
    const reply = sendTurn(panelId, "Write a long answer.", TIMEOUT_MS);
    await until(
      () => server.turnStarts().length === 1,
      "the turn started on the app server",
    );

    // Another chat's setup request gets no answer in time, while Codex keeps
    // writing this chat's reply.
    server.withhold("workflow/neverAnswered");
    const slow = api.sendCodexAppServerRequest({
      method: "workflow/neverAnswered",
      timeoutMs: 600,
    });
    await Zotero.Promise.delay(250);
    server.streamMore(" Part two.");
    assert.match(await slow, /Timed out waiting/, "the slow request failed");

    server.setPartialTurnChars(null);
    server.releaseTurns();
    const answer = await reply;
    assert.include(answer.text, SHOWN, JSON.stringify(answer.text));
    assert.include(answer.text, "part three", "the reply finished");
    assert.notInclude(answer.text, "Error:");
    assert.equal(server.launches(), 1, "the app server was not restarted");
  });

  it("a request that times out while Codex is frozen mid-reply does not stop the reply", async function () {
    const SHOWN = "FROZEN-MID-ANSWER part one.";
    const server = createFakeCodexAppServer({
      answers: [`${SHOWN} And the rest.`],
    });
    const { panelId } = await openCodexPanel(server);
    server.setPartialTurnChars(SHOWN.length);
    const reply = sendTurn(panelId, "Write a long answer.", TIMEOUT_MS);
    await until(
      () => server.turnStarts().length === 1,
      "the turn started on the app server",
    );
    await Zotero.Promise.delay(200);

    // Codex freezes: it answers nothing and writes nothing, as it does while
    // it works through one slow request. Another chat's request times out.
    server.withhold("workflow/neverAnswered");
    assert.match(
      await api.sendCodexAppServerRequest({
        method: "workflow/neverAnswered",
        timeoutMs: 500,
      }),
      /Timed out waiting/,
      "the request that waited through the freeze failed",
    );

    // The freeze ends and the reply carries on where it stopped.
    server.setPartialTurnChars(null);
    server.releaseTurns();
    const answer = await reply;
    assert.include(answer.text, SHOWN, JSON.stringify(answer.text));
    assert.include(answer.text, "the rest", "the reply finished");
    assert.notInclude(answer.text, "Error:");
    assert.equal(server.launches(), 1, "the app server was not restarted");
  });

  it("a request that times out while Codex says nothing still restarts Codex", async function () {
    const server = createFakeCodexAppServer({ answers: ["AFTER-RESTART"] });
    const { panelId } = await openCodexPanel(server);
    // Warm the process, then let it fall silent on one request.
    assert.equal(
      await api.sendCodexAppServerRequest({
        method: "model/list",
        timeoutMs: 5_000,
      }),
      "",
    );
    const launches = server.launches();
    server.withhold("workflow/neverAnswered");
    assert.match(
      await api.sendCodexAppServerRequest({
        method: "workflow/neverAnswered",
        timeoutMs: 400,
      }),
      /Timed out waiting/,
    );
    // The silent process was given up on: the next turn runs on a new one.
    const answer = await sendTurn(panelId, "Hello again.", TIMEOUT_MS);
    assert.include(answer.text, "AFTER-RESTART");
    assert.equal(server.launches(), launches + 1, "Codex was restarted");
  });

  it("keeps the text a reply had shown when the connection drops mid-answer", async function () {
    const SHOWN =
      "CUT-OFF-PARTIAL-ANSWER: see [Study](https://example.org/unfinished";
    const server = createFakeCodexAppServer({
      answers: [`${SHOWN} And this part never arrives.`],
    });
    const { panelId, key } = await openCodexPanel(server);
    server.setPartialTurnChars(SHOWN.length);
    const reply = sendTurn(panelId, "Discuss the paper.", TIMEOUT_MS);
    await until(
      () => server.turnStarts().length === 1,
      "the turn started on the app server",
    );
    // A disconnect can arrive before the second delta. The first paint
    // should already be a label, and the saved message must keep the URL.
    const chatText = () =>
      Zotero.getMainWindow().document.querySelector(
        `[data-workflow-panel-id="${panelId}"] #llm-chat-box`,
      )?.textContent || "";
    await until(
      () => chatText().includes("CUT-OFF-PARTIAL-ANSWER: see Study"),
      "the first link label reached the panel",
    );
    assert.notInclude(chatText(), "example.org/unfinished");
    server.disconnect();

    const answer = await reply;
    assert.include(
      answer.text,
      SHOWN,
      "the answer keeps the text that had streamed",
    );
    assert.notInclude(answer.text, "never arrives");
    assert.notInclude(answer.text, "Error:", "the error is not the answer");
    // Shown once, as the answer: the activity above it does not repeat it.
    const chat = chatText();
    assert.include(chat, "example.org/unfinished");
    assert.equal(
      chat.split("CUT-OFF-PARTIAL-ANSWER").length - 1,
      1,
      `the shown text appears once in the chat: ${chat.slice(0, 600)}`,
    );
    assert.include(
      chat,
      "Response interrupted",
      "the answer is marked as interrupted",
    );
    const history = await api.getConversationHistoryTexts(key);
    assert.include(
      JSON.stringify(history),
      SHOWN,
      "the saved message keeps it too",
    );
  });
});
