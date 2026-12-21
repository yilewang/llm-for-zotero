import type { PaperContextRef } from "../../shared/types";
import { fnv1a32Raw } from "../../utils/fnv1a";
import { toFileUrl } from "../../utils/pathFileUrl";
import { quoteTokenPattern } from "../../services/quotes/quoteTokenIds";
import type { AgentRunEventRecord, AgentToolArtifact } from "../types";
import {
  normalizeFigureCropRegion,
  type AnswerFigureRecipe,
  type FigureCropRegion,
} from "../../shared/answerFigureRecipes";

/**
 * Figures an answer places with `[[figure:ID]]`.
 *
 * Figure extraction gives every crop a host-minted id and hands the model
 * the token for it. The answer names a figure only by that token, never by
 * a file path, so a figure the answer shows is always one a tool returned in
 * the conversation. The run events are the record: they already carry every
 * crop (the figure strip reads them), and they survive a restart.
 */

/**
 * Why a placed figure shows its caption instead of its picture, on a
 * computer that has no crop for it yet (see answerFigureResolver.ts).
 */
export type AnswerFigureUnresolved =
  /** Looking for the crop, or cutting it from the PDF. */
  | "finding"
  /** The paper's PDF is not on this computer. */
  | "needsPdf"
  /** No matching crop, and the PDF here is not the one it was cut from. */
  | "notFound";

/** An extracted figure crop an answer can place. */
export type AnswerFigure = {
  figureId: string;
  /** The crop on this computer; empty while `unresolved` says why. */
  storedPath: string;
  mimeType: string;
  title?: string;
  pageIndex?: number;
  pageLabel?: string;
  paperContext?: PaperContextRef;
  /** The crop's region of its page, when the extractor recorded it. */
  crop?: FigureCropRegion;
  /** The source PDF, by content ("sha256:<hex>"). */
  sourceHash?: string;
  /** The crop image, by content ("sha256:<hex>"). */
  cropHash?: string;
  unresolved?: AnswerFigureUnresolved;
};

/** id → figure, for one conversation. */
export type AnswerFigureIndex = ReadonlyMap<string, AnswerFigure>;

const FENCE_PATTERN = /^[ \t]*(```|~~~)/;

/**
 * The id of one extracted figure: the same figure of the same attachment
 * gets the same id in every call, so a later turn can place it again.
 */
export function mintAnswerFigureId(input: {
  contextItemId: number;
  label: string;
  pageNumber: number;
}): string {
  const key = [
    Math.floor(Number(input.contextItemId)) || 0,
    input.label.replace(/\s+/g, " ").trim().toLowerCase(),
    Math.floor(Number(input.pageNumber)) || 0,
  ].join("\n");
  return `F_${fnv1a32Raw(key).toString(36).padStart(7, "0").slice(0, 8)}`;
}

export function answerFigureToken(figureId: string, panel?: string): string {
  return `[[figure:${figureId}${panel ? ":" + panel : ""}]]`;
}

/** Focus is a view of one source. Recipes and exported images use the full figure. */
export function parseAnswerFigurePlacement(id: string): {
  figureId: string;
  panel?: string;
} {
  const match = /^(F_[a-z0-9]+):([a-z])$/i.exec(id);
  return match ? { figureId: match[1], panel: match[2] } : { figureId: id };
}

/** A fresh `[[figure:ID]]` pattern whose group 1 is the id. */
export function answerFigureTokenPattern(): RegExp {
  return quoteTokenPattern("figure");
}

function isAnswerFigureArtifact(artifact: unknown): artifact is Extract<
  AgentToolArtifact,
  { kind: "image" }
> & {
  figureId: string;
} {
  if (!artifact || typeof artifact !== "object") return false;
  const record = artifact as Partial<
    Extract<AgentToolArtifact, { kind: "image" }>
  >;
  return (
    record.kind === "image" &&
    typeof record.figureId === "string" &&
    Boolean(record.figureId.trim()) &&
    typeof record.storedPath === "string" &&
    Boolean(record.storedPath.trim())
  );
}

/**
 * The figure crops that succeeded tool calls in these events returned, in
 * the order they were returned. A figure returned twice keeps its latest
 * crop.
 */
export function collectAnswerFigures(
  events: readonly AgentRunEventRecord[],
): AnswerFigure[] {
  const byId = new Map<string, AnswerFigure>();
  for (const entry of events) {
    const payload = entry.payload;
    let artifacts: unknown;
    if (payload.type === "tool_result" && payload.ok)
      artifacts = payload.artifacts;
    else if (
      payload.type === "codex_tool_activity" &&
      payload.phase === "completed" &&
      payload.ok !== false
    )
      artifacts = payload.artifacts;
    if (!Array.isArray(artifacts)) continue;
    for (const artifact of artifacts) {
      if (!isAnswerFigureArtifact(artifact)) continue;
      const figureId = artifact.figureId.trim();
      const crop = normalizeFigureCropRegion(artifact.crop);
      byId.delete(figureId);
      byId.set(figureId, {
        figureId,
        storedPath: artifact.storedPath.trim(),
        mimeType: artifact.mimeType || "image/png",
        ...(artifact.title ? { title: artifact.title } : {}),
        ...(Number.isFinite(artifact.pageIndex)
          ? { pageIndex: Math.floor(Number(artifact.pageIndex)) }
          : {}),
        ...(artifact.pageLabel ? { pageLabel: artifact.pageLabel } : {}),
        ...(artifact.paperContext
          ? { paperContext: artifact.paperContext }
          : {}),
        ...(crop ? { crop } : {}),
        ...(artifact.sourceHash ? { sourceHash: artifact.sourceHash } : {}),
        ...(artifact.contentHash ? { cropHash: artifact.contentHash } : {}),
      });
    }
  }
  return [...byId.values()];
}

export function indexAnswerFigures(
  figures: readonly AnswerFigure[],
): AnswerFigureIndex {
  return new Map(figures.map((figure) => [figure.figureId, figure]));
}

/**
 * Apply `replace` to each figure token outside fenced code. A replacement
 * that leaves a line holding only whitespace drops the line.
 */
function mapAnswerFigureTokens(
  markdown: string,
  replace: (figureId: string) => string,
): string {
  if (!markdown || !markdown.includes("[[figure:")) return markdown;
  let inFence = false;
  const out: string[] = [];
  for (const line of markdown.split("\n")) {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence || !line.includes("[[figure:")) {
      out.push(line);
      continue;
    }
    const next = line.replace(answerFigureTokenPattern(), (_token, id) =>
      replace(parseAnswerFigurePlacement(String(id)).figureId),
    );
    if (next.trim() || !line.trim()) out.push(next);
  }
  return out.join("\n");
}

/** The figure ids the markdown places, in order, each once. */
export function answerFigureTokenIds(markdown: string): string[] {
  const ids: string[] = [];
  mapAnswerFigureTokens(markdown, (id) => {
    if (!ids.includes(id)) ids.push(id);
    return "";
  });
  return ids;
}

/** The markdown without its figure tokens. */
export function stripAnswerFigureTokens(markdown: string): string {
  return mapAnswerFigureTokens(markdown, () => "");
}

/** What an answer records about a figure it places. */
export function answerFigureRecipe(figure: AnswerFigure): AnswerFigureRecipe {
  const paper = figure.paperContext;
  const itemId = Math.floor(Number(paper?.itemId));
  const contextItemId = Math.floor(Number(paper?.contextItemId));
  return {
    figureId: figure.figureId,
    label: (figure.title || "").replace(/\s+/g, " ").trim() || "Figure",
    ...(Number.isFinite(figure.pageIndex)
      ? { pageIndex: figure.pageIndex }
      : {}),
    ...(figure.pageLabel ? { pageLabel: figure.pageLabel } : {}),
    ...(itemId > 0 && contextItemId > 0
      ? {
          paper: {
            itemId,
            contextItemId,
            ...(paper?.title ? { title: paper.title } : {}),
          },
        }
      : {}),
    ...(figure.sourceHash ? { sourceHash: figure.sourceHash } : {}),
    ...(figure.cropHash ? { cropHash: figure.cropHash } : {}),
    ...(figure.crop ? { crop: figure.crop } : {}),
  };
}

/**
 * The recipes an answer records for the figures its text places. A figure
 * ID names a paper's figure by label and page, so the same ID can stand for
 * crops of different extractions; the answer's own run decides first, then
 * a recipe an earlier message recorded (an answer can place a figure an
 * earlier turn found), then the figures the conversation's other runs
 * returned on this computer. Figures none knows are left out; undefined
 * when none is known.
 */
export function answerFigureRecipesForText(
  text: string,
  sources: {
    run: AnswerFigureIndex;
    earlier: ReadonlyMap<string, AnswerFigureRecipe>;
    conversation: AnswerFigureIndex;
  },
): AnswerFigureRecipe[] | undefined {
  const known = (figure: AnswerFigure | undefined) =>
    figure && !figure.unresolved ? answerFigureRecipe(figure) : undefined;
  const recipes: AnswerFigureRecipe[] = [];
  for (const id of answerFigureTokenIds(text)) {
    const recipe =
      known(sources.run.get(id)) ||
      sources.earlier.get(id) ||
      known(sources.conversation.get(id));
    if (recipe) recipes.push(recipe);
  }
  return recipes.length ? recipes : undefined;
}

/** "Figure 2, page 4": the short caption a saved or copied figure carries. */
export function answerFigureCaption(figure: AnswerFigure): string {
  const label = (figure.title || "").replace(/\s+/g, " ").trim() || "Figure";
  const page = figure.pageLabel?.trim();
  return page ? `${label}, page ${page}` : label;
}

/**
 * The markdown with each figure token as a Markdown image of its crop plus
 * its caption, for surfaces outside the chat (a note, the clipboard). A
 * figure without a crop on this computer keeps its caption; a token whose
 * figure is unknown is removed. Brackets and parentheses in a caption would
 * end the image syntax early, so they are dropped from it.
 */
export function expandAnswerFigureTokens(
  markdown: string,
  figures: AnswerFigureIndex,
): string {
  return mapAnswerFigureTokens(markdown, (id) => {
    const figure = figures.get(id);
    if (!figure) return "";
    const caption = answerFigureCaption(figure);
    const url = figure.storedPath ? toFileUrl(figure.storedPath) : undefined;
    if (!url) return `\n*${caption}*\n`;
    const alt = caption.replace(/[[\]()]/g, "");
    return `\n![${alt}](${url})\n\n*${caption}*\n`;
  });
}
