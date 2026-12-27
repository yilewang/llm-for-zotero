/**
 * Task progress in a sidebar panel, on the top edge of the chat box, without
 * covering the chat. It has two shapes, and only one shows at a time.
 *
 * - Open, a block tucked onto the chat box and a little narrower than it.
 *   Its first line names the running step and counts the papers read; a
 *   click opens the question's to-do list (`todoSteps.ts`) under it. Under
 *   that, the paper map (`paperMap.ts`); a square shows the paper's pop-up
 *   card, so a paper is followed without leaving the sidebar. The shortcut
 *   row gives way to the block.
 * - Folded, one chip before the shortcuts in their row (`shortcutRow.ts`):
 *   "Papers · 6 in scope" before a question, "Done · 22 papers read" after
 *   the answer. A click opens the block; a click on the block's first line
 *   folds it back.
 *
 * The chip has an x on hover that takes Task progress off screen
 * (`onDismiss`); the owner's Task progress button does the same and brings
 * it back (`setPresent`).
 *
 * While the agent works it is open, unless the user folded it (kept for the
 * session); folded, the chip names the step and its ring
 * fills as papers are read. At rest it is folded unless the user opened it;
 * that choice is kept for the session, in memory only. The chip opens the
 * block; the block's first line at rest, and a click on an empty part of
 * the block at any time, fold it back.
 *
 * The standalone window keeps the details in its side panel, so there the
 * strip is only ever the chip (`onOpen`): it is there in a run too, with a
 * ring that fills as papers are read, and a click opens the side panel.
 *
 * It shows when Task progress applies to the conversation (`visibility.ts`)
 * and there is a step or a paper to show.
 *
 * Repaints are coalesced to at most four a second.
 */
import { t } from "../../../utils/i18n";
import { setShortcutRowAside, setShortcutRowLead } from "../shortcutRow";
import { createTaskChevron, el } from "./outsideView";
import { mountTaskPaperMap } from "./paperMap";
import {
  getTaskProgress,
  isTaskRunLive,
  subscribeTaskProgress,
  taskReadInDepth,
  type TaskProgressRecord,
  type TaskProgressStep,
} from "./store";
import { checklistTodoSteps, resolveTaskPaperLabel } from "./planSteps";
import { createTaskTodoList, renderTaskTodoSteps } from "./todoSteps";
import { TASK_PROGRESS_REPAINT_MS, type TaskProgressViewInput } from "./view";
import {
  shouldShowTaskProgress,
  taskProgressContextApplies,
} from "./visibility";

const STRIP_ID = "llm-task-strip";
/** The strip changed the layout: what floats over the chat measures again. */
export const TASK_STRIP_LAYOUT_EVENT = "llm-task-strip-layout";

const SVG_NS = "http://www.w3.org/2000/svg";

/** The folded chip's icon: a ticked circle, or four squares of a map. */
const CHIP_ICONS = {
  done: [
    ["circle", { cx: "8", cy: "8", r: "6.2" }],
    ["path", { d: "M5.2 8.2l2 2 3.7-4" }],
  ],
  papers: [
    ["rect", { x: "2.2", y: "2.2", width: "4.8", height: "4.8", rx: "1.3" }],
    ["rect", { x: "9", y: "2.2", width: "4.8", height: "4.8", rx: "1.3" }],
    ["rect", { x: "2.2", y: "9", width: "4.8", height: "4.8", rx: "1.3" }],
    ["rect", { x: "9", y: "9", width: "4.8", height: "4.8", rx: "1.3" }],
  ],
} as const;
type ChipIcon = keyof typeof CHIP_ICONS;

function paintChipIcon(doc: Document, host: HTMLElement, kind: ChipIcon) {
  if (host.dataset.icon === kind) return;
  host.dataset.icon = kind;
  const svg = doc.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({
    width: "12",
    height: "12",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }))
    svg.setAttribute(name, value);
  for (const [tag, attributes] of CHIP_ICONS[kind]) {
    const shape = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes))
      shape.setAttribute(name, value);
    svg.append(shape);
  }
  host.replaceChildren(svg);
}

/** The chip's icon in a run: a ring, filled as far as the papers are read. */
function paintChipRing(doc: Document, host: HTMLElement, fraction: number) {
  const round = 2 * Math.PI * 6;
  const dash = `${(Math.min(1, Math.max(0, fraction)) * round).toFixed(1)} ${round.toFixed(1)}`;
  let arc = host.dataset.icon === "ring" ? host.querySelector(".arc") : null;
  if (!arc) {
    host.dataset.icon = "ring";
    const svg = doc.createElementNS(SVG_NS, "svg");
    for (const [name, value] of Object.entries({
      width: "12",
      height: "12",
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
    }))
      svg.setAttribute(name, value);
    const track = doc.createElementNS(SVG_NS, "circle");
    arc = doc.createElementNS(SVG_NS, "circle");
    for (const circle of [track, arc])
      for (const [name, value] of Object.entries({ cx: "8", cy: "8", r: "6" }))
        circle.setAttribute(name, value);
    track.setAttribute("opacity", "0.3");
    arc.setAttribute("class", "arc");
    arc.setAttribute("transform", "rotate(-90 8 8)");
    svg.append(track, arc);
    host.replaceChildren(svg);
  }
  if (arc.getAttribute("stroke-dasharray") !== dash)
    arc.setAttribute("stroke-dasharray", dash);
}

/** Whether the first line was opened, for the session. */
let expandedChoice: boolean | null = null;

/** Forget the session's choice (workflow harness). */
export function resetTaskProgressStripFolds(): void {
  expandedChoice = null;
}

function format(template: string, values: Record<string, string | number>) {
  return t(template).replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

/** The strip's empty host; `buildUI` places it right above the chat box. */
export function createTaskProgressStrip(doc: Document): HTMLElement {
  const host = el(doc, "section", "llm-task-strip");
  host.id = STRIP_ID;
  host.hidden = true;
  host.setAttribute("aria-label", t("Task progress"));
  return host;
}

function crossIcon(doc: Document): SVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(NS, "path");
  path.setAttribute("d", "M2.5 2.5l5 5M7.5 2.5l-5 5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  svg.append(path);
  return svg;
}

export type TaskProgressStripDeps = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
};

export type TaskProgressStrip = {
  setInput: (input: TaskProgressViewInput) => void;
  /**
   * Whether Task progress is on screen at all here. Off, there is no chip
   * and no block until the owner turns it on again (the Task progress
   * button).
   */
  setPresent: (present: boolean) => void;
  /** Repaint now, skipping the coalescing delay. */
  flush: () => void;
  isVisible: () => boolean;
  /** Whether a click keeps a paper's pop-up card open. */
  isCardOpen: () => boolean;
  closeCard: () => void;
  dispose: () => void;
};

export function mountTaskProgressStrip(params: {
  doc: Document;
  host: HTMLElement;
  /** The panel's shortcut row, which holds the strip's folded chip. */
  shortcutRow: HTMLElement | null;
  deps: TaskProgressStripDeps;
  /**
   * The details show elsewhere (the standalone window's side panel): the
   * strip is only the chip, and a click on it calls this.
   */
  onOpen?: () => void;
  /** The chip's x was clicked: the owner takes Task progress off screen. */
  onDismiss?: () => void;
  onVisibilityChange?: (visible: boolean) => void;
}): TaskProgressStrip {
  const { doc, host, deps, shortcutRow } = params;
  let input: TaskProgressViewInput | null = null;
  let disposed = false;
  let visible = false;
  /** In a run: the block, or folded into the chip. Kept for the session. */
  let shownByUser = true;
  let present = true;
  let liveNow = false;
  /** Whether the chip has a block to open: papers or steps. */
  let chipOpens = false;
  /** Where the chip sat in the block when it last opened, as clip insets. */
  let chipInset: string | null = null;
  let paintTimer: unknown = null;
  let lastPaint = -Infinity;

  const line = el(doc, "div", "llm-task-strip-line");
  const head = el(doc, "button", "llm-task-strip-head");
  head.type = "button";
  const chevron = createTaskChevron(doc, "llm-task-card-chevron", "right");
  const title = el(doc, "b", "llm-task-strip-title");
  const text = el(doc, "span", "llm-task-strip-text");
  // Spins by the step name for as long as the agent works.
  const ring = el(doc, "i", "llm-task-strip-ring");
  ring.setAttribute("aria-hidden", "true");
  ring.hidden = true;
  head.append(chevron, ring, title, text);
  const steps = createTaskTodoList(doc, t("To-do list"));

  const chip = el(
    doc,
    "button",
    "llm-shortcut-btn llm-shortcut-chip llm-task-chip",
  );
  chip.type = "button";
  const chipIcon = el(doc, "span", "llm-task-chip-icon");
  chipIcon.setAttribute("aria-hidden", "true");
  const chipTitle = el(doc, "b", "llm-task-chip-title");
  const chipText = el(doc, "span", "llm-task-chip-text");
  // On hover an x grows out at the chip's very left; a click on it takes
  // the chip away (`onDismiss`).
  const chipX = el(doc, "span", "llm-task-chip-x");
  chipX.setAttribute("role", "button");
  chipX.setAttribute("aria-label", t("Remove task progress"));
  chipX.title = t(
    "Remove. The Task progress button at the top brings it back.",
  );
  chipX.append(crossIcon(doc));
  chip.append(chipX, chipIcon, chipTitle, chipText);

  /**
   * The composer's reach over the chat is measured again, now. `going`: the
   * block is about to leave the layout.
   */
  const settle = (going = false) => {
    try {
      const Event = doc.defaultView?.CustomEvent;
      if (Event)
        host.dispatchEvent(
          new Event(TASK_STRIP_LAYOUT_EVENT, { detail: { going } }),
        );
    } catch {
      // The window is gone.
    }
  };

  const flush = () => {
    if (paintTimer !== null) {
      try {
        deps.clearTimeout(paintTimer);
      } catch {
        // The window is gone, and its timers with it.
      }
      paintTimer = null;
    }
    paint();
  };

  const map = mountTaskPaperMap({
    doc,
    deps,
    // The square's own pop-up card says what the paper found, so a click
    // never leaves the sidebar.
    card: true,
    onChange: () => flush(),
  });
  line.append(head, el(doc, "span", "llm-task-strip-space"), map.findButton);
  host.replaceChildren(line, steps, map.root);

  const record = (): TaskProgressRecord | null =>
    input?.conversationKey ? getTaskProgress(input.conversationKey) : null;

  const setText = (node: HTMLElement, value: string) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const setHidden = (node: { hidden: boolean }, hidden: boolean) => {
    if (node.hidden !== hidden) node.hidden = hidden;
  };

  /**
   * The block steps back into its chip: on a click on an empty part of it,
   * and when the user asks for the shortcuts whose place it has taken.
   */
  function foldForShortcuts() {
    if (!visible || leaving) return;
    fold(() => {
      if (liveNow) {
        shownByUser = false;
        map.reset();
      } else expandedChoice = false;
    });
  }

  function paint() {
    if (disposed) return;
    paintTimer = null;
    lastPaint = deps.now();
    const current = record();
    const applies =
      Boolean(input?.conversationKey) &&
      Boolean(current) &&
      (map.isHoldingRemoved() ||
        shouldShowTaskProgress({
          ...input!.visibility,
          planSeen: Boolean(current?.planSeen),
          readInDepth: taskReadInDepth(current),
        }));
    let block = false;
    let folded = false;
    liveNow = false;
    if (applies && current && present) {
      const list: TaskProgressStep[] = current.checklist?.steps || [];
      const live = isTaskRunLive(current);
      const over = !live && current.runState !== "idle";
      const expanded = expandedChoice ?? false;
      liveNow = live;
      const open = !params.onOpen && (live ? shownByUser : expanded);
      const facts = map.paint(current, {
        open,
        basePaperItemId: input!.basePaperItemId,
        removedPaperItemIds: input!.removedPaperItemIds,
      });
      // Papers, a folder or a tag in the context bar: the chip is there from
      // the moment they are added, before the papers are listed and when
      // none are.
      const attached = !facts && taskProgressContextApplies(input!.visibility);
      chipOpens = Boolean(facts) || list.length > 0;
      if (facts || list.length || attached) {
        block = open && chipOpens;
        folded = !block;
        const running = list.find((step) => step.status === "in_progress");
        const done = list.filter((step) => step.status === "completed").length;
        const stepsDone = format("{done} of {total} done", {
          done,
          total: list.length,
        });
        const stepCount = list.length
          ? format(list.length === 1 ? "{count} step" : "{count} steps", {
              count: list.length,
            })
          : "";
        const papersRead = facts?.read
          ? format(
              facts.read === 1 ? "{count} paper read" : "{count} papers read",
              { count: facts.read },
            )
          : "";
        let name: string;
        let detail: string;
        let short: string;
        if (over) {
          // A run that left targets undone says so, as its to-do list does.
          name =
            current.runState !== "completed"
              ? t("Stopped")
              : current.checklist?.end === "completed_with_exceptions"
                ? t("Partly done")
                : t("Done");
          detail = [stepCount, papersRead].filter(Boolean).join(" · ");
          short = papersRead || stepCount;
        } else if (live) {
          name = running?.label || t("Working");
          detail = facts
            ? format("{read} of {total} read", {
                read: facts.read,
                total: facts.total,
              })
            : stepsDone;
          short = detail;
        } else {
          name = facts || attached ? t("Papers") : t("To-do");
          detail = facts
            ? format("{count} in scope", { count: facts.total })
            : list.length
              ? stepsDone
              : current.scope?.listing
                ? format("{count} in scope", { count: 0 })
                : "";
          short = detail;
        }
        if (block) {
          const showSteps = expanded && list.length > 0;
          setHidden(steps, !showSteps);
          if (showSteps)
            renderTaskTodoSteps(
              doc,
              steps,
              checklistTodoSteps(current.checklist!, {
                resolvePaperLabel: resolveTaskPaperLabel,
              }),
            );
          // At rest the line folds the block; in a run it opens the steps.
          const canExpand = !live || list.length > 0;
          chevron.toggleAttribute("hidden", !canExpand);
          // Only what changed is written: nothing moves while text streams.
          const expandedNow = canExpand ? String(expanded) : null;
          if (head.getAttribute("aria-expanded") !== expandedNow) {
            if (expandedNow === null) head.removeAttribute("aria-expanded");
            else head.setAttribute("aria-expanded", expandedNow);
          }
          setHidden(ring, !live);
          setText(title, name);
          setText(text, detail);
          // The search field takes the first line's place.
          setHidden(line, map.isFinding());
        } else {
          if (live)
            paintChipRing(
              doc,
              chipIcon,
              facts?.total ? facts.read / facts.total : 0,
            );
          else paintChipIcon(doc, chipIcon, over ? "done" : "papers");
          setText(chipTitle, name);
          setText(chipText, short);
          const label = t(
            !chipOpens && !params.onOpen
              ? "No papers are directly in what you added. Papers in subfolders are not included."
              : params.onOpen
                ? "Task progress in the side panel"
                : over || list.length
                  ? "Show the to-do list and the paper map"
                  : "Show the paper map",
          );
          if (chip.title !== label) chip.title = label;
        }
      }
    }
    // A block that is shrinking into the chip stays until its motion ends.
    if (block) endLeaving();
    if (!leaving) {
      // The chat takes the block's height back before the block goes, so
      // the panel is never shorter in between: a pane scrolled to its end
      // would scroll back by that much and move the chat box.
      if (!block && !host.hidden) settle(true);
      setHidden(host, !block);
    }
    if (shortcutRow) {
      setShortcutRowLead(shortcutRow, folded ? chip : null);
      setShortcutRowAside(shortcutRow, block, foldForShortcuts);
    }
    if (block !== visible) {
      visible = block;
      params.onVisibilityChange?.(visible);
    }
  }

  const schedule = () => {
    if (disposed || paintTimer !== null) return;
    const wait = Math.max(
      0,
      TASK_PROGRESS_REPAINT_MS - (deps.now() - lastPaint),
    );
    try {
      paintTimer = deps.setTimeout(paint, wait);
    } catch {
      // The window is gone; its strip is never seen again.
    }
  };

  // The block grows out of the chip while it rises from behind the chat box,
  // and shrinks back into the chip while it sinks.
  const rise = (height: number) => Math.round(height * 0.4);
  const OPEN_SHAPE = "inset(0px 0px 0px 0px round 12px 12px 0px 0px)";
  const still = () => {
    try {
      return Boolean(
        doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)")
          ?.matches,
      );
    } catch {
      return true;
    }
  };
  const chipShape = (from: DOMRect | null) => {
    const box = host.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    // Without a chip on screen it folds toward the row's middle.
    const width = from?.width || Math.min(160, box.width);
    const height = from?.height || 24;
    const left = from ? from.left - box.left : (box.width - width) / 2;
    // The block starts lower by its rise, so the shape starts that much
    // higher in it: on screen it begins exactly on the chip.
    const top =
      (from ? from.top - box.top : box.height - height) - rise(box.height);
    const edge = (value: number) => `${Math.max(0, Math.round(value))}px`;
    return `inset(${edge(Math.min(top, box.height - height))} ${edge(
      box.width - left - width,
    )} ${edge(box.height - Math.max(top, 0) - height)} ${edge(left)} round ${
      height / 2
    }px)`;
  };
  let motion: Animation | null = null;
  let contents: Animation[] = [];
  /** The block is shrinking into the chip: shown, but out of the layout. */
  let leaving = false;
  const endLeaving = () => {
    if (!leaving) return;
    leaving = false;
    delete host.dataset.leaving;
    for (const name of [
      "position",
      "margin",
      "left",
      "top",
      "width",
      "pointer-events",
    ])
      host.style.removeProperty(name);
    host.hidden = !visible;
    motion?.cancel();
    settle();
  };
  const play = (from: string, to: string, ms: number, after?: () => void) => {
    motion?.cancel();
    motion = null;
    for (const fade of contents) fade.cancel();
    contents = [];
    if (still() || typeof host.animate !== "function") return after?.();
    const low = `translateY(${rise(host.getBoundingClientRect().height)}px)`;
    try {
      const run = host.animate(
        [
          {
            clipPath: from,
            opacity: from === OPEN_SHAPE ? 1 : 0.4,
            transform: from === OPEN_SHAPE ? "translateY(0)" : low,
          },
          {
            clipPath: to,
            opacity: to === OPEN_SHAPE ? 1 : 0.4,
            transform: to === OPEN_SHAPE ? "translateY(0)" : low,
          },
        ],
        { duration: ms, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
      motion = run;
      // Only the plain shape travels: what the block holds is gone before
      // it shrinks, and comes in once it has grown.
      const opening = to === OPEN_SHAPE;
      contents = Array.from(host.children).flatMap((child) => {
        try {
          return [
            (child as HTMLElement).animate(
              opening
                ? [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }]
                : [{ opacity: 1 }, { opacity: 0, offset: 0.2 }, { opacity: 0 }],
              { duration: ms, easing: "linear" },
            ),
          ];
        } catch {
          return [];
        }
      });
      const end = () => {
        if (motion !== run) return;
        motion = null;
        after?.();
      };
      run.onfinish = end;
      run.oncancel = end;
    } catch {
      after?.();
    }
  };
  // The chat above moves with the block: the layout changes at once, and
  // the chat slides from where its last line was to where it now is.
  const chatBox = () =>
    host.parentElement?.querySelector<HTMLElement>("#llm-chat-box") || null;
  const lastLine = () => {
    const last = chatBox()?.lastElementChild;
    return last ? last.getBoundingClientRect().bottom : null;
  };
  let chatMotion: Animation | null = null;
  const follow = (before: number | null, ms: number) => {
    chatMotion?.cancel();
    chatMotion = null;
    const box = chatBox();
    const after = lastLine();
    if (!box || before === null || after === null || still()) return;
    const shift = Math.round(before - after);
    if (!shift || typeof box.animate !== "function") return;
    // The part that would show past the chat's own edge stays cut off.
    const cut =
      shift > 0
        ? `inset(0px 0px ${shift}px 0px)`
        : `inset(${-shift}px 0px 0px 0px)`;
    try {
      chatMotion = box.animate(
        [
          { transform: `translateY(${shift}px)`, clipPath: cut },
          { transform: "translateY(0)", clipPath: "inset(0px 0px 0px 0px)" },
        ],
        { duration: ms, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    } catch {
      chatMotion = null;
    }
  };
  /** Chip to block: `change` sets the state, the block grows from the chip. */
  const unfold = (change: () => void) => {
    endLeaving();
    const from =
      chip.isConnected && chip.getClientRects().length
        ? chip.getBoundingClientRect()
        : null;
    const before = lastLine();
    change();
    flush();
    if (!visible) return;
    settle();
    follow(before, 380);
    chipInset = chipShape(from);
    if (chipInset) play(chipInset, OPEN_SHAPE, 380);
  };
  /**
   * Block to chip. `change` applies at once, so the chip and the chat take
   * their places; the block stays on screen, out of the layout, while it
   * shrinks into the chip, and the chat follows it down.
   */
  const fold = (change: () => void) => {
    const place = visible && !still() ? host.getBoundingClientRect() : null;
    const parent = host.offsetParent as HTMLElement | null;
    const before = lastLine();
    change();
    flush();
    if (!place || !parent || visible || !host.hidden) return;
    const frame = parent.getBoundingClientRect();
    leaving = true;
    host.dataset.leaving = "true";
    host.hidden = false;
    host.style.position = "absolute";
    host.style.margin = "0";
    host.style.left = `${place.left - frame.left - parent.clientLeft}px`;
    host.style.top = `${place.top - frame.top - parent.clientTop}px`;
    host.style.width = `${place.width}px`;
    host.style.pointerEvents = "none";
    settle();
    follow(before, 300);
    const to =
      chipShape(
        chip.isConnected && chip.getClientRects().length
          ? chip.getBoundingClientRect()
          : null,
      ) || chipInset;
    if (to) play(OPEN_SHAPE, to, 300, endLeaving);
    else endLeaving();
  };

  const onHeadClick = (event: Event) => {
    event.preventDefault?.();
    if (!head.hasAttribute("aria-expanded")) return;
    const closing = expandedChoice ?? false;
    if (liveNow) {
      // In a run the line only opens and closes the steps.
      expandedChoice = !closing;
      flush();
      return;
    }
    (closing ? fold : unfold)(() => {
      expandedChoice = !closing;
    });
    if (chip.isConnected) chip.focus();
  };
  head.addEventListener("click", onHeadClick);
  // A click on an empty part of the block folds it into the chip.
  const onEmptyClick = (event: Event) => {
    const target = event.target as Element | null;
    if (!target?.closest) return;
    if (
      target.closest("button, input, a, .llm-task-todo-step, .llm-task-map-tip")
    )
      return;
    foldForShortcuts();
  };
  host.addEventListener("click", onEmptyClick);
  const onChipClick = (event: Event) => {
    event.preventDefault?.();
    if ((event.target as Element | null)?.closest?.(".llm-task-chip-x"))
      return params.onDismiss?.();
    if (params.onOpen) return params.onOpen();
    if (!chipOpens) return;
    unfold(() => {
      if (liveNow) shownByUser = true;
      else expandedChoice = true;
    });
    if (!host.hidden) head.focus();
  };
  chip.addEventListener("click", onChipClick);

  const unsubscribe = subscribeTaskProgress((conversationKey) => {
    if (conversationKey === input?.conversationKey) schedule();
  });

  return {
    setInput: (next) => {
      const moved = next.conversationKey !== input?.conversationKey;
      input = next;
      // Another conversation: its own papers, so nothing is picked, filtered
      // or searched.
      if (moved) map.reset();
      flush();
    },
    setPresent: (next) => {
      if (next === present) return;
      present = next;
      if (!next) map.reset();
      flush();
      settle();
    },
    flush,
    isVisible: () => visible,
    isCardOpen: map.isCardOpen,
    closeCard: map.closeCard,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      endLeaving();
      motion?.cancel();
      chatMotion?.cancel();
      unsubscribe();
      if (paintTimer !== null) {
        try {
          deps.clearTimeout(paintTimer);
        } catch {
          // The window is gone, and its timers with it.
        }
      }
      head.removeEventListener("click", onHeadClick);
      chip.removeEventListener("click", onChipClick);
      if (shortcutRow) {
        setShortcutRowLead(shortcutRow, null);
        setShortcutRowAside(shortcutRow, false);
      }
      map.dispose();
      host.replaceChildren();
      host.hidden = true;
    },
  };
}
