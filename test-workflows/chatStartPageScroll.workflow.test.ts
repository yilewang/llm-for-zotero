import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { typeAndSend } from "./helpers/sharedConversationStream";

describe("workflow: scrolling a new paper chat", function () {
  this.timeout(60000);

  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | undefined;
  let root: HTMLElement;
  let box: HTMLDivElement;
  const bottom = () => box.scrollHeight - box.clientHeight;
  const settle = () => Zotero.Promise.delay(300);

  async function scrollTo(top: number) {
    box.scrollTop = top;
    box.dispatchEvent(new box.ownerDocument.defaultView!.Event("scroll"));
    // The jump happens on a later frame, after the scroll event.
    await settle();
    assert.closeTo(box.scrollTop, top, 1, "the chat stays where scrolled");
  }

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    fixture = await api.createPaperWithPdfFixture({
      title: "Start page scrolling",
      pages: ["Disposable paper for a new chat."],
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    root = Zotero.getMainWindow().document.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    box = root.querySelector<HTMLDivElement>("#llm-chat-box")!;
    box.style.height = box.style.minHeight = box.style.maxHeight = "260px";
    await settle();
    assert.exists(box.querySelector(".llm-start-page-tip:last-child"));
    assert.isAbove(box.clientHeight, 0);
    assert.isAbove(bottom(), 20, "the start page overflows the chat box");
    assert.equal(box.scrollTop, 0, "the start page opens at the title");
  });

  afterEach(async function () {
    root?.querySelector<HTMLButtonElement>('[data-kind="cancel"]')?.click();
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    fixture = undefined;
  });

  it("stays at the last tip when the reader scrolls to the bottom", async function () {
    await scrollTo(bottom());
  });

  it("opens /discover_related at the top and lets the reader scroll to the last result", async function () {
    await scrollTo(bottom() / 2);
    const count = 20;
    const agent = (Zotero as any).LLMForZotero.api.agent as ReturnType<
      typeof import("../src/agent").getAgentApi
    >;
    const search = agent.getToolDefinition("literature_search")!;
    agent.registerTool({
      ...search,
      execute: async ({ mode }: { mode: string }) => ({
        results: Array.from({ length: count }, (_, i) => ({
          title: `${mode} candidate ${i + 1}`,
          doi: `10.1000/${mode}-${i + 1}`,
          year: 2024,
        })),
      }),
    });
    try {
      typeAndSend(root, "/discover_related");
      const rows = () =>
        box.querySelectorAll<HTMLInputElement>(
          ".llm-search-results-list input[type=checkbox]",
        );
      const deadline = Date.now() + 10000;
      while (rows().length < count && Date.now() < deadline)
        await Zotero.Promise.delay(50);
      await settle();
      assert.lengthOf(rows(), count);
      const openedAt = box.scrollTop;
      const end = bottom();
      assert.isAbove(end, box.clientHeight, "the results span several screens");
      await scrollTo(end);
      assert.equal(openedAt, 0, "the card starts at the first result");

      const last = () => rows()[count - 1];
      const checked = last().checked;
      last().click();
      await settle();
      assert.equal(last().checked, !checked);
      assert.closeTo(box.scrollTop, end, 1, "toggling the last result");
    } finally {
      agent.registerTool(search);
    }
  });
});
