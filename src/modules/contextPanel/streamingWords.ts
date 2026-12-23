/**
 * Text that streams in arrives in lumps: a few words at a time, or a whole
 * paragraph after seconds of silence. Each new word fades in just after the
 * one before it, so a lump reads as an even flow.
 *
 * All text is in the document, at its final place, from the moment it
 * arrives; only its opacity is late. So nothing here can lose or reorder
 * text, and finding, copying or stopping an answer sees all of it.
 */
export const STREAMING_WORD_CLASS = "llm-streaming-word";
/** Matches the animation in zoteroPane.css. */
const WORD_FADE_MS = 240;
/** A lump that follows a long silence flows at this pace... */
const WORD_PACE_MS = 20;
/** ...but never takes longer than this to show. */
const LONGEST_FLOW_MS = 1000;
/**
 * More words than this at once are not a line being written but a page
 * arriving (a reopened chat, a pasted-in thought): marking each of them
 * would cost more than the motion is worth, so they appear as they are.
 */
const MOST_FLOWING_WORDS = 150;
/** The usual time between two redraws of a streaming answer. */
const REDRAW_MS = 120;

const WIDE = "\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef";
const TOKENS = new RegExp(`\\s+|[${WIDE}]|[^\\s${WIDE}]+`, "gu");

/** Parts that draw or fade in as one piece, or whose text is not prose. */
const WHOLE_PARTS =
  "pre, code, .llm-codeblock-shell, .llm-live-figure, svg, math, button, select, textarea, iframe, .katex, " +
  ".llm-quote-card, .llm-svg-preview, .llm-html-preview, .llm-mermaid-preview, " +
  "[contenteditable=false]";

export type WordEntrances = {
  /**
   * Marks the words in newly drawn blocks that the reader has not seen in
   * full. `committed` stays mounted; `tail` is drawn again next time.
   */
  enter: (committed: HTMLElement[], tail: HTMLElement, now: number) => void;
  /** The text is drawn again from its start: what was seen stays still. */
  restart: () => void;
  /** Stops the clean-up; the element is going away. */
  dispose: () => void;
};

type Word = { node: Text; start: number; end: number };

function readWords(root: HTMLElement): Word[] {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const words: Word[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest(WHOLE_PARTS)) continue;
    for (const match of node.data.matchAll(TOKENS)) {
      if (!match[0].trim()) continue;
      const start = match.index ?? 0;
      words.push({ node, start, end: start + match[0].length });
    }
  }
  return words;
}

function wrapWords(
  words: Word[],
  delays: (number | null)[],
): { span: HTMLElement; delay: number }[] {
  const wrapped: { span: HTMLElement; delay: number }[] = [];
  // Backwards, so splitting a text node keeps the earlier offsets valid.
  for (let index = words.length - 1; index >= 0; index -= 1) {
    const delay = delays[index];
    if (delay === null) continue;
    const { node, start, end } = words[index];
    if (end < node.data.length) node.splitText(end);
    const word = start > 0 ? node.splitText(start) : node;
    const span = node.ownerDocument.createElement("span");
    span.className = STREAMING_WORD_CLASS;
    span.style.animationDelay = `${Math.round(delay)}ms`;
    word.replaceWith(span);
    span.appendChild(word);
    wrapped.push({ span, delay });
  }
  return wrapped;
}

/** Back to the plain text the renderer drew, keeping a reader's selection. */
function unwrapWords(spans: HTMLElement[]): void {
  const parents = new Set<Node>();
  for (const span of spans) {
    if (!span.parentNode) continue;
    parents.add(span.parentNode);
    span.replaceWith(span.firstChild!);
  }
  for (const parent of parents) parent.normalize();
}

export function createWordEntrances(): WordEntrances {
  /** Words inside committed blocks, which are not drawn again. */
  let settled = 0;
  /** When each later word starts to fade in. */
  let starts: number[] = [];
  let lastArrival = -Infinity;
  let flowEnd = 0;
  /** The words still marked, and when each has faded in. */
  let fading: { span: HTMLElement; end: number }[] = [];
  let lastTail: HTMLElement | null = null;
  let timer: { win: Window; id: number } | null = null;

  const settle = (win: Window) => {
    timer = null;
    const now = win.performance!.now();
    unwrapWords(fading.filter(({ end }) => end <= now).map(({ span }) => span));
    fading = fading.filter(({ end }) => end > now);
    scheduleSettle(win);
  };
  const scheduleSettle = (win: Window) => {
    if (timer || !fading.length) return;
    const id = win.setTimeout(() => settle(win), WORD_FADE_MS);
    timer = { win, id };
  };
  return {
    restart() {
      starts = [...new Array<number>(settled).fill(-Infinity), ...starts];
      settled = 0;
    },
    dispose() {
      if (timer) timer.win.clearTimeout(timer.id);
      timer = null;
      fading = [];
    },
    enter(committed, tail, now) {
      const view = tail.ownerDocument.defaultView;
      const still = view?.matchMedia(
        "(prefers-reduced-motion: reduce)",
      )?.matches;
      const committedWords = committed.flatMap(readWords);
      const words = [...committedWords, ...readWords(tail)];
      const added = words.length - starts.length;
      if (added > MOST_FLOWING_WORDS) {
        for (let index = 0; index < added; index += 1) starts.push(-Infinity);
        lastArrival = now;
      } else if (added > 0) {
        const gap = Math.max(REDRAW_MS, now - lastArrival);
        const flow = Math.min(added * WORD_PACE_MS, gap, LONGEST_FLOW_MS);
        // The previous lump finishes first, unless that would hold text back.
        const from = Math.min(Math.max(now, flowEnd), now + REDRAW_MS);
        for (let index = 0; index < added; index += 1)
          starts.push(from + (flow * index) / added);
        flowEnd = from + flow;
        lastArrival = now;
      }
      if (!still) {
        const delays = words.map((_, index) =>
          starts[index] + WORD_FADE_MS > now ? starts[index] - now : null,
        );
        if (view && delays.some((delay) => delay !== null)) {
          // The last tail's words left the document with it.
          fading = fading.filter(({ span }) => !lastTail?.contains(span));
          for (const { span, delay } of wrapWords(words, delays))
            fading.push({ span, end: now + delay + WORD_FADE_MS });
          scheduleSettle(view);
        }
      }
      // Markdown that closes can drop a word (a link's address, a marker).
      starts = starts.slice(committedWords.length, words.length);
      settled += committedWords.length;
      lastTail = tail;
    },
  };
}
