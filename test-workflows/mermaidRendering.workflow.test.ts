import { assert } from "chai";
import { createInlineMermaidSvgElement } from "../src/modules/contextPanel/mermaidSvg";
import { getSelectedTextWithinBubble } from "../src/modules/contextPanel/textUtils";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { usePlainChatMode } from "./helpers/plainChatMode";

const chart = [
  "flowchart TD",
  '  A["输入图像"] --> B["第一阶段 · 粗定位"]',
  '  B --> C["特征编码"]',
  '  C --> D["解码器 A"]',
  '  C --> E["解码器 B"]',
  '  D --> F["结果汇总"]',
  "  E --> F",
].join("\n");
const message =
  "Diagram\n\n```mermaid\n" + chart + "\n```\n\nFollowing paragraph.";

async function waitFor<T>(
  read: () => T | null | undefined,
  label: string,
): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = read();
    if (value) return value;
    await Zotero.Promise.delay(50);
  }
  throw new Error(label);
}

function nodes(svg: SVGSVGElement) {
  return Array.from(svg.querySelectorAll(".node")) as SVGGraphicsElement[];
}

function checkDiagram(svg: SVGSVGElement) {
  const box = svg.viewBox.baseVal;
  const bounds = svg.getBBox();
  const labels = nodes(svg);
  assert.lengthOf(labels, 6);
  assert.include(svg.textContent, "第一阶段");
  assert.include(svg.textContent, "结果汇总");
  for (const node of labels) {
    const label = node.querySelector("foreignObject, text")!;
    const rect = label.getBoundingClientRect();
    assert.isAbove(rect.width, 0, "label width for " + node.textContent);
    assert.isAbove(rect.height, 0, "label height for " + node.textContent);
  }
  // A hidden Mermaid sandbox used to return just the diagram padding.
  assert.isAbove(bounds.height, 200);
  assert.isAtMost(box.y, bounds.y + 1);
  assert.isAtMost(box.x, bounds.x + 1);
  assert.isAtLeast(box.y + box.height, bounds.y + bounds.height - 1);
  assert.isAtLeast(box.x + box.width, bounds.x + bounds.width - 1);
}

describe("workflow: Mermaid layout", function () {
  this.timeout(60000);
  usePlainChatMode();
  it("rejects a collapsed graph before caching but allows empty edge labels", function () {
    const doc = Zotero.getMainWindow().document;
    const parse = (body: string) =>
      createInlineMermaidSvgElement(
        doc,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-24 -24 48 48">' +
          body +
          "</svg>",
        "diagram",
      );
    const edge = '<foreignObject width="0" height="0" />';
    const node =
      '<foreignObject width="0" height="0"><div xmlns="http://www.w3.org/1999/xhtml">文字</div></foreignObject>';
    assert.isNull(parse(edge + node));
    assert.isOk(parse(edge + node.replace(/="0"/g, '="20"')));
    assert.isOk(parse('<text x="0" y="0">A</text>'));
  });
  it("uses the visible copy's own arrowheads when another copy is hidden", function () {
    const doc = Zotero.getMainWindow().document;
    const markup = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40">',
      "<style>#test-pointEnd path { fill: #333; }</style>",
      '<marker id="test-pointEnd"><path d="M0 0L10 5L0 10Z"/></marker>',
      '<path d="M0 20L90 20" marker-end="url(#test-pointEnd)"/>',
      '<text x="0" y="15">#test-pointEnd</text>',
      "</svg>",
    ].join("");
    const copy = () => createInlineMermaidSvgElement(doc, markup, "diagram")!;
    const hidden = copy();
    hidden.style.display = "none";
    doc.documentElement.appendChild(hidden);
    const visible = copy();
    try {
      doc.documentElement.appendChild(visible);
      const marker = visible.querySelector("marker")!;
      const edge = visible.querySelector("[marker-end]")!;
      assert.equal(edge.getAttribute("marker-end"), "url(#" + marker.id + ")");
      assert.isTrue(
        visible.contains(doc.getElementById(marker.id)),
        "the arrow must resolve inside its own SVG",
      );
      assert.include(
        visible.querySelector("style")!.textContent,
        "#" + marker.id + " path",
      );
      assert.equal(
        visible.querySelector("text")!.textContent,
        "#test-pointEnd",
      );
    } finally {
      hidden.remove();
      visible.remove();
    }
  });
  it("positions edge labels and sequence messages when a tab is hidden", async function () {
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Labelled diagrams",
    });
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const host = Zotero.getMainWindow().document.querySelector<HTMLElement>(
        '[data-workflow-panel-id="' + panel.panelId + '"]',
      )!;
      const display = host.style.display;
      host.style.display = "none";
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Two diagrams",
        message.replace("C --> D", "C -->|左分支| D") +
          "\n\n```mermaid\nsequenceDiagram\nResearcher->>Reader: 观察结果\nReader-->>Researcher: 确认\n```",
      );
      const previews = await waitFor(() => {
        const diagrams = Array.from(
          host.querySelectorAll<HTMLElement>(".llm-mermaid-preview"),
        ) as HTMLElement[];
        for (const el of diagrams)
          if (el.dataset.mermaidState === "error")
            throw new Error(
              (el.dataset.llmMermaidSource || "").split("\n")[0] +
                " " +
                (el.textContent || "Render failed"),
            );
        return diagrams.length === 2 &&
          diagrams.every((el) => el.dataset.mermaidState === "rendered")
          ? diagrams
          : null;
      }, "Missing diagrams");
      host.style.display = display;
      checkDiagram(previews[0].querySelector<SVGSVGElement>("svg")!);
      assert.include(previews[0].textContent, "左分支");
      const seq = previews[1].querySelector<SVGSVGElement>("svg")!;
      assert.include(seq.textContent, "观察结果");
      assert.isAbove(seq.viewBox.baseVal.width, 100);
      assert.isAbove(seq.viewBox.baseVal.height, 100);
    } finally {
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });
  it("quotes a diagram as its source when a drag covers it, and only the picked boxes otherwise", async function () {
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Diagram quote",
    });
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const selection = win.getSelection()!;
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const host = doc.querySelector<HTMLElement>(
        '[data-workflow-panel-id="' + panel.panelId + '"]',
      )!;
      const labelled = chart.replace("C --> D", "C -->|左分支| D");
      const fence = (source: string) => "```mermaid\n" + source + "\n```";
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Two diagrams",
        [
          "Opening words.",
          fence(chart),
          "Middle words.",
          fence(labelled),
          "Closing words.",
        ].join("\n\n"),
      );
      const svgs = await waitFor(() => {
        const found = Array.from(
          host.querySelectorAll(".llm-mermaid-preview svg"),
        ) as SVGSVGElement[];
        return found.length === 2 ? found : null;
      }, "Missing diagrams");
      const answer = svgs[0].closest<HTMLElement>(".llm-assistant-answer")!;
      const firstText = (root: Node) => {
        const walker = doc.createTreeWalker(root, 4);
        for (let n = walker.nextNode(); n; n = walker.nextNode())
          if (n.nodeValue?.trim()) return n as Text;
        throw new Error("No text");
      };
      const prose = (words: string) =>
        firstText(
          (Array.from(answer.querySelectorAll("p")) as HTMLElement[]).find(
            (p) => p.textContent === words,
          )!,
        );
      const quote = (from: Text, to: Text, end = to.length, start = 0) => {
        selection.setBaseAndExtent(from, start, to, end);
        return getSelectedTextWithinBubble(doc, answer);
      };
      const opening = prose("Opening words.");
      const middle = prose("Middle words.");
      for (const [i, source] of [chart, labelled].entries()) {
        const boxes = nodes(svgs[i]).map(firstText);
        const last = boxes[boxes.length - 1];
        const code = fence(source);
        assert.equal(quote(boxes[0], last), code, "first box to last box");
        const two = boxes[0].data + "\n" + boxes[1].data;
        assert.equal(quote(boxes[0], boxes[1]), two, "two boxes");
        assert.equal(quote(boxes[1], boxes[1]), boxes[1].data, "one box");
        const before = i ? middle : opening;
        const above = before.data + "\n\n";
        assert.equal(quote(before, last), above + code, "text to last box");
        if (!i)
          assert.equal(
            quote(before, boxes[1]),
            above + two,
            "text to second box",
          );
        const after = i ? prose("Closing words.") : middle;
        assert.equal(
          quote(boxes[0], after),
          code + "\n\n" + after.data,
          "first box to text below",
        );
        assert.equal(
          quote(last, after),
          last.data + "\n\n" + after.data,
          "last box to text below",
        );
      }
      const first = firstText(svgs[0]);
      assert.equal(
        quote(opening, first, 0),
        opening.data,
        "a drag that picks nothing in the diagram leaves it out",
      );
      assert.equal(
        quote(firstText(nodes(svgs[0])[0]), firstText(nodes(svgs[1])[5])),
        [fence(chart), middle.data, fence(labelled)].join("\n\n"),
        "one diagram into the next",
      );
    } finally {
      selection.removeAllRanges();
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });
  it("measures a hidden answer, keeps the graph out of the next paragraph and reopens it at full size", async function () {
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Diagram layout",
    });
    const doc = Zotero.getMainWindow().document;
    let viewer: Window | null = null;
    try {
      let panel = await api.renderPanelForItem(fixture.parentItemId);
      const host = () =>
        doc.querySelector<HTMLElement>(
          '[data-workflow-panel-id="' + panel.panelId + '"]',
        )!;
      const preview = () =>
        host().querySelector<HTMLElement>(".llm-mermaid-preview");
      const ready = () =>
        waitFor(() => {
          const el = preview();
          if (el?.dataset.mermaidState === "error")
            throw new Error(el.textContent || "Failed to render");
          return el?.dataset.mermaidState === "rendered" ? el : null;
        }, "No diagram rendered");
      const checkAnswer = (el: HTMLElement) => {
        const svg = el.querySelector<SVGSVGElement>("svg")!;
        checkDiagram(svg);
        const next = (
          Array.from(host().querySelectorAll("p")) as HTMLElement[]
        ).find((p) => p.textContent === "Following paragraph.")!;
        const bottom = Math.max(
          ...nodes(svg).map((node) => node.getBoundingClientRect().bottom),
        );
        assert.isAtMost(
          bottom,
          el.getBoundingClientRect().bottom + 1,
          "all nodes fit the preview",
        );
        assert.isBelow(
          bottom,
          next.getBoundingClientRect().top,
          "no overlap with prose",
        );
      };
      // The reader can build a saved answer while its tab is still hidden.
      const root = host();
      const display = root.style.display;
      root.style.display = "none";
      await api.seedPanelStoredTurn(panel.panelId, "Flow", message);
      const initial = await ready();
      root.style.display = display;
      checkAnswer(initial);
      const markup = initial.dataset.llmRenderedSvg;
      panel = await api.remountPanel(panel.panelId);
      const again = await ready();
      checkAnswer(again);
      assert.equal(again.dataset.llmRenderedSvg, markup, "valid cached layout");
      const open = host().querySelector<HTMLButtonElement>(
        ".llm-content-bar-fullview, .llm-mermaid-open-btn",
      )!;
      const id = again.querySelector("svg")!.id;
      open.click();
      const full = await waitFor(() => {
        const windows = (Services as any).wm.getEnumerator(null);
        while (windows.hasMoreElements()) {
          const w = windows.getNext() as Window;
          const media = w.document.getElementById(id);
          if (media?.classList.contains("llm-mermaid-window-media")) {
            viewer = w;
            if (media.getBoundingClientRect().width > 0)
              return media as unknown as SVGSVGElement;
          }
        }
        return null;
      }, "Full view did not show the answer diagram");
      await Zotero.Promise.delay(180);
      checkDiagram(full);
      const stage = full.parentElement!.getBoundingClientRect();
      for (const node of nodes(full)) {
        const r = node.getBoundingClientRect();
        assert.isAtLeast(r.top, stage.top - 1);
        assert.isAtMost(r.bottom, stage.bottom + 1);
        assert.isAtLeast(r.left, stage.left - 1);
        assert.isAtMost(r.right, stage.right + 1);
      }
    } finally {
      (viewer as Window | null)?.close();
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });
});
