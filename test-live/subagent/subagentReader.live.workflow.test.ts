/**
 * Live: the built-in agent's subagent (the "reader") reads the papers of a
 * folder question, on the model the user picked for it.
 *
 * Both run in Codex Direct mode: the main agent on LLM_FOR_ZOTERO_LIVE_MODEL
 * and the subagent, picked as its own model entry as the composer's model
 * menu stores it, on LLM_FOR_ZOTERO_LIVE_SUBAGENT_MODEL. A Library chat asks a question over a folder of eight synthetic
 * papers, each holding one fact that no other paper has. The turn must:
 *
 * - answer with every paper's fact (the papers' reads reached the answer);
 * - have read papers through the subagent: the run's tool results name the
 *   reader model (a full read's `reader`, a digest's `digestReaders`), and
 *   every one is the subagent's model, never the main model.
 *
 *   ZOTERO_PLUGIN_ZOTERO_BIN_PATH=<zotero binary> \
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/subagent \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with a Codex Direct provider> \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=gpt-6.2-astra \
 *   LLM_FOR_ZOTERO_LIVE_SUBAGENT_MODEL=gpt-6-luna \
 *   node scripts/run-workflow-tests.mjs --agent-live
 */
import { assert } from "chai";
import { resolveCodexDirectCredentials } from "../agent/liveAgentCredentials";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero";
const MAIN_ENTRY_ID = "live-main-model";
const SUBAGENT_ENTRY_ID = "live-subagent-model";
const TURN_TIMEOUT_MS = 900_000;

const PAPERS = [
  ["Coastal sediment survey", "SEAGRASS"],
  ["Alpine soil respiration", "LICHEN"],
  ["Urban heat islands", "ASPHALT"],
  ["River delta nitrogen", "MANGROVE"],
  ["Desert dune migration", "GYPSUM"],
  ["Peatland carbon storage", "SPHAGNUM"],
  ["Glacier meltwater chemistry", "MORAINE"],
  ["Coral reef acidification", "ARAGONITE"],
] as const;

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

async function latestRunId(conversationKey: number): Promise<string> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const rows = await Zotero.DB.queryAsync(
      "SELECT run_id, status FROM llm_for_zotero_agent_runs WHERE conversation_key = ? ORDER BY created_at DESC LIMIT 1",
      [conversationKey],
    );
    const row = rows?.[0];
    if (!row) return "";
    if (String(row.status) !== "running" || Date.now() > deadline)
      return String(row.run_id);
    await Zotero.Promise.delay(500);
  }
}

/** The reader models the run's tool results say read its papers. */
function readerModels(events: unknown[]): string[] {
  const models: string[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const record = value as Record<string, unknown>;
    // A full read names its reader once (paper_read `reader`); a digest
    // names each paper's (paper_digest `digestReaders`).
    const reader = record.reader as { model?: unknown; route?: unknown };
    if (
      reader &&
      typeof reader === "object" &&
      typeof reader.model === "string" &&
      typeof reader.route === "string"
    )
      models.push(reader.model);
    if (Array.isArray(record.digestReaders)) {
      for (const reader of record.digestReaders as Array<{ model?: unknown }>)
        models.push(String(reader?.model || ""));
    }
    for (const child of Object.values(record)) {
      if (
        typeof child === "string" &&
        (child.includes('"digestReaders"') || child.includes('"reader"'))
      ) {
        try {
          visit(JSON.parse(child));
        } catch {
          // Not JSON text; nothing to read.
        }
      } else {
        visit(child);
      }
    }
  };
  visit(events);
  return models;
}

describe("live: the built-in agent's subagent reads the papers", function () {
  this.timeout(TURN_TIMEOUT_MS + 120_000);

  it("reads a folder's papers on the subagent's model and answers from them", async function () {
    // Both run in Codex Direct mode (the profile's ~/.codex sign-in).
    const mainModel = environmentValue("LLM_FOR_ZOTERO_LIVE_MODEL");
    const subagentModel = environmentValue(
      "LLM_FOR_ZOTERO_LIVE_SUBAGENT_MODEL",
    );
    assert.isNotEmpty(
      mainModel && subagentModel,
      "Set LLM_FOR_ZOTERO_LIVE_MODEL and LLM_FOR_ZOTERO_LIVE_SUBAGENT_MODEL; this test must not silently skip.",
    );
    const main = await resolveCodexDirectCredentials(mainModel);
    const subagent = await resolveCodexDirectCredentials(subagentModel);
    assert.isOk(main, "the live profile has a Codex Direct provider");
    assert.isOk(subagent, "the live profile has a Codex Direct provider");
    assert.notEqual(main!.model, subagent!.model, "two different models");

    const api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
    const fixtures: WorkflowTestFixture[] = [];
    let collection: any = null;
    try {
      await withPrefs(
        {
          conversationSystem: "upstream",
          enableAgentMode: true,
          lastUsedRuntimeMode: "agent",
          enableClaudeCodeMode: false,
          enableCodexAppServerMode: false,
          modelProviderGroups: JSON.stringify(
            [
              { id: "live-main-provider", entryId: MAIN_ENTRY_ID, c: main! },
              {
                id: "live-subagent-provider",
                entryId: SUBAGENT_ENTRY_ID,
                c: subagent!,
              },
            ].map(({ id, entryId, c }) => ({
              id,
              apiBase: c.apiBase,
              apiKey: c.apiKey,
              providerProtocol: c.providerProtocol,
              ...(c.authMode ? { authMode: c.authMode } : {}),
              models: [{ id: entryId, model: c.model, maxTokens: 8192 }],
            })),
          ),
          modelProviderGroupsMigrationVersion: 3,
          lastUsedModelEntryId: MAIN_ENTRY_ID,
          // The subagent the composer's model menu stores for the Agent.
          readerChoiceAgent: `entry:${SUBAGENT_ENTRY_ID}`,
        },
        async () => {
          collection = new Zotero.Collection();
          collection.libraryID = Zotero.Libraries.userLibraryID;
          collection.name = `Subagent live ${Date.now()}`;
          await collection.saveTx();
          for (const [title, fact] of PAPERS) {
            const fixture = await api.createPaperWithPdfFixture({
              title,
              pdfTitle: `${title} PDF`,
              pages: [
                `${title}. This field study reports a single key finding. ` +
                  `The marker substance identified at every sampling site was ${fact}. ` +
                  "No other marker was found in this study.",
              ],
            });
            fixtures.push(fixture);
            const item = Zotero.Items.get(fixture.parentItemId);
            item.addToCollection(collection.id);
            await item.saveTx();
          }

          const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
          let diag = await api.getDiagnostics(panel.panelId);
          if (diag.conversationKind !== "global")
            diag = await api.togglePanelConversationMode(panel.panelId);
          assert.equal(diag.conversationKind, "global", "a Library chat");
          await api.startNewPanelConversation(panel.panelId, {
            allowReusedDraft: true,
          });
          await api.selectPanelModelEntry(panel.panelId, MAIN_ENTRY_ID);
          diag = await api.getDiagnostics(panel.panelId);
          assert.equal(diag.runtimeMode, "agent", "Agent mode is on");
          const conversationKey = Number(
            diag.conversationKey || diag.panelConversationKey,
          );
          await api.setTaskProgressComposerContexts({
            panelId: panel.panelId,
            collectionContexts: [
              {
                collectionId: Number(collection.id),
                name: collection.name,
                libraryID: collection.libraryID,
              },
            ],
          });

          const turn = await api.sendLiveChatTurn(
            panel.panelId,
            "For every paper in this folder, give its title and the marker substance it identified. Read each paper; do not guess.",
            TURN_TIMEOUT_MS,
          );
          const answer = turn.answerText.toUpperCase();
          const missing = PAPERS.filter(([, fact]) => !answer.includes(fact));
          assert.isEmpty(
            missing.map(([title, fact]) => `${title}: ${fact}`),
            `every paper's fact is in the answer:\n${turn.answerText}`,
          );

          const runId = await latestRunId(conversationKey);
          assert.isNotEmpty(runId, "the turn has an agent run");
          const trace = (await Zotero.LLMForZotero.api.agent.getRunTrace(
            runId,
          )) as { events?: unknown[] } | null;
          const models = readerModels(trace?.events || []);
          // Which tools the run called, with their arguments, for a failure.
          const calls = (trace?.events || [])
            .map((event) => (event as { payload?: any }).payload)
            .filter((payload) => payload?.type === "tool_call")
            .map(
              (payload) =>
                `${payload.name} ${JSON.stringify(payload.args ?? payload.arguments ?? {}).slice(0, 160)}`,
            );
          for (const event of trace?.events || []) {
            const payload = (event as { payload?: any }).payload;
            if (payload?.type !== "tool_result") continue;
            const content = payload.content;
            const record =
              typeof content === "string"
                ? (() => {
                    try {
                      return JSON.parse(content);
                    } catch {
                      return { text: content.slice(0, 200) };
                    }
                  })()
                : content;
            calls.push(
              `result ${payload.name}: keys=${JSON.stringify(Object.keys(record || {}))} reader=${JSON.stringify(record?.reader ?? record?.result?.reader ?? null)}`,
            );
          }
          // LLM_FOR_ZOTERO_SUBAGENT_REPORT: where to save what the run did.
          const reportPath = environmentValue("LLM_FOR_ZOTERO_SUBAGENT_REPORT");
          if (reportPath) {
            await IOUtils.writeUTF8(
              reportPath,
              JSON.stringify(
                {
                  mainModel: main!.model,
                  subagentModel: subagent!.model,
                  question:
                    "For every paper in this folder, give its title and the marker substance it identified. Read each paper; do not guess.",
                  answer: turn.answerText,
                  toolCalls: calls,
                  readerModels: models,
                },
                null,
                2,
              ),
            );
          }
          assert.isNotEmpty(
            models,
            `the run read papers through the subagent (no reader named in its tool results); its calls:\n${calls.join("\n")}`,
          );
          assert.deepEqual(
            [...new Set(models)],
            [subagent!.model],
            `every paper read ran on the subagent's model: ${JSON.stringify(models)}`,
          );
        },
      );
    } finally {
      for (const fixture of fixtures)
        await api.cleanupFixture(fixture).catch(() => undefined);
      if (collection) await collection.eraseTx().catch(() => undefined);
    }
  });
});
