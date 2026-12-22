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
 * Fast (id "priority"). The model card shows one lightning button per
 * tier, and each turn sends the choice as turn/start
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
  const speedButtons = (root: HTMLElement) =>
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
        assert.closeTo(
          bolt!.getBoundingClientRect().left -
            name.getBoundingClientRect().right,
          5,
          0.05,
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

  /** Opens the model card, once Codex's catalog loads. */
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
        Boolean(root.querySelector("#llm-model-menu .llm-model-picker-slider")),
      "the pinned effort controls appear",
    );
  }

  it("shows one Fast button with Codex's description, and toggles it in place", async function () {
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const popup = root.querySelector<HTMLElement>("#llm-model-menu")!;
    assert.isBelow(
      popup.getBoundingClientRect().height,
      440,
      "short catalogs fit their content",
    );
    assert.isNull(popup.querySelector(".llm-model-grip"));
    const rows = speedButtons(root);
    assert.lengthOf(rows, 1, "one button per tier the model offers");
    const fast = rows[0]!;
    assert.equal(fast.title, "Fast: 2x speed, increased usage");
    assert.equal(fast.getAttribute("aria-pressed"), "false");
    await assertShowsFast(root, false);

    fast.click();
    assert.equal(savedTier(), "priority");
    assert.equal(fast.getAttribute("aria-pressed"), "true");
    assert.isTrue(fast.isConnected, "the button updates in place");
    await assertShowsFast(root, true);

    fast.click();
    assert.equal(savedTier(), "default", "off is an explicit standard speed");
    assert.equal(fast.getAttribute("aria-pressed"), "false");
    await assertShowsFast(root, false);
  });

  it("marks Fast on for a model whose catalog default is Fast", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-6.2-astra", true);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedButtons(root);
    assert.equal(fast!.getAttribute("aria-pressed"), "true");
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
    const [fast] = speedButtons(root);
    assert.equal(fast!.getAttribute("aria-pressed"), "true");
    await assertShowsFast(root, true);
    fast!.click();
    assert.equal(savedTier(), "default", "turning it off overrides the config");
    assert.equal(fast!.getAttribute("aria-pressed"), "false");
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
    const [fast] = speedButtons(root);
    assert.equal(fast!.getAttribute("aria-pressed"), "false");
  });

  it("keeps Fast disabled on a standard-only model when another model offers it", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-legacy", true);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedButtons(root);
    assert.equal(fast.getAttribute("aria-disabled"), "true");
    assert.equal(fast.getAttribute("aria-pressed"), "false");
    assert.equal(fast.title, "Fast: Unavailable for this model");
    const previousTier = savedTier();
    fast.click();
    assert.equal(savedTier(), previousTier);
  });

  it("does not add a speed control if the catalog has no tiers", async function () {
    api.configureCodexModelCatalogs([{ models: [entry("gpt-6.1-sol")] }]);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    assert.lengthOf(speedButtons(root), 0);
  });

  it("keeps the controls in place below a long list, at every size", async function () {
    const model = (id: string) =>
      entry(id, {
        serviceTiers: [FAST],
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      });
    Zotero.Prefs.set(PREFIX + "codexAppServerReasoning", "auto", true);
    const models = Array.from({ length: 20 }, (_, i) => model(`model-${i}`));
    api.configureCodexModelCatalogs([
      { models: [model("gpt-6.1-sol"), ...models] },
    ]);
    const { root } = await renderPanel();
    const view = root.ownerDocument.defaultView!;
    Object.assign(root.style, {
      left: "12px",
      width: "360px",
      height: `${Math.min(800, view.innerHeight - 16)}px`,
      zIndex: "1000",
    });
    await Zotero.Promise.delay(100);
    await openEffortMenu(root);
    const popup = root.querySelector<HTMLElement>("#llm-model-menu")!;
    const revealed = () =>
      !!popup.querySelector(
        ".llm-model-morph > .llm-model-menu-stack:not([data-revealing])",
      );
    await waitFor(revealed, "the card opens all the way");
    // Every opening draws a new list.
    const list = () =>
      popup.querySelector<HTMLElement>(".llm-model-menu-list")!;
    const box = (selector: string) =>
      popup.querySelector(selector)!.getBoundingClientRect();
    const composer = root.querySelector<HTMLElement>(".llm-input-section")!;
    /** Just above the chat box, within its sides, with the button it opened
     * from still in view. */
    const onChatBox = () =>
      Math.abs(
        popup.getBoundingClientRect().bottom -
          (composer.getBoundingClientRect().top - 6),
      ) < 1;
    const assertOverChatBox = () => {
      const card = popup.getBoundingClientRect();
      const chatBox = composer.getBoundingClientRect();
      const button = modelButton(root).getBoundingClientRect();
      assert.closeTo(
        card.bottom,
        chatBox.top - 6,
        1,
        "rests above the chat box",
      );
      assert.isAtLeast(card.left, chatBox.left - 0.5);
      assert.isAtMost(card.right, chatBox.right + 0.5);
      assert.isAtMost(card.bottom, button.top, "leaves its button in view");
      assert.isTrue(
        modelButton(root).classList.contains("llm-model-morph-source"),
        "the button is lit",
      );
    };
    const assertVisibleSlider = () => {
      const card = popup.getBoundingClientRect();
      const rail = box(".llm-model-picker-track");
      assert.isAbove(rail.width, 50);
      const middle = rail.top + rail.height / 2;
      for (const selector of [
        ".llm-model-picker-auto",
        ".llm-model-picker-speed",
        ".llm-model-picker-readout",
      ]) {
        const { top, height } = box(selector);
        assert.closeTo(top + height / 2, middle, 1, `${selector} on one row`);
      }
      assert.isAtMost(box(".llm-model-picker-auto").right, rail.left);
      assert.isAtLeast(box(".llm-model-picker-speed").left, rail.right);
      assert.isAtMost(box(".llm-model-picker-speed").right, card.right);
      assert.isAtLeast(box("[data-model-menu-subagent]").top, rail.bottom);
      assert.isAtMost(box("[data-model-menu-subagent]").bottom, card.bottom);
      const text = popup.ownerDocument.createRange();
      text.selectNodeContents(
        popup.querySelector(".llm-model-picker-readout")!,
      );
      const level = text.getBoundingClientRect();
      assert.closeTo(
        level.left + level.width / 2,
        rail.left + rail.width / 2,
        1,
        "the level's name is centered on the bar",
      );
      assert.isAtLeast(level.left, rail.left);
      assert.lengthOf(popup.querySelectorAll("[data-effort-value]"), 6);
      assert.isAtMost(popup.scrollWidth, popup.clientWidth + 1);
      const rect = list().getBoundingClientRect();
      assert.isTrue(
        list().contains(
          root.ownerDocument.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + 8,
          ),
        ),
        "the header does not cover the model list",
      );
    };
    assertVisibleSlider();
    const slider = popup.querySelector<HTMLInputElement>("input[type=range]")!;
    const wand = popup.querySelector<HTMLButtonElement>(
      ".llm-model-picker-auto",
    )!;
    assert.equal(slider.max, "4", "Auto is outside the five manual levels");
    assert.equal(wand.getAttribute("aria-pressed"), "true");
    const rail = slider.getBoundingClientRect();
    assert.isAtMost(wand.getBoundingClientRect().right, rail.left);
    const moveSlider = (type: string, x: number) =>
      (view as any).windowUtils.sendMouseEvent(
        type,
        Math.round(x),
        Math.round(rail.top + rail.height / 2),
        0,
        type === "mousemove" ? 0 : 1,
        0,
      );
    moveSlider("mousedown", rail.left + 6);
    moveSlider("mousemove", rail.right - 6);
    assert.equal(slider.valueAsNumber, 4);
    assert.closeTo(
      slider.getBoundingClientRect().width,
      rail.width,
      0.5,
      "dragging keeps the same endpoints",
    );
    assert.equal(
      slider.getAttribute("aria-valuetext"),
      popup.querySelector(".llm-model-picker-readout")?.textContent,
    );
    moveSlider("mouseup", rail.right - 6);
    assert.equal(modelButton(root).getAttribute("aria-expanded"), "true");
    await waitFor(
      () =>
        modelButton(root).dataset.effortLabel ===
        slider.getAttribute("aria-valuetext"),
      "dragging commits on release",
    );
    assert.equal(wand.getAttribute("aria-pressed"), "false");
    assert.equal(
      view.getComputedStyle(slider.parentElement!)!.outlineStyle,
      "none",
    );
    wand.click();
    assert.equal(wand.getAttribute("aria-pressed"), "true");
    assert.equal(slider.getAttribute("aria-valuetext"), "Auto");
    assert.isTrue(
      slider.closest(".llm-model-picker-rail")!.hasAttribute("data-auto"),
    );
    wand.click();
    assert.equal(slider.valueAsNumber, 4);
    assert.equal(wand.getAttribute("aria-pressed"), "false");
    wand.click();
    moveSlider("mousedown", rail.left + 6);
    moveSlider("mouseup", rail.left + 6);
    assert.equal(wand.getAttribute("aria-pressed"), "false");
    assert.equal(slider.valueAsNumber, 0);
    root.style.width = "268px";
    popup.style.setProperty("--llm-font-scale", "1.3");
    await waitFor(
      () => popup.getBoundingClientRect().width <= 244,
      "the slider fits a narrow pane",
    );
    assertVisibleSlider();
    await waitFor(
      () => modelButton(root).dataset.labelMode === "icon",
      "the narrow button shows just the effort gauge",
    );
    assert.include(modelButton(root).title, "gpt-6.1-sol");
    modelButton(root).click();
    assert.equal(modelButton(root).getAttribute("aria-expanded"), "false");
    await openEffortMenu(root);
    root.style.width = "360px";
    popup.style.removeProperty("--llm-font-scale");
    const anchorCenter = () => {
      const button = modelButton(root).getBoundingClientRect();
      const pane = composer.getBoundingClientRect();
      const half = popup.getBoundingClientRect().width / 2;
      return Math.max(
        pane.left + half,
        Math.min(pane.right - half, button.left + button.width / 2),
      );
    };
    await waitFor(
      () =>
        revealed() &&
        Math.abs(
          popup.getBoundingClientRect().left +
            popup.getBoundingClientRect().width / 2 -
            anchorCenter(),
        ) < 1,
      "the picker follows the button on pane resize",
    );
    const pinned = () =>
      Array.from(
        popup.querySelectorAll(
          ".llm-model-picker-levels, .llm-model-picker-speed, [data-model-menu-subagent]",
        ),
      ).map((el) => (el as HTMLElement).getBoundingClientRect().top);
    const positions = pinned();
    const rect = popup.getBoundingClientRect();
    assert.closeTo(
      rect.left + rect.width / 2,
      anchorCenter(),
      1,
      "the picker is centered over the button within the pane",
    );
    assert.isAtMost(rect.right, root.getBoundingClientRect().right - 7);
    assertOverChatBox();
    // A longer draft, a chip or an image grows the chat box under the card.
    const draft = root.querySelector<HTMLElement>(".llm-input")!;
    const edge = composer.getBoundingClientRect().top;
    draft.style.minHeight = "120px";
    await waitFor(
      () => composer.getBoundingClientRect().top < edge - 20 && onChatBox(),
      "the card stays on a chat box that grows",
    );
    assertOverChatBox();
    draft.style.removeProperty("min-height");
    await waitFor(
      () =>
        Math.abs(composer.getBoundingClientRect().top - edge) < 1 &&
        onChatBox(),
      "the card stays on a chat box that shrinks back",
    );
    assertOverChatBox();
    assert.isAtMost(popup.scrollWidth, popup.clientWidth + 1);
    assert.lengthOf(positions, 3);
    assert.isAbove(list().clientHeight, 0);
    list().scrollTop = list().scrollHeight;
    assert.isAbove(list().scrollTop, 0);
    assert.deepEqual(pinned(), positions);
    const chosen = () =>
      popup.querySelector<HTMLElement>(
        '.llm-model-picker-row[aria-pressed="true"]',
      )!;
    const hit = (
      Array.from(
        popup.querySelectorAll(".llm-model-picker-row"),
      ) as HTMLElement[]
    ).find((row) => row.textContent?.includes("model-17"))!;
    hit.scrollIntoView({ block: "nearest" });
    const at = hit.getBoundingClientRect();
    for (const type of ["mousedown", "mouseup"])
      (view as any).windowUtils.sendMouseEvent(
        type,
        Math.floor(at.left + at.width / 2),
        Math.floor(at.top + at.height / 2),
        0,
        1,
        0,
      );
    assert.include(chosen().textContent, "model-17");
    assert.deepEqual(pinned(), positions, "a pick moves nothing");

    // Sample the first frame synchronously so the check is independent of
    // frame rate. The card starts as the button and grows from it.
    modelButton(root).click();
    await waitFor(() => popup.style.display === "none", "the card closes");
    assert.isFalse(
      modelButton(root).classList.contains("llm-model-morph-source"),
      "the button is no longer lit",
    );
    modelButton(root).click();
    const frame = () =>
      popup.querySelector(".llm-model-morph-frame")!.getBoundingClientRect();
    const initial = frame();
    const from = modelButton(root).getBoundingClientRect();
    const calm = view.matchMedia("(prefers-reduced-motion: reduce)")!.matches;
    await waitFor(revealed, "the card opens again");
    if (!calm) {
      assert.closeTo(initial.width, from.width, 1, "it starts as the button");
      assert.closeTo(initial.top, from.top, 1);
      assert.isAbove(frame().height, initial.height + 40, "and grows");
    }
    assert.closeTo(frame().width, popup.getBoundingClientRect().width, 1);
    assertOverChatBox();
    assert.isAbove(
      popup.querySelector(".llm-model-menu-list")!.scrollTop,
      0,
      "the selected model is revealed",
    );
    // Match the dedicated chat pane's 80px shell minimum in the test host.
    root.querySelector<HTMLElement>(".llm-chat-shell")!.style.minHeight =
      "80px";
    root.style.height = "440px";
    await waitFor(
      () => popup.getBoundingClientRect().height < 440 && onChatBox(),
      "a short panel caps the preferred height",
    );
    assert.isAtLeast(
      popup.getBoundingClientRect().top,
      root.getBoundingClientRect().top + 11,
    );
    assert.isAbove(
      popup.querySelector<HTMLElement>(".llm-model-menu-list")!.clientHeight,
      0,
    );
    assertVisibleSlider();

    // A long draft in a short pane leaves too little room above the chat box:
    // the card keeps a usable height and lies over the top of the draft.
    root.querySelector<HTMLElement>(".llm-input")!.style.minHeight = "220px";
    const pane = () =>
      root.querySelector<HTMLElement>("#llm-main")!.getBoundingClientRect();
    await waitFor(
      () =>
        composer.getBoundingClientRect().height > 220 &&
        revealed() &&
        popup.getBoundingClientRect().height >= 150,
      "the card keeps a usable height in the short pane",
    );
    assert.isAtLeast(popup.getBoundingClientRect().top, pane().top);
    assert.isAtMost(
      popup.getBoundingClientRect().bottom,
      modelButton(root).getBoundingClientRect().top,
      "the button stays in view",
    );
    assert.isAtLeast(popup.getBoundingClientRect().height, 150, "still usable");
    assertVisibleSlider();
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
