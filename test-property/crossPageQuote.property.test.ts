// Quotations that run from one PDF page onto the next: which text around the
// page break is skipped, and which quotations are refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { resolveHighlightInReader } from "../src/services/pdf/pdfAnnotationResolver";

type Block = string | string[];

/** Characters as Zotero's reader lists them: one array of lines per block. */
function pageChars(blocks: Block[]) {
  let y = 700;
  return blocks.flatMap((block) => {
    const lines = typeof block === "string" ? [block] : block;
    return lines.flatMap((line, lineIndex) => {
      y -= 12;
      const chars: Record<string, unknown>[] = [];
      Array.from(line).forEach((c, column) => {
        if (c === " ") {
          chars[chars.length - 1].spaceAfter = true;
          return;
        }
        chars.push({ c, inlineRect: [column * 5, y, column * 5 + 5, y + 10] });
      });
      const last = chars[chars.length - 1];
      last.lineBreakAfter = true;
      if (last.c === "-") last.ignorable = true;
      if (lineIndex === lines.length - 1) last.paragraphBreakAfter = true;
      return chars;
    });
  });
}

/** A reader that keeps only the page it loaded last, as Zotero may. */
function readerWith(pages: Block[][]) {
  const pdfPages: Record<number, unknown> = {};
  const view = {
    _pdfPages: pdfPages,
    async _ensureBasicPageData(pageIndex: number) {
      for (const key of Object.keys(pdfPages))
        if (Number(key) !== pageIndex) delete pdfPages[Number(key)];
      pdfPages[pageIndex] = {
        chars: pageChars(pages[pageIndex]),
        viewBox: [0, 0, 612, 792],
      };
    },
    _getAnnotationFromSelectionRanges: ([range]: any[]) => ({
      text: range.text,
      pageLabel: String(range.pageIndex + 1),
      sortIndex: range.sortIndex,
      position: range.position,
    }),
    _iframeWindow: {
      PDFViewerApplication: {
        pdfDocument: { numPages: pages.length, fingerprints: ["fixture"] },
      },
    },
  };
  return { _internalReader: { _primaryView: view } };
}

const resolve = (pages: Block[][], text: string, pageIndex?: number) =>
  resolveHighlightInReader(readerWith(pages), {
    attachmentId: 1,
    text,
    pageIndex,
  });

const CAPTION =
  "Fig. 1 A long caption that Zotero lists after the body of the page. ".repeat(
    12,
  );
const FIRST = [
  [
    "Causes fall into three groups: changes in the target,",
    "changes in X, and",
  ],
  CAPTION.trim(),
  "J. Feng et al.",
  "2",
];
const SECOND = [
  "3",
  ["changes in the relationship between them.", "Each needs its own check."],
  "MONITORING ALGORITHMS",
];

test("a passage crossing a page break resolves to one part per page", async () => {
  const quote = "changes in X, and changes in the relationship between them.";
  const found = await resolve([FIRST, SECOND], quote);
  assert.equal(found.text, "changes in X, and");
  assert.equal(found.position.pageIndex, 0);
  assert.equal(
    found.continuation?.text,
    "changes in the relationship between them.",
  );
  assert.equal(found.continuation?.position.pageIndex, 1);
  assert.match(found.continuation!.sortIndex, /^00001\|/);
  assert.equal(found.continuation?.position.rects.length, 1);
});

test("pageIndex names the page a crossing passage starts on", async () => {
  const quote = "and changes in the relationship between them.";
  assert.ok((await resolve([FIRST, SECOND], quote, 0)).continuation);
  await assert.rejects(resolve([FIRST, SECOND], quote, 1), /not found/);
});

test("a word divided by the page break is matched whole", async () => {
  const found = await resolve(
    [[["The shift changes the distribu-"]], [["tion of the inputs."]]],
    "changes the distribution of the inputs.",
  );
  assert.equal(found.text, "changes the distribu");
  assert.equal(found.continuation?.text, "tion of the inputs.");
});

test("a passage on one page is never split", async () => {
  const found = await resolve(
    [["Drift is slow."], ["Drift is slow and steady."]],
    "Drift is slow and steady.",
  );
  assert.equal(found.position.pageIndex, 1);
  assert.equal(found.continuation, undefined);
});

test("a changed word is refused", async () => {
  await assert.rejects(
    resolve(
      [FIRST, SECOND],
      "changes in Z, and changes in the relationship between them.",
    ),
    /not found/,
  );
});

test("a later paragraph of the next page is not a continuation", async () => {
  const next = ["changes in the relationship. " + "More text. ".repeat(60)];
  await assert.rejects(
    resolve(
      [FIRST, [next[0].trim(), "A later paragraph starts here."]],
      "changes in X, and A later paragraph starts here.",
    ),
    /not found/,
  );
});

test("after a full stop, only a little text may be skipped", async () => {
  const quote = "The first point ends. The second point begins.";
  const start = "The first point ends.";
  const end = "The second point begins.";
  assert.ok(
    (
      await resolve(
        [
          [start, "7"],
          ["8", end],
        ],
        quote,
      )
    ).continuation,
  );
  await assert.rejects(
    resolve([[start, CAPTION.trim()], [end]], quote),
    /not found/,
  );
  // A lower-case start alone does not show that the sentence goes on.
  await assert.rejects(
    resolve(
      [[start, CAPTION.trim()], ["the second point begins."]],
      "The first point ends. the second point begins.",
    ),
    /not found/,
  );
});

test("an abbreviation at the foot of a page does not end the sentence", async () => {
  const found = await resolve(
    [
      [["The drift was first described by Feng et al."], CAPTION.trim(), "2"],
      ["3", ["in their review of monitoring methods."]],
    ],
    "first described by Feng et al. in their review of monitoring methods.",
  );
  assert.equal(found.text, "first described by Feng et al.");
  assert.equal(
    found.continuation?.text,
    "in their review of monitoring methods.",
  );
});

test("a long search for a missing passage can be interrupted", async () => {
  const pages = Array.from({ length: 40 }, (_, i) => (i % 2 ? SECOND : FIRST));
  let stopped = false;
  // Nothing in the fixture waits, so this runs only if the search pauses.
  setTimeout(() => (stopped = true), 0);
  await assert.rejects(
    resolveHighlightInReader(
      readerWith(pages),
      { attachmentId: 1, text: "changes in Z, and changes in the weather." },
      () => {
        if (stopped) throw new Error("interrupted");
      },
    ),
    /interrupted/,
  );
});

test("a passage that crosses two page breaks alike is ambiguous", async () => {
  await assert.rejects(
    resolve(
      [FIRST, SECOND, FIRST, SECOND],
      "changes in X, and changes in the relationship between them.",
    ),
    /has 2 matches on PDF pages 1, 3/,
  );
});

test("any split of a sentence at a page break is found in full", async () => {
  const words = fc.array(fc.stringMatching(/^[a-z]{3,9}$/), {
    minLength: 4,
    maxLength: 20,
  });
  await fc.assert(
    fc.asyncProperty(words, fc.nat(), async (sentence, seed) => {
      const at = 1 + (seed % (sentence.length - 1));
      const start = sentence.slice(0, at).join(" ");
      const end = sentence.slice(at).join(" ");
      const found = await resolve(
        [
          [start, CAPTION.trim(), "12"],
          ["13", end],
        ],
        `${start} ${end}`,
      );
      assert.equal(found.text, start);
      assert.equal(found.continuation?.text, end);
    }),
    { numRuns: 200 },
  );
});
