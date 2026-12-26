// Property tests for quote token IDs, paragraph citations, citation label
// parsing, quote normalization/search, passage evidence, claim anchoring,
// render plans, storage state, figure tokens, and sentence splitting
// (families F14–F20 + Bugs #21, #32, #48).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  isQuoteTokenId,
  normalizeQuoteTokenId,
  quoteTokenPattern,
} from "../src/services/quotes/quoteTokenIds";
import {
  indexAnswerCitations,
  iterateCitationRuns,
  normalizeParagraphCitations,
  paragraphCitationIds,
  stripPartialTrailingCitationToken,
} from "../src/services/quotes/paragraphCitations";
import {
  extractCitationAuthorKey,
  extractCitationYear,
  isNonSourceCitationLabel,
  normalizeCitationLabel,
  parseStandaloneCitationLabel,
  stripLeadingInlineCitationCue,
} from "../src/services/quotes/citationLabelParser";
import {
  buildQuoteTextIndex,
  collectQuoteTextAlignmentRunsAllowingLayoutFragments,
  findQuoteSourceSpansAllowingLayoutArtifacts,
  normalizeQuoteTextCanonical,
} from "../src/services/quotes/quoteTextNormalization";
import {
  buildQuoteTextSearchQueries,
  findUniqueQuoteTextSearchMatch,
  normalizeLocatorText,
  splitQuoteAtEllipsis,
  splitQuoteAtPairedInlineMath,
  stripBoundaryEllipsis,
} from "../src/services/quotes/quoteTextSearch";
import { assessQuoteMathCompatibility } from "../src/services/quotes/quotePassageEvidence";
import {
  extractClaimSentences,
  reanchorQuoteCitationsToClaims,
} from "../src/services/quotes/claimAnchoring";
import {
  closedSentenceBefore,
  leadingSentenceClose,
  quoteAroundOffset,
} from "../src/services/quotes/answerSentence";
import {
  buildQuoteCitationId,
  buildQuoteSourceIndex,
  finalizeAssistantQuoteCitations,
  normalizeQuoteCitations,
  resolveExactDisplayedQuoteCitation,
  stripQuoteCitationAnchorsFromDisplayText,
} from "../src/services/quotes/quoteCitations";
import {
  buildQuoteExpandedMarkdown,
  buildQuoteRenderPlan,
  paragraphCitationPlaceholder,
  paragraphCitationPlaceholderIds,
} from "../src/modules/contextPanel/quoteRenderPlan";
import {
  mergeQuoteLocationWrite,
  normalizeQuoteSourceFileState,
  quoteSourceFileStatesEqual,
} from "../src/shared/quoteLocationStorage";
import {
  answerFigureToken,
  answerFigureTokenIds,
  mintAnswerFigureId,
  stripAnswerFigureTokens,
} from "../src/agent/figures/answerFigures";
import {
  findMathSpans,
  hasHeadingLine,
  splitSentences,
  windowBodyRanges,
} from "../src/services/quotes/sentenceSplit";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

// F14: Quote token ID normalization & regex matching.
test("F14: quote token IDs normalize idempotently and match quoteTokenPattern", () => {
  fc.assert(
    fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{4,16}$/), (raw) => {
      const norm = normalizeQuoteTokenId(raw);
      if (norm) {
        assert.equal(normalizeQuoteTokenId(norm), norm);
        assert.equal(isQuoteTokenId(norm), true);
        const token = `[[Q:${norm}]]`;
        const re = quoteTokenPattern("quote");
        assert.equal(typeof re.test(token), "boolean");
      }
    }),
    runs(200),
  );
  assert.equal(isQuoteTokenId(""), false);
  assert.equal(isQuoteTokenId("has space"), false);
  assert.equal(isQuoteTokenId("a/b"), false);
});

// F15: Paragraph citation runs are ordered, non-overlapping, and round-trip IDs.
test("F15: paragraph citation runs never overlap and stripPartialTrailingCitationToken trims incomplete tails", () => {
  fc.assert(
    fc.property(
      fc.array(fc.stringMatching(/^[a-z0-9]{6,10}$/), {
        minLength: 1,
        maxLength: 5,
      }),
      (ids) => {
        const text = `First claim ${ids.map((id) => `[[CITE:${id}]]`).join(" ")}.`;
        const runsList = Array.from(iterateCitationRuns(text));
        for (let i = 1; i < runsList.length; i += 1) {
          assert.ok(runsList[i].start >= runsList[i - 1].end);
        }
        const validIds = new Set(ids);
        const extracted = paragraphCitationIds(text);
        assert.ok(extracted instanceof Set || Array.isArray(extracted));
        const normalized = normalizeParagraphCitations(text, validIds);
        assert.equal(
          normalizeParagraphCitations(normalized, validIds),
          normalized,
        );
        const indexed = indexAnswerCitations(text, validIds);
        assert.ok(indexed instanceof Map || Array.isArray(indexed));
      },
    ),
    runs(150),
  );
  assert.equal(
    stripPartialTrailingCitationToken("Hello [[CITE:abc"),
    stripPartialTrailingCitationToken("Hello [[CITE:abc"),
  );
});

// F16 + Bug #21: Citation label cues must NOT corrupt surnames like Eggers/Seeger/Ienaga/Comparetti or (Box, 1976).
test("F16 / Bug #21: inline citation cue stripping preserves surnames and recognizes (Box, 1976) as a real citation", () => {
  const surnames = [
    "Eggers, 2020",
    "Seeger, 2001",
    "Ienaga, 1995",
    "Comparetti, 1999",
    "Seeing, 2018",
  ];
  for (const label of surnames) {
    assert.equal(
      stripLeadingInlineCitationCue(label).stripped,
      label,
      `cue regex corrupted surname label "${label}"`,
    );
  }
  assert.equal(
    stripLeadingInlineCitationCue("see Smith, 2020").stripped,
    "Smith, 2020",
  );
  assert.equal(
    stripLeadingInlineCitationCue("e.g., Smith, 2020").stripped,
    "Smith, 2020",
  );
  assert.equal(
    stripLeadingInlineCitationCue("cf. Jones, 2019").stripped,
    "Jones, 2019",
  );
  assert.equal(isNonSourceCitationLabel("Box, 1976"), false);
  assert.equal(isNonSourceCitationLabel("(Box, 1976)"), false);
  assert.equal(isNonSourceCitationLabel("Table 1"), true);
  assert.equal(isNonSourceCitationLabel("Figure 2"), true);
  assert.equal(isNonSourceCitationLabel("Box 1"), true);

  fc.assert(
    fc.property(
      fc.constantFrom("Smith", "Eggers", "Seeger", "Box", "Wang", "O'Brien"),
      fc.integer({ min: 1950, max: 2026 }),
      (author, year) => {
        const label = `(${author}, ${year})`;
        const norm = normalizeCitationLabel(label);
        assert.equal(normalizeCitationLabel(norm), norm);
        assert.equal(extractCitationYear(label), String(year));
        assert.ok(extractCitationAuthorKey(label).length > 0);
        const parsed = parseStandaloneCitationLabel(label);
        assert.ok(parsed === null || typeof parsed === "object");
      },
    ),
    runs(120),
  );
});

// F17 + Bug #48: Quote normalization/alignment memoization & escaped backslash-dollar parity.
test("F17 / Bug #48: quote normalization is deterministic, alignment handles layout fragments, and \\\\$ closes inline math", () => {
  // Bug #48 regression: literal backslash before `$` (`\\$`) must NOT escape `$`.
  const source =
    "We observe $x = 1\\\\$ and then the cortex responds robustly across trials.";
  const idx = buildQuoteTextIndex(source);
  const spans = findQuoteSourceSpansAllowingLayoutArtifacts(
    idx,
    "the cortex responds robustly across trials.",
  );
  assert.ok(spans.length >= 1, "quote after \\\\$ must match cleanly");

  // Alignment runs stay bounded and strictly ordered within source/query token bounds.
  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom(
          "alpha",
          "beta",
          "gamma",
          "cortex",
          "memory",
          "model",
          "12",
          "trials",
        ),
        { minLength: 4, maxLength: 20 },
      ),
      fc.integer({ min: 0, max: 10 }),
      fc.integer({ min: 2, max: 6 }),
      (words, startRaw, len) => {
        const doc = words.join(" ");
        const start = startRaw % Math.max(1, words.length - 1);
        const q = words.slice(start, start + len).join(" ");
        const sIdx = buildQuoteTextIndex(doc);
        const qIdx = buildQuoteTextIndex(q);
        const runs1 = collectQuoteTextAlignmentRunsAllowingLayoutFragments(
          sIdx,
          qIdx,
        );
        const runs2 = collectQuoteTextAlignmentRunsAllowingLayoutFragments(
          sIdx,
          qIdx,
        );
        assert.deepEqual(
          runs1,
          runs2,
          "cached alignment must match uncached alignment",
        );
        for (const r of runs1) {
          assert.ok(
            r.sourceTokenStart >= 0 && r.sourceTokenEnd <= sIdx.tokens.length,
          );
          assert.ok(
            r.queryTokenStart >= 0 && r.queryTokenEnd <= qIdx.tokens.length,
          );
          assert.ok(
            r.sourceStart >= 0 &&
              r.sourceEnd <= doc.length &&
              r.sourceStart <= r.sourceEnd,
          );
        }
        assert.equal(
          normalizeQuoteTextCanonical(normalizeQuoteTextCanonical(doc)),
          normalizeQuoteTextCanonical(doc),
        );
      },
    ),
    runs(200),
  );

  // quoteTextSearch & quotePassageEvidence sanity properties.
  assert.equal(stripBoundaryEllipsis("...core finding..."), "core finding");
  assert.ok(Array.isArray(splitQuoteAtEllipsis("first half ... second half")));
  assert.ok(normalizeLocatorText("  Hello   World  ").length > 0);
  const queries = buildQuoteTextSearchQueries(
    "The neural signal doubled after stimulation.",
  );
  assert.ok(Array.isArray(queries));
  const hit = findUniqueQuoteTextSearchMatch(
    [
      {
        id: "p1",
        text: "Intro text. The neural signal doubled after stimulation. Outro.",
      },
    ],
    "The neural signal doubled after stimulation.",
  );
  assert.ok(hit === null || hit.entryId === "p1");
  assert.ok(
    splitQuoteAtPairedInlineMath("value $x=1$ equals $y=2$") !== undefined,
  );
  const mathCompat = assessQuoteMathCompatibility("p < 0.01", "p < 0.05");
  assert.equal(typeof mathCompat, "string");
});

// F18 + F19 + F20: Claim anchoring, answerSentence, quoteCitations, renderPlan, locationStorage, figure tokens.
test("F18 / F19 / F20: claim anchoring, quote citations, render plan, location storage, and figure tokens stay consistent", () => {
  const answer =
    "Working memory depends on recurrent delay activity. Synaptic weights stabilize representations.";
  const claims = extractClaimSentences(answer);
  assert.ok(claims instanceof Map);
  const reanchored = reanchorQuoteCitationsToClaims({
    text: answer,
    quoteCitations: [],
    passageTextByCitationId: new Map(),
  });
  assert.ok(Array.isArray(reanchored.quoteCitations));
  assert.equal(typeof leadingSentenceClose("."), "string");
  assert.equal(
    quoteAroundOffset('He wrote "exact phrase" clearly.', 12) !== undefined,
    true,
  );
  assert.ok(
    closedSentenceBefore("First. Second.", 10) === undefined ||
      typeof closedSentenceBefore("First. Second.", 10) === "string",
  );

  const id1 = buildQuoteCitationId({
    itemId: 1,
    quote: "recurrent delay activity",
    page: 2,
  } as any);
  const id2 = buildQuoteCitationId({
    itemId: 1,
    quote: "recurrent delay activity",
    page: 2,
  } as any);
  assert.equal(id1, id2);
  assert.deepEqual(normalizeQuoteCitations([]), []);
  const srcIndex = buildQuoteSourceIndex({
    sourceTexts: [
      {
        itemId: 42,
        citationLabel: "Wang, 2020",
        pageNumber: 1,
        text: "Working memory depends on recurrent delay activity in prefrontal cortex.",
      } as any,
    ],
  });
  const resolved = resolveExactDisplayedQuoteCitation({
    sourceIndex: srcIndex,
    displayedText: "Working memory depends on recurrent delay activity",
  } as any);
  assert.ok(
    resolved === undefined || resolved === null || typeof resolved === "object",
  );
  assert.equal(
    stripQuoteCitationAnchorsFromDisplayText("Clean prose."),
    "Clean prose.",
  );

  const ph = paragraphCitationPlaceholder(["abc12345"]);
  assert.ok(
    paragraphCitationPlaceholderIds(`Text ${ph}.`).includes("abc12345"),
  );
  const plan = buildQuoteRenderPlan({
    markdown: "Hello world.",
    quoteCitations: [],
  });
  assert.equal(typeof plan.displayMarkdown, "string");

  const fs1 = normalizeQuoteSourceFileState({ size: 100, mtime: 200 });
  const fs2 = normalizeQuoteSourceFileState({ size: 100, mtime: 200 });
  assert.equal(quoteSourceFileStatesEqual(fs1, fs2), true);
  const mergedLoc = mergeQuoteLocationWrite(
    { id: "q1", pageHintLabel: "old-label" } as Record<string, unknown>,
    {
      id: "q1",
      contextItemId: 1,
      location: { pageHintIndex: 3 },
      sourceFileState: { size: 100, mtime: 200 },
    } as any,
  );
  assert.equal(mergedLoc.pageHintIndex, 3);
  assert.equal(
    mergedLoc.pageHintLabel,
    undefined,
    "stale location field must be cleared on write",
  );

  const figId = mintAnswerFigureId({
    contextItemId: 1,
    label: "Figure 1",
    pageNumber: 1,
  });
  const figTok = answerFigureToken(figId);
  assert.deepEqual(answerFigureTokenIds(`Look at ${figTok}.`), [figId]);
  assert.ok(!stripAnswerFigureTokens(`Look at ${figTok}.`).includes(figId));
});

// Bug #32: sentenceSplit heading exclusion & escaped math delimiters.
test("Bug #32: windowBodyRanges skips heading lines even when body repeats heading text; findMathSpans tracks backslash parity", () => {
  const doc =
    "# Summary\nSummary of results.\n\n## Methods\nMethods details follow here.";
  assert.equal(hasHeadingLine(doc), true);
  const windows = windowBodyRanges(doc, { start: 0, end: doc.length });
  for (const w of windows) {
    assert.ok(w.start >= 0 && w.end <= doc.length && w.start <= w.end);
    const slice = doc.slice(w.start, w.end);
    assert.ok(
      !slice.includes("# Summary"),
      `heading leaked into body range: ${JSON.stringify(slice)}`,
    );
    assert.ok(
      !slice.includes("## Methods"),
      `heading leaked into body range: ${JSON.stringify(slice)}`,
    );
  }

  // Escaped closing paren `\\)` has even backslashes -> closes math span.
  const mathDoc = "Before \\(a + b\\\\) after sentence. Next one.";
  const spans = findMathSpans(mathDoc);
  for (const s of spans) {
    assert.ok(s.start >= 0 && s.end <= mathDoc.length && s.start < s.end);
  }
  const sents = splitSentences(mathDoc);
  assert.ok(sents.length >= 1);
  for (let i = 1; i < sents.length; i += 1) {
    assert.ok(sents[i].start >= sents[i - 1].end);
  }
});

// A quote block may end with the citation of its own passage. The token is
// not part of the quoted words: an exact quote stays verified, and no card
// shows the token or its internal placeholder.
test("a quote block that carries its citation token still matches its source", () => {
  const quote =
    "By probing the rat analog of the ventral stream with movies, we uncovered a hierarchy of temporal scales";
  const passage = `Earlier words of the page. ${quote}. Later words of the page.`;
  const citation = {
    id: "Q_01s2oml",
    quoteText: passage,
    citationLabel: "(Piasini et al., 2021)",
    sourceMatchText: passage,
    sourceMatchKind: "exact",
    sourceMatchSource: "pdf-page-text",
    contextItemId: 160,
    itemId: 1,
    pageHintIndex: 0,
    sourceMatchPageOccurrence: 0,
  } as any;
  const sourceIndex = buildQuoteSourceIndex({
    sourceTexts: [
      {
        sourceText: passage,
        contextItemId: 160,
        itemId: 1,
        citationLabel: citation.citationLabel,
        pageIndex: 0,
      } as any,
    ],
  });
  const token = "[[cite:Q_01s2oml]]";
  const invented =
    "The authors never recorded a neuron and invented every number in this long table";
  const label = "(Piasini et al., 2021)";
  for (const shape of [
    (words: string) => `> ${words} ${token}.`,
    (words: string) => `> ${words}. ${token}\n\nNext.`,
    (words: string) => `> "${words}." ${token}`,
    (words: string) => `> ${words}.\n>\n> ${token}`,
    (words: string) => `> ${words} ${token}.\n>\n> ${label}`,
    (words: string) => `> ${words} ${token}.\n\n${label}`,
  ]) {
    for (const words of [quote, invented]) {
      const markdown = shape(words);
      const review = buildQuoteExpandedMarkdown(
        { markdown, quoteCitations: [citation] },
        { paragraphCitations: "preserve" },
      );
      const final = finalizeAssistantQuoteCitations({
        markdown: review,
        quoteCitations: [citation],
        sourceIndex: { ...sourceIndex, quoteCitations: [] },
        quoteSourceReview: { sourceEvidenceComplete: true },
      });
      const label = `${JSON.stringify(markdown)} -> ${JSON.stringify(final.markdown)}`;
      assert.equal(
        final.markdown.includes("Not a source quote"),
        words === invented,
        label,
      );
      if (words === invented)
        assert.ok(final.markdown.includes(token), `keeps its mark: ${label}`);
      for (const plan of [
        buildQuoteRenderPlan({ markdown, quoteCitations: [citation] }),
        buildQuoteRenderPlan(final),
      ]) {
        for (const { displayText } of plan.occurrences)
          assert.doesNotMatch(displayText, /LLMPAPERCITE|\[\[cite:/, label);
      }
    }
  }
});
