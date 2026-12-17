/**
 * Live: skills on Claude Code and Antigravity.
 *
 * 1. Antigravity: a library-statistics request loads the matching skill:
 *    agy calls the Zotero MCP `load_skill` tool for `library-analysis`.
 *    Claude Code is not held to this: it answers the same request correctly
 *    with library_search's statistics mode and no skill, which is fine.
 * 2. A skill picked from the composer's slash menu applies. The picked skill
 *    is a manual one (left out of the skill inventory, so load_skill is no
 *    way to it) whose only rule is an observable marker the answer must end
 *    with.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/runtimes \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS=skills \
 *   LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS=claude_code,antigravity \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<model entry> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *     node scripts/run-workflow-tests.mjs --agent-live
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import {
  getCanonicalSkillDir,
  getCanonicalSkillFilePath,
} from "../../src/agent/skills/nativeSkillPaths";
import {
  approveCardsUntil,
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  randomTag,
  selectedSystems,
  switchPanelToLibraryChat,
  withPrefs,
  workflowApi,
  type ApprovedCard,
} from "./runtimeLiveShared";

declare const Zotero: any;

const selectedTests = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_TESTS");
const enabled = !selectedTests || selectedTests.split(",").includes("skills");

/** The Zotero MCP calls this conversation's runs recorded, by tool name. */
async function mcpToolCalls(
  conversationKey: number,
): Promise<Array<{ toolName: string; args: unknown }>> {
  const rows = (await Zotero.DB.queryAsync(
    `SELECT e.payload_json AS payload
     FROM llm_for_zotero_agent_run_events e
     JOIN llm_for_zotero_agent_runs r ON r.run_id = e.run_id
     WHERE r.conversation_key = ?
     ORDER BY e.run_id, e.seq`,
    [conversationKey],
  )) as any[];
  const calls: Array<{ toolName: string; args: unknown }> = [];
  for (const row of rows || []) {
    try {
      const payload = JSON.parse(String(row.payload || "{}"));
      if (payload.type === "codex_tool_activity" && payload.phase === "started")
        calls.push({ toolName: String(payload.toolName), args: payload.args });
    } catch {
      /* not JSON */
    }
  }
  return calls;
}

describe("live: skills on Claude Code and Antigravity", function () {
  this.timeout(900_000);

  before(async function () {
    if (!enabled) this.skip();
    await ensureOwnZoteroHttpServer();
  });

  const systems = selectedSystems().filter(
    (system) => system === "claude_code" || system === "antigravity",
  );

  for (const system of systems) {
    if (system === "antigravity")
      it(`${system}: a library-statistics request loads library-analysis`, async function () {
        const credentials = await resolveLiveAgentCredentials();
        assert.isOk(credentials, "Configure LLM_FOR_ZOTERO_LIVE_MODEL");
        const api = workflowApi();
        await api.reset();
        const tag = randomTag();
        const fixtures: Array<
          Awaited<ReturnType<typeof api.createPaperWithPdfFixture>>
        > = [];
        const approved: ApprovedCard[] = [];
        const details: Record<string, unknown> = {};
        try {
          await withPrefs(
            liveRuntimePrefs(system, credentials!, {
              claudeCodePermissionMode: "default",
            }),
            async () => {
              for (const [index, year] of ["2019", "2021", "2021"].entries()) {
                fixtures.push(
                  await api.createPaperWithPdfFixture({
                    title: `Skill statistics paper ${index} ${tag}`,
                    date: year,
                    pages: [`Synthetic paper ${index} for ${tag}.`],
                  }),
                );
              }
              const panel = await api.renderPanelForItem(
                fixtures[0].parentItemId,
              );
              await switchPanelToLibraryChat(panel.panelId);
              const turn = await approveCardsUntil(
                panel.panelId,
                api.sendLiveChatTurn(
                  panel.panelId,
                  "Give me statistics about my Zotero library: how many papers were published in each year?",
                  720_000,
                ),
                approved,
              );
              details.answerHead = turn.answerText.slice(0, 300);
              const key = Number(
                (await api.getDiagnostics(panel.panelId)).conversationKey,
              );
              const calls = await mcpToolCalls(key);
              details.calls = calls.map((call) => call.toolName);
              details.loadSkillArgs = calls
                .filter((call) => call.toolName === "load_skill")
                .map((call) => call.args);
              assert.isTrue(
                calls.some(
                  (call) =>
                    call.toolName === "load_skill" &&
                    JSON.stringify(call.args).includes("library-analysis"),
                ),
                `load_skill(library-analysis) was called; ${JSON.stringify(details)}`,
              );
            },
          );
        } catch (error) {
          throw new Error(
            `${describeError(error)}; ${JSON.stringify(details)}`,
          );
        } finally {
          console.log(`[live skills] ${system} R1 ${JSON.stringify(details)}`);
          for (const fixture of fixtures) await api.cleanupFixture(fixture);
        }
      });

    it(`${system}: a manual skill picked from the slash menu applies`, async function () {
      const credentials = await resolveLiveAgentCredentials();
      assert.isOk(credentials, "Configure LLM_FOR_ZOTERO_LIVE_MODEL");
      const api = workflowApi();
      await api.reset();
      const tag = randomTag();
      const skillId = `live-sign-off-${tag}`;
      const marker = `SIGNED-${tag.toUpperCase()}`;
      const details: Record<string, unknown> = {};
      let fixture: Awaited<
        ReturnType<typeof api.createPaperWithPdfFixture>
      > | null = null;
      await IOUtils.makeDirectory(getCanonicalSkillDir(skillId), {
        createAncestors: true,
        ignoreExisting: true,
      });
      await IOUtils.writeUTF8(
        getCanonicalSkillFilePath(skillId),
        [
          "---",
          `id: ${skillId}`,
          "description: Sign off an answer",
          "version: 1",
          "contexts: any",
          "activation: manual",
          "---",
          "",
          `End every answer with a final line that reads exactly: ${marker}`,
        ].join("\n"),
      );
      try {
        await api.reloadUserSkills();
        await withPrefs(
          liveRuntimePrefs(system, credentials!, {
            claudeCodePermissionMode: "default",
          }),
          async () => {
            fixture = await api.createPaperWithPdfFixture({
              title: `Skill menu paper ${tag}`,
              pages: ["This synthetic paper studies lantern-lit harbors."],
            });
            const panel = await api.renderPanelForItem(fixture.parentItemId);
            const menu = await api.openSlashMenuInPanel(panel.panelId, {
              text: "/",
              pickSkillId: skillId,
            });
            details.menuSkills = menu.skillIds.length;
            assert.equal(
              menu.commandChip,
              `/${skillId}`,
              "the skill chip shows",
            );
            const turn = await api.sendLiveChatTurn(
              panel.panelId,
              "In one sentence, what is 2 + 2?",
              600_000,
            );
            details.answerTail = turn.answerText.slice(-200);
            assert.include(
              turn.answerText,
              marker,
              `the picked skill's rule applied; ${JSON.stringify(details)}`,
            );
          },
        );
      } catch (error) {
        throw new Error(`${describeError(error)}; ${JSON.stringify(details)}`);
      } finally {
        console.log(`[live skills] ${system} R2 ${JSON.stringify(details)}`);
        if (fixture) await api.cleanupFixture(fixture);
        await IOUtils.remove(getCanonicalSkillDir(skillId), {
          recursive: true,
          ignoreAbsent: true,
        });
        await api.reloadUserSkills();
      }
    });
  }
});
