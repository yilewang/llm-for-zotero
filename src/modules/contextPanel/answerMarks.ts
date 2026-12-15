import { createElement } from "../../utils/domHelpers";
import { fnv1a32 } from "../../utils/fnv1a";
import { t } from "../../utils/i18n";
import { appLogger } from "../../core/logging";
import { isEphemeralConversationKey } from "../../shared/conversationKeySpace";
import {
  readerRecords,
  removeReaderRecord,
  saveReaderRecord,
  type ReaderScope,
  type ReaderRecord,
} from "../../shared/conversationStore/readerRecords";

export function readerScope(panel: HTMLElement): ReaderScope | null {
  const key = Number(panel.dataset.itemId),
    library = Number(panel.dataset.libraryId);
  const system = panel.dataset.conversationSystem;
  return Number.isSafeInteger(key) &&
    key > 0 &&
    !isEphemeralConversationKey(key) &&
    Number.isSafeInteger(library) &&
    library > 0 &&
    system
    ? { key, library, system }
    : null;
}

const blocks =
  ".llm-assistant-answer, .llm-plan-document-content, .llm-agent-inline-text";
const highlight = "[data-llm-mark]";
type Anchor = NonNullable<ReaderRecord["anchor"]>;
type MarkChoice = {
  scope: ReaderScope;
  bubble: HTMLElement;
  record: ReaderRecord;
  removeId?: string;
};
function parent(node: Node) {
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

/** Store rendered offsets to distinguish repeated phrases. The exact selection
 * guards against an edited answer; its Markdown is the reusable quotation. */
export function captureAnswerMark(
  panel: HTMLElement,
  bubble: HTMLElement,
  markdown: string,
): MarkChoice | null {
  const scope = readerScope(panel);
  const wrapper = bubble.closest<HTMLElement>(".llm-message-wrapper.assistant");
  const timestamp = Number(wrapper?.dataset.messageTimestamp);
  const selection = bubble.ownerDocument.defaultView?.getSelection();
  if (
    !scope ||
    !wrapper ||
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    !selection?.rangeCount ||
    selection.isCollapsed
  )
    return null;
  const range = selection.getRangeAt(0).cloneRange();
  const end = selection.getRangeAt(selection.rangeCount - 1);
  range.setEnd(end.endContainer, end.endOffset);
  if (
    !bubble.contains(range.startContainer) ||
    !bubble.contains(range.endContainer)
  )
    return null;
  const roots = Array.from(bubble.querySelectorAll(blocks)) as HTMLElement[];
  const root = roots.findIndex(
    (el) =>
      el.contains(range.startContainer) && el.contains(range.endContainer),
  );
  const base = roots[root] || bubble;
  const prefix = bubble.ownerDocument.createRange();
  prefix.selectNodeContents(base);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  const selected = range.toString();
  if (!selected.trim()) return null;
  const first = parent(range.startContainer)?.closest<HTMLElement>(highlight);
  const last = parent(range.endContainer)?.closest<HTMLElement>(highlight);
  const removeId =
    first?.dataset.llmMark?.startsWith("mark-" + timestamp + "-") &&
    first.dataset.llmMark === last?.dataset.llmMark
      ? first.dataset.llmMark
      : undefined;
  const id = ["mark", timestamp, root, start, fnv1a32(selected)].join("-");
  return {
    scope,
    bubble,
    record: {
      id,
      timestamp,
      text: markdown,
      anchor: { root, start, selected },
    },
    removeId,
  };
}

function clearDecorations(bubble: HTMLElement) {
  const parents = new Set<Node>();
  bubble.querySelectorAll<HTMLElement>(highlight).forEach((node) => {
    if (node.matches("mark.llm-answer-mark")) {
      if (node.parentNode) parents.add(node.parentNode);
      node.replaceWith(...(Array.from(node.childNodes) as Node[]));
    } else {
      delete node.dataset.llmMark;
      node.classList.remove("llm-answer-mark");
    }
  });
  for (const node of parents) node.normalize();
}

function paint(bubble: HTMLElement, id: string, anchor: Anchor) {
  const root =
    anchor.root < 0
      ? bubble
      : bubble.querySelectorAll<HTMLElement>(blocks)[anchor.root];
  if (!root) return;
  const full = root.textContent || "";
  const { selected } = anchor;
  let { start } = anchor;
  if (full.slice(start, start + selected.length) !== selected) {
    // A preceding edit shifted the sentence. Relocate only an unambiguous match.
    start = full.indexOf(selected);
    if (start === -1 || full.lastIndexOf(selected) !== start) return;
  }
  const end = start + selected.length;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const pieces: Array<{ node: Text; from: number; to: number }> = [];
  let offset = 0;
  for (
    let next = walker.nextNode();
    next && offset < end;
    next = walker.nextNode()
  ) {
    const node = next as Text;
    const from = Math.max(0, start - offset),
      to = Math.min(node.length, end - offset);
    if (to > from) pieces.push({ node, from, to });
    offset += node.length;
  }
  for (const { node, from, to } of pieces) {
    if (
      node.parentElement?.closest("button, svg, script, style, [data-llm-mark]")
    )
      continue;
    // Leave KaTeX/MathML's internal layout and its source annotation alone.
    const formula = node.parentElement?.closest<HTMLElement>(".katex");
    if (formula) {
      formula.classList.add("llm-answer-mark");
      formula.dataset.llmMark = id;
      continue;
    }
    if (!node.data.slice(from, to).trim()) continue;
    const marked = createElement(doc, "mark", "llm-answer-mark", {
      title: t("Select the highlighted text to remove the highlight"),
    });
    marked.dataset.llmMark = id;
    if (to < node.length) node.splitText(to);
    const part = from > 0 ? node.splitText(from) : node;
    part.replaceWith(marked);
    marked.append(part);
  }
}

const draws = new WeakMap<HTMLElement, number>();
export async function restoreAnswerMarks(
  panel: HTMLElement,
  bubble: HTMLElement,
  timestamp: number,
) {
  const scope = readerScope(panel);
  if (!scope || !timestamp) return;
  const draw = (draws.get(bubble) || 0) + 1;
  draws.set(bubble, draw);
  try {
    const rows = await readerRecords(scope);
    const active = readerScope(panel);
    if (
      !bubble.isConnected ||
      !panel.contains(bubble) ||
      active?.key !== scope.key ||
      active.system !== scope.system ||
      active.library !== scope.library ||
      draws.get(bubble) !== draw
    )
      return;
    if (bubble.querySelector(highlight)) clearDecorations(bubble);
    for (const row of rows)
      if (row.timestamp === timestamp && row.anchor)
        paint(bubble, row.id, row.anchor);
  } catch (error) {
    appLogger.warn("Could not display saved highlights", error);
  }
}

export async function applyAnswerMark(panel: HTMLElement, choice: MarkChoice) {
  const { scope, bubble, record, removeId } = choice;
  const active = readerScope(panel);
  if (
    !panel.contains(bubble) ||
    active?.key !== scope.key ||
    active.system !== scope.system ||
    active.library !== scope.library
  )
    throw new Error("Conversation changed");
  if (removeId) await removeReaderRecord(scope, removeId);
  else await saveReaderRecord(scope, record);
  if (
    bubble.contains(
      panel.ownerDocument.defaultView?.getSelection()?.anchorNode || null,
    )
  ) {
    panel.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  }
  await restoreAnswerMarks(panel, bubble, record.timestamp);
}
