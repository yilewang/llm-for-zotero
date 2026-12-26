import { assert } from "chai";
import type {
  AgentEvent,
  AgentRunEventRecord,
  AgentToolContext,
  AgentToolProgress,
} from "../src/agent/types";
import type { ZoteroMcpToolActivityEvent } from "../src/agent/mcp/activityTypes";
import type { Message } from "../src/modules/contextPanel/types";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import type { ReaderAdapterFactories } from "../src/agent/reader/resolveReader";
import type { ReaderCompletion } from "../src/shared/readerCompletion";
import type { PaperContextRef } from "../src/shared/types";
import { resolvedAgentRequest } from "../test/helpers/resolvedAgentRequest";

declare const Zotero: any;

const PAPER_TEXT = Array.from(
  { length: 40 },
  (_, index) =>
    `Representations drift. In session ${index}, the population readout stays stable while single neurons change their tuning.`,
).join(" ");

/**
 * A question over many papers spends minutes inside one host digest call.
 * The call reports each paper as it finishes, and the trace row for the call
 * says so while it runs, in every runtime: the plugin Agent's task_update
 * digest parts emit `tool_progress` themselves; Codex, Claude Code and
 * Antigravity get it as the Zotero MCP call's `progress` activity.
 */
describe("workflow: live progress of a long tool call", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  const itemIds: number[] = [];
  const mounted: Array<{ dispose(): void }> = [];
  const stamp = Date.now();
  const titles = [
    `Drift in CA1 place codes ${stamp}`,
    `Stable readout from drifting ensembles ${stamp}`,
    `A record with no abstract ${stamp}`,
  ];

  before(async function () {
    api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    for (const [index, title] of titles.entries()) {
      const item = new Zotero.Item("journalArticle");
      item.libraryID = Zotero.Libraries.userLibraryID;
      item.setField("title", title);
      if (index < 2)
        item.setField(
          "abstractNote",
          `This study ${index} reports how hippocampal representations drift across days.`,
        );
      itemIds.push(await item.saveTx());
    }
  });

  afterEach(function () {
    for (const fixture of mounted.splice(0)) fixture.dispose();
  });

  after(async function () {
    for (const id of itemIds) {
      const item = Zotero.Items.get(id);
      if (item) await item.eraseTx();
    }
  });

  const records = (
    runId: string,
    payloads: AgentEvent[],
  ): AgentRunEventRecord[] =>
    payloads.map((payload, index) => ({
      runId,
      seq: index + 1,
      eventType: payload.type,
      createdAt: Date.now() - (payloads.length - index) * 1000,
      payload,
    }));

  const mount = (runId: string, streaming: boolean) => {
    const message: Message = {
      role: "assistant",
      text: "",
      timestamp: Date.now(),
      runMode: "agent",
      agentRunId: runId,
      streaming,
    };
    const fixture = api.mountAgentActivityTrace(message);
    mounted.push(fixture);
    return fixture;
  };

  const rowTexts = (root: HTMLElement) =>
    (Array.from(root.querySelectorAll(".llm-at-text")) as HTMLElement[]).map(
      (node) =>
        node.querySelector(":scope > span")?.textContent ||
        node.textContent ||
        "",
    );

  /** The reports that moved the count, without those that name a paper begun. */
  const countReports = (reports: readonly AgentToolProgress[]) =>
    reports.filter(
      (entry, index) =>
        !index || entry.completed !== reports[index - 1].completed,
    );

  it("reports each paper of a paper_digest call over the plugin's MCP endpoint while it runs", async function () {
    const runId = `mcp-progress:${stamp}`;
    // What the turn's event channel receives while the call runs.
    const channelEvents: AgentEvent[] = [];
    const { result, activities } = await api.callScopedMcpTool({
      scope: {
        libraryID: Zotero.Libraries.userLibraryID,
        kind: "paper",
        runId,
        exhaustiveReadBackend: "codex_responses",
        publishHostEvent: async (event) => void channelEvents.push(event),
      },
      name: "paper_digest",
      arguments: {
        instruction: "Say what each paper finds about drift",
        targets: itemIds.map((id) => `item:${id}`),
        read: { source: "abstract" },
      },
    });
    assert.isOk(result, "the call returned its rows");
    const phases = activities.map((activity) => activity.phase);
    assert.equal(phases[0], "started");
    assert.equal(phases[phases.length - 1], "completed");
    const progress = activities
      .filter(
        (
          activity,
        ): activity is Extract<
          ZoteroMcpToolActivityEvent,
          { phase: "progress" }
        > => activity.phase === "progress",
      )
      .map((activity) => activity.progress);
    // Once before the first paper, then once per paper, against one total.
    assert.deepEqual(
      countReports(progress).map((entry) => [entry.completed, entry.total]),
      [
        [0, 3],
        [1, 3],
        [2, 3],
        [3, 3],
      ],
      JSON.stringify(progress),
    );
    // Each paper is named while it is being read, and none once all are in.
    assert.sameMembers(
      [...new Set(progress.flatMap((entry) => entry.reading || []))],
      itemIds,
    );
    const last = progress[progress.length - 1]!;
    assert.deepEqual(last.reading, []);
    assert.equal(last.work, "summarize_papers");
    assert.equal(last.failed, 1, "the record with no abstract failed");
    const latestTitles = countReports(progress).flatMap((entry) =>
      entry.latest?.title ? [entry.latest.title] : [],
    );
    assert.sameMembers(latestTitles, titles);
    assert.isTrue(
      progress.some(
        (entry) => entry.latest?.title === titles[2] && !entry.latest.ok,
      ),
    );

    // Task progress hears of each paper as it lands, once per paper, with
    // the paper's state; the call's full record follows when it returns.
    const landed = channelEvents.filter(
      (event): event is Extract<AgentEvent, { type: "paper_ledger_update" }> =>
        event.type === "paper_ledger_update",
    );
    assert.lengthOf(landed, 3, JSON.stringify(channelEvents));
    assert.sameMembers(
      landed.map((event) => event.delta.papers[0]?.itemId),
      itemIds,
    );
    assert.equal(
      new Set(landed.map((event) => event.delta.callId)).size,
      3,
      "each paper applies once",
    );
    assert.isTrue(landed.every((event) => event.delta.reads.length === 0));
    assert.equal(
      landed.find((event) => event.delta.papers[0]?.itemId === itemIds[2])
        ?.delta.papers[0]?.state,
      "matched",
      "the paper that failed is only matched",
    );

    // Claude Code and Antigravity: the call's row, moved by its progress.
    const hostEvents = activities.map(api.toolProgress.claudeEvent);
    const rowId = (hostEvents[0] as { itemId: string }).itemId;
    for (const event of hostEvents.slice(1, -1)) {
      assert.equal(event.type, "tool_progress");
      assert.equal((event as { callId: string }).callId, rowId);
    }
    // Codex's journal keys the progress by the same id as its row.
    const codexEvents = activities.map((activity) =>
      api.toolProgress.codexJournalEvent(activity, "codex-call:1"),
    );
    assert.equal(codexEvents[0].type, "codex_tool_activity");
    for (const event of codexEvents.slice(1, -1))
      assert.deepInclude(event, {
        type: "tool_progress",
        callId: "codex-call:1",
      });

    // The running row while the second paper is the last one in.
    const running = mount(runId, true);
    // started, the 0-of-3 report, then up to the second paper's report.
    const second = activities.findIndex(
      (activity) =>
        activity.phase === "progress" && activity.progress.completed === 2,
    );
    running.render(records(runId, hostEvents.slice(0, second + 1)));
    const texts = rowTexts(running.root);
    assert.isTrue(
      texts.some((text) => /Summarizing papers · 2 of 3 papers/.test(text)),
      texts.join(" | "),
    );
    const bar = running.root.querySelector<HTMLElement>(
      '.llm-at-progress-bar[role="progressbar"]',
    );
    assert.exists(bar, "the running row draws its bar");
    assert.equal(bar!.getAttribute("aria-valuenow"), "2");
    assert.equal(bar!.getAttribute("aria-valuemax"), "3");
    assert.match(
      running.root.querySelector(".llm-at-progress-latest")?.textContent || "",
      /^(Just read|Could not read): /,
    );
    // The row says the count; the header does not repeat it.
    assert.notExists(running.root.querySelector(".llm-agent-activity-count"));
    assert.lengthOf(
      running.root.querySelectorAll(".llm-at-progress-bar"),
      1,
      "one row, one bar",
    );

    // Finished: one plain row, no bar.
    const finished = mount(`${runId}:done`, false);
    finished.render(records(`${runId}:done`, hostEvents));
    assert.isTrue(
      rowTexts(finished.root).includes("Summarized 2 of 3 papers · 1 failed"),
      rowTexts(finished.root).join(" | "),
    );
    assert.notExists(finished.root.querySelector(".llm-at-progress-bar"));
  });

  it("shows calls reading side by side as one row with one bar", function () {
    const runId = `parallel:${stamp}`;
    const progress = (
      callId: string,
      completed: number,
      total: number,
      title?: string,
    ): AgentEvent => ({
      type: "tool_progress",
      callId,
      work: "summarize_papers",
      completed,
      total,
      failed: 0,
      ...(title ? { latest: { title, ok: true } } : {}),
    });
    const started = (itemId: string): AgentEvent => ({
      type: "codex_tool_activity",
      itemId,
      phase: "started",
      toolName: "paper_digest",
      toolLabel: "Digest Papers",
      serverName: "llm_for_zotero",
      // Each call names its own papers.
      args: { targets: [`item:${itemId}`] },
      workCategory: "retrieval",
    });
    // Claude Code's two paper_digest calls of 8 and 7, as in the stored run.
    const events: AgentEvent[] = [
      started("mcp:1"),
      started("mcp:2"),
      progress("mcp:1", 0, 8),
      progress("mcp:2", 0, 7),
      progress("mcp:1", 1, 8, "Speed modulations in grid cells"),
      progress("mcp:2", 1, 7, "Probing variability in a cognitive map"),
      progress("mcp:1", 2, 8, "Mutual information and population coding"),
    ];
    const running = mount(runId, true);
    running.render(records(runId, events));
    assert.lengthOf(running.root.querySelectorAll(".llm-at-progress-bar"), 1);
    const texts = rowTexts(running.root);
    assert.include(
      texts,
      "Summarizing papers · 3 of 15 papers",
      texts.join(" | "),
    );
    assert.notInclude(texts.join(" | "), "Digest Papers");
    assert.equal(
      running.root.querySelector(".llm-at-progress-latest")?.textContent,
      "Just read: Mutual information and population coding",
    );

    // Both calls done: one finished row.
    const finished = mount(`${runId}:done`, false);
    finished.render(
      records(`${runId}:done`, [
        ...events,
        progress("mcp:1", 8, 8, "A neural manifold view of the brain"),
        progress("mcp:2", 7, 7, "Geometry of abstract knowledge"),
        {
          ...(started("mcp:1") as object),
          phase: "completed",
          ok: true,
        } as AgentEvent,
        {
          ...(started("mcp:2") as object),
          phase: "completed",
          ok: true,
        } as AgentEvent,
      ]),
    );
    assert.include(
      rowTexts(finished.root),
      "Summarized 15 of 15 papers",
      finished.root.textContent || "",
    );
    assert.notExists(finished.root.querySelector(".llm-at-progress-bar"));
  });

  it("reports a task_update call's papers across its digest parts against one total", async function () {
    const papers = new Map<number, PaperContextRef>(
      [11, 12, 13].map((itemId, index) => [
        itemId,
        {
          itemId,
          contextItemId: itemId + 100,
          title: `Part paper ${index + 1}`,
          libraryID: Zotero.Libraries.userLibraryID,
        } as PaperContextRef,
      ]),
    );
    const complete: ReaderCompletion = async () => ({
      text: JSON.stringify({
        answer: "The paper reports drift.",
        evidence: [{ section: "", quote: "Representations drift." }],
      }),
    });
    const factories: ReaderAdapterFactories = {
      turnModel: () => complete,
      codexResponses: () => complete,
      claudeBridge: () => complete,
    };
    const request = resolvedAgentRequest({
      conversationKey: 0,
      mode: "agent",
      userText: "Compare these papers",
      libraryID: Zotero.Libraries.userLibraryID,
      model: "gpt-workflow",
    });
    Object.assign(request, {
      authMode: "codex_app_server",
      providerProtocol: "codex_responses",
      exhaustiveReadBackend: "codex_responses",
    });
    const reported: AgentToolProgress[] = [];
    const digestCache = new Map<string, never>();
    const digestRun = await api.toolProgress.runDigestParts({
      parts: [
        { taskId: "run:a", targets: ["item:11", "item:12"] },
        { taskId: "run:b", targets: ["item:13"] },
      ],
      context: {
        request,
        item: null,
        currentAnswerText: "",
        modelName: "workflow",
        runId: `digest-parts:${stamp}`,
        toolCallId: "call-digest",
        reportProgress: async (progress: AgentToolProgress) =>
          void reported.push(progress),
      } as unknown as AgentToolContext,
      deps: {
        resolvePaper: async (_request, itemId) => papers.get(itemId) || null,
        // The third paper has no text: its digest fails.
        readText: async (paper) =>
          paper.itemId === 13
            ? null
            : {
                backend: "text",
                text: PAPER_TEXT,
                totalCharacters: PAPER_TEXT.length,
              },
        readerFactories: factories,
        createCache: () => ({
          get: async (key: string) => digestCache.get(key) || null,
          set: async () => undefined,
          handleOf: async () => undefined,
        }),
      },
      localTaskId: (taskId) => taskId.replace(/^run:/, ""),
    });
    const counts = countReports(reported);
    assert.deepEqual(
      counts.map((entry) => [entry.completed, entry.total, entry.failed]),
      [
        [0, 3, 0],
        [1, 3, 0],
        [2, 3, 0],
        [3, 3, 1],
      ],
      JSON.stringify(digestRun.digestFailures),
    );
    assert.deepEqual(counts[3].latest, { title: "Part paper 3", ok: false });

    // The plugin Agent's own call row reads the progress by its call id.
    const runId = `agent-progress:${stamp}`;
    const fixture = mount(runId, true);
    fixture.render(
      records(runId, [
        // As the plugin Agent emits it: the call's stage opens before it.
        {
          type: "agent_stage",
          stage: "planning",
          status: "started",
          callId: "call-digest",
          toolName: "task_update",
        },
        {
          type: "tool_call",
          callId: "call-digest",
          name: "task_update",
          args: { tasks: [] },
          workCategory: "planning",
        },
        ...counts.slice(0, 2).map(
          (progress): AgentEvent => ({
            type: "tool_progress",
            callId: "call-digest",
            ...progress,
          }),
        ),
      ]),
    );
    assert.isTrue(
      rowTexts(fixture.root).some((text) =>
        text.startsWith("Summarizing papers · 1 of 3 papers"),
      ),
      fixture.root.textContent || "",
    );
    assert.equal(
      fixture.root
        .querySelector(".llm-at-progress-latest")
        ?.textContent?.trim(),
      "Just read: Part paper 1",
    );
  });

  it("keeps one latest progress per call in the Codex trace, under the call's row key", function () {
    const message: Message = {
      role: "assistant",
      text: "",
      timestamp: Date.now(),
      streaming: true,
    };
    const trace = api.toolProgress.createCodexTrace(
      message,
      Object.assign(() => undefined, { flush: () => undefined }),
    );
    const base = {
      requestId: "jsonrpc:7",
      toolName: "paper_digest",
      serverName: "llm_for_zotero",
      correlationId: "codex-call:4",
      timestamp: Date.now(),
    };
    trace.noteMcpToolActivity({ ...base, phase: "started" });
    for (const completed of [0, 1, 2])
      trace.noteMcpToolActivity({
        ...base,
        phase: "progress",
        progress: {
          work: "summarize_papers",
          completed,
          total: 8,
          failed: 0,
          ...(completed
            ? { latest: { title: `P${completed}`, ok: true } }
            : {}),
        },
      });
    const events = (message.pendingAgentTraceEvents || []).map(
      (entry) => entry.payload,
    );
    const progress = events.filter((event) => event.type === "tool_progress");
    assert.lengthOf(progress, 1, JSON.stringify(events));
    assert.deepInclude(progress[0], {
      callId: "codex-call:4",
      completed: 2,
      total: 8,
    });
    assert.isTrue(
      events.some(
        (event) =>
          event.type === "codex_tool_activity" &&
          event.itemId === "codex-call:4",
      ),
    );
    trace.dispose?.();
  });

  it("does not show Claude Code's tool heartbeat as a row", function () {
    const runId = `heartbeat:${stamp}`;
    const fixture = mount(runId, false);
    fixture.render(
      records(runId, [
        { type: "status", text: "tool_progress" },
        { type: "final", text: "Done." },
      ]),
    );
    assert.notInclude(rowTexts(fixture.root), "tool_progress");
  });
});
