/**
 * The Text size menu a composer's More ("⋯") button opens: a heading, a
 * smaller and a larger "A" around the size in percent, one dot per size,
 * and Reset. Inline Ask, the note editor's writing popup and the chat
 * panels' composers all build it here, so it looks and behaves the same
 * everywhere; each caller owns the size it changes and where the menu sits.
 */

import type { InlineAskPalette } from "./inlineAskPalette";
import {
  createInlineAskMenuOption,
  inlineAskMenuPanelCss,
  inlineAskMenuSectionCss,
} from "./inlineAskModelMenu";
import { createReaderOverlayElementFactory } from "./readerOverlayShared";

const PAPER_FONT = '"STIX Two Text","Times New Roman",Times,serif';

/** The More button's glyph. */
export const MORE_BUTTON_GLYPH = "⋯";

export type TextSizeMenuInput = {
  doc: Document;
  palette: InlineAskPalette;
  labels: { textSize: string; resetTextSize: string };
  /** The sizes in percent, smallest first. */
  sizes: readonly number[];
  /** The size Reset returns to; one of `sizes`. */
  defaultSize: number;
  /**
   * Marks the default's dot with a short bar. Wanted where the default is
   * not 100%, so 100% does not read as the default.
   */
  markDefault?: boolean;
  /** Read on every refresh. */
  current: () => number;
  /** 1 one size larger, -1 one smaller, 0 back to the default. */
  onStep: (direction: number) => void;
  /** Names the data attributes: data-llm-<prefix>-more-menu and so on. */
  dataPrefix: string;
};

export type TextSizeMenu = {
  node: HTMLElement;
  /** Shows the current size; call after every change. */
  refresh: () => void;
};

/** +1, -1 or 0 (reset) for Cmd/Ctrl with = + - 0; null for other keys. */
export function textSizeKeyDirection(event: KeyboardEvent): number | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key === "=" || event.key === "+") return 1;
  if (event.key === "-") return -1;
  if (event.key === "0") return 0;
  return null;
}

/** The size one step from `current`, or null at either end. */
export function stepTextSize(
  sizes: readonly number[],
  current: number,
  direction: number,
  defaultSize: number,
): number | null {
  if (direction === 0) return current === defaultSize ? null : defaultSize;
  const index = sizes.indexOf(current);
  // A size between two steps moves to the nearest step in that direction.
  if (index < 0) {
    const next =
      direction > 0
        ? sizes.find((size) => size > current)
        : [...sizes].reverse().find((size) => size < current);
    return next ?? null;
  }
  return sizes[index + direction] ?? null;
}

export function buildTextSizeMenu(input: TextSizeMenuInput): TextSizeMenu {
  const { doc, palette, labels, dataPrefix } = input;
  const el = createReaderOverlayElementFactory(doc);
  const menu = el("div", inlineAskMenuPanelCss(palette));
  menu.setAttribute(`data-llm-${dataPrefix}-more-menu`, "true");
  menu.setAttribute("role", "menu");
  const section = buildStepperSection({
    doc,
    palette,
    heading: labels.textSize,
    resetLabel: labels.resetTextSize,
    sizes: input.sizes,
    defaultSize: input.defaultSize,
    markDefault: input.markDefault,
    current: input.current,
    onStep: input.onStep,
    format: (size) => `${size}%`,
    glyph: (step, button) => {
      button.style.fontFamily = PAPER_FONT;
      button.style.fontSize = step === "smaller" ? "12px" : "18px";
      button.textContent = "A";
    },
    sectionAttr: `data-llm-${dataPrefix}-menu-section`,
    stepAttr: `data-llm-${dataPrefix}-text-size-step`,
    valueAttr: `data-llm-${dataPrefix}-text-size-value`,
  });
  menu.append(...section.nodes);
  return { node: menu, refresh: section.refresh };
}

export type StepperSectionInput = {
  doc: Document;
  palette: InlineAskPalette;
  heading: string;
  resetLabel: string;
  /** The values offered, smallest first. */
  sizes: readonly number[];
  /** The value Reset returns to; one of `sizes`. */
  defaultSize: number;
  /** Marks the default's dot with a short bar. */
  markDefault?: boolean;
  /** Read on every refresh. */
  current: () => number;
  /**
   * Whether Reset has nothing to do, for a default that is not one of
   * `sizes`; otherwise when current() is defaultSize.
   */
  atDefault?: () => boolean;
  /** 1 one step up, -1 one step down, 0 back to the default. */
  onStep: (direction: number) => void;
  /** The value as shown between the two buttons. */
  format: (size: number) => string;
  /**
   * Fills a step button: a smaller and a larger "A" for text size. Returns
   * the button's accessible name, or nothing when its content says it.
   */
  glyph: (
    step: "smaller" | "larger",
    button: HTMLButtonElement,
  ) => string | void;
  sectionAttr: string;
  stepAttr: string;
  valueAttr: string;
};

/**
 * A heading, a smaller and a larger button around the current value, one
 * dot per value, and Reset: the rows of the Text size menu, for any setting
 * stepped through a short list of values.
 */
export function buildStepperSection(input: StepperSectionInput): {
  nodes: HTMLElement[];
  /** Shows the current value; call after every change. */
  refresh: () => void;
} {
  const { doc, palette, sizes, defaultSize, stepAttr } = input;
  const el = createReaderOverlayElementFactory(doc);
  const heading = el("div", inlineAskMenuSectionCss(palette));
  heading.setAttribute(input.sectionAttr, "true");
  heading.textContent = input.heading;
  const row = el("div", [
    "display:flex",
    "align-items:center",
    "justify-content:space-between",
    "gap:6px",
  ]);
  const stepButton = (step: "smaller" | "larger", direction: number) => {
    const button = el("button", [
      "flex:none",
      // The glyph sits in the middle of the button, both ways.
      "display:inline-flex",
      "align-items:center",
      "justify-content:center",
      "text-align:center",
      "width:34px",
      "height:30px",
      "box-sizing:border-box",
      "margin:0",
      "padding:0",
      "border:none",
      "border-radius:7px",
      "background:none",
      `color:${palette.fg}`,
      "line-height:1",
      "cursor:pointer",
    ]) as HTMLButtonElement;
    button.setAttribute("type", "button");
    button.setAttribute("role", "menuitem");
    button.setAttribute(stepAttr, step);
    const name = input.glyph(step, button);
    if (name) {
      button.setAttribute("aria-label", name);
      button.title = name;
    }
    button.addEventListener("mouseenter", () => {
      if (!button.disabled) button.style.background = palette.hover;
    });
    button.addEventListener("mouseleave", () => {
      button.style.background = "none";
    });
    button.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (button.disabled) return;
      input.onStep(direction);
    });
    return button;
  };
  const smaller = stepButton("smaller", -1);
  const larger = stepButton("larger", 1);
  const value = el("span", [
    "font-size:11px",
    `color:${palette.fill2}`,
    "font-variant-numeric:tabular-nums",
  ]);
  value.setAttribute(input.valueAttr, "true");
  row.append(smaller, value, larger);
  const dotRow = el("div", [
    "display:flex",
    "justify-content:center",
    `gap:${sizes.length > 6 ? 4 : 5}px`,
    `padding:0 0 ${input.markDefault ? 6 : 3}px`,
  ]);
  const dots = sizes.map((size) => {
    const dot = el("span", [
      "position:relative",
      "width:5px",
      "height:5px",
      "border-radius:50%",
    ]);
    if (input.markDefault && size === defaultSize) {
      // A short bar under the default's dot.
      const bar = el("span", [
        "position:absolute",
        "left:0",
        "right:0",
        "top:8px",
        "height:2px",
        "border-radius:1px",
        `background:${palette.fill2}`,
      ]);
      dot.append(bar);
    }
    return dot;
  });
  dotRow.append(...dots);
  const reset = createInlineAskMenuOption(doc, palette, {
    attribute: stepAttr,
    value: "reset",
    text: input.resetLabel,
    selected: false,
    pick: () => input.onStep(0),
  });
  reset.setAttribute("role", "menuitem");
  reset.removeAttribute("aria-checked");

  const refresh = () => {
    const size = input.current();
    value.textContent = input.format(size);
    const index = sizes.indexOf(size);
    const atEnd = [size <= sizes[0], size >= sizes[sizes.length - 1]];
    [smaller, larger].forEach((button, i) => {
      button.disabled = atEnd[i];
      button.style.color = atEnd[i] ? palette.fill3 : palette.fg;
      button.style.cursor = atEnd[i] ? "default" : "pointer";
      button.style.background = "none";
    });
    dots.forEach((dot, i) => {
      dot.style.background = i === index ? palette.fg : palette.fill3;
    });
    // Reset stays in the menu, inactive at the default: a row that came and
    // went would change the menu's height and move the buttons under the
    // pointer between two clicks.
    const atDefault = input.atDefault
      ? input.atDefault()
      : size === defaultSize;
    reset.disabled = atDefault;
    reset.style.color = atDefault ? palette.fill3 : palette.fg;
    reset.style.cursor = atDefault ? "default" : "pointer";
    reset.style.pointerEvents = atDefault ? "none" : "";
  };
  refresh();
  return { nodes: [heading, row, dotRow, reset], refresh };
}
