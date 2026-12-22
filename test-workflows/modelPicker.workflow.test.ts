import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import {
  effortSelected,
  effortStops,
} from "../src/modules/contextPanel/workflowEffortSlider";

/**
 * A provider's key is all the model picker needs: every model the provider
 * lists can be picked, without adding it in Settings first.
 */

const PREFIX = "extensions.zotero.llmforzotero.";
const LISTS: Record<string, string[]> = {
  deepseek: ["deepseek-reasoner", "deepseek-chat", "deepseek-embedding"],
  siliconflow: [
    "deepseek-ai/DeepSeek-V4",
    "Pro/deepseek-ai/DeepSeek-V4",
    "Qwen/Qwen4-235B-A22B-Instruct-2607-Thinking-Preview",
    "Qwen/Qwen4-32B",
    "Qwen/Qwen4-8B",
    "moonshotai/Kimi-K3",
    "zai-org/GLM-6",
    "someone-new/Mystery-1",
    "Qwen/Qwen4-Embedding-8B",
  ],
};
const group = (id: keyof typeof LISTS, extra = {}) => ({
  id: `workflow-picker-${id}`,
  authMode: "api_key",
  apiBase: `http://127.0.0.1:${(Zotero.Server as any).port}/workflow-picker/${id}/v1`,
  apiKey: "workflow-placeholder",
  providerProtocol: "openai_chat_compat",
  presetIdOverride: id,
  models: [],
  ...extra,
});

async function waitFor(
  check: () => boolean,
  message: string,
  state = () => "",
): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), `${message} ${check() ? "" : state()}`);
}

describe("workflow: model picker filled by a key alone", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let win: any;
  let root: Document;
  let previous: Map<string, unknown>;
  const settings: Record<string, string> = {
    modelProviderGroups: "",
    lastUsedModelEntryId: "",
    recentModelEntryIds: "",
    conversationSystem: "upstream",
  };
  const DOUBLE_CLICK_USED = PREFIX + "modelPickerDoubleClickUsed";
  const endpoints = Object.keys(LISTS).map(
    (id) => `/workflow-picker/${id}/v1/models`,
  );

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    Object.keys(LISTS).forEach((id, index) => {
      const Endpoint = function () {} as any;
      Endpoint.prototype = {
        supportedMethods: ["GET"],
        allowRequestsFromUnsafeWebContent: true,
        // Zotero reads the number of arguments to pick how to answer.
        init: (_request: unknown) => [
          200,
          "application/json",
          JSON.stringify({ data: LISTS[id].map((id) => ({ id })) }),
        ],
      };
      Zotero.Server.Endpoints[endpoints[index]] = Endpoint;
    });
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    settings.modelProviderGroups = JSON.stringify([
      group("deepseek"),
      group("siliconflow"),
    ]);
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    Zotero.Prefs.clear(DOUBLE_CLICK_USED, true);
    fixture = await api.createPaperWithPdfFixture({
      title: "Key alone",
      pdfTitle: "Key alone PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.resizeStandaloneWindow(900, 760);
    win = (Zotero as any).LLMForZotero.data.standaloneWindow;
    root = win.document;
  });

  afterEach(async function () {
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    for (const path of endpoints) delete Zotero.Server.Endpoints[path];
    Zotero.Prefs.clear(DOUBLE_CLICK_USED, true);
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else Zotero.Prefs.set(PREFIX + key, value as string, true);
    }
  });

  const button = () =>
    root.querySelector<HTMLButtonElement>("#llm-model-toggle")!;
  const menu = () => root.querySelector<HTMLElement>("#llm-model-menu")!;
  const rows = () =>
    Array.from(
      menu().querySelectorAll<HTMLButtonElement>(".llm-model-picker-row"),
    ) as HTMLButtonElement[];
  const names = () =>
    rows().map(
      (row) => row.querySelector(".llm-model-picker-name")!.textContent,
    );
  const row = (name: string) => rows()[names().indexOf(name)];
  const provider = (id: string) =>
    menu().querySelector<HTMLButtonElement>(`[data-picker-provider="${id}"]`)!;
  const search = () =>
    menu().querySelector<HTMLInputElement>("input[type=search]")!;
  const find = (text: string) => {
    search().value = text;
    search().dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  const open = async () => {
    button().click();
    await waitFor(
      () =>
        names().includes("deepseek-chat") &&
        Boolean(provider("workflow-picker-siliconflow")),
      "the lists of both providers fill the picker",
      () => menu().textContent || "",
    );
    await waitFor(
      () => !menu().querySelector("[data-revealing]"),
      "the card opens all the way",
    );
  };

  it("picks a listed model straight away and keeps it", async function () {
    await open();
    assert.notInclude(names(), "deepseek-embedding", "chat models only");
    assert.equal(
      menu().ownerDocument.activeElement,
      search(),
      "typing searches at once",
    );
    row("deepseek-chat").click();
    assert.equal(row("deepseek-chat").getAttribute("aria-pressed"), "true");
    await waitFor(
      () => (button().textContent || "").includes("deepseek-chat"),
      "the button names the pick",
    );
    button().click();
    await waitFor(
      () => button().getAttribute("aria-expanded") === "false",
      "the picker closes",
    );
    await open();
    assert.equal(row("deepseek-chat").getAttribute("aria-pressed"), "true");
  });

  it("saves the sidebar's pick, and shows it again after a restart of the panel", async function () {
    let panel = await api.renderPanelForItem(fixture.parentItemId);
    const show = () => {
      root = Zotero.getMainWindow().document.querySelector(
        `[data-workflow-panel-id="${panel.panelId}"]`,
      ) as any;
    };
    show();
    await open();
    row("deepseek-chat").click();
    assert.equal(
      Zotero.Prefs.get(PREFIX + "lastUsedModelEntryId", true),
      "workflow-picker-deepseek::model::deepseek-chat",
    );
    panel = await api.remountPanel(panel.panelId);
    show();
    await waitFor(
      () => button().dataset.modelLabel === "deepseek-chat",
      "the new panel names the saved pick",
      () => button().dataset.modelLabel || "",
    );
    await open();
    assert.equal(row("deepseek-chat").getAttribute("aria-pressed"), "true");
  });

  it("groups a provider that sells several makers' models", async function () {
    Zotero.Prefs.set(
      PREFIX + "modelProviderGroups",
      JSON.stringify([
        group("deepseek"),
        group("siliconflow"),
        {
          id: "workflow-picker-web",
          authMode: "webchat",
          apiBase: "",
          apiKey: "",
          models: [
            { id: "workflow-web-1", model: "chatgpt.com" },
            { id: "workflow-web-2", model: "chat.deepseek.com" },
          ],
        },
      ]),
      true,
    );
    await open();
    assert.includeMembers(
      names(),
      ["ChatGPTWebChat", "DeepSeekWebChat"],
      "WebChat's sites are not makers: they stay in the list",
    );
    const fold = rows().find(
      (row) => row.dataset.pickerRow === "provider:workflow-picker-siliconflow",
    )!;
    assert.match(fold.textContent || "", /8$/, "one line, with its count");
    fold.click();
    assert.equal(
      provider("workflow-picker-siliconflow").getAttribute("aria-pressed"),
      "true",
    );
    assert.deepEqual(names(), [
      "Qwen",
      "DeepSeek",
      "GLM",
      "Kimi",
      "Other makers",
    ]);
    row("DeepSeek").click();
    assert.deepEqual(names().slice(2, 4), ["DeepSeek-V4", "DeepSeek-V4Pro"]);
    row("DeepSeek-V4").click();
    assert.equal(button().dataset.modelLabel, "DeepSeek-V4");
    assert.equal(
      row("DeepSeek").getAttribute("aria-expanded"),
      "true",
      "the maker stays open after a pick",
    );
    row("Other makers").click();
    assert.include(
      names(),
      "Mystery-1someone-new",
      "an unknown owner is named",
    );
  });

  it("searches every provider and shows whose model it is", async function () {
    await open();
    find("v4 pro");
    assert.deepEqual(names(), ["DeepSeek-V4" + "SiliconFlow · Pro"]);
    find("nothing-like-this");
    assert.lengthOf(rows(), 0);
    menu().querySelector<HTMLButtonElement>(".llm-model-picker-clear")!.click();
    assert.equal(search().value, "");
    assert.include(names(), "deepseek-chat");
  });

  it("leaves out what the user hides, and keeps it in chats that use it", async function () {
    await open();
    row("deepseek-chat").click();
    Zotero.Prefs.set(
      PREFIX + "modelProviderGroups",
      JSON.stringify([
        group("deepseek", {
          modelVisibility: { "model:deepseek-chat": false },
        }),
        group("siliconflow", { modelVisibility: { "maker:Qwen": false } }),
      ]),
      true,
    );
    button().click();
    await waitFor(
      () => button().getAttribute("aria-expanded") === "false",
      "closed",
    );
    await Zotero.Promise.delay(300);
    button().click();
    await waitFor(() => names().includes("deepseek-reasoner"), "reopened");
    assert.notInclude(names(), "deepseek-chat");
    assert.include(button().textContent || "", "deepseek-chat");
    provider("workflow-picker-siliconflow").click();
    assert.notInclude(names(), "Qwen");
  });

  it("drags the effort level only most of the way to the next stop", async function () {
    await open();
    find("Kimi-K3");
    rows()[0].click();
    find("");
    await waitFor(() => effortStops(menu()).length > 2, "effort levels");
    const track = menu().querySelector<HTMLElement>(".llm-model-picker-track")!;
    const readout = () =>
      track.querySelector(".llm-model-picker-readout")!.textContent;
    const stops = effortStops(menu()).filter((stop) => !stop.matches("button"));
    const box = track.getBoundingClientRect();
    const step = box.width / stops.length;
    const pointer = (type: string, x: number) =>
      track.dispatchEvent(
        new win.PointerEvent(type, {
          bubbles: true,
          button: 0,
          isPrimary: true,
          pointerId: 1,
          clientX: x,
          clientY: box.top + 5,
        }),
      );
    pointer("pointerdown", box.left + step);
    pointer("pointerup", box.left + step);
    assert.isTrue(effortSelected(stops[0]), "a click takes the level under it");
    pointer("pointerdown", box.left + step);
    pointer("pointermove", box.left + step * 1.6);
    assert.equal(readout(), stops[0].dataset.effortLabel);
    pointer("pointerup", box.left + step * 1.6);
    assert.isTrue(effortSelected(stops[0]), "part of the way slides back");
    pointer("pointerdown", box.left + step);
    pointer("pointermove", box.left + step * 1.75);
    assert.equal(readout(), stops[1].dataset.effortLabel);
    pointer("pointerup", box.left + step * 1.75);
    assert.isTrue(effortSelected(stops[1]), "most of the way takes it");
    // Each level owns the stretch its fill adds, up to its right end.
    pointer("pointerdown", box.left + step * 2.4);
    pointer("pointerup", box.left + step * 2.4);
    assert.isTrue(effortSelected(stops[2]), "a click on a level's name");
  });

  it("keeps the picker open on one click, and closes it on a double-click", async function () {
    const hint = () => menu().querySelector(".llm-model-picker-hint");
    const used = () => Zotero.Prefs.get(DOUBLE_CLICK_USED, true);
    const isOpen = () => button().getAttribute("aria-expanded") === "true";
    await open();
    assert.isNull(hint(), "nothing to explain before a pick");
    row("deepseek-chat").click();
    assert.isTrue(isOpen(), "one click picks and stays");
    assert.equal(hint()?.textContent, "Double-click to close");
    assert.isTrue(
      search().parentElement!.contains(hint()),
      "the hint sits in the search row",
    );
    // Another model at once is a new pick, not the end of a double-click.
    row("deepseek-reasoner").click();
    assert.isTrue(isOpen(), "two models in a row stay open");
    assert.equal(button().dataset.modelLabel, "deepseek-reasoner");
    await Zotero.Promise.delay(500);
    row("deepseek-reasoner").click();
    assert.isTrue(isOpen(), "two slow clicks are two picks");
    assert.isNotTrue(used());

    // The pick redraws the rows: the second click meets a new button.
    find("Kimi-K3");
    rows()[0].click();
    rows()[0].click();
    await waitFor(() => !isOpen(), "a double-click closes the picker");
    assert.include(button().dataset.modelLabel, "Kimi-K3");
    assert.isTrue(used(), "the hint has done its job");
    await waitFor(
      () => menu().style.display === "none",
      "the card returns to its button",
    );

    await open();
    row("deepseek-chat").click();
    assert.isNull(hint(), "no hint once a double-click was used");
    find("Kimi-K3");
    rows()[0].click();
    find("");
    await waitFor(() => effortStops(menu()).length > 2, "effort levels");
    const track = menu().querySelector<HTMLElement>(".llm-model-picker-track")!;
    const stops = effortStops(menu()).filter((stop) => !stop.matches("button"));
    const box = track.getBoundingClientRect();
    const x = box.left + (box.width / stops.length) * 1.5;
    const press = (at: number) => {
      for (const type of ["pointerdown", "pointerup"])
        track.dispatchEvent(
          new win.PointerEvent(type, {
            bubbles: true,
            button: 0,
            isPrimary: true,
            pointerId: 1,
            clientX: at,
            clientY: box.top + 5,
          }),
        );
    };
    press(x);
    assert.isTrue(isOpen(), "one click on the bar sets the level and stays");
    assert.isTrue(effortSelected(stops[1]));
    press(x + 40);
    assert.isTrue(isOpen(), "a click elsewhere on the bar is another pick");
    press(x + 40);
    await waitFor(() => !isOpen(), "a double-click on the bar closes");
  });

  it("moves a provider when its icon is dragged, and keeps the order", async function () {
    const DEEPSEEK = "workflow-picker-deepseek";
    const SILICONFLOW = "workflow-picker-siliconflow";
    const rail = () =>
      (
        Array.from(
          menu().querySelectorAll<HTMLElement>("[data-picker-movable]"),
        ) as HTMLElement[]
      ).map((icon) => icon.dataset.pickerProvider);
    const saved = () =>
      JSON.parse(
        Zotero.Prefs.get(PREFIX + "modelProviderGroups", true) as string,
      ).map((group: { id: string }) => group.id);
    const pointer = (icon: HTMLElement, type: string, y: number) =>
      icon.dispatchEvent(
        new win.PointerEvent(type, {
          bubbles: true,
          button: 0,
          isPrimary: true,
          pointerId: 1,
          clientX: icon.getBoundingClientRect().left + 5,
          clientY: y,
        }),
      );
    await open();
    assert.deepEqual(rail(), [DEEPSEEK, SILICONFLOW]);
    const top = provider(DEEPSEEK).getBoundingClientRect();
    const icon = provider(SILICONFLOW);
    const from = icon.getBoundingClientRect();
    const start = from.top + from.height / 2;

    // A press that barely moves is still a click.
    pointer(icon, "pointerdown", start);
    pointer(icon, "pointermove", start - 2);
    pointer(icon, "pointerup", start - 2);
    icon.click();
    assert.deepEqual(saved(), [DEEPSEEK, SILICONFLOW]);
    assert.equal(icon.getAttribute("aria-pressed"), "true");

    pointer(icon, "pointerdown", start);
    pointer(icon, "pointermove", top.top + top.height / 2);
    assert.include(
      provider(DEEPSEEK).style.transform,
      "translateY",
      "the other icon makes room",
    );
    pointer(icon, "pointerup", top.top + top.height / 2);
    // The click a real release sends must not open the provider again.
    provider(DEEPSEEK).click();
    icon.click();
    assert.equal(provider(DEEPSEEK).getAttribute("aria-pressed"), "true");
    assert.deepEqual(saved(), [SILICONFLOW, DEEPSEEK]);
    await waitFor(
      () => rail().join() === [SILICONFLOW, DEEPSEEK].join(),
      "the column shows the new order",
    );
    assert.equal(provider(DEEPSEEK).style.transform, "");

    provider(SILICONFLOW).dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "ArrowDown",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.deepEqual(saved(), [DEEPSEEK, SILICONFLOW], "Alt and an arrow");

    button().click();
    await waitFor(() => menu().style.display === "none", "the picker closes");
    await open();
    assert.deepEqual(rail(), [DEEPSEEK, SILICONFLOW], "kept after reopening");
  });

  it("keeps its own width above a chat box of any width", async function () {
    const measure = async (width: number) => {
      await api.resizeStandaloneWindow(width, 760);
      await open();
      const card = menu().getBoundingClientRect();
      const box = root
        .querySelector<HTMLElement>(".llm-input-section")!
        .getBoundingClientRect();
      button().click();
      await waitFor(
        () => win.getComputedStyle(menu()).display === "none",
        "the picker closes",
      );
      return { card, box };
    };
    const own = (await measure(1100)).card.width;
    const seen: number[] = [];
    for (const width of [520, 600, 680, 760, 900]) {
      const { card, box } = await measure(width);
      seen.push(Math.round(box.width));
      assert.closeTo(
        card.width,
        Math.min(own, box.width),
        1,
        `the picker keeps its width above a ${Math.round(box.width)}px chat box`,
      );
      assert.closeTo(
        card.left,
        box.left,
        1,
        "it starts at the box's left edge",
      );
    }
    assert.isTrue(
      seen.some((width) => width > own + 20 && width <= own * 1.6),
      `a chat box a little wider than the picker (${own}) was tried: ${seen}`,
    );
  });

  it("resizes from its handle, and keeps the height and the controls' place", async function () {
    await open();
    row("deepseek-chat").click();
    const card = () => menu().getBoundingClientRect();
    const grip = menu().querySelector<HTMLElement>(".llm-model-grip")!;
    const list = menu().querySelector<HTMLElement>(".llm-model-menu-list")!;
    const footer = () =>
      menu()
        .querySelector("[data-model-menu-subagent]")!
        .getBoundingClientRect().top;
    const press = (key: string, target: HTMLElement = grip) =>
      target.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    const before = card();
    const place = footer();
    const listHeight = list.clientHeight;
    assert.isAtLeast(before.height, 300);
    press("End");
    assert.isAbove(card().height, before.height);
    assert.isAbove(list.clientHeight, listHeight);
    assert.isAtLeast(card().top, 0);
    assert.closeTo(card().bottom, before.bottom, 1);
    assert.closeTo(footer(), place, 1);
    press("Home");
    const small = card().height;
    assert.isAtMost(small, before.height);
    press("ArrowUp");
    assert.closeTo(card().height, small + 16, 1);
    const kept = card().height;

    // Search, pick with Enter, and close, all from the keyboard.
    find("reasoner");
    assert.closeTo(
      card().height,
      kept,
      1,
      "a short result keeps the card's size",
    );
    press("Enter", search());
    assert.equal(button().dataset.modelLabel, "deepseek-reasoner");
    if (search().value) press("Escape", search());
    press("Escape", search());
    await waitFor(
      () => button().getAttribute("aria-expanded") === "false",
      "Escape closes the picker",
    );
    await open();
    assert.closeTo(card().height, kept, 1, "the height is remembered");
    press("Enter", menu().querySelector<HTMLElement>(".llm-model-grip")!);
    assert.isAbove(
      Math.abs(card().height - kept),
      1,
      "Enter returns to the height its content asks for",
    );
  });
});
