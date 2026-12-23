import { assert } from "chai";
import {
  disposeStreamingMarkdown,
  renderStreamingMarkdownInto,
} from "../src/modules/contextPanel/streamingMarkdown";

describe("workflow: new streaming blocks fade in once", function () {
  this.timeout(30000);
  const FADE = "llm-streaming-fade-in";
  const delay = (ms: number) => Zotero.Promise.delay(ms);
  let doc: Document;
  let root: HTMLDivElement;
  let answer: HTMLDivElement;

  beforeEach(function () {
    doc = Zotero.getMainWindow().document;
    root = doc.createElement("div") as HTMLDivElement;
    root.style.cssText =
      "position:fixed;left:30px;top:30px;width:420px;z-index:2147483647;background:white";
    answer = doc.createElement("div") as HTMLDivElement;
    answer.className = "llm-agent-inline-text";
    root.appendChild(answer);
    doc.documentElement.appendChild(root);
  });

  afterEach(function () {
    if (answer) disposeStreamingMarkdown(answer);
    root?.remove();
  });

  async function render(source: string) {
    renderStreamingMarkdownInto(answer, source, doc, () => {});
    await delay(80);
  }
  const paragraph = (text: string) =>
    (Array.from(answer.querySelectorAll("p")) as HTMLElement[]).find(
      (p) => p.textContent?.trim() === text,
    )!;

  const WORD = "llm-streaming-word";
  const fadingWords = (element: Element) =>
    (Array.from(element.querySelectorAll(`.${WORD}`)) as HTMLElement[]).map(
      (word) => word.textContent,
    );

  it("fades each new word in once, across redraws, and leaves plain text", async function () {
    const win = doc.defaultView!;
    if (win.matchMedia("(prefers-reduced-motion: reduce)")!.matches)
      this.skip();
    await render("Alpha one");
    const alpha = paragraph("Alpha one");
    assert.deepEqual(fadingWords(alpha), ["Alpha", "one"]);
    assert.equal(
      win.getComputedStyle(alpha.querySelector(`.${WORD}`)!)!.animationName,
      FADE,
    );
    assert.isFalse(alpha.classList.contains(FADE), "the words fade, not both");

    // The paragraph is redrawn, then moves into a committed block.
    await delay(400);
    await render("Alpha one two\n\nBeta");
    assert.deepEqual(
      fadingWords(paragraph("Alpha one two")),
      ["two"],
      "words the reader has seen do not fade again",
    );
    assert.deepEqual(fadingWords(paragraph("Beta")), ["Beta"]);

    await delay(800);
    assert.lengthOf(answer.querySelectorAll(`.${WORD}`), 0);
    const settled = paragraph("Alpha one two");
    settled.normalize();
    assert.equal(settled.childNodes.length, 1, "back to one run of text");
  });

  it("shows all of a lump at once in the document and within a second to the eye", async function () {
    const lump = Array.from({ length: 120 }, (_, n) => `word${n}`).join(" ");
    await render(lump);
    assert.equal(answer.textContent?.trim(), lump);
    assert.lengthOf(answer.querySelectorAll(`.${WORD}`), 120);
    await delay(1600);
    assert.lengthOf(answer.querySelectorAll(`.${WORD}`), 0);
    assert.equal(answer.textContent?.trim(), lump);
  });

  it("shows a whole page that arrives at once without marking its words", async function () {
    const page = Array.from({ length: 6000 }, (_, n) => `word${n}`).join(" ");
    await render(page);
    assert.lengthOf(answer.querySelectorAll(`.${WORD}`), 0);
    await render(`${page} and more`);
    assert.deepEqual(fadingWords(answer), ["and", "more"]);
  });

  it("keeps words still when the text is drawn again from its start", async function () {
    await render("One two\n\nThree four\n\nFive");
    await delay(700);
    await render("One 2\n\nThree four\n\nFive six");
    assert.deepEqual(fadingWords(answer), ["six"]);
  });

  it("fades a block without prose as one piece", async function () {
    await render("```js\nconst a = 1;\n```\n\nAfter");
    assert.lengthOf(answer.querySelectorAll(`pre .${WORD}`), 0);
    assert.isNotNull(answer.querySelector(`.${FADE}`));
  });
});
