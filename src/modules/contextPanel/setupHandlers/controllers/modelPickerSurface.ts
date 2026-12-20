import { createElement } from "../../../../utils/domHelpers";
import { t } from "../../../../utils/i18n";

export const MODEL_PICKER_DEFAULT_HEIGHT = 440;
const MIN_HEIGHT = 352;
const SVG_NS = "http://www.w3.org/2000/svg";
const preferredHeights = new WeakMap<HTMLElement, number>();
const surfaces = new WeakMap<HTMLElement, PickerSurface>();

/** Chat uses a fixed menu inside the panel. Inline Ask uses an absolute
 * menu inside the PDF or note overlay, bounded by the frame's viewport. */
type Host = { panel: Element } | { overlay: HTMLElement };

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

const unit = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => unit(t) ** 2 * (3 - 2 * unit(t));

/** One outline spans the button and card. Its top edge uncovers stationary
 * content. Replacing a page or refreshing a catalog doesn't restart the lift. */
class PickerSurface {
  private readonly win: Window;
  private readonly svg: SVGSVGElement;
  private readonly path: SVGPathElement;
  private readonly observer?: ResizeObserver;
  private center?: { width: number; x: number };
  private below = false;
  private limit = 0;
  private frame?: number;
  private endDrag?: () => void;
  private progress = 0;
  private onHidden?: () => void;
  private paint?: (t: number) => void;

  constructor(
    readonly menu: HTMLElement,
    private button: HTMLElement,
    private host: Host,
  ) {
    const doc = menu.ownerDocument;
    this.win = doc.defaultView!;
    this.svg = doc.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.classList.add("llm-model-outline");
    this.path = doc.createElementNS(SVG_NS, "path");
    this.svg.append(this.path);
    menu.prepend(this.svg);
    menu.classList.add("llm-model-joined");
    button.classList.add("llm-model-attached");
    if ("overlay" in host) {
      this.observer = new doc.defaultView!.ResizeObserver(() => {
        if (!this.onHidden && menu.isConnected) this.layout();
      });
      this.observer.observe(host.overlay);
    }
  }

  layout() {
    const { menu, button, host, win } = this;
    const stack = menu.querySelector<HTMLElement>(".llm-model-menu-stack")!;
    const panel = "panel" in host ? host.panel.getBoundingClientRect() : null;
    const overlay = "overlay" in host ? host.overlay : null;
    const origin = overlay?.getBoundingClientRect();
    const margin = panel ? 12 : 8;
    const left = Math.max(0, panel?.left ?? 0) + margin;
    const right =
      Math.min(win.innerWidth, panel?.right || win.innerWidth) - margin;
    const top = Math.max(0, panel?.top ?? 0) + margin;
    const rect = button.getBoundingClientRect();
    const above = rect.top - 6 - top;
    const below =
      Math.min(win.innerHeight, panel?.bottom || win.innerHeight) -
      margin -
      rect.bottom -
      6;
    const searchable = stack.classList.contains("llm-model-searchable");
    const preferred =
      preferredHeights.get(button) ?? MODEL_PICKER_DEFAULT_HEIGHT;
    const height = searchable ? preferred : MODEL_PICKER_DEFAULT_HEIGHT;
    menu.inert = false;
    menu.style.position = overlay ? "absolute" : "fixed";
    menu.style.display = "grid";
    menu.style.maxWidth = Math.max(120, right - left) + "px";
    if (searchable) stack.style.height = height + "px";
    // Preserve the existing flip for Inline Ask near the top of the page
    // and an inline edit with too little space above its composer.
    if (!this.center || above < 120 || (this.below && below < 120)) {
      menu.style.maxHeight = height + "px";
      this.below =
        below > above &&
        (above < 120 ||
          (!!overlay && above < menu.getBoundingClientRect().height));
    }
    this.limit = Math.max(1, Math.floor(this.below ? below : above));
    menu.style.maxHeight = Math.min(this.limit, height) + "px";
    menu.toggleAttribute("data-below", this.below);
    this.svg.toggleAttribute("data-dark", stack.hasAttribute("data-dark"));
    button.toggleAttribute("data-dark", stack.hasAttribute("data-dark"));
    const grip =
      searchable && this.limit > MIN_HEIGHT ? this.resizeHandle(stack) : null;
    if (!grip) stack.querySelector(".llm-model-grip")?.remove();
    const box = menu.getBoundingClientRect();
    // Remember the opening center relative to the panel. Changing model or
    // effort can change the button width while the user is still choosing.
    if (this.center?.width !== right - left) {
      this.center = {
        width: right - left,
        x: rect.left - left + rect.width / 2,
      };
    }
    const x = Math.min(
      right - box.width,
      Math.max(
        left,
        rect.right + 9 - box.width,
        Math.min(rect.left - 9, left + this.center.x - box.width / 2),
      ),
    );
    const y = this.below ? rect.bottom + 6 : rect.top - 6 - box.height;
    menu.style.left =
      Math.round(x - (origin?.left ?? 0) - (overlay?.clientLeft ?? 0)) + "px";
    menu.style.top = y - (origin?.top ?? 0) - (overlay?.clientTop ?? 0) + "px";
    const placed = menu.getBoundingClientRect();
    this.prepareOutline(stack, grip, placed, rect);
    if (this.onHidden || (this.frame === undefined && this.progress < 1)) {
      this.onHidden = undefined;
      this.animate(true);
    } else this.paint?.(this.progress);
  }

  private prepareOutline(
    stack: HTMLElement,
    grip: HTMLElement | null,
    box: DOMRect,
    button: DOMRect,
  ) {
    const bottom = box.height - 0.5;
    const right = box.width - 0.5;
    const start = Math.max(1, button.left - box.left + 0.5);
    const end = Math.min(right - 1, button.right - box.left - 0.5);
    const tip = bottom + 6 + button.height - 1;
    const radius = Math.min(17.5, (end - start) / 2);
    this.paint = (t) => {
      const u = unit((t - 0.09) / 0.91);
      const offset = (box.height - 1) * (1 - u) ** 3 * (1 + 2.15 * u);
      const y = offset + 0.5;
      const r = Math.min(10, (bottom - y) / 2);
      // The lower corners cannot extend above the rising edge at first.
      const a = Math.min(r, 9, (start - 0.5) / 2);
      const b = Math.min(r, 9, (right - end) / 2);
      this.path.setAttribute(
        "d",
        `M${0.5 + r} ${y} H${right - r} Q${right} ${y} ${right} ${y + r}
        V${bottom - b} Q${right} ${bottom} ${right - b} ${bottom}
        H${Math.min(right - b, end + 36)}
        C${end - 4} ${bottom} ${end + 7} ${tip} ${end - radius} ${tip}
        H${start + radius} C${start - 7} ${tip} ${start + 4} ${bottom} ${Math.max(0.5 + a, start - 36)} ${bottom}
        H${0.5 + a} Q0.5 ${bottom} 0.5 ${bottom - a}
        V${y + r} Q0.5 ${y} ${0.5 + r} ${y} Z`,
      );
      this.svg.style.opacity = String(smooth(t / 0.15));
      const clip = Math.min(box.height, offset + 2) + "px";
      stack.style.clipPath =
        t === 1
          ? ""
          : `inset(${this.below ? "0 0 " + clip : clip + " 0 0"} round ${r}px)`;
      stack.style.opacity = String(smooth((t - 0.09) / 0.08));
      stack.toggleAttribute("data-revealing", t < 1);
      if (grip) {
        grip.style.transform =
          t === 1 ? "" : `translateY(${this.below ? -offset : offset}px)`;
        grip.style.setProperty("--veil", String(unit(offset / 16)));
      }
      const press = smooth(t / 0.11) * (1 - smooth((t - 0.11) / 0.21));
      this.button.style.setProperty(
        "--llm-gauge-scale",
        String(1 - 0.09 * press),
      );
    };
  }

  close(onHidden: () => void) {
    if (this.onHidden) return;
    this.endDrag?.();
    this.onHidden = onHidden;
    this.menu.inert = true;
    this.animate(false);
  }

  private animate(opening: boolean) {
    const start = this.progress;
    const stop = opening ? 1 : 0;
    const duration = this.win.matchMedia("(prefers-reduced-motion: reduce)")
      ?.matches
      ? 0
      : Math.abs(stop - start) * (opening ? 260 : 155);
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    const began = this.win.performance!.now();
    const step = (now: number) => {
      const t =
        duration && this.menu.isConnected ? unit((now - began) / duration) : 1;
      this.progress = opening
        ? start + (1 - start) * t
        : start * (1 - t ** 0.68);
      this.paint?.(this.progress);
      if (t < 1) this.frame = this.win.requestAnimationFrame(step);
      else {
        this.frame = undefined;
        if (!opening) this.dispose();
      }
    };
    step(began);
  }

  dispose() {
    this.endDrag?.();
    this.observer?.disconnect();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.button.classList.remove("llm-model-attached");
    this.button.removeAttribute("data-dark");
    this.button.style.removeProperty("--llm-gauge-scale");
    this.menu.classList.remove("llm-model-joined");
    this.svg.remove();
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
      Math.min(
        this.limit,
        preferredHeights.get(this.button) ?? MODEL_PICKER_DEFAULT_HEIGHT,
      );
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
          resize(initial + (this.below ? 1 : -1) * (e.clientY - clientY));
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
