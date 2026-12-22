import { assert } from "chai";
import { SHORTCUT_LISTS } from "../src/modules/contextPanel/prefHelpers";
import { shortcutsSyncSection } from "../src/modules/contextPanel/shortcutSync";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { usePlainChatMode } from "./helpers/plainChatMode";

// The composer is a bordered card, narrower than a wide chat. Its top edge
// hides and shows the prompt shortcuts. Paper chat's show until the user hides
// them; library chat has its own list, hidden until the user opens it.
describe("workflow: composer card and prompt shortcuts", function () {
  this.timeout(120000);
  const PREFIX = "extensions.zotero.llmforzotero.";
  const DARK_PREF = "ui.systemUsesDarkTheme";
  const CHANGED_PREFS = [
    "shortcutsHidden",
    "libraryShortcutsHidden",
    "panelFontScale",
    "sidebarChatShellHeight",
    ...Object.values(SHORTCUT_LISTS.paper.prefs),
    ...Object.values(SHORTCUT_LISTS.library.prefs),
  ];
  let api: WorkflowTestApi;
  let paper: Awaited<ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>>;
  let saved: unknown[] = [];

  const longAnswer = Array.from(
    { length: 30 },
    (_, i) =>
      `Paragraph ${i + 1}. A neural population can represent a stimulus through the pattern of activity across many neurons, and the reader scrolls through this text.`,
  ).join("\n\n");
  const settle = () => Zotero.Promise.delay(400);
  const rect = (node: Element) => node.getBoundingClientRect();

  async function until<T>(read: () => T | null | false, label: string) {
    const deadline = Date.now() + 8000;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
      await Zotero.Promise.delay(40);
    }
  }

  async function saveWindow(win: any, filename: string) {
    const canvas = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    );
    const scale = win.devicePixelRatio || 1;
    canvas.width = win.innerWidth * scale;
    canvas.height = win.innerHeight * scale;
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.drawWindow(win, 0, 0, win.innerWidth, win.innerHeight, "#ffffff");
    const binary = win.atob(canvas.toDataURL("image/png").split(",")[1]);
    await win.IOUtils.write(
      `${Zotero.DataDirectory.dir}/${filename}`,
      Uint8Array.from(binary, (char: string) => char.charCodeAt(0)),
    );
  }

  function parts(doc: Document | HTMLElement) {
    const main = doc.querySelector("#llm-main") as HTMLElement;
    return {
      main,
      chat: main.querySelector("#llm-chat-box") as HTMLElement,
      row: main.querySelector("#llm-shortcuts") as HTMLElement,
      composer: main.querySelector(
        ":scope > .llm-input-section",
      ) as HTMLElement,
      edge: main.querySelector(".llm-shortcut-edge") as HTMLButtonElement,
      input: main.querySelector("#llm-input") as HTMLTextAreaElement,
      status: main.querySelector(".llm-status-bar") as HTMLElement,
    };
  }

  const standaloneDoc = () =>
    (Zotero as any).LLMForZotero.data.standaloneWindow.document as Document;
  const chipLabels = (row: HTMLElement) =>
    Array.from(row.querySelectorAll(".llm-shortcut-btn")).map((chip) =>
      (chip as HTMLElement).textContent?.trim(),
    );

  async function openWindow(width: number, tab: "paper" | "open" = "paper") {
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab(tab);
    await api.resizeStandaloneWindow(width, 760);
    await api.seedStandaloneConversation([
      { role: "user", text: "Explain it in detail." },
      { role: "assistant", text: longAnswer },
    ]);
    await settle();
    const doc = standaloneDoc();
    await until(
      () => parts(doc).row.querySelector(".llm-shortcut-btn"),
      "the shortcut row",
    );
    return doc;
  }

  async function openPane(width: number, dark = false) {
    Zotero.getMainWindow().focus();
    const panel = await api.renderPanelForItem(paper.parentItemId);
    const doc = Zotero.getMainWindow().document;
    const body = doc.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    Object.assign(body.style, {
      position: "fixed",
      left: "20px",
      top: "0px",
      zIndex: "99999",
      width: `${width}px`,
      height: "560px",
      background: dark ? "#303030" : "#f2f2f2",
    });
    await api.seedPanelStoredTurn(panel.panelId, "Explain it.", longAnswer);
    await settle();
    await until(() => body.querySelector(".llm-shortcut-btn"), "the row");
    return { body, panelId: panel.panelId };
  }

  const shows = (row: HTMLElement) =>
    rect(row).height > 0 &&
    row.ownerDocument.defaultView!.getComputedStyle(row)!.visibility ===
      "visible";

  function rightClick(chip: Element) {
    const box = rect(chip);
    chip.dispatchEvent(
      new (chip.ownerDocument.defaultView as any).MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + 4,
        clientY: box.top + 4,
      }),
    );
  }

  function movePointer(target: Element, y: number) {
    const win = target.ownerDocument.defaultView as any;
    target.dispatchEvent(
      new win.PointerEvent("pointermove", {
        bubbles: true,
        clientX: rect(target).left + 40,
        clientY: y,
      }),
    );
  }

  beforeEach(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    saved = CHANGED_PREFS.map((key) => Zotero.Prefs.get(PREFIX + key, true));
    paper = await api.createPaperWithPdfFixture({
      title: "Composer card paper",
      pages: ["Disposable paper for the composer card."],
    });
  });

  afterEach(async function () {
    Services.prefs.clearUserPref(DARK_PREF);
    CHANGED_PREFS.forEach((key, index) => {
      if (saved[index] === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else Zotero.Prefs.set(PREFIX + key, saved[index] as string, true);
    });
    await api.closeStandalone();
    await api.reset();
    if (paper) await api.cleanupFixture(paper);
  });

  for (const dark of [false, true]) {
    const theme = dark ? "dark" : "light";
    it(`is a centred card, narrower than a wide chat, in the window (${theme})`, async function () {
      Services.prefs.setIntPref(DARK_PREF, dark ? 1 : 0);
      for (const width of [760, 1200, 1700]) {
        const doc = await openWindow(width);
        const win = doc.defaultView!;
        const { main, composer, row, status, chat } = parts(doc);
        const style = win.getComputedStyle(main)!;
        const column =
          rect(main).width -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight);
        // Both limits are for 100% text and grow half as fast as it does.
        const scale =
          (1 + Number(style.getPropertyValue("--llm-font-scale"))) / 2;
        const expected = Math.min(
          column - 24,
          Math.max(560 * scale, Math.min(860 * scale, column * 0.84)),
        );
        const label = `${theme} ${width}px (column ${column})`;
        assert.closeTo(rect(composer).width, expected, 1, label);
        assert.closeTo(
          rect(composer).left - rect(main).left,
          rect(main).right - rect(composer).right,
          1,
          `${label}: centred`,
        );
        for (const other of [row, status]) {
          assert.closeTo(rect(other).left, rect(composer).left, 1, label);
          assert.closeTo(rect(other).width, rect(composer).width, 1, label);
        }
        assert.isAtLeast(
          rect(status).top,
          rect(composer).bottom,
          `${label}: the status line is below the card`,
        );
        const card = win.getComputedStyle(composer)!;
        assert.equal(card.borderTopWidth, "1px", label);
        assert.notEqual(card.borderTopColor, "rgba(0, 0, 0, 0)", label);
        assert.notEqual(card.boxShadow, "none", label);
        const max = chat.scrollHeight - chat.clientHeight;
        chat.scrollTop = Math.round(max / 2);
        await settle();
        await saveWindow(win, `composer-card-${theme}-${width}.png`);
        await api.closeStandalone();
      }
    });

    it(`fills the side pane (${theme})`, async function () {
      Services.prefs.setIntPref(DARK_PREF, dark ? 1 : 0);
      for (const width of [300, 420]) {
        const { body } = await openPane(width, dark);
        const { main, composer, row, status } = parts(body);
        assert.closeTo(rect(composer).left - rect(main).left, 12, 0.6);
        assert.closeTo(rect(main).right - rect(composer).right, 12, 0.6);
        assert.closeTo(rect(row).width, rect(composer).width, 0.6);
        assert.isAtMost(
          status.scrollWidth,
          status.clientWidth + 1,
          "the status line fits",
        );
        const tops = (
          Array.from(row.querySelectorAll(".llm-shortcut-btn")) as HTMLElement[]
        ).map((chip) => Math.round(rect(chip).top));
        assert.lengthOf(new Set(tops), 1, "the shortcuts stay on one line");
        const line = row.querySelector(".llm-shortcut-line")!;
        assert.isTrue(
          line.classList.contains("has-more-after") ===
            line.scrollWidth > line.clientWidth + 1,
          "the row fades where more follows",
        );
        await saveWindow(
          Zotero.getMainWindow(),
          `composer-pane-${theme}-${width}.png`,
        );
        await api.reset();
      }
    });
  }

  it("shows the shortcuts until the edge is clicked, in every open chat, and remembers it", async function () {
    const doc = await openWindow(1200);
    const { body } = await openPane(420);
    const win = doc.defaultView!;
    const window = parts(doc);
    const pane = parts(body);
    assert.isTrue(shows(window.row), "visible by default");
    assert.isTrue(shows(pane.row), "visible by default in the pane");

    // Lit only above the typing area.
    const { edge, composer, input, chat, row } = window;
    const lit = () => edge.classList.contains("is-near");
    assert.isFalse(lit());
    movePointer(composer, rect(composer).top + 4);
    assert.isTrue(lit(), "lit above the typing area");
    await until(
      () => win.getComputedStyle(edge)!.opacity === "1",
      "the edge is lit",
    );
    await saveWindow(win, "composer-edge-lit.png");
    movePointer(input, rect(input).top + 5);
    assert.isFalse(lit(), "not over the typing area");
    movePointer(composer, rect(composer).bottom - 6);
    assert.isFalse(lit(), "not over the buttons below it");
    movePointer(composer, rect(composer).top + 4);
    composer.dispatchEvent(new win.PointerEvent("pointerleave"));
    assert.isFalse(lit(), "not once the pointer is away");
    await Zotero.Promise.delay(250);
    assert.equal(win.getComputedStyle(edge)!.opacity, "0");

    // Hiding: the line above the composer keeps its place next to it.
    const max = chat.scrollHeight - chat.clientHeight;
    chat.scrollTop = Math.round(max / 2);
    await settle();
    const paragraphs = Array.from(chat.querySelectorAll("p")) as HTMLElement[];
    const lowest = () => {
      const floor = shows(row) ? rect(row).top : rect(composer).top;
      return paragraphs.filter((p) => rect(p).top < floor - 20).pop()!;
    };
    const reading = lowest();
    const gap = () => rect(composer).top - rect(reading).top;
    const covered = rect(composer).top - rect(row).top;
    const before = gap();
    edge.click();
    await settle();
    assert.isFalse(shows(row), "a click hides the row");
    assert.isFalse(shows(pane.row), "and the pane's row");
    assert.closeTo(gap(), before - covered, 2, "the chat moved down with it");
    assert.equal(edge.getAttribute("aria-expanded"), "false");
    assert.isTrue(Zotero.Prefs.get(`${PREFIX}shortcutsHidden`, true));
    await saveWindow(win, "composer-shortcuts-hidden.png");

    // Another chat opened now starts hidden.
    await api.closeStandalone();
    const again = await openWindowHidden();
    assert.isFalse(shows(again.row), "the choice is remembered");
    again.edge.click();
    await settle();
    assert.isTrue(shows(again.row), "a second click shows it");
    assert.isTrue(shows(pane.row), "in the pane as well");

    // At the end of the chat, the last message stays clear of the row.
    again.chat.scrollTop = again.chat.scrollHeight;
    await settle();
    again.edge.click();
    await settle();
    again.edge.click();
    await settle();
    assert.isAtMost(
      rect(again.chat.lastElementChild!).bottom,
      rect(again.row).top + 1,
    );
  });

  // The Stacked side pane is as tall as what is in it, so there the composer
  // moves unless the chat takes the row's place.
  for (const where of ["window", "fixed pane", "stacked pane"] as const) {
    for (const page of ["chat", "start page"] as const) {
      it(`keeps the composer still when the row hides or shows (${where}, ${page})`, async function () {
        let root: Document | HTMLElement;
        if (where === "window") {
          root = await openWindow(1200);
          if (page === "start page") {
            await api.startNewStandaloneConversation();
            await settle();
          }
        } else {
          Zotero.getMainWindow().focus();
          const panel = await api.renderPanelForItem(paper.parentItemId);
          const body = Zotero.getMainWindow().document.querySelector(
            `[data-workflow-panel-id="${panel.panelId}"]`,
          ) as HTMLElement;
          Object.assign(body.style, {
            position: "fixed",
            left: "20px",
            top: "0px",
            width: "420px",
            height: where === "fixed pane" ? "560px" : "auto",
          });
          if (page === "chat")
            await api.seedPanelStoredTurn(
              panel.panelId,
              "Explain it.",
              longAnswer,
            );
          await settle();
          root = body;
        }
        await until(
          () => parts(root).row.querySelector(".llm-shortcut-btn"),
          "the row",
        );
        const { main, row, composer, status, chat, edge } = parts(root);
        assert.equal(
          main.dataset.startPageActive === "true",
          page === "start page",
          "the page under test",
        );
        const shell = main.querySelector("#llm-chat-shell") as HTMLElement;
        const places = () =>
          [composer, status, main].map((node) => ({
            top: Math.round(rect(node).top * 10) / 10,
            bottom: Math.round(rect(node).bottom * 10) / 10,
          }));
        const shown = places();
        const shellShown = rect(shell).height;
        edge.click();
        await settle();
        assert.deepEqual(places(), shown, "hidden: nothing moved");
        assert.equal(
          row.ownerDocument.defaultView!.getComputedStyle(row)!.visibility,
          "hidden",
        );
        if (page === "chat")
          assert.closeTo(
            rect(chat).bottom,
            rect(composer).bottom,
            1.5,
            "the chat still runs on under the composer",
          );

        if (where === "stacked pane") {
          // A drag on the corner handle follows the pointer, row or no row.
          const doc = main.ownerDocument;
          const Mouse = (doc.defaultView as any).MouseEvent;
          const fire = (type: string, target: EventTarget, screenY: number) =>
            target.dispatchEvent(
              new Mouse(type, { bubbles: true, button: 0, screenY }),
            );
          const before = rect(composer).top;
          fire(
            "mousedown",
            main.querySelector(".llm-chat-shell-resize-handle")!,
            100,
          );
          fire("mousemove", doc, 130);
          assert.closeTo(rect(composer).top, before + 30, 1, "drag down");
          fire("mousemove", doc, 100);
          fire("mouseup", doc, 100);
          assert.closeTo(rect(composer).top, before, 1, "and back");
        }

        edge.click();
        await settle();
        assert.deepEqual(places(), shown, "shown again: nothing moved");
        assert.closeTo(rect(shell).height, shellShown, 0.6);
      });
    }
  }

  async function openWindowHidden() {
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab("paper");
    await api.resizeStandaloneWindow(1200, 760);
    await api.seedStandaloneConversation([
      { role: "user", text: "Explain it in detail." },
      { role: "assistant", text: longAnswer },
    ]);
    await settle();
    return parts(standaloneDoc());
  }

  describe("in plain chat", function () {
    usePlainChatMode();

    it("lights the top edge only while an answer runs", async function () {
      await openWindow(1200, "open");
      const doc = standaloneDoc();
      const { composer } = parts(doc);
      assert.notEqual(composer.dataset.answering, "true");
      await api.withPendingStandaloneSend("What is it about?", async () => {
        await until(() => composer.dataset.answering === "true", "answering");
        const light = doc.defaultView!.getComputedStyle(composer, "::before")!;
        assert.equal(light.height, "1px");
        await Zotero.Promise.delay(1300);
        await saveWindow(doc.defaultView, "composer-answering.png");
      });
      await until(() => composer.dataset.answering === "false", "answer done");
    });
  });

  it("opens library chat's own two shortcuts from the edge; both fill the box", async function () {
    const doc = await openWindow(1200, "open");
    const { row, input, edge, composer } = parts(doc);
    assert.isFalse(shows(row), "hidden until the user opens it");
    const composerTop = rect(composer).top;
    edge.click();
    await settle();
    assert.isTrue(shows(row), "one click opens it");
    assert.closeTo(rect(composer).top, composerTop, 0.6, "nothing moved");
    assert.deepEqual(chipLabels(row), ["Compare papers", "Literature review"]);
    await saveWindow(doc.defaultView, "composer-library.png");

    const chips = row.querySelectorAll<HTMLElement>(".llm-shortcut-btn");
    input.value = "place cells";
    chips[1].click();
    assert.match(
      input.value,
      /^Write a literature review from my library\..* Topic: place cells$/,
    );
    assert.equal(
      input.selectionStart,
      input.value.length - "place cells".length,
      "the caret waits where the topic goes",
    );
    input.value = "";
    chips[0].click();
    assert.match(
      input.value,
      /^Compare these papers in a table: .* Papers: @$/,
    );

    // Right-click edits the library's list and leaves the paper list alone.
    const menu = doc.querySelector("#llm-shortcut-menu") as HTMLElement;
    const item = (name: string) =>
      doc.querySelector(`#llm-shortcut-menu-${name}`) as HTMLButtonElement;
    rightClick(chips[0]);
    assert.equal(menu.style.display, "grid");
    for (const name of ["edit", "delete", "add", "move", "reset"])
      assert.equal(item(name).style.display, "flex", name);
    item("delete").click();
    await until(
      () => chipLabels(row).join() === "Literature review",
      "Compare papers is gone and the library row stays",
    );
    assert.deepEqual(SHORTCUT_LISTS.library.getDeletedIds(), [
      "library-compare",
    ]);
    assert.deepEqual(SHORTCUT_LISTS.paper.getDeletedIds(), []);
  });

  it("remembers hidden or shown for paper chat and library chat apart", async function () {
    const doc = await openWindow(1200, "paper");
    const { body } = await openPane(420);
    const pane = parts(body);
    const here = () => parts(standaloneDoc());
    const go = async (tab: "paper" | "open") => {
      await api.clickStandaloneTab(tab);
      const first = tab === "paper" ? "Summarize" : "Compare papers";
      await until(() => chipLabels(here().row)[0] === first, `the ${tab} row`);
      await settle();
    };
    assert.isTrue(shows(here().row), "paper: shown by default");
    await go("open");
    assert.isFalse(shows(here().row), "library: hidden by default");
    assert.isTrue(shows(pane.row), "the paper pane is not touched");

    // Shown in library chat, hidden in paper chat.
    here().edge.click();
    await settle();
    assert.isTrue(shows(here().row));
    await go("paper");
    here().edge.click();
    await settle();
    assert.isFalse(shows(here().row));
    assert.isFalse(shows(pane.row), "every open paper chat follows");
    await go("open");
    assert.isTrue(shows(here().row), "library keeps its own choice");
    assert.equal(here().edge.getAttribute("aria-expanded"), "true");

    // Both choices last past closing the window.
    await api.closeStandalone();
    await api.openStandaloneForItem(paper.parentItemId);
    await go("paper");
    assert.isFalse(shows(here().row), "paper is still hidden");
    await go("open");
    assert.isTrue(shows(here().row), "library is still shown");
    assert.notEqual(doc, standaloneDoc(), "the window is a new one");
  });

  it("syncs the library list under records of its own", async function () {
    const { library, paper: paperList } = SHORTCUT_LISTS;
    library.setCustom([
      { id: "custom-shortcut-x", label: "Mine", prompt: "P" },
    ]);
    library.setDeletedIds(["library-compare"]);
    const context = {} as any;
    const { items } = await shortcutsSyncSection.readLocal(context);
    assert.deepEqual(items.get("library-shortcut:custom-shortcut-x")?.data, {
      label: "Mine",
      prompt: "P",
    });
    assert.isTrue(items.get("library-shortcut-hidden:library-compare")?.data);
    assert.isFalse(items.has("shortcut:custom-shortcut-x"));
    for (const [id, { data }] of items) {
      assert.isTrue(shortcutsSyncSection.isKnownRecord!(id, data), id);
      assert.isTrue(shortcutsSyncSection.isValidData(id, data), id);
    }
    await shortcutsSyncSection.apply(
      [
        {
          kind: "write",
          id: "library-shortcut:custom-shortcut-y",
          data: { label: "Theirs", prompt: "Q" },
          fromComputer: "b",
        },
        {
          kind: "delete",
          id: "library-shortcut-hidden:library-compare",
          fromComputer: "b",
        },
      ],
      [],
      context,
    );
    assert.deepEqual(
      library.getCustom().map((shortcut) => shortcut.id),
      ["custom-shortcut-x", "custom-shortcut-y"],
    );
    assert.deepEqual(library.getDeletedIds(), []);
    assert.deepEqual(paperList.getCustom(), []);
  });
});
