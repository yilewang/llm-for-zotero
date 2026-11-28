import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * Steering the plugin's own agent from the composer: a message queued while
 * the turn runs, sent into the turn with its Steer button, reaches the next
 * model call, is kept in the run, and shows in the turn's activity.
 */
describe("workflow: steering a running turn", function () {
  this.timeout(60000);

  it("delivers a steered message to the next model call and shows it in the turn", async function () {
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const fixture = await api.createPaperWithPdfFixture({
      title: "Steering fixture",
      pages: ["A disposable paper for steering tests."],
    });
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const result = await api.exerciseSteeringReplay({
        panelId: panel.panelId,
      });
      assert.isTrue(result.steerButtonEnabled, JSON.stringify(result));
      assert.equal(result.runStatus, "completed", JSON.stringify(result));
      // The steered message is the newest user message the model saw.
      assert.equal(
        result.secondCallUserTexts.at(-1),
        "Focus on the methods section only.",
        JSON.stringify(result.secondCallUserTexts),
      );
      // Delivered: it left the queue, the run recorded it, the turn shows it.
      assert.deepEqual(result.queueAfterTurn, []);
      assert.deepEqual(result.storedSteerTexts, [
        "Focus on the methods section only.",
      ]);
      assert.deepEqual(result.renderedSteerTexts, [
        "Focus on the methods section only.",
      ]);
      assert.include(result.activitySummary || "", "1 steered message");
      assert.equal(result.messageText, "Here is the methods-only summary.");
      // A message sent during the last model call cannot reach the turn: it
      // is handed back so the composer can queue it.
      assert.deepEqual(result.lateSteer, {
        status: "rejected",
        reason: "turn_ended",
      });
      assert.isFalse(result.steerableAfterTurn);
    } finally {
      await api.cleanupFixture(fixture);
    }
  });
});

describe("workflow: a steer the turn cannot take", function () {
  this.timeout(60000);

  it("sends a message steered during the turn's only model call as the next turn", async function () {
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    // Captures the panel's sends, so a send of the queued message shows.
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Late steering fixture",
      pages: ["A disposable paper for steering tests."],
    });
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const result = await api.exerciseSteeringReplay({
        panelId: panel.panelId,
        steerDuringOnlyCall: true,
      });
      assert.equal(result.runStatus, "completed", JSON.stringify(result));
      assert.deepEqual(result.storedSteerTexts, [], "the turn never took it");
      // Not lost: either still queued, or sent as the next turn.
      const sent = api.getLastSend();
      const diag = await api.getDiagnostics(panel.panelId);
      const history = await api.getConversationHistoryTexts(
        Number(diag.conversationKey),
      );
      const stillQueued = result.queueAfterTurn.includes(
        "Focus on the methods section only.",
      );
      assert.isTrue(
        stillQueued ||
          String(sent?.question || "").includes(
            "Focus on the methods section only.",
          ),
        `queue ${JSON.stringify(result.queueAfterTurn)}, last send ${JSON.stringify(sent?.question)}, chat ${JSON.stringify(history.memory.map((m) => `${m.role}: ${m.text.slice(0, 60)}`))}`,
      );
    } finally {
      await api.cleanupFixture(fixture);
    }
  });
});

describe("workflow: turn steering registry and runtimes", function () {
  it("routes a steer to the conversation's open turn, and refuses once it closes", async function () {
    const { openTurnSteering, steerTurn, canSteerTurn } =
      await import("../src/agent/steering/turnSteering");
    const received: string[] = [];
    const registration = openTurnSteering(9_001, {
      steer: async (text) => {
        received.push(text);
        return { status: "delivered" };
      },
    });
    assert.isTrue(canSteerTurn(9_001));
    assert.isFalse(canSteerTurn(9_002));
    assert.deepEqual(await steerTurn(9_001, "  go on  "), {
      status: "delivered",
    });
    assert.deepEqual(received, ["go on"]);
    registration.close();
    assert.isFalse(canSteerTurn(9_001));
    assert.deepEqual(await steerTurn(9_001, "late"), {
      status: "rejected",
      reason: "no_active_turn",
    });
  });

  it("answers inbox messages delivered only once the turn drained them", async function () {
    const { SteeringInbox } =
      await import("../src/agent/steering/steeringInbox");
    const inbox = new SteeringInbox();
    let settled = false;
    const first = inbox.steer("first").then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    assert.isFalse(settled);
    const taken: string[] = [];
    await inbox.drain((texts) => {
      taken.push(...texts);
    });
    assert.deepEqual(taken, ["first"]);
    assert.deepEqual(await first, { status: "delivered" });
    const undrained = inbox.steer("second");
    inbox.close();
    assert.deepEqual(await undrained, {
      status: "rejected",
      reason: "turn_ended",
    });
    assert.deepEqual(await inbox.steer("third"), {
      status: "rejected",
      reason: "turn_ended",
    });
  });

  it("steers a Codex turn with turn/steer and tells an ended turn from a failure", async function () {
    const { openCodexTurnSteering } =
      await import("../src/codexAppServer/turnSteering");
    const { steerTurn } = await import("../src/agent/steering/turnSteering");
    const requests: unknown[] = [];
    const published: unknown[] = [];
    let answer: () => Promise<unknown> = async () => ({ turnId: "turn-1" });
    const registration = openCodexTurnSteering({
      conversationKey: 9_010,
      threadId: "thread-1",
      turnId: "turn-1",
      sendSteer: (request) => {
        requests.push(request);
        return answer();
      },
      publish: async (event) => {
        published.push(event);
      },
    });
    try {
      assert.deepEqual(await steerTurn(9_010, "focus on methods"), {
        status: "delivered",
      });
      assert.deepEqual(requests, [
        {
          threadId: "thread-1",
          expectedTurnId: "turn-1",
          input: [{ type: "text", text: "focus on methods" }],
        },
      ]);
      assert.deepEqual(published, [
        { type: "user_steering", text: "focus on methods" },
      ]);
      // What the app-server answers once the turn completed.
      answer = async () => {
        throw new Error("no active turn to steer");
      };
      assert.include(await steerTurn(9_010, "late"), {
        status: "rejected",
        reason: "turn_ended",
      });
      answer = async () => {
        throw new Error("Codex app-server: connection lost");
      };
      assert.include(await steerTurn(9_010, "broken"), {
        status: "rejected",
        reason: "failed",
      });
      assert.lengthOf(published, 1);
    } finally {
      registration.close();
    }
  });
});
