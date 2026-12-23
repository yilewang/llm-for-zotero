import { assert } from "chai";
import { createInlineMermaidSvgElement } from "../src/modules/contextPanel/mermaidSvg";
import {
  getSelectedTextWithinBubble,
  isLikelyCorruptedSelectedText,
} from "../src/modules/contextPanel/textUtils";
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
  it("quotes the rendered diagram as a single fenced source but keeps a label selection local", async function () {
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
      // A source longer than the ordinary 4,000-character quote limit.
      const source = chart.replace(
        "  B -->",
        "  %% " + "Detail ".repeat(600) + "\n\n\n  B -->",
      );
      const fenced = "```mermaid\n" + source + "\n```";
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Flow",
        message.replace(chart, source),
      );
      const host = doc.querySelector<HTMLElement>(
        '[data-workflow-panel-id="' + panel.panelId + '"]',
      )!;
      const svg = await waitFor(
        () => host.querySelector<SVGSVGElement>(".llm-mermaid-preview svg"),
        "Missing quote diagram",
      );
      const answer = svg.closest<HTMLElement>(".llm-assistant-answer")!;
      const labels = nodes(svg).map(
        (node) => node.querySelector("text, foreignObject")!,
      );
      const range = doc.createRange();
      const selectedText = () => {
        selection.removeAllRanges();
        selection.addRange(range);
        return getSelectedTextWithinBubble(doc, answer);
      };
      range.selectNodeContents(labels[0]);
      assert.equal(selectedText(), labels[0].textContent?.trim());
      range.setEndAfter(labels[1]);
      assert.notInclude(selectedText(), "flowchart TD");
      range.setEndAfter(labels[labels.length - 1]);
      assert.equal(selectedText(), fenced);
      assert.equal(
        range.startContainer,
        labels[0],
        "the selection did not move",
      );
      range.selectNodeContents(answer);
      assert.equal(selectedText(), message.replace(chart, source));

      range.selectNodeContents(svg);
      selection.removeAllRanges();
      selection.addRange(range);
      svg.dispatchEvent(
        new win.MouseEvent("mouseup", { button: 0, bubbles: true }),
      );
      const quote = await waitFor(
        () =>
          host.querySelector<HTMLElement>(
            ".llm-assistant-selection-popup.is-visible .llm-assistant-selection-action",
          ),
        "Missing Quote action",
      );
      quote.click();
      const chip = await waitFor(
        () =>
          host.querySelector<HTMLElement>(
            ".llm-selected-context-expanded .llm-selected-context-text",
          ),
        "Missing diagram quote",
      );
      assert.equal(chip.textContent, fenced);
      assert.equal(
        host.querySelector<HTMLElement>(".llm-selected-context-warning")!.style
          .display,
        "none",
      );
      const mixed = "Model A + B 在实验中表现 normal.";
      assert.isFalse(isLikelyCorruptedSelectedText(mixed, "model"));
      assert.isTrue(
        isLikelyCorruptedSelectedText("Φ(刺j, 组 + Bj, 组)", "pdf"),
      );
      assert.isTrue(
        isLikelyCorruptedSelectedText("Broken \uFFFD label", "model"),
      );
    } finally {
      selection.removeAllRanges();
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });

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
