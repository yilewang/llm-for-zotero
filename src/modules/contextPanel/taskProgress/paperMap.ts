/**
 * The paper map: one square per paper in scope, coloured by what the current
 * question did with it, over a colour key that dims the other squares. A
 * square shows a card with the paper's name and state on hover, and a click
 * asks the owner to show the paper (`onPick`). A search field, opened by the
 * map's magnifier button, fades the squares that do not match.
 *
 * Two owners place it: the strip above the sidebar's chat box (`strip.ts`)
 * and the "Papers" card of the Task progress list in the standalone window's
 * side panel (`view.ts`, which gets it as `deps.createPaperMap`). The owner
 * decides when it paints and places the magnifier button in its own header.
 *
 * A repaint only touches the squares whose state changed, so a scope of many
 * papers costs no more than a few.
 *
 * With `params.card` (the sidebar's strip) the hover card is the paper's own
 * pop-up card: every summary, cited passage and naming sentence the question
 * has for it, each with "Source" and "Show in answer", so the paper is
 * followed without leaving the sidebar. It sits right above its square with
 * a tail pointing at it, stays while the pointer is on it, and a click on
 * the square keeps it open until a second click, its ✕ or Escape.
 *
 * "Remove from scope" at the card's bottom takes the paper out; the card
 * stays, with "Undo" there. The paper's square keeps its place until the card
 * closes. Then it goes, or, when the paper was read, joins the papers outside
 * the scope at the map's end, faded.
 */
import { isOnScreen } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import {
  el,
  TASK_PROGRESS_SHOW_IN_ANSWER_EVENT,
  type TaskProgressShowInAnswerDetail,
} from "./outsideView";
import {
  isTaskRunLive,
  taskPapersBeingRead,
  type TaskProgressRecord,
} from "./store";
import {
  buildTaskPaperCardEntries,
  buildTaskProgressPaperRows,
  countTaskProgress,
  TASK_PROGRESS_REMOVE_PAPER_EVENT,
  TASK_PROGRESS_RESTORE_PAPER_EVENT,
  dispatchTaskPaperPassage,
  taskPaperTurnFacts,
  type TaskPaperCardEntry,
  type TaskPaperMapHandle,
  type TaskPaperMapParams,
  type TaskProgressPaperRow,
} from "./view";

/** Above this many papers the squares are drawn smaller. */
const MANY_PAPERS = 60;
/** How long a note under the map stays. */
const NOTE_MS = 3500;
/** The pointer's time to cross from a square into its pop-up card. */
const CARD_LEAVE_MS = 260;
/** The pop-up card's distance from its square: room for its tail. */
const CARD_GAP_PX = 11;
/**
 * The pop-up card's height before the user drags it: as tall as what it
 * has to show, up to this share of the pane. Each passage shows a few lines
 * until clicked, so a paper cited several times still fits.
 */
const CARD_HEIGHT_SHARE = 0.6;
/**
 * The pop-up card's width before the user drags it: nine tenths of its
 * owner's, within these. A drag may take it to the owner's full width.
 */
const CARD_WIDTH_SHARE = 0.9;
const CARD_MIN_WIDTH_PX = 260;
const CARD_MAX_WIDTH_PX = 560;
/** What each side of the pop-up card keeps of its lower edge for its tail. */
const CARD_TAIL_ROOM_PX = 20;
/** The shortest a drag makes the pop-up card. */
const CARD_MIN_PX = 72;
/**
 * The height the user dragged the pop-up card to: every card opens no taller
 * than it, until Zotero closes or a double-click on the handle resets it
 * (the same rule as the Task progress drawer's handle).
 */
let rememberedCardHeight: number | null = null;
/** The width the user dragged the pop-up card to, by the same rule. */
let rememberedCardWidth: number | null = null;

/** Forget the dragged height of the pop-up card (tests). */
export function resetTaskPaperCardHeight(): void {
  rememberedCardHeight = null;
  rememberedCardWidth = null;
}

/** What the current question did with a paper, as its square shows it. */
export type TaskPaperSquareState =
  | "wait"
  | "now"
  | "read"
  | "close"
  | "cited"
  | "out"
  | "fail";

const SQUARE_STATES: readonly TaskPaperSquareState[] = [
  "wait",
  "now",
  "read",
  "close",
  "cited",
  "out",
  "fail",
];

/** A square state's name; a paper not read says so once the run is over. */
export function taskPaperSquareName(
  state: TaskPaperSquareState,
  live: boolean,
): string {
  switch (state) {
    case "wait":
      return t(live ? "Waiting" : "Not read");
    case "now":
      return t("Reading now");
    case "read":
      return t("Read");
    case "close":
      return t("Checked in detail");
    case "cited":
      return t("Cited");
    case "out":
      return t("Left out");
    case "fail":
      return t("Not readable");
  }
}

/** The square state of one paper in question `turn`. */
export function taskPaperSquareState(
  row: TaskProgressPaperRow,
  turn: number,
  reading: ReadonlySet<number>,
): TaskPaperSquareState {
  if (reading.has(row.itemId)) return "now";
  const facts = taskPaperTurnFacts(row, turn);
  if (facts.excluded) return "out";
  if (row.turnState === "cited") return "cited";
  if (row.turnState === "read" || row.turnState === "skimmed")
    return facts.digested && facts.readDirectly ? "close" : "read";
  if (facts.digested) return "read";
  if (facts.digestFailed || row.scopeText === "none") return "fail";
  return "wait";
}

function format(template: string, values: Record<string, string | number>) {
  return t(template).replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

const SVG_NS = "http://www.w3.org/2000/svg";

function magnifier(doc: Document): Element {
  const icon = doc.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({
    width: "13",
    height: "13",
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
  }))
    icon.setAttribute(name, value);
  const circle = doc.createElementNS(SVG_NS, "circle");
  for (const [name, value] of Object.entries({
    cx: "7",
    cy: "7",
    r: "4.5",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
  }))
    circle.setAttribute(name, value);
  const handle = doc.createElementNS(SVG_NS, "path");
  for (const [name, value] of Object.entries({
    d: "M10.5 10.5 14 14",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
  }))
    handle.setAttribute(name, value);
  icon.append(circle, handle);
  return icon;
}

type Square = {
  button: HTMLButtonElement;
  state: TaskPaperSquareState | "";
  label: string;
  dim: boolean;
  picked: boolean;
  removed: boolean;
};

export function mountTaskPaperMap(
  params: TaskPaperMapParams,
): TaskPaperMapHandle {
  const { doc, deps } = params;
  let disposed = false;
  let noteTimer: unknown = null;
  let finding = false;
  let query = "";
  let filter: TaskPaperSquareState | null = null;
  let picked: string | null = null;
  let hovered: string | null = null;
  /** The pop-up card kept open by a click on its square (`params.card`). */
  let pinned: string | null = null;
  let leaveTimer: unknown = null;
  /** The open card's paper, taken out of the scope: it keeps its place. */
  let held: { row: TaskProgressPaperRow; index: number } | null = null;
  let basePaper = 0;
  let removed: ReadonlySet<number> = new Set();
  let record: TaskProgressRecord | null = null;
  /** What the last paint drew, for the hover card and the search's Enter. */
  let rows: TaskProgressPaperRow[] = [];
  let states = new Map<string, TaskPaperSquareState>();
  let live = false;
  let turn = 0;
  let hits: Set<string> | null = null;
  let shown = false;

  const root = el(doc, "div", "llm-task-map");

  const findButton = el(doc, "button", "llm-task-map-icon");
  findButton.type = "button";
  findButton.title = t("Find a paper");
  findButton.setAttribute("aria-label", t("Find a paper"));
  findButton.append(magnifier(doc));

  const findLine = el(doc, "div", "llm-task-map-find");
  const findInput = el(doc, "input", "llm-task-map-find-input");
  findInput.type = "text";
  findInput.placeholder = t("Find a paper");
  findInput.setAttribute("aria-label", t("Find a paper"));
  findInput.setAttribute("spellcheck", "false");
  findInput.setAttribute("autocomplete", "off");
  const findCount = el(doc, "span", "llm-task-map-find-count");
  const findClose = el(doc, "button", "llm-task-map-icon", "✕");
  findClose.type = "button";
  findClose.title = t("Close");
  findClose.setAttribute("aria-label", t("Close the search"));
  findLine.append(magnifier(doc), findInput, findCount, findClose);
  findLine.hidden = true;

  const grid = el(doc, "div", "llm-task-map-grid");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", t("Paper map"));
  const key = el(doc, "div", "llm-task-map-key");
  const note = el(doc, "div", "llm-task-map-note");
  note.setAttribute("role", "status");
  note.hidden = true;
  const tip = el(doc, "div", "llm-task-map-tip");
  tip.hidden = true;
  // The pop-up card's tail: it points at the card's square.
  const tail = el(doc, "i", "llm-task-map-tail");
  tail.setAttribute("aria-hidden", "true");
  tail.hidden = true;
  // The pop-up card: a handle on its top edge and its scrolling contents.
  const cardGrip = el(doc, "div", "llm-task-map-card-grip");
  cardGrip.title = t("Drag to resize");
  cardGrip.setAttribute("role", "separator");
  cardGrip.setAttribute("aria-orientation", "horizontal");
  cardGrip.setAttribute("aria-label", t("Resize the paper card"));
  const cardBody = el(doc, "div", "llm-task-map-card-body");
  // Its last line: "Remove from scope", then "Undo" for a removed paper.
  const cardEnd = el(doc, "div", "llm-task-map-card-end");
  const cardEndText = el(doc, "small", "", t("Removed from scope"));
  const cardEndButton = el(doc, "button", "llm-task-map-card-scope");
  cardEndButton.type = "button";
  cardEnd.append(cardEndText, cardEndButton);
  if (params.card) {
    tip.classList.add("llm-task-map-pop");
    tip.append(cardGrip, cardBody, cardEnd);
  }
  /** The drag of the card's handle in progress. */
  let cardDrag: {
    /** The square whose card it is. */
    key: string;
    edge: "top" | "left" | "right";
    y: number;
    height: number;
    /** The card's edges as the drag began, and the pointer's gap to its own. */
    left: number;
    right: number;
    grab: number;
  } | null = null;
  // The card's side edges: a drag makes it wider or narrower.
  const sideGrips = (["left", "right"] as const).map((side) => {
    const grip = el(doc, "div", "llm-task-map-card-side");
    grip.dataset.side = side;
    grip.title = t("Drag to resize");
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-label", t("Resize the paper card"));
    return grip;
  });
  if (params.card) tip.append(...sideGrips);
  /**
   * Where a side drag left the card of one square, as the gap from its
   * owner's left edge: that card stays there, any other is centred.
   */
  let cardPlace: { key: string; left: number } | null = null;
  root.append(findLine, grid, key, note, tip, tail);

  const squares = new Map<string, Square>();
  let order = "";
  let keySignature = "";
  let tipSignature = "";

  const setText = (node: HTMLElement, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };
  const setHidden = (node: HTMLElement, hidden: boolean) => {
    if (node.hidden !== hidden) node.hidden = hidden;
  };

  const matches = (row: TaskProgressPaperRow, needle: string) =>
    `${row.creator} ${row.year} ${row.title}`.toLowerCase().includes(needle);

  /** The room above the open card's square: the tallest a drag makes it. */
  let cardRoom = 0;
  const stopLeaving = () => {
    if (leaveTimer === null) return;
    try {
      deps.clearTimeout(leaveTimer);
    } catch {
      // The window is gone, and its timers with it.
    }
    leaveTimer = null;
  };
  let carded: HTMLElement | null = null;
  const mark = (button: HTMLElement | null) => {
    if (carded === button) return;
    if (carded) delete carded.dataset.card;
    carded = button;
    if (button) button.dataset.card = "true";
  };
  const hideTip = () => {
    stopLeaving();
    if (cardDrag) return;
    hovered = null;
    if (pinned) return paintTip();
    setHidden(tip, true);
    setHidden(tail, true);
    mark(null);
  };
  /** The pointer left the square: the card waits for it, then goes. */
  const leaveSoon = () => {
    if (!params.card) return hideTip();
    stopLeaving();
    try {
      leaveTimer = deps.setTimeout(() => {
        leaveTimer = null;
        hideTip();
      }, CARD_LEAVE_MS);
    } catch {
      hideTip();
    }
  };
  const unpin = () => {
    pinned = null;
    hideTip();
  };
  /** Focus goes back to a closed card's square without opening it again. */
  let returning = false;
  const focusQuietly = (button: HTMLElement | undefined) => {
    returning = true;
    try {
      button?.focus();
    } finally {
      returning = false;
    }
  };

  const link = (text: string, run: (from: HTMLElement) => void) => {
    const button = el(doc, "button", "llm-task-map-card-link", text);
    button.type = "button";
    button.addEventListener("click", (event: Event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      run(button);
    });
    return button;
  };
  const showLink = (run: (from: HTMLElement) => void) => {
    const button = link(t("Show in answer"), run);
    button.classList.add("llm-task-map-card-show");
    return button;
  };
  const showInAnswer = (
    from: HTMLElement,
    detail: TaskProgressShowInAnswerDetail,
  ) => {
    const View = (doc.defaultView as any)?.CustomEvent;
    if (typeof View !== "function") return;
    from.dispatchEvent(
      new View(TASK_PROGRESS_SHOW_IN_ANSWER_EVENT, { bubbles: true, detail }),
    );
  };

  /** The pop-up card of one paper: everything the question found in it. */
  const cardChildren = (
    row: TaskProgressPaperRow,
    state: TaskPaperSquareState,
    who: string,
    kept: boolean,
    entries: readonly TaskPaperCardEntry[],
  ): HTMLElement[] => {
    const head = el(doc, "header", "llm-task-map-card-head");
    const swatch = el(doc, "i", "llm-task-map-swatch");
    swatch.dataset.state = state;
    head.append(
      swatch,
      el(doc, "b", "llm-task-map-card-who", who || row.title),
      el(
        doc,
        "span",
        "llm-task-map-card-state",
        taskPaperSquareName(state, live),
      ),
    );
    if (kept) {
      const close = el(doc, "button", "llm-task-map-card-close", "✕");
      close.type = "button";
      close.title = t("Close");
      close.setAttribute("aria-label", t("Close"));
      close.addEventListener("click", (event: Event) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        const button = squares.get(row.key)?.button;
        unpin();
        params.onChange();
        focusQuietly(button);
      });
      head.append(close);
    }
    const children: HTMLElement[] = [head];
    if (who) children.push(el(doc, "p", "llm-task-map-card-title", row.title));
    const summaries = entries.filter((entry) => entry.kind === "summary");
    let linked = false;
    for (const entry of entries) {
      if (entry.kind === "failed") {
        // A plain grey line, not a passage: it quotes nothing.
        children.push(el(doc, "small", "llm-task-map-card-wait", entry.text));
        continue;
      }
      const block = el(doc, "div", "llm-task-map-card-entry");
      block.dataset.kind = entry.kind;
      const label =
        entry.kind === "summary"
          ? summaries.length > 1
            ? entry.label
            : ""
          : entry.kind === "named"
            ? t("In the answer")
            : entry.label;
      if (label) block.append(el(doc, "div", "llm-task-map-card-label", label));
      if (entry.text) {
        // A few lines of it; a click shows all of it, another folds it.
        const text = el(doc, "p", "llm-task-map-card-text", entry.text);
        text.addEventListener("click", (event: Event) => {
          event.stopPropagation?.();
          if (doc.defaultView?.getSelection?.()?.toString()) return;
          const open = text.dataset.open === "true";
          if (!open && text.dataset.long !== "true") return;
          text.dataset.open = open ? "false" : "true";
          paintTip();
        });
        block.append(text);
      }
      const links: HTMLElement[] = [];
      if (entry.source) {
        const source = entry.source;
        links.push(
          link(t("Source"), (from) =>
            dispatchTaskPaperPassage(from, row, source),
          ),
        );
      }
      if (entry.show) {
        const detail = entry.show;
        links.push(showLink((from) => showInAnswer(from, detail)));
      }
      if (links.length) {
        linked = true;
        const line = el(doc, "div", "llm-task-map-card-links");
        line.append(...links);
        block.append(line);
      }
      children.push(block);
    }
    if (!row.entry || state === "wait" || state === "now") {
      children.push(
        el(
          doc,
          "small",
          "llm-task-map-card-wait",
          state === "now" ? t("Being read now.") : t("Not read yet."),
        ),
      );
    } else if (!linked && row.itemId > 0) {
      // Nothing of it is quoted: the links open the paper and its mark.
      const line = el(doc, "div", "llm-task-map-card-links");
      line.append(
        link(t("Source"), (from) =>
          dispatchTaskPaperPassage(from, row, {
            rawSnippet: "",
            cleanedSnippet: "",
            label: "",
            granularity: "full",
          }),
        ),
      );
      if (state === "cited") {
        const runId = record?.questions.find(
          (question) => question.turn === turn,
        )?.runId;
        line.append(
          showLink((from) =>
            showInAnswer(from, {
              ...(runId ? { runId } : {}),
              key: row.key,
              itemId: row.itemId,
            }),
          ),
        );
      }
      children.push(line);
    }
    return children;
  };

  /** Taken out by the user; the listing may still name the held one. */
  const isOut = (row: TaskProgressPaperRow) =>
    removed.has(row.itemId) && (!row.inScope || held?.row.key === row.key);
  /** The card's last line, for a paper that can leave the scope or return. */
  const paintCardEnd = (row: TaskProgressPaperRow) => {
    const out = isOut(row);
    const can =
      row.itemId > 0 &&
      row.itemId !== basePaper &&
      (out || row.inScope || held?.row.key === row.key);
    setHidden(cardEnd, !can);
    setHidden(cardEndText, !out);
    setText(cardEndButton, out ? t("Undo") : t("Remove from scope"));
    cardEndButton.dataset.action = out ? "undo" : "remove";
  };
  /** More of the card's contents below: they fade out above its last line. */
  const markMore = () => {
    const more =
      !cardEnd.hidden &&
      cardBody.scrollTop + cardBody.clientHeight < cardBody.scrollHeight - 1;
    cardBody.toggleAttribute("data-more", more);
  };
  const onCardEndClick = (event: Event) => {
    event.preventDefault?.();
    event.stopPropagation?.();
    const paperKey = hovered || pinned;
    const index = rows.findIndex((entry) => entry.key === paperKey);
    const row = rows[index];
    const View = (doc.defaultView as any)?.CustomEvent;
    if (!row || typeof View !== "function") return;
    // The card stays open, so "Undo" is right there.
    if (held?.row.key !== row.key) held = { row, index };
    pinned = picked = row.key;
    cardEndButton.dispatchEvent(
      new View(
        cardEndButton.dataset.action === "undo"
          ? TASK_PROGRESS_RESTORE_PAPER_EVENT
          : TASK_PROGRESS_REMOVE_PAPER_EVENT,
        { bubbles: true, detail: { itemId: row.itemId } },
      ),
    );
    params.onChange();
  };

  /**
   * The card of the hovered square. As a short label it sits above the whole
   * map, never on a square; below the map where the owner's scroll area has
   * no room above. As the paper's pop-up card (`params.card`) it sits right
   * above its own square, its tail pointing at it; it may cover what is
   * above the squares, and scrolls inside where the pane is short.
   */
  const paintTip = () => {
    const shownKey = hovered || pinned;
    const square = shownKey ? squares.get(shownKey) : null;
    const row = shownKey ? rows.find((entry) => entry.key === shownKey) : null;
    if (!square || !row || !square.button.isConnected || grid.hidden) {
      setHidden(tip, true);
      setHidden(tail, true);
      mark(null);
      return;
    }
    const state = states.get(row.key) || "wait";
    const facts = taskPaperTurnFacts(row, turn);
    const who = [row.creator, row.year].filter(Boolean).join(", ");
    const summary = state === "fail" || state === "wait" ? "" : facts.summary;
    const kept = pinned === row.key;
    if (params.card) {
      const entries =
        state === "wait" || state === "now"
          ? []
          : buildTaskPaperCardEntries(record, row, turn);
      const signature = JSON.stringify([
        row.key,
        who,
        row.title,
        state,
        kept,
        live,
        entries,
      ]);
      if (signature !== tipSignature) {
        tipSignature = signature;
        cardBody.replaceChildren(
          ...cardChildren(row, state, who, kept, entries),
        );
        cardBody.scrollTop = 0;
      }
      paintCardEnd(row);
    } else {
      const signature = JSON.stringify([
        row.key,
        who,
        row.title,
        state,
        summary,
      ]);
      if (signature !== tipSignature) {
        tipSignature = signature;
        const stateLine = el(doc, "small", "llm-task-map-tip-state");
        const swatch = el(doc, "i", "llm-task-map-swatch");
        swatch.dataset.state = state;
        stateLine.append(swatch, taskPaperSquareName(state, live));
        tip.replaceChildren(
          ...(who ? [el(doc, "b", "", who)] : []),
          el(doc, who ? "span" : "b", "llm-task-map-tip-title", row.title),
          stateLine,
          ...(summary
            ? [el(doc, "em", "llm-task-map-tip-summary", summary)]
            : []),
        );
      }
    }
    setHidden(tip, false);
    const box = root.getBoundingClientRect();
    const gridBox = grid.getBoundingClientRect();
    const at = square.button.getBoundingClientRect();
    // The pop-up card is wider in a wider pane, so its passages take fewer
    // lines there; the short label keeps one width.
    const span = (root.parentElement || root).getBoundingClientRect().width;
    const width = params.card
      ? Math.min(
          span,
          Math.max(
            CARD_MIN_WIDTH_PX,
            rememberedCardWidth ??
              Math.min(CARD_MAX_WIDTH_PX, span * CARD_WIDTH_SHARE),
          ),
        )
      : Math.min(250, Math.max(120, box.width));
    tip.style.width = `${width}px`;
    if (params.card) {
      // A passage longer than its few lines says it can be opened.
      for (const text of Array.from(
        cardBody.querySelectorAll(".llm-task-map-card-text"),
      ) as HTMLElement[]) {
        if (text.dataset.open === "true") continue;
        text.dataset.long =
          text.scrollHeight > text.clientHeight + 1 ? "true" : "false";
      }
    }
    const centre = at.left + at.width / 2 - box.left;
    let left = Math.max(0, Math.min(box.width - width, centre - width / 2));
    if (params.card) {
      // The pop-up card may use its owner's side padding, so its tail sits
      // on its straight lower edge, clear of its round corners, at the first
      // and the last square too.
      const outer = (root.parentElement || root).getBoundingClientRect();
      const placed = cardPlace?.key === shownKey ? cardPlace.left : null;
      const min = outer.left - box.left;
      const max = outer.right - box.left - width;
      const within = Math.max(
        min,
        Math.min(max, placed === null ? centre - width / 2 : min + placed),
      );
      left = Math.max(
        centre + CARD_TAIL_ROOM_PX - width,
        Math.min(within, centre - CARD_TAIL_ROOM_PX),
      );
    }
    tip.style.left = `${left}px`;
    if (params.card) {
      mark(square.button);
      // The summaries carry the square's own colour.
      const look = doc.defaultView?.getComputedStyle(square.button);
      const tint =
        state === "wait" || state === "now" || state === "out"
          ? look?.borderTopColor
          : look?.backgroundColor;
      if (tint) tip.style.setProperty("--llm-task-card-tint", tint);
      // As tall as the pane has room for above the square; the rest scrolls.
      const pane = (
        root.closest(".llm-panel") || doc.documentElement
      )?.getBoundingClientRect();
      const paneTop = pane?.top ?? 0;
      const room = Math.max(CARD_MIN_PX, at.top - CARD_GAP_PX - paneTop - 8);
      cardRoom = room;
      const wanted =
        rememberedCardHeight ??
        Math.max(CARD_MIN_PX, (pane?.height ?? room) * CARD_HEIGHT_SHARE);
      tip.style.maxHeight = `${Math.floor(Math.min(room, wanted))}px`;
      markMore();
      const top = at.top - CARD_GAP_PX - tip.offsetHeight;
      tip.style.top = `${top - box.top}px`;
      setHidden(tail, false);
      tail.style.left = `${centre - 6}px`;
      tail.style.top = `${at.top - CARD_GAP_PX - 7 - box.top}px`;
      return;
    }
    const height = tip.offsetHeight;
    const clipTop = params.clip?.()?.getBoundingClientRect().top;
    const above = gridBox.top - 6 - height;
    const top =
      clipTop !== undefined && above < clipTop + 4 ? gridBox.bottom + 6 : above;
    tip.style.top = `${top - box.top}px`;
  };

  const say = (text: string) => {
    setText(note, text);
    setHidden(note, false);
    if (noteTimer !== null) deps.clearTimeout(noteTimer);
    noteTimer = deps.setTimeout(() => {
      noteTimer = null;
      setHidden(note, true);
    }, NOTE_MS);
  };

  const pick = (paperKey: string) => {
    if (params.card) {
      // A click keeps the square's card open; a second click lets it go.
      pinned = pinned === paperKey ? null : paperKey;
      picked = pinned;
      hovered = paperKey;
      tipSignature = "";
      params.onChange();
      return;
    }
    picked = paperKey;
    // The card steps aside, so it never covers the row that opens.
    hideTip();
    const row = rows.find((entry) => entry.key === paperKey);
    if (!row?.entry) {
      say(t("Not read yet. Its details appear once the paper is read."));
    } else {
      setHidden(note, true);
      params.onPick?.(paperKey);
    }
    params.onChange();
  };

  const closeFind = () => {
    finding = false;
    query = "";
    findInput.value = "";
    params.onChange();
    findButton.focus();
  };

  const paint: TaskPaperMapHandle["paint"] = (current, options) => {
    if (disposed) return null;
    record = current;
    rows = current ? buildTaskProgressPaperRows(current) : [];
    basePaper = options.basePaperItemId || 0;
    removed = new Set(options.removedPaperItemIds || []);
    if (held && held.row.key !== pinned) held = null;
    // A removed paper the record no longer lists: shown, but not counted.
    let gone: string | null = null;
    if (held) {
      const { row, index } = held;
      const at = rows.findIndex((entry) => entry.key === row.key);
      const [now] = at < 0 ? [row] : rows.splice(at, 1);
      rows.splice(Math.min(index, rows.length), 0, now);
      if (at < 0) gone = row.key;
    }
    const counted = gone ? rows.filter((row) => row.key !== gone) : rows;
    if (!rows.length) {
      shown = false;
      setHidden(root, true);
      setHidden(findButton, true);
      setHidden(tip, true);
      setHidden(tail, true);
      return null;
    }
    turn = current?.turnIndex || 0;
    live = isTaskRunLive(current);
    const reading = taskPapersBeingRead(current);
    const counts: Record<TaskPaperSquareState, number> = {
      wait: 0,
      now: 0,
      read: 0,
      close: 0,
      cited: 0,
      out: 0,
      fail: 0,
    };
    states = new Map();
    for (const row of rows) {
      const state = taskPaperSquareState(row, turn, reading);
      states.set(row.key, state);
      if (row.key !== gone) counts[state] += 1;
    }
    if (filter && !counts[filter]) filter = null;
    if (picked && !states.has(picked)) picked = null;
    if (pinned && !states.has(pinned)) pinned = null;
    const needle = finding ? query.trim().toLowerCase() : "";
    hits = needle
      ? new Set(rows.filter((row) => matches(row, needle)).map((r) => r.key))
      : null;
    const tally = countTaskProgress(current, counted);
    const facts = {
      read: tally.read,
      total: Math.max(tally.total, counted.length),
      now: counts.now,
      live,
    };

    shown = finding || options.open;
    setHidden(root, !shown);
    setHidden(findButton, finding);
    setHidden(findLine, !finding);
    setText(
      findCount,
      hits
        ? hits.size
          ? format("{count} found", { count: hits.size })
          : t("None found")
        : "",
    );
    if (!shown) {
      setHidden(tip, true);
      setHidden(tail, true);
      return facts;
    }

    // One square per paper, in scope order; only what changed is touched.
    const nextOrder = rows.map((row) => row.key).join("\u0000");
    if (nextOrder !== order) {
      order = nextOrder;
      const keep = new Set(rows.map((row) => row.key));
      for (const [paperKey, square] of squares) {
        if (keep.has(paperKey)) continue;
        square.button.remove();
        squares.delete(paperKey);
      }
      let cursor = grid.firstChild;
      for (const row of rows) {
        let square = squares.get(row.key);
        if (!square) {
          const button = el(doc, "button", "llm-task-map-square");
          button.type = "button";
          button.dataset.key = row.key;
          square = {
            button,
            state: "",
            label: "",
            dim: false,
            picked: false,
            removed: false,
          };
          squares.set(row.key, square);
        }
        if (square.button !== cursor) grid.insertBefore(square.button, cursor);
        else cursor = cursor.nextSibling;
      }
      grid.classList.toggle(
        "llm-task-map-grid-many",
        rows.length > MANY_PAPERS,
      );
    }
    for (const row of rows) {
      const square = squares.get(row.key)!;
      const state = states.get(row.key)!;
      if (square.state !== state) {
        square.state = state;
        square.button.dataset.state = state;
      }
      const isRemoved = isOut(row);
      const label = [
        `${row.title}: ${taskPaperSquareName(state, live)}`,
        ...(isRemoved ? [t("Removed from scope")] : []),
      ].join(". ");
      if (square.removed !== isRemoved) {
        square.removed = isRemoved;
        square.button.toggleAttribute("data-removed", isRemoved);
      }
      if (square.label !== label) {
        square.label = label;
        square.button.setAttribute("aria-label", label);
      }
      const dim = Boolean(
        (filter && state !== filter) || (hits && !hits.has(row.key)),
      );
      if (square.dim !== dim) {
        square.dim = dim;
        if (dim) square.button.dataset.dim = "true";
        else delete square.button.dataset.dim;
      }
      const isPicked = picked === row.key;
      if (square.picked !== isPicked) {
        square.picked = isPicked;
        if (isPicked) square.button.dataset.picked = "true";
        else delete square.button.dataset.picked;
      }
    }

    const nextKey = JSON.stringify([counts, filter, live]);
    if (nextKey !== keySignature) {
      keySignature = nextKey;
      key.replaceChildren(
        ...SQUARE_STATES.filter((state) => counts[state]).map((state) => {
          const button = el(doc, "button", "llm-task-map-key-item");
          button.type = "button";
          button.dataset.state = state;
          button.setAttribute("aria-pressed", String(filter === state));
          const swatch = el(doc, "i", "llm-task-map-swatch");
          swatch.dataset.state = state;
          swatch.setAttribute("aria-hidden", "true");
          button.append(
            swatch,
            `${taskPaperSquareName(state, live)} ${counts[state]}`,
          );
          return button;
        }),
      );
    }
    paintTip();
    return facts;
  };

  // -- Events ----------------------------------------------------------------

  const squareOf = (target: EventTarget | null): string | null => {
    const button = (target as Element | null)?.closest?.(
      ".llm-task-map-square",
    ) as HTMLElement | null;
    return button && grid.contains(button) ? button.dataset.key || null : null;
  };

  const onFindClick = (event: Event) => {
    event.preventDefault?.();
    event.stopPropagation();
    finding = true;
    query = "";
    findInput.value = "";
    params.onChange();
    findInput.focus();
  };

  const onClick = (event: Event) => {
    const target = event.target as Element | null;
    if (!target) return;
    if (findClose.contains(target)) {
      closeFind();
      return;
    }
    const keyItem = target.closest(
      ".llm-task-map-key-item",
    ) as HTMLElement | null;
    if (keyItem && key.contains(keyItem)) {
      const state = keyItem.dataset.state as TaskPaperSquareState;
      filter = filter === state ? null : state;
      params.onChange();
      return;
    }
    const paperKey = squareOf(target);
    if (paperKey) pick(paperKey);
  };

  const onInput = () => {
    query = findInput.value;
    params.onChange();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== findInput) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const first = hits ? rows.find((row) => hits!.has(row.key)) : null;
      if (first) pick(first.key);
    }
  };

  const onOver = (event: Event) => {
    const paperKey = squareOf(event.target);
    if (params.card) {
      if (!paperKey) return leaveSoon();
      stopLeaving();
    }
    if (paperKey === hovered) return;
    hovered = paperKey;
    paintTip();
  };
  const onLeave = () => leaveSoon();
  // The pointer on the pop-up card keeps it, so its links can be pressed.
  const onCardEnter = () => stopLeaving();
  const onCardLeave = () => leaveSoon();
  // Escape closes the card through the panel's menus (`menuRegistry.ts`), so
  // it works wherever the keyboard is. Focus inside the card goes back to its
  // square; anywhere else it stays.
  const closeCard = () => {
    if (!pinned) return;
    const button = squares.get(pinned)?.button;
    const inside = root.contains(doc.activeElement);
    unpin();
    params.onChange();
    if (inside) focusQuietly(button);
  };
  // The handle on the card's top edge: a drag up shows more of a long card,
  // a drag down less; a double-click goes back to the usual height.
  const onGripMove = (event: MouseEvent) => {
    if (!cardDrag) return;
    event.preventDefault();
    if (cardDrag.edge !== "top") {
      // The dragged edge follows the pointer and the other edge stays. The
      // card keeps its tail, so neither edge passes its square.
      const button = squares.get(cardDrag.key)?.button;
      if (!button) return;
      const outer = (root.parentElement || root).getBoundingClientRect();
      const at = button.getBoundingClientRect();
      const centre = at.left + at.width / 2;
      const { left, right } = cardDrag;
      const leftEdge =
        cardDrag.edge === "left"
          ? Math.max(
              outer.left,
              Math.min(
                event.clientX - cardDrag.grab,
                centre - CARD_TAIL_ROOM_PX,
                right - CARD_MIN_WIDTH_PX,
              ),
            )
          : left;
      const rightEdge =
        cardDrag.edge === "right"
          ? Math.min(
              outer.right,
              Math.max(
                event.clientX - cardDrag.grab,
                centre + CARD_TAIL_ROOM_PX,
                left + CARD_MIN_WIDTH_PX,
              ),
            )
          : right;
      cardPlace = { key: cardDrag.key, left: leftEdge - outer.left };
      const wide = rightEdge - leftEdge;
      rememberedCardWidth = Math.round(wide);
      paintTip();
      return;
    }
    // No taller than the room above its square. A card with less to say
    // than that stays as tall as its contents.
    const height = Math.max(
      CARD_MIN_PX,
      Math.min(cardRoom, cardDrag.height + (cardDrag.y - event.clientY)),
    );
    rememberedCardHeight = Math.round(height);
    paintTip();
  };
  const onGripUp = () => {
    if (!cardDrag) return;
    cardDrag = null;
    root.classList.remove("llm-task-map-card-resizing");
    doc.removeEventListener("mousemove", onGripMove, true);
    doc.removeEventListener("mouseup", onGripUp, true);
  };
  const onGripDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    stopLeaving();
    const key = hovered || pinned;
    if (!key) return;
    const side = (event.currentTarget as HTMLElement | null)?.dataset?.side;
    const card = tip.getBoundingClientRect();
    cardDrag = {
      key,
      edge: side === "left" || side === "right" ? side : "top",
      y: event.clientY,
      height: tip.offsetHeight,
      left: card.left,
      right: card.right,
      grab: event.clientX - (side === "right" ? card.right : card.left),
    };
    root.classList.add("llm-task-map-card-resizing");
    doc.addEventListener("mousemove", onGripMove, true);
    doc.addEventListener("mouseup", onGripUp, true);
  };
  const onGripReset = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if ((event.currentTarget as HTMLElement | null)?.dataset?.side) {
      rememberedCardWidth = null;
      cardPlace = null;
    } else rememberedCardHeight = null;
    paintTip();
  };

  const onFocusIn = (event: Event) => {
    const paperKey = squareOf(event.target);
    const button = paperKey ? squares.get(paperKey)?.button : null;
    if (returning) return;
    if (!button?.matches?.(":focus-visible")) return;
    hovered = paperKey;
    paintTip();
  };
  const onFocusOut = () => leaveSoon();

  findButton.addEventListener("click", onFindClick);
  root.addEventListener("click", onClick);
  findInput.addEventListener("input", onInput);
  root.addEventListener("keydown", onKeyDown);
  grid.addEventListener("mouseover", onOver);
  grid.addEventListener("mouseleave", onLeave);
  grid.addEventListener("focusin", onFocusIn);
  grid.addEventListener("focusout", onFocusOut);
  if (params.card) {
    tip.addEventListener("mouseenter", onCardEnter);
    tip.addEventListener("mouseleave", onCardLeave);
    tip.addEventListener("focusin", onCardEnter);
    cardBody.addEventListener("scroll", markMore);
    cardEndButton.addEventListener("click", onCardEndClick);
    for (const grip of [cardGrip, ...sideGrips]) {
      grip.addEventListener("mousedown", onGripDown);
      grip.addEventListener("dblclick", onGripReset);
    }
  }
  // An open card is fitted to its pane again when the pane's width changes.
  const Observer = params.card
    ? (
        doc.defaultView as unknown as {
          ResizeObserver?: typeof ResizeObserver;
        } | null
      )?.ResizeObserver
    : undefined;
  const cardResize = Observer
    ? new Observer(() => {
        if (!tip.hidden) paintTip();
      })
    : null;
  cardResize?.observe(root);

  return {
    root,
    findButton,
    paint,
    isFinding: () => finding,
    isCardOpen: () => Boolean(pinned) && isOnScreen(tip),
    closeCard,
    isHoldingRemoved: () => held !== null && held.row.key === pinned,
    reset: () => {
      finding = false;
      query = "";
      findInput.value = "";
      filter = null;
      picked = null;
      pinned = null;
      held = null;
      hideTip();
      setHidden(note, true);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (noteTimer !== null) {
        try {
          deps.clearTimeout(noteTimer);
        } catch {
          // The window is gone, and its timers with it.
        }
      }
      findButton.removeEventListener("click", onFindClick);
      root.removeEventListener("click", onClick);
      findInput.removeEventListener("input", onInput);
      root.removeEventListener("keydown", onKeyDown);
      grid.removeEventListener("mouseover", onOver);
      grid.removeEventListener("mouseleave", onLeave);
      grid.removeEventListener("focusin", onFocusIn);
      grid.removeEventListener("focusout", onFocusOut);
      tip.removeEventListener("mouseenter", onCardEnter);
      tip.removeEventListener("mouseleave", onCardLeave);
      tip.removeEventListener("focusin", onCardEnter);
      cardBody.removeEventListener("scroll", markMore);
      cardEndButton.removeEventListener("click", onCardEndClick);
      for (const grip of [cardGrip, ...sideGrips]) {
        grip.removeEventListener("mousedown", onGripDown);
        grip.removeEventListener("dblclick", onGripReset);
      }
      onGripUp();
      cardResize?.disconnect();
      stopLeaving();
      root.remove();
      findButton.remove();
    },
  };
}
