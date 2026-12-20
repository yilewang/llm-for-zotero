import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

const PREFIX = "extensions.zotero.llmforzotero.";
const MODEL: CodexAppServerModelCatalogEntry = {
  id: "gpt-workflow",
  model: "gpt-workflow",
  displayName: "gpt-workflow",
  description: "",
  hidden: false,
  supportedReasoningEfforts: ["high"],
  isDefault: false,
};

const SETTINGS: Record<string, string | boolean> = {
  enableCodexAppServerMode: true,
  conversationSystem: "codex",
  codexAppServerModel: MODEL.model,
  codexAppServerReasoning: "high",
  codexAppServerPath: "/workflow/codex",
  lastUsedRuntimeMode: "chat",
};

/**
 * A send changes only the end of the conversation. The chat keeps the
 * earlier turns it already drew, so a long chat does not redraw every answer
 * (and re-check every quote in it) for each new question; the turns whose
 * drawing does change still come out as a full redraw would draw them.
 */
describe("workflow: a send keeps the earlier turns it drew", function () {
  this.timeout(180_000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;
  const previous = new Map<string, unknown>();

  it("draws only the new turn and the one it changes", async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    api.configureCodexModelCatalogs([{ models: [MODEL] }]);
    for (const [key, value] of Object.entries(SETTINGS)) {
      previous.set(key, Zotero.Prefs.get(PREFIX + key, true));
      Zotero.Prefs.set(PREFIX + key, value, true);
    }
    const server = createFakeCodexAppServer({
      answers: [1, 2, 3].map(
        (n) =>
          `Answer ${n}: the cohort showed the effect “theta gamma coupling predicted recall” (Smith, 2020, p. 1).`,
      ),
    });
    await api.useCodexAppServerChildForTests(server.launch);
    fixture = await api.createPaperWithPdfFixture({
      title: "Kept turns",
      pages: ["Theta gamma coupling predicted recall in every condition."],
      creators: ["Smith"],
      date: "2020",
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const chatBox = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"] #llm-chat-box`,
    ) as HTMLElement;
    assert.exists(chatBox);
    const wrappers = () =>
      Array.from(
        chatBox.querySelectorAll(
          ":scope > .llm-message-wrapper[data-message-index]",
        ),
      ) as HTMLElement[];

    await sendTurn(panel.panelId, "Question 1", 60_000);
    await sendTurn(panel.panelId, "Question 2", 60_000);
    const drawn = wrappers();
    assert.deepEqual(
      drawn.map((wrapper) => wrapper.dataset.messageIndex),
      ["0", "1", "2", "3"],
    );

    // Mark the first answer after it has stopped being the latest one.
    // A later send must keep the mark itself as well as its wrapper.
    const doc = chatBox.ownerDocument;
    const win = doc.defaultView! as any;
    const bubble = drawn[1].querySelector(".llm-bubble.assistant")!;
    const walker = doc.createTreeWalker(bubble, 4);
    while (
      walker.nextNode() &&
      !walker.currentNode.textContent?.includes("cohort")
    ) {
      /* skip other text */
    }
    const text = walker.currentNode;
    const at = text.textContent!.indexOf("cohort");
    assert.isAtLeast(at, 0);
    const range = doc.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + "cohort".length);
    win.getSelection().removeAllRanges();
    win.getSelection().addRange(range);
    bubble.dispatchEvent(
      new win.MouseEvent("mouseup", { bubbles: true, button: 0 }),
    );
    const deadline = Date.now() + 5000;
    const blue = () =>
      chatBox
        .closest("#llm-main")!
        .querySelector<HTMLButtonElement>(
          '.llm-assistant-selection-popup.is-visible [data-color="blue"]',
        );
    while (!blue() && Date.now() < deadline) await Zotero.Promise.delay(30);
    blue()!.click();
    while (!bubble.querySelector(".llm-answer-mark") && Date.now() < deadline)
      await Zotero.Promise.delay(30);
    const highlight = bubble.querySelector(".llm-answer-mark");
    assert.equal(highlight?.textContent, "cohort");
    await sendTurn(panel.panelId, "Question 3", 60_000);
    const after = wrappers();
    assert.deepEqual(
      after.map((wrapper) => wrapper.dataset.messageIndex),
      ["0", "1", "2", "3", "4", "5"],
      "every message is drawn once, in order",
    );
    assert.strictEqual(
      after[1].querySelector(".llm-answer-mark"),
      highlight,
      "the mark was not repainted",
    );
    assert.include(after[5].textContent || "", "Answer 3");
    assert.include(after[4].textContent || "", "Question 3");
    for (const index of [0, 1, 2]) {
      assert.strictEqual(
        after[index],
        drawn[index],
        `message ${index} is kept, not drawn again`,
      );
    }
    // Only the latest answer offers Retry: the answer that was the latest
    // before is drawn again without it.
    for (const wrapper of after.slice(0, 5)) {
      assert.notExists(wrapper.querySelector(".llm-retry-latest"));
    }
    // Every finished prompt can be edited again once the turn has ended.
    for (const index of [0, 2, 4]) {
      const edit = after[index].querySelector<HTMLElement>(
        ".llm-message-action-edit",
      );
      if (edit) assert.isFalse(edit.hidden, `prompt ${index} is editable`);
    }
  });

  after(async function () {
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
});
