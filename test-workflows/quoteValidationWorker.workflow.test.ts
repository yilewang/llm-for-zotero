import { assert } from "chai";
import {
  buildQuoteSourceIndex,
  collectDisplayedQuoteVerificationRequests,
  finalizeAssistantQuoteCitations,
} from "../src/services/quotes/quoteCitations";
import {
  finalizeQuoteCitationsOffMainThread,
  collectLiveRequestsOffMainThread,
} from "../src/modules/contextPanel/quoteValidation/workerClient";
import { ALTERED_QUOTE_ACCEPTANCE_CASES } from "../test/fixtures/quoteAcceptance";

function expensiveParams() {
  const fixture = ALTERED_QUOTE_ACCEPTANCE_CASES.find(
    (entry) => entry.name === "changed direction",
  )!;
  const filler =
    "Participants completed the calibration task before each scanning session. Measurements were collected under the same experimental conditions. ".repeat(
      100,
    );
  const sourceIndex = buildQuoteSourceIndex({
    sourceTexts: Array.from({ length: 15 }, (_, page) => ({
      sourceText: `${filler}${page === 7 ? fixture.source : ""}${filler}`,
      sourceLabel: "(Benchmark, 2026)",
      itemId: 1,
      contextItemId: 2,
      pageHintIndex: page,
      sourceMatchSource: "pdf-page-text" as const,
      sourceFingerprint: "synthetic-test",
    })),
  });
  return {
    markdown: `> ${fixture.quote}\n\n(Benchmark, 2026)`,
    sourceIndex,
    quoteSourceReview: { sourceEvidenceComplete: true },
  };
}

describe("workflow: background quote validation", function () {
  this.timeout(60000);

  it("keeps the window responsive while producing the same quote verdict", async function () {
    const params = expensiveParams();
    const expected = finalizeAssistantQuoteCitations(params);
    const win = Zotero.getMainWindow();
    const start = win.performance!.now();
    const tick = new Promise<number>((resolve) =>
      win.setTimeout(() => resolve(win.performance!.now() - start), 50),
    );
    const pending = finalizeQuoteCitationsOffMainThread(params, {
      yieldToMain: () => Zotero.Promise.delay(0),
    });
    const tickMs = await tick;
    const actual = await pending;
    assert.deepEqual(actual, expected, "quote decisions remain unchanged");
    assert.isBelow(tickMs, 250, "quote matching must not block the window");
  });

  it("preserves PDF item-boundary mappings and source positions", async function () {
    const separator = String.fromCharCode(3);
    const sourceText = `The ﬁnal analy${separator}sis confirmed a reliable influence of training on population stability${separator}.`;
    const quote =
      "The final analysis confirmed a reliable influence of training on population stability.";
    const sourceIndex = buildQuoteSourceIndex({
      sourceTexts: [
        {
          sourceText,
          sourceLabel: "(Fixture, 2026)",
          itemId: 1,
          contextItemId: 2,
          pageHintIndex: 0,
          sourceMatchSource: "pdf-page-text",
          sourceFingerprint: "page-text:fixture",
        },
      ],
    });
    const params = {
      markdown: `> ${quote}\n\n(Fixture, 2026)`,
      sourceIndex,
      quoteSourceReview: { sourceEvidenceComplete: true },
    };
    const expected = finalizeAssistantQuoteCitations(params);
    assert.isNotEmpty(expected.quoteCitations);
    const actual = await finalizeQuoteCitationsOffMainThread(params, {
      yieldToMain: () => Zotero.Promise.delay(0),
    });
    assert.deepEqual(actual, expected);
  });

  it("finds the same requests for live PDF evidence", async function () {
    const params = expensiveParams();
    const expected = collectDisplayedQuoteVerificationRequests(params);
    const actual = await collectLiveRequestsOffMainThread(params, () => true);
    assert.deepEqual(actual, expected);
  });

  it("cancels a stale check without applying a result", async function () {
    let current = true;
    const pending = finalizeQuoteCitationsOffMainThread(expensiveParams(), {
      yieldToMain: () => Zotero.Promise.delay(0),
      shouldContinue: () => current,
    });
    current = false;
    assert.isNull(await pending);
  });
});
