import { assert } from "chai";
import { resolvedAgentRequest } from "../test/helpers/resolvedAgentRequest";
import { PdfService } from "../src/agent/services/pdfService";
import { ZoteroGateway } from "../src/agent/services/zoteroGateway";
import { createPaperReadTool } from "../src/agent/tools/read/paperRead";
import type { PaperReadFullResult } from "../src/agent/tools/read/fullReadModelView";
import type { AgentToolContext } from "../src/agent/types";
import { collectReaderSelectionDocuments } from "../src/services/pdf/readerSelection";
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

async function waitForBlockViewer(kind: string): Promise<Window> {
  for (let n = 0; n < 120; n++) {
    const windows = (Services as any).wm.getEnumerator(null);
    while (windows.hasMoreElements()) {
      const candidate = windows.getNext() as Window;
      if (candidate.closed || candidate.document.title.toLowerCase() !== kind)
        continue;
      const page = candidate.document.querySelector(
        ".llm-viewer-window-document:has(.llm-block-larger-view)",
      );
      // The DOM can arrive before the linked stylesheet.
      if (page && candidate.getComputedStyle(page)?.overflowY === "auto")
        return candidate;
    }
    await Zotero.Promise.delay(25);
  }
  throw new Error(`Timed out waiting for the ${kind} viewer`);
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
        const viewer = await waitForBlockViewer(kind);
        try {
          const article = viewer.document.querySelector(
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
            viewer.innerWidth - 100,
            "the block uses the available window width",
          );
          if (kind === "table") {
            for (const width of [680, 1120]) {
              viewer.resizeTo(width, 680);
              await Zotero.Promise.delay(120);
              const scroller =
                article.querySelector<HTMLElement>(".llm-table-scroll")!;
              assert.isAtMost(
                scroller.scrollWidth,
                scroller.clientWidth + 1,
                "prose columns wrap within the reading window",
              );
              const firstHeading = viewer.document.createRange();
              firstHeading.selectNodeContents(scroller.querySelector("th")!);
              assert.equal(
                firstHeading.getClientRects()?.length,
                1,
                "a short heading stays on one line",
              );
              const lastHeader = scroller
                .querySelector("th:last-child")!
                .getBoundingClientRect();
              assert.isAtMost(lastHeader.right, viewer.innerWidth);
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
          viewer.document
            .querySelector<HTMLButtonElement>(".llm-mermaid-window-btn")!
            .click();
          for (let n = 0; n < 100 && !viewer.closed; n++)
            await Zotero.Promise.delay(20);
          assert.isTrue(viewer.closed, "Close returns to the chat");
        } finally {
          if (!viewer.closed) viewer.close();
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

  async function comparisonFixture() {
    const lin =
      "We kept the day 1 weights fixed and decoded position with 82% accuracy on day 14.";
    const rao =
      "We refit the decoder on day 14 and reached 91% accuracy on held-out trials that day.";
    for (const [title, passage] of [
      ["Lin", `We tracked the same cells over the entire two weeks. ${lin}`],
      ["Rao", `Each session included training and test trials. ${rao}`],
    ]) {
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title,
          pages: [passage],
          creators: [title],
          date: title === "Lin" ? "2024" : "2025",
        }),
      );
    }
    // Use the very ids a runtime sees. Each score is in the second sentence
    // of its passage, beyond the first sentence eligible as a quote.
    const tool = createPaperReadTool(
      new PdfService(),
      {} as never,
      {} as never,
      new ZoteroGateway(),
    );
    const input = tool.validate!({
      mode: "full",
      targets: fixtures.map(({ parentItemId: itemId }) => ({ itemId })),
    });
    if (!input.ok) throw new Error("Invalid full read");
    const result = (await tool.execute(input.value, {
      request: resolvedAgentRequest({
        conversationKey: 0,
        mode: "agent",
        userText: "Compare the two decoders.",
        libraryID: Zotero.Libraries.userLibraryID,
      }),
      item: null,
      currentAnswerText: "",
      modelName: "workflow",
    } as unknown as AgentToolContext)) as PaperReadFullResult;
    assert.equal(result.status, "complete", JSON.stringify(result.warnings));
    const citations = ["82%", "91%"].map((score, i) => {
      const evidence = result.papers[i].exactEvidence.find((chunk) =>
        chunk.text.includes(score),
      );
      const citation = result.quoteCitations.find(
        (record) => record.id === evidence?.quoteCitationId,
      )!;
      assert.equal(citation.itemId, fixtures[i].parentItemId);
      assert.equal(citation.contextItemId, fixtures[i].pdfAttachmentId);
      assert.include(citation.quoteText, score);
      return citation;
    });
    const [a, b] = citations.map((c) => `[[cite:${c.id}]]`);
    const answer = [
      `Rao retrained the decoder ${b}.`,
      "",
      "| Study | Decoder training | Day 14 accuracy |",
      "| --- | --- | --- |",
      `| Lin (2024) | Day 1 only ${a} | 82% ${a} |`,
      `| Rao (2025) | Retrained on day 14 ${b} | 91% ${b} |`,
    ].join("\n");
    return { lin, rao, a, b, answer, citations };
  }

  function passageNumbers(el: Element) {
    return (
      Array.from(el.querySelectorAll(".llm-paper-cite-mark")) as HTMLElement[]
    ).map((mark) => mark.dataset.citationNumbers);
  }

  async function verifyPassageTarget(
    button: HTMLElement,
    fixture: WorkflowTestFixture,
  ) {
    const reader = (await Zotero.Reader.open(
      fixture.pdfAttachmentId,
    )) as _ZoteroTypes.ReaderTab;
    if (!reader) throw new Error("The cited PDF did not open");
    try {
      await reader._initPromise;
      await reader._waitForReader();
      const navigation = await api.observeCitationNavigationFocus(button);
      assert.isTrue(navigation.finished);
      assert.isTrue(
        collectReaderSelectionDocuments(reader).some((page) =>
          page.querySelector(".highlight.selected, .highlight"),
        ),
        "The larger viewer highlights the expected PDF",
      );
    } finally {
      reader.close();
    }
  }

  it("compares only adjacent verified originals, keeping both PDF links in a wider view", async function () {
    const { citations } = await comparisonFixture();
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const host = Zotero.getMainWindow().document.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    const [first, second] = citations.map(
      (citation) => `[[quote:${citation.id}]]`,
    );
    const text = [
      "Here is how the decoders were trained.",
      first,
      second,
      "Same paper.",
      first,
      first,
      "Only one of these has a source.",
      first,
      "[[quote:missing]]",
      "Only the verified passages survive revalidation.",
      first,
      "[[quote:missing]]",
      second,
      "Separate comments.",
      first,
      "A different approach.",
      second,
    ].join("\n");
    await api.seedPanelStoredTurn(panel.panelId, "Compare the wording", text, {
      quoteCitations: citations,
      streaming: true,
    });
    assert.isNull(host.querySelector(".llm-passage-comparison"));
    await api.reloadPanelChatFromStore(panel.panelId);
    // Restored messages resolve their PDF targets in a background pass.
    for (
      let i = 0;
      i < 200 && host.querySelectorAll(".llm-passage-comparison").length < 2;
      i++
    )
      await Zotero.Promise.delay(25);
    const groups = host.querySelectorAll<HTMLElement>(
      ".llm-passage-comparison",
    );
    const remarks = Array.from(
      host.querySelectorAll(".llm-assistant-answer p"),
    ) as HTMLElement[];
    const single = remarks.find((p) =>
      p.textContent?.includes("Only one of these"),
    )!.nextElementSibling!;
    assert.isTrue(single.classList.contains("llm-quote-card"));
    assert.equal(single.getAttribute("data-quote-status"), "verified");
    assert.notInclude(host.textContent!, "[[quote:missing]]");
    assert.lengthOf(groups, 2);
    const group = groups[0];
    const check = (root: Element, wide: boolean) => {
      const cards = Array.from(
        root.querySelectorAll<HTMLElement>(".llm-quote-card"),
      ) as HTMLElement[];
      assert.lengthOf(cards, 2);
      for (const [i, card] of cards.entries()) {
        assert.equal(card.dataset.quoteCitationId, citations[i].id);
        assert.equal(card.dataset.quoteStatus, "verified");
        assert.equal(card.dataset.expanded, "true");
        assert.include(
          card.querySelector(".llm-quote-card-body")!.textContent!,
          i ? "91%" : "82%",
        );
        assert.isOk(card.querySelector(".llm-citation-icon"));
        assert.isAtMost(card.scrollWidth, card.clientWidth + 1);
      }
      const [a, b] = cards.map((card) => card.getBoundingClientRect());
      if (wide) {
        assert.closeTo(a.top, b.top, 1);
        assert.isBelow(a.right, b.left);
      } else assert.isBelow(a.bottom, b.top);
    };
    const open = group.querySelector<HTMLButtonElement>(":scope > button")!;
    for (const width of [320, 720, 280]) {
      host.style.width = `${width}px`;
      check(group, width > 500);
      check(groups[1], width > 500);
      assert.equal(open.getBoundingClientRect().width > 0, width < 500);
    }
    open.click();
    const viewer = await waitForBlockViewer("compare passages");
    try {
      check(viewer.document.querySelector(".llm-block-larger-view")!, true);
      assert.isNull(viewer.document.querySelector(".llm-passage-comparison"));
      const links = viewer.document.querySelectorAll<HTMLElement>(
        ".llm-quote-card .llm-citation-icon",
      );
      assert.lengthOf(links, 2);
      for (const [index, fixture] of fixtures.entries()) {
        await verifyPassageTarget(links[index], fixture);
      }
    } finally {
      viewer.close();
    }
  });

  it("keeps table text and the viewer canvas on the same Zotero theme", async function () {
    const { answer, citations } = await comparisonFixture();
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    await api.seedPanelStoredTurn(panel.panelId, "Compare", answer, {
      quoteCitations: citations,
    });
    const doc = Zotero.getMainWindow().document;
    const expand = doc.querySelector<HTMLButtonElement>(
      `[data-workflow-panel-id="${panel.panelId}"] .llm-paper-comparison .llm-content-bar-fullview`,
    )!;
    // On macOS Zotero can change its material colors without a dark window class.
    const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
    doc.documentElement.append(style);
    try {
      for (const dark of [true, false]) {
        const surface = dark ? "#202020" : "#ffffff";
        style.textContent = `:root {
          --material-background: ${surface} !important;
          --material-sidepane: ${surface} !important;
          --fill-primary: ${dark ? "#ffffff" : "#202020"} !important;
        }`;
        expand.click();
        const win = await waitForBlockViewer("table");
        try {
          const page = win.document.querySelector(
            ".llm-viewer-window-document",
          )!;
          const cell = page.querySelector("tbody td:last-child")!;
          const foreground = win.getComputedStyle(cell)!.color;
          const background = win.getComputedStyle(page)!.backgroundColor;
          assert.equal(
            foreground,
            dark ? "rgb(255, 255, 255)" : "rgb(32, 32, 32)",
          );
          const channels = background.match(/\d+/g)?.map(Number) || [];
          assert.lengthOf(channels, 3, "the canvas is opaque");
          assert.isTrue(
            channels.every((value) => (dark ? value < 80 : value > 200)),
            `The viewer drew ${foreground} text on ${background}`,
          );
        } finally {
          win.close();
        }
      }
    } finally {
      style.remove();
    }
  });

  it("keeps a stored comparison readable by measure in a narrow answer and by paper in the full table", async function () {
    const { lin, rao, answer, citations } = await comparisonFixture();
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const doc = Zotero.getMainWindow().document;
    const host = doc.querySelector<HTMLElement>(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    )!;
    host.style.width = "320px";
    await api.seedPanelStoredTurn(
      panel.panelId,
      "Compare these studies",
      answer,
      { quoteCitations: citations, streaming: true },
    );
    const streaming = host.querySelector(
      ".llm-assistant-answer .llm-copyable-flat-table",
    )!;
    assert.isOk(
      streaming,
      "the original table remains readable while streaming",
    );
    assert.include(streaming.textContent!, "82%");
    assert.notMatch(streaming.textContent!, /LLMPAPERCITE|\[\[cite:/);
    assert.isNull(
      host.querySelector(".llm-paper-comparison, .llm-paper-cite-mark"),
    );
    // Streaming is transient. A fresh read must resolve the saved evidence.
    await api.reloadPanelChatFromStore(panel.panelId);
    const block = host.querySelector<HTMLElement>(
      ".llm-assistant-answer .llm-paper-comparison",
    )!;
    assert.isOk(block, "the comparison survives a fresh load from Zotero");
    const scroller = block.querySelector<HTMLElement>(".llm-table-scroll")!;
    assert.deepEqual(passageNumbers(block), ["2", "2", "1", "1"]);
    assert.isAbove(scroller.clientWidth, 0);
    const expand = block.querySelector<HTMLButtonElement>(
      ".llm-content-bar-fullview",
    )!;
    assert.equal(expand.getAttribute("aria-label"), "Full table");
    const [training, accuracy] = Array.from(
      block.querySelectorAll(".llm-measure-heading"),
    ) as HTMLElement[];
    const [linMethod, linScore, raoMethod, raoScore] = Array.from(
      block.querySelectorAll("td[data-study]"),
    ) as HTMLElement[];
    assert.equal(linMethod.dataset.study, "Lin (2024)");
    assert.equal(raoScore.dataset.study, "Rao (2025)");
    const visualOrder = [
      training,
      linMethod,
      raoMethod,
      accuracy,
      linScore,
      raoScore,
      expand,
    ];
    for (const width of [280, 320, 700, 320]) {
      host.style.width = `${width}px`;
      const bounds = visualOrder.map((node) => node.getBoundingClientRect());
      if (width === 700) {
        assert.equal(
          bounds[0].top,
          bounds[3].top,
          "the wide answer is a table",
        );
        assert.equal(bounds[1].top, bounds[4].top);
        continue;
      }
      assert.isAtMost(scroller.scrollWidth, scroller.clientWidth + 1);
      for (let i = 1; i < bounds.length; i++) {
        assert.isAtLeast(
          bounds[i].top,
          bounds[i - 1].bottom - 1,
          "each measure precedes its studies",
        );
      }
    }
    const chip = linMethod.querySelector<HTMLButtonElement>(
      ".llm-web-source-chip",
    )!;
    assert.include(chip.getAttribute("aria-description")!, "Lin (2024)");
    chip.click();
    assert.equal(chip.getAttribute("aria-expanded"), "true");
    assert.include(
      doc.querySelector(".llm-paper-source-popover")!.textContent!,
      lin,
    );
    assert.equal(
      doc.activeElement,
      chip,
      "a click gives Escape to the passage",
    );
    chip.dispatchEvent(
      new (doc.defaultView as any).KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
      }),
    );
    assert.equal(doc.activeElement, chip);
    assert.isNull(doc.querySelector(".llm-paper-source-popover"));
    expand.click();
    const viewer = await waitForBlockViewer("table");
    try {
      const full = viewer.document.querySelector<HTMLElement>(
        ".llm-block-larger-view",
      )!;
      assert.notInclude(block.dataset.llmCopySource!, "LLMPAPERCITE");
      assert.include(block.dataset.llmCopySource!, "82% (Lin, 2024)");
      assert.isNull(full.querySelector(".llm-paper-comparison"));
      assert.notInclude(full.textContent!, "LLMPAPERCITE");
      assert.deepEqual(passageNumbers(full), passageNumbers(block));
      full.querySelector<HTMLButtonElement>(".llm-render-copy-btn")!.click();
      await Zotero.Promise.delay(100);
      assert.equal(
        api.readReaderInlineAskClipboard().trim(),
        block.dataset.llmCopySource,
      );
      const source = full.querySelector<HTMLButtonElement>(
        "tbody tr:last-child td:last-child .llm-web-source-chip",
      )!;
      source.click();
      source.dispatchEvent(
        new (viewer as any).KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      assert.isFalse(
        viewer.closed,
        "Escape dismisses the passage before the table",
      );
      assert.isNull(viewer.document.querySelector(".llm-paper-source-popover"));
      source.click();
      const passage = viewer.document.querySelector(
        ".llm-paper-source-popover",
      )!;
      assert.include(passage.textContent!, rao);
      await verifyPassageTarget(
        passage.querySelector<HTMLElement>(".llm-citation-icon")!,
        fixtures[1],
      );
    } finally {
      viewer.close();
    }
  });

  it("keeps citations in a transposed comparison when moved to the standalone side panel", async function () {
    const { a, b, citations, rao } = await comparisonFixture();
    const text = [
      "| 指標 | Lin (2024) | Rao (2025) |",
      "| --- | --- | --- |",
      `| Decoder training | Day 1 only ${a} | Retrained on day 14 ${b} |`,
      `| Day 14 accuracy | **82%** ${a} | 91% ${b} |`,
    ].join("\n");
    await api.openStandaloneForItem(fixtures[0].parentItemId);
    await api.seedStandaloneConversation([
      {
        role: "user",
        text: "Does the higher score show greater stability?",
        paperContexts: fixtures.map((paper, index) => ({
          itemId: paper.parentItemId,
          contextItemId: paper.pdfAttachmentId,
          title: index ? "Rao" : "Lin",
          firstCreator: index ? "Rao" : "Lin",
          year: index ? "2025" : "2024",
        })),
      },
      { role: "assistant", text, quoteCitations: citations },
    ]);
    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
    const doc = win.document;
    const block = doc.querySelector<HTMLElement>(
      ".llm-assistant-answer .llm-paper-comparison",
    )!;
    assert.isOk(block);
    block.style.width = "292px";
    const last = block.querySelector<HTMLElement>(
      "tr:last-child td:last-child",
    )!;
    assert.equal(last.dataset.study, "Rao (2025)");
    assert.isAbove(
      last.getBoundingClientRect().top,
      last.previousElementSibling!.getBoundingClientRect().top,
    );
    const fullTable = block.querySelector<HTMLButtonElement>(
      ".llm-content-bar-fullview",
    )!;
    assert.equal(win.getComputedStyle(fullTable.parentElement!)!.opacity, "1");
    assert.isAbove(
      Number.parseFloat(win.getComputedStyle(fullTable)!.fontSize),
      0,
    );
    await new Promise<void>((resolve) =>
      win.requestAnimationFrame(() => resolve()),
    );
    await api.captureStandaloneScreenshot(
      `${Zotero.DataDirectory.dir}/paper-comparison.png`,
    );
    const rect = last.getBoundingClientRect();
    const atLabel = doc.elementFromPoint(
      rect.left + 5,
      rect.top + rect.height / 2,
    ) as HTMLElement;
    assert.equal(
      atLabel,
      last.querySelector(".llm-web-source-chip"),
      "the study label reaches the same button as the number",
    );
    atLabel.click();
    assert.include(
      doc.querySelector(".llm-paper-source-popover")!.textContent!,
      rao,
    );
    atLabel.click();
    assert.isNull(doc.querySelector(".llm-paper-source-popover"));
    block.querySelector<HTMLButtonElement>(".llm-side-move-btn")!.click();
    const tab = doc.querySelector<HTMLElement>(
      '.llm-standalone-side-panel-item-body[data-item-kind="table"]',
    )!;
    assert.deepEqual(passageNumbers(tab), ["1", "2", "1", "2"]);
    assert.equal(
      tab.querySelector<HTMLElement>(".llm-copyable-flat-table")!.dataset
        .llmCopySource,
      block.dataset.llmCopySource,
    );
    tab
      .querySelector<HTMLButtonElement>(
        "tr:last-child td:last-child .llm-web-source-chip",
      )!
      .click();
    assert.include(
      doc.querySelector(".llm-paper-source-popover")!.textContent!,
      rao,
    );
  });

  it("retains both web links and passage numbers when enlarging a mixed-source table", async function () {
    const { answer, citations } = await comparisonFixture();
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const url = "https://example.org/decoder";
    await api.seedTaskProgressConversation({
      panelId: panel.panelId,
      turns: [
        {
          user: { text: "Compare with the online protocol" },
          answer,
          quoteCitations: citations,
          events: [
            {
              type: "final",
              text: answer,
              webSourceAnchors: [
                {
                  offset: answer.indexOf("Day 1 only") + "Day 1 only".length,
                  sources: [
                    {
                      sourceId: "web_1",
                      url,
                      hostname: "example.org",
                      organization: "Methods",
                      title: "Decoder protocol",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    await api.reopenTaskProgressConversation({ panelId: panel.panelId });
    const doc = Zotero.getMainWindow().document;
    const selector = `[data-workflow-panel-id="${panel.panelId}"] .llm-assistant-answer .llm-copyable-flat-table`;
    for (
      let i = 0;
      i < 100 && !doc.querySelector(`${selector} .llm-web-source-chip-sites`);
      i++
    )
      await Zotero.Promise.delay(25);
    const block = doc.querySelector<HTMLElement>(selector)!;
    assert.isFalse(block.classList.contains("llm-paper-comparison"));
    assert.include(block.dataset.llmCopySource!, url);
    assert.notMatch(
      block.dataset.llmCopySource!,
      /LLMPAPERCITE|LLMWEBSOURCEANCHOR/,
    );
    block
      .querySelector<HTMLButtonElement>(".llm-content-bar-fullview")!
      .click();
    const viewer = await waitForBlockViewer("table");
    try {
      const full = viewer.document.querySelector(".llm-block-larger-view")!;
      assert.deepEqual(passageNumbers(full), ["2", "2", "1", "1"]);
      assert.isOk(
        full.querySelector("tbody td:nth-child(2) .llm-web-source-chip-sites"),
      );
    } finally {
      viewer.close();
    }
  });

  it("leaves partial, ambiguous, single-paper and ordinary tables in their original form", async function () {
    const { a, b, answer, citations } = await comparisonFixture();
    const matrix = answer.slice(answer.indexOf("| Study"));
    const tables = [
      matrix.replace(`82% ${a}`, "Not reported"),
      matrix.replace(`91% ${b}`, `91% ${a}`),
      matrix.replaceAll(b, a),
      matrix.replaceAll(` ${a}`, "").replaceAll(` ${b}`, ""),
      matrix
        .replace(`82% ${a}`, `"${citations[0].quoteText}" ${a}`)
        .replace(`91% ${b}`, "Not reported"),
      matrix.replace(
        `82% ${a}`,
        `82% [[cite:${citations[0].id},${citations[1].id}]]`,
      ),
      matrix.replace(`82% ${a}`, "82% [[cite:missing]]"),
      matrix,
    ];
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    await api.seedPanelStoredTurn(
      panel.panelId,
      "Compare",
      [...tables, `[[quote:${citations[0].id}]]`].join("\n\n"),
      { quoteCitations: citations },
    );
    const doc = Zotero.getMainWindow().document;
    const blocks = Array.from(
      doc.querySelectorAll(
        `[data-workflow-panel-id="${panel.panelId}"] .llm-assistant-answer .llm-copyable-flat-table`,
      ),
    ) as HTMLElement[];
    assert.lengthOf(blocks, tables.length);
    assert.deepEqual(
      blocks.map((el) => el.classList.contains("llm-paper-comparison")),
      [false, false, false, false, false, false, false, true],
    );
    for (const block of blocks)
      assert.notMatch(
        block.dataset.llmCopySource!,
        /LLMPAPERCITE|\[\[quote-occurrence:|\[\[cite:/,
      );
    assert.include(blocks[0].textContent!, "Not reported");
    assert.equal(blocks[3].dataset.llmCopySource, tables[3]);
    assert.include(blocks[4].dataset.llmCopySource!, citations[0].quoteText);
    assert.isOk(
      blocks[7]
        .closest(".llm-assistant-answer")!
        .querySelector(".llm-quote-card"),
    );
  });

  it("opens one completed embedded-panel response without surrounding chat UI", async function () {
    const { answer, citations } = await comparisonFixture();
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const prompt = "PANEL_PROMPT_MUST_NOT_APPEAR";
    const seeded = await api.seedPanelStoredTurn(
      panel.panelId,
      prompt,
      answer,
      {
        modelName: "Workflow Model",
        quoteCitations: citations,
      },
    );
    const host = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    );
    assert.isOk(host, "workflow panel host should be mounted");

    const button = clickResponseExpand(host!, seeded.assistantTimestamp);
    assert.equal(button.title, "Open response in larger view");
    const responseWin = await waitForResponseDocument();
    assertResponseOnlyDocument(
      responseWin,
      "Workflow Model",
      "Retrained on day 14",
      prompt,
    );
    const doc = responseWin.document;
    const mark = doc.querySelector<HTMLButtonElement>(
      ".llm-paper-comparison tbody .llm-web-source-chip",
    )!;
    mark.click();
    assert.isOk(doc.querySelector(".llm-paper-source-popover"));
    const escape = () =>
      mark.dispatchEvent(
        new (responseWin as any).KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    escape();
    assert.isFalse(responseWin.closed);
    assert.isNull(doc.querySelector(".llm-paper-source-popover"));
    escape();
    for (let n = 0; n < 100 && !responseWin.closed; n++)
      await Zotero.Promise.delay(20);
    assert.isTrue(responseWin.closed, "a second Escape returns to chat");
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
