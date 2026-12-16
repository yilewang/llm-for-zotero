import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { PREVIEW_THEME_COLORS } from "../src/utils/previewTheme";

/**
 * The prompt asks for the named theme colors (`var(--llm-blue)`), and models
 * use them in Mermaid `classDef`/`style`/`linkStyle` lines too. Mermaid cannot
 * parse `var(...)`, so the renderer writes the current theme's values in.
 * Before the fix this diagram failed with "Parse error ... got '(-'".
 */

declare const Zotero: any;

const THEMED_MERMAID_FENCE = [
  "```mermaid",
  "flowchart TD",
  "  A[Problem] --> B[Method]",
  "  B --> C[Findings]",
  "  classDef core fill:transparent,stroke:var(--llm-blue),stroke-width:2px",
  "  class B core",
  "  style C fill:transparent,stroke:var(--llm-green)",
  "  linkStyle 0 stroke:var(--llm-red)",
  "```",
].join("\n");

describe("workflow: mermaid diagrams with the named theme colors", function () {
  this.timeout(120_000);

  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];

  before(function () {
    api = (Zotero as any).LLMForZotero?.api?.workflowTest;
    assert.isOk(api, "workflow test API should be installed");
  });

  beforeEach(async function () {
    await api.reset();
  });

  afterEach(async function () {
    for (const fixture of fixtures.splice(0)) {
      await api.cleanupFixture(fixture);
    }
    await api.reset();
  });

  it("renders var(--llm-NAME) colors as the current theme's values", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Mermaid theme colors paper",
      pdfTitle: "Mermaid theme colors paper PDF",
    });
    fixtures.push(fixture);
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    await api.renderAssistantForPanel(panel.panelId, {
      text: `The paper in one picture:\n\n${THEMED_MERMAID_FENCE}`,
    });
    const root = (Zotero.getMainWindow() as Window).document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    assert.isOk(root, "sidebar panel root");

    const preview = () =>
      root.querySelector(".llm-mermaid-preview") as HTMLElement | null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const state = preview()?.dataset.mermaidState;
      if (state === "rendered" || state === "error") break;
      await Zotero.Promise.delay(50);
    }
    const shown = preview();
    assert.isOk(shown, "the mermaid preview exists");
    assert.equal(
      shown!.dataset.mermaidState,
      "rendered",
      `the diagram renders (got: ${shown!.textContent})`,
    );

    const theme = shown!.dataset.llmMermaidTheme as "light" | "dark";
    assert.oneOf(theme, ["light", "dark"], "the diagram records its theme");
    const colors = PREVIEW_THEME_COLORS[theme];
    const svg = (shown!.dataset.llmRenderedSvg || "").toLowerCase();
    assert.notInclude(svg, "var(--llm-", "no unresolved color names");
    for (const name of ["blue", "green", "red"] as const) {
      assert.include(svg, colors[name], `${name} is the ${theme} value`);
    }
  });
});
