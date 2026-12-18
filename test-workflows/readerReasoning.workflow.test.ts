/**
 * paper_read mode:'full' reads a paper through the one host reader
 * (`resolveReader.ts`) on every runtime, at the subagent's thinking level
 * (`readerLevel`, picked above the subagent's model list, Low by default),
 * never at the chat's.
 *
 * - Each route reads at the stored level, or the nearest lower level its
 *   model has, else its lowest: the levels the model registry names for an
 *   API model (the provider-safe level for one it does not know), the levels
 *   the loaded Codex catalog lists for a Codex model (none for one it does
 *   not list), Claude Code's efforts, agy's thinking levels.
 * - Auto sends no level on Codex. Codex gets the level as its effort, and
 *   the request to Codex names it (the Codex Direct catalog loaded first).
 * - Claude Code's bridge receives the level as `effort`; agy as the model id
 *   with its level (`gemini-4-neon-low`).
 *
 * The chat asks for xhigh in every case. Real Zotero items, PDFs and text
 * extraction; the reader route is a scripted stub behind the resolver's own
 * test seam, and the bridge is a scripted fetch.
 */
import { assert } from "chai";
import { resolvedAgentRequest } from "../test/helpers/resolvedAgentRequest";
import { ZoteroGateway } from "../src/agent/services/zoteroGateway";
import { PdfService } from "../src/agent/services/pdfService";
import { createPaperReadTool } from "../src/agent/tools/read/paperRead";
import { createClaudeBridgeCompletion } from "../src/claudeCode/structuredCompletion";
import type { ReaderAdapterFactories } from "../src/agent/reader/resolveReader";
import { recordLoadedCodexModelEfforts } from "../src/codexAppServer/loadedCatalog";
import { resolveReaderCompletion } from "../src/agent/reader/resolveReader";
import {
  resetCodexDirectCatalogForTests,
  setCodexDirectCatalogDependenciesForTests,
} from "../src/codexAuth/modelCatalog";
import { antigravityReaderModelId } from "../src/antigravity/readerCompletion";
import type { AntigravityModelCatalog } from "../src/antigravity/modelCatalog";
import type {
  ReaderCompletion,
  ReaderCompletionOptions,
} from "../src/shared/readerCompletion";
import type { AgentToolContext } from "../src/agent/types";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const page = (topic: string) =>
  Array.from(
    { length: 20 },
    (_, index) =>
      `Sentence ${index + 1} reports the ${topic} of the head-direction recordings in plain detail.`,
  ).join(" ");

describe("workflow: the host reader reads at the reader's reasoning level", function () {
  this.timeout(180000);
  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];

  before(async function () {
    api = Zotero.LLMForZotero.api.workflowTest;
    await api.reset();
    for (let i = 0; i < 4; i += 1) {
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title: `Reader reasoning ${i + 1} ${Date.now()}`,
          pages: [
            `Abstract. ${page(`aim ${i + 1}`)}`,
            `Results. ${page(`results ${i + 1}`)}`,
          ],
        }),
      );
    }
  });

  after(async function () {
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    await api.reset();
  });

  /** A route stub that records each call's options and answers a digest. */
  function recordingFactories() {
    const calls: ReaderCompletionOptions[] = [];
    const complete: ReaderCompletion = async (prompt, options) => {
      calls.push(options);
      const ids = Array.from(prompt.matchAll(/\[chunk (\d+)/g)).map((match) =>
        Number(match[1]),
      );
      return {
        text: JSON.stringify({
          digest: "The recordings stayed stable for weeks.",
          relevantChunkIds: ids,
        }),
      };
    };
    const factories: ReaderAdapterFactories = {
      turnModel: () => complete,
      codexResponses: () => complete,
      claudeBridge: () => complete,
      antigravity: () => complete,
    };
    return { calls, factories };
  }

  async function fullRead(
    factories: ReaderAdapterFactories,
    request: Record<string, unknown>,
    paperCount = 4,
  ): Promise<any> {
    const tool = createPaperReadTool(
      new PdfService(),
      {} as never,
      {} as never,
      new ZoteroGateway(),
      undefined,
      undefined,
      { readerFactories: factories },
    );
    const validated = tool.validate!({
      mode: "full",
      targets: fixtures
        .slice(0, paperCount)
        .map((fixture) => ({ itemId: fixture.parentItemId })),
    });
    assert.isTrue(validated.ok, JSON.stringify(validated));
    if (!validated.ok) throw new Error("invalid input");
    const resolved = resolvedAgentRequest({
      conversationKey: 0,
      mode: "agent",
      userText: "Summarize these papers.",
      libraryID: Zotero.Libraries.userLibraryID,
    });
    Object.assign(resolved, {
      executionContext: { permissionOwner: "external_runtime" },
      ...request,
    });
    return tool.execute(validated.value, {
      request: resolved,
      item: null,
      currentAnswerText: "",
      modelName: "workflow",
    } as unknown as AgentToolContext);
  }

  const codexRequest = (model: string) => ({
    model,
    authMode: "codex_app_server",
    providerProtocol: "codex_responses",
    exhaustiveReadBackend: "codex_responses",
    reasoning: { provider: "openai", level: "xhigh" },
  });

  it("single-paper and small (< 4) direct full reads never invoke the host sub-reader", async function () {
    for (const count of [1, 3]) {
      const { calls, factories } = recordingFactories();
      const result = await fullRead(
        factories,
        codexRequest("gpt-6-astra"),
        count,
      );
      assert.equal(result.status, "complete", JSON.stringify(result.warnings));
      assert.isEmpty(
        calls,
        `${count} paper(s) should read directly without calling the sub-reader`,
      );
      assert.lengthOf(result.papers, count);
      assert.isNotEmpty(result.quoteCitations);
    }
  });

  /** The Codex catalog a Codex chat loaded: gpt-6-astra has four levels. */
  const recordCodexCatalog = () =>
    recordLoadedCodexModelEfforts([
      {
        model: "gpt-6-astra",
        supportedReasoningEfforts: ["xhigh", "high", "medium", "low"],
      },
    ]);

  it("Codex reads at Low from the Codex catalog's levels, not the chat's xhigh", async function () {
    recordCodexCatalog();
    const { calls, factories } = recordingFactories();
    const result = await fullRead(factories, codexRequest("gpt-6-astra"));
    assert.equal(result.status, "complete", JSON.stringify(result.warnings));
    assert.isNotEmpty(calls, "the full read went through the host reader");
    for (const call of calls) {
      assert.equal(call.model, "gpt-6-astra");
      assert.deepEqual(call.reasoning, {
        provider: "openai",
        level: "default",
        effort: "low",
      });
    }
  });

  it("Codex sends no level for a model the Codex catalog does not list", async function () {
    recordCodexCatalog();
    const { calls, factories } = recordingFactories();
    const result = await fullRead(factories, codexRequest("gpt-workflow"));
    assert.equal(result.status, "complete", JSON.stringify(result.warnings));
    assert.isNotEmpty(calls);
    for (const call of calls) assert.isUndefined(call.reasoning);
  });

  it("Claude Code reads at its lowest effort, not the chat's xhigh", async function () {
    const { calls, factories } = recordingFactories();
    const result = await fullRead(factories, {
      model: "opus",
      authMode: "api_key",
      providerProtocol: "anthropic_messages",
      exhaustiveReadBackend: "claude_bridge",
      reasoning: { provider: "anthropic", level: "xhigh" },
    });
    assert.equal(result.status, "complete", JSON.stringify(result.warnings));
    assert.isNotEmpty(calls);
    for (const call of calls) {
      assert.equal(call.model, "opus");
      assert.deepEqual(call.reasoning, { provider: "anthropic", level: "low" });
    }
  });

  it("Codex and Claude Code read at the subagent level the user picked", async function () {
    recordCodexCatalog();
    for (const [level, expected] of [
      ["high", { provider: "openai", level: "default", effort: "high" }],
      ["max", { provider: "openai", level: "default", effort: "xhigh" }],
      ["auto", undefined],
    ] as const) {
      const codex = recordingFactories();
      await fullRead(codex.factories, {
        ...codexRequest("gpt-6-astra"),
        readerLevel: level,
      });
      assert.isNotEmpty(codex.calls);
      for (const call of codex.calls)
        assert.deepEqual(call.reasoning, expected, level);
    }

    const claude = recordingFactories();
    await fullRead(claude.factories, {
      model: "opus",
      authMode: "api_key",
      providerProtocol: "anthropic_messages",
      exhaustiveReadBackend: "claude_bridge",
      reasoning: { provider: "anthropic", level: "xhigh" },
      readerLevel: "medium",
    });
    assert.isNotEmpty(claude.calls);
    for (const call of claude.calls)
      assert.deepEqual(call.reasoning, {
        provider: "anthropic",
        level: "medium",
      });
  });

  it("Antigravity reads at the subagent level, Low by default", async function () {
    const request = {
      model: "gemini-4-neon",
      exhaustiveReadBackend: "antigravity_session",
      reasoning: { provider: "gemini", level: "xhigh" },
    };
    for (const [level, expected] of [
      [undefined, "low"],
      ["high", "high"],
    ] as const) {
      const { calls, factories } = recordingFactories();
      const result = await fullRead(factories, {
        ...request,
        ...(level ? { readerLevel: level } : {}),
      });
      assert.equal(result.status, "complete", JSON.stringify(result.warnings));
      assert.isNotEmpty(calls);
      for (const call of calls)
        assert.equal(call.reasoning?.level, expected, String(level));
    }
  });

  it("the plugin Agent's reader reads at the picked level, Low by default", async function () {
    const request = {
      model: "gpt-5",
      apiBase: "https://api.openai.com/v1",
      apiKey: "workflow-key",
      authMode: "api_key",
      providerProtocol: "openai_responses",
      reasoning: { provider: "openai", level: "xhigh" },
    };
    const high = recordingFactories();
    await fullRead(high.factories, { ...request, readerLevel: "high" });
    assert.isNotEmpty(high.calls);
    for (const call of high.calls)
      assert.deepEqual(call.reasoning, { provider: "openai", level: "high" });
    const low = recordingFactories();
    await fullRead(low.factories, request);
    assert.isNotEmpty(low.calls);
    for (const call of low.calls)
      assert.deepEqual(call.reasoning, { provider: "openai", level: "low" });
  });

  it("agy reads at its lowest level for Low, and at the nearest lower level it has", function () {
    const catalog: AntigravityModelCatalog = {
      models: [
        {
          id: "gemini-4-neon",
          name: "Neon",
          thoughtLevels: ["low", "medium", "high", "xhigh"].map((value) => ({
            value,
            name: value,
          })),
        },
        {
          id: "gemini-two",
          name: "Two",
          thoughtLevels: ["low", "medium"].map((value) => ({
            value,
            name: value,
          })),
        },
        { id: "orchestrator", name: "Orchestrator", thoughtLevels: [] },
      ],
      modelIds: [
        "gemini-4-neon-low",
        "gemini-4-neon-medium",
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
        "gemini-two-low",
        "gemini-two-medium",
        "orchestrator",
      ],
      defaultModel: "gemini-4-neon",
      defaultThoughtLevel: "high",
    };
    assert.equal(
      antigravityReaderModelId(catalog, "gemini-4-neon", "low"),
      "gemini-4-neon-low",
    );
    assert.equal(
      antigravityReaderModelId(catalog, "gemini-4-neon", "medium"),
      "gemini-4-neon-medium",
    );
    assert.equal(
      antigravityReaderModelId(catalog, "gemini-two", "high"),
      "gemini-two-medium",
      "the nearest lower level",
    );
    assert.equal(
      antigravityReaderModelId(catalog, "", "low"),
      "gemini-4-neon-low",
      "agy's own model when the chat names none",
    );
    assert.equal(
      antigravityReaderModelId(catalog, "orchestrator", "high"),
      "",
      "a model with no levels keeps its own",
    );
    assert.equal(antigravityReaderModelId(null, "gemini-4-neon", "low"), "");
  });

  it("the Claude bridge completion sends an effort Claude Code has, and none for another level", async function () {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/healthz")) {
        return new Response(
          JSON.stringify({ capabilities: ["structured_completion_v1"] }),
        );
      }
      bodies.push(JSON.parse(String(init?.body || "{}")));
      return new Response(JSON.stringify({ text: "{}" }));
    }) as unknown as typeof fetch;
    const complete = createClaudeBridgeCompletion({
      bridgeUrl: () => "http://127.0.0.1:1",
      fetchImpl,
    });
    await complete("Read", {
      model: "opus",
      reasoning: { provider: "anthropic", level: "low" },
    });
    await complete("Read", {
      model: "opus",
      reasoning: { provider: "anthropic", level: "minimal" },
    });
    await complete("Read", { model: "opus" });
    assert.deepEqual(
      bodies.map((body) => body.effort),
      ["low", undefined, undefined],
    );
  });

  it("the Codex reader's request to Codex names the subagent level as its effort", async function () {
    // A Codex chat never loads the Codex Direct catalog itself; the reader
    // loads it, and the request keeps an effort the catalog lists.
    const CODEX = "https://chatgpt.com/backend-api/codex";
    resetCodexDirectCatalogForTests();
    setCodexDirectCatalogDependenciesForTests({
      authPath: "/workflow/codex/auth.json",
      readText: async () =>
        JSON.stringify({
          tokens: { access_token: "workflow-token", account_id: "workflow" },
        }),
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                slug: "gpt-6-astra",
                display_name: "GPT-6-Astra",
                visibility: "list",
                priority: 1,
                supported_reasoning_levels: [
                  "low",
                  "medium",
                  "high",
                  "xhigh",
                ].map((effort) => ({ effort })),
              },
            ],
          }),
        )) as unknown as typeof fetch,
    });
    const codexHome = PathUtils.join(
      PathUtils.tempDir,
      `llm-reader-codex-effort-${Date.now()}`,
    );
    await IOUtils.makeDirectory(codexHome, { ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(codexHome, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: "workflow-token",
          refresh_token: "workflow-refresh",
          account_id: "workflow-account",
        },
      }),
    );
    const homeKey = "extensions.zotero.llmforzotero.codexHome";
    const previousHome = Zotero.Prefs.get(homeKey, true);
    Zotero.Prefs.set(homeKey, codexHome, true);
    const bodies: any[] = [];
    const stream = [
      { type: "response.output_text.delta", delta: "OK" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "OK" }],
            },
          ],
        },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");
    const toolkit = Zotero.LLMForZotero.data.ztoolkit;
    const previousToolkit = (globalThis as any).ztoolkit;
    (globalThis as any).ztoolkit = {
      log: () => undefined,
      getGlobal: (name: string) =>
        name !== "fetch"
          ? toolkit.getGlobal(name)
          : async (url: string, init?: RequestInit) => {
              if (!String(url).startsWith(`${CODEX}/responses`))
                throw new Error(`Unexpected network destination: ${url}`);
              bodies.push(JSON.parse(String(init?.body || "{}")));
              return new Response(stream, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
              });
            },
    };
    try {
      recordCodexCatalog();
      const sentEfforts: unknown[] = [];
      for (const level of ["low", "high", "max", "auto"]) {
        const resolution = resolveReaderCompletion({
          request: {
            ...codexRequest("gpt-6-astra"),
            readerLevel: level,
          } as never,
        });
        assert.isTrue(resolution.ok);
        if (!resolution.ok) return;
        const result = await resolution.reader.complete("Read", {
          model: resolution.reader.model,
        });
        assert.equal(result.text, "OK");
        sentEfforts.push(bodies.at(-1)?.reasoning?.effort ?? "(none)");
      }
      assert.lengthOf(bodies, 4, "one request to Codex per read");
      assert.deepEqual(sentEfforts, ["low", "high", "xhigh", "(none)"]);
    } finally {
      (globalThis as any).ztoolkit = previousToolkit;
      setCodexDirectCatalogDependenciesForTests(undefined);
      resetCodexDirectCatalogForTests();
      if (previousHome === undefined) Zotero.Prefs.clear(homeKey, true);
      else Zotero.Prefs.set(homeKey, previousHome, true);
      await IOUtils.remove(codexHome, { recursive: true });
    }
  });
});
