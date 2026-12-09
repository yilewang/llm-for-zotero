import { conversationRepository } from "../../core/conversations/repository";
import type { ConversationSystem } from "../../core/conversations/conversationSystems";
import { messageFileHashes } from "../../services/attachmentStorage";
import { replaceOwnerAttachmentRefs } from "../../utils/attachmentRefStore";

/**
 * Records which stored files (attachments and generated images) a
 * conversation still uses, from every message the conversation has stored. Files no owner uses are deleted later by the
 * attachment clean-up, so this must never be computed from a window of
 * messages (the newest ones, or the ones a panel has loaded): a file that
 * only an older message names would be lost.
 *
 * Every write that can add or remove an attachment of a conversation calls
 * this after its rows are stored.
 */
export async function reconcileConversationAttachmentRefs(
  target: { system: ConversationSystem; conversationKey: number },
  expectedGeneration?: number,
): Promise<void> {
  const files = await conversationRepository.loadMessageFiles(target);
  await replaceOwnerAttachmentRefs(
    "conversation",
    target.conversationKey,
    messageFileHashes(files),
    expectedGeneration,
  );
}
