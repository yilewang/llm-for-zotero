import {
  buildQuoteTextIndex,
  findQuoteSourceSpansAllowingLayoutArtifacts,
  normalizeQuoteTextCanonical,
} from "../quotes/quoteTextNormalization";

/** A run of page text that Zotero ends with a paragraph break. */
export type PageTextBlock = {
  start: number;
  end: number;
  /** Zotero dropped a line-break hyphen here: the word continues. */
  hyphenated: boolean;
};

type PageText = { text: string; blocks: PageTextBlock[] };

/** A stretch of one page's text, named as the quote matcher names a span. */
type TextRange = { sourceStart: number; sourceEnd: number };

/** Where a quotation sits on the page it starts on and on the next one. */
type CrossPageQuoteSpan = { left: TextRange; right: TextRange };

/**
 * How much text may come before the second part on its page: a running head,
 * a page number, a short caption. A later paragraph is not a continuation.
 */
const MAX_SKIPPED_BEFORE_CONTINUATION = 500;

/**
 * How much text may lie between the two parts when the first one ends a
 * sentence. Enough for a running head, a page number and a footer.
 */
const MAX_SKIPPED_BETWEEN_SENTENCES = 200;

const SENTENCE_END_PATTERN = /[.!?。！？]["'”’)\]]*$/u;
/** A full stop that closes an abbreviation: the sentence may go on. */
const ABBREVIATION_END_PATTERN =
  /(?:^|[\s(])(?:et al|e\.g|i\.e|cf|vs|[Ff]igs?|[Ee]qs?|Refs?|Sec|No|approx)\.$/u;
/** Text whose first letter is lower case: it goes on with a sentence. */
const SENTENCE_CONTINUES_PATTERN = /^[^\p{L}]*\p{Ll}/u;
const LETTER_PATTERN = /\p{L}/u;

const lettersOnly = (value: string) =>
  normalizeQuoteTextCanonical(value).replace(/[^\p{L}]+/gu, "");

/** The letters of the word touching a page break, or "" when it has none. */
function edgeWord(text: string, side: "first" | "last"): string {
  const words = text.trim().split(/\s+/);
  return lettersOnly(side === "first" ? words[0] : words[words.length - 1]);
}

/**
 * Find a quotation that starts on one page and ends on the next.
 *
 * Zotero lists a page's text in reading order, with captions, running heads
 * and page numbers after or before the body, so the two parts are rarely
 * adjacent in it. A page break still leaves a mark: the first part ends a
 * block of its page and the second begins a block of the next. Each such pair
 * of edges is joined and searched with the matcher single pages use, so every
 * quoted word must be there, in order.
 *
 * Two separate paragraphs quoted as one passage are not a match. So the second
 * part must be near the top of its page's text. When the first part stops
 * mid-sentence, the passage plainly continues, and any captions and notes
 * listed after it are skipped. So too when it stops at an abbreviation
 * ("et al.") and the second part goes on in lower case. When it ends a
 * sentence nothing shows that the passage continues, so only a little text
 * may lie between the parts.
 */
export function findCrossPageQuoteSpans(
  left: PageText,
  right: PageText,
  quote: string,
): CrossPageQuoteSpan[] {
  const quoteLetters = lettersOnly(quote);
  if (!quoteLetters) return [];
  const reach = quote.length * 2 + 400;
  const touchesQuote = (word: string) => !word || quoteLetters.includes(word);
  const leftEdges = left.blocks.filter((block) =>
    touchesQuote(edgeWord(left.text.slice(block.start, block.end), "last")),
  );
  const rightEdges = right.blocks
    .map((block) => ({
      ...block,
      skipped: right.text.slice(0, block.start).trim().length,
      continuesSentence: SENTENCE_CONTINUES_PATTERN.test(
        right.text.slice(block.start, block.end),
      ),
    }))
    .filter(
      (block) =>
        block.skipped <= MAX_SKIPPED_BEFORE_CONTINUATION &&
        touchesQuote(
          edgeWord(right.text.slice(block.start, block.end), "first"),
        ),
    );

  const found = new Map<string, CrossPageQuoteSpan>();
  for (const leftEdge of leftEdges) {
    const windowStart = Math.max(0, leftEdge.end - reach);
    const before = left.text.slice(windowStart, leftEdge.end).trimEnd();
    const endsSentence =
      !leftEdge.hyphenated && SENTENCE_END_PATTERN.test(before);
    const endsAbbreviation = ABBREVIATION_END_PATTERN.test(before);
    const skippedLeft = left.text.slice(leftEdge.end).trim().length;
    for (const rightEdge of rightEdges) {
      if (
        endsSentence &&
        !(endsAbbreviation && rightEdge.continuesSentence) &&
        skippedLeft + rightEdge.skipped > MAX_SKIPPED_BETWEEN_SENTENCES
      )
        continue;
      const after = right.text.slice(rightEdge.start, rightEdge.start + reach);
      const joint = leftEdge.hyphenated ? "" : "\n";
      const seam = before.length + joint.length;
      for (const span of findQuoteSourceSpansAllowingLayoutArtifacts(
        buildQuoteTextIndex(before + joint + after),
        quote,
      )) {
        // A match on one side only is a single-page match, not ours.
        if (
          !LETTER_PATTERN.test(before.slice(span.sourceStart)) ||
          !LETTER_PATTERN.test(
            after.slice(0, Math.max(0, span.sourceEnd - seam)),
          )
        )
          continue;
        const candidate = {
          left: {
            sourceStart: windowStart + span.sourceStart,
            sourceEnd: windowStart + before.length,
          },
          right: {
            sourceStart: rightEdge.start,
            sourceEnd: rightEdge.start + span.sourceEnd - seam,
          },
        };
        // The matcher ignores a stray page number, so a block holding only
        // one also yields a match. Keep the tightest of these.
        const key = `${candidate.left.sourceStart}:${candidate.right.sourceEnd}`;
        const known = found.get(key);
        if (!known || coveredLength(candidate) < coveredLength(known))
          found.set(key, candidate);
      }
    }
  }
  return [...found.values()].sort(
    (a, b) =>
      a.left.sourceStart - b.left.sourceStart ||
      a.right.sourceEnd - b.right.sourceEnd,
  );
}

function coveredLength({ left, right }: CrossPageQuoteSpan): number {
  return (
    left.sourceEnd - left.sourceStart + right.sourceEnd - right.sourceStart
  );
}
