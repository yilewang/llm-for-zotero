// Which loaded conversations have older messages still in the store. The
// panel opens a long conversation on its newest window and reads older
// windows as the reader scrolls up (see loadEarlierConversationMessages).
//
// Each fact is held against the loaded message list itself, so it ends with
// that list: a reload, a restore, or a switch of conversation starts clean.
import type { Message } from "./types";

export type EarlierMessagesState =
  /** The loaded list is the whole conversation, and always was. */
  | "none"
  /** Older messages are in the store. */
  | "more"
  /** An older window is being read. */
  | "loading"
  /** Older windows were read, down to the first message. */
  | "start";

const listsWithEarlierMessages = new WeakSet<readonly Message[]>();
const listsBeingExtended = new WeakSet<readonly Message[]>();
const listsReadToTheStart = new WeakSet<readonly Message[]>();

/** A window read from the store came back full, so more may precede it. */
export function noteWindowLoaded(
  history: readonly Message[],
  storedCount: number,
  windowSize: number,
): void {
  if (storedCount >= windowSize) {
    listsWithEarlierMessages.add(history);
    return;
  }
  const hadEarlier = listsWithEarlierMessages.delete(history);
  if (hadEarlier) listsReadToTheStart.add(history);
}

export function setEarlierMessagesLoading(
  history: readonly Message[],
  loading: boolean,
): void {
  if (loading) listsBeingExtended.add(history);
  else listsBeingExtended.delete(history);
}

export function getEarlierMessagesState(
  history: readonly Message[] | undefined,
): EarlierMessagesState {
  if (!history?.length) return "none";
  if (listsBeingExtended.has(history)) return "loading";
  if (listsWithEarlierMessages.has(history)) return "more";
  if (listsReadToTheStart.has(history)) return "start";
  return "none";
}
