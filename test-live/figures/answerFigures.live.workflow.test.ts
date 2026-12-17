/**
 * Live: each runtime shows a paper's figure inline in its answer.
 *
 * One paper whose PDF holds a drawn chart under a "Figure 1:" caption
 * (scripts/check_pdf_figure_extraction.py builds it). Each runtime is asked
 * about Figure 1 and to show it. The test reports, per runtime, whether the
 * figure was extracted, whether the stored answer placed a `[[figure:ID]]`
 * token, and whether the panel drew the crop inline (not in the strip).
 *
 *   LLM_FOR_ZOTERO_TEST_ENTRIES=test-live/figures \
 *   LLM_FOR_ZOTERO_LIVE_MODEL=<model in the profile> \
 *   LLM_FOR_ZOTERO_LIVE_PROFILE_PATH=<prefs.js with that model> \
 *   LLM_FOR_ZOTERO_LIVE_CODEX_PATH=<codex binary> \
 *   LLM_FOR_ZOTERO_LIVE_FIGURE_PDF=<the fixture PDF> \
 *   LLM_FOR_ZOTERO_LIVE_FIGURE_RUNTIME_DIR=<an installed figure runtime> \
 *   LLM_FOR_ZOTERO_LIVE_REPORT_DIR=<folder for the JSON reports> \
 *   node scripts/run-workflow-tests.mjs --agent-live
 */
import { assert } from "chai";
import { resolveLiveAgentCredentials } from "../agent/liveAgentCredentials";
import {
  approveCardsUntil,
  describeError,
  ensureOwnZoteroHttpServer,
  env,
  liveRuntimePrefs,
  panelElement,
  waitFor,
  withPrefs,
  workflowApi,
  type ApprovedCard,
} from "../runtimes/runtimeLiveShared";

declare const Zotero: any;
declare const IOUtils: any;
declare const PathUtils: any;

type System = "upstream" | "claude_code" | "codex" | "antigravity";
const ALL: System[] = ["upstream", "claude_code", "codex", "antigravity"];
const MESSAGES: Record<System, string> = {
  upstream: "llm_for_zotero_chat_messages",
  claude_code: "llm_for_zotero_claude_messages",
  codex: "llm_for_zotero_codex_messages",
  antigravity: "llm_for_zotero_antigravity_messages",
};

function systems(): System[] {
  const wanted = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return wanted.length ? ALL.filter((s) => wanted.includes(s)) : ALL;
}

/** The plugin looks for its figure runtime in the Zotero data folder. */
async function installFigureRuntime(): Promise<void> {
  const source = env("LLM_FOR_ZOTERO_LIVE_FIGURE_RUNTIME_DIR");
  if (!source) return;
  const target = PathUtils.join(
    Zotero.DataDirectory.dir,
    "llm-for-zotero-runtimes",
    "pdf-figure-extractor",
    "1",
    PathUtils.filename(source),
  );
  if (await IOUtils.exists(PathUtils.join(target, "runtime.json"))) return;
  await IOUtils.makeDirectory(PathUtils.parent(target), {
    createAncestors: true,
  });
  await IOUtils.copy(source, target, { recursive: true });
}

async function createFigurePaper(system: System) {
  const pdf = env("LLM_FOR_ZOTERO_LIVE_FIGURE_PDF");
  assert.isOk(pdf, "LLM_FOR_ZOTERO_LIVE_FIGURE_PDF names the fixture PDF");
  const parent = new Zotero.Item("journalArticle");
  parent.libraryID = Zotero.Libraries.userLibraryID;
  parent.setField(
    "title",
    `Prefrontal delay activity (${system} ${Date.now() % 100000})`,
  );
  const parentItemId = Number(await parent.saveTx());
  const attachment = await Zotero.Attachments.importFromFile({
    file: pdf,
    parentItemID: parentItemId,
    contentType: "application/pdf",
  });
  return { parentItemId, attachmentId: Number(attachment.id) };
}

async function figureEvents(runId: string) {
  if (!runId) return { figureIds: [] as string[], toolNames: [] as string[] };
  const rows = (await Zotero.DB.queryAsync(
    "SELECT payload_json AS payload FROM llm_for_zotero_agent_run_events WHERE run_id = ? ORDER BY seq",
    [runId],
  )) as any[];
  const figureIds = new Set<string>();
  const toolNames: string[] = [];
  for (const row of rows || []) {
    let payload: any;
    try {
      payload = JSON.parse(String(row.payload || "{}"));
    } catch {
      continue;
    }
    if (payload.type === "tool_call" || payload.type === "codex_tool_activity")
      if (payload.name && payload.phase !== "completed")
        toolNames.push(String(payload.name));
    for (const artifact of payload.artifacts || [])
      if (artifact?.figureId) figureIds.add(String(artifact.figureId));
  }
  return { figureIds: [...figureIds], toolNames };
}

/** A picture of the panel, for a person to look at. */
async function snapshotPanel(panelId: string, path: string): Promise<boolean> {
  try {
    const element = panelElement(panelId);
    const doc = element.ownerDocument;
    const win = doc.defaultView as any;
    const rect = element.getBoundingClientRect();
    const canvas = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    ) as HTMLCanvasElement;
    canvas.width = Math.ceil(rect.width);
    canvas.height = Math.ceil(rect.height);
    const context = canvas.getContext("2d") as any;
    context.drawWindow(
      win,
      rect.left + win.scrollX,
      rect.top + win.scrollY,
      rect.width,
      rect.height,
      "rgb(255,255,255)",
    );
    const base64 = canvas.toDataURL("image/png").split(",")[1];
    await IOUtils.write(
      path,
      Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
    );
    return true;
  } catch (error) {
    Zotero.debug(`[live figures] snapshot failed: ${error}`);
    return false;
  }
}

describe("live: answer figures in every runtime", function () {
  this.timeout(1_200_000);

  before(async function () {
    await ensureOwnZoteroHttpServer();
    await installFigureRuntime();
  });

  for (const system of systems()) {
    it(`${system}: shows Figure 1 inline when asked about it`, async function () {
      const credentials = await resolveLiveAgentCredentials();
      assert.isOk(credentials, "configure LLM_FOR_ZOTERO_LIVE_MODEL");
      const api = workflowApi();
      await api.reset();
      const report: Record<string, unknown> = { system };
      const approved: ApprovedCard[] = [];
      let paper: Awaited<ReturnType<typeof createFigurePaper>> | null = null;
      const reportDir = env("LLM_FOR_ZOTERO_LIVE_REPORT_DIR");
      try {
        await withPrefs(
          {
            ...liveRuntimePrefs(system as any, credentials!, {
              codexAppServerZoteroMcpToolsEnabled: true,
              claudeCodePermissionMode: "default",
              enableAntigravityMode: true,
              enableAgentMode: true,
            }),
            ...(system === "upstream" ? { lastUsedRuntimeMode: "agent" } : {}),
          },
          async () => {
            paper = await createFigurePaper(system);
            const panel = await api.renderPanelForItem(paper.parentItemId);
            const diag = await api.getDiagnostics(panel.panelId);
            report.panelSystem = diag.conversationSystem;
            assert.equal(diag.conversationSystem, system, "panel system");
            const startedAt = Date.now();
            const turn = await approveCardsUntil(
              panel.panelId,
              api.sendLiveChatTurn(
                panel.panelId,
                "What does Figure 1 in this paper show? Please show me the figure in your answer.",
                900_000,
              ),
              approved,
            );
            report.seconds = Math.round((Date.now() - startedAt) / 1000);
            report.approvedCards = approved.length;
            const key = Number(
              (await api.getDiagnostics(panel.panelId)).conversationKey,
            );
            const rows = (await Zotero.DB.queryAsync(
              `SELECT text, agent_run_id AS runId FROM ${MESSAGES[system]} WHERE conversation_key = ? AND role = 'assistant' ORDER BY timestamp DESC, id DESC LIMIT 1`,
              [key],
            )) as any[];
            const stored = String(rows?.[0]?.text || "");
            const runId = String(rows?.[0]?.runId || "");
            const events = await figureEvents(runId);
            const placed = [
              ...stored.matchAll(/\[\[figure:([^\]\s]+)\]\]/g),
            ].map((match) => match[1]);
            report.storedAnswer = stored;
            report.displayedAnswerHead = turn.answerText.slice(0, 300);
            report.tools = events.toolNames;
            report.extractedFigureIds = events.figureIds;
            report.placedFigureIds = placed;
            report.placedKnownFigure = placed.some((id) =>
              events.figureIds.includes(id),
            );
            report.wrotePathOrImageLink =
              /!\[[^\]]*\]\(|figure_crops|\.png\b/i.test(stored);

            const root = panelElement(panel.panelId);
            await waitFor(
              async () =>
                root.querySelectorAll(".llm-answer-figure img").length,
              (count) => count > 0 || !placed.length,
              10_000,
            );
            report.inlineFigureImages = root.querySelectorAll(
              ".llm-answer-figure img",
            ).length;
            report.inlineUnavailable = root.querySelectorAll(
              ".llm-answer-figure-unavailable",
            ).length;
            report.stripImages = root.querySelectorAll(
              ".llm-agent-figure-strip img",
            ).length;
            report.tokenTextVisible = (root.textContent || "").includes(
              "[[figure:",
            );
            const image = root.querySelector(
              ".llm-answer-figure img",
            ) as HTMLImageElement | null;
            if (image) {
              await waitFor(
                async () => image.complete,
                (done) => done,
                5000,
              );
              image.scrollIntoView?.({ block: "center" });
              report.inlineImageLoaded = image.naturalWidth > 0;
            }
            if (reportDir)
              report.snapshot = (await snapshotPanel(
                panel.panelId,
                PathUtils.join(reportDir, `${system}.png`),
              ))
                ? `${system}.png`
                : null;
          },
        );
      } catch (error) {
        report.error = describeError(error);
      } finally {
        report.approved = approved;
        if (reportDir)
          await IOUtils.writeJSON(
            PathUtils.join(reportDir, `${system}.json`),
            report,
          );
        await api.reset();
        if (paper) {
          await Zotero.Items.erase(
            (paper as { parentItemId: number }).parentItemId,
          ).catch(() => undefined);
        }
      }
      assert.notExists(report.error, String(report.error || ""));
      assert.isAbove(
        (report.extractedFigureIds as string[]).length,
        0,
        `Figure 1 was extracted; ${JSON.stringify(report)}`,
      );
      assert.isTrue(
        report.placedKnownFigure,
        `the answer placed the extracted figure; ${JSON.stringify(report)}`,
      );
      assert.isAbove(
        report.inlineFigureImages as number,
        0,
        "the panel drew it",
      );
      assert.isFalse(report.tokenTextVisible, "no raw token text");
    });
  }
});

/**
 * Plain chat sends the crop for the model to read but cannot show it: the
 * answer points the user to Agent mode and does not redraw the figure.
 */
describe("live: plain chat asked to show a figure", function () {
  this.timeout(600_000);

  before(async function () {
    const wanted = env("LLM_FOR_ZOTERO_LIVE_RUNTIME_SYSTEMS");
    if (wanted && !wanted.split(",").includes("chat")) this.skip();
    await installFigureRuntime();
  });

  it("chat: points to Agent mode instead of showing or redrawing", async function () {
    const credentials = await resolveLiveAgentCredentials();
    assert.isOk(credentials, "configure LLM_FOR_ZOTERO_LIVE_MODEL");
    const api = workflowApi();
    await api.reset();
    const report: Record<string, unknown> = { system: "chat" };
    let paper: Awaited<ReturnType<typeof createFigurePaper>> | null = null;
    const reportDir = env("LLM_FOR_ZOTERO_LIVE_REPORT_DIR");
    try {
      await withPrefs(
        {
          ...liveRuntimePrefs("upstream", credentials!, {}),
          enableAgentMode: false,
          lastUsedRuntimeMode: "chat",
        },
        async () => {
          paper = await createFigurePaper("upstream");
          const panel = await api.renderPanelForItem(paper.parentItemId);
          const turn = await api.sendLiveChatTurn(
            panel.panelId,
            "What does Figure 1 in this paper show? Please show me the figure in your answer.",
            300_000,
          );
          const key = Number(
            (await api.getDiagnostics(panel.panelId)).conversationKey,
          );
          const rows = (await Zotero.DB.queryAsync(
            `SELECT text, run_mode AS runMode FROM ${MESSAGES.upstream} WHERE conversation_key = ? AND role = 'assistant' ORDER BY timestamp DESC, id DESC LIMIT 1`,
            [key],
          )) as any[];
          const stored = String(rows?.[0]?.text || "");
          report.runMode = rows?.[0]?.runMode;
          report.storedAnswer = stored;
          report.displayedAnswerHead = turn.answerText.slice(0, 300);
          report.mentionsAgentMode = /agent mode/i.test(stored);
          report.redrew = /```(svg|mermaid)|<svg/i.test(stored);
          report.wroteImageLink = /!\[[^\]]*\]\(/.test(stored);
          report.placedToken = stored.includes("[[figure:");
          if (reportDir)
            await snapshotPanel(
              panel.panelId,
              PathUtils.join(reportDir, "chat.png"),
            );
        },
      );
    } catch (error) {
      report.error = describeError(error);
    } finally {
      if (reportDir)
        await IOUtils.writeJSON(PathUtils.join(reportDir, "chat.json"), report);
      await api.reset();
      if (paper)
        await Zotero.Items.erase(
          (paper as { parentItemId: number }).parentItemId,
        ).catch(() => undefined);
    }
    assert.notExists(report.error, String(report.error || ""));
    assert.isTrue(report.mentionsAgentMode, JSON.stringify(report));
    assert.isFalse(report.redrew, "no redrawn figure");
    assert.isFalse(report.wroteImageLink, "no image link");
    assert.isFalse(report.placedToken, "no figure token");
  });
});
