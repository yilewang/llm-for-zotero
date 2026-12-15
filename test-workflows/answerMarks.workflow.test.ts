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
        "Repeated phrase. Only mark the second Repeated phrase.",
      );
      const bubble = () =>
        q(
          '[data-message-timestamp="' +
            turn.assistantTimestamp +
            '"] .llm-bubble.assistant',
        )!;
      const trigger = async (node: Node, offset: number) => {
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + "Repeated phrase".length);
        const sel = win.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        bubble().dispatchEvent(
          new win.MouseEvent("mouseup", { bubbles: true, button: 0 }),
        );
        const action = () =>
          q(
            ".llm-assistant-selection-popup.is-visible .llm-selection-highlight",
          );
        await wait(
          () => Boolean(action()?.getBoundingClientRect().width),
          "selectable highlight",
        );
        action()!.click();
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
      await trigger(mark()!.firstChild!, 0);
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
        "SELECT record_id FROM llm_for_zotero_reader_records WHERE conversation_key=? AND message_time=?",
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
