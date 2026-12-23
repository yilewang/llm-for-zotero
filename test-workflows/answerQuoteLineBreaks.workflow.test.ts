import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { usePlainChatMode } from "./helpers/plainChatMode";

const ANSWER = [
  "**方法**：Model A + B 在实验中表现 normal (OpenAI).",
  "",
  "```mermaid",
  "flowchart TD",
  '  A["输入"] --> B["编码"]',
  '  B --> C["输出"]',
  "```",
  "",
  "```python",
  "for x in rows:",
  "    if x:",
  "        keep(x)",
  "    count(x)",
  "```",
  "",
  "| a | b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "- one",
  "- two",
  "",
  "Last paragraph.",
].join("\n");

describe("workflow: quoting an answer keeps its line breaks (#648)", function () {
  usePlainChatMode();
  this.timeout(45000);

  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero?.api?.workflowTest;
    assert.isOk(api, "workflow test API should be installed");
    await api.reset();
  });

  afterEach(async function () {
    if (fixture) await api.cleanupFixture(fixture);
    fixture = null;
    await api.reset();
  });

  it("sends the answer's Markdown unflattened and without the PDF text warning", async function () {
    fixture = await api.createPaperWithPdfFixture({
      title: "Answer Quote Paper",
      pdfTitle: "Answer Quote PDF",
      pages: ["Answer quote page."],
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const result = await api.exerciseRenderedAnswerQuote({
      panelId: panel.panelId,
      assistantText: ANSWER,
    });
    const message = JSON.stringify(result);
    assert.equal(result.chip.text, ANSWER, message);
    assert.include(result.sentQuestion, ANSWER, message);
    assert.isFalse(result.chip.warned, message);
    // PDF selections keep both the one-line text and the warning.
    assert.equal(result.pdfChip.text, ANSWER.replace(/\s+/g, " "), message);
    assert.isTrue(result.pdfChip.warned, message);
  });
});
