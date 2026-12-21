import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestEphemeralConversationRowCounts,
} from "../src/modules/contextPanel/workflowTestTypes";
import type { AntigravityTurnScenario } from "../src/modules/contextPanel/antigravityTurnReplay";
import {
  classifyConversationKey,
  isEphemeralConversationKey,
} from "../src/shared/conversationKeySpace";
import {
  createMemoryFakeAcpSessionStore,
  type FakeAcpScenario,
  type FakeAgyMcpConfig,
} from "../test/helpers/acp/fakeAcpAgent";
import { createFakeAcpChild } from "../test/helpers/acp/fakeAcpChild";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

/**
 * A temporary side chat on an agent runtime (#644): the runtime answers on a
 * key of its own that no store saves, on a session the runtime does not
 * keep, and with nothing that changes the library or the computer.
 */
describe("workflow: a side chat on an agent runtime", function () {
  this.timeout(120000);

  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  const sideKeys: number[] = [];

  function assertNoRows(
    counts: WorkflowTestEphemeralConversationRowCounts,
    context: string,
  ): void {
    const nonZero = Object.entries(counts).filter(([, value]) => value !== 0);
    assert.deepEqual(
      nonZero,
      [],
      `${context}: no store may hold a row for the side chat's key`,
    );
  }

  function paperTags(): string[] {
    const item = Zotero.Items.get(fixture.parentItemId);
    return item.getTags().map((entry: { tag: string }) => entry.tag);
  }

  const PREF_PREFIX = "extensions.zotero.llmforzotero.";
  const RUNTIME_PREFS = ["enableClaudeCodeMode", "enableAntigravityMode"];
  const previousPrefs = new Map<string, unknown>();

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    // A side chat offers the runtimes the user has turned on.
    for (const name of RUNTIME_PREFS) {
      previousPrefs.set(name, Zotero.Prefs.get(PREF_PREFIX + name, true));
      Zotero.Prefs.set(PREF_PREFIX + name, true, true);
    }
    fixture = await api.createPaperWithPdfFixture({
      title: "Runtime side chat fixture",
      pages: ["A disposable paper for runtime side chat tests."],
    });
  });

  afterEach(async function () {
    await api.resetAntigravityReplay();
    for (const key of sideKeys.splice(0)) api.discardSidePanelConversation(key);
  });

  after(async function () {
    await api.cleanupFixture(fixture);
    await api.reset();
    for (const [name, value] of previousPrefs) {
      if (value === undefined) Zotero.Prefs.clear(PREF_PREFIX + name, true);
      else Zotero.Prefs.set(PREF_PREFIX + name, value, true);
    }
  });

  it("answers on Claude Code with no kept session, no write tools, and nothing saved", async function () {
    const side = await api.renderSidePanelForItem({
      itemId: fixture.parentItemId,
      mode: "paper",
      system: "claude_code",
      backgroundContext: "User: runtime-side-main-chat-marker",
    });
    sideKeys.push(side.conversationKey);
    assert.deepEqual(classifyConversationKey(side.conversationKey), {
      system: "claude_code",
      kind: "paper",
    });
    assert.isTrue(isEphemeralConversationKey(side.conversationKey));
    assert.equal(side.surface, "side");
    assert.equal(side.conversationSystem, "claude_code");

    const runId = `claude-side-${Date.now()}`;
    const tag = `claude-side-${Date.now()}`;
    const result = await api.exerciseClaudeBridgeTurn({
      panelId: side.panelId,
      scenario: {
        question: "What does this mean?",
        mcp: true,
        approve: true,
        steps: [
          { line: { type: "start", runId } },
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
          { mcpCall: { name: "library_search", arguments: { query: "x" } } },
          {
            line: {
              type: "outcome",
              outcome: {
                kind: "completed",
                runId,
                text: "It means this.",
                usedFallback: false,
              },
            },
          },
        ],
      },
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const payload = result.runTurnPayload!;
    assert.isTrue(payload.unsavedSession, "the bridge keeps no session");
    assert.includeMembers(payload.disallowedTools, [
      "Bash",
      "Edit",
      "Write",
      "Agent",
    ]);
    // The saved mode may run everything unasked; a side chat's turn refuses
    // every tool it was not given by name.
    assert.equal(payload.permissionMode, "dontAsk");
    assert.notInclude(payload.bodyText, "allowDangerouslySkipPermissions");
    assert.include(
      payload.bodyText,
      "temporary side chat, and it is read-only",
    );
    assert.include(payload.bodyText, "runtime-side-main-chat-marker");
    assert.isFalse(
      result.mcpCallResults[0].ok,
      `a library write is refused: ${JSON.stringify(result.mcpCallResults)}`,
    );
    assert.isTrue(
      result.mcpCallResults[1].ok,
      `a library read runs: ${JSON.stringify(result.mcpCallResults)}`,
    );
    assert.notInclude(paperTags(), tag);
    assert.include(result.messageText || "", "It means this.");
    assertNoRows(
      await api.getEphemeralConversationRowCounts(side.conversationKey, [
        runId,
      ]),
      "Claude Code side chat",
    );
  });

  it("answers on Antigravity, declines a command without a card, and saves nothing", async function () {
    const scenarios: FakeAcpScenario[] = [
      {
        match: /run the build/,
        title: "Build",
        steps: [
          {
            type: "tool",
            name: "run_command",
            kind: "execute",
            title: "npm run build",
            result: "built",
          },
          { type: "text", text: "Build output: {{tool}}" },
        ],
      },
      {
        match: /[\s\S]*/,
        title: "Hello",
        steps: [{ type: "text", text: "Hello from Antigravity." }],
      },
    ];
    const store = createMemoryFakeAcpSessionStore();
    const createChild: AntigravityTurnScenario["createChild"] = (launch) =>
      createFakeAcpChild({
        scenarios,
        store,
        skipPermissions: launch.skipPermissions,
        dataDir: launch.profile.dataDir,
        mcpConfig: () =>
          IOUtils.readJSON(
            PathUtils.join(
              launch.profile.configDir,
              "config",
              "mcp_config.json",
            ),
          ) as Promise<FakeAgyMcpConfig>,
      });
    const side = await api.renderSidePanelForItem({
      itemId: fixture.parentItemId,
      mode: "paper",
      system: "antigravity",
    });
    sideKeys.push(side.conversationKey);
    assert.deepEqual(classifyConversationKey(side.conversationKey), {
      system: "antigravity",
      kind: "paper",
    });
    assert.isTrue(isEphemeralConversationKey(side.conversationKey));

    const hello = await api.exerciseAntigravityTurn({
      panelId: side.panelId,
      scenario: {
        createChild,
        question: "Say hello.",
        conversationKey: side.conversationKey,
        // The saved mode runs commands unasked; a side chat does not use it.
        permissionMode: "full-access",
      },
    });
    assert.equal(hello.outcomeKind, "completed", JSON.stringify(hello));
    assert.equal(hello.outcomeText, "Hello from Antigravity.");
    assert.deepEqual(
      hello.launches.map((launch) => launch.skipPermissions),
      [false],
      "the side chat's agy asks before it writes",
    );
    assert.deepEqual(hello.storedMessages, [], "no message is saved");
    assert.isUndefined(hello.storedSessionId, "no agy session is saved");

    const build = await api.exerciseAntigravityTurn({
      panelId: side.panelId,
      scenario: {
        createChild,
        question: "Please run the build.",
        conversationKey: side.conversationKey,
        permissionMode: "full-access",
      },
    });
    assert.equal(build.confirmations, 0, "no review card is shown");
    assert.notInclude(
      build.outcomeText,
      "Build output: built",
      `the command did not run: ${JSON.stringify(build)}`,
    );
    assertNoRows(
      await api.getEphemeralConversationRowCounts(side.conversationKey, [
        hello.runId,
        build.runId,
      ]),
      "Antigravity side chat",
    );

    const configDir = hello.launches[0].profile.configDir;
    assert.isTrue(await IOUtils.exists(configDir));
    api.discardSidePanelConversation(side.conversationKey);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && (await IOUtils.exists(configDir))) {
      await Zotero.Promise.delay(50);
    }
    assert.isFalse(
      await IOUtils.exists(configDir),
      "closing the side chat removes agy's config folder for it",
    );
  });

  it("answers on Codex on unsaved read-only threads that still see the earlier turn, and saves nothing", async function () {
    const settings: Record<string, string | boolean> = {
      enableCodexAppServerMode: true,
      codexAppServerModel: "gpt-workflow",
      codexAppServerReasoning: "low",
      codexAppServerPath: "/workflow/codex",
      // The saved mode writes unasked; a side chat does not use it.
      codexAppServerPermissionState: JSON.stringify({
        boundary: { kind: "profile", profileId: ":danger-full-access" },
        approvalOverride: { policy: "never", reviewer: "user" },
      }),
    };
    const previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREF_PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    api.configurePermissionCatalogs();
    api.configureCodexModelCatalogs([
      {
        models: [
          {
            id: "gpt-workflow",
            model: "gpt-workflow",
            displayName: "gpt-workflow",
            description: "",
            hidden: false,
            supportedReasoningEfforts: ["low"],
            isDefault: false,
          },
        ],
      },
    ]);
    const server = createFakeCodexAppServer({
      answers: ["CODEX-SIDE-FIRST", "CODEX-SIDE-SECOND", "CODEX-SIDE-THIRD"],
    });
    await api.useCodexAppServerChildForTests(server.launch);
    try {
      const side = await api.renderSidePanelForItem({
        itemId: fixture.parentItemId,
        mode: "paper",
        system: "codex",
      });
      sideKeys.push(side.conversationKey);
      assert.deepEqual(classifyConversationKey(side.conversationKey), {
        system: "codex",
        kind: "paper",
      });
      assert.isTrue(isEphemeralConversationKey(side.conversationKey));
      assert.equal(side.conversationSystem, "codex");
      api.enableLiveAgentSending();

      const first = await sendTurn(
        side.panelId,
        "Remember the code word TEAL-CRANE.",
        20_000,
      );
      assert.include(first.text, "CODEX-SIDE-FIRST");
      const second = await sendTurn(side.panelId, "What was it?", 20_000);
      assert.include(second.text, "CODEX-SIDE-SECOND");

      const requests = server.requests();
      const log = requests
        .map(
          (request) =>
            `${request.method} ${JSON.stringify(request.params).slice(0, 400)}`,
        )
        .join("\n");
      const threadStarts = requests.filter(
        (request) => request.method === "thread/start",
      );
      assert.lengthOf(threadStarts, 2, `one unsaved thread a turn\n${log}`);
      for (const start of threadStarts) {
        assert.isTrue(start.params.ephemeral, `an unsaved thread\n${log}`);
        assert.equal(start.params.permissions, ":read-only", log);
        assert.equal(start.params.approvalPolicy, "never", log);
      }
      assert.isEmpty(
        requests.filter((request) => request.method === "thread/name/set"),
        `an unsaved thread is not named\n${log}`,
      );
      const afterFirst = requests.slice(requests.indexOf(threadStarts[1]));
      assert.include(
        JSON.stringify(afterFirst),
        "TEAL-CRANE",
        `the earlier turn reaches the second thread\n${log}`,
      );
      assert.include(
        JSON.stringify(requests),
        "temporary side chat, and it is read-only",
        log,
      );
      // While Codex works, the side chat's footer shows no thread and
      // server details.
      server.setHoldTurns(true);
      const held = sendTurn(side.panelId, "Take your time.", 20_000);
      const deadline = Date.now() + 10_000;
      while (server.turnStarts().length < 3 && Date.now() < deadline)
        await Zotero.Promise.delay(50);
      assert.lengthOf(server.turnStarts(), 3, "the third turn started");
      await Zotero.Promise.delay(300);
      const working = await api.getDiagnostics(side.panelId);
      assert.notInclude(working.statusText || "", "Codex app-server");
      assert.notInclude(working.statusText || "", "llm_for_zotero");
      server.setHoldTurns(false);
      server.releaseTurns();
      assert.include((await held).text, "CODEX-SIDE-THIRD");

      assertNoRows(
        await api.getEphemeralConversationRowCounts(side.conversationKey),
        "Codex side chat",
      );
    } finally {
      await api.useCodexAppServerChildForTests();
      for (const [key, value] of previous) {
        if (value === undefined) Zotero.Prefs.clear(PREF_PREFIX + key, true);
        else
          Zotero.Prefs.set(
            PREF_PREFIX + key,
            value as string | number | boolean,
            true,
          );
      }
    }
  });
});
