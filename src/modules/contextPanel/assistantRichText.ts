import { appLogger } from "../../core/logging";
import type { Message } from "./types";
import type { WebSourceAnchor } from "../../webAccess/types";
import { stripWebSourceMarkersForDisplay } from "../../webAccess/attribution";
import { sanitizeText } from "../../utils/textSanitization";
import { previewStreamingTail } from "../../utils/markdown";
import { stripReceiptStatusForDisplay } from "../../agent/contracts/actionEvaluation";
import {
  buildQuoteExpandedMarkdown,
  buildQuoteRenderPlan,
  expandParagraphCitations,
  getAssistantRenderDisplay,
  type QuoteRenderOccurrence,
} from "./quoteRenderPlan";
import { stripPartialTrailingCitationToken } from "../../services/quotes/paragraphCitations";
import type { QuoteCitation } from "../../shared/types";
import {
  decorateAssistantCitationLinks,
  renderQuoteCitationPlaceholders,
} from "./assistantCitationLinks";
import {
  decorateWebSourceIndicators,
  expandWebSourceAnchorTokens,
  injectWebSourceAnchorTokens,
} from "./webSourceIndicators";
import {
  preparePaperComparison,
  renderRenderedMarkdownInto,
} from "./renderedMarkdown";
import { registerSideItemRequest } from "./sidePanelItems";
import {
  stripAnswerFigureTokens,
  type AnswerFigureIndex,
} from "../../agent/figures/answerFigures";
import { renderAnswerFigureTokens } from "./answerFigureBlocks";
import {
  disposeStreamingMarkdown,
  renderStreamingMarkdownInto,
} from "./streamingMarkdown";

export type AssistantCitationContext = {
  panelItem: Zotero.Item;
  assistantMessage: Message;
  pairedUserMessage?: Message | null;
};

export function buildAssistantDisplayMarkdownForRender(
  message: Pick<
    Message,
    "text" | "quoteCitations" | "quoteDisplayOverride" | "streaming"
  >,
  webSourceAnchors: readonly WebSourceAnchor[] = [],
): string {
  return buildAssistantDisplayRenderPlan(message, webSourceAnchors).markdown;
}

/** Same markdown, plus the occurrences its quote tokens refer to. */
export function buildAssistantDisplayRenderPlan(
  message: Pick<
    Message,
    "text" | "quoteCitations" | "quoteDisplayOverride" | "streaming"
  >,
  webSourceAnchors: readonly WebSourceAnchor[] = [],
  occurrenceIdScope?: string,
): { markdown: string; occurrences: QuoteRenderOccurrence[] } {
  const hasWebSources = webSourceAnchors.length > 0;
  const display = getAssistantRenderDisplay(message, { hasWebSources });
  // The action-status block the runtime appends is written for the model
  // that reads the transcript; the reader is shown the same receipts as
  // the summary card at the end of the trace.
  const markdown = stripReceiptStatusForDisplay(sanitizeText(display.markdown));
  // Quote cards are finalized after streaming. Until then, keep their text
  // readable instead of publishing an unresolved interactive-render token;
  // paragraph citations and placed figures show nothing until the final
  // render, and neither does a token still being written at the tail.
  const input = {
    markdown: injectWebSourceAnchorTokens(
      stripWebSourceMarkersForDisplay(
        message.streaming
          ? stripAnswerFigureTokens(stripPartialTrailingCitationToken(markdown))
          : markdown,
      ),
      webSourceAnchors,
    ),
    quoteCitations: display.quoteCitations,
    allowLegacyInference: !hasWebSources,
    occurrenceIdScope,
  };
  if (message.streaming) {
    return {
      markdown: buildQuoteExpandedMarkdown(input, {
        paragraphCitations: "omit",
      }),
      occurrences: [],
    };
  }
  const plan = buildQuoteRenderPlan(input);
  return { markdown: plan.displayMarkdown, occurrences: plan.occurrences };
}

type CompletedAnswer = AssistantCitationContext & {
  body: Element;
  bubble: HTMLDivElement;
  webSourceAnchors?: readonly WebSourceAnchor[];
};

/**
 * A table's Markdown still has the placeholders made for the whole answer.
 * Copy expands them to labels. Both reading surfaces need the original text
 * and the containing answer's numbering, even when this is the second table.
 */
function bindCitedTables(
  {
    bubble,
    panelItem,
    assistantMessage,
    pairedUserMessage,
    webSourceAnchors = [],
  }: CompletedAnswer,
  byId: ReadonlyMap<string, QuoteCitation> = new Map(),
): void {
  const blocks = Array.from(
    bubble.querySelectorAll(".llm-copyable-table"),
  ) as HTMLElement[];
  for (const block of blocks) {
    const source = block.dataset.llmCopySource;
    if (!source || !block.querySelector(".llm-web-source-indicator")) continue;
    const copy = expandWebSourceAnchorTokens(
      expandParagraphCitations(source, byId, "inline-labels"),
      webSourceAnchors,
    );
    // The whole-bubble pass can revisit an already decorated answer.
    if (copy === source) continue;
    block.dataset.llmCopySource = copy;
    if (
      !block.classList.contains("llm-copyable-flat-table") ||
      block.closest(".llm-block-larger-view")
    )
      continue;
    registerSideItemRequest(block, () => ({
      kind: "table",
      source: copy,
      element: block,
      renderBody(doc, target) {
        renderRenderedMarkdownInto(target, source, doc);
        decorateWebSourceIndicators(
          target,
          doc,
          webSourceAnchors,
          assistantMessage.agentRunId,
        );
        decorateCompletedAssistantCitationLinks({
          body: target,
          bubble: target as HTMLDivElement,
          panelItem,
          assistantMessage,
          pairedUserMessage,
          webSourceAnchors,
        });
      },
    }));
    preparePaperComparison(block, byId);
  }
}

export function decorateCompletedAssistantCitationLinks(
  params: CompletedAnswer,
): void {
  const { assistantMessage, bubble } = params;
  if (assistantMessage.streaming || assistantMessage.compactMarker) return;
  if (!sanitizeText(bubble.textContent || assistantMessage.text || "").trim())
    return;
  try {
    const sources = renderQuoteCitationPlaceholders(params);
    // Capture the author's spelling before library linking rewrites labels
    // such as "Lin (2024)" and adds its own navigation controls.
    if (sources || params.webSourceAnchors?.length)
      bindCitedTables(params, sources);
    // Library citations keep their chips beside the web and paper markers.
    decorateAssistantCitationLinks(params);
  } catch (error) {
    appLogger.warn("LLM citation decoration error:", error);
  }
}

/** Response/document surfaces share chat's provenance and interaction rules. */
export function renderAssistantRichText(
  params: AssistantCitationContext & {
    body: Element;
    bubble: HTMLDivElement;
    webSourceAnchors?: readonly WebSourceAnchor[];
    incremental?: boolean;
    onContentRendered?: () => void;
    /** The figures the conversation's tools returned, for `[[figure:ID]]`. */
    answerFigures?: AnswerFigureIndex;
  },
): void {
  const doc = params.bubble.ownerDocument;
  const anchors = params.webSourceAnchors || [];
  const source = buildAssistantDisplayMarkdownForRender(
    params.assistantMessage,
    anchors,
  );
  const decorate = () => {
    decorateWebSourceIndicators(
      params.bubble,
      doc,
      anchors,
      params.assistantMessage.agentRunId,
    );
    decorateCompletedAssistantCitationLinks(params);
  };
  if (params.incremental && params.assistantMessage.streaming) {
    renderStreamingMarkdownInto(params.bubble, source, doc, () => {
      decorate();
      params.onContentRendered?.();
    });
  } else {
    disposeStreamingMarkdown(params.bubble);
    // The first paint of an in-progress turn precedes incremental updates.
    const text = params.assistantMessage.streaming
      ? previewStreamingTail(source)
      : source;
    renderRenderedMarkdownInto(params.bubble, text, doc, {
      onAsyncContentRendered: params.onContentRendered,
      openFigures: params.assistantMessage.streaming ? "live" : undefined,
    });
    renderAnswerFigureTokens(params.bubble, params.answerFigures, doc, {
      onImageLoaded: params.onContentRendered,
    });
    decorate();
  }
}
