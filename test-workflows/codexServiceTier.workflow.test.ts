import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

/**
 * A Codex chat can run at a faster service tier the model reports, such as
 * Fast (id "priority"). The model card's effort page shows one on/off row
 * per tier, and each turn sends the choice as turn/start
 * `serviceTierForTurn`. Until the user picks, the turn sends nothing and
 * Codex applies its own default.
 */
const PREFIX = "extensions.zotero.llmforzotero.";
const FAST = {
  id: "priority",
  name: "Fast",
  description: "2x speed, increased usage",
};

function entry(
  model: string,
  extra: Partial<CodexAppServerModelCatalogEntry> = {},
): CodexAppServerModelCatalogEntry {
  return {
    id: model,
    model,
    displayName: model,
    description: "",
    hidden: false,
    supportedReasoningEfforts: ["low", "high"],
    isDefault: false,
    ...extra,
  };
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), message);
}

describe("workflow: Codex speed (service tier)", function () {
  this.timeout(90_000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let previous: Map<string, unknown>;
  let openedChats: number[] = [];
  const settings: Record<string, string | boolean> = {
    enableCodexAppServerMode: true,
    conversationSystem: "codex",
    codexAppServerModel: "gpt-6.1-sol",
    codexAppServerReasoning: "high",
    codexAppServerServiceTier: "",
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
    api.configureCodexModelCatalogs([
      {
        models: [
          entry("gpt-6.1-sol", { serviceTiers: [FAST] }),
          entry("gpt-6.2-astra", {
            serviceTiers: [FAST],
            defaultServiceTier: "priority",
          }),
          entry("gpt-legacy"),
        ],
      },
    ]);
    fixture = await api.createPaperWithPdfFixture({
      title: "Codex speed",
      pdfTitle: "Codex speed PDF",
    });
  });

  afterEach(async function () {
    const keys = openedChats;
    openedChats = [];
    await api.clearCleanupJobsForTests(keys);
    await api.useCodexAppServerChildForTests();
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

  async function renderPanel(): Promise<{
    panelId: string;
    root: HTMLElement;
  }> {
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const root = Zotero.getMainWindow().document.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    return { panelId: panel.panelId, root };
  }

  const modelButton = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>("#llm-model-toggle")!;
  const speedRows = (root: HTMLElement) =>
    Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        "#llm-model-menu .llm-model-picker-speed",
      ),
    ) as HTMLButtonElement[];
  /** The model button: its effort, and the bolt and hint while Fast is on. */
  async function assertShowsFast(
    root: HTMLElement,
    on: boolean,
  ): Promise<void> {
    const button = modelButton(root);
    // The row redraws the button on its next layout frame.
    await waitFor(
      () => !!button.querySelector(".llm-model-btn-bolt") === on,
      on ? "the bolt appears" : "the bolt goes away",
    ).catch(() => undefined);
    assert.equal(button.dataset.effortLabel, "High");
    assert.equal(button.dataset.fast, on ? "true" : "");
    const bolt = button.querySelector<HTMLElement>(".llm-model-btn-bolt");
    const hintLine = (button.dataset.modelHint || "").split("\n")[0];
    if (on) {
      assert.isOk(bolt, "the bolt is drawn");
      assert.isAbove(
        bolt!.getBoundingClientRect().width,
        0,
        "the bolt has a size",
      );
      // The bolt belongs to the effort ("⚡ High"): it sits in the effort
      // part, clear of the model name and close to the effort word. A live
      // pass once showed it 6px from a clipped model name, reading as part
      // of the model.
      const effort = bolt!.parentElement!;
      assert.isTrue(effort.classList.contains("llm-model-btn-effort"));
      const view = root.ownerDocument.defaultView!;
      assert.isAtMost(
        parseFloat(view.getComputedStyle(effort)!.columnGap),
        4,
        "the bolt is close to its effort",
      );
      const name = button.querySelector<HTMLElement>(".llm-model-btn-name");
      if (name) {
        assert.isAtLeast(
          bolt!.getBoundingClientRect().left -
            name.getBoundingClientRect().right,
          6,
          "space between model name and bolt",
        );
      }
      assert.match(hintLine, / · High · Fast$/, "the hint names the speed");
    } else {
      assert.isNull(bolt, "no bolt at the standard speed");
      assert.notInclude(hintLine, "Fast");
    }
  }
  const savedTier = () =>
    Zotero.Prefs.get(PREFIX + "codexAppServerServiceTier", true);

  /** Opens the model card, on its effort page, once Codex's catalog loads. */
  async function openEffortMenu(root: HTMLElement): Promise<void> {
    modelButton(root).click();
    await waitFor(
      () => api.getCodexModelCatalogRequests().length > 0,
      "the card asks Codex for its catalog",
    );
    // An open card rebuilds itself when the catalog arrives.
    await Zotero.Promise.delay(100);
    await waitFor(
      () =>
        Boolean(
          root.querySelector(
            "#llm-model-menu .llm-model-picker-levels .llm-model-picker-level",
          ),
        ),
      "the card's effort page opens",
    );
  }

  it("shows one Fast row with Codex's description, and toggles it in place", async function () {
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const rows = speedRows(root);
    assert.lengthOf(rows, 1, "one row per tier the model offers");
    const fast = rows[0]!;
    assert.include(fast.textContent || "", "Fast");
    assert.include(fast.textContent || "", "2x speed, increased usage");
    assert.equal(fast.getAttribute("role"), "switch");
    assert.equal(fast.getAttribute("aria-checked"), "false");
    await assertShowsFast(root, false);

    fast.click();
    assert.equal(savedTier(), "priority");
    assert.equal(fast.getAttribute("aria-checked"), "true");
    assert.isTrue(fast.isConnected, "the row updates in place");
    await assertShowsFast(root, true);

    fast.click();
    assert.equal(savedTier(), "default", "off is an explicit standard speed");
    assert.equal(fast.getAttribute("aria-checked"), "false");
    await assertShowsFast(root, false);
  });

  it("marks Fast on for a model whose catalog default is Fast", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-6.2-astra", true);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedRows(root);
    assert.equal(fast!.getAttribute("aria-checked"), "true");
    await assertShowsFast(root, true);
    assert.equal(savedTier(), "", "Codex's default is not saved as a pick");
  });

  it("marks Fast on when the user's Codex config sets it", async function () {
    api.configureCodexModelCatalogs([
      {
        models: [entry("gpt-6.1-sol", { serviceTiers: [FAST] })],
        configServiceTier: "priority",
      },
    ]);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedRows(root);
    assert.equal(fast!.getAttribute("aria-checked"), "true");
    await assertShowsFast(root, true);
    fast!.click();
    assert.equal(savedTier(), "default", "turning it off overrides the config");
    assert.equal(fast!.getAttribute("aria-checked"), "false");
  });

  it("follows a config that sets standard over a model's Fast default", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-6.2-astra", true);
    api.configureCodexModelCatalogs([
      {
        models: [
          entry("gpt-6.2-astra", {
            serviceTiers: [FAST],
            defaultServiceTier: "priority",
          }),
        ],
        configServiceTier: "default",
      },
    ]);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedRows(root);
    assert.equal(fast!.getAttribute("aria-checked"), "false");
  });

  it("shows no Speed section for a model that offers no tier", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-legacy", true);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    assert.lengthOf(speedRows(root), 0);
    assert.isNull(
      root.querySelector("#llm-model-menu .llm-model-picker-speed"),
      "no speed rows",
    );
  });

  describe("a Codex turn", function () {
    /** Sends one turn and returns the `serviceTierForTurn` it sent. */
    async function sentTier(): Promise<unknown[]> {
      const server = createFakeCodexAppServer({ answers: ["OK"] });
      await api.useCodexAppServerChildForTests(server.launch);
      const { panelId } = await renderPanel();
      openedChats.push(
        Number((await api.getDiagnostics(panelId)).conversationKey),
      );
      const answer = await sendTurn(panelId, "Reply with OK.", 20_000);
      assert.include(answer.text, "OK");
      const starts = server.turnStarts();
      assert.isNotEmpty(starts);
      return starts.map((request) => request.params.serviceTierForTurn);
    }

    it("sends nothing until the user picks, so Codex applies its default", async function () {
      for (const tier of await sentTier()) assert.isUndefined(tier);
    });

    it("sends the Fast tier id when Fast is on", async function () {
      Zotero.Prefs.set(PREFIX + "codexAppServerServiceTier", "priority", true);
      for (const tier of await sentTier()) assert.equal(tier, "priority");
    });

    it("sends standard speed when Fast was turned off", async function () {
      Zotero.Prefs.set(PREFIX + "codexAppServerServiceTier", "default", true);
      for (const tier of await sentTier()) assert.equal(tier, "default");
    });

    it("sends nothing for a stored tier the model does not offer", async function () {
      Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-legacy", true);
      Zotero.Prefs.set(PREFIX + "codexAppServerServiceTier", "priority", true);
      for (const tier of await sentTier()) assert.isUndefined(tier);
    });
  });
});
