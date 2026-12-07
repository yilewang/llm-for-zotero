/**
 * The parts of a chat store's writes that keep messageRemovals.ts right,
 * shared by both stores: sync's batch write of another computer's messages,
 * and the length limit's trim.
 */
import type { MessageConversationSelector } from "./messageConversationSelector";
import type { MessageSyncFields } from "./messageSyncFields";
import {
  carryMessagesInTransaction,
  forgetCarriedMessagesInTransaction,
  recordMessageDeletionsInTransaction,
  type MessageDeletion,
} from "./messageRemovals";

declare const Zotero: any;

/**
 * Sync's write of another computer's version of one chat, in one
 * transaction: the rows named by `removeSyncIds` go, `messages` are stored
 * with their own ID, order and stamp, `deletions` (another computer's user
 * deletions) are recorded, and `inTransaction` (sync's own bookkeeping)
 * commits with them. `M` is the store's message type.
 */
export type SyncedMessagesBatch<M> = {
  removeSyncIds: ReadonlyArray<string>;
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

/** Keeps the messages a trim removes, inside its transaction. */
export async function carryTrimmedMessagesInTransaction<
  M extends { syncId?: string; editStamp?: number; orderAt?: number },
>(
  store: string,
  conversationKey: number,
  trimmed: ReadonlyArray<M>,
): Promise<void> {
  await carryMessagesInTransaction(
    store,
    conversationKey,
    trimmed
      .filter((message) => message.syncId)
      .map((message) => ({
        syncId: message.syncId!,
        editStamp: Number(message.editStamp) || 0,
        orderAt: Number(message.orderAt) || 0,
        message,
      })),
    Date.now(),
  );
}

/** Deletes the given rows (by row ID), inside the caller's transaction. */
export async function deleteMessageRowsByIdInTransaction(
  tableName: string,
  selector: MessageConversationSelector,
  rows: ReadonlyArray<{ id?: number }>,
): Promise<void> {
  const ids = rows
    .map((row) => Number(row.id))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  for (let start = 0; start < ids.length; start += 400) {
    const chunk = ids.slice(start, start + 400);
    await Zotero.DB.queryAsync(
      `DELETE FROM ${tableName}
       WHERE ${selector.whereSql}
         AND id IN (${chunk.map(() => "?").join(", ")})`,
      [...selector.params, ...chunk],
    );
  }
}
