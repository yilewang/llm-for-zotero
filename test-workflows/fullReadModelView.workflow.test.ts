/**
 * What a model reads of a paper_read mode:'full' result: a view sized to the
 * calling runtime, built by the shared sized-view owner (`modelView.ts`)
 * that the plugin Agent and the MCP server both use.
 *
 * - The view shows the coverage receipt, each batch digest once, and the
 *   paper's chunks with their quote ids, as many whole chunks as fit; it
 *   carries neither the citation records nor a second rendering of the
 *   digests.
 * - A runtime that cuts or files away a long tool result (Claude Code,
 *   Codex) gets a view under that limit; the rest of the chunks stay in the
 *   stored result, a top-level list context_read pages from the first chunk
 *   the view left out.
 * - A runtime with no such limit, and the plugin Agent, get every chunk when
 *   the model has room for them.
 *
 * Real Zotero item, PDF and text extraction; the reader is a scripted batch
 * analyzer behind paper_read's own test seam.
 */
import { assert } from "chai";
import { resolvedAgentRequest } from "../test/helpers/resolvedAgentRequest";
import { ZoteroGateway } from "../src/agent/services/zoteroGateway";
import { PdfService } from "../src/agent/services/pdfService";
import { createPaperReadTool } from "../src/agent/tools/read/paperRead";
import { buildPagedModelView } from "../src/agent/execution/modelView";
import { estimateTextTokens } from "../src/utils/modelInputCap";
import { getRuntimeConversationSystemDescriptor } from "../src/core/conversations/conversationSystems";
import type { ExhaustiveBatchAnalyzer } from "../src/shared/exhaustiveDocumentReader";
import type { RuntimeConversationSystem } from "../src/core/conversations/conversationSystems";
import type { AgentToolContext } from "../src/agent/types";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const PAGES = 30;

function pageText(page: number): string {
  const sentences: string[] = [
    page === 1 ? "Abstract. Introduction." : page === 10 ? "2 Methods." : "",
  ];
  for (let index = 0; index < 22; index += 1) {
    sentences.push(
      `On page ${page}, sentence ${index} reports how head-direction cells keep their pairwise offsets across weeks of recordings in several arenas.`,
    );
  }
  return sentences.join(" ");
}

/** A digest per batch, named so a test can count how often it is shown. */
const digestOf = (batchIndex: number) =>
  `Digest of batch ${batchIndex + 1}: the recordings stayed stable for weeks.`;

/** Every chunk of a batch is relevant, as a real reader marks a summary. */
const analyzer: ExhaustiveBatchAnalyzer = async (input) => ({
  digest: digestOf(input.batchIndex),
  relevantChunkIds: input.chunks.map((chunk) => chunk.chunkIndex),
});

describe("workflow: a full paper read is sized to the runtime that reads it", function () {
  this.timeout(300000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let tool: ReturnType<typeof createPaperReadTool>;
  let input: any;
  let whole: any;

  function context(
    conversationSystem: RuntimeConversationSystem | undefined,
  ): AgentToolContext {
    const request = resolvedAgentRequest({
      conversationKey: 0,
      mode: "agent",
      userText: "Summarize this paper.",
      libraryID: Zotero.Libraries.userLibraryID,
    });
    Object.assign(request, {
      model: "gpt-workflow",
      // A model with room for the whole paper: what limits a view below is
      // the runtime, not the model.
      advanced: { ...(request.advanced || {}), inputTokenCap: 1_000_000 },
    });
    return {
      request,
      item: null,
      currentAnswerText: "",
      modelName: "workflow",
      ...(conversationSystem ? { conversationSystem } : {}),
    } as unknown as AgentToolContext;
  }

  async function sizedView(
    conversationSystem: RuntimeConversationSystem | undefined,
  ): Promise<{ view: any; stored: any }> {
    let stored: any;
    const view = await buildPagedModelView({
      toolDefinition: tool,
      toolName: "paper_read",
      input,
      result: whole,
      context: context(conversationSystem),
      storeResult: async (value) => {
        stored = value;
        return "trh_fullread";
      },
    });
    assert.isOk(view, "paper_read sizes a full read");
    return { view, stored };
  }

  const chunkIds = (rows: any[]) =>
    rows.map((row) => `${row.paper}:${row.chunkIndex}`);

  /** What every runtime's view holds, whatever its size. */
  function assertViewShape(view: any) {
    assert.equal(view.mode, "full");
    assert.equal(view.toolResultHandle, "trh_fullread");
    assert.include(view.coverageReceipt.text, "Full-text reading receipt");
    assert.notProperty(view, "synthesisContext");
    assert.notProperty(view, "quoteCitations");
    assert.lengthOf(view.papers, 1);
    const digests = whole.papers[0].digests.map((entry: any) => entry.digest);
    assert.deepEqual(
      view.papers[0].digests.map((entry: any) => entry.digest),
      digests,
      "every batch digest",
    );
    const text = JSON.stringify(view);
    for (const digest of digests)
      assert.equal(text.split(digest).length - 1, 1, `${digest} shown once`);
    assert.notProperty(view.papers[0], "exactEvidence");
    for (const row of view.evidence) {
      assert.equal(row.paper, 1);
      assert.match(row.quoteCitationId, /^Q_/, `chunk ${row.chunkIndex}`);
      assert.isNotEmpty(row.text);
    }
  }

  before(async function () {
    api = Zotero.LLMForZotero.api.workflowTest;
    await api.reset();
    const pages: string[] = [];
    for (let page = 1; page <= PAGES; page += 1) pages.push(pageText(page));
    fixture = await api.createPaperWithPdfFixture({
      title: `Full read sizing ${Date.now()}`,
      pages,
    });
    tool = createPaperReadTool(
      new PdfService(),
      {} as never,
      {} as never,
      new ZoteroGateway(),
      undefined,
      analyzer,
    );
    const validated = tool.validate!({
      mode: "full",
      targets: [{ itemId: fixture.parentItemId }],
    });
    assert.isTrue(validated.ok, JSON.stringify(validated));
    if (!validated.ok) throw new Error("invalid input");
    input = validated.value;
    whole = await tool.execute(input, context(undefined));
    assert.equal(whole.status, "complete", JSON.stringify(whole.warnings));
    assert.isAbove(
      estimateTextTokens(JSON.stringify(whole)),
      25_000,
      "the whole result is over Claude Code's limit",
    );
  });

  after(async function () {
    if (fixture) await api.cleanupFixture(fixture);
    await api.reset();
  });

  for (const system of ["claude_code", "codex"] as const) {
    it(`${system}: the view fits the runtime's tool-result limit, and every chunk stays reachable`, async function () {
      const limit =
        getRuntimeConversationSystemDescriptor(system).toolResultTokens;
      assert.isNumber(limit, `${system} names its tool-result limit`);
      const { view, stored } = await sizedView(system);
      assertViewShape(view);
      // As the MCP server sends it: pretty-printed in its envelope.
      const sent = JSON.stringify({ ok: true, result: view }, null, 2);
      assert.isAtMost(estimateTextTokens(sent), limit!, "under the limit");
      assert.isNotEmpty(view.evidence, "some chunks are shown");
      const all = chunkIds(
        whole.papers[0].exactEvidence.map((chunk: any) => ({
          paper: 1,
          chunkIndex: chunk.chunkIndex,
        })),
      );
      assert.equal(view.omitted?.evidence, all.length - view.evidence.length);
      assert.isAbove(view.omitted.evidence, 0, "the rest is left out");
      // The stored result lists every chunk, the shown ones first, as a
      // top-level list context_read pages.
      assert.isArray(stored.evidence);
      assert.deepEqual(chunkIds(stored.evidence), all, "every chunk");
      assert.deepEqual(
        chunkIds(stored.evidence.slice(0, view.evidence.length)),
        chunkIds(view.evidence),
        "the shown chunks first",
      );
      assert.deepEqual(
        stored.evidence.map((row: any) => row.quoteCitationId),
        whole.papers[0].exactEvidence.map(
          (chunk: any) => chunk.quoteCitationId,
        ),
        "with the quote ids the whole result minted",
      );
      assert.notProperty(stored, "synthesisContext");
      assert.notProperty(stored, "quoteCitations");
    });
  }

  for (const system of ["antigravity", undefined] as const) {
    it(`${system || "plugin Agent"}: a runtime with no tool-result limit gets every chunk the model has room for`, async function () {
      const { view } = await sizedView(system);
      assertViewShape(view);
      assert.notProperty(view.omitted || {}, "evidence");
      assert.deepEqual(
        view.evidence.map((row: any) => row.chunkIndex),
        whole.papers[0].exactEvidence.map((chunk: any) => chunk.chunkIndex),
      );
    });
  }
});
