/**
 * The parts of a chat store's writes that keep messageRemovals.ts right,
 * shared by both stores: sync's batch write of another computer's messages.
 */
import type { HighlightUpdate } from "./answerHighlightStore";
import type { MessageConversationSelector } from "./messageConversationSelector";
import type { MessageSyncFields } from "./messageSyncFields";
import {
  forgetCarriedMessagesInTransaction,
  recordMessageDeletionsInTransaction,
  type MessageDeletion,
} from "./messageRemovals";

/**
 * Sync's write of another computer's version of one chat, in one
 * transaction: the rows named by `removeSyncIds` go, `messages` are stored
 * with their own ID, order and stamp, `deletions` (another computer's user
 * deletions) are recorded, and `inTransaction` (sync's own bookkeeping)
 * commits with them. `M` is the store's message type.
 */
export type SyncedMessagesBatch<M> = {
  removeSyncIds: ReadonlyArray<string>;
  highlightUpdates?: readonly HighlightUpdate[];
  messages: ReadonlyArray<{
    message: M;
    fields: MessageSyncFields;
  }>;
  deletions?: ReadonlyArray<MessageDeletion>;
  instanceID?: string;
  inTransaction?: () => Promise<void>;
};

/**
 * The removals bookkeeping of a sync write, inside its transaction: a
 * carried message that sync rewrote or removed is no longer carried, and
 * the applied deletions are recorded (they are not this computer's own, but
 * the chat's content is the same everywhere).
 */
export async function recordSyncedRemovalsInTransaction(
  store: string,
  conversationKey: number,
  batch: SyncedMessagesBatch<unknown>,
): Promise<void> {
  await forgetCarriedMessagesInTransaction(store, conversationKey, [
    ...batch.removeSyncIds,
    ...batch.messages.map(({ fields }) => fields.syncId),
  ]);
  if (batch.deletions?.length) {
    await recordMessageDeletionsInTransaction(
      store,
      conversationKey,
      batch.deletions,
      Date.now(),
    );
  }
}
