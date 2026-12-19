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

  it("shows one Fast row with Codex's description, and toggles it in place", async function () {
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const popup = root.querySelector<HTMLElement>("#llm-model-menu")!;
    assert.isBelow(
      popup.getBoundingClientRect().height,
      440,
      "short catalogs fit their content",
    );
    assert.isNull(popup.querySelector(".llm-model-grip"));
    const rows = speedRows(root);
    assert.lengthOf(rows, 1, "one row per tier the model offers");
    const fast = rows[0]!;
    assert.include(fast.textContent || "", "Fast");
    assert.equal(fast.title, "2x speed, increased usage");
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

  it("keeps Fast disabled on a standard-only model when another model offers it", async function () {
    Zotero.Prefs.set(PREFIX + "codexAppServerModel", "gpt-legacy", true);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    const [fast] = speedRows(root);
    assert.isTrue(fast.disabled);
    assert.equal(fast.getAttribute("aria-checked"), "false");
    assert.equal(fast.title, "Unavailable for this model");
    const previousTier = savedTier();
    fast.click();
    assert.equal(savedTier(), previousTier);
  });

  it("does not add a speed control if the catalog has no tiers", async function () {
    api.configureCodexModelCatalogs([{ models: [entry("gpt-6.1-sol")] }]);
    const { root } = await renderPanel();
    await openEffortMenu(root);
    assert.lengthOf(speedRows(root), 0);
  });

  it("pins controls while scrolling and filtering a long catalog, including keyboard picks", async function () {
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
        ".llm-model-joined > .llm-model-menu-stack:not([data-revealing])",
      );
    await waitFor(revealed, "the curtain fully reveals the list");
    const assertVisibleSlider = () => {
      const labels = Array.from(
        popup.querySelectorAll(".llm-model-picker-readout"),
      ) as HTMLElement[];
      assert.lengthOf(labels, 1);
      assert.lengthOf(popup.querySelectorAll(".llm-model-menu-divider"), 1);
      const caption = popup.querySelector(".llm-model-picker-label")!;
      assert.equal(caption.textContent, "Effort");
      const rail = popup
        .querySelector(".llm-model-picker-track")!
        .getBoundingClientRect();
      assert.isAbove(rail.width, 50);
      const speed = popup.querySelector(".llm-model-picker-speed")!;
      const sub = popup.querySelector("[data-model-menu-subagent]")!;
      assert.equal(speed.parentElement, sub.parentElement);
      const toggle = speed.getBoundingClientRect();
      const summary = sub.getBoundingClientRect();
      assert.closeTo(
        toggle.top + toggle.height / 2,
        summary.top + summary.height / 2,
        1,
        "Fast shares one row with Subagent",
      );
      assert.isAtMost(toggle.right, summary.left);
      assert.isAtMost(toggle.height, 32);
      const text = popup.ownerDocument.createRange();
      text.selectNodeContents(labels[0]);
      const level = text.getBoundingClientRect();
      assert.closeTo(
        level.left - rail.right,
        labels[0].parentElement!.getBoundingClientRect().right - level.right,
        2,
        "the effort value is centered between the last stop and the edge",
      );
      const selected = popup.querySelector(
        '.llm-model-picker-row[aria-pressed="true"]',
      )!;
      const check = view.getComputedStyle(selected, "::after")!;
      assert.equal(check.marginInlineEnd, "4px");
      assert.isAbove(
        parseFloat(check.marginInlineStart),
        20,
        "the check uses the free space after the short model name",
      );
      for (const node of [caption, labels[0]]) {
        const box = node.getBoundingClientRect();
        assert.closeTo(
          box.top + box.height / 2,
          rail.top + rail.height / 2,
          1,
          "effort controls share a single row",
        );
      }

      assert.lengthOf(popup.querySelectorAll("[data-effort-value]"), 6);
      for (const label of labels) {
        assert.isAbove(
          label.clientHeight,
          0,
          `${label.textContent} must be visible`,
        );
        assert.isAtMost(
          label.scrollWidth,
          label.clientWidth + 1,
          `${label.textContent} must fit`,
        );
      }
      const visibleList = popup.querySelector(".llm-model-menu-list")!;
      const rect = visibleList.getBoundingClientRect();
      assert.isTrue(
        visibleList.contains(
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
    assert.isTrue(slider.parentElement!.hasAttribute("data-auto"));
    assert.equal(
      view.getComputedStyle(wand, "::before")!.backgroundColor,
      view.getComputedStyle(popup.querySelector(".llm-model-picker-readout")!)!
        .color,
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
      const pane = root.getBoundingClientRect();
      const half = popup.getBoundingClientRect().width / 2;
      return Math.max(
        pane.left + 12 + half,
        Math.min(pane.right - 12 - half, button.left + button.width / 2),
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
    const list = popup.querySelector<HTMLElement>(".llm-model-menu-list")!;
    const pinned = () =>
      Array.from(
        popup.querySelectorAll(
          ".llm-model-picker-levels, .llm-model-picker-speed, [data-model-menu-subagent]",
        ),
      ).map((el) => (el as HTMLElement).getBoundingClientRect().top);
    const positions = pinned();
    const rect = popup.getBoundingClientRect();
    assert.closeTo(rect.height, 440, 1, "long lists open at 440 px");
    assert.isAtMost(rect.width, 272);
    assert.isAtMost(
      popup
        .querySelector(".llm-model-picker-footer:last-child")!
        .getBoundingClientRect().bottom,
      rect.bottom,
      "pinned controls fit inside the compact picker",
    );
    assert.closeTo(
      rect.left + rect.width / 2,
      anchorCenter(),
      1,
      "the picker is centered over the button within the pane",
    );
    assert.isAtMost(rect.right, root.getBoundingClientRect().right - 7);
    assert.closeTo(
      rect.bottom,
      modelButton(root).getBoundingClientRect().top - 6,
      1,
    );
    assert.isAtMost(popup.scrollWidth, popup.clientWidth + 1);
    assert.lengthOf(positions, 3);
    assert.isAbove(list.clientHeight, 0);
    const handle = () =>
      popup.querySelector<HTMLButtonElement>(".llm-model-grip")!;
    assert.isOk(handle(), "a long list has a resize handle");
    const resize = (key: string) =>
      handle().dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    const listHeight = list.clientHeight;
    const mouse = (type: string, dy = 0, clicks = 1) => {
      const { x, y, width } = rect;
      (view as any).windowUtils.sendMouseEvent(
        type,
        Math.floor(x + width / 2),
        Math.floor(y + 6 + dy),
        0,
        clicks,
        0,
      );
    };
    mouse("mousedown");
    mouse("mousemove", -32, 0);
    mouse("mouseup", -32);
    await waitFor(
      () =>
        Math.abs(popup.getBoundingClientRect().height - rect.height - 32) < 1,
      "dragging above the handle adds 32px",
    );
    assert.deepEqual(pinned(), positions);
    assert.isFalse(popup.classList.contains("llm-model-resizing"));
    for (const clicks of [1, 2]) {
      mouse("mousedown", -32, clicks);
      mouse("mouseup", -32, clicks);
    }
    assert.equal(
      popup.getBoundingClientRect().height,
      rect.height,
      "double-click resets the grip",
    );
    resize("End");
    const tall = popup.getBoundingClientRect();
    assert.isAbove(tall.height, rect.height);
    assert.isAtLeast(tall.top, root.getBoundingClientRect().top + 11);
    assert.equal(tall.bottom, rect.bottom);
    assert.equal(tall.width, rect.width);
    assert.isAbove(list.clientHeight, listHeight);
    assert.deepEqual(pinned(), positions);
    resize("Home");
    assert.closeTo(popup.getBoundingClientRect().height, 352, 1);
    assert.closeTo(list.clientHeight, listHeight - 88, 1);
    assert.deepEqual(pinned(), positions);
    resize("Enter");
    assert.equal(popup.getBoundingClientRect().height, rect.height);
    resize("ArrowUp");
    assert.closeTo(popup.getBoundingClientRect().height, rect.height + 16, 1);
    list.scrollTop = list.scrollHeight;
    assert.isAbove(list.scrollTop, 0);
    assert.deepEqual(pinned(), positions);
    const search = () =>
      popup.querySelector<HTMLInputElement>("input[type=search]")!;
    const filter = (value: string) => {
      search().value = value;
      search().dispatchEvent(new view.Event("input", { bubbles: true }));
    };
    const key = (key: string) =>
      search().dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    const unfilteredHeight = list.clientHeight;
    const fieldHeight = () =>
      search().parentElement!.getBoundingClientRect().height;
    assert.equal(fieldHeight(), 0, "no permanent search row");
    const selected = popup.querySelector<HTMLButtonElement>(
      ".llm-model-picker-row[aria-pressed=true]",
    )!;
    selected.focus();
    selected.dispatchEvent(
      new view.KeyboardEvent("keydown", {
        key: "C",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.strictEqual(root.ownerDocument.activeElement, search());
    assert.equal(search().value, "C");
    assert.isAbove(fieldHeight(), 0);
    assert.isBelow(list.clientHeight, unfilteredHeight);
    assert.deepEqual(pinned(), positions);
    filter("CODEX");
    assert.lengthOf(
      popup.querySelectorAll("[data-entry-id]:not([hidden])"),
      21,
    );
    filter("nonexistent");
    assert.isNull(
      popup.querySelector(".llm-model-provider-rows:not([hidden])"),
    );
    assert.isNull(popup.querySelector(".llm-model-menu-section:not([hidden])"));
    assert.lengthOf(popup.querySelectorAll("[data-entry-id]:not([hidden])"), 0);
    assert.isFalse(
      popup.querySelector<HTMLElement>(".llm-model-picker-clear")!
        .parentElement!.hidden,
    );
    key("Escape");
    assert.equal(search().value, "");
    assert.equal(fieldHeight(), 0);
    assert.equal(list.clientHeight, unfilteredHeight);
    filter("model-17");
    const hit = popup
      .querySelector(".llm-model-picker-row:not([hidden])")!
      .getBoundingClientRect();
    for (const type of ["mousedown", "mouseup"]) {
      (view as any).windowUtils.sendMouseEvent(
        type,
        Math.floor(hit.left + hit.width / 2),
        Math.floor(hit.top + hit.height / 2),
        0,
        1,
        0,
      );
    }
    const chosen = popup.querySelector("[aria-pressed=true]")!;
    assert.include(chosen.textContent, "model-17");
    assert.equal(
      view.getComputedStyle(modelButton(root))!.color,
      view.getComputedStyle(chosen)!.color,
      "the attached button uses the selected row's active color",
    );
    assert.strictEqual(root.ownerDocument.activeElement, search());
    key("Escape");
    assert.equal(search().value, "");
    filter("model-19");
    key("Enter");
    assert.equal(search().value, "model-19");
    assert.include(
      popup.querySelector("[aria-pressed=true]")!.textContent,
      "model-19",
    );
    assert.deepEqual(pinned(), positions);
    key("Escape");
    key("Escape");
    assert.equal(modelButton(root).getAttribute("aria-expanded"), "false");
    modelButton(root).dispatchEvent(
      new view.KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(modelButton(root).getAttribute("aria-expanded"), "true");
    assert.equal(search().value, "");
    await waitFor(
      revealed,
      "an immediate reopen cancels the closing animation",
    );
    assert.lengthOf(popup.querySelectorAll(".llm-model-outline"), 1);
    assert.closeTo(
      popup.getBoundingClientRect().height,
      rect.height + 16,
      1,
      "reopening keeps the user's height",
    );
    assert.isAbove(
      popup.querySelector<HTMLElement>(".llm-model-menu-list")!.scrollTop,
      0,
      "the selected model is revealed",
    );

    // Sample the first frame synchronously so the check is independent of
    // frame rate. Only the leading edge travels, never the checked model.
    modelButton(root).click();
    await waitFor(() => popup.style.display === "none", "the curtain closes");
    modelButton(root).click();
    const opening = popup.getBoundingClientRect();
    const checkedTop = () =>
      popup
        .querySelector('.llm-model-picker-row[aria-pressed="true"]')!
        .getBoundingClientRect().top;
    const initialTop = checkedTop();
    if (view.matchMedia("(prefers-reduced-motion: reduce)")?.matches) {
      assert.isTrue(revealed());
    } else {
      assert.closeTo(handle().getBoundingClientRect().top, opening.bottom, 2);
    }
    await waitFor(revealed, "the curtain lifts from the button");
    assert.closeTo(handle().getBoundingClientRect().top, opening.top, 2);
    assert.closeTo(checkedTop(), initialTop, 1);
    // Match the dedicated chat pane's 80px shell minimum in the test host.
    root.querySelector<HTMLElement>(".llm-chat-shell")!.style.minHeight =
      "80px";
    root.style.height = "440px";
    await waitFor(
      () => popup.getBoundingClientRect().height < 440,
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
