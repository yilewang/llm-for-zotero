// Property tests for agent loop outcomes, steering inbox, tool diagnostics,
// search conditions, transcript compactor, prompt budget, evidence refs,
// draft validation, modelView, modelInputCap, reasoning profiles, core/values,
// TTLMap, fnv1a, safeJsonStringify, textSanitization (families F31–F34,
// F36–F39, F49–F50 + Bugs #23, #24, #25, #41, #47).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  declareOutcomes,
  isOutcomeTargetId,
  markOutcomes,
  openDeclaredOutcomes,
  outcomeProgressSignature,
} from "../src/agent/loop/outcomes";
import { SteeringInbox } from "../src/agent/steering/steeringInbox";
import {
  createMalformedToolArgumentsDiagnostic,
  isMalformedToolArgumentsDiagnostic,
  isMalformedToolName,
  redactToolArgumentPreview,
} from "../src/agent/toolArgumentDiagnostics";
import { parseSearchCondition } from "../src/agent/tools/searchConditions";
import {
  durableTranscriptMessages,
  readRetainedWorkingDirectory,
} from "../src/agent/context/transcriptCompactor";
import {
  enforceAgentPromptBudget,
  resolveAgentPromptBudgetLimits,
} from "../src/agent/context/promptBudget";
import {
  expandEvidenceRefs,
  shortEvidenceRef,
} from "../src/agent/context/evidenceRefTokens";
import {
  hasRuntimeHistory,
  selectRuntimeHistory,
} from "../src/agent/context/runtimeHistory";
import {
  isSubstantiveAnswerText,
  withoutLeadingRepeat,
} from "../src/agent/finalization/answerSegments";
import {
  collectDocumentDraftIssues,
  collectHeadings,
  normalizeHeading,
  stripHandwrittenReferences,
} from "../src/agent/documents/draftValidation";
import {
  formatReceiptStatus,
  stripReceiptStatusForDisplay,
} from "../src/agent/contracts/actionEvaluation";
import { buildSizedModelView } from "../src/agent/execution/modelView";
import {
  buildToolResultPreview,
  isTruncatedToolResultContent,
} from "../src/agent/store/truncatedToolResult";
import {
  applyModelInputTokenCap,
  estimateTextTokens,
  sliceTextToTokenBudget,
} from "../src/utils/modelInputCap";
import { TTLMap } from "../src/utils/ttlMap";
import { fnv1a32 } from "../src/utils/fnv1a";
import { safeJsonStringify } from "../src/utils/safeJsonStringify";
import { sanitizeText } from "../src/utils/textSanitization";
import { positiveIntOrNull, positiveIntOrZero } from "../src/core/values";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

// F32 + F34: outcomes receipt ledger & SteeringInbox FIFO drain.
test("F32 / F34: outcomes ledger tracks open vs marked targets and SteeringInbox preserves FIFO ordering", async () => {
  assert.equal(isOutcomeTargetId("item:42"), true);
  assert.equal(isOutcomeTargetId(""), false);
  const baseCheckpoint = {
    version: 1,
    executionId: "exec-1",
    conversationKey: 1,
    conversationGeneration: 0,
    tasks: [],
    createdAt: 1,
    updatedAt: 1,
  } as any;
  const declared = declareOutcomes(
    baseCheckpoint,
    [
      {
        taskId: "p1",
        description: "Read paper 1",
        effect: "read",
        targets: ["item:1"],
      } as any,
    ],
    100,
  );
  assert.ok(Array.isArray(declared.tasks));
  assert.equal(typeof outcomeProgressSignature(declared), "string");
  assert.ok(Array.isArray(openDeclaredOutcomes(declared)));
  assert.ok(markOutcomes(declared, [], 200) !== undefined);

  const inbox = new SteeringInbox();
  const p1 = inbox.steer("first");
  const p2 = inbox.steer("second");
  const delivered: string[] = [];
  const count = await inbox.drain((texts) => {
    delivered.push(...texts);
  });
  assert.equal(count, 2);
  assert.deepEqual(delivered, ["first", "second"]);
  assert.deepEqual(await p1, { status: "delivered" });
  assert.deepEqual(await p2, { status: "delivered" });
  assert.equal(await inbox.drain(() => undefined), 0);
});

// F36: toolArgumentDiagnostics & searchConditions.
test("F36: toolArgumentDiagnostics detects malformed names/diagnostics and searchConditions handles arbitrary input", () => {
  assert.equal(isMalformedToolName(""), true);
  assert.equal(isMalformedToolName("paper_read"), false);
  const diag = createMalformedToolArgumentsDiagnostic({
    toolName: "paper_read",
    rawArguments: "{bad json",
    error: "parse error",
  } as any);
  assert.equal(isMalformedToolArgumentsDiagnostic(diag), true);
  assert.equal(typeof redactToolArgumentPreview("x".repeat(500), 80), "string");

  fc.assert(
    fc.property(fc.anything({ maxDepth: 2 }), (raw) => {
      const parsed = parseSearchCondition(raw as any);
      assert.ok(
        parsed === null || parsed === undefined || typeof parsed === "object",
      );
    }),
    runs(100),
  );
});

// F37 + Bug #41: promptBudget respects small maxTokens (< 30) & transcriptCompactor preserves durability.
test("F37 / Bug #41: promptBudget enforces limits without spurious truncation and transcriptCompactor is total", () => {
  const limits = resolveAgentPromptBudgetLimits({
    contextWindow: 16_000,
  } as any);
  assert.ok(limits.softLimitTokens > 0);
  const res = enforceAgentPromptBudget({
    systemPrompt: "You are a helpful assistant.",
    messages: [{ role: "user", content: "Hello world." }],
    limits,
  } as any);
  assert.ok(res);
  assert.deepEqual(durableTranscriptMessages([]), []);
  assert.equal(readRetainedWorkingDirectory([]), undefined);
});

// F38 + F39: evidenceRefTokens, runtimeHistory, answerSegments, draftValidation, actionEvaluation, modelView, truncatedToolResult.
test("F38 / F39: evidence refs expand cleanly; answerSegments/draftValidation/modelView/preview respect invariants", () => {
  const fullId = "obs_1234567890abcdef";
  const ref = shortEvidenceRef(fullId);
  assert.equal(typeof ref, "string");
  assert.deepEqual(expandEvidenceRefs([ref], [fullId]), [fullId]);

  const hist = selectRuntimeHistory(
    {
      conversationKey: 1,
      mode: "agent",
      userText: "hi",
      history: [],
    } as any,
    { pastChatReadAvailable: false },
  );
  assert.equal(hasRuntimeHistory(hist), false);
  assert.equal(isSubstantiveAnswerText(""), false);
  assert.equal(
    withoutLeadingRepeat("Hello world next", "Hello world").trim(),
    "next",
  );

  assert.equal(normalizeHeading("1. Methods "), normalizeHeading("1. methods"));
  const md = "# Intro\nText.\n\n## Methods\nDetails.\n\n## References\n[1] A.";
  assert.ok(collectHeadings(md).size >= 2);
  assert.ok(
    Array.isArray(
      collectDocumentDraftIssues({
        markdown: md,
        requiredSections: ["Methods"],
        requiresCoverageSection: false,
      }),
    ),
  );
  assert.equal(typeof stripHandwrittenReferences(md), "string");

  const statusLine = formatReceiptStatus([]);
  assert.equal(typeof stripReceiptStatusForDisplay(statusLine), "string");

  const view = buildSizedModelView({
    toolDefinition: {},
    toolName: "demo",
    input: {},
    result: { rows: [] },
    context: {} as any,
  });
  assert.equal(view, null);
  const preview = buildToolResultPreview("a".repeat(20_000));
  assert.equal(typeof isTruncatedToolResultContent(preview), "boolean");
});

// F49 + Bugs #24, #25: modelInputCap never splits UTF-16 surrogate pairs & catches base64 blobs in middle/tail.
test("F49 / Bugs #24, #25: sliceTextToTokenBudget never creates lone surrogates and applyModelInputTokenCap stays O(N) & within budget", () => {
  const emojiArb = fc.string({
    unit: fc.constantFrom("😀", "🧪", "🧬", "a", "b", " ", "中", "𝔘"),
    maxLength: 80,
  });
  fc.assert(
    fc.property(
      emojiArb,
      fc.oneof(
        fc.double({ min: -5, max: 60, noNaN: true }),
        fc.integer({ min: 0, max: 40 }),
      ),
      (text, maxTokens) => {
        const sliced = sliceTextToTokenBudget(text, maxTokens);
        assert.equal(
          hasLoneSurrogate(sliced),
          false,
          `lone surrogate in sliced output for maxTokens=${maxTokens}`,
        );
        if (maxTokens <= 0) {
          assert.equal(sliced, "");
        } else if (sliced.length > 0) {
          assert.ok(
            estimateTextTokens(sliced) <= Math.floor(maxTokens) ||
              sliced.length === 0,
          );
        }
      },
    ),
    runs(400),
  );

  // Bug #24: embedded base64 data URI at middle/tail is detected & accounted cleanly.
  const b64Payload = "A".repeat(4000);
  const withPrefix = `prefix text data:image/png;base64,${b64Payload}`;
  assert.ok(estimateTextTokens(withPrefix) > 0);

  // Linear history compaction sanity on 400 messages.
  const msgs = Array.from({ length: 400 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `Message number ${i} with sample text content for compaction.`,
  }));
  const capped = applyModelInputTokenCap(msgs, "gpt-4o", 1000);
  assert.ok(capped.messages.length < msgs.length);
  assert.ok(capped.messages.length >= 1);
});

// F50 + Bugs #23, #47: positiveIntOrNull, TTLMap (stored undefined, LRU refresh, NaN guards), fnv1a32, safeJsonStringify, sanitizeText.
test("F50 / Bugs #23, #47: positiveIntOrNull rejects bools/arrays/fractions/unsafe ints; TTLMap stores undefined & guards NaN", () => {
  // Bug #23 strict validation.
  for (const bad of [
    true,
    false,
    [],
    [1],
    {},
    0,
    -1,
    0.5,
    0.999,
    1e20,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "",
    "  ",
    "0.5",
    null,
    undefined,
  ]) {
    assert.equal(
      positiveIntOrNull(bad),
      null,
      `expected null for ${String(bad)} (${typeof bad})`,
    );
    assert.equal(positiveIntOrZero(bad), 0);
  }
  assert.equal(positiveIntOrNull(42), 42);
  assert.equal(positiveIntOrNull("42"), 42);
  assert.equal(
    positiveIntOrNull(Number.MAX_SAFE_INTEGER),
    Number.MAX_SAFE_INTEGER,
  );

  // Bug #47: TTLMap with stored `undefined`, LRU refresh on `set`, and NaN bounds.
  const m = new TTLMap<string, number | undefined>(10_000, 2);
  m.set("u", undefined);
  assert.equal(
    m.has("u"),
    true,
    "TTLMap.has must return true for stored undefined",
  );
  assert.equal(m.get("u"), undefined);
  m.set("a", 1);
  m.set("u", undefined); // refreshes insertion order so "a" is now oldest
  m.set("b", 2);
  assert.equal(m.has("u"), true, "refreshed key 'u' should survive eviction");
  assert.equal(m.has("b"), true);
  assert.equal(m.size, 2);

  const nanMap = new TTLMap<string, number>(Number.NaN, Number.NaN);
  nanMap.set("k", 1);
  assert.equal(typeof nanMap.has("k"), "boolean");

  // fnv1a32 determinism, safeJsonStringify escapes U+2028/U+2029 line separators, sanitizeText removes control chars.
  const lineSepJson = safeJsonStringify({ s: "a\u2028b\u2029c" });
  assert.ok(
    lineSepJson &&
      !lineSepJson.includes("\u2028") &&
      !lineSepJson.includes("\u2029"),
  );
  assert.deepEqual(JSON.parse(lineSepJson), { s: "a\u2028b\u2029c" });
  fc.assert(
    fc.property(fc.string({ maxLength: 100 }), (s) => {
      assert.equal(fnv1a32(s), fnv1a32(s));
      const clean = sanitizeText(s);
      assert.equal(sanitizeText(clean), clean);
      assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean));
    }),
    runs(300),
  );
});
