/**
 * Presses a key the way the system does: it goes to whatever has the focus in
 * the window that is active, not to an element the test picks. A test that
 * dispatches a key event on a chosen element cannot notice that the real key
 * would have gone somewhere else.
 */
export function pressRealKey(
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
): Window {
  const { classes, interfaces } = (globalThis as any).Components;
  const active = (globalThis as any).Services.focus.activeWindow;
  if (!active) throw new Error("no Zotero window is active");
  const typer = classes["@mozilla.org/text-input-processor;1"].createInstance(
    interfaces.nsITextInputProcessor,
  );
  if (!typer.beginInputTransactionForTests(active)) {
    throw new Error("the active window does not take keys");
  }
  // A held modifier is a key of its own: the system presses it first.
  const held = (
    [
      ["metaKey", "Meta", "MetaLeft"],
      ["ctrlKey", "Control", "ControlLeft"],
      ["shiftKey", "Shift", "ShiftLeft"],
      ["altKey", "Alt", "AltLeft"],
    ] as const
  )
    .filter(([flag]) => init[flag])
    .map(([, name, code]) => new active.KeyboardEvent("", { key: name, code }));
  const event = new active.KeyboardEvent("", { key, code: key, ...init });
  for (const modifier of held) typer.keydown(modifier);
  typer.keydown(event);
  typer.keyup(event);
  for (const modifier of held.reverse()) typer.keyup(modifier);
  return active;
}

export const pressRealEscape = () => pressRealKey("Escape", { keyCode: 27 });

/** The document that has the keyboard focus right now. */
export function focusedDocument(): Document | null {
  return (globalThis as any).Services.focus.focusedWindow?.document || null;
}

/**
 * Presses and lets go of the mouse on an element the way the system does, so
 * the keyboard moves (or does not move) as it would for a person's click.
 */
export function clickWithRealMouse(el: Element): void {
  const win = el.ownerDocument!.defaultView as any;
  const box = el.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  win.windowUtils.sendMouseEvent("mousedown", x, y, 0, 1, 0);
  win.windowUtils.sendMouseEvent("mouseup", x, y, 0, 1, 0);
}
