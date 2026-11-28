import { assert } from "chai";
import {
  CodexAppServerProcess,
  waitForCodexAppServerTurnCompletion,
} from "../src/utils/codexAppServerProcess";
import {
  createFakeStdioProcess,
  type FakeStdioProcess,
} from "../test/helpers/fakeStdioProcess";

/**
 * When Codex fails a turn, it says why in the turn's `error.message` on
 * `turn/completed`. The turn fails with that message, so the panel shows
 * Codex's reason instead of only the status.
 */
describe("workflow: a failed Codex turn reports Codex's own error", function () {
  this.timeout(30000);

  // What Codex 0.172 sent when the plugin asked a ChatGPT account for gpt-5.4.
  const realMessage =
    "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.";

  let child: FakeStdioProcess;
  let proc: CodexAppServerProcess;

  beforeEach(function () {
    child = createFakeStdioProcess();
    proc = CodexAppServerProcess.forTest(child, "codex app-server --test");
    proc.startForTest();
  });

  afterEach(async function () {
    await proc?.destroyAndWait().catch(() => undefined);
  });

  function failTurn(error: unknown): Promise<string> {
    const done = waitForCodexAppServerTurnCompletion({
      proc,
      threadId: "thread-1",
      turnId: "turn-1",
    });
    child.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "failed", error },
      },
    });
    return done;
  }

  it("fails with the message Codex gives", async function () {
    let caught: unknown;
    await failTurn({
      message: realMessage,
      codexErrorInfo: "modelNotFound",
      additionalDetails: null,
    }).catch((error) => {
      caught = error;
    });
    assert.instanceOf(caught, Error);
    assert.equal((caught as Error).message, realMessage);
  });

  it("falls back to the status when Codex gives no message", async function () {
    let caught: unknown;
    await failTurn(null).catch((error) => {
      caught = error;
    });
    assert.instanceOf(caught, Error);
    assert.equal((caught as Error).message, "Turn ended with status: failed");
  });
});
