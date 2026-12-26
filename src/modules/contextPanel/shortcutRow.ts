/**
 * The row of prompt shortcuts above the composer: hiding and showing it, and
 * keeping it on one line.
 *
 * The composer's top edge is the control. It lights up while the pointer is
 * in the strip above the typing area, and a click on it hides the row or
 * brings it back. Paper chat and library chat each have a choice of their
 * own, and it is remembered. What the row holds belongs to shortcuts.ts.
 *
 * Another owner can share the row in two ways. It can put one chip of its own
 * before the shortcuts (`setShortcutRowLead`); that chip stays while the
 * shortcuts are hidden. And it can take the row's place for a while
 * (`setShortcutRowAside`): the row gives way, and a click on the edge asks
 * that owner to step back so the shortcuts return. The Task progress strip
 * does both (taskProgress/strip.ts).
 */
import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import { AUTO_SCROLL_BOTTOM_THRESHOLD } from "./constants";
import { SHORTCUT_LISTS, type ShortcutListKind } from "./prefHelpers";

/** Every mounted row's own update, so one click changes them all. */
const rowUpdates = new Map<HTMLElement, () => void>();

/** The row, and in it the line of buttons, which scrolls sideways. */
export function createShortcutRow(
  doc: Document,
  kind: ShortcutListKind,
): HTMLElement {
  const row = createElement(doc, "div", "llm-shortcuts", {
    id: "llm-shortcuts",
  });
  row.dataset.list = kind;
  row.append(createElement(doc, "div", "llm-shortcut-line"));
  return row;
}

function listOf(row: HTMLElement) {
  return SHORTCUT_LISTS[row.dataset.list === "library" ? "library" : "paper"];
}

/** The panel now shows this chat type: its row is hidden or shown as chosen. */
export function setShortcutRowList(
  row: HTMLElement,
  kind: ShortcutListKind,
): void {
  if (row.dataset.list === kind) return;
  row.dataset.list = kind;
  rowUpdates.get(row)?.();
}

const LEAD_CLASS = "llm-shortcut-lead";

function leadOf(row: HTMLElement): HTMLElement | null {
  for (const child of Array.from(row.children))
    if (child.classList.contains(LEAD_CLASS)) return child as HTMLElement;
  return null;
}

/** Another owner's chip before the shortcuts, or none. */
export function setShortcutRowLead(
  row: HTMLElement,
  lead: HTMLElement | null,
): void {
  const current = leadOf(row);
  if (current === lead) return;
  current?.remove();
  if (lead) {
    lead.classList.add(LEAD_CLASS);
    row.prepend(lead);
  }
  rowUpdates.get(row)?.();
}

const asideReturns = new WeakMap<HTMLElement, () => void>();

/**
 * Something else stands in the row's place for now, or no longer does.
 * `giveBack` is how the row gets its place back: the edge calls it when the
 * user asks for the shortcuts while the row is aside.
 */
export function setShortcutRowAside(
  row: HTMLElement,
  aside: boolean,
  giveBack?: () => void,
): void {
  if (aside && giveBack) asideReturns.set(row, giveBack);
  else asideReturns.delete(row);
  if ((row.dataset.aside === "true") === aside) return;
  if (aside) row.dataset.aside = "true";
  else delete row.dataset.aside;
  rowUpdates.get(row)?.();
}

export function createShortcutEdge(doc: Document): HTMLButtonElement {
  return createElement(doc, "button", "llm-shortcut-edge", {
    type: "button",
  });
}

export function bindShortcutRow({
  panel,
  row,
  edge,
  composer,
  chatBox,
  syncFloatingHeights,
}: {
  panel: HTMLElement;
  row: HTMLElement;
  edge: HTMLButtonElement;
  composer: HTMLElement;
  chatBox: HTMLElement;
  /** Tells the chat how much of it the row and the composer cover. */
  syncFloatingHeights: () => void;
}): () => void {
  const win = panel.ownerDocument.defaultView as
    | (Window & typeof globalThis)
    | null;

  const showState = () => {
    const hidden = listOf(row).isHidden();
    const aside = row.dataset.aside === "true";
    const lead = Boolean(leadOf(row));
    const label = t(hidden ? "Show shortcuts" : "Hide shortcuts");
    // A lead chip keeps the row in view while the shortcuts are hidden.
    panel.dataset.shortcutsHidden = String(aside || (hidden && !lead));
    if (hidden && lead && !aside) row.dataset.onlyLead = "true";
    else delete row.dataset.onlyLead;
    // While the row is aside the edge brings the shortcuts back, if the
    // owner standing there can step back.
    const returns = aside && asideReturns.has(row);
    edge.hidden = aside && !returns;
    const edgeLabel = returns ? t("Show shortcuts") : label;
    edge.title = edgeLabel;
    edge.setAttribute("aria-label", edgeLabel);
    edge.setAttribute("aria-expanded", String(!hidden && !aside));
    syncFloatingHeights();
  };

  /** The space the chat keeps clear at its bottom, in px. */
  const clearSpace = () =>
    Number.parseFloat(
      win?.getComputedStyle(chatBox)?.scrollPaddingBottom ?? "",
    ) || 0;

  // The chat moves by the height the row takes or gives back, so the line
  // just above the composer stays just above it.
  const update = () => {
    const before = clearSpace();
    const atEnd =
      chatBox.scrollHeight - chatBox.clientHeight - chatBox.scrollTop <=
      AUTO_SCROLL_BOTTOM_THRESHOLD;
    showState();
    const moved = clearSpace() - before;
    if (moved)
      chatBox.scrollTop = atEnd
        ? chatBox.scrollHeight
        : chatBox.scrollTop + moved;
  };

  const onEdgeClick = () => {
    const list = listOf(row);
    const giveBack =
      row.dataset.aside === "true" ? asideReturns.get(row) : undefined;
    if (giveBack) {
      // The shortcuts come back: whatever stood in their place steps back.
      list.setHidden(false);
      giveBack();
    } else list.setHidden(!list.isHidden());
    for (const updateRow of Array.from(rowUpdates.values())) updateRow();
  };

  const input = composer.querySelector<HTMLElement>(".llm-input");
  const setNear = (near: boolean) => {
    if (edge.classList.contains("is-near") !== near)
      edge.classList.toggle("is-near", near);
  };
  const onPointerMove = (event: PointerEvent) =>
    setNear(
      Boolean(input && event.clientY < input.getBoundingClientRect().top),
    );
  const onPointerLeave = () => setNear(false);

  // One line that scrolls sideways where it does not fit. It fades out at a
  // side with more buttons past it.
  const line = row.querySelector<HTMLElement>(".llm-shortcut-line")!;
  const syncOverflow = () => {
    const past = line.scrollWidth - line.clientWidth - line.scrollLeft;
    line.classList.toggle("has-more-before", line.scrollLeft > 1);
    line.classList.toggle("has-more-after", past > 1);
  };
  const onWheel = (event: WheelEvent) => {
    // A plain mouse wheel only turns up and down: let it move the row.
    if (event.deltaX || !event.deltaY) return;
    if (line.scrollWidth <= line.clientWidth) return;
    event.preventDefault();
    line.scrollLeft += event.deltaY;
  };
  const resizeObserver = win?.ResizeObserver
    ? new win.ResizeObserver(syncOverflow)
    : null;
  resizeObserver?.observe(line);
  const mutationObserver = win?.MutationObserver
    ? new win.MutationObserver(syncOverflow)
    : null;
  mutationObserver?.observe(line, { childList: true });

  edge.addEventListener("click", onEdgeClick);
  composer.addEventListener("pointermove", onPointerMove, { passive: true });
  composer.addEventListener("pointerleave", onPointerLeave);
  line.addEventListener("scroll", syncOverflow, { passive: true });
  line.addEventListener("wheel", onWheel);
  rowUpdates.set(row, update);
  showState();
  syncOverflow();
  return () => {
    edge.removeEventListener("click", onEdgeClick);
    composer.removeEventListener("pointermove", onPointerMove);
    composer.removeEventListener("pointerleave", onPointerLeave);
    line.removeEventListener("scroll", syncOverflow);
    line.removeEventListener("wheel", onWheel);
    rowUpdates.delete(row);
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
  };
}
