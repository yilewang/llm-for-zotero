import {
  conversationRepository,
  type StoredMessageAttachment,
} from "../../core/conversations/repository";
import type { ConversationSystem } from "../../core/conversations/conversationSystems";
import { normalizeAttachmentContentHash } from "../../services/context/normalizers";
import { extractManagedBlobHash } from "../../services/attachmentStorage";
import { replaceOwnerAttachmentRefs } from "../../utils/attachmentRefStore";

/** The stored files a list of attachments names; images are stored inline. */
export function collectAttachmentContentHashes(
  attachments: ReadonlyArray<StoredMessageAttachment | null | undefined>,
): string[] {
  const hashes = new Set<string>();
  for (const attachment of attachments) {
    if (!attachment || attachment.category === "image") continue;
    const contentHash =
      normalizeAttachmentContentHash(attachment.contentHash) ||
      extractManagedBlobHash(attachment.storedPath);
    if (contentHash) hashes.add(contentHash);
  }
  return Array.from(hashes);
}

/**
 * Records which stored files a conversation still uses, from every message
 * the conversation has stored. Files no owner uses are deleted later by the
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
  const attachments =
    await conversationRepository.loadMessageAttachments(target);
  await replaceOwnerAttachmentRefs(
    "conversation",
    target.conversationKey,
    collectAttachmentContentHashes(attachments),
    expectedGeneration,
  );
}
