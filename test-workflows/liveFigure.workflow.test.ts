import { assert } from "chai";
import {
  disposeStreamingMarkdown,
  renderStreamingMarkdownInto,
} from "../src/modules/contextPanel/streamingMarkdown";
import { renderRenderedMarkdownInto } from "../src/modules/contextPanel/renderedMarkdown";
import { stackUnlinkedBoxes } from "../src/utils/partialFigure";

// A drawing or web page grows in the answer while its code is still being
// written: the reader sees the figure, never the code, and the finished figure
// takes its place without a gap.
describe("workflow: figures draw while the answer streams", function () {
  this.timeout(90000);
  const delay = (ms: number) => Zotero.Promise.delay(ms);
  const row = (i: number) =>
    `<circle cx="${20 + (i % 20) * 20}" cy="${20 + Math.floor(i / 20) * 12}" r="4" style="fill:var(--llm-blue)"/>\n<text x="10" y="${10 + (i % 25) * 10}">label ${i}</text>\n`;
  const drawing = (rows: number) =>
    `<svg viewBox="0 0 440 330" xmlns="http://www.w3.org/2000/svg">\n<title>A growing drawing</title>\n<defs><marker id="arrow"><path d="M0 0L10 5"/></marker></defs>\n<path d="M10 10L400 10" style="stroke:var(--llm-blue)" marker-end="url(#arrow)"/>\n${Array.from({ length: rows }, (_, i) => row(i)).join("")}</svg>`;
  const page = `<!DOCTYPE html>\n<html><head><title>A growing page</title>\n<style>h2 { color: var(--llm-blue); }\n.big { font-size: 30px; }</style></head>\n<body>\n<h2>Sample size</h2>\n<p class="big">63 per group</p>\n<button id="b">Run</button>\n<p id="out">waiting</p>\n<script>document.getElementById("out").textContent = "ran";</script>\n</body></html>`;

  let doc: Document;
  let win: any;
  let host: HTMLElement;

  beforeEach(function () {
    doc = Zotero.getMainWindow().document;
    win = doc.defaultView;
    host = doc.createElement("div") as HTMLElement;
    host.className = "llm-rendered-markdown llm-content-flat";
    host.style.cssText =
      "position:fixed;left:20px;top:20px;width:420px;height:600px;overflow:auto;background:white;z-index:9999";
    doc.documentElement.appendChild(host);
  });

  afterEach(function () {
    disposeStreamingMarkdown(host);
    host.remove();
  });

  const show = (text: string) =>
    renderStreamingMarkdownInto(host, text, doc, () => {});
  const liveFrame = () =>
    host.querySelector(".llm-live-figure-frame") as HTMLIFrameElement | null;
  async function until(check: () => unknown, label: string) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (check()) return;
      await delay(20);
    }
    throw new Error(`timed out: ${label}\n${host.innerHTML.slice(0, 1500)}`);
  }

  it("grows one drawing in place and hands it over without a gap", async function () {
    const code = drawing(12);
    const before = "Here it is.\n\n```svg\n";
    show(before + code.slice(0, 40));
    await until(liveFrame, "the live frame");
    assert.notExists(host.querySelector("pre"), "no code is shown");
    const frame = liveFrame()!;
    let shapes = 0;
    let left: number | null = null;
    for (let end = 300; end < code.length; end += 160) {
      show(before + code.slice(0, end));
      await delay(130);
      assert.strictEqual(liveFrame(), frame, "the frame stays mounted");
      const count =
        frame.contentDocument!.querySelectorAll("circle, text").length;
      assert.isAtLeast(count, shapes, "the drawing only grows");
      shapes = count;
      left ??= frame.getBoundingClientRect().height;
      assert.closeTo(
        frame.getBoundingClientRect().height,
        left,
        1,
        "the drawing keeps its size from the start",
      );
    }
    assert.isAbove(shapes, 15);
    assert.notExists(host.querySelector("pre"));
    assert.include(host.textContent || "", "A growing drawing · in progress…");
    const top = frame.getBoundingClientRect().top;

    // Close the block. At every frame of the hand-over one figure is visible.
    show(`${before}${code}\n\`\`\`\nAfter it.`);
    const gaps: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const visible = [
        ...host.querySelectorAll(".llm-live-figure-frame"),
        ...host.querySelectorAll(".llm-svg-preview[data-llm-svg-source] > img"),
      ].filter(
        (el) =>
          win.getComputedStyle(el).visibility === "visible" &&
          (el as HTMLElement).getBoundingClientRect().height > 50,
      );
      if (visible.length !== 1) gaps.push(`${i}:${visible.length}`);
      await new Promise((resolve) => win.requestAnimationFrame(resolve));
    }
    assert.deepEqual(gaps, []);
    assert.notExists(liveFrame());
    const final = host.querySelector(
      ".llm-svg-preview[data-llm-svg-source] > img",
    ) as HTMLElement;
    assert.closeTo(final.getBoundingClientRect().height, left!, 1);
    assert.closeTo(final.getBoundingClientRect().top, top, 1);
    assert.include(host.textContent || "", "After it.");
  });

  it("grows a page without running it, then the finished page runs", async function () {
    const before = "```html\n";
    show(before + page.slice(0, page.indexOf("<h2>")));
    await until(liveFrame, "the live frame");
    const frame = liveFrame()!;
    for (let end = page.indexOf("<h2>"); end < page.length; end += 25) {
      show(before + page.slice(0, end));
      await delay(110);
      assert.strictEqual(liveFrame(), frame);
    }
    const live = frame.contentDocument!;
    assert.equal(live.getElementById("out")?.textContent, "waiting");
    assert.notExists(live.querySelector("script"));
    assert.isAbove(frame.getBoundingClientRect().height, 60);
    assert.equal(
      frame.contentWindow!.getComputedStyle(live.querySelector(".big")!)
        ?.fontSize,
      "30px",
    );
    show(`${before}${page}\n\`\`\`\n`);
    await until(
      () =>
        !liveFrame() &&
        (
          host.querySelector(".llm-html-preview iframe") as HTMLIFrameElement
        )?.contentDocument?.getElementById("out")?.textContent === "ran",
      "the finished page",
    );
  });

  it("falls back to code when a drawing turns out to be unsafe", async function () {
    const code = drawing(4).replace("</svg>", "<script>x()</script>\n</svg>");
    show("```svg\n" + code.slice(0, 500));
    await until(liveFrame, "the live frame");
    show("```svg\n" + code);
    await until(() => host.querySelector("pre"), "the code");
    assert.notExists(liveFrame());
  });

  it("keeps the drawn part of a stopped figure and says so", async function () {
    const code = drawing(12).slice(0, 900);
    renderRenderedMarkdownInto(host, "```svg\n" + code, doc);
    assert.exists(host.querySelector(".llm-svg-preview img"));
    assert.include(
      host.textContent || "",
      "A growing drawing · stopped before it finished",
    );
    renderRenderedMarkdownInto(
      host,
      "```html\n" + page.slice(0, page.indexOf("<button")),
      doc,
    );
    assert.exists(host.querySelector(".llm-html-preview iframe"));
    assert.include(host.textContent || "", "stopped before it finished");
    // Nothing drawn yet: the code is all there is.
    renderRenderedMarkdownInto(host, "```svg\n<svg viewBox=", doc);
    assert.exists(host.querySelector("pre"));
    assert.notInclude(host.textContent || "", "stopped");
  });

  it("finishes when the answer ends on the closing fence", async function () {
    const code = drawing(6);
    show("```svg\n" + code.slice(0, 500));
    await until(liveFrame, "the live frame");
    show("```svg\n" + code + "\n```");
    await until(
      () => !liveFrame() && host.querySelector("[data-llm-svg-source] > img"),
      "the finished drawing",
    );
    assert.notInclude(host.textContent || "", "in progress");
  });

  it("shows code, not an empty box, outside the answer look", async function () {
    host.classList.remove("llm-content-flat");
    renderRenderedMarkdownInto(host, "```svg\n<svg viewBox='0 0 9 9'>", doc, {
      openFigures: "live",
    });
    assert.exists(host.querySelector("pre"));
    show("```svg\n<svg viewBox='0 0 9 9'>\n<g>");
    await until(() => host.textContent?.includes("<g>"), "the code");
    assert.notExists(liveFrame());
  });

  // An answer that opens with a figure is painted once before drawing starts.
  it("shows no empty box before the drawing starts", async function () {
    renderRenderedMarkdownInto(host, "```svg\n<svg viewBox='0 0 9 9'>", doc, {
      openFigures: "live",
    });
    const place = host.querySelector(".llm-live-figure") as HTMLElement;
    assert.exists(place);
    assert.equal(place.getBoundingClientRect().height, 0);
    show("```svg\n<svg viewBox='0 0 9 9'>\n<rect width='9' height='9'/>");
    await until(
      () =>
        host.querySelector(".llm-live-figure")!.getBoundingClientRect().height >
        0,
      "the drawing",
    );
  });

  it("settles on the finished card while a plain drawing is written", async function () {
    const plain =
      "<svg viewBox='0 0 90 90'>\n<g fill='none' stroke='currentColor'>\n<rect width='40' height='9'/>\n<rect y='20' width='40' height='9'/>\n<rect y='40' width='40' height='9'/>\n";
    show("```svg\n" + plain);
    const surface = () =>
      host
        .querySelector(".llm-svg-preview")
        ?.getAttribute("data-llm-preview-surface");
    await until(() => surface() === "paper", "the card");
    show("```svg\n" + plain + "</g></svg>\n```\nDone.");
    await until(() => !host.querySelector(".llm-live-figure"), "hand-over");
    assert.equal(surface(), "paper");
  });

  it("stacks boxes that have no arrows yet", function () {
    const boxes = 'flowchart TD\n  A["1 (a --> b)"]\n  B([Two])\n  C{Three?}';
    assert.equal(
      stackUnlinkedBoxes(boxes),
      `${boxes}\nA ~~~ B\nB ~~~ C`,
      "every box waits below the one before it",
    );
    assert.equal(
      stackUnlinkedBoxes(`${boxes}\n  A -->|yes| B`),
      `${boxes}\n  A -->|yes| B\nB ~~~ C`,
      "a box with an arrow needs no help",
    );
    const linked = `${boxes}\n  A --> B --> C`;
    assert.equal(stackUnlinkedBoxes(linked), linked);
    const sequence = "sequenceDiagram\n  A->>B: hi";
    assert.equal(stackUnlinkedBoxes(sequence), sequence);
  });

  // The diagram renderer borrows its window's globals, so it has to run in the
  // plugin and not in this test page.
  it("grows a diagram line by line and hands it over", async function () {
    const api = (Zotero as any).LLMForZotero.api.workflowTest;
    const lines = [
      "flowchart TD",
      "  A[Collect papers] --> B{Relevant?}",
      "  B -->|yes| C[Read abstract]",
      "  subgraph Synthesis",
      "    C --> D[Compare]",
      "  end",
      "  D --> E[Write review]",
    ];
    const before = "```mermaid\n";
    const nodes = () => host.querySelectorAll("svg g.node").length;
    api.renderStreamingMarkdown(host, `${before}flowchart TD\n  A[Coll`);
    await until(
      () => host.textContent?.includes("in progress…"),
      "the diagram caption",
    );
    assert.notExists(host.querySelector("pre"));
    const counts: number[] = [];
    for (let n = 2; n <= lines.length; n += 1) {
      // The start of the next line must not reach the renderer.
      const next = (lines[n] || "").slice(0, 6);
      api.renderStreamingMarkdown(
        host,
        `${before}${lines.slice(0, n).join("\n")}\n${next}`,
      );
      await delay(700);
      counts.push(nodes());
      assert.notInclude(host.textContent || "", "Unable to render");
    }
    assert.deepEqual(counts, [2, 3, 3, 4, 4, 5]);
    api.renderStreamingMarkdown(
      host,
      `${before}${lines.join("\n")}\n\`\`\`\nAfter it.`,
    );
    for (let i = 0; i < 40; i += 1) {
      const visible = Array.from(
        host.querySelectorAll(".llm-mermaid-static-svg"),
      ).filter((el: any) => win.getComputedStyle(el).visibility === "visible");
      assert.lengthOf(visible, 1, `one diagram is visible at frame ${i}`);
      await new Promise((resolve) => win.requestAnimationFrame(resolve));
    }
    assert.notExists(host.querySelector(".llm-live-figure"));
    assert.equal(nodes(), 5);
  });

  it("costs less main-thread time than showing the same code", async function () {
    // The same text under a language that is only highlighted is what a
    // drawing cost before it was drawn live.
    const code = drawing(420);
    async function stream(lang: string) {
      let worst = 0;
      let busy = 0;
      let last = win.performance.now();
      const probe = win.setInterval(() => {
        const now = win.performance.now();
        const late = now - last - 4;
        last = now;
        if (late > 1) busy += late;
        worst = Math.max(worst, late);
      }, 4);
      const started = win.performance.now();
      for (let end = 500; end < code.length; end += 400) {
        show("```" + lang + "\n" + code.slice(0, end));
        await delay(25);
      }
      win.clearInterval(probe);
      const total = win.performance.now() - started;
      disposeStreamingMarkdown(host);
      host.replaceChildren();
      return { worst, busy, total };
    }
    // Live runs first: clearing the highlighted code slows what follows it.
    const live = await stream("svg");
    const before = await stream("xml");
    const line = (r: typeof live) =>
      `worst ${r.worst.toFixed(1)}ms, late ${r.busy.toFixed(0)}ms of ${r.total.toFixed(0)}ms`;
    assert.isBelow(live.busy, before.busy, `${line(before)} -> ${line(live)}`);
    Zotero.debug(`LIVE-FIGURE-PERF ${line(before)} -> ${line(live)}`);
  });
});
