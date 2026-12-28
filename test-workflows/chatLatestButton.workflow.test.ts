import { assert } from "chai";
import {
  bindChatLatestButton,
  createChatLatestButton,
} from "../src/modules/contextPanel/chatLatestButton";
import { bindChatScrollLifecycle } from "../src/modules/contextPanel/chatScrollLifecycle";
import {
  captureChatScrollForRender,
  clearChatScrollSnapshotsForTests,
  getChatScrollSnapshot,
  reconcileChatScroll,
  restoreChatScrollAfterRender,
  scheduleChatScrollReconciliation,
  setFollowBottomChatScrollSnapshot,
} from "../src/modules/contextPanel/chatScrollSnapshots";
import { renderRenderedMarkdownInto } from "../src/modules/contextPanel/renderedMarkdown";
import {
  disposeStreamingMarkdown,
  renderStreamingMarkdownInto,
} from "../src/modules/contextPanel/streamingMarkdown";
import { setPendingRequestId } from "../src/modules/contextPanel/state";
import { t } from "../src/utils/i18n";

describe("workflow: latest message button and streaming scroll", function () {
  this.timeout(30000);
  const key = 928405;
  let doc: Document;
  let win: Window;
  let root: HTMLDivElement;
  let shell: HTMLDivElement;
  let box: HTMLDivElement;
  let button: HTMLButtonElement;
  let answer: HTMLDivElement;
  let tail: HTMLDivElement;
  let releaseScroll: (() => void) | undefined;
  let releaseButton: (() => void) | undefined;
  let jumps: number;
  const settle = () => Zotero.Promise.delay(350);
  const paragraphs = (count: number) =>
    Array.from(
      { length: count },
      (_, index) =>
        `Paragraph ${index + 1}. The reader can examine this earlier passage while more results arrive below. The latest message control must not move this passage or resize the conversation.`,
    ).join("\n\n");
  const offset = (element: Element) =>
    element.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const addAnswer = (id: number, source: string) => {
    const wrapper = doc.createElement("div") as HTMLDivElement;
    wrapper.className = "llm-message-wrapper";
    wrapper.style.flexShrink = "0";
    Object.assign(wrapper.dataset, {
      messageRole: "assistant",
      messageTimestamp: String(id),
      messageAnchorKey: `latest-button-${id}`,
    });
    const content = doc.createElement("div") as HTMLDivElement;
    content.className = "llm-assistant-answer";
    wrapper.appendChild(content);
    box.appendChild(wrapper);
    renderRenderedMarkdownInto(content, source, doc);
    return content;
  };

  beforeEach(async function () {
    clearChatScrollSnapshotsForTests();
    setPendingRequestId(key, 0);
    doc = Zotero.getMainWindow().document;
    win = doc.defaultView!;
    root = doc.createElement("div") as HTMLDivElement;
    root.id = "llm-main";
    root.className = "llm-panel";
    root.dataset.itemId = String(key);
    root.style.cssText =
      "position:fixed;left:20px;top:20px;width:340px;height:360px;z-index:99999";
    shell = doc.createElement("div") as HTMLDivElement;
    shell.className = "llm-chat-shell";
    shell.style.cssText = "height:320px;min-height:320px;max-height:320px";
    box = doc.createElement("div") as HTMLDivElement;
    box.id = "llm-chat-box";
    box.className = "llm-messages";
    button = createChatLatestButton(doc);
    shell.append(box, button);
    root.appendChild(shell);
    doc.documentElement.appendChild(root);
    answer = addAnswer(1, paragraphs(25));
    tail = addAnswer(2, paragraphs(2));
    jumps = 0;
    releaseScroll = bindChatScrollLifecycle(
      box,
      () => key,
      () => {},
    );
    releaseButton = bindChatLatestButton({
      button,
      chatBox: box,
      getConversationKey: () => key,
      onJumpToLatest: () => {
        jumps++;
        setFollowBottomChatScrollSnapshot(key, box);
        scheduleChatScrollReconciliation(key, box);
      },
    });
    setFollowBottomChatScrollSnapshot(key, box);
    reconcileChatScroll(key, box);
    box.dispatchEvent(new win.Event("scroll"));
    await settle();
    assert.isAbove(box.scrollHeight, box.clientHeight + 1000);
  });

  afterEach(function () {
    releaseButton?.();
    releaseScroll?.();
    releaseButton = undefined;
    releaseScroll = undefined;
    disposeStreamingMarkdown(tail);
    setPendingRequestId(key, 0);
    root?.remove();
  });

  // Send the closing delimiter separately so the long URL is visible for
  // one render before the same Markdown becomes a one-line link.
  async function startLink() {
    const wrapper = tail.parentElement!;
    wrapper.dataset.messageStreaming = "true";
    const partial =
      paragraphs(2) + "\n\n[Paper](https://example.org/" + "volume/".repeat(10);
    const render = (text: string) =>
      renderStreamingMarkdownInto(tail, text, doc, () => {});
    render(partial);
    await settle();
    const line = tail.querySelectorAll("p")[1];
    const height = tail.offsetHeight;
    const top = offset(line);
    const close = async () => {
      render(partial + ")");
      await settle();
      assert.exists(tail.querySelector("a"));
      assert.isAbove(height - tail.offsetHeight, 10, "the link lost a line");
    };
    return { line, top, close, wrapper, render, partial };
  }

  it("keeps the last paragraph still when a link closes and lets new text fill the gap", async function () {
    const { line, top, close, wrapper, render, partial } = await startLink();
    await close();
    assert.closeTo(offset(line), top, 1);
    render(partial + ")\n\n" + paragraphs(3));
    await settle();
    assert.isBelow(offset(line), top - 10);
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
    const height = box.scrollHeight;
    delete wrapper.dataset.messageStreaming;
    assert.equal(box.scrollHeight, height, "new text consumed the space");
  });

  it("respects even a tiny upward scroll as a streamed link closes", async function () {
    const { line, close } = await startLink();
    box.dispatchEvent(new win.WheelEvent("wheel", { deltaY: -30 }));
    box.scrollTop -= 3;
    box.dispatchEvent(new win.Event("scroll"));
    const reading = offset(line);
    await close();
    assert.equal(getChatScrollSnapshot(key, box)?.mode, "manual");
    assert.closeTo(offset(line), reading, 1);
    button.click();
    await settle();
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
  });

  it("handles a delayed shrink after a streamed update", async function () {
    tail.parentElement!.dataset.messageStreaming = "true";
    const line = tail.lastElementChild!;
    const block = doc.createElement("div");
    block.style.height = "64px";
    // A shrink above the entire reply needs no correction.
    answer.appendChild(block);
    await settle();
    const reading = offset(line);
    block.remove();
    await settle();
    assert.closeTo(offset(line), reading, 1);

    tail.appendChild(block);
    await settle();
    const top = offset(line);
    const height = box.scrollHeight;
    block.style.height = "24px";
    await settle();
    assert.closeTo(offset(line), top, 1);
    block.style.height = "104px";
    await settle();
    assert.closeTo(box.scrollHeight, height + 40, 1);
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
  });

  it("releases the space on the final render without snapping back", async function () {
    // Progress above the answer disappears when its wrapper is replaced.
    // The change in total scroll height alone overestimates the gap.
    const progress = doc.createElement("div");
    progress.style.height = "48px";
    tail.before(progress);
    const { line, top, close, wrapper } = await startLink();
    await close();
    const snapshot = captureChatScrollForRender(key, box);
    const final = wrapper.cloneNode(false) as HTMLElement;
    delete final.dataset.messageStreaming;
    final.removeAttribute("style");
    final.appendChild(tail);
    wrapper.replaceWith(final);
    const naturalHeight = box.scrollHeight;
    restoreChatScrollAfterRender(key, box, snapshot);
    if (win.matchMedia("(prefers-reduced-motion: reduce)")?.matches)
      assert.equal(box.scrollHeight, naturalHeight);
    else assert.closeTo(offset(line), top, 2, "no jump on completion");
    await settle();
    assert.equal(box.scrollHeight, naturalHeight);
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
  });

  it("keeps manual reading stable, shows streaming activity, and resumes following on click", async function () {
    assert.isTrue(button.hidden);
    assert.equal(getChatScrollSnapshot(key, box)?.mode, "followBottom");
    const initialGeometry = {
      clientHeight: box.clientHeight,
      scrollHeight: box.scrollHeight,
    };
    const reading = answer.querySelectorAll("p")[10];
    box.dispatchEvent(new win.WheelEvent("wheel", { deltaY: -10 }));
    box.scrollTop += offset(reading) - 10;
    box.dispatchEvent(new win.Event("scroll"));
    await settle();
    const readingOffset = offset(reading);
    const readingTop = box.scrollTop;
    assert.equal(getChatScrollSnapshot(key, box)?.mode, "manual");
    assert.isFalse(button.hidden);
    assert.equal(box.clientHeight, initialGeometry.clientHeight);
    assert.equal(box.scrollHeight, initialGeometry.scrollHeight);

    setPendingRequestId(key, 7);
    await settle();
    assert.equal(button.dataset.pending, "true");
    assert.equal(
      button.getAttribute("aria-label"),
      t("Response in progress. Jump to latest message"),
    );
    const dots = button.querySelector<HTMLElement>(".llm-chat-latest-dots")!;
    const arrow = button.querySelector<HTMLElement>(".llm-chat-latest-arrow")!;
    assert.equal(win.getComputedStyle(dots)!.display, "flex");
    assert.equal(win.getComputedStyle(arrow)!.display, "none");
    assert.equal(win.getComputedStyle(button)!.position, "absolute");
    const buttonRect = button.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    assert.isAbove(buttonRect.width, 0);
    assert.isAtLeast(buttonRect.left, shellRect.left);
    assert.isAtMost(buttonRect.right, shellRect.right);
    assert.isAtLeast(buttonRect.top, shellRect.top);
    assert.isAtMost(buttonRect.bottom, shellRect.bottom);
    assert.equal(box.clientHeight, initialGeometry.clientHeight);
    assert.equal(box.scrollHeight, initialGeometry.scrollHeight);
    assert.closeTo(box.scrollTop, readingTop, 1);
    assert.closeTo(offset(reading), readingOffset, 1);

    for (const count of [5, 9, 14]) {
      renderStreamingMarkdownInto(tail, paragraphs(count), doc, () => {});
      await settle();
      assert.equal(getChatScrollSnapshot(key, box)?.mode, "manual");
      assert.closeTo(box.scrollTop, readingTop, 1);
      assert.closeTo(offset(reading), readingOffset, 1);
      assert.isFalse(button.hidden);
      assert.equal(button.dataset.pending, "true");
      assert.equal(box.clientHeight, initialGeometry.clientHeight);
    }
    assert.isAbove(box.scrollHeight, initialGeometry.scrollHeight);
    assert.equal(jumps, 0);

    setPendingRequestId(key, 0, 7);
    await settle();
    assert.isFalse(button.hidden);
    assert.equal(button.dataset.pending, "false");
    assert.equal(button.title, t("Jump to latest message"));
    assert.equal(win.getComputedStyle(dots)!.display, "none");
    assert.notEqual(win.getComputedStyle(arrow)!.display, "none");
    assert.closeTo(offset(reading), readingOffset, 1);

    button.click();
    await settle();
    assert.equal(jumps, 1);
    assert.equal(getChatScrollSnapshot(key, box)?.mode, "followBottom");
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
    assert.isTrue(button.hidden);

    renderStreamingMarkdownInto(tail, paragraphs(19), doc, () => {});
    await settle();
    assert.equal(getChatScrollSnapshot(key, box)?.mode, "followBottom");
    assert.closeTo(box.scrollHeight - box.clientHeight - box.scrollTop, 0, 1);
    assert.isTrue(button.hidden);
    assert.equal(box.clientHeight, initialGeometry.clientHeight);
  });
});
