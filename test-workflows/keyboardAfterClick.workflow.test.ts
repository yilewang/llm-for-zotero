import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import {
  clickWithRealMouse,
  pressRealEscape,
  pressRealKey,
} from "./helpers/realKeys";

/**
 * Keys keep working after a mouse click has left the keyboard somewhere the
 * handler was not listening: the + menu's arrow keys, and Escape on a review
 * card. Both use the system's own mouse and keys, so a key that would go
 * elsewhere for a person goes elsewhere here too.
 */

async function until<T>(
  read: () => T,
  message: string,
  timeoutMs = 5000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value as NonNullable<T>;
    await Zotero.Promise.delay(40);
  }
  return assert.fail(message);
}

describe("workflow: keys work after a mouse click", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  const chat = () => (Zotero as any).LLMForZotero.data.standaloneWindow as any;
  const clearFocus = (win: Window) =>
    (globalThis as any).Services.focus.clearFocus(win);

  /** A review card as the chat draws one; cancelling removes it. */
  const addReviewCard = (chatBox: Element, id: string): HTMLElement => {
    const card = chatBox.ownerDocument!.createElement("div");
    card.className = "llm-agent-hitl-card";
    card.dataset.requestId = id;
    card.textContent = "Review";
    chatBox.appendChild(card);
    return card;
  };

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Keys paper",
      pdfTitle: "Keys PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.seedStandaloneConversation([
      { role: "user", text: "A question." },
      { role: "assistant", text: "An answer." },
    ]);
  });

  after(async function () {
    await api.closeStandalone();
    await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("the + menu takes the arrow keys when its button was clicked", async function () {
    const win = chat();
    const doc = win.document as Document;
    win.focus();
    // The keyboard starts in no control, as after a click on the chat.
    clearFocus(win);
    clickWithRealMouse(doc.querySelector("#llm-upload-file")!);
    const selected = () =>
      doc.querySelector('.llm-action-picker-item[aria-selected="true"]');
    const first = await until(selected, "the menu opens with a row picked");
    pressRealKey("ArrowDown", { keyCode: 40 });
    await until(
      () => selected() && selected() !== first,
      "Arrow Down moves to the next row",
      1000,
    );
    pressRealEscape();
    await until(() => !selected(), "Escape closes the menu", 1000);
  });

  for (const place of ["in no control", "on a history row"]) {
    it(`Escape cancels a review card with the keyboard ${place}`, async function () {
      const win = chat();
      const doc = win.document as Document;
      win.focus();
      const card = addReviewCard(doc.querySelector("#llm-chat-box")!, place);
      if (place === "in no control") clearFocus(win);
      else clickWithRealMouse(doc.querySelector(".llm-standalone-conv-item")!);
      await Zotero.Promise.delay(150);
      assert.isFalse(
        doc.querySelector("#llm-main")!.contains(doc.activeElement),
        "the keyboard is outside the chat panel",
      );
      pressRealEscape();
      await until(() => !card.isConnected, "Escape cancels the card", 1000);
    });
  }

  it("Escape closes an open menu before it cancels the review card", async function () {
    const win = chat();
    const doc = win.document as Document;
    win.focus();
    const card = addReviewCard(doc.querySelector("#llm-chat-box")!, "menu");
    clickWithRealMouse(doc.querySelector("#llm-model-toggle")!);
    const picker = () =>
      Array.from(doc.querySelectorAll(".llm-model-picker-row")).some(
        (row) => (row as Element).getBoundingClientRect().height > 0,
      );
    await until(picker, "the model menu opens");
    pressRealEscape();
    await until(() => !picker(), "Escape closes the menu", 1000);
    assert.isTrue(card.isConnected, "the card is still there");
    pressRealEscape();
    await until(() => !card.isConnected, "the next Escape cancels it", 1000);
  });

  it("in a Zotero window, Escape outside the chat panel leaves the review card", async function () {
    const main = Zotero.getMainWindow() as any;
    const doc = main.document as Document;
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const body = doc.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    const card = addReviewCard(body.querySelector("#llm-chat-box")!, "zotero");
    main.focus();
    clearFocus(main);
    pressRealEscape();
    await Zotero.Promise.delay(300);
    assert.isTrue(card.isConnected, "Escape in Zotero is Zotero's");
    (body.querySelector("#llm-input") as HTMLElement).focus();
    pressRealEscape();
    await until(
      () => !card.isConnected,
      "Escape in the panel cancels the card",
      1000,
    );
  });
});
