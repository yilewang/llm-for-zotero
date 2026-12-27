import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import type {
  ExternalTurnResult,
  ExternalTurnScenario,
} from "../src/modules/contextPanel/externalTurnReplay";
import { loadUsageEventsForConversation } from "../src/utils/usageStore";

/**
 * Claude Code turns through the real panel, agent engine, and turn host,
 * with only the bridge server scripted. These pin what the turn host does
 * for an external runtime (run records, write fence, review cards, the
 * per-turn Zotero MCP scope, cancel and failure reports), so it can move
 * into a host shared with Antigravity without changing Claude Code mode.
 */
describe("workflow: Claude Code turn host", function () {
  this.timeout(120000);

  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let panelId = "";

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    fixture = await api.createPaperWithPdfFixture({
      title: "Claude turn host fixture",
      pages: ["A disposable paper for Claude Code turn tests."],
    });
  });

  beforeEach(async function () {
    panelId = (await api.renderPanelForItem(fixture.parentItemId)).panelId;
  });

  after(async function () {
    await api.cleanupFixture(fixture);
    await api.reset();
  });

  function run(scenario: ExternalTurnScenario): Promise<ExternalTurnResult> {
    return api.exerciseClaudeBridgeTurn({ panelId, scenario });
  }

  const start = (runId: string) => ({ line: { type: "start", runId } });
  const delta = (text: string) => ({
    line: { type: "event", event: { type: "message_delta", text } },
  });
  const completed = (runId: string, text: string) => ({
    line: {
      type: "outcome",
      outcome: { kind: "completed", runId, text, usedFallback: false },
    },
  });

  it("streams a completed turn to the panel and records the run", async function () {
    const runId = `claude-run-${Date.now()}`;
    const result = await run({
      question: "Say hello.",
      steps: [
        start(runId),
        delta("Hello "),
        delta("there."),
        completed(runId, "Hello there."),
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.runtimeCalls, 1, JSON.stringify(result));
    assert.equal(result.runTurnCalls, 1, JSON.stringify(result));
    assert.equal(result.outcomeText, "Hello there.");
    assert.includeMembers(result.deliveredEvents, ["message_delta"]);
    assert.include(result.storedEvents, "message_delta");
    assert.equal(result.runStatus, "completed");
    assert.equal(result.runFinalText, "Hello there.");
    assert.include(result.messageText || "", "Hello there.");
    assert.isNotNull(result.runTurnPayload);
    assert.isFalse(result.runTurnPayload!.hasMcpServers);
  });

  it("records what the turn's result says it used, once", async function () {
    const runId = `claude-usage-${Date.now()}`;
    const result = await run({
      question: "Count me.",
      steps: [
        start(runId),
        delta("Counted."),
        {
          line: {
            type: "event",
            event: {
              type: "provider_event",
              providerType: "result",
              payload: {
                type: "result",
                subtype: "success",
                usage: {
                  input_tokens: 10,
                  cache_read_input_tokens: 900,
                  cache_creation_input_tokens: 90,
                  output_tokens: 25,
                },
              },
            },
          },
        },
        completed(runId, "Counted."),
      ],
    });
    const rows = (
      await loadUsageEventsForConversation(result.conversationKey)
    ).filter((row) => row.totalTokens > 0);
    assert.lengthOf(rows, 1, JSON.stringify(rows));
    assert.include(rows[0], {
      runtime: "claude-code",
      promptTokens: 1000,
      completionTokens: 25,
      totalTokens: 1025,
      cacheReadTokens: 900,
      cacheWriteTokens: 90,
      countsAsQuestion: true,
      tokenSource: "provider",
    });
  });

  describe("fast mode", function () {
    const PREF = "extensions.zotero.llmforzotero.claudeCodeFastMode";
    let previous: unknown;
    beforeEach(function () {
      previous = Zotero.Prefs.get(PREF, true);
    });
    afterEach(function () {
      if (previous === undefined) Zotero.Prefs.clear(PREF, true);
      else Zotero.Prefs.set(PREF, previous as boolean, true);
    });

    /** Claude Code's `result` message, as the bridge forwards it. */
    const result = (fast: Record<string, string>) => ({
      line: {
        type: "event",
        event: {
          type: "provider_event",
          providerType: "result",
          payload: { type: "result", subtype: "success", ...fast },
        },
      },
    });

    async function turn(on: boolean, fast: Record<string, string>) {
      Zotero.Prefs.set(PREF, on, true);
      panelId = (await api.renderPanelForItem(fixture.parentItemId)).panelId;
      const runId = `claude-fast-${on}-${Date.now()}`;
      const outcome = await run({
        question: "Say hello.",
        steps: [start(runId), result(fast), completed(runId, "Hello.")],
      });
      assert.equal(outcome.outcomeKind, "completed", JSON.stringify(outcome));
      return outcome;
    }

    it("asks the bridge for fast mode only while the chat's Fast toggle is on", async function () {
      const fastTurn = await turn(true, { fast_mode_state: "on" });
      assert.isTrue(fastTurn.runTurnPayload!.fastMode);
      const standardTurn = await turn(false, { fast_mode_state: "off" });
      assert.isFalse(standardTurn.runTurnPayload!.fastMode);
    });

    it("keeps what the turn's result says about whether Fast was used", async function () {
      // As measured on an account without usage credits: the result says
      // fast mode did not serve the turn, and why.
      const refused = await turn(true, {
        fast_mode_state: "off",
        fast_mode_disabled_reason: "extra_usage_disabled",
      });
      assert.deepEqual(api.getClaudeFastModeReport(refused.conversationKey), {
        state: "off",
        reason: "extra_usage_disabled",
      });

      const served = await turn(true, { fast_mode_state: "on" });
      assert.deepEqual(api.getClaudeFastModeReport(served.conversationKey), {
        state: "on",
      });

      // A turn that did not ask for Fast says nothing about whether it can
      // serve, so it forgets the earlier report.
      const standard = await turn(false, { fast_mode_state: "off" });
      assert.isUndefined(api.getClaudeFastModeReport(standard.conversationKey));
    });
  });

  it("steers the running turn through the bridge and records what Claude took", async function () {
    const runId = `claude-steer-${Date.now()}`;
    const result = await run({
      question: "Read the four files.",
      steps: [
        start(runId),
        delta("Reading. "),
        { steer: "focus on methods", answer: { status: "delivered" } },
        {
          line: {
            type: "event",
            event: { type: "user_steering", text: "focus on methods" },
          },
        },
        delta("Methods only."),
        {
          steer: "a refused one",
          answer: { status: "rejected", reason: "turn_ended" },
        },
        completed(runId, "Reading. Methods only."),
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(
      result.steerRequests.map((request) => request.text),
      ["focus on methods", "a refused one"],
    );
    // The same conversation the turn runs under.
    assert.isNumber(result.steerRequests[0]?.conversationKey);
    assert.deepEqual(result.steerResults, [
      { status: "delivered" },
      { status: "rejected", reason: "turn_ended" },
    ]);
    assert.include(result.deliveredEvents, "user_steering");
    assert.include(result.storedEvents, "user_steering");
    assert.isFalse(result.steerableAfterTurn);
  });

  it("records a long stream completely and in order, without the SDK's per-token envelopes", async function () {
    const runId = `claude-run-${Date.now()}`;
    // What the bridge sends for each token: the SDK's raw envelope, then the
    // text it carries as its own event.
    const envelope = {
      line: {
        type: "event",
        event: {
          type: "provider_event",
          providerType: "stream_event",
          payload: { event: { type: "content_block_delta" } },
        },
      },
    };
    const words = Array.from({ length: 40 }, (_, index) => `w${index} `);
    const result = await run({
      question: "Stream a long answer.",
      steps: [
        start(runId),
        ...words.flatMap((word) => [envelope, delta(word)]),
        completed(runId, words.join("")),
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.runStatus, "completed");
    assert.equal(
      result.storedEvents.filter((type) => type === "message_delta").length,
      words.length,
    );
    // Every delivered event is stored, in the order the panel received it.
    assert.deepEqual(result.storedEvents, result.deliveredEvents);
    // The envelope reaches neither the panel nor the run's rows; the only
    // provider events left are the turn's own profiling stages.
    const providerEvents = result.deliveredEvents.filter(
      (type) => type === "provider_event",
    ).length;
    assert.isBelow(providerEvents, words.length, JSON.stringify(result));
    assert.include(result.messageText || "", "w39");
  });

  it("sends the Zotero context and each quoted passage with the user's words", async function () {
    const runId = `claude-run-${Date.now()}`;
    const quote = "Attention lets every token weigh every other token.";
    const result = await run({
      question: "I don't get this sentence.",
      selectedTextContexts: [{ text: quote, source: "model" }],
      steps: [start(runId), completed(runId, "It means...")],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const payload = result.runTurnPayload!;
    assert.include(payload.turnContext, "Zotero context for this turn:");
    assert.include(
      payload.turnContext,
      `Selected text 1 [source=model response]:\n"""\n${quote}\n"""`,
    );
    assert.equal(payload.userText, "I don't get this sentence.");
  });

  it("asks for the attached questions when the composer was empty, without repeating them", async function () {
    const runId = `claude-run-${Date.now()}`;
    const result = await run({
      question: "Why sinusoids?",
      selectedTextContexts: [
        {
          text: "Positional encodings add order information.",
          source: "model",
          userQuery: "Why sinusoids?",
        },
      ],
      steps: [start(runId), completed(runId, "Because...")],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const payload = result.runTurnPayload!;
    assert.include(
      payload.turnContext,
      'Positional encodings add order information.\n"""\nQuestion about this text:\nWhy sinusoids?',
    );
    assert.equal(
      payload.userText,
      "Answer the question attached to each selected text above.",
    );
  });

  it("a retry starts Claude without the answer it replaces", async function () {
    const firstRun = `claude-run-${Date.now()}`;
    const retryRun = `${firstRun}-retry`;
    const result = await run({
      question: "Pick a random whole number between 1 and 1000.",
      steps: [start(firstRun), completed(firstRun, "417")],
      retry: { steps: [start(retryRun), completed(retryRun, "88")] },
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.isNotNull(result.retryTurnPayload, JSON.stringify(result));
    // The Claude session holds the replaced question and answer, so the
    // retry has the bridge drop it before the new answer starts.
    assert.isAtLeast(
      result.invalidateSessionCalls.afterRetry,
      1,
      JSON.stringify(result),
    );
    assert.equal(result.retryTurnPayload!.providerSessionId, "");
    assert.equal(
      result.retryTurnPayload!.userText,
      "Pick a random whole number between 1 and 1000.",
    );
  });

  it("sends the paper's PDF file again when a turn that sent it is retried", async function () {
    const pdfPath = String(
      Zotero.Items.get(fixture.pdfAttachmentId).getFilePath() || "",
    );
    assert.isNotEmpty(pdfPath, "the fixture has a PDF file");
    const firstRun = `claude-run-${Date.now()}`;
    const retryRun = `${firstRun}-retry`;
    const result = await run({
      question: "What does the PDF say?",
      localPdf: true,
      steps: [start(firstRun), completed(firstRun, "It says A.")],
      retry: { steps: [start(retryRun), completed(retryRun, "It says B.")] },
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(
      result.localDocumentPaths,
      [[pdfPath], [pdfPath]],
      "the first turn and its retry both send the PDF file",
    );
  });

  it("shows a bridge permission request as a review card and sends the answer back", async function () {
    const runId = `claude-run-${Date.now()}`;
    const requestId = `confirm-${Date.now()}`;
    const result = await run({
      question: "Run the tool.",
      approve: true,
      steps: [
        start(runId),
        {
          line: {
            type: "event",
            event: {
              type: "confirmation_required",
              requestId,
              action: {
                toolName: "/probe",
                title: "Approve /probe",
                mode: "approval",
                confirmLabel: "Run",
                cancelLabel: "Cancel",
                fields: [],
              },
            },
          },
        },
        { waitForConfirmation: true },
        delta("Ran it."),
        completed(runId, "Ran it."),
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(
      result.confirmationAnswers.map(({ requestId, approved }) => ({
        requestId,
        approved,
      })),
      [{ requestId, approved: true }],
      JSON.stringify(result.deliveredEvents),
    );
    const required = result.deliveredEvents.indexOf("confirmation_required");
    const resolved = result.deliveredEvents.indexOf("confirmation_resolved");
    assert.isAtLeast(required, 0);
    assert.isAbove(resolved, required);
    assert.includeMembers(result.storedEvents, [
      "confirmation_required",
      "confirmation_resolved",
    ]);
  });

  describe("a permission mode picked while a card is open", function () {
    const PREF = "extensions.zotero.llmforzotero.claudeCodePermissionMode";
    let savedMode: unknown;
    beforeEach(function () {
      savedMode = Zotero.Prefs.get(PREF, true);
      Zotero.Prefs.set(PREF, "default", true);
    });
    afterEach(function () {
      if (savedMode === undefined) Zotero.Prefs.clear(PREF, true);
      else Zotero.Prefs.set(PREF, savedMode as string, true);
    });

    const cardSteps = (
      runId: string,
      requestId: string,
      mode: "auto" | "default" | "bypassPermissions",
      answer: { status: "applied" } | { status: "rejected"; reason: string },
    ) => [
      start(runId),
      {
        line: {
          type: "event",
          event: {
            type: "confirmation_required",
            requestId,
            action: {
              toolName: "Bash",
              title: "Allow Bash?",
              mode: "approval",
              confirmLabel: "Allow",
              cancelLabel: "Deny",
              fields: [],
            },
          },
        },
      },
      { switchMode: mode, answer },
      ...(mode === "auto" && answer.status === "applied"
        ? [{ waitForConfirmation: true as const }]
        : []),
      delta("Done."),
      completed(runId, "Done."),
    ];

    it("applies to the running query and withdraws the card with a retry message", async function () {
      const runId = `claude-run-${Date.now()}`;
      const requestId = `confirm-${Date.now()}`;
      const result = await run({
        question: "List the files.",
        steps: cardSteps(runId, requestId, "auto", { status: "applied" }),
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(
        result.setModeRequests.map((body) => body.permissionMode),
        ["auto"],
      );
      assert.deepEqual(result.modeSwitchResults, [{ applied: 1, deferred: 0 }]);
      assert.equal(result.confirmationAnswers.length, 1);
      const [answer] = result.confirmationAnswers;
      assert.equal(answer.requestId, requestId);
      assert.isFalse(answer.approved);
      assert.equal(answer.actionId, "permission_mode_changed");
      assert.include(
        String((answer.data as { message?: unknown })?.message),
        "did not refuse",
      );
    });

    it("keeps the card open when the new mode is Default", async function () {
      const runId = `claude-run-${Date.now()}`;
      const requestId = `confirm-${Date.now()}`;
      const result = await run({
        question: "List the files.",
        approve: true,
        steps: [
          ...cardSteps(runId, requestId, "default", {
            status: "applied",
          }).slice(0, 3),
          { waitForConfirmation: true },
          delta("Done."),
          completed(runId, "Done."),
        ],
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitchResults, [{ applied: 1, deferred: 0 }]);
      assert.deepEqual(
        result.confirmationAnswers.map(({ approved, actionId }) => ({
          approved,
          actionId,
        })),
        [{ approved: true, actionId: undefined }],
      );
    });

    it("waits for the next turn when the query refuses the mode", async function () {
      const runId = `claude-run-${Date.now()}`;
      const requestId = `confirm-${Date.now()}`;
      const result = await run({
        question: "List the files.",
        approve: true,
        steps: [
          ...cardSteps(runId, requestId, "bypassPermissions", {
            status: "rejected",
            reason: "failed",
          }).slice(0, 3),
          { waitForConfirmation: true },
          delta("Done."),
          completed(runId, "Done."),
        ],
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitchResults, [{ applied: 0, deferred: 1 }]);
      assert.isTrue(result.confirmationAnswers[0]?.approved);
    });
  });

  it("reports a bridge error as a failed turn with a status and a fallback", async function () {
    const runId = `claude-run-${Date.now()}`;
    const result = await run({
      question: "Fail please.",
      steps: [
        start(runId),
        { line: { type: "error", error: "Claude exploded" } },
      ],
    });
    assert.equal(result.outcomeKind, "failed", JSON.stringify(result));
    assert.include(result.outcomeText, "Claude exploded");
    const status = result.deliveredEvents.lastIndexOf("status");
    const fallback = result.deliveredEvents.lastIndexOf("fallback");
    assert.isAtLeast(status, 0);
    assert.isAbove(fallback, status);
    assert.equal(result.runStatus, "failed");
  });

  it("ends a stopped turn as cancelled", async function () {
    const runId = `claude-run-${Date.now()}`;
    const result = await run({
      question: "Take your time.",
      steps: [
        start(runId),
        delta("Partial "),
        { abort: true },
        completed(runId, "never"),
      ],
    });
    assert.equal(result.outcomeKind, "cancelled", JSON.stringify(result));
    assert.equal(result.runStatus, "cancelled");
    assert.notInclude(result.deliveredEvents, "final");
  });

  it("stops delivering and recording once the conversation is cleared mid-turn", async function () {
    const runId = `claude-run-${Date.now()}`;
    const result = await run({
      question: "Keep going.",
      steps: [
        start(runId),
        delta("before "),
        { bumpGeneration: true },
        delta("after-clear"),
        completed(runId, "before after-clear"),
      ],
    });
    const deltasDelivered = result.deliveredEvents.filter(
      (type) => type === "message_delta",
    ).length;
    assert.equal(deltasDelivered, 1, JSON.stringify(result));
    // Rows are written in batches, as the in-plugin runtime writes them, and
    // nothing is written once the conversation is cleared: the delta sent
    // before the Clear is stored only if its batch was written by then.
    assert.isAtMost(
      result.storedEvents.filter((type) => type === "message_delta").length,
      1,
    );
  });

  it("hands the bridge a per-turn Zotero MCP scope, runs tools through it, and closes it after the turn", async function () {
    const runId = `claude-run-${Date.now()}`;
    const tag = `claude-host-${Date.now()}`;
    const result = await run({
      question: "Tag this paper, then ask me something.",
      mcp: true,
      approve: true,
      steps: [
        start(runId),
        // An external runtime's own permission system gates its writes, so
        // the plugin applies this one without a card of its own.
        {
          mcpCall: {
            name: "library_update",
            arguments: {
              kind: "tags",
              itemIds: [fixture.parentItemId],
              tags: [tag],
            },
          },
        },
        // The same probe the result runs after the turn, here while it lives.
        { mcpCall: { name: "library_search", arguments: { query: "x" } } },
        // A question for the user always goes through the host's card.
        {
          mcpCall: {
            name: "request_user_input",
            arguments: {
              questions: [
                {
                  id: "q1",
                  question: "Which one?",
                  options: [
                    { id: "a", label: "A" },
                    { id: "b", label: "B" },
                  ],
                },
              ],
            },
          },
        },
        completed(runId, "Done."),
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const payload = result.runTurnPayload!;
    assert.isTrue(payload.hasMcpServers);
    assert.includeMembers(payload.mcpHeaderNames, [
      "Authorization",
      "X-LLM-For-Zotero-Scope",
    ]);
    assert.isNotEmpty(payload.scopeToken);
    assert.isNotEmpty(payload.allowedTools);
    assert.notInclude(payload.allowedTools.join(" "), "library_update");
    assert.lengthOf(result.mcpCallResults, 3);
    assert.isTrue(result.mcpCallResults[0].ok, result.mcpCallResults[0].text);
    assert.isTrue(result.mcpCallResults[1].ok, result.mcpCallResults[1].text);
    const item = Zotero.Items.get(fixture.parentItemId);
    await item.reload(undefined as never, true);
    assert.include(
      item.getTags().map((t: { tag: string }) => t.tag),
      tag,
      result.mcpCallResults[0].text,
    );
    const required = result.deliveredEvents.indexOf("confirmation_required");
    assert.isAtLeast(required, 0, JSON.stringify(result.deliveredEvents));
    assert.isAbove(
      result.deliveredEvents.indexOf("confirmation_resolved"),
      required,
    );
    assert.includeMembers(result.storedEvents, [
      "confirmation_required",
      "confirmation_resolved",
    ]);
    assert.isFalse(result.scopeLiveAfterTurn, "the scope closes with the turn");
  });
  it("does not let a retry after a failed session reset resume the replaced session", async function () {
    // Its own paper, and last in the file: after a third retried chat in one
    // run, this fixture's next turn is not saved (seen 2026-11-27, also with
    // a plain retry here; the panel's own retry saves, live R4).
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude failed reset fixture",
      pages: ["A disposable paper for a failed session reset."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const firstRun = `claude-run-${Date.now()}`;
    const retryRun = `${firstRun}-retry`;
    const result = await api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(firstRun), completed(firstRun, "417")],
          retry: [
            // The bridge cannot drop the session: the retry must not go out.
            {
              steps: [start(`${retryRun}-1`), completed(`${retryRun}-1`, "1")],
              invalidateFails: true,
            },
            // The user retries again once the bridge is back.
            {
              steps: [start(`${retryRun}-2`), completed(`${retryRun}-2`, "88")],
            },
          ],
        },
      })
      .finally(() => api.cleanupFixture(paper));
    const [failed, again] = result.retries;
    assert.isNull(failed.payload, JSON.stringify(result.retries));
    assert.isAtLeast(failed.invalidateCalls, 1);
    assert.isNotNull(again.payload, JSON.stringify(result.retries));
    // The bridge still maps the chat to the session holding "417": the
    // second retry must drop it there, or start a fresh session.
    assert.isTrue(
      again.invalidateCalls >= 1 || again.payload!.forceFreshSession,
      JSON.stringify(result.retries),
    );
    assert.equal(again.payload!.providerSessionId, "");
  });
  /** A Claude chat on its own paper whose Retry could not reset the session. */
  async function afterFailedReset(
    followUps: NonNullable<ExternalTurnScenario["followUps"]>,
  ): Promise<ExternalTurnResult> {
    // Its own paper, as the failed-reset test above.
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude pending reset fixture",
      pages: ["A disposable paper for a pending session reset."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const firstRun = `claude-run-${Date.now()}`;
    return api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(firstRun), completed(firstRun, "417")],
          // An edit or retry whose reset the bridge refused.
          retry: {
            steps: [start(`${firstRun}-r`), completed(`${firstRun}-r`, "1")],
            invalidateFails: true,
          },
          followUps,
        },
      })
      .finally(() => api.cleanupFixture(paper));
  }

  it("finishes a failed reset before the next message, which then continues normally", async function () {
    const run = `claude-run-${Date.now()}`;
    const result = await afterFailedReset([
      {
        question: "What number did you pick?",
        steps: [start(`${run}-f1`), completed(`${run}-f1`, "?")],
      },
      {
        question: "And another one?",
        steps: [start(`${run}-f2`), completed(`${run}-f2`, "5")],
      },
    ]);
    const log = JSON.stringify(result.followUps);
    assert.isNull(result.retries[0].payload, JSON.stringify(result.retries));
    const [first, second] = result.followUps;
    // The session with the replaced answer is dropped before the turn goes.
    assert.isAtLeast(first.invalidateCalls, 1, log);
    assert.isNotNull(first.payload, log);
    assert.equal(first.payload!.providerSessionId, "", log);
    // Nothing is left to reset: the next message continues that session.
    assert.equal(second.invalidateCalls, 0, log);
    assert.isNotNull(second.payload, log);
    assert.isFalse(second.payload!.forceFreshSession, log);
  });

  it("does not send the next message while the failed reset still cannot reach the bridge", async function () {
    const run = `claude-run-${Date.now()}`;
    const result = await afterFailedReset([
      {
        question: "What number did you pick?",
        steps: [start(`${run}-f1`), completed(`${run}-f1`, "?")],
        invalidateFails: true,
      },
    ]);
    const [first] = result.followUps;
    const log = JSON.stringify(result.followUps);
    assert.isAtLeast(first.invalidateCalls, 1, log);
    assert.isNull(first.payload, log);
    assert.include(
      first.status,
      "Could not reset this chat's earlier session",
      log,
    );
  });
  it("does not let a keep-warm request bring back a session a reset dropped", async function () {
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude retain race fixture",
      pages: ["A disposable paper for a retain during a reset."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const run = `claude-run-${Date.now()}`;
    const result = await api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(run), completed(run, "417")],
          retainDuringReset: true,
          followUps: [
            {
              question: "What did you pick?",
              steps: [start(`${run}-f`), completed(`${run}-f`, "?")],
            },
          ],
        },
      })
      .finally(() => api.cleanupFixture(paper));
    const race = result.retainRace!;
    assert.isTrue(race.resetOk, JSON.stringify(race));
    assert.equal(race.savedSessionId, "", JSON.stringify(race));
    // Whichever ran first, the re-sent turn has the bridge drop what it maps
    // and start fresh, so it never resumes the replaced answer.
    const [next] = result.followUps;
    assert.isTrue(next.payload?.forceFreshSession, JSON.stringify(next));
    assert.isNull(next.resumed, JSON.stringify(result.followUps));
  });
  it("keeps the chat's saves and sends going while the bridge holds its session report", async function () {
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude held session report fixture",
      pages: ["A disposable paper for a bridge that stops answering."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const run = `claude-run-${Date.now()}`;
    const result = await api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(run), completed(run, "417")],
          holdSessionInfo: true,
        },
      })
      .finally(() => api.cleanupFixture(paper));
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.isTrue(result.lockFreeWhileReportHeld, JSON.stringify(result));
  });
  it("does not offer a session whose drop is still pending to keep warm", async function () {
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude pending drop fixture",
      pages: ["A disposable paper for a pending session drop."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const run = `claude-run-${Date.now()}`;
    const result = await api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(run), completed(run, "417")],
          // The bridge did not confirm the drop: the chat still names it.
          retry: {
            steps: [start(`${run}-r`), completed(`${run}-r`, "1")],
            invalidateFails: true,
          },
          retainAfterRetries: true,
        },
      })
      .finally(() => api.cleanupFixture(paper));
    assert.isNull(result.retries[0].payload, JSON.stringify(result.retries));
    assert.equal(
      result.retainHint,
      "",
      "no hint for the session on its way out",
    );
  });
  it("starts fresh and does not keep warm while the chat's session waits to be dropped", async function () {
    const paper = await api.createPaperWithPdfFixture({
      title: "Claude pending drop fresh-start fixture",
      pages: ["A disposable paper for a pending session drop."],
    });
    const ownPanelId = (await api.renderPanelForItem(paper.parentItemId))
      .panelId;
    const run = `claude-run-${Date.now()}`;
    const result = await api
      .exerciseClaudeBridgeTurn({
        panelId: ownPanelId,
        scenario: {
          question: "Pick a random whole number between 1 and 1000.",
          steps: [start(run), completed(run, "417")],
          // A turn deletion's drop the bridge never confirmed.
          plantPendingDrop: true,
          retainAfterRetries: true,
          followUps: [
            {
              question: "What did you pick?",
              steps: [start(`${run}-f`), completed(`${run}-f`, "?")],
            },
          ],
        },
      })
      .finally(() => api.cleanupFixture(paper));
    // The bridge would warm or resume its own mapping of that session.
    assert.isFalse(result.retainReachedBridge, "no keep-warm for it");
    const [next] = result.followUps;
    assert.isNotEmpty(result.plantedSession || "");
    assert.isNotNull(next.payload, JSON.stringify(result.followUps));
    // The drop is not due yet, so the turn itself starts fresh.
    assert.isTrue(
      next.payload?.forceFreshSession,
      JSON.stringify(result.followUps),
    );
    assert.notEqual(
      next.resumed,
      result.plantedSession,
      JSON.stringify(result.followUps),
    );
  });
});
