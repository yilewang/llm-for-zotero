/**
 * #598: a paper the user set to MD (MinerU Markdown) is read from its
 * Markdown however a paper_read call names it, in real Zotero (no model):
 * - with no target, the read uses the turn's paper;
 * - with `target` or `targets` naming that same paper by its Zotero ids,
 *   the read still uses the turn's paper, so it keeps the paper's Markdown.
 *   Before the fix, an explicit target rebuilt the paper from its ids
 *   alone and read the PDF's text: Antigravity names the paper this way.
 */
import { assert } from "chai";
import { resolvedAgentRequest } from "../test/helpers/resolvedAgentRequest";
import { PdfService } from "../src/agent/services/pdfService";
import { ZoteroGateway } from "../src/agent/services/zoteroGateway";
import { createPaperReadTool } from "../src/agent/tools/read/paperRead";
import {
  getMineruItemDir,
  writeMineruCacheFiles,
} from "../src/services/mineru/mineruCache";
import type { AgentToolContext } from "../src/agent/types";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const PDF_TEXT = "The PDF text layer says only that lantern boats exist.";
const MARKDOWN = [
  "# Quokka routing for lantern harbors",
  "",
  "QUOKKA-ROUTING sends each lantern boat along the harbor channel with the least wind.",
  "",
  "## Method",
  "",
  "The method ranks every channel by its wind score and picks the lowest.",
].join("\n");

describe("workflow: paper_read reads an MD paper's Markdown however the call names it", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  let libraryID = 0;

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = Zotero.LLMForZotero.api.workflowTest;
    await api.reset();
    libraryID = Zotero.Libraries.userLibraryID;
    fixture = await api.createPaperWithPdfFixture({
      title: `Lantern harbors in MD mode ${Date.now()}`,
      pages: [PDF_TEXT],
    });
    await writeMineruCacheFiles(fixture.pdfAttachmentId, MARKDOWN, []);
  });

  after(async function () {
    if (fixture) await api.cleanupFixture(fixture);
  });

  async function overview(target: Record<string, unknown>): Promise<string> {
    const tool = createPaperReadTool(
      new PdfService(),
      {} as never,
      {} as never,
      new ZoteroGateway(),
    );
    const validated = tool.validate!({ mode: "overview", ...target });
    assert.isTrue(validated.ok, JSON.stringify(validated));
    if (!validated.ok) throw new Error("invalid input");
    // The panel's paper in MD mode, as the send flow puts it on the turn.
    const request = resolvedAgentRequest({
      conversationKey: 0,
      mode: "agent",
      userText: "Can you see this paper?",
      libraryID,
      conversationKind: "paper",
      activeItemId: fixture.parentItemId,
      activePaperContext: {
        libraryID,
        itemId: fixture.parentItemId,
        contextItemId: fixture.pdfAttachmentId,
        title: "Lantern harbors in MD mode",
        mineruCacheDir: getMineruItemDir(fixture.pdfAttachmentId),
      },
      model: "gpt-workflow",
    });
    const result = await tool.execute(validated.value, {
      request,
      item: null,
      currentAnswerText: "",
      modelName: "workflow",
    } as unknown as AgentToolContext);
    return JSON.stringify(result);
  }

  const ids = () => ({
    itemId: fixture.parentItemId,
    contextItemId: fixture.pdfAttachmentId,
  });

  it("reads the Markdown when the call names no paper", async function () {
    const text = await overview({});
    assert.include(text, "QUOKKA-ROUTING");
    assert.notInclude(text, PDF_TEXT);
  });

  it("reads the Markdown when `target` names the turn's paper", async function () {
    const text = await overview({ target: ids() });
    assert.include(text, "QUOKKA-ROUTING");
    assert.notInclude(text, PDF_TEXT);
  });

  it("reads the Markdown when `targets` names the turn's paper", async function () {
    const text = await overview({ targets: [ids()] });
    assert.include(text, "QUOKKA-ROUTING");
    assert.notInclude(text, PDF_TEXT);
  });
});
