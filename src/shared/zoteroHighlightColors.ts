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
