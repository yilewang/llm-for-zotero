import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The composer's model menu opens on one page: the main agent's model list,
 * the current model open on its thinking levels, and a Subagent row at the
 * bottom. The Subagent row opens the subagent page, a list built the same
 * way: "Same as main agent", the runtime's own models, then the configured
 * API models, the subagent's model open on its levels (the levels that
 * model has, with Auto where the route has one). Picking a model stays on
 * the page; picking a level closes the menu; a back row returns to the main
 * page. One subagent and one level are kept per runtime; a model that lacks
 * the stored level shows (and reads at) the nearest lower one it has. The
 * button keeps showing the main model and its effort only; its tooltip
 * names the subagent.
 *
 * Runs in the real sidebar panel and the real standalone window. Claude Code
 * has no catalog hook in the workflow API, so its list is covered by unit
 * tests only.
 */

const PREFIX = "extensions.zotero.llmforzotero.";
const ALPHA = { id: "workflow-reader-alpha", model: "alpha-main" };
const ALPHA_2 = { id: "workflow-reader-alpha-2", model: "alpha-second" };
const BETA = { id: "workflow-reader-beta", model: "beta-reader" };

function providerGroups(models: Array<{ id: string; model: string }>) {
  const alpha = models.filter((entry) => entry.id !== BETA.id);
  const beta = models.filter((entry) => entry.id === BETA.id);
  const model = (entry: { id: string; model: string }) => ({
    id: entry.id,
    model: entry.model,
    temperature: 0.3,
    outputTokenLimit: { mode: "auto" },
  });
  return JSON.stringify(
    [
      alpha.length && {
        id: "workflow-reader-alpha-provider",
        authMode: "api_key",
        apiBase: "https://workflow-reader-alpha.invalid/v1",
        apiKey: "workflow-key-alpha",
        providerProtocol: "openai_chat_compat",
        presetIdOverride: "customized",
        models: alpha.map(model),
      },
      beta.length && {
        id: "workflow-reader-beta-provider",
        authMode: "api_key",
        apiBase: "https://workflow-reader-beta.invalid/v1",
        apiKey: "workflow-key-beta",
        providerProtocol: "openai_chat_compat",
        presetIdOverride: "customized",
        models: beta.map(model),
      },
    ].filter(Boolean),
  );
}

function codexModel(name: string): CodexAppServerModelCatalogEntry {
  return {
    id: name,
    model: name,
    displayName: name,
    description: "",
    hidden: false,
    supportedReasoningEfforts: ["low", "high"],
    isDefault: false,
  };
}
const CODEX_MAIN = codexModel("gpt-6-sol");
const CODEX_READER = codexModel("gpt-6.1-sol");

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), message);
}

function all<T extends HTMLElement>(root: ParentNode, selector: string): T[] {
  return Array.from(root.querySelectorAll<T>(selector)) as T[];
}

const settings: Record<string, string | boolean | number> = {
  modelProviderGroups: providerGroups([ALPHA, ALPHA_2, BETA]),
  modelProviderGroupsMigrationVersion: 3,
  lastUsedModelEntryId: ALPHA.id,
  conversationSystem: "upstream",
  enableCodexAppServerMode: true,
  enableClaudeCodeMode: false,
  codexAppServerModel: CODEX_MAIN.model,
  codexAppServerReasoning: "auto",
  codexAppServerPath: "/workflow/codex",
  lastUsedRuntimeMode: "chat",
  readerChoiceAgent: "",
  readerChoiceCodex: "",
  readerChoiceClaude: "",
  readerLevelAgent: "low",
  readerLevelCodex: "low",
  readerLevelClaude: "low",
};

describe("workflow: subagent model picker in the model menu", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let previous: Map<string, unknown>;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    api.configureCodexModelCatalogs(
      Array.from({ length: 12 }, () => ({
        models: [CODEX_MAIN, CODEX_READER],
      })),
    );
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    fixture = await api.createPaperWithPdfFixture({
      title: "Reader picker",
      pdfTitle: "Reader picker PDF",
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

  const pref = (key: string) => Zotero.Prefs.get(PREFIX + key, true);

  async function renderPanel(): Promise<HTMLElement> {
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    return Zotero.getMainWindow().document.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
  }

  async function openStandalone(
    system: "upstream" | "codex",
  ): Promise<Document> {
    const standalone = await api.openStandaloneForItem(fixture.parentItemId);
    if (standalone.conversationSystem !== system)
      await api.pickStandaloneRuntime(system);
    const win = (Zotero as any).LLMForZotero?.data?.standaloneWindow as
      | Window
      | undefined;
    assert.isOk(win && !win.closed, "the standalone window must open");
    return win!.document;
  }

  const modelButton = (root: ParentNode) =>
    root.querySelector<HTMLButtonElement>("#llm-model-toggle")!;
  const menu = (root: ParentNode) =>
    root.querySelector<HTMLElement>("#llm-model-menu")!;
  const isOpen = (root: ParentNode) => menu(root).style.display !== "none";
  /** Opens the menu on its main page. */
  const openMenu = (root: ParentNode) => {
    modelButton(root).click();
  };
  const subagentCard = (root: ParentNode) =>
    menu(root).querySelector<HTMLButtonElement>(
      '[data-model-menu-subagent="open"]',
    )!;
  const backRow = (root: ParentNode) =>
    menu(root).querySelector<HTMLButtonElement>(
      '[data-model-menu-back="subagent"]',
    )!;
  const readerOptions = (root: ParentNode) =>
    all<HTMLButtonElement>(
      menu(root),
      "[data-reader-option], [data-reader-model], [data-reader-entry-id]",
    );
  const selectedReader = (root: ParentNode) =>
    readerOptions(root).filter((option) =>
      option.classList.contains("llm-menu-option-selected"),
    );
  const tooltipReaderLine = (root: ParentNode) =>
    modelButton(root)
      .title.split("\n")
      .find((line) => line.startsWith("Subagent:")) || "";

  /** Opens the menu, waits for the main list, and checks the main page. */
  async function openMainPage(root: ParentNode, ready: string) {
    openMenu(root);
    await waitFor(
      () => Boolean(menu(root).querySelector(ready)),
      "the main list must render",
    );
    assertMainPage(root);
  }

  function assertMainPage(root: ParentNode) {
    assert.isOk(subagentCard(root), "the main page shows the subagent row");
    assert.lengthOf(
      readerOptions(root),
      0,
      "no subagent options on the main page",
    );
    assert.isNotOk(backRow(root));
  }

  function assertSubagentPage(root: ParentNode) {
    assert.lengthOf(
      menu(root).querySelectorAll("[data-entry-id]"),
      0,
      "the subagent page has no main model rows",
    );
    assert.isAbove(readerOptions(root).length, 0);
    assert.isOk(backRow(root), "the subagent page has a back row");
  }

  /** Clicks the subagent row to show the subagent page. */
  function showSubagentPage(root: ParentNode) {
    subagentCard(root).click();
    assertSubagentPage(root);
  }

  /** Opens the menu, waits for the main list, and shows the subagent page. */
  async function openSubagentPage(root: ParentNode, ready: string) {
    await openMainPage(root, ready);
    showSubagentPage(root);
  }

  for (const surface of ["panel", "standalone"] as const) {
    it(`opens the subagent page in the ${surface} menu, picks an API subagent, and keeps it`, async function () {
      const root: ParentNode =
        surface === "panel"
          ? await renderPanel()
          : await openStandalone("upstream");
      const labelBefore = modelButton(root).textContent;
      assert.include(labelBefore, ALPHA.model);

      openMenu(root);
      await waitFor(
        () =>
          Boolean(menu(root).querySelector(`[data-entry-id="${ALPHA.id}"]`)),
        "the main list must render",
      );
      assertMainPage(root);
      // The main page lists the main agent's models.
      assert.isOk(menu(root).querySelector(`[data-entry-id="${BETA.id}"]`));

      // Subagent page: Same as main agent, then the API models; the Agent has
      // no own ones.
      showSubagentPage(root);
      assert.isOk(menu(root).querySelector('[data-reader-option="same"]'));
      assert.deepEqual(
        all<HTMLElement>(menu(root), "[data-reader-entry-id]").map(
          (option) => option.dataset.readerEntryId,
        ),
        [ALPHA.id, ALPHA_2.id, BETA.id],
      );
      assert.lengthOf(menu(root).querySelectorAll("[data-reader-model]"), 0);
      assert.deepEqual(
        selectedReader(root).map((option) => option.dataset.readerOption),
        ["same"],
      );

      // Picking keeps the menu open on the subagent page, leaves the button
      // text, shows the pick on the main page's subagent row, and names the
      // subagent in the tooltip only.
      menu(root)
        .querySelector<HTMLButtonElement>(
          `[data-reader-entry-id="${BETA.id}"]`,
        )!
        .click();
      assert.isTrue(isOpen(root), "picking keeps the menu open");
      assertSubagentPage(root);
      assert.deepEqual(
        selectedReader(root).map((option) => option.dataset.readerEntryId),
        [BETA.id],
      );
      backRow(root).click();
      assertMainPage(root);
      assert.include(subagentCard(root).textContent, BETA.model);
      assert.equal(modelButton(root).textContent, labelBefore);
      assert.notInclude(modelButton(root).textContent, BETA.model);
      // The layout pass applies the tooltip on the next frame.
      await waitFor(
        () => tooltipReaderLine(root).includes(BETA.model),
        "the tooltip must name the subagent",
      );
      assert.match(tooltipReaderLine(root), /^Subagent: .+ · /);
      assert.equal(
        pref("readerChoiceAgent"),
        surface === "panel" ? `entry:${BETA.id}` : "",
        "the sidebar saves the pick; the window keeps its own",
      );

      // The pick is still there on the subagent page. The back row returns
      // to the main page with the main list.
      showSubagentPage(root);
      assert.deepEqual(
        selectedReader(root).map((option) => option.dataset.readerEntryId),
        [BETA.id],
      );
      backRow(root).click();
      assertMainPage(root);
      assert.isOk(menu(root).querySelector(`[data-entry-id="${ALPHA.id}"]`));
      // Same as main agent clears it.
      showSubagentPage(root);
      menu(root)
        .querySelector<HTMLButtonElement>('[data-reader-option="same"]')!
        .click();
      assert.isTrue(isOpen(root));
      assertSubagentPage(root);
      await waitFor(
        () => tooltipReaderLine(root) === "",
        "the tooltip must drop the subagent line",
      );
      assert.equal(modelButton(root).textContent, labelBefore);
      if (surface === "panel") assert.equal(pref("readerChoiceAgent"), "");
    });
  }

  it("keeps the sidebar's subagent across a remount, and reads a deleted entry as Same as main agent", async function () {
    const root = await renderPanel();
    await openSubagentPage(root, `[data-entry-id="${ALPHA.id}"]`);
    menu(root)
      .querySelector<HTMLButtonElement>(`[data-reader-entry-id="${BETA.id}"]`)!
      .click();
    assert.equal(pref("readerChoiceAgent"), `entry:${BETA.id}`);

    const remounted = await api.remountPanel(
      (root as HTMLElement).dataset.workflowPanelId!,
    );
    const restored = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${remounted.panelId}"]`,
    )!;
    await waitFor(
      () => tooltipReaderLine(restored).includes(BETA.model),
      "the remounted panel names the saved subagent",
    );
    await openSubagentPage(restored, `[data-entry-id="${ALPHA.id}"]`);
    assert.deepEqual(
      selectedReader(restored).map((option) => option.dataset.readerEntryId),
      [BETA.id],
    );

    // The subagent's model entry is deleted in settings.
    Zotero.Prefs.set(
      PREFIX + "modelProviderGroups",
      providerGroups([ALPHA, ALPHA_2]),
      true,
    );
    const afterDelete = await api.remountPanel(remounted.panelId);
    const reopened = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${afterDelete.panelId}"]`,
    )!;
    await waitFor(
      () => modelButton(reopened).textContent!.includes(ALPHA.model),
      "the panel renders",
    );
    assert.equal(tooltipReaderLine(reopened), "");
    await openSubagentPage(reopened, `[data-entry-id="${ALPHA.id}"]`);
    assert.deepEqual(
      selectedReader(reopened).map((option) => option.dataset.readerOption),
      ["same"],
    );
  });

  for (const surface of ["panel", "standalone"] as const) {
    it(`lists Codex's own models then the API models on the subagent page in the ${surface}, with a subagent kept per runtime`, async function () {
      if (surface === "panel")
        Zotero.Prefs.set(PREFIX + "conversationSystem", "codex", true);
      const root: ParentNode =
        surface === "panel"
          ? await renderPanel()
          : await openStandalone("codex");
      const labelBefore = modelButton(root).textContent;
      assert.include(labelBefore, CODEX_MAIN.model);

      await openSubagentPage(
        root,
        `[data-entry-id="codex_app_server::${CODEX_READER.model}"]`,
      );
      const kinds = readerOptions(root).map((option) =>
        option.dataset.readerOption
          ? "same"
          : option.dataset.readerModel
            ? "codex"
            : "api",
      );
      assert.equal(kinds[0], "same");
      assert.sameMembers(
        all<HTMLElement>(menu(root), "[data-reader-model]").map(
          (option) => option.dataset.readerModel!,
        ),
        [CODEX_MAIN.model, CODEX_READER.model],
      );
      assert.lengthOf(menu(root).querySelectorAll("[data-reader-entry-id]"), 3);
      assert.deepEqual(
        kinds.filter((kind, index) => kind !== kinds[index - 1]),
        ["same", "codex", "api"],
        "Same as main agent, then the runtime's models, then the API models",
      );

      menu(root)
        .querySelector<HTMLButtonElement>(
          `[data-reader-model="${CODEX_READER.model}"]`,
        )!
        .click();
      assert.isTrue(isOpen(root));
      assertSubagentPage(root);
      assert.equal(modelButton(root).textContent, labelBefore);
      await waitFor(
        () => tooltipReaderLine(root).includes(`Codex · ${CODEX_READER.model}`),
        "the tooltip must name the Codex subagent",
      );
      assert.equal(
        pref("readerChoiceCodex"),
        surface === "panel" ? `model:${CODEX_READER.model}` : "",
      );
      assert.equal(
        pref("readerChoiceAgent"),
        "",
        "the Agent's subagent is its own",
      );

      // Back on the Agent runtime the Codex pick does not carry over.
      if (surface === "panel") {
        Zotero.Prefs.set(PREFIX + "conversationSystem", "upstream", true);
        const agentRoot = await renderPanel();
        await waitFor(
          () => modelButton(agentRoot).textContent!.includes(ALPHA.model),
          "the Agent panel renders",
        );
        await waitFor(
          () => tooltipReaderLine(agentRoot) === "",
          "the Agent has no subagent",
        );
      } else {
        await api.pickStandaloneRuntime("upstream");
        await waitFor(
          () => modelButton(root).textContent!.includes(ALPHA.model),
          "the window returns to the Agent runtime",
        );
        await waitFor(
          () => tooltipReaderLine(root) === "",
          "the Agent has no subagent",
        );
        await api.pickStandaloneRuntime("codex");
        await waitFor(
          () => tooltipReaderLine(root).includes(CODEX_READER.model),
          "the window keeps its Codex subagent",
        );
      }
    });
  }

  it("sets the subagent's thinking level from its model's own levels: Low by default, kept per runtime, the nearest lower level for a model without it", async function () {
    Zotero.Prefs.set(PREFIX + "conversationSystem", "codex", true);
    const root = await renderPanel();
    const ready = `[data-entry-id="codex_app_server::${CODEX_READER.model}"]`;
    await openMainPage(root, ready);
    assert.include(subagentCard(root).textContent, "· Low", "Low by default");

    // Same as main agent is open on the main Codex model's levels, Auto
    // first, right under its row.
    showSubagentPage(root);
    const levels = () =>
      all<HTMLButtonElement>(
        menu(root),
        ".llm-model-picker-levels .llm-model-picker-level",
      );
    const checked = () =>
      levels()
        .filter((row) => row.getAttribute("aria-checked") === "true")
        .map((row) => row.dataset.effortValue);
    assert.deepEqual(
      levels().map((row) => row.dataset.effortValue),
      ["auto", ...CODEX_MAIN.supportedReasoningEfforts],
    );
    assert.deepEqual(checked(), ["low"]);
    const same = menu(root).querySelector<HTMLElement>(
      '[data-reader-option="same"]',
    )!;
    assert.isTrue(same.classList.contains("llm-model-picker-row-open"));
    assert.isTrue(
      same.nextElementSibling?.classList.contains("llm-model-picker-levels"),
      "the levels sit right under the open model",
    );

    // Clicking the open model folds it: its level shows grey on its row.
    same.click();
    assert.lengthOf(levels(), 0);
    assert.include(
      menu(root).querySelector('[data-reader-option="same"]')!.textContent,
      "Low",
    );
    menu(root)
      .querySelector<HTMLButtonElement>('[data-reader-option="same"]')!
      .click();

    // Picking a level keeps it for Codex only and closes the menu, as on
    // the main page.
    levels()
      .find((row) => row.dataset.effortValue === "high")!
      .click();
    assert.isFalse(isOpen(root), "picking a level closes the menu");
    assert.equal(pref("readerLevelCodex"), "high");
    assert.equal(
      pref("readerLevelAgent"),
      "low",
      "the Agent's level is its own",
    );
    await openMainPage(root, ready);
    assert.include(subagentCard(root).textContent, "· High");

    // A stored level the model lacks shows as the nearest lower one it has,
    // and stays stored.
    Zotero.Prefs.set(PREFIX + "readerLevelCodex", "xhigh", true);
    const reopened = await renderPanel();
    await openMainPage(reopened, ready);
    assert.include(subagentCard(reopened).textContent, "· High");
    assert.equal(pref("readerLevelCodex"), "xhigh");

    // An API model whose levels are unknown: a note in place of the rows,
    // and no level on the subagent row.
    showSubagentPage(reopened);
    menu(reopened)
      .querySelector<HTMLButtonElement>(`[data-reader-entry-id="${BETA.id}"]`)!
      .click();
    assert.lengthOf(
      all(menu(reopened), ".llm-model-picker-levels .llm-model-picker-level"),
      0,
    );
    assert.include(
      menu(reopened).textContent,
      "This model has no thinking setting",
    );
    backRow(reopened).click();
    assert.notInclude(subagentCard(reopened).textContent, "· High");
  });
});
