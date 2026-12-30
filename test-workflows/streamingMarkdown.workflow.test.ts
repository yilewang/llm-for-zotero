import { assert } from "chai";
import {
  renderStreamingMarkdownInto,
  disposeStreamingMarkdown,
} from "../src/modules/contextPanel/streamingMarkdown";
import { renderRenderedMarkdownInto } from "../src/modules/contextPanel/renderedMarkdown";
import { previewStreamingTail } from "../src/utils/markdown";

describe("workflow: incremental Markdown presentation", function () {
  this.timeout(30000);
  it("waits for inline math without swallowing prices, code or display equations", function () {
    for (const raw of [
      "The samples cost $5 and $12.50 per run.",
      "Cost: $5/kg, $5-$10, or $1,250.",
      "Use $5$. Then evaluate $2x+3$. Keep this sentence.",
      "Escaped \\$x and \\[x+y",
      "$$\n\\frac{a}{b}",
      "\\[\n\\frac{a}{b}",
      "`$code` and `[example](https://example.org/partial`",
      "```md\n[example](https://example.org/partial",
      "~~~md\n$x + y",
      "![figure](https://example.org/partial",
      "![figure](https://example.org/$ref",
      "[Not a link](ordinary words in parentheses",
      "A [source](https://doi.org/10.1234/a(b)) and $x^2$.",
    ])
      assert.equal(previewStreamingTail(raw), raw, raw);
    const lead = "It costs $5. For the second run, ";
    for (const open of ["$\\frac{a}{b}", "\\(x+y", "$2\\times x", "$2x^2"]) {
      assert.equal(previewStreamingTail(lead + open), lead);
    }
    assert.equal(previewStreamingTail("A $x$ and $y"), "A $x$ and ");
    for (const suffix of ["", " ", ' "Example (title)', ' "Title" ']) {
      assert.equal(
        previewStreamingTail("[Paper](https://example.org/a" + suffix),
        "[Paper]()",
      );
    }
  });

  it("renders only a link label until its destination closes, then restores the source on interruption", async function () {
    const doc = Zotero.getMainWindow().document;
    const host = doc.createElement("div") as HTMLElement;
    doc.documentElement.appendChild(host);
    const partial =
      "- [One](https://example.org/one)\n- [Two](https://example.org/a(b)";
    const render = async (source: string) => {
      renderStreamingMarkdownInto(host, source, doc, () => {});
      await Zotero.Promise.delay(150);
    };
    try {
      await render(partial);
      assert.equal(host.querySelector("li:last-child")?.textContent, "Two");
      assert.lengthOf(host.querySelectorAll("a"), 1);
      await render(partial + ")");
      assert.equal(
        host.querySelector("li:last-child a")?.getAttribute("href"),
        "https://example.org/a(b)",
      );
      const math = "Cost $5, ratio \\(\\frac{1}{2}";
      await render(math);
      assert.equal(host.textContent?.trim(), "Cost $5, ratio");
      await render(math + "\\)");
      assert.exists(host.querySelector(".katex"));
      const interrupted = "[Two](https://example.org/unfinished";
      await render(interrupted);
      assert.equal(host.textContent?.trim(), "Two");
      disposeStreamingMarkdown(host);
      renderRenderedMarkdownInto(host, interrupted, doc);
      assert.include(host.textContent, interrupted);
    } finally {
      disposeStreamingMarkdown(host);
      host.remove();
    }
  });

  it("retains completed blocks, handles rollback, and resolves the canonical final Markdown", async function () {
    const doc = Zotero.getMainWindow().document;
    const host = doc.createElement("div") as HTMLElement;
    doc.documentElement.appendChild(host);
    const source = "# Review\n\nFirst paragraph.\n\nSecond paragraph.";
    try {
      renderStreamingMarkdownInto(host, source, doc, () => {});
      await Zotero.Promise.delay(120);
      const first = host.querySelector("h1, h2, h3, h4");
      assert.exists(first, host.innerHTML);
      renderStreamingMarkdownInto(
        host,
        `${source} More evidence.\n\n- A\n- B`,
        doc,
        () => {},
      );
      await Zotero.Promise.delay(120);
      assert.strictEqual(host.querySelector("h1, h2, h3, h4"), first);
      assert.include(host.textContent || "", "More evidence.");
      assert.lengthOf(host.querySelectorAll("li"), 2);
      const final =
        "# Revised\n\nβ🧠\u0001脳\uD800!\uDE00\n\nA [source][ref].\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n[ref]: https://example.org/paper";
      renderStreamingMarkdownInto(host, final, doc, () => {});
      await Zotero.Promise.delay(120);
      assert.notInclude(host.textContent || "", "First paragraph");
      disposeStreamingMarkdown(host);
      renderRenderedMarkdownInto(host, final, doc);
      assert.equal(
        host.querySelector("a")?.getAttribute("href"),
        "https://example.org/paper",
      );
      assert.include(host.textContent, "β🧠脳\uFFFD!\uFFFD");
      assert.exists(host.querySelector("table"));
      assert.equal(
        host.querySelector("h1, h2, h3, h4")?.textContent,
        "Revised",
      );
    } finally {
      disposeStreamingMarkdown(host);
      host.remove();
    }
  });

  it("discards queued work when its view is disposed", async function () {
    const doc = Zotero.getMainWindow().document;
    const host = doc.createElement("div") as HTMLElement;
    doc.documentElement.appendChild(host);
    try {
      renderStreamingMarkdownInto(host, "Queued **text**", doc, () => {});
      disposeStreamingMarkdown(host);
      host.textContent = "New view";
      await Zotero.Promise.delay(120);
      assert.equal(host.textContent, "New view");
    } finally {
      host.remove();
    }
  });
});
