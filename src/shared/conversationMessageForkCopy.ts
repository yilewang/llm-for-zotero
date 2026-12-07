declare const Zotero: any;

import { storedMessageDisplayOrderSql } from "./conversationMessageSql";
import {
  areConversationWritesFrozen,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
} from "./conversationWriteFence";
import { positiveIntOrZero } from "../core/values";
import { newMessageSyncId } from "./conversationStore/messageSyncFields";

export type ForkConversationMessagesResult = {
  copiedMessageCount: number;
  targetAnchorAssistantTimestamp: number;
};

export type ConversationMessageForkCopyConfig = {
  tableName: string;
  copyColumns: readonly string[];
  isValidConversationKey: (conversationKey: number) => boolean;
  resolveSourceSelector: (
    conversationKey: number,
  ) => Promise<{ whereSql: string; params: unknown[] }>;
  resolveTargetConversationID: (
    conversationKey: number,
  ) => Promise<string | null>;
  /** Immutable identity required by the catalog/message trigger when the
   * migrated schema is active. */
  resolveTargetInstanceID?: (conversationKey: number) => Promise<string | null>;
  assertSourceConversationLive?: (params: {
    conversationKey: number;
    instanceID?: string;
    conversationID?: string;
  }) => Promise<void>;
  refreshCatalogSummary: (conversationKey: number) => Promise<void>;
  refreshSearchIndex: (conversationKey: number) => Promise<void>;
  afterCopy?: (
    conversationKey: number,
    targetAnchorAssistantTimestamp: number,
  ) => Promise<void>;
};

type MessageCopyRow = Record<string, unknown>;

export function emptyForkConversationMessagesResult(): ForkConversationMessagesResult {
  return {
    copiedMessageCount: 0,
    targetAnchorAssistantTimestamp: 0,
  };
}

export async function copyConversationMessagesThroughAssistantAnchor(
  config: ConversationMessageForkCopyConfig,
  params: {
    sourceConversationKey: number;
    sourceInstanceID?: string;
    sourceConversationID?: string;
    targetConversationKey: number;
    throughAssistantTimestamp: number;
    timestampBase?: number;
  },
): Promise<ForkConversationMessagesResult> {
  const emptyResult = emptyForkConversationMessagesResult();
  const sourceKey = positiveIntOrZero(params.sourceConversationKey);
  const targetKey = positiveIntOrZero(params.targetConversationKey);
  if (
    !sourceKey ||
    !targetKey ||
    !config.isValidConversationKey(sourceKey) ||
    !config.isValidConversationKey(targetKey) ||
    sourceKey === targetKey
  ) {
    return emptyResult;
  }

  const throughAssistantTimestamp = positiveIntOrZero(
    params.throughAssistantTimestamp,
  );
  if (!throughAssistantTimestamp) return emptyResult;
  const sourceGeneration = getConversationWriteGeneration(sourceKey);
  if (areConversationWritesFrozen(sourceKey)) return emptyResult;

  const sourceSelector = await config.resolveSourceSelector(sourceKey);
  const anchorRows = (await Zotero.DB.queryAsync(
    `SELECT id, timestamp
     FROM ${config.tableName}
     WHERE ${sourceSelector.whereSql}
       AND role = 'assistant'
       AND timestamp = ?
     ORDER BY id DESC
     LIMIT 1`,
    [...sourceSelector.params, throughAssistantTimestamp],
  )) as Array<{ id?: unknown; timestamp?: unknown }> | undefined;
  const anchorRow = anchorRows?.[0];
  const anchorId = positiveIntOrZero(anchorRow?.id);
  const anchorTimestamp = positiveIntOrZero(anchorRow?.timestamp);
  if (!anchorId || !anchorTimestamp) return emptyResult;

  // Everything up to the anchor in the order the chat shows (the order key,
  // not the visible timestamp: a retried answer keeps its place before a
  // later turn another computer added).
  const ordered = (await Zotero.DB.queryAsync(
    `SELECT id AS fork_row_id, ${config.copyColumns.join(", ")}
     FROM ${config.tableName}
     WHERE ${sourceSelector.whereSql}
     ORDER BY ${storedMessageDisplayOrderSql()}`,
    sourceSelector.params,
  )) as Array<MessageCopyRow & { fork_row_id?: unknown }> | undefined;
  const anchorIndex = (ordered || []).findIndex(
    (row) => positiveIntOrZero(row.fork_row_id) === anchorId,
  );
  const rows = anchorIndex < 0 ? [] : ordered!.slice(0, anchorIndex + 1);
  if (!rows?.length) return emptyResult;

  // Clear/deletion preserves the numeric key and ledger witness.  The source
  // generation is therefore the only boundary that distinguishes this
  // snapshot from content which was cleared while the SELECT was in flight.
  if (
    areConversationWritesFrozen(sourceKey) ||
    !isConversationWriteGenerationCurrent(sourceKey, sourceGeneration)
  ) {
    return emptyResult;
  }

  const targetConversationID =
    await config.resolveTargetConversationID(targetKey);
  if (!targetConversationID) return emptyResult;
  const targetInstanceID =
    (await config.resolveTargetInstanceID?.(targetKey)) || "";
  const timestampBase = positiveIntOrZero(params.timestampBase) || Date.now();
  const targetAnchorAssistantTimestamp = timestampBase + rows.length - 1;
  // A copy the user makes is a new chat with a history of its own: its
  // messages get new permanent IDs, in the copy's order.
  const insertColumns = [
    "conversation_id",
    "conversation_key",
    ...config.copyColumns,
    "sync_id",
    "parent_sync_id",
    "order_at",
    "edit_stamp",
    ...(targetInstanceID ? ["conversation_instance_id"] : []),
  ];
  const placeholders = insertColumns.map(() => "?").join(", ");

  await Zotero.DB.executeTransaction(async () => {
    if (
      areConversationWritesFrozen(sourceKey) ||
      !isConversationWriteGenerationCurrent(sourceKey, sourceGeneration)
    ) {
      throw new Error("Fork source conversation changed during copy");
    }
    await config.assertSourceConversationLive?.({
      conversationKey: sourceKey,
      instanceID: params.sourceInstanceID,
      conversationID: params.sourceConversationID,
    });
    let parentSyncId: string | null = null;
    for (const [index, row] of rows.entries()) {
      const syncId = newMessageSyncId();
      await Zotero.DB.queryAsync(
        `INSERT INTO ${config.tableName}
          (${insertColumns.join(", ")})
         VALUES (${placeholders})`,
        [
          targetConversationID,
          targetKey,
          ...config.copyColumns.map((column) =>
            column === "timestamp" ? timestampBase + index : row[column],
          ),
          syncId,
          parentSyncId,
          timestampBase + index,
          timestampBase + index,
          ...(targetInstanceID ? [targetInstanceID] : []),
        ],
      );
      parentSyncId = syncId;
    }
    await config.afterCopy?.(targetKey, targetAnchorAssistantTimestamp);
    await config.refreshCatalogSummary(targetKey);
  });
  await config.refreshSearchIndex(targetKey);
  return {
    copiedMessageCount: rows.length,
    targetAnchorAssistantTimestamp,
  };
}
