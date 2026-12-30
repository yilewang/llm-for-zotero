import { withChatContentScrollGuard } from "./chatScrollSnapshots";
import {
  attachStreamingTailChrome,
  renderRenderedMarkdownInto,
} from "./renderedMarkdown";
import { copyFlatContentScope, isInFlatContentScope } from "./contentChrome";
import { mountLiveFigure, type LiveFigure } from "./liveFigure";
import { isLiveDocument } from "./panelLiveness";
import { isOutsideAnswerContent } from "./sidePanelItems";
import {
  STREAMING_WORD_CLASS,
  createWordEntrances,
  type WordEntrances,
} from "./streamingWords";
import {
  previewStreamingTail,
  splitSettledMarkdownBlocks,
} from "../../utils/markdown";
import { findOpenFigureFence } from "../../utils/partialFigure";
import { createCoalescedFrameScheduler } from "./setupHandlers/controllers/uiSchedulingController";

/**
 * Each block of a streaming answer renders into its own wrapper, so a
 * wrapper's first and last children are not the answer's. The stylesheet
 * keeps the final answer's spacing on them, and drops the last paragraph's
 * gap only in the block marked as the end.
 */
const STREAMING_BLOCK_CLASS = "llm-streaming-block";
const STREAMING_END_CLASS = "llm-streaming-end";

/** How long a live figure waits for its finished block before it leaves. */
const FIGURE_HANDOVER_LIMIT_MS = 1000;
/** A finished diagram may still have to be laid out. */
const DIAGRAM_HANDOVER_LIMIT_MS = 5000;

/**
 * The finished figure loads its picture or page after it is mounted. It waits
 * unseen, at its real width, while the live one stays; then they trade places
 * in one step, so the reader never sees a gap.
 */
function handOverLiveFigure(
  target: HTMLElement,
  live: HTMLElement,
  blocks: HTMLElement[],
  onResize: () => void,
): void {
  const win = target.ownerDocument.defaultView;
  const figure = blocks
    .map((block) =>
      block.querySelector<HTMLElement>(
        ".llm-svg-preview > img, .llm-html-preview > iframe, .llm-mermaid-preview",
      ),
    )
    .find(Boolean);
  if (!win || !figure) {
    live.remove();
    return;
  }
  const width = `${target.clientWidth}px`;
  for (const block of blocks) {
    block.style.cssText = `display:block;position:absolute;visibility:hidden;width:${width}`;
  }
  let done = false;
  const swap = () => {
    if (done) return;
    done = true;
    if (!isLiveDocument(target.ownerDocument)) return;
    withChatContentScrollGuard(target, () => {
      live.remove();
      for (const block of blocks) block.style.cssText = "display:contents";
      onResize();
    });
  };
  if (figure.classList.contains("llm-mermaid-preview")) {
    const Observer = (
      win as unknown as { MutationObserver: typeof MutationObserver }
    ).MutationObserver;
    const observer = new Observer(() => {
      if (!/^(?:rendered|error)$/.test(figure.dataset.mermaidState || ""))
        return;
      observer.disconnect();
      swap();
    });
    observer.observe(figure, {
      attributes: true,
      attributeFilter: ["data-mermaid-state"],
    });
    win.setTimeout(swap, DIAGRAM_HANDOVER_LIMIT_MS);
    return;
  }
  // A frame's load reaches only capture listeners in Zotero's windows.
  figure.addEventListener("load", () => win.requestAnimationFrame(swap), true);
  win.setTimeout(swap, FIGURE_HANDOVER_LIMIT_MS);
}

/** Stable Markdown blocks share the normal renderer; only the unfinished tail is reparsed. */
const streams = new WeakMap<
  HTMLElement,
  {
    source: string | undefined;
    committed: string;
    tail: HTMLElement;
    pending: string;
    /** Top-level elements inside committed blocks, which stay mounted. */
    committedElements: number;
    /** The block holding the answer's last element (see STREAMING_END_CLASS). */
    end: HTMLElement | null;
    /** When each top-level element first appeared, by position. */
    appeared: number[];
    /** When each word first appeared, by position. */
    words: WordEntrances;
    /** The figure the text ends inside of; it takes new text by itself. */
    live: LiveFigure | null;
    scheduler: ReturnType<typeof createCoalescedFrameScheduler>;
  }
>();

export function renderStreamingMarkdownInto(
  target: HTMLElement,
  source: string,
  doc: Document,
  onResize: () => void,
): void {
  let state = streams.get(target);
  if (!state || !source.startsWith(state.source ?? "")) {
    state?.scheduler.cancel();
    state?.live?.dispose();
    state?.words.restart();
    const tail = doc.createElement("div");
    const next = {
      source: undefined as string | undefined,
      committed: "",
      tail,
      pending: "",
      committedElements: 0,
      end: null as HTMLElement | null,
      // A restart redraws content the reader already saw; keep it still.
      appeared: state?.appeared ?? [],
      words: state?.words ?? createWordEntrances(),
      live: null as LiveFigure | null,
      scheduler: null! as ReturnType<typeof createCoalescedFrameScheduler>,
    };
    next.scheduler = createCoalescedFrameScheduler({
      getWindow: () => doc.defaultView,
      run: () => {
        // A closed window's target still reports isConnected; drawing into
        // its document crashes Zotero.
        if (
          !target.isConnected ||
          !isLiveDocument(doc) ||
          streams.get(target) !== next
        )
          return;
        if (next.live) {
          if (next.live.extend(next.pending.slice(next.committed.length)))
            return;
          next.live.dispose();
        }
        const wasLive = Boolean(next.live);
        next.live = null;
        // Prepare off-DOM so a budget yield never exposes committed blocks
        // alongside the previous tail, or clears a restarted stream early.
        const now = () => doc.defaultView?.performance.now() ?? Date.now();
        const started = now();
        let committed = next.committed;
        const blocks: HTMLElement[] = [];
        const sideItems = isOutsideAnswerContent(target) ? false : undefined;
        let settledAll = true;
        const stable = splitSettledMarkdownBlocks(
          next.pending.slice(committed.length),
        );
        for (const raw of stable) {
          if (now() - started >= 8 && blocks.length) {
            next.scheduler.schedule();
            settledAll = false;
            break;
          }
          const block = doc.createElement("div");
          block.className = STREAMING_BLOCK_CLASS;
          block.style.display = "contents";
          // The block renders off-DOM, so flat hydrators cannot see the
          // destination's scope. Copy it onto the block first.
          copyFlatContentScope(target, block);
          renderRenderedMarkdownInto(block, raw, doc, {
            onAsyncContentRendered: onResize,
            sideItems,
          });
          blocks.push(block);
          committed += raw;
        }
        const tail = doc.createElement("div");
        tail.className = STREAMING_BLOCK_CLASS;
        copyFlatContentScope(target, tail);
        const tailText = next.pending.slice(committed.length);
        const openFigure =
          settledAll && isInFlatContentScope(target)
            ? findOpenFigureFence(tailText)
            : null;
        renderRenderedMarkdownInto(tail, previewStreamingTail(tailText), doc, {
          onAsyncContentRendered: onResize,
          deferEnrichment: true,
          openFigures: openFigure ? "live" : "code",
          sideItems,
        });
        attachStreamingTailChrome(tail, doc);
        next.words.enter(blocks, tail, now());
        const fresh = [...blocks, tail].flatMap((block) =>
          Array.from(block.children),
        ) as HTMLElement[];
        markStreamingEntrances(
          fresh,
          next.appeared,
          next.committedElements,
          now(),
        );
        withChatContentScrollGuard(target, () => {
          if (next.tail.parentElement === target) {
            if (wasLive && blocks.length) {
              next.tail.after(...blocks, tail);
              handOverLiveFigure(target, next.tail, blocks, onResize);
            } else {
              next.tail.replaceWith(...blocks, tail);
            }
          } else {
            target.replaceChildren(...blocks, tail);
          }
          // An empty tail leaves the last committed block at the end.
          const end = tail.children.length
            ? tail
            : (blocks[blocks.length - 1] ?? next.end);
          if (next.end !== end) next.end?.classList.remove(STREAMING_END_CLASS);
          end?.classList.add(STREAMING_END_CLASS);
          next.end = end;
          next.committed = committed;
          next.committedElements += fresh.length - tail.children.length;
          next.tail = tail;
          onResize();
        });
        if (openFigure) {
          next.live = mountLiveFigure({
            root: tail,
            text: tailText,
            fence: openFigure,
            doc,
            resize: (change) =>
              withChatContentScrollGuard(target, () => {
                change();
                onResize();
              }),
            onRefused: () => next.scheduler.schedule(),
          });
        }
      },
    });
    streams.set(target, next);
    state = next;
  }
  if (state.source === source) return;
  state.source = source;
  state.pending = source;
  state.scheduler.schedule();
}

export const STREAMING_FADE_IN_MS = 600;

/**
 * Fades in elements that are new to the reader. The tail is rebuilt every
 * frame, so an element's first appearance is recorded by position: a rebuilt
 * element resumes its fade through a negative delay instead of restarting it,
 * and an element older than the fade is left alone.
 */
export function markStreamingEntrances(
  elements: HTMLElement[],
  appeared: number[],
  firstIndex: number,
  now: number,
): void {
  elements.forEach((element, offset) => {
    const index = firstIndex + offset;
    appeared[index] ??= now;
    const elapsed = now - appeared[index];
    if (elapsed >= STREAMING_FADE_IN_MS) return;
    // Text fades in word by word instead (see streamingWords.ts).
    if (element.querySelector(`.${STREAMING_WORD_CLASS}`)) return;
    element.classList.add("llm-streaming-fade-in");
    element.style.animationDelay = `${-Math.round(elapsed)}ms`;
    // Drop the class once done, or a hidden-then-shown panel replays it.
    const settle = (event: Event) => {
      if (event.target !== element) return;
      element.removeEventListener("animationend", settle);
      element.classList.remove("llm-streaming-fade-in");
      element.style.animationDelay = "";
    };
    element.addEventListener("animationend", settle);
  });
}

export function disposeStreamingMarkdown(target: HTMLElement): void {
  streams.get(target)?.scheduler.cancel();
  streams.get(target)?.live?.dispose();
  streams.get(target)?.words.dispose();
  streams.delete(target);
}
