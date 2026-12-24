import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { pressRealEscape } from "./helpers/realKeys";

/**
 * Every menu, pop-up and hover card of the chat must stay inside the window
 * and inside the pane it belongs to, and nothing in it may be cut off.
 *
 * The audit opens each one the way a person does (a click, a right click,
 * typing, selecting answer text) in three places: the Zotero item pane
 * sidebar at its narrowest, the chat window at its usual size and the chat
 * window at its narrowest; and at two chat text sizes, 100% and the default
 * 130%. For every layer that opens it checks that:
 *
 * - the layer lies inside the window and, in the sidebar, inside the pane
 *   (not over the pane's icon strip or past its left edge);
 * - nothing covers or clips it: a hit test at its corners and centre lands
 *   on the layer itself;
 * - none of its content sticks out of it, except content its own scroll
 *   area scrolls to, and an outline it draws around itself (which still
 *   counts toward the window and pane edges);
 * - a real Escape press closes it (a menu over another first), even while
 *   the keyboard is in none of the window's controls, as after a click on a
 *   blank part of the menu.
 *
 * Every problem in one place is collected and reported together, so one
 * run shows the whole picture. A menu whose button a narrow layout folds
 * away is passed over there; any other menu that cannot be opened fails, so
 * the audit's coverage cannot quietly shrink. In Settings it opens every
 * button marked as opening a menu, on every tab, so new ones are covered
 * without being listed here.
 */

declare const Zotero: any;

type Rect = { left: number; top: number; right: number; bottom: number };

type Place = {
  name: string;
  doc: Document;
  win: Window;
  /** The chat's root element (`#llm-main`, or the chat window's root). */
  root: HTMLElement;
  /**
   * The pane the chat lives in, when it is not the whole window: its menus
   * must stay inside it too.
   */
  pane?: () => Rect;
  /** Brings the chat back into view before each menu opens. */
  prepare?: () => Promise<void>;
};

type Kind = "sidebar" | "window" | "settings";

type Scenario = {
  name: string;
  /** Places this menu exists in; the sidebar and chat window by default. */
  only?: Array<Kind>;
  /**
   * A narrow layout may fold this menu's button away. Any other menu whose
   * button is missing fails the audit, so coverage cannot quietly shrink.
   */
  foldable?: boolean;
  /**
   * Opens the menu. Returns why it could not when its button is missing,
   * or nothing once it is open.
   */
  open: (place: Place) => Promise<string | void>;
};

const TOLERANCE_PX = 1;
const PREFIX = "extensions.zotero.llmforzotero.";
const FONT_PREF = `${PREFIX}panelFontScale`;
const LAYOUT_PREF = `${PREFIX}sidebarLayout`;

const LAYER_SELECTOR = [
  "[id*='menu']",
  "[class*='menu']",
  "[class*='popup']",
  "[class*='popover']",
  "[class*='picker']",
  "[class*='overlay']",
  ".llm-hover-card",
  "[role='menu']",
  "[role='dialog']",
  "[role='tooltip']",
  "[role='listbox']",
].join(",");

const LONG_ANSWER = [
  "Fisher information gives a lower bound on mutual information, and the " +
    "derivation walks through the Cramér–Rao bound, the Gaussian channel " +
    "approximation and the efficient-coding limit in enough detail that " +
    "this paragraph wraps over several lines in a narrow pane.",
  "",
  "- the estimator view",
  "- the channel view",
  "",
  "A closing sentence that ends right at the edge of the answer column.",
].join("\n");

function round(rect: DOMRect | Rect): Rect {
  return {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
  };
}

function fmt(rect: Rect): string {
  return `[${rect.left},${rect.top} → ${rect.right},${rect.bottom}]`;
}

function all(root: ParentNode, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll(selector)) as HTMLElement[];
}

function describe_(el: Element): string {
  const id = el.id ? `#${el.id}` : "";
  const cls =
    typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
      : "";
  return `${el.localName}${id}${cls}`;
}

/** Laid out with a size, whether drawn or not. */
function isLaidOut(el: Element | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  const style = el.ownerDocument.defaultView!.getComputedStyle(el);
  if (!style || style.display === "none" || (el as HTMLElement).hidden)
    return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/** Laid out and drawn: what a person can see. */
function isShown(el: Element | null | undefined): el is HTMLElement {
  if (!isLaidOut(el)) return false;
  const style = el.ownerDocument.defaultView!.getComputedStyle(el)!;
  return style.visibility === "visible" && style.opacity !== "0";
}

/**
 * A control a person can reach: shown, or resting invisible until the
 * pointer is over its shown row (like ⋯ beside Send or a group's Sort).
 */
function isReachable(el: Element | null | undefined): el is HTMLElement {
  if (!isLaidOut(el)) return false;
  const win = el.ownerDocument.defaultView!;
  const rect = el.getBoundingClientRect();
  if (rect.right <= 0 || rect.left >= win.innerWidth) return false;
  if (rect.bottom <= 0 || rect.top >= win.innerHeight) return false;
  return isShown(el) || isShown((el as HTMLElement).parentElement);
}

/** The outermost shown floating layers under `root`'s document. */
function openLayers(doc: Document): HTMLElement[] {
  const win = doc.defaultView!;
  const found: HTMLElement[] = [];
  for (const el of all(doc, LAYER_SELECTOR)) {
    const name = `${el.id} ${typeof el.className === "string" ? el.className : ""}`;
    if (!/llm|llmforzotero/.test(name)) continue;
    const position = win.getComputedStyle(el)?.position;
    if (position !== "fixed" && position !== "absolute") continue;
    if (!isShown(el)) continue;
    // Only the outermost: a layer inside another is checked as its content.
    if (found.some((outer) => outer.contains(el))) continue;
    for (let i = found.length - 1; i >= 0; i--) {
      if (el.contains(found[i])) found.splice(i, 1);
    }
    found.push(el);
  }
  return found;
}

/** Waits until `el`'s box stops moving (open animations). */
async function settle(el: HTMLElement): Promise<void> {
  let last = "";
  for (let i = 0; i < 20; i++) {
    const now = JSON.stringify(round(el.getBoundingClientRect()));
    if (now === last) return;
    last = now;
    await Zotero.Promise.delay(40);
  }
}

function scrollsY(win: Window, el: Element): boolean {
  const y = win.getComputedStyle(el)?.overflowY;
  return y === "auto" || y === "scroll";
}

function scrollsX(win: Window, el: Element): boolean {
  const x = win.getComputedStyle(el)?.overflowX;
  return x === "auto" || x === "scroll";
}

/** Every way `layer` breaks the rules in `place`, as readable lines. */
function checkLayer(place: Place, layer: HTMLElement): string[] {
  const { win, doc } = place;
  const problems: string[] = [];
  const rect = round(layer.getBoundingClientRect());
  const name = describe_(layer);
  // A drawn outline the layer paints around itself (an aria-hidden part,
  // like the model picker's frame around card and button) is part of
  // what the person sees: it must stay inside the window and pane too, but
  // it is not content that sticks out.
  const outlines = all(layer, ":scope > [aria-hidden='true']").filter(
    isLaidOut,
  );
  const extent = outlines.reduce<Rect>((box, svg) => {
    const r = round(svg.getBoundingClientRect());
    return {
      left: Math.min(box.left, r.left),
      top: Math.min(box.top, r.top),
      right: Math.max(box.right, r.right),
      bottom: Math.max(box.bottom, r.bottom),
    };
  }, rect);
  const viewport: Rect = {
    left: 0,
    top: 0,
    right: win.innerWidth,
    bottom: win.innerHeight,
  };
  const edge = (area: Rect, label: string) => {
    const over: string[] = [];
    if (extent.left < area.left - TOLERANCE_PX)
      over.push(`${area.left - extent.left}px past the left edge`);
    if (extent.right > area.right + TOLERANCE_PX)
      over.push(`${extent.right - area.right}px past the right edge`);
    if (extent.top < area.top - TOLERANCE_PX)
      over.push(`${area.top - extent.top}px past the top edge`);
    if (extent.bottom > area.bottom + TOLERANCE_PX)
      over.push(`${extent.bottom - area.bottom}px past the bottom edge`);
    if (over.length)
      problems.push(
        `${name} ${fmt(extent)} goes ${over.join(", ")} of the ${label} ${fmt(area)}`,
      );
  };
  edge(viewport, "window");
  if (place.pane) edge(round(place.pane()), "pane");

  // Hit test: what a click at the layer's corners and centre would reach.
  if (win.getComputedStyle(layer)?.pointerEvents !== "none") {
    // Rounded corners are not hit, so each corner point sits inside its
    // curve.
    const style = win.getComputedStyle(layer)!;
    const inset = (radius: string) =>
      3 + Math.ceil((parseFloat(radius) || 0) * 0.3);
    const tl = inset(style.borderTopLeftRadius);
    const tr = inset(style.borderTopRightRadius);
    const bl = inset(style.borderBottomLeftRadius);
    const br = inset(style.borderBottomRightRadius);
    const points: Array<[string, number, number]> = [
      ["top-left", rect.left + tl, rect.top + tl],
      ["top-right", rect.right - tr, rect.top + tr],
      ["bottom-left", rect.left + bl, rect.bottom - bl],
      ["bottom-right", rect.right - br, rect.bottom - br],
      ["centre", (rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2],
    ];
    for (const [label, x, y] of points) {
      // A point outside the window is already reported as past its edge.
      if (x < 0 || y < 0 || x > win.innerWidth || y > win.innerHeight) continue;
      const hit = doc.elementFromPoint(x, y);
      if (hit && (hit === layer || layer.contains(hit))) continue;
      problems.push(
        `${name}: its ${label === "centre" ? "centre" : `${label} corner`} is covered or clipped by ${hit ? describe_(hit) : "nothing (not drawn)"}`,
      );
    }
  }

  // Content: nothing may stick out of the layer, except what one of its
  // own scroll areas scrolls to.
  const cut: string[] = [];
  const cutPieces: Element[] = [];
  for (const child of all(layer, "*")) {
    if (!isShown(child)) continue;
    if (outlines.some((svg) => svg === child || svg.contains(child))) continue;
    // Only the outermost piece that sticks out; its children follow it.
    if (cutPieces.some((piece) => piece.contains(child))) continue;
    const box = round(child.getBoundingClientRect());
    let scrollX = false;
    let scrollY = false;
    for (
      let node: Element | null = child.parentElement;
      node && node !== layer.parentElement;
      node = node.parentElement
    ) {
      if (scrollsX(win, node)) scrollX = true;
      if (scrollsY(win, node)) scrollY = true;
      if (node === layer) break;
    }
    const out: string[] = [];
    if (!scrollX && box.left < rect.left - TOLERANCE_PX)
      out.push(`${rect.left - box.left}px left`);
    if (!scrollX && box.right > rect.right + TOLERANCE_PX)
      out.push(`${box.right - rect.right}px right`);
    if (!scrollY && box.top < rect.top - TOLERANCE_PX)
      out.push(`${rect.top - box.top}px above`);
    if (!scrollY && box.bottom > rect.bottom + TOLERANCE_PX)
      out.push(`${box.bottom - rect.bottom}px below`);
    if (!out.length) continue;
    cutPieces.push(child);
    cut.push(
      `${name}: ${describe_(child)} "${(child.textContent || "").trim().slice(0, 30)}" sticks out ${out.join(", ")}`,
    );
  }
  problems.push(...cut.slice(0, 4));
  if (cut.length > 4)
    problems.push(`${name}: ${cut.length - 4} more pieces stick out`);
  return problems;
}

/**
 * Closes whatever is open the way a person does: Escape, then a press on
 * the conversation, outside every menu, which also drops a text selection.
 */
async function closeAll(place: Place): Promise<void> {
  const { doc, win } = place;
  const target = (doc.activeElement || doc.documentElement) as Element;
  target.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await Zotero.Promise.delay(30);
  win.getSelection()?.removeAllRanges();
  if (openLayers(doc).length) {
    const outside = (q(place.root, "#llm-chat-box") ||
      doc.documentElement) as HTMLElement;
    const box = outside.getBoundingClientRect();
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      outside.dispatchEvent(
        new win.MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: box.left + 4,
          clientY: box.top + 4,
        }),
      );
    }
    await Zotero.Promise.delay(30);
  }
  // Some menus animate closed (the model picker shrinks back into its
  // button): give them up to a second to finish.
  for (let i = 0; i < 20 && openLayers(doc).length; i++)
    await Zotero.Promise.delay(50);
}

/** Presses Escape once per open layer; what stays open is a problem. */
async function checkEscape(
  place: Place,
  layers: HTMLElement[],
): Promise<string[]> {
  place.win.focus();
  (globalThis as any).Services.focus.clearFocus(place.win);
  let open = layers.filter(isShown);
  for (let press = 0; press < layers.length && open.length; press++) {
    const before = open.length;
    pressRealEscape();
    for (let i = 0; i < 20 && open.length === before; i++) {
      await Zotero.Promise.delay(40);
      open = layers.filter(isShown);
    }
  }
  if (place.win.closed) return ["Escape closed the whole window"];
  return open.map((layer) => `Escape does not close ${describe_(layer)}`);
}

async function waitFor<T>(
  read: () => T,
  label: string,
  ms = 5000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for ${label}`);
    await Zotero.Promise.delay(40);
  }
}

function q<T extends Element = HTMLElement>(
  root: ParentNode,
  selector: string,
): T | null {
  return root.querySelector<T>(selector);
}

function mouse(
  place: Place,
  el: Element,
  type: string,
  at: "centre" | "end" = "centre",
): void {
  const rect = el.getBoundingClientRect();
  const clientX = at === "end" ? rect.right - 4 : rect.left + rect.width / 2;
  const clientY = at === "end" ? rect.bottom - 4 : rect.top + rect.height / 2;
  el.dispatchEvent(
    new place.win.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: type === "contextmenu" ? 2 : 0,
      clientX,
      clientY,
    }),
  );
}

/** Clicks a shown button, or says why the place has none. */
function clickShown(
  place: Place,
  selector: string,
  label: string,
): string | void {
  const el = q(place.root, selector);
  if (!isReachable(el)) return `${label} is not shown`;
  (el as HTMLElement).click();
}

/** Types into the composer the way a keystroke does. */
function typeInComposer(place: Place, text: string): string | void {
  const input = q<HTMLTextAreaElement>(place.root, "#llm-input");
  if (!isReachable(input)) return "the composer is not shown";
  input!.focus();
  input!.value = text;
  input!.setSelectionRange(text.length, text.length);
  input!.dispatchEvent(
    new place.win.InputEvent("input", {
      bubbles: true,
      data: text.slice(-1),
      inputType: "insertText",
    }),
  );
  input!.dispatchEvent(
    new place.win.KeyboardEvent("keyup", {
      key: text.slice(-1),
      bubbles: true,
    }),
  );
}

function clearComposer(place: Place): void {
  const input = q<HTMLTextAreaElement>(place.root, "#llm-input");
  if (!input) return;
  input.value = "";
  input.dispatchEvent(new place.win.Event("input", { bubbles: true }));
}

/** Selects the end of the last answer's first paragraph and lets go. */
function selectAnswerEnd(place: Place): string | void {
  const view = q(place.root, "#llm-chat-box")?.getBoundingClientRect();
  const answers = all(place.root, ".llm-bubble.assistant p").filter((p) => {
    if (!isReachable(p) || !view) return false;
    const box = p.getBoundingClientRect();
    return box.top >= view.top && box.bottom <= view.bottom;
  });
  // The answer's last paragraph in view, which ends at the column's edge.
  const paragraph = answers[answers.length - 1];
  if (!paragraph) return "no answer text is shown";
  const walker = place.doc.createTreeWalker(paragraph, 4 /* SHOW_TEXT */);
  let last: Text | null = null;
  while (walker.nextNode()) last = walker.currentNode as Text;
  if (!last || !last.data.trim()) return "the answer has no text";
  const range = place.doc.createRange();
  range.setStart(last, Math.max(0, last.data.length - 24));
  range.setEnd(last, last.data.length);
  const selection = place.win.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const end = range.getBoundingClientRect();
  last.parentElement!.dispatchEvent(
    new place.win.MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: end.right,
      clientY: end.bottom,
    }),
  );
}

const SCENARIOS: Scenario[] = [
  // ── Composer ──────────────────────────────────────────────────────────
  {
    name: "Model menu",
    open: async (place) => clickShown(place, "#llm-model-toggle", "Model"),
  },
  {
    name: "Model menu › Subagent page",
    open: async (place) => {
      const skipped = clickShown(place, "#llm-model-toggle", "Model");
      if (skipped) return skipped;
      const row = await waitFor(
        () => q(place.root, '[data-model-menu-subagent="open"]'),
        "the Subagent row",
      ).catch(() => null);
      if (!row) return "the model menu has no Subagent row";
      row.click();
      await waitFor(
        () => q(place.root, '[data-model-menu-back="subagent"]'),
        "the subagent page",
      );
    },
  },
  {
    name: "Runtime menu",
    open: async (place) =>
      clickShown(place, "#llm-runtime-mode-toggle", "The runtime switch"),
  },
  {
    name: "Slash menu (+ button)",
    open: async (place) =>
      clickShown(place, "#llm-upload-file", "The + button"),
  },
  {
    name: "Slash menu (typed /)",
    open: async (place) => typeInComposer(place, "/"),
  },
  {
    name: "Paper picker (typed @)",
    open: async (place) => typeInComposer(place, "@"),
  },
  {
    name: "⋯ display menu (text size)",
    foldable: true,
    open: async (place) =>
      clickShown(place, "#llm-text-size", "The ⋯ button beside Send"),
  },
  {
    name: "Permission menu",
    open: async (place) =>
      clickShown(place, "#llm-permission-toggle", "The permission switch"),
  },
  {
    name: "Paper chip source menu",
    open: async (place) =>
      clickShown(place, ".llm-paper-context-chip", "The paper chip"),
  },
  {
    name: "Shortcut button right-click menu",
    open: async (place) => {
      const chips = all(place.root, "#llm-shortcuts .llm-shortcut-btn").filter(
        isReachable,
      );
      const chip = chips[chips.length - 1];
      if (!chip) return "no shortcut button is shown";
      mouse(place, chip, "contextmenu", "end");
    },
  },
  // ── Sidebar header ────────────────────────────────────────────────────
  {
    name: "History menu",
    only: ["sidebar"],
    open: async (place) =>
      clickShown(place, "#llm-history-toggle", "The history button"),
  },
  {
    name: "History row right-click menu",
    only: ["sidebar"],
    open: async (place) => {
      const skipped = clickShown(
        place,
        "#llm-history-toggle",
        "The history button",
      );
      if (skipped) return skipped;
      const rows = await waitFor(() => {
        const found = all(
          place.root,
          "#llm-history-menu [data-conversation-key]",
        ).filter(isReachable);
        return found.length ? found : null;
      }, "history rows").catch(() => null);
      if (!rows) return "the history menu has no rows";
      mouse(place, rows[0], "contextmenu", "end");
    },
  },
  {
    name: "History row computer hover card",
    only: ["sidebar"],
    open: async (place) => {
      const skipped = clickShown(
        place,
        "#llm-history-toggle",
        "The history button",
      );
      if (skipped) return skipped;
      const row = await waitFor(
        () =>
          all(place.root, "#llm-history-menu [data-conversation-key]").find(
            isReachable,
          ),
        "a history row",
      ).catch(() => null);
      if (!row) return "the history menu has no rows";
      // The card names the computer a synced chat came from. The audit
      // gives the first row such an icon at its right end.
      const icon = place.doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span",
      ) as HTMLSpanElement;
      icon.className = "llm-history-origin";
      icon.tabIndex = 0;
      icon.textContent = "•";
      icon.dataset.originLead = "From";
      icon.dataset.computerName = "Lab MacBook Pro 16-inch";
      row.append(icon);
      icon.dispatchEvent(new place.win.FocusEvent("focus"));
      await Zotero.Promise.delay(50);
    },
  },
  {
    name: "Header ⋯ menu",
    foldable: true,
    only: ["sidebar"],
    open: async (place) =>
      clickShown(place, "#llm-header-more", "The header ⋯ button"),
  },
  {
    name: "Export menu",
    only: ["sidebar"],
    open: async (place) => {
      const button = q<HTMLButtonElement>(place.root, "#llm-export");
      if (!button) return "the panel has no Export button";
      if (button.disabled) return "Export is disabled";
      button.click();
    },
  },
  // ── Messages ──────────────────────────────────────────────────────────
  {
    name: "Answer right-click menu",
    open: async (place) => {
      const bubbles = all(place.root, ".llm-bubble.assistant").filter(
        isReachable,
      );
      const bubble = bubbles[bubbles.length - 1];
      if (!bubble) return "no answer is shown";
      mouse(place, bubble, "contextmenu", "end");
    },
  },
  {
    name: "Question right-click menu",
    open: async (place) => {
      const bubbles = all(place.root, ".llm-bubble.user").filter(isReachable);
      const bubble = bubbles[bubbles.length - 1];
      if (!bubble) return "no question is shown";
      mouse(place, bubble, "contextmenu", "end");
    },
  },
  {
    name: "Retry with another model menu",
    open: async (place) => {
      const button = all(place.root, ".llm-retry-latest").find(isReachable);
      if (!button) return "no Retry button is shown";
      (button as HTMLElement).click();
    },
  },
  {
    name: "Answer selection pop-up",
    open: async (place) => selectAnswerEnd(place),
  },
  // ── Chat window ───────────────────────────────────────────────────────
  {
    name: "Chat title menu",
    only: ["window"],
    open: async (place) =>
      clickShown(place, ".llm-standalone-title-trigger", "The chat title"),
  },
  {
    name: "Export pop-up",
    foldable: true,
    only: ["window"],
    open: async (place) =>
      clickShown(place, ".llm-standalone-icon-export", "The Export button"),
  },
  {
    name: "History search pop-up",
    foldable: true,
    only: ["window"],
    open: async (place) =>
      clickShown(
        place,
        '[data-sidebar-action="search-history"]',
        "Search history",
      ),
  },
  {
    name: "Skills pop-up",
    foldable: true,
    only: ["window"],
    open: async (place) =>
      clickShown(place, '[data-sidebar-action="skills"]', "Skills"),
  },
  {
    name: "History sort menu",
    foldable: true,
    only: ["window"],
    open: async (place) =>
      clickShown(place, ".llm-standalone-conv-group-sort", "The sort button"),
  },
  {
    name: "History row right-click menu (window)",
    foldable: true,
    only: ["window"],
    open: async (place) => {
      const row = all(place.root, ".llm-standalone-conv-item").find(
        isReachable,
      );
      if (!row) return "no history row is shown";
      mouse(place, row, "contextmenu", "end");
    },
  },
];

describe("workflow: every menu stays inside the window and pane", function () {
  this.timeout(240_000);
  let api: WorkflowTestApi;
  let mainWin: any;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let savedFontScale: unknown;
  let savedPaneWidth = "";
  let savedLayout: unknown;
  let savedMainSize: [number, number] | null = null;

  /**
   * Shows the item pane chat for the fixture paper in `layout`: "stacked"
   * (the default: the chat is one section under the item's others) or
   * "independent" (the chat fills the pane). Resolves once the whole chat
   * is in view in the pane.
   */
  async function openSidebarPanel(
    layout: "stacked" | "independent",
  ): Promise<HTMLElement> {
    Zotero.Prefs.set(LAYOUT_PREF, layout, true);
    mainWin.Zotero_Tabs?.select?.("zotero-pane");
    await mainWin.ZoteroPane.selectItem(fixture.parentItemId);
    const details = mainWin.document.getElementById("zotero-item-details");
    const section = await waitFor(
      () => details.querySelector(".llm-dedicated-chat-pane"),
      "the chat section",
      10_000,
    );
    // The pane's own icon for the chat: in the stacked layout it scrolls
    // the chat in; in the independent one it opens the chat, and a second
    // click would close it again.
    const chatOpen =
      mainWin.document.documentElement.getAttribute("data-llm-pane-view") ===
        "chat" && !details.sidenav._collapsed;
    if (layout === "stacked" || !chatOpen) {
      const button = all(details.sidenav, "[data-pane]").find(
        (node: any) => node.getAttribute("data-pane") === section.dataset.pane,
      ) as Element;
      button.dispatchEvent(
        new mainWin.MouseEvent("click", {
          bubbles: true,
          detail: 1,
          button: 0,
        }),
      );
    }
    const pane = mainWin.document.getElementById("zotero-item-pane");
    const inView = () => {
      const panel = section.querySelector("#llm-main") as HTMLElement | null;
      if (!panel?.dataset.handlersInitialized || details._disableScrollHandler)
        return null;
      const rect = panel.getBoundingClientRect();
      const area = pane.getBoundingClientRect();
      return rect.width > 0 &&
        rect.top >= area.top - 1 &&
        rect.bottom <= area.bottom + 1
        ? panel
        : null;
    };
    const shown = await waitFor(inView, "the chat in view", 3000).catch(
      () => null,
    );
    if (shown) return shown;
    // The stacked chat is taller than the space the icon scrolls to: bring
    // its composer, where most menus open, into view.
    (section.querySelector("#llm-main") as HTMLElement | null)?.scrollIntoView({
      block: "end",
    });
    return waitFor(inView, "the chat in view", 5000);
  }

  function sidebarPlace(panel: HTMLElement, name: string): Place {
    const doc = panel.ownerDocument;
    return {
      name,
      // The stacked pane scrolls; keep the whole chat in view, the way a
      // person reading it has it.
      prepare: async () => {
        const pane = doc
          .getElementById("zotero-item-pane")!
          .getBoundingClientRect();
        const rect = panel.getBoundingClientRect();
        if (rect.top < pane.top - 1 || rect.bottom > pane.bottom + 1)
          panel.scrollIntoView({ block: "end" });
        await settle(panel);
      },
      doc,
      win: doc.defaultView!,
      root: panel,
      // The item pane, up to its icon strip.
      pane: () => {
        const pane = doc.getElementById("zotero-item-pane")!;
        const area = pane.getBoundingClientRect();
        const details = doc.getElementById("zotero-item-details") as any;
        const strip = details?.sidenav as Element | undefined;
        const stripRect = strip?.getBoundingClientRect();
        const right =
          stripRect && stripRect.width > 0 && stripRect.left > area.left
            ? Math.min(area.right, stripRect.left)
            : area.right;
        return {
          left: area.left,
          top: area.top,
          right,
          bottom: area.bottom,
        };
      },
    };
  }

  function windowPlace(name: string): Place {
    const win = (Zotero as any).LLMForZotero?.data?.standaloneWindow as Window;
    assert.isOk(win && !win.closed, "the chat window is open");
    const doc = win.document;
    return {
      name,
      doc,
      win,
      root: doc.getElementById("llmforzotero-standalone-chat-root")!,
    };
  }

  /** Sets the chat text size through the ⋯ menu in the chat window. */
  async function setTextSize(percent: number): Promise<void> {
    const place = windowPlace("chat window");
    const more = await waitFor(() => {
      const el = q(place.root, "#llm-text-size");
      return isReachable(el) ? el : null;
    }, "the ⋯ button in the chat window");
    more.click();
    const menu = await waitFor(
      () => q(place.root, "#llm-text-size-menu"),
      "the text size menu",
    );
    const value = () =>
      menu.querySelector('[data-llm-composer-text-size-value="true"]')
        ?.textContent || "";
    const step = (name: string) =>
      (
        menu.querySelector(
          `[data-llm-composer-text-size-step="${name}"]`,
        ) as HTMLButtonElement
      ).click();
    for (let i = 0; i < 12 && value() !== `${percent}%`; i++) {
      const current = parseInt(value(), 10);
      step(current > percent ? "smaller" : "larger");
      await Zotero.Promise.delay(30);
    }
    assert.equal(value(), `${percent}%`, "the text size is set");
    await closeAll(place);
  }

  /** Runs every scenario in one place and returns its problems. */
  async function audit(
    place: Place,
    kind: Kind,
    scenarios: Scenario[] = SCENARIOS,
  ) {
    const problems: string[] = [];
    for (const scenario of scenarios) {
      if (!(scenario.only || ["sidebar", "window"]).includes(kind)) continue;
      await closeAll(place);
      await place.prepare?.();
      // Layers already open (one that would not close) are not this menu's.
      const atRest = new Set(openLayers(place.doc));
      let skipped: string | void;
      try {
        skipped = await scenario.open(place);
      } catch (error) {
        problems.push(`${scenario.name}: could not open (${error})`);
        continue;
      }
      if (skipped && !scenario.foldable) {
        problems.push(`${scenario.name}: could not be opened: ${skipped}`);
        continue;
      }
      // A button the narrow layout folds away: nothing to open here.
      if (skipped) continue;
      const layers = await waitFor(
        () => {
          const now = openLayers(place.doc).filter((l) => !atRest.has(l));
          return now.length ? now : null;
        },
        `${scenario.name} to open`,
        2000,
      ).catch(() => null);
      if (!layers) {
        problems.push(`${scenario.name}: nothing opened`);
        continue;
      }
      for (const layer of layers) await settle(layer);
      for (const layer of layers) {
        for (const line of checkLayer(place, layer))
          problems.push(`${scenario.name}: ${line}`);
      }
      for (const line of await checkEscape(place, layers))
        problems.push(`${scenario.name}: ${line}`);
      clearComposer(place);
    }
    await closeAll(place);
    return problems;
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    mainWin = Zotero.getMainWindow();
    savedFontScale = Zotero.Prefs.get(FONT_PREF, true);
    savedLayout = Zotero.Prefs.get(LAYOUT_PREF, true);
    const pane = mainWin.document.getElementById("zotero-item-pane");
    savedPaneWidth = pane?.getAttribute("width") || "";
    fixture = await api.createPaperWithPdfFixture({
      title:
        "A deliberately long paper title so chips, rows and titles fill their space",
      pdfTitle: "Menu edge audit PDF",
    });
    // Past chats, so the history lists have rows.
    for (const index of [1, 2]) {
      await api.seedHistoryConversation({
        system: "upstream",
        kind: "paper",
        paperItemId: fixture.parentItemId,
        userText: `An earlier question number ${index} with a fairly long title`,
        assistantText: "An earlier answer.",
      });
    }
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.seedStandaloneConversation([
      { role: "user", text: "Explain the derivation in section two." },
      { role: "assistant", text: LONG_ANSWER },
    ]);
  });

  after(async function () {
    await api.closeStandalone();
    if (savedMainSize) mainWin.resizeTo(savedMainSize[0], savedMainSize[1]);
    const pane = mainWin.document.getElementById("zotero-item-pane");
    if (savedPaneWidth) pane?.setAttribute("width", savedPaneWidth);
    else pane?.removeAttribute("width");
    if (savedLayout === undefined) Zotero.Prefs.clear(LAYOUT_PREF, true);
    else Zotero.Prefs.set(LAYOUT_PREF, savedLayout, true);
    if (savedFontScale === undefined) Zotero.Prefs.clear(FONT_PREF, true);
    else Zotero.Prefs.set(FONT_PREF, savedFontScale, true);
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
  });

  it("Settings window, narrowest", async function () {
    // No runtime added yet, so Add runtime offers all three.
    const runtimePrefs = [
      "addedRuntimeSystems",
      "enableClaudeCodeMode",
      "enableCodexAppServerMode",
      "enableAntigravityMode",
    ].map((key) => PREFIX + key);
    const savedRuntimePrefs = runtimePrefs.map((name) =>
      Zotero.Prefs.get(name, true),
    );
    Zotero.Prefs.set(runtimePrefs[0], "", true);
    for (const name of runtimePrefs.slice(1))
      Zotero.Prefs.set(name, false, true);
    const prefs = (Zotero.Utilities.Internal as any).openPreferences(
      "llmforzotero-preferences",
    ) as Window;
    try {
      // The runtime rows are the pane's last part to render.
      await waitFor(
        () => prefs.document?.querySelector("#llmforzotero-add-runtime"),
        "the plugin's Settings pane",
        10_000,
      );
      const root = prefs.document.getElementById(
        "llmforzotero-prefs",
      ) as HTMLElement;
      // Its own minimum size wins over anything smaller.
      prefs.resizeTo(1, 1);
      await Zotero.Promise.delay(300);
      const place: Place = {
        name: "Settings window (narrowest)",
        doc: prefs.document,
        win: prefs,
        root,
      };
      // Every button that opens a menu, on every tab of the plugin's pane.
      const problems: string[] = [];
      const tabs = all(root, "[data-pref-tab]").map(
        (tab) => tab.dataset.prefTab!,
      );
      for (const tab of tabs) {
        q(root, `[data-pref-tab="${tab}"]`)!.click();
        await Zotero.Promise.delay(100);
        const panel = prefs.document.getElementById(
          `llmforzotero-pref-panel-${tab}`,
        );
        const triggers = panel
          ? all(panel, "[aria-haspopup]").filter(isLaidOut)
          : [];
        const scenarios: Scenario[] = triggers.map((trigger) => ({
          only: ["settings"],
          name: `${tab} tab › ${trigger.getAttribute("aria-label") || trigger.textContent?.trim() || describe_(trigger)}`,
          open: async () => {
            trigger.scrollIntoView({ block: "center" });
            await Zotero.Promise.delay(50);
            trigger.click();
          },
        }));
        problems.push(...(await audit(place, "settings", scenarios)));
      }
      assert.deepEqual(problems, [], problems.join("\n"));
    } finally {
      prefs.close();
      await waitFor(() => prefs.closed, "Settings to close");
      runtimePrefs.forEach((name, index) => {
        const saved = savedRuntimePrefs[index];
        if (saved === undefined) Zotero.Prefs.clear(name, true);
        else Zotero.Prefs.set(name, saved, true);
      });
    }
  });

  for (const percent of [100, 130]) {
    describe(`at ${percent}% text`, function () {
      before(async function () {
        await api.openStandaloneForItem(fixture.parentItemId);
        await api.resizeStandaloneWindow(900, 900);
        await setTextSize(percent);
      });

      it("chat window, usual size", async function () {
        await api.openStandaloneForItem(fixture.parentItemId);
        await api.resizeStandaloneWindow(900, 900);
        const problems = await audit(windowPlace("chat window"), "window");
        assert.deepEqual(problems, [], problems.join("\n"));
      });

      it("chat window, narrowest", async function () {
        await api.openStandaloneForItem(fixture.parentItemId);
        await api.resizeStandaloneWindow(505, 700);
        const problems = await audit(
          windowPlace("chat window (narrowest)"),
          "window",
        );
        await api.resizeStandaloneWindow(900, 900);
        assert.deepEqual(problems, [], problems.join("\n"));
      });

      for (const layout of ["stacked", "independent"] as const) {
        it(`item pane sidebar, narrowest, ${layout} layout`, async function () {
          // A common laptop window; the pane at its narrowest.
          if (!savedMainSize)
            savedMainSize = [mainWin.outerWidth, mainWin.outerHeight];
          if (mainWin.outerWidth !== 1280 || mainWin.outerHeight !== 860) {
            mainWin.resizeTo(1280, 860);
            await Zotero.Promise.delay(300);
          }
          // The pane's own minimum width wins over anything narrower.
          mainWin.document
            .getElementById("zotero-item-pane")
            ?.setAttribute("width", "1");
          const panel = await openSidebarPanel(layout);
          const problems = await audit(
            sidebarPlace(panel, `sidebar (narrowest, ${layout})`),
            "sidebar",
          );
          assert.deepEqual(problems, [], problems.join("\n"));
        });
      }
    });
  }
});
