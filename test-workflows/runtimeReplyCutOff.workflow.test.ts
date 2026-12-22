import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import {
  createMemoryFakeAcpSessionStore,
  type FakeAgyMcpConfig,
} from "../test/helpers/acp/fakeAcpAgent";
import { createFakeAcpChild } from "../test/helpers/acp/fakeAcpChild";

/**
 * A reply that is cut off while it streams keeps the text it had shown, on
 * the runtimes that run through the agent engine (#646 found the native
 * Codex path lost it; `codexReplyInterrupted` covers that one).
 */
describe("workflow: a reply cut off on Claude Code and Antigravity", function () {
  this.timeout(120_000);

  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let panelId = "";

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    fixture = await api.createPaperWithPdfFixture({
      title: "Reply cut-off fixture",
      pages: ["A disposable paper for cut-off reply tests."],
    });
    panelId = (await api.renderPanelForItem(fixture.parentItemId)).panelId;
  });

  afterEach(async function () {
    await api.resetAntigravityReplay();
    await api.cleanupFixture(fixture);
  });

  after(async function () {
    await api.reset();
  });

  const SHOWN = "CUT-OFF-PARTIAL: the first findings are these.";
  const delta = (text: string) => ({
    line: { type: "event", event: { type: "message_delta", text } },
  });

  it("Claude Code: an error after text streamed keeps the text", async function () {
    const runId = `claude-cut-${Date.now()}`;
    const result = await api.exerciseClaudeBridgeTurn({
      panelId,
      scenario: {
        question: "Discuss the paper.",
        steps: [
          { line: { type: "start", runId } },
          delta(SHOWN),
          { line: { type: "error", error: "Claude process exited" } },
        ],
      },
    });
    assert.include(result.messageText || "", SHOWN, JSON.stringify(result));
    assert.notInclude(result.messageText || "", "Error:");
  });

  it("Antigravity: agy dying mid-answer keeps the text", async function () {
    const store = createMemoryFakeAcpSessionStore();
    const result = await api.exerciseAntigravityTurn({
      panelId,
      scenario: {
        question: "Discuss the paper.",
        createChild: (launch) => {
          const child = createFakeAcpChild({
            scenarios: [
              {
                match: /[\s\S]*/,
                title: "Cut off",
                steps: [
                  { type: "text", text: SHOWN },
                  { type: "wait", ms: 30_000 },
                  { type: "text", text: " never arrives" },
                ],
              },
            ],
            store,
            skipPermissions: launch.skipPermissions,
            dataDir: launch.profile.dataDir,
            mcpConfig: () =>
              IOUtils.readJSON(
                PathUtils.join(
                  launch.profile.configDir,
                  "config",
                  "mcp_config.json",
                ),
              ) as Promise<FakeAgyMcpConfig>,
          });
          // The process dies shortly after the shown text left it.
          const readString = child.stdout.readString.bind(child.stdout);
          child.stdout.readString = async () => {
            const chunk = await readString();
            if (chunk.includes("CUT-OFF-PARTIAL"))
              setTimeout(() => void child.kill(), 500);
            return chunk;
          };
          return child;
        },
      },
    });
    assert.include(result.deliveredText, SHOWN, JSON.stringify(result));
    assert.include(result.messageText || "", SHOWN, JSON.stringify(result));
    assert.notInclude(result.messageText || "", "never arrives");
    assert.include(
      JSON.stringify(result.storedMessages),
      SHOWN,
      "the saved message keeps it too",
    );
  });
});
