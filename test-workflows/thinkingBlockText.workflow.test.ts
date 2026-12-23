import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * A thinking block shows the model's thought, not the blank lines a runtime
 * appends to it: Antigravity ends every thought with three newlines, which
 * drew as empty space at the bottom of each block.
 */
describe("workflow: thinking block text", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | undefined;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
  });

  afterEach(async function () {
    await api.closeStandalone();
    if (fixture) await api.cleanupFixture(fixture);
    fixture = undefined;
    await api.reset();
  });

  it("shows each thought without the blank lines appended to it", async function () {
    fixture = await api.createPaperWithPdfFixture({
      title: "Thinking block text",
      pdfTitle: "Thinking block text PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);

    const runId = "workflow-thinking-block-text";
    let seq = 0;
    const traceEvent = (payload: Record<string, unknown>) => ({
      runId,
      seq: ++seq,
      eventType: payload.type as string,
      payload,
      createdAt: Date.now(),
    });
    const first = "I'm thinking through how to approach this.";
    // Blank lines inside a thought are the model's own paragraphs.
    const second = "The snippets came back short.\n\nAsking for each section.";
    await api.seedStandaloneConversation([
      { role: "user", text: "Summarize this paper." },
      {
        role: "assistant",
        text: "A summary of the paper.",
        runMode: "agent",
        streaming: true,
        modelName: "gemini-4-neon",
        pendingAgentTraceEvents: [
          traceEvent({
            type: "reasoning",
            round: 1,
            details: `${first}\n\n\n`,
          }),
          traceEvent({
            type: "tool_call",
            callId: "call-1",
            name: "read_document",
            args: { lines: "1-200" },
          }),
          traceEvent({
            type: "tool_result",
            callId: "call-1",
            name: "read_document",
            ok: true,
            content: "Read lines 1-200",
          }),
          traceEvent({
            type: "reasoning",
            round: 1,
            details: `${second}\n\n\n`,
          }),
        ] as never,
      },
    ]);

    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
    await Zotero.Promise.delay(300);
    const thoughts = Array.from(
      win.document.querySelectorAll<HTMLElement>(".llm-agent-reasoning-text"),
    ) as HTMLElement[];
    // Each thought is on the page in full, one paragraph element per
    // paragraph the model wrote, and none for the appended blank lines.
    assert.deepEqual(
      thoughts.map((thought) =>
        (Array.from(thought.querySelectorAll("p")) as HTMLElement[]).map(
          (paragraph) => paragraph.textContent,
        ),
      ),
      [[first], second.split("\n\n")],
    );
    for (const thought of thoughts) {
      assert.isAbove(thought.getBoundingClientRect().height, 0);
      assert.equal(win.getComputedStyle(thought)!.fontStyle, "italic");
    }
  });

  it("gives every thought a row that folds it, and opens a long thought on a click", async function () {
    fixture = await api.createPaperWithPdfFixture({
      title: "Long thought",
      pdfTitle: "Long thought PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    const paragraph = (n: number) =>
      `Paragraph ${n}: ` + "the model weighs one more point here. ".repeat(6);
    const long = Array.from({ length: 8 }, (_, n) => paragraph(n)).join("\n\n");
    const short = "A short thought.";
    const event = (seq: number, details: string) => ({
      runId: "workflow-long-thought",
      seq,
      eventType: "reasoning",
      payload: { type: "reasoning", round: seq, details },
      createdAt: Date.now(),
    });
    await api.seedStandaloneConversation([
      { role: "user", text: "Summarize this paper." },
      {
        role: "assistant",
        text: "",
        runMode: "agent",
        streaming: true,
        modelName: "gemini-4-neon",
        pendingAgentTraceEvents: [
          event(1, short),
          {
            runId: "workflow-long-thought",
            seq: 2,
            eventType: "status",
            payload: { type: "status", text: "Reading" },
            createdAt: Date.now(),
          },
          event(3, long),
        ] as never,
      },
    ]);
    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
    await Zotero.Promise.delay(500);
    const [shortView, longView] = Array.from(
      win.document.querySelectorAll<HTMLElement>(".llm-thought-window"),
    ) as HTMLElement[];
    const more = (view: HTMLElement) =>
      view.previousElementSibling as HTMLButtonElement;
    const shown = (element: HTMLElement) =>
      win.getComputedStyle(element)!.display !== "none";

    // Every thought has its row, level with the brain beside it.
    for (const view of [shortView, longView]) {
      assert.isTrue(shown(more(view)));
      assert.equal(more(view).textContent, "Thinking");
      assert.equal(more(view).getAttribute("aria-expanded"), "true");
      const icon = more(view).previousElementSibling!.getBoundingClientRect();
      const row = more(view).getBoundingClientRect();
      assert.closeTo(
        icon.top + icon.height / 2,
        row.top + row.height / 2,
        0.5,
        "the brain and the word share one centre line",
      );
    }
    const text = longView.querySelector<HTMLElement>(
      ".llm-agent-reasoning-text",
    )!;
    const line = parseFloat(win.getComputedStyle(text)!.lineHeight);
    const box = longView.getBoundingClientRect();
    assert.isBelow(box.height, line * 6, "about five lines stay in sight");
    assert.isBelow(box.height, text.getBoundingClientRect().height / 3);
    // The latest lines are the ones in sight; all the text is still there.
    assert.closeTo(
      text.getBoundingClientRect().bottom,
      box.bottom - parseFloat(win.getComputedStyle(longView)!.paddingBottom),
      1,
    );
    assert.include(text.textContent, "Paragraph 0:");
    // Shortening the thought must not read as the reader scrolling away.
    const chat = win.document.querySelector<HTMLElement>("#llm-chat-box")!;
    assert.isAtMost(chat.scrollHeight - chat.clientHeight - chat.scrollTop, 1);
    const page = win.document.documentElement!;
    assert.isAtMost(page.scrollWidth, page.clientWidth);

    // A click on the text opens the whole thought; a second one shortens it.
    longView.click();
    await Zotero.Promise.delay(100);
    assert.closeTo(
      longView.getBoundingClientRect().height,
      text.getBoundingClientRect().height,
      1,
    );
    // Dragging to select text is not a click.
    win.getSelection()!.selectAllChildren(text);
    longView.click();
    await Zotero.Promise.delay(100);
    assert.closeTo(
      longView.getBoundingClientRect().height,
      text.getBoundingClientRect().height,
      1,
      "selecting text leaves the thought open",
    );
    win.getSelection()!.removeAllRanges();
    longView.click();
    await Zotero.Promise.delay(100);
    assert.isBelow(longView.getBoundingClientRect().height, line * 6);

    // The chevron on the row folds the thought away and brings it back.
    more(longView).click();
    await Zotero.Promise.delay(100);
    assert.isFalse(shown(longView));
    assert.equal(more(longView).getAttribute("aria-expanded"), "false");
    more(longView).click();
    await Zotero.Promise.delay(100);
    assert.isTrue(shown(longView));
    assert.isBelow(longView.getBoundingClientRect().height, line * 6);
    more(shortView).click();
    await Zotero.Promise.delay(100);
    assert.isFalse(shown(shortView));
  });
});
