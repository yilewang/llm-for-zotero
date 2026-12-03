import { assert } from "chai";

/** Read the actual old and new page animations before the outgoing page is removed. */
export async function checkChatPagePush(
  host: HTMLElement,
  direction: "left" | "right",
  pick: () => unknown,
): Promise<void> {
  const win = host.ownerDocument.defaultView!;
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)")?.matches;
  let motion: { leave: string; enter: string; duration: unknown } | undefined;
  const observer = new win.MutationObserver(() => {
    const page = host.querySelector(".llm-chat-page-outgoing");
    const incoming = page?.parentElement?.querySelector(".llm-messages");
    const outgoingEffect = page?.getAnimations()[0]?.effect as
      | KeyframeEffect
      | undefined;
    const incomingEffect = incoming
      ?.getAnimations()
      .map((animation) => animation.effect as KeyframeEffect)
      .find((effect) => effect.getKeyframes()[0]?.transform);
    if (outgoingEffect && incomingEffect) {
      motion = {
        leave: String(outgoingEffect.getKeyframes().at(-1)?.transform),
        enter: String(incomingEffect.getKeyframes()[0].transform),
        duration: incomingEffect.getTiming().duration,
      };
    }
  });
  observer.observe(host, { childList: true, subtree: true });
  try {
    await pick();
    if (reduced) {
      await Zotero.Promise.delay(450);
      assert.isUndefined(motion);
      return;
    }
    const deadline = Date.now() + 4000;
    while (!motion && Date.now() < deadline) await Zotero.Promise.delay(15);
    assert.isDefined(motion, "both pages should travel on a mode change");
    const enter = new win.DOMMatrix(motion!.enter).m41;
    const leave = new win.DOMMatrix(motion!.leave).m41;
    assert.equal(motion!.duration, 400);
    assert.isAbove(direction === "left" ? enter : -enter, 0);
    assert.closeTo(leave, -enter, 1, "the pages meet edge to edge");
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
