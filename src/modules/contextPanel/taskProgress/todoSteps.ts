/**
 * The current question's steps as a to-do list: a mark and a label per step,
 * a finished step struck through, the running one with a spinning mark.
 * Shown under the strip's first line (`strip.ts`) and in the "To-do" card of
 * the Task progress list (`view.ts`).
 */
import { el } from "./outsideView";
import type { TaskProgressStep } from "./store";

const SVG_NS = "http://www.w3.org/2000/svg";

/** The tick of a finished step, drawn so it stays crisp at any text size. */
function tick(doc: Document): Element {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2 5.3 4.2 7.4 8 2.9");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

/** Build the list's host; `renderTaskTodoSteps` fills it. */
export function createTaskTodoList(doc: Document, label: string): HTMLElement {
  const list = el(doc, "div", "llm-task-todo");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", label);
  return list;
}

/** Fill the list; nothing is touched while the steps are the same. */
export function renderTaskTodoSteps(
  doc: Document,
  list: HTMLElement,
  steps: readonly TaskProgressStep[],
): void {
  const signature = JSON.stringify(
    steps.map((step) => [step.label, step.status, step.detail || ""]),
  );
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren(
    ...steps.map((step) => {
      const item = el(doc, "div", "llm-task-todo-step");
      item.setAttribute("role", "listitem");
      item.dataset.status = step.status;
      const mark = el(doc, "i", "llm-task-todo-mark");
      mark.setAttribute("aria-hidden", "true");
      if (step.status === "completed") mark.append(tick(doc));
      else if (
        step.status === "waiting_for_user" ||
        step.status === "blocked" ||
        step.status === "failed"
      )
        mark.textContent = "!";
      const text = el(doc, "span", "llm-task-todo-text");
      text.append(el(doc, "span", "llm-task-todo-label", step.label));
      if (step.detail)
        text.append(el(doc, "span", "llm-task-todo-detail", step.detail));
      item.append(mark, text);
      return item;
    }),
  );
}
