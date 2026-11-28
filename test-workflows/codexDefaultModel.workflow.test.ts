import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

/**
 * The plugin names no Codex model of its own: with no model picked, Codex
 * chats run and show the model Codex's catalog marks as its default. The
 * plugin used to save "gpt-5.4" as everyone's pick, which Codex later
 * stopped offering to ChatGPT sign-ins, so every Codex turn failed.
 */
const PREFIX = "extensions.zotero.llmforzotero.";

function entry(
  model: string,
  isDefault = false,
): CodexAppServerModelCatalogEntry {
  return {
    id: model,
    model,
    displayName: model,
    description: "",
    hidden: false,
    supportedReasoningEfforts: ["low"],
    isDefault,
  };
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), message);
}

describe("workflow: Codex runs its catalog default when no model is picked", function () {
  this.timeout(30000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let previous: Map<string, unknown>;
  const settings: Record<string, string | boolean> = {
    enableCodexAppServerMode: true,
    conversationSystem: "codex",
    codexAppServerModel: "",
    codexAppServerCatalogDefaultModel: "",
    codexAppServerReasoning: "auto",
    codexAppServerPath: "/workflow/codex",
    lastUsedRuntimeMode: "chat",
  };

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    fixture = await api.createPaperWithPdfFixture({
      title: "Codex default model",
      pdfTitle: "Codex default model PDF",
    });
  });

  afterEach(async function () {
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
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

  /** Renders the panel and loads Codex's catalog the way the picker does. */
  async function panelAfterCatalogLoad(): Promise<HTMLElement> {
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const root = Zotero.getMainWindow().document.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    root.querySelector<HTMLButtonElement>("#llm-model-toggle")!.click();
    await waitFor(
      () => api.getCodexModelCatalogRequests().length > 0,
      "the picker asks Codex for its catalog",
    );
    await Zotero.Promise.delay(50);
    return root;
  }

  const modelLabel = (root: HTMLElement) =>
    root.querySelector("#llm-model-toggle")!.textContent || "";
  const savedPick = () =>
    Zotero.Prefs.get(PREFIX + "codexAppServerModel", true);

  it("ships no model name of its own", function () {
    Zotero.Prefs.clear(PREFIX + "codexAppServerModel", true);
    assert.equal(savedPick(), "");
  });

  it("shows and remembers the model Codex marks as its default", async function () {
    api.configureCodexModelCatalogs([
      { models: [entry("gpt-6-sol"), entry("gpt-6.2-sol", true)] },
    ]);
    const root = await panelAfterCatalogLoad();
    await waitFor(
      () => modelLabel(root).includes("gpt-6.2-sol"),
      "the picker shows Codex's default",
    );
    assert.equal(
      Zotero.Prefs.get(PREFIX + "codexAppServerCatalogDefaultModel", true),
      "gpt-6.2-sol",
    );
    assert.equal(savedPick(), "", "Codex's default is not saved as a pick");
  });

  it("keeps the user's pick over Codex's default", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-6-sol", true);
    api.configureCodexModelCatalogs([
      { models: [entry("gpt-6-sol"), entry("gpt-6.2-sol", true)] },
    ]);
    const root = await panelAfterCatalogLoad();
    assert.include(modelLabel(root), "gpt-6-sol");
    assert.notInclude(modelLabel(root), "gpt-6.2-sol");
    assert.equal(savedPick(), "gpt-6-sol");
  });

  it("drops the old plugin default gpt-5.4 when Codex no longer offers it", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-5.4", true);
    api.configureCodexModelCatalogs([{ models: [entry("gpt-6.2-sol", true)] }]);
    const root = await panelAfterCatalogLoad();
    assert.equal(savedPick(), "");
    await waitFor(
      () => modelLabel(root).includes("gpt-6.2-sol"),
      "the picker shows Codex's default instead",
    );
  });

  it("keeps gpt-5.4 for a sign-in whose catalog still offers it", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-5.4", true);
    api.configureCodexModelCatalogs([
      { models: [entry("gpt-5.4"), entry("gpt-6.2-sol", true)] },
    ]);
    await panelAfterCatalogLoad();
    assert.equal(savedPick(), "gpt-5.4");
  });

  describe("a Codex turn", function () {
    this.timeout(90_000);
    let openedChats: number[] = [];

    afterEach(async function () {
      const keys = openedChats;
      openedChats = [];
      await api.clearCleanupJobsForTests(keys);
      await api.useCodexAppServerChildForTests();
    });

    /** Sends one turn through the panel to a scripted Codex. */
    async function turnModels(): Promise<string[]> {
      api.configureCodexModelCatalogs([
        { models: [entry("gpt-6-sol"), entry("gpt-6.2-sol", true)] },
      ]);
      const server = createFakeCodexAppServer({ answers: ["OK"] });
      await api.useCodexAppServerChildForTests(server.launch);
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      openedChats.push(
        Number((await api.getDiagnostics(panel.panelId)).conversationKey),
      );
      const answer = await sendTurn(panel.panelId, "Reply with OK.", 20_000);
      assert.include(answer.text, "OK");
      return server
        .requests()
        .filter(
          (request) =>
            request.method === "thread/start" ||
            request.method === "turn/start",
        )
        .map((request) => String(request.params.model ?? ""));
    }

    it("runs Codex's default when nothing is picked and no catalog has loaded", async function () {
      const models = await turnModels();
      assert.isNotEmpty(models);
      for (const model of models) assert.equal(model, "gpt-6.2-sol");
    });

    it("runs Codex's default instead of a saved gpt-5.4 Codex no longer offers", async function () {
      Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-5.4", true);
      const models = await turnModels();
      assert.isNotEmpty(models);
      for (const model of models) assert.equal(model, "gpt-6.2-sol");
      assert.equal(savedPick(), "", "the retired pick is dropped");
    });
  });
});
