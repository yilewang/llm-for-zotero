import { stripWebSourceMarkersForDisplay } from "../../webAccess/attribution";
import { withChatContentScrollGuard } from "./chatScrollSnapshots";
import { renderRenderedMarkdownInto } from "./renderedMarkdown";
import { applyStableAnimationPhase } from "./stableAnimationPhase";
import { renderStreamingMarkdownInto } from "./streamingMarkdown";

/**
 * The model's thinking as the chat shows it: grey italic text between the
 * steps, and a "Thinking" row while a run has nothing newer to show.
 */

/**
 * Slanted Chinese, Japanese and Korean is hard to read, so a thought written
 * in them stays upright. Its opening decides, so the look never flips while
 * the thought grows.
 */
export function markThinkingScript(target: HTMLElement, text: string): void {
  const opening = text.slice(0, 200);
  const wide = opening.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g);
  target.classList.toggle(
    "llm-thinking-upright",
    (wide?.length || 0) * 5 > opening.length,
  );
}

/** A thought taller than this many lines keeps only its latest lines in sight. */
const LONG_THOUGHT_LINES = 5.9;

const thoughtObservers = new WeakMap<Window, ResizeObserver>();

function observeThoughtHeight(text: HTMLElement): void {
  const win = text.ownerDocument.defaultView;
  if (!win?.ResizeObserver) return;
  let observer = thoughtObservers.get(win);
  if (!observer) {
    observer = new win.ResizeObserver((entries) => {
      const long = new Map<Element | null, HTMLElement[]>();
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const style = win.getComputedStyle(target);
        const line =
          parseFloat(style?.lineHeight || "") ||
          parseFloat(style?.fontSize || "") * 1.55;
        if (!(entry.contentRect.height > line * LONG_THOUGHT_LINES)) continue;
        // Long once is long for good: the view never flips back and forth.
        observer!.unobserve(target);
        const box = target.closest("#llm-chat-box");
        long.set(box, [...(long.get(box) || []), target]);
      }
      // The thoughts get shorter, which moves the page: the chat's scroll
      // owner must know the move is ours, not the reader scrolling away.
      for (const targets of long.values())
        withChatContentScrollGuard(targets[0], () => {
          for (const target of targets) {
            target.parentElement?.classList.add("llm-thought-long");
          }
        });
    });
    thoughtObservers.set(win, observer);
  }
  observer.observe(text);
}

/**
 * A thought sits under its own row, whose chevron folds it away and brings
 * it back. A long thought would push the answer off the screen, and its
 * start is the least useful part while the model works, so its text sits in
 * a small window that shows the latest lines: a click on the text opens the
 * rest and a second click shortens it again. Dragging to select text is not
 * a click.
 * Returns the two elements to place where the text would have gone.
 */
export function keepLatestLines(
  text: HTMLElement,
  label: string,
): [HTMLElement, HTMLElement] {
  const doc = text.ownerDocument;
  const more = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "button",
  ) as HTMLButtonElement;
  more.type = "button";
  more.className = "llm-thought-more";
  more.textContent = label;
  more.setAttribute("aria-expanded", "true");
  const view = doc.createElement("div");
  view.className = "llm-thought-window";
  view.appendChild(text);
  more.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    withChatContentScrollGuard(view, () => {
      const shut = view.classList.toggle("llm-thought-shut");
      // Brought back, a long thought shows its latest lines again.
      if (shut) view.classList.remove("llm-thought-open");
      more.setAttribute("aria-expanded", String(!shut));
    });
  });
  view.addEventListener("click", () => {
    if (!view.classList.contains("llm-thought-long")) return;
    const selection = doc.defaultView?.getSelection();
    if (selection && !selection.isCollapsed) return;
    withChatContentScrollGuard(view, () => {
      view.classList.toggle("llm-thought-open");
    });
  });
  observeThoughtHeight(text);
  return [more, view];
}

const drawnThoughts = new WeakMap<HTMLElement, string>();

/**
 * Draws one thought of a run's trace. Model reasoning may quote web source
 * markers, and a runtime may end every thought with blank lines (Antigravity
 * sends three newlines); neither is shown.
 */
export function renderThought(
  target: HTMLElement,
  raw: string,
  doc: Document,
  streaming: boolean,
): void {
  const text = stripWebSourceMarkersForDisplay(raw).trimEnd();
  if (drawnThoughts.get(target) === text) return;
  drawnThoughts.set(target, text);
  markThinkingScript(target, text);
  if (streaming) {
    renderStreamingMarkdownInto(target, text, doc, () => {});
    return;
  }
  try {
    renderRenderedMarkdownInto(target, text, doc, { sideItems: false });
  } catch {
    target.textContent = text;
  }
}

export function createThinkingIcon(doc: Document): HTMLElement {
  const icon = doc.createElement("span");
  icon.className = "llm-thinking-icon";
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

/** The row that stands for the model's silence: nothing newer to show yet. */
export function createWaitingRow(
  doc: Document,
  startedAt: number,
): HTMLElement {
  const step = doc.createElement("div");
  step.className = "llm-trace-step llm-agent-waiting";
  const row = doc.createElement("div");
  row.className = "llm-at-row";
  const text = doc.createElement("span");
  text.className = "llm-at-text";
  const label = doc.createElement("span");
  label.className = "llm-text-shimmer";
  label.textContent = "Thinking";
  text.appendChild(label);
  row.append(createThinkingIcon(doc), text);
  step.appendChild(row);
  applyStableAnimationPhase(step, startedAt);
  return step;
}
