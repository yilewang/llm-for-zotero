import { assert } from "chai";
import {
  CodexAppServerProcess,
  parseCodexToolRouterError,
  waitForCodexAppServerTurnCompletion,
  type CodexAppServerItemEvent,
} from "../src/utils/codexAppServerProcess";
import {
  createFakeStdioProcess,
  settle,
  type FakeStdioProcess,
} from "../test/helpers/fakeStdioProcess";

/**
 * Codex runs every tool of a code-mode turn through its `exec` tool, and it
 * sends the plugin no item for those calls. When its tool runner fails (the
 * code-mode host would not start, as after a Codex upgrade), the only trace
 * is an ERROR line on stderr; the model sees the error and may explain it
 * wrongly. The turn shows each such failure as a failed tool call.
 */
describe("workflow: Codex tool runner failures reach the turn", function () {
  this.timeout(30000);

  // The line Codex 0.167 wrote with a 0.172 code-mode host beside it.
  const ESC = "\u001b";
  const realLine =
    `${ESC}[2m2026-11-28T03:03:31.084119Z${ESC}[0m ${ESC}[31mERROR${ESC}[0m ` +
    `${ESC}[2mcodex_core::tools::router${ESC}[0m${ESC}[2m:${ESC}[0m ` +
    `${ESC}[3merror${ESC}[0m${ESC}[2m=${ESC}[0mfailed to read code-mode host hello: ` +
    "code-mode IPC frame length 68288512 exceeds 67108864 bytes";
  const realError =
    "failed to read code-mode host hello: code-mode IPC frame length 68288512 exceeds 67108864 bytes";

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

  it("reads the error from Codex's colored and plain tool-router lines only", function () {
    assert.equal(parseCodexToolRouterError(realLine), realError);
    assert.equal(
      parseCodexToolRouterError(
        "2026-11-28T03:03:31Z ERROR codex_core::tools::router: error=boom",
      ),
      "boom",
    );
    assert.equal(
      parseCodexToolRouterError(
        "2026-11-28T03:03:31Z WARN codex_core::tools::router: error=slow",
      ),
      "",
    );
    assert.equal(
      parseCodexToolRouterError("ERROR codex_core::exec: error=other"),
      "",
    );
  });

  it("reports a stderr error line split across chunks once, during a live turn", async function () {
    const items: CodexAppServerItemEvent[] = [];
    const done = waitForCodexAppServerTurnCompletion({
      proc,
      threadId: "thread-1",
      turnId: "turn-1",
      onItemCompleted: (item) => {
        items.push(item);
      },
    });
    const half = Math.floor(realLine.length / 2);
    child.pushStderr("starting up\n" + realLine.slice(0, half));
    await settle();
    assert.deepEqual(items, [], "nothing before the line is complete");
    child.pushStderr(realLine.slice(half) + "\n");
    child.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "completed" },
      },
    });
    await done;

    assert.lengthOf(items, 1);
    assert.include(items[0], {
      type: "toolCall",
      toolName: "exec",
      status: "failed",
      error: `Codex could not run this tool: ${realError}`,
    });
  });

  it("stops reporting once the turn has finished", async function () {
    const items: CodexAppServerItemEvent[] = [];
    const done = waitForCodexAppServerTurnCompletion({
      proc,
      threadId: "thread-1",
      turnId: "turn-1",
      onItemCompleted: (item) => {
        items.push(item);
      },
    });
    child.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "completed" },
      },
    });
    await done;
    child.pushStderr(realLine + "\n");
    await settle();
    assert.deepEqual(items, []);
  });
});
