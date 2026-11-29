/**
 * Composer context handed from one panel's composer to another's: what the
 * main chat's "/btw" sends to the new side chat with its question.
 *
 * A handoff holds every context the next send would carry: papers, other
 * references, folders, tags, attached past chats, images, files and selected
 * text. The sending panel reads it (readComposerContextHandoff) and then
 * clears its composer as a normal send does; the receiving panel adds it to
 * its own composer (addComposerContextHandoff) and sends.
 *
 * Owners are as in composeContextStore: `itemId` keys the papers, refs,
 * images and files; `textKey` (the text-context conversation key) keys the
 * selected texts.
 */
import type {
  AttachedConversationRef,
  ChatAttachment,
  CollectionContextRef,
  OtherContextRef,
  PaperContextRef,
  SelectedTextContext,
  TagContextRef,
} from "../types";
import { paperKey } from "../../../shared/paperKey";
import { composeContextStore } from "./composeContextStore";

export type ComposerContextHandoff = {
  papers: PaperContextRef[];
  otherRefs: OtherContextRef[];
  collections: CollectionContextRef[];
  tags: TagContextRef[];
  attachedConversations: AttachedConversationRef[];
  images: string[];
  files: ChatAttachment[];
  selectedTexts: SelectedTextContext[];
};

export type ComposerContextOwner = { itemId: number; textKey: number };

type ListSlotName = Exclude<keyof ComposerContextHandoff, "selectedTexts">;

/** How two entries of one list are told apart, for dropping duplicates. */
const ENTRY_KEYS: {
  [K in keyof ComposerContextHandoff]: (
    entry: ComposerContextHandoff[K][number],
  ) => string;
} = {
  papers: (paper) => paperKey(paper),
  otherRefs: (ref) => String(ref.contextItemId),
  collections: (collection) =>
    `${collection.libraryID}:${collection.collectionId}`,
  tags: (tag) =>
    `${tag.libraryID}:${tag.scope || ""}:${tag.normalizedName || tag.name}`,
  attachedConversations: (ref) => `${ref.system}:${ref.conversationKey}`,
  images: (image) => image,
  files: (file) => file.id,
  selectedTexts: (context) => `${context.source}:${context.text}`,
};

const LIST_SLOTS: readonly ListSlotName[] = [
  "papers",
  "otherRefs",
  "collections",
  "tags",
  "attachedConversations",
  "images",
  "files",
];

/** A copy of what `owner`'s composer would send now. */
export function readComposerContextHandoff(
  owner: ComposerContextOwner,
): ComposerContextHandoff {
  return {
    papers: composeContextStore.papers.list(owner.itemId).map(clone),
    otherRefs: composeContextStore.otherRefs.list(owner.itemId).map(clone),
    collections: composeContextStore.collections.list(owner.itemId).map(clone),
    tags: composeContextStore.tags.list(owner.itemId).map(clone),
    attachedConversations: composeContextStore.attachedConversations
      .list(owner.itemId)
      .map(clone),
    images: [...composeContextStore.images.list(owner.itemId)],
    files: composeContextStore.files.list(owner.itemId).map(clone),
    selectedTexts: composeContextStore.selectedTexts
      .list(owner.textKey)
      .map(clone),
  };
}

/**
 * Adds the handoff to `owner`'s composer, after what it already holds; an
 * entry it already holds is not added twice.
 */
export function addComposerContextHandoff(
  owner: ComposerContextOwner,
  handoff: ComposerContextHandoff,
): void {
  for (const name of LIST_SLOTS) {
    const slot = composeContextStore[name] as {
      list(ownerId: number): unknown[];
      replace(ownerId: number, entries: unknown[]): void;
    };
    const merged = mergeEntries(
      slot.list(owner.itemId),
      handoff[name] as unknown[],
      ENTRY_KEYS[name] as (entry: unknown) => string,
    );
    if (merged) slot.replace(owner.itemId, merged);
  }
  const texts = mergeEntries(
    composeContextStore.selectedTexts.list(owner.textKey),
    handoff.selectedTexts,
    ENTRY_KEYS.selectedTexts,
  );
  if (texts) composeContextStore.selectedTexts.replace(owner.textKey, texts);
}

/** `current` then the new entries of `added`; null when nothing is new. */
function mergeEntries<T>(
  current: readonly T[],
  added: readonly T[],
  keyOf: (entry: T) => string,
): T[] | null {
  const seen = new Set(current.map(keyOf));
  const merged = [...current];
  for (const entry of added) {
    const key = keyOf(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clone(entry));
  }
  return merged.length === current.length ? null : merged;
}

function clone<T>(entry: T): T {
  return entry && typeof entry === "object"
    ? (JSON.parse(JSON.stringify(entry)) as T)
    : entry;
}
