// Perf probe: how long the panel's history search takes as the number of
// stored chats grows, in real Zotero. No model calls. Chats are seeded
// through the plugin's own stores. Gated: LLM_FOR_ZOTERO_HISTORY_SEARCH_BENCH=1
// (sizes: LLM_FOR_ZOTERO_HISTORY_SEARCH_SIZES, default 250,500,1000,2000).
// Writes history-search-bench.json to the test data directory.
import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
  WorkflowTestSeededHistoryConversation,
} from "../../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;
declare const IOUtils: any;
declare const PathUtils: any;
declare const Cu: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_HISTORY_SEARCH_BENCH") === "1";
const SIZES = (
  Services.env.get("LLM_FOR_ZOTERO_HISTORY_SEARCH_SIZES") || "250,500,1000,2000"
)
  .split(",")
  .map(Number);

// The coverage check every search runs first (conversationSearchIndex.ts),
// for the built-in runtime's library chats, timed alone in two forms. The
// old form is how the plugin wrote the join until 2026-12-05: SQLite answered
// it by reading every indexed chat of the library once per chat.
const COVERAGE_HEAD = `SELECT COUNT(*) AS catalogRowCount,
        SUM(CASE WHEN si.search_key IS NULL THEN 1 ELSE 0 END) AS missingIndexedRowCount
 FROM (SELECT c.conversation_key AS conversation_key, c.library_id AS library_id
       FROM llm_for_zotero_global_conversations c
       WHERE c.library_id = ? AND COALESCE(c.user_turn_count, 0) > 0) c
 LEFT JOIN llm_for_zotero_conversation_search_index si `;
const COVERAGE_SQL = `${COVERAGE_HEAD}
   ON si.system = ?
  AND si.legacy_conversation_key = c.conversation_key
  AND +si.library_id = c.library_id
  AND +si.user_turn_count > 0`;
const COVERAGE_SQL_OLD_FORM = `${COVERAGE_HEAD}
   ON si.legacy_conversation_key = c.conversation_key
  AND si.library_id = c.library_id
  AND si.system = ?
  AND si.user_turn_count > 0`;

async function median(task: () => Promise<unknown>, repeats = 3) {
  const samples: number[] = [];
  for (let i = 0; i < repeats; i++) {
    const start = Cu.now();
    await task();
    samples.push(Cu.now() - start);
  }
  samples.sort((a, b) => a - b);
  return Math.round(samples[Math.floor(samples.length / 2)] * 10) / 10;
}

describe("perf: history search as stored chats grow", function () {
  it("records search time at each size", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    this.timeout(40 * 60_000);
    const api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
    const paper: WorkflowTestFixture = await api.createPaperWithPdfFixture({
      title: "History Search Bench",
      pdfTitle: "History Search Bench PDF",
    });
    const panel = await api.renderPanelForItem(paper.parentItemId);
    const state = await api.togglePanelConversationMode(panel.panelId);
    assert.equal(state.conversationKind, "global");
    const libraryID = Zotero.Libraries.userLibraryID;
    const seeded: WorkflowTestSeededHistoryConversation[] = [];
    const results: unknown[] = [];
    try {
      for (const size of SIZES) {
        const seedStart = Cu.now();
        while (seeded.length < size) {
          seeded.push(
            await api.seedHistoryConversation({
              system: "upstream",
              kind: "global",
              userText: `bench chat ${seeded.length} about protein folding and attention`,
              assistantText: "A short answer about the method and the result.",
            }),
          );
        }
        const seedMs = Math.round(Cu.now() - seedStart);
        // The first search brings the index up to date; it is not timed.
        const first = await api.searchPanelHistory(panel.panelId, "protein");
        const keys = new Set(
          first.entries.map((entry) => entry.conversationKey),
        );
        assert.lengthOf(first.entries, size, "all matching rows are returned");
        assert.isTrue(
          seeded.every((row) => keys.has(row.conversationKey)),
          "the cache limit does not truncate the results",
        );
        assert.isEmpty(
          (await api.searchPanelHistory(panel.panelId, "zebrafish")).entries,
          "a new query drops the previous matches",
        );
        // Zotero.DB.queryAsync returns rows only for SELECT, so the plan is
        // read through the connection underneath it.
        let plan: string[] = [];
        try {
          const connection = await Zotero.DB._getConnectionAsync();
          const rows = await connection.execute(
            `EXPLAIN QUERY PLAN ${COVERAGE_SQL}`,
            [libraryID, "upstream"],
          );
          plan = rows.map((row: any) => String(row.getResultByName("detail")));
        } catch (error) {
          plan = [`plan unavailable: ${String(error)}`];
        }
        results.push({
          chats: size,
          seedMs,
          firstSearchRows: first.entries.length,
          searchNoMatchMs: await median(() =>
            api.searchPanelHistory(panel.panelId, "zebrafish"),
          ),
          searchCommonWordMs: await median(() =>
            api.searchPanelHistory(panel.panelId, "protein"),
          ),
          coverageCheckMs: await median(() =>
            Zotero.DB.queryAsync(COVERAGE_SQL, [libraryID, "upstream"]),
          ),
          coverageCheckOldFormMs: await median(() =>
            Zotero.DB.queryAsync(COVERAGE_SQL_OLD_FORM, [
              libraryID,
              "upstream",
            ]),
          ),
          coverageCheckPlan: plan,
        });
        await IOUtils.writeUTF8(
          PathUtils.join(Zotero.DataDirectory.dir, "history-search-bench.json"),
          JSON.stringify(results, null, 2),
        );
      }
    } finally {
      while (seeded.length) {
        await api.deleteSeededHistoryConversation(seeded.pop()!);
      }
      await api.cleanupFixture(paper);
      await api.reset();
    }
    assert.lengthOf(results, SIZES.length);
  });
});
