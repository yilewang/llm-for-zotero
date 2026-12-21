import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ClaudeCodeRuntimeAdapter } from "../src/bridge/claude-code-runtime-adapter.js";
import { ClaudeAgentSdkRuntimeClient } from "../src/providers/claude-agent-sdk-runtime-client.js";
import { setCachedModels } from "../src/providers/model-resolver.js";
import { globalPermissionStore } from "../src/permissions/permission-store.js";
import { InMemorySessionMapper } from "../src/session-link/session-mapper.js";

function makeStream(items: unknown[]): any {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item;
      }
    },
  };
}

function makeFailingStream(error: Error): any {
  return {
    async *[Symbol.asyncIterator]() {
      throw error;
    },
    close() {},
  };
}

/**
 * A query that only reads metadata (the model list, the slash commands):
 * its prompt is a stream that never sends a message, and it has no
 * permission callback. A string prompt, even an empty one, would be sent to
 * the model as a message.
 */
function isMetadataRead(args: {
  prompt: unknown;
  options?: Record<string, unknown>;
}): boolean {
  return typeof args.prompt !== "string" && !args.options?.canUseTool;
}

function makeModelProbe(models: unknown[] = []): any {
  return {
    async supportedModels() {
      return models;
    },
    close() {},
    async return() {
      return undefined;
    },
  };
}

/**
 * What the real SDK sends to the Claude Code process when the runtime client
 * starts a cold turn: its command-line arguments and its `initialize`
 * control request. A fake process stands in for Claude Code, so the check
 * runs against the SDK's own option handling with no model call.
 */
async function captureSdkStartup(
  sdkQuery: (args: { prompt: unknown; options?: any }) => any,
  params: { appendSystemPrompt?: string; customInstruction?: string },
): Promise<{ args: string[]; initialize: Record<string, any> | undefined }> {
  const { PassThrough } = await import("node:stream");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let args: string[] = [];
  let pending = "";
  let resolveInitialize: (value: Record<string, any>) => void = () => {};
  const initialize = new Promise<Record<string, any>>((resolve) => {
    resolveInitialize = resolve;
  });
  stdin.on("data", (chunk) => {
    pending += String(chunk);
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      const message = JSON.parse(line);
      if (message?.request?.subtype === "initialize")
        resolveInitialize(message.request);
    }
  });
  const exitListeners: Array<(code: number | null, signal: null) => void> = [];
  const fakeProcess = {
    stdin,
    stdout,
    killed: false,
    exitCode: null as number | null,
    kill() {
      if (this.killed) return true;
      this.killed = true;
      this.exitCode = 0;
      stdout.end();
      for (const listener of exitListeners) listener(0, null);
      return true;
    },
    on(event: string, listener: (code: number | null, signal: null) => void) {
      if (event === "exit") exitListeners.push(listener);
    },
    once(event: string, listener: (code: number | null, signal: null) => void) {
      if (event === "exit") exitListeners.push(listener);
    },
    off() {},
  };
  const runtime = new ClaudeAgentSdkRuntimeClient({
    appendSystemPrompt: params.appendSystemPrompt,
    queryImpl: ((queryArgs: { prompt: unknown; options?: any }) =>
      sdkQuery({
        prompt: queryArgs.prompt,
        options: {
          ...queryArgs.options,
          pathToClaudeCodeExecutable: process.execPath,
          spawnClaudeCodeProcess(spawnOptions: { args: string[] }) {
            args = spawnOptions.args;
            return fakeProcess;
          },
        },
      })) as any,
  });
  const turn = await runtime.startTurn({
    conversationKey: "conv-sdk-startup",
    userMessage: "hello",
    metadata: params.customInstruction
      ? { customInstruction: params.customInstruction }
      : undefined,
  });
  const drained = (async () => {
    try {
      for await (const _event of turn.events) void _event;
    } catch {
      // The fake process ends without answering; the turn fails after.
    }
  })();
  const request = await Promise.race([
    initialize,
    new Promise<undefined>((resolve) => setTimeout(resolve, 5_000)),
  ]);
  fakeProcess.kill();
  await Promise.race([
    drained,
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  return { args, initialize: request };
}

/**
 * What a query writes to the Claude Code process in its first moments: the
 * types of the messages on stdin and the command-line arguments. A fake
 * process stands in for Claude Code and never answers.
 */
async function captureSdkInput(
  run: (
    query: (args: { prompt: unknown; options?: any }) => any,
  ) => Promise<unknown>,
): Promise<{ args: string[]; messageTypes: string[] }> {
  const { query: sdkQuery } = await import("@anthropic-ai/claude-agent-sdk");
  const { PassThrough } = await import("node:stream");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let args: string[] = [];
  const messageTypes: string[] = [];
  let pending = "";
  stdin.on("data", (chunk) => {
    pending += String(chunk);
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      try {
        messageTypes.push(String(JSON.parse(line)?.type));
      } catch {
        messageTypes.push("unparsed");
      }
    }
  });
  const exitListeners: Array<(code: number | null, signal: null) => void> = [];
  const fakeProcess = {
    stdin,
    stdout,
    killed: false,
    exitCode: null as number | null,
    kill() {
      if (this.killed) return true;
      this.killed = true;
      this.exitCode = 0;
      stdout.end();
      for (const listener of exitListeners) listener(0, null);
      return true;
    },
    on(event: string, listener: (code: number | null, signal: null) => void) {
      if (event === "exit") exitListeners.push(listener);
    },
    once(event: string, listener: (code: number | null, signal: null) => void) {
      if (event === "exit") exitListeners.push(listener);
    },
    off() {},
  };
  const work = run((queryArgs) =>
    (sdkQuery as any)({
      prompt: queryArgs.prompt,
      options: {
        ...queryArgs.options,
        pathToClaudeCodeExecutable: process.execPath,
        spawnClaudeCodeProcess(spawnOptions: { args: string[] }) {
          args = spawnOptions.args;
          return fakeProcess;
        },
      },
    }),
  ).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 600));
  fakeProcess.kill();
  await Promise.race([
    work,
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  return { args, messageTypes };
}

const temporaryDirectories = new Set<string>();

async function createPdfFile(
  name = "paper.pdf",
  contents = "%PDF-1.4\n% test\n",
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "cc-l4z-pdf-"));
  temporaryDirectories.add(directory);
  const path = join(directory, name);
  await writeFile(path, contents);
  return path;
}

/** A prompt's text parts: the string itself, or each text block streamed. */
async function readPromptParts(prompt: unknown): Promise<string[]> {
  if (typeof prompt === "string") return [prompt];
  const parts: string[] = [];
  for await (const message of prompt as AsyncIterable<any>) {
    const content = message?.message?.content;
    if (typeof content === "string") parts.push(content);
    else
      for (const block of content || [])
        if (block?.type === "text") parts.push(block.text);
  }
  return parts;
}

function stringifyJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

async function nextEvent(
  iterator: AsyncIterator<any>,
  timeoutMs = 1_000,
): Promise<IteratorResult<any>> {
  return Promise.race([
    iterator.next(),
    new Promise<IteratorResult<any>>((_, reject) => {
      setTimeout(
        () => reject(new Error("Timed out waiting for event")),
        timeoutMs,
      );
    }),
  ]);
}

describe("ClaudeAgentSdkRuntimeClient", () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const originalDefaultMythosModel = process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL;

  afterEach(async () => {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    if (originalUserProfile === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = originalUserProfile;
    }
    if (originalDefaultMythosModel === undefined) {
      delete process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL;
    } else {
      process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = originalDefaultMythosModel;
    }
    globalPermissionStore.cleanup();
    await Promise.all(
      Array.from(temporaryDirectories, (directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
    );
    temporaryDirectories.clear();
  });

  it("passes resume/allowedTools into query options and maps messages", async () => {
    let seenPrompt = "";
    let seenOptions: Record<string, unknown> = {};

    const runtime = new ClaudeAgentSdkRuntimeClient({
      settingSources: ["user", "project"],
      queryImpl(args) {
        seenPrompt = typeof args.prompt === "string" ? args.prompt : "";
        seenOptions = args.options;
        return makeStream([
          { type: "system", session_id: "session-new", subtype: "init" },
          {
            type: "assistant",
            session_id: "session-new",
            message: { content: [{ type: "text", text: "hi" }] },
          },
          {
            type: "result",
            session_id: "session-new",
            result: "hi",
            is_error: false,
          },
        ]);
      },
    });

    const mcpServers = {
      llm_for_zotero: {
        type: "http",
        url: "http://127.0.0.1:23119/llm-for-zotero/mcp",
        headers: { Authorization: "Bearer token-1" },
      },
    };

    const stream = await runtime.startTurn({
      conversationKey: "conv-1",
      userMessage: "hello",
      providerSessionId: "session-old",
      allowedTools: ["Read", "Bash"],
      mcpServers,
    });

    expect(seenPrompt).toBe("hello");
    expect(seenOptions.resume).toBe("session-old");
    expect(seenOptions.allowedTools).toEqual(["Read", "Bash"]);
    expect(seenOptions.mcpServers).toEqual(mcpServers);

    const types: string[] = [];
    for await (const event of stream.events) {
      types.push(event.type);
    }

    expect(types).toEqual([
      "provider_event",
      "provider_event",
      "provider_event",
      "status",
      "provider_event",
      "message_delta",
      "provider_event",
      "final",
    ]);
  });

  it("places the plugin's turn context before the user's words", async () => {
    let seenPrompt = "";

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenPrompt = typeof args.prompt === "string" ? args.prompt : "";
        return makeStream([
          { type: "system", session_id: "session-scope", subtype: "init" },
          {
            type: "result",
            session_id: "session-scope",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const turnContext = [
      "Zotero context for this turn:",
      'Collection 1: name="Computational_Psychiatry", collectionId=42',
      'Selected text 1 [source=model response]:\n"""\nAttention weighs every token.\n"""\nQuestion about this text:\nWhy?',
    ].join("\n");
    const stream = await runtime.startTurn({
      conversationKey: "conv-scope",
      userMessage: "I don't get this sentence.",
      runtimeRequest: { turnContext },
    });

    for await (const _event of stream.events) {
      // Drain the provider stream so the runtime reaches its final state.
    }

    expect(seenPrompt).toBe(`${turnContext}\n\nI don't get this sentence.`);
  });

  it("passes exact current-turn PDF paths and enforces path-scoped Read access", async () => {
    const firstPdf = await createPdfFile("paper a.pdf");
    const secondPdf = await createPdfFile("paper\nβ\u2028.pdf");
    let seenPrompt = "";
    let seenOptions: Record<string, unknown> = {};
    const runtime = new ClaudeAgentSdkRuntimeClient({
      additionalDirectories: ["/legacy-root"],
      queryImpl(args) {
        seenPrompt = typeof args.prompt === "string" ? args.prompt : "";
        seenOptions = args.options;
        return makeStream([
          { type: "system", session_id: "session-pdf", subtype: "init" },
          {
            type: "result",
            session_id: "session-pdf",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-pdf",
      userMessage: "compare them",
      runtimeRequest: {
        localDocuments: [
          {
            kind: "local_pdf",
            sourceKey: "zotero-pdf:10:20",
            itemId: 10,
            contextItemId: 20,
            title: "Paper A",
            name: "paper a.pdf",
            mimeType: "application/pdf",
            absolutePath: firstPdf,
          },
          {
            kind: "local_pdf",
            sourceKey: "zotero-pdf:11:21",
            itemId: 11,
            contextItemId: 21,
            title: "Paper B",
            name: "paper β.pdf",
            mimeType: "application/pdf",
            absolutePath: secondPdf,
          },
        ],
      },
    });
    for await (const _event of stream.events) {
      // Drain.
    }

    expect(seenPrompt).toContain("zotero-pdf:10:20");
    expect(seenPrompt).toContain(`"absolutePath":${stringifyJson(firstPdf)}`);
    expect(seenPrompt).toContain("zotero-pdf:11:21");
    expect(seenPrompt).toContain(`"absolutePath":${stringifyJson(secondPdf)}`);
    expect(seenPrompt).not.toContain(`"absolutePath":"${secondPdf}"`);
    expect(seenPrompt).toContain("\\u2028");
    expect(seenPrompt).toContain("Do not substitute sibling attachments");
    expect(seenPrompt.trim()).toMatch(
      /Raw PDF transport policy[\s\S]*instead of falling back\.$/,
    );
    expect(seenOptions.additionalDirectories).toEqual([
      dirname(firstPdf),
      dirname(secondPdf),
    ]);
    expect(seenOptions.allowedTools).toBeUndefined();
    const hooks = seenOptions.hooks as {
      PreToolUse?: Array<{
        matcher?: string;
        hooks?: Array<
          (
            input: unknown,
            toolUseId: string | undefined,
            options: unknown,
          ) => Promise<unknown>
        >;
      }>;
    };
    const readMatcher = hooks.PreToolUse?.[0];
    const readHook = readMatcher?.hooks?.[0];
    expect(readMatcher?.matcher).toBe("Read");
    expect(readHook).toBeTypeOf("function");
    await expect(
      readHook?.(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: firstPdf },
          tool_use_id: "read-selected",
        },
        "read-selected",
        {},
      ),
    ).resolves.toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
    await expect(
      readHook?.(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: join(dirname(firstPdf), "sibling.pdf") },
          tool_use_id: "read-sibling",
        },
        "read-sibling",
        {},
      ),
    ).resolves.toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      },
    });
    expect(seenOptions.persistSession).toBe(false);
    expect(seenOptions.resume).toBeUndefined();
    expect(seenOptions.continue).toBe(false);
    expect(stream.providerSessionId).toBeUndefined();
  });

  describe("subagents stay inside the turn", () => {
    type HookFn = (
      input: unknown,
      toolUseId: string | undefined,
      options: unknown,
    ) => Promise<any>;
    type Matcher = { matcher?: string; hooks?: HookFn[] };

    async function runTurn(
      request: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      let seenOptions: Record<string, unknown> = {};
      const runtime = new ClaudeAgentSdkRuntimeClient({
        queryImpl(args) {
          seenOptions = args.options;
          return makeStream([
            {
              type: "result",
              session_id: "session-sub",
              result: "ok",
              is_error: false,
            },
          ]);
        },
      });
      const stream = await runtime.startTurn({
        conversationKey: "conv-sub",
        userMessage: "review",
        ...request,
      } as any);
      for await (const _event of stream.events) void _event;
      return seenOptions;
    }

    function agentHook(options: Record<string, unknown>): HookFn {
      const hooks = options.hooks as { PreToolUse?: Matcher[] };
      const matcher = hooks.PreToolUse?.find((entry) =>
        entry.matcher?.split("|").includes("Agent"),
      );
      expect(matcher).toBeDefined();
      return matcher!.hooks![0]!;
    }

    function preToolUse(toolName: string, toolInput: unknown) {
      return {
        hook_event_name: "PreToolUse",
        tool_name: toolName,
        tool_input: toolInput,
        tool_use_id: "toolu-1",
      };
    }

    it("turns a background or unset subagent call into a foreground one", async () => {
      const hook = agentHook(await runTurn({}));
      const base = {
        description: "Skim batch",
        prompt: "Read these papers",
        subagent_type: "paper-reader",
        name: "batch-1",
      };
      for (const toolName of ["Agent", "Task"]) {
        for (const input of [
          { ...base, run_in_background: true },
          { ...base },
          { ...base, run_in_background: false },
        ]) {
          await expect(
            hook(preToolUse(toolName, input), "toolu-1", {}),
          ).resolves.toEqual({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              updatedInput: { ...base, run_in_background: false },
            },
          });
        }
      }
    });

    it("ignores other tools", async () => {
      const hook = agentHook(await runTurn({}));
      await expect(
        hook(
          preToolUse("TaskCreate", { subject: "x", run_in_background: true }),
          "toolu-1",
          {},
        ),
      ).resolves.toEqual({ continue: true });
      await expect(
        hook(
          { hook_event_name: "PostToolUse", tool_name: "Agent" },
          "toolu-1",
          {},
        ),
      ).resolves.toEqual({ continue: true });
    });

    it("keeps the Read hook next to the subagent hook on a PDF turn", async () => {
      const pdfPath = await createPdfFile();
      const options = await runTurn({
        runtimeRequest: {
          localDocuments: [
            {
              kind: "local_pdf",
              sourceKey: "zotero-pdf:10:20",
              itemId: 10,
              contextItemId: 20,
              title: "Paper",
              name: "paper.pdf",
              mimeType: "application/pdf",
              absolutePath: pdfPath,
            },
          ],
        },
      });
      const matchers = (options.hooks as { PreToolUse: Matcher[] }).PreToolUse;
      expect(matchers.map((entry) => entry.matcher)).toEqual([
        "Read",
        "Agent|Task",
      ]);
      expect(typeof agentHook(options)).toBe("function");
    });

    it("registers no paper-reader subagent, even when an older plugin names its tools", async () => {
      const readTools = [
        "mcp__llm_for_zotero__library_search",
        "mcp__llm_for_zotero__paper_read",
      ];
      const options = await runTurn({
        allowedTools: readTools,
        metadata: { paperReaderTools: readTools },
      });
      expect(options.agents).toBeUndefined();
      expect(options.paperReaderTools).toBeUndefined();
      expect(typeof agentHook(options)).toBe("function");
    });

    it("defines no agent when the plugin names no read tools", async () => {
      const options = await runTurn({});
      expect(options.agents).toBeUndefined();
    });
  });

  it("emits Claude's steps as a codex_progress snapshot on the turn", async () => {
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        return makeStream([
          { type: "system", session_id: "session-steps", subtype: "init" },
          {
            type: "assistant",
            session_id: "session-steps",
            parent_tool_use_id: null,
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "todo-1",
                  name: "TodoWrite",
                  input: {
                    todos: [
                      {
                        content: "Screen papers",
                        status: "in_progress",
                        activeForm: "Screening papers",
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            type: "result",
            session_id: "session-steps",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    const stream = await runtime.startTurn({
      conversationKey: "conv-steps",
      userMessage: "review",
    });
    const progress: any[] = [];
    for await (const event of stream.events) {
      if (event.type === "codex_progress") progress.push(event);
    }
    expect(progress).toHaveLength(1);
    expect(progress[0].payload).toMatchObject({
      itemId: "codex-plan-checklist",
      runtime: "claude",
      steps: [{ content: "Screen papers", status: "in_progress" }],
    });
  });

  it("sends a slash command after the turn's quoted context, as its own part", async () => {
    const seen: unknown[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seen.push(args.prompt);
        return makeStream([
          { type: "result", session_id: "s", result: "ok", is_error: false },
        ]);
      },
    });
    const quoted = await runtime.startTurn({
      conversationKey: "conv-slash-quote",
      userMessage: "/explain-simply",
      runtimeRequest: {
        turnContext:
          'Selected text 1 [source=model response]:\n"""\nAttention weighs tokens.\n"""',
      },
    });
    for await (const _event of quoted.events) void _event;
    const bare = await runtime.startTurn({
      conversationKey: "conv-slash-bare",
      userMessage: "/cost",
    });
    for await (const _event of bare.events) void _event;

    expect(await readPromptParts(seen[0])).toEqual([
      'Selected text 1 [source=model response]:\n"""\nAttention weighs tokens.\n"""',
      "/explain-simply",
    ]);
    // With nothing to add, the command goes as it is.
    expect(seen[1]).toBe("/cost");
  });

  it("keeps an explicitly invoked skill on a PDF turn", async () => {
    const pdfPath = await createPdfFile();
    let seenPrompt: unknown;
    let seenOptions: Record<string, unknown> = {};
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenPrompt = args.prompt;
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-skill",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-pdf-skill",
      userMessage: "/my-pdf-skill answer with my format",
      allowedTools: ["Read", "Skill"],
      runtimeRequest: {
        localDocuments: [
          {
            kind: "local_pdf",
            sourceKey: "zotero-pdf:10:20",
            itemId: 10,
            contextItemId: 20,
            title: "Paper",
            name: "paper.pdf",
            mimeType: "application/pdf",
            absolutePath: pdfPath,
          },
        ],
      },
    });
    for await (const _event of stream.events) void _event;

    // The command goes alone as the last part, so Claude Code runs it with
    // its own arguments; the PDF goes in a part before it.
    const parts = await readPromptParts(seenPrompt);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain(pdfPath);
    expect(parts[1]).toBe("/my-pdf-skill answer with my format");
    expect(seenOptions.allowedTools).toEqual(["Skill"]);
    expect(seenOptions.settingSources).toEqual(["user", "project", "local"]);
  });

  it("does not carry ephemeral PDF usage into auto-compaction", async () => {
    const pdfPath = await createPdfFile();
    const seenPrompts: string[] = [];
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCount += 1;
        seenPrompts.push(
          typeof args.prompt === "string" ? args.prompt : "[stream]",
        );
        if (queryCount === 1) {
          return makeStream([
            {
              type: "assistant",
              session_id: "ephemeral-pdf-session",
              message: {
                content: [{ type: "text", text: "summary" }],
                usage: { input_tokens: 90, output_tokens: 1 },
              },
            },
            {
              type: "result",
              session_id: "ephemeral-pdf-session",
              result: "summary",
              is_error: false,
              modelUsage: { sonnet: { contextWindow: 100 } },
            },
          ]);
        }
        return makeStream([
          {
            type: "result",
            session_id: "persistent-session",
            result: "follow-up answer",
            is_error: false,
          },
        ]);
      },
    });

    const pdfTurn = await runtime.startTurn({
      conversationKey: "conv-pdf-usage",
      userMessage: "read it",
      metadata: {
        claudeAutoCompactEligible: true,
        claudeAutoCompactThresholdPercent: 80,
      },
      runtimeRequest: {
        localDocuments: [
          {
            kind: "local_pdf",
            sourceKey: "zotero-pdf:10:20",
            itemId: 10,
            contextItemId: 20,
            title: "Paper",
            name: "paper.pdf",
            mimeType: "application/pdf",
            absolutePath: pdfPath,
          },
        ],
      },
    });
    for await (const _event of pdfTurn.events) void _event;

    const followUp = await runtime.startTurn({
      conversationKey: "conv-pdf-usage",
      userMessage: "keep this follow-up",
      metadata: {
        claudeAutoCompactEligible: true,
        claudeAutoCompactThresholdPercent: 80,
      },
    });
    for await (const _event of followUp.events) void _event;

    expect(seenPrompts[1]).toBe("keep this follow-up");
  });

  it("rejects the whole malformed local PDF batch before SDK query", async () => {
    let queryCalls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        queryCalls += 1;
        return makeStream([]);
      },
    });

    await expect(
      runtime.startTurn({
        conversationKey: "conv-invalid-pdf",
        userMessage: "read it",
        runtimeRequest: {
          localDocuments: [
            {
              kind: "local_pdf",
              sourceKey: "zotero-pdf:10:999",
              itemId: 10,
              contextItemId: 20,
              title: "Wrong identity",
              name: "paper.pdf",
              mimeType: "application/pdf",
              absolutePath: "/papers/paper.pdf",
            },
          ],
        },
      }),
    ).rejects.toThrow("Invalid local PDF resource batch");
    expect(queryCalls).toBe(0);
  });

  it("rejects an invalid file atomically before SDK query", async () => {
    const validPdf = await createPdfFile("valid.pdf");
    const invalidPdf = await createPdfFile("invalid.pdf", "not a PDF");
    let queryCalls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        queryCalls += 1;
        return makeStream([]);
      },
    });

    await expect(
      runtime.startTurn({
        conversationKey: "conv-invalid-file",
        userMessage: "compare",
        runtimeRequest: {
          localDocuments: [
            {
              kind: "local_pdf",
              sourceKey: "zotero-pdf:10:20",
              itemId: 10,
              contextItemId: 20,
              title: "Valid",
              name: "valid.pdf",
              mimeType: "application/pdf",
              absolutePath: validPdf,
            },
            {
              kind: "local_pdf",
              sourceKey: "zotero-pdf:11:21",
              itemId: 11,
              contextItemId: 21,
              title: "Invalid",
              name: "invalid.pdf",
              mimeType: "application/pdf",
              absolutePath: invalidPdf,
            },
          ],
        },
      }),
    ).rejects.toThrow("zotero-pdf:11:21");
    expect(queryCalls).toBe(0);
  });

  it("does not request live context usage after normal final results", async () => {
    let contextUsageCalls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        return {
          async *[Symbol.asyncIterator]() {
            yield {
              type: "system",
              session_id: "session-final",
              subtype: "init",
            };
            yield {
              type: "result",
              session_id: "session-final",
              result: "done",
              is_error: false,
            };
          },
          async getContextUsage() {
            contextUsageCalls += 1;
            throw new Error("getContextUsage should not be called after final");
          },
          close() {},
        } as any;
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-final-context",
      userMessage: "hello",
    });
    const types: string[] = [];
    for await (const event of stream.events) {
      types.push(event.type);
    }

    expect(types).toContain("final");
    expect(contextUsageCalls).toBe(0);
  });

  it("emits SDK canUseTool permission requests on cold streams before resolution", async () => {
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        const canUseTool = args.options.canUseTool as (
          toolName: string,
          input: Record<string, unknown>,
          options: {
            signal: AbortSignal;
            title?: string;
            description?: string;
            displayName?: string;
            toolUseID: string;
          },
        ) => Promise<{ behavior: string }>;
        return {
          async *[Symbol.asyncIterator]() {
            const result = await canUseTool(
              "Bash",
              { command: "mkdir -p .claude/skills/example" },
              {
                signal: new AbortController().signal,
                title: "Allow Bash?",
                description: "Claude wants to create a skill directory.",
                displayName: "Bash",
                toolUseID: "tool-use-cold-permission",
              },
            );
            yield {
              type: "result",
              session_id: "session-permission",
              result: result.behavior,
              is_error: false,
            };
          },
          close() {},
        } as any;
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-permission-cold",
      userMessage: "install a skill",
    });
    const iterator = stream.events[Symbol.asyncIterator]();
    let confirmation: any;
    for (let i = 0; i < 5; i += 1) {
      const next = await nextEvent(iterator);
      if (next.done) break;
      if (next.value.type === "confirmation_required") {
        confirmation = next.value;
        break;
      }
    }

    expect(confirmation?.payload?.requestId).toMatch(/^perm-/);
    expect(confirmation?.payload?.action?.toolName).toBe("Bash");
    expect(
      globalPermissionStore.resolve(confirmation.payload.requestId, {
        approved: true,
      }),
    ).toBe(true);

    const remainingTypes: string[] = [];
    for (;;) {
      const next = await nextEvent(iterator);
      if (next.done) break;
      remainingTypes.push(next.value.type);
    }
    expect(remainingTypes).toContain("final");
  });

  it("keeps the host permission callback in yolo/bypass mode, for a stricter mode set mid-turn", async () => {
    let seenOptions: Record<string, unknown> = {};
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-yolo",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-yolo-permission",
      userMessage: "edit a file",
      metadata: {
        permissionMode: "yolo",
      },
    });
    for await (const _event of stream.events) {
      void _event;
    }

    expect(seenOptions.permissionMode).toBe("bypassPermissions");
    expect(seenOptions.allowDangerouslySkipPermissions).toBe(true);
    expect(typeof seenOptions.canUseTool).toBe("function");
    expect(globalPermissionStore.pendingCount()).toBe(0);
  });

  it("accepts all six canonical Claude Code permission modes", async () => {
    const seenModes: unknown[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenModes.push(args.options.permissionMode);
        return makeStream([
          {
            type: "result",
            session_id: "session-mode",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    for (const permissionMode of [
      "default",
      "acceptEdits",
      "plan",
      "auto",
      "dontAsk",
      "bypassPermissions",
    ]) {
      const stream = await runtime.startTurn({
        conversationKey: `conv-mode-${permissionMode}`,
        userMessage: "test permissions",
        metadata: { permissionMode },
      });
      for await (const _event of stream.events) {
        void _event;
      }
    }

    expect(seenModes).toEqual([
      "default",
      "acceptEdits",
      "plan",
      "auto",
      "dontAsk",
      "bypassPermissions",
    ]);
  });

  it("resolves the same permission mode and callback with and without a local PDF", async () => {
    const pdfPath = await createPdfFile();
    const seen: Array<{
      permissionMode: unknown;
      hasCanUseTool: boolean;
      allowedTools: unknown;
      additionalDirectories: unknown;
    }> = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seen.push({
          permissionMode: args.options.permissionMode,
          hasCanUseTool: typeof args.options.canUseTool === "function",
          allowedTools: args.options.allowedTools,
          additionalDirectories: args.options.additionalDirectories,
        });
        return makeStream([
          {
            type: "result",
            session_id: "session-pdf-mode",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    const allowedTools = ["mcp__zotero__paper_read"];

    for (const permissionMode of ["default", "auto", "bypassPermissions"]) {
      for (const withPdf of [false, true]) {
        const stream = await runtime.startTurn({
          conversationKey: `conv-pdf-mode-${permissionMode}-${withPdf}`,
          userMessage: "edit the note",
          allowedTools,
          metadata: { permissionMode },
          runtimeRequest: withPdf
            ? {
                localDocuments: [
                  {
                    kind: "local_pdf",
                    sourceKey: "zotero-pdf:10:20",
                    itemId: 10,
                    contextItemId: 20,
                    title: "Paper A",
                    name: "paper.pdf",
                    mimeType: "application/pdf",
                    absolutePath: pdfPath,
                  },
                ],
              }
            : {},
        });
        for await (const _event of stream.events) {
          void _event;
        }
      }
    }

    // The PDF turn reads from the PDF's folder; the plain turn has none.
    const pdfDirectories = [dirname(pdfPath)];
    expect(seen).toEqual(
      [
        ["default", true],
        ["auto", true],
        ["bypassPermissions", true],
      ].flatMap(([permissionMode, hasCanUseTool]) => [
        {
          permissionMode,
          hasCanUseTool,
          allowedTools,
          additionalDirectories: undefined,
        },
        {
          permissionMode,
          hasCanUseTool,
          allowedTools,
          additionalDirectories: pdfDirectories,
        },
      ]),
    );
    expect(globalPermissionStore.pendingCount()).toBe(0);
  });

  it("reports administrative availability from effective Claude settings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "cc-l4z-permissions-"));
    temporaryDirectories.add(cwd);
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd,
      queryImpl() {
        return makeStream([]);
      },
      async resolveSettingsImpl() {
        return {
          effective: {
            disableAutoMode: "disable",
            permissions: {
              defaultMode: "plan",
              disableBypassPermissionsMode: "disable",
            },
          },
        };
      },
    });

    const catalog = await runtime.listPermissionModes({
      settingSources: ["user", "project", "local"],
    });

    expect(catalog.configuredDefaultMode).toBe("plan");
    expect(catalog.modes.map((mode) => mode.id)).toEqual([
      "plan",
      "dontAsk",
      "default",
      "acceptEdits",
      "auto",
      "bypassPermissions",
    ]);
    expect(catalog.modes.find((mode) => mode.id === "auto")).toMatchObject({
      available: false,
    });
    expect(
      catalog.modes.find((mode) => mode.id === "bypassPermissions"),
    ).toMatchObject({ available: false });
  });

  it("ignores frontend model metadata by default", async () => {
    let seenOptions: Record<string, unknown> = {};

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-1",
      userMessage: "hello",
      metadata: { model: "gemini-3.1-pro-preview", activeItemId: 123 },
    });

    expect(seenOptions.model).toBeUndefined();
    expect(seenOptions.activeItemId).toBe(123);
  });

  it("can forward frontend model metadata when explicitly enabled", async () => {
    let seenOptions: Record<string, unknown> = {};

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-1",
      userMessage: "hello",
      metadata: { model: "gemini-3.1-pro-preview" },
    });

    expect(seenOptions.model).toBe("gemini-3.1-pro-preview");
  });

  it("forwards every non-empty model value exactly, including future aliases", async () => {
    const seenModels: unknown[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        seenModels.push(args.options.model);
        return makeStream([
          {
            type: "result",
            session_id: "session-model-forwarding",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    for (const model of [
      "default",
      "auto",
      "FutureProvider/Model-X",
      "Claude-Mythos-6[1m]",
    ]) {
      await runtime.startTurn({
        conversationKey: `conv-${model}`,
        userMessage: "hello",
        metadata: { model },
      });
    }

    expect(seenModels).toEqual([
      "default",
      "auto",
      "FutureProvider/Model-X",
      "Claude-Mythos-6[1m]",
    ]);
  });

  it("returns the ordered structured SDK catalog without lossy suffix normalization", async () => {
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        queryCount += 1;
        return makeModelProbe([
          {
            value: "default",
            resolvedModel: "claude-opus-5[1m]",
            displayName: "Default",
            description: "Current account default",
            supportsEffort: true,
            supportedEffortLevels: ["low", "xhigh", "max"],
            supportsAdaptiveThinking: true,
            supportsFastMode: false,
            supportsAutoMode: true,
          },
          {
            value: "claude-fable-5[1m]",
            displayName: "Fable",
            description: "Future model family",
          },
          {
            value: "default",
            displayName: "Duplicate should not replace first",
            description: "Duplicate",
          },
        ]);
      },
    });

    const [first, concurrent] = await Promise.all([
      runtime.listModels({ settingSources: ["user"] }),
      runtime.listModels({ settingSources: ["user"] }),
    ]);

    expect(queryCount).toBe(1);
    expect(first).toEqual([
      {
        value: "default",
        resolvedModel: "claude-opus-5[1m]",
        displayName: "Default",
        description: "Current account default",
        supportsEffort: true,
        supportedEffortLevels: ["low", "xhigh", "max"],
        supportsAdaptiveThinking: true,
        supportsFastMode: false,
        supportsAutoMode: true,
      },
      {
        value: "claude-fable-5[1m]",
        displayName: "Fable",
        description: "Future model family",
      },
    ]);
    expect(concurrent).toEqual(first);
  });

  it("bypasses both model catalog caches for an explicit refresh", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-refresh-"));
    temporaryDirectories.add(directory);
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        queryCount += 1;
        return makeModelProbe([{ value: `Catalog-${queryCount}` }]);
      },
    });

    const first = await runtime.listModels();
    const cached = await runtime.listModels();
    const refreshed = await runtime.listModels({ forceRefresh: true });

    expect(first).toEqual([{ value: "Catalog-1" }]);
    expect(cached).toEqual(first);
    expect(refreshed).toEqual([{ value: "Catalog-2" }]);
    expect(queryCount).toBe(2);
  });

  it("does not let an older model probe overwrite a forced refresh", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "cc-l4z-model-refresh-race-"),
    );
    temporaryDirectories.add(directory);
    let resolveOlder!: (models: unknown[]) => void;
    let resolveForced!: (models: unknown[]) => void;
    let markOlderStarted!: () => void;
    let markForcedStarted!: () => void;
    const olderModels = new Promise<unknown[]>((resolve) => {
      resolveOlder = resolve;
    });
    const forcedModels = new Promise<unknown[]>((resolve) => {
      resolveForced = resolve;
    });
    const olderStarted = new Promise<void>((resolve) => {
      markOlderStarted = resolve;
    });
    const forcedStarted = new Promise<void>((resolve) => {
      markForcedStarted = resolve;
    });
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        queryCount += 1;
        const probeNumber = queryCount;
        return {
          async supportedModels() {
            if (probeNumber === 1) {
              markOlderStarted();
              return olderModels;
            }
            markForcedStarted();
            return forcedModels;
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
    });

    const olderRequest = runtime.listModels();
    await olderStarted;
    const forcedRequest = runtime.listModels({ forceRefresh: true });
    await forcedStarted;
    resolveForced([{ value: "FreshModel" }]);
    expect(await forcedRequest).toEqual([{ value: "FreshModel" }]);
    resolveOlder([{ value: "StaleModel" }]);
    expect(await olderRequest).toEqual([{ value: "StaleModel" }]);

    expect(await runtime.listModels()).toEqual([{ value: "FreshModel" }]);
    expect(queryCount).toBe(2);
  });

  it("invalidates the model catalog when selected settings contents change", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "cc-l4z-model-settings-identity-"),
    );
    temporaryDirectories.add(directory);
    const settingsDirectory = join(directory, ".claude");
    const settingsPath = join(settingsDirectory, "settings.json");
    await mkdir(settingsDirectory, { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ model: "FirstModel" }));
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        queryCount += 1;
        return makeModelProbe([{ value: `Catalog-${queryCount}` }]);
      },
    });

    const first = await runtime.listModels();
    await writeFile(settingsPath, JSON.stringify({ model: "SecondModel" }));
    const second = await runtime.listModels();

    expect(first).toEqual([{ value: "Catalog-1" }]);
    expect(second).toEqual([{ value: "Catalog-2" }]);
    expect(queryCount).toBe(2);
  });

  it("probes and caches model catalogs by the contained scoped cwd", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-scope-"));
    temporaryDirectories.add(directory);
    const seenCwds: string[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      queryImpl({ options }) {
        seenCwds.push(String(options.cwd));
        return makeModelProbe([{ value: `ScopedModel-${seenCwds.length}` }]);
      },
    });
    const firstScope =
      "profile-test/scopes/paper/profile-test:1:42/conversations/0042";
    const secondScope =
      "profile-test/scopes/paper/profile-test:1:43/conversations/0043";

    const first = await runtime.listModels({
      settingSources: ["project", "local"],
      runtimeCwdRelative: firstScope,
    });
    const cachedFirst = await runtime.listModels({
      settingSources: ["project", "local"],
      runtimeCwdRelative: firstScope,
    });
    const second = await runtime.listModels({
      settingSources: ["project", "local"],
      runtimeCwdRelative: secondScope,
    });
    const rejectedEscape = await runtime.listModels({
      settingSources: ["project", "local"],
      runtimeCwdRelative: "../../outside-runtime-root",
    });

    expect(seenCwds).toEqual([
      resolve(directory, firstScope),
      resolve(directory, secondScope),
      resolve(directory),
    ]);
    expect(first).toEqual([{ value: "ScopedModel-1" }]);
    expect(cachedFirst).toEqual(first);
    expect(second).toEqual([{ value: "ScopedModel-2" }]);
    expect(rejectedEscape).toEqual([{ value: "ScopedModel-3" }]);
  });

  it("bounds per-runtime scoped model caches and drops completed generations", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "cc-l4z-model-cache-bound-"),
    );
    temporaryDirectories.add(directory);
    let queryCount = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      queryImpl() {
        queryCount += 1;
        return makeModelProbe([{ value: `BoundedModel-${queryCount}` }]);
      },
    });
    const providerKey = "bounded-scoped-cache-test";
    const scopeFor = (index: number) =>
      `profile-test/scopes/paper/profile-test:1:${index}/conversations/${index}`;

    for (let index = 0; index <= 128; index += 1) {
      await runtime.listModels({
        providerKey,
        settingSources: ["project"],
        runtimeCwdRelative: scopeFor(index),
      });
    }
    const probesBeforeRevisit = queryCount;
    await runtime.listModels({
      providerKey,
      settingSources: ["project"],
      runtimeCwdRelative: scopeFor(0),
    });

    const state = runtime as unknown as {
      modelInfoCache: Map<string, unknown>;
      modelInfoProbeGeneration: Map<string, unknown>;
    };
    expect(queryCount).toBe(probesBeforeRevisit + 1);
    expect(state.modelInfoCache.size).toBeLessThanOrEqual(128);
    expect(state.modelInfoProbeGeneration.size).toBe(0);
  });

  it("uses the scoped model catalog for turn-time effort validation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-effort-scope-"));
    temporaryDirectories.add(directory);
    const runtimeCwdRelative =
      "profile-test/scopes/paper/profile-test:1:42/conversations/0042";
    const scopedCwd = resolve(directory, runtimeCwdRelative);
    const probeCwds: string[] = [];
    let turnOptions: Record<string, unknown> = {};
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      forwardFrontendModel: true,
      queryImpl(args) {
        if (isMetadataRead(args)) {
          const cwd = String(args.options.cwd);
          probeCwds.push(cwd);
          return makeModelProbe([
            {
              value: "ScopedModel",
              supportsEffort: true,
              supportedEffortLevels:
                cwd === scopedCwd ? ["low", "high"] : ["low", "high", "xhigh"],
            },
          ]);
        }
        turnOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-scoped-effort",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const turn = await runtime.startTurn({
      conversationKey: "conv-scoped-effort",
      userMessage: "hello",
      metadata: {
        model: "ScopedModel",
        effort: "xhigh",
        runtimeCwdRelative,
      },
    });
    for await (const _event of turn.events) {
      // Drain the turn so the query completes.
    }

    expect(probeCwds).toEqual([scopedCwd]);
    expect(turnOptions.cwd).toBe(scopedCwd);
    expect(turnOptions.effort).toBe("high");
  });

  it("keeps a successful empty SDK catalog empty despite configured fallbacks", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-empty-"));
    temporaryDirectories.add(directory);
    await mkdir(join(directory, ".claude"), { recursive: true });
    await writeFile(
      join(directory, ".claude", "settings.json"),
      JSON.stringify({
        model: "configured-model",
        availableModels: ["allowed"],
      }),
    );
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        return makeModelProbe([]);
      },
    });

    expect(await runtime.listModels()).toEqual([]);
  });

  it("uses configured fallback models only when discovery fails and closes the probe", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-fallback-"));
    temporaryDirectories.add(directory);
    await mkdir(join(directory, ".claude"), { recursive: true });
    await writeFile(
      join(directory, ".claude", "settings.json"),
      JSON.stringify({
        model: "Configured/Model[1m]",
      }),
    );
    let returnCalls = 0;
    let closeCalls = 0;
    process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = "Mythos-Environment-Model";
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            returnCalls += 1;
          },
          close() {
            closeCalls += 1;
          },
        } as any;
      },
    });

    const models = await runtime.listModels();
    expect(models.slice(0, 2)).toEqual([
      { value: "default" },
      { value: "Configured/Model[1m]" },
    ]);
    expect(models).toContainEqual({ value: "Mythos-Environment-Model" });
    expect(returnCalls).toBe(1);
    expect(closeCalls).toBe(1);
  });

  it("bounds a wedged supportedModels() probe and falls back instead of hanging", async () => {
    // Blocker: a stale-auth CLI could leave supportedModels() pending forever,
    // pinning the /models request and every plugin UI waiting on it.
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-probe-"));
    let returnCalls = 0;
    let closeCalls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      // Project scope keyed to this test's own temp dir, so the module-level
      // model cache cannot leak into neighbouring tests.
      settingSources: ["project"],
      modelProbeTimeoutMs: 20,
      modelProbeTeardownTimeoutMs: 20,
      queryImpl() {
        return {
          supportedModels() {
            // Never settles, like a wedged CLI.
            return new Promise(() => {});
          },
          async return() {
            returnCalls += 1;
            // A closed SDK query can still expose a wedged async-generator
            // return path. Teardown must not keep the catalog request open.
            return new Promise(() => {});
          },
          close() {
            closeCalls += 1;
          },
        } as any;
      },
    });

    const models = await runtime.listModels();
    // Falls through to the settings-derived catalog rather than hanging.
    expect(Array.isArray(models)).toBe(true);
    expect(models.length).toBeGreaterThan(0);
    // The throwaway session is still torn down on the timeout path.
    expect(returnCalls).toBe(1);
    expect(closeCalls).toBe(1);
  });

  it("uses the SDK-merged configured model allowlist when discovery fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-allowlist-"));
    const homeDirectory = await mkdtemp(join(tmpdir(), "cc-l4z-model-home-"));
    temporaryDirectories.add(directory);
    temporaryDirectories.add(homeDirectory);
    await mkdir(join(directory, ".claude"), { recursive: true });
    await mkdir(join(homeDirectory, ".claude"), { recursive: true });
    await writeFile(
      join(homeDirectory, ".claude", "settings.json"),
      JSON.stringify({ availableModels: ["UserModel"] }),
    );
    await writeFile(
      join(directory, ".claude", "settings.json"),
      JSON.stringify({
        model: "ExcludedConfiguredModel",
        availableModels: ["FutureModel[1m]", "Provider/Exact-Model"],
      }),
    );
    process.env.HOME = homeDirectory;
    process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = "ExcludedEnvironmentModel";
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["user", "project"],
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
    });

    expect(await runtime.listModels()).toEqual([
      { value: "default" },
      { value: "UserModel" },
      { value: "FutureModel[1m]" },
      { value: "Provider/Exact-Model" },
    ]);
  });

  it("limits failed-discovery fallback to default for an explicit empty allowlist", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "cc-l4z-model-allowlist-empty-"),
    );
    temporaryDirectories.add(directory);
    await mkdir(join(directory, ".claude"), { recursive: true });
    await writeFile(
      join(directory, ".claude", "settings.json"),
      JSON.stringify({
        model: "ExcludedConfiguredModel",
        availableModels: [],
      }),
    );
    process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = "ExcludedEnvironmentModel";
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["project"],
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
    });

    expect(await runtime.listModels()).toEqual([{ value: "default" }]);
  });

  it("uses the SDK effective settings so managed model policy remains authoritative", async () => {
    process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = "ExcludedEnvironmentModel";
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
      async resolveSettingsImpl() {
        return {
          effective: {
            model: "ExcludedConfiguredModel",
            availableModels: ["ManagedModel"],
          },
        };
      },
    });

    expect(await runtime.listModels()).toEqual([
      { value: "default" },
      { value: "ManagedModel" },
    ]);
  });

  it("includes cc-switch model overrides from SDK-merged settings when discovery fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cc-l4z-model-cc-switch-"));
    temporaryDirectories.add(directory);
    const runtime = new ClaudeAgentSdkRuntimeClient({
      cwd: directory,
      settingSources: ["user"],
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
      async resolveSettingsImpl() {
        return {
          effective: {
            env: {
              ANTHROPIC_MODEL: "CCSwitch/Exact-Model[1m]",
              ANTHROPIC_DEFAULT_FABLE_MODEL: "Fable-X",
            },
          },
        };
      },
    });

    expect((await runtime.listModels()).slice(0, 3)).toEqual([
      { value: "default" },
      { value: "CCSwitch/Exact-Model[1m]" },
      { value: "Fable-X" },
    ]);
  });

  it("fails closed to default when both discovery and settings resolution fail", async () => {
    process.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL = "ExcludedEnvironmentModel";
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        return {
          async supportedModels() {
            throw new Error("catalog unavailable");
          },
          async return() {
            return undefined;
          },
          close() {},
        } as any;
      },
      async resolveSettingsImpl() {
        throw new Error("settings unavailable");
      },
    });

    expect(await runtime.listModels()).toEqual([{ value: "default" }]);
  });

  it("falls back unsupported xhigh effort when SDK capabilities are explicit", async () => {
    let seenOptions: Record<string, unknown> = {};

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        if (isMetadataRead(args)) {
          return makeModelProbe([
            {
              value: "haiku",
              supportsEffort: true,
              supportedEffortLevels: ["low", "medium", "high"],
            },
          ]);
        }
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-effort",
      userMessage: "hello",
      metadata: { model: "haiku", effort: "xhigh" },
    });

    expect(seenOptions.effort).toBe("high");
    expect(String(seenOptions.effortFallbackNotice)).toBe(
      "XHigh is unavailable for this model. Using High.",
    );
  });

  it("retries unknown xhigh effort with high when SDK init fails early", async () => {
    process.env.HOME = "/tmp/cc-l4z-effort-retry";
    const seenEfforts: unknown[] = [];
    const seenStatus: string[] = [];

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        if (isMetadataRead(args)) return makeModelProbe([]);
        seenEfforts.push(args.options.effort);
        if (args.options.effort === "xhigh") {
          return makeFailingStream(new Error("unsupported effort"));
        }
        return makeStream([
          { type: "system", session_id: "session-new", subtype: "init" },
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-effort-retry",
      userMessage: "hello",
      metadata: { model: "haiku", effort: "xhigh" },
    });

    const events = [];
    for await (const event of stream.events) {
      events.push(event.type);
      if (event.type === "status" && typeof event.payload.text === "string") {
        seenStatus.push(event.payload.text);
      }
    }

    expect(seenEfforts).toEqual(["xhigh", "high"]);
    expect(events).toContain("final");
    expect(seenStatus.some((text) => text.includes("Retrying with High"))).toBe(
      true,
    );
  });

  it("remembers the last good effort after an early retry", async () => {
    process.env.HOME = "/tmp/cc-l4z-effort-cache";
    const seenEfforts: unknown[] = [];

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        if (isMetadataRead(args)) return makeModelProbe([]);
        seenEfforts.push(args.options.effort);
        if (seenEfforts.length === 1 && args.options.effort === "xhigh") {
          return makeFailingStream(new Error("unsupported effort"));
        }
        return makeStream([
          {
            type: "system",
            session_id: `session-${seenEfforts.length}`,
            subtype: "init",
          },
          {
            type: "result",
            session_id: `session-${seenEfforts.length}`,
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    for (const conversationKey of [
      "conv-effort-cache-a",
      "conv-effort-cache-b",
    ]) {
      const stream = await runtime.startTurn({
        conversationKey,
        userMessage: "hello",
        metadata: { model: "haiku", effort: "xhigh" },
      });
      for await (const _event of stream.events) {
        void _event;
      }
    }

    const cache = (runtime as any).effortSuccessCache as Map<
      string,
      { updatedAt: number }
    >;
    for (const record of cache.values()) {
      record.updatedAt = Date.now() - 10 * 60_000;
    }

    const stream = await runtime.startTurn({
      conversationKey: "conv-effort-cache-c",
      userMessage: "hello",
      metadata: { model: "haiku", effort: "xhigh" },
    });
    for await (const _event of stream.events) {
      void _event;
    }

    expect(seenEfforts).toEqual(["xhigh", "high", "high", "xhigh"]);
  });

  it("hands the SDK its standing instructions through the Claude Code preset", async () => {
    let seenOptions: Record<string, unknown> = {};

    const runtime = new ClaudeAgentSdkRuntimeClient({
      appendSystemPrompt: "Use evidence-first reading style.",
      queryImpl(args) {
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-1",
      userMessage: "hello",
      metadata: { customInstruction: "Cite passages as [[cite:ID]]." },
    });

    expect(seenOptions.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append:
        "Use evidence-first reading style.\n\nCite passages as [[cite:ID]].",
      // The per-chat parts of Claude Code's prompt move out of the system
      // prompt, so it is the same for every chat and the cache reuses it.
      excludeDynamicSections: true,
    });
    // The SDK reads no top-level appendSystemPrompt option.
    expect(seenOptions).not.toHaveProperty("appendSystemPrompt");
  });

  it("reads the model, command and MCP lists through the real SDK without sending the model a message", async () => {
    // The old way: a string prompt, even an empty one, is a message. Claude
    // answered it, which spent tokens every time a Claude chat opened.
    const asMessage = await captureSdkInput(async (query) => {
      const session = query({ prompt: "", options: {} });
      await Promise.race([
        session.supportedModels(),
        new Promise((resolve) => setTimeout(resolve, 400)),
      ]);
      session.close();
    });
    expect(
      asMessage.messageTypes.includes("user") || asMessage.args.includes(""),
    ).toBe(true);

    for (const read of ["models", "commands", "mcp"] as const) {
      const sent = await captureSdkInput(async (query) => {
        const runtime = new ClaudeAgentSdkRuntimeClient({
          queryImpl: query as any,
          modelProbeTimeoutMs: 300,
          modelProbeTeardownTimeoutMs: 100,
        });
        const pending =
          read === "models"
            ? runtime.listModels({ forceRefresh: true })
            : read === "commands"
              ? runtime.listCommands()
              : runtime.listMcpServers();
        await Promise.race([
          pending,
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
      });
      expect(sent.messageTypes, read).toContain("control_request");
      expect(sent.messageTypes, read).not.toContain("user");
      expect(sent.args, read).not.toContain("");
      expect(sent.args, read).toContain("--no-session-persistence");
    }
  });

  it("delivers the standing instructions to the Claude Code process through the real SDK", async () => {
    const { query: sdkQuery } = await import("@anthropic-ai/claude-agent-sdk");
    const sent = await captureSdkStartup(sdkQuery, {
      appendSystemPrompt: "Bridge rule.",
      customInstruction:
        "Cite passages as [[cite:ID]] at the end of each supported sentence.",
    });

    expect(sent.initialize?.appendSystemPrompt).toBe(
      "Bridge rule.\n\nCite passages as [[cite:ID]] at the end of each supported sentence.",
    );
    // No custom system prompt: Claude keeps Claude Code's own prompt.
    expect(sent.initialize?.systemPrompt).toBeUndefined();
    // Plugin turns keep no Claude Code auto-memory of their own.
    const settingsIndex = sent.args.indexOf("--settings");
    expect(settingsIndex).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(sent.args[settingsIndex + 1])).toEqual({
      autoMemoryEnabled: false,
    });
  });

  it("rebuilds the hot runtime when the standing instructions change", async () => {
    const seenAppends: unknown[] = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          seenAppends.push(
            (options.systemPrompt as Record<string, unknown> | undefined)
              ?.append,
          );
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-standing",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-standing",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-standing", userMessage: "" },
      "mount-1",
    );
    for (const [userMessage, customInstruction] of [
      ["first", "Rule A."],
      ["same rules", "Rule A."],
      ["new rules", "Rule B."],
    ] as const) {
      const turn = await runtime.startTurn({
        conversationKey: "conv-standing",
        userMessage,
        metadata: { customInstruction },
      });
      for await (const _event of turn.events) {
        void _event;
      }
    }

    expect(seenAppends).toEqual(["Rule A.", "Rule B."]);
  });

  it("falls back to USERPROFILE for user settings path", async () => {
    let seenOptions: Record<string, unknown> = {};

    delete process.env.HOME;
    process.env.USERPROFILE = "/tmp/windows-home";

    const runtime = new ClaudeAgentSdkRuntimeClient({
      settingSources: ["user"],
      queryImpl(args) {
        seenOptions = args.options;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-1",
      userMessage: "hello",
    });

    expect(
      String((seenOptions.systemPrompt as Record<string, unknown>).append),
    ).toContain("/tmp/windows-home/.claude/settings.json");
  });

  it("includes attachment context in prompt text", async () => {
    let seenPrompt: unknown;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        seenPrompt = args.prompt;
        return makeStream([
          {
            type: "result",
            session_id: "session-new",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    await runtime.startTurn({
      conversationKey: "conv-light",
      userMessage: "hello",
      runtimeRequest: {
        attachments: [
          {
            name: "notes.txt",
            storedPath: "/tmp/notes.txt",
            mimeType: "text/plain",
          },
        ],
      } as Record<string, unknown>,
    });

    expect(typeof seenPrompt).toBe("string");
    expect(String(seenPrompt)).toContain("Attachments:");
    expect(String(seenPrompt)).toContain("notes.txt");
  });

  it("replays the plugin's fallback history whole and says what it left out", async () => {
    let prompt: unknown;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        prompt = args.prompt;
        return makeStream([
          { type: "result", session_id: "s", result: "ok", is_error: false },
        ]);
      },
    });
    const longAnswer = `${"evidence ".repeat(600)}END-OF-ANSWER`;
    const history = Array.from({ length: 30 }, (_value, index) => ({
      role: index % 2 ? "assistant" : "user",
      content: index === 1 ? longAnswer : `message ${index}`,
    }));
    const stream = await runtime.startTurn({
      conversationKey: "conv-fallback-whole",
      userMessage: "continue",
      metadata: { claudeResumeFallbackHistory: true },
      runtimeRequest: {
        history,
        historyOmitted: 4,
        historyChatId: "claude_code:3000000000000042",
      } as Record<string, unknown>,
    });
    for await (const _event of stream.events) void _event;

    const text = String(prompt);
    // Every entry the plugin chose, including the first and a long one.
    expect(text).toContain("1. user: message 0");
    expect(text).toContain("END-OF-ANSWER");
    expect(text).toContain("30. assistant: message 29");
    expect(text).toContain(
      '(4 earlier messages did not fit and are not shown. Read them with past_chat_read({ chat: "claude_code:3000000000000042" })',
    );
  });

  it("still says where the history is when none of it fit", async () => {
    let prompt: unknown;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        prompt = args.prompt;
        return makeStream([
          { type: "result", session_id: "s", result: "ok", is_error: false },
        ]);
      },
    });
    const stream = await runtime.startTurn({
      conversationKey: "conv-fallback-none-fit",
      userMessage: "continue",
      metadata: { claudeResumeFallbackHistory: true },
      runtimeRequest: {
        history: [],
        historyOmitted: 2,
        historyChatId: "claude_code:3000000000000043",
      } as Record<string, unknown>,
    });
    for await (const _event of stream.events) void _event;

    expect(String(prompt)).toContain(
      '(2 earlier messages did not fit and are not shown. Read them with past_chat_read({ chat: "claude_code:3000000000000043" })',
    );
  });

  it("injects local Zotero history only for resume fallback turns", async () => {
    let fallbackPrompt: unknown;
    let normalPrompt: unknown;

    const fallbackRuntime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        fallbackPrompt = args.prompt;
        return makeStream([
          {
            type: "result",
            session_id: "session-fallback",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    await fallbackRuntime.startTurn({
      conversationKey: "conv-fallback-history",
      userMessage: "continue",
      metadata: { claudeResumeFallbackHistory: true },
      runtimeRequest: {
        history: [
          { role: "user", content: "old question" },
          { role: "assistant", content: "old answer" },
        ],
      } as Record<string, unknown>,
    });

    const normalRuntime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        normalPrompt = args.prompt;
        return makeStream([
          {
            type: "result",
            session_id: "session-normal",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    await normalRuntime.startTurn({
      conversationKey: "conv-normal-history",
      userMessage: "continue",
      runtimeRequest: {
        history: [
          { role: "user", content: "old question" },
          { role: "assistant", content: "old answer" },
        ],
      } as Record<string, unknown>,
    });

    expect(String(fallbackPrompt)).toContain(
      "Local Zotero conversation history",
    );
    expect(String(fallbackPrompt)).toContain("old answer");
    expect(String(normalPrompt)).not.toContain(
      "Local Zotero conversation history",
    );
    expect(String(normalPrompt)).not.toContain("old answer");
  });

  it("gives a new Claude session the chat's history after its session was dropped", async () => {
    const prompts: unknown[] = [];
    const resumed: Array<string | undefined> = [];
    let calls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        calls += 1;
        prompts.push(args.prompt);
        resumed.push((args.options as { resume?: string }).resume);
        return makeStream([
          {
            type: "result",
            session_id: `session-${calls}`,
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    const sessionMapper = new InMemorySessionMapper();
    const adapter = new ClaudeCodeRuntimeAdapter({
      runtimeClient: runtime,
      sessionMapper,
    });
    await adapter.runTurn({
      conversationKey: "conv-retry",
      userMessage: "Pick a number.",
      runtimeRequest: { history: [] },
    });
    // A retry of that turn: the plugin dropped the session first.
    await adapter.invalidateConversationSession("conv-retry");
    await adapter.runTurn({
      conversationKey: "conv-retry",
      userMessage: "Pick a number.",
      runtimeRequest: {
        history: [
          { role: "user", content: "Hello." },
          { role: "assistant", content: "Hi there." },
        ],
      },
    });
    // A follow-up continues the new session, without the history again.
    await adapter.runTurn({
      conversationKey: "conv-retry",
      userMessage: "And another?",
      runtimeRequest: {
        history: [
          { role: "user", content: "Hello." },
          { role: "assistant", content: "Hi there." },
          { role: "user", content: "Pick a number." },
          { role: "assistant", content: "ok" },
        ],
      },
    });

    expect(String(prompts[0])).not.toContain(
      "Local Zotero conversation history",
    );
    expect(resumed[1]).toBeUndefined();
    expect(String(prompts[1])).toContain("Local Zotero conversation history");
    expect(String(prompts[1])).toContain("2. assistant: Hi there.");
    expect(resumed[2]).toBe("session-2");
    expect(String(prompts[2])).not.toContain(
      "Local Zotero conversation history",
    );
  });

  it("tells a new Claude session where the history is when none of it fit", async () => {
    const prompts: unknown[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        prompts.push(args.prompt);
        return makeStream([
          { type: "result", session_id: "s", result: "ok", is_error: false },
        ]);
      },
    });
    const adapter = new ClaudeCodeRuntimeAdapter({
      runtimeClient: runtime,
      sessionMapper: new InMemorySessionMapper(),
    });
    // The one earlier message was larger than the history budget; a
    // sender may also leave the empty list out.
    for (const [index, history] of [[], undefined].entries()) {
      await adapter.runTurn({
        conversationKey: `conv-none-fit-${index}`,
        userMessage: "Summarize what I pasted.",
        runtimeRequest: {
          ...(history ? { history } : {}),
          historyOmitted: 1,
          historyChatId: "claude_code:3000000000000044",
        },
      });
      expect(String(prompts[index])).toContain(
        '(1 earlier message did not fit and are not shown. Read them with past_chat_read({ chat: "claude_code:3000000000000044" })',
      );
    }
  });

  it("preserves history-gap continuity across compact and skill commands", async () => {
    const pdfPath = await createPdfFile();
    const seenPrompts: unknown[] = [];
    let queryCalls = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCalls += 1;
        seenPrompts.push(args.prompt);
        return makeStream([
          {
            type: "result",
            session_id: `session-${queryCalls}`,
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });
    const sessionMapper = new InMemorySessionMapper();
    const adapter = new ClaudeCodeRuntimeAdapter({
      runtimeClient: runtime,
      sessionMapper,
    });

    await adapter.runTurn({
      conversationKey: "conv-gap-command",
      userMessage: "read the selected PDF",
      runtimeRequest: {
        history: [{ role: "user", content: "earlier question" }],
        localDocuments: [
          {
            kind: "local_pdf",
            sourceKey: "zotero-pdf:10:20",
            itemId: 10,
            contextItemId: 20,
            title: "Paper",
            name: "paper.pdf",
            mimeType: "application/pdf",
            absolutePath: pdfPath,
          },
        ],
      },
    });
    expect(
      await sessionMapper.get("conv-gap-command::local-pdf-history-gap"),
    ).toBe("1");

    const history = [
      { role: "user", content: "read the selected PDF" },
      { role: "assistant", content: "PDF summary" },
    ];
    await expect(
      adapter.runTurn({
        conversationKey: "conv-gap-command",
        userMessage: "/compact",
        runtimeRequest: { history },
      }),
    ).rejects.toThrow(
      "Cannot compact while Claude continuity is being rebuilt",
    );
    expect(queryCalls).toBe(1);
    expect(
      await sessionMapper.get("conv-gap-command::local-pdf-history-gap"),
    ).toBe("1");

    await adapter.runTurn({
      conversationKey: "conv-gap-command",
      userMessage: "/my-skill compare the result",
      runtimeRequest: { history },
    });

    const parts = await readPromptParts(seenPrompts[1]);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain("Local Zotero conversation history");
    expect(parts[0]).toContain("PDF summary");
    expect(parts[1]).toBe("/my-skill compare the result");
    expect(
      await sessionMapper.get("conv-gap-command::local-pdf-history-gap"),
    ).toBeUndefined();
  });

  it("adapter updates session mapper from streamed sessionId", async () => {
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl() {
        return makeStream([
          { type: "system", session_id: "sess-live", subtype: "init" },
          {
            type: "result",
            session_id: "sess-live",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const sessionMapper = new InMemorySessionMapper();
    const adapter = new ClaudeCodeRuntimeAdapter({
      runtimeClient: runtime,
      sessionMapper,
    });

    const outcome = await adapter.runTurn({
      conversationKey: "conv-session",
      userMessage: "ping",
    });

    expect(outcome.providerSessionId).toBe("sess-live");
    expect(await sessionMapper.get("conv-session")).toBe("sess-live");
  });

  it("passes Claude 1m context model aliases through to SDK", async () => {
    const seenModels: Array<unknown> = [];

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        seenModels.push(options.model);
        return makeStream([
          { type: "system", session_id: "sess-1m", subtype: "init" },
          {
            type: "result",
            session_id: "sess-1m",
            result: "ok",
            is_error: false,
          },
        ]);
      },
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-1m-model",
      userMessage: "hello",
      metadata: { model: "sonnet[1m]" },
    });
    for await (const _event of stream.events) {
      void _event;
    }

    expect(seenModels).toEqual(["sonnet[1m]"]);
  });

  it("keeps hot runtime when resolved model changes after cache warmup", async () => {
    setCachedModels(["user", "project"], []);
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      settingSources: ["user", "project"],
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          queryCount += 1;
          seenResumes.push(options.resume);
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield { type: "system", session_id: "sess-hot", subtype: "init" };
              yield {
                type: "result",
                session_id: "sess-hot",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot", userMessage: "" },
      "mount-1",
    );
    await runtime.warmHotRuntime?.({
      conversationKey: "conv-hot",
      userMessage: "",
      metadata: { model: "sonnet" },
    });

    const first = await runtime.startTurn({
      conversationKey: "conv-hot",
      userMessage: "hello",
      metadata: { model: "sonnet" },
    });
    for await (const _event of first.events) {
      void _event;
    }

    setCachedModels(["user", "project"], [{ value: "claude-sonnet-4-6" }]);

    const second = await runtime.startTurn({
      conversationKey: "conv-hot",
      userMessage: "again",
      metadata: { model: "sonnet" },
    });
    for await (const _event of second.events) {
      void _event;
    }

    expect(queryCount).toBe(1);
    expect(seenResumes).toEqual([undefined]);
  });

  it("rebuilds retained hot runtime on model and permission changes while resuming the same session", async () => {
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    const seenPermissionModes: Array<unknown> = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          queryCount += 1;
          seenResumes.push(options.resume);
          seenPermissionModes.push(options.permissionMode);
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-hot-rebuild",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-hot-rebuild",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot-rebuild", userMessage: "" },
      "mount-1",
    );
    const first = await runtime.startTurn({
      conversationKey: "conv-hot-rebuild",
      userMessage: "hello",
      metadata: { model: "sonnet", permissionMode: "default" },
    });
    for await (const _event of first.events) {
      void _event;
    }

    const second = await runtime.startTurn({
      conversationKey: "conv-hot-rebuild",
      userMessage: "again",
      metadata: { model: "opus", permissionMode: "default" },
    });
    for await (const _event of second.events) {
      void _event;
    }

    const third = await runtime.startTurn({
      conversationKey: "conv-hot-rebuild",
      userMessage: "one more time",
      metadata: { model: "opus", permissionMode: "plan" },
    });
    for await (const _event of third.events) {
      void _event;
    }

    expect(queryCount).toBe(3);
    expect(seenResumes).toEqual([
      undefined,
      "sess-hot-rebuild",
      "sess-hot-rebuild",
    ]);
    expect(seenPermissionModes).toEqual(["default", "default", "plan"]);
  });

  it("opts the SDK into fast mode per turn and rebuilds the hot runtime when it changes", async () => {
    const seenSettings: Array<unknown> = [];
    const seenResumes: Array<unknown> = [];
    const seenTopLevelFastMode: Array<unknown> = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          seenSettings.push(options.settings);
          seenResumes.push(options.resume);
          seenTopLevelFastMode.push(options.fastMode);
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-fast",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-fast",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-fast", userMessage: "" },
      "mount-1",
    );
    for (const [userMessage, fastMode] of [
      ["standard", undefined],
      ["fast", true],
      ["fast again", true],
      ["standard again", false],
    ] as const) {
      const turn = await runtime.startTurn({
        conversationKey: "conv-fast",
        userMessage,
        metadata: {
          model: "opus",
          ...(fastMode === undefined ? {} : { fastMode }),
        },
      });
      for await (const _event of turn.events) {
        void _event;
      }
    }

    // Turning fast mode on and off each rebuild the runtime; an unchanged
    // choice keeps it. Every rebuild resumes the same Claude session.
    expect(seenSettings).toEqual([
      { autoMemoryEnabled: false },
      { autoMemoryEnabled: false, fastMode: true },
      { autoMemoryEnabled: false },
    ]);
    expect(seenResumes).toEqual([undefined, "sess-fast", "sess-fast"]);
    expect(seenTopLevelFastMode).toEqual([undefined, undefined, undefined]);
  });

  it("uses a fresh ephemeral query for every PDF turn", async () => {
    const firstPdf = await createPdfFile("paper.pdf");
    const secondPdf = await createPdfFile("paper.pdf");
    let queryCount = 0;
    const seenDirectories: unknown[] = [];
    const seenPrompts: string[] = [];
    const seenPersistence: unknown[] = [];
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCount += 1;
        const sessionId = `sess-${queryCount}`;
        seenDirectories.push(args.options.additionalDirectories);
        seenPrompts.push(
          typeof args.prompt === "string" ? args.prompt : "[stream]",
        );
        seenPersistence.push(args.options.persistSession);
        if (typeof args.prompt === "string") {
          return makeStream([
            { type: "system", session_id: sessionId, subtype: "init" },
            {
              type: "result",
              session_id: sessionId,
              result: "ok",
              is_error: false,
            },
          ]);
        }
        const prompt = args.prompt as AsyncIterable<unknown>;
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt) {
              yield { type: "system", session_id: sessionId, subtype: "init" };
              yield {
                type: "result",
                session_id: sessionId,
                result: "ok",
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });
    const document = (
      itemId: number,
      contextItemId: number,
      absolutePath: string,
    ) => ({
      kind: "local_pdf",
      sourceKey: `zotero-pdf:${itemId}:${contextItemId}`,
      itemId,
      contextItemId,
      title: "Paper",
      name: "paper.pdf",
      mimeType: "application/pdf",
      absolutePath,
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot-pdf", userMessage: "" },
      "mount-1",
    );
    const first = await runtime.startTurn({
      conversationKey: "conv-hot-pdf",
      userMessage: "read A",
      runtimeRequest: { localDocuments: [document(10, 20, firstPdf)] },
    });
    for await (const _event of first.events) void _event;

    const second = await runtime.startTurn({
      conversationKey: "conv-hot-pdf",
      userMessage: "read B",
      runtimeRequest: { localDocuments: [document(11, 21, secondPdf)] },
    });
    for await (const _event of second.events) void _event;

    const third = await runtime.startTurn({
      conversationKey: "conv-hot-pdf",
      userMessage: "continue without a PDF",
    });
    const thirdTurnStages: string[] = [];
    for await (const event of third.events) {
      if (event.type !== "provider_event") continue;
      const payload = event.payload as Record<string, unknown>;
      const nested = payload.payload as Record<string, unknown> | undefined;
      if (
        payload.providerType === "profiling" &&
        typeof nested?.stage === "string"
      ) {
        thirdTurnStages.push(nested.stage);
      }
    }

    expect(queryCount).toBe(3);
    expect(seenDirectories).toEqual([
      [dirname(firstPdf)],
      [dirname(secondPdf)],
      undefined,
    ]);
    expect(seenPrompts[0]).toContain(firstPdf);
    expect(seenPrompts[0]).not.toContain(secondPdf);
    expect(seenPrompts[1]).toContain(secondPdf);
    expect(seenPrompts[1]).not.toContain(firstPdf);
    expect(seenPrompts[2]).not.toContain(firstPdf);
    expect(seenPrompts[2]).not.toContain(secondPdf);
    expect(seenPersistence).toEqual([false, false, undefined]);
    expect(thirdTurnStages).toContain("runtime.start_turn.hot_entry_found");
    const retainedEntry = (runtime as any).hotRuntimePool.get("conv-hot-pdf");
    expect(Array.from(retainedEntry?.mounts || [])).toEqual(["mount-1"]);
    await runtime.invalidateHotRuntime("conv-hot-pdf");
  });

  it("rebuilds retained hot runtime when the claude executable is upgraded on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claude-upgrade-"));
    const executable = join(dir, "claude");
    await writeFile(executable, "#!/bin/sh\n# 2.1.0\n");
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    let turnIndex = 0;
    const runtime = new ClaudeAgentSdkRuntimeClient({
      claudeCodeExecutablePath: executable,
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          queryCount += 1;
          seenResumes.push(options.resume);
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-hot-upgrade",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-hot-upgrade",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });
    try {
      await runtime.retainHotRuntime(
        { conversationKey: "conv-hot-upgrade", userMessage: "" },
        "mount-1",
      );
      const runTurn = async (userMessage: string) => {
        const turn = await runtime.startTurn({
          conversationKey: "conv-hot-upgrade",
          userMessage,
        });
        for await (const _event of turn.events) void _event;
      };

      await runTurn("hello");
      await runTurn("unchanged");
      expect(queryCount).toBe(1);

      await writeFile(executable, "#!/bin/sh\n# 2.2.0 upgraded\n");
      await runTurn("after upgrade");
      expect(queryCount).toBe(2);
      expect(seenResumes).toEqual([undefined, "sess-hot-upgrade"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rebuilds retained hot runtime when MCP server config changes", async () => {
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    const seenMcpServers: Array<unknown> = [];
    let turnIndex = 0;
    const makeMcpServers = (token: string) => ({
      llm_for_zotero: {
        type: "http",
        url: "http://127.0.0.1:23119/llm-for-zotero/mcp",
        headers: {
          Authorization: "Bearer static-token",
          "X-LLM-For-Zotero-Scope": token,
        },
      },
    });

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt;
        if (typeof prompt !== "string") {
          queryCount += 1;
          seenResumes.push(options.resume);
          seenMcpServers.push(options.mcpServers);
        }
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt as AsyncIterable<unknown>) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-hot-mcp",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-hot-mcp",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot-mcp", userMessage: "" },
      "mount-1",
    );
    const first = await runtime.startTurn({
      conversationKey: "conv-hot-mcp",
      userMessage: "hello",
      mcpServers: makeMcpServers("scope-token-1"),
    });
    for await (const _event of first.events) {
      void _event;
    }

    const second = await runtime.startTurn({
      conversationKey: "conv-hot-mcp",
      userMessage: "again",
      mcpServers: makeMcpServers("scope-token-2"),
    });
    for await (const _event of second.events) {
      void _event;
    }

    expect(queryCount).toBe(2);
    expect(seenResumes).toEqual([undefined, "sess-hot-mcp"]);
    expect(seenMcpServers).toEqual([
      makeMcpServers("scope-token-1"),
      makeMcpServers("scope-token-2"),
    ]);
  });

  it("retries retained hot runtime with high when unknown xhigh effort fails before init", async () => {
    process.env.HOME = "/tmp/cc-l4z-hot-effort-retry";
    const seenEfforts: Array<unknown> = [];
    const seenStatus: string[] = [];

    const runtime = new ClaudeAgentSdkRuntimeClient({
      forwardFrontendModel: true,
      queryImpl(args) {
        if (isMetadataRead(args)) return makeModelProbe([]);
        const options = args.options as Record<string, unknown>;
        seenEfforts.push(options.effort);
        const prompt = args.prompt as AsyncIterable<unknown>;
        return {
          async *[Symbol.asyncIterator]() {
            if (options.effort === "xhigh") {
              throw new Error("unsupported effort");
            }
            for await (const _message of prompt) {
              yield {
                type: "system",
                session_id: "sess-hot-effort",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-hot-effort",
                result: "ok",
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot-effort", userMessage: "" },
      "mount-1",
    );
    const stream = await runtime.startTurn({
      conversationKey: "conv-hot-effort",
      userMessage: "hello",
      metadata: { model: "haiku", effort: "xhigh" },
    });

    const seenEvents = [];
    for await (const event of stream.events) {
      seenEvents.push(event.type);
      if (event.type === "status" && typeof event.payload.text === "string") {
        seenStatus.push(event.payload.text);
      }
    }

    expect(seenEfforts).toEqual(["xhigh", "high"]);
    expect(seenEvents).toContain("final");
    expect(seenStatus.some((text) => text.includes("Retrying with High"))).toBe(
      true,
    );
  });

  it("bypasses retained hot runtime when forceFreshSession is requested", async () => {
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCount += 1;
        const options = args.options as Record<string, unknown>;
        seenResumes.push(options.resume);
        const prompt = args.prompt as AsyncIterable<unknown>;
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: turnIndex === 1 ? "sess-old" : "sess-fresh",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: turnIndex === 1 ? "sess-old" : "sess-fresh",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-fresh-hot", userMessage: "" },
      "mount-1",
    );

    const first = await runtime.startTurn({
      conversationKey: "conv-fresh-hot",
      userMessage: "hello",
    });
    for await (const _event of first.events) {
      void _event;
    }

    const second = await runtime.startTurn({
      conversationKey: "conv-fresh-hot",
      userMessage: "fresh please",
      providerSessionId: "stale-session",
      metadata: { forceFreshSession: true },
    });
    for await (const _event of second.events) {
      void _event;
    }

    expect(queryCount).toBe(2);
    expect(seenResumes).toEqual([undefined, undefined]);
  });

  it("keeps hot runtime alive after release within retention window", async () => {
    let queryCount = 0;
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCount += 1;
        const prompt = args.prompt as AsyncIterable<unknown>;
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-retained",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-retained",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-retained", userMessage: "" },
      "mount-1",
    );
    const first = await runtime.startTurn({
      conversationKey: "conv-retained",
      userMessage: "hello",
    });
    for await (const _event of first.events) {
      void _event;
    }

    await runtime.releaseHotRuntime("conv-retained", "mount-1");
    await runtime.retainHotRuntime(
      { conversationKey: "conv-retained", userMessage: "" },
      "mount-2",
    );

    const second = await runtime.startTurn({
      conversationKey: "conv-retained",
      userMessage: "again",
    });
    for await (const _event of second.events) {
      void _event;
    }

    expect(queryCount).toBe(1);
  });

  it("warms retained hot runtime before the first follow-up turn", async () => {
    let queryCount = 0;
    const seenResumes: Array<unknown> = [];
    let turnIndex = 0;

    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        queryCount += 1;
        const options = args.options as Record<string, unknown>;
        seenResumes.push(options.resume);
        const prompt = args.prompt as AsyncIterable<unknown>;
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt) {
              turnIndex += 1;
              yield {
                type: "system",
                session_id: "sess-warm",
                subtype: "init",
              };
              yield {
                type: "result",
                session_id: "sess-warm",
                result: `ok-${turnIndex}`,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-warm", userMessage: "" },
      "mount-1",
    );
    await runtime.warmHotRuntime?.({
      conversationKey: "conv-warm",
      userMessage: "",
      providerSessionId: "sess-existing",
    });

    const warmedEntry = (runtime as any).hotRuntimePool.get("conv-warm");
    expect(Boolean(warmedEntry?.query)).toBe(true);
    expect(warmedEntry?.providerSessionId).toBe("sess-existing");

    const first = await runtime.startTurn({
      conversationKey: "conv-warm",
      userMessage: "hello after retain",
      providerSessionId: "sess-existing",
    });
    for await (const _event of first.events) {
      void _event;
    }

    expect(queryCount).toBe(1);
    expect(seenResumes).toEqual(["sess-existing"]);
  });

  it("emits SDK canUseTool permission requests from warmed hot runtimes", async () => {
    const runtime = new ClaudeAgentSdkRuntimeClient({
      queryImpl(args) {
        const options = args.options as Record<string, unknown>;
        const prompt = args.prompt as AsyncIterable<unknown>;
        const canUseTool = options.canUseTool as (
          toolName: string,
          input: Record<string, unknown>,
          options: {
            signal: AbortSignal;
            title?: string;
            description?: string;
            displayName?: string;
            toolUseID: string;
          },
        ) => Promise<{ behavior: string }>;
        return {
          async *[Symbol.asyncIterator]() {
            for await (const _message of prompt) {
              const result = await canUseTool(
                "Bash",
                { command: "mkdir -p .claude/skills/example" },
                {
                  signal: new AbortController().signal,
                  title: "Allow Bash?",
                  description: "Claude wants to create a skill directory.",
                  displayName: "Bash",
                  toolUseID: "tool-use-hot-permission",
                },
              );
              yield {
                type: "result",
                session_id: "sess-hot-permission",
                result: result.behavior,
                is_error: false,
              };
            }
          },
          close() {},
        } as any;
      },
    });

    await runtime.retainHotRuntime(
      { conversationKey: "conv-hot-permission", userMessage: "" },
      "mount-1",
    );
    await runtime.warmHotRuntime?.({
      conversationKey: "conv-hot-permission",
      userMessage: "",
    });

    const stream = await runtime.startTurn({
      conversationKey: "conv-hot-permission",
      userMessage: "install a skill",
    });
    const iterator = stream.events[Symbol.asyncIterator]();
    let confirmation: any;
    for (let i = 0; i < 6; i += 1) {
      const next = await nextEvent(iterator);
      if (next.done) break;
      if (next.value.type === "confirmation_required") {
        confirmation = next.value;
        break;
      }
    }

    expect(confirmation?.payload?.requestId).toMatch(/^perm-/);
    expect(confirmation?.payload?.action?.toolName).toBe("Bash");
    expect(
      globalPermissionStore.resolve(confirmation.payload.requestId, {
        approved: true,
      }),
    ).toBe(true);

    const remainingTypes: string[] = [];
    for (;;) {
      const next = await nextEvent(iterator);
      if (next.done) break;
      remainingTypes.push(next.value.type);
    }
    expect(remainingTypes).toContain("final");
  });
});
