import { assert } from "chai";
import { createAbortController } from "../src/utils/apiHelpers";
import {
  CodexAppServerProcess,
  waitForCodexAppServerTurnCompletion,
} from "../src/utils/codexAppServerProcess";
import {
  createFakeStdioProcess,
  type FakeStdioProcess,
} from "../test/helpers/fakeStdioProcess";

describe("workflow: stopping a Codex turn before its ID arrives", function () {
  this.timeout(15000);
  let child: FakeStdioProcess;
  let proc: CodexAppServerProcess;
  let releases: number;
  beforeEach(function () {
    child = createFakeStdioProcess();
    proc = CodexAppServerProcess.forTest(child, "codex app-server --test");
    proc.startForTest();
    releases = 0;
  });
  afterEach(async function () {
    await proc.destroyAndWait().catch(() => undefined);
  });

  // Control the order of the start response, completion, and interrupt reply.
  // A second conversation may keep this same connection alive throughout.
  async function stopDuringStart() {
    const controller = createAbortController();
    let started!: (id: string) => void;
    let failed!: (reason: Error) => void;
    const start = new Promise<string>((yes, no) => {
      started = yes;
      failed = no;
    });
    const result = waitForCodexAppServerTurnCompletion({
      proc,
      threadId: "one",
      startTurn: () => start,
      signal: controller.signal,
      interruptOnAbort: true,
      holdWhileInterrupting: () => () => {
        releases++;
      },
    }).then(
      () => "resolved",
      (error: Error) => error.name,
    );
    controller.abort();
    assert.equal(
      await result,
      "AbortError",
      "the UI stops without waiting for turn/start",
    );
    assert.isEmpty(child.sent(), "never interrupt a turn with an empty ID");
    assert.equal(proc.getActiveTurnCount(), 1);
    return { started, failed };
  }

  const complete = (threadId: string, id: string) =>
    child.emit({
      method: "turn/completed",
      params: { threadId, turn: { id, status: "completed" } },
    });

  // A marker sent after the event is a barrier for the asynchronous reader.
  async function drained() {
    const read = new Promise<void>((resolve) => {
      const off = proc.onNotification("test/marker", () => {
        off();
        resolve();
      });
    });
    child.emit({ method: "test/marker", params: {} });
    await read;
    await Zotero.Promise.delay(0);
  }

  it("interrupts only the returned ID and waits for its completion after a failed interrupt", async function () {
    const { started } = await stopDuringStart();
    started("first");
    await child.waitForSent(1);
    const request = child.sent()[0];
    assert.equal(request.method, "turn/interrupt");
    assert.deepEqual(request.params, { threadId: "one", turnId: "first" });
    child.emit({
      id: request.id,
      error: { code: -1, message: "already stopping" },
    });
    complete("two", "first");
    complete("one", "unrelated");
    await drained();
    assert.equal(releases, 0);
    complete("one", "first");
    await drained();
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
    assert.lengthOf(child.sent(), 1);
  });

  it("observes completion even before the failed interrupt response", async function () {
    const { started } = await stopDuringStart();
    started("first");
    await child.waitForSent(1);
    complete("one", "first");
    child.emit({
      id: child.sent()[0].id,
      error: { code: -1, message: "turn already completed" },
    });
    await drained();
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
  });

  it("does not interrupt an already completed turn when its ID arrives late", async function () {
    const { started } = await stopDuringStart();
    complete("one", "first");
    await drained();
    started("first");
    await drained();
    assert.isEmpty(child.sent());
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
  });

  it("releases a failed start without trying to interrupt a nonexistent turn", async function () {
    const { failed } = await stopDuringStart();
    failed(new Error("start failed"));
    await drained();
    assert.isEmpty(child.sent());
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
  });

  it("does not keep either hold if the process exits during start", async function () {
    const { started } = await stopDuringStart();
    const closed = new Promise<void>((resolve) =>
      proc.onClose(() => resolve()),
    );
    child.exit();
    await closed;
    started("late");
    await Zotero.Promise.delay(0);
    assert.isEmpty(child.sent());
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
  });

  it("releases once on a successful reply without needing a completion event", async function () {
    const { started } = await stopDuringStart();
    started("first");
    await child.waitForSent(1);
    child.emit({ id: child.sent()[0].id, result: {} });
    await drained();
    assert.equal(releases, 1);
    assert.equal(proc.getActiveTurnCount(), 0);
    complete("one", "first");
    await drained();
    assert.equal(releases, 1);
  });
});
