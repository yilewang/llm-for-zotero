/**
 * The buttons in the shortcut row, and editing them in place.
 *
 * Holding a button makes the whole row shake, each button with an × to
 * remove it, as apps do on the classic iPhone home screen. The same press can
 * go on to drag the button to another place. While the row shakes, a click
 * edits a button instead of sending it. Done, Escape or a click anywhere else
 * ends it. What a button holds, and where that is saved, belongs to
 * shortcuts.ts.
 */
import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";

/** How long a press must last to start editing. */
const HOLD_MS = 350;
/** A pointer that has moved this far is dragging, not clicking or holding. */
const DRAG_PX = 5;
/** Near an end of the line, a dragged button scrolls it. */
const EDGE_SCROLL_PX = 30;
/** How long the shake takes to build up, and to die away. */
const SHAKE_IN_MS = 450;
const SHAKE_OUT_MS = 220;
const REMOVE_MS = 160;
/** How far the ends of a button travel as it shakes. */
const SHAKE_PX = 0.75;
const SLIDE = { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" };
const SVG_NS = "http://www.w3.org/2000/svg";

export type RowShortcut = { id: string; label: string; usable: boolean };

export type ShortcutRowActions = {
  use: (id: string) => void;
  edit: (id: string) => void;
  remove: (id: string) => void;
  add: () => void;
  reorder: (ids: string[]) => void;
  /** A right click on a button, or on an empty row's Add button (null). */
  openMenu: (event: MouseEvent, id: string | null) => void;
  editingChanged: (editing: boolean) => void;
};

type Press = {
  chip: HTMLButtonElement;
  pointerId: number;
  /** Where the press began, and where the pointer is now. */
  startX: number;
  startY: number;
  x: number;
  moved: boolean;
  timer: number;
  /** Set once the button is lifted. */
  drag: Drag | null;
};

type Drag = {
  /** The pointer's x with the button in its own place. */
  originX: number;
  chips: HTMLButtonElement[];
  boxes: Array<{ x: number; width: number }>;
  gap: number;
  startScroll: number;
  from: number;
  to: number;
  frame: number;
};

const middle = (node: Element) => {
  const box = node.getBoundingClientRect();
  return box.left + box.width / 2;
};

export function createShortcutRowView(
  row: HTMLElement,
  actions: ShortcutRowActions,
) {
  const doc = row.ownerDocument;
  const win = doc.defaultView as Window & typeof globalThis;
  const line = row.querySelector<HTMLElement>(".llm-shortcut-line")!;
  const reducedMotion = win.matchMedia("(prefers-reduced-motion: reduce)")!;

  let shortcuts: RowShortcut[] = [];
  let canAdd = false;
  let editing = false;
  let press: Press | null = null;
  let ignoreClick = false;
  let calmTimer = 0;
  let made = 0;
  let chips = new Map<string, HTMLButtonElement>();
  /** How much each button shakes, from 0 to 1, on its way to `to`. */
  const shakes = new WeakMap<HTMLElement, { now: number; to: number }>();

  const makeButton = (className: string) =>
    createElement(doc, "button", `llm-shortcut-btn ${className}`, {
      type: "button",
    });
  const addButton = makeButton("llm-shortcut-add");
  addButton.addEventListener("click", () => actions.add());
  const doneButton = makeButton("llm-shortcut-done");
  doneButton.textContent = t("Done");
  doneButton.addEventListener("click", () => setEditing(false));

  function makeChip(id: string): HTMLButtonElement {
    const chip = makeButton("llm-shortcut-chip");
    chip.dataset.shortcutId = id;
    const remove = createElement(doc, "span", "llm-shortcut-remove");
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 9 9");
    const cross = doc.createElementNS(SVG_NS, "path");
    cross.setAttribute("d", "M1.3 1.3l6.4 6.4M7.7 1.3L1.3 7.7");
    svg.append(cross);
    remove.append(svg);
    chip.append(createElement(doc, "span", "llm-shortcut-label"), remove);
    // Each button shakes at its own pace about its own point, so no two move
    // together. These steps spread evenly and never match for neighbours.
    made += 1;
    const pace = (made * 0.618) % 1;
    const point = (made * 0.382) % 1;
    chip.style.setProperty("--llm-shake-time", `${165 + pace * 45}ms`);
    chip.style.setProperty("--llm-shake-delay", `${pace * -400}ms`);
    chip.style.setProperty("--llm-shake-point", `${35 + point * 30}%`);
    return chip;
  }

  function setShake(chip: HTMLElement, to: number, duration: number): void {
    const from = shakes.get(chip)?.now ?? 0;
    if ((shakes.get(chip)?.to ?? 0) === to) return;
    const shake = { now: from, to };
    shakes.set(chip, shake);
    const start = win.performance.now();
    const step = () => {
      if (shakes.get(chip) !== shake) return;
      const left = 1 - Math.min(1, (win.performance.now() - start) / duration);
      shake.now = to + (from - to) * left * left;
      chip.style.setProperty("--llm-shake", shake.now.toFixed(3));
      if (left) win.requestAnimationFrame(step);
    };
    step();
  }

  function slide(node: HTMLElement, fromMiddle: number): void {
    const distance = fromMiddle - middle(node);
    if (reducedMotion.matches || Math.abs(distance) < 1.5) return;
    node.animate(
      [{ translate: `${distance}px 0` }, { translate: "0 0" }],
      SLIDE,
    );
  }

  /**
   * Brings the row up to date. Buttons keep their elements, so the shake
   * never starts over, and one that changes place slides there.
   */
  function render(held?: HTMLElement): void {
    const before = new Map<HTMLElement, number>();
    for (const chip of chips.values())
      if (chip.isConnected) before.set(chip, middle(chip));
    const focused = doc.activeElement as HTMLElement | null;

    const next = new Map<string, HTMLButtonElement>();
    for (const shortcut of shortcuts) {
      const chip = chips.get(shortcut.id) ?? makeChip(shortcut.id);
      const [label, remove] = Array.from(chip.children) as HTMLElement[];
      label.textContent = shortcut.label;
      remove.title = t("Remove {label}").replace("{label}", shortcut.label);
      chip.disabled = !editing && !shortcut.usable;
      next.set(shortcut.id, chip);
    }
    for (const [id, chip] of chips) if (!next.has(id)) chip.remove();
    chips = next;

    const nodes: HTMLElement[] = [...chips.values()];
    const showAdd = canAdd && (editing || !shortcuts.length);
    if (showAdd) {
      addButton.textContent = `+ ${t(shortcuts.length ? "Add" : "Add shortcut")}`;
      nodes.push(addButton);
    } else addButton.remove();
    if (!editing) doneButton.remove();
    else if (!doneButton.isConnected) row.append(doneButton);
    nodes.forEach((node, index) => {
      if (line.children[index] !== node)
        line.insertBefore(node, line.children[index] ?? null);
    });
    if (focused && row.contains(focused) && doc.activeElement !== focused)
      focused.focus({ preventScroll: true });

    row.classList.toggle("is-editing", editing);
    if (editing)
      row.style.setProperty(
        "--llm-shortcut-tools",
        `${addButton.offsetWidth + doneButton.offsetWidth + 16}px`,
      );
    for (const chip of chips.values()) {
      setShake(chip, Number(editing), editing ? SHAKE_IN_MS : SHAKE_OUT_MS);
      chip.style.transform = "";
      chip.style.translate = "";
      if (chip.offsetWidth)
        chip.style.setProperty(
          "--llm-shake-angle",
          `${((SHAKE_PX * 2) / chip.offsetWidth).toFixed(4)}rad`,
        );
    }
    for (const [chip, was] of before)
      if (chip !== held && chip.isConnected) slide(chip, was);
  }

  function onPressOutside(event: Event): void {
    const target = event.target as Element | null;
    if (!row.isConnected) setEditing(false);
    else if (
      !target?.closest?.(
        ".llm-shortcut-menu, .llm-shortcut-note, .llm-modal-overlay",
      ) &&
      !(target && line !== target && row !== target && row.contains(target))
    )
      setEditing(false);
  }

  function onEscape(event: KeyboardEvent): void {
    // A menu or a dialog over the row closes first.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (doc.querySelector(".llm-modal-overlay")) return;
    event.preventDefault();
    event.stopPropagation();
    if (press?.drag) endPress(false);
    else setEditing(false);
  }

  function setEditing(on: boolean, held?: HTMLElement): void {
    if (editing === on) return;
    if (!on) endPress(false);
    editing = on;
    win.clearTimeout(calmTimer);
    row.classList.toggle("is-calming", !on);
    if (on) {
      win.addEventListener("pointerdown", onPressOutside, true);
      doc.addEventListener("keydown", onEscape, true);
    } else {
      calmTimer = win.setTimeout(
        () => row.classList.remove("is-calming"),
        SHAKE_OUT_MS + 20,
      );
      win.removeEventListener("pointerdown", onPressOutside, true);
      doc.removeEventListener("keydown", onEscape, true);
    }
    render(held);
    actions.editingChanged(on);
  }

  function lift(): void {
    if (!press || press.drag) return;
    const { chip } = press;
    win.clearTimeout(press.timer);
    chip.classList.remove("is-pressed");
    let originX = press.startX;
    if (!editing) {
      const was = chip.offsetLeft;
      setEditing(true, chip);
      // The button stays under the pointer if the row makes room for more.
      originX += chip.offsetLeft - was;
    }
    const all = [...chips.values()];
    const boxes = all.map((node) => ({
      x: node.offsetLeft,
      width: node.offsetWidth,
    }));
    const from = all.indexOf(chip);
    press.drag = {
      originX,
      chips: all,
      boxes,
      gap: boxes.length > 1 ? boxes[1].x - boxes[0].x - boxes[0].width : 0,
      startScroll: line.scrollLeft,
      from,
      to: from,
      frame: 0,
    };
    chip.setPointerCapture(press.pointerId);
    row.classList.add("is-dragging");
    chip.classList.add("is-lifted");
    setShake(chip, 0, 150);
    placeDragged();
    scrollAtEdge();
  }

  function placeDragged(): void {
    const drag = press?.drag;
    if (!press || !drag) return;
    const { boxes, from, gap } = drag;
    const own = boxes[from];
    const last = boxes[boxes.length - 1];
    const x = Math.max(
      boxes[0].x - own.x - 4,
      Math.min(
        last.x + last.width - own.x - own.width + 8,
        press.x - drag.originX + line.scrollLeft - drag.startScroll,
      ),
    );
    const left = own.x + x;
    const right = left + own.width;
    // Another button gives way once the lifted one covers half of it.
    if (press.moved)
      drag.to = boxes.filter(
        (box, index) =>
          index !== from &&
          box.x + box.width / 2 < (index < from ? left : right),
      ).length;
    // `translate` comes before the lifted button's scale, so it follows the
    // pointer exactly; it also raises the button a little.
    drag.chips[from].style.translate = `${x}px -2px`;
    drag.chips.forEach((chip, index) => {
      let shift = 0;
      if (index > from && index <= drag.to) shift = -(own.width + gap);
      else if (index < from && index >= drag.to) shift = own.width + gap;
      chip.style.transform = shift ? `translateX(${shift}px)` : "";
    });
  }

  function scrollAtEdge(): void {
    const drag = press?.drag;
    if (!press || !drag) return;
    const box = line.getBoundingClientRect();
    const step =
      press.x > box.right - EDGE_SCROLL_PX
        ? 4
        : press.x < box.left + EDGE_SCROLL_PX
          ? -4
          : 0;
    if (step && press.moved) {
      line.scrollLeft += step;
      placeDragged();
    }
    drag.frame = win.requestAnimationFrame(scrollAtEdge);
  }

  function endPress(keep: boolean): void {
    if (!press) return;
    const { chip, drag, timer } = press;
    press = null;
    win.clearTimeout(timer);
    win.removeEventListener("pointermove", onPointerMove);
    win.removeEventListener("pointerup", onPointerUp);
    win.removeEventListener("pointercancel", onPointerCancel);
    chip.classList.remove("is-pressed");
    if (!drag) return;
    win.cancelAnimationFrame(drag.frame);
    // The click that follows the release belongs to the drag.
    ignoreClick = true;
    win.setTimeout(() => (ignoreClick = false), 60);
    const moved = keep && drag.to !== drag.from;
    if (moved) {
      const [shortcut] = shortcuts.splice(drag.from, 1);
      shortcuts.splice(drag.to, 0, shortcut);
    }
    // Each button slides home from where it is seen now.
    const seen = drag.chips.map((node) => [node, middle(node)] as const);
    row.classList.remove("is-dragging");
    chip.classList.remove("is-lifted");
    render(chip);
    for (const [node, was] of seen) {
      for (const animation of node.getAnimations())
        if (!("animationName" in animation)) animation.cancel();
      if (node.isConnected) slide(node, was);
    }
    if (moved) actions.reorder(shortcuts.map(({ id }) => id));
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== press?.pointerId) return;
    press.x = event.clientX;
    if (
      Math.hypot(event.clientX - press.startX, event.clientY - press.startY) >
      DRAG_PX
    )
      press.moved = true;
    if (press.drag) placeDragged();
    else if (press.moved) {
      if (editing) lift();
      // Moving off before the hold is over is not a hold.
      else endPress(false);
    }
  }
  function onPointerUp(event: PointerEvent): void {
    if (event.pointerId === press?.pointerId) endPress(true);
  }
  function onPointerCancel(event: PointerEvent): void {
    if (event.pointerId === press?.pointerId) endPress(false);
  }

  const chipAt = (target: EventTarget | null) =>
    (target as Element | null)?.closest?.<HTMLButtonElement>(
      ".llm-shortcut-chip",
    ) ?? null;
  const isRemove = (target: EventTarget | null) =>
    Boolean((target as Element | null)?.closest?.(".llm-shortcut-remove"));

  function remove(chip: HTMLButtonElement): void {
    const id = chip.dataset.shortcutId!;
    if (reducedMotion.matches) {
      actions.remove(id);
      return;
    }
    chip.animate([{ scale: 1 }, { scale: 0.6, opacity: 0 }], {
      duration: REMOVE_MS,
      easing: "ease-in",
      fill: "forwards",
    });
    win.setTimeout(() => {
      // Unless the row changed to another chat's meanwhile.
      if (chips.get(id) === chip) actions.remove(id);
    }, REMOVE_MS);
  }

  line.addEventListener("pointerdown", (event) => {
    const chip = chipAt(event.target);
    if (!chip || event.button || press || (editing && isRemove(event.target)))
      return;
    press = {
      chip,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      moved: false,
      timer: 0,
      drag: null,
    };
    if (!editing) {
      chip.classList.add("is-pressed");
      press.timer = win.setTimeout(lift, HOLD_MS);
    }
    win.addEventListener("pointermove", onPointerMove);
    win.addEventListener("pointerup", onPointerUp);
    win.addEventListener("pointercancel", onPointerCancel);
  });

  line.addEventListener("click", (event) => {
    const chip = chipAt(event.target);
    if (!chip || ignoreClick) return;
    const id = chip.dataset.shortcutId!;
    if (!editing) actions.use(id);
    else if (isRemove(event.target)) remove(chip);
    else actions.edit(id);
  });

  line.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (press?.drag) return;
    // Control-click on a Mac: the press opens the menu instead.
    endPress(false);
    actions.openMenu(event, chipAt(event.target)?.dataset.shortcutId ?? null);
  });

  line.addEventListener("keydown", (event) => {
    const chip = chipAt(event.target);
    if (!chip) return;
    const index = shortcuts.findIndex(
      ({ id }) => id === chip.dataset.shortcutId,
    );
    if (editing && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      const next = shortcuts[index + 1] ?? shortcuts[index - 1];
      (chips.get(next?.id ?? "") ?? addButton).focus();
      remove(chip);
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || !event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const to = index + step;
    if (to < 0 || to >= shortcuts.length) return;
    const [shortcut] = shortcuts.splice(index, 1);
    shortcuts.splice(to, 0, shortcut);
    render();
    chip.scrollIntoView({ block: "nearest", inline: "nearest" });
    actions.reorder(shortcuts.map(({ id }) => id));
  });

  return {
    draw(next: RowShortcut[], addable: boolean): void {
      endPress(false);
      shortcuts = [...next];
      canAdd = addable;
      render();
    },
    setEditing: (on: boolean) => setEditing(on),
    isEditing: () => editing,
    showEnd(): void {
      line.scrollLeft = line.scrollWidth;
    },
  };
}

export type ShortcutRowView = ReturnType<typeof createShortcutRowView>;
