import { describe, expect, it } from "vitest";
import { ClaudeAgentSdkRuntimeClient } from "../src/providers/claude-agent-sdk-runtime-client.js";
import type { ProviderEvent } from "../src/runtime.js";

/**
 * A fake Claude Code CLI with the command queue the real one has (agent SDK
 * 0.3.220, CLI capability `msg_lifecycle_v1`), reproducing the message
 * sequences recorded from the real CLI:
 *
 * - a message pushed with priority "next" while a command runs is reported
 *   `queued`, then `started` at the command's next step, then `completed`
 *   just before the command's result: the turn has one result;
 * - a message still queued when the command's result is written runs next,
 *   as its own command with its own `system/init` and result.
 */
type Deferred = { promise: Promise<void>; resolve: () => void };
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createFakeCli(options: {
  capabilities?: string[];
  /** Released by the test: the running command reaches its next step. */
  step: Deferred;
  /** Released by the test: the running command writes its result. */
  finish: Deferred;
  answers: string[];
}) {
  const inbox: any[] = [];
  let wake: (() => void) | null = null;
  const take = async (): Promise<any> => {
    while (!inbox.length) await new Promise<void>((r) => (wake = r));
    return inbox.shift();
  };
  const pending = (): any[] => inbox.splice(0);
  const lifecycle = (uuid: string, state: string) => ({
    type: "command_lifecycle",
    command_uuid: uuid,
    state,
    session_id: "sess-steer",
  });
  const init = () => ({
    type: "system",
    subtype: "init",
    session_id: "sess-steer",
    capabilities: options.capabilities ?? [
      "interrupt_receipt_v1",
      "msg_lifecycle_v1",
    ],
  });
  return {
    queryImpl(args: { prompt: unknown }) {
      const prompt = args.prompt as AsyncIterable<any>;
      void (async () => {
        for await (const message of prompt) {
          inbox.push(message);
          wake?.();
        }
      })();
      return {
        async *[Symbol.asyncIterator]() {
          let answer = 0;
          let next = await take();
          for (;;) {
            yield init();
            await options.step.promise;
            const folded = pending();
            for (const steer of folded) {
              yield lifecycle(steer.uuid, "queued");
              yield lifecycle(steer.uuid, "started");
            }
            await options.finish.promise;
            const late = pending();
            for (const steer of late) yield lifecycle(steer.uuid, "queued");
            for (const steer of folded)
              yield lifecycle(steer.uuid, "completed");
            yield {
              type: "result",
              session_id: "sess-steer",
              result: options.answers[answer++] ?? "",
              is_error: false,
            };
            if (late.length) {
              // The drain loop starts what is still queued at once.
              next = late[0];
              yield lifecycle(next.uuid, "started");
              yield init();
              yield {
                type: "result",
                session_id: "sess-steer",
                result: options.answers[answer++] ?? "",
                is_error: false,
              };
              yield lifecycle(next.uuid, "completed");
            }
            next = await take();
          }
        },
        close() {},
      } as any;
    },
  };
}

async function startHotTurn(runtime: ClaudeAgentSdkRuntimeClient) {
  await runtime.retainHotRuntime(
    { conversationKey: "conv-steer", userMessage: "" },
    "mount-1",
  );
  const stream = await runtime.startTurn({
    conversationKey: "conv-steer",
    userMessage: "read the four files",
  });
  const events: ProviderEvent[] = [];
  const drained = (async () => {
    for await (const event of stream.events) events.push(event);
  })();
  return { events, drained };
}

async function waitFor(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("steering a hot Claude turn", () => {
  it("folds a steered message into the running turn and ends it once", async () => {
    const step = deferred();
    const finish = deferred();
    const cli = createFakeCli({ step, finish, answers: ["colors BANANA"] });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const { events, drained } = await startHotTurn(runtime);
    await waitFor(() => events.some((e) => e.type === "provider_event"));

    const steered = runtime.steerTurn({
      conversationKey: "conv-steer",
      text: "end with BANANA",
    });
    step.resolve();
    await expect(steered).resolves.toEqual({ status: "delivered" });
    finish.resolve();
    await drained;

    expect(
      events.filter((e) => e.type === "user_steering").map((e) => e.payload),
    ).toEqual([{ text: "end with BANANA" }]);
    const finals = events.filter((e) => e.type === "final");
    expect(finals).toHaveLength(1);
    expect(finals[0]?.payload.output).toBe("colors BANANA");
    // The bridge's own bookkeeping never reaches the plugin.
    expect(
      events.some(
        (e) =>
          e.type === "provider_event" &&
          e.payload.providerType === "command_lifecycle",
      ),
    ).toBe(false);
  });

  it("keeps the turn open for a steer the CLI runs after the command ended", async () => {
    const step = deferred();
    const finish = deferred();
    const cli = createFakeCli({ step, finish, answers: ["ALPHA", "BANANA"] });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const { events, drained } = await startHotTurn(runtime);
    step.resolve();
    await waitFor(() => events.some((e) => e.type === "provider_event"));

    // Sent after the command's last step: still queued at its result.
    const steered = runtime.steerTurn({
      conversationKey: "conv-steer",
      text: "end with BANANA",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    finish.resolve();
    await expect(steered).resolves.toEqual({ status: "delivered" });
    await drained;

    const finals = events.filter((e) => e.type === "final");
    expect(finals).toHaveLength(1);
    expect(finals[0]?.payload.output).toBe("ALPHA\n\nBANANA");
    expect(events.filter((e) => e.type === "user_steering")).toHaveLength(1);
  });

  it("refuses a conversation with no running turn", async () => {
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: createFakeCli({
        step: deferred(),
        finish: deferred(),
        answers: [],
      }).queryImpl,
    });
    await expect(
      runtime.steerTurn({ conversationKey: "conv-none", text: "hi" }),
    ).resolves.toEqual({ status: "rejected", reason: "no_active_turn" });
  });

  it("refuses a CLI that cannot report message lifecycles", async () => {
    const step = deferred();
    const finish = deferred();
    const cli = createFakeCli({
      step,
      finish,
      answers: ["done"],
      capabilities: ["interrupt_receipt_v1"],
    });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const { events, drained } = await startHotTurn(runtime);
    await waitFor(() => events.some((e) => e.type === "provider_event"));
    await expect(
      runtime.steerTurn({ conversationKey: "conv-steer", text: "hi" }),
    ).resolves.toMatchObject({ status: "rejected", reason: "failed" });
    step.resolve();
    finish.resolve();
    await drained;
  });
});
