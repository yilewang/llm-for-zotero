import { assert } from "chai";
import { readAnswerSelection } from "../src/modules/contextPanel/answerQuoteHighlight";
import { createElement } from "../src/utils/domHelpers";

// Use real Gecko ranges on detached elements, including separate ranges.
function read(bubble: Element, ...ranges: Range[]) {
  const selection = {
    isCollapsed: false,
    rangeCount: ranges.length,
    getRangeAt: (i: number) => ranges[i],
  };
  const doc = { defaultView: { getSelection: () => selection } } as Document;
  return readAnswerSelection(doc, bubble);
}

describe("workflow: answer selection ranges", function () {
  it("finds a repeated phrase after a long prefix without comparing each character", function () {
    const doc = Zotero.getMainWindow().document;
    const root = createElement(doc, "div", "llm-assistant-answer");
    const bubble = createElement(doc, "div");
    bubble.append(
      createElement(doc, "div", "llm-agent-inline-text", {
        textContent: "Earlier",
      }),
      root,
    );
    root.append(
      "中 \u200b文 — \u00ad A".repeat(2000),
      createElement(doc, "button", "", { textContent: "Skip" }),
    );
    const mark = createElement(doc, "mark", "llm-answer-mark");
    mark.dataset.llmMark = "visible";
    const math = createElement(doc, "span", "katex", { textContent: "x + y" });
    const tail = doc.createTextNode(" 结果");
    mark.append("中 文 — A", math, tail);
    root.append(mark);
    const range = doc.createRange();
    range.setStart(mark.firstChild!, 0);
    range.setEnd(tail, tail.length);
    let comparisons = 0;
    const compare = range.comparePoint.bind(range);
    range.comparePoint = (node, index) => {
      comparisons++;
      return compare(node, index);
    };
    assert.deepEqual(read(bubble, range), {
      answerWords: "中文-a结果",
      passage: { root: 1, start: 8000, words: "中文-a\ufffc结果" },
      highlightId: "visible",
    });
    assert.isBelow(comparisons, 10, "no per-character DOM comparisons");
    const second = doc.createRange();
    range.setEnd(mark.firstChild!, 3);
    second.selectNodeContents(tail);
    assert.deepEqual(read(bubble, range, second), {
      answerWords: "中文结果",
    });
  });

  it("keeps the compact offset inside a text node and only marks a single root", function () {
    const doc = Zotero.getMainWindow().document;
    const bubble = createElement(doc, "div");
    const left = createElement(doc, "div", "llm-agent-inline-text");
    const right = createElement(doc, "div", "llm-assistant-answer");
    const text = doc.createTextNode("A\u00a0🙂\u200b A “B” again");
    left.append("previous");
    right.append(text);
    bubble.append(left, right);
    const range = doc.createRange();
    range.setStart(text, text.data.lastIndexOf("A"));
    range.setEnd(text, text.data.indexOf(" again"));
    assert.deepEqual(read(bubble, range).passage, {
      root: 1,
      start: 3,
      words: 'a"b"',
    });
    range.setStart(left.firstChild!, 4);
    assert.deepEqual(read(bubble, range), { answerWords: 'iousa🙂a"b"' });
  });

  it("does not bridge a nested formula or count a bare link in the saved offset", function () {
    const doc = Zotero.getMainWindow().document;
    const root = createElement(doc, "div", "llm-assistant-answer");
    const chip = createElement(doc, "span", "llm-citation-inline-wrap");
    chip.append(
      "12",
      createElement(doc, "span", "katex", { textContent: "x" }),
      "3",
    );
    root.append("A", chip);
    const range = doc.createRange();
    range.setStart(root.firstChild!, 0);
    range.setEnd(chip.firstChild!, 1);
    assert.deepEqual(read(root, range), { answerWords: "a" });
    root.replaceChildren(
      "Intro (",
      createElement(doc, "a", "", { textContent: "link" }),
      ") Example",
    );
    range.setStart(root.lastChild!, 2);
    range.setEnd(root.lastChild!, 9);
    assert.deepEqual(read(root, range).passage, {
      root: 0,
      start: 5,
      words: "example",
    });
  });
});
