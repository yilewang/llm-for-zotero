/** Zotero's highlight palette. Its validator is case-sensitive lowercase. */
export const ZOTERO_HIGHLIGHT_COLORS = {
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  magenta: "#e56eee",
  orange: "#f19837",
  gray: "#aaaaaa",
} as const;

export type ZoteroHighlightColorName = keyof typeof ZOTERO_HIGHLIGHT_COLORS;

/** Zotero's highlight colors, yellow first (the default). */
export const ZOTERO_HIGHLIGHT_COLOR_NAMES = Object.keys(
  ZOTERO_HIGHLIGHT_COLORS,
) as ZoteroHighlightColorName[];

export const ZOTERO_HIGHLIGHT_COLOR_LABELS: Record<
  ZoteroHighlightColorName,
  string
> = {
  yellow: "Yellow",
  red: "Red",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  magenta: "Magenta",
  orange: "Orange",
  gray: "Gray",
};
