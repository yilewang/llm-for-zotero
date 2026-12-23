import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

const QUOTES = Array.from({ length: 40 }, (_, n) => `Quoted sentence ${n}.`);

describe("workflow: quote list in the side pane", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({ title: "Many quotes" });
  });

  afterEach(async function () {
    if (fixture) await api.cleanupFixture(fixture);
    await api.reset();
  });

  async function mount(heightPx: number) {
    const { panelId } = await api.renderPanelForItem(fixture.parentItemId);
    const host = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panelId}"]`,
    ) as HTMLElement;
    host.style.width = "320px";
    const setHeight = async (px: number) => {
      host.style.height = `${px}px`;
      await Zotero.Promise.delay(150);
    };
    await setHeight(heightPx);
    const find = (selector: string) =>
      host.querySelector(selector) as HTMLElement;
    const list = find("#llm-context-previews");
    // In the Independent pane the chat gives way so the panel fits the pane.
    find(".llm-chat-shell").style.cssText +=
      "flex: 1 1 0; height: auto; min-height: 80px; max-height: none;";
    return {
      panelId,
      setHeight,
      list,
      box: (selector: string) => find(selector).getBoundingClientRect(),
      chips: () =>
        Array.from(
          list.querySelectorAll(".llm-selected-context[data-context-index]"),
        ) as HTMLElement[],
      inView: (chip: HTMLElement) => {
        const row = chip
          .querySelector(".llm-selected-context-header")!
          .getBoundingClientRect();
        const view = list.getBoundingClientRect();
        return row.top >= view.top - 1 && row.bottom <= view.bottom + 1;
      },
    };
  }

  it("stops at a third of the pane, scrolls, and keeps the message box in view", async function () {
    const pane = await mount(620);
    await api.seedPanelTextContexts(pane.panelId, QUOTES);
    for (const height of [620, 900]) {
      await pane.setHeight(height);
      const panel = pane.box("#llm-main");
      const listHeight = pane.list.getBoundingClientRect().height;
      assert.closeTo(listHeight, panel.height / 3, 2, `list at ${height}px`);
      assert.isAbove(pane.list.scrollHeight, listHeight, "the list scrolls");
      assert.isAtMost(
        pane.box("#llm-send").bottom,
        panel.bottom,
        `Send button at ${height}px`,
      );
    }
  });

  it("takes only the height a few quotes need", async function () {
    const pane = await mount(620);
    await api.seedPanelTextContexts(pane.panelId, QUOTES.slice(0, 2));
    await Zotero.Promise.delay(150);
    assert.isAtMost(pane.list.scrollHeight, pane.list.clientHeight + 1);
    assert.isBelow(pane.list.clientHeight, pane.box("#llm-main").height / 3);
  });

  it("shows the newest quote after one is added, and stays put after one is removed", async function () {
    const pane = await mount(620);
    await api.seedPanelTextContexts(pane.panelId, QUOTES.slice(0, 30));
    pane.list.scrollTop = 0;
    await api.seedPanelTextContexts(pane.panelId, ["One more quote."]);
    await Zotero.Promise.delay(150);
    const chips = pane.chips();
    assert.lengthOf(chips, 31);
    assert.isTrue(pane.inView(chips[30]), "the newest quote is in view");

    pane.list.scrollTop = 200;
    const before = pane.list.scrollTop;
    assert.equal(before, 200, "the list can scroll");
    (
      chips[12].querySelector(".llm-selected-context-clear") as HTMLElement
    ).click();
    await Zotero.Promise.delay(300);
    assert.lengthOf(pane.chips(), 30);
    assert.closeTo(pane.list.scrollTop, before, 1, "scroll after a removal");
  });
});
