import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: a Codex permission mode picked mid-turn", function () {
  this.timeout(60000);
  it("applies the Zotero-tool rule and the reviewer to the running turn", async function () {
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const paper = await api.createPaperWithPdfFixture({
      title: "Codex live mode fixture",
      pages: ["Disposable live mode fixture."],
    });
    try {
      await api.reset();
      const panel = await api.renderPanelForItem(paper.parentItemId);
      const result = await api.exerciseCodexLivePermissionMode({
        panelId: panel.panelId,
        conversationKey: 9_100_000_001,
        itemId: paper.parentItemId,
      });

      // A Zotero write card open under Ask: switching to Approve for me
      // allows it, and a later write in the turn runs without a card.
      const ACCEPT = { action: "accept", content: null, _meta: null };
      assert.deepEqual(result.zoteroWrites.switch, {
        applied: 1,
        deferred: 0,
      });
      assert.isAtLeast(result.zoteroWrites.cardsWhileOpen, 1);
      assert.deepEqual(result.zoteroWrites.openCardResponse, ACCEPT);
      assert.deepEqual(result.zoteroWrites.laterResponse, ACCEPT);
      assert.equal(result.zoteroWrites.laterCards, 0);

      // Ask → Approve for me: the turn's reviewer changes now.
      assert.deepEqual(result.approve.switch, { applied: 1, deferred: 0 });
      assert.deepEqual(result.approve.requests[0], {
        method: "turn/settings/update",
        params: {
          threadId: "thread-live",
          turnId: "turn-live",
          approvalsReviewer: "auto_review",
        },
      });
      // The open command card is withdrawn: Codex gets a decline, which
      // continues the turn, and then the retry note.
      assert.isAtLeast(result.approve.cardsWhilePending, 1);
      assert.deepEqual(result.approve.response, { decision: "decline" });
      assert.equal(result.approve.cardsAfter, 0);
      const note = result.approve.requests[1];
      assert.equal(note?.method, "turn/steer");
      assert.include(
        JSON.stringify(note?.params),
        "switched the permission mode to Approve for me",
      );
      assert.equal(result.approve.requests.length, 2);

      // Approve for me → Full access: the Zotero-tool rule applies now; the
      // sandbox is not changed mid-turn, so Codex gets no request.
      assert.deepEqual(result.full.switch, { applied: 1, deferred: 0 });
      assert.deepEqual(result.full.requests, []);

      // Codex no longer has the turn's reviewer: the Zotero-tool rule still
      // applies in the plugin.
      assert.deepEqual(result.targetUnavailable.switch, {
        applied: 1,
        deferred: 0,
      });
      assert.deepEqual(
        result.targetUnavailable.requests.map((r) => r.method),
        ["turn/settings/update"],
      );
    } finally {
      await api.cleanupFixture(paper);
    }
  });
});
