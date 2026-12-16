// The conversation stores in the order plugin startup brings them up
// (src/hooks.ts, initializeConversationStoresForStartup), then the catalog
// maintenance that startup runs shortly afterwards
// (scheduleConversationMaintenance). That last step records a marker the
// later-launch setup path looks for; without it every launch here would take
// the first-launch path.
import { initChatStore } from "../../src/utils/chatStore";
import { initClaudeCodeStore } from "../../src/claudeCode/store";
import { initCodexAppServerStore } from "../../src/codexAppServer/store";
import { initAntigravityStore } from "../../src/antigravity/storage";
import { initUsageStore } from "../../src/utils/usageStore";
import { pendingDeletionStore } from "../../src/core/conversations/pendingDeletionStore";
import { refreshConversationKeyLedgerStore } from "../../src/shared/conversationKeyLedger";
import { repairConversationCatalogSummaries } from "../../src/shared/conversationIntegrity";
import { markConversationIDTransitionMigrationApplied } from "../../src/shared/conversationSchemaMigrations";

export async function startStores(): Promise<void> {
  await refreshConversationKeyLedgerStore();
  await initChatStore();
  await initUsageStore();
  await initClaudeCodeStore();
  await initCodexAppServerStore();
  await initAntigravityStore();
  await pendingDeletionStore.init();
  await repairConversationCatalogSummaries();
  await markConversationIDTransitionMigrationApplied();
}
