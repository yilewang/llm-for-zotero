/**
 * The sidebar chat area's height, set by dragging the composer's corner
 * handle in the Stacked item pane, is kept: the next chat panel built, for
 * another paper or in a reader tab, opens at that height. The drag saves the
 * height once, when the drag ends, not on every pointer move.
 */
import { assert } from "chai";
import { getReaderContextPanelForTab } from "../src/modules/contextPanel/readerPopupPanelRouting";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero";
const LAYOUT_PREF = `${PREF_PREFIX}.sidebarLayout`;
const HEIGHT_PREF = `${PREF_PREFIX}.sidebarChatShellHeight`;

describe("workflow: sidebar chat height memory", function () {
  this.timeout(120_000);

  let api: WorkflowTestApi;
  let win: any;
  const fixtures: WorkflowTestFixture[] = [];
  const readers: _ZoteroTypes.ReaderInstance[] = [];
  const savedPrefs = new Map<string, unknown>();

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

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    for (const key of [LAYOUT_PREF, HEIGHT_PREF]) {
      savedPrefs.set(key, Zotero.Prefs.get(key, true));
    }
    Zotero.Prefs.clear(HEIGHT_PREF, true);
    Zotero.Prefs.set(LAYOUT_PREF, "stacked", true);
    for (const index of [1, 2]) {
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title: `Chat height paper ${index}`,
          pdfTitle: `Chat height PDF ${index}`,
        }),
      );
    }
  });

  after(async function () {
    for (const reader of readers) win?.Zotero_Tabs?.close?.(reader.tabID);
    win?.Zotero_Tabs?.select?.("zotero-pane");
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    for (const [key, value] of savedPrefs) {
      if (value === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, value as never, true);
    }
  });

  /** Opens the Stacked chat section in `details` and returns its panel. */
  async function openPanel(details: any, itemId: number) {
    const section = await until(
      () =>
        details.querySelector(".llm-dedicated-chat-pane") as HTMLElement | null,
      "the chat section",
    );
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        "stacked" ||
      details.sidenav._collapsed
    ) {
      const button = Array.from(
        details.sidenav.querySelectorAll("[data-pane]"),
      ).find(
        (node: any) => node.getAttribute("data-pane") === section.dataset.pane,
      ) as Element;
      button.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, button: 0 }),
      );
    }
    await (section as any)._forceRenderAll?.();
    const root = await until(() => {
      const panel = section.querySelector("#llm-main") as HTMLElement | null;
      return panel?.dataset.handlersInitialized &&
        panel.dataset.basePaperItemId === String(itemId) &&
        panel.getBoundingClientRect().height > 0
        ? panel
        : null;
    }, `the Stacked chat panel for item ${itemId}`);
    section.scrollIntoView?.();
    return root;
  }

  function libraryDetails(): any {
    return Array.from(win.document.querySelectorAll("item-details")).find(
      (node: any) =>
        node.tabType === "library" && node.getBoundingClientRect().width > 0,
    );
  }

  /** The chat area's height with a one-line composer. */
  function shellHeight(root: HTMLElement): number {
    const shell = root.querySelector("#llm-chat-shell") as HTMLElement;
    const growth =
      Number.parseFloat(
        root.style.getPropertyValue("--llm-composer-growth") || "0",
      ) || 0;
    return shell.getBoundingClientRect().height + growth;
  }

  /**
   * Drags the panel's corner handle `distance` px down in 10 px steps, as a
   * hand does, and calls `beforeRelease` just before letting go.
   */
  async function drag(
    root: HTMLElement,
    distance: number,
    beforeRelease: () => void = () => {},
  ) {
    const handle = root.querySelector(
      ".llm-chat-shell-resize-handle",
    ) as HTMLElement;
    assert.isOk(handle, "the Stacked panel has the corner handle");
    handle.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(100);
    const rect = handle.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    let y = rect.top + rect.height / 2;
    const utils = win.windowUtils;
    utils.sendMouseEvent("mousedown", x, y, 0, 1, 0);
    for (let moved = 0; moved < distance; moved += 10) {
      y += 10;
      utils.sendMouseEvent("mousemove", x, y, 0, 1, 0);
      await Zotero.Promise.delay(16);
    }
    beforeRelease();
    utils.sendMouseEvent("mouseup", x, y, 0, 1, 0);
    await Zotero.Promise.delay(100);
  }

  it("keeps the dragged height for the next panel and saves it once", async function () {
    win.Zotero_Tabs.select("zotero-pane");
    await win.ZoteroPane.selectItem(fixtures[0].parentItemId);
    const first = await openPanel(libraryDetails(), fixtures[0].parentItemId);
    const before = shellHeight(first);

    // Count the pref writes the drag makes.
    let writes = 0;
    const observer = Zotero.Prefs.registerObserver(
      HEIGHT_PREF,
      () => (writes += 1),
      true,
    );

    await drag(first, 90, () =>
      assert.equal(writes, 0, "nothing is saved while the drag runs"),
    );
    Zotero.Prefs.unregisterObserver(observer);

    const dragged = shellHeight(first);
    assert.approximately(dragged, before + 90, 2, "the drag resized the chat");

    // Another paper in the library pane.
    await win.ZoteroPane.selectItem(fixtures[1].parentItemId);
    const second = await openPanel(libraryDetails(), fixtures[1].parentItemId);
    assert.approximately(
      shellHeight(second),
      dragged,
      2,
      "another paper's chat opens at the dragged height",
    );

    // A reader tab builds its own panel.
    const reader = (await Zotero.Reader.open(
      fixtures[0].pdfAttachmentId,
    )) as _ZoteroTypes.ReaderInstance;
    readers.push(reader);
    await reader._initPromise;
    await reader._waitForReader();
    win.Zotero_Tabs.select(reader.tabID);
    const readerDetails = await until(
      () => getReaderContextPanelForTab(win.document, reader.tabID),
      "the reader's item pane",
    );
    const inReader = await openPanel(readerDetails, fixtures[0].parentItemId);
    assert.approximately(
      shellHeight(inReader),
      dragged,
      2,
      "the reader tab's chat opens at the dragged height",
    );

    assert.equal(writes, 1, "the drag saves the height once, on release");
    assert.approximately(
      Number(Zotero.Prefs.get(HEIGHT_PREF, true)),
      dragged,
      2,
      "the saved height is the dragged height",
    );

    // A drag in the reader tab moves the library pane's open panel too.
    await drag(inReader, 40);
    const draggedAgain = shellHeight(inReader);
    assert.approximately(draggedAgain, dragged + 40, 2, "the reader drag");
    win.Zotero_Tabs.select("zotero-pane");
    await until(
      () => Math.abs(shellHeight(second) - draggedAgain) <= 2,
      "the library pane's panel follows the reader drag",
    );
  });
});
