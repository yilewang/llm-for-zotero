import { config } from "../../../package.json";
import { appLogger } from "../../core/logging";
import { t } from "../../utils/i18n";
import { renderMarkdownForNote } from "../../utils/markdown";
import { getCurrentLocalTimestamp } from "./textUtils";
import { projectMarkdownToPlainLines } from "./markdownPlainText";
import { sanitizeText, escapeNoteHtml } from "../../utils/textSanitization";
import { normalizeSelectedTextSource } from "../../services/context/normalizers";
import { normalizeAttachmentContentHash } from "../../services/context/normalizers";
import { MAX_SELECTED_IMAGES } from "./constants";
import {
  getTrackedAssistantNoteForParent,
  removeAssistantNoteMapEntry,
  rememberAssistantNoteForParent,
} from "./prefHelpers";
import {
  ensureAttachmentBlobFromPath,
  extractManagedBlobHash,
  isManagedBlobPath,
  messageFileHashes,
} from "../../services/attachmentStorage";
import { toFileUrl } from "../../utils/pathFileUrl";
import {
  ATTACHMENT_GC_MIN_AGE_MS,
  collectAndDeleteUnreferencedBlobs,
  replaceOwnerAttachmentRefs,
} from "../../utils/attachmentRefStore";
import type {
  ChatAttachment,
  GeneratedChatImage,
  Message,
  PaperContextRef,
  QuoteCitation,
  SelectedTextSource,
} from "./types";
import {
  stripNoteHtml,
  decodeNoteHtmlEntities,
} from "../../services/notes/noteSnapshot";
import {
  extractStandalonePaperSourceLabel,
  extractInlineCitationMentions,
  formatSourceLabelWithPage,
  formatUnverifiedCitationChipLabel,
  matchAssistantCitationCandidates,
  lookupCachedCitationPageLocation,
} from "./assistantCitationLinks";
import { citationPageDisplayLabel } from "../../services/pdf/citationNavigationCache";
import { getMessageCitationPaperContexts } from "./citationContexts";
import { findMatchingTrustedQuoteCitation } from "../../services/quotes/quoteCitations";
import {
  buildQuoteExpandedMarkdown,
  getMessageQuoteDisplay,
} from "./quoteRenderPlan";
import {
  buildGeneratedImagesHtmlForNote,
  formatGeneratedImagesMarkdownForNote,
  importLocalImagesIntoNote,
  importNoteImageAsset,
  normalizeEmbeddableGeneratedImages,
} from "../../services/notes/noteImages";
import {
  expandAnswerFigureTokens,
  type AnswerFigureIndex,
  type AnswerFigure,
} from "../../agent/figures/answerFigures";
import {
  settleAnswerFigures,
  settledAnswerFiguresForMessage,
} from "../../agent/figures/answerFigureResolver";
import {
  containsVisualFigureFences,
  replaceVisualFigureFencesWithNoteImages,
  type NoteFigureRenderOptions,
} from "./figureExport";
import {
  createFinalizedZoteroNote,
  persistVerifiedNoteHtml,
  readNativeNoteHtml,
  type CreatedZoteroNoteReceipt,
  type NotePersistenceSaveOptions,
} from "../../services/notePersistence";
import {
  appendNoteHtml,
  normalizeNoteSourceText,
  renderRawNoteHtml,
} from "../../services/notes/noteRendering";
import { resolveParentItemForNoteTarget } from "../../services/notes/noteTarget";

async function renderRawNoteHtmlForSave(
  contentText: string,
  options: {
    noteId?: number;
    figureRender?: NoteFigureRenderOptions;
    noteSaveOptions?: NotePersistenceSaveOptions;
    /** Placed figures' crops, embedded as note images (see below). */
    figureCropPaths?: ReadonlySet<string>;
  } = {},
): Promise<string> {
  const raw = normalizeNoteSourceText(contentText);
  if (!raw) return "<p></p>";
  let noteSource = raw;
  if (options.noteId && options.figureCropPaths?.size) {
    noteSource = await importLocalImagesIntoNote(
      noteSource,
      options.noteId,
      { importNoteImage: importNoteImageAsset },
      options.noteSaveOptions,
      { onlyPaths: options.figureCropPaths },
    );
  }
  if (options.noteId && options.figureRender?.doc) {
    try {
      noteSource = await replaceVisualFigureFencesWithNoteImages(
        noteSource,
        options.noteId,
        {
          ...options.figureRender,
          saveOptions: options.noteSaveOptions,
        },
      );
    } catch (err) {
      appLogger.warn("Note figure render error:", err);
    }
  }
  try {
    return renderMarkdownForNote(noteSource);
  } catch (err) {
    appLogger.warn("Note markdown render error:", err);
    return escapeNoteHtml(noteSource).replace(/\n/g, "<br/>");
  }
}

// ---------------------------------------------------------------------------
// Citation link injection for Zotero notes
// ---------------------------------------------------------------------------

/**
 * Build a `zotero://open-pdf/…` URI that opens a PDF attachment at a given
 * page.  Returns `null` when the item cannot be resolved.
 */
function buildZoteroPdfUri(
  contextItemId: number,
  pageIndex?: number,
): string | null {
  try {
    const item = Zotero.Items.get(contextItemId);
    if (!item) return null;
    const key = (item as any).key as string | undefined;
    if (!key) return null;
    const libraryID = Number(item.libraryID);
    // Determine library path segment
    let libraryPath = "library";
    if (libraryID && libraryID !== Zotero.Libraries.userLibraryID) {
      const lib = Zotero.Libraries.get(libraryID) as any;
      const groupID = lib?.groupID;
      if (groupID) {
        libraryPath = `groups/${groupID}`;
      }
    }
    let uri = `zotero://open-pdf/${libraryPath}/items/${key}`;
    // The `page` param in the zotero:// URI is the 1-based physical page
    // number, not the printed label (which can be "iv" or "431" on page 4).
    if (
      pageIndex !== undefined &&
      Number.isFinite(pageIndex) &&
      pageIndex >= 0
    ) {
      uri += `?page=${Math.floor(pageIndex) + 1}`;
    }
    return uri;
  } catch {
    return null;
  }
}

/**
 * Post-process rendered note HTML to wrap citation mentions with clickable
 * `zotero://open-pdf` hyperlinks so users can jump to the cited PDF page
 * directly from the saved Zotero note.
 *
 * Handles both blockquote-tail citations (`<blockquote>…</blockquote><p>(Author, 2024)</p>`)
 * and inline parenthetical/narrative citations within paragraph text.
 */
function injectCitationLinksIntoNoteHtml(
  html: string,
  paperContexts: PaperContextRef[] | undefined,
  quoteCitations?: QuoteCitation[],
): string {
  if (!html || !paperContexts?.length) return html;

  // --- Phase 1: blockquote-tail citations ---
  // Pattern: `<blockquote>…</blockquote>…<p>(Author et al., 2024[, page N])</p>`
  // Capture the blockquote content so we can look up the citation page cache
  // (the cache is keyed by contextItemId + quote text).
  let result = html.replace(
    /(<blockquote>)([\s\S]*?)(<\/blockquote>)/gi,
    (_match, bqOpen: string, bqContent: string, bqClose: string) => {
      const paragraphMatches = Array.from(
        bqContent.matchAll(/(<p>)([\s\S]*?)(<\/p>)/gi),
      );
      const lastParagraph = paragraphMatches[paragraphMatches.length - 1];
      if (!lastParagraph || lastParagraph.index === undefined) return _match;
      const plainText = (lastParagraph[2] || "").replace(/<[^>]+>/g, "").trim();
      if (!plainText) return _match;
      const candidates = matchAssistantCitationCandidates(
        plainText,
        paperContexts,
      );
      if (!candidates.length) return _match;
      const bestCandidate = candidates[0];
      const extracted = extractStandalonePaperSourceLabel(plainText);
      const citationStart = lastParagraph.index;
      const citationEnd = citationStart + lastParagraph[0].length;
      const quoteHtml = bqContent.slice(0, citationStart);
      const quoteText = stripNoteHtml(quoteHtml);
      const trustedQuote = findMatchingTrustedQuoteCitation({
        quoteText,
        citationLabel: extracted?.sourceLabel || plainText,
        quoteCitations,
      });
      const lookupTexts = Array.from(
        new Set(
          [trustedQuote?.sourceMatchText, trustedQuote?.quoteText, quoteText]
            .map((value) => sanitizeText(value || "").trim())
            .filter(Boolean),
        ),
      );
      const cachedPage = lookupTexts
        .map((lookupText) =>
          lookupCachedCitationPageLocation(
            bestCandidate.contextItemId,
            lookupText,
          ),
        )
        .find(Boolean);
      const pageLabel = cachedPage
        ? citationPageDisplayLabel(cachedPage)
        : undefined;
      const uri = buildZoteroPdfUri(
        bestCandidate.contextItemId,
        cachedPage?.pageIndex,
      );
      if (!uri) return _match;
      const visibleCitationText = pageLabel
        ? formatSourceLabelWithPage(
            extracted?.sourceLabel || plainText,
            pageLabel,
          )
        : extracted?.sourceLabel || plainText;
      const linkedCitation = `${lastParagraph[1]}<a href="${escapeNoteHtml(uri)}">${escapeNoteHtml(visibleCitationText)}</a>${lastParagraph[3]}`;
      return `${bqOpen}${quoteHtml}${linkedCitation}${bqContent.slice(citationEnd)}${bqClose}`;
    },
  );

  result = result.replace(
    /(<blockquote>)([\s\S]*?)(<\/blockquote>\s*<p>)([\s\S]*?)(<\/p>)/gi,
    (
      _match,
      bqOpen: string,
      bqContent: string,
      bqCloseAndPOpen: string,
      innerText: string,
      suffix: string,
    ) => {
      const plainText = innerText.replace(/<[^>]+>/g, "").trim();
      if (!plainText) return _match;
      const candidates = matchAssistantCitationCandidates(
        plainText,
        paperContexts,
      );
      if (!candidates.length) return _match;
      const bestCandidate = candidates[0];
      const extracted = extractStandalonePaperSourceLabel(plainText);
      // Check the citation page cache for a corrected page (verified by
      // FindController when the user clicked the citation in the chat panel).
      const quoteText = stripNoteHtml(bqContent);
      const trustedQuote = findMatchingTrustedQuoteCitation({
        quoteText,
        citationLabel: extracted?.sourceLabel || plainText,
        quoteCitations,
      });
      const lookupTexts = Array.from(
        new Set(
          [trustedQuote?.sourceMatchText, trustedQuote?.quoteText, quoteText]
            .map((value) => sanitizeText(value || "").trim())
            .filter(Boolean),
        ),
      );
      const cachedPage = lookupTexts
        .map((lookupText) =>
          lookupCachedCitationPageLocation(
            bestCandidate.contextItemId,
            lookupText,
          ),
        )
        .find(Boolean);
      const pageLabel = cachedPage
        ? citationPageDisplayLabel(cachedPage)
        : undefined;
      const uri = buildZoteroPdfUri(
        bestCandidate.contextItemId,
        cachedPage?.pageIndex,
      );
      if (!uri) return _match;
      const visibleCitationText = pageLabel
        ? formatSourceLabelWithPage(
            extracted?.sourceLabel || plainText,
            pageLabel,
          )
        : extracted?.sourceLabel || plainText;
      return `${bqOpen}${bqContent}${bqCloseAndPOpen}<a href="${escapeNoteHtml(uri)}">${escapeNoteHtml(visibleCitationText)}</a>${suffix}`;
    },
  );

  // --- Phase 2: inline citations ---
  // Process each <p>…</p> block (but skip those already handled as blockquote tails).
  result = result.replace(
    /(<p>)([\s\S]*?)(<\/p>)/gi,
    (_match, prefix: string, innerHtml: string, suffix: string) => {
      // Skip if this <p> is entirely wrapped in an <a> already (from phase 1).
      if (/^<a\s/.test(innerHtml.trim())) return _match;
      // Extract text content for citation pattern matching.
      const plainText = innerHtml.replace(/<[^>]+>/g, "");
      if (!plainText.trim()) return _match;
      const mentions = extractInlineCitationMentions(plainText);
      if (!mentions.length) return _match;

      // Build a mapping from plainText offsets back to innerHtml offsets.
      // We need this because innerHtml may contain HTML tags that shift offsets.
      const plainToHtmlMap: number[] = [];
      let plainIdx = 0;
      let inTag = false;
      for (let htmlIdx = 0; htmlIdx < innerHtml.length; htmlIdx++) {
        if (innerHtml[htmlIdx] === "<") {
          inTag = true;
          continue;
        }
        if (inTag) {
          if (innerHtml[htmlIdx] === ">") inTag = false;
          continue;
        }
        plainToHtmlMap[plainIdx] = htmlIdx;
        plainIdx++;
      }
      // sentinel for end-of-string
      plainToHtmlMap[plainIdx] = innerHtml.length;

      // Process mentions in reverse order to keep offsets valid.
      let modifiedHtml = innerHtml;
      for (let i = mentions.length - 1; i >= 0; i--) {
        const mention = mentions[i];
        const candidates = matchAssistantCitationCandidates(
          mention.rawText,
          paperContexts,
        );
        if (!candidates.length) continue;
        const bestCandidate = candidates[0];
        const uri = buildZoteroPdfUri(bestCandidate.contextItemId);
        if (!uri) continue;

        // Map plain-text offsets to HTML offsets.
        const htmlStart = plainToHtmlMap[mention.start];
        const htmlEnd = plainToHtmlMap[mention.end];
        if (htmlStart === undefined || htmlEnd === undefined) continue;

        const citationHtml = mention.extractedCitation.pageLabel
          ? escapeNoteHtml(formatUnverifiedCitationChipLabel(mention.rawText))
          : modifiedHtml.slice(htmlStart, htmlEnd);
        const linked = `<a href="${escapeNoteHtml(uri)}">${citationHtml}</a>`;
        modifiedHtml =
          modifiedHtml.slice(0, htmlStart) +
          linked +
          modifiedHtml.slice(htmlEnd);
      }

      return `${prefix}${modifiedHtml}${suffix}`;
    },
  );

  return result;
}

/**
 * Canonical footer appended to every saved note (whether saved via the
 * chat UI's "Save as note" button, via the chat-history export, or via a
 * skill). Centralised so the footer text matches across every entry path
 * — and so the skill's footer instruction in `src/agent/skills/write-note.md`
 * stays textually identical to the UI-appended one.
 */
const NOTE_FOOTER_TEXT = "Written by LLM-for-Zotero.";
const NOTE_FOOTER_HTML = `<hr/><p>${NOTE_FOOTER_TEXT}</p>`;

function formatZoteroDateAddedForNote(value: string | undefined): string {
  const normalized = (value || "").trim();
  if (!normalized) return getCurrentLocalTimestamp();
  const sqlUtc = normalized.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    ? `${normalized.replace(" ", "T")}Z`
    : normalized;
  const parsed = new Date(sqlUtc);
  if (Number.isNaN(parsed.getTime())) return normalized;
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
    hour12: false,
  }).format(parsed);
}

/**
 * Strips an already-present `Written by LLM-for-Zotero[ plugin][.]` footer
 * from the end of markdown text produced by the LLM. When the agent follows
 * the `write-note` skill, its output already ends with the canonical
 * footer — we must remove it before the UI adds its own, otherwise the
 * rendered note shows the footer twice (the bug this fixes).
 *
 * Tolerates minor formatting variation: optional preceding `---` separator,
 * optional trailing period, optional "plugin" suffix, and surrounding
 * whitespace.
 */
function stripTrailingPluginFooter(text: string): string {
  if (!text) return text;
  return text.replace(
    /\s*(?:\n+-{3,}\s*)?\n+\s*Written by LLM-for-Zotero(?:\s+plugin)?\.?\s*$/i,
    "",
  );
}

const NOTE_QUESTION_TITLE_MAX_LENGTH = 120;

/**
 * Title text for a note: the first non-empty line of the question as plain
 * text, whitespace collapsed, cut to 120 characters. `isWholeQuestion` is
 * false when the question has more lines or the line was cut.
 */
function buildNoteQuestionTitle(questionMarkdown: string | undefined): {
  titleHtml: string;
  isWholeQuestion: boolean;
} {
  const lines = projectMarkdownToPlainLines(questionMarkdown)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const first = lines[0] || "";
  if (!first) return { titleHtml: "", isWholeQuestion: true };
  const cut = first.length > NOTE_QUESTION_TITLE_MAX_LENGTH;
  const title = cut
    ? `${first.slice(0, NOTE_QUESTION_TITLE_MAX_LENGTH - 1).trimEnd()}…`
    : first;
  return {
    titleHtml: escapeNoteHtml(title),
    isWholeQuestion: lines.length === 1 && !cut,
  };
}

function wrapAssistantNoteHtml(
  responseHtml: string,
  queryHtml: string,
  source: string,
  timestamp: string,
  questionMarkdown?: string,
  headingLevel: 1 | 2 = 1,
  expandedQuestion = "",
): string {
  const { titleHtml, isWholeQuestion: titleHoldsQuestion } =
    buildNoteQuestionTitle(questionMarkdown);
  // Quote expansion adds passages the title cannot show; keep them.
  const isWholeQuestion =
    titleHoldsQuestion &&
    (questionMarkdown || "").trim() === expandedQuestion.trim();
  // Zotero derives the native title from the first text block. When the note
  // has a question, it leads as a heading (followed by the full question in a
  // blockquote if the heading does not hold all of it), then the response,
  // then the provenance lines. Without a question, the response leads and a
  // "User query:" block follows the provenance lines.
  const provenance = `<p><strong>Model response:</strong> ${escapeNoteHtml(source)}</p><p><strong>${escapeNoteHtml(timestamp)}</strong></p>`;
  if (titleHtml) {
    const quote =
      !isWholeQuestion && queryHtml
        ? `<blockquote>${queryHtml}</blockquote>`
        : "";
    return `<h${headingLevel}>${titleHtml}</h${headingLevel}>${quote}<div>${responseHtml}</div>${provenance}${NOTE_FOOTER_HTML}`;
  }
  const queryBlock = queryHtml
    ? `<p><strong>User query:</strong></p><div>${queryHtml}</div>`
    : "";
  return `<div>${responseHtml}</div>${provenance}${queryBlock}${NOTE_FOOTER_HTML}`;
}

export const NOTE_INCLUDE_USER_PROMPT_PREF = "noteIncludeUserPrompt";

/**
 * Whether a response saved as a note carries the question that asked for it
 * (Settings › Customization). On by default; off saves the response alone.
 */
export function includeUserPromptInSavedNotes(): boolean {
  const value = Zotero.Prefs.get(
    `${config.prefsPrefix}.${NOTE_INCLUDE_USER_PROMPT_PREF}`,
    true,
  );
  return value !== false && `${value ?? ""}`.toLowerCase() !== "false";
}

/**
 * Figures an answer places with `[[figure:ID]]` leave the chat as images of
 * their crops: Markdown file:// images in copied text, embedded note images
 * in a saved note. Only these crops are imported, never another local link.
 */
function answerFigureCropPaths(
  figures: AnswerFigureIndex | undefined,
): Set<string> {
  return new Set(
    [...(figures?.values() || [])]
      .filter((figure) => figure.storedPath)
      .map((figure) => figure.storedPath.replace(/\\/g, "/")),
  );
}

/**
 * Each answer's figures: the conversation's, under the answer's recipes,
 * once found. A figure not looked for yet (an answer never shown on this
 * computer) is waited for, so the text gets its image, not its caption.
 */
async function messagesAnswerFigures(
  messages: readonly Message[],
  figures: AnswerFigureIndex | undefined,
): Promise<Map<Message, AnswerFigureIndex>> {
  const out = new Map<Message, AnswerFigureIndex>();
  for (const message of messages) {
    if (message.role !== "assistant" || !message.text?.includes("[[figure:"))
      continue;
    out.set(
      message,
      await settledAnswerFiguresForMessage(message, figures || new Map()),
    );
  }
  return out;
}

/** The crops the answers' figures show, for answerFigureCropPaths. */
function messagesAnswerFigureIndex(
  byMessage: Map<Message, AnswerFigureIndex>,
): AnswerFigureIndex {
  const all = new Map<string, AnswerFigure>();
  let n = 0;
  for (const index of byMessage.values())
    for (const figure of index.values()) all.set(`${n++}`, figure);
  return all;
}

export async function expandMessagesAnswerFigures(
  messages: Message[],
  figures: AnswerFigureIndex | undefined,
): Promise<Message[]> {
  return expandWithAnswerFigures(
    messages,
    await messagesAnswerFigures(messages, figures),
  );
}

function expandWithAnswerFigures(
  messages: Message[],
  byMessage: Map<Message, AnswerFigureIndex>,
): Message[] {
  return messages.map((message) => {
    const own = byMessage.get(message);
    if (!own) return message;
    const override = message.quoteDisplayOverride;
    return {
      ...message,
      text: expandAnswerFigureTokens(message.text, own),
      ...(override
        ? {
            quoteDisplayOverride: {
              ...override,
              markdown: expandAnswerFigureTokens(override.markdown || "", own),
            },
          }
        : {}),
    };
  });
}

/** How many placed figures a saved note still links as files, not images. */
function countUnembeddedFigureCrops(
  html: string,
  paths: ReadonlySet<string>,
): number {
  let count = 0;
  for (const path of paths) {
    const url = toFileUrl(path);
    if (url && html.includes(url)) count += 1;
  }
  return count;
}

async function buildAssistantNoteHtmlForSave(
  contentText: string,
  modelName: string,
  paperContexts?: PaperContextRef[],
  quoteCitations?: QuoteCitation[],
  generatedImagesHtml = "",
  queryText = "",
  options: {
    noteId?: number;
    figureRender?: NoteFigureRenderOptions;
    noteSaveOptions?: NotePersistenceSaveOptions;
    figureCropPaths?: ReadonlySet<string>;
    timestamp?: string;
    headingLevel?: 1 | 2;
  } = {},
): Promise<string> {
  const savedQueryText = includeUserPromptInSavedNotes() ? queryText : "";
  const query = buildQuoteExpandedMarkdown(
    {
      markdown: sanitizeText(savedQueryText || "").trim(),
      quoteCitations,
    },
    { paragraphCitations: "line-labels" },
  );
  const response = buildQuoteExpandedMarkdown(
    {
      markdown: sanitizeText(
        stripTrailingPluginFooter(contentText || ""),
      ).trim(),
      quoteCitations,
    },
    { paragraphCitations: "line-labels" },
  );
  const source = modelName.trim() || "unknown";
  const timestamp = options.timestamp || getCurrentLocalTimestamp();
  let queryHtml = query ? await renderRawNoteHtmlForSave(query, options) : "";
  let responseHtml = response
    ? await renderRawNoteHtmlForSave(response, options)
    : "";
  if (queryHtml) {
    queryHtml = injectCitationLinksIntoNoteHtml(
      queryHtml,
      paperContexts,
      quoteCitations,
    );
  }
  if (responseHtml) {
    responseHtml = injectCitationLinksIntoNoteHtml(
      responseHtml,
      paperContexts,
      quoteCitations,
    );
  }
  return wrapAssistantNoteHtml(
    `${responseHtml}${generatedImagesHtml}`,
    queryHtml,
    source,
    timestamp,
    sanitizeText(savedQueryText || "").trim(),
    options.headingLevel,
    query,
  );
}

function renderChatMessageHtmlForNote(
  text: string,
  quoteCitations?: QuoteCitation[],
): string {
  const safeText = buildQuoteExpandedMarkdown(
    {
      markdown: sanitizeText(text || "").trim(),
      quoteCitations,
    },
    { paragraphCitations: "line-labels" },
  );
  if (!safeText) return "";
  // Reuse the same markdown-to-note rendering path as single-response save.
  return renderRawNoteHtml(safeText);
}

async function renderChatMessageHtmlForNoteSave(
  text: string,
  noteId: number | undefined,
  figureRender: NoteFigureRenderOptions | undefined,
  noteSaveOptions: NotePersistenceSaveOptions | undefined,
  quoteCitations?: QuoteCitation[],
  figureCropPaths?: ReadonlySet<string>,
): Promise<string> {
  const safeText = buildQuoteExpandedMarkdown(
    {
      markdown: sanitizeText(text || "").trim(),
      quoteCitations,
    },
    { paragraphCitations: "line-labels" },
  );
  if (!safeText) return "";
  return renderRawNoteHtmlForSave(safeText, {
    noteId,
    figureRender,
    noteSaveOptions,
    figureCropPaths,
  });
}

function normalizeScreenshotImagesForNote(images: unknown): string[] {
  if (!Array.isArray(images)) return [];
  const out: string[] = [];
  for (const raw of images) {
    if (typeof raw !== "string") continue;
    const src = raw.trim();
    if (!src) continue;
    // Persist only embedded image data URLs; blob/object URLs are ephemeral.
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(src)) continue;
    out.push(src);
    if (out.length >= MAX_SELECTED_IMAGES) break;
  }
  return out;
}

function formatScreenshotEmbeddedLabel(count: number): string {
  return `Screenshots (${count}) are embedded below`;
}

function normalizeFileAttachmentsForNote(
  attachments: unknown,
): ChatAttachment[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.filter(
    (entry): entry is ChatAttachment =>
      Boolean(entry) &&
      typeof entry === "object" &&
      (entry as ChatAttachment).category !== "image" &&
      typeof (entry as ChatAttachment).name === "string",
  );
}

function formatFileEmbeddedLabel(files: ChatAttachment[]): string {
  if (!files.length) return "";
  const names = files.map((entry) => entry.name).filter(Boolean);
  return `Files (${names.length}): ${names.join(", ")}`;
}

function formatSelectedTextQuoteMarkdown(
  selectedText: string,
  label = "Selected text",
): string {
  const quoted = selectedText
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${label}:\n${quoted}`;
}

function normalizeSelectedTextsForNote(
  selectedTexts: unknown,
  selectedText: unknown,
  selectedTextSources: unknown,
): Array<{ text: string; source: SelectedTextSource }> {
  const normalizedTexts = (() => {
    if (Array.isArray(selectedTexts)) {
      return selectedTexts
        .map((entry) =>
          sanitizeText(typeof entry === "string" ? entry : "").trim(),
        )
        .filter(Boolean);
    }
    const legacy =
      typeof selectedText === "string" ? sanitizeText(selectedText).trim() : "";
    return legacy ? [legacy] : [];
  })();
  if (!normalizedTexts.length) return [];
  const rawSources = Array.isArray(selectedTextSources)
    ? selectedTextSources
    : [];
  return normalizedTexts.map((text, index) => ({
    text,
    source: normalizeSelectedTextSource(rawSources[index]),
  }));
}

function formatSelectedTextLabel(
  source: SelectedTextSource,
  index: number,
  total: number,
): string {
  if (source === "note") {
    return total === 1 ? "Note context" : `Note context (${index + 1})`;
  }
  if (source === "note-edit") {
    return total === 1 ? "Editing focus" : `Editing focus (${index + 1})`;
  }
  if (source === "sidechat") {
    return total === 1 ? t("Side chat") : `${t("Side chat")} (${index + 1})`;
  }
  if (source === "inlineask") {
    return total === 1 ? t("Inline Ask") : `${t("Inline Ask")} (${index + 1})`;
  }
  if (total === 1) return "Selected text";
  return `Selected text (${index + 1})`;
}

function buildScreenshotImagesHtmlForNote(images: string[]): string {
  if (!images.length) return "";
  const label = formatScreenshotEmbeddedLabel(images.length);
  const blocks = images
    .map((src, index) => {
      const alt = `Screenshot ${index + 1}`;
      return `<p><img src="${escapeNoteHtml(src)}" alt="${escapeNoteHtml(alt)}"/></p>`;
    })
    .join("");
  return `<div><p>${escapeNoteHtml(label)}</p>${blocks}</div>`;
}

function buildFileListHtmlForNote(files: ChatAttachment[]): string {
  if (!files.length) return "";
  const items = files
    .map((entry) => {
      const href = toFileUrl(entry.storedPath);
      const typeText = escapeNoteHtml(
        (entry.mimeType || "application/octet-stream").trim(),
      );
      const sizeText = `${(entry.sizeBytes / 1024 / 1024).toFixed(2)} MB`;
      const escapedName = escapeNoteHtml(entry.name);
      const linkedName = href
        ? `<a href="${escapeNoteHtml(href)}">${escapedName}</a>`
        : `<strong>${escapedName}</strong>`;
      return `<li>${linkedName} (${typeText}, ${escapeNoteHtml(sizeText)})</li>`;
    })
    .join("");
  return `<div><p>${escapeNoteHtml(formatFileEmbeddedLabel(files))}</p><ul>${items}</ul></div>`;
}

async function normalizeHistoryAttachmentsToSharedBlobs(
  history: Message[],
): Promise<Message[]> {
  const cloned: Message[] = [];
  for (const msg of history) {
    const attachments = Array.isArray(msg.attachments)
      ? msg.attachments
      : undefined;
    if (!attachments?.length) {
      cloned.push({ ...msg });
      continue;
    }
    const nextAttachments: ChatAttachment[] = [];
    for (const attachment of attachments) {
      if (
        attachment.category === "image" ||
        !attachment.storedPath ||
        !attachment.storedPath.trim()
      ) {
        nextAttachments.push({ ...attachment });
        continue;
      }
      try {
        const normalizedPath = attachment.storedPath.trim();
        const existingHash = normalizeAttachmentContentHash(
          attachment.contentHash,
        );
        if (existingHash && isManagedBlobPath(normalizedPath)) {
          nextAttachments.push({
            ...attachment,
            contentHash: existingHash,
            storedPath: normalizedPath,
          });
          continue;
        }
        const managedHash = extractManagedBlobHash(normalizedPath);
        if (managedHash) {
          nextAttachments.push({
            ...attachment,
            contentHash: managedHash,
            storedPath: normalizedPath,
          });
          continue;
        }
        const imported = await ensureAttachmentBlobFromPath(
          normalizedPath,
          attachment.name,
        );
        nextAttachments.push({
          ...attachment,
          storedPath: imported.storedPath,
          contentHash: imported.contentHash,
        });
      } catch (err) {
        appLogger.warn("LLM: Failed to normalize note attachment blob", err);
        nextAttachments.push({
          ...attachment,
          storedPath: undefined,
          contentHash: undefined,
        });
      }
    }
    cloned.push({
      ...msg,
      attachments: nextAttachments,
    });
  }
  return cloned;
}

function buildChatHistoryTitle(messages: Message[]): {
  headingHtml: string;
  titleText: string;
} {
  const firstUser = messages.find((msg) => msg.role === "user");
  const { titleHtml } = buildNoteQuestionTitle(firstUser?.text);
  if (!titleHtml) return { headingHtml: "", titleText: "" };
  return {
    headingHtml: `<h1>${titleHtml}</h1>`,
    titleText: decodeNoteHtmlEntities(titleHtml),
  };
}

export function buildChatHistoryNotePayload(messages: Message[]): {
  noteHtml: string;
  noteText: string;
};
export function buildChatHistoryNotePayload(
  messages: Message[],
  options: {
    generatedImageHtmlByMessageIndex?: Map<number, string>;
  },
): {
  noteHtml: string;
  noteText: string;
};
export function buildChatHistoryNotePayload(
  messages: Message[],
  options: {
    generatedImageHtmlByMessageIndex?: Map<number, string>;
  } = {},
): {
  noteHtml: string;
  noteText: string;
} {
  const timestamp = getCurrentLocalTimestamp();
  const textLines: string[] = [];
  const htmlBlocks: string[] = [];
  let lastUserPaperContexts: PaperContextRef[] | undefined;
  for (
    let messageIndex = 0;
    messageIndex < messages.length;
    messageIndex += 1
  ) {
    const msg = messages[messageIndex]!;
    // Strip any skill-added footer from assistant messages so chat-history
    // exports don't end up with "Written by LLM-for-Zotero." repeated for
    // every saved-as-note assistant turn plus the UI wrapper's own footer.
    const quoteDisplay =
      msg.role === "assistant" ? getMessageQuoteDisplay(msg) : null;
    const rawText = quoteDisplay?.markdown || msg.text || "";
    const textPreStripped =
      msg.role === "assistant" ? stripTrailingPluginFooter(rawText) : rawText;
    const text = sanitizeText(textPreStripped).trim();
    const selectedTextContexts = normalizeSelectedTextsForNote(
      msg.selectedTexts,
      msg.selectedText,
      msg.selectedTextSources,
    );
    const screenshotImages = normalizeScreenshotImagesForNote(
      msg.screenshotImages,
    );
    const fileAttachments = normalizeFileAttachmentsForNote(msg.attachments);
    const generatedImages =
      msg.role === "assistant"
        ? normalizeEmbeddableGeneratedImages(msg.generatedImages)
        : [];
    const generatedImageText =
      msg.role === "assistant"
        ? formatGeneratedImagesMarkdownForNote(generatedImages)
        : "";
    const generatedImageHtml =
      msg.role === "assistant"
        ? options.generatedImageHtmlByMessageIndex?.get(messageIndex) || ""
        : "";
    const screenshotCount = screenshotImages.length;
    if (
      !text &&
      !selectedTextContexts.length &&
      !screenshotCount &&
      !fileAttachments.length &&
      !generatedImageText &&
      !generatedImageHtml
    )
      continue;
    let textWithContext = text;
    let htmlTextWithContext = text;
    if (msg.role === "user") {
      const userBlocks: string[] = [];
      const userHtmlBlocks: string[] = [];
      if (selectedTextContexts.length === 1) {
        const entry = selectedTextContexts[0];
        const label = formatSelectedTextLabel(
          entry.source,
          0,
          selectedTextContexts.length,
        );
        userBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
        userHtmlBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
      } else if (selectedTextContexts.length > 1) {
        selectedTextContexts.forEach((entry, index) => {
          const label = formatSelectedTextLabel(
            entry.source,
            index,
            selectedTextContexts.length,
          );
          userBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
          userHtmlBlocks.push(
            formatSelectedTextQuoteMarkdown(entry.text, label),
          );
        });
      }
      if (screenshotCount) {
        userBlocks.push(formatScreenshotEmbeddedLabel(screenshotCount));
      }
      if (fileAttachments.length) {
        userBlocks.push(formatFileEmbeddedLabel(fileAttachments));
      }
      if (text) {
        userBlocks.push(text);
        userHtmlBlocks.push(text);
      }
      textWithContext = userBlocks.join("\n\n");
      htmlTextWithContext = userHtmlBlocks.join("\n\n");
    } else if (generatedImageText) {
      textWithContext = [textWithContext, generatedImageText]
        .filter(Boolean)
        .join("\n\n");
    }
    const speaker =
      msg.role === "user"
        ? "user"
        : sanitizeText(msg.modelName || "").trim() || "model";
    const screenshotHtml =
      msg.role === "user"
        ? buildScreenshotImagesHtmlForNote(screenshotImages)
        : "";
    const fileHtml =
      msg.role === "user" ? buildFileListHtmlForNote(fileAttachments) : "";
    let rendered = renderChatMessageHtmlForNote(
      htmlTextWithContext,
      quoteDisplay?.quoteCitations || undefined,
    );
    // For assistant messages, inject citation links using the preceding
    // user message's paper contexts so citations become clickable in the note.
    if (msg.role === "assistant" && rendered) {
      rendered = injectCitationLinksIntoNoteHtml(
        rendered,
        lastUserPaperContexts,
        quoteDisplay?.quoteCitations,
      );
    }
    const exportedText =
      msg.role === "assistant"
        ? buildQuoteExpandedMarkdown(
            {
              markdown: textWithContext,
              quoteCitations: quoteDisplay?.quoteCitations,
            },
            { paragraphCitations: "line-labels" },
          )
        : textWithContext;
    if (msg.role === "user") {
      lastUserPaperContexts = getMessageCitationPaperContexts(msg);
    }
    if (!rendered && !screenshotHtml && !fileHtml && !generatedImageHtml)
      continue;
    textLines.push(`${speaker}: ${exportedText}`);
    const renderedBlock = rendered ? `<div>${rendered}</div>` : "";
    htmlBlocks.push(
      `<p><strong>${escapeNoteHtml(speaker)}:</strong></p>${renderedBlock}${screenshotHtml}${fileHtml}${generatedImageHtml}`,
    );
  }
  const chatTitle = buildChatHistoryTitle(messages);
  const noteText = [chatTitle.titleText, textLines.join("\n\n")]
    .filter(Boolean)
    .join("\n\n");
  const bodyHtml = htmlBlocks.join("<hr/>");
  return {
    noteText,
    noteHtml: `${chatTitle.headingHtml}<p><strong>Chat history saved at ${escapeNoteHtml(timestamp)}</strong></p><div>${bodyHtml}</div>${NOTE_FOOTER_HTML}`,
  };
}

async function buildChatHistoryNotePayloadForSave(
  messages: Message[],
  options: {
    noteId: number;
    generatedImageHtmlByMessageIndex?: Map<number, string>;
    figureRender?: NoteFigureRenderOptions;
    figureCropPaths?: ReadonlySet<string>;
    noteSaveOptions?: NotePersistenceSaveOptions;
    timestamp?: string;
  },
): Promise<{
  noteHtml: string;
  noteText: string;
}> {
  const timestamp = options.timestamp || getCurrentLocalTimestamp();
  const textLines: string[] = [];
  const htmlBlocks: string[] = [];
  let lastUserPaperContexts: PaperContextRef[] | undefined;
  for (
    let messageIndex = 0;
    messageIndex < messages.length;
    messageIndex += 1
  ) {
    const msg = messages[messageIndex]!;
    const quoteDisplay =
      msg.role === "assistant" ? getMessageQuoteDisplay(msg) : null;
    const rawText = quoteDisplay?.markdown || msg.text || "";
    const textPreStripped =
      msg.role === "assistant" ? stripTrailingPluginFooter(rawText) : rawText;
    const text = sanitizeText(textPreStripped).trim();
    const selectedTextContexts = normalizeSelectedTextsForNote(
      msg.selectedTexts,
      msg.selectedText,
      msg.selectedTextSources,
    );
    const screenshotImages = normalizeScreenshotImagesForNote(
      msg.screenshotImages,
    );
    const fileAttachments = normalizeFileAttachmentsForNote(msg.attachments);
    const generatedImages =
      msg.role === "assistant"
        ? normalizeEmbeddableGeneratedImages(msg.generatedImages)
        : [];
    const generatedImageText =
      msg.role === "assistant"
        ? formatGeneratedImagesMarkdownForNote(generatedImages)
        : "";
    const generatedImageHtml =
      msg.role === "assistant"
        ? options.generatedImageHtmlByMessageIndex?.get(messageIndex) || ""
        : "";
    const screenshotCount = screenshotImages.length;
    if (
      !text &&
      !selectedTextContexts.length &&
      !screenshotCount &&
      !fileAttachments.length &&
      !generatedImageText &&
      !generatedImageHtml
    )
      continue;
    let textWithContext = text;
    let htmlTextWithContext = text;
    if (msg.role === "user") {
      const userBlocks: string[] = [];
      const userHtmlBlocks: string[] = [];
      if (selectedTextContexts.length === 1) {
        const entry = selectedTextContexts[0];
        const label = formatSelectedTextLabel(
          entry.source,
          0,
          selectedTextContexts.length,
        );
        userBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
        userHtmlBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
      } else if (selectedTextContexts.length > 1) {
        selectedTextContexts.forEach((entry, index) => {
          const label = formatSelectedTextLabel(
            entry.source,
            index,
            selectedTextContexts.length,
          );
          userBlocks.push(formatSelectedTextQuoteMarkdown(entry.text, label));
          userHtmlBlocks.push(
            formatSelectedTextQuoteMarkdown(entry.text, label),
          );
        });
      }
      if (screenshotCount) {
        userBlocks.push(formatScreenshotEmbeddedLabel(screenshotCount));
      }
      if (fileAttachments.length) {
        userBlocks.push(formatFileEmbeddedLabel(fileAttachments));
      }
      if (text) {
        userBlocks.push(text);
        userHtmlBlocks.push(text);
      }
      textWithContext = userBlocks.join("\n\n");
      htmlTextWithContext = userHtmlBlocks.join("\n\n");
    } else if (generatedImageText) {
      textWithContext = [textWithContext, generatedImageText]
        .filter(Boolean)
        .join("\n\n");
    }
    const speaker =
      msg.role === "user"
        ? "user"
        : sanitizeText(msg.modelName || "").trim() || "model";
    const screenshotHtml =
      msg.role === "user"
        ? buildScreenshotImagesHtmlForNote(screenshotImages)
        : "";
    const fileHtml =
      msg.role === "user" ? buildFileListHtmlForNote(fileAttachments) : "";
    let rendered = await renderChatMessageHtmlForNoteSave(
      htmlTextWithContext,
      options.noteId,
      options.figureRender,
      options.noteSaveOptions,
      quoteDisplay?.quoteCitations || undefined,
      options.figureCropPaths,
    );
    if (msg.role === "assistant" && rendered) {
      rendered = injectCitationLinksIntoNoteHtml(
        rendered,
        lastUserPaperContexts,
        quoteDisplay?.quoteCitations,
      );
    }
    const exportedText =
      msg.role === "assistant"
        ? buildQuoteExpandedMarkdown(
            {
              markdown: textWithContext,
              quoteCitations: quoteDisplay?.quoteCitations,
            },
            { paragraphCitations: "line-labels" },
          )
        : textWithContext;
    if (msg.role === "user") {
      lastUserPaperContexts = getMessageCitationPaperContexts(msg);
    }
    if (!rendered && !screenshotHtml && !fileHtml && !generatedImageHtml)
      continue;
    textLines.push(`${speaker}: ${exportedText}`);
    const renderedBlock = rendered ? `<div>${rendered}</div>` : "";
    htmlBlocks.push(
      `<p><strong>${escapeNoteHtml(speaker)}:</strong></p>${renderedBlock}${screenshotHtml}${fileHtml}${generatedImageHtml}`,
    );
  }
  const chatTitle = buildChatHistoryTitle(messages);
  const noteText = [chatTitle.titleText, textLines.join("\n\n")]
    .filter(Boolean)
    .join("\n\n");
  const bodyHtml = htmlBlocks.join("<hr/>");
  return {
    noteText,
    noteHtml: `${chatTitle.headingHtml}<p><strong>Chat history saved at ${escapeNoteHtml(timestamp)}</strong></p><div>${bodyHtml}</div>${NOTE_FOOTER_HTML}`,
  };
}

export type AssistantResponseNoteDestination =
  | { kind: "item"; item: Zotero.Item }
  /**
   * `collections` files the new note into Zotero collections. Only standalone
   * notes can be collection members — a note with a parent is a child item,
   * and Zotero collections hold top-level items only — which is why this
   * lives on the standalone variant alone.
   */
  | { kind: "standalone"; libraryID: number; collections?: number[] };

export type AssistantResponseNoteResult = {
  status: "created";
  destination: AssistantResponseNoteDestination["kind"];
  noteId?: number;
  /** Collection ids the note was actually filed into. */
  collections?: number[];
  warnings?: string[];
  createdNoteReceipt?: CreatedZoteroNoteReceipt;
};

export async function createAssistantResponseNote(params: {
  destination: AssistantResponseNoteDestination;
  contentText: string;
  queryText?: string;
  modelName: string;
  paperContexts?: PaperContextRef[];
  quoteCitations?: QuoteCitation[];
  generatedImages?: GeneratedChatImage[];
  figureRender?: NoteFigureRenderOptions;
  /** The figures the answer's `[[figure:ID]]` tokens place. */
  answerFigures?: AnswerFigureIndex;
}): Promise<AssistantResponseNoteResult> {
  let libraryID = 0;
  let parentId: number | undefined;
  if (params.destination.kind === "item") {
    const parentItem = resolveParentItemForNoteTarget(params.destination.item);
    parentId = parentItem?.id;
    if (!parentItem || !parentId) {
      throw new Error("No parent item available for note creation");
    }
    libraryID = parentItem.libraryID;
  } else {
    libraryID = Number.isFinite(params.destination.libraryID)
      ? Math.floor(params.destination.libraryID)
      : 0;
    if (libraryID <= 0) {
      throw new Error("Invalid library ID for standalone note creation");
    }
  }

  const generatedImages = normalizeEmbeddableGeneratedImages(
    params.generatedImages,
  );
  // Figures still being found are waited for: a note cannot redraw.
  const answerFigures = await settleAnswerFigures(
    params.answerFigures || new Map(),
  );
  const contentText = expandAnswerFigureTokens(
    params.contentText,
    answerFigures,
  );
  const figureCropPaths = answerFigureCropPaths(answerFigures);
  const buildHtml = async (
    noteId?: number,
    noteSaveOptions?: NotePersistenceSaveOptions,
    warnings?: string[],
    timestamp?: string,
  ): Promise<string> => {
    const generatedImagesHtml =
      noteId && generatedImages.length
        ? await buildGeneratedImagesHtmlForNote(
            generatedImages,
            noteId,
            undefined,
            noteSaveOptions,
          )
        : "";
    if (noteId && generatedImages.length) {
      const embeddedCount =
        generatedImagesHtml.match(/data-attachment-key=/g)?.length || 0;
      if (embeddedCount < generatedImages.length) {
        warnings?.push(
          `${generatedImages.length - embeddedCount} generated image(s) could not be embedded`,
        );
      }
    }
    const html = await buildAssistantNoteHtmlForSave(
      contentText,
      params.modelName,
      params.paperContexts,
      params.quoteCitations,
      generatedImagesHtml,
      params.queryText,
      {
        noteId,
        figureRender: params.figureRender,
        noteSaveOptions,
        figureCropPaths,
        timestamp,
      },
    );
    const unembeddedFigures = noteId
      ? countUnembeddedFigureCrops(html, figureCropPaths)
      : 0;
    if (unembeddedFigures) {
      warnings?.push(`${unembeddedFigures} figure(s) could not be embedded`);
    }
    if (
      noteId &&
      containsVisualFigures &&
      /(?:Mermaid diagram|SVG figure) could not be saved as an image/i.test(
        html,
      )
    ) {
      warnings?.push("One or more visual figures could not be embedded");
    }
    return html;
  };

  const note = new Zotero.Item("note");
  note.libraryID = libraryID;
  if (parentId) note.parentID = parentId;
  // Collection membership is persisted by the same save as the note body, so
  // there is no window where the note exists outside its target collection.
  const filedCollections: number[] = [];
  if (params.destination.kind === "standalone") {
    for (const collectionId of params.destination.collections || []) {
      if (!Number.isFinite(collectionId) || collectionId <= 0) continue;
      try {
        note.addToCollection(Math.floor(collectionId));
        filedCollections.push(Math.floor(collectionId));
      } catch (error) {
        appLogger.warn(
          `LLM: Could not file response note into collection ${collectionId}`,
          error,
        );
      }
    }
  }
  const containsVisualFigures =
    containsVisualFigureFences(params.queryText || "") ||
    containsVisualFigureFences(contentText || "");
  const initialHtml = await buildHtml();
  const persisted = await createFinalizedZoteroNote({
    note,
    initialHtml,
    finalize: async ({ noteId, saveOptions, createdNoteMetadata }) => {
      const warnings: string[] = [];
      const html = await buildHtml(
        noteId,
        saveOptions,
        warnings,
        formatZoteroDateAddedForNote(createdNoteMetadata?.system?.dateAdded),
      );
      return { html, warnings };
    },
    log: (message, error) => appLogger.warn(message, error),
  });
  const noteId = persisted.noteId;
  if (persisted.warnings.length) {
    appLogger.warn(
      `LLM: Response note ${noteId} saved with warnings:`,
      persisted.warnings,
    );
  }
  if (noteId && noteId > 0) {
    const target =
      params.destination.kind === "item"
        ? `parent ${parentId}`
        : `library ${libraryID}`;
    appLogger.info(`LLM: Created response note ${noteId} for ${target}`);
  } else {
    appLogger.warn(
      "LLM: Warning – response note was saved but could not determine note ID",
    );
  }
  return {
    status: "created",
    destination: params.destination.kind,
    noteId: noteId && noteId > 0 ? noteId : undefined,
    collections: filedCollections.length ? filedCollections : undefined,
    warnings: persisted.warnings.length ? persisted.warnings : undefined,
    ...(persisted.createdNoteReceipt
      ? { createdNoteReceipt: persisted.createdNoteReceipt }
      : {}),
  };
}

export async function createNoteFromAssistantText(
  item: Zotero.Item,
  contentText: string,
  modelName: string,
  paperContexts?: PaperContextRef[],
  options: {
    appendToTrackedNote?: boolean;
    rememberCreatedNote?: boolean;
    quoteCitations?: QuoteCitation[];
    generatedImages?: GeneratedChatImage[];
    queryText?: string;
    figureRender?: NoteFigureRenderOptions;
  } = {},
): Promise<{
  status: "created" | "appended";
  noteId?: number;
  createdNoteReceipt?: CreatedZoteroNoteReceipt;
}> {
  const parentItem = resolveParentItemForNoteTarget(item);
  const parentId = parentItem?.id;
  if (!parentItem || !parentId) {
    throw new Error("No parent item available for note creation");
  }

  // Always render from the plain-text / markdown source via
  // renderMarkdownForNote.  This produces clean HTML that Zotero's
  // ProseMirror note-editor can reliably parse.  (The previous approach
  // of injecting rendered DOM HTML from the bubble was fragile — KaTeX
  // span trees and sanitised classless wrappers were mostly dropped by
  // ProseMirror.)
  const generatedImages = normalizeEmbeddableGeneratedImages(
    options.generatedImages,
  );
  const buildHtml = async (
    noteId?: number,
    headingLevel?: 1 | 2,
  ): Promise<string> => {
    const generatedImagesHtml =
      noteId && generatedImages.length
        ? await buildGeneratedImagesHtmlForNote(generatedImages, noteId)
        : "";
    return buildAssistantNoteHtmlForSave(
      contentText,
      modelName,
      paperContexts,
      options.quoteCitations,
      generatedImagesHtml,
      options.queryText,
      {
        noteId,
        figureRender: options.figureRender,
        headingLevel,
      },
    );
  };

  if (options.appendToTrackedNote) {
    // Try to find an existing tracked note for this parent item.
    // If one exists and is still valid, append the new content to it.
    const existingNote = getTrackedAssistantNoteForParent(parentId);
    if (existingNote) {
      try {
        const html = await buildHtml(existingNote.id, 2);
        const appendedHtml = appendNoteHtml(
          await readNativeNoteHtml(existingNote),
          html,
        );
        // Verified write: a silently lost saveTx (the #327 failure class)
        // throws here, falling through to create a new note instead of
        // reporting a success that never reached the database.
        await persistVerifiedNoteHtml(existingNote, appendedHtml);
        appLogger.info(
          `LLM: Appended to existing note ${existingNote.id} for parent ${parentId}`,
        );
        return { status: "appended", noteId: existingNote.id };
      } catch (appendErr) {
        // If appending fails (e.g. note was deleted externally), fall through
        // to create a new note instead.
        appLogger.debug(
          "LLM: Failed to append to existing note, creating new:",
          appendErr,
        );
        removeAssistantNoteMapEntry(parentId);
      }
    }
  }

  // No existing tracked note (or append failed) – create a brand-new note.
  const result = await createAssistantResponseNote({
    destination: { kind: "item", item },
    contentText,
    queryText: options.queryText,
    modelName,
    paperContexts,
    quoteCitations: options.quoteCitations,
    generatedImages: options.generatedImages,
    figureRender: options.figureRender,
  });
  if (result.noteId && result.noteId > 0) {
    if (options.rememberCreatedNote) {
      rememberAssistantNoteForParent(parentId, result.noteId);
    }
  }
  return {
    status: "created",
    noteId: result.noteId,
    ...(result.createdNoteReceipt
      ? { createdNoteReceipt: result.createdNoteReceipt }
      : {}),
  };
}

export async function createStandaloneNoteFromAssistantText(
  libraryID: number,
  contentText: string,
  modelName: string,
  paperContexts?: PaperContextRef[],
  quoteCitations?: QuoteCitation[],
  generatedImages?: GeneratedChatImage[],
  queryText?: string,
  figureRender?: NoteFigureRenderOptions,
  collections?: number[],
): Promise<{
  status: "created";
  noteId?: number;
  collections?: number[];
  createdNoteReceipt?: CreatedZoteroNoteReceipt;
}> {
  const result = await createAssistantResponseNote({
    destination: { kind: "standalone", libraryID, collections },
    contentText,
    queryText,
    modelName,
    paperContexts,
    quoteCitations,
    generatedImages,
    figureRender,
  });
  // The note id was previously discarded here, which is why no caller could
  // follow up on a note it had just created (issue #374).
  return {
    status: "created",
    noteId: result.noteId,
    collections: result.collections,
    ...(result.createdNoteReceipt
      ? { createdNoteReceipt: result.createdNoteReceipt }
      : {}),
  };
}

async function buildGeneratedImageHtmlByMessageIndex(
  history: Message[],
  noteId: number,
  noteSaveOptions?: NotePersistenceSaveOptions,
): Promise<Map<number, string>> {
  const htmlByIndex = new Map<number, string>();
  if (!noteId || noteId <= 0) return htmlByIndex;
  for (let index = 0; index < history.length; index += 1) {
    const msg = history[index];
    if (msg?.role !== "assistant") continue;
    const generatedImages = normalizeEmbeddableGeneratedImages(
      msg.generatedImages,
    );
    if (!generatedImages.length) continue;
    const html = await buildGeneratedImagesHtmlForNote(
      generatedImages,
      noteId,
      undefined,
      noteSaveOptions,
    );
    if (html) htmlByIndex.set(index, html);
  }
  return htmlByIndex;
}

function chatHistoryContainsVisualFigures(history: Message[]): boolean {
  return history.some((message) => {
    const markdown =
      message.role === "assistant"
        ? getMessageQuoteDisplay(message).markdown
        : message.text || "";
    return containsVisualFigureFences(markdown);
  });
}

function countChatHistoryGeneratedImages(history: Message[]): number {
  return history.reduce(
    (count, message) =>
      count +
      (message.role === "assistant"
        ? normalizeEmbeddableGeneratedImages(message.generatedImages).length
        : 0),
    0,
  );
}

export type ChatHistoryNoteResult = {
  noteId: number;
  warnings?: string[];
  createdNoteReceipt?: CreatedZoteroNoteReceipt;
};

type ChatHistoryNoteLogMessages = {
  savedWithWarnings: (noteId: number) => string;
  attachmentRefsFailed: string;
  attachmentGcFailed: string;
  created: (noteId: number) => string;
};

/**
 * Creates one brand-new note from a chat history. The caller validates its
 * target before this runs, so a rejected target never normalizes attachments.
 */
async function createChatHistoryNote(params: {
  history: Message[];
  figureRender?: NoteFigureRenderOptions;
  answerFigures?: AnswerFigureIndex;
  assignTarget: (note: Zotero.Item) => void;
  logMessages: ChatHistoryNoteLogMessages;
}): Promise<ChatHistoryNoteResult> {
  const { figureRender, logMessages } = params;
  const history = await normalizeHistoryAttachmentsToSharedBlobs(
    params.history,
  );
  const figuresByMessage = await messagesAnswerFigures(
    history,
    params.answerFigures,
  );
  const normalizedHistory = expandWithAnswerFigures(history, figuresByMessage);
  const figureCropPaths = answerFigureCropPaths(
    messagesAnswerFigureIndex(figuresByMessage),
  );
  const containsVisualFigures =
    Boolean(figureRender?.doc) &&
    chatHistoryContainsVisualFigures(normalizedHistory);
  const expectedGeneratedImageCount =
    countChatHistoryGeneratedImages(normalizedHistory);
  const initialPayload = buildChatHistoryNotePayload(normalizedHistory);

  // Chat history export always creates a brand-new note.
  // It does NOT append to the tracked assistant note and does NOT
  // update the tracked note ID, so single-response "Save as note"
  // keeps its own append chain undisturbed.
  const note = new Zotero.Item("note");
  params.assignTarget(note);
  const persisted = await createFinalizedZoteroNote({
    note,
    initialHtml: initialPayload.noteHtml,
    finalize: async ({ noteId, saveOptions, createdNoteMetadata }) => {
      const generatedImageHtmlByMessageIndex =
        await buildGeneratedImageHtmlByMessageIndex(
          normalizedHistory,
          noteId,
          saveOptions,
        );
      const payload = await buildChatHistoryNotePayloadForSave(
        normalizedHistory,
        {
          noteId,
          generatedImageHtmlByMessageIndex,
          figureRender,
          figureCropPaths,
          noteSaveOptions: saveOptions,
          timestamp: formatZoteroDateAddedForNote(
            createdNoteMetadata?.system?.dateAdded,
          ),
        },
      );
      const embeddedGeneratedImageCount = Array.from(
        generatedImageHtmlByMessageIndex.values(),
      ).reduce(
        (count, html) =>
          count + (html.match(/data-attachment-key=/g)?.length || 0),
        0,
      );
      const warnings: string[] = [];
      if (embeddedGeneratedImageCount < expectedGeneratedImageCount) {
        warnings.push(
          `${expectedGeneratedImageCount - embeddedGeneratedImageCount} generated image(s) could not be embedded`,
        );
      }
      if (
        containsVisualFigures &&
        /(?:Mermaid diagram|SVG figure) could not be saved as an image/i.test(
          payload.noteHtml,
        )
      ) {
        warnings.push("One or more visual figures could not be embedded");
      }
      const unembeddedFigures = countUnembeddedFigureCrops(
        payload.noteHtml,
        figureCropPaths,
      );
      if (unembeddedFigures) {
        warnings.push(`${unembeddedFigures} figure(s) could not be embedded`);
      }
      return { html: payload.noteHtml, warnings };
    },
    log: (message, error) => appLogger.warn(message, error),
  });
  const noteId = persisted.noteId;
  if (persisted.warnings.length) {
    appLogger.warn(logMessages.savedWithWarnings(noteId), persisted.warnings);
  }
  const attachmentHashes = messageFileHashes(normalizedHistory);
  try {
    await replaceOwnerAttachmentRefs("note", noteId, attachmentHashes);
  } catch (err) {
    appLogger.warn(logMessages.attachmentRefsFailed, err);
  }
  void collectAndDeleteUnreferencedBlobs(ATTACHMENT_GC_MIN_AGE_MS).catch(
    (err) => {
      appLogger.warn(logMessages.attachmentGcFailed, err);
    },
  );
  appLogger.info(logMessages.created(noteId));
  return {
    noteId,
    warnings: persisted.warnings.length ? persisted.warnings : undefined,
    ...(persisted.createdNoteReceipt
      ? { createdNoteReceipt: persisted.createdNoteReceipt }
      : {}),
  };
}

export async function createNoteFromChatHistory(
  item: Zotero.Item,
  history: Message[],
  options: {
    figureRender?: NoteFigureRenderOptions;
    answerFigures?: AnswerFigureIndex;
  } = {},
): Promise<ChatHistoryNoteResult> {
  const parentItem = resolveParentItemForNoteTarget(item);
  const parentId = parentItem?.id;
  if (!parentItem || !parentId) {
    throw new Error("No parent item available for note creation");
  }
  return createChatHistoryNote({
    history,
    figureRender: options.figureRender,
    answerFigures: options.answerFigures,
    assignTarget: (note) => {
      note.libraryID = parentItem.libraryID;
      note.parentID = parentId;
    },
    logMessages: {
      savedWithWarnings: (noteId) =>
        `LLM: Chat history note ${noteId} saved with warnings:`,
      attachmentRefsFailed: "LLM: Failed to persist note attachment refs",
      attachmentGcFailed: "LLM: Attachment GC after note export failed",
      created: (noteId) =>
        `LLM: Created chat history note ${noteId} for parent ${parentId}`,
    },
  });
}

export async function createStandaloneNoteFromChatHistory(
  libraryID: number,
  history: Message[],
  options: {
    figureRender?: NoteFigureRenderOptions;
    answerFigures?: AnswerFigureIndex;
  } = {},
): Promise<ChatHistoryNoteResult> {
  const normalizedLibraryID = Number.isFinite(libraryID)
    ? Math.floor(libraryID)
    : 0;
  if (normalizedLibraryID <= 0) {
    throw new Error("Invalid library ID for standalone note export");
  }
  return createChatHistoryNote({
    history,
    figureRender: options.figureRender,
    answerFigures: options.answerFigures,
    assignTarget: (note) => {
      note.libraryID = normalizedLibraryID;
    },
    logMessages: {
      savedWithWarnings: (noteId) =>
        `LLM: Standalone chat history note ${noteId} saved with warnings:`,
      attachmentRefsFailed:
        "LLM: Failed to persist standalone note attachment refs",
      attachmentGcFailed:
        "LLM: Attachment GC after standalone note export failed",
      created: (noteId) =>
        `LLM: Created standalone chat history note ${noteId} in library ${normalizedLibraryID}`,
    },
  });
}
