// Real-Zotero check for the batch job fix: the loaded plugin deletes a chat
// through its shared delete step (the one a finished panel delete runs), and
// the check reads Zotero's own database for what is left. No model calls.
import { assert } from "chai";
import type { WorkflowTestApi } from "../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;
declare const IOUtils: any;
declare const PathUtils: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_BATCH_DELETE_PROBE") === "1";
const JOBS = "llm_for_zotero_agent_batch_jobs";
const ITEMS = "llm_for_zotero_agent_batch_items";
const SYSTEMS = ["upstream", "claude_code", "codex", "antigravity"] as const;

async function count(table: string, column: string, value: unknown) {
  const rows = await Zotero.DB.queryAsync(
    `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`,
    [value],
  );
  return Number(rows[0].n);
}

async function plantBatch(conversationKey: number) {
  const jobId = `probe-job-${conversationKey}`;
  const now = Date.now();
  await Zotero.DB.queryAsync(
    `INSERT INTO ${JOBS}
     (job_id, conversation_key, action, input_json, plan_json, cursor,
      applied_count, total_count, status, created_at, updated_at)
     VALUES (?, ?, 'note_write_batch', '{}', NULL, 0, 0, 2, 'running', ?, ?)`,
    [jobId, conversationKey, now, now],
  );
  for (const [position, itemKey] of ["a", "b"].entries()) {
    await Zotero.DB.queryAsync(
      `INSERT INTO ${ITEMS}
       (batch_id, item_key, position, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      [jobId, itemKey, position, now, now],
    );
  }
  return jobId;
}

describe("probe: deleting a conversation removes its batch jobs", function () {
  it("leaves no job or item rows, and keeps another conversation's", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    this.timeout(120_000);
    for (
      let waited = 0;
      waited < 100 && !Zotero.LLMForZotero?.api?.workflowTest;
      waited++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    const results: unknown[] = [];
    for (const system of SYSTEMS) {
      const seed = () =>
        api.seedHistoryConversation({
          system,
          kind: "global",
          userText: `batch delete probe ${system}`,
          assistantText: "ok",
        });
      const deleted = await seed();
      const kept = await seed();
      const deletedJob = await plantBatch(deleted.conversationKey);
      const keptJob = await plantBatch(kept.conversationKey);
      const before = {
        jobs: await count(JOBS, "conversation_key", deleted.conversationKey),
        items: await count(ITEMS, "batch_id", deletedJob),
      };
      await api.deleteSeededHistoryConversation(deleted);
      const after = {
        jobs: await count(JOBS, "conversation_key", deleted.conversationKey),
        items: await count(ITEMS, "batch_id", deletedJob),
        otherJobs: await count(JOBS, "conversation_key", kept.conversationKey),
        otherItems: await count(ITEMS, "batch_id", keptJob),
      };
      results.push({ system, before, after });
      await api.deleteSeededHistoryConversation(kept);
    }
    await IOUtils.writeUTF8(
      PathUtils.join(Zotero.DataDirectory.dir, "batch-delete-probe.json"),
      JSON.stringify(results, null, 2),
    );
    for (const result of results as any[]) {
      assert.deepEqual(result.before, { jobs: 1, items: 2 }, result.system);
      assert.deepEqual(
        result.after,
        { jobs: 0, items: 0, otherJobs: 1, otherItems: 2 },
        result.system,
      );
    }
  });
});
