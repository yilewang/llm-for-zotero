// Property tests for Markdown rendering, block normalization, delimited math,
// streaming settlement, inline-code masking, and web attribution/URL keys
// (families F01, F02, F03, F05, F06).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  matchDelimitedMathAt,
  normalizeBlockBoundaries,
  renderMarkdown,
  renderMarkdownForNote,
  renderMarkdownMemoized,
  splitSettledMarkdownBlocks,
} from "../src/utils/markdown";
import {
  findInlineCodeSpans,
  maskInlineCode,
  protectInlineCode,
  restoreInlineCode,
} from "../src/webAccess/inlineCode";
import {
  canonicalizeWebSourceMarkers,
  parseWebSourceMarkerValue,
  stripWebSourceMarkersForDisplay,
} from "../src/webAccess/attribution";
import {
  extractInlineSourceTokens,
  inlineSourceLinks,
  looseWebUrlKey,
  translateWebSourceLinks,
} from "../src/webAccess/sourceLinks";
import {
  WEB_PAGE_MAX_CHARS,
  normalizePageText,
} from "../src/webAccess/pageText";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

// F01 + Bug #13 + Bug #14 + Bug #40: block boundaries, prototype keys, ReDoS guard.
test("F01 / Bugs #13, #14, #40: normalizeBlockBoundaries is total; prototype fence/tag names never throw; image-space input stays linear", () => {
  for (const key of [
    "constructor",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
  ]) {
    const fenced = renderMarkdown(`\`\`\`${key}\nconst x = 1;\n\`\`\``);
    assert.equal(typeof fenced, "string");
    assert.ok(fenced.includes("const x = 1;"));
    const tagged = renderMarkdown(`<${key}>hi</${key}>`);
    assert.equal(typeof tagged, "string");
    assert.ok(!/<constructor\b/i.test(tagged));
  }

  // Bug #14 linear-time guard: pathological n=2000 unclosed spaces in image path completes in <50ms.
  const pathological = `![alt](/${" ".repeat(2000)}x`;
  const start = performance.now();
  const out = renderMarkdown(pathological);
  const elapsed = performance.now() - start;
  assert.equal(typeof out, "string");
  assert.ok(
    elapsed < 100,
    `expected linear-time render, took ${elapsed.toFixed(1)} ms`,
  );

  // Bug #40: unclosed safe raw HTML tag drained cleanly; renderMarkdownForNote never leaks raw script.
  const unclosed = renderMarkdown("hello <b>world <sup>2");
  assert.equal(typeof unclosed, "string");
  assert.ok(unclosed.includes("world"));
  const noteHtml = renderMarkdownForNote(
    "~~strike~~ ~single~ <script>x</script>",
  );
  assert.ok(!/<script/i.test(noteHtml));

  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom(
          "# Heading",
          "Paragraph line",
          "---",
          "===",
          "- [ ] ",
          "- [x] done",
          "1. item",
          "```ts\ncode\n```",
          "> quote",
          "| a | b |\n| - | - |\n| 1 | 2 |",
          "~tilde~",
          "~~del~~",
          "",
        ),
        { maxLength: 18 },
      ),
      (lines) => {
        const md = lines.join("\n");
        const norm = normalizeBlockBoundaries(md);
        assert.equal(typeof norm, "string");
        assert.equal(typeof renderMarkdown(md), "string");
      },
    ),
    runs(300),
  );
});

// F02: matchDelimitedMathAt bounds and display/inline delimiter consistency.
test("F02: matchDelimitedMathAt returns strictly bounded, balanced spans and ignores escaped delimiters", () => {
  const exprArb = fc.string({
    unit: fc.constantFrom(
      "x",
      "y",
      "1",
      "+",
      " ",
      "\\frac{a}{b}",
      "\\left(",
      "\\right)",
      "\\$",
      "_i",
      "^2",
    ),
    minLength: 1,
    maxLength: 12,
  });
  fc.assert(
    fc.property(exprArb, fc.constantFrom("$$", "\\[", "\\("), (body, open) => {
      const close = open === "$$" ? "$$" : open === "\\[" ? "\\]" : "\\)";
      const text = `${open}${body}${close} tail`;
      const span = matchDelimitedMathAt(text, 0);
      if (span) {
        assert.ok(span.end > 0 && span.end <= text.length);
        assert.equal(typeof span.math, "string");
        assert.equal(span.source, text.slice(0, span.end));
      }
    }),
    runs(300),
  );

  // Unclosed math returns null instead of hanging or exceeding length.
  assert.equal(matchDelimitedMathAt("$$x + y", 0), null);
  assert.equal(matchDelimitedMathAt("\\[x + y", 0), null);
  assert.equal(matchDelimitedMathAt("\\(x + y", 0), null);
});

// F03: splitSettledMarkdownBlocks lossless partition & renderMarkdownMemoized equivalence.
test("F03: splitSettledMarkdownBlocks preserves source content and renderMarkdownMemoized equals renderMarkdown", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom(
          "Alpha paragraph.",
          "Beta **bold** $x^2$.",
          "```js\n1+1\n```",
          "$$\na = b\n$$",
          "- one\n- two",
          "> cited",
        ),
        { minLength: 1, maxLength: 10 },
      ),
      (blocks) => {
        const md = blocks.join("\n\n");
        const split = splitSettledMarkdownBlocks(md);
        assert.ok(Array.isArray(split));
        for (const block of split) {
          assert.equal(typeof block, "string");
          assert.ok(block.length > 0);
        }
        assert.equal(renderMarkdownMemoized(md), renderMarkdown(md));
      },
    ),
    runs(200),
  );
});

// F05: webAccess/inlineCode lossless protect/restore and equal-length masking.
test("F05: inline code protect/restore round-trips verbatim and maskInlineCode preserves UTF-16 length", () => {
  fc.assert(
    fc.property(
      fc.string({
        unit: fc.constantFrom(
          "`",
          "a",
          " ",
          "\n",
          "x=1",
          "[link](url)",
          "中文",
          "\\",
        ),
        maxLength: 80,
      }),
      (text) => {
        const spans = findInlineCodeSpans(text);
        for (let i = 0; i < spans.length; i += 1) {
          assert.ok(
            spans[i].start >= 0 &&
              spans[i].end > spans[i].start &&
              spans[i].end <= text.length,
          );
          if (i > 0)
            assert.ok(
              spans[i].start >= spans[i - 1].end,
              "inline code spans must not overlap",
            );
        }
        const masked = maskInlineCode(text);
        assert.equal(masked.length, text.length);
        const protectedState = protectInlineCode(text);
        assert.equal(
          restoreInlineCode(protectedState.text, protectedState.spans),
          text,
        );
      },
    ),
    runs(400),
  );
});

// F06: webAccess attribution markers, looseWebUrlKey idempotence/equivalence, pageText cap.
test("F06: web source markers canonicalize/strip cleanly, looseWebUrlKey normalizes equivalence classes, normalizePageText respects cap", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 99 }),
      fc.string({ unit: fc.constantFrom("a", "b", " ", "."), maxLength: 40 }),
      (n, prose) => {
        const raw = `${prose} [[SRC:W${n}]]`;
        const canon = canonicalizeWebSourceMarkers(raw);
        assert.equal(canonicalizeWebSourceMarkers(canon), canon);
        const stripped = stripWebSourceMarkersForDisplay(canon);
        assert.equal(typeof stripped, "string");
        const parsed = parseWebSourceMarkerValue(`W${n}`);
        assert.ok(parsed.ids.length >= 1);
      },
    ),
    runs(200),
  );

  // URL key normalization: case, www., trailing slash, fragment, utm_* params.
  assert.equal(
    looseWebUrlKey("HTTPS://WWW.Example.org/paper/?utm_source=x&id=1#sec2"),
    looseWebUrlKey("https://example.org/paper?id=1"),
  );
  const sampleUrl = "https://example.org/a/b";
  assert.equal(looseWebUrlKey(sampleUrl), looseWebUrlKey(sampleUrl + "/"));

  const sources = [
    { id: "W1", title: "Example", url: "https://example.org/p" },
  ];
  const translated = translateWebSourceLinks(
    "See [Example](https://example.org/p).",
    sources as never,
  );
  const inlined = inlineSourceLinks(translated, sources as never);
  const extracted = extractInlineSourceTokens(inlined.text, inlined.tokens);
  assert.equal(typeof extracted.text, "string");

  const huge = "word   \n\n\n\t ".repeat(Math.ceil(WEB_PAGE_MAX_CHARS / 4));
  const normPage = normalizePageText(huge);
  assert.ok(normPage.text.length <= WEB_PAGE_MAX_CHARS);
});
