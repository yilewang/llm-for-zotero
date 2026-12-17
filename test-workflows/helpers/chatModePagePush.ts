import { assert } from "chai";

/** Read the actual old and new page animations before the outgoing page is removed. */
export async function checkChatPagePush(
  host: HTMLElement,
  direction: "left" | "right",
  pick: () => unknown,
  historyList?: HTMLElement,
  expectedRow?: string,
): Promise<void> {
  const win = host.ownerDocument.defaultView!;
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)")?.matches;
  const animation = (target?: Element | null) =>
    target
      ?.getAnimations()
      .find((a) =>
        (a.effect as KeyframeEffect)
          .getKeyframes()
          .some((frame) => frame.transform),
      );
  const movement = (page?: Element | null) => {
    const canvas = page?.parentElement?.querySelector(
      ":scope > .llm-chat-page-outgoing",
    );
    const outgoing = animation(canvas);
    const incoming = animation(page);
    if (!page || !canvas || !outgoing || !incoming) return;
    const from = (incoming.effect as KeyframeEffect).getKeyframes()[0]
      .transform;
    const to = (outgoing.effect as KeyframeEffect)
      .getKeyframes()
      .at(-1)?.transform;
    return {
      enter: new win.DOMMatrix(String(from)).m41,
      leave: new win.DOMMatrix(String(to)).m41,
      duration: incoming.effect!.getTiming().duration,
      start: incoming.startTime,
      topOffset:
        canvas.getBoundingClientRect().top - page.getBoundingClientRect().top,
      bottomOffset:
        canvas.getBoundingClientRect().bottom -
        page.getBoundingClientRect().bottom,
    };
  };
  type Motion = NonNullable<ReturnType<typeof movement>>;
  let sample:
    | { transcript: Motion; history?: Motion; rows?: string }
    | undefined;
  let captured = false;
  const sampleFrame = () => {
    captured ||= Boolean(host.querySelector(".llm-chat-page-outgoing"));
    const transcript = movement(host.querySelector(".llm-messages"));
    const history = movement(historyList);
    if (transcript && (!historyList || history))
      sample = {
        transcript,
        history,
        rows: historyList?.textContent || undefined,
      };
  };
  const observer = new win.MutationObserver(sampleFrame);
  observer.observe(host, { childList: true, subtree: true });
  try {
    await pick();
    if (reduced) {
      await Zotero.Promise.delay(450);
      assert.isFalse(captured);
      return;
    }
    const deadline = Date.now() + 4000;
    while (!sample && Date.now() < deadline) {
      sampleFrame();
      await Zotero.Promise.delay(15);
    }
    assert.isDefined(
      sample,
      "the visible pages should travel on a mode change",
    );
    for (const motion of [sample!.transcript, sample!.history]) {
      if (!motion) continue;
      assert.equal(motion.duration, 400);
      assert.isAbove(direction === "left" ? motion.enter : -motion.enter, 0);
      assert.closeTo(
        motion.leave,
        -motion.enter,
        1,
        "the pages meet edge to edge",
      );
    }
    if (historyList) {
      assert.closeTo(
        sample!.history!.topOffset,
        0,
        1,
        "the outgoing history stays below the navigation",
      );
      assert.closeTo(
        sample!.history!.bottomOffset,
        0,
        1,
        "the outgoing history stays above Preferences",
      );
      assert.closeTo(
        Math.abs(sample!.history!.enter),
        historyList.offsetWidth,
        1,
      );
      assert.equal(
        sample!.history!.start,
        sample!.transcript.start,
        "history and conversation move together",
      );
      if (expectedRow)
        assert.include(
          sample!.rows,
          expectedRow,
          "incoming history already contains the new rows",
        );
    }
    while (
      host.querySelector(".llm-chat-page-outgoing") &&
      Date.now() < deadline
    )
      await Zotero.Promise.delay(25);
    assert.isNull(host.querySelector(".llm-chat-page-outgoing"));
  } finally {
    observer.disconnect();
  }
}

/** Measure the painted selection after it lands on either end of the track. */
export async function checkSelectedTabInsets(group: Element): Promise<void> {
  const thumb = group.querySelector<HTMLElement>(".llm-chat-mode-thumb")!;
  await Promise.all(
    thumb.getAnimations().map((animation) => animation.finished),
  );
  const track = group.getBoundingClientRect();
  const pill = thumb.getBoundingClientRect();
  const top = pill.top - track.top;
  assert.isAbove(top, 0, "the track is visible around the selection");
  assert.closeTo(track.bottom - pill.bottom, top, 0.25, "even vertical inset");
  const selected = group.querySelector('[aria-pressed="true"]')!;
  assert.equal(thumb.parentElement, selected);
  const edge =
    selected === group.firstElementChild
      ? pill.left - track.left
      : track.right - pill.right;
  assert.closeTo(edge, top, 0.25, "the outer edge matches the vertical inset");
}
