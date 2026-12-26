/**
 * The Task progress button, bound to its chat panel by `panel.ts`.
 *
 * - In the sidebar header a click takes Task progress (the chip and the
 *   block above the chat box, `strip.ts`) off screen, or brings it back. It
 *   is pressed while Task progress is on screen.
 * - In the standalone window's title bar, left of Export, a click brings a
 *   removed chip back; with the chip there it opens or closes the Task
 *   progress list in the side panel, and is pressed while the list shows.
 *
 * It is out of the bar where Task progress never shows (WebChat, a note
 * chat, no conversation). While the agent works and its progress is not
 * shown beside it, the button is a ring that fills as papers are read
 * (`progress`).
 */
import { HTML_NS } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";

export type TaskProgressToggleState = {
  /** Task progress can show in this panel's conversation and mode. */
  applies: boolean;
  /** Task progress shows (the strip, or the side panel's list). */
  shown: boolean;
  /** Set while the agent works: the button is a ring filled this far. */
  progress?: { read: number; total: number } | null;
};

export function createTaskProgressToggleButton(
  doc: Document,
  className = "llm-standalone-title-action llm-standalone-icon-task-progress",
): HTMLButtonElement {
  const button = doc.createElementNS(HTML_NS, "button") as HTMLButtonElement;
  button.className = className;
  button.type = "button";
  applyTaskProgressToggleState(button, { applies: false, shown: false });
  return button;
}

/** Write only what changed: a repaint during an answer causes no mutation. */
export function applyTaskProgressToggleState(
  button: HTMLButtonElement,
  state: TaskProgressToggleState,
): void {
  const display = state.applies ? "" : "none";
  if (button.style.display !== display) button.style.display = display;
  const pressed = state.applies && state.shown;
  const pressedAttr = pressed ? "true" : "false";
  if (button.getAttribute("aria-pressed") !== pressedAttr)
    button.setAttribute("aria-pressed", pressedAttr);
  const progress = state.applies ? state.progress || null : null;
  const ring = progress
    ? String(
        Math.round(
          (Math.min(progress.read, progress.total) /
            Math.max(1, progress.total)) *
            1000,
        ) / 1000,
      )
    : null;
  if ((button.dataset.ring ?? null) !== ring) {
    if (ring === null) {
      delete button.dataset.ring;
      button.style.removeProperty("--llm-task-ring");
    } else {
      button.dataset.ring = ring;
      button.style.setProperty("--llm-task-ring", ring);
    }
  }
  const action = t(pressed ? "Hide task progress" : "Show task progress");
  const label = progress
    ? `${action} (${t("{read} of {total} papers read")
        .replace("{read}", String(progress.read))
        .replace("{total}", String(progress.total))})`
    : action;
  if (button.title !== label) button.title = label;
  if (button.getAttribute("aria-label") !== label)
    button.setAttribute("aria-label", label);
}
