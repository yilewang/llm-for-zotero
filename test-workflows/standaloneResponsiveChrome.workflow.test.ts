import { assert } from "chai";
import {
  checkChatPagePush,
  checkSelectedTabInsets,
} from "./helpers/chatModePagePush";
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
    // The mode switch lives in the chat's top row, so it stays in view.
    const modeSwitch = win.document.querySelector<HTMLElement>(
      ".llm-standalone-tab-row > #llm-standalone-mode-switch",
    )!;
    assert.equal(win.getComputedStyle(modeSwitch)?.visibility, "visible");
    assert.isTrue(
      widths.some((width) => width > 1 && width < before - 10),
      `Expected intermediate collapse frames: ${JSON.stringify(widths)}`,
    );
    await api.resizeStandaloneWindow(900, 650);
    const deadline = Date.now() + 2500;
    while (
      Math.abs(sidebar.getBoundingClientRect().width - before) > 1 &&
      Date.now() < deadline
    ) {
      await Zotero.Promise.delay(40);
    }
    assert.closeTo(
      sidebar.getBoundingClientRect().width,
      before,
      1,
      `Sidebar state ${sidebar.getAttribute("data-sidebar-state")} at window width ${win.innerWidth}`,
    );
    await api.toggleStandaloneSidebar();
    const hover = await api.hoverStandaloneSidebarToggle();
    assert.equal(hover.sidebarWidthPx, 0);
    assert.isAbove(hover.sidebarPanelWidthPx ?? 0, 100);
  });

  it("pushes the loaded history with the conversation in both directions", async function () {
    await api.resizeStandaloneWindow(1100, 650);
    if (
      win.document.querySelector<HTMLElement>(".llm-standalone-sidebar")
        ?.dataset.sidebarState === "collapsed"
    )
      await api.toggleStandaloneSidebar();
    await api.clickStandaloneTab("paper");
    const paperTitle = "Read the paper methods";
    const libraryTitle = "Compare library studies";
    await api.seedStandaloneConversation([{ role: "user", text: paperTitle }]);
    const root = win.document.querySelector<HTMLElement>(
      "#llmforzotero-standalone-chat-root",
    )!;
    const list = root.querySelector<HTMLElement>(
      ".llm-standalone-sidebar-list",
    )!;
    const library = await api.seedHistoryConversation({
      system: "upstream",
      kind: "global",
      userText: libraryTitle,
      assistantText: "Library summary",
    });
    try {
      await checkChatPagePush(
        root,
        "left",
        () => api.clickStandaloneTab("open"),
        list,
        libraryTitle,
      );
      assert.notInclude(list.textContent, paperTitle);
      await checkChatPagePush(
        root,
        "right",
        () => api.clickStandaloneTab("paper"),
        list,
        paperTitle,
      );
      assert.notInclude(list.textContent, libraryTitle);
    } finally {
      await api.deleteSeededHistoryConversation(library);
    }
  });

  it("opens the current paper chat in a separate window from its title menu and exports from the follower's More menu", async function () {
    await api.clickStandaloneTab("paper");
    const current = await api.seedStandaloneConversation([
      { role: "user", text: "Which paper is open?" },
      { role: "assistant", text: "Responsive chrome." },
    ]);
    const doc = win.document;
    doc.querySelector<HTMLElement>(".llm-standalone-title-trigger")!.click();
    const menu = doc.querySelector<HTMLElement>(".llm-standalone-more-menu")!;
    assert.isOk(
      menu.querySelector('[data-action="show-in-library"]'),
      "a paper chat's title menu shows its paper in the library",
    );
    assert.isNull(menu.querySelector('[data-action="rename"]'));
    const openItem = menu.querySelector<HTMLButtonElement>(
      '[data-action="open-in-new-window"]',
    )!;
    const deleteItem = menu.querySelector<HTMLButtonElement>(
      '[data-action="delete"]',
    )!;
    const menuRect = menu.getBoundingClientRect(),
      itemRect = openItem.getBoundingClientRect();
    assert.isAbove(
      itemRect.left - menuRect.left,
      2,
      "focus fits inside the popup",
    );
    assert.closeTo(
      itemRect.left - menuRect.left,
      menuRect.right - itemRect.right,
      0.5,
    );
    assert.notEqual(
      win.getComputedStyle(openItem, "::before")!.maskImage,
      "none",
    );
    openItem.focus();
    const press = (key: string) =>
      doc.activeElement!.dispatchEvent(
        new (win as any).KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    press("ArrowDown");
    assert.equal(doc.activeElement, deleteItem);
    press("ArrowUp");
    assert.equal(doc.activeElement, openItem);
    openItem.click();
    try {
      const deadline = Date.now() + 6000;
      let follower: Document | undefined;
      while (Date.now() < deadline) {
        const candidate = api.getTornChatWindowsForTest()[0]?.document;
        const panel = candidate?.querySelector<HTMLElement>(
          ".llm-standalone-content #llm-main",
        );
        if (Number(panel?.dataset.itemId) === current.conversationKey) {
          follower = candidate;
          break;
        }
        await Zotero.Promise.delay(40);
      }
      assert.isOk(follower, "the detached window opened the same conversation");
      follower!.querySelector<HTMLButtonElement>(".llm-follower-more")!.click();
      follower!
        .querySelector<HTMLButtonElement>(
          '.llm-standalone-more-menu [data-action="export"]',
        )!
        .click();
      assert.isAbove(
        follower!
          .querySelector(".llm-standalone-export-popup")!
          .getBoundingClientRect().width,
        0,
      );
    } finally {
      await api.closeTornChatWindowsForTest();
    }
  });

  it("scales the history toggle with the font shortcuts in both toolbar positions", async function () {
    const doc = win.document;
    const root = doc.getElementById("llmforzotero-standalone-chat-root")!;
    const toggle = root.querySelector<HTMLButtonElement>(
      ".llm-standalone-nav-toggle",
    )!;
    const currentSize = () =>
      Math.round(
        100 *
          parseFloat(
            win.getComputedStyle(root)!.getPropertyValue("--llm-font-scale"),
          ),
      );
    const originalSize = currentSize();
    const setSize = (percent: number) => {
      const steps = Math.round((percent - currentSize()) / 10);
      for (let i = 0; i < Math.abs(steps); i++) {
        doc.dispatchEvent(
          // The platform's Accel key (Cmd on a Mac), as the user presses.
          new (win as any).KeyboardEvent("keydown", {
            key: steps > 0 ? "=" : "-",
            metaKey: Boolean(Zotero.isMac),
            ctrlKey: !Zotero.isMac,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      assert.equal(currentSize(), percent);
    };
    try {
      for (const width of [1100, 500]) {
        await api.resizeStandaloneWindow(width, 650);
        assert.equal(
          toggle.getAttribute("aria-expanded"),
          String(width === 1100),
        );
        for (const percent of [80, 120, 180]) {
          setSize(percent);
          const glyph = win.getComputedStyle(toggle, "::before")!;
          const bounds = toggle.getBoundingClientRect();
          assert.closeTo(parseFloat(glyph.width), (15 * percent) / 100, 0.1);
          assert.closeTo(
            parseFloat(glyph.height),
            parseFloat(glyph.width),
            0.1,
          );
          assert.isAtLeast(bounds.width, parseFloat(glyph.width));
          assert.isAtLeast(bounds.height, parseFloat(glyph.height));
        }
      }
    } finally {
      setSize(originalSize);
    }
  });

  it("keeps the mode switch centred in the top row and restores the sidebar after dragging it closed", async function () {
    const doc = win.document;
    const root = doc.querySelector<HTMLElement>(
      "#llmforzotero-standalone-chat-root",
    )!;
    // Top row: the mode switch at the centre, the chat's actions and the
    // side panel toggle at the right. Second row: the chat's title.
    const bar = root.querySelector<HTMLElement>(".llm-standalone-tab-row")!;
    const titleRow = root.querySelector<HTMLElement>(
      ".llm-standalone-content-wrapper > .llm-standalone-content-title",
    )!;
    assert.equal(bar.nextElementSibling, titleRow);
    const title = titleRow.querySelector<HTMLElement>(
      ".llm-standalone-content-title-text",
    )!;
    // The title opens the chat's menu; the top row has no More button.
    const more = titleRow.querySelector<HTMLElement>(
      ".llm-standalone-title-trigger",
    )!;
    assert.isNull(bar.querySelector(".llm-standalone-more"));
    assert.isEmpty(
      Array.from(titleRow.querySelectorAll("button")),
      "the title row holds only the title",
    );
    const menu = root.querySelector<HTMLElement>(".llm-standalone-more-menu")!;
    await api.clickStandaloneTab("paper");
    assert.equal(title.textContent, "Responsive chrome");
    const icon = title.previousElementSibling as HTMLElement;
    assert.isTrue(icon.classList.contains("llm-standalone-title-icon"));
    assert.equal(icon.dataset.kind, "paper");
    const group = root.querySelector<HTMLElement>(
      "#llm-standalone-mode-switch",
    )!;
    const checkTabLabels = (selected: "paper" | "open") => {
      for (const [mode, label] of [
        ["paper", "Paper"],
        ["open", "Library"],
      ]) {
        const tab = group.querySelector(`[data-tab="${mode}"]`)!;
        assert.equal(
          tab.textContent,
          mode === selected ? label + " chat" : label,
        );
        assert.equal(tab.getAttribute("aria-label"), label + " chat");
        assert.equal(
          tab.getAttribute("aria-pressed"),
          String(mode === selected),
        );
        assert.isNull(tab.querySelector("svg, img"));
      }
    };
    checkTabLabels("paper");
    await api.resizeStandaloneWindow(1100, 650);
    assert.isAbove(title.getBoundingClientRect().width, 0);
    assert.equal(group.parentElement, bar);
    const wrapper = root
      .querySelector(".llm-standalone-content-wrapper")!
      .getBoundingClientRect();
    const centred = group.getBoundingClientRect();
    assert.closeTo(
      (centred.left + centred.right) / 2,
      (wrapper.left + wrapper.right) / 2,
      1,
      "the switch sits at the centre of the chat's top row",
    );
    const checkSidebarLabelsFit = () => {
      const bounds = group.getBoundingClientRect();
      const row = bar.getBoundingClientRect();
      const split = divider.getBoundingClientRect();
      assert.closeTo(
        row.top + row.height / 2,
        bounds.top + bounds.height / 2,
        0.5,
      );
      assert.isAtLeast(bounds.left, split.right - 0.5);
      assert.isAtMost(
        bounds.right,
        root
          .querySelector(".llm-standalone-tab-row-trailing")!
          .getBoundingClientRect().left + 0.5,
      );
      // The title row rises a little into the top row's lower padding,
      // but stays clear of the switch.
      assert.isAtLeast(
        titleRow.getBoundingClientRect().top,
        bounds.bottom - 0.5,
        "the title row sits under the switch",
      );
      if (more.hidden) {
        assert.isEmpty(
          title.textContent,
          "only an unnamed chat hides its heading",
        );
      } else {
        assert.isAtLeast(title.getBoundingClientRect().left, split.right - 0.5);
      }

      for (const button of Array.from(
        group.querySelectorAll("button"),
      ) as HTMLButtonElement[]) {
        const range = doc.createRange();
        range.selectNodeContents(
          button.querySelector(".llm-header-mode-tab-label")!,
        );
        const label = button.textContent || "";
        const text = range.getBoundingClientRect();
        const cell = button.getBoundingClientRect();
        assert.equal(range.getClientRects()?.length, 1, label);
        // Keep the segmented control's horizontal padding.
        assert.isAtLeast(text.left - cell.left, 9.5, label);
        assert.isAtLeast(cell.right - text.right, 9.5, label);
        assert.isAtMost(cell.right, group.getBoundingClientRect().right, label);
      }
    };
    const divider = root.querySelector<HTMLElement>(
      ".llm-standalone-sidebar-resizer",
    )!;
    try {
      divider.dispatchEvent(
        new (win as any).KeyboardEvent("keydown", {
          key: "Home",
          bubbles: true,
        }),
      );
      assert.equal(
        divider.getAttribute("aria-valuenow"),
        divider.getAttribute("aria-valuemin"),
      );
      for (const scale of [0.8, 1, 1.8]) {
        root.style.setProperty("--llm-font-scale", String(scale));
        for (const mode of ["paper", "open"] as const) {
          await api.clickStandaloneTab(mode);
          checkTabLabels(mode);
          await checkSelectedTabInsets(group);
          checkSidebarLabelsFit();
        }
      }
    } finally {
      divider.dispatchEvent(
        new (win as any).MouseEvent("dblclick", { bubbles: true }),
      );
    }
    const sidebar = root.querySelector<HTMLElement>(".llm-standalone-sidebar")!;
    const panel = sidebar.querySelector<HTMLElement>(
      ".llm-standalone-sidebar-panel",
    )!;
    const toggle = sidebar.querySelector<HTMLButtonElement>(
      ".llm-standalone-nav-toggle",
    )!;
    const checkClosed = () => {
      assert.equal(sidebar.dataset.sidebarState, "collapsed");
      assert.isTrue(panel.inert);
      assert.isTrue(bar.contains(group));
      assert.isTrue(bar.contains(toggle));
      const nav = toggle.getBoundingClientRect();
      assert.isAtMost(nav.right, group.getBoundingClientRect().left);
      assert.equal(toggle.getAttribute("aria-expanded"), "false");
    };

    await api.toggleStandaloneSidebar();
    checkClosed();
    assert.equal(win.getComputedStyle(group)?.visibility, "visible");
    checkTabLabels("open");
    await api.hoverStandaloneSidebarToggle();
    assert.isFalse(panel.contains(group));
    assert.isFalse(panel.inert);
    for (const tab of Array.from(
      group.querySelectorAll(".llm-standalone-tab"),
    ) as HTMLElement[]) {
      const r = tab.getBoundingClientRect();
      assert.isTrue(
        tab.contains(doc.elementFromPoint(r.left + 2, r.top + r.height / 2)),
      );
    }
    await api.toggleStandaloneSidebar();

    const sendMouse = (type: string, x: number, y: number) =>
      (win as any).windowUtils.sendMouseEvent(
        type,
        x,
        y,
        0,
        type === "mousemove" ? 0 : 1,
        0,
      );
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => resolve()),
      );
    const startDrag = () => {
      const rect = divider.getBoundingClientRect();
      const x = Math.floor(rect.left + rect.width / 2);
      const y = Math.floor(rect.top + rect.height / 2);
      const hit = doc.elementFromPoint(x, y);
      assert.isTrue(
        divider.contains(hit),
        "Expected divider at " + x + ", hit " + hit?.className,
      );
      sendMouse("mousedown", x, y);
      return { x, y };
    };
    const start = startDrag();
    const minimum = Number(divider.getAttribute("aria-valuemin"));
    const newWidth = minimum + 42;
    const endX = start.x + newWidth - panel.getBoundingClientRect().width;
    sendMouse("mousemove", endX, start.y);
    await nextFrame();
    sendMouse("mouseup", endX, start.y);
    assert.closeTo(panel.getBoundingClientRect().width, newWidth, 1);
    const closing = startDrag();
    sendMouse("mousemove", closing.x - (newWidth - minimum) - 5, closing.y);
    await nextFrame();
    assert.equal(sidebar.dataset.sidebarState, "expanded");
    sendMouse("mousemove", 25, closing.y);
    await nextFrame();
    checkClosed();
    sendMouse("mouseup", 25, closing.y);
    await api.toggleStandaloneSidebar();
    assert.closeTo(panel.getBoundingClientRect().width, newWidth, 1);
    assert.isFalse(panel.inert);
    checkTabLabels("open");

    divider.focus();
    divider.dispatchEvent(
      new (win as any).KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }),
    );
    checkClosed();
    assert.equal(doc.activeElement, toggle);
    await api.toggleStandaloneSidebar();
    divider.dispatchEvent(
      new (win as any).MouseEvent("dblclick", { bubbles: true }),
    );
    assert.equal(group.parentElement, bar);
    await api.clickStandaloneTab("paper");
    checkTabLabels("paper");
    const checkRow = (row: HTMLElement, width: number, scale: number) => {
      const bounds = row.getBoundingClientRect();
      const controls = (
        Array.from(row.querySelectorAll("button")) as HTMLElement[]
      )
        .map((b) => b.getBoundingClientRect())
        .filter((r) => r.width > 0);
      let previous = bounds.left;
      for (const r of controls) {
        assert.isAtLeast(
          r.left,
          previous - 0.5,
          `Toolbar controls must fit at width ${width}, scale ${scale}: ${JSON.stringify(controls.map((r) => [r.left, r.right]))}`,
        );
        assert.isAtMost(r.right, bounds.right + 0.5);
        assert.closeTo(r.top + r.height / 2, bounds.top + bounds.height / 2, 1);
        previous = r.right;
      }
    };
    for (const scale of [1, 1.8]) {
      root.style.setProperty("--llm-font-scale", String(scale));
      for (const width of [1000, 700, 550, 500]) {
        await api.resizeStandaloneWindow(width, 650);
        checkRow(bar, width, scale);
        checkRow(titleRow, width, scale);
        assert.equal(
          titleRow.nextElementSibling?.className,
          "llm-standalone-content",
        );
        more.click();
        const exportButton = bar.querySelector(".llm-standalone-icon-export")!;
        assert.equal(
          Boolean(menu.querySelector('[data-action="export"]')),
          !exportButton.getBoundingClientRect().width,
        );
        assert.isOk(menu.querySelector('[data-action="delete"]'));
        assert.isNull(bar.querySelector(".llm-standalone-icon-clear"));
        doc.dispatchEvent(
          new (win as any).KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
          }),
        );
        assert.equal(more.getAttribute("aria-expanded"), "false");
      }
    }
    await api.resizeStandaloneWindow(1100, 650);
    if (sidebar.dataset.sidebarState === "collapsed")
      await api.toggleStandaloneSidebar();
    await checkChatPagePush(root, "left", () => api.clickStandaloneTab("open"));
    checkTabLabels("open");
    await api.startNewStandaloneConversation();
    assert.isTrue(
      more.hidden,
      "an unnamed library chat has no duplicate heading",
    );
  });

  it("stretches the chat column from its edge handles and the More menu, and resets it", async function () {
    const key = "extensions.zotero.llmforzotero.standaloneChatWidth";
    Zotero.Prefs.clear(key, true);
    try {
      await api.resizeStandaloneWindow(1800, 800);
      const doc = win.document;
      const wrapper = doc.querySelector<HTMLElement>(
        ".llm-standalone-content-wrapper",
      )!;
      const panel = wrapper.querySelector<HTMLElement>(
        '[data-standalone="true"].llm-panel',
      )!;
      const right = wrapper.querySelector<HTMLElement>(
        ".llm-standalone-width-handle-right",
      )!;
      const width = () => panel.getBoundingClientRect().width;
      const settle = async (check: () => boolean, label: string) => {
        const deadline = Date.now() + 2500;
        while (!check() && Date.now() < deadline) {
          await Zotero.Promise.delay(40);
        }
        assert.isTrue(check(), label);
      };
      const reading = width();
      assert.isAtMost(reading, 1281, "the default reading column");
      assert.isAbove(
        wrapper.clientWidth,
        1500,
        "room for the 1440 px step in a " + win.innerWidth + " px window",
      );
      // The handle stands on the column's edge, hidden until hovered.
      assert.closeTo(
        right.getBoundingClientRect().left + 8,
        panel.getBoundingClientRect().right,
        2,
      );
      assert.equal(win.getComputedStyle(right, "::before")?.opacity, "0");

      // Drag the right edge 70 px out: both edges move, so the column
      // follows the pointer to 1420 px, centred, with no snapping.
      const r = right.getBoundingClientRect();
      const x = Math.floor(r.left + r.width / 2);
      const y = Math.floor(r.top + r.height / 2);
      assert.isTrue(right.contains(doc.elementFromPoint(x, y)));
      const send = (type: string, at: number) =>
        (win as any).windowUtils.sendMouseEvent(
          type,
          at,
          y,
          0,
          type === "mousemove" ? 0 : 1,
          0,
        );
      const frame = wrapper.querySelector<HTMLElement>(
        ".llm-standalone-width-frame",
      )!;
      const left = wrapper.querySelector<HTMLElement>(
        ".llm-standalone-width-handle-left",
      )!;
      assert.equal(win.getComputedStyle(frame)!.display, "none");
      send("mousedown", x);
      send("mousemove", x + 40);
      assert.closeTo(width(), 1360, 1, "the column follows the pointer");
      assert.equal(frame.textContent, "1360 px");
      assert.equal(
        Zotero.Prefs.get(key, true),
        "",
        "nothing is saved until the drag ends",
      );
      send("mousemove", x + 70);
      // While held, both edge lines show in blue and the tinted frame over
      // the column shows the width.
      assert.equal(win.getComputedStyle(frame)!.display, "flex");
      assert.equal(frame.textContent, "1420 px");
      assert.closeTo(
        frame.getBoundingClientRect().width,
        panel.getBoundingClientRect().width,
        2,
        "the frame covers the column",
      );
      // The lines fade in, so wait for the transition to end.
      const line = (handle: HTMLElement) =>
        win.getComputedStyle(handle, "::before")!;
      await settle(
        () => line(left).opacity === "1" && line(right).opacity === "1",
        "both edge lines show while held",
      );
      assert.equal(line(left).backgroundColor, line(right).backgroundColor);
      // The whole edge reacts, but the line is only its middle section.
      assert.isAtMost(parseFloat(line(right).height), 120);
      assert.isAbove(right.getBoundingClientRect().height, 300);
      send("mouseup", x + 70);
      assert.equal(win.getComputedStyle(frame)!.display, "none");
      await settle(
        () => Zotero.Prefs.get(key, true) === "1420",
        "dragging saves 1420 px, got " + Zotero.Prefs.get(key, true),
      );
      assert.closeTo(width(), 1420, 1);
      const p = panel.getBoundingClientRect();
      const w = wrapper.getBoundingClientRect();
      assert.closeTo(p.left - w.left, w.right - p.right, 2, "still centred");

      // The More menu shows the same width and steps it to the next steps.
      doc.querySelector<HTMLButtonElement>("#llm-text-size")!.click();
      const menu = await (async () => {
        await settle(
          () => Boolean(doc.getElementById("llm-text-size-menu")),
          "menu",
        );
        return doc.getElementById("llm-text-size-menu")!;
      })();
      const value = menu.querySelector("[data-llm-composer-chat-width-value]")!;
      assert.equal(value.textContent, "1420 px");
      const larger = menu.querySelector<HTMLButtonElement>(
        '[data-llm-composer-chat-width-step="larger"]',
      )!;
      larger.click();
      assert.equal(Zotero.Prefs.get(key, true), "1440");
      larger.click();
      larger.click();
      assert.equal(Zotero.Prefs.get(key, true), "full");
      assert.closeTo(width(), panel.parentElement!.clientWidth, 1);
      assert.equal(value.textContent, "Full width");
      menu
        .querySelector<HTMLButtonElement>(
          '[data-llm-composer-chat-width-step="reset"]',
        )!
        .click();
      assert.equal(Zotero.Prefs.get(key, true), "");
      assert.closeTo(width(), reading, 1);

      // A double-click on a handle resets too.
      menu
        .querySelector<HTMLButtonElement>(
          '[data-llm-composer-chat-width-step="smaller"]',
        )!
        .click();
      assert.closeTo(width(), 1120, 1);
      right.dispatchEvent(
        new (win as any).MouseEvent("dblclick", { bubbles: true }),
      );
      assert.equal(Zotero.Prefs.get(key, true), "");
      assert.closeTo(width(), reading, 1);
    } finally {
      Zotero.Prefs.clear(key, true);
    }
  });

  it("steps the chat width from the reading column a small window shows", async function () {
    const key = "extensions.zotero.llmforzotero.standaloneChatWidth";
    Zotero.Prefs.clear(key, true);
    try {
      await api.resizeStandaloneWindow(1200, 800);
      const doc = win.document;
      if (doc.getElementById("llm-text-size-menu")) {
        doc.querySelector<HTMLButtonElement>("#llm-text-size")!.click();
      }
      const panel = doc.querySelector<HTMLElement>(
        '.llm-standalone-content-wrapper [data-standalone="true"].llm-panel',
      )!;
      const width = () => Math.round(panel.getBoundingClientRect().width);
      const reading = width();
      assert.isBelow(reading, 1120, "a small window narrows the default");
      doc.querySelector<HTMLButtonElement>("#llm-text-size")!.click();
      const menu = doc.getElementById("llm-text-size-menu")!;
      assert.exists(menu);
      const value = menu.querySelector("[data-llm-composer-chat-width-value]")!;
      assert.equal(value.textContent, `${reading} px`, "shows what it shows");
      const step = (name: string) =>
        menu
          .querySelector<HTMLButtonElement>(
            `[data-llm-composer-chat-width-step="${name}"]`,
          )!
          .click();
      // Wider goes to the next step above the reading column, never back
      // to it, and 1280 px stays 1280 px even in this window.
      const steps = [800, 960, 1120, 1280];
      for (const next of steps.filter((px) => px > reading)) {
        step("larger");
        assert.equal(Zotero.Prefs.get(key, true), String(next));
        assert.isAtLeast(width(), reading);
      }
      step("reset");
      assert.equal(Zotero.Prefs.get(key, true), "");
      assert.equal(width(), reading);
      step("smaller");
      assert.isBelow(width(), reading, "narrower narrows");
      doc.querySelector<HTMLButtonElement>("#llm-text-size")!.click();
    } finally {
      Zotero.Prefs.clear(key, true);
    }
  });
});
