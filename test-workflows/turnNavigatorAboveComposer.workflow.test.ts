/**
 * The turn navigator (the dashes at the chat's left edge) stays on the chat
 * above the floating shortcut chips and composer: its box and its lowest
 * marker end above them, in the standalone window and in the side panel,
 * in the light and the dark theme. Its marks also keep clear space before
 * the answer text, so they never crowd the text or a quote's bar.
 */
import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

const THEME_PREF = "browser.theme.toolbar-theme";
const PARAGRAPH =
  "Place fields drift over days while the population code stays readable. ".repeat(
    12,
  );

describe("workflow: turn navigator above the composer", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];

  async function until(check: () => boolean, message: string, ms = 10000) {
    const deadline = Date.now() + ms;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(40);
    assert.isTrue(check(), message);
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
  });

  after(async function () {
    Zotero.Prefs.clear(THEME_PREF, true);
    await api.closeStandalone();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    await api.reset();
  });

  /** Least clear space, in px, between the marks and the answer text. */
  const MIN_TEXT_GAP = 12;

  /** Where the navigator and its lowest marker end, and where the floor starts. */
  function measure(main: HTMLElement) {
    const nav = main.querySelector(".llm-turn-navigator") as HTMLElement;
    const markers = Array.from(
      main.querySelectorAll(".llm-turn-navigator-marker"),
    ) as HTMLElement[];
    const shortcuts = main.querySelector("#llm-shortcuts") as HTMLElement;
    const composer = main.querySelector(
      ":scope > .llm-input-section",
    ) as HTMLElement;
    // An open Task progress block stands in for the shortcuts, right on the
    // box: the row it replaced keeps its place above it, with nothing in it.
    const block = main.querySelector("#llm-task-strip") as HTMLElement | null;
    const blockOpen = Boolean(block) && !block!.hidden;
    const tops = [blockOpen ? block! : shortcuts, composer]
      .map((node) => node?.getBoundingClientRect())
      .filter((rect) => rect && rect.height > 0)
      .map((rect) => rect!.top);
    const viewport = nav
      .querySelector(".llm-turn-navigator-viewport")
      ?.getBoundingClientRect();
    // A marker shows only where the navigator's viewport shows it.
    const shown = markers
      .map((marker) => marker.getBoundingClientRect())
      .filter(
        (rect) =>
          rect.height > 0 &&
          (!viewport ||
            (rect.bottom > viewport.top && rect.top < viewport.bottom)),
      );
    const dashRight = Math.max(
      ...(
        Array.from(
          main.querySelectorAll(".llm-turn-navigator-dash"),
        ) as HTMLElement[]
      ).map((dash) => dash.getBoundingClientRect().right),
    );
    const answer = main.querySelector(".llm-bubble.assistant") as HTMLElement;
    return {
      hidden: nav.hidden,
      textGap: Math.round(answer.getBoundingClientRect().left - dashRight),
      markers: markers.length,
      navBottom: Math.round(nav.getBoundingClientRect().bottom),
      lowestMarker: shown.length
        ? Math.round(Math.max(...shown.map((rect) => rect.bottom)))
        : null,
      floorTop: Math.round(Math.min(...tops)),
    };
  }

  function check(label: string, place: ReturnType<typeof measure>) {
    assert.isFalse(place.hidden, `${label}: the navigator shows`);
    assert.isAtMost(
      place.navBottom,
      place.floorTop,
      `${label}: the navigator ends above the chips and composer ${JSON.stringify(place)}`,
    );
    assert.isNotNull(place.lowestMarker, `${label}: a marker shows`);
    assert.isAtMost(
      place.lowestMarker!,
      place.floorTop,
      `${label}: its lowest marker is above the chips and composer ${JSON.stringify(place)}`,
    );
    assert.isAtLeast(
      place.textGap,
      MIN_TEXT_GAP,
      `${label}: the marks keep clear space before the answer text ${JSON.stringify(place)}`,
    );
  }

  async function bothThemes(label: string, main: () => HTMLElement) {
    for (const [theme, value] of [
      ["light", 1],
      ["dark", 0],
    ] as const) {
      Zotero.Prefs.set(THEME_PREF, value, true);
      await Zotero.Promise.delay(400);
      check(`${label}, ${theme}`, measure(main()));
    }
  }

  it("ends above the chips and composer in the standalone window", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Navigator floor paper",
      pdfTitle: "Navigator floor paper",
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.resizeStandaloneWindow(1200, 760);
    const turns: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (let index = 0; index < 12; index++) {
      turns.push({ role: "user", text: `Question ${index + 1}` });
      turns.push({ role: "assistant", text: PARAGRAPH });
    }
    await api.seedStandaloneConversation(turns);
    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as any;
    const main = () =>
      win.document.querySelector(
        ".llm-standalone-content #llm-main",
      ) as HTMLElement;
    await until(
      () =>
        main()?.querySelectorAll(".llm-turn-navigator-marker").length >= 12 &&
        !(main().querySelector(".llm-turn-navigator") as HTMLElement).hidden,
      "the standalone navigator lists the questions",
    );
    await bothThemes("standalone", main);

    // The column's stretch handles run along its edges, where a wide
    // column brings the navigator; the navigator's marks stay clickable.
    try {
      for (const width of ["", "full"]) {
        const root = win.document.getElementById(
          "llmforzotero-standalone-chat-root",
        ) as HTMLElement;
        if (width)
          root.style.setProperty("--llm-standalone-chat-max-width", "100cqw");
        else root.style.removeProperty("--llm-standalone-chat-max-width");
        await Zotero.Promise.delay(100);
        const nav = main().querySelector(".llm-turn-navigator") as HTMLElement;
        const handle = win.document.querySelector(
          ".llm-standalone-width-handle-left",
        ) as HTMLElement;
        const viewport = nav
          .querySelector(".llm-turn-navigator-viewport")!
          .getBoundingClientRect();
        const shown = (
          Array.from(
            nav.querySelectorAll(".llm-turn-navigator-marker"),
          ) as HTMLElement[]
        )
          .map((marker) => marker.getBoundingClientRect())
          .filter(
            (rect) =>
              rect.height > 0 &&
              rect.top >= viewport.top &&
              rect.bottom <= viewport.bottom,
          );
        assert.isAbove(shown.length, 0, `${width || "default"}: marks show`);
        const h = handle.getBoundingClientRect();
        const overlapping = shown.filter(
          (rect) => rect.right > h.left && rect.left < h.right,
        );
        for (const rect of shown) {
          const hit = win.document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          assert.isTrue(
            nav.contains(hit),
            `${width || "default"}: a mark is not covered by the stretch handle (${overlapping.length} overlap it)`,
          );
        }
      }
    } finally {
      win.document
        .getElementById("llmforzotero-standalone-chat-root")
        ?.style.removeProperty("--llm-standalone-chat-max-width");
    }
  });

  it("ends above the chips and composer with Task progress shown", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Navigator floor task paper",
      pdfTitle: "Navigator floor task paper",
    });
    fixtures.push(fixture);
    const libraryID = Zotero.Libraries.userLibraryID;
    const collection = new Zotero.Collection();
    (collection as { libraryID: number }).libraryID = libraryID;
    collection.name = `Navigator floor ${Date.now()}`;
    await collection.saveTx();
    try {
      await api.openStandaloneForItem(fixture.parentItemId);
      await api.resizeStandaloneWindow(1200, 760);
      await api.clickStandaloneTab("open");
      const win = (Zotero as any).LLMForZotero.data.standaloneWindow as any;
      const main = () =>
        win.document.querySelector(
          ".llm-standalone-content #llm-main",
        ) as HTMLElement;
      await until(() => Boolean(main()), "the standalone window shows a chat");
      await api.seedTaskProgressConversation({
        surface: "standalone",
        turns: Array.from({ length: 6 }, (_, turn) => ({
          runId: `nav-floor-${Date.now()}-${turn}`,
          user: {
            text: `Question ${turn + 1}`,
            selectedCollectionContexts: [
              { collectionId: collection.id, name: collection.name, libraryID },
            ],
          },
          answer: PARAGRAPH,
          events: [{ type: "final", text: PARAGRAPH }] as never,
        })),
      });
      await api.reopenTaskProgressConversation({ surface: "standalone" });
      await until(() => {
        api.flushTaskProgress();
        // In the window Task progress is a chip that leads the shortcuts.
        const chip = main().querySelector(
          "#llm-shortcuts > .llm-task-chip",
        ) as HTMLElement | null;
        return (
          Boolean(chip) &&
          chip!.getClientRects().length > 0 &&
          main().querySelectorAll(".llm-turn-navigator-marker").length >= 6 &&
          !(main().querySelector(".llm-turn-navigator") as HTMLElement).hidden
        );
      }, "the Task progress chip and the navigator show");
      await bothThemes("standalone with Task progress", main);
    } finally {
      await collection.eraseTx().catch(() => undefined);
    }
  });

  it("ends above the open Task progress block in the side panel", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Navigator floor block paper",
      pdfTitle: "Navigator floor block paper",
    });
    fixtures.push(fixture);
    const libraryID = Zotero.Libraries.userLibraryID;
    const collection = new Zotero.Collection();
    (collection as { libraryID: number }).libraryID = libraryID;
    collection.name = `Navigator block ${Date.now()}`;
    await collection.saveTx();
    const item = Zotero.Items.get(fixture.parentItemId);
    item.addToCollection(collection.id);
    await item.saveTx();
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const host = () =>
      Zotero.getMainWindow().document.querySelector(
        `[data-workflow-panel-id="${panel.panelId}"]`,
      ) as HTMLElement;
    const outer = host().closest("[data-llm-workflow-test]") as HTMLElement;
    const previous = outer.getAttribute("style");
    // Wide enough for the navigator to show beside the answers.
    outer.style.left = "0";
    outer.style.width = "760px";
    outer.style.height = "760px";
    outer.style.zIndex = "99999";
    try {
      await api.seedTaskProgressConversation({
        panelId: panel.panelId,
        turns: Array.from({ length: 6 }, (_, turn) => ({
          runId: `nav-block-${Date.now()}-${turn}`,
          user: {
            text: `Question ${turn + 1}`,
            selectedCollectionContexts: [
              { collectionId: collection.id, name: collection.name, libraryID },
            ],
          },
          answer: PARAGRAPH,
          events: [{ type: "final", text: PARAGRAPH }] as never,
        })),
      });
      await api.reopenTaskProgressConversation({ panelId: panel.panelId });
      const main = () => host().querySelector("#llm-main") as HTMLElement;
      const chip = () =>
        main().querySelector(
          "#llm-shortcuts > .llm-task-chip",
        ) as HTMLElement | null;
      const block = () =>
        main().querySelector("#llm-task-strip") as HTMLElement;
      const blockOpen = () =>
        Boolean(block()) &&
        !block().hidden &&
        block().getBoundingClientRect().height > 40;
      await until(() => {
        api.flushTaskProgress();
        return (
          (blockOpen() ||
            (Boolean(chip()) && chip()!.getClientRects().length > 0)) &&
          main().querySelectorAll(".llm-turn-navigator-marker").length >= 6
        );
      }, "Task progress and the navigator's marks show");
      if ((main().querySelector(".llm-turn-navigator") as HTMLElement).hidden) {
        // Too narrow for the navigator here: nothing to overlap.
        this.skip();
      }
      if (!blockOpen()) chip()!.click();
      await until(blockOpen, "the chip opens the block");
      // The block's opening motion ends before it is measured.
      await Zotero.Promise.delay(600);
      await bothThemes("side panel with the Task progress block", main);
    } finally {
      if (previous === null) outer.removeAttribute("style");
      else outer.setAttribute("style", previous);
      await collection.eraseTx().catch(() => undefined);
    }
  });

  it("ends above the chips and composer in the side panel", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Navigator floor side paper",
      pdfTitle: "Navigator floor side paper",
    });
    fixtures.push(fixture);
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    for (let index = 0; index < 6; index++)
      await api.seedPanelStoredTurn(
        panel.panelId,
        `Question ${index + 1}`,
        PARAGRAPH,
      );
    const host = () =>
      Zotero.getMainWindow().document.querySelector(
        `[data-workflow-panel-id="${panel.panelId}"]`,
      ) as HTMLElement;
    const main = () => host().querySelector("#llm-main") as HTMLElement;
    await until(
      () =>
        Boolean(main()) &&
        main().querySelectorAll(".llm-turn-navigator-marker").length >= 2,
      "the side panel navigator lists the questions",
    );
    const nav = () =>
      main().querySelector(".llm-turn-navigator") as HTMLElement;
    if (nav().hidden) {
      // Too narrow for the navigator here: nothing to overlap.
      this.skip();
    }
    await bothThemes("side panel", main);
  });
});
