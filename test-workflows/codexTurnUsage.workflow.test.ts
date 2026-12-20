import { assert } from "chai";
import type { UsageStats } from "../src/shared/llm";
import {
  CodexAppServerProcess,
  waitForCodexAppServerTurnCompletion,
} from "../src/utils/codexAppServerProcess";
import { createTurnUsageRecorder } from "../src/utils/usageTurnRecorder";
import type { UsageEventInput } from "../src/utils/usageStore";
import { createFakeStdioProcess } from "../test/helpers/fakeStdioProcess";

type WireUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens?: number;
  reasoningOutputTokens: number;
};

function usage(
  input: number,
  output: number,
  cached: number,
  cacheWrite?: number,
): WireUsage {
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output,
    cachedInputTokens: cached,
    ...(cacheWrite === undefined ? {} : { cacheWriteInputTokens: cacheWrite }),
    reasoningOutputTokens: 0,
  };
}

describe("workflow: Codex turn usage", function () {
  let child: ReturnType<typeof createFakeStdioProcess>;
  let proc: CodexAppServerProcess;

  beforeEach(function () {
    child = createFakeStdioProcess();
    proc = CodexAppServerProcess.forTest(child, "codex app-server --test");
    proc.startForTest();
  });

  afterEach(async function () {
    await proc.destroyAndWait();
  });

  async function runTurn(
    threadId: string,
    turnId: string,
    updates: Array<{ total: WireUsage; last?: WireUsage; threadId?: string }>,
  ) {
    const samples: UsageStats[] = [];
    const stored: UsageEventInput[] = [];
    const recorder = createTurnUsageRecorder(
      { conversationKey: 1, runtime: "codex" },
      {
        resolveScope: async () => ({
          mode: "library",
          conversationInstanceID: "synthetic",
          libraryID: 1,
          paperItemID: null,
        }),
        isWriteAllowed: () => true,
        writeEvent: async (event) => {
          stored.push(event);
          return true;
        },
      },
    );
    recorder.markDispatched();
    const done = waitForCodexAppServerTurnCompletion({
      proc,
      threadId,
      turnId,
      onUsage: (sample) => {
        samples.push(sample);
        recorder.record(sample);
      },
    });
    for (const update of updates) {
      child.emit({
        method: "thread/tokenUsage/updated",
        params: {
          threadId: update.threadId ?? threadId,
          turnId,
          tokenUsage: {
            total: update.total,
            last: update.last,
            modelContextWindow: 272000,
          },
        },
      });
    }
    child.emit({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
    await done;
    assert.isTrue(await recorder.flush("complete"));
    assert.lengthOf(stored, 1);
    return { samples, event: stored[0] };
  }

  it("does not attribute thread history to a new turn", async function () {
    const first = usage(1000, 100, 400);
    const second = usage(100, 10, 50);
    const one = await runTurn("thread", "one", [{ total: first, last: first }]);
    const two = await runTurn("thread", "two", [
      { total: usage(1100, 110, 450), last: second },
    ]);
    assert.include(one.event, { totalTokens: 1100, cacheReadTokens: 400 });
    assert.include(two.event, {
      promptTokens: 100,
      completionTokens: 10,
      totalTokens: 110,
      cacheReadTokens: 50,
    });
    assert.include(two.samples[0], {
      contextTokens: 100,
      contextWindow: 272000,
      contextWindowIsAuthoritative: true,
    });
  });

  it("uses total minus last as the baseline for a multi-request turn", async function () {
    const previous = usage(100, 10, 50);
    await runTurn("thread", "one", [{ total: previous, last: previous }]);

    const { samples, event } = await runTurn("thread", "two", [
      { total: usage(200, 20, 100), last: usage(100, 10, 50) },
      { total: usage(400, 40, 200), last: usage(100, 10, 50) },
    ]);
    assert.include(event, { totalTokens: 330, cacheReadTokens: 150 });
    assert.include(samples[0], { totalTokens: 110, contextTokens: 100 });
    assert.include(samples[1], { totalTokens: 330, contextTokens: 100 });
  });

  it("uses last on a different thread without shared thread state", async function () {
    const previous = usage(100, 10, 50);
    await runTurn("one", "first", [{ total: previous, last: previous }]);

    const { event } = await runTurn("two", "first", [
      { total: usage(400, 40, 200), last: usage(100, 10, 50) },
    ]);
    assert.include(event, { totalTokens: 110, cacheReadTokens: 50 });
  });

  it("reads cache writes from cacheWriteInputTokens through cache extraction", async function () {
    const first = usage(1000, 100, 400, 75);
    const { samples, event } = await runTurn("cache", "write", [
      { total: first, last: first },
    ]);
    assert.include(event, {
      promptTokens: 1000,
      cacheReadTokens: 400,
      cacheWriteTokens: 75,
    });
    assert.include(samples[0], {
      cacheReadTokens: 400,
      cacheWriteTokens: 75,
      cacheMissTokens: 600,
      cacheHitRatio: 0.4,
      cacheProvider: "openai",
    });
  });

  it("uses a total-only snapshot as a baseline, not as turn usage", async function () {
    const { samples, event } = await runTurn("resumed", "three", [
      { total: usage(1100, 110, 450) },
      {
        total: usage(1300, 130, 530),
        last: usage(200, 20, 80),
      },
    ]);
    assert.lengthOf(samples, 1);
    assert.include(event, {
      promptTokens: 200,
      completionTokens: 20,
      totalTokens: 220,
      cacheReadTokens: 80,
    });
  });

  it("reports running turn totals while preserving the latest request context", async function () {
    const first = { total: usage(100, 10, 50), last: usage(100, 10, 50) };
    const later = { total: usage(300, 30, 130), last: usage(200, 20, 80) };
    const unrelated = {
      total: usage(8000, 800, 400),
      last: usage(8000, 800, 400),
      threadId: "unrelated",
    };
    const { samples, event } = await runTurn("thread", "turn", [
      first,
      unrelated,
      later,
      later,
      first,
    ]);
    assert.include(event, {
      promptTokens: 300,
      completionTokens: 30,
      totalTokens: 330,
      cacheReadTokens: 130,
    });
    assert.deepEqual(
      samples.map((sample) => [
        sample.totalTokens,
        sample.cacheReadTokens,
        sample.contextTokens,
      ]),
      [
        [110, 50, 100],
        [330, 130, 200],
      ],
    );
  });
});
