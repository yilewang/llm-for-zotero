/**
 * The row of prompt shortcuts above the composer: hiding and showing it, and
 * keeping it on one line.
 *
 * The composer's top edge is the control. It lights up while the pointer is
 * in the strip above the typing area, and a click on it hides the row or
 * brings it back. The choice is one for every chat, and is remembered.
 * What the row holds belongs to shortcuts.ts.
 */
import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import { AUTO_SCROLL_BOTTOM_THRESHOLD } from "./constants";
import { getShortcutsHiddenPref, setShortcutsHiddenPref } from "./prefHelpers";

/** Every mounted panel's own update, so one click changes them all. */
const panelUpdates = new Set<() => void>();

export function createShortcutEdge(doc: Document): HTMLButtonElement {
  return createElement(doc, "button", "llm-shortcut-edge", {
    type: "button",
  });
}

function setShortcutsHidden(hidden: boolean): void {
  setShortcutsHiddenPref(hidden);
  for (const update of Array.from(panelUpdates)) update();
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
    const hidden = getShortcutsHiddenPref();
    const label = t(hidden ? "Show shortcuts" : "Hide shortcuts");
    panel.dataset.shortcutsHidden = String(hidden);
    edge.title = label;
    edge.setAttribute("aria-label", label);
    edge.setAttribute("aria-expanded", String(!hidden));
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

  const onEdgeClick = () => setShortcutsHidden(!getShortcutsHiddenPref());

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
  const syncOverflow = () => {
    const past = row.scrollWidth - row.clientWidth - row.scrollLeft;
    row.classList.toggle("has-more-before", row.scrollLeft > 1);
    row.classList.toggle("has-more-after", past > 1);
  };
  const onWheel = (event: WheelEvent) => {
    // A plain mouse wheel only turns up and down: let it move the row.
    if (event.deltaX || !event.deltaY) return;
    if (row.scrollWidth <= row.clientWidth) return;
    event.preventDefault();
    row.scrollLeft += event.deltaY;
  };
  const resizeObserver = win?.ResizeObserver
    ? new win.ResizeObserver(syncOverflow)
    : null;
  resizeObserver?.observe(row);
  const mutationObserver = win?.MutationObserver
    ? new win.MutationObserver(syncOverflow)
    : null;
  mutationObserver?.observe(row, { childList: true });

  edge.addEventListener("click", onEdgeClick);
  composer.addEventListener("pointermove", onPointerMove, { passive: true });
  composer.addEventListener("pointerleave", onPointerLeave);
  row.addEventListener("scroll", syncOverflow, { passive: true });
  row.addEventListener("wheel", onWheel);
  panelUpdates.add(update);
  showState();
  syncOverflow();
  return () => {
    edge.removeEventListener("click", onEdgeClick);
    composer.removeEventListener("pointermove", onPointerMove);
    composer.removeEventListener("pointerleave", onPointerLeave);
    row.removeEventListener("scroll", syncOverflow);
    row.removeEventListener("wheel", onWheel);
    panelUpdates.delete(update);
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
  };
}
