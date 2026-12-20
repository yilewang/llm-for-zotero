/**
 * How wide the conversation in a standalone chat window may grow. The
 * default is the reading column of the window's CSS
 * (--llm-standalone-chat-max-width); the user can stretch it to any width up
 * to the whole window by dragging the column's edge
 * (standaloneChatWidthHandles), or step it from the composer's More menu. The choice is kept per computer and
 * applies to every open standalone and torn chat window at once.
 */

import { t } from "../../utils/i18n";
import { collectPanelTypographyTargets } from "./panelTypography";
import {
  getStandaloneChatWidthPref,
  setStandaloneChatWidthPref,
} from "./prefHelpers";
import { stepTextSize } from "./selectionPrompt/textSizeMenu";

const ROOT_ID = "llmforzotero-standalone-chat-root";
const MAX_WIDTH_VARIABLE = "--llm-standalone-chat-max-width";

/** The whole window. */
export const CHAT_WIDTH_FULL = Number.POSITIVE_INFINITY;
/**
 * Nothing saved: the reading column of the window's CSS, at most 1280 px
 * and narrower in a small window. Kept apart from an explicit 1280 px, which
 * stays 1280 px whatever the window.
 */
export const CHAT_WIDTH_DEFAULT = 0;
/** The narrowest width a drag can make. */
export const CHAT_WIDTH_MIN_PX = 640;
/** The More menu's steps, narrowest first; the last is the whole window. */
export const CHAT_WIDTH_STEPS: readonly number[] = [
  800,
  960,
  1120,
  1280,
  1440,
  1600,
  CHAT_WIDTH_FULL,
];

const listeners = new Set<() => void>();

/** A width that can be saved: default, full, or whole pixels from the minimum. */
function isChatWidth(width: number): boolean {
  return (
    width === CHAT_WIDTH_DEFAULT ||
    width === CHAT_WIDTH_FULL ||
    (Number.isInteger(width) && width >= CHAT_WIDTH_MIN_PX)
  );
}

/** The saved width: CHAT_WIDTH_DEFAULT, CHAT_WIDTH_FULL or pixels. */
export function getStandaloneChatWidth(): number {
  const raw = getStandaloneChatWidthPref();
  if (raw === "full") return CHAT_WIDTH_FULL;
  const px = Number(raw);
  return raw && isChatWidth(px) ? px : CHAT_WIDTH_DEFAULT;
}

/**
 * The width `column` shows: the saved one, or for the default the column's
 * own width in this window.
 */
export function effectiveChatWidth(column: HTMLElement): number {
  const width = getStandaloneChatWidth();
  return width === CHAT_WIDTH_DEFAULT
    ? Math.round(column.getBoundingClientRect().width)
    : width;
}

/** "1440 px", or "Full width" for the whole window. */
export function formatChatWidth(width: number): string {
  return width === CHAT_WIDTH_FULL ? t("Full width") : `${width} px`;
}

/** Writes the saved width to one window's chat root. */
export function applyStandaloneChatWidth(root: HTMLElement): void {
  showStandaloneChatWidth(root, getStandaloneChatWidth());
}

/**
 * Shows `width` in one window without saving it, as a drag does on every
 * move; the drag saves the last width when it ends.
 */
export function showStandaloneChatWidth(
  root: HTMLElement,
  width: number,
): void {
  if (width === CHAT_WIDTH_DEFAULT) {
    root.style.removeProperty(MAX_WIDTH_VARIABLE);
  } else {
    root.style.setProperty(
      MAX_WIDTH_VARIABLE,
      width === CHAT_WIDTH_FULL ? "100cqw" : `${width}px`,
    );
  }
}

/** Saves a width and applies it everywhere. */
export function setStandaloneChatWidth(width: number): void {
  if (!isChatWidth(width) || width === getStandaloneChatWidth()) {
    return;
  }
  setStandaloneChatWidthPref(
    width === CHAT_WIDTH_DEFAULT
      ? ""
      : width === CHAT_WIDTH_FULL
        ? "full"
        : String(width),
  );
  for (const target of collectPanelTypographyTargets()) {
    if (target.id === ROOT_ID) applyStandaloneChatWidth(target);
  }
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // One failing listener does not stop the others.
    }
  }
}

/**
 * 1 one step wider, -1 one narrower, 0 back to the default. Steps go from
 * the width `column` shows, so from the default they always move the way
 * asked, whatever the window makes of it.
 */
export function stepStandaloneChatWidth(
  direction: number,
  column: HTMLElement,
): void {
  if (direction === 0) {
    setStandaloneChatWidth(CHAT_WIDTH_DEFAULT);
    return;
  }
  const next = stepTextSize(
    CHAT_WIDTH_STEPS,
    effectiveChatWidth(column),
    direction,
    CHAT_WIDTH_DEFAULT,
  );
  if (next !== null) setStandaloneChatWidth(next);
}

/**
 * The width a drag to `px` makes, where the whole window is `fullPx` wide:
 * whole pixels from the minimum up, and the whole window once the column
 * reaches the window's edge.
 */
export function chatWidthForDrag(px: number, fullPx: number): number {
  if (px >= fullPx) return CHAT_WIDTH_FULL;
  return Math.max(CHAT_WIDTH_MIN_PX, Math.round(px));
}

/** Runs `listener` after every change; returns its removal. */
export function onStandaloneChatWidthChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
