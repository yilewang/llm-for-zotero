/**
 * Live: the built-in agent keeps every stated detail of a long chat through
 * a compaction. The real model writes the summary at /compact, and the
 * answers afterwards must still give every detail exactly. (Codex Direct
 * models take no input cap, so the chat does not fill on its own here; the
 * automatic trigger is covered by test-workflows/agentCompaction.) `LLM_FOR_ZOTERO_LIVE_REPORT`, when
 * set, receives a JSON report of each turn's tokens and cache reads.
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/compaction \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<a Codex Direct model> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with a Codex Direct provider> \
 *   node scripts/run-workflow-tests.mjs --agent-live
 */
import { assert } from "chai";
import {
  liveModelName,
  resolveCodexDirectCredentials,
} from "../agent/liveAgentCredentials";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const IOUtils: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero";
const MODEL_ENTRY_ID = "live-compaction-model";
const ENTRIES = 9;

const weightOf = (n: number) => `${n * 7}.${(n * 37) % 100} mg`;
const PADDING =
  "The balance was tared, the vial was dried for twenty minutes at forty degrees, cooled in the desiccator, and weighed twice; both readings agreed. ".repeat(
    60,
  );

function environmentValue(key: string): string {
  try {
    return String((globalThis as any).Services?.env?.get?.(key) || "").trim();
  } catch {
    return "";
  }
}

async function withPrefs<T>(
  prefs: Record<string, unknown>,
  task: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, unknown>();
  for (const [key, value] of Object.entries(prefs)) {
    const fullKey = `${PREF_PREFIX}.${key}`;
    previous.set(fullKey, Zotero.Prefs.get(fullKey, true));
    Zotero.Prefs.set(fullKey, value, true);
  }
  try {
    return await task();
  } finally {
    for (const [fullKey, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear?.(fullKey, true);
      else Zotero.Prefs.set(fullKey, value, true);
    }
  }
}

const missingWeights = (answer: string, upTo: number) =>
  Array.from({ length: upTo }, (_, i) => i + 1).filter(
    (n) => !answer.includes(weightOf(n)),
  );

describe("live: built-in agent context compaction", function () {
  this.timeout(1800000);

  it("a chat that fills its context still gives every stated detail exactly, before and after /compact", async function () {
    const credentials = await resolveCodexDirectCredentials(
      liveModelName("gpt-6.2-sol"),
    );
    assert.isOk(credentials, "the live profile has a Codex Direct provider");
    const api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
    let fixture: WorkflowTestFixture | null = null;
    const report: Record<string, unknown> = { model: credentials!.model };
    try {
      await withPrefs(
        {
          conversationSystem: "upstream",
          enableClaudeCodeMode: false,
          enableCodexAppServerMode: false,
          modelProviderGroups: JSON.stringify([
            {
              id: "live-compaction-provider",
              apiBase: credentials!.apiBase,
              apiKey: credentials!.apiKey,
              providerProtocol: credentials!.providerProtocol,
              ...(credentials!.authMode
                ? { authMode: credentials!.authMode }
                : {}),
              models: [
                {
                  id: MODEL_ENTRY_ID,
                  model: credentials!.model,
                  maxTokens: 4096,
                },
              ],
            },
          ]),
          modelProviderGroupsMigrationVersion: 3,
          lastUsedModelEntryId: MODEL_ENTRY_ID,
        },
        async () => {
          fixture = await api.createPaperWithPdfFixture({
            title: "Live compaction lab notebook",
            pdfTitle: "Live compaction lab notebook PDF",
            pages: ["A lab notebook page with no sample weights on it."],
          });
          const panel = await api.renderPanelForItem(fixture.parentItemId);
          await api.selectPanelModelEntry(panel.panelId, MODEL_ENTRY_ID);

          const turns: Array<{ question: string; answer: string }> = [];
          const ask = async (question: string) => {
            const turn = await api.sendLiveChatTurn(
              panel.panelId,
              question,
              600000,
            );
            turns.push({
              question: question.slice(0, 60),
              answer: turn.answerText.slice(0, 400),
            });
            return turn.answerText;
          };
          for (let n = 1; n <= ENTRIES; n += 1)
            await ask(
              `Notebook entry ${n}. ${PADDING}\nRecord this exactly: sample ${n} weighed ${weightOf(n)}. Reply only with "Noted ${n}." and nothing else.`,
            );
          const listQuestion =
            "Without using any tool, list every sample number with its exact weight as I gave it, one per line, in the form 'sample N: W'.";
          const recalled = await ask(listQuestion);
          const compactText = await ask("/compact");
          const recalledAfterCompact = await ask(listQuestion);
          const followUp = await ask(
            "Reply only with the weight of sample 1, exactly as I gave it.",
          );

          const conversationKey = Number(
            await Zotero.DB.valueQueryAsync(
              "SELECT conversation_key FROM llm_for_zotero_agent_transcript ORDER BY created_at DESC LIMIT 1",
            ),
          );
          const transcriptRows = (await Zotero.DB.columnQueryAsync(
            "SELECT message_json FROM llm_for_zotero_agent_transcript WHERE conversation_key = ? ORDER BY sequence",
            [conversationKey],
          )) as string[];
          const summaries = transcriptRows
            .map((row) => JSON.parse(row))
            .filter((message) => message?.compaction);
          const lifecycle = await api.readChatTurnLifecycle(conversationKey);
          Object.assign(report, {
            conversationKey,
            storedMessages: transcriptRows.length,
            summaries: summaries.map((message) => ({
              model: message.compaction.model,
              chars: String(message.content).length,
              weightsInSummary:
                ENTRIES - missingWeights(message.content, ENTRIES).length,
            })),
            usage: lifecycle.usageRows.map((row) => ({
              prompt: row.promptTokens,
              cacheRead: row.cacheReadTokens,
              completion: row.completionTokens,
            })),
            compactText,
            missingBeforeCompact: missingWeights(recalled, ENTRIES),
            missingAfterCompact: missingWeights(recalledAfterCompact, ENTRIES),
            followUp,
            turns,
          });
          const reportPath = environmentValue("LLM_FOR_ZOTERO_LIVE_REPORT");
          if (reportPath)
            await IOUtils.writeUTF8(
              reportPath,
              JSON.stringify(report, null, 1),
            );
          const text = JSON.stringify(report, null, 1);

          assert.isAtLeast(
            summaries.length,
            1,
            `/compact stored the model's summary\n${text}`,
          );
          assert.equal(compactText.trim(), "Conversation compacted", text);
          assert.deepEqual(report.missingBeforeCompact, [], text);
          assert.deepEqual(report.missingAfterCompact, [], text);
          assert.include(followUp, weightOf(1), text);
        },
      );
    } finally {
      await api.reset();
      if (fixture) await api.cleanupFixture(fixture);
    }
  });
});
