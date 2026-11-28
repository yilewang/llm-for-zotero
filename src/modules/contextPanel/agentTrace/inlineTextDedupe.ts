import { sanitizeText } from "../../../utils/textSanitization";

/**
 * The comparison keys of an activity list's streamed-text passages.
 *
 * A passage's key is its text sanitized, with each whitespace run collapsed to
 * one space, and trimmed (`normalizeInlineTextForDedupe`). The list compares
 * every arriving chunk with the passage it extends, and a new passage with
 * the passages already shown, so the keys are read once per chunk.
 *
 * Computing a key from the whole passage each time made a rebuild cost
 * chunks × passage length: a recorded 1,158-chunk answer took half a second
 * per rebuild, on every live repaint and again when the conversation opened.
 * This owner keeps each passage's collapsed text and extends it by the chunk
 * alone, and it updates the set of shown keys only when the set is read, so a
 * passage that grows by a thousand chunks enters the set once.
 */

/** The passage shape the index keys; the list's `inline_text` items. */
export type InlineTextPassage = { text: string };

type CollapsedText = {
  /** The passage text this collapsed form was computed from. */
  text: string;
  /** Sanitized, whitespace runs collapsed, not trimmed. */
  collapsed: string;
};

function collapseWhitespace(text: string): string {
  return sanitizeText(text).replace(/\s+/g, " ");
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export class InlineTextDedupeIndex {
  private readonly shownKeys = new Set<string>();
  /** The key each passage last put in `shownKeys`. */
  private readonly keyInSet = new Map<InlineTextPassage, string>();
  /** Passages whose text changed since their key was put in the set. */
  private readonly stale = new Set<InlineTextPassage>();
  private readonly collapsedByPassage = new WeakMap<
    InlineTextPassage,
    CollapsedText
  >();

  /** The passage's comparison key for its current text. */
  keyOf(passage: InlineTextPassage): string {
    return this.collapsedOf(passage).collapsed.trim();
  }

  /**
   * `passage.text` is now `previousText + chunk`: extends its key by the
   * chunk alone when the passage's key was computed from `previousText`.
   * `countsAsChange` false keeps the shown key as it is (a whitespace-only
   * chunk, which never changes a trimmed key).
   */
  noteAppended(
    passage: InlineTextPassage,
    previousText: string,
    chunk: string,
    countsAsChange = true,
  ): void {
    const known = this.collapsedByPassage.get(passage);
    if (
      known &&
      known.text === previousText &&
      chunk &&
      !isLowSurrogate(chunk.charCodeAt(0)) &&
      !isHighSurrogate(previousText.charCodeAt(previousText.length - 1))
    ) {
      let piece = collapseWhitespace(chunk);
      // A whitespace run across the join collapses to the one space.
      if (piece.startsWith(" ") && known.collapsed.endsWith(" "))
        piece = piece.slice(1);
      this.collapsedByPassage.set(passage, {
        text: passage.text,
        collapsed: known.collapsed + piece,
      });
    } else {
      this.collapsedByPassage.delete(passage);
    }
    if (countsAsChange) this.markChanged(passage);
  }

  /** `passage.text` was replaced by unrelated text. */
  noteReplaced(passage: InlineTextPassage): void {
    this.collapsedByPassage.delete(passage);
    this.markChanged(passage);
  }

  /** Shows a new passage: its key joins the shown keys. */
  add(passage: InlineTextPassage): void {
    this.sync();
    this.putInSet(passage);
  }

  /** The passage left the list: its key leaves the shown keys. */
  remove(passage: InlineTextPassage): void {
    this.sync();
    const key = this.keyInSet.get(passage);
    if (key !== undefined) this.shownKeys.delete(key);
    this.keyInSet.delete(passage);
  }

  /** Whether a shown passage has this key. */
  has(key: string): boolean {
    this.sync();
    return this.shownKeys.has(key);
  }

  /** A changed passage's key enters the set (again) when the set is read. */
  private markChanged(passage: InlineTextPassage): void {
    this.stale.add(passage);
  }

  private putInSet(passage: InlineTextPassage): void {
    const key = this.keyOf(passage);
    if (key) {
      this.shownKeys.add(key);
      this.keyInSet.set(passage, key);
    } else {
      this.keyInSet.delete(passage);
    }
  }

  private sync(): void {
    if (!this.stale.size) return;
    for (const passage of this.stale) {
      const previous = this.keyInSet.get(passage);
      if (previous !== undefined) this.shownKeys.delete(previous);
      this.putInSet(passage);
    }
    this.stale.clear();
  }

  private collapsedOf(passage: InlineTextPassage): CollapsedText {
    const known = this.collapsedByPassage.get(passage);
    if (known && known.text === passage.text) return known;
    const computed = {
      text: passage.text,
      collapsed: collapseWhitespace(passage.text),
    };
    this.collapsedByPassage.set(passage, computed);
    return computed;
  }
}
