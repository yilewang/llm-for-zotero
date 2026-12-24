import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { getReaderContextPanelForTab } from "../src/modules/contextPanel/readerPopupPanelRouting";
import { focusedDocument, pressRealEscape } from "./helpers/realKeys";

/**
 * Escape cancels a screenshot whichever window has the keyboard. The capture
 * screen is drawn on the main Zotero window, while the key goes to the window
 * the user last clicked: the chat window, or the PDF's own frame.
 */

async function until(
  check: () => unknown,
  message: string,
  timeoutMs = 20000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (check()) return;
    } catch {
      // Not ready yet.
    }
    await Zotero.Promise.delay(50);
  }
  assert.fail(message);
}

type Place = "chat window" | "Zotero window" | "PDF";

describe("workflow: Escape cancels a screenshot from any window", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let reader: any;

  const main = () => Zotero.getMainWindow() as any;
  const chat = () => (Zotero as any).LLMForZotero.data.standaloneWindow as any;
  const overlays = () =>
    Array.from(
      main().document.querySelectorAll("#llm-screenshot-overlay"),
    ) as HTMLElement[];
  const pdfFrame = () =>
    reader._iframeWindow.document.querySelector("iframe") as any;

  const chatButton = () =>
    chat()?.document.querySelector("#llm-screenshot") as HTMLButtonElement;
  const sideButton = () =>
    getReaderContextPanelForTab(main().document, reader.tabID)?.querySelector(
      "#llm-screenshot",
    ) as HTMLButtonElement;

  async function focus(place: Place): Promise<void> {
    if (place === "chat window") {
      chat().focus();
      chat().document.querySelector("#llm-input").focus();
      await until(
        () => focusedDocument() === chat().document,
        "the chat window has the keyboard",
      );
      return;
    }
    main().focus();
    if (place === "PDF") {
      reader._iframeWindow.focus();
      pdfFrame().contentWindow.focus();
      await until(
        () => focusedDocument() === pdfFrame().contentDocument,
        "the PDF has the keyboard",
      );
      return;
    }
    main().document.activeElement?.blur?.();
    main().document.getElementById("zotero-title-bar")?.focus?.();
    (globalThis as any).Services.focus.clearFocus(main());
    await until(
      () => focusedDocument() === main().document,
      "the Zotero window has the keyboard",
    );
  }

  const starters = {
    "the chat window's button": () => chatButton().click(),
    "the side pane's button": () => sideButton().click(),
    "the shortcut": () =>
      main()
        .document.getElementById("llmforzotero-shortcuts-keyset-screenshotAsk")
        .dispatchEvent(new (main().Event)("command")),
    "the selection pop-up": () => {
      const doc = reader._iframeWindow.document as Document;
      const host = doc.createElement("div");
      doc.body.appendChild(host);
      (Zotero.Reader as any).__llmSelectionTracking.handler({
        reader,
        doc,
        params: { annotation: { text: "text", position: { pageIndex: 0 } } },
        append: (node: Node | string) => host.append(node),
        type: "renderTextSelectionPopup",
      });
      (
        host.querySelector(
          "[data-llm-screenshot-ask-button]",
        ) as HTMLButtonElement
      ).click();
      host.remove();
    },
  };

  async function start(starter: keyof typeof starters): Promise<void> {
    starters[starter]();
    await until(
      () => overlays().length === 1,
      `${starter} opens the capture screen`,
    );
  }

  /** Presses the mouse on the capture screen and moves it, without release. */
  async function beginDrag(): Promise<void> {
    await Zotero.Promise.delay(250);
    const utils = main().windowUtils;
    utils.sendMouseEvent("mousedown", 300, 300, 0, 1, 0);
    utils.sendMouseEvent("mousemove", 420, 400, 0, 1, 0);
    assert.include(
      Array.from(overlays()[0].children).map(
        (node) => (node as HTMLElement).style.width,
      ),
      "120px",
      "the drag draws its box",
    );
  }

  async function checkEscape(
    starter: keyof typeof starters,
    place: Place,
    dragging: boolean,
  ): Promise<string | null> {
    await focus(place);
    await start(starter);
    if (dragging) await beginDrag();
    pressRealEscape();
    await Zotero.Promise.delay(50);
    const left = overlays().length;
    if (dragging)
      main().windowUtils.sendMouseEvent("mouseup", 420, 400, 0, 1, 0);
    for (const overlay of overlays()) overlay.querySelector("button")!.click();
    await until(() => !overlays().length, "the capture screen can be closed");
    return left
      ? `${starter}, keyboard in the ${place}${dragging ? ", during the drag" : ""}`
      : null;
  }

  async function checkAll(
    names: Array<keyof typeof starters>,
    places: Place[],
  ): Promise<void> {
    const stuck: string[] = [];
    for (const name of names) {
      for (const place of places) {
        for (const dragging of [false, true]) {
          const problem = await checkEscape(name, place, dragging);
          if (problem) stuck.push(problem);
        }
      }
    }
    assert.deepEqual(stuck, [], "Escape left the capture screen up");
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Screenshot Escape paper",
      pdfTitle: "Screenshot Escape PDF",
    });
    reader = await Zotero.Reader.open(fixture.pdfAttachmentId, {
      pageIndex: 0,
    } as any);
    await reader._initPromise;
    await reader._waitForReader?.();
    await until(() => pdfFrame()?.contentDocument?.body, "the PDF view loads");
  });

  after(async function () {
    await api.closeStandalone();
    main().Zotero_Tabs.close(reader.tabID);
    await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("from the PDF tab and the side pane", async function () {
    main().Zotero_Tabs.select(reader.tabID);
    await until(() => {
      const details = getReaderContextPanelForTab(
        main().document,
        reader.tabID,
      ) as any;
      const section = details?.querySelector(".llm-dedicated-chat-pane");
      if (!section) return false;
      if (sideButton() && !sideButton().disabled) return true;
      (
        details.sidenav?.querySelector(
          `[data-pane="${section.dataset.pane}"]`,
        ) as HTMLElement | null
      )?.dispatchEvent(new (main().MouseEvent)("click", { bubbles: true }));
      return false;
    }, "the side pane's screenshot button is ready");
    await checkAll(
      ["the side pane's button", "the shortcut", "the selection pop-up"],
      ["Zotero window", "PDF"],
    );
  });

  it("while the chat window is open", async function () {
    await api.openStandaloneForItem(fixture.parentItemId);
    main().Zotero_Tabs.select(reader.tabID);
    await until(
      () => chatButton() && !chatButton().disabled,
      "the chat window's screenshot button is ready",
    );
    await checkAll(
      ["the chat window's button", "the shortcut", "the selection pop-up"],
      ["chat window", "Zotero window", "PDF"],
    );
  });

  it("does nothing else in the chat window, and gives Escape back afterwards", async function () {
    const doc = chat().document as Document;
    const input = doc.querySelector("#llm-input") as HTMLTextAreaElement;
    input.value = "unfinished question";
    const chatBefore = doc.querySelector("#llm-chat-box")!.innerHTML;
    let seen = 0;
    const count = (event: KeyboardEvent) => {
      if (event.key === "Escape") seen += 1;
    };
    doc.addEventListener("keydown", count, true);
    try {
      await focus("chat window");
      await start("the chat window's button");
      pressRealEscape();
      await until(() => !overlays().length, "Escape cancels the screenshot");
      assert.equal(seen, 0, "the chat does not also act on that Escape");
      assert.equal(input.value, "unfinished question");
      assert.equal(doc.querySelector("#llm-chat-box")!.innerHTML, chatBefore);

      pressRealEscape();
      assert.equal(seen, 1, "the next Escape reaches the chat as usual");
    } finally {
      doc.removeEventListener("keydown", count, true);
      input.value = "";
    }
  });

  it("one Escape clears the screen after the button was pressed twice", async function () {
    await focus("chat window");
    chatButton().click();
    chatButton().click();
    await until(() => overlays().length > 0, "the capture screen opens");
    pressRealEscape();
    await until(() => !overlays().length, "one Escape clears it", 1000);
  });

  it("takes a screenshot right after a cancelled one", async function () {
    await focus("chat window");
    await start("the chat window's button");
    pressRealEscape();
    await until(() => !overlays().length, "Escape cancels the screenshot");
    await start("the chat window's button");
    await beginDrag();
    main().windowUtils.sendMouseEvent("mouseup", 420, 400, 0, 1, 0);
    await until(
      () => chat().document.querySelectorAll(".llm-preview-img").length === 1,
      "the new screenshot is added to the chat",
    );
  });
});
