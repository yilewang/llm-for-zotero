import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

const ASSISTANT_TEXT = [
  "The energy is $E = mc^2$ for a body at rest.",
  "",
  "$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$",
  "",
  "So the sum grows like $n^2$ for large n.",
].join("\n");

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

// #624: Cmd/Ctrl+C on an answer that mixes words and formulas copied every
// formula twice (KaTeX's glyphs and its hidden TeX).
describe("workflow: keyboard copy of an answer selection", function () {
  this.timeout(60000);

  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;

  beforeEach(async function () {
    api = getWorkflowTestApi();
    await api.reset();
  });

  afterEach(async function () {
    if (fixture) {
      await api.cleanupFixture(fixture);
      fixture = null;
    }
    await api.reset();
  });

  it("copies the same Markdown as the response menu's Copy, with each formula once", async function () {
    fixture = await api.createPaperWithPdfFixture({
      title: "Selection Copy Paper",
      pdfTitle: "Selection Copy PDF",
      pages: ["Selection copy page."],
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const copied = await api.exerciseAssistantSelectionKeyboardCopy({
      panelId: panel.panelId,
      assistantText: ASSISTANT_TEXT,
    });
    const message = JSON.stringify(copied);
    assert.isTrue(copied.commandRan, message);
    assert.equal(copied.keyboardText, copied.menuText, message);
    assert.equal(occurrences(copied.keyboardText, "mc^2"), 1, message);
    assert.equal(occurrences(copied.keyboardText, "\\sum_{i=1}"), 1, message);
    assert.include(copied.keyboardText, "The energy is", message);
    assert.include(copied.keyboardText, "for large n.", message);
    assert.isNotEmpty(copied.keyboardHtml, message);
  });
});
