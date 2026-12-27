import {
  prefKey,
  readPositiveIntPref,
  writePref,
} from "../../utils/pluginPrefs";

/**
 * The chat area's height (with a one-line composer) that the user last
 * dragged to, in CSS pixels. One value for every sidebar chat panel on this
 * computer; it stays off multi-device sync, since screens differ.
 */
const SIDEBAR_CHAT_SHELL_HEIGHT_PREF = "sidebarChatShellHeight";

function parseCssPixels(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Drag on the sidebar's corner handle (`.llm-chat-shell-resize-handle`) to
 * change the chat area's height (stored in `--llm-chat-shell-height`). The
 * new height is the start height plus the pointer's vertical travel, within
 * the chat shell's computed min-height and max-height. The handle shows its
 * arc while the drag runs. The height is saved once, when the drag ends, and
 * every sidebar panel opens at (and follows) the saved height.
 */
export function installChatShellResizeBehavior(
  win: Window,
  root: HTMLElement,
): () => void {
  type ActiveDrag = {
    handle: HTMLElement;
    shell: HTMLElement;
    startScreenY: number;
    startHeight: number;
    minHeight: number;
    maxHeight: number;
    lastHeight: number;
    growth: number;
  };

  let activeDrag: ActiveDrag | null = null;

  const applySavedHeight = () => {
    const saved = readPositiveIntPref(SIDEBAR_CHAT_SHELL_HEIGHT_PREF);
    if (saved === null) return;
    root
      .querySelector<HTMLElement>("#llm-chat-shell")
      ?.style.setProperty("--llm-chat-shell-height", `${saved}px`);
  };

  const endDrag = () => {
    const drag = activeDrag;
    activeDrag = null;
    drag?.handle.classList.remove("llm-resize-handle-active");
    try {
      (drag?.handle as any)?.releaseCapture?.();
    } catch {
      // Gecko can throw if capture was already released by window teardown.
    }
    if (drag && drag.lastHeight !== drag.startHeight) {
      writePref(
        SIDEBAR_CHAT_SHELL_HEIGHT_PREF,
        Math.round(drag.lastHeight + drag.growth),
      );
    }
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const handle = (event.target as HTMLElement | null)?.closest?.(
      ".llm-chat-shell-resize-handle",
    ) as HTMLElement | null;
    if (!handle || !root.contains(handle)) return;
    const shell = root.querySelector("#llm-chat-shell") as HTMLElement | null;
    if (!shell) return;
    const panel = shell.closest<HTMLElement>(".llm-panel");
    const rect = shell.getBoundingClientRect();
    if (!rect.height) return;

    const computed = win.getComputedStyle(shell);
    // Min, max and `style.height` exclude padding and border when the shell is
    // content-box; the shell's rect includes them.
    const extra =
      computed?.boxSizing === "border-box"
        ? 0
        : (parseCssPixels(computed?.paddingTop) ?? 0) +
          (parseCssPixels(computed?.paddingBottom) ?? 0) +
          (parseCssPixels(computed?.borderTopWidth) ?? 0) +
          (parseCssPixels(computed?.borderBottomWidth) ?? 0);
    const startHeight = rect.height - extra;
    // As the hidden row's margin has it (--llm-hidden-row in zoteroPane.css).
    const row = panel?.querySelector<HTMLElement>(
      ':scope[data-shortcuts-hidden="true"] > .llm-shortcuts',
    );
    const hiddenRow = row
      ? -Number.parseFloat(win.getComputedStyle(row)?.marginTop ?? "") || 0
      : 0;
    activeDrag = {
      handle,
      shell,
      startScreenY: event.screenY,
      startHeight,
      minHeight: parseCssPixels(computed?.minHeight) ?? 0,
      maxHeight:
        parseCssPixels(computed?.maxHeight) ?? Number.POSITIVE_INFINITY,
      lastHeight: startHeight,
      // The shell is shorter by the composer's growth and by the open Task
      // progress block, and taller by a hidden shortcut row; the stored
      // height is the one without any of them, so the shell follows the
      // pointer.
      growth:
        (parseCssPixels(
          panel?.style.getPropertyValue("--llm-composer-growth"),
        ) ?? 0) +
        (parseCssPixels(
          panel?.style.getPropertyValue("--llm-task-strip-reach"),
        ) ?? 0) -
        hiddenRow,
    };
    handle.classList.add("llm-resize-handle-active");
    try {
      (handle as any).setCapture?.(true);
    } catch {
      // Window-level listeners still keep the drag active without capture.
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onMouseMove = (event: MouseEvent) => {
    const drag = activeDrag;
    if (!drag) return;
    const next = Math.min(
      drag.maxHeight,
      Math.max(
        drag.minHeight,
        drag.startHeight + (event.screenY - drag.startScreenY),
      ),
    );
    if (next !== drag.lastHeight) {
      drag.shell.style.setProperty(
        "--llm-chat-shell-height",
        `${Math.round((next + drag.growth) * 100) / 100}px`,
      );
      drag.lastHeight = next;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  applySavedHeight();
  // A drag in another panel (the library pane or a reader tab) moves this one.
  const prefs = typeof Zotero !== "undefined" ? Zotero.Prefs : undefined;
  const heightObserver = prefs?.registerObserver?.(
    prefKey(SIDEBAR_CHAT_SHELL_HEIGHT_PREF),
    applySavedHeight,
    true,
  );

  root.addEventListener("mousedown", onMouseDown, true);
  win.addEventListener("mousemove", onMouseMove, true);
  win.addEventListener("mouseup", endDrag, true);
  win.addEventListener("blur", endDrag);

  return () => {
    endDrag();
    if (heightObserver !== undefined)
      prefs?.unregisterObserver?.(heightObserver);
    root.removeEventListener("mousedown", onMouseDown, true);
    win.removeEventListener("mousemove", onMouseMove, true);
    win.removeEventListener("mouseup", endDrag, true);
    win.removeEventListener("blur", endDrag);
  };
}
