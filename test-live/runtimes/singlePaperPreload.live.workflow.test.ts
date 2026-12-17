import { assert } from "chai";
import { writeMineruCacheFiles } from "../../src/services/mineru/mineruCache";
import {
  getLatestAgentRunForConversation,
  listAgentRunEvents,
} from "../../src/agent/store/traceStore";
import {
  MESSAGE_TABLES,
  ensureOwnZoteroHttpServer,
  env,
  waitFor,
  withPrefs,
  workflowApi,
} from "./runtimeLiveShared";

declare const Zotero: any;

/** The latest stored assistant row's resolved quote citations. */
async function latestAssistantCitationIds(
  system: "antigravity" | "codex",
  conversationKey: number,
): Promise<string[]> {
  const rows = (await Zotero.DB.queryAsync(
    `SELECT quote_citations_json AS json FROM ${MESSAGE_TABLES[system]}
     WHERE conversation_key = ? AND role = 'assistant'
     ORDER BY timestamp DESC, rowid DESC LIMIT 1`,
    [conversationKey],
  )) as Array<{ json?: unknown }> | undefined;
  const raw = rows?.[0]?.json;
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as Array<{ id?: string }>;
    return Array.isArray(parsed)
      ? parsed.map((entry) => String(entry?.id || "")).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function citedIds(text: string): string[] {
  return Array.from(
    text.matchAll(/\[\[(?:cite|quote):(Q_[A-Za-z0-9_]+)\]\]/g),
  ).map((match) => match[1]);
}

const PAPER_MARKDOWN = [
  "# Adaptive Sparse Retrieval for Long-Context Scientific Synthesis",
  "",
  "## Abstract",
  "Across four academic benchmarks totaling 1,840 papers, our method (ASRS) reduces end-to-end reading latency by 61.4% while improving claim-level F1 from 0.742 to 0.861 compared to hierarchical batch-digest baselines.",
  "",
  "## 3. Methodology",
  "ASRS admits a single paper directly when its length fits the token budget, avoiding secondary map-reduce summarization calls.",
  "",
  "## 5. Results",
  "Baseline Map-Reduce Reader achieved mean latency 58.3 s and claim F1 0.742. ASRS achieved mean latency 22.5 s (61.4% faster) and claim F1 0.861.",
  "",
  "## 6. Discussion and Limitations",
  "Our study has three primary limitations: (1) papers exceeding 120 pages still require multi-step section navigation; (2) heavily scanned PDFs without reliable OCR degrade heading detection accuracy by 14.2%; and (3) cross-paper synthesis over more than 10 papers still benefits from parallel auxiliary digest workers.",
].join("\n");

async function countToolCalls(conversationKey: number): Promise<number> {
  const run = await getLatestAgentRunForConversation(conversationKey);
  if (!run?.runId) return 0;
  const events = await listAgentRunEvents(run.runId);
  return events.filter(
    (row) =>
      row.eventType === "codex_tool_activity" || row.eventType === "tool_call",
  ).length;
}

describe("live: 2-turn single-paper preload and follow-up citations", function () {
  this.timeout(300_000);

  before(async function () {
    await ensureOwnZoteroHttpServer();
  });

  for (const system of ["antigravity", "codex"] as const) {
    it(`${system}: turn 1 and follow-up turn 2 answer with 0 tool calls and clickable Q_ citations`, async function () {
      const api = workflowApi();
      await api.reset();
      let fixture: Awaited<
        ReturnType<typeof api.createPaperWithPdfFixture>
      > | null = null;
      try {
        // Paths come from env so no user path is committed; unset, the
        // plugin looks the binaries up itself.
        const codexPath = env("LLM_FOR_ZOTERO_LIVE_CODEX_PATH");
        const antigravityPath = env("LLM_FOR_ZOTERO_LIVE_ANTIGRAVITY_PATH");
        await withPrefs(
          {
            conversationSystem: system,
            enableCodexAppServerMode: true,
            enableAntigravityMode: true,
            codexAppServerZoteroMcpToolsEnabled: true,
            mineruEnabled: true,
            ...(codexPath ? { codexAppServerPath: codexPath } : {}),
            ...(antigravityPath
              ? { antigravityBinaryPath: antigravityPath }
              : {}),
            lastUsedRuntimeMode: "chat",
          },
          async () => {
            const pages = PAPER_MARKDOWN.split(/\n(?=## )/).filter((p) =>
              p.trim(),
            );
            fixture = await api.createPaperWithPdfFixture({
              title:
                "Adaptive Sparse Retrieval for Long-Context Scientific Synthesis",
              pdfTitle: `two-turn-${system}.pdf`,
              pages,
            });
            await writeMineruCacheFiles(
              fixture.pdfAttachmentId,
              PAPER_MARKDOWN,
              [],
            );
            const panel = await api.renderPanelForItem(fixture.parentItemId);

            // Turn 1: fresh session preloads paper text.
            const t1 = await api.sendLiveChatTurn(
              panel.panelId,
              "What is the main quantitative latency and F1 improvement of ASRS? Answer briefly in 1-2 sentences and include a [[cite:ID]] passage citation.",
              180_000,
            );
            const diag1 = await api.getDiagnostics(panel.panelId);
            const key = Number(diag1.conversationKey);
            const tools1 = await countToolCalls(key);
            assert.equal(tools1, 0, `${system} turn 1 should use 0 tool calls`);
            assert.match(
              t1.answerText,
              /61\.4%|0\.861/,
              `${system} turn 1 should report ASRS metrics`,
            );
            const snap1 = await waitFor(
              () => latestAssistantCitationIds(system, key),
              (ids) => ids.length > 0,
              10_000,
            );
            assert.isNotEmpty(
              snap1,
              `${system} turn 1 should persist resolved quoteCitations`,
            );
            Zotero.debug(
              `[two-turn] ${system} turn1 cited=${JSON.stringify(citedIds(t1.answerText))} stored=${snap1.length}`,
            );

            // Turn 2: resumed session answers from cached context + resolves citations.
            const t2 = await api.sendLiveChatTurn(
              panel.panelId,
              "What are the three limitations mentioned in Section 6? Answer briefly and include a [[cite:ID]] passage citation.",
              180_000,
            );
            const tools2 = await countToolCalls(key);
            assert.equal(tools2, 0, `${system} turn 2 should use 0 tool calls`);
            assert.match(
              t2.answerText,
              /120 pages|14\.2%|10 papers/i,
              `${system} turn 2 should report Section 6 limitations`,
            );
            const cited2 = citedIds(t2.answerText);
            const snap2 = await waitFor(
              () => latestAssistantCitationIds(system, key),
              (ids) => ids.length > 0,
              10_000,
            );
            Zotero.debug(
              `[two-turn] ${system} turn2 cited=${JSON.stringify(cited2)} stored=${JSON.stringify(snap2)}`,
            );
            assert.isNotEmpty(
              snap2,
              `${system} turn 2 should persist resolved quoteCitations on follow-up turn`,
            );
            for (const id of cited2) {
              assert.include(
                snap2,
                id,
                `${system} turn 2 citation ${id} should resolve to a stored citation`,
              );
            }

            if (key > 0) {
              await api.startNewPanelConversation(panel.panelId);
              await api.deletePanelHistoryConversation(panel.panelId, key);
              await api.sweepPendingDeletionsAsRestart();
            }
          },
        );
      } finally {
        await api.reset();
        if (fixture) await api.cleanupFixture(fixture);
      }
    });
  }
});
