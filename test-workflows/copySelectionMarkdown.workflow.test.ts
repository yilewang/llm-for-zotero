import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { usePlainChatMode } from "./helpers/plainChatMode";

describe("workflow: copy part of a reply as Markdown", function () {
  usePlainChatMode();
  this.timeout(40000);
  it("keeps the original math and emphasis, excludes other text and leaves the composer alone", async function () {
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Selection fixture",
    });
    const win = Zotero.getMainWindow() as any;
    const doc = win.document as Document;
    const nav = win.navigator;
    const original = Object.getOwnPropertyDescriptor(nav, "clipboard");
    let copied = "";
    try {
      // Never touch the user's system clipboard.
      Object.defineProperty(nav, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copied = text;
          },
        },
      });
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const answer =
        "Do not copy.\n\nStart **bold** and $x^2$ here.\n\n$$\ny=2x\n$$\n\nStop.\n\nAfter.";
      await api.seedPanelStoredTurn(panel.panelId, "A question", answer);
      const body = doc.querySelector<HTMLElement>(
        '[data-workflow-panel-id="' + panel.panelId + '"]',
      )!;
      const bubble = body.querySelector<HTMLElement>(".llm-bubble.assistant")!;
      const until = async (check: () => boolean, message: string) => {
        const deadline = Date.now() + 4000;
        while (!check() && Date.now() < deadline)
          await Zotero.Promise.delay(50);
        assert.isTrue(check(), message);
      };
      await until(
        () => bubble.querySelectorAll(".katex").length >= 2,
        "the formulae have rendered",
      );
      const paragraphs = Array.from(
        bubble.querySelectorAll("p"),
      ) as HTMLElement[];
      const start = paragraphs.find((p) => p.textContent?.startsWith("Start"))!;
      const stop = paragraphs.find((p) => p.textContent?.startsWith("Stop"))!;
      assert.isOk(start);
      assert.isOk(stop);
      const input = body.querySelector<HTMLTextAreaElement>("#llm-input")!;
      input.value = "Untouched draft";
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      const range = doc.createRange();
      range.setStart(start, 0);
      range.setEnd(stop, stop.childNodes.length);
      const selection = win.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      stop.dispatchEvent(
        new win.MouseEvent("mouseup", { button: 0, bubbles: true }),
      );
      const action = () =>
        body.querySelector<HTMLButtonElement>(
          ".llm-assistant-selection-popup.is-visible .llm-selection-copy-markdown",
        );
      await until(() => Boolean(action()), "selection popup appeared");
      action()!.click();
      await until(() => Boolean(copied), "selection reached the stub");
      assert.include(copied, "Start **bold** and $x^2$ here.");
      assert.match(copied, /\$\$\s*y=2x\s*\$\$/);
      assert.include(copied, "Stop.");
      assert.notInclude(copied, "Do not copy");
      assert.notInclude(copied, "After.");
      assert.equal(input.value, "Untouched draft");
      assert.isNull(action());
    } finally {
      win.getSelection()?.removeAllRanges();
      if (original) Object.defineProperty(nav, "clipboard", original);
      else delete nav.clipboard;
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });
});
