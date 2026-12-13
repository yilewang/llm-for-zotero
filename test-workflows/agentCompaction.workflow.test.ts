/**
 * Context compaction of the built-in agent across turns: earlier details
 * reach the model while the context is far from full, and the prompt's
 * conversation prefix stays stable from one turn to the next. Only the model
 * is scripted; every turn runs through the panel's real send flow and the
 * real runtime.
 */
import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: agent context compaction", function () {
  this.timeout(180000);

  const api = () =>
    (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;

  async function withPanel<T>(
    run: (panelId: string) => Promise<T>,
  ): Promise<T> {
    assert.match(
      Zotero.DataDirectory.dir,
      /(?:[/\\]zotero-dev|[/\\]\.scaffold[/\\]test[/\\]data)[/\\]?$/,
    );
    const paper = new Zotero.Item("journalArticle");
    paper.libraryID = Zotero.Libraries.userLibraryID;
    paper.setField("title", `Compaction paper ${Date.now()}`);
    await paper.saveTx();
    const panel = await api().renderPanelForItem(paper.id);
    try {
      return await run(panel.panelId);
    } finally {
      await api()
        .clickPanelDelete(panel.panelId)
        .catch(() => undefined);
      await paper.eraseTx().catch(() => undefined);
    }
  }

  it("1. after one compacting retry, later small turns still carry the whole conversation", async function () {
    await withPanel(async (panelId) => {
      const result = (await api().exerciseAgentCompaction({
        panelId,
        scenario: "sticky_after_retry",
      })) as any;
      const report = JSON.stringify(result.turns, null, 1);
      assert.deepEqual(result.turns[1].retries, ["compact"], report);
      const last = result.turns.at(-1);
      assert.isTrue(last.hasUserDetail, report);
      assert.isTrue(last.hasAnswerDetail, report);
      assert.isFalse(last.compactCheckpoint, report);
    });
  });

  it("2. a retrieval result from the previous turn reaches the model while there is room", async function () {
    await withPanel(async (panelId) => {
      const result = (await api().exerciseAgentCompaction({
        panelId,
        scenario: "tool_result_carry",
      })) as any;
      const report = JSON.stringify(result.turns, null, 1);
      assert.isTrue(result.turns[1].hasToolDetail, report);
    });
  });

  const run = (panelId: string, scenario: string) =>
    api().exerciseAgentCompaction({
      panelId,
      scenario: scenario as any,
    }) as any;
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it("3. a chat that fills its context is summarized once in a while, and no stated fact is lost", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "fills_and_compacts");
      const report = JSON.stringify(result, null, 1);
      const turns = result.turns as any[];
      const compacting = turns.filter((t) =>
        t.budget.includes("conversation_compacted"),
      );
      assert.isAtLeast(compacting.length, 2, report);
      // The summary is written rarely: never on two turns in a row.
      turns.forEach((t, i) => {
        if (i && t.budget.includes("conversation_compacted"))
          assert.notInclude(
            turns[i - 1].budget,
            "conversation_compacted",
            report,
          );
      });
      assert.isTrue(
        result.summaryCalls.every((call: any) => call.ok),
        report,
      );
      turns.forEach((t, i) => {
        assert.deepEqual(t.facts, upTo(i + 1), `turn ${i + 1}\n${report}`);
        assert.isFalse(t.compactCheckpoint, report);
        // Between summaries, the previous prompt's conversation is reused
        // as is: only the last turn's own messages differ.
        if (i && !t.budget.includes("conversation_compacted"))
          assert.isAtLeast(
            t.prefixWithPrevious,
            turns[i - 1].messages - 2,
            `turn ${i + 1}\n${report}`,
          );
      });
    });
  });

  it("4. when the summary cannot be written, the chat goes on in full and then stops plainly, never silently forgetting", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "summary_fails");
      const report = JSON.stringify(result, null, 1);
      const turns = result.turns as any[];
      assert.isAtLeast(result.summaryCalls.length, 1, report);
      let stopped = false;
      turns.forEach((t, i) => {
        assert.notInclude(t.budget, "conversation_compacted", report);
        if (t.stopRule === "prompt_budget_exceeded") stopped = true;
        else {
          assert.equal(t.stopRule, "final_answer", report);
          assert.deepEqual(t.facts, upTo(i + 1), `turn ${i + 1}\n${report}`);
        }
      });
      assert.isTrue(stopped, report);
    });
  });

  it("5. /compact writes one summary and the next turn still knows the first", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "manual_compact");
      const report = JSON.stringify(result, null, 1);
      assert.equal(result.compactText, "Conversation compacted", report);
      assert.equal(result.summaryCalls, 1, report);
      const last = result.turns.at(-1);
      assert.isAtLeast(last.summaryIndex, 0, report);
      assert.deepEqual(last.facts, upTo(4), report);
    });
  });

  it("6. earlier search results stay in full until they no longer fit, then go back to handles all together", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "results_fill");
      const report = JSON.stringify(result, null, 1);
      const turns = result.turns as any[];
      assert.deepEqual(turns[1].results, [1], report);
      let handlesFrom = -1;
      turns.forEach((t, i) => {
        assert.equal(t.stopRule, "final_answer", report);
        if (t.results.length) {
          assert.deepEqual(t.results, upTo(i), `turn ${i + 1}\n${report}`);
          assert.equal(handlesFrom, -1, report);
        } else if (i) {
          if (handlesFrom < 0) handlesFrom = i;
          else
            assert.isAtLeast(
              t.prefixWithPrevious,
              turns[i - 1].messages - 2,
              `turn ${i + 1}\n${report}`,
            );
        }
      });
      assert.isAbove(handlesFrom, 1, report);
    });
  });

  it("7. /autocompact set to a smaller size compacts sooner, and still keeps every fact", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "autocompact_tokens");
      const report = JSON.stringify(result, null, 1);
      const turns = result.turns as any[];
      const first = turns.findIndex((t) =>
        t.budget.includes("conversation_compacted"),
      );
      // The default setting first compacts this chat at turn 6 (test 3).
      assert.isAtLeast(first, 1, report);
      assert.isBelow(first, 5, report);
      turns.forEach((t, i) => {
        assert.equal(t.stopRule, "final_answer", report);
        assert.deepEqual(t.facts, upTo(i + 1), `turn ${i + 1}\n${report}`);
        if (i && t.budget.includes("conversation_compacted"))
          assert.notInclude(
            turns[i - 1].budget,
            "conversation_compacted",
            report,
          );
      });
    });
  });

  it("8. with /autocompact off the chat never summarizes by itself and, once full, stops and suggests /compact", async function () {
    await withPanel(async (panelId) => {
      const result = await run(panelId, "autocompact_off");
      const report = JSON.stringify(result, null, 1);
      const turns = result.turns as any[];
      assert.deepEqual(result.summaryCalls, [], report);
      const stop = turns.findIndex((t) => t.stopRule !== "final_answer");
      assert.isAbove(stop, 5, report);
      assert.equal(turns[stop].stopRule, "prompt_budget_exceeded", report);
      assert.isTrue(turns[stop].suggestsCompact, report);
      turns
        .slice(0, stop)
        .forEach((t, i) =>
          assert.deepEqual(t.facts, upTo(i + 1), `turn ${i + 1}\n${report}`),
        );
    });
  });
});
