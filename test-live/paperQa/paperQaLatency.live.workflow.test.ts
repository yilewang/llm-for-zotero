/**
 * Live timing of single-paper QA on each external runtime.
 *
 * For each runtime (Claude Code, Codex, Antigravity), in agent mode, opens a
 * paper chat on a real PDF and sends one question in a new conversation. It
 * records the wall time of the turn and every run event with its time, so a
 * report shows where the turn spent its time (tool calls and the model's own
 * rounds). No check sets a time limit: the answer must only be non-empty.
 *
 *   ZOTERO_PLUGIN_ZOTERO_BIN_PATH=<zotero binary> \
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/paperQa \
 *   LLM_FOR_ZOTERO_LIVE_PAPER_PDF=<a real paper PDF> \
 *   LLM_FOR_ZOTERO_PERF_REPORT_DIR=<dir> \
 *   node scripts/run-workflow-tests.mjs --agent-live
 *
 * Optional: LLM_FOR_ZOTERO_LIVE_PAPER_QA_SYSTEMS (subset of claude_code,
 * codex, antigravity), LLM_FOR_ZOTERO_LIVE_PAPER_QA_QUESTIONS (a
 * "|"-separated list; default one summary request),
 * LLM_FOR_ZOTERO_LIVE_PAPER_QA_LABEL (report file prefix),
 * LLM_FOR_ZOTERO_LIVE_PAPER_QA_SOURCE ("pdf" sends the paper as the PDF
 * file, the paper chip's purple source, instead of through Zotero's tools),
 * LLM_FOR_ZOTERO_LIVE_CODEX_PATH, LLM_FOR_ZOTERO_LIVE_CODEX_MODEL,
 * LLM_FOR_ZOTERO_LIVE_CODEX_REASONING, LLM_FOR_ZOTERO_LIVE_CLAUDE_MODEL,
 * LLM_FOR_ZOTERO_LIVE_ANTIGRAVITY_MODEL.
 */
import { assert } from "chai";
import {
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  withPrefs,
  workflowApi,
} from "../runtimes/runtimeLiveShared";
import {
  choosePdfFileSource,
  sendTurn,
} from "../../test/helpers/panelTurnActions";

declare const Zotero: any;
declare const IOUtils: any;
declare const PathUtils: any;

type QaSystem = "claude_code" | "codex" | "antigravity";
const QA_SYSTEMS: readonly QaSystem[] = ["claude_code", "codex", "antigravity"];
const TURN_TIMEOUT_MS = 600_000;

function qaSystems(): QaSystem[] {
  const requested = env("LLM_FOR_ZOTERO_LIVE_PAPER_QA_SYSTEMS")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return requested.length
    ? QA_SYSTEMS.filter((system) => requested.includes(system))
    : [...QA_SYSTEMS];
}

function questions(): string[] {
  const listed = env("LLM_FOR_ZOTERO_LIVE_PAPER_QA_QUESTIONS")
    .split("|")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return listed.length ? listed : ["Summarize this paper."];
}

function runtimePrefs(system: QaSystem): Record<string, unknown> {
  const codexPath = env("LLM_FOR_ZOTERO_LIVE_CODEX_PATH");
  const codexModel = env("LLM_FOR_ZOTERO_LIVE_CODEX_MODEL");
  const claudeModel = env("LLM_FOR_ZOTERO_LIVE_CLAUDE_MODEL");
  const antigravityModel = env("LLM_FOR_ZOTERO_LIVE_ANTIGRAVITY_MODEL");
  return {
    conversationSystem: system,
    enableClaudeCodeMode: true,
    enableCodexAppServerMode: true,
    enableAntigravityMode: true,
    enableAgentMode: true,
    lastUsedRuntimeMode: "agent",
    ...(codexPath ? { codexAppServerPath: codexPath } : {}),
    ...(codexModel ? { codexAppServerModel: codexModel } : {}),
    ...(env("LLM_FOR_ZOTERO_LIVE_CODEX_REASONING")
      ? { codexAppServerReasoning: env("LLM_FOR_ZOTERO_LIVE_CODEX_REASONING") }
      : {}),
    ...(claudeModel ? { claudeCodeModel: claudeModel } : {}),
    ...(antigravityModel ? { antigravityRuntimeModel: antigravityModel } : {}),
  };
}

/** A short description of one run event, for the timing report. */
function describeEvent(type: string, payload: any): string {
  const p = payload || {};
  if (type === "tool_call") {
    return `${p.name || ""} ${JSON.stringify(p.args ?? p.input ?? {}).slice(0, 240)}`;
  }
  if (type === "tool_result") {
    const content = JSON.stringify(p.content ?? p.result ?? "");
    return `${p.name || ""} ok=${p.ok} ${content.length} chars ${content.slice(0, 160)}`;
  }
  if (type === "codex_tool_activity") {
    return `${p.phase || ""} ${p.toolName || ""} ${JSON.stringify(p.args ?? {}).slice(0, 240)} ${String(p.text || "").slice(0, 120)}`;
  }
  if (type === "usage") return JSON.stringify(p).slice(0, 200);
  if (type === "status") return String(p.text || "").slice(0, 160);
  if (type === "provider_event") {
    const inner = p.payload || {};
    return `${p.providerType || ""} ${inner.stage || inner.type || ""}`.slice(
      0,
      160,
    );
  }
  return JSON.stringify(p).slice(0, 400);
}

async function runEventsSince(startedAt: number) {
  const runs = (await Zotero.DB.queryAsync(
    "SELECT run_id AS runId, created_at AS createdAt, completed_at AS completedAt, status FROM llm_for_zotero_agent_runs WHERE created_at >= ? ORDER BY created_at",
    [startedAt - 1000],
  )) as any[];
  const out = [];
  for (const run of runs || []) {
    const rows = (await Zotero.DB.queryAsync(
      "SELECT seq, event_type AS type, payload_json AS payload, created_at AS createdAt FROM llm_for_zotero_agent_run_events WHERE run_id = ? ORDER BY seq, id",
      [run.runId],
    )) as any[];
    const events = (rows || [])
      .filter((row) => row.type !== "message_delta" && row.type !== "reasoning")
      .map((row) => {
        let payload: any = {};
        try {
          payload = JSON.parse(String(row.payload));
        } catch {
          payload = {};
        }
        const ts = Number(payload?.ts) || Number(row.createdAt);
        return {
          t: (ts - startedAt) / 1000,
          type: String(row.type),
          desc: describeEvent(String(row.type), payload),
        };
      });
    out.push({
      runId: String(run.runId),
      status: String(run.status),
      wallSeconds:
        run.completedAt && run.createdAt
          ? (Number(run.completedAt) - Number(run.createdAt)) / 1000
          : null,
      events,
    });
  }
  return out;
}

async function deletePanelConversation(panelId: string): Promise<void> {
  const api = workflowApi();
  const key = Number((await api.getDiagnostics(panelId)).conversationKey);
  if (!key) return;
  await api.startNewPanelConversation(panelId);
  await api.deletePanelHistoryConversation(panelId, key);
  await api.sweepPendingDeletionsAsRestart();
}

const pdfPath = env("LLM_FOR_ZOTERO_LIVE_PAPER_PDF");
const reportDir = env("LLM_FOR_ZOTERO_PERF_REPORT_DIR");
const label = env("LLM_FOR_ZOTERO_LIVE_PAPER_QA_LABEL") || "run";
const sendsPdfFile = env("LLM_FOR_ZOTERO_LIVE_PAPER_QA_SOURCE") === "pdf";

describe("live: single-paper QA latency on each runtime", function () {
  this.timeout(3_600_000);

  before(async function () {
    if (!pdfPath) this.skip();
    await ensureOwnZoteroHttpServer();
    // A paper chat's key holds its item id, and the Claude Code bridge keeps
    // its session links outside the test profile: an item id an earlier run
    // used would resume that run's session. Trashed items keep their ids, so
    // these, and the papers below, move every run past the earlier ones.
    for (let index = 0; index < 5; index += 1) {
      const spacer = new Zotero.Item("journalArticle");
      spacer.libraryID = Zotero.Libraries.userLibraryID;
      spacer.setField("title", "Paper QA latency id spacer");
      spacer.deleted = true;
      await spacer.saveTx();
    }
  });

  for (const system of qaSystems()) {
    questions().forEach((question, index) => {
      it(`${system}: question ${index + 1}`, async function () {
        const api = workflowApi();
        await api.reset();
        let panelId = "";
        let parentItemId = 0;
        let attachmentId = 0;
        const report: Record<string, unknown> = { system, question, label };
        try {
          await withPrefs(runtimePrefs(system), async () => {
            const parent = new Zotero.Item("journalArticle");
            parent.libraryID = Zotero.Libraries.userLibraryID;
            parent.setField(
              "title",
              PathUtils.filename(pdfPath).replace(/\.pdf$/i, ""),
            );
            parentItemId = Number(await parent.saveTx());
            const attachment = await Zotero.Attachments.importFromFile({
              file: pdfPath,
              parentItemID: parentItemId,
              contentType: "application/pdf",
            });
            attachmentId = Number(attachment.id);
            const panel = await api.renderPanelForItem(parentItemId);
            panelId = panel.panelId;
            const diag = await api.getDiagnostics(panelId);
            assert.equal(diag.conversationSystem, system, "panel system");
            if (sendsPdfFile) await choosePdfFileSource(panelId);
            report.source = sendsPdfFile ? "pdf" : "zotero_tools";
            const startedAt = Date.now();
            const answer = await sendTurn(panelId, question, TURN_TIMEOUT_MS);
            const seconds = (Date.now() - startedAt) / 1000;
            report.turnSeconds = seconds;
            report.answerChars = answer.text.length;
            report.answer = answer.text;
            report.runs = await runEventsSince(startedAt);
            Zotero.debug(
              `[paper QA latency] ${system} q${index + 1}: ${seconds.toFixed(1)} s, ${answer.text.length} chars`,
            );
            assert.isAbove(answer.text.trim().length, 0, "an answer");
          });
        } catch (error) {
          report.error = describeError(error);
          throw error;
        } finally {
          if (reportDir) {
            await IOUtils.makeDirectory(reportDir, { ignoreExisting: true });
            await IOUtils.writeJSON(
              PathUtils.join(
                reportDir,
                `${label}-${system}-q${index + 1}.json`,
              ),
              report,
            );
          }
          if (panelId) {
            await withPrefs(runtimePrefs(system), () =>
              deletePanelConversation(panelId),
            ).catch(() => undefined);
          }
          await api.reset();
          for (const id of [attachmentId, parentItemId]) {
            if (!id) continue;
            const item = Zotero.Items.get(id);
            if (item) {
              item.deleted = true;
              await item.saveTx().catch(() => undefined);
            }
          }
        }
      });
    });
  }
});
