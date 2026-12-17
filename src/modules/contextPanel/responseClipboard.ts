import { appLogger } from "../../core/logging";
import { renderMarkdownForNote } from "../../utils/markdown";
import { sanitizeText } from "../../utils/textSanitization";
import { stripReceiptStatusForDisplay } from "../../agent/contracts/actionEvaluation";
import {
  expandAnswerFigureTokens,
  type AnswerFigureIndex,
} from "../../agent/figures/answerFigures";
import type { QuoteCitation } from "../../shared/types";
import { buildQuoteExpandedMarkdown } from "./quoteRenderPlan";
import { getSelectedTextWithinBubble } from "./textUtils";

/**
 * The copied form of a response, which is what the reader saw and no more.
 *
 * The clipboard is a display surface: what leaves it is the answer as rendered,
 * so the action-status block the runtime appends for the model is removed here
 * exactly as the bubble removes it. Saving a response as a note keeps the
 * stored text as it stands, because that writes durable content of the user's
 * own rather than presenting the turn.
 */
export function buildPlainMarkdownClipboardText(
  markdownText: string,
  quoteCitations?: QuoteCitation[],
): string | null {
  const safeText = buildQuoteExpandedMarkdown(
    {
      markdown: stripReceiptStatusForDisplay(sanitizeText(markdownText)).trim(),
      quoteCitations,
    },
    { paragraphCitations: "line-labels" },
  );
  return safeText || null;
}

/**
 * Prepare both clipboard forms from markdown. Quote anchors are expanded before
 * rendering so structural citation tokens never leak into copied responses.
 */
export function buildRenderedMarkdownClipboardPayload(
  markdownText: string,
  quoteCitations?: QuoteCitation[],
  answerFigures?: AnswerFigureIndex,
): { plainText: string; renderedHtml: string } | null {
  // A placed figure is copied as a Markdown image of its crop.
  const safeText = buildPlainMarkdownClipboardText(
    expandAnswerFigureTokens(markdownText, answerFigures || new Map()),
    quoteCitations,
  );
  if (!safeText) return null;

  let renderedHtml = "";
  try {
    renderedHtml = renderMarkdownForNote(safeText);
  } catch (err) {
    appLogger.warn("LLM: Copy markdown render error:", err);
  }
  return { plainText: safeText, renderedHtml };
}

/** What a response's Copy copies for a given selection of it. */
export type ResponseSelectionCopySource = {
  contentText: string;
  quoteCitations?: QuoteCitation[];
  answerFigures?: AnswerFigureIndex;
};

/**
 * Cmd/Ctrl+C on a selection inside one rendered answer puts on the clipboard
 * what the response's Copy gives for that selection: Markdown with math as its
 * TeX source, plus the same rendered HTML for a rich paste. Without this the
 * native copy writes KaTeX's visible glyphs and its hidden TeX annotation, so
 * every formula comes out twice (#624). A selection that reaches outside the
 * answer keeps the native copy.
 */
export function attachResponseSelectionCopy(
  answer: HTMLElement,
  resolve: (selectedText: string) => ResponseSelectionCopySource | null,
): void {
  const doc = answer.ownerDocument;
  answer.addEventListener("copy", (e: Event) => {
    const data = (e as ClipboardEvent).clipboardData;
    if (!data) return;
    const selectedText = getSelectedTextWithinBubble(doc, answer);
    if (!selectedText) return;
    const source = resolve(selectedText);
    const payload =
      source &&
      buildRenderedMarkdownClipboardPayload(
        source.contentText,
        source.quoteCitations,
        source.answerFigures,
      );
    if (!payload) return;
    data.setData("text/plain", payload.plainText);
    if (payload.renderedHtml) data.setData("text/html", payload.renderedHtml);
    e.preventDefault();
  });
}
