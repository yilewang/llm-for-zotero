/**
 * The "Show 50 older chats · 6 more" row at the end of a history list (or
 * of one section of the window's list). Every history list draws the same
 * row: the panel's History menu, the Search history and past-chat popups,
 * the window's sidebar sections, and the side panel's History tab.
 */
import { HISTORY_PAGE_SIZE } from "./unifiedHistorySource";

type TranslateFn = (label: string) => string;

const HTML_NS = "http://www.w3.org/1999/xhtml";

export const HISTORY_SHOW_MORE_CLASS = "llm-history-show-more";

export function createHistoryShowMoreRow(
  doc: Document,
  params: {
    /** Chats past the shown ones (the list's HistoryPage.remaining). */
    remaining: number;
    /** Adds the next page; the list redraws itself, replacing this row. */
    onShowMore: () => void | Promise<void>;
    translate?: TranslateFn;
    /** The window sidebar section the row ends ("upstream", "codex"). */
    section?: string;
  },
): HTMLElement {
  const translate = params.translate || ((label: string) => label);
  const remaining = Math.max(0, Math.floor(params.remaining));
  const next = Math.min(HISTORY_PAGE_SIZE, remaining);
  // A <div role="button">, as the rows around it: Gecko buttons ignore the
  // lists' overflow and text styles.
  const row = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
  row.className = HISTORY_SHOW_MORE_CLASS;
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.dataset.remaining = String(remaining);
  if (params.section) row.dataset.historySection = params.section;
  const label = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  label.className = `${HISTORY_SHOW_MORE_CLASS}-label`;
  const rest = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  rest.className = `${HISTORY_SHOW_MORE_CLASS}-rest`;
  const showIdle = () => {
    row.removeAttribute("aria-busy");
    label.textContent =
      next === 1
        ? translate("Show 1 older chat")
        : translate("Show {count} older chats").replace(
            "{count}",
            String(next),
          );
    rest.textContent = translate("{count} more").replace(
      "{count}",
      remaining.toLocaleString(),
    );
  };
  showIdle();
  row.append(label, rest);
  let busy = false;
  const activate = (event: Event) => {
    // The lists' own click handlers (open a chat, close the menu) are for
    // their chat rows, not this one.
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    busy = true;
    row.setAttribute("aria-busy", "true");
    label.textContent = translate("Loading older chats…");
    rest.textContent = "";
    // A load that fails leaves the list as it was: the row can be tried
    // again.
    void Promise.resolve()
      .then(params.onShowMore)
      .catch(() => {
        busy = false;
        showIdle();
      });
  };
  row.addEventListener("click", activate);
  row.addEventListener("keydown", (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" || key === " ") activate(event);
  });
  return row;
}
