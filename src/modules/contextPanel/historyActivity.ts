import { HTML_NS } from "../../utils/domHelpers";
import { isRequestPending, subscribeRequestActivity } from "./state";
import { bindHoverCard, createHoverCard } from "./hoverCard";
import { getConversationOrigin } from "../../core/conversations/conversationOrigins";
import type { ConversationSystem } from "../../core/conversations/conversationSystems";

/** A transient view of the request owner, never persisted in history. */
export function createHistoryActivityIndicator(
  doc: Document,
  conversationKey: number,
  label: string,
): HTMLSpanElement {
  const indicator = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  indicator.className = "llm-history-activity";
  indicator.dataset.conversationKey = String(conversationKey);
  indicator.setAttribute("role", "img");
  indicator.setAttribute("aria-label", label);
  indicator.title = label;
  indicator.hidden = !isRequestPending(conversationKey);
  return indicator;
}

/** Update mounted indicators only; keep rows, selection, and scroll intact. */
export function observeHistoryActivity(root: Element): () => void {
  return subscribeRequestActivity((conversationKey) => {
    const indicators = Array.from(
      root.querySelectorAll(
        `.llm-history-activity[data-conversation-key="${conversationKey}"]`,
      ),
    ) as HTMLElement[];
    for (const indicator of indicators) {
      indicator.hidden = !isRequestPending(conversationKey);
    }
  });
}

/**
 * The small computer icon on a history row whose chat was last continued
 * on another computer, naming it on hover; null for chats continued here.
 */
export function createHistoryOriginIcon(
  doc: Document,
  entry: {
    system: ConversationSystem;
    conversationKey: number;
    lastActivityAt: number;
  },
  translate: (text: string) => string,
): HTMLSpanElement | null {
  const computerName = getConversationOrigin(
    entry.system,
    entry.conversationKey,
    entry.lastActivityAt,
  );
  if (!computerName) return null;
  const lead = translate("Last round:");
  const icon = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  icon.className = "llm-history-origin";
  icon.setAttribute("role", "img");
  // The hover card (bindHistoryOriginCard) names the computer; a title
  // would add a native tooltip on top of it.
  icon.setAttribute("aria-label", `${lead} ${computerName}`);
  icon.dataset.originLead = lead;
  icon.dataset.computerName = computerName;
  return icon;
}

/**
 * The card that names the computer when the pointer rests on a history
 * row's computer icon. `host` holds the rows; the card lives in
 * `container`, which is never emptied when the rows are drawn again.
 */
export function bindHistoryOriginCard(
  doc: Document,
  host: HTMLElement,
  container: HTMLElement,
): () => void {
  const card = createHoverCard(doc);
  card.classList.add("llm-history-origin-card");
  const icon = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  icon.className = "llm-history-origin-card-icon";
  const text = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  text.className = "llm-history-origin-card-text";
  const lead = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  lead.className = "llm-history-origin-card-lead";
  const name = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  text.append(lead, " ", name);
  card.append(icon, text);
  return bindHoverCard(doc, host, {
    card,
    container,
    anchorSelector: ".llm-history-origin",
    fill: (_card, anchor) => {
      lead.textContent = anchor.dataset.originLead || "";
      name.textContent = anchor.dataset.computerName || "";
    },
  });
}
