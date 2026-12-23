import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/** A long answer streams at a live pace without holding up the window. */
describe("workflow: frame timing of a long streamed answer", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | undefined;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
  });

  afterEach(async function () {
    await api.closeStandalone();
    if (fixture) await api.cleanupFixture(fixture);
    fixture = undefined;
    await api.reset();
  });

  for (const [name, charsPerFlush] of [
    ["steady", 40],
    ["fast", 140],
  ] as const) {
    it(`keeps frames short for a ${name} stream`, async function () {
      fixture = await api.createPaperWithPdfFixture({
        title: "Stream frame timing",
        pages: ["Fixture page."],
      });
      await api.openStandaloneForItem(fixture.parentItemId);
      const timing = await api.measureStandaloneStreamFrames({
        flushes: 160,
        charsPerFlush,
        intervalMs: 120,
      });
      const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
      const at = (values: number[], part: number) =>
        Math.round(
          (sorted(values)[Math.floor(values.length * part)] || 0) * 10,
        ) / 10;
      const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
      const summary = {
        name,
        visibility: win.document.visibilityState,
        frames: timing.frameGapsMs.length,
        gap: [0.5, 0.95, 0.99].map((part) => at(timing.frameGapsMs, part)),
        longest: Math.max(...timing.frameGapsMs),
        busy: [0.5, 0.95, 0.99].map((part) => at(timing.busyMs, part)),
        busiest: Math.max(...timing.busyMs),
        spans: [timing.spansMidway, timing.spansAtEnd],
        bottomGap: timing.bottomGap,
        readerInputs: timing.readerInputs,
      };
      const path = `${Zotero.DataDirectory.dir}/stream-frames.jsonl`;
      const io = (win as any).IOUtils;
      const before = (await io.exists(path)) ? await io.readUTF8(path) : "";
      await io.writeUTF8(path, `${before}${JSON.stringify(summary)}\n`);
      assert.isTrue(timing.answerExact);
      // Someone scrolled or clicked in the test window: the chat then stays
      // where they put it, as it should, so this run says nothing.
      if (timing.readerInputs > 0) this.skip();
      assert.isAtMost(timing.bottomGap, 1, "the chat comes to rest at the end");
      assert.equal(timing.spansAtEnd, 0, "no per-word markup is left behind");
      assert.isBelow(Math.max(...timing.busyMs), 500, "no frame stalls");
    });
  }
});
