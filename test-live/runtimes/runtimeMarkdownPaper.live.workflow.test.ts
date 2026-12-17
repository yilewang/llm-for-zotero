/**
 * Live regression R12 (an MD paper is read from its Markdown) on every
 * runtime, with the Zotero MCP tools on and off.
 *
 * Each runtime gets a paper whose MinerU Markdown holds a code word that its
 * PDF text does not, so the model can only answer with it when it read the
 * Markdown. #598: with Zotero MCP off, Antigravity had no way to reach the
 * Markdown, while Claude Code and Codex were given its path.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=markdown-paper \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<model entry> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *     node scripts/run-workflow-tests.mjs --agent-live
 *
 * Optional: LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS (a subset of systems),
 * LLM_FOR_ZOTERO_LIVE_MARKDOWN_MCP ("off", "on", or both by default).
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import { writeMineruCacheFiles } from "../../src/services/mineru/mineruCache";
import {
  LIVE_MODEL_ENTRY_ID,
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  randomTag,
  selectedSystems,
  shortSystemName,
  withPrefs,
  workflowApi,
} from "./runtimeLiveShared";

const selectedTests = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS");
const enabled =
  !selectedTests || selectedTests.split(",").includes("markdown-paper");
const mcpModes = (env("LLM_FOR_ZOTERO_LIVE_MARKDOWN_MCP") || "off,on")
  .split(",")
  .map((entry) => entry.trim())
  .filter((entry): entry is "off" | "on" => entry === "off" || entry === "on");

const PDF_TEXT =
  "A disposable paper about harbour lanterns. Its method is described only in the parsed version. It names no code words.";

describe("live R12: every runtime reads an MD paper's Markdown", function () {
  this.timeout(600_000);

  before(async function () {
    if (!enabled) this.skip();
    await ensureOwnZoteroHttpServer();
  });

  for (const mcp of mcpModes) {
    for (const system of selectedSystems()) {
      it(`${system}, Zotero MCP ${mcp}: answers from the paper's Markdown`, async function () {
        const credentials = await resolveLiveAgentCredentials();
        assert.isOk(
          credentials,
          "Configure LLM_FOR_ZOTERO_LIVE_MODEL in LLM_FOR_ZOTERO_LIVE_PROFILE_PATH; this test must not skip",
        );
        const api = workflowApi();
        await api.reset();
        let fixture: Awaited<
          ReturnType<typeof api.createPaperWithPdfFixture>
        > | null = null;
        const step = { name: "setup" };
        try {
          await withPrefs(
            liveRuntimePrefs(system, credentials!, {
              codexAppServerZoteroMcpToolsEnabled: mcp === "on",
            }),
            async () => {
              fixture = await api.createPaperWithPdfFixture({
                title: `Live Markdown paper ${system} ${mcp}`,
                pdfTitle: `live-markdown-${system}-${mcp}.pdf`,
                pages: [PDF_TEXT],
              });
              const codeWord = `MARKDOWN-${shortSystemName(system).toUpperCase()}-${randomTag().toUpperCase()}`;
              await writeMineruCacheFiles(
                fixture.pdfAttachmentId,
                [
                  "# Harbour lanterns",
                  "",
                  "## Method",
                  "",
                  `The keepers route every lantern boat with the procedure named ${codeWord}.`,
                ].join("\n"),
                [],
              );
              const panel = await api.renderPanelForItem(fixture.parentItemId);
              const diag = await api.getDiagnostics(panel.panelId);
              assert.equal(diag.conversationSystem, system, "panel system");
              if (system === "upstream") {
                await api.selectPanelModelEntry(
                  panel.panelId,
                  LIVE_MODEL_ENTRY_ID,
                );
              }

              step.name = "turn";
              try {
                const turn = await api.sendLiveChatTurn(
                  panel.panelId,
                  "Read this paper's method section. What is the name of the procedure the keepers use to route lantern boats? Reply with only that name.",
                  300_000,
                );
                assert.include(
                  turn.answerText,
                  codeWord,
                  "the answer names the procedure that only the paper's Markdown contains",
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
            `${system} (MCP ${mcp}) failed at ${step.name}: ${describeError(error)}`,
          );
        } finally {
          await api.reset();
          if (fixture) await api.cleanupFixture(fixture);
        }
      });
    }
  }
});
