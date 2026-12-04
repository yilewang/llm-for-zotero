import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The History pane can shrink below the width of its full header. Too narrow
 * for both Paper chat and Library chat, the mode switch folds to the current
 * chat; hovering it drops the other chat down beneath, where a click
 * switches to it. Widened again, the switch unfolds.
 */
describe("workflow: folded chat mode switch in a narrow History pane", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Folded switch paper",
      pdfTitle: "Folded switch PDF",
    });
  });

  after(async function () {
    await api.closeStandalone().catch(() => undefined);
    if (fixture) await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("folds to the current chat, drops the other down on hover, and unfolds when wide", async function () {
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.resizeStandaloneWindow(1100, 700);
    await api.clickStandaloneTab("paper");
    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as any;
    const doc = win.document as Document;
    const root = doc.querySelector<HTMLElement>(
      "#llmforzotero-standalone-chat-root",
    )!;
    const group = root.querySelector<HTMLElement>(
      "#llm-standalone-mode-switch",
    )!;
    const controls = root.querySelector<HTMLElement>(
      ".llm-standalone-sidebar-header-controls",
    )!;
    const divider = root.querySelector<HTMLElement>(
      ".llm-standalone-sidebar-resizer",
    )!;
    const tab = (mode: "paper" | "open") =>
      group.querySelector<HTMLButtonElement>(`[data-tab="${mode}"]`)!;
    const shown = (element: Element) =>
      win.getComputedStyle(element).visibility !== "hidden" &&
      Number(win.getComputedStyle(element).opacity) > 0.99;
    const frame = () =>
      new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => resolve()),
      );
    const settle = async () => {
      await frame();
      await frame();
      await Zotero.Promise.delay(250);
    };
    const key = (name: string) =>
      divider.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: name, bubbles: true }),
      );
    const moveMouseTo = (x: number, y: number) =>
      win.windowUtils.sendMouseEvent("mousemove", x, y, 0, 0, 0);

    try {
      // Default width: both tabs show side by side.
      await settle();
      assert.notEqual(
        group.dataset.folded,
        "true",
        "unfolded at default width",
      );
      const fullWidth = controls.getBoundingClientRect().width;
      assert.isTrue(shown(tab("paper")) && shown(tab("open")));

      // Narrowest width: the pane goes below the full header's width.
      key("Home");
      await settle();
      const minimum = Number(divider.getAttribute("aria-valuemin"));
      assert.isBelow(
        minimum,
        fullWidth - 20,
        "the pane can shrink below the unfolded header",
      );
      assert.equal(group.dataset.folded, "true", "folded at the minimum");
      assert.isTrue(shown(tab("paper")), "the current chat shows");
      assert.isFalse(shown(tab("open")), "the other chat hides");

      // Dragging re-measures the header every frame. Folded, that must not
      // start the hidden tab's fade, or "Library chat" flickers while
      // the divider moves.
      for (const step of ["ArrowRight", "ArrowLeft", "ArrowRight"]) {
        key(step);
        await frame();
        assert.equal(group.dataset.folded, "true", `still folded (${step})`);
        assert.isEmpty(
          tab("open").getAnimations(),
          `no fade starts on the hidden tab (${step})`,
        );
        assert.equal(
          win.getComputedStyle(tab("open")).opacity,
          "0",
          `the hidden tab stays hidden (${step})`,
        );
      }
      key("Home");
      await settle();
      const box = group.getBoundingClientRect();
      assert.isAtMost(
        box.right,
        divider.getBoundingClientRect().left + 0.5,
        "the folded switch fits the pane",
      );
      assert.equal(tab("paper").textContent, "Paper chat");

      // Hover: the other chat drops down beneath, named in full.
      moveMouseTo(box.left + box.width / 2, box.top + box.height / 2);
      await settle();
      assert.isTrue(shown(tab("open")), "hover drops the other chat down");
      const current = tab("paper").getBoundingClientRect();
      const other = tab("open").getBoundingClientRect();
      assert.isAtLeast(other.top, current.bottom, "it sits under the current");
      assert.closeTo(other.left, current.left, 0.5);
      // Folded, the dropped-down tab names its chat in full.
      assert.equal(
        win.getComputedStyle(tab("open"), "::after").content,
        "attr(aria-label)",
      );
      assert.equal(tab("open").getAttribute("aria-label"), "Library chat");
      const x = other.left + other.width / 2;
      const y = other.top + other.height / 2;
      assert.isTrue(
        tab("open").contains(doc.elementFromPoint(x, y)),
        "the dropped-down chat takes the pointer",
      );

      // A click there switches chats; the switch stays folded.
      moveMouseTo(x, y);
      win.windowUtils.sendMouseEvent("mousedown", x, y, 0, 1, 0);
      win.windowUtils.sendMouseEvent("mouseup", x, y, 0, 1, 0);
      await settle();
      assert.equal(tab("open").getAttribute("aria-pressed"), "true");
      assert.equal(group.dataset.folded, "true");
      moveMouseTo(5, win.innerHeight - 5);
      await settle();
      assert.isTrue(shown(tab("open")), "Library chat is now the one shown");
      assert.isFalse(shown(tab("paper")), "Paper chat hides");

      // Widened again: both tabs side by side.
      divider.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
      await settle();
      assert.notEqual(group.dataset.folded, "true", "unfolds when wide");
      assert.isTrue(shown(tab("paper")) && shown(tab("open")));
    } finally {
      divider.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
    }
  });
});
