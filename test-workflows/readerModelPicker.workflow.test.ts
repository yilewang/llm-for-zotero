import {
  effortSelected,
  effortStops,
  setEffortStop,
} from "../src/modules/contextPanel/workflowEffortSlider";
import { assert } from "chai";
import { PROVIDER_PRESETS } from "../src/utils/providerPresets";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * Exercise the pinned model picker in sidebar and standalone chat.
 * Subagent model and effort are independent per runtime. Selecting a model
 * keeps the page open, and pressing Enter on subagent effort returns to the main list.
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
  // A deliberately unavailable local bridge exercises the saved-model path.
  claudeCodeBridgeMode: "custom",
  agentBackendBridgeUrl: "http://127.0.0.1:9/workflow-picker",
  claudeCodeModel: "sonnet",
  claudeCodeReasoning: "auto",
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
  const isOpen = (root: ParentNode) =>
    modelButton(root).getAttribute("aria-expanded") === "true" &&
    !menu(root).inert &&
    menu(root).style.display !== "none";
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

  it("keeps both model pages compact with the Settings artwork for every provider", async function () {
    const groups = PROVIDER_PRESETS.map(({ id, defaultProtocol }) => ({
      id: `picker-${id}`,
      authMode: "api_key",
      apiBase: `https://${id}.invalid/v1`,
      apiKey: "workflow-placeholder",
      providerProtocol: defaultProtocol,
      presetIdOverride: id,
      models: [
        {
          id: `entry-${id}`,
          model: id === "kimi" ? "kimi-k2.5" : `${id}-model`,
        },
      ],
    }));
    Zotero.Prefs.set(
      PREFIX + "modelProviderGroups",
      JSON.stringify(groups),
      true,
    );
    Zotero.Prefs.set(PREFIX + "lastUsedModelEntryId", "entry-kimi", true);
    const root = await openStandalone("upstream");
    menu(root).style.setProperty("--llm-font-scale", "1.3");
    await openMainPage(root, '[data-entry-id="entry-kimi"]');
    const check = (width: number) => {
      const popup = menu(root).getBoundingClientRect();
      assert.closeTo(popup.width, width, 1, "compact width at this text size");
      assert.isAtMost(popup.height, 440, "long lists stay compact");
      const trigger = modelButton(root).getBoundingClientRect();
      assert.closeTo(
        popup.bottom,
        trigger.top - 6,
        1,
        "the card meets its button",
      );
      const outline = menu(root).querySelector<SVGPathElement>(
        ".llm-model-outline path",
      )!;
      assert.isAbove(
        outline.getBoundingClientRect().bottom,
        trigger.top + trigger.height / 2,
        "the outline wraps around the gauge",
      );
      const headings = all<HTMLElement>(menu(root), ".llm-model-menu-section");
      assert.deepEqual(
        headings.map((h) => h.textContent),
        PROVIDER_PRESETS.map((p) => p.label),
      );
      for (const [i, heading] of headings.entries()) {
        const id = PROVIDER_PRESETS[i].id;
        const asset =
          id === "local_openai"
            ? "custom-api.svg"
            : `providers/${id === "opencode_go" ? "opencode" : id}.svg`;
        const icon = heading.querySelector<HTMLElement>(
          ".llm-model-provider-icon",
        );
        assert.isOk(icon, id);
        const models = heading.nextElementSibling!;
        assert.equal(models.getAttribute("aria-label"), heading.textContent);
        const label = models
          .querySelector(".llm-model-picker-name")!
          .getBoundingClientRect();
        const header = heading
          .querySelector(".llm-model-picker-name")!
          .getBoundingClientRect();
        assert.closeTo(
          label.left,
          header.left,
          1,
          "the names align with their provider",
        );
        const guide = heading.ownerDocument.defaultView!.getComputedStyle(
          models,
          "::before",
        )!;
        assert.notEqual(guide.content, "none", id);
        assert.equal(guide.width, "1px", id);
        assert.equal(guide.pointerEvents, "none", id);
        const mark = icon!.getBoundingClientRect();
        assert.closeTo(
          models.getBoundingClientRect().left + parseFloat(guide.left) + 0.5,
          mark.left + mark.width / 2,
          1,
          "the group guide runs below the provider icon",
        );
        const style = heading.ownerDocument.defaultView!.getComputedStyle(
          icon!,
        )!;
        assert.isAbove(icon!.getBoundingClientRect().width, 0, id);
        assert.include(
          style.backgroundImage + " " + style.maskImage,
          asset,
          `${id} icon`,
        );
        if (id === "kimi") {
          assert.equal(
            style.backgroundColor,
            "rgb(34, 34, 34)",
            "white Kimi logo keeps the Settings backing",
          );
          assert.equal(style.backgroundSize, "85%");
        }
      }
    };
    check(272);
    const popup = menu(root);
    const readout = popup.querySelector(".llm-model-picker-readout")!;
    assert.equal(readout.childElementCount, 0, "the level uses just text");
    assert.isNotEmpty(readout.textContent);
    const subagent = subagentCard(root);
    for (const pseudo of ["::before", "::after"]) {
      assert.equal(
        subagent.ownerDocument.defaultView!.getComputedStyle(subagent, pseudo)!
          .content,
        "none",
        "the subagent row has no extra icons",
      );
    }
    menu(root).style.setProperty("--llm-font-scale", "1");
    showSubagentPage(root);
    check(248);
  });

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

  it("keeps Claude Code's saved model and independent effort controls available when its catalog fails", async function () {
    Zotero.Prefs.set(PREFIX + "enableClaudeCodeMode", true, true);
    Zotero.Prefs.set(PREFIX + "conversationSystem", "claude_code", true);
    const root = await renderPanel();
    await openMainPage(root, '[data-entry-id="claude_runtime::sonnet"]');
    await waitFor(
      () => !!menu(root).querySelector('[data-model-menu-action="retry"]'),
      "an unavailable bridge offers a retry",
    );
    const levels = () => effortStops(menu(root));
    assert.deepEqual(
      levels().map((row) => row.dataset.effortValue),
      ["auto", "low", "medium", "high", "xhigh", "max"],
    );
    assert.isNull(
      menu(root).querySelector(".llm-model-picker-speed"),
      "a failed catalog does not advertise Fast",
    );
    showSubagentPage(root);
    setEffortStop(
      levels().find((row) => row.dataset.effortValue === "medium")!,
    );
    assertMainPage(root);
    assert.equal(pref("readerLevelClaude"), "medium");
    assert.equal(pref("claudeCodeReasoning"), "auto");
    setEffortStop(levels().find((row) => row.dataset.effortValue === "high")!);
    assert.isFalse(isOpen(root));
    await waitFor(
      () => menu(root).style.display === "none",
      "the closed card leaves the screen",
    );
    assert.isNull(menu(root).querySelector(".llm-model-outline"));
    assert.equal(pref("claudeCodeReasoning"), "high");
    assert.equal(pref("claudeCodeModel"), "sonnet");
  });

  it("sets the subagent's thinking level from its model's own levels: Low by default, kept per runtime, the nearest lower level for a model without it", async function () {
    Zotero.Prefs.set(PREFIX + "conversationSystem", "codex", true);
    const root = await renderPanel();
    const ready = `[data-entry-id="codex_app_server::${CODEX_READER.model}"]`;
    await openMainPage(root, ready);
    assert.include(subagentCard(root).textContent, "· Low", "Low by default");

    // Same as main agent uses the main model’s levels with its own selection.
    showSubagentPage(root);
    const levels = () => effortStops(menu(root));
    const checked = () =>
      levels()
        .filter(effortSelected)
        .map((row) => row.dataset.effortValue);
    assert.deepEqual(
      levels().map((row) => row.dataset.effortValue),
      ["auto", ...CODEX_MAIN.supportedReasoningEfforts],
    );
    assert.deepEqual(checked(), ["low"]);
    const same = menu(root).querySelector<HTMLElement>(
      '[data-reader-option="same"]',
    )!;
    assert.equal(same.getAttribute("aria-pressed"), "true");
    assert.isNull(
      levels()[0].closest(".llm-model-menu-list"),
      "the levels stay outside the scrolling list",
    );
    same.click();
    assert.deepEqual(
      checked(),
      ["low"],
      "clicking the selected row leaves the controls visible",
    );

    // Enter on the slider returns to the main page with the new summary.
    setEffortStop(levels().find((row) => row.dataset.effortValue === "high")!);
    assert.isTrue(isOpen(root));
    assertMainPage(root);
    assert.equal(pref("readerLevelCodex"), "high");
    assert.equal(
      pref("readerLevelAgent"),
      "low",
      "the Agent's level is its own",
    );
    assert.include(subagentCard(root).textContent, "· High");

    // A stored level the model lacks shows as the nearest lower one it has,
    // and stays stored.
    Zotero.Prefs.set(PREFIX + "readerLevelCodex", "xhigh", true);
    const reopened = await renderPanel();
    await openMainPage(reopened, ready);
    assert.include(subagentCard(reopened).textContent, "· High");
    assert.equal(pref("readerLevelCodex"), "xhigh");

    // No effort strip or summary level for a model with unknown levels.
    showSubagentPage(reopened);
    menu(reopened)
      .querySelector<HTMLButtonElement>(`[data-reader-entry-id="${BETA.id}"]`)!
      .click();
    assert.lengthOf(effortStops(menu(reopened)), 0);
    assert.isNull(menu(reopened).querySelector(".llm-model-picker-levels"));
    backRow(reopened).click();
    assert.notInclude(subagentCard(reopened).textContent, "· High");
  });
});
