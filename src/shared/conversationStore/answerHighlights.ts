/** Answer highlights belong to a particular version of an assistant message.
 * Changes on two computers need not overwrite one another, or count as an
 * edit of the answer (which would bring a deleted turn back during sync).
 * Keep a removed ID and its revision, never the passage it used to mark.
 */
import {
  ZOTERO_HIGHLIGHT_COLORS,
  type ZoteroHighlightColorName,
} from "../zoteroHighlightColors";
export type HighlightColor = ZoteroHighlightColorName;
export const HIGHLIGHT_COLORS = Object.keys(
  ZOTERO_HIGHLIGHT_COLORS,
) as HighlightColor[];
export type AnswerPassage = { root: number; start: number; words: string };
export type ActiveHighlight = AnswerPassage & {
  id: string;
  rev: number;
  color: HighlightColor;
};
export type AnswerHighlight =
  | ActiveHighlight
  | { id: string; rev: number; removed: true };

export function isActiveHighlight(
  mark: AnswerHighlight,
): mark is ActiveHighlight {
  return "color" in mark;
}

function isHighlight(value: unknown): value is AnswerHighlight {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  if (
    typeof m.id !== "string" ||
    !/^[\w-]{1,80}$/.test(m.id) ||
    !Number.isSafeInteger(m.rev) ||
    Number(m.rev) < 1
  )
    return false;
  if (m.removed === true) return !("color" in m) && !("words" in m);
  return (
    HIGHLIGHT_COLORS.includes(m.color as HighlightColor) &&
    Number.isSafeInteger(m.root) &&
    Number(m.root) >= 0 &&
    Number.isSafeInteger(m.start) &&
    Number(m.start) >= 0 &&
    typeof m.words === "string" &&
    !!m.words
  );
}

export function readAnswerHighlights(
  value: unknown,
): AnswerHighlight[] | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(value) && value.length && value.every(isHighlight)
    ? value
    : undefined;
}

/** A removed ID is final, even if another computer recoloured it several
 * times offline. Marking the same words again creates a new ID. For edits
 * of the same kind, use the revision and break colour ties consistently. */
function supersedes(mark: AnswerHighlight, old: AnswerHighlight): boolean {
  if (isActiveHighlight(mark) !== isActiveHighlight(old))
    return !isActiveHighlight(mark);
  if (mark.rev !== old.rev) return mark.rev > old.rev;
  return (
    isActiveHighlight(mark) && isActiveHighlight(old) && mark.color > old.color
  );
}

export function mergeAnswerHighlights(
  left: readonly AnswerHighlight[],
  right: readonly AnswerHighlight[],
): AnswerHighlight[] {
  const byId = new Map<string, AnswerHighlight>();
  for (const list of [left, right]) {
    for (const mark of list) {
      const old = byId.get(mark.id);
      if (!old || supersedes(mark, old)) byId.set(mark.id, mark);
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
}
