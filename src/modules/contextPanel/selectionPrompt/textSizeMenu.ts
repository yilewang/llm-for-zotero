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
  labels: { textSize: string; resetTextSize: string; defaultSize: string };
  /** The sizes in percent, smallest first. */
  sizes: readonly number[];
  /** The size Reset returns to; one of `sizes`. */
  defaultSize: number;
  /**
   * Marks the default's dot and names it under the value. Wanted where the
   * default is not 100%, so 100% does not read as the default.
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
  const { doc, palette, labels, sizes, defaultSize, dataPrefix } = input;
  const el = createReaderOverlayElementFactory(doc);
  const stepAttr = `data-llm-${dataPrefix}-text-size-step`;
  const menu = el("div", inlineAskMenuPanelCss(palette));
  menu.setAttribute(`data-llm-${dataPrefix}-more-menu`, "true");
  menu.setAttribute("role", "menu");
  const heading = el("div", inlineAskMenuSectionCss(palette));
  heading.setAttribute(`data-llm-${dataPrefix}-menu-section`, "true");
  heading.textContent = labels.textSize;
  const row = el("div", [
    "display:flex",
    "align-items:center",
    "justify-content:space-between",
    "gap:6px",
  ]);
  const stepButton = (
    step: "smaller" | "larger",
    glyphSize: number,
    direction: number,
  ) => {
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
      `font-family:${PAPER_FONT}`,
      `font-size:${glyphSize}px`,
      "line-height:1",
      "cursor:pointer",
    ]) as HTMLButtonElement;
    button.setAttribute("type", "button");
    button.setAttribute("role", "menuitem");
    button.setAttribute(stepAttr, step);
    button.textContent = "A";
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
  const smaller = stepButton("smaller", 12, -1);
  const larger = stepButton("larger", 18, 1);
  const valueBox = el("span", [
    "display:inline-flex",
    "flex-direction:column",
    "align-items:center",
    "gap:1px",
  ]);
  const value = el("span", [
    "font-size:11px",
    `color:${palette.fill2}`,
    "font-variant-numeric:tabular-nums",
  ]);
  value.setAttribute(`data-llm-${dataPrefix}-text-size-value`, "true");
  const defaultNote = el("span", [
    "font-size:9px",
    "line-height:1",
    `color:${palette.fill2}`,
  ]);
  defaultNote.textContent = labels.defaultSize;
  defaultNote.setAttribute(`data-llm-${dataPrefix}-text-size-default`, "true");
  valueBox.append(value);
  if (input.markDefault) valueBox.append(defaultNote);
  row.append(smaller, valueBox, larger);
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
    text: labels.resetTextSize,
    selected: false,
    pick: () => input.onStep(0),
  });
  reset.setAttribute("role", "menuitem");
  reset.removeAttribute("aria-checked");
  menu.append(heading, row, dotRow, reset);

  const refresh = () => {
    const size = input.current();
    value.textContent = `${size}%`;
    defaultNote.style.visibility = size === defaultSize ? "" : "hidden";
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
    // went would change the menu's height and move the A buttons under the
    // pointer between two clicks.
    const atDefault = size === defaultSize;
    reset.disabled = atDefault;
    reset.style.color = atDefault ? palette.fill3 : palette.fg;
    reset.style.cursor = atDefault ? "default" : "pointer";
    reset.style.pointerEvents = atDefault ? "none" : "";
  };
  refresh();
  return { node: menu, refresh };
}
