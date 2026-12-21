/**
 * What an answer records about each figure it places with `[[figure:ID]]`,
 * so any computer can show it again without the agent trace that produced it
 * (traces stay on the computer that ran the agent).
 *
 * A recipe names the paper, the page and the figure, the exact region of the
 * page the crop shows, and both the source PDF and the crop image by content.
 * Another computer shows a crop it already has only when the crop's content
 * matches, and cuts the region from its own PDF only when that PDF's content
 * matches; it never searches the paper for the figure again.
 */

/** Printed panel bounds as fractions of the original, padded crop. */
export type FigurePanel = {
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** A crop's region of its PDF page, in the page geometry's own coordinates. */
export type FigureCropRegion = {
  rect: { left: number; top: number; width: number; height: number };
  pageSize: { width: number; height: number };
  /** The resolution the crop was rendered at. */
  dpi: number;
  panels?: FigurePanel[];
};

export type AnswerFigureRecipe = {
  figureId: string;
  /** The figure's label, such as "Figure 3". */
  label: string;
  pageIndex?: number;
  pageLabel?: string;
  /** The paper and its PDF attachment (item IDs; sync carries them by key). */
  paper?: { itemId: number; contextItemId: number; title?: string };
  /** The source PDF, by content: "sha256:<hex>". */
  sourceHash?: string;
  /** The crop image, by content: "sha256:<hex>". */
  cropHash?: string;
  crop?: FigureCropRegion;
};

const CONTENT_HASH = /^sha256:[a-f0-9]{64}$/;
const FIGURE_ID = /^F_[a-z0-9]{1,16}$/i;

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : Number.NaN;
}

/** Incomplete or overlapping partitions can still show the original crop. */
function normalizePanels(value: unknown): FigurePanel[] | undefined {
  if (!Array.isArray(value) || value.length < 2) return;
  const panels: FigurePanel[] = [];
  const tolerance = 1e-8;
  let area = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return;
    const { label, left, top, width, height } = entry;
    if (
      typeof label !== "string" ||
      !/^[a-z]$/i.test(label) ||
      ![left, top, width, height].every(Number.isFinite) ||
      left < 0 ||
      top < 0 ||
      width <= 0 ||
      height <= 0 ||
      left + width > 1 + tolerance ||
      top + height > 1 + tolerance ||
      panels.some(
        (panel) =>
          panel.label.toLowerCase() === label.toLowerCase() ||
          (panel.left + panel.width > left + tolerance &&
            left + width > panel.left + tolerance &&
            panel.top + panel.height > top + tolerance &&
            top + height > panel.top + tolerance),
      )
    )
      return;
    panels.push({ label, left, top, width, height });
    area += width * height;
  }
  return Math.abs(area - 1) < tolerance ? panels : undefined;
}

/** A crop region from untrusted JSON, or undefined. */
export function normalizeFigureCropRegion(
  value: unknown,
): FigureCropRegion | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as {
    rect?: Record<string, unknown>;
    pageSize?: Record<string, unknown>;
    dpi?: unknown;
    panels?: unknown;
  };
  const rect = {
    left: finite(record.rect?.left),
    top: finite(record.rect?.top),
    width: finite(record.rect?.width),
    height: finite(record.rect?.height),
  };
  const pageSize = {
    width: finite(record.pageSize?.width),
    height: finite(record.pageSize?.height),
  };
  const dpi = Math.floor(finite(record.dpi));
  if (
    !Object.values(rect).every(Number.isFinite) ||
    !(rect.width > 0) ||
    !(rect.height > 0) ||
    !(pageSize.width > 0) ||
    !(pageSize.height > 0) ||
    !(dpi >= 72 && dpi <= 600)
  ) {
    return undefined;
  }
  const panels = normalizePanels(record.panels);
  return { rect, pageSize, dpi, ...(panels ? { panels } : {}) };
}

function normalizeRecipe(value: unknown): AnswerFigureRecipe | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const figureId = text(record.figureId, 40);
  const label = text(record.label, 200);
  if (!figureId || !FIGURE_ID.test(figureId) || !label) return null;
  const pageIndex = Math.floor(Number(record.pageIndex));
  const pageLabel = text(record.pageLabel, 40);
  let paper: AnswerFigureRecipe["paper"];
  if (record.paper && typeof record.paper === "object") {
    const p = record.paper as Record<string, unknown>;
    const itemId = Math.floor(Number(p.itemId));
    const contextItemId = Math.floor(Number(p.contextItemId));
    if (itemId > 0 && contextItemId > 0) {
      const title = text(p.title, 400);
      paper = { itemId, contextItemId, ...(title ? { title } : {}) };
    }
  }
  const sourceHash =
    typeof record.sourceHash === "string" &&
    CONTENT_HASH.test(record.sourceHash)
      ? record.sourceHash
      : undefined;
  const cropHash =
    typeof record.cropHash === "string" && CONTENT_HASH.test(record.cropHash)
      ? record.cropHash
      : undefined;
  const crop = normalizeFigureCropRegion(record.crop);
  return {
    figureId,
    label,
    ...(Number.isFinite(pageIndex) && pageIndex >= 0 ? { pageIndex } : {}),
    ...(pageLabel ? { pageLabel } : {}),
    ...(paper ? { paper } : {}),
    ...(sourceHash ? { sourceHash } : {}),
    ...(cropHash ? { cropHash } : {}),
    ...(crop ? { crop } : {}),
  };
}

/** The recipes from untrusted JSON, each figure once (the last wins). */
export function normalizeAnswerFigureRecipes(
  value: unknown,
): AnswerFigureRecipe[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, AnswerFigureRecipe>();
  for (const entry of value.slice(0, 200)) {
    const recipe = normalizeRecipe(entry);
    if (!recipe) continue;
    byId.delete(recipe.figureId);
    byId.set(recipe.figureId, recipe);
  }
  return [...byId.values()];
}
