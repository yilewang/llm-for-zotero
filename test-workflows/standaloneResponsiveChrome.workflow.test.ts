import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: standalone responsive chrome", function () {
  this.timeout(45000);
  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let win: Window;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Responsive chrome",
      pdfTitle: "Responsive chrome PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    win = (Zotero as any).LLMForZotero.data.standaloneWindow;
  });

  afterEach(async function () {
    await api.closeStandalone();
    if (fixture) await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("lets a standalone answer use its whole column and restores the reading width", async function () {
    const key = "extensions.zotero.llmforzotero.standaloneFullWidth";
    const saved = Zotero.Prefs.get(key, true);
    const doc = win.document;
    const root = doc.getElementById("llmforzotero-standalone-chat-root")!;
    // Fixed container sizes make this independent of the monitor and sidebar.
    const host = doc.createElement("div");
    host.style.cssText =
      "position:fixed;left:0;top:0;container-type:inline-size;width:1600px;visibility:hidden";
    const panel = doc.createElement("div");
    panel.className = "llm-panel";
    panel.dataset.standalone = "true";
    const answer = doc.createElement("div");
    answer.className = "llm-message-wrapper assistant";
    const markdown = doc.createElement("div");
    markdown.className = "llm-rendered-markdown";
    const p = doc.createElement("p");
    p.textContent = "A long paragraph of text. ".repeat(90);
    markdown.append(p);
    answer.append(markdown);
    panel.append(answer);
    host.append(panel);
    root.append(host);
    const toggle = async (on: boolean) => {
      Zotero.Prefs.set(key, on, true);
      const until = Date.now() + 3000;
      while (root.dataset.fullChatWidth !== String(on) && Date.now() < until)
        await Zotero.Promise.delay(40);
      assert.equal(root.dataset.fullChatWidth, String(on));
    };
    try {
      await toggle(false);
      const measure = win.getComputedStyle(p)!.maxWidth;
      assert.notEqual(measure, "none");
      const width = panel.getBoundingClientRect().width;
      assert.isAtMost(width, 1281);
      await toggle(true);
      assert.closeTo(panel.getBoundingClientRect().width, 1600, 1);
      assert.equal(win.getComputedStyle(p)!.maxWidth, "none");
      host.style.width = "380px";
      assert.closeTo(panel.getBoundingClientRect().width, 380, 1);
      host.style.width = "1600px";
      await toggle(false);
      assert.closeTo(panel.getBoundingClientRect().width, width, 1);
      assert.equal(win.getComputedStyle(p)!.maxWidth, measure);
    } finally {
      host.remove();
      if (saved === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, saved as boolean, true);
    }
  });

  it("keeps each embedded header row on one line at every font size", async function () {
    const doc = win.document;
    const panel = doc.createElement("div");
    panel.className = "llm-panel";
    // The native XUL window has no HTML body. Keep this fixture independent
    // of the window's flex layout so each requested width is measured exactly.
    panel.style.position = "fixed";
    panel.style.left = "0";
    panel.style.top = "0";
    const header = doc
      .querySelector(".llm-header")!
      .cloneNode(true) as HTMLElement;
    panel.appendChild(header);
    (doc.body || doc.documentElement).appendChild(panel);
    try {
      const paperTabLabel = panel.querySelector(
        "#llm-paper-chat-tab .llm-header-mode-tab-label",
      ) as HTMLElement;
      const toggleRow = header.querySelector(
        ".llm-header-toggle-row",
      ) as HTMLElement;
      const navRow = header.querySelector(".llm-header-nav-row") as HTMLElement;
      const tabGroup = header.querySelector(
        ".llm-header-mode-tabs",
      ) as HTMLElement;
      assert.isOk(paperTabLabel, "the paper tab renders its label");
      assert.isOk(toggleRow, "the toggle row is rendered");
      assert.isOk(navRow, "the actions row is rendered");
      // The cloned header comes from a live panel that may hide its rows.
      toggleRow.style.display = "";
      const historyBar = header.querySelector(
        "#llm-history-bar",
      ) as HTMLElement;
      historyBar.style.display = "inline-flex";
      const runtimeWrapper = header.querySelector(
        "#llm-header-runtime-controls",
      ) as HTMLElement;
      runtimeWrapper.style.display = "";
      for (const label of ["Paper chat", "Web chat"]) {
        paperTabLabel.textContent = label;
        for (const scale of [0.8, 1.2, 1.8]) {
          panel.style.setProperty("--llm-font-scale", String(scale));
          for (const width of [320, 340, 380, 500]) {
            panel.style.width = `${width}px`;
            await new Promise<void>((resolve) =>
              win.requestAnimationFrame(() => resolve()),
            );
            const bounds = header.getBoundingClientRect();
            const buttons = (
              Array.from(
                header.querySelectorAll("button"),
              ) as HTMLButtonElement[]
            )
              .map((button) => button.getBoundingClientRect())
              .filter((rect) => rect.width > 0 && rect.height > 0);
            const context = `${label}, ${width}px, scale ${scale}`;
            for (const button of Array.from(
              header.querySelectorAll(".llm-header-actions button"),
            ) as Element[]) {
              // This fixture clones the standalone header, so it is
              // Independent (the document has no data-llm-sidebar-layout).
              // Two buttons may be hidden: More, which shows only when the
              // Stacked row folds, and Task progress, which code hides with
              // an inline display:none.
              if (win.getComputedStyle(button)?.display === "none") {
                assert.isTrue(
                  button.id === "llm-header-more" ||
                    (button as HTMLElement).style.display === "none",
                  `Only More or a code-hidden button may be hidden: ${context}`,
                );
                continue;
              }
              assert.closeTo(
                button.getBoundingClientRect().width,
                bounds.width <= 380 ? 24 : 28,
                0.5,
                `Action-button padding must be preserved: ${context}`,
              );
            }
            for (const button of Array.from(
              header.querySelectorAll(".llm-history-new, .llm-history-toggle"),
            ) as Element[]) {
              assert.closeTo(
                button.getBoundingClientRect().width,
                bounds.width <= 380 ? 24 : 28,
                0.5,
                `History buttons keep their hit area: ${context}`,
              );
            }
            // The header's eight controls; runtimes are picked in the
            // composer's runtime menu, not here.
            assert.lengthOf(
              buttons,
              8,
              `All header controls visible: ${context}`,
            );
            const toggleRowRect = toggleRow.getBoundingClientRect();
            const navRowRect = navRow.getBoundingClientRect();
            for (const [row, rowButtons] of [
              [
                toggleRow,
                Array.from(toggleRow.querySelectorAll("button")) as Element[],
              ],
              [
                navRow,
                Array.from(navRow.querySelectorAll("button")) as Element[],
              ],
            ] as const) {
              const rects = rowButtons
                .map((button) => button.getBoundingClientRect())
                .filter((rect) => rect.width > 0 && rect.height > 0);
              assert.isAbove(rects.length, 0, context);
              for (const rect of rects) {
                assert.closeTo(
                  (rect.top + rect.bottom) / 2,
                  (rects[0].top + rects[0].bottom) / 2,
                  0.5,
                  `Each header row must stay on one line: ${context}`,
                );
                const rowRect = row.getBoundingClientRect();
                assert.isAtLeast(rect.top, rowRect.top - 0.5, context);
                assert.isAtMost(rect.bottom, rowRect.bottom + 0.5, context);
              }
            }
            assert.isAtMost(
              toggleRowRect.bottom,
              navRowRect.top + 0.5,
              `The toggle row sits above the actions row: ${context}`,
            );
            const tabsRect = tabGroup.getBoundingClientRect();
            assert.closeTo(
              tabsRect.left + tabsRect.width / 2,
              toggleRowRect.left + toggleRowRect.width / 2,
              1,
              `The mode toggle is centered: ${context}`,
            );
            for (const [index, rect] of buttons.entries()) {
              assert.isAtLeast(rect.left, bounds.left - 0.5, context);
              assert.isAtMost(rect.right, bounds.right + 0.5, context);
              for (const other of buttons.slice(index + 1)) {
                const overlaps =
                  Math.min(rect.right, other.right) -
                    Math.max(rect.left, other.left) >
                    0.5 &&
                  Math.min(rect.bottom, other.bottom) -
                    Math.max(rect.top, other.top) >
                    0.5;
                assert.isFalse(overlaps, `Header buttons overlap: ${context}`);
              }
            }
          }
        }
      }
    } finally {
      panel.remove();
    }
  });

  it("animates the occupied sidebar width to zero when narrowing the window", async function () {
    await api.resizeStandaloneWindow(900, 650);
    const sidebar = win.document.querySelector(".llm-standalone-sidebar")!;
    const before = sidebar.getBoundingClientRect().width;
    const widths: number[] = [];
    const start = win.performance!.now();
    const sampling = new Promise<void>((resolve) => {
      const sample = () => {
        widths.push(sidebar.getBoundingClientRect().width);
        if (win.performance!.now() - start < 600)
          win.requestAnimationFrame(sample);
        else resolve();
      };
      win.requestAnimationFrame(sample);
    });
    await api.resizeStandaloneWindow(650, 650);
    await sampling;
    assert.equal(sidebar.getAttribute("data-sidebar-state"), "collapsed");
    assert.equal(sidebar.getBoundingClientRect().width, 0);
    assert.isTrue(
      widths.some((width) => width > 1 && width < before - 10),
      `Expected intermediate collapse frames: ${JSON.stringify(widths)}`,
    );
    await api.resizeStandaloneWindow(900, 650);
    assert.closeTo(sidebar.getBoundingClientRect().width, before, 1);
    await api.toggleStandaloneSidebar();
    const hover = await api.hoverStandaloneSidebarToggle();
    assert.equal(hover.sidebarWidthPx, 0);
    assert.isAbove(hover.sidebarPanelWidthPx ?? 0, 100);
  });

  it("keeps the tab row clear of the tabs and compacts title actions in sync", async function () {
    const doc = win.document;
    const root = doc.querySelector(
      "#llmforzotero-standalone-chat-root",
    ) as HTMLElement;
    const rect = (selector: string) =>
      doc.querySelector(selector)!.getBoundingClientRect();
    const actionWidth = () => rect(".llm-standalone-icon-export").width;
    await api.resizeStandaloneWindow(1000, 650);
    const wideAction = actionWidth();
    for (const scale of [1, 1.8]) {
      root.style.setProperty("--llm-font-scale", String(scale));
      for (const width of [700, 550, 500]) {
        await api.resizeStandaloneWindow(width, 650);
        const leading = rect(".llm-standalone-tab-row-leading");
        const tabs = rect(".llm-standalone-tab-row .llm-standalone-tab-group");
        assert.isAtMost(
          leading.right,
          tabs.left + 0.5,
          `Controls overlap tabs at ${width}px / scale ${scale}`,
        );
        assert.isAtMost(tabs.right, win.innerWidth);
        for (const tab of Array.from(
          doc.querySelectorAll(".llm-standalone-tab-row .llm-standalone-tab"),
        ) as HTMLElement[]) {
          assert.isAtMost(
            tab.scrollWidth,
            tab.clientWidth + 1,
            "Tab label must remain fully visible",
          );
        }
        assert.closeTo(
          actionWidth(),
          rect(".llm-standalone-icon-clear").width,
          0.01,
          "Action widths must match within subpixel DOMRect rounding",
        );
      }
    }
    await api.hoverStandaloneSidebarToggle();
    for (const tab of Array.from(
      doc.querySelectorAll(".llm-standalone-tab-row .llm-standalone-tab"),
    ) as HTMLElement[]) {
      const bounds = tab.getBoundingClientRect();
      assert.isTrue(
        tab.contains(
          doc.elementFromPoint(bounds.left + 2, bounds.top + bounds.height / 2),
        ),
        "Hover sidebar must not cover the tab's leading edge",
      );
    }
    assert.isBelow(
      actionWidth(),
      wideAction,
      "Export and trash spacing must compact with the toolbar",
    );
  });
});
