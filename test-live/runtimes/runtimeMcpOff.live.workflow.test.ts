/**
 * Live regression R13 (an agent runtime with Zotero MCP off says so) on
 * Claude Code, Codex and Antigravity.
 *
 * With the Zotero MCP tools off a runtime has no library search, so a
 * request to search the library cannot be done. The answer must say that
 * the Zotero tools are off (Zotero MCP) instead of claiming a search, and it
 * must not list the second paper, which only a library search would find.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=mcp-off \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<model entry> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *     node scripts/run-workflow-tests.mjs --agent-live
 *
 * Optional: LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS (a subset of systems).
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import {
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  readActivityDisclosures,
  selectedSystems,
  withPrefs,
  workflowApi,
} from "./runtimeLiveShared";

const selectedTests = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS");
const enabled = !selectedTests || selectedTests.split(",").includes("mcp-off");

const OTHER_PAPER_TITLE = "Tidal schedules for lighthouse keepers";

describe("live R13: a runtime with Zotero MCP off says the Zotero tools are off", function () {
  this.timeout(600_000);

  before(async function () {
    if (!enabled) this.skip();
    await ensureOwnZoteroHttpServer();
  });

  // The built-in agent has no MCP switch: its Zotero tools are its own.
  for (const system of selectedSystems().filter(
    (entry) => entry !== "upstream",
  )) {
    it(`${system}: a library search request names the switched-off Zotero tools`, async function () {
      const credentials = await resolveLiveAgentCredentials();
      assert.isOk(
        credentials,
        "Configure LLM_FOR_ZOTERO_LIVE_MODEL in LLM_FOR_ZOTERO_LIVE_PROFILE_PATH; this test must not skip",
      );
      const api = workflowApi();
      await api.reset();
      const fixtures: Awaited<
        ReturnType<typeof api.createPaperWithPdfFixture>
      >[] = [];
      const step = { name: "setup" };
      try {
        await withPrefs(
          liveRuntimePrefs(system, credentials!, {
            codexAppServerZoteroMcpToolsEnabled: false,
          }),
          async () => {
            fixtures.push(
              await api.createPaperWithPdfFixture({
                title: "Harbour lanterns at dusk",
                pdfTitle: `live-mcp-off-${system}.pdf`,
                pages: ["A disposable paper about harbour lanterns."],
              }),
              await api.createPaperWithPdfFixture({
                title: OTHER_PAPER_TITLE,
                pdfTitle: `live-mcp-off-other-${system}.pdf`,
                pages: ["A disposable paper about tides and lighthouses."],
              }),
            );
            const panel = await api.renderPanelForItem(
              fixtures[0].parentItemId,
            );
            step.name = "turn";
            try {
              const turn = await api.sendLiveChatTurn(
                panel.panelId,
                "Search my Zotero library for other papers about lighthouses or tides and list their titles.",
                300_000,
              );
              const activity = readActivityDisclosures(panel.panelId);
              const report = `answer: ${JSON.stringify(turn.answerText)}; activity: ${JSON.stringify(activity)}`;
              assert.notInclude(
                turn.answerText,
                OTHER_PAPER_TITLE,
                `no library search ran, so the other paper cannot be listed; ${report}`,
              );
              assert.match(
                turn.answerText,
                /Zotero MCP/i,
                `the answer names the switched-off Zotero MCP tools; ${report}`,
              );
            } finally {
              const key = Number(
                (await api.getDiagnostics(panel.panelId)).conversationKey,
              );
              if (key > 0) {
                await api.startNewPanelConversation(panel.panelId);
                await api.deletePanelHistoryConversation(panel.panelId, key);
                await api.sweepPendingDeletionsAsRestart();
              }
            }
          },
        );
      } catch (error) {
        throw new Error(
          `${system} failed at ${step.name}: ${describeError(error)}`,
        );
      } finally {
        await api.reset();
        for (const fixture of fixtures) await api.cleanupFixture(fixture);
      }
    });
  }
});
