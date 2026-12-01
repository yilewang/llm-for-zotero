/**
 * The chat panels' typography across every window: the main windows' item
 * pane panels, the standalone window (its main chat and side-panel chats)
 * and torn-off chat windows.
 *
 * Two kinds of setting live here: the panel font scale, and the message
 * typography (line, paragraph and word spacing, and the message font).
 * Settings, Cmd/Ctrl with + - 0 (font scale only) and the composer's More
 * menu all change them here, so every open panel follows and every open
 * control shows the new values.
 */

import {
  FONT_SCALE_DEFAULT_PERCENT,
  FONT_SCALE_MAX_PERCENT,
  FONT_SCALE_MIN_PERCENT,
  FONT_SCALE_STEP_PERCENT,
  MESSAGE_LINE_SPACING_DEFAULT_PERCENT,
  MESSAGE_LINE_SPACING_MAX_PERCENT,
  MESSAGE_LINE_SPACING_MIN_PERCENT,
  MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX,
  MESSAGE_PARAGRAPH_SPACING_MAX_PX,
  MESSAGE_PARAGRAPH_SPACING_MIN_PX,
  MESSAGE_WORD_SPACING_DEFAULT_PX,
  MESSAGE_WORD_SPACING_MAX_PX,
  MESSAGE_WORD_SPACING_MIN_PX,
} from "./constants";
import { applyPanelFontScale } from "./prefHelpers";
import {
  messageFontFamily,
  messageLineSpacingPercent,
  messageParagraphSpacingPx,
  messageWordSpacingPx,
  panelFontScalePercent,
  setMessageFontFamily,
  setMessageLineSpacingPercent,
  setMessageParagraphSpacingPx,
  setMessageWordSpacingPx,
  setPanelFontScalePercent,
} from "./state";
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
  applyAndNotify();
}

function applyAndNotify(): void {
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

/** The message typography settings a panel shows. */
export type MessageTypography = {
  /** Line height in percent of the font size. */
  lineSpacing: number;
  /** Space after a paragraph, in px. */
  paragraphSpacing: number;
  /** Extra space between words, in px. */
  wordSpacing: number;
  /** A CSS font-family list; "" is the panel's own font. */
  fontFamily: string;
};

/** The spacing settings, the ones a step or a preset changes. */
export type MessageSpacingKey = Exclude<keyof MessageTypography, "fontFamily">;

export const MESSAGE_SPACING_RANGES: Record<
  MessageSpacingKey,
  { min: number; max: number; step: number; defaultValue: number }
> = {
  lineSpacing: {
    min: MESSAGE_LINE_SPACING_MIN_PERCENT,
    max: MESSAGE_LINE_SPACING_MAX_PERCENT,
    step: 10,
    defaultValue: MESSAGE_LINE_SPACING_DEFAULT_PERCENT,
  },
  paragraphSpacing: {
    min: MESSAGE_PARAGRAPH_SPACING_MIN_PX,
    max: MESSAGE_PARAGRAPH_SPACING_MAX_PX,
    step: 2,
    defaultValue: MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX,
  },
  wordSpacing: {
    min: MESSAGE_WORD_SPACING_MIN_PX,
    max: MESSAGE_WORD_SPACING_MAX_PX,
    step: 0.5,
    defaultValue: MESSAGE_WORD_SPACING_DEFAULT_PX,
  },
};

export const DEFAULT_MESSAGE_TYPOGRAPHY: MessageTypography = {
  lineSpacing: MESSAGE_LINE_SPACING_DEFAULT_PERCENT,
  paragraphSpacing: MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX,
  wordSpacing: MESSAGE_WORD_SPACING_DEFAULT_PX,
  fontFamily: "",
};

/** One-click spacing looks; a preset leaves the font as it is. */
export const MESSAGE_SPACING_PRESETS: readonly {
  name: "Compact" | "Default" | "Airy";
  spacing: Record<MessageSpacingKey, number>;
}[] = [
  {
    name: "Compact",
    spacing: { lineSpacing: 150, paragraphSpacing: 6, wordSpacing: 0 },
  },
  {
    name: "Default",
    spacing: {
      lineSpacing: MESSAGE_LINE_SPACING_DEFAULT_PERCENT,
      paragraphSpacing: MESSAGE_PARAGRAPH_SPACING_DEFAULT_PX,
      wordSpacing: MESSAGE_WORD_SPACING_DEFAULT_PX,
    },
  },
  {
    name: "Airy",
    spacing: { lineSpacing: 190, paragraphSpacing: 20, wordSpacing: 1 },
  },
];

export function getMessageTypography(): MessageTypography {
  return {
    lineSpacing: messageLineSpacingPercent,
    paragraphSpacing: messageParagraphSpacingPx,
    wordSpacing: messageWordSpacingPx,
    fontFamily: messageFontFamily,
  };
}

const clampSpacing = (key: MessageSpacingKey, value: number) => {
  const range = MESSAGE_SPACING_RANGES[key];
  return Math.max(range.min, Math.min(value, range.max));
};

/** Sets, saves and applies the given message typography settings. */
export function setMessageTypography(next: Partial<MessageTypography>): void {
  if (next.lineSpacing !== undefined) {
    const value = clampSpacing("lineSpacing", next.lineSpacing);
    if (value !== messageLineSpacingPercent) {
      setMessageLineSpacingPercent(value);
    }
  }
  if (next.paragraphSpacing !== undefined) {
    const value = clampSpacing("paragraphSpacing", next.paragraphSpacing);
    if (value !== messageParagraphSpacingPx) {
      setMessageParagraphSpacingPx(value);
    }
  }
  if (next.wordSpacing !== undefined) {
    const value = clampSpacing("wordSpacing", next.wordSpacing);
    if (value !== messageWordSpacingPx) setMessageWordSpacingPx(value);
  }
  if (next.fontFamily !== undefined && next.fontFamily !== messageFontFamily) {
    setMessageFontFamily(next.fontFamily);
  }
  applyAndNotify();
}

/** Moves one spacing setting one step up (1) or down (-1). */
export function stepMessageSpacing(
  key: MessageSpacingKey,
  direction: 1 | -1,
): void {
  const current = getMessageTypography()[key];
  const step = MESSAGE_SPACING_RANGES[key].step;
  // A value between two steps moves to the nearest step in that direction.
  const next =
    direction > 0
      ? Math.floor(current / step + 1e-9) * step + step
      : Math.ceil(current / step - 1e-9) * step - step;
  setMessageTypography({ [key]: Number(next.toFixed(2)) });
}

/** Calls `listener` after every typography change; returns the unsubscribe. */
export function onPanelTypographyChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
