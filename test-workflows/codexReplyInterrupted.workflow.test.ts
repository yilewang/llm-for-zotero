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

  it("keeps the text a reply had shown when the connection drops mid-answer", async function () {
    const SHOWN = "CUT-OFF-PARTIAL-ANSWER: the first findings are these.";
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
    // Let the shown part reach the panel, then cut the connection.
    await Zotero.Promise.delay(600);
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
    const chat =
      Zotero.getMainWindow().document.querySelector(
        `[data-workflow-panel-id="${panelId}"] #llm-chat-box`,
      )?.textContent || "";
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
