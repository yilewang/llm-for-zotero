import { createElement } from "../../../../utils/domHelpers";
import { t } from "../../../../utils/i18n";

const MIN_HEIGHT = 300;
/** With this much room on its first side the card opens there, shorter if it
 * must be. With less it takes the roomier side, and with as little on both it
 * lies over part of the chat box. */
const MIN_ROOM = 200;
/** Between the card and the chat box it rests beside. */
const GAP = 6;
/** Beside a PDF or note pop-up up to this many times its own width, the card
 * is as wide as the pop-up. */
const MATCH = 1.6;
const OPEN_MS = 320;
const CLOSE_MS = 280;
const preferredHeights = new WeakMap<HTMLElement, number>();
const surfaces = new WeakMap<HTMLElement, PickerSurface>();

type Side = "above" | "below";
type Edges = { left: number; top: number; right: number; bottom: number };
type Spot = { x: number; y: number; size: number };

/** Chat uses a fixed menu inside the panel, and its composer is the chat box.
 * Inline Ask uses an absolute menu inside the PDF or note overlay, which is
 * itself the chat box, bounded by the frame's viewport. `away` is the side of
 * the overlay that does not hold the selected passage. */
type Host = { panel: Element } | { overlay: HTMLElement; away: () => Side };

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, part: number) =>
  from + (to - from) * part;
const smooth = (part: number) => {
  const p = clamp(part, 0, 1);
  return p * p * (3 - 2 * p);
};

export function positionModelPicker(
  menu: HTMLElement,
  button: HTMLElement,
  host: Host,
) {
  let surface = surfaces.get(button);
  if (surface?.menu !== menu) {
    surface?.dispose();
    surface = new PickerSurface(menu, button, host);
    surfaces.set(button, surface);
  }
  surface.layout();
}

/** Overlay teardown has no closing transition or remaining menu to hide. */
export function dismissModelPicker(button: HTMLElement, onHidden?: () => void) {
  const surface = surfaces.get(button);
  if (!onHidden) surface?.dispose();
  else if (surface) surface.close(onHidden);
  else onHidden();
}

/** The model button opens into the picker: a card grows out of the button and
 * rests beside the chat box, while the model's name moves to its row and the
 * effort onto the bar. Closing plays it back. Replacing a page or refreshing a
 * catalog doesn't restart the motion. */
class PickerSurface {
  private readonly win: Window;
  private readonly observer: ResizeObserver;
  /** The card's background, border and shadow, which grow from the button. */
  private readonly frame: HTMLElement;
  /** The name and the effort on their way between the button and the card. */
  private readonly labels: HTMLElement[];
  private side?: Side;
  private limit = 0;
  /** The height the content asks for, before a resize or a small window. */
  private natural = 0;
  private size = { width: 0, height: 0 };
  /** The button, measured from the card's corner. */
  private source: Edges = { left: 0, top: 0, right: 0, bottom: 0 };
  /** Where each label starts in the button, and the text it lands on. */
  private routes: Array<{
    label: HTMLElement;
    from: Spot;
    to: Spot | null;
    ends: HTMLElement[];
  }> = [];
  private raf?: number;
  private endDrag?: () => void;
  private progress = 0;
  private onHidden?: () => void;

  constructor(
    readonly menu: HTMLElement,
    private button: HTMLElement,
    private host: Host,
  ) {
    const doc = menu.ownerDocument;
    const win = doc.defaultView!;
    this.win = win;
    menu.classList.add("llm-model-morph");
    this.frame = createElement(doc, "div", "llm-model-morph-frame");
    this.labels = ["name", "effort"].map((part) =>
      createElement(
        doc,
        "span",
        `llm-model-morph-label llm-model-morph-${part}`,
      ),
    );
    for (const part of [this.frame, ...this.labels])
      part.setAttribute("aria-hidden", "true");
    menu.prepend(this.frame);
    menu.append(...this.labels);
    // A chip, an image or a longer draft moves the box the card rests on.
    this.observer = new win.ResizeObserver(() => {
      if (!this.onHidden && menu.isConnected) this.layout();
    });
    this.observer.observe(this.chatBox());
  }

  /** What the card rests beside. An edited message frames the composer. */
  private chatBox(): Element {
    if ("overlay" in this.host) return this.host.overlay;
    return (
      this.button.closest(".llm-inline-edit-wrapper") ??
      this.button.closest(".llm-input-section") ??
      this.button
    );
  }

  layout() {
    const { menu, button, host, win } = this;
    const stack = menu.querySelector<HTMLElement>(".llm-model-menu-stack")!;
    const panel = "panel" in host ? host.panel.getBoundingClientRect() : null;
    const overlay = "overlay" in host ? host.overlay : null;
    const origin = overlay?.getBoundingClientRect();
    const margin = panel ? 12 : 8;
    const top = Math.max(0, panel?.top ?? 0) + margin;
    const bottom =
      Math.min(win.innerHeight, panel?.bottom || win.innerHeight) - margin;
    const box = this.chatBox().getBoundingClientRect();
    const searchable = stack.classList.contains("llm-model-searchable");
    const preferred = searchable ? preferredHeights.get(button) : undefined;
    menu.inert = false;
    menu.style.position = overlay ? "absolute" : "fixed";
    menu.style.display = "grid";
    menu.style.maxWidth = menu.style.maxHeight = "none";
    stack.style.width = stack.style.height = "";
    // The card keeps the picker's own width, from the chat box's left edge,
    // and is never wider than the box. A small pop-up it matches instead.
    const own = stack.offsetWidth;
    const width =
      overlay && box.width <= own * MATCH
        ? box.width
        : Math.min(own, box.width);
    stack.style.width = width + "px";
    this.natural = stack.offsetHeight;
    const height = preferred ?? this.natural;
    if (preferred) stack.style.height = height + "px";
    // The card may fill the room on its side of the chat box. The side stays
    // while the picker is open, unless it runs out.
    const room = {
      above: box.top - GAP - top,
      below: bottom - box.bottom - GAP,
    };
    if (!this.side || room[this.side] < MIN_ROOM) {
      const first = "overlay" in host ? host.away() : "above";
      const other = first === "above" ? "below" : "above";
      this.side =
        room[first] >= MIN_ROOM || room[first] >= room[other] ? first : other;
    }
    const below = this.side === "below";
    this.limit = Math.floor(
      Math.max(room[this.side], Math.min(MIN_ROOM, bottom - top)),
    );
    menu.style.maxHeight = Math.min(this.limit, height) + "px";
    menu.toggleAttribute("data-below", below);
    if (searchable && this.limit > MIN_HEIGHT) this.resizeHandle(stack);
    else stack.querySelector(".llm-model-grip")?.remove();
    const card = menu.getBoundingClientRect();
    const x = Math.round(box.left);
    const y = below
      ? Math.min(box.bottom + GAP, bottom - card.height)
      : Math.max(box.top - GAP - card.height, top);
    menu.style.left =
      x - (origin?.left ?? 0) - (overlay?.clientLeft ?? 0) + "px";
    menu.style.top = y - (origin?.top ?? 0) - (overlay?.clientTop ?? 0) + "px";
    this.size = { width: card.width, height: card.height };
    this.frame.toggleAttribute("data-dark", stack.hasAttribute("data-dark"));
    this.aim();
    if (this.onHidden || (this.raf === undefined && this.progress < 1)) {
      this.onHidden = undefined;
      this.animate(true);
    } else this.paint();
  }

  /** Measures the button, and where its name and effort go in the card. */
  private aim() {
    const { menu, button, win } = this;
    const stack = menu.querySelector<HTMLElement>(".llm-model-menu-stack");
    if (!stack) return;
    const doc = menu.ownerDocument;
    const corner = menu.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    this.source = {
      left: rect.left - corner.left,
      top: rect.top - corner.top,
      right: rect.right - corner.left,
      bottom: rect.bottom - corner.top,
    };
    const textOf = (holder: Element | null | undefined) =>
      (Array.from(holder?.childNodes || []) as Node[]).find(
        (node) => node.nodeType === 3 && node.textContent?.trim(),
      );
    const spot = (holder: Element | null | undefined): Spot | null => {
      const text = textOf(holder);
      if (!holder || !text) return null;
      const range = doc.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      if (!box.width) return null;
      return {
        x: box.left - corner.left,
        y: (box.top + box.bottom) / 2 - corner.top,
        size: parseFloat(win.getComputedStyle(holder)?.fontSize || "") || 12,
      };
    };
    const list = stack.querySelector(".llm-model-menu-list");
    const row = list?.querySelector<HTMLElement>(
      '.llm-model-picker-row[aria-pressed="true"] .llm-model-picker-name',
    );
    const readouts = Array.from(
      stack.querySelectorAll<HTMLElement>(".llm-model-picker-readout"),
    ) as HTMLElement[];
    const inRow = spot(row);
    if (inRow && list) {
      // A checked row scrolled out of sight is met at the list's edge.
      const shown = list.getBoundingClientRect();
      inRow.y = clamp(
        inRow.y,
        shown.top - corner.top + 10,
        shown.bottom - corner.top - 10,
      );
    }
    const parts: Array<[Element | null, Spot | null, HTMLElement[]]> = [
      [button.querySelector(".llm-model-btn-name"), inRow, row ? [row] : []],
      [
        button.querySelector(".llm-model-btn-effort"),
        spot(readouts[0]),
        readouts,
      ],
    ];
    for (const { ends } of this.routes)
      for (const end of ends) end.style.opacity = "";
    this.routes = parts.flatMap(([holder, to, ends], index) => {
      const label = this.labels[index];
      const from = spot(holder);
      label.hidden = !from;
      if (!from || !holder) return [];
      const style = win.getComputedStyle(holder);
      label.textContent = textOf(holder)!.textContent;
      label.style.fontFamily = style?.fontFamily || "";
      label.style.fontWeight = style?.fontWeight || "";
      return [{ label, from, to, ends: to ? ends : [] }];
    });
  }

  /** The frame grows from the button to the card, which shows inside it. */
  private paint() {
    const { menu, progress, frame, source } = this;
    const stack = menu.querySelector<HTMLElement>(".llm-model-menu-stack");
    if (!stack) return;
    const { width, height } = this.size;
    const settled = progress === 1;
    const grown = 1 - (1 - progress) ** 3;
    const edges = {
      left: mix(source.left, 0, grown),
      top: mix(source.top, 0, grown),
      right: mix(source.right, width, grown),
      bottom: mix(source.bottom, height, grown),
    };
    Object.assign(frame.style, {
      left: edges.left + "px",
      top: edges.top + "px",
      width: edges.right - edges.left + "px",
      height: edges.bottom - edges.top + "px",
      borderRadius: mix(8, 12, grown) + "px",
      opacity: String(smooth(progress / 0.12)),
    });
    stack.style.clipPath = settled
      ? ""
      : `inset(${edges.top}px ${width - edges.right}px ${
          height - edges.bottom
        }px ${edges.left}px round 11px)`;
    stack.style.opacity = settled
      ? ""
      : String(smooth((progress - 0.45) / 0.5));
    stack.toggleAttribute("data-revealing", !settled);
    this.button.classList.toggle("llm-model-morph-source", progress > 0);
    // Each label travels first, and then gives way to the text it lands on.
    const travelled = 1 - (1 - clamp(progress / 0.65, 0, 1)) ** 3;
    const landed = smooth((progress - 0.75) / 0.25);
    for (const { label, from, to, ends } of this.routes) {
      const at = to || from;
      const y = clamp(
        mix(from.y, at.y, travelled),
        edges.top + 13,
        edges.bottom - 13,
      );
      label.hidden = settled || progress === 0;
      label.style.fontSize = mix(from.size, at.size, travelled) + "px";
      label.style.transform = `translate(${mix(from.x, at.x, travelled)}px, ${y}px) translateY(-50%)`;
      label.style.opacity = String(
        to ? 1 - landed : 1 - smooth(progress / 0.4),
      );
      for (const end of ends) end.style.opacity = settled ? "" : String(landed);
    }
  }

  close(onHidden: () => void) {
    if (this.onHidden) return;
    this.endDrag?.();
    this.onHidden = onHidden;
    this.menu.inert = true;
    // The button may name another model by now.
    this.aim();
    this.animate(false);
  }

  private animate(opening: boolean) {
    const start = this.progress;
    const stop = opening ? 1 : 0;
    const duration = this.win.matchMedia("(prefers-reduced-motion: reduce)")
      ?.matches
      ? 0
      : Math.abs(stop - start) * (opening ? OPEN_MS : CLOSE_MS);
    if (this.raf !== undefined) this.win.cancelAnimationFrame(this.raf);
    const began = this.win.performance!.now();
    const step = (now: number) => {
      const part =
        duration && this.menu.isConnected
          ? clamp((now - began) / duration, 0, 1)
          : 1;
      this.progress = mix(start, stop, part);
      this.paint();
      if (part < 1) this.raf = this.win.requestAnimationFrame(step);
      else {
        this.raf = undefined;
        if (!opening) this.dispose();
      }
    };
    step(began);
  }

  dispose() {
    this.endDrag?.();
    this.observer.disconnect();
    if (this.raf !== undefined) this.win.cancelAnimationFrame(this.raf);
    this.button.classList.remove("llm-model-morph-source");
    for (const { ends } of this.routes)
      for (const end of ends) end.style.opacity = "";
    for (const part of [this.frame, ...this.labels]) part.remove();
    const stack = this.menu.querySelector<HTMLElement>(".llm-model-menu-stack");
    if (stack) {
      stack.style.clipPath = stack.style.opacity = "";
      stack.removeAttribute("data-revealing");
    }
    this.menu.classList.remove("llm-model-morph");
    surfaces.delete(this.button);
    this.onHidden?.();
  }

  private resizeHandle(stack: HTMLElement) {
    const grip =
      stack.querySelector<HTMLButtonElement>(".llm-model-grip") ??
      createElement(stack.ownerDocument, "button", "llm-model-grip", {
        type: "button",
        title: t("Drag to resize · Double-click to reset"),
      });
    const height = () =>
      Math.min(this.limit, preferredHeights.get(this.button) ?? this.natural);
    grip.setAttribute("aria-valuemax", String(this.limit));
    grip.setAttribute("aria-valuenow", String(height()));
    if (grip.parentElement) return grip;
    grip.setAttribute("role", "slider");
    grip.setAttribute("aria-label", t("Model picker height"));
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-valuemin", String(MIN_HEIGHT));
    stack.prepend(grip);
    const resize = (value: number) => {
      const next = Math.min(
        this.limit,
        Math.max(MIN_HEIGHT, Math.round(value)),
      );
      if (next === height()) return;
      preferredHeights.set(this.button, next);
      this.layout();
    };
    const reset = () => {
      preferredHeights.delete(this.button);
      this.layout();
    };
    grip.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        reset();
        return;
      }
      const keys: Record<string, number> = {
        ArrowUp: height() + 16,
        ArrowRight: height() + 16,
        ArrowDown: height() - 16,
        ArrowLeft: height() - 16,
        Home: MIN_HEIGHT,
        End: this.limit,
      };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      resize(keys[event.key]);
    });
    grip.addEventListener("dblclick", reset);
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || this.endDrag) return;
      const { pointerId, clientY } = event;
      const initial = height();
      // Capture on the handle so Gecko sends the double-click back to it.
      // Window listeners keep a drag alive if a catalog refresh replaces it.
      grip.setPointerCapture(pointerId);
      const move = (e: PointerEvent) => {
        if (e.pointerId === pointerId)
          resize(
            initial + (this.side === "below" ? 1 : -1) * (e.clientY - clientY),
          );
      };
      const release = () => {
        this.endDrag = undefined;
        this.menu.classList.remove("llm-model-resizing");
        this.win.removeEventListener("pointermove", move, true);
        this.win.removeEventListener("pointerup", finish, true);
        this.win.removeEventListener("pointercancel", finish, true);
        this.win.removeEventListener("blur", release);
      };
      const finish = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        if (e.type === "pointerup") move(e);
        release();
      };
      this.endDrag = release;
      this.menu.classList.add("llm-model-resizing");
      this.win.addEventListener("pointermove", move, true);
      this.win.addEventListener("pointerup", finish, true);
      this.win.addEventListener("pointercancel", finish, true);
      this.win.addEventListener("blur", release);
    });
    return grip;
  }
}
