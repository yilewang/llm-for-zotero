const DEFAULT_MIN_HEIGHT = 60;
const DEFAULT_MAX_HEIGHT = 220;
const HEIGHT_EPSILON = 0.5;
const SCROLL_HEIGHT_ROUNDING = 1;

export type AdaptiveTextareaHeightParams = {
  scrollHeight: number;
  minHeight: number;
  maxHeight: number;
  borderHeight?: number;
};

export type AdaptiveTextareaHeight = {
  height: number;
  overflowY: "auto" | "hidden";
};

function finiteNonNegative(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Resolve a textarea height from its rendered content rather than character
 * count, so explicit newlines and width-dependent wrapping behave identically.
 */
export function calculateAdaptiveTextareaHeight(
  params: AdaptiveTextareaHeightParams,
): AdaptiveTextareaHeight {
  const minHeight = finiteNonNegative(params.minHeight, DEFAULT_MIN_HEIGHT);
  const maxHeight = Math.max(
    minHeight,
    finiteNonNegative(params.maxHeight, DEFAULT_MAX_HEIGHT),
  );
  const borderHeight = finiteNonNegative(params.borderHeight ?? 0, 0);
  const naturalHeight =
    finiteNonNegative(params.scrollHeight, minHeight) + borderHeight;
  // scrollHeight is a whole number of pixels, so one line of text in a box
  // whose one-line height is fractional (37.06px at some font scales) reads
  // up to 1px taller than the box. Taking that as growth made the composer
  // 1px taller whenever it held text, and each such change restyles the whole
  // chat (see chatFloatingComposer.ts).
  const fitsMinHeight = naturalHeight < minHeight + SCROLL_HEIGHT_ROUNDING;

  return {
    height: fitsMinHeight
      ? minHeight
      : Math.min(maxHeight, Math.max(minHeight, naturalHeight)),
    overflowY: naturalHeight > maxHeight + HEIGHT_EPSILON ? "auto" : "hidden",
  };
}

function parseCssPixels(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function formatCssPixels(value: number): string {
  return `${Math.round(value * 100) / 100}px`;
}

/**
 * Grow or shrink the shared composer textarea to its rendered wrapped content.
 * Content only scrolls after the CSS max-height is reached.
 */
export function resizeTextareaToContent(
  textarea: HTMLTextAreaElement,
): AdaptiveTextareaHeight {
  let computed: CSSStyleDeclaration | null = null;
  try {
    computed =
      textarea.ownerDocument?.defaultView?.getComputedStyle(textarea) ?? null;
  } catch {
    // Detached/fake DOMs can lack a working getComputedStyle implementation.
  }

  const minHeight = parseCssPixels(computed?.minHeight) ?? DEFAULT_MIN_HEIGHT;
  const maxHeight = parseCssPixels(computed?.maxHeight) ?? DEFAULT_MAX_HEIGHT;
  const borderHeight =
    computed?.boxSizing === "border-box"
      ? (parseCssPixels(computed.borderTopWidth) ?? 0) +
        (parseCssPixels(computed.borderBottomWidth) ?? 0)
      : 0;
  textarea.style.height = "auto";
  const result = calculateAdaptiveTextareaHeight({
    scrollHeight: textarea.scrollHeight,
    minHeight,
    maxHeight,
    borderHeight,
  });

  textarea.style.height = formatCssPixels(result.height);
  textarea.style.overflowY = result.overflowY;
  return result;
}
