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
  const event = new active.KeyboardEvent("", { key, code: key, ...init });
  typer.keydown(event);
  typer.keyup(event);
  return active;
}

export const pressRealEscape = () => pressRealKey("Escape", { keyCode: 27 });

/** The document that has the keyboard focus right now. */
export function focusedDocument(): Document | null {
  return (globalThis as any).Services.focus.focusedWindow?.document || null;
}
