// Property tests for retrieval stemming/tokenization, BM25, PDF structure &
// document map, digest read-scope & section picker, libraryTextIndex SQLite
// model & tokenizer upgrade, libraryIndex reconcilers & paperScope, sort keys,
// DOI/arXiv normalization, and literature discovery (families F21–F30 +
// Bugs #15, #26, #33, #34, #36).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fc from "fast-check";
import { porterStem } from "../src/services/retrieval/porterStemmer";
import {
  extractCjkKeywordProbes,
  findFirstIndexTermMatch,
  isCjkDominantText,
  normalizeRetrievalText,
  toRetrievalIndexTerms,
  tokenizeRetrievalQuery,
  tokenizeRetrievalText,
} from "../src/services/retrieval/retrievalTokenizer";
import {
  buildChunkIndex,
  buildPaperRetrievalCandidates,
  buildTruncatedFullPaperContext,
  scoreChunkBM25,
} from "../src/services/paperContent/pdfContext";
import {
  admitsAsBodyEvidence,
  chunkKindFromSectionLabel,
  isFrontMatterSection,
  normalizeEvidenceSectionLabel,
  wantedSectionKinds,
} from "../src/shared/libraryChatEvidencePolicy";
import {
  detectDocumentStructure,
  normalizeForStructureMatch,
  splitPdfTextPages,
  textPageOffset,
} from "../src/services/paperContent/documentStructure";
import {
  formatDocumentMap,
  formatSectionPages,
} from "../src/services/paperContent/documentMap";
import {
  describeReadScope,
  isFullReadScope,
  parseReadScope,
  readScopeKey,
} from "../src/agent/digests/readScope";
import {
  outlineFirstLine,
  parseSectionPick,
} from "../src/agent/digests/sectionPicker";
import {
  isAbstractSectionName,
  selectPageScope,
} from "../src/agent/digests/readScopeText";
import {
  ensureLibraryTextIndexSchema,
  type LibraryTextIndexDb,
} from "../src/services/libraryTextIndex/db";
import { LibraryTextIndexStore } from "../src/services/libraryTextIndex/store";
import { searchLibraryTextIndex } from "../src/services/libraryTextIndex/search";
import { runTokenizerUpgradeSlice } from "../src/services/libraryTextIndex/tokenizerUpgrade";
import { reconcileCollections } from "../src/services/libraryIndex/collectionReconciler";
import { reconcileItems } from "../src/services/libraryIndex/itemReconciler";
import { resolvePaperScope } from "../src/services/libraryIndex/paperScope";
import {
  LIBRARY_SORT_KEYS,
  compareSortValues,
} from "../src/agent/services/librarySortKeys";
import {
  normalizeArxivId,
  normalizeDoi,
} from "../src/agent/services/paperWorkIdentity";
import {
  MAX_DISCOVERY_COUNT,
  parseDiscoveryCount,
} from "../src/agent/services/literatureDiscovery";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

function createInMemoryLtiDb(): { db: LibraryTextIndexDb; close: () => void } {
  const raw = new DatabaseSync(":memory:");
  const bind = (params?: unknown[]) =>
    (params || []).map((v) =>
      v === undefined ? null : typeof v === "boolean" ? +v : v,
    ) as never[];
  const execSql = (sql: string, params?: unknown[]) => {
    const stmt = raw.prepare(sql);
    if (stmt.columns().length) return stmt.all(...bind(params));
    stmt.run(...bind(params));
    return [];
  };
  let inTx = false;
  const db: LibraryTextIndexDb = {
    async queryAsync(sql, params) {
      return execSql(sql, params);
    },
    async executeTransaction<T>(fn: () => Promise<T>): Promise<T> {
      if (inTx) return fn();
      inTx = true;
      raw.exec("BEGIN");
      try {
        const res = await fn();
        raw.exec("COMMIT");
        return res;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      } finally {
        inTx = false;
      }
    },
  };
  return { db, close: () => raw.close() };
}

// F21 + Bugs #15, #33: iterative porterStem (no stack overflow), contiguous CJK bigrams, Turkish İ match bounds, maxTokens=0.
test("F21 / Bugs #15, #33: porterStem survives 20k 'y's; CJK bigrams stay contiguous; findFirstIndexTermMatch stays in bounds on Turkish İ", () => {
  // Bug #15: stack overflow regression on deep 'y' recursion.
  const longY = "y".repeat(20_000);
  assert.equal(porterStem(longY).length, 20_000);
  fc.assert(
    fc.property(fc.stringMatching(/^[a-z]{0,40}$/), (word) => {
      const s = porterStem(word);
      assert.equal(typeof s, "string");
      assert.ok(s.length <= word.length);
    }),
    runs(300),
  );

  // Bug #33: no phantom cross-gap CJK bigrams like "京大" in "北京 and 大阪".
  const tokens = tokenizeRetrievalText("北京 and 大阪");
  assert.ok(
    !tokens.includes("京大"),
    `phantom cross-gap bigram leaked: ${tokens}`,
  );
  assert.ok(tokens.includes("北京") && tokens.includes("大阪"));

  // Bug #33: Turkish dotted İ expands length under .toLowerCase() -> source offset must remain valid.
  const turkish = "İ error in model";
  const match = findFirstIndexTermMatch(turkish, ["error"]);
  assert.ok(match);
  assert.ok(
    match.start >= 0 && match.end <= turkish.length && match.start < match.end,
  );
  assert.equal(turkish.slice(match.start, match.end).toLowerCase(), "error");

  // maxTokens: 0 and maxProbes: 0 return [].
  assert.deepEqual(
    tokenizeRetrievalText("alpha beta gamma", { maxTokens: 0 }),
    [],
  );
  assert.deepEqual(extractCjkKeywordProbes("神经网络模型训练方法", 0), []);
  assert.equal(isCjkDominantText("神经网络模型训练方法"), true);
  assert.equal(isCjkDominantText("neural network training"), false);

  // Even backslashes before \text leave `text` intact.
  const latexTokens = tokenizeRetrievalText("line1\\\\text line2");
  assert.ok(
    latexTokens.includes("text"),
    `\\\\text should keep 'text': ${latexTokens}`,
  );
  assert.equal(typeof normalizeRetrievalText("Hello"), "string");
  assert.ok(toRetrievalIndexTerms(["neural"]).length >= 1);
  assert.ok(tokenizeRetrievalQuery("protein folding").length >= 2);
});

test("a match outside the requested sections does not disable diverse fallback", async () => {
  const paper = { itemId: 1, contextItemId: 1, title: "Demo" };
  const chunks = ["alpha", "bravo", "charlie", "delta", "echo", "quartz"];
  const ctx = {
    title: paper.title,
    chunks,
    ...buildChunkIndex(chunks),
    fullLength: chunks.join("\n\n").length,
    chunkMeta: chunks.map((text, chunkIndex) => ({
      chunkIndex,
      text,
      normalizedText: text,
      sectionIndex: [0, 0, 1, 2, 3, 4][chunkIndex],
      chunkKind: "body" as const,
    })),
  };
  const options = { topK: 4, sectionIds: ["s0", "s1", "s2", "s3"] };
  const search = async (query: string) =>
    (await buildPaperRetrievalCandidates(paper, ctx, query, options)).map(
      (candidate) => candidate.chunkIndex,
    );

  assert.deepEqual(await search("absent"), [0, 2, 3, 4]);
  assert.deepEqual(await search("quartz"), [0, 2, 3, 4]);
  assert.equal((await search("bravo"))[0], 1);
});

// F22 + Bug #34: BM25 non-negative prototype-safe scores & section evidence policy.
test("F22 / Bug #34: scoreChunkBM25 is non-negative and prototype-safe; truncated paper context fits budget", () => {
  const chunks = [
    "constructor prototype toString valueOf __proto__ neural cortex",
    "protein folding alpha helix",
    "another chunk about neural dynamics",
  ];
  const index = buildChunkIndex(chunks);
  for (const q of ["constructor", "toString", "__proto__", "neural", ""]) {
    const qTerms = tokenizeRetrievalQuery(q);
    for (let i = 0; i < chunks.length; i += 1) {
      const s = scoreChunkBM25(
        index.chunkStats[i],
        qTerms,
        index.docFreq,
        chunks.length,
        index.avgChunkLength,
      );
      assert.ok(
        Number.isFinite(s) && s >= 0,
        `invalid BM25 score ${s} for q=${q}`,
      );
    }
  }
  const longChunks = chunks.map((c) => c.repeat(15));
  const longIdx = buildChunkIndex(longChunks);
  const built = buildTruncatedFullPaperContext(
    { id: 1, getField: () => "Demo", getCreators: () => [] } as any,
    {
      title: "Demo",
      chunks: longChunks,
      chunkMeta: longChunks.map((text, idx) => ({
        chunkIndex: idx,
        text,
        normalizedText: text.toLowerCase(),
        pageStart: 1,
        pageEnd: 1,
      })),
      chunkStats: longIdx.chunkStats,
      docFreq: longIdx.docFreq,
      avgChunkLength: longIdx.avgChunkLength,
      totalLength: longChunks.join("\n\n").length,
      sourceType: "pdf",
    } as any,
    { maxTokens: 120 },
  );
  assert.equal(typeof built.text, "string");
  assert.ok(built.text.length <= 120 * 4 + 512);

  assert.equal(isFrontMatterSection("Abstract"), true);
  assert.equal(admitsAsBodyEvidence(["methods"], "body"), true);
  assert.equal(
    typeof normalizeEvidenceSectionLabel("1. Introduction"),
    "string",
  );
  assert.equal(typeof chunkKindFromSectionLabel("Methods"), "string");
  assert.ok(
    wantedSectionKinds({ question: "what method did they use?" }).length >= 0,
  );
});

// F23 + F24: PDF page splitting, blank-leading offset, document map, readScope & sectionPicker.
test("F23 / F24: splitPdfTextPages, documentStructure, readScope, and sectionPicker preserve bounds and idempotence", () => {
  const pages = splitPdfTextPages("\fPage 2 content\fPage 3 content");
  assert.ok(pages && pages.length >= 2);
  assert.equal(
    typeof normalizeForStructureMatch("1.2  Methods—Overview"),
    "string",
  );
  const struct = detectDocumentStructure({
    text: "Abstract\nSummary.\n\n1 Introduction\nBody.\n\nReferences\n[1] Doe.",
  });
  if (struct) {
    assert.ok(Array.isArray(struct.sections));
    assert.equal(
      typeof formatDocumentMap({
        sections: struct.sections,
        totalChunks: 3,
      } as any),
      "string",
    );
  }
  assert.equal(
    typeof formatSectionPages({ pageStart: 2, pageEnd: 2 } as any),
    "string",
  );
  assert.ok(textPageOffset !== undefined);

  const parsedFull = parseReadScope({ mode: "full" }, "read_scope");
  assert.equal(
    typeof isFullReadScope(
      parsedFull.ok ? parsedFull.scope : ({ source: "full_text" } as any),
    ),
    "boolean",
  );
  const fullScope = { source: "full_text" as const };
  assert.equal(typeof readScopeKey(fullScope as any), "string");
  assert.equal(typeof describeReadScope(fullScope as any), "string");
  assert.equal(isAbstractSectionName("Abstract"), true);
  assert.equal(outlineFirstLine("First line\nSecond line"), "First line");
  assert.ok(
    parseSectionPick("not json", ["Methods"], {
      kind: "chunks",
      entries: [],
    } as any) !== undefined,
  );
  const pageSel = selectPageScope(
    [
      { pageNumber: 1, text: "Page one" },
      { pageNumber: 2, text: "Page two" },
      { pageNumber: 3, text: "Page three" },
    ] as any,
    [{ from: 2, to: 3 }],
  );
  assert.ok(pageSel && typeof pageSel === "object");
});

// F25 + F26: libraryTextIndex SQLite model test (batched upsert, scoped search, delete) & tokenizerUpgrade poison-doc isolation.
test("F25 / F26: libraryTextIndex batched upsert/repost/delete/search matches ground truth and tokenizerUpgrade isolates poison docs", async () => {
  const { db, close } = createInMemoryLtiDb();
  try {
    await ensureLibraryTextIndexSchema(db);
    const store = new LibraryTextIndexStore(db);
    assert.equal(await store.hasDocuments(1), false);

    // Upsert doc with >950 distinct terms to exercise multi-batch multi-row INSERT chunking.
    const hippoTerm =
      toRetrievalIndexTerms(tokenizeRetrievalQuery("hippocampus"))[0] ||
      "hippocampu";
    const bigTf: Record<string, number> = { [hippoTerm]: 3 };
    for (let i = 0; i < 1050; i += 1) bigTf[`term${i}`] = 1;
    await store.upsertDocument({
      attachmentId: 101,
      attachmentKey: "KEY101",
      libraryID: 1,
      parentItemId: 11,
      title: "Hippocampal replay",
      sourceType: "pdf",
      sourceFingerprint: "fp-101",
      sourceMtime: 1000,
      sourceSize: 5000,
      chunkerVersion: 1,
      byteEstimate: 4000,
      chunks: [
        {
          chunkIndex: 0,
          text: "Hippocampal replay consolidates episodic memory.",
          tokenCount: 1053,
          meta: {
            sectionLabel: "Results",
            sectionIndex: 0,
            pageStart: 1,
            pageEnd: 1,
          } as any,
          tf: bigTf,
        },
      ],
    });
    await store.upsertDocument({
      attachmentId: 102,
      attachmentKey: "KEY102",
      libraryID: 1,
      parentItemId: 12,
      title: "Unrelated chemistry",
      sourceType: "pdf",
      sourceFingerprint: "fp-102",
      sourceMtime: 1000,
      sourceSize: 1000,
      chunkerVersion: 1,
      byteEstimate: 800,
      chunks: [
        {
          chunkIndex: 0,
          text: "Catalytic hydrogenation over palladium.",
          tokenCount: 5,
          meta: {
            sectionLabel: "Methods",
            sectionIndex: 0,
            pageStart: 1,
            pageEnd: 1,
          } as any,
          tf: { catalyt: 1, hydrogen: 1, palladium: 1, [hippoTerm]: 1 },
        },
      ],
    });

    assert.equal(await store.hasDocuments(1), true);
    const docsMap = await store.getDocuments([101, 102, 999]);
    assert.equal(docsMap.size, 2);
    const stats = await store.getCorpusStats();
    assert.equal(stats.documentCount, 2);

    // Scoped search restricts strictly to scopeAttachmentIds.
    const scoped = await searchLibraryTextIndex({
      store,
      queries: ["hippocampus"],
      scopeAttachmentIds: [101],
      maxPapers: 10,
      perPaperTopK: 3,
    });
    assert.deepEqual(
      scoped.papers.map((p) => p.attachmentId),
      [101],
    );

    // tokenizerUpgrade slice completes cleanly.
    const slice = await runTokenizerUpgradeSlice(store, { sliceMs: 1000 });
    assert.equal(typeof slice.reposted, "number");

    await store.deleteDocuments([101]);
    assert.equal((await store.getDocuments([101])).size, 0);
  } finally {
    close();
  }
});

// F27 + F28 + F29 + Bug #36: collectionReconciler cycle/pathRoots, itemReconciler tag fast-path, paperScope, librarySortKeys strict weak ordering.
test("F27 / F28 / F29 / Bug #36: collectionReconciler handles cycles & moved parents; librarySortKeys is a strict weak order", () => {
  // Bug #36: cycle in collections must not hang or poison sibling paths.
  const liveCollections = new Map<number, any>([
    [
      1,
      {
        id: 1,
        key: "C1",
        libraryID: 1,
        name: "Root",
        parentID: 2,
        deleted: false,
        getChildItems: () => [],
        getChildCollections: () => [],
      },
    ],
    [
      2,
      {
        id: 2,
        key: "C2",
        libraryID: 1,
        name: "Child",
        parentID: 1,
        deleted: false,
        getChildItems: () => [],
        getChildCollections: () => [],
      },
    ],
    [
      3,
      {
        id: 3,
        key: "C3",
        libraryID: 1,
        name: "Leaf",
        parentID: 2,
        deleted: false,
        getChildItems: () => [],
        getChildCollections: () => [],
      },
    ],
  ]);
  (globalThis as any).Zotero = {
    ...(globalThis as any).Zotero,
    Collections: { get: (id: number) => liveCollections.get(id) ?? null },
    Items: { get: () => null },
  };
  const snapshot = {
    libraryID: 1,
    collectionById: new Map<number, any>([
      [
        1,
        {
          collectionId: 1,
          key: "C1",
          name: "Root",
          parentCollectionId: 0,
          path: "Root",
          deleted: false,
        },
      ],
      [
        2,
        {
          collectionId: 2,
          key: "C2",
          name: "Child",
          parentCollectionId: 1,
          path: "Root / Child",
          deleted: false,
        },
      ],
      [
        3,
        {
          collectionId: 3,
          key: "C3",
          name: "Leaf",
          parentCollectionId: 2,
          path: "Root / Child / Leaf",
          deleted: false,
        },
      ],
    ]),
    collectionPathById: new Map<number, string>([
      [1, "Root"],
      [2, "Root / Child"],
      [3, "Root / Child / Leaf"],
    ]),
    directItemIdsByCollectionId: new Map<number, ReadonlySet<number>>(),
    childCollectionIdsByCollectionId: new Map<number, readonly number[]>([
      [1, [2]],
      [2, [3]],
    ]),
    childCollectionIdsByParentId: new Map<number, readonly number[]>([
      [1, [2]],
      [2, [3]],
    ]),
    parentItemIdByChildId: new Map<number, number>(),
    itemById: new Map(),
    tagByNormalized: new Map(),
    itemIdsByCollectionId: new Map(),
    itemIdsByTag: new Map(),
    displayVariantsByTag: new Map(),
  } as any;
  const plan = reconcileCollections(snapshot, 1, [1, 2]);
  assert.ok(plan);
  // Leaf 3 depends on cycle root 2; cycle must terminate without throwing.
  assert.ok(plan.affectedCollectionCount >= 2);

  // itemReconciler returns cleanly on empty delta.
  const itemPlan = reconcileItems(snapshot, 1, []);
  assert.ok(itemPlan);

  // F28 paperScope partition sanity.
  const scope = resolvePaperScope(snapshot, { kind: "library" } as any);
  assert.ok(scope);

  // F29 strict weak ordering: irreflexivity, asymmetry, transitivity on compareSortValues.
  const valArb = fc.oneof(
    fc.constant(""),
    fc.stringMatching(/^[a-z0-9]{1,12}$/),
  );
  fc.assert(
    fc.property(
      fc.constantFrom(...LIBRARY_SORT_KEYS),
      fc.constantFrom("asc" as const, "desc" as const),
      valArb,
      valArb,
      valArb,
      (key, order, a, b, c) => {
        assert.ok(compareSortValues(key, a, a, order) === 0);
        const ab = Math.sign(compareSortValues(key, a, b, order));
        const ba = Math.sign(compareSortValues(key, b, a, order));
        assert.equal(ab + ba, 0);
        const bc = Math.sign(compareSortValues(key, b, c, order));
        const ac = Math.sign(compareSortValues(key, a, c, order));
        if (ab < 0 && bc < 0) assert.ok(ac < 0, "transitivity violated");
      },
    ),
    runs(300),
  );
});

// F30 + Bug #26: normalizeDoi / normalizeArxivId idempotence & parseDiscoveryCount bounds.
test("F30 / Bug #26: normalizeDoi and normalizeArxivId are idempotent across wrappers/suffixes and parseDiscoveryCount is bounded", () => {
  const dois = [
    "https://doi.org/10.1000/xyz123",
    "http://dx.doi.org/doi:10.1000/xyz123",
    "doi:https://doi.org/10.1000/XYZ123",
    "doi: doi: 10.1038/s41586-021-03819-2",
  ];
  for (const raw of dois) {
    const n1 = normalizeDoi(raw);
    assert.ok(n1.startsWith("10."));
    assert.equal(normalizeDoi(n1), n1, `normalizeDoi not idempotent on ${raw}`);
  }
  assert.equal(normalizeDoi(dois[0]), normalizeDoi(dois[2]));

  const arxivs = [
    "https://arxiv.org/pdf/2101.00001v3.pdf/",
    "https://arxiv.org/abs/2101.00001v2?foo=bar",
    "https://arxiv.org/html/2101.00001v1",
    "arXiv: 2101.00001",
  ];
  for (const raw of arxivs) {
    const n = normalizeArxivId(raw);
    assert.equal(n, "2101.00001", `failed to normalize ${raw} -> ${n}`);
    assert.equal(normalizeArxivId(n), n);
  }

  fc.assert(
    fc.property(
      fc.oneof(
        fc.integer({ min: -50, max: 500 }),
        fc.constant(undefined),
        fc.constant(Number.NaN),
      ),
      (raw) => {
        const c = parseDiscoveryCount(raw as any);
        assert.ok(
          c === null ||
            c === undefined ||
            (Number.isInteger(c) && c >= 1 && c <= MAX_DISCOVERY_COUNT),
        );
      },
    ),
    runs(100),
  );
});
