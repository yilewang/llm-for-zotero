/**
 * Live: each conversation system titles a new chat by itself.
 *
 * For each system the panel sends one real question. While the chat has no
 * title of its own, its history row shows the question. Once the answer is
 * stored, the chat's own model writes a short title, which the history row
 * then shows. A title typed by hand afterwards stays through another turn.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=autotitle \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<a Codex Direct model> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *   node scripts/run-workflow-tests.mjs --agent-live
 *
 * Optional: LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS (a subset of the systems),
 * LLM_FOR_ZOTERO_AUTO_TITLE_REPORT (a file that gets one line per system:
 * the title and how long after the answer it was stored).
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import {
  CATALOG_TABLES,
  LIVE_MODEL_ENTRY_ID,
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  selectedSystems,
  waitFor,
  withPrefs,
  workflowApi,
  type LiveSystem,
} from "./runtimeLiveShared";

declare const Zotero: any;
declare const IOUtils: any;

const enabled = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS")
  .split(",")
  .includes("autotitle");

const QUESTION =
  "In two short sentences, why do transformer models need positional encodings?";
const HAND_TITLE = "My own name for this chat";

/** The catalog row's own title: "" while it only shows the first question. */
async function storedTitle(system: LiveSystem, key: number): Promise<string> {
  for (const table of CATALOG_TABLES[system]) {
    const title = await Zotero.DB.valueQueryAsync(
      `SELECT title FROM ${table} WHERE conversation_key = ?`,
      [key],
    );
    if (title) return String(title);
  }
  return "";
}

async function report(line: string): Promise<void> {
  const path = env("LLM_FOR_ZOTERO_AUTO_TITLE_REPORT");
  if (!path) return;
  let earlier = "";
  try {
    earlier = await IOUtils.readUTF8(path);
  } catch {
    /* first line */
  }
  await IOUtils.writeUTF8(path, `${earlier}${line}\n`);
}

describe("live: a new chat gets a generated title", function () {
  this.timeout(600_000);

  before(async function () {
    if (!enabled) this.skip();
    await ensureOwnZoteroHttpServer();
  });

  for (const system of selectedSystems()) {
    it(`${system}: the first answer is followed by a generated title, and a typed title stays`, async function () {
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
      const leftover = { key: 0, panelId: "" };
      try {
        await withPrefs(liveRuntimePrefs(system, credentials!), async () => {
          fixture = await api.createPaperWithPdfFixture({
            title: `Live auto title ${system}`,
            pdfTitle: `live-auto-title-${system}.pdf`,
            pages: [
              "This synthetic page exists only so the panel has a paper to open.",
            ],
          });
          const panel = await api.renderPanelForItem(fixture.parentItemId);
          leftover.panelId = panel.panelId;
          const diag = await api.getDiagnostics(panel.panelId);
          assert.equal(diag.conversationSystem, system, "panel system");
          if (system === "upstream") {
            await api.selectPanelModelEntry(panel.panelId, LIVE_MODEL_ENTRY_ID);
          }

          step.name = "turn 1";
          const turn = await api.sendLiveChatTurn(
            panel.panelId,
            QUESTION,
            300_000,
          );
          const answeredAt = Date.now();
          assert.isNotEmpty(turn.answerText.trim(), "turn 1 has an answer");
          const key = Number(
            (await api.getDiagnostics(panel.panelId)).conversationKey,
          );
          assert.isAbove(key, 0, "the turn has a conversation key");
          leftover.key = key;

          step.name = "generated title";
          const title = await waitFor(
            () => storedTitle(system, key),
            (value) => Boolean(value),
            120_000,
          );
          const waitedMs = Date.now() - answeredAt;
          await report(`${system}\t${waitedMs} ms\t${title}`);
          assert.isNotEmpty(title, "a title was stored after the answer");
          assert.notEqual(title, QUESTION, "the title is not the question");
          assert.isAtMost(title.length, 64, `a short title: ${title}`);
          assert.notInclude(title, "\n", "a one-line title");

          step.name = "history row";
          const row = (await api.listPanelHistory(panel.panelId)).find(
            (entry) => entry.conversationKey === key,
          );
          assert.equal(row?.title, title, "the history row shows the title");

          step.name = "typed title stays";
          await api.renamePanelHistoryConversation(
            panel.panelId,
            key,
            HAND_TITLE,
          );
          assert.equal(await storedTitle(system, key), HAND_TITLE);
          await api.sendLiveChatTurn(
            panel.panelId,
            "Reply with exactly: OK",
            300_000,
          );
          // A title call that wrongly ran would land within this wait.
          await Zotero.Promise.delay(15_000);
          assert.equal(
            await storedTitle(system, key),
            HAND_TITLE,
            "another turn leaves the typed title alone",
          );
        });
      } catch (error) {
        assert.fail(
          `${system} failed at ${step.name}: ${describeError(error)}`,
        );
      } finally {
        if (leftover.key && leftover.panelId) {
          // Also invalidates the runtime's own session for this key.
          await withPrefs(liveRuntimePrefs(system, credentials!), async () => {
            await api.startNewPanelConversation(leftover.panelId);
            await api.deletePanelHistoryConversation(
              leftover.panelId,
              leftover.key,
            );
            await api.sweepPendingDeletionsAsRestart();
          }).catch(() => undefined); // cleanup only; the failure is reported
        }
        await api.reset();
        if (fixture) await api.cleanupFixture(fixture);
      }
    });
  }
});
