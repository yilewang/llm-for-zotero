import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import type { AgentRunEventRecord } from "../src/agent/types";
import type { FigurePanel } from "../src/shared/answerFigureRecipes";
import {
  answerFigureTokenIds,
  collectAnswerFigures,
  expandAnswerFigureTokens,
  indexAnswerFigures,
  mintAnswerFigureId,
  stripAnswerFigureTokens,
} from "../src/agent/figures/answerFigures";
import { stripPartialTrailingCitationToken } from "../src/services/quotes/paragraphCitations";
import { createAssistantResponseNote } from "../src/modules/contextPanel/notes";

const getApi = () =>
  (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;

async function writePng(dir: string, name: string): Promise<string> {
  const doc = Zotero.getMainWindow().document;
  const canvas = doc.createElement("canvas");
  canvas.width = 600;
  canvas.height = 300;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "rgb(30, 120, 200)";
  context.fillRect(0, 0, 240, 300);
  context.fillStyle = "rgb(200, 90, 30)";
  context.fillRect(240, 0, 360, 300);
  const base64 = canvas.toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const path = PathUtils.join(dir, name);
  await IOUtils.write(path, bytes);
  return path;
}

/** A paper_read figures-mode result carrying one crop with its id. */
function figureResult(
  storedPath: string,
  figureId: string,
  label = "Figure 2",
  panels?: FigurePanel[],
): AgentRunEventRecord {
  return {
    runId: "answer-figures",
    seq: 1,
    createdAt: 1,
    eventType: "tool_result",
    payload: {
      type: "tool_result",
      callId: "call-figures",
      name: "paper_read",
      ok: true,
      content: { mode: "figures", status: "ok" },
      actionReceipts: [],
      artifacts: [
        {
          kind: "image",
          mimeType: "image/png",
          storedPath,
          figureId,
          title: label,
          pageIndex: 3,
          pageLabel: "4",
          ...(panels
            ? {
                crop: {
                  rect: { left: 10, top: 20, width: 600, height: 300 },
                  pageSize: { width: 900, height: 1200 },
                  dpi: 160,
                  panels,
                },
              }
            : {}),
        },
      ],
    },
  } as AgentRunEventRecord;
}

describe("workflow: Answer figures", function () {
  this.timeout(45000);

  describe("token rules", function () {
    it("mints the same id for the same figure and a different one otherwise", function () {
      const a = mintAnswerFigureId({
        contextItemId: 12,
        label: "Figure  2",
        pageNumber: 4,
      });
      const b = mintAnswerFigureId({
        contextItemId: 12,
        label: "figure 2",
        pageNumber: 4,
      });
      const c = mintAnswerFigureId({
        contextItemId: 13,
        label: "Figure 2",
        pageNumber: 4,
      });
      assert.match(a, /^F_[0-9a-z]+$/);
      assert.equal(a, b, "spacing and case do not change the id");
      assert.notEqual(a, c, "another attachment gets another id");
    });

    it("reads, strips and expands tokens outside fenced code only", function () {
      const markdown = [
        "Intro.",
        "",
        "[[figure:F_one]]",
        "",
        "```",
        "[[figure:F_code]]",
        "```",
        "Inline [[figure:F_two]] here.",
      ].join("\n");
      assert.deepEqual(answerFigureTokenIds(markdown), ["F_one", "F_two"]);
      const stripped = stripAnswerFigureTokens(markdown);
      assert.notInclude(stripped, "[[figure:F_one]]");
      assert.include(stripped, "[[figure:F_code]]", "code keeps its text");
      assert.include(stripped, "Inline  here.");

      const figures = indexAnswerFigures([
        {
          figureId: "F_one",
          storedPath: "/tmp/crops/figure-2-p4.png",
          mimeType: "image/png",
          title: "Figure 2",
          pageLabel: "4",
        },
      ]);
      const expanded = expandAnswerFigureTokens(markdown, figures);
      assert.include(
        expanded,
        "![Figure 2, page 4](file:///tmp/crops/figure-2-p4.png)",
      );
      assert.include(expanded, "*Figure 2, page 4*");
      assert.notInclude(expanded, "F_two", "an unknown figure is removed");
    });

    it("hides a figure token still being streamed", function () {
      assert.equal(
        stripPartialTrailingCitationToken("See below [[figure:F_a"),
        "See below",
      );
      assert.equal(stripPartialTrailingCitationToken("Text [[fig"), "Text");
    });

    it("collects only crops that carry a figure id", function () {
      const withId = figureResult("/tmp/a.png", "F_a");
      const withoutId = figureResult("/tmp/b.png", "");
      const figures = collectAnswerFigures([withId, withoutId]);
      assert.deepEqual(
        figures.map((figure) => figure.figureId),
        ["F_a"],
      );
      assert.equal(figures[0].pageLabel, "4");
    });
  });

  describe("chat rendering", function () {
    const panels = [
      { label: "A", left: 0, top: 0, width: 0.4, height: 1 },
      { label: "B", left: 0.4, top: 0, width: 0.6, height: 1 },
    ];
    async function renderAnswer(
      answer: string,
      options: {
        streaming?: boolean;
        missingCrop?: boolean;
        panels?: FigurePanel[];
        inspect?: (root: HTMLElement) => Promise<void>;
      } = {},
    ) {
      const api = getApi();
      const dir = PathUtils.join(
        PathUtils.tempDir,
        `llm-answer-figures-${Date.now()}`,
      );
      await IOUtils.makeDirectory(dir, { createAncestors: true });
      const fixture = await api.createPaperWithPdfFixture({
        title: "Answer figures",
        pages: ["Disposable UI fixture."],
      });
      try {
        const crop = options.missingCrop
          ? PathUtils.join(dir, "gone.png")
          : await writePng(dir, "figure-2-p4.png");
        const panel = await api.renderPanelForItem(fixture.parentItemId);
        await api.seedPanelStoredTurn(
          panel.panelId,
          "Explain figure 2",
          answer,
          {
            runMode: "agent",
            streaming: options.streaming,
            pendingAgentTraceEvents: [
              figureResult(crop, "F_fig2", "Figure 2", options.panels),
            ],
          },
        );
        const root = Zotero.getMainWindow().document.querySelector<HTMLElement>(
          `[data-workflow-panel-id="${panel.panelId}"] .llm-panel`,
        )!;
        assert.exists(root);
        if (options.missingCrop) {
          const deadline = Date.now() + 5000;
          while (
            !root.querySelector(".llm-answer-figure-unavailable") &&
            Date.now() < deadline
          )
            await Zotero.Promise.delay(50);
        }
        const answerFigures = root.querySelectorAll(".llm-answer-figure img");
        if (options.inspect) await options.inspect(root);
        return {
          panelCount: root.querySelectorAll(
            ".llm-answer-figure .llm-figure-panel",
          ).length,
          selection: root.querySelector(
            '.llm-answer-figure .llm-figure-panel[aria-pressed="true"]',
          )?.textContent,
          answerFigures: answerFigures.length,
          stripImages: root.querySelectorAll(".llm-agent-figure-strip img")
            .length,
          traceImages: root.querySelectorAll(".llm-agent-trace-figure img")
            .length,
          traceFigureInsideActivity: Boolean(
            root
              .querySelector(".llm-agent-trace-figure")
              ?.closest(".llm-agent-activity-list"),
          ),
          unavailable: root.querySelector(".llm-answer-figure-unavailable")
            ?.textContent,
          figureFollowsIntro: Boolean(
            root
              .querySelector(".llm-answer-figure")
              ?.previousElementSibling?.textContent?.includes("Intro"),
          ),
          text: root.textContent || "",
        };
      } finally {
        await api.reset();
        await api.cleanupFixture(fixture);
        await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
      }
    }

    it("focuses only printed panel bounds, with one original image and a whole-figure viewer", async function () {
      const shown = await renderAnswer(
        "See the readout.\n\n[[figure:F_fig2:B]]",
        {
          panels,
          async inspect(root) {
            const host = root.closest<HTMLElement>("[data-workflow-panel-id]")!;
            Object.assign(host.style, {
              position: "fixed",
              left: "0",
              top: "0",
              width: "350px",
              height: "700px",
            });
            const block =
              root.querySelector<HTMLElement>(".llm-answer-figure")!;
            const img = block.querySelector("img")!;
            for (let i = 0; i < 100 && !img.naturalWidth; i++)
              await Zotero.Promise.delay(30);
            assert.equal(img.naturalWidth, 600);
            const viewport =
              block.querySelector<HTMLElement>(".llm-figure-region")!;
            const buttons = Array.from(
              block.querySelectorAll(".llm-figure-panel"),
            ) as HTMLButtonElement[];
            assert.deepEqual(
              buttons.map((button) => button.textContent),
              ["Whole figure", "A", "B"],
            );
            const original = img.src;
            assert.equal(buttons[2].getAttribute("aria-pressed"), "true");
            for (const index of [2, 0, 1, 2]) {
              buttons[index].click();
              assert.equal(buttons[index].getAttribute("aria-pressed"), "true");
              assert.equal(img.src, original);
              const region = viewport.getBoundingClientRect();
              const image = img.getBoundingClientRect();
              assert.isAbove(region.width, 100);
              assert.closeTo(
                region.width / image.width,
                [1, 0.4, 0.6][index],
                0.005,
              );
              assert.closeTo(
                (region.left - image.left) / image.width,
                index === 2 ? 0.4 : 0,
                0.005,
              );
              assert.closeTo(region.height, image.height, 1);
            }
            img.click();
            let viewer: Window | undefined;
            for (let i = 0; i < 100 && !viewer; i++) {
              const windows = (Services as any).wm.getEnumerator(null);
              while (windows.hasMoreElements()) {
                const candidate = windows.getNext() as Window;
                if (
                  !candidate.closed &&
                  candidate.document.querySelector(
                    ".llm-mermaid-window-viewport .llm-figure-panels",
                  )
                )
                  viewer = candidate;
              }
              if (!viewer) await Zotero.Promise.delay(30);
            }
            assert.exists(viewer);
            try {
              const doc = viewer!.document;
              const full = doc.querySelector<HTMLImageElement>(
                "img.llm-mermaid-window-media",
              )!;
              const toggles =
                doc.querySelectorAll<HTMLButtonElement>(".llm-figure-panel");
              assert.equal(toggles[0].getAttribute("aria-pressed"), "true");
              assert.equal(full.src, original);
              toggles[1].click();
              assert.include(full.style.clipPath, "60%");
              toggles[0].click();
              assert.equal(full.style.clipPath, "");
            } finally {
              viewer?.close();
            }
          },
        },
      );
      assert.equal(shown.answerFigures, 1);
      assert.equal(shown.stripImages, 0);
      assert.equal(shown.selection, "B");
    });

    it("falls back to the whole crop for absent, overlapping or unrecognized panels", async function () {
      for (const source of [
        undefined,
        [panels[0], { ...panels[1], left: 0.1 }],
        [panels[0], panels[0]],
      ]) {
        const shown = await renderAnswer("[[figure:F_fig2:A]]", {
          panels: source,
        });
        assert.equal(shown.panelCount, 0);
        assert.equal(shown.answerFigures, 1);
      }
      const known = await renderAnswer("[[figure:F_fig2:Z]]", { panels });
      assert.equal(known.selection, "Whole figure");
      assert.equal(known.answerFigures, 1);
      assert.notInclude(known.text, "[[figure:");
    });

    it("shows a placed figure inline once and leaves it out of the strip", async function () {
      const shown = await renderAnswer(
        "Intro sentence.\n\n[[figure:F_fig2]]\n\nThe dashed line is the control.",
      );
      assert.equal(shown.answerFigures, 1, "the figure is in the answer");
      assert.equal(shown.stripImages, 0, "the strip does not repeat it");
      assert.equal(shown.traceImages, 0, "the folded trace does not either");
      assert.isTrue(shown.figureFollowsIntro, "it stands where the token was");
      assert.notInclude(shown.text, "[[figure:");
      assert.include(shown.text, "The dashed line is the control.");
    });

    it("removes a token whose figure no tool returned", async function () {
      const shown = await renderAnswer(
        "Intro.\n\n[[figure:F_unknown]]\n\nEnd.",
      );
      assert.equal(shown.answerFigures, 0);
      assert.notInclude(shown.text, "[[figure:");
      assert.equal(
        shown.stripImages,
        1,
        "the extracted crop stays in the strip",
      );
    });

    it("shows the crop inside the trace while the answer streams", async function () {
      const shown = await renderAnswer("Intro.\n\n[[figure:F_fig2]]\n\nMore", {
        streaming: true,
      });
      assert.equal(shown.answerFigures, 0, "no figure in the answer yet");
      assert.notInclude(shown.text, "[[figure:", "the token is hidden");
      assert.equal(shown.traceImages, 1, "the trace step shows the crop");
      assert.isTrue(
        shown.traceFigureInsideActivity,
        "it scrolls with the activity rows",
      );
      assert.equal(shown.stripImages, 0, "no separate block below the trace");
    });

    it("keeps the caption when the crop file is gone", async function () {
      const shown = await renderAnswer("Intro.\n\n[[figure:F_fig2]]", {
        missingCrop: true,
      });
      assert.include(shown.unavailable || "", "Figure 2, page 4");
      assert.include(shown.unavailable || "", "no longer available");
    });
  });

  describe("saving", function () {
    it("embeds a placed figure as a note image", async function () {
      const api = getApi();
      const dir = PathUtils.join(
        PathUtils.tempDir,
        `llm-answer-figure-note-${Date.now()}`,
      );
      await IOUtils.makeDirectory(dir, { createAncestors: true });
      const fixture = await api.createPaperWithPdfFixture({
        title: "Answer figure note",
        pages: ["Disposable note fixture."],
      });
      let noteId: number | undefined;
      try {
        const crop = await writePng(dir, "figure-2-p4.png");
        const result = await createAssistantResponseNote({
          destination: {
            kind: "item",
            item: Zotero.Items.get(fixture.parentItemId)!,
          },
          contentText: "Intro.\n\n[[figure:F_fig2:B]]\n\nEnd.",
          modelName: "test-model",
          answerFigures: indexAnswerFigures(
            collectAnswerFigures([figureResult(crop, "F_fig2")]),
          ),
        });
        noteId = result.noteId;
        assert.isUndefined(result.warnings);
        const html = Zotero.Items.get(noteId!)!.getNote();
        assert.match(html, /<img[^>]*data-attachment-key="[^"]+"/);
        assert.include(html, "Figure 2, page 4");
        assert.notInclude(html, "[[figure:");
        assert.notInclude(html, "file://");
        assert.equal(
          Zotero.Items.get(noteId!)!.getAttachments().length,
          1,
          "the crop is the note's one image",
        );
      } finally {
        if (noteId) await Zotero.Items.erase(noteId);
        await api.reset();
        await api.cleanupFixture(fixture);
        await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
      }
    });
  });
});
