import { changeAnswerHighlight } from "../../shared/conversationStore/answerHighlightStore";
import { isConversationSystem } from "../../core/conversations/conversationSystems";
import { isEphemeralConversationKey } from "../../shared/conversationKeySpace";
import {
  isActiveHighlight,
  type AnswerHighlight,
  type AnswerPassage,
  type HighlightColor,
} from "../../shared/conversationStore/answerHighlights";
import { ZOTERO_HIGHLIGHT_COLORS } from "../../shared/zoteroHighlightColors";
import { wrapAnswerPassages } from "./answerQuoteHighlight";
import { drawnMessageRecords, snapshotDrawnInput } from "./drawnMessageInputs";

function readerScope(panel: HTMLElement) {
  const key = Number(panel.dataset.itemId);
  const library = Number(panel.dataset.libraryId);
  const system = panel.dataset.conversationSystem;
  return Number.isSafeInteger(key) &&
    key > 0 &&
    !isEphemeralConversationKey(key) &&
    Number.isSafeInteger(library) &&
    library > 0 &&
    isConversationSystem(system)
    ? { key, library, system }
    : null;
}

export function captureAnswerMark(
  panel: HTMLElement,
  bubble: HTMLElement,
  passage?: AnswerPassage,
) {
  const scope = readerScope(panel);
  const wrapper = bubble.closest<HTMLElement>(".llm-message-wrapper.assistant");
  if (!scope || !wrapper || !passage) return null;
  const message = drawnMessageRecords.get(wrapper)?.message;
  if (
    !message ||
    message.role !== "assistant" ||
    message.streaming ||
    message.compactMarker ||
    !message.timestamp
  )
    return null;
  const end = passage.start + passage.words.length;
  const active = message.answerHighlights?.filter(isActiveHighlight) || [];
  const existing = active.find(
    (mark) =>
      mark.root === passage.root &&
      passage.start >= mark.start &&
      end <= mark.start + mark.words.length,
  );
  return {
    scope,
    bubble,
    wrapper,
    message,
    passage,
    existing,
    text: message.text,
    timestamp: message.timestamp,
  };
}

/** The chat renderer only calls this on a newly drawn, marked answer. A
 * change in the selection popup updates just its own mounted bubble. */
export function paintAnswerMarks(
  bubble: HTMLElement,
  marks: AnswerHighlight[],
) {
  const active = marks.filter(isActiveHighlight);
  if (!active.length) return;
  wrapAnswerPassages(bubble, active, (element, mark) => {
    element.dataset.llmMark = mark.id;
    element.dataset.llmColor = mark.color;
    element.style.setProperty(
      "--llm-mark-color",
      ZOTERO_HIGHLIGHT_COLORS[mark.color],
    );
  });
}

function clearAnswerMarks(bubble: HTMLElement) {
  const parents = new Set<Node>();
  bubble
    .querySelectorAll<HTMLElement>(".llm-answer-mark[data-llm-mark]")
    .forEach((node) => {
      if (node.localName === "mark") {
        const parent = node.parentNode;
        if (!parent) return;
        parents.add(parent);
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        node.remove();
      } else {
        // Formula and citation nodes have their own event handlers.
        delete node.dataset.llmMark;
        delete node.dataset.llmColor;
        node.style.removeProperty("--llm-mark-color");
        node.classList.remove("llm-answer-mark");
      }
    });
  for (const parent of parents) parent.normalize();
}

export async function applyAnswerMark(
  panel: HTMLElement,
  choice: NonNullable<ReturnType<typeof captureAnswerMark>>,
  color?: HighlightColor,
) {
  const {
    scope,
    bubble,
    wrapper,
    message,
    passage,
    existing,
    text,
    timestamp,
  } = choice;
  const current = readerScope(panel);
  if (
    !panel.contains(bubble) ||
    current?.key !== scope.key ||
    current.library !== scope.library ||
    current.system !== scope.system ||
    drawnMessageRecords.get(wrapper)?.message !== message ||
    message.text !== text ||
    message.timestamp !== timestamp ||
    message.streaming ||
    (!existing && !color)
  )
    throw new Error("Selection changed");

  const selection = bubble.ownerDocument.defaultView?.getSelection();
  if (selection?.anchorNode && bubble.contains(selection.anchorNode))
    selection.removeAllRanges();
  if (color && existing?.color === color) return;
  const update = await changeAnswerHighlight({
    conversationKey: scope.key,
    system: scope.system,
    libraryID: scope.library,
    message: { id: message.id, syncId: message.syncId, text, timestamp },
    change: existing ? { id: existing.id, color } : { passage, color: color! },
  });

  if (message.text !== text || message.timestamp !== timestamp) return;
  message.answerHighlights = update.highlights;
  const record = drawnMessageRecords.get(wrapper);
  if (!panel.contains(bubble) || record?.message !== message) return;
  clearAnswerMarks(bubble);
  paintAnswerMarks(bubble, update.highlights);
  // Keep this wrapper reusable without acknowledging unrelated changes.
  if (record.content && typeof record.content === "object") {
    Object.assign(record.content, {
      answerHighlights: snapshotDrawnInput(update.highlights),
    });
  }
}
