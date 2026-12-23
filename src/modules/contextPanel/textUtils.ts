import { appLogger } from "../../core/logging";
import { MERMAID_PREVIEW_MAX_CHARS } from "../../shared/contextLimits";
import {
  SELECTED_TEXT_MAX_LENGTH,
  SIDECHAT_SELECTED_TEXT_MAX_LENGTH,
} from "./constants";
import { synthesizeSelectedTextContexts } from "../../services/context/normalizers";
import type {
  PaperContextRef,
  ResolvedSelectedTextAnchor,
  SelectedTextContext,
  SelectedTextSource,
} from "./types";
import {
  buildPaperQuoteCitationGuidance,
  formatPaperCitationLabel,
  formatPaperSourceLabel,
} from "../../services/paperContent/paperAttribution";
import {
  buildQuoteAnchorPromptBlock,
  buildSelectedTextQuoteCitations,
} from "../../services/quotes/quoteCitations";
import {
  formatSelectedTextLocator,
  formatSelectedTextQuestionSuffix,
  isPromptOnlySelectedTextQuestions,
  joinSelectedTextQuestions,
  renderSelectedTextAnchorContext,
  SELECTED_TEXT_QUESTIONS_INSTRUCTION,
} from "../../services/context/selectedTextAnchorFormatting";
import { t } from "../../utils/i18n";
import { sanitizeText } from "../../utils/textSanitization";
import {
  renderAttachedFilesPromptBlocks,
  type PromptAttachedFile,
} from "../../shared/attachedFilesPromptText";
import {
  hasMermaidFence,
  selectionFragmentToMarkdown,
  stripSelectionChrome,
  tidySelectionMarkdown,
} from "./selectionMarkdown";

export const DEFAULT_SELECTED_TEXT_PROMPT =
  "Please explain this selected text.";
export const DEFAULT_FILE_ANALYSIS_PROMPT = "Please analyze attached files.";

/**
 * The block that closes a selected-text prompt. When the prompt is only the
 * chip questions (empty composer), each question already follows its quote,
 * so a short instruction replaces the repeated "User question:" block.
 */
function formatUserQuestionBlock(
  normalizedPrompt: string,
  contexts: readonly Pick<SelectedTextContext, "userQuery">[],
): string {
  return isPromptOnlySelectedTextQuestions(
    normalizedPrompt,
    contexts,
    sanitizeText,
  )
    ? SELECTED_TEXT_QUESTIONS_INSTRUCTION
    : `User question:\n${normalizedPrompt}`;
}

function buildQuestionWithSelectedNoteText(
  selectedText: string,
  userPrompt: string,
  userQuery?: string,
): string {
  const normalizedPrompt = userPrompt.trim() || DEFAULT_SELECTED_TEXT_PROMPT;
  return [
    "Selected text from a Zotero note:",
    `"""\n${selectedText}\n"""${formatSelectedTextQuestionSuffix(userQuery)}`,
    "",
    formatUserQuestionBlock(normalizedPrompt, [{ userQuery }]),
  ].join("\n");
}

function buildQuestionWithNoteEditingText(
  selectedText: string,
  userPrompt: string,
  userQuery?: string,
): string {
  const normalizedPrompt = userPrompt.trim() || DEFAULT_SELECTED_TEXT_PROMPT;
  return [
    "Selected text from the current Zotero note editor (editing focus):",
    `"""\n${selectedText}\n"""${formatSelectedTextQuestionSuffix(userQuery)}`,
    "The user selected this snippet inside the active note and wants help editing it in place.",
    "",
    formatUserQuestionBlock(normalizedPrompt, [{ userQuery }]),
  ].join("\n");
}

export function normalizeSelectedText(
  text: string,
  source?: SelectedTextSource,
): string {
  const sanitized = sanitizeText(text);
  // Editing needs the selected characters, including paragraph boundaries;
  // a side-chat or Inline Ask transcript keeps its Q:/A: lines.
  const isTranscript = source === "sidechat" || source === "inlineask";
  // A diagram needs its fences and statement boundaries. Allow one full
  // preview plus the usual space for surrounding prose.
  const hasDiagram = source === "model" && hasMermaidFence(sanitized);
  const keepsLineBreaks = source === "note-edit" || isTranscript || hasDiagram;
  const normalized = keepsLineBreaks
    ? sanitized.replace(/\r\n?/g, "\n")
    : sanitized.replace(/\s+/g, " ");
  const limit = isTranscript
    ? SIDECHAT_SELECTED_TEXT_MAX_LENGTH
    : hasDiagram
      ? MERMAID_PREVIEW_MAX_CHARS + SELECTED_TEXT_MAX_LENGTH
      : SELECTED_TEXT_MAX_LENGTH;
  return normalized.trim().slice(0, limit);
}

export function isLikelyCorruptedSelectedText(
  text: string,
  source?: SelectedTextSource,
): boolean {
  const sample = sanitizeText(text || "");
  if (!sample) return false;

  // Most common hard signal of broken extraction/encoding.
  if (sample.includes("\uFFFD")) return true;
  // Model replies contain real Unicode text, not glyphs extracted from a PDF.
  if (source === "model") return false;
  if (/[□▢▣▤▥▦▧▨▩▯]/u.test(sample)) return true;

  // Typical UTF-8/Latin-1 mojibake markers.
  if (/Ã.|Â.|â(?:€|€™|€œ|€|€˜|€¦)/.test(sample)) return true;

  // Heuristic: math-heavy English text unexpectedly mixed with a small amount
  // of CJK/Hangul often indicates corrupted glyph extraction in PDFs.
  const hasMathLikeContext = /[=+\-*/^_(){}\\]|[∑∏√∞≤≥≈≠±→↔]|[α-ωΑ-Ωµμ]/u.test(
    sample,
  );
  const latinCount = (sample.match(/[A-Za-z]/g) || []).length;
  const cjkLikeMatches =
    sample.match(
      /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu,
    ) || [];
  const hanMatches = sample.match(/\p{Script=Han}/gu) || [];
  const cjkLikeCount = Math.max(cjkLikeMatches.length, hanMatches.length);

  if (
    hasMathLikeContext &&
    latinCount >= 8 &&
    cjkLikeCount > 0 &&
    cjkLikeCount < latinCount
  ) {
    return true;
  }

  // Heuristic: runs like "� � � �" in math context are typically broken
  // glyph extraction from PDFs, not intentional math operators.
  if (hasMathLikeContext) {
    const suspiciousSymbolRun =
      /(?:^|\s)(?:[^\p{L}\p{N}\s])(?:\s+[^\p{L}\p{N}\s]){2,}(?=\s|$)/u;
    if (suspiciousSymbolRun.test(sample)) {
      return true;
    }

    // Mixed CJK and Latin variable fragments near math operators are a
    // common artifact of broken PDF extraction (e.g. "Φ(刺j, 组 + Bj, 组)").
    const mixedToken =
      /(?:\p{Script=Han}[A-Za-z]|[A-Za-z]\p{Script=Han})/u.test(sample);
    const cjkNearMath =
      /\p{Script=Han}[^A-Za-z0-9]{0,2}[+\-*/=,()ΣΦΠ∑]/u.test(sample) ||
      /[+\-*/=,()ΣΦΠ∑][^A-Za-z0-9]{0,2}\p{Script=Han}/u.test(sample);
    const greekWithMixedContext =
      /[ΣΦΠ∑]/u.test(sample) &&
      cjkLikeCount >= 1 &&
      latinCount >= 2 &&
      (mixedToken || cjkNearMath);
    if (
      ((mixedToken || cjkNearMath) && cjkLikeCount >= 1 && latinCount >= 2) ||
      greekWithMixedContext
    ) {
      return true;
    }
  }

  return false;
}

export function buildQuestionWithSelectedText(
  selectedText: string,
  userPrompt: string,
  userQuery?: string,
): string {
  const normalizedPrompt = userPrompt.trim() || DEFAULT_SELECTED_TEXT_PROMPT;
  return `Selected text from the PDF reader:\n"""\n${selectedText}\n"""${formatSelectedTextQuestionSuffix(userQuery)}\n\n${formatUserQuestionBlock(normalizedPrompt, [{ userQuery }])}`;
}

export function buildQuestionWithSelectedTextContexts(
  selectedTexts: string[],
  selectedTextSources: SelectedTextSource[] | undefined,
  userPrompt: string,
  options?: {
    selectedTextPaperContexts?: (PaperContextRef | undefined)[];
    selectedTextContexts?: SelectedTextContext[];
    resolvedSelectedTextAnchors?: ResolvedSelectedTextAnchor[];
    includeAnchorContext?: boolean;
    includePaperAttribution?: boolean;
  },
): string {
  const normalizedPrompt = userPrompt.trim() || DEFAULT_SELECTED_TEXT_PROMPT;
  const contexts = synthesizeSelectedTextContexts({
    selectedTextContexts: options?.selectedTextContexts,
    selectedTexts,
    selectedTextSources,
    selectedTextPaperContexts: options?.selectedTextPaperContexts,
    sanitizeText,
  });
  if (!contexts.length) {
    return `User question:\n${normalizedPrompt}`;
  }
  const normalizedTexts = contexts.map((context) => context.text);
  const normalizedSources = contexts.map((context) => context.source);
  const selectedTextPaperContexts = contexts.map(
    (context) => context.paperContext,
  );
  const anchorsByContextIndex = new Map(
    (options?.resolvedSelectedTextAnchors || []).map((anchor) => [
      anchor.contextIndex,
      anchor,
    ]),
  );
  const includePaperAttribution =
    options?.includePaperAttribution === true &&
    selectedTextPaperContexts.some((entry) => Boolean(entry));
  if (
    normalizedTexts.length === 1 &&
    normalizedSources[0] === "pdf" &&
    !includePaperAttribution &&
    !formatSelectedTextLocator(contexts[0], anchorsByContextIndex.get(0))
  ) {
    return buildQuestionWithSelectedText(
      normalizedTexts[0],
      normalizedPrompt,
      contexts[0].userQuery,
    );
  }
  if (normalizedTexts.length === 1 && normalizedSources[0] === "note-edit") {
    return buildQuestionWithNoteEditingText(
      normalizedTexts[0],
      normalizedPrompt,
      contexts[0].userQuery,
    );
  }
  if (normalizedTexts.length === 1 && normalizedSources[0] === "note") {
    return buildQuestionWithSelectedNoteText(
      normalizedTexts[0],
      normalizedPrompt,
      contexts[0].userQuery,
    );
  }
  const contextBlocks = normalizedTexts.map((text, index) => {
    const source = normalizedSources[index];
    const sourceLabel =
      source === "model"
        ? "model_response"
        : source === "note"
          ? "zotero_note"
          : source === "note-edit"
            ? "note_editor"
            : source === "sidechat"
              ? "side_chat_transcript"
              : source === "inlineask"
                ? "inline_ask_transcript"
                : "pdf_reader";
    const paperLabel =
      includePaperAttribution && source === "pdf"
        ? formatPaperCitationLabel(selectedTextPaperContexts[index])
        : "";
    const sourceCitationLabel =
      includePaperAttribution && source === "pdf"
        ? formatPaperSourceLabel(selectedTextPaperContexts[index])
        : "";
    const paperPart = paperLabel ? ` [paper=${paperLabel}]` : "";
    const citationPart = sourceCitationLabel
      ? ` [source_label=${sourceCitationLabel}]`
      : "";
    const locator = formatSelectedTextLocator(
      contexts[index],
      anchorsByContextIndex.get(index),
    );
    const locatorPart = locator ? ` ${locator}` : "";
    const questionPart = formatSelectedTextQuestionSuffix(
      contexts[index].userQuery,
    );
    return `Text Context ${index + 1} [source=${sourceLabel}]${paperPart}${citationPart}${locatorPart}:\n"""\n${text}\n"""${questionPart}`;
  });
  const selectedTextQuoteCitations = includePaperAttribution
    ? buildSelectedTextQuoteCitations(
        normalizedTexts,
        normalizedSources,
        selectedTextPaperContexts,
      )
    : [];
  const anchorGuidance = buildQuoteAnchorPromptBlock(
    selectedTextQuoteCitations,
  );
  const guidanceLines =
    includePaperAttribution &&
    selectedTextPaperContexts.some((entry) => !!entry)
      ? [
          ...anchorGuidance,
          ...(anchorGuidance.length ? [""] : []),
          ...buildPaperQuoteCitationGuidance(),
        ]
      : [];
  const guidance = guidanceLines.length
    ? `${guidanceLines.join("\n")}\n\n`
    : "";
  const anchorContext = options?.includeAnchorContext
    ? renderSelectedTextAnchorContext({
        selectedTextContexts: contexts,
        anchors: options.resolvedSelectedTextAnchors || [],
      })
    : "";
  const question = `Selected text contexts with explicit sources:\n${guidance}${contextBlocks.join(
    "\n\n",
  )}\n\n${formatUserQuestionBlock(normalizedPrompt, contexts)}`;
  return anchorContext ? `${question}\n\n${anchorContext}` : question;
}

/**
 * The user-question text for a send. Composer text wins; with an empty
 * composer, the questions attached to selected-text chips (in chip order,
 * blank-line separated) replace the default selected-text prompt (D3).
 */
export function resolvePromptText(
  userInput: string,
  selectedText: string,
  hasAttachments: boolean,
  selectedTextContexts?: readonly SelectedTextContext[],
): string {
  const normalizedInput = sanitizeText(userInput).trim();
  if (normalizedInput) return normalizedInput;
  const chipQuestions = joinSelectedTextQuestions(
    selectedTextContexts,
    sanitizeText,
  );
  if (chipQuestions) return chipQuestions;
  if (sanitizeText(selectedText).trim()) return DEFAULT_SELECTED_TEXT_PROMPT;
  if (hasAttachments) return DEFAULT_FILE_ANALYSIS_PROMPT;
  return "";
}

export function buildModelPromptWithFileContext(
  baseQuestion: string,
  fileAttachments: PromptAttachedFile[],
): string {
  return [
    baseQuestion,
    ...renderAttachedFilesPromptBlocks(fileAttachments),
  ].join("\n");
}

export function formatTime(timestamp: number) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const hour = `${date.getHours()}`.padStart(2, "0");
  const minute = `${date.getMinutes()}`.padStart(2, "0");
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  const year = `${date.getFullYear() % 100}`.padStart(2, "0");
  return `${hour}:${minute} ${month}/${day}/${year}`;
}

export function getAttachmentTypeLabel(entry: {
  name?: string;
  mimeType?: string;
  category?: string;
}): string {
  const name = (entry.name || "").trim().toLowerCase();
  const mimeType = (entry.mimeType || "").trim().toLowerCase();
  const category = (entry.category || "").trim().toLowerCase();

  if (
    category === "pdf" ||
    mimeType === "application/pdf" ||
    name.endsWith(".pdf")
  )
    return "PDF";
  if (
    category === "markdown" ||
    name.endsWith(".md") ||
    name.endsWith(".markdown")
  )
    return "MD";
  if (category === "text") return "TXT";

  const dotIndex = name.lastIndexOf(".");
  if (dotIndex > -1 && dotIndex < name.length - 1) {
    const ext = name.slice(dotIndex + 1).replace(/[^a-z0-9]/g, "");
    if (ext) return ext.slice(0, 4).toUpperCase();
  }

  if (mimeType.startsWith("text/")) return "TXT";
  if (category === "code") return "CODE";
  return "FILE";
}

/**
 * Sets the footer status line. The idle "Ready" line takes the plain style
 * a freshly mounted panel shows; other messages keep their variant's colour.
 */
export function setStatus(
  statusEl: HTMLElement,
  text: string,
  variant: "ready" | "sending" | "error" | "warning",
) {
  const idle = variant === "ready" && (text === "Ready" || text === t("Ready"));
  if (idle) {
    setNeutralStatus(statusEl, text);
    return;
  }
  statusEl.textContent = text;
  statusEl.className = `llm-status llm-status-${variant}`;
}

/** A steady status label in the plain (mounted-panel) style. */
export function setNeutralStatus(statusEl: HTMLElement, text: string) {
  statusEl.textContent = text;
  statusEl.className = "llm-status";
}

export function formatTokenCount(tokens: number): string {
  if (tokens < 0) return "0";
  if (tokens < 1000) return `${tokens}`;
  if (tokens < 1_000_000) {
    if (tokens < 10_000)
      return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  if (tokens < 10_000_000)
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  return `${Math.round(tokens / 1_000_000)}M`;
}

export type ContextUsagePresentation = Readonly<{
  text: string;
  title: string;
  label: string;
  summary: string;
  detail: string;
  warning: boolean;
}>;

export function buildContextUsagePresentation(params: {
  sessionTokens: number;
  contextWindow?: number;
  estimated?: boolean;
  cacheLines?: readonly string[];
}): ContextUsagePresentation {
  const normalizedTokens = Math.max(0, params.sessionTokens);
  if (
    typeof params.contextWindow !== "number" ||
    !Number.isFinite(params.contextWindow) ||
    params.contextWindow <= 0 ||
    normalizedTokens <= 0
  ) {
    return {
      text: "",
      title: t("Context window usage unavailable"),
      label: t("Context window:"),
      summary: t("Usage unavailable"),
      detail: t("Send a message to measure usage"),
      warning: false,
    };
  }
  const percentage = Math.max(
    0,
    Math.min(100, Math.round((normalizedTokens / params.contextWindow) * 100)),
  );
  const prefix = params.estimated
    ? t("Estimated active context window usage")
    : t("Active context window usage");
  const title =
    percentage > 80
      ? `${prefix}: ${formatTokenCount(normalizedTokens)} / ${formatTokenCount(params.contextWindow)} input tokens — approaching limit, run /compact`
      : `${prefix}: ${formatTokenCount(normalizedTokens)} / ${formatTokenCount(params.contextWindow)} input tokens`;
  return {
    text: `${formatTokenCount(normalizedTokens)} / ${formatTokenCount(params.contextWindow)} (${percentage}%)`,
    title: params.cacheLines?.length
      ? `${title}\n${params.cacheLines.join("\n")}`
      : title,
    label: t("Context window:"),
    summary: `${percentage}% ${t("used")} (${100 - percentage}% ${t("left")})`,
    detail: `${formatTokenCount(normalizedTokens)} / ${formatTokenCount(params.contextWindow)} ${t("tokens used")}`,
    warning: percentage > 80,
  };
}

export function setTokenUsage(
  el: HTMLElement,
  sessionTokens: number,
  contextWindow?: number,
  gaugeEl?: HTMLElement | null,
  options: {
    estimated?: boolean;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    cacheMissTokens?: number;
    cacheHitRatio?: number;
    cacheProvider?: string;
  } = {},
): void {
  if (
    typeof options.cacheHitRatio === "number" &&
    Number.isFinite(options.cacheHitRatio)
  ) {
    const percent = Math.round(
      Math.max(0, Math.min(1, options.cacheHitRatio)) * 100,
    );
    el.dataset.cache = `${t("Cache hit")} ${percent}%`;
  } else {
    delete el.dataset.cache;
  }
  const normalizedTokens = Math.max(0, sessionTokens);
  if (
    typeof contextWindow === "number" &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0 &&
    normalizedTokens > 0
  ) {
    const percentage = Math.max(
      0,
      Math.min(100, Math.round((normalizedTokens / contextWindow) * 100)),
    );
    const cacheLines: string[] = [];
    if (
      typeof options.cacheReadTokens === "number" &&
      options.cacheReadTokens > 0
    ) {
      const provider = options.cacheProvider ? `${options.cacheProvider} ` : "";
      cacheLines.push(
        `${provider}cache read: ${formatTokenCount(options.cacheReadTokens)} input tokens`,
      );
    }
    if (
      typeof options.cacheMissTokens === "number" &&
      options.cacheMissTokens > 0
    ) {
      cacheLines.push(
        `Cache miss: ${formatTokenCount(options.cacheMissTokens)} input tokens`,
      );
    }
    if (
      typeof options.cacheWriteTokens === "number" &&
      options.cacheWriteTokens > 0
    ) {
      cacheLines.push(
        `Cache write: ${formatTokenCount(options.cacheWriteTokens)} input tokens`,
      );
    }
    if (
      typeof options.cacheHitRatio === "number" &&
      Number.isFinite(options.cacheHitRatio)
    ) {
      cacheLines.push(
        `Cache hit ratio: ${Math.round(options.cacheHitRatio * 100)}%`,
      );
    }
    const presentation = buildContextUsagePresentation({
      sessionTokens: normalizedTokens,
      contextWindow,
      estimated: options.estimated,
      cacheLines,
    });
    el.textContent = presentation.text;
    el.title = presentation.title;
    el.dataset.label = presentation.label;
    el.dataset.summary = presentation.summary;
    el.dataset.detail = presentation.detail;
    el.dataset.warning = presentation.warning ? "true" : "false";
    el.style.display = "";
    if (gaugeEl) {
      gaugeEl.style.display = "inline-block";
      gaugeEl.style.background = `conic-gradient(${percentage > 80 ? "#f39c12" : "var(--fill-secondary, #7c7c7c)"} ${percentage * 3.6}deg, color-mix(in srgb, var(--fill-secondary, #7c7c7c) 22%, transparent) 0deg)`;
      gaugeEl.dataset.warning = presentation.warning ? "true" : "false";
      gaugeEl.title = presentation.title;
      gaugeEl.setAttribute("aria-label", presentation.title);
    }
    return;
  }
  const presentation = buildContextUsagePresentation({
    sessionTokens: normalizedTokens,
    contextWindow,
    estimated: options.estimated,
  });
  el.textContent = presentation.text;
  el.title = presentation.title;
  el.dataset.label = presentation.label;
  el.dataset.summary = presentation.summary;
  el.dataset.detail = presentation.detail;
  delete el.dataset.warning;
  delete el.dataset.cache;
  el.style.display = "";
  if (gaugeEl) {
    gaugeEl.style.display = "inline-block";
    gaugeEl.style.background =
      "color-mix(in srgb, var(--fill-secondary, #7c7c7c) 45%, transparent)";
    delete gaugeEl.dataset.warning;
    gaugeEl.title = presentation.title;
    gaugeEl.setAttribute("aria-label", presentation.title);
  }
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function getCurrentLocalTimestamp(): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
    hour12: false,
  }).format(new Date());
}

// Range.compareBoundaryPoints modes (the Range global is not always in scope).
const RANGE_START_TO_START = 0;
const RANGE_START_TO_END = 1;
const RANGE_END_TO_END = 2;
const RANGE_END_TO_START = 3;

/** Mouse drags usually start and end inside the SVG's first and last labels.
 * Never expand a single label (including a one-node graph) into a diagram. */
function coversMermaidDiagram(range: Range, svg: SVGSVGElement): boolean {
  if (
    range.comparePoint(svg, 0) === 0 &&
    range.comparePoint(svg, svg.childNodes.length) === 0
  )
    return true;
  const walker = svg.ownerDocument.createTreeWalker(svg, 4);
  let first: Text | undefined;
  let last: Text | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const label = node.parentElement?.closest("text, foreignObject");
    if (!label || label.closest("defs") || !node.nodeValue?.trim()) continue;
    first ??= node as Text;
    last = node as Text;
  }
  if (!first || !last || first === last) return false;
  const group =
    first.parentElement?.closest(".node") ??
    first.parentElement?.closest("text, foreignObject");
  return (
    !group?.contains(last) &&
    range.comparePoint(first, first.data.search(/\S/)) === 0 &&
    range.comparePoint(last, last.data.trimEnd().length) === 0
  );
}

/** A full answer already includes each diagram's source beside its preview.
 * When a selection ends inside the preview, include that same code block so
 * the existing Markdown serializer emits it once. Leave the live range alone. */
function includeSelectedDiagramSource(
  container: HTMLElement,
  range: Range,
): Range {
  if (
    range.startContainer === range.endContainer &&
    range.startContainer.nodeType === 3
  )
    return range;
  const previewAt = (node: Node) => {
    const element =
      node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (element?.classList.contains("llm-codeblock-shell"))
      return element.querySelector(".llm-mermaid-preview");
    return element?.closest(".llm-mermaid-preview");
  };
  let result = range;
  const start = previewAt(range.startContainer);
  const end = previewAt(range.endContainer);
  if (!start && !end) return range;
  for (const preview of new Set([start, end])) {
    const shell = preview?.closest(".llm-codeblock-shell");
    const svg = preview?.querySelector("svg");
    if (
      !shell ||
      !svg ||
      !container.contains(shell) ||
      !coversMermaidDiagram(range, svg)
    )
      continue;
    if (result === range) result = range.cloneRange();
    if (preview === start) result.setStartBefore(shell);
    if (preview === end) result.setEndAfter(shell);
  }
  return result;
}

/**
 * Clones one selected range into a detached box, with UI chrome removed.
 * A range that sits inside one code block gets a code wrapper, because the
 * clone holds only text.
 */
function cloneRangeForMarkdown(
  doc: Document,
  container: HTMLElement,
  selected: Range,
): HTMLElement {
  const range = includeSelectedDiagramSource(container, selected);
  const box = doc.createElement("div");
  const host = range.commonAncestorContainer;
  const hostEl = (
    host.nodeType === 1 ? host : host.parentNode
  ) as Element | null;
  const codeBody = hostEl?.closest?.(".llm-codeblock-body, pre");
  const fragment = range.cloneContents();
  if (codeBody && container.contains(codeBody)) {
    const source = codeBody
      .closest(".llm-copyable")
      ?.getAttribute("data-llm-copy-source");
    const pre = doc.createElement("pre");
    pre.appendChild(fragment);
    const lang = codeBody
      .closest("[data-code-lang]")
      ?.getAttribute("data-code-lang");
    if (lang) pre.setAttribute("data-code-lang", lang);
    if (source) {
      const wrap = doc.createElement("div");
      wrap.className = "llm-copyable llm-copyable-code";
      wrap.setAttribute("data-llm-copy-source", source);
      wrap.appendChild(pre);
      box.appendChild(wrap);
    } else {
      box.appendChild(pre);
    }
  } else {
    box.appendChild(fragment);
  }
  stripSelectionChrome(box);
  return box;
}

/**
 * Extract the selected part of a bubble as Markdown. Gecko splits one visible
 * selection into several ranges around nodes that cannot be selected (such as
 * a code block's hover bar), so every range is read. Neighbouring ranges with
 * only chrome between them become one segment; other gaps become a blank line.
 * KaTeX-rendered math returns as its LaTeX source.
 */
export function getSelectedTextWithinBubble(
  doc: Document,
  container: HTMLElement,
): string {
  const win = doc.defaultView;
  const selection = win?.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return "";
  }

  const anchorNode = selection.anchorNode;
  const focusNode = selection.focusNode;
  if (
    !anchorNode ||
    !focusNode ||
    !container.contains(anchorNode) ||
    !container.contains(focusNode)
  ) {
    return "";
  }

  try {
    const bounds = doc.createRange();
    bounds.selectNodeContents(container);
    const ranges: Range[] = [];
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i).cloneRange();
      if (range.collapsed) continue;
      // Skip ranges outside the bubble; clip the others to it.
      if (
        range.compareBoundaryPoints(RANGE_END_TO_START, bounds) >= 0 ||
        range.compareBoundaryPoints(RANGE_START_TO_END, bounds) <= 0
      ) {
        continue;
      }
      if (range.compareBoundaryPoints(RANGE_START_TO_START, bounds) < 0) {
        range.setStart(bounds.startContainer, bounds.startOffset);
      }
      if (range.compareBoundaryPoints(RANGE_END_TO_END, bounds) > 0) {
        range.setEnd(bounds.endContainer, bounds.endOffset);
      }
      if (!range.collapsed) ranges.push(range);
    }
    ranges.sort((a, b) => a.compareBoundaryPoints(RANGE_START_TO_START, b));

    const segments: Range[] = [];
    for (const range of ranges) {
      const prev = segments[segments.length - 1];
      if (prev) {
        const gap = doc.createRange();
        gap.setStart(prev.endContainer, prev.endOffset);
        if (range.compareBoundaryPoints(RANGE_START_TO_START, prev) >= 0) {
          gap.setEnd(range.startContainer, range.startOffset);
        }
        const probe = doc.createElement("div");
        probe.appendChild(gap.cloneContents());
        stripSelectionChrome(probe);
        if (!(probe.textContent || "").trim()) {
          if (range.compareBoundaryPoints(RANGE_END_TO_END, prev) > 0) {
            prev.setEnd(range.endContainer, range.endOffset);
          }
          continue;
        }
      }
      segments.push(range);
    }

    const parts = segments
      .map((range) =>
        selectionFragmentToMarkdown(
          cloneRangeForMarkdown(doc, container, range),
        ),
      )
      .filter(Boolean);
    return tidySelectionMarkdown(sanitizeText(parts.join("\n\n")));
  } catch (err) {
    appLogger.warn("LLM: Selected text extraction failed:", err);
    return "";
  }
}
