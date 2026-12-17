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
 * When Codex ends a turn as failed, its turn/completed notification carries
 * the reason in turn.error. The user must see that reason, not only the
 * status: "The 'gpt-5.4' model is not supported when using Codex with a
 * ChatGPT account." tells them what to change; "status: failed" does not.
 */
describe("workflow: a failed Codex turn reports Codex's reason", function () {
  this.timeout(30000);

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

  async function failedTurnMessage(
    turn: Record<string, unknown>,
  ): Promise<string> {
    const done = waitForCodexAppServerTurnCompletion({
      proc,
      threadId: "thread-1",
      turnId: "turn-1",
    });
    child.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-1", ...turn } },
    });
    try {
      await done;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error("The failed turn resolved");
  }

  it("rejects with the reason Codex gave", async function () {
    const reason =
      "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.";
    const message = await failedTurnMessage({
      status: "failed",
      error: { message: reason, codexErrorInfo: null, additionalDetails: null },
    });
    assert.include(message, reason);
  });

  it("adds Codex's extra details to the reason", async function () {
    const message = await failedTurnMessage({
      status: "failed",
      error: {
        message: "Request failed",
        codexErrorInfo: null,
        additionalDetails: "HTTP 400 from the model endpoint",
      },
    });
    assert.include(message, "Request failed");
    assert.include(message, "HTTP 400 from the model endpoint");
  });

  it("still names the status when Codex gives no reason", async function () {
    const message = await failedTurnMessage({ status: "failed", error: null });
    assert.include(message, "failed");
  });
});
