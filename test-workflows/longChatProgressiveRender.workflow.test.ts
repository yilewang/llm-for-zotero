import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * A long conversation draws the messages at the reading position first; the
 * rest wait until the reader scrolls near them (or the turn rail jumps to
 * one). The reader must not see the view move while they arrive, and a saved
 * position inside older messages must land.
 */
describe("workflow: long chat draws the reading position first", function () {
  this.timeout(180000);
  const turns = 60;
  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  > | null = null;
  let win: Window;
  let keyA = 0;
  let keyB = 0;

  const doc = () => win.document;
  const content = () =>
    doc().querySelector(".llm-standalone-content") as HTMLElement;
  const panelRoot = () =>
    content().querySelector("#llm-main") as HTMLElement | null;
  const chatBox = () =>
    content().querySelector("#llm-chat-box") as HTMLDivElement;
  const mountedKey = () => Number(panelRoot()?.dataset.itemId || 0);
  const wrappers = () =>
    Array.from(
      chatBox().querySelectorAll(".llm-message-wrapper[data-message-index]"),
    ) as HTMLElement[];
  const wrapperAt = (index: number) =>
    wrappers().find((node) => node.dataset.messageIndex === `${index}`) || null;
  const offsetInView = (element: Element) =>
    element.getBoundingClientRect().top - chatBox().getBoundingClientRect().top;
  const distanceFromBottom = () => {
    const box = chatBox();
    return box.scrollHeight - box.clientHeight - box.scrollTop;
  };
  const nextFrame = () =>
    new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
  const waitUntil = async (check: () => boolean, label: string) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (check()) return;
      await Zotero.Promise.delay(10);
    }
    assert.fail(`Timed out waiting for ${label}`);
  };
  const rowFor = (key: number) =>
    doc().querySelector<HTMLElement>(
      `.llm-standalone-conv-item[data-conversation-key="${key}"]`,
    );
  const answer = (marker: string, index: number) =>
    [
      `## ${marker} answer ${index}`,
      `The model is $E = mc^2$.`,
      "",
      "- point one with **bold** and `code`",
      "",
      "Body text. ".repeat(40),
    ].join("\n");
  const seed = (marker: string) =>
    Array.from({ length: turns }, (_, index) => [
      { role: "user" as const, text: `${marker} question ${index}` },
      { role: "assistant" as const, text: answer(marker, index) },
    ]).flat();
  const allDrawnInOrder = () => {
    const indices = wrappers().map((node) => Number(node.dataset.messageIndex));
    return (
      indices.length === turns * 2 &&
      indices.every((value, position) => value === position)
    );
  };
  const startNewChat = async () => {
    // An empty chat is already new; the button would keep it.
    if (mountedKey() > 0 && wrappers().length === 0) return;
    const before = mountedKey();
    doc()
      .querySelector<HTMLButtonElement>('[data-sidebar-action="new-chat"]')!
      .click();
    await waitUntil(
      () => mountedKey() > 0 && mountedKey() !== before,
      "a new chat mounts",
    );
  };
  /** Clicks a row; resolves on the first frame that shows the target. */
  const switchTo = async (key: number, marker: string, index: number) => {
    rowFor(key)!.click();
    while (
      !(
        mountedKey() === key &&
        (chatBox().textContent || "").includes(`${marker} answer ${index}`)
      )
    ) {
      await nextFrame();
    }
  };

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Progressive render",
      pdfTitle: "Progressive render PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
    await api.clickStandaloneTab("open");
    // Both chats start new, so neither has a saved reading position from
    // an earlier test (the window opens on the last library chat).
    await startNewChat();
    await api.seedStandaloneConversation(seed("A"));
    keyA = mountedKey();
    await startNewChat();
    await api.seedStandaloneConversation(seed("B"));
    keyB = mountedKey();
    await waitUntil(() => Boolean(rowFor(keyA) && rowFor(keyB)), "rows");
    await waitUntil(
      () => Boolean(wrapperAt(turns * 2 - 1)),
      "B's newest message drawn",
    );
  });

  after(async function () {
    // Leave no long chat or saved older position for the next test: the
    // window reopens on the last library chat.
    if (win && !win.closed && chatBox()) {
      chatBox().scrollTop = chatBox().scrollHeight;
      await nextFrame();
      await Zotero.Promise.delay(150);
      await startNewChat();
    }
    await api.closeStandalone();
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
  });

  it("defers older messages while the reader pane has no width", async function () {
    // A collapsed reader retains its height, but adding messages cannot
    // increase the scroll range until its shell has a usable width.
    const style = doc().createElementNS(
      "http://www.w3.org/1999/xhtml",
      "style",
    );
    style.textContent = `
      .llm-standalone-content .llm-chat-shell {
        width: 0 !important;
        min-width: 0 !important;
        max-width: 0 !important;
      }
      .llm-standalone-content .llm-messages > * { display: none !important; }
    `;
    doc().documentElement.appendChild(style);
    try {
      await switchTo(keyA, "A", turns - 1);
      assert.strictEqual(chatBox().parentElement!.clientWidth, 0);
      assert.isAbove(chatBox().clientHeight, 0);
      const initial = wrappers().length;
      assert.isBelow(initial, turns * 2);
      for (let frame = 0; frame < 5; frame += 1) await nextFrame();
      assert.strictEqual(wrappers().length, initial, "no hidden fill loop");
    } finally {
      style.remove();
    }
    await waitUntil(
      () => chatBox().parentElement!.clientWidth > 0,
      "a visible chat",
    );
    chatBox().scrollTop = 0;
    await waitUntil(
      () => Boolean(wrapperAt(turns * 2 - 3)),
      "older messages after expansion",
    );
    chatBox().scrollTop = chatBox().scrollHeight;
    await nextFrame();
    await Zotero.Promise.delay(150);
    await switchTo(keyB, "B", turns - 1);
  });

  it("keeps the newest message still while older messages wait", async function () {
    await switchTo(keyA, "A", turns - 1);
    assert.isBelow(
      wrappers().length,
      turns * 2,
      "the first frame draws only part of a long chat",
    );
    const newest = wrapperAt(turns * 2 - 1)!;
    assert.isOk(newest, "the newest message is drawn first");
    const newestOffset = offsetInView(newest);
    for (let frame = 0; frame < 60; frame += 1) {
      assert.isAtMost(
        Math.abs(distanceFromBottom()),
        1,
        `frame ${frame}: the view stays at the bottom`,
      );
      assert.isAtMost(
        Math.abs(offsetInView(wrapperAt(turns * 2 - 1)!) - newestOffset),
        1,
        `frame ${frame}: the newest message does not move`,
      );
      await nextFrame();
    }
    assert.isNull(
      wrapperAt(0),
      "messages far above the reader wait until the reader scrolls to them",
    );
  });

  it("draws older messages as the reader scrolls up to them", async function () {
    let steps = 0;
    while (!allDrawnInOrder()) {
      assert.isBelow(steps, 600, "scrolling up reaches the first message");
      steps += 1;
      chatBox().scrollTop = 0;
      const top = wrappers()[0];
      const topOffset = offsetInView(top);
      await nextFrame();
      await nextFrame();
      assert.isAtMost(
        Math.abs(offsetInView(top) - topOffset),
        2,
        `step ${steps}: messages drawn above do not move what the reader reads`,
      );
    }
  });

  it("lands a saved position inside older messages", async function () {
    await waitUntil(allDrawnInOrder, "A fully drawn");
    // Read an old answer: put its top a little below the top edge.
    const targetIndex = 21;
    const box = chatBox();
    box.scrollTop += offsetInView(wrapperAt(targetIndex)!) - 40;
    // The scroll listener records the reader's position.
    await nextFrame();
    await nextFrame();
    await Zotero.Promise.delay(150);
    const savedOffset = offsetInView(wrapperAt(targetIndex)!);

    await switchTo(keyB, "B", turns - 1);
    await nextFrame();
    await switchTo(keyA, "A", targetIndex >> 1);
    const firstFrameTarget = wrapperAt(targetIndex);
    assert.isOk(firstFrameTarget, "the saved message is drawn first");
    assert.isAtMost(
      Math.abs(offsetInView(firstFrameTarget!) - savedOffset),
      2,
      "the saved position lands on the first frame",
    );
    assert.isBelow(wrappers().length, turns * 2, "the rest comes later");
    for (let frame = 0; frame < 60; frame += 1) {
      assert.isAtMost(
        Math.abs(offsetInView(wrapperAt(targetIndex)!) - savedOffset),
        2,
        `frame ${frame}: the read message does not move`,
      );
      await nextFrame();
    }
  });
  it("draws an older turn before the turn rail jumps to it", async function () {
    chatBox().scrollTop = chatBox().scrollHeight;
    await nextFrame();
    await Zotero.Promise.delay(150);
    await switchTo(keyB, "B", turns - 1);
    const firstMarker = () =>
      content().querySelector<HTMLButtonElement>(
        '.llm-turn-navigator-marker[data-turn-index="0"][aria-label*="B question 0"]',
      );
    await waitUntil(() => Boolean(firstMarker()), "the first marker of chat B");
    assert.isNull(
      wrapperAt(0),
      "the first turn is still waiting when the rail is used",
    );
    firstMarker()!.click();
    assert.isOk(wrapperAt(0), "the jump draws the first turn at once");
    assert.isTrue(allDrawnInOrder(), "every message is drawn in order");
    await waitUntil(
      () => Math.abs(offsetInView(wrapperAt(0)!)) <= 16,
      "the jump reaches the first turn",
    );
  });

  it("keeps a turn preview current during streaming and on focus", async function () {
    // Replay changes only the in-memory history. Use the existing, saved chat.
    await api.resizeStandaloneWindow(1200, 760);
    const marker = (turn: number) =>
      content().querySelector<HTMLButtonElement>(
        `.llm-turn-navigator-marker[data-turn-index="${turn}"]`,
      );
    const preview = () =>
      content().querySelector<HTMLElement>(".llm-turn-navigator-preview")!;
    const status = () =>
      preview().querySelector<HTMLElement>(
        ".llm-turn-navigator-preview-status",
      )!;
    const streaming = api.exerciseNativeStreamingReplay({
      surface: "standalone",
      historyTurns: 6,
      chunks: 20,
      runMode: "chat",
    });
    try {
      await waitUntil(
        () =>
          Boolean(marker(6)?.getBoundingClientRect().height) &&
          Boolean(
            marker(6)
              ?.getAttribute("aria-label")
              ?.includes("Review the corpus"),
          ),
        "the streaming turn marker appears",
      );
      marker(6)!.dispatchEvent(new win.Event("pointerover", { bubbles: true }));
      assert.isFalse(preview().hidden);
      assert.include(preview().textContent, "Review the corpus");
      assert.isFalse(status().hidden);
      await waitUntil(
        () => Boolean(preview().textContent?.includes("Paragraph 1")),
        "the open preview updates with new text",
      );
      assert.isFalse(status().hidden);
    } finally {
      await streaming;
    }
    await nextFrame();
    assert.isTrue(status().hidden, "completion removes the streaming label");
    marker(6)!.dispatchEvent(new win.Event("pointerout", { bubbles: true }));
    marker(0)!.dispatchEvent(new win.FocusEvent("focusin", { bubbles: true }));
    assert.isFalse(preview().hidden);
    assert.include(preview().textContent, "Earlier question 0");
    assert.include(preview().textContent, "A completed answer.");
    assert.notInclude(preview().textContent, "Review the corpus");
    marker(0)!.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true }));
  });

  it("releases an agent answer when the same panel opens a blank chat", async function () {
    await startNewChat();
    const text = "Answer with a completed trace";
    await api.seedStandaloneConversation([
      { role: "user", text: "Question" },
      {
        role: "assistant",
        runMode: "agent",
        text,
        pendingAgentTraceEvents: [
          {
            runId: "release-on-new-chat",
            seq: 1,
            eventType: "final",
            payload: { type: "final", text },
            createdAt: Date.now(),
          },
        ],
      },
    ]);
    const root = panelRoot();
    assert.exists(wrapperAt(1)?.querySelector(".llm-agent-activity"));
    const answer = new WeakRef(wrapperAt(1)!);
    await startNewChat();
    await waitUntil(() => wrappers().length === 0, "the blank chat opens");
    assert.strictEqual(panelRoot(), root, "the panel stayed mounted");
    // The live panel used to keep its previous trace and answer until a
    // non-empty chat replaced them. Force native collection before checking.
    await api.memoryProbeInspect({ label: "blank-chat", gc: true });
    assert.isUndefined(answer.deref(), "the retired answer was released");
  });
});
