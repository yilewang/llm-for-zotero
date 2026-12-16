/**
 * Small hover cards that explain an icon: one card per host element, shown
 * for whichever icon inside the host matches `anchorSelector`. It opens
 * after a short hover or on keyboard focus, sits under the icon inside the
 * window, and closes on leave (with a grace so the pointer can reach the
 * card), blur, Escape or when the window loses focus. Rows that are drawn
 * again keep working, since the host listens, not the icons.
 */
import { HTML_NS } from "../../utils/domHelpers";

const SHOW_DELAY_MS = 250;
const HIDE_GRACE_MS = 150;

export type HoverCardOptions = {
  /** The card; its look comes from its class (`llm-hover-card`). */
  card: HTMLElement;
  anchorSelector: string;
  /** Fills the card for this icon. */
  fill?: (card: HTMLElement, anchor: HTMLElement) => void;
  /**
   * Where the card lives; defaults to `host`. Give one that is never
   * emptied when `host` redraws its rows.
   */
  container?: HTMLElement;
};

/** A card element with the shared hover-card look. */
export function createHoverCard(doc: Document, id?: string): HTMLDivElement {
  const card = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
  if (id) card.id = id;
  card.className = "llm-hover-card";
  card.setAttribute("role", "tooltip");
  card.hidden = true;
  return card;
}

/** Shows `options.card` for icons in `host`; returns a function that unbinds. */
export function bindHoverCard(
  doc: Document,
  host: HTMLElement,
  options: HoverCardOptions,
): () => void {
  const win = doc.defaultView;
  if (!win) return () => undefined;
  const { card } = options;
  if (!card.isConnected) (options.container || host).append(card);
  let anchor: HTMLElement | null = null;
  let showTimer: number | undefined;
  let hideTimer: number | undefined;

  const clearTimers = () => {
    if (showTimer !== undefined) win.clearTimeout(showTimer);
    if (hideTimer !== undefined) win.clearTimeout(hideTimer);
    showTimer = hideTimer = undefined;
  };
  const hide = () => {
    clearTimers();
    card.hidden = true;
    anchor = null;
  };
  const show = (target: HTMLElement) => {
    clearTimers();
    anchor = target;
    options.fill?.(card, target);
    card.hidden = false;
    const margin = 8;
    const rect = target.getBoundingClientRect();
    const width = card.offsetWidth;
    // The card opens from the icon toward the right, moving left only as
    // far as the window's edge needs.
    const left = Math.max(
      margin,
      Math.min(rect.left, win.innerWidth - width - margin),
    );
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(rect.bottom + 6)}px`;
  };
  const anchorOf = (node: EventTarget | null): HTMLElement | null => {
    const element = node as Element | null;
    const found = element?.closest?.(options.anchorSelector) as
      | HTMLElement
      | null
      | undefined;
    return found && host.contains(found) ? found : null;
  };
  const scheduleShow = (target: HTMLElement) => {
    if (hideTimer !== undefined) win.clearTimeout(hideTimer);
    hideTimer = undefined;
    if (!card.hidden && anchor === target) return;
    if (showTimer !== undefined) win.clearTimeout(showTimer);
    showTimer = win.setTimeout(() => show(target), SHOW_DELAY_MS);
  };
  const scheduleHide = () => {
    if (showTimer !== undefined) win.clearTimeout(showTimer);
    showTimer = undefined;
    if (card.hidden || hideTimer !== undefined) return;
    hideTimer = win.setTimeout(hide, HIDE_GRACE_MS);
  };

  const keepOpen = () => {
    if (hideTimer !== undefined) win.clearTimeout(hideTimer);
    hideTimer = undefined;
  };
  const onOver = (event: Event) => {
    const target = anchorOf(event.target);
    if (target) scheduleShow(target);
  };
  const onOut = (event: Event) => {
    const from = anchorOf(event.target);
    if (!from) return;
    const to = (event as MouseEvent).relatedTarget as Node | null;
    if (to && (from.contains(to) || card.contains(to))) return;
    scheduleHide();
  };
  const onFocusIn = (event: Event) => {
    const target = anchorOf(event.target);
    if (target) show(target);
  };
  const onFocusOut = (event: Event) => {
    if (anchorOf(event.target)) hide();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !card.hidden) hide();
  };

  card.addEventListener("mouseenter", keepOpen);
  card.addEventListener("mouseleave", scheduleHide);
  host.addEventListener("mouseover", onOver);
  host.addEventListener("mouseout", onOut);
  host.addEventListener("focusin", onFocusIn);
  host.addEventListener("focusout", onFocusOut);
  doc.addEventListener("keydown", onKey);
  win.addEventListener("blur", hide);
  return () => {
    hide();
    host.removeEventListener("mouseover", onOver);
    host.removeEventListener("mouseout", onOut);
    host.removeEventListener("focusin", onFocusIn);
    host.removeEventListener("focusout", onFocusOut);
    doc.removeEventListener("keydown", onKey);
    win.removeEventListener("blur", hide);
    card.remove();
  };
}
