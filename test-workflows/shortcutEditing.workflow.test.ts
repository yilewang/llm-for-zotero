import { assert } from "chai";
import { SHORTCUT_LISTS } from "../src/modules/contextPanel/prefHelpers";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

// Holding a shortcut makes the row shake, each one with an × to remove it, as
// apps do on the classic iPhone home screen. The mouse here is a real one
// (sendMouseEvent), so what is under it takes the press.
describe("workflow: holding a shortcut edits the row", function () {
  this.timeout(90000);
  const PREFIX = "extensions.zotero.llmforzotero.";
  const MOTION_PREF = "ui.prefersReducedMotion";
  const DARK_PREF = "ui.systemUsesDarkTheme";
  const CHANGED_PREFS = [
    "shortcutsHidden",
    ...Object.values(SHORTCUT_LISTS.paper.prefs),
  ];
  const LABELS = [
    "Summarize",
    "Key Points",
    "Methodology",
    "Limitations",
    "Diagram",
  ];
  let api: WorkflowTestApi;
  let paper: Awaited<ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>>;
  let saved: unknown[] = [];
  let doc: Document;
  let win: any;
  let main: HTMLElement;
  let row: HTMLElement;

  const wait = (ms: number) => Zotero.Promise.delay(ms);
  const rect = (node: Element) => node.getBoundingClientRect();
  const chips = () =>
    Array.from(row.querySelectorAll(".llm-shortcut-chip")) as HTMLElement[];
  const labels = () =>
    chips().map((chip) =>
      chip.querySelector(".llm-shortcut-label")!.textContent!.trim(),
    );
  const chip = (label: string) => chips()[labels().indexOf(label)];
  const editing = () => row.classList.contains("is-editing");
  const status = () => main.querySelector("#llm-status") as HTMLElement;
  const questions = () =>
    main.querySelectorAll(".llm-message-wrapper.user").length;
  const list = SHORTCUT_LISTS.paper;

  async function until(read: () => unknown, label: string) {
    const deadline = Date.now() + 8000;
    while (!read()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
      await wait(20);
    }
  }

  const mouse = (type: string, x: number, y: number) =>
    win.windowUtils.sendMouseEvent(
      type,
      x,
      y,
      0,
      type === "mousemove" ? 0 : 1,
      0,
    );
  const centre = (node: Element) => {
    const box = rect(node);
    return [box.left + box.width / 2, box.top + box.height / 2] as const;
  };
  function click(node: Element) {
    const [x, y] = centre(node);
    mouse("mousemove", x, y);
    mouse("mousedown", x, y);
    mouse("mouseup", x, y);
  }
  async function hold(node: Element) {
    const [x, y] = centre(node);
    mouse("mousemove", x, y);
    mouse("mousedown", x, y);
    await until(editing, "the hold starts the editing");
    return [x, y] as const;
  }
  async function moveTo(from: number, to: number, y: number) {
    for (let step = 1; step <= 8; step += 1) {
      mouse("mousemove", from + ((to - from) * step) / 8, y);
      await wait(20);
    }
  }
  const press = (key: string, target: Element = row, init = {}) =>
    target.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );

  async function save(filename: string) {
    const canvas = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    );
    const scale = 2;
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

  async function openWindow(width = 1200) {
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab("paper");
    await api.resizeStandaloneWindow(width, 760);
    await api.seedStandaloneConversation([
      { role: "user", text: "Explain it." },
      { role: "assistant", text: "A long answer.\n\n".repeat(30) },
    ]);
    doc = (Zotero as any).LLMForZotero.data.standaloneWindow.document;
    main = doc.querySelector("#llm-main") as HTMLElement;
    await ready();
  }

  async function openPane(width: number, dark = false) {
    Zotero.getMainWindow().focus();
    const panel = await api.renderPanelForItem(paper.parentItemId);
    doc = Zotero.getMainWindow().document;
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
    main = body.querySelector("#llm-main") as HTMLElement;
    await ready();
  }

  async function ready() {
    win = doc.defaultView;
    row = main.querySelector("#llm-shortcuts") as HTMLElement;
    await until(() => chips().length === 5, "the five paper shortcuts");
    await wait(400);
  }

  beforeEach(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    Services.prefs.setIntPref(MOTION_PREF, 0);
    saved = CHANGED_PREFS.map((key) => Zotero.Prefs.get(PREFIX + key, true));
    paper = await api.createPaperWithPdfFixture({
      title: "Shortcut editing paper",
      pages: ["Disposable paper for editing the shortcuts."],
    });
  });

  afterEach(async function () {
    Services.prefs.clearUserPref(MOTION_PREF);
    Services.prefs.clearUserPref(DARK_PREF);
    CHANGED_PREFS.forEach((key, index) => {
      if (saved[index] === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else Zotero.Prefs.set(PREFIX + key, saved[index] as string, true);
    });
    await api.closeStandalone();
    await api.reset();
    if (paper) await api.cleanupFixture(paper);
  });

  it("shakes on a hold, builds up and dies away, and moves nothing else", async function () {
    await openWindow(1500);
    const composer = main.querySelector(":scope > .llm-input-section")!;
    const composerTop = rect(composer).top;
    const lefts = () => chips().map((node) => node.offsetLeft);
    const before = lefts();
    const said = status().textContent;
    // Any button but the held one, which keeps still.
    const node = chip("Key Points");
    const degrees = () =>
      Math.abs(parseFloat(win.getComputedStyle(node).rotate) || 0);
    const peak = async (ms: number) => {
      let most = 0;
      const end = win.performance.now() + ms;
      while (win.performance.now() < end) {
        most = Math.max(most, degrees());
        await new Promise((done) => win.requestAnimationFrame(done));
      }
      return most;
    };
    const [x, y] = centre(chip("Methodology"));
    mouse("mousemove", x, y);
    mouse("mousedown", x, y);
    await wait(150);
    assert.isFalse(editing(), "not before the hold is over");
    await until(editing, "editing");
    const early = await peak(80);
    mouse("mouseup", x, y);
    await wait(700);
    const full = await peak(500);
    const target =
      (parseFloat(node.style.getPropertyValue("--llm-shake-angle")) * 180) /
      Math.PI;
    assert.closeTo(full, target, target * 0.2, "the full shake");
    assert.isAbove(early, 0);
    assert.isBelow(early, full * 0.7, "it builds up");
    assert.isTrue(editing(), "letting go keeps the row in editing");
    assert.equal(questions(), 1, "nothing was sent");
    assert.equal(status().textContent, "Drag to move, click to edit");
    assert.closeTo(rect(composer).top, composerTop, 0.6);
    const paces = chips().map((c) =>
      c.style.getPropertyValue("--llm-shake-time"),
    );
    assert.lengthOf(new Set(paces), 5, "each at its own pace");
    // The buttons spread a little for the ×s, about where they were.
    lefts().forEach((left, index) =>
      assert.closeTo(left, before[index], 12, `button ${index}`),
    );
    for (const c of chips()) {
      const cross = c.querySelector(".llm-shortcut-remove")!;
      assert.equal(win.getComputedStyle(cross).opacity, "1");
      const [cx, cy] = centre(cross);
      assert.equal(
        doc.elementFromPoint(cx, cy)?.closest(".llm-shortcut-remove"),
        cross,
        "the × is not cut off",
      );
    }
    await save("shortcut-editing-window.png");

    click(row.querySelector(".llm-shortcut-done")!);
    assert.isFalse(editing(), "Done ends it");
    await wait(20);
    const fading = await peak(120);
    assert.isAbove(fading, 0, "the shake dies away");
    assert.isBelow(fading, full);
    await wait(400);
    assert.equal(degrees(), 0);
    assert.deepEqual(lefts(), before);
    assert.equal(status().textContent, said, "the status line is back");
  });

  it("moves a button with the same press, and remembers the order", async function () {
    await openWindow();
    const node = chip("Summarize");
    const [x, y] = await hold(node);
    assert.closeTo(centre(node)[0], x, 3, "the button stays under the pointer");
    const target = centre(chip("Methodology"))[0] + 20;
    await moveTo(x, target, y);
    await wait(300);
    assert.closeTo(centre(node)[0], target, 2, "it follows the pointer");
    await save("shortcut-editing-drag.png");
    mouse("mouseup", target, y);
    await wait(350);
    const moved = [
      "Key Points",
      "Methodology",
      "Summarize",
      "Limitations",
      LABELS[4],
    ];
    assert.deepEqual(labels(), moved);
    assert.strictEqual(chip("Summarize"), node, "the button is the same one");
    assert.isTrue(editing(), "the row keeps shaking");
    assert.isNull(doc.querySelector(".llm-modal-overlay"), "no click followed");

    // While editing a drag needs no hold; Escape puts the button back.
    const last = chip("Limitations");
    const [lx, ly] = centre(last);
    mouse("mousemove", lx, ly);
    mouse("mousedown", lx, ly);
    await moveTo(lx, centre(chip("Key Points"))[0] - 10, ly);
    assert.isTrue(row.classList.contains("is-dragging"));
    press("Escape");
    mouse("mouseup", lx, ly);
    await wait(300);
    assert.deepEqual(labels(), moved, "Escape cancels the drag");
    assert.isTrue(editing(), "and only the drag");
    press("Escape");
    assert.isFalse(editing(), "a second Escape ends the editing");

    // Alt and an arrow key move the focused button.
    chip("Summarize").focus();
    press("ArrowLeft", chip("Summarize"), { altKey: true });
    assert.deepEqual(labels().slice(0, 2), ["Key Points", "Summarize"]);
    assert.equal(doc.activeElement, chip("Summarize"), "it keeps the focus");

    const order = labels();
    await api.closeStandalone();
    await openWindow();
    assert.deepEqual(labels(), order, "a new window has the same order");
  });

  it("sends on a click; a press that moves off early does nothing", async function () {
    await openWindow();
    const sent: string[] = [];
    const send = main.querySelector("#llm-send") as HTMLButtonElement;
    const input = main.querySelector("#llm-input") as HTMLTextAreaElement;
    send.addEventListener(
      "click",
      (event) => {
        event.stopImmediatePropagation();
        event.preventDefault();
        sent.push(input.value);
        input.value = "";
      },
      true,
    );
    const [x, y] = centre(chip("Summarize"));
    mouse("mousemove", x, y);
    mouse("mousedown", x, y);
    await moveTo(x, x + 12, y);
    await wait(500);
    assert.isFalse(editing(), "moving off is not a hold");
    mouse("mouseup", x + 200, y - 200);
    click(chip("Key Points"));
    await wait(100);
    assert.lengthOf(sent, 1);
    assert.isNotEmpty(sent[0]);

    // In editing the same click opens the button for editing.
    await hold(chip("Key Points"));
    mouse("mouseup", ...centre(chip("Key Points")));
    await wait(100);
    click(chip("Key Points"));
    await until(() => doc.querySelector(".llm-modal-overlay"), "the dialog");
    assert.lengthOf(sent, 1, "nothing more was sent");
    const label = doc.querySelector(
      ".llm-modal-overlay input",
    ) as HTMLInputElement;
    assert.equal(label.value, "Key Points");
    press("Escape", label);
    await until(() => !doc.querySelector(".llm-modal-overlay"), "closed");
    assert.isTrue(editing(), "Escape closed only the dialog");
    click(chip("Key Points"));
    await until(() => doc.querySelector(".llm-modal-overlay"), "the dialog");
    (doc.querySelector(".llm-modal-overlay input") as HTMLInputElement).value =
      "Main points";
    click(doc.querySelector(".llm-modal-overlay .llm-modal-primary")!);
    await until(() => labels()[1] === "Main points", "the new label");
    assert.isTrue(editing(), "the row keeps shaking");
    assert.equal(list.getLabels()["key-points"], "Main points");

    // A click anywhere else ends it.
    click(main.querySelector("#llm-chat-box")!);
    assert.isFalse(editing());
  });

  it("removes with the ×, and Undo brings the button back as it was", async function () {
    list.setLabels({ methodology: "My methods" });
    list.setOverrides({ methodology: "My own prompt" });
    list.setCustom([{ id: "custom-shortcut-x", label: "Mine", prompt: "P" }]);
    list.setOrder([
      "summarize",
      "custom-shortcut-x",
      "methodology",
      "key-points",
      "limitations",
      "mermaid-diagram",
    ]);
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab("paper");
    await api.resizeStandaloneWindow(1200, 760);
    doc = (Zotero as any).LLMForZotero.data.standaloneWindow.document;
    win = doc.defaultView;
    main = doc.querySelector("#llm-main") as HTMLElement;
    row = main.querySelector("#llm-shortcuts") as HTMLElement;
    await until(() => chips().length === 6, "six shortcuts");
    await wait(400);
    const all = labels();
    await hold(chip("Mine"));
    mouse("mouseup", ...centre(chip("Mine")));
    await wait(400);
    for (const name of ["My methods", "Mine"]) {
      click(chip(name).querySelector(".llm-shortcut-remove")!);
      await until(() => !chip(name), `${name} is gone`);
      await until(
        () => status().textContent === `Removed “${name}”Undo`,
        "the note",
      );
      assert.deepEqual(
        labels(),
        all.filter((label) => label !== name),
      );
      await save("shortcut-editing-undo.png");
      click(status().querySelector(".llm-shortcut-note-undo")!);
      await until(() => chip(name), `${name} is back`);
      assert.deepEqual(labels(), all, "in its old place");
      assert.isTrue(editing(), "Undo leaves the row in editing");
      await wait(300);
    }
    assert.deepEqual(list.getDeletedIds(), []);
    assert.equal(list.getOverrides().methodology, "My own prompt");
    assert.deepEqual(list.getCustom(), [
      { id: "custom-shortcut-x", label: "Mine", prompt: "P" },
    ]);

    // Delete on the keyboard, down to an empty row that still offers Add.
    chips()[0].focus();
    for (let left = all.length; left > 0; left -= 1) {
      press("Delete", doc.activeElement!);
      await until(() => chips().length === left - 1, `${left - 1} left`);
    }
    const add = row.querySelector(".llm-shortcut-add") as HTMLElement;
    assert.equal(add.textContent, "+ Add shortcut");
    click(add);
    await until(() => doc.querySelector(".llm-modal-overlay"), "the dialog");
    const [label, prompt] = Array.from(
      doc.querySelectorAll(".llm-modal-overlay :is(input, textarea)"),
    ) as HTMLInputElement[];
    label.value = "New one";
    prompt.value = "Ask this";
    prompt.dispatchEvent(new win.Event("input", { bubbles: true }));
    click(doc.querySelector(".llm-modal-overlay .llm-modal-primary")!);
    await until(() => labels().join() === "New one", "the new shortcut");
    assert.equal(list.getCustom()[0].prompt, "Ask this");
  });

  for (const dark of [false, true]) {
    it(`works in a narrow side pane (${dark ? "dark" : "light"})`, async function () {
      Services.prefs.setIntPref(DARK_PREF, dark ? 1 : 0);
      await openPane(320, dark);
      const composer = main.querySelector(":scope > .llm-input-section")!;
      const top = rect(composer).top;
      const node = chip("Summarize");
      const [x, y] = await hold(node);
      const line = row.querySelector(".llm-shortcut-line")!;
      const done = row.querySelector(".llm-shortcut-done")!;
      assert.isAtMost(rect(line).right, rect(done).left, "Done stands apart");
      assert.closeTo(rect(composer).top, top, 0.6, "the composer stays");
      await wait(500);
      assert.closeTo(rect(done).right, rect(composer).right, 0.6);
      await save(`shortcut-editing-pane-${dark ? "dark" : "light"}.png`);
      // Held at the end of the row, it scrolls on to the last place.
      const end = rect(line).right - 5;
      await moveTo(x, end, y);
      await until(
        () => line.scrollLeft + line.clientWidth >= line.scrollWidth - 1,
        "the row scrolls by itself",
      );
      await wait(200);
      mouse("mouseup", end, y);
      await wait(300);
      assert.equal(labels()[4], "Summarize", "it is now the last one");
      assert.equal(list.getOrder()[4], "summarize");
      press("Escape");
    });
  }

  it("shows the × without a shake when motion is reduced", async function () {
    Services.prefs.setIntPref(MOTION_PREF, 1);
    await openWindow();
    await until(
      () => win.matchMedia("(prefers-reduced-motion: reduce)").matches,
      "reduced motion",
    );
    const node = chip("Summarize");
    await hold(node);
    mouse("mouseup", ...centre(node));
    await wait(100);
    assert.equal(win.getComputedStyle(node).animationName, "none");
    const cross = node.querySelector(".llm-shortcut-remove")!;
    assert.equal(win.getComputedStyle(cross).opacity, "1");
    click(cross);
    await until(() => !chip("Summarize"), "removed");
  });
});
