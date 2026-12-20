import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { usePlainChatMode } from "./helpers/plainChatMode";

describe("workflow: answer highlights", function () {
  this.timeout(70000);
  usePlainChatMode();
  it("keeps the chosen occurrence across remounts, undo and final deletion", async function () {
    assert.include(
      Zotero.DataDirectory.dir.replace(/\\/g, "/"),
      ".scaffold/test/data",
    );
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Highlight test",
      pages: ["Fixture only."],
    });
    const win = Zotero.getMainWindow() as any;
    const doc = win.document as Document;
    const wait = async (check: () => boolean, label: string) => {
      const deadline = Date.now() + 4500;
      while (!check() && Date.now() < deadline) await Zotero.Promise.delay(35);
      assert.isTrue(check(), label);
    };
    try {
      let panel = await api.renderPanelForItem(fixture.parentItemId);
      const q = (selector: string) =>
        doc.querySelector<HTMLElement>(
          '[data-workflow-panel-id="' + panel.panelId + '"] ' + selector,
        );
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Earlier",
        "Repeated phrase.",
      );
      const turn = await api.seedPanelStoredTurn(
        panel.panelId,
        "Later",
        "Repeated phrase. Only mark the second Repeated phrase.\n\nA **short** formula $E=mc^2$ ends here.",
      );
      const bubble = () =>
        q(
          '[data-message-timestamp="' +
            turn.assistantTimestamp +
            '"] .llm-bubble.assistant',
        )!;
      const choose = async (range: Range, color: string, current?: string) => {
        // A remount restores scroll position on the first paint. Finish
        // that scroll before simulating a new selection (scroll hides it).
        await new Promise<void>((resolve) =>
          win.requestAnimationFrame(() =>
            win.requestAnimationFrame(() => resolve()),
          ),
        );
        const sel = win.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        bubble().dispatchEvent(
          new win.MouseEvent("mouseup", { bubbles: true, button: 0 }),
        );
        const popup = ".llm-assistant-selection-popup.is-visible ";
        const target =
          color === "remove"
            ? ".llm-highlight-remove"
            : `.llm-highlight-swatch[data-color="${color}"]`;
        await wait(
          () => Boolean(q(popup + target)?.getBoundingClientRect().width),
          `selectable highlight action: ${current || "new"} to ${color}`,
        );
        const bar = q(popup + ".llm-highlight-palette")!;
        assert.lengthOf(bar.querySelectorAll(".llm-highlight-swatch"), 8);
        assert.equal(
          bar.querySelector<HTMLElement>('[aria-pressed="true"]')?.dataset
            .color,
          current,
        );
        assert.equal(
          Boolean(
            q(popup + ".llm-highlight-remove")?.getBoundingClientRect().width,
          ),
          Boolean(current),
        );
        q(popup + target)!.click();
      };
      const trigger = async (
        node: Node,
        offset: number,
        color = "yellow",
        current?: string,
      ) => {
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + "Repeated phrase".length);
        await choose(range, color, current);
      };
      const mark = () => bubble()?.querySelector("mark.llm-answer-mark");
      const add = async () => {
        const p = bubble().querySelector("p")!;
        await trigger(
          p.firstChild!,
          p.textContent!.lastIndexOf("Repeated phrase"),
        );
        await wait(() => Boolean(mark()), "highlight drawn");
        assert.equal(mark()!.textContent, "Repeated phrase");
        assert.include(
          mark()!.previousSibling!.textContent,
          "Only mark the second",
        );
      };
      await add();
      panel = await api.remountPanel(panel.panelId);
      await wait(() => Boolean(mark()), "highlight restored");
      assert.equal(doc.querySelectorAll(".llm-answer-mark").length, 1);
      await trigger(mark()!.firstChild!, 0, "blue", "yellow");
      await wait(
        () => mark()?.getAttribute("data-llm-color") === "blue",
        "colour changed",
      );
      panel = await api.remountPanel(panel.panelId);
      await wait(
        () => mark()?.getAttribute("data-llm-color") === "blue",
        "colour restored",
      );
      // A plain click on a highlight, with nothing selected, opens the
      // pop-up on that whole highlight.
      win.getSelection().removeAllRanges();
      const markRect = mark()!.getBoundingClientRect();
      const clickX = markRect.left + 4;
      mark()!.dispatchEvent(
        new win.MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          clientX: clickX,
          clientY: markRect.top + markRect.height / 2,
        }),
      );
      const opened = ".llm-assistant-selection-popup.is-visible ";
      await wait(
        () =>
          Boolean(
            q(opened + ".llm-highlight-remove")?.getBoundingClientRect().width,
          ),
        "a click on a highlight opens its pop-up",
      );
      assert.equal(
        q(opened + '.llm-highlight-swatch[aria-pressed="true"]')?.dataset.color,
        "blue",
      );
      assert.equal(win.getSelection().toString(), "Repeated phrase");
      // Its arrow points at the clicked spot, not at an end of the highlight.
      const card = q(opened + ".llm-assistant-selection-actions")!;
      const arrowX =
        card.getBoundingClientRect().left +
        parseFloat(card.style.getPropertyValue("--llm-popup-arrow-x"));
      assert.closeTo(arrowX, clickX, 2);
      // The card never covers the highlight it was opened for.
      const cardRect = card.getBoundingClientRect();
      assert.isTrue(
        cardRect.bottom <= markRect.top || cardRect.top >= markRect.bottom,
        "pop-up clear of the highlight",
      );
      // Escape closes it and keeps the selection.
      for (const type of ["keydown", "keyup"]) {
        bubble().dispatchEvent(
          new win.KeyboardEvent(type, { key: "Escape", bubbles: true }),
        );
      }
      await wait(() => !q(opened), "Escape closes the pop-up");
      await Zotero.Promise.delay(60);
      assert.isNull(q(opened), "the key's release does not reopen it");
      assert.equal(win.getSelection().toString(), "Repeated phrase");
      win.getSelection().removeAllRanges();
      // The same response can have several colours. A formula is a single
      // object, never a set of wrappers inside KaTeX's layout.
      const math = () => bubble().querySelector<HTMLElement>(".katex")!;
      const formula = math();
      const mixed = doc.createRange();
      mixed.selectNodeContents(formula.closest("p")!);
      await choose(mixed, "green");
      await wait(() => math().dataset.llmColor === "green", "formula included");
      assert.strictEqual(math(), formula);
      assert.isNull(math().querySelector("mark"));
      assert.equal(mark()!.getAttribute("data-llm-color"), "blue");
      panel = await api.remountPanel(panel.panelId);
      await wait(
        () => math()?.dataset.llmColor === "green",
        "formula mark restored",
      );
      // Exercise the real copy handler without taking the user's clipboard.
      const paragraph = math().closest("p")!;
      const selected = doc.createRange();
      selected.selectNodeContents(paragraph);
      const selection = win.getSelection();
      selection.removeAllRanges();
      selection.addRange(selected);
      const clipboard = new win.DataTransfer();
      const copy = new win.Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copy, "clipboardData", { value: clipboard });
      paragraph.dispatchEvent(copy);
      assert.isTrue(copy.defaultPrevented);
      assert.equal(
        clipboard.getData("text/plain").split("E=mc^2").length,
        2,
        "a marked formula is copied exactly once",
      );
      assert.include(clipboard.getData("text/plain"), "ends here");
      assert.isNotEmpty(clipboard.getData("text/html"));

      // Extra context rendered before the mark can move it away from its
      // stored offset. Select part of the visible mark, across that shift.
      const prefix = doc.createTextNode(
        "More rendered text before this formula and its explanation. ",
      );
      paragraph.prepend(prefix);
      const inside = doc.createRange();
      inside.selectNodeContents(bubble().querySelector("strong mark")!);
      await choose(inside, "remove", "green");
      prefix.remove();
      await wait(
        () => !math().dataset.llmColor,
        "only that passage was cleared",
      );
      assert.equal(mark()!.getAttribute("data-llm-color"), "blue");
      await trigger(mark()!.firstChild!, 0, "remove", "blue");
      await wait(() => !mark(), "unhighlight");
      await add();
      await api.deletePanelTurn(
        panel.panelId,
        turn.userTimestamp,
        turn.assistantTimestamp,
      );
      await api.clickPanelUndo(panel.panelId);
      await wait(() => Boolean(mark()), "preserve on undo");
      await api.deletePanelTurn(
        panel.panelId,
        turn.userTimestamp,
        turn.assistantTimestamp,
      );
      await api.sweepPendingDeletionsAsRestart();
      const rows = await Zotero.DB.queryAsync(
        "SELECT answer_highlights_json FROM llm_for_zotero_chat_messages WHERE conversation_key=? AND timestamp=? AND role='assistant'",
        [turn.conversationKey, turn.assistantTimestamp],
      );
      assert.isEmpty(rows);
    } finally {
      win.getSelection()?.removeAllRanges();
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });
});
