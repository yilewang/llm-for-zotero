/**
 * The chat panels' typography across every window: the main windows' item
 * pane panels, the standalone window (its main chat and side-panel chats)
 * and torn-off chat windows.
 *
 * The panel font scale has three controls: the Settings slider, Cmd/Ctrl
 * with + - 0, and the composer's More menu. Each changes it here, so every
 * open panel follows and an open More menu shows the new size.
 */

import {
  FONT_SCALE_DEFAULT_PERCENT,
  FONT_SCALE_MAX_PERCENT,
  FONT_SCALE_MIN_PERCENT,
  FONT_SCALE_STEP_PERCENT,
} from "./constants";
import { applyPanelFontScale } from "./prefHelpers";
import { panelFontScalePercent, setPanelFontScalePercent } from "./state";
import { getTornChatWindows } from "./tornChatWindows";
import { stepTextSize } from "./selectionPrompt/textSizeMenu";

/** The panel font scale's sizes in percent, smallest first. */
export const PANEL_FONT_SCALE_SIZES: readonly number[] = (() => {
  const sizes: number[] = [];
  for (
    let size = FONT_SCALE_MIN_PERCENT;
    size <= FONT_SCALE_MAX_PERCENT;
    size += FONT_SCALE_STEP_PERCENT
  ) {
    sizes.push(size);
  }
  return sizes;
})();

const listeners = new Set<() => void>();

/** Every element that carries the panel typography variables. */
export function collectPanelTypographyTargets(): HTMLElement[] {
  const targets: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const push = (el: HTMLElement | null) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    targets.push(el);
  };
  const collect = (doc: Document | null | undefined) => {
    if (!doc) return;
    doc
      .querySelectorAll("#llm-main")
      .forEach((n: Element) => push(n as HTMLElement));
    push(
      doc.getElementById(
        "llmforzotero-standalone-chat-root",
      ) as HTMLElement | null,
    );
  };
  const wins = ((
    Zotero as unknown as { getMainWindows?: () => Window[] }
  ).getMainWindows?.() || []) as Window[];
  for (const w of wins) collect(w?.document);
  const standaloneWin = addon?.data?.standaloneWindow as Window | undefined;
  collect(standaloneWin?.document);
  for (const tornWin of getTornChatWindows()) collect(tornWin.document);
  return targets;
}

/** Writes the current typography settings to every open panel. */
export function applyPanelTypographyEverywhere(): void {
  for (const target of collectPanelTypographyTargets()) {
    applyPanelFontScale(target);
  }
}

/** Sets, saves and applies the panel font scale (clamped). */
export function setPanelFontScale(percent: number): void {
  const clamped = Math.max(
    FONT_SCALE_MIN_PERCENT,
    Math.min(percent, FONT_SCALE_MAX_PERCENT),
  );
  if (clamped !== panelFontScalePercent) setPanelFontScalePercent(clamped);
  applyPanelTypographyEverywhere();
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // One failing listener does not stop the others.
    }
  }
}

/** 1 one step larger, -1 one smaller, 0 back to the default. */
export function stepPanelFontScale(direction: number): void {
  const next = stepTextSize(
    PANEL_FONT_SCALE_SIZES,
    panelFontScalePercent,
    direction,
    FONT_SCALE_DEFAULT_PERCENT,
  );
  if (next !== null) setPanelFontScale(next);
}

/** Calls `listener` after every change; returns the unsubscribe. */
export function onPanelFontScaleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
