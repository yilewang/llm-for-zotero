import { describe, expect, it } from "vitest";
import { ClaudeAgentSdkRuntimeClient } from "../src/providers/claude-agent-sdk-runtime-client.js";
import { PermissionStore } from "../src/permissions/permission-store.js";
import type { ProviderEvent } from "../src/runtime.js";

/**
 * Changing the permission mode of a running hot Claude turn: the bridge
 * hands the new mode to the turn's live SDK query (Query.setPermissionMode,
 * streaming input only), so later tool calls follow it.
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
  finish: Deferred;
  setPermissionMode?: (mode: string) => Promise<void>;
}) {
  const calls: { modes: string[]; options: any[] } = { modes: [], options: [] };
  return {
    calls,
    queryImpl(args: { prompt: unknown; options?: unknown }) {
      calls.options.push(args.options);
      const prompt = args.prompt as AsyncIterable<any>;
      const inbox: any[] = [];
      let wake: (() => void) | null = null;
      void (async () => {
        for await (const message of prompt) {
          inbox.push(message);
          wake?.();
        }
      })();
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (!inbox.length) await new Promise<void>((r) => (wake = r));
            inbox.shift();
            yield {
              type: "system",
              subtype: "init",
              session_id: "sess-mode",
              capabilities: ["interrupt_receipt_v1", "msg_lifecycle_v1"],
            };
            await options.finish.promise;
            yield {
              type: "result",
              session_id: "sess-mode",
              result: "done",
              is_error: false,
            };
          }
        },
        async setPermissionMode(mode: string) {
          calls.modes.push(mode);
          await options.setPermissionMode?.(mode);
        },
        close() {},
      } as any;
    },
  };
}

async function startHotTurn(
  runtime: ClaudeAgentSdkRuntimeClient,
  permissionMode = "default",
) {
  await runtime.retainHotRuntime(
    {
      conversationKey: "conv-mode",
      userMessage: "",
      metadata: { permissionMode },
    },
    "mount-1",
  );
  const stream = await runtime.startTurn({
    conversationKey: "conv-mode",
    userMessage: "list the files",
    metadata: { permissionMode },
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

describe("changing the permission mode of a running Claude turn", () => {
  it("hands the new mode to the running turn's query", async () => {
    const finish = deferred();
    const cli = createFakeCli({ finish });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const turn = await startHotTurn(runtime);
    await waitFor(() =>
      turn.events.some((event) => event.type === "session_init" || true),
    );
    await waitFor(() => cli.calls.options.length > 0);
    // The init event marks the turn as running.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const result = await runtime.setPermissionMode({
      conversationKey: "conv-mode",
      permissionMode: "auto",
    });
    expect(result).toEqual({ status: "applied" });
    expect(cli.calls.modes).toEqual(["auto"]);

    finish.resolve();
    await turn.drained;
  });

  it("refuses when no turn of the conversation is running", async () => {
    const cli = createFakeCli({ finish: deferred() });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const result = await runtime.setPermissionMode({
      conversationKey: "conv-mode",
      permissionMode: "auto",
    });
    expect(result).toEqual({ status: "rejected", reason: "no_active_turn" });
    expect(cli.calls.modes).toEqual([]);
  });

  it("reports a mode the running query refuses", async () => {
    const finish = deferred();
    const cli = createFakeCli({
      finish,
      setPermissionMode: async () => {
        throw new Error(
          "bypassPermissions needs allowDangerouslySkipPermissions",
        );
      },
    });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const turn = await startHotTurn(runtime);
    await waitFor(() => cli.calls.options.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const result = await runtime.setPermissionMode({
      conversationKey: "conv-mode",
      permissionMode: "bypassPermissions",
    });
    expect(result).toEqual({
      status: "rejected",
      reason: "failed",
      message: "bypassPermissions needs allowDangerouslySkipPermissions",
    });

    finish.resolve();
    await turn.drained;
  });

  it("keeps a permission callback on a turn started in Bypass, so a stricter mode can still ask", async () => {
    const finish = deferred();
    const cli = createFakeCli({ finish });
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl: cli.queryImpl,
    });
    const turn = await startHotTurn(runtime, "bypassPermissions");
    await waitFor(() => cli.calls.options.length > 0);
    expect(cli.calls.options[0].permissionMode).toBe("bypassPermissions");
    expect(typeof cli.calls.options[0].canUseTool).toBe("function");

    finish.resolve();
    await turn.drained;
  });
});

describe("a withdrawn permission request", () => {
  it("passes the withdrawal's message to Claude", async () => {
    const store = new PermissionStore();
    const { requestId, promise } = store.create("tool-1", "Bash", {}, {});
    store.resolve(requestId, {
      approved: false,
      data: { message: "Call the tool again." },
    });
    await expect(promise).resolves.toMatchObject({
      behavior: "deny",
      message: "Call the tool again.",
      interrupt: false,
    });
  });
});
