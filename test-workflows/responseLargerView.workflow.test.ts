import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

function getResponseDocumentWindow(): Window | null {
  return (
    (Services as any).wm?.getMostRecentWindow?.(
      "llmforzotero:response-document",
    ) || null
  );
}

async function waitForResponseDocument(): Promise<Window> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const win = getResponseDocumentWindow();
    const root = win?.document?.getElementById(
      "llmforzotero-standalone-response-document-root",
    );
    if (win && !win.closed && root?.textContent?.trim()) return win;
    await Zotero.Promise.delay(25);
  }
  throw new Error("Timed out waiting for the larger response view");
}

function clickResponseExpand(
  root: Element,
  assistantTimestamp: number,
): HTMLButtonElement {
  const button = root.querySelector(
    `.llm-message-action-expand[data-assistant-timestamp="${assistantTimestamp}"]`,
  ) as HTMLButtonElement | null;
  assert.isOk(button, "larger-view footer action should be rendered");
  // Panel-specific extra actions (the standalone window's "Ask in side chat")
  // sit between delete and expand; the built-in order is what counts.
  const order = Array.from(button!.parentElement?.children || [])
    .filter((node) => !(node as HTMLElement).dataset.extraAction)
    .map((node) => (node as HTMLElement).dataset.responseAction || "retry");
  assert.deepEqual(order.slice(-2), ["delete", "expand"]);
  button!.click();
  return button!;
}

function assertResponseOnlyDocument(
  win: Window,
  modelName: string,
  answerText: string,
  promptText: string,
): void {
  const doc = win.document;
  const root = doc.getElementById(
    "llmforzotero-standalone-response-document-root",
  );
  assert.isOk(root, "response document root should exist");
  assert.equal(doc.title, `Response from ${modelName}`);
  assert.equal(
    root!.querySelector(".llm-response-document-window-title")?.textContent,
    `Response from ${modelName}`,
  );
  assert.include(root!.textContent || "", answerText);
  assert.notInclude(root!.textContent || "", promptText);
  assert.isNull(root!.querySelector("#llm-input"));
  assert.isNull(root!.querySelector(".llm-agent-reasoning"));
  assert.isNull(root!.querySelector(".llm-agent-trace"));
  assert.isNull(root!.querySelector(".llm-standalone-sidebar"));
}

describe("workflow: per-response larger document view", function () {
  this.timeout(60_000);
  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];

  before(function () {
    // Resolved at run time: an earlier suite may have restarted the plugin.
    api = getWorkflowTestApi();
  });

  afterEach(async function () {
    getResponseDocumentWindow()?.close();
    await api.closeStandalone();
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await api.cleanupFixture(fixture);
    }
    await api.reset();
  });

  for (const surface of ["sidebar", "standalone"] as const) {
    it(`opens a single table, equation, or code block from the ${surface} chat`, async function () {
      const fixture = await api.createPaperWithPdfFixture({
        title: "Reading chat blocks",
        pdfTitle: "Reading preview",
      });
      fixtures.push(fixture);
      const answer = [
        "Surrounding answer text.",
        [
          "| Paper | Question and system | Evidence | Interpretation | Follow-up | Comparison |",
          "| --- | --- | --- | --- | --- | --- |",
          "| Study A | How do response patterns change across repeated sessions? | Same images recorded on several days | Compare early and late responses within each participant | Two weeks | Between sessions |",
          "| Study B | Do two tasks show similar changes? | Both tasks repeated after a delay | Compare the same task across recording days | Six months | Within tasks |",
        ].join("\n"),
        "$$\nE = \\frac{a}{b}\n$$",
        "```python\n" +
          Array.from({ length: 24 }, (_, i) => `print(${i})`).join("\n") +
          "\n```",
        "An inline equation $a+b$.",
      ].join("\n\n");
      let host: Element;
      if (surface === "sidebar") {
        const panel = await api.renderPanelForItem(fixture.parentItemId);
        await api.seedPanelStoredTurn(panel.panelId, "Compare", answer);
        host = Zotero.getMainWindow().document.querySelector(
          `[data-workflow-panel-id="${panel.panelId}"]`,
        )!;
      } else {
        await api.openStandaloneForItem(fixture.parentItemId);
        await api.seedStandaloneConversation([
          { role: "user", text: "Compare" },
          { role: "assistant", text: answer },
        ]);
        host = (
          Zotero as any
        ).LLMForZotero.data.standaloneWindow.document.querySelector(
          ".llm-standalone-content",
        );
      }

      const sourceRoot = host.querySelector(".llm-assistant-answer")!;
      assert.isNull(
        sourceRoot.querySelector(".llm-copyable-inline .llm-content-bar"),
      );
      for (const [kind, selector, content] of [
        ["table", ".llm-copyable-flat-table", "table"],
        ["equation", ".llm-copyable-flat-math", ".katex"],
        ["code", ".llm-copyable-plain-code", "pre code"],
      ]) {
        const block = sourceRoot.querySelector<HTMLElement>(selector)!;
        const source = block.dataset.llmCopySource!;
        const bar = block.querySelector(":scope > .llm-content-bar")!;
        const expand = bar.querySelector<HTMLButtonElement>(
          ".llm-content-bar-fullview",
        )!;
        const move = bar.querySelector<HTMLButtonElement>(".llm-side-move-btn");
        assert.equal(expand.getAttribute("aria-label"), "Open in larger view");
        assert.equal(Boolean(move), surface === "standalone");
        expand.click();
        let viewer: Window | undefined;
        try {
          for (let n = 0; n < 120 && !viewer; n++) {
            const windows = (Services as any).wm.getEnumerator(null);
            while (windows.hasMoreElements()) {
              const candidate = windows.getNext() as Window;
              if (
                !candidate.closed &&
                candidate.document.title.toLowerCase() === kind &&
                candidate.document.querySelector(".llm-block-larger-view")
              )
                viewer = candidate;
            }
            if (!viewer) await Zotero.Promise.delay(25);
          }
          assert.isOk(viewer, kind + " viewer opened");
          const article = viewer!.document.querySelector(
            ".llm-block-larger-view",
          )!;
          assert.isOk(
            article.querySelector(content),
            `${surface} ${kind}: ${article.innerHTML.slice(0, 440)}`,
          );
          assert.equal(
            article.querySelector<HTMLElement>(selector)?.dataset.llmCopySource,
            source,
          );
          assert.isAbove(
            article.getBoundingClientRect().width,
            viewer!.innerWidth - 100,
            "the block uses the available window width",
          );
          if (kind === "table") {
            for (const width of [680, 1120]) {
              viewer!.resizeTo(width, 680);
              await Zotero.Promise.delay(120);
              const scroller =
                article.querySelector<HTMLElement>(".llm-table-scroll")!;
              assert.isAtMost(
                scroller.scrollWidth,
                scroller.clientWidth + 1,
                "prose columns wrap within the reading window",
              );
              const firstHeading = viewer!.document.createRange();
              firstHeading.selectNodeContents(scroller.querySelector("th")!);
              assert.equal(
                firstHeading.getClientRects()?.length,
                1,
                "a short heading stays on one line",
              );
              const lastHeader = scroller
                .querySelector("th:last-child")!
                .getBoundingClientRect();
              assert.isAtMost(lastHeader.right, viewer!.innerWidth);
              const tools = article
                .querySelector(".llm-content-bar")!
                .getBoundingClientRect();
              assert.isAtMost(
                tools.bottom,
                lastHeader.top,
                "the actions clear every column heading",
              );
            }
          }
          assert.notInclude(
            article.textContent || "",
            "Surrounding answer text.",
          );
          assert.isNull(
            article.querySelector(
              ".llm-content-bar-fullview, .llm-side-move-btn, .llm-content-fold-btn",
            ),
          );
          viewer!.document
            .querySelector<HTMLButtonElement>(".llm-mermaid-window-btn")!
            .click();
          for (let n = 0; n < 100 && !viewer!.closed; n++)
            await Zotero.Promise.delay(20);
          assert.isTrue(viewer!.closed, "Close returns to the chat");
        } finally {
          if (viewer && !viewer.closed) viewer.close();
        }
        if (move) {
          assert.equal(expand.nextElementSibling, move);
          move.click();
          const target = host.ownerDocument.querySelector(
            `.llm-standalone-side-panel-item-body[data-item-kind="${kind}"]`,
          )!;
          assert.isAbove(target.getBoundingClientRect().width, 0);
          assert.isOk(target.querySelector(content));
          assert.equal(
            target.querySelector<HTMLElement>(selector)?.dataset.llmCopySource,
            source,
          );
          assert.isNull(target.querySelector(".llm-side-move-btn"));
          move.click();
          assert.lengthOf(
            host.ownerDocument.querySelectorAll(
              `.llm-standalone-side-panel-item-body[data-item-kind="${kind}"]`,
            ),
            1,
          );
        }
      }
    });
  }

  it("opens one completed embedded-panel response without surrounding chat UI", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Larger Response Panel Paper",
      pdfTitle: "Larger Response Panel PDF",
    });
    fixtures.push(fixture);
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const prompt = "PANEL_PROMPT_MUST_NOT_APPEAR";
    const answer = "Panel answer shown in the larger response view.";
    const seeded = await api.seedPanelStoredTurn(
      panel.panelId,
      prompt,
      answer,
      {
        modelName: "Workflow Model",
      },
    );
    const host = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    );
    assert.isOk(host, "workflow panel host should be mounted");

    const button = clickResponseExpand(host!, seeded.assistantTimestamp);
    assert.equal(button.title, "Open response in larger view");
    const responseWin = await waitForResponseDocument();
    assertResponseOnlyDocument(responseWin, "Workflow Model", answer, prompt);
  });

  it("opens one completed standalone-chat response without the standalone chat shell", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Larger Response Standalone Paper",
      pdfTitle: "Larger Response Standalone PDF",
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    const prompt = "STANDALONE_PROMPT_MUST_NOT_APPEAR";
    const answer = "Standalone answer shown in the larger response view.";
    const assistantTimestamp = Date.now();
    await api.seedStandaloneConversation([
      { role: "user", text: prompt, timestamp: assistantTimestamp - 1 },
      {
        role: "assistant",
        text: answer,
        timestamp: assistantTimestamp,
        modelName: "Standalone Workflow Model",
      },
    ]);
    const standaloneWin = (Zotero as any).LLMForZotero?.data
      ?.standaloneWindow as Window | undefined;
    const content = standaloneWin?.document?.querySelector(
      ".llm-standalone-content",
    );
    assert.isOk(content, "standalone chat content should be mounted");

    clickResponseExpand(content!, assistantTimestamp);
    const responseWin = await waitForResponseDocument();
    assertResponseOnlyDocument(
      responseWin,
      "Standalone Workflow Model",
      answer,
      prompt,
    );
  });
});
