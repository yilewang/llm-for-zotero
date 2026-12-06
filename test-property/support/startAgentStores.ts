// The agent's tables, created as initAgentSubsystem creates them
// (src/agent/index.ts), without starting the agent itself.
import { initAgentEvidenceStore } from "../../src/agent/context/cacheManagement";
import { initAgentCoverageStore } from "../../src/agent/context/coverageLedger";
import { initPlanDocumentStore } from "../../src/agent/documents/store";
import { initDormantPlanTables } from "../../src/agent/store/dormantPlanTables";
import { initDormantResearchTables } from "../../src/agent/store/dormantResearchTables";
import { initAgentBatchJobStore } from "../../src/agent/store/batchJobStore";
import { initAgentBatchItemStore } from "../../src/agent/store/batchItemStore";
import { initAgentChangeJournal } from "../../src/agent/store/changeJournal";
import { initConversationMemoryStore } from "../../src/agent/store/conversationMemory";
import { initAgentToolResultHandleStore } from "../../src/agent/store/toolResultHandles";
import { initAgentTraceStore } from "../../src/agent/store/traceStore";
import { initAgentTranscriptStore } from "../../src/agent/store/transcriptStore";

export async function startAgentStores(): Promise<void> {
  await initAgentTraceStore();
  await initConversationMemoryStore();
  await initAgentTranscriptStore();
  await initAgentToolResultHandleStore();
  await initAgentEvidenceStore();
  await initAgentCoverageStore();
  await initDormantPlanTables();
  await initDormantResearchTables();
  await initPlanDocumentStore();
  await initAgentBatchJobStore();
  await initAgentBatchItemStore();
  await initAgentChangeJournal();
}
