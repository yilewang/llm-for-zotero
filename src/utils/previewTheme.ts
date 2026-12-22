/**
 * Choose the theme for inline content and standalone viewers.
 *
 * A source that colors itself with the named theme colors (`var(--llm-...)`)
 * and paints no fixed white background is "themed": it gets the colors of the
 * current theme and sits on the panel. Any other source is drawn for a white
 * page, so it is shown on a white card ("paper") in every theme. A paper
 * source that uses the names still gets the light sheet so they resolve.
 */

/** Where a preview sits: on a white card, or on the themed panel. */
export type PreviewSurface = "paper" | "themed";

/** The element attribute that records a preview's surface. */
export const PREVIEW_SURFACE_ATTRIBUTE = "data-llm-preview-surface";

/** The attribute that records which theme a themed preview is drawn in. */
export const PREVIEW_THEME_ATTRIBUTE = "data-llm-preview-theme";

/**
 * A source needs the theme sheet when it uses a named color and declares none
 * itself: a page that sets its own `--llm-text: #111` was drawn for its own
 * background.
 */
export function needsPreviewThemeSheet(source: string): boolean {
  const text = source || "";
  if (!/var\(\s*--llm-/i.test(text)) return false;
  return !/--llm-[\w-]+\s*:/i.test(text);
}

const LIGHT_PAINT = "(?:white|#f{3}|#f{6}|#fefefe|#fafafa)(?![\\w-])";
const FIXED_LIGHT_BACKGROUND = new RegExp(
  `<rect\\b[^>]*?\\bfill\\s*[=:]\\s*["']?\\s*${LIGHT_PAINT}|background(?:-color)?\\s*:\\s*${LIGHT_PAINT}`,
  "i",
);

/** A white (or near-white) rect or CSS background: drawn for a white page. */
export function paintsLightBackground(source: string): boolean {
  return FIXED_LIGHT_BACKGROUND.test(source || "");
}

/**
 * Themed means it needs the sheet and paints no fixed light background. A
 * source that mixes both styles stays on paper, with the light sheet.
 */
export function usesPreviewTheme(source: string): boolean {
  return needsPreviewThemeSheet(source) && !paintsLightBackground(source);
}

export function previewSurfaceFor(source: string): PreviewSurface {
  return usesPreviewTheme(source) ? "themed" : "paper";
}

const FIXED_PAINT =
  /(?:fill|stroke|color|background(?:-color)?)\s*[=:]\s*["']?\s*(?!none|currentcolor|inherit|transparent|var\(|url\(|["';}\s])[#a-z]/i;

const DRAWN_PIECE =
  /<(?:path|line|polyline|polygon|circle|ellipse|rect|text|image|h[1-6]|p|li|label|button|input|td|th|canvas)\b/gi;

/** This many pieces without a named color: the source does not use them. */
const PIECES_WITHOUT_THEME = 3;

/**
 * The surface of a source that is still being written. It sits on the panel
 * until it paints a fixed color or has drawn a few pieces without a named one.
 * So a themed drawing never starts on a white card that vanishes when its
 * first named color arrives, and a plain one does not wait for its card until
 * it is finished.
 */
export function previewSurfaceSoFar(source: string): PreviewSurface {
  if (usesPreviewTheme(source)) return "themed";
  if (FIXED_PAINT.test(source || "")) return "paper";
  const drawn = (source || "").replace(
    /<(defs|head|style|script)\b[\s\S]*?(?:<\/\1>|$)/gi,
    "",
  );
  return (drawn.match(DRAWN_PIECE)?.length ?? 0) >= PIECES_WITHOUT_THEME
    ? "paper"
    : "themed";
}

/** The two app themes a preview can follow. */
export type PreviewThemeKey = "light" | "dark";

/**
 * The theme a preview is drawn in: a paper source always uses the light
 * theme (and opens on the white viewer), a themed one follows the app.
 */
export function previewThemeFor(
  source: string,
  themeKey: PreviewThemeKey,
): PreviewThemeKey {
  return usesPreviewTheme(source) ? themeKey : "light";
}

/** The named colors, used as `var(--llm-<name>)`. The prompt lists them. */
export const PREVIEW_COLOR_NAMES = [
  "text",
  "muted",
  "bg",
  "line",
  "blue",
  "green",
  "red",
  "amber",
  "purple",
  "gray",
] as const;

export type PreviewColorName = (typeof PREVIEW_COLOR_NAMES)[number];

/** Each value reads as a line or as text on its theme's background. */
export const PREVIEW_THEME_COLORS: Record<
  PreviewThemeKey,
  Record<PreviewColorName, string>
> = {
  light: {
    text: "#1f2937",
    muted: "#6b7280",
    bg: "#ffffff",
    line: "#d1d5db",
    blue: "#2563eb",
    green: "#15803d",
    red: "#dc2626",
    amber: "#b45309",
    purple: "#7c3aed",
    gray: "#737373",
  },
  dark: {
    text: "#e5e7eb",
    muted: "#9ca3af",
    bg: "#1e1e1e",
    line: "#4b5563",
    blue: "#60a5fa",
    green: "#4ade80",
    red: "#f87171",
    amber: "#fbbf24",
    purple: "#c4b5fd",
    gray: "#a3a3a3",
  },
};

/**
 * The one prompt sentence about colors. It sits in the cached prompt prefix:
 * keep it short, and keep its names equal to PREVIEW_COLOR_NAMES (tested).
 */
export const PREVIEW_COLOR_INSTRUCTION =
  'Color SVG and HTML only with currentColor or var(--llm-NAME), NAME = text, muted, bg, line, blue, green, red, amber, purple, gray (style="stroke:var(--llm-blue)"), not fixed colors like #333, so it reads in light and dark.';

const PREVIEW_COLOR_REFERENCE = new RegExp(
  `var\\(\\s*--llm-(${PREVIEW_COLOR_NAMES.join("|")})\\s*(?:,[^)]*)?\\)`,
  "gi",
);

/**
 * Mermaid parses its own `style`, `classDef` and `linkStyle` lines and cannot
 * read `var(...)`, so the named colors are written out as the theme's values.
 */
export function resolvePreviewColorNames(
  source: string,
  theme: PreviewThemeKey,
): string {
  const colors = PREVIEW_THEME_COLORS[theme];
  return source.replace(
    PREVIEW_COLOR_REFERENCE,
    (_match, name: string) => colors[name.toLowerCase() as PreviewColorName],
  );
}

function themeDeclarations(theme: PreviewThemeKey): string {
  const colors = PREVIEW_THEME_COLORS[theme];
  return [
    `color-scheme:${theme}`,
    ...PREVIEW_COLOR_NAMES.map((name) => `--llm-${name}:${colors[name]}`),
    "color:var(--llm-text)",
  ].join(";");
}

/** The attribute on a themed drawing's root that its sheet is scoped to. */
export const SVG_THEME_ATTRIBUTE = "data-llm-theme";

/**
 * The sheet inside a themed drawing. It is scoped to the drawing's root, so it
 * also holds when the drawing is placed inline in a chrome document. Text and
 * shapes without a fill take the text color; fills and strokes the model set
 * are kept.
 */
export function buildSvgPreviewThemeCss(theme: PreviewThemeKey): string {
  const root = `svg[${SVG_THEME_ATTRIBUTE}="${theme}"]`;
  return `${root}{${themeDeclarations(theme)}}${root}:not([fill]){fill:currentColor}`;
}

/** The root tag; a quoted attribute value may hold a `>`. */
const SVG_OPENING_TAG = /<svg\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i;

/** A themed drawing: the sheet goes first inside it, before the model's content. */
export function applySvgPreviewTheme(
  svg: string,
  theme: PreviewThemeKey,
): string {
  const opening = svg.match(SVG_OPENING_TAG);
  if (!opening || opening.index === undefined) return svg;
  if (/\/\s*>$/.test(opening[0])) return svg;
  const nextOpening = opening[0].replace(
    /^<svg\b/i,
    `<svg ${SVG_THEME_ATTRIBUTE}="${theme}"`,
  );
  const end = opening.index + opening[0].length;
  return `${svg.slice(0, opening.index)}${nextOpening}<style>${buildSvgPreviewThemeCss(theme)}</style>${svg.slice(end)}`;
}

/**
 * A drawing leaving the plugin (PNG copy and save, note images): the light
 * sheet when themed, on white, so it reads anywhere. A background the model
 * set on the root still wins.
 */
export function buildSvgExportMarkup(svg: string): string {
  const themed = needsPreviewThemeSheet(svg)
    ? applySvgPreviewTheme(svg, "light")
    : svg;
  return themed.replace(SVG_OPENING_TAG, (opening) => {
    const styled = opening.replace(
      /\sstyle\s*=\s*(["'])([\s\S]*?)\1/i,
      (_match, quote: string, value: string) =>
        ` style=${quote}background:#ffffff;${value}${quote}`,
    );
    if (styled !== opening) return styled;
    return opening.replace(/^<svg\b/i, '<svg style="background:#ffffff"');
  });
}

/**
 * The sheet a page's frame gets right after the CSP meta. A paper page only
 * learns it is on a white card; a themed page gets the colors. The model's
 * own rules come later, so they win.
 */
export function buildHtmlPreviewThemeSheet(
  theme: PreviewThemeKey,
  surface: PreviewSurface,
  withColors: boolean = surface === "themed",
): string {
  if (surface === "paper") {
    // A paper page that uses the names still needs them to resolve (light).
    return withColors
      ? `<style>:root{${themeDeclarations("light")}}</style>`
      : "<style>:root{color-scheme:light}</style>";
  }
  return `<style>:root{${themeDeclarations(theme)}}body{background:transparent}</style>`;
}

function parseCssColorChannel(channel: string): number | null {
  const value = channel.trim();
  if (!value) return null;
  if (value.endsWith("%")) {
    const percent = Number.parseFloat(value.slice(0, -1));
    if (!Number.isFinite(percent)) return null;
    return Math.min(255, Math.max(0, (percent / 100) * 255));
  }
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? Math.min(255, Math.max(0, number)) : null;
}

function parseCssColor(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  const hex = trimmed.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (hex) {
    const raw = hex[1];
    const expanded =
      raw.length === 3
        ? raw
            .split("")
            .map((char) => `${char}${char}`)
            .join("")
        : raw;
    return [
      Number.parseInt(expanded.slice(0, 2), 16),
      Number.parseInt(expanded.slice(2, 4), 16),
      Number.parseInt(expanded.slice(4, 6), 16),
    ];
  }

  const rgb = trimmed.match(/^rgba?\((.+)\)$/i);
  if (!rgb) return null;
  const parts = rgb[1]
    .replace(/\s*\/\s*[\d.]+%?\s*$/, "")
    .split(/[\s,]+/)
    .filter(Boolean);
  if (parts.length < 3) return null;
  const channels = parts.slice(0, 3).map(parseCssColorChannel);
  if (channels.some((channel) => channel === null)) return null;
  return channels as [number, number, number];
}

function getCssColorLuminance(color: [number, number, number]): number {
  const [red, green, blue] = color.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function isLightCssColor(value: string): boolean {
  const color = parseCssColor(value);
  return color ? getCssColorLuminance(color) > 0.5 : false;
}

export function isDarkCssColor(value: string): boolean {
  const color = parseCssColor(value);
  return color ? getCssColorLuminance(color) < 0.35 : false;
}

function isTransparentCssColor(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "transparent") return true;
  if (!/^rgba\(/.test(normalized) && !normalized.includes("/")) return false;
  return /[,/]\s*0(?:\.0+)?%?\s*\)?$/.test(normalized);
}

function getCssColorTheme(value: string): PreviewThemeKey | null {
  if (!value || isTransparentCssColor(value)) return null;
  if (isLightCssColor(value)) return "light";
  if (isDarkCssColor(value)) return "dark";
  return null;
}

function resolvePreviewThemeFromColors(
  backgrounds: string[],
  foregrounds: string[],
  darkHint = false,
): PreviewThemeKey {
  for (const background of backgrounds) {
    const theme = getCssColorTheme(background);
    if (theme) return theme;
  }

  for (const foreground of foregrounds) {
    if (!foreground || isTransparentCssColor(foreground)) continue;
    if (isDarkCssColor(foreground)) return "light";
    if (isLightCssColor(foreground)) return "dark";
  }

  return darkHint ? "dark" : "light";
}

function getPreviewThemeElements(
  doc: Document,
  anchor?: HTMLElement,
): HTMLElement[] {
  const elements: HTMLElement[] = [];
  const add = (element: Element | null | undefined) => {
    if (
      element &&
      element.nodeType === 1 &&
      !elements.includes(element as HTMLElement)
    ) {
      elements.push(element as HTMLElement);
    }
  };
  add(anchor?.closest(".llm-panel"));
  add(anchor?.closest(".llm-rendered-markdown"));
  if (anchor) add(doc.body);
  add(doc.documentElement);
  return elements;
}

/**
 * The standalone window copies Zotero's theme a moment after the switch and
 * records it on its root; that record is the window's theme.
 */
export const STANDALONE_CHAT_ROOT_ID = "llmforzotero-standalone-chat-root";
export const STANDALONE_THEME_ATTRIBUTE = "data-standalone-theme";

export function getPreviewThemeKey(
  doc: Document,
  anchor?: HTMLElement,
): PreviewThemeKey {
  const standaloneTheme = doc
    .getElementById?.(STANDALONE_CHAT_ROOT_ID)
    ?.getAttribute(STANDALONE_THEME_ATTRIBUTE);
  if (standaloneTheme === "light" || standaloneTheme === "dark") {
    return standaloneTheme;
  }
  const root = doc.documentElement;
  const body = doc.body;
  const darkHint = Boolean(
    anchor?.closest(".window-is-dark") ||
    root?.classList.contains("window-is-dark") ||
    body?.classList.contains("window-is-dark") ||
    root?.hasAttribute("lwtheme-brighttext") ||
    doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)")?.matches,
  );

  const win = doc.defaultView;
  if (!win) return darkHint ? "dark" : "light";
  // A window inherits Zotero's material colors. Its document background
  // may be transparent or belong to a different surface, such as the reader.
  const backgrounds: string[] = [];
  const foregrounds: string[] = [];
  for (const element of getPreviewThemeElements(doc, anchor)) {
    const computed = win.getComputedStyle(element);
    if (!computed) continue;
    backgrounds.push(
      ...(anchor ? [computed.backgroundColor] : []),
      computed.getPropertyValue("--material-background").trim(),
      computed.getPropertyValue("--material-sidepane").trim(),
    );
    foregrounds.push(
      computed.getPropertyValue("--fill-primary").trim(),
      computed.color,
    );
  }

  return resolvePreviewThemeFromColors(
    backgrounds.filter(Boolean),
    foregrounds.filter(Boolean),
    darkHint,
  );
}
