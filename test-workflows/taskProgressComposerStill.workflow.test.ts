/**
 * Opening the Task progress block and folding it into its chip leaves the
 * chat box (the composer) exactly where it is. The Stacked item pane grows
 * with its content, so there the chat has to give up the block's height.
 */
import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero";
const LAYOUT_PREF = `${PREF_PREFIX}.sidebarLayout`;
const FONT_PREF = `${PREF_PREFIX}.panelFontScale`;
const HEIGHT_PREF = `${PREF_PREFIX}.sidebarChatShellHeight`;
const STRIP_PREF = `${PREF_PREFIX}.taskProgressStripShown`;

describe("workflow: task progress block leaves the chat box in place", function () {
  this.timeout(180_000);

  let api: WorkflowTestApi;
  let win: any;
  const fixtures: WorkflowTestFixture[] = [];
  const savedPrefs = new Map<string, unknown>();
  let savedPaneWidth = "";

  async function until<T>(
    read: () => T,
    label: string,
    timeout = 10_000,
  ): Promise<NonNullable<T>> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value as NonNullable<T>;
      await Zotero.Promise.delay(40);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  const pane = () => win.document.getElementById("zotero-item-pane");
  const details = (): any =>
    Array.from(win.document.querySelectorAll("item-details")).find(
      (node: any) =>
        node.tabType === "library" && node.getBoundingClientRect().width > 0,
    );

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    for (const key of [LAYOUT_PREF, FONT_PREF, HEIGHT_PREF, STRIP_PREF])
      savedPrefs.set(key, Zotero.Prefs.get(key, true));
    Zotero.Prefs.clear(HEIGHT_PREF, true);
    Zotero.Prefs.clear(STRIP_PREF, true);
    savedPaneWidth = pane()?.getAttribute("width") || "";
    for (const index of [1, 2, 3])
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title: `Still composer paper ${index}`,
          pdfTitle: `Still composer PDF ${index}`,
        }),
      );
  });

  after(async function () {
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    for (const [key, value] of savedPrefs) {
      if (value === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, value as never, true);
    }
    if (savedPaneWidth) pane()?.setAttribute("width", savedPaneWidth);
    else pane()?.removeAttribute("width");
  });

  /** Open the sidebar chat of the first paper in `layout`. */
  async function openChat(
    layout: "stacked" | "independent",
  ): Promise<HTMLElement> {
    Zotero.Prefs.set(LAYOUT_PREF, layout, true);
    const view = layout === "independent" ? "chat" : "stacked";
    await win.ZoteroPane.selectItem(fixtures[0].parentItemId);
    const host = await until(details, "the item pane");
    const section = await until(
      () => host.querySelector(".llm-dedicated-chat-pane") as HTMLElement,
      "the chat section",
    );
    const shown = () =>
      (section.querySelector("#llm-main")?.getBoundingClientRect().height ||
        0) > 0;
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        view ||
      host.sidenav._collapsed ||
      !shown()
    ) {
      const button = Array.from(
        host.sidenav.querySelectorAll("[data-pane]"),
      ).find(
        (node: any) => node.getAttribute("data-pane") === section.dataset.pane,
      ) as Element;
      button.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
      );
    }
    await (section as any)._forceRenderAll?.();
    const root = await until(() => {
      const panel = section.querySelector("#llm-main") as HTMLElement | null;
      return win.document.documentElement.getAttribute("data-llm-pane-view") ===
        view &&
        panel?.dataset.handlersInitialized &&
        panel.dataset.basePaperItemId === String(fixtures[0].parentItemId) &&
        panel.getBoundingClientRect().height > 0
        ? panel
        : null;
    }, `the ${layout} chat panel`);
    if (layout === "stacked") section.scrollIntoView?.();
    return root;
  }

  /** Step the panel's text size to `percent` with its own menu buttons. */
  async function setTextSize(root: HTMLElement, percent: number) {
    const now = () =>
      Math.round(
        Number.parseFloat(root.style.getPropertyValue("--llm-font-scale")) *
          100,
      );
    const stepButton = (name: string) =>
      root.querySelector(
        `#llm-text-size-menu [data-llm-composer-text-size-step="${name}"]`,
      ) as HTMLButtonElement | null;
    if (now() === percent) return;
    const more = root.querySelector("#llm-text-size") as HTMLButtonElement;
    more.click();
    await until(() => stepButton("smaller"), "the text size menu");
    for (let tries = 0; tries < 12 && now() !== percent; tries += 1) {
      const before = now();
      stepButton(before > percent ? "smaller" : "larger")!.click();
      await until(() => now() !== before, "the text size to change");
    }
    assert.equal(now(), percent, "the text size");
    if (more.getAttribute("aria-expanded") === "true") more.click();
    await Zotero.Promise.delay(300);
  }

  /** Where the chat box sits from the panel's top, and the pane's scroll. */
  function place(root: HTMLElement) {
    const composer = root.querySelector(".llm-input-section") as HTMLElement;
    const box = composer.getBoundingClientRect();
    const frame = root.getBoundingClientRect();
    return {
      top: Math.round((box.top - frame.top) * 10) / 10,
      bottom: Math.round((box.bottom - frame.top) * 10) / 10,
      panel: Math.round(frame.height * 10) / 10,
      // How far the pane is scrolled. (Zotero may show or hide the pane's own
      // title bar meanwhile, which moves the pane's frame, not its content.)
      scroll: (root.closest(".zotero-view-item") as HTMLElement).scrollTop,
    };
  }

  const cases: Array<{
    layout: "stacked" | "independent";
    width: string;
    scale: number;
    chat: "new" | "answered";
  }> = [];
  for (const layout of ["stacked", "independent"] as const)
    for (const width of ["300", "520"])
      for (const scale of [100, 130])
        for (const chat of ["new", "answered"] as const)
          cases.push({ layout, width, scale, chat });

  for (const { layout, width, scale, chat } of cases) {
    it(`${layout} pane, ${width}px wide, ${scale}% text, ${chat} chat`, async function () {
      await api.reset();
      pane()?.setAttribute("width", width);
      const root = await openChat(layout);
      await setTextSize(root, scale);
      const libraryID = Zotero.Libraries.userLibraryID;
      const paperContexts = fixtures.map((fixture, index) => ({
        libraryID,
        itemId: fixture.parentItemId,
        contextItemId: fixture.pdfAttachmentId,
        title: `Still composer paper ${index + 1}`,
      }));
      await api.setTaskProgressComposerContexts({
        surface: "embedded",
        paperContexts,
      });
      if (chat === "answered") {
        const handle = await api.startTaskProgressReplay({
          surface: "embedded",
          historyTurns: 1,
          question: "Compare these papers.",
          user: { paperContexts },
        } as any);
        handle.finish();
        await until(
          () =>
            !root.matches('[data-start-page-active="true"]') &&
            !root.closest('[data-start-page-active="true"]'),
          "the chat shows its messages",
        );
      }
      const chip = await until(() => {
        api.flushTaskProgress();
        const node = root.querySelector(
          "#llm-shortcuts > .llm-task-chip",
        ) as HTMLElement | null;
        return node && node.getClientRects().length ? node : null;
      }, "the Task progress chip");
      const strip = () => root.querySelector(".llm-task-strip") as HTMLElement;
      const open = () =>
        strip() && !strip().hidden && strip().dataset.leaving !== "true";
      // Zotero shows the item pane's title bar the first time the keyboard
      // enters the pane, which moves everything in it down. Enter it first.
      (root.querySelector(".llm-input") as HTMLElement).focus();
      // The Stacked pane goes on laying out its other sections for a moment
      // and scrolls as it does; start from a pane at rest.
      let folded = place(root);
      for (let calm = 0; calm < 8; ) {
        await Zotero.Promise.delay(100);
        const now = place(root);
        calm = JSON.stringify(now) === JSON.stringify(folded) ? calm + 1 : 0;
        folded = now;
      }
      assert.equal(
        root.matches('[data-start-page-active="true"]'),
        chat === "new",
        "the chat is new or answered as asked",
      );

      chip.click();
      await until(open, "the block is open");
      // The chat box is in place from the first frame, not only at the end.
      const opening = place(root);
      await Zotero.Promise.delay(700);
      const opened = place(root);
      assert.isAbove(
        strip().getBoundingClientRect().height,
        30,
        "the block shows",
      );

      (strip().querySelector(".llm-task-strip-head") as HTMLElement).click();
      await until(() => !open(), "the block is folded");
      const folding = place(root);
      await Zotero.Promise.delay(700);
      const back = place(root);

      const report = JSON.stringify({ folded, opening, opened, folding, back });
      for (const [name, at] of Object.entries({
        opening,
        opened,
        folding,
        back,
      })) {
        assert.closeTo(at.top, folded.top, 0.6, `${name}: top ${report}`);
        assert.closeTo(
          at.bottom,
          folded.bottom,
          0.6,
          `${name}: bottom ${report}`,
        );
        assert.closeTo(
          at.scroll,
          folded.scroll,
          0.6,
          `${name}: the pane does not scroll ${report}`,
        );
        assert.closeTo(at.panel, folded.panel, 0.6, `${name}: ${report}`);
      }
    });
  }

  it("a drag on the corner handle with the block open sets the same height as with it folded", async function () {
    await api.reset();
    pane()?.setAttribute("width", "420");
    const root = await openChat("stacked");
    const libraryID = Zotero.Libraries.userLibraryID;
    await api.setTaskProgressComposerContexts({
      surface: "embedded",
      paperContexts: fixtures.map((fixture, index) => ({
        libraryID,
        itemId: fixture.parentItemId,
        contextItemId: fixture.pdfAttachmentId,
        title: `Still composer paper ${index + 1}`,
      })),
    });
    const chip = await until(() => {
      api.flushTaskProgress();
      const node = root.querySelector(
        "#llm-shortcuts > .llm-task-chip",
      ) as HTMLElement | null;
      return node && node.getClientRects().length ? node : null;
    }, "the Task progress chip");
    await Zotero.Promise.delay(600);
    const before = place(root);
    chip.click();
    const strip = () => root.querySelector(".llm-task-strip") as HTMLElement;
    await until(() => strip() && !strip().hidden, "the block is open");
    await Zotero.Promise.delay(600);

    const handle = root.querySelector(
      ".llm-chat-shell-resize-handle",
    ) as HTMLElement;
    handle.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(100);
    const rect = handle.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    let y = rect.top + rect.height / 2;
    const utils = win.windowUtils;
    utils.sendMouseEvent("mousedown", x, y, 0, 1, 0);
    for (let moved = 0; moved < 60; moved += 10) {
      y += 10;
      utils.sendMouseEvent("mousemove", x, y, 0, 1, 0);
      await Zotero.Promise.delay(16);
    }
    utils.sendMouseEvent("mouseup", x, y, 0, 1, 0);
    await Zotero.Promise.delay(200);
    const dragged = place(root);
    assert.closeTo(dragged.top, before.top + 60, 2, "the drag moved the box");

    (strip().querySelector(".llm-task-strip-head") as HTMLElement).click();
    await until(() => strip().hidden, "the block is folded");
    await Zotero.Promise.delay(300);
    const after = place(root);
    assert.closeTo(after.top, dragged.top, 0.6, "folding keeps the box");
    assert.closeTo(after.panel, dragged.panel, 0.6, "and the pane's height");
  });
});
