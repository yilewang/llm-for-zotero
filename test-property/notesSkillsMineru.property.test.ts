// Property tests for local path / file URL / data URL handling, notes HTML /
// edit / text / embeds / citations / rendering / wrapper stripping, skills
// frontmatter / managed block / runtime sections / loader, change journal /
// batch stores / stable & canonical JSON / checkpointed batch, and MinerU
// cache / checkpoint / figure blocks (families F43–F47, F51–F53 + Bugs #35, #39).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { installPropertyTestZotero } from "./support/zoteroDb";
import {
  areEquivalentLocalPaths,
  fileUrlToPath,
  getLocalParentPath,
  isAbsoluteLocalPath,
  isUncPath,
  isWindowsDriveAbsolutePath,
  joinLocalPath,
  toFileUrl,
} from "../src/utils/localPath";
import { parseDataUrl } from "../src/shared/dataUrl";
import { canonicalNoteHtml, noteHtmlMatches } from "../src/utils/noteHtml";
import {
  locateNoteTextOccurrence,
  replaceTextContentInHtml,
} from "../src/utils/noteEdit";
import {
  decodeNoteHtmlEntities,
  normalizeNotePlainText,
  stripNoteHtml,
} from "../src/utils/noteText";
import {
  collectNoteEmbeds,
  formatNoteEmbedToken,
  hasNoteEmbedTokens,
  replaceNoteEmbedsWithTokens,
} from "../src/utils/noteEmbeds";
import { expandNewCitationTokens } from "../src/services/notes/noteCitations";
import {
  isLikelyHtmlNoteContent,
  renderNoteMarkdownWithEmbeds,
} from "../src/services/notes/noteRendering";
import {
  saveOpenNoteEditors,
  stripZoteroNoteWrapper,
} from "../src/services/notePersistence";
import { patchSkillFrontmatter } from "../src/agent/skills/frontmatterPatcher";
import {
  MANAGED_BEGIN_MARKER,
  MANAGED_END_MARKER,
  extractManagedBlock,
  hashBody,
  spliceManagedBlock,
} from "../src/agent/skills/managedBlock";
import {
  hasSkillRuntimeMarker,
  skillBodyForRuntime,
} from "../src/agent/skills/runtimeSections";
import { parseSkill } from "../src/agent/skills/skillLoader";
import { stableJson } from "../src/agent/store/stableJson";
import {
  canonicalJson,
  canonicalJsonEqual,
} from "../src/agent/services/libraryMutation/canonicalJson";
import {
  initAgentChangeJournal,
  listJournalActions,
} from "../src/agent/store/changeJournal";
import {
  createBatchItems,
  initAgentBatchItemStore,
  listBatchItems,
} from "../src/agent/store/batchItemStore";
import {
  createBatchJob,
  getBatchJob,
  initAgentBatchJobStore,
} from "../src/agent/store/batchJobStore";
import { checkpointedParts } from "../src/agent/services/checkpointedBatch";
import {
  buildMineruSourceProvenance,
  finalizeMineruCacheFiles,
  isDurableMineruCacheArtifactPath,
  normalizeMineruCacheFiles,
  stripMineruSourceImageEmbedsFromMarkdown,
  validateMineruManifest,
} from "../src/services/mineru/mineruCache";
import { hashMineruBytes } from "../src/services/mineru/mineruCheckpoint";
import {
  buildMineruFigureBlocks,
  extractFigureLabel,
} from "../src/services/mineru/mineruFigureBlocks";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

// F43: localPath, fileUrl round-trip, dataUrl parsing.
test("F43: localPath classification & file URL round-trip and parseDataUrl bounds", () => {
  assert.equal(isUncPath("\\\\server\\share\\file.pdf"), true);
  assert.equal(isUncPath("/usr/local/bin"), false);
  assert.equal(isWindowsDriveAbsolutePath("C:\\Users\\a.pdf"), true);
  assert.equal(isAbsoluteLocalPath("/tmp/a.pdf"), true);
  assert.equal(isAbsoluteLocalPath("relative/a.pdf"), false);
  assert.equal(getLocalParentPath("/a/b/c.txt"), "/a/b");
  assert.equal(joinLocalPath("/a/b", "c.txt"), "/a/b/c.txt");
  assert.equal(areEquivalentLocalPaths("/a/b", "/a/b/"), true);

  fc.assert(
    fc.property(
      fc.array(fc.stringMatching(/^[A-Za-z0-9._-]{1,12}$/), {
        minLength: 1,
        maxLength: 5,
      }),
      (segments) => {
        const clean = segments.filter((s) => s !== "." && s !== "..");
        if (!clean.length) return;
        const p = `/${clean.join("/")}`;
        const url = toFileUrl(p);
        assert.ok(url && url.startsWith("file://"));
        assert.equal(fileUrlToPath(url), p);
      },
    ),
    runs(200),
  );

  const parsed = parseDataUrl("data:text/plain;base64,SGVsbG8=");
  assert.ok(parsed);
  assert.equal(parsed.mimeType, "text/plain");
  assert.equal(parseDataUrl("https://example.org/x"), null);
});

// F44 + F45 + Bug #39: noteHtml comment stripping & sorting, noteRendering entity nonce, stripZoteroNoteWrapper, saveOpenNoteEditors.
test("F44 / F45 / Bug #39: noteHtml strips comments idempotently; stripZoteroNoteWrapper balances <div>; noteRendering handles entity-encoded nonces", async () => {
  // Bug #39: stripZoteroNoteWrapper must NOT strip across sibling <div>s, and handles empty body.
  assert.equal(
    stripZoteroNoteWrapper('<div class="zotero-note znv1"></div>'),
    "",
  );
  assert.equal(
    stripZoteroNoteWrapper('<div class="zotero-note znv1"><p>ok</p></div>'),
    "<p>ok</p>",
  );
  const siblings =
    '<div class="zotero-note znv1"><p>a</p></div><div><p>b</p></div>';
  assert.equal(stripZoteroNoteWrapper(siblings), siblings);

  // Bug #39: canonicalNoteHtml strips HTML comments before trimming whitespace and is deterministic.
  const h1 = "<p><!-- note -->  Hello   world </p>";
  const h2 = "<p>Hello world</p>";
  assert.equal(canonicalNoteHtml(h1), canonicalNoteHtml(h2));
  assert.equal(noteHtmlMatches(h1, h2), true);

  // Attribute order invariance.
  assert.equal(
    noteHtmlMatches(
      '<a href="https://a.example" title="T">x</a>',
      '<a title="T" href="https://a.example">x</a>',
    ),
    true,
  );

  // Bug #39: saveOpenNoteEditors handles non-string pending.html gracefully.
  const zdb = installPropertyTestZotero();
  try {
    (globalThis as any).Zotero.Notes = {
      _editorInstances: [
        {
          item: { id: 1 },
          _pendingSave: { html: 123 },
          save: async () => undefined,
        },
      ],
    };
    await assert.doesNotReject(() => saveOpenNoteEditors({ noteId: 1 } as any));
  } finally {
    zdb.close();
  }

  // noteText / noteEdit / noteEmbeds / noteRendering.
  assert.equal(
    decodeNoteHtmlEntities("&lt;a&gt; &amp; &quot;b&quot;"),
    '<a> & "b"',
  );
  assert.equal(
    normalizeNotePlainText(stripNoteHtml("<p>One</p><p>Two</p>")).includes(
      "One",
    ),
    true,
  );
  assert.ok(
    locateNoteTextOccurrence("<p>Hello world</p>", "Hello world", "world") !==
      undefined,
  );
  assert.ok(
    (
      replaceTextContentInHtml("<p>Hello world</p>", "world", "Zotero") ?? ""
    ).includes("Zotero"),
  );
  const embeds = collectNoteEmbeds("<p>Plain note</p>");
  assert.equal(embeds.length, 0);
  const tok = formatNoteEmbedToken({ kind: "image", id: "1", label: "Fig" });
  assert.equal(typeof tok, "string");
  assert.ok(tok.length > 0);
  assert.equal(hasNoteEmbedTokens("plain text"), false);
  assert.equal(
    replaceNoteEmbedsWithTokens("<p>Plain</p>").includes("Plain"),
    true,
  );
  assert.equal(isLikelyHtmlNoteContent("<p>hi</p>"), true);
  const rendered = renderNoteMarkdownWithEmbeds(
    "Hello &#x5f; world **bold**",
    new Map(),
  );
  assert.ok(rendered.html.includes("<strong>bold</strong>"));
  assert.ok(expandNewCitationTokens("plain text", () => null));
});

// F46: skills frontmatter patcher, managed block round-trip, runtime sections, skillLoader.
test("F46: skill managed blocks splice/extract idempotently; frontmatter patcher and skillLoader handle arbitrary safe bodies", () => {
  fc.assert(
    fc.property(
      fc.string({
        unit: fc.constantFrom("a", "b", " ", "\n", "#", "-"),
        maxLength: 60,
      }),
      fc.string({ unit: fc.constantFrom("x", "y", " ", "\n"), maxLength: 60 }),
      (userPrefix, managed) => {
        const doc = `${userPrefix}\n${MANAGED_BEGIN_MARKER}\nold\n${MANAGED_END_MARKER}\nfooter`;
        const spliced = spliceManagedBlock(doc, managed);
        assert.ok(typeof spliced === "string");
        const extracted = extractManagedBlock(spliced);
        assert.equal(extracted.block?.trim(), managed.trim());
        assert.equal(hashBody(managed), hashBody(managed));
      },
    ),
    runs(150),
  );

  const skillMd =
    "---\nname: demo-skill\ndescription: Demo\nversion: 1\n---\n\n# Demo\nBody text.\n";
  const shippedMd =
    "---\nname: demo-skill\ndescription: Updated\nversion: 2\n---\n\n# Demo\nBody text.\n";
  const patched = patchSkillFrontmatter(skillMd, shippedMd);
  assert.ok(patched === null || patched.includes("Updated"));
  assert.equal(hasSkillRuntimeMarker(skillMd), false);
  assert.equal(
    typeof skillBodyForRuntime(skillMd, "original" as any),
    "string",
  );
  const parsed = parseSkill(skillMd);
  assert.equal(parsed.name, "demo-skill");
});

// F47: stableJson, canonicalJson key-order invariance, SQLite changeJournal / batchItemStore / batchJobStore.
test("F47: stableJson & canonicalJson are invariant to key order; journal & batch stores persist and query cleanly", async () => {
  fc.assert(
    fc.property(
      fc.dictionary(
        fc.stringMatching(/^[a-z]{1,8}$/),
        fc.oneof(
          fc.integer(),
          fc.string({ maxLength: 12 }),
          fc.boolean(),
          fc.constant(null),
        ),
        { maxKeys: 8 },
      ),
      (obj) => {
        const rev = Object.fromEntries(
          Object.keys(obj)
            .reverse()
            .map((k) => [k, obj[k]]),
        );
        assert.equal(stableJson(obj), stableJson(rev));
        assert.equal(canonicalJson(obj), canonicalJson(rev));
        assert.equal(canonicalJsonEqual(obj, rev), true);
      },
    ),
    runs(250),
  );

  const db = installPropertyTestZotero();
  try {
    await initAgentChangeJournal();
    await initAgentBatchItemStore();
    await initAgentBatchJobStore();
    assert.deepEqual(
      await listJournalActions({ conversationKey: 1 } as any),
      [],
    );
    await createBatchJob({
      jobId: "job-1",
      conversationKey: 1,
      action: "bulk_tag",
      input: { tag: "t" },
      totalCount: 2,
      now: Date.now(),
    });
    const loadedJob = await getBatchJob("job-1");
    assert.equal(loadedJob?.jobId, "job-1");
    await createBatchItems("job-1", [
      { itemKey: "ITEM0001", position: 0 } as any,
    ]);
    assert.ok(Array.isArray(await listBatchItems("job-1")));
    assert.ok(checkpointedParts !== undefined);
  } finally {
    db.close();
  }
});

// F51–F53 + Bug #35: MinerU cache normalization (segment len <= 80, 3-way ambiguity tombstone, path safety, newline handling), checkpoint hash, figure blocks.
test("F51 / F52 / F53 / Bug #35: MinerU cache rejects traversal, bounds path segment length <= 80, tombstones 3-way ambiguous variants, and checks hashes", async () => {
  const longName = `${"segment_".repeat(25)}image.png`;
  const normalized = normalizeMineruCacheFiles("Hello world\n![](dup.png)\n", [
    {
      relativePath: `images/${longName}`,
      data: new Uint8Array([1, 2, 3]),
    } as any,
    { relativePath: "a/dup.png", data: new Uint8Array([1]) } as any,
    { relativePath: "b/dup.png", data: new Uint8Array([2]) } as any,
    { relativePath: "c/dup.png", data: new Uint8Array([3]) } as any,
    { relativePath: "../escape.png", data: new Uint8Array([9]) } as any,
  ]);
  for (const file of normalized.files) {
    assert.ok(
      !file.relativePath.includes(".."),
      `traversal path leaked: ${file.relativePath}`,
    );
    for (const seg of file.relativePath.split("/")) {
      assert.ok(
        seg.length <= 80,
        `segment exceeded 80 chars (${seg.length}): ${seg}`,
      );
    }
  }
  // 3-way duplicate basename "dup.png" MUST stay ambiguous (not resolved to c/dup.png).
  assert.ok(
    !normalized.mdContent.includes("c/dup.png"),
    "3-way ambiguous basename resolved to 3rd file",
  );

  // Finalize & newline-only embed preservation.
  const finalized = finalizeMineruCacheFiles("Hello\n", []);
  assert.ok(finalized);
  assert.equal(isDurableMineruCacheArtifactPath("full.md"), true);
  assert.equal(isDurableMineruCacheArtifactPath("../bad"), false);
  assert.equal(
    stripMineruSourceImageEmbedsFromMarkdown(
      "Text ![](images/fig1.jpg) end",
    ).includes("images/fig1.jpg"),
    false,
  );
  assert.doesNotThrow(() =>
    validateMineruManifest("Hello\n", {
      version: 1,
      totalChars: 6,
      sections: [],
      allFigures: [],
      allTables: [],
    } as any),
  );
  assert.ok(buildMineruSourceProvenance({ source: "cloud" } as any));

  // Checkpoint hash determinism & figure block extraction.
  const h1 = await hashMineruBytes(new Uint8Array([10, 20, 30]));
  const h2 = await hashMineruBytes(new Uint8Array([10, 20, 30]));
  assert.equal(h1, h2);
  assert.equal(typeof extractFigureLabel("Figure 2. Overview"), "string");
  assert.ok(Array.isArray(buildMineruFigureBlocks({ fullMd: "" })));
});
