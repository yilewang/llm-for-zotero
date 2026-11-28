/**
 * Live regression R1 (selected text reaches the agent) on every runtime.
 *
 * For each conversation system, a passage is added to the composer through
 * the panel's own Add Text path, and one live turn asks for the code word in
 * that passage. The code word appears nowhere else (not in the paper, not in
 * the question), so the model can only answer it when the quoted passage
 * reached it. This once broke for Antigravity after it had been fixed for
 * Claude Code; running it for every runtime keeps that from happening again.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=selected-text \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<model entry> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *     node scripts/run-workflow-tests.mjs --agent-live
 *
 * Optional: LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS (a subset of systems),
 * LLM_FOR_ZOTERO_LIVE_ANTIGRAVITY_PATH (default: the plugin finds agy).
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import {
  LIVE_MODEL_ENTRY_ID,
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  panelElement,
  randomTag,
  selectedSystems,
  shortSystemName,
  withPrefs,
  workflowApi,
} from "./runtimeLiveShared";

const selectedTests = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS");
const enabled =
  !selectedTests || selectedTests.split(",").includes("selected-text");

describe("live R1: selected text reaches every runtime", function () {
  this.timeout(600_000);

  // Codex, Claude Code and Antigravity call this instance's MCP endpoint
  // over HTTP.
  before(async function () {
    if (!enabled) this.skip();
    await ensureOwnZoteroHttpServer();
  });

  for (const system of selectedSystems()) {
    it(`${system}: answers from a passage quoted with Add Text`, async function () {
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
        await withPrefs(liveRuntimePrefs(system, credentials!), async () => {
          fixture = await api.createPaperWithPdfFixture({
            title: `Live selected text ${system}`,
            pdfTitle: `live-selected-text-${system}.pdf`,
            pages: [
              "A disposable paper about harbour lanterns. It names no code words.",
            ],
          });
          const panel = await api.renderPanelForItem(fixture.parentItemId);
          const diag = await api.getDiagnostics(panel.panelId);
          assert.equal(diag.conversationSystem, system, "panel system");
          if (system === "upstream") {
            await api.selectPanelModelEntry(panel.panelId, LIVE_MODEL_ENTRY_ID);
          }

          const codeWord = `QUOTE-${shortSystemName(system).toUpperCase()}-${randomTag().toUpperCase()}`;
          step.name = "add text";
          await api.setMountedPanelSelectedText(
            panelElement(panel.panelId),
            `The harbour keeper's ledger records the code word ${codeWord} beside the last lantern.`,
          );

          step.name = "turn";
          try {
            const turn = await api.sendLiveChatTurn(
              panel.panelId,
              "Which code word does the passage I quoted record? Reply with only that code word.",
              300_000,
            );
            assert.include(
              turn.answerText,
              codeWord,
              "the answer quotes the code word that only the selected passage contains",
            );
          } finally {
            // Each run starts on a reset DB and so gets the same conversation
            // key; deleting the conversation through the plugin also ends a
            // runtime session that would otherwise be resumed next run.
            const key = Number(
              (await api.getDiagnostics(panel.panelId)).conversationKey,
            );
            if (key > 0) {
              await api.startNewPanelConversation(panel.panelId);
              await api.deletePanelHistoryConversation(panel.panelId, key);
              await api.sweepPendingDeletionsAsRestart();
            }
          }
        });
      } catch (error) {
        throw new Error(
          `${system} failed at ${step.name}: ${describeError(error)}`,
        );
      } finally {
        await api.reset();
        if (fixture) await api.cleanupFixture(fixture);
      }
    });
  }
});
