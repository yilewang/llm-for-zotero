// One property per family of past bugs that lives in plain functions. Each
// test names the fix commits it generalises: the old fix pinned one example,
// the property states the rule the example broke and tries it on random input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import {
  buildScopedConversationKey,
  rekeyScopedConversationKey,
} from "../src/shared/conversationScopedKey";
import {
  estimateTextTokens,
  sliceTextToTokenBudget,
} from "../src/utils/modelInputCap";
import {
  buildChunkIndex,
  scoreChunkBM25,
} from "../src/services/paperContent/pdfContext";
import {
  tokenizeRetrievalQuery,
  tokenizeRetrievalText,
} from "../src/services/retrieval/retrievalTokenizer";
import { splitSentences } from "../src/services/quotes/sentenceSplit";
import {
  buildQuoteTextIndex,
  findQuoteSourceSpansAllowingLayoutArtifacts,
  stripPdfTextItemBoundaries,
} from "../src/services/quotes/quoteTextNormalization";
import { normalizeCodexHomePath } from "../src/utils/codexHomePref";
import {
  resolveContextAllocation,
  type OutputRequestPolicy,
} from "../src/utils/outputTokenPolicy";
import {
  groupPaperWorks,
  type PaperWorkFacts,
} from "../src/agent/services/paperWorkIdentity";
import { itemSetSignature } from "../src/agent/store/batchItemStore";
import { renderMarkdown } from "../src/utils/markdown";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// 2950f13a, 710393ef: a rekey replaced the key's digits wherever they
// appeared, so a scope id that happened to contain them was corrupted.
test("rekeying a scoped conversation key changes the key and nothing else", () => {
  const key = fc.integer({ min: 1, max: 2_999_999_999 });
  const part = fc.oneof(
    fc.stringMatching(/^[a-z0-9:_-]{1,24}$/),
    // Scope ids built from the key's own digits are the case that broke.
    key.map(String),
  );
  fc.assert(
    fc.property(
      key,
      key,
      part,
      part,
      fc.boolean(),
      (legacy, target, a, b, embed) => {
        const scope = {
          scopeType: a,
          scopeId: embed ? `${b}:${legacy}:${legacy}` : b,
        };
        assert.equal(
          rekeyScopedConversationKey(
            buildScopedConversationKey(legacy, scope),
            legacy,
            target,
          ),
          buildScopedConversationKey(target, scope),
        );
        assert.equal(
          rekeyScopedConversationKey(String(legacy), legacy, target),
          String(target),
        );
        // A longer key that merely starts with the same digits is another
        // conversation and is left alone.
        const other = buildScopedConversationKey(Number(`${legacy}7`), scope);
        assert.equal(rekeyScopedConversationKey(other, legacy, target), other);
      },
    ),
    runs(2000),
  );
});

// 82361f87, 4661cf30: text was cut at tokens*4 characters, which let Chinese,
// Japanese and Korean text through at two to four times its budget.
test("text cut to a token budget fits it, and one more character would not", () => {
  const text = fc.string({
    unit: fc.constantFrom(
      "a",
      " ",
      "é",
      "中",
      "の",
      "한",
      "，",
      "😀",
      "\n",
      "7",
    ),
    maxLength: 400,
  });
  fc.assert(
    fc.property(text, fc.integer({ min: 0, max: 120 }), (value, budget) => {
      const cut = sliceTextToTokenBudget(value, budget);
      assert.ok(value.startsWith(cut), "the cut is not a prefix");
      assert.ok(estimateTextTokens(cut) <= budget, "the cut is over budget");
      if (cut.length < value.length && budget > 0) {
        assert.ok(
          estimateTextTokens(value.slice(0, cut.length + 1)) > budget ||
            // The estimate rounds up, so a cut may stop a fraction early.
            estimateTextTokens(value.slice(0, cut.length + 4)) > budget,
          "the cut stopped well short of the budget",
        );
      }
    }),
    runs(2000),
  );
});

// 4b107944: a word such as "constructor" read a built-in off the word-count
// object, turned the count into text, and made every score NaN.
test("passage scores are finite numbers whatever words the text contains", () => {
  const word = fc.oneof(
    fc.constantFrom(
      "constructor",
      "__proto__",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "length",
      "neurons",
      "cortex",
      "皮质",
    ),
    fc.stringMatching(/^[a-z]{3,9}$/),
  );
  const passage = fc.array(word, { minLength: 1, maxLength: 30 });
  fc.assert(
    fc.property(
      fc.array(passage, { minLength: 1, maxLength: 8 }),
      fc.array(word, { minLength: 1, maxLength: 4 }),
      (passages, query) => {
        const index = buildChunkIndex(passages.map((words) => words.join(" ")));
        for (const value of Object.values(index.docFreq)) {
          assert.equal(typeof value, "number");
        }
        const terms = tokenizeRetrievalQuery(query.join(" "));
        for (const chunk of index.chunkStats) {
          for (const count of Object.values(chunk.tf)) {
            assert.ok(Number.isInteger(count) && count > 0, `count ${count}`);
          }
          const score = scoreChunkBM25(
            chunk,
            terms,
            index.docFreq,
            index.chunkStats.length,
            index.avgChunkLength,
          );
          assert.ok(Number.isFinite(score) && score >= 0, `score ${score}`);
        }
      },
    ),
    runs(500),
  );
});

// de152831, 7212d8f8, 2dc7eada: a paper stopped being found for words it
// plainly contains, because the paper's text and the query were broken into
// words differently.
test("a passage that contains the query's words is found by each of them", () => {
  const word = fc.oneof(
    fc.constantFrom(
      "δ-opioid",
      "receptor",
      "∆f/f",
      "m/h",
      "β2-adrenergic",
      "p<0.05",
      "IL-6",
      "α",
      "CA1",
      "5-HT",
      "naïve",
      "神经元",
      "re-entrant",
      "cell",
      "excellent",
    ),
    fc.stringMatching(/^[a-z]{3,9}$/),
  );
  fc.assert(
    fc.property(
      fc.array(word, { minLength: 0, maxLength: 12 }),
      fc.array(word, { minLength: 1, maxLength: 3 }),
      fc.array(word, { minLength: 0, maxLength: 12 }),
      (before, query, after) => {
        const text = [...before, ...query, ...after].join(" ");
        const inText = new Set(tokenizeRetrievalText(text, { stem: true }));
        for (const term of tokenizeRetrievalText(query.join(" "), {
          stem: true,
        })) {
          assert.ok(
            inText.has(term),
            `"${term}" from the query is not among the words of "${text}"`,
          );
        }
      },
    ),
    runs(2000),
  );
});

// de152831: "δ-opioid receptor" was indexed as "delta" and "opioid", so a
// search for the receptor's name no longer found the paper.
test("a compound name keeps its own search word wherever it appears", () => {
  const names = [
    "δ-opioid",
    "μ-opioid",
    "β2-adrenergic",
    "α-synuclein",
    "TGF-β",
    "NF-κB",
    "IL-6",
    "5-HT",
    "m/h",
    "Δ9-THC",
  ];
  const filler = fc.oneof(
    fc.stringMatching(/^[a-z]{3,9}$/),
    fc.constantFrom("∇", "∂x", "Δ", "=", "(", ")", "the", "δ", "+"),
  );
  fc.assert(
    fc.property(
      fc.array(filler, { maxLength: 8 }),
      fc.constantFrom(...names),
      fc.array(filler, { maxLength: 8 }),
      (before, name, after) => {
        const tokens = tokenizeRetrievalText(
          [...before, name, ...after].join(" "),
        );
        assert.ok(
          tokens.includes(name.normalize("NFKC").toLowerCase()),
          `"${name}" lost its own word: ${JSON.stringify(tokens)}`,
        );
      },
    ),
    runs(2000),
  );
});

test("breaking text into search words never fails and respects its cap", () => {
  fc.assert(
    fc.property(
      fc.string({ unit: "grapheme", maxLength: 200 }),
      fc.integer({ min: 1, max: 20 }),
      (text, cap) => {
        const first = tokenizeRetrievalText(text, { stem: true });
        assert.deepEqual(tokenizeRetrievalText(text, { stem: true }), first);
        assert.ok(
          tokenizeRetrievalText(text, { maxTokens: cap }).length <= cap,
        );
        for (const token of first) assert.ok(token.length > 0);
      },
    ),
    runs(2000),
  );
});

// ad0f2f06, 537f0980, 081f0538, f0dae9c5: sentence edges moved with each fix
// (abbreviations, closing quotes, citation tokens, formulas). Whatever the
// rule for where a sentence ends, sentences must tile the text.
test("sentences are in order, never overlap, and lose no text", () => {
  const piece = fc.constantFrom(
    "No.",
    "Fig.",
    "et al.",
    "e.g.",
    "3.14",
    "$a . b$",
    "$",
    "。",
    "？",
    "!",
    "?",
    ".",
    '"',
    "”",
    ")",
    "]",
    "[[quote:q1]]",
    "The cortex",
    "increased",
    "\n\n",
    " ",
    "中文",
    "5",
  );
  fc.assert(
    fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
      const text = pieces.join(" ");
      const spans = splitSentences(text);
      let cursor = 0;
      for (const span of spans) {
        assert.ok(span.start >= cursor, "sentences overlap or go backwards");
        assert.equal(text.slice(cursor, span.start).trim(), "", "text lost");
        assert.equal(text.slice(span.start, span.end), span.text);
        assert.ok(span.text.trim() === span.text && span.text.length > 0);
        cursor = span.end;
      }
      assert.equal(text.slice(cursor).trim(), "", "text lost after the end");
    }),
    runs(3000),
  );
});

// 92f2a1f6, cd537e75, b765050d: whether a quote was found in a PDF depended
// on how the PDF happened to cut its text into pieces.
test("a quote is found the same way however the PDF cuts its text into pieces", () => {
  const word = fc.oneof(
    fc.stringMatching(/^[a-z]{2,9}$/),
    fc.constantFrom(
      "0.05",
      "(n=12)",
      "β",
      "x²",
      "co-activation",
      "A1,",
      "end.",
    ),
  );
  fc.assert(
    fc.property(
      fc.array(word, { minLength: 6, maxLength: 40 }),
      fc.nat(),
      fc.integer({ min: 3, max: 8 }),
      fc.array(fc.nat(), { maxLength: 30 }),
      (words, startSeed, length, cuts) => {
        const plain = words.join(" ");
        const start = startSeed % Math.max(1, words.length - length);
        const quote = words.slice(start, start + length).join(" ");
        // Cut marks go between characters, never inside a surrogate pair.
        const marks = new Set(cuts.map((cut) => cut % (plain.length + 1)));
        let cutUp = "";
        for (let i = 0; i <= plain.length; i++) {
          if (marks.has(i)) cutUp += "\u0003";
          if (i < plain.length) cutUp += plain[i];
        }
        const whole = findQuoteSourceSpansAllowingLayoutArtifacts(
          buildQuoteTextIndex(plain),
          quote,
        );
        const pieces = findQuoteSourceSpansAllowingLayoutArtifacts(
          buildQuoteTextIndex(cutUp),
          quote,
        );
        assert.ok(whole.length >= 1, `"${quote}" not found in its own text`);
        assert.deepEqual(
          pieces.map((span) => stripPdfTextItemBoundaries(span.text)),
          whole.map((span) => span.text),
        );
        for (const span of pieces) {
          assert.equal(
            cutUp.slice(span.sourceStart, span.sourceEnd),
            span.text,
            "the reported place does not hold the reported text",
          );
        }
      },
    ),
    runs(1500),
  );
});

// 497fc112: a folder pasted with quotes or a leading ~ was passed on as typed.
test("cleaning a typed Codex folder is stable and ignores surrounding quotes", () => {
  const body = fc.oneof(
    fc.stringMatching(/^[A-Za-z0-9 ._/\\-]{0,30}$/),
    fc.constantFrom(
      "~",
      "~/codex",
      "~\\codex",
      "C:/Users/a b/.codex",
      "/opt/x",
    ),
  );
  const home = () => "/Users/someone";
  fc.assert(
    fc.property(body, fc.constantFrom("", '"', "'"), (path, quote) => {
      const once = normalizeCodexHomePath(`  ${quote}${path}${quote} `, home);
      assert.equal(normalizeCodexHomePath(once, home), once, "not stable");
      if (!/^["']/.test(path.trim())) {
        assert.equal(once, normalizeCodexHomePath(path, home));
      }
    }),
    runs(2000),
  );
});

// 98f0fe28, 7f33147a, 88fc191d: the prompt was planned without holding back
// the room the answer had been promised.
test("the prompt budget and the answer's reserved room always fit the model", () => {
  const policy: fc.Arbitrary<OutputRequestPolicy> = fc.oneof(
    fc.constant({ mode: "omit", source: "auto_provider" } as const),
    fc.constant({ mode: "unlimited", source: "auto_provider" } as const),
    fc.constant({ mode: "runtime_managed", source: "runtime" } as const),
    fc.record({
      mode: fc.constant("numeric" as const),
      tokens: fc.integer({ min: 1, max: 400_000 }),
      source: fc.constantFrom(
        "auto_capability" as const,
        "auto_compatibility" as const,
        "custom" as const,
      ),
    }),
  );
  fc.assert(
    fc.property(
      fc.integer({ min: 16, max: 2_000_000 }),
      policy,
      (window, p) => {
        const a = resolveContextAllocation({
          contextWindow: window,
          policy: p,
        });
        assert.ok(a.usableTokens <= a.contextWindow);
        assert.ok(a.answerReserveTokens >= 1 && a.inputBudgetTokens >= 1);
        assert.ok(
          a.inputBudgetTokens + a.answerReserveTokens <= a.usableTokens,
          "prompt plus reserved answer exceed the usable window",
        );
        // A cap the user chose is held back in full while it is at most a
        // quarter of the usable window.
        if (
          p.mode === "numeric" &&
          p.source === "custom" &&
          p.tokens <= Math.floor(a.usableTokens * 0.25)
        ) {
          assert.equal(a.answerReserveTokens, p.tokens);
        }
      },
    ),
    runs(3000),
  );
});

// 2f697ed0, 0d07677c, c82fe012: different papers were treated as one work.
test("grouping papers into works does not depend on their order and never joins papers with different DOIs and titles", () => {
  const titles = [
    "Cortical dynamics of working memory in primates",
    "Cortical dynamics of working memory in primates: Part I. Theory",
    "Cortical dynamics of working memory in primates: Part II. Experiments",
    "A survey of attention mechanisms in deep networks",
    "Short title",
    "",
  ];
  const paper = (itemId: number): fc.Arbitrary<PaperWorkFacts> =>
    fc.record({
      itemId: fc.constant(itemId),
      title: fc.constantFrom(...titles),
      firstCreatorLastName: fc.constantFrom("Wang", "Smith", ""),
      year: fc.constantFrom("2019", "2020", "2021", "2023", "2025", ""),
      doi: fc.constantFrom("", "10.1/a", "10.1/b", "10.1/A"),
      extra: fc.constantFrom("", "arXiv: 2101.00001v2", "arXiv:2101.00001"),
    });
  const partition = (papers: readonly PaperWorkFacts[]) => {
    const groups = groupPaperWorks(papers);
    const byGroup = new Map<string, number[]>();
    for (const [itemId, group] of groups) {
      byGroup.set(group, [...(byGroup.get(group) || []), itemId]);
    }
    return [...byGroup.values()]
      .map((ids) => ids.sort((x, y) => x - y).join(","))
      .sort();
  };
  fc.assert(
    fc.property(
      fc
        .integer({ min: 1, max: 7 })
        .chain((count) =>
          fc.tuple(...Array.from({ length: count }, (_, i) => paper(i + 1))),
        ),
      fc.nat(),
      (papers, seed) => {
        const groups = groupPaperWorks(papers);
        for (const [itemId, group] of groups) {
          const members = [...groups].filter(([, g]) => g === group);
          assert.ok(members.length >= 2, "a group of one was given an id");
          assert.ok(
            group.endsWith(String(Math.min(...members.map(([id]) => id)))),
            `group ${group} is not named after its lowest item (${itemId})`,
          );
        }
        // Two papers alone, with different DOIs, titles and no arXiv id.
        for (const a of papers) {
          for (const b of papers) {
            if (
              a.itemId < b.itemId &&
              a.doi &&
              b.doi &&
              a.doi.toLowerCase() !== b.doi.toLowerCase() &&
              a.title !== b.title &&
              !a.extra &&
              !b.extra &&
              a.title!.split(":")[0] !== b.title!.split(":")[0]
            ) {
              assert.equal(groupPaperWorks([a, b]).size, 0);
            }
          }
        }
        // "Part I" and "Part II" of one title are two works.
        for (const a of papers) {
          for (const b of papers) {
            if (
              a.itemId < b.itemId &&
              a.title!.includes(": Part") &&
              b.title!.includes(": Part") &&
              a.title !== b.title &&
              !(
                a.doi &&
                b.doi &&
                a.doi.toLowerCase() === b.doi.toLowerCase()
              ) &&
              !(a.extra && b.extra)
            ) {
              assert.equal(
                groupPaperWorks([a, b]).size,
                0,
                "two parts of a series were joined",
              );
            }
          }
        }
        // Permutation invariance holds for all year spans (canonicalized by year, itemId).
        const rotated = papers.map(
          (_, i) => papers[(i + (seed % papers.length)) % papers.length],
        );
        assert.deepEqual(partition(rotated), partition(papers));
        assert.deepEqual(partition([...papers].reverse()), partition(papers));
      },
    ),
    runs(1500),
  );
});

// Fixed: three copies spanning four years now group identically in every input order.
test("three copies spanning four years group identically regardless of order", () => {
  const copy = (itemId: number, year: string): PaperWorkFacts => ({
    itemId,
    title: "Cortical dynamics of working memory in primates",
    firstCreatorLastName: "Wang",
    year,
  });
  const papers = [copy(1, "2019"), copy(2, "2021"), copy(3, "2023")];
  const expected = [...groupPaperWorks(papers).entries()].sort(
    (a, b) => a[0] - b[0],
  );
  assert.deepEqual(expected, [
    [1, "work-1"],
    [2, "work-1"],
  ]);
  for (const perm of [
    [papers[0], papers[2], papers[1]],
    [papers[1], papers[0], papers[2]],
    [papers[1], papers[2], papers[0]],
    [papers[2], papers[0], papers[1]],
    [papers[2], papers[1], papers[0]],
  ]) {
    assert.deepEqual(
      [...groupPaperWorks(perm).entries()].sort((a, b) => a[0] - b[0]),
      expected,
    );
  }
});

// e0306fca: two different sets of items could share one signature.
test("a batch's item signature is the same for any order and different for different sets", () => {
  // Keys with spaces, so that "A B" + "C" and "A" + "B C" are both possible.
  const word = fc.stringMatching(/^[A-Z0-9]{1,4}$/);
  const key = fc
    .array(word, { minLength: 1, maxLength: 3 })
    .map((words) => words.join(" "));
  const set = fc.uniqueArray(key, { minLength: 1, maxLength: 5 });
  const canonical = (keys: string[]) => JSON.stringify([...keys].sort());
  fc.assert(
    fc.property(set, set, fc.nat(), (a, b, seed) => {
      const shuffled = a.map((_, i) => a[(i + (seed % a.length)) % a.length]);
      assert.equal(
        itemSetSignature(shuffled.join(",")),
        itemSetSignature(a.join(",")),
      );
      assert.equal(
        itemSetSignature(a.join(",")) === itemSetSignature(b.join(",")),
        canonical(a) === canonical(b),
      );
      // The same words grouped into keys two different ways.
      const words = a.join(" ").split(" ");
      if (words.length >= 3) {
        const left = [words.slice(0, 2).join(" "), ...words.slice(2)];
        const right = [
          words[0],
          words.slice(1, 3).join(" "),
          ...words.slice(3),
        ];
        if (canonical(left) !== canonical(right)) {
          assert.notEqual(
            itemSetSignature(left.join(",")),
            itemSetSignature(right.join(",")),
          );
        }
      }
    }),
    runs(2000),
  );
});

// e0306fca again: the separator was a raw NUL byte in the source file, which
// made search tools skip the whole file. One more was found this way in
// src/utils/markdown.ts on 2026-12-05.
function walkSourceFiles(root: string, relDir: string, out: string[]): void {
  const absDir = join(root, relDir);
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) walkSourceFiles(root, rel, out);
    else if (
      /\.(ts|tsx|js|mjs|cjs|css|json|md|ftl|xhtml|html)$/.test(entry.name)
    ) {
      out.push(rel);
    }
  }
}

test("no source file contains a raw control byte", () => {
  let files: string[];
  try {
    files = execFileSync("git", ["ls-files", "src", "addon"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .filter((file) =>
        /\.(ts|tsx|js|mjs|cjs|css|json|md|ftl|xhtml|html)$/.test(file),
      );
  } catch {
    // Sandboxed git worktrees whose .git pointer targets a host directory
    // fall back to walking src/ and addon/ directly.
    files = [];
    walkSourceFiles(repoRoot, "src", files);
    walkSourceFiles(repoRoot, "addon", files);
  }
  const bad: string[] = [];
  for (const file of files) {
    const bytes = readFileSync(join(repoRoot, file));
    let line = 1;
    for (const byte of bytes) {
      if (byte === 10) line++;
      else if ((byte < 32 && byte !== 9 && byte !== 13) || byte === 127) {
        bad.push(`${file}:${line} byte ${byte}`);
        break;
      }
    }
  }
  assert.deepEqual(bad, []);
});

// 817c168f, b2b9a260, 1d75bae1, 1759ad8f and about twenty more:
// some mix of dollar signs, equations, lists and tables broke the renderer.
test("turning Markdown into a page never fails and never lets a script through", () => {
  const piece = fc.constantFrom(
    "$",
    "$$",
    "\\[",
    "\\]",
    "\\(",
    "\\)",
    "\\left(",
    "\\right)",
    "\\frac{a}{b}",
    "x^2 + ".repeat(30),
    "\\begin{aligned}",
    "\\end{aligned}",
    "\\\\",
    "&",
    "---",
    "===",
    "# ",
    "1. ",
    "- ",
    "> ",
    "| a | b |",
    "|---|---|",
    "```",
    "`",
    "**",
    "_",
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "[a](javascript:alert(1))",
    "text",
    "costs $5 and $6",
    "\n",
    "\n\n",
    " ",
    "    ",
    "中文",
    "",
  );
  fc.assert(
    fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
      const html = renderMarkdown(pieces.join(""));
      assert.equal(typeof html, "string");
      assert.ok(!/<script/i.test(html), "a script tag reached the page");
      // Attribute values are escaped text; only attribute names count.
      const tags = html.replace(/"[^"]*"/g, '""');
      assert.ok(
        !/<[a-z][^>]*\son\w+\s*=/i.test(tags),
        "an event handler reached the page",
      );
      assert.ok(!/href="\s*javascript:/i.test(html), "a script link");
    }),
    runs(1500),
  );
});
