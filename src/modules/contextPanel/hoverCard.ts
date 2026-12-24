/**
 * Small hover cards that explain an icon: one card per host element, shown
 * for whichever icon inside the host matches `anchorSelector`. It opens
 * after a short hover or on keyboard focus, sits under the icon inside the
 * window, and closes on leave (with a grace so the pointer can reach the
 * card), blur, Escape or when the window loses focus. Rows that are drawn
 * again keep working, since the host listens, not the icons. The host
 * listens in the capture phase, so it hears mouseenter, mouseleave, focus
 * and blur, which do not bubble up from the icon.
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
  const onEnter = (event: Event) => {
    const target = anchorOf(event.target);
    if (target) scheduleShow(target);
  };
  const onLeave = (event: Event) => {
    const from = anchorOf(event.target);
    if (!from) return;
    const to = (event as MouseEvent).relatedTarget as Node | null;
    if (to && (from.contains(to) || card.contains(to))) return;
    scheduleHide();
  };
  const onFocus = (event: Event) => {
    const target = anchorOf(event.target);
    if (target) show(target);
  };
  const onBlur = (event: Event) => {
    if (anchorOf(event.target)) hide();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !card.hidden) hide();
  };

  card.addEventListener("mouseenter", keepOpen);
  card.addEventListener("mouseleave", scheduleHide);
  host.addEventListener("mouseenter", onEnter, true);
  host.addEventListener("mouseleave", onLeave, true);
  host.addEventListener("focus", onFocus, true);
  host.addEventListener("blur", onBlur, true);
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("blur", hide);
  return () => {
    hide();
    host.removeEventListener("mouseenter", onEnter, true);
    host.removeEventListener("mouseleave", onLeave, true);
    host.removeEventListener("focus", onFocus, true);
    host.removeEventListener("blur", onBlur, true);
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("blur", hide);
    card.remove();
  };
}
