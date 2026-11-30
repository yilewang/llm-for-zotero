import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The chat composer's More ("⋯") button and its Text size menu, in the real
 * item-pane sidebar: the menu steps the panel font scale that Settings and
 * Cmd/Ctrl + - 0 also change, marks the default (120%) and resets to it;
 * the button shows only while the pointer is over it and Send, or while its
 * menu is open, and is the first control the action row hides when it runs
 * short.
 */

declare const Zotero: any;

describe("workflow: composer text size menu", function () {
  this.timeout(90_000);
  const FONT_PREF = "extensions.zotero.llmforzotero.panelFontScale";
  let api: WorkflowTestApi;
  let win: any;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let savedFontScale: unknown;
  let savedPaneWidth = "";

  async function until<T>(
    read: () => T,
    label: string,
  ): Promise<NonNullable<T>> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value as NonNullable<T>;
      await Zotero.Promise.delay(40);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  async function openPanel(): Promise<HTMLElement> {
    win.Zotero_Tabs?.select?.("zotero-pane");
    await win.ZoteroPane.selectItem(fixture.parentItemId);
    const details = win.document.getElementById("zotero-item-details");
    const section = await until(
      () => details.querySelector(".llm-dedicated-chat-pane"),
      "the chat section",
    );
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        "chat" ||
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
    return until(() => {
      const panel = section.querySelector("#llm-main") as HTMLElement | null;
      return panel?.dataset.handlersInitialized &&
        panel.getBoundingClientRect().width > 0
        ? panel
        : null;
    }, "the sidebar chat panel");
  }

  const shown = (node: Element | null) =>
    Boolean(
      node &&
      (node as HTMLElement).getClientRects().length &&
      win.getComputedStyle(node).display !== "none",
    );
  const moreButton = (panel: HTMLElement) =>
    panel.querySelector("#llm-text-size") as HTMLButtonElement;
  const menu = (panel: HTMLElement) =>
    panel.querySelector("#llm-text-size-menu") as HTMLElement | null;
  const menuValue = (panel: HTMLElement) =>
    menu(panel)?.querySelector('[data-llm-composer-text-size-value="true"]')
      ?.textContent || "";
  const step = (panel: HTMLElement, name: string) =>
    (
      menu(panel)!.querySelector(
        `[data-llm-composer-text-size-step="${name}"]`,
      ) as HTMLButtonElement
    ).click();
  const fontScale = (panel: HTMLElement) =>
    panel.style.getPropertyValue("--llm-font-scale");
  /** The row's state once the layout settles on `width` for the panel. */
  async function rowAt(panel: HTMLElement, width: string) {
    panel.style.maxWidth = width;
    await Zotero.Promise.delay(400);
    const row = panel.querySelector(".llm-actions") as HTMLElement;
    const model = panel.querySelector("#llm-model-toggle") as HTMLElement;
    const slotWidth = (selector: string) =>
      (panel.querySelector(selector) as HTMLElement).getBoundingClientRect()
        .width;
    return {
      more: shown(moreButton(panel)),
      modelFull: !model.classList.contains("llm-model-btn-collapsed"),
      modelWidth: slotWidth("#llm-model-dropdown"),
      effortWidth: slotWidth("#llm-reasoning-dropdown"),
      overflowPx: row.scrollWidth - row.clientWidth,
    };
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    savedFontScale = Zotero.Prefs.get(FONT_PREF, true);
    const pane = win.document.getElementById("zotero-item-pane");
    savedPaneWidth = pane?.getAttribute("width") || "";
    // A sidebar wide enough for the full row, More included.
    pane?.setAttribute("width", "720");
    fixture = await api.createPaperWithPdfFixture({
      title: "Composer text size",
      pdfTitle: "Composer text size fixture",
    });
  });

  after(async function () {
    const panel = (await openPanel().catch(() => null)) as HTMLElement | null;
    if (panel) panel.style.maxWidth = "";
    const pane = win.document.getElementById("zotero-item-pane");
    if (savedPaneWidth) pane?.setAttribute("width", savedPaneWidth);
    else pane?.removeAttribute("width");
    if (savedFontScale === undefined) Zotero.Prefs.clear(FONT_PREF, true);
    else Zotero.Prefs.set(FONT_PREF, savedFontScale, true);
  });

  it("steps the chat's text size from the More menu, in step with the shortcut and the saved setting", async function () {
    const panel = await openPanel();
    const more = await until(
      () => (shown(moreButton(panel)) ? moreButton(panel) : null),
      "the More button beside Send",
    );
    assert.equal(more.textContent, "⋯");
    assert.equal(more.nextElementSibling, null, "More's slot holds only More");
    assert.equal(
      (
        more.parentElement?.nextElementSibling as HTMLElement | null
      )?.querySelector("#llm-send")?.id,
      "llm-send",
      "More sits just left of Send",
    );
    // The thin dots read faint in the secondary color: More takes the color
    // of the row's other icons, at rest and on hover.
    const upload = panel.querySelector("#llm-upload-file") as HTMLElement;
    assert.equal(
      win.getComputedStyle(more).color,
      win.getComputedStyle(upload).color,
      "More has the other icons' color",
    );

    // At rest it is invisible but keeps its place; open, it shows.
    assert.equal(win.getComputedStyle(more).opacity, "0", "More rests hidden");

    // Start at the default.
    more.click();
    await until(() => menu(panel), "the Text size menu");
    if (menuValue(panel) !== "120%") step(panel, "reset");
    await until(() => menuValue(panel) === "120%", "the default size");
    await until(
      () => win.getComputedStyle(more).opacity === "1",
      "More to show while its menu is open",
    );
    assert.notInclude(
      menu(panel)!.textContent ?? "",
      "default size",
      "the default is marked by its dot only, with no caption",
    );
    const reset = menu(panel)!.querySelector(
      '[data-llm-composer-text-size-step="reset"]',
    ) as HTMLButtonElement;
    assert.isTrue(reset.disabled, "Reset waits at the default");
    assert.equal(more.getAttribute("aria-expanded"), "true");
    const menuRect = menu(panel)!.getBoundingClientRect();
    const moreRect = more.getBoundingClientRect();
    assert.isAtMost(menuRect.bottom, moreRect.top, "the menu opens above");
    assert.closeTo(menuRect.right, moreRect.right, 1, "right-aligned to More");
    const menuFontBefore = win.getComputedStyle(menu(panel)!).fontSize;

    step(panel, "larger");
    await until(() => menuValue(panel) === "130%", "one step larger");
    assert.equal(fontScale(panel), "1.3", "the panel scales");
    await until(
      () => Zotero.Prefs.get(FONT_PREF, true) === 130,
      "the size to be saved",
    );
    assert.isFalse(reset.disabled);
    assert.equal(
      win.getComputedStyle(menu(panel)!).fontSize,
      menuFontBefore,
      "the menu keeps its own size",
    );
    assert.closeTo(
      menu(panel)!.getBoundingClientRect().right,
      menuRect.right,
      1,
      "the menu stays put under the pointer",
    );

    // Cmd/Ctrl + in the panel moves the same size, and the open menu shows it.
    const input = panel.querySelector("#llm-input") as HTMLElement;
    input.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "=",
        code: "Equal",
        metaKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(() => menuValue(panel) === "140%", "the shortcut's step");
    assert.equal(fontScale(panel), "1.4");

    step(panel, "reset");
    await until(() => menuValue(panel) === "120%", "Reset");
    assert.equal(fontScale(panel), "1.2");
    await until(
      () => Zotero.Prefs.get(FONT_PREF, true) === 120,
      "the default to be saved",
    );

    // Escape closes the menu; so does opening the model menu.
    panel.ownerDocument.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await until(() => !menu(panel), "Escape to close the menu");
    assert.equal(more.getAttribute("aria-expanded"), "false");
    more.click();
    await until(() => menu(panel), "the menu again");
    (panel.querySelector("#llm-model-toggle") as HTMLElement).click();
    await until(() => !menu(panel), "the model menu to close it");
    panel.ownerDocument.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });

  it("hides More first when the row runs short, and never next to collapsed labels", async function () {
    const panel = await openPanel();
    const wide = await rowAt(panel, "");
    assert.isTrue(
      wide.more,
      `More shows in a wide row: ${JSON.stringify(wide)}`,
    );
    assert.isTrue(wide.modelFull);

    // The row's own overflow (a pixel or two of button borders), with More
    // hidden; More must add none.
    const reference = await rowAt(panel, "220px");
    let sawHidden = false;
    for (let width = 520; width >= 220; width -= 20) {
      const state = await rowAt(panel, `${width}px`);
      const label = `${width}px: ${JSON.stringify(state)}`;
      assert.isAtMost(state.overflowPx, reference.overflowPx, `${label} fits`);
      if (state.more) {
        // Only beside the model and effort at their full width.
        assert.closeTo(state.modelWidth, wide.modelWidth, 0.5, label);
        assert.closeTo(state.effortWidth, wide.effortWidth, 0.5, label);
      } else sawHidden = true;
    }
    assert.isTrue(sawHidden, "a narrow row hides More");
    const narrow = await rowAt(panel, "220px");
    assert.isFalse(narrow.more);
    assert.isFalse(narrow.modelFull, "the narrowest row shows icons only");

    const back = await rowAt(panel, "");
    assert.isTrue(back.more, "More comes back when the room does");
  });
});
