import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createSourcePopover } from "../src/modules/contextPanel/sourcePopover";
import { getReaderContextPanelForTab } from "../src/modules/contextPanel/readerPopupPanelRouting";
import { focusedDocument, pressRealEscape } from "./helpers/realKeys";

/**
 * Escape closes a pop-up box while the keyboard is somewhere else: on the PDF
 * page, or in the composer. (Menus are covered by menuEdgeAudit, and the
 * capture screen by screenshotEscape.)
 */

async function until<T>(
  read: () => T,
  message: string,
  timeoutMs = 10000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = read();
      if (value) return value as NonNullable<T>;
    } catch {
      // Not ready yet.
    }
    await Zotero.Promise.delay(40);
  }
  return assert.fail(message);
}

const shown = (el: Element | null | undefined) =>
  Boolean(el?.isConnected && el.getBoundingClientRect().height > 0);

describe("workflow: Escape closes a pop-up from anywhere", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  const chat = () => (Zotero as any).LLMForZotero.data.standaloneWindow as any;

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Escape paper",
      pdfTitle: "Escape PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.seedStandaloneConversation([
      { role: "user", text: "A question." },
      { role: "assistant", text: "An answer sentence to select." },
    ]);
  });

  after(async function () {
    await api.closeStandalone();
    await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("the PDF's Add Text box, with the keyboard on the page", async function () {
    const main = Zotero.getMainWindow() as any;
    const reader = (await Zotero.Reader.open(fixture.pdfAttachmentId, {
      pageIndex: 0,
    } as any)) as any;
    try {
      await reader._initPromise;
      await reader._waitForReader?.();
      const doc = reader._iframeWindow.document as Document;
      const page = await until(() => {
        const view = (doc.querySelector("iframe") as any)?.contentWindow;
        return view?.document.querySelector(".page canvas") ? view : null;
      }, "the PDF view loads");
      const host = doc.createElement("div");
      doc.body.appendChild(host);
      (Zotero.Reader as any).__llmSelectionTracking.handler({
        reader,
        doc,
        params: { annotation: { text: "text", position: { pageIndex: 0 } } },
        append: (node: Node | string) => host.append(node),
        type: "renderTextSelectionPopup",
      });
      const addText = Array.from(host.querySelectorAll("button")).find(
        (node) => (node as Element).textContent?.trim() === "Add Text",
      ) as HTMLButtonElement;
      addText.click();
      host.remove();
      const box = () =>
        doc.querySelector("[data-llm-reader-selection-prompt-editor]");
      await until(() => shown(box()), "the box opens");
      main.focus();
      reader._iframeWindow.focus();
      page.focus();
      await until(
        () => focusedDocument() === page.document,
        "the PDF page has the keyboard",
      );
      pressRealEscape();
      await until(() => !box(), "Escape closes the box", 1000);
    } finally {
      main.Zotero_Tabs.close(reader.tabID);
    }
  });

  it("the answer's question box, with the keyboard in no control", async function () {
    const win = chat();
    const doc = win.document as Document;
    win.focus();
    const selection = win.getSelection();
    // Closing the PDF redraws the chat, so take the answer that is there now.
    const select = () => {
      const paragraph = doc.querySelector(".llm-bubble.assistant p")!;
      const range = doc.createRange();
      range.selectNodeContents(paragraph);
      selection.removeAllRanges();
      selection.addRange(range);
      paragraph.dispatchEvent(
        new win.MouseEvent("mouseup", { bubbles: true, button: 0 }),
      );
    };
    let popup = null as Element | null;
    for (let attempt = 0; attempt < 20 && !popup; attempt += 1) {
      select();
      await Zotero.Promise.delay(200);
      popup = doc.querySelector(".llm-assistant-selection-popup.is-visible");
    }
    if (!popup) return assert.fail("the selection pop-up opens");
    (
      Array.from(popup.querySelectorAll("button")).find((node) =>
        /Quote/.test((node as Element).textContent || ""),
      ) as HTMLButtonElement
    ).click();
    await until(() => shown(popup!.querySelector("textarea")), "the box opens");
    (globalThis as any).Services.focus.clearFocus(win);
    pressRealEscape();
    await until(
      () => !popup!.classList.contains("is-visible"),
      "Escape closes the box",
      1000,
    );
    selection.removeAllRanges();
  });

  it("an answer's source card, with the keyboard in the composer", async function () {
    const win = chat();
    const doc = win.document as Document;
    const mark = createSourcePopover(doc, {
      label: "Sources",
      icon: doc.createElement("span"),
      populate: (card) => {
        card.textContent = "A passage";
      },
    });
    doc.querySelector(".llm-bubble.assistant")!.append(mark);
    try {
      win.focus();
      const input = doc.querySelector("#llm-input") as HTMLTextAreaElement;
      input.focus();
      mark.dispatchEvent(new win.MouseEvent("mouseenter"));
      const card = await until(
        () => doc.querySelector(".llm-web-source-popover-visible"),
        "the card opens",
      );
      pressRealEscape();
      await until(() => !card.isConnected, "Escape closes the card", 1000);
      assert.equal(doc.activeElement, input, "the keyboard stays where it was");
    } finally {
      mark.remove();
    }
  });

  it("leaves Escape alone while the open menu is in another tab's panel", async function () {
    const main = Zotero.getMainWindow() as any;
    const doc = main.document as Document;
    const reader = (await Zotero.Reader.open(fixture.pdfAttachmentId, {
      pageIndex: 0,
    } as any)) as any;
    try {
      await reader._initPromise;
      const menu = await until(() => {
        const panel = getReaderContextPanelForTab(doc, reader.tabID);
        const button = panel?.querySelector("#llm-model-toggle") as any;
        const found = panel?.querySelector("#llm-model-menu");
        if (!button || !found) return null;
        if (!found.classList.contains("llm-model-menu-open")) button.click();
        return found.classList.contains("llm-model-menu-open") ? found : null;
      }, "the reader panel's model menu opens");
      main.Zotero_Tabs.select("zotero-pane");
      await until(
        () => !menu.checkVisibility({ visibilityProperty: true } as any),
        "the reader panel is hidden",
      );
      assert.isTrue(
        menu.classList.contains("llm-model-menu-open"),
        "the hidden menu is still open",
      );
      let reached = 0;
      const count = () => (reached += 1);
      doc.addEventListener("keydown", count);
      main.focus();
      (doc.querySelector("#item-tree-main-default") as HTMLElement).focus();
      pressRealEscape();
      await Zotero.Promise.delay(100);
      doc.removeEventListener("keydown", count);
      assert.equal(reached, 1, "Escape reaches the library");
    } finally {
      main.Zotero_Tabs.close(reader.tabID);
    }
  });
});
