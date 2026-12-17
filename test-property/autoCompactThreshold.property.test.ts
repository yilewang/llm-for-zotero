// Property tests for the /autocompact setting: what the user types, how it
// is stored, and the prompt size it turns into for a model.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  DEFAULT_SHARE_OF_INPUT_BUDGET,
  MAX_PERCENT,
  MAX_SHARE_OF_INPUT_BUDGET,
  MIN_PERCENT,
  deserializeAutoCompactThreshold,
  parseAutoCompactArgument,
  resolveCompactTrigger,
  serializeAutoCompactThreshold,
  type AutoCompactThreshold,
} from "../src/agent/context/autoCompactThreshold";
import {
  recentTailTokens,
  summaryOutputTokens,
} from "../src/agent/context/conversationCompaction";

const threshold: fc.Arbitrary<AutoCompactThreshold> = fc.oneof(
  fc.constant({ kind: "default" } as const),
  fc.constant({ kind: "off" } as const),
  fc
    .integer({ min: MIN_PERCENT, max: MAX_PERCENT })
    .map((percent) => ({ kind: "percent", percent }) as const),
  fc
    .integer({ min: 101, max: 4_000_000 })
    .map((tokens) => ({ kind: "tokens", tokens }) as const),
);

const limits = fc
  .integer({ min: 8_000, max: 2_000_000 })
  .chain((contextWindow) =>
    fc
      .integer({ min: Math.floor(contextWindow * 0.5), max: contextWindow })
      .map((inputBudgetTokens) => ({ contextWindow, inputBudgetTokens })),
  );

test("a stored setting reads back as the same setting", () => {
  fc.assert(
    fc.property(threshold, (value) => {
      assert.deepEqual(
        deserializeAutoCompactThreshold(serializeAutoCompactThreshold(value)),
        value,
      );
    }),
  );
});

test("the forms the user types", () => {
  const set = (text: string) => parseAutoCompactArgument(text);
  assert.deepEqual(set(""), { kind: "show" });
  assert.deepEqual(set("  OFF "), { kind: "set", threshold: { kind: "off" } });
  assert.deepEqual(set("120k"), {
    kind: "set",
    threshold: { kind: "tokens", tokens: 120_000 },
  });
  assert.deepEqual(set("1.5M"), {
    kind: "set",
    threshold: { kind: "tokens", tokens: 1_500_000 },
  });
  assert.deepEqual(set("70%"), {
    kind: "set",
    threshold: { kind: "percent", percent: 70 },
  });
  assert.deepEqual(set("70"), {
    kind: "set",
    threshold: { kind: "percent", percent: 70 },
  });
  assert.deepEqual(set("150000"), {
    kind: "set",
    threshold: { kind: "tokens", tokens: 150_000 },
  });
  for (const invalid of ["5%", "96", "29%", "0k", "lots", "-10%", "70 %%"])
    assert.deepEqual(set(invalid), { kind: "invalid" }, invalid);
});

test("a trigger stays inside what the model allows, and is null only when off", () => {
  fc.assert(
    fc.property(threshold, limits, (value, limit) => {
      const trigger = resolveCompactTrigger(value, limit);
      if (value.kind === "off") return assert.equal(trigger, null);
      assert.ok(trigger);
      const highest = Math.floor(
        limit.inputBudgetTokens * MAX_SHARE_OF_INPUT_BUDGET,
      );
      assert.ok(trigger.tokens <= highest);
      assert.ok(trigger.tokens > 0);
      if (value.kind === "default")
        assert.equal(
          trigger.tokens,
          Math.floor(limit.inputBudgetTokens * DEFAULT_SHARE_OF_INPUT_BUDGET),
        );
      if (!trigger.held && value.kind === "tokens")
        assert.equal(trigger.tokens, value.tokens);
    }),
  );
});

test("after a compaction the prompt sits well under the point that started it", () => {
  fc.assert(
    fc.property(fc.integer({ min: 2_000, max: 2_000_000 }), (trigger) => {
      // What survives a compaction: the kept turns and the summary.
      assert.ok(
        recentTailTokens(trigger) + summaryOutputTokens(trigger) <
          trigger * 0.35,
      );
    }),
  );
});
