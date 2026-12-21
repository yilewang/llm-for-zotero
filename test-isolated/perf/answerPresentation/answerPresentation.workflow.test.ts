import { assert } from "chai";
import { preparePaperPromptContext } from "../../../src/agent/context/paperPromptContext";
import { resolveAgentRuntimeRequest } from "../../../src/agent/context/resolvedAgentRequest";
import { renderAssistantRichText } from "../../../src/modules/contextPanel/assistantRichText";
import {
  addCitedAttachmentPageEvidence,
  warmQuoteSourceCachesForPaperContexts,
} from "../../../src/modules/contextPanel/quoteValidation/sourceEvidence";
import {
  buildQuoteSourceIndex,
  hasVerifiedQuoteLocation,
  locateParagraphCitationOnPageText,
} from "../../../src/services/quotes/quoteCitations";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../../../src/modules/contextPanel/workflowTestTypes";
import { RESEARCH_RESPONSE_FORMAT_GUIDANCE } from "../../../src/shared/instructionContracts";

// Replay completed, synthetic answers in a real sidebar. No provider calls.
// Keep the exact text for tokenization outside Zotero, separately from timing.
describe("measurement: answer presentation", function () {
  this.timeout(120000);

  it("measures a usable answer after the panel and evidence are ready", async function () {
    if ((Services as any).env.get("LLM_FOR_ZOTERO_ANSWER_BENCH") !== "1") {
      this.skip();
      return;
    }
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const win = Zotero.getMainWindow();
    const clock = win.performance;
    if (!clock) throw new Error("Zotero has no performance clock");
    const now = () => clock.now();
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => resolve()),
      );
    const papers: WorkflowTestFixture[] = [];
    const studies = [
      [
        "Lin",
        "2024",
        "We kept the day 1 weights fixed and decoded position with 82% accuracy on day 14.",
      ],
      [
        "Rao",
        "2025",
        "We refit the decoder on day 14 and reached 91% accuracy on held-out trials that day.",
      ],
    ];
    await api.reset();
    try {
      for (const [title, date, text] of studies) {
        papers.push(
          await api.createPaperWithPdfFixture({
            title,
            creators: [title],
            date,
            pages: [text],
          }),
        );
      }
      const item = Zotero.Items.get(papers[0].parentItemId);
      const refs = papers.map((p, i) => ({
        libraryID: item.libraryID,
        itemId: p.parentItemId,
        contextItemId: p.pdfAttachmentId,
        title: studies[i][0],
        firstCreator: studies[i][0],
        year: studies[i][1],
      }));
      const request = resolveAgentRuntimeRequest({
        mode: "agent",
        conversationKind: "paper",
        conversationKey: item.id,
        libraryID: item.libraryID,
        userText: "Explain the two methods.",
        activePaperContext: refs[0],
        selectedPaperContexts: [refs[1]],
      });
      const context = await preparePaperPromptContext(request, {
        tokenBudget: 10000,
      });
      // The prompt's context-text matches have not passed the panel's PDF
      // gate yet. Bind both before timing so the comparison actually runs.
      await warmQuoteSourceCachesForPaperContexts([refs]);
      const evidence = addCitedAttachmentPageEvidence(
        { sourceTexts: [], complete: false },
        context.quoteCitations,
      );
      const sourceIndex = buildQuoteSourceIndex({
        sourceTexts: evidence.sourceTexts,
      });
      const citations = refs.map((ref, i) => {
        const found = context.quoteCitations.find(
          (c) => c.contextItemId === ref.contextItemId,
        );
        assert.include(found?.quoteText || "", studies[i][2]);
        const citation = locateParagraphCitationOnPageText({
          citation: found!,
          sourceIndex,
        });
        assert.isOk(citation);
        assert.isTrue(hasVerifiedQuoteLocation(citation!));
        return citation!;
      });
      const [a, b] = citations.map((c) => "[[cite:" + c.id + "]]");
      const prose =
        "A decoder that sums two inputs gives the same result when one rises by as much as the other falls.";
      const html = [
        "~~~html",
        '<label>Illustrative model · Input A <input type="range" min="0" max="10" value="7"></label>',
        "<output></output>",
        '<script>const x=document.querySelector("input"),y=document.querySelector("output");',
        'x.oninput=()=>y.value=x.value+" + "+(10-x.value)+" = 10";x.oninput();</script>',
        "~~~",
      ].join("\n");
      const examples = [
        { name: "prose", text: prose, selector: "p", count: 1 },
        {
          name: "interactive",
          text: prose + "\n\n" + html,
          selector: ".llm-html-preview iframe",
          count: 1,
        },
        {
          name: "fact",
          text: "Lin kept the day 1 weights fixed " + a + ".",
          selector: ".llm-paper-cite-mark",
          count: 1,
        },
        {
          name: "passages",
          text:
            "The protocols differ in when training occurred.\n\n" +
            citations.map((c) => "[[quote:" + c.id + "]]").join("\n\n"),
          selector: ".llm-quote-card",
          count: 2,
        },
        {
          name: "comparison",
          text: [
            "The two methods test different forms of transfer.",
            "",
            "| Study | Training | Accuracy |",
            "| --- | --- | --- |",
            "| Lin (2024) | Day 1 " + a + " | 82% " + a + " |",
            "| Rao (2025) | Day 14 " + b + " | 91% " + b + " |",
          ].join("\n"),
          selector: ".llm-paper-comparison .llm-paper-cite-mark",
          count: 4,
        },
      ];

      // seedPanelStoredTurn has a deliberate delay and writes chat history.
      // Use it once for the native message shell, outside every measurement.
      const { panelId } = await api.renderPanelForItem(item.id);
      const body = win.document.querySelector<HTMLElement>(
        '[data-workflow-panel-id="' + panelId + '"]',
      )!;
      body.style.width = "320px";
      await api.seedPanelStoredTurn(panelId, request.userText, "Ready.");
      const bubble = body.querySelector<HTMLDivElement>(
        ".llm-assistant-answer",
      )!;
      const width = bubble.getBoundingClientRect().width;
      assert.isAbove(width, 0);
      assert.isAtMost(width, 420);
      const samples: { name: string; layoutMs: number; readyMs: number }[] = [];
      let paired = 0;
      const rounds = 30;
      // Rotate the starting case. Three warm-up rounds are discarded.
      for (let round = 0; round < rounds + 3; round++) {
        for (let j = 0; j < examples.length; j++) {
          const example = examples[(round + j) % examples.length];
          bubble.replaceChildren();
          await nextFrame();
          const start = now();
          renderAssistantRichText({
            body,
            bubble,
            panelItem: item,
            assistantMessage: {
              role: "assistant",
              text: example.text,
              timestamp: Date.now(),
              quoteCitations: example.text.includes("[[")
                ? citations
                : undefined,
            },
          });
          const height = bubble.getBoundingClientRect().height;
          const layoutMs = now() - start;
          await nextFrame();
          const page = bubble.querySelector<HTMLIFrameElement>(
            ".llm-html-preview iframe",
          );
          if (page) {
            while (
              !page.style.height ||
              page.contentDocument?.querySelector("output")?.value !==
                "7 + 3 = 10"
            ) {
              if (now() - start > 8000)
                throw new Error("The interactive answer never initialized");
              await nextFrame();
            }
          }
          const readyMs = now() - start;
          if (example.name === "passages") {
            assert.lengthOf(
              bubble.querySelectorAll(
                '.llm-quote-card[data-quote-status="verified"]',
              ),
              2,
            );
            if (round >= 3 && bubble.querySelector(".llm-passage-comparison"))
              paired++;
          }
          assert.isAbove(height, 0, example.name);
          assert.lengthOf(
            bubble.querySelectorAll(example.selector),
            example.count,
            example.name,
          );
          assert.notMatch(
            bubble.textContent || "",
            /\[\[(cite|quote):|LLMPAPERCITE/,
          );
          if (page) {
            const input = page.contentDocument!.querySelector("input")!;
            input.value = "4";
            input.dispatchEvent(new win.Event("input", { bubbles: true }));
            assert.equal(
              page.contentDocument!.querySelector("output")!.value,
              "4 + 6 = 10",
            );
          }
          if (round >= 3)
            samples.push({ name: example.name, layoutMs, readyMs });
        }
      }
      assert.lengthOf(samples, rounds * examples.length);
      await Zotero.File.putContentsAsync(
        Zotero.DataDirectory.dir + "/answer-presentation.json",
        JSON.stringify(
          {
            width,
            paired,
            rounds,
            examples,
            samples,
            formatGuidance: RESEARCH_RESPONSE_FORMAT_GUIDANCE,
          },
          null,
          2,
        ),
      );
    } finally {
      await api.reset();
      for (const fixture of papers) await api.cleanupFixture(fixture);
    }
  });
});
