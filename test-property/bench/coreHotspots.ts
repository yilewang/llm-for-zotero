// Reproducible micro-benchmarks for CPU, retrieval, indexing, and rendering hotspots.
// Run with:
//   node --import ./test-property/support/register.mjs --import tsx test-property/bench/coreHotspots.ts
import { performance } from "node:perf_hooks";
import {
  buildChunkIndex,
  scoreChunkBM25,
} from "../../src/services/paperContent/pdfContext";
import {
  tokenizeRetrievalQuery,
  tokenizeRetrievalText,
} from "../../src/services/retrieval/retrievalTokenizer";
import { porterStem } from "../../src/services/retrieval/porterStemmer";
import {
  groupPaperWorks,
  type PaperWorkFacts,
} from "../../src/agent/services/paperWorkIdentity";
import { renderMarkdown } from "../../src/utils/markdown";
import { windowBodyRanges } from "../../src/services/quotes/sentenceSplit";
import { createPropertyTestDb } from "../support/zoteroDb";
import {
  ensureLibraryTextIndexSchema,
  setLibraryTextIndexDbForTests,
} from "../../src/services/libraryTextIndex/db";
import { LibraryTextIndexStore } from "../../src/services/libraryTextIndex/store";
import { searchLibraryTextIndex } from "../../src/services/libraryTextIndex/search";

function bench(name: string, fn: () => unknown, iters = 5): number {
  fn();
  const times: number[] = [];
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const med = times[Math.floor(times.length / 2)];
  console.log(`${name.padEnd(48)} ${med.toFixed(2).padStart(9)} ms`);
  return med;
}

async function benchAsync(
  name: string,
  fn: () => Promise<unknown>,
  iters = 5,
): Promise<number> {
  await fn();
  const times: number[] = [];
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const med = times[Math.floor(times.length / 2)];
  console.log(`${name.padEnd(48)} ${med.toFixed(2).padStart(9)} ms`);
  return med;
}

const words =
  "cortical dynamics working memory primates transformer attention mechanism protein folding statistical significance baseline ablation theorem proof network layer gradient descent representation learning experiment dataset evaluation benchmark".split(
    " ",
  );
const asciiChunks = Array.from({ length: 500 }, (_, c) =>
  Array.from(
    { length: 160 },
    (_, i) => words[(c * 11 + i * 7) % words.length],
  ).join(" "),
);
bench(
  "tokenizeRetrievalText (500 ASCII chunks)",
  () => {
    for (const ch of asciiChunks) tokenizeRetrievalText(ch, { stem: true });
  },
  5,
);

const synthWords = Array.from(
  { length: 5000 },
  (_, i) => `computational${String.fromCharCode(97 + (i % 26))}ization`,
);
bench(
  "porterStem (5,000 calls)",
  () => {
    for (const w of synthWords) porterStem(w);
  },
  5,
);

const sharedDoiPapers: PaperWorkFacts[] = Array.from(
  { length: 300 },
  (_, i) => ({
    itemId: i + 1,
    title: `Proceedings of Neural Systems Conference 2024: Track ${i % 40} Analysis Paper ${i}`,
    firstCreatorLastName: `Author${i % 15}`,
    year: "2024",
    doi: "10.1000/proceedings.2024",
  }),
);
bench(
  "groupPaperWorks (300 shared-DOI papers)",
  () => {
    groupPaperWorks(sharedDoiPapers);
  },
  5,
);

const mathDoc = Array.from(
  { length: 20 },
  (_, i) =>
    `## Section ${i}\nGiven $\\alpha_${i} + \\beta_${i} = \\frac{x^2 + ${i}}{n}$, the expectation satisfies $\\mathbb{E}[X_${i}] \\le \\sqrt{${i + 1}}$.\n\n$$\n\\sum_{k=1}^{n} \\frac{a_k}{k^2} = \\theta_${i}\n$$\n`,
).join("\n");
bench(
  "renderMarkdown (20 math-heavy renders)",
  () => {
    for (let i = 0; i < 20; i++) renderMarkdown(mathDoc);
  },
  5,
);

const redosInput = "![a](/" + " ".repeat(600) + "x";
bench(
  "renderMarkdown (image-space n=600 ReDoS)",
  () => {
    renderMarkdown(redosInput);
  },
  3,
);

const idx = buildChunkIndex(asciiChunks);
const qTerms = tokenizeRetrievalQuery(
  "cortical dynamics transformer attention protein folding theorem proof",
);
bench(
  "scoreChunkBM25 (500 chunks x 20 queries)",
  () => {
    for (let q = 0; q < 20; q++) {
      for (const ch of idx.chunkStats) {
        scoreChunkBM25(
          ch,
          qTerms,
          idx.docFreq,
          idx.chunkStats.length,
          idx.avgChunkLength,
        );
      }
    }
  },
  5,
);

const longDoc = Array.from(
  { length: 100 },
  (_, i) =>
    `Paragraph ${i}. We observed x = 1.2 in No. ${i} trials with $a + b = c$.`,
).join("\n\n");
bench(
  "windowBodyRanges (50 calls on 7KB doc)",
  () => {
    for (let i = 0; i < 50; i++) {
      windowBodyRanges(longDoc, { start: i * 100, end: i * 100 + 400 });
    }
  },
  5,
);

const db = createPropertyTestDb();
setLibraryTextIndexDbForTests(db as never);
await ensureLibraryTextIndexSchema(db as never);
const store = new LibraryTextIndexStore(db as never);
const bigTf: Record<string, number> = Object.create(null);
for (let i = 0; i < 200; i++) bigTf[`term_${i}`] = 1 + (i % 3);
const bigChunks = Array.from({ length: 20 }, (_, c) => {
  const tf: Record<string, number> = Object.create(null);
  for (let i = 0; i < 200; i++) tf[`term_${c}_${i}`] = 1 + (i % 3);
  return {
    chunkIndex: c,
    text: asciiChunks[c],
    tokenCount: 200,
    tf,
    meta: { sectionLabel: "Methods", pageNumber: c + 1 },
  };
});
const stmtsBefore = db.stats.statements;
await benchAsync(
  "libraryTextIndex.upsertDocument (4k terms)",
  async () => {
    await store.upsertDocument({
      attachmentId: 1,
      attachmentKey: "K1",
      libraryID: 1,
      parentItemId: 1,
      title: "Paper 1",
      sourceType: "pdf",
      sourceFingerprint: "fp1",
      sourceMtime: 1,
      sourceSize: 1000,
      chunkerVersion: 1,
      byteEstimate: 5000,
      chunks: bigChunks as never,
    });
  },
  3,
);
const upsertStmts = Math.round((db.stats.statements - stmtsBefore) / 4);
console.log(
  `${"  upsertDocument SQL statements/call".padEnd(48)} ${String(upsertStmts).padStart(9)}`,
);

for (let d = 2; d <= 1000; d++) {
  await store.upsertDocument({
    attachmentId: d,
    attachmentKey: `K${d}`,
    libraryID: 1,
    parentItemId: d,
    title: `Paper ${d}`,
    sourceType: "pdf",
    sourceFingerprint: `fp${d}`,
    sourceMtime: 1,
    sourceSize: 1000,
    chunkerVersion: 1,
    byteEstimate: 500,
    chunks: [
      {
        chunkIndex: 0,
        text: "protein folding dynamics",
        tokenCount: 100,
        tf: { protein: 2, fold: 3, [`doc${d}`]: 1 },
        meta: { sectionLabel: "Results", pageNumber: 1 },
      },
    ] as never,
  });
}
const searchStmtsBefore = db.stats.statements;
await benchAsync(
  "searchLibraryTextIndex (scope 2 of 1000 docs)",
  async () => {
    await searchLibraryTextIndex({
      store,
      queries: ["protein folding"],
      scopeAttachmentIds: [2, 3],
      maxChunks: 10,
      maxChunksPerPaper: 2,
    } as never);
  },
  5,
);
const searchStmts = Math.round((db.stats.statements - searchStmtsBefore) / 6);
console.log(
  `${"  searchLibraryTextIndex SQL stmts/call".padEnd(48)} ${String(searchStmts).padStart(9)}`,
);
void bigTf;
process.exit(0);
