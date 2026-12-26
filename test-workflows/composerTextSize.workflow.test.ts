import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { clickWithRealMouse, pressRealKey } from "./helpers/realKeys";

/**
 * The chat composer's More ("⋯") button and its Text size menu, in the real
 * item-pane sidebar: the menu steps the panel font scale that Settings and
 * Cmd/Ctrl + - 0 also change, marks the default (130%) and resets to it;
 * the button shows only while the pointer is over it and Send, or while its
 * menu is open, and is the first control the action row hides when it runs
 * short. Under the Text size block, a folded Advanced section changes the
 * message typography that Settings › Message typography also changes.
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
  const TYPOGRAPHY_PREFS = [
    "messageLineSpacing",
    "messageParagraphSpacing",
    "messageWordSpacing",
    "messageFontFamily",
  ].map((key) => `extensions.zotero.llmforzotero.${key}`);
  const savedTypography = new Map<string, unknown>();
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
    return {
      more: shown(moreButton(panel)),
      // "full" (name + effort word), "gauge" (name + gauge) or "icon".
      modelMode: model.dataset.labelMode || "",
      modelWidth: (
        panel.querySelector("#llm-model-dropdown") as HTMLElement
      ).getBoundingClientRect().width,
      nameCutOffPx: model.scrollWidth - model.clientWidth,
      overflowPx: row.scrollWidth - row.clientWidth,
    };
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    savedFontScale = Zotero.Prefs.get(FONT_PREF, true);
    for (const pref of TYPOGRAPHY_PREFS) {
      savedTypography.set(pref, Zotero.Prefs.get(pref, true));
    }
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
    for (const pref of TYPOGRAPHY_PREFS) {
      const saved = savedTypography.get(pref);
      if (saved === undefined) Zotero.Prefs.clear(pref, true);
      else Zotero.Prefs.set(pref, saved, true);
    }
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
    if (menuValue(panel) !== "130%") step(panel, "reset");
    await until(() => menuValue(panel) === "130%", "the default size");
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
    await until(() => menuValue(panel) === "140%", "one step larger");
    assert.equal(fontScale(panel), "1.4", "the panel scales");
    await until(
      () => Zotero.Prefs.get(FONT_PREF, true) === 140,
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
    // The platform's own Accel key alone: Cmd+Ctrl+= is another shortcut.
    const input = panel.querySelector("#llm-input") as HTMLElement;
    input.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "=",
        code: "Equal",
        metaKey: Boolean(Zotero.isMac),
        ctrlKey: !Zotero.isMac,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(() => menuValue(panel) === "150%", "the shortcut's step");
    assert.equal(fontScale(panel), "1.5");

    step(panel, "reset");
    await until(() => menuValue(panel) === "130%", "Reset");
    assert.equal(fontScale(panel), "1.3");
    await until(
      () => Zotero.Prefs.get(FONT_PREF, true) === 130,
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

  it("steps the text size from the panel beside a PDF while the library's panel is in the window too", async function () {
    const library = await openPanel();
    const reader = (await Zotero.Reader.open(fixture.pdfAttachmentId, {
      pageIndex: 0,
    })) as any;
    const contextPane = win.document.getElementById("zotero-context-pane");
    const paneWidth = contextPane.style.width;
    try {
      await reader._initPromise;
      win.ZoteroContextPane.collapsed = false;
      contextPane.style.width = "460px";
      const panel = await until(
        () =>
          (
            Array.from(
              win.document.querySelectorAll("#llm-main"),
            ) as HTMLElement[]
          ).find(
            (node) =>
              node !== library &&
              node.dataset.handlersInitialized &&
              node.getBoundingClientRect().width > 300,
          ),
        "the chat beside the PDF",
      );
      assert.equal(
        win.document.querySelector("#llm-main"),
        library,
        "the library's hidden panel comes first in the window",
      );
      // The PDF may take the keyboard again as it loads: click the chat box
      // until it keeps it, as a person would.
      await reader._waitForReader?.();
      const input = panel.querySelector("#llm-input") as HTMLElement;
      win.focus();
      let held = false;
      for (let attempt = 0; attempt < 20 && !held; attempt += 1) {
        input.scrollIntoView({ block: "center" });
        clickWithRealMouse(input);
        await Zotero.Promise.delay(250);
        held = win.document.activeElement === input;
      }
      assert.isTrue(held, "the chat box has the keyboard");
      const before = Number(fontScale(panel));
      const mod = Zotero.isMac ? { metaKey: true } : { ctrlKey: true };
      pressRealKey("=", { code: "Equal", keyCode: 187, ...mod });
      await until(
        () => Number(fontScale(panel)) > before,
        "the zoom key makes the text larger",
      );
      pressRealKey("-", { code: "Minus", keyCode: 189, ...mod });
      await until(
        () => Number(fontScale(panel)) === before,
        "the zoom key makes it smaller again",
      );
    } finally {
      contextPane.style.width = paneWidth;
      win.Zotero_Tabs.close(reader.tabID);
    }
  });

  it("hides More first when the row runs short, and never next to collapsed labels", async function () {
    const panel = await openPanel();
    const wide = await rowAt(panel, "");
    assert.isTrue(
      wide.more,
      `More shows in a wide row: ${JSON.stringify(wide)}`,
    );
    assert.equal(wide.modelMode, "full");

    // The row's own overflow (a pixel or two of button borders), with More
    // hidden; More must add none.
    const reference = await rowAt(panel, "220px");
    let sawHidden = false;
    for (let width = 520; width >= 220; width -= 20) {
      const state = await rowAt(panel, `${width}px`);
      const label = `${width}px: ${JSON.stringify(state)}`;
      assert.isAtMost(state.overflowPx, reference.overflowPx, `${label} fits`);
      // The model name is never cut off: it gives way to the gauge first.
      if (state.modelMode !== "icon")
        assert.isAtMost(state.nameCutOffPx, 1, `${label} shows the full name`);
      if (state.more) {
        // Only beside the model button showing its name and effort word.
        assert.equal(state.modelMode, "full", label);
        assert.closeTo(state.modelWidth, wide.modelWidth, 0.5, label);
      } else sawHidden = true;
    }
    assert.isTrue(sawHidden, "a narrow row hides More");
    const narrow = await rowAt(panel, "220px");
    assert.isFalse(narrow.more);
    assert.equal(
      narrow.modelMode,
      "icon",
      "the narrowest row shows the gauge only",
    );

    const back = await rowAt(panel, "");
    assert.isTrue(back.more, "More comes back when the room does");
  });

  it("changes message spacing and font from the folded Advanced section", async function () {
    const panel = await openPanel();
    const more = await until(
      () => (shown(moreButton(panel)) ? moreButton(panel) : null),
      "the More button beside Send",
    );
    const q = <T extends Element>(selector: string) =>
      menu(panel)?.querySelector(selector) as T | null;
    const toggle = () =>
      q<HTMLButtonElement>("[data-llm-composer-typography-toggle]")!;
    const body = () => q<HTMLElement>("[data-llm-composer-typography-body]")!;
    const changedDot = () =>
      q<HTMLElement>("[data-llm-composer-typography-changed]")!;
    const value = (key: string) =>
      q(`[data-llm-composer-typography-value="${key}"]`)?.textContent || "";
    const stepper = (key: string, direction: 1 | -1) =>
      q<HTMLButtonElement>(
        `[data-llm-composer-typography-step="${key}:${direction}"]`,
      )!;
    const preset = (name: string) =>
      q<HTMLButtonElement>(`[data-llm-composer-typography-preset="${name}"]`)!;
    const resetAll = () =>
      q<HTMLButtonElement>("[data-llm-composer-typography-reset]")!;
    const cssVar = (name: string) => panel.style.getPropertyValue(name).trim();

    more.click();
    await until(() => menu(panel), "the More menu");
    // Start from the defaults.
    toggle().click();
    if (!resetAll().disabled) resetAll().click();
    await until(() => resetAll().disabled, "the default typography");
    toggle().click();

    // Folded when the menu opens, below the Text size block.
    assert.equal(toggle().getAttribute("aria-expanded"), "false");
    assert.isFalse(shown(body()), "Advanced starts folded");
    assert.isFalse(shown(changedDot()), "no dot at the defaults");
    const textSizeValue = q('[data-llm-composer-text-size-value="true"]')!;
    assert.isTrue(
      Boolean(
        textSizeValue.compareDocumentPosition(toggle()) &
        win.Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      "Advanced sits under Text size",
    );

    toggle().click();
    await until(() => shown(body()), "Advanced to unfold");
    assert.equal(toggle().getAttribute("aria-expanded"), "true");
    assert.equal(value("lineSpacing"), "150%");
    assert.equal(value("paragraphSpacing"), "12 px");
    assert.equal(value("wordSpacing"), "0 px");
    assert.isTrue(stepper("lineSpacing", -1).disabled, "150% is the minimum");
    assert.isTrue(stepper("wordSpacing", -1).disabled, "0 px is the minimum");
    assert.equal(preset("Default").getAttribute("aria-pressed"), "true");
    // Each preset holds its picture and name inside its own border.
    for (const name of ["Compact", "Default", "Airy"]) {
      const button = preset(name);
      const box = button.getBoundingClientRect();
      const label = (
        button.lastElementChild as HTMLElement
      ).getBoundingClientRect();
      const style = win.getComputedStyle(button);
      assert.isAtMost(
        label.bottom,
        box.bottom,
        `${name}'s name fits its button: ${JSON.stringify({
          box: [box.top, box.bottom],
          label: [label.top, label.bottom],
          height: style.height,
          minHeight: style.minHeight,
          maxHeight: style.maxHeight,
          display: style.display,
          appearance: style.appearance,
          overflow: style.overflow,
        })}`,
      );
    }
    const lineRow = stepper(
      "lineSpacing",
      1,
    ).parentElement!.getBoundingClientRect();
    assert.isAtMost(
      preset("Airy").getBoundingClientRect().bottom,
      lineRow.top,
      "the presets sit above the Line spacing row",
    );
    const menuRight = menu(panel)!.getBoundingClientRect().right;

    // A step changes the panel, the saved setting and the readout.
    stepper("paragraphSpacing", 1).click();
    await until(() => value("paragraphSpacing") === "14 px", "one step up");
    assert.equal(cssVar("--llm-message-paragraph-spacing"), "14px");
    await until(
      () => Zotero.Prefs.get(TYPOGRAPHY_PREFS[1], true) === 14,
      "the paragraph spacing to be saved",
    );
    assert.equal(preset("Default").getAttribute("aria-pressed"), "false");
    assert.isFalse(resetAll().disabled);
    assert.closeTo(
      menu(panel)!.getBoundingClientRect().right,
      menuRight,
      1,
      "the menu stays right-aligned to More",
    );

    // A preset sets all three spacings and leaves the font alone.
    preset("Airy").click();
    await until(() => value("lineSpacing") === "190%", "the Airy preset");
    assert.equal(value("paragraphSpacing"), "20 px");
    assert.equal(value("wordSpacing"), "1 px");
    assert.equal(cssVar("--llm-message-line-height"), "1.9");
    assert.equal(cssVar("--llm-message-word-spacing"), "1px");
    assert.equal(preset("Airy").getAttribute("aria-pressed"), "true");

    // The font list writes the message font.
    const font = q<HTMLSelectElement>("[data-llm-composer-typography-font]")!;
    // The font list opens in the window's own select popup, outside the
    // menu: a press on one of its options must not close the menu (which
    // would drop the dropdown before it picks the option).
    font.focus();
    // The window builds its select popup the first time a list opens.
    const fontRect = font.getBoundingClientRect();
    const fx = fontRect.left + fontRect.width / 2;
    const fy = fontRect.top + fontRect.height / 2;
    win.windowUtils.sendMouseEvent("mousedown", fx, fy, 0, 1, 0);
    win.windowUtils.sendMouseEvent("mouseup", fx, fy, 0, 1, 0);
    const dropdown = await until(
      () => win.document.getElementById("ContentSelectDropdown"),
      "the window's select popup",
    );
    assert.ok(dropdown, "the window has the select popup");
    const option = (dropdown!.querySelector("menuitem") ??
      dropdown!.querySelector("menupopup") ??
      dropdown) as Element;
    option.dispatchEvent(
      new win.PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    assert.ok(menu(panel), "a press in the font list keeps the menu open");
    assert.isTrue(font.isConnected, "the font list stays in the menu");
    font.value = "serif";
    font.dispatchEvent(new win.Event("change", { bubbles: true }));
    await until(
      () => cssVar("--llm-message-font-family") === "serif",
      "the serif font",
    );
    await until(
      () => Zotero.Prefs.get(TYPOGRAPHY_PREFS[3], true) === "serif",
      "the font to be saved",
    );

    // In a window that has the keyboard the list really opened, and Escape
    // would close only the list: let it go first.
    (dropdown!.querySelector("menupopup") as any)?.hidePopup?.();
    await until(() => !(dropdown as any).open, "the font list to close");

    panel.ownerDocument.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await until(() => !menu(panel), "Escape to close the menu");

    // Reopened, Advanced is folded again and its dot shows the change.
    more.click();
    await until(() => menu(panel), "the menu again");
    assert.isFalse(shown(body()), "folded again on reopen");
    assert.isTrue(shown(changedDot()), "the dot marks changed settings");

    toggle().click();
    await until(() => shown(body()), "Advanced to unfold again");
    resetAll().click();
    await until(() => resetAll().disabled, "Reset all");
    assert.equal(value("lineSpacing"), "150%");
    assert.equal(value("paragraphSpacing"), "12 px");
    assert.equal(value("wordSpacing"), "0 px");
    assert.equal(font.isConnected ? font.value : "", "");
    assert.equal(cssVar("--llm-message-line-height"), "1.5");
    assert.equal(cssVar("--llm-message-font-family"), "inherit");
    await until(
      () => Zotero.Prefs.get(TYPOGRAPHY_PREFS[2], true) === 0,
      "the defaults to be saved",
    );
    toggle().click();
    assert.isFalse(shown(changedDot()), "no dot after Reset all");
    panel.ownerDocument.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
});
