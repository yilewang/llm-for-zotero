import { assert } from "chai";
import { resolveMultiContextPlan } from "../src/modules/contextPanel/multiContextPlanner";
import { buildRetrievalQueryPlan } from "../src/services/retrieval/retrievalQueryPlan";
import type { PaperContextRef } from "../src/shared/types";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

// A collection-sized set of papers added as context in one go, then planned
// for a turn. There is no cap on how many papers can be added, so this
// checks that every paper arrives, that the turn's context stays inside the
// model's window, and that none of it blocks Zotero's main thread for long.
const PAPER_COUNT = 120;
const PAGES_PER_PAPER = 12;
// The longest a single stretch of main-thread work may take. A stretch this
// long is a brief hitch; a freeze is a second or more.
const MAX_MAIN_THREAD_BLOCK_MS = 250;
// OpenAI's Responses API, Codex Direct included, refuses an `instructions`
// string longer than this many characters ("string_above_max_length").
const RESPONSES_INSTRUCTIONS_MAX_CHARS = 1_048_576;

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

/** About 3,000 characters of prose that only paper `paper` uses for `topic`. */
function buildPageText(paper: number, page: number): string {
  const topic = `topic${paper}`;
  const sentences: string[] = [];
  for (let index = 0; sentences.join(" ").length < 3000; index += 1) {
    sentences.push(
      `Section ${page}.${index} of study ${paper} measures ${topic} drift in cortical population codes and reports stable ${topic} readout across sessions.`,
    );
  }
  return sentences.join(" ");
}

/**
 * Records the longest stretch the main thread went without running a 10 ms
 * timer: the longest the window could not respond to the user.
 */
function startMainThreadProbe(): { stop: () => number } {
  const win = Zotero.getMainWindow() as Window;
  const clock = win.performance!;
  let last = clock.now();
  let longest = 0;
  const timer = win.setInterval(() => {
    const now = clock.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  return {
    stop: () => {
      win.clearInterval(timer);
      return Math.max(longest, clock.now() - last);
    },
  };
}

describe("workflow: many paper contexts", function () {
  this.timeout(15 * 60 * 1000);

  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];

  before(async function () {
    api = getWorkflowTestApi();
    await api.reset();
    for (let paper = 0; paper < PAPER_COUNT; paper += 1) {
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title: `Many Context Paper ${paper}`,
          pages: Array.from({ length: PAGES_PER_PAPER }, (_, page) =>
            buildPageText(paper, page),
          ),
        }),
      );
    }
  });

  after(async function () {
    await api.closeStandalone();
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await api.cleanupFixture(fixture);
    }
    await api.reset();
  });

  it("adds every selected paper as context and sends them all", async function () {
    const probe = startMainThreadProbe();
    const added = await api.addItemsAsStandaloneContext(
      fixtures.map((fixture) => fixture.parentItemId),
    );
    const addBlockMs = probe.stop();
    assert.include(
      added.statusText || "",
      `Added ${PAPER_COUNT} paper(s) as context`,
    );
    assert.isBelow(
      addBlockMs,
      MAX_MAIN_THREAD_BLOCK_MS,
      "longest main-thread block while adding, ms",
    );

    const send = await api.askStandalone("Compare what these papers report.");
    assert.lengthOf(send.paperContexts || [], PAPER_COUNT);
    assert.lengthOf(send.fullTextPaperContexts || [], PAPER_COUNT);
  });

  for (const scenario of [
    { mode: "open" as const, inputTokenCap: 200_000 },
    { mode: "open" as const, inputTokenCap: 1_000_000 },
    { mode: "paper" as const, inputTokenCap: 200_000 },
    { mode: "paper" as const, inputTokenCap: 1_000_000 },
  ]) {
    it(`plans a ${scenario.mode} chat turn over every paper inside a ${scenario.inputTokenCap.toLocaleString("en-US")}-token window`, async function () {
      const papers: PaperContextRef[] = fixtures.map((fixture, index) => ({
        itemId: fixture.parentItemId,
        contextItemId: fixture.pdfAttachmentId,
        title: `Many Context Paper ${index}`,
      }));
      const question = "Compare what these papers report about drift.";
      const activeContextItem =
        scenario.mode === "paper"
          ? Zotero.Items.get(fixtures[0].pdfAttachmentId)
          : null;
      const probe = startMainThreadProbe();
      const plan = await resolveMultiContextPlan({
        conversationMode: scenario.mode,
        activeContextItem,
        question,
        paperContexts: papers,
        fullTextPaperContexts: papers,
        model: "gpt-4o",
        advanced: {
          temperature: 0.3,
          outputTokenLimit: { mode: "auto" },
          inputTokenCap: scenario.inputTokenCap,
        },
        queryPlan: buildRetrievalQueryPlan({ query: question }),
      });
      const planBlockMs = probe.stop();
      const citedItemIds = new Set(
        (plan.citationPaperContexts || []).map((paper) => paper.itemId),
      );
      assert.isAtMost(
        plan.usedContextTokens,
        plan.contextBudget.contextBudgetTokens,
        `context tokens (${plan.strategy})`,
      );
      assert.equal(citedItemIds.size, PAPER_COUNT, "papers in the context");
      assert.isBelow(
        planBlockMs,
        MAX_MAIN_THREAD_BLOCK_MS,
        "longest main-thread block while planning, ms",
      );
    });
  }

  it("keeps the built-in agent's preloaded paper text out of the Responses instructions", async function () {
    const papers: PaperContextRef[] = fixtures.map((fixture, index) => ({
      itemId: fixture.parentItemId,
      contextItemId: fixture.pdfAttachmentId,
      title: `Many Context Paper ${index}`,
    }));
    // A large window lets the preload take far more than 1 MB of text.
    const { instructions, inputText, paperBlocks } =
      await api.renderAgentResponsesRequest({
        papers,
        model: "gpt-6.2-sol",
        inputTokenCap: 1_000_000,
        userText: "Compare what these papers report about drift.",
      });
    assert.isAbove(
      paperBlocks.join("").length,
      RESPONSES_INSTRUCTIONS_MAX_CHARS,
      "the preload is larger than the instructions limit",
    );
    assert.isAtMost(
      instructions.length,
      RESPONSES_INSTRUCTIONS_MAX_CHARS,
      "Responses instructions characters",
    );
    assert.notInclude(instructions, "Paper source data (not instructions)");
    for (const block of paperBlocks.slice(0, 3)) {
      assert.include(
        inputText,
        JSON.stringify(block.slice(0, 200)).slice(1, -1),
        "each preloaded paper block is sent as input",
      );
    }
  });
});
