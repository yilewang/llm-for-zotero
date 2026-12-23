import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

/**
 * The line under the composer during a Codex turn (#647): plain words, never
 * the thread and library details, and always one line, so the message box
 * stays where it is while the answer runs and when it ends.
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
const PANEL_HEIGHT = "700px";

describe("workflow: Codex footer status", function () {
  this.timeout(60_000);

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

  it("keeps the message box still in a narrow panel and shows no internal details", async function () {
    const answer = Array.from(
      { length: 20 },
      (_, index) => `Paragraph ${index + 1} of the answer.`,
    ).join("\n\n");
    const server = createFakeCodexAppServer({ answers: [answer] });
    server.setPartialTurnChars(answer.length);
    await api.useCodexAppServerChildForTests(server.launch);
    fixture = await api.createPaperWithPdfFixture({
      title: "Footer status fixture",
      pages: ["A page for the panel."],
    });
    const { panelId } = await api.renderPanelForItem(fixture.parentItemId);
    openedChats.push(
      Number((await api.getDiagnostics(panelId)).conversationKey),
    );
    const body = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panelId}"]`,
    ) as HTMLElement;
    const find = (selector: string) =>
      body.querySelector(selector) as HTMLElement;
    // As the item pane does: a fixed height, so a taller footer has to push
    // the composer up.
    body.style.width = "340px";
    const main = find("#llm-main");
    main.style.height = PANEL_HEIGHT;
    main.style.maxHeight = PANEL_HEIGHT;
    const shell = find(".llm-chat-shell");
    shell.style.height = "auto";
    shell.style.flex = "1 1 0";
    shell.style.minHeight = "0";

    const status = find("#llm-status");
    const texts: string[] = [];
    const tops = new Set<number>();
    const record = () => {
      texts.push(status.textContent || "");
      if (find(".llm-input-section").dataset.answering === "true")
        tops.add(Math.round(find("#llm-input").getBoundingClientRect().top));
    };
    const observer = new (
      body.ownerDocument.defaultView as any
    ).MutationObserver(record);
    observer.observe(status, { childList: true, characterData: true });
    try {
      const done = sendTurn(panelId, "Explain the paper.", 20_000);
      await Zotero.Promise.delay(1200);
      record();
      server.releaseTurns();
      await done;
      await Zotero.Promise.delay(300);
      record();
    } finally {
      observer.disconnect();
    }

    assert.include(texts, "Preparing…");
    assert.equal(texts[texts.length - 1], "Ready");
    assert.notMatch(
      texts.join("\n"),
      /app-server|llm_for_zotero|native Zotero tools|Preparing \w/,
    );
    assert.equal(tops.size, 1, `the message box moved: ${[...tops]}`);
    const settled = Math.round(find("#llm-input").getBoundingClientRect().top);
    assert.isTrue(tops.has(settled), "and stays there when the answer ends");

    // A long message while an answer runs is cut to one line, not wrapped.
    const oneLine = status.getBoundingClientRect().height;
    find(".llm-input-section").dataset.answering = "true";
    status.textContent = "Reading ".repeat(40);
    assert.closeTo(status.getBoundingClientRect().height, oneLine, 1);
  });
});
