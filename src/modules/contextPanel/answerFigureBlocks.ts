import {
  answerFigureCaption,
  answerFigureTokenIds,
  answerFigureTokenPattern,
  collectAnswerFigures,
  indexAnswerFigures,
  parseAnswerFigurePlacement,
  type AnswerFigure,
  type AnswerFigureIndex,
} from "../../agent/figures/answerFigures";
import type { AgentRunEventRecord } from "../../agent/types";
import type { GeneratedChatImage } from "../../shared/types";
import { t } from "../../utils/i18n";
import { setStatus } from "./textUtils";
import { imageArtifactsToGeneratedImages } from "./agentTrace/imageArtifacts";
import { createFigurePanelControls } from "./figureViewer";
import {
  renderAssistantGeneratedImagesInto,
  type GeneratedImageRenderOptions,
} from "./generatedImageRender";

/**
 * The chat side of `[[figure:ID]]`: the finished answer shows each placed
 * figure where its token stands, in the same figure box as the figure strip.
 *
 * A token resolves only against the crops tools returned in the
 * conversation (see agent/figures/answerFigures.ts); a token with no such
 * crop is removed, never shown as text or as a guessed picture.
 */

const ANSWER_FIGURE_CLASS = "llm-answer-figure";
const SKIPPED_ANCESTORS = "pre, code, .llm-answer-figure";
const BLOCK_ANCESTORS =
  "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt";

/** The figures the conversation's runs returned, from their trace events. */
export function indexConversationAnswerFigures(
  eventsByRun: Iterable<readonly AgentRunEventRecord[]>,
): AnswerFigureIndex {
  const figures: AnswerFigure[] = [];
  for (const events of eventsByRun)
    figures.push(...collectAnswerFigures(events));
  return indexAnswerFigures(figures);
}

/** A key that changes when the figures an index can resolve change. */
export function answerFigureIndexKey(figures: AnswerFigureIndex | undefined) {
  if (!figures?.size) return "";
  return [...figures.values()]
    .map(
      (figure) =>
        `${figure.figureId}=${figure.storedPath || figure.unresolved || ""}:${figure.cropHash || ""}:${figure.crop?.panels ? JSON.stringify(figure.crop.panels) : ""}`,
    )
    .join("|");
}

/** The crop paths (separators read as "/") of the figures text places. */
export function placedAnswerFigurePaths(
  texts: readonly string[],
  figures: AnswerFigureIndex | undefined,
): Set<string> {
  const paths = new Set<string>();
  if (!figures?.size) return paths;
  for (const text of texts) {
    for (const id of answerFigureTokenIds(text)) {
      const figure = figures.get(id);
      if (figure?.storedPath) paths.add(figure.storedPath.replace(/\\/g, "/"));
    }
  }
  return paths;
}

function answerFigureImage(figure: AnswerFigure): GeneratedChatImage | null {
  const [image] = imageArtifactsToGeneratedImages(
    [
      {
        kind: "image",
        mimeType: figure.mimeType,
        storedPath: figure.storedPath,
        figureId: figure.figureId,
        title: figure.title,
        pageIndex: figure.pageIndex,
        pageLabel: figure.pageLabel,
        paperContext: figure.paperContext,
      },
    ],
    `answer-figure:${figure.figureId}`,
  );
  return image || null;
}

/** Reports a figure action's result in the panel's status line, if any. */
export function figureActionStatusReporter(
  doc: Document,
  anchor: HTMLElement,
): (message: string, level: "ready" | "warning" | "error") => void {
  return (message, level) => {
    // Look up at click time: the document can hold more than one panel, and
    // the strip may have moved since it was built.
    const root = anchor.closest?.("#llm-main") as HTMLElement | null;
    const status = (root || doc).querySelector(
      "#llm-status",
    ) as HTMLElement | null;
    if (status) setStatus(status, message, level);
  };
}

/** Why a figure shows its caption only. */
function unavailableFigureReason(figure: AnswerFigure): string {
  switch (figure.unresolved) {
    case "finding":
      return t("Finding this figure in the paper…");
    case "needsPdf":
      return t("This figure appears once the paper's PDF is on this computer.");
    case "notFound":
      return t("This figure could not be found in the paper on this computer.");
    default:
      return t("This figure's image is no longer available.");
  }
}

/**
 * The caption a figure keeps when it has no picture: its crop file is gone,
 * or the answer was written on another computer and the figure is still
 * being found here or cannot be.
 */
function renderUnavailableFigure(
  holder: HTMLElement,
  figure: AnswerFigure,
  doc: Document,
): void {
  const notice = doc.createElement("div");
  notice.className = "llm-answer-figure-unavailable";
  const caption = doc.createElement("div");
  caption.className = "llm-answer-figure-unavailable-caption";
  caption.textContent = answerFigureCaption(figure);
  const reason = doc.createElement("div");
  reason.className = "llm-answer-figure-unavailable-reason";
  reason.textContent = unavailableFigureReason(figure);
  notice.append(caption, reason);
  holder.replaceChildren(notice);
}

function renderAnswerFigureBlock(
  figure: AnswerFigure,
  doc: Document,
  options: GeneratedImageRenderOptions,
  focus?: string,
): HTMLElement | null {
  const holder = doc.createElement("div");
  holder.className = `llm-agent-image-artifacts ${ANSWER_FIGURE_CLASS}`;
  holder.dataset.figureId = figure.figureId;
  if (figure.unresolved || !figure.storedPath) {
    renderUnavailableFigure(holder, figure, doc);
    return holder;
  }
  const image = answerFigureImage(figure);
  if (!image) return null;
  const drawn = renderAssistantGeneratedImagesInto(holder, [image], doc, {
    onImageActionStatus: figureActionStatusReporter(doc, holder),
    ...options,
    panels: figure.crop?.panels,
    flatChrome: true,
    wrapClassName: "llm-agent-image-artifacts-grid",
    frameClassName: "llm-agent-image-artifact-frame",
  });
  if (!drawn) return null;
  const crop = figure.crop;
  const img = holder.querySelector<HTMLImageElement>("img");
  if (img && crop?.panels?.length) {
    const viewport = doc.createElement("div");
    viewport.className = "llm-figure-region";
    img.replaceWith(viewport);
    viewport.append(img);
    holder.prepend(
      createFigurePanelControls(img, crop.panels, focus, (panel) => {
        const { left, top, width, height } = panel || {
          left: 0,
          top: 0,
          width: 1,
          height: 1,
        };
        viewport.style.aspectRatio = `${crop.rect.width * width} / ${crop.rect.height * height}`;
        img.style.width = `${100 / width}%`;
        img.style.left = `${(-100 * left) / width}%`;
        img.style.top = `${(-100 * top) / height}%`;
      }),
    );
  }
  // A crop can be gone when an old conversation is reopened (its cache was
  // cleared). Ask the disk rather than wait for the picture to fail: a lazy
  // picture outside the viewport never loads, so it never reports an error.
  void IOUtils.exists(figure.storedPath)
    .then((exists) => {
      if (exists) return;
      renderUnavailableFigure(holder, figure, doc);
      options.onImageLoaded?.();
    })
    .catch(() => undefined);
  return holder;
}

function isInsideSkippedElement(node: Node): boolean {
  const parent = node.parentElement;
  return Boolean(parent?.closest(SKIPPED_ANCESTORS));
}

/** Whether a block holds nothing a reader would see. */
function isVisiblyEmpty(element: Element): boolean {
  if ((element.textContent || "").trim()) return false;
  return !element.querySelector("img, svg, math, input, iframe, video");
}

/**
 * Replace the figure tokens in rendered answer markup with their figures.
 *
 * A token on its own line becomes its figure in place. A token written
 * inside a sentence is taken out of the sentence and its figure follows the
 * block it was in. Call it on finished text only: while text streams its
 * tokens are hidden (assistantRichText.ts).
 */
export function renderAnswerFigureTokens(
  root: HTMLElement,
  figures: AnswerFigureIndex | undefined,
  doc: Document,
  options: GeneratedImageRenderOptions = {},
): void {
  const text = root.textContent || "";
  if (!text.includes("[[figure:")) return;
  const targets: Text[] = [];
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (!(textNode.nodeValue || "").includes("[[figure:")) continue;
    if (isInsideSkippedElement(textNode)) continue;
    targets.push(textNode);
  }
  // Blocks in document order, each with the figures that follow it.
  const placements = new Map<Element, HTMLElement[]>();
  const order: Element[] = [];
  for (const textNode of targets) {
    const ids: string[] = [];
    textNode.nodeValue = (textNode.nodeValue || "").replace(
      answerFigureTokenPattern(),
      (_token, id) => {
        ids.push(String(id));
        return "";
      },
    );
    const parent = textNode.parentElement;
    if (!parent) continue;
    const closest = parent.closest(BLOCK_ANCESTORS);
    const block = closest && root.contains(closest) ? closest : parent;
    for (const id of ids) {
      const { figureId, panel } = parseAnswerFigurePlacement(id);
      const figure = figures?.get(figureId);
      if (!figure) continue;
      const node = renderAnswerFigureBlock(figure, doc, options, panel);
      if (!node) continue;
      if (!placements.has(block)) {
        placements.set(block, []);
        order.push(block);
      }
      placements.get(block)!.push(node);
    }
  }
  for (const block of order) {
    const nodes = placements.get(block)!;
    const anchor = block === root ? null : block;
    if (!anchor) {
      root.append(...nodes);
      continue;
    }
    anchor.after(...nodes);
    if (isVisiblyEmpty(anchor)) anchor.remove();
  }
  // A token whose figure is unknown leaves an empty paragraph behind.
  for (const textNode of targets) {
    const parent = textNode.parentElement;
    if (!parent || !parent.isConnected || parent === root) continue;
    const block = parent.closest(BLOCK_ANCESTORS);
    if (block && root.contains(block) && isVisiblyEmpty(block)) block.remove();
  }
}
