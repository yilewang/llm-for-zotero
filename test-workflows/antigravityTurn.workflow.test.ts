import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import type {
  AntigravityTurnResult,
  AntigravityTurnScenario,
} from "../src/modules/contextPanel/antigravityTurnReplay";
import {
  createMemoryFakeAcpSessionStore,
  type FakeAcpAgentOptions,
  type FakeAcpScenario,
  type FakeAcpSessionStore,
  type FakeAgyMcpConfig,
} from "../test/helpers/acp/fakeAcpAgent";
import { createFakeAcpChild } from "../test/helpers/acp/fakeAcpChild";
import { zoteroHttpFetch } from "../test/helpers/acp/zoteroHttpFetch";
import { loadUsageEventsForConversation } from "../src/utils/usageStore";

/**
 * Antigravity turns through the real panel, agent engine, turn host,
 * Antigravity transport, and ACP client, against the scripted fake agy that
 * the conformance check holds to the real agy's behavior.
 */
describe("workflow: Antigravity turns", function () {
  this.timeout(120000);

  const SCENARIOS: FakeAcpScenario[] = [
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
      match: /Read slowly so I can steer/,
      title: "Steerable",
      steps: [
        { type: "text", text: "Reading. " },
        { type: "wait", ms: 500 },
        { type: "text", text: "Done; steered: {{steers}}." },
      ],
    },
    {
      match: /search my library/,
      title: "Library search",
      steps: [
        {
          type: "mcpTool",
          server: "*",
          tool: "library_search",
          args: { query: "attention" },
        },
        { type: "text", text: "Searched the library." },
      ],
    },
    {
      match: /open the paper's page image/,
      title: "Page image",
      steps: [
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File page.png",
          // Real agy asks before any read outside its own folder.
          askPermission: true,
          locations: [
            `${Zotero.DataDirectory.dir}/chat-attachments/blobs/abc/page 5.png`,
          ],
          result: "an image",
        },
        { type: "text", text: "Saw the page." },
      ],
    },
    {
      match: /read a file outside zotero/,
      title: "Outside file",
      steps: [
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File secrets.txt",
          askPermission: true,
          locations: ["/tmp/llm-for-zotero-antigravity-test/secrets.txt"],
          result: "text",
        },
        { type: "text", text: "Read it." },
      ],
    },
    {
      match: /reread your saved output/,
      title: "Saved output",
      steps: [
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File output.txt",
          locations: [
            "{{dataDir}}/brain/abc/.system_generated/steps/7/output.txt",
          ],
          result: "earlier result",
        },
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File past_chat_search.json",
          locations: ["{{dataDir}}/mcp/zotero/past_chat_search.json"],
          result: "a tool definition",
        },
        { type: "text", text: "Done rereading." },
      ],
    },
    {
      match: /outline of this paper/,
      title: "Paper outline",
      steps: [
        {
          type: "mcpTool",
          server: "*",
          tool: "paper_read",
          args: { mode: "outline" },
        },
        { type: "text", text: "Read the paper." },
      ],
    },
    {
      match: /search my past chats/,
      title: "Past chats",
      steps: [
        {
          type: "mcpTool",
          server: "*",
          tool: "past_chat_search",
          args: { query: "attention" },
        },
        { type: "text", text: "Searched the chats." },
      ],
    },
    {
      match: /run a command through zotero/,
      title: "Zotero command",
      steps: [
        {
          type: "mcpTool",
          server: "*",
          tool: "run_command",
          args: { command: "echo hello" },
          // agy asks before every MCP tool, in every mode.
          askPermission: true,
        },
        { type: "text", text: "Ran it." },
      ],
    },
    {
      match: /read the attached notes/,
      title: "Attached notes",
      steps: [
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File notes.txt",
          readsAttachments: true,
          // Reading a file outside agy's folder asks, as in the real agy.
          askPermission: true,
          result: "codename HARBOR",
        },
        { type: "text", text: "The notes say {{tool}}." },
      ],
    },
    {
      // The command is the prompt's first block; the turn's context follows.
      match: /^\/compact(\n|$)/,
      title: "Compact",
      steps: [{ type: "text", text: "Compacted." }],
    },
    {
      match: /take your time/,
      title: "Slow",
      steps: [
        { type: "text", text: "Starting " },
        { type: "wait", ms: 20_000 },
        { type: "text", text: "done." },
      ],
    },
    {
      match: /clear midway/,
      title: "Cleared",
      steps: [
        { type: "text", text: "before-clear " },
        { type: "wait", ms: 200 },
        { type: "text", text: "after-clear" },
      ],
    },
    {
      match: /[\s\S]*/,
      title: "Hello",
      steps: [
        { type: "thought", text: "Greeting the user." },
        { type: "text", text: "Hello from Antigravity." },
      ],
    },
  ];

  let api: WorkflowTestApi;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let panelId = "";
  let store: FakeAcpSessionStore;

  // Each test gets its own paper, so no test inherits another's chat.
  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    store = createMemoryFakeAcpSessionStore();
    fixture = await api.createPaperWithPdfFixture({
      title: "Antigravity turn fixture",
      pages: ["A disposable paper for Antigravity turn tests."],
    });
    panelId = (await api.renderPanelForItem(fixture.parentItemId)).panelId;
  });

  afterEach(async function () {
    await api.resetAntigravityReplay();
    await api.cleanupFixture(fixture);
  });

  after(async function () {
    await api.reset();
  });

  type Launch = Parameters<
    NonNullable<AntigravityTurnScenario["createChild"]>
  >[0];

  /**
   * A fake agy started the way the plugin starts the real one: it reads the
   * MCP config the plugin wrote for the launch, as agy does at start.
   */
  function fakeAgy(launch: Launch, options: FakeAcpAgentOptions = {}) {
    return createFakeAcpChild({
      scenarios: SCENARIOS,
      store,
      skipPermissions: launch.skipPermissions,
      dataDir: launch.profile.dataDir,
      mcpConfig: () =>
        IOUtils.readJSON(
          PathUtils.join(launch.profile.configDir, "config", "mcp_config.json"),
        ) as Promise<FakeAgyMcpConfig>,
      ...options,
    });
  }

  function run(
    scenario: Omit<AntigravityTurnScenario, "createChild"> &
      Partial<Pick<AntigravityTurnScenario, "createChild">>,
  ): Promise<AntigravityTurnResult> {
    return api.exerciseAntigravityTurn({
      panelId,
      scenario: {
        createChild: (launch) => fakeAgy(launch),
        ...scenario,
      },
    });
  }

  it("streams an answer, records the run, and saves the agy session on the chat", async function () {
    const result = await run({ question: "Say hello." });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.outcomeText, "Hello from Antigravity.");
    assert.equal(result.deliveredText, "Hello from Antigravity.");
    assert.include(result.deliveredEvents, "reasoning");
    assert.equal(result.runStatus, "completed");
    assert.include(result.storedEvents, "message_delta");
    assert.include(result.messageText || "", "Hello from Antigravity.");
    // The chat's history lives in the Antigravity store.
    assert.deepEqual(
      result.storedMessages.map((message) => message.role),
      ["user", "assistant"],
      JSON.stringify(result.storedMessages),
    );
    assert.equal(result.storedMessages[1].text, "Hello from Antigravity.");
    assert.equal(result.storedMessages[1].agentRunId, result.runId);
    assert.isString(result.storedSessionId);
    assert.match(result.storedCwd || "", /[\\/]antigravity$/);
    assert.deepEqual(
      result.launches.map((launch) => launch.skipPermissions),
      [false],
    );
    assert.match(result.launches[0].cwd, /[\\/]antigravity$/);
    // Each conversation has its own agy config folder; the data is shared.
    assert.match(
      result.launches[0].profile.configDir,
      new RegExp(`[\\\\/]conversation-${result.conversationKey}$`),
    );
    assert.match(result.launches[0].profile.dataDir, /[\\/]data$/);
  });

  it("records what agy says the turn used, once", async function () {
    const result = await run({ question: "Say hello." });
    const rows = await loadUsageEventsForConversation(result.conversationKey);
    assert.isNotEmpty(rows);
    const row = rows[rows.length - 1];
    assert.equal(
      rows.filter((other) => other.timestamp === row.timestamp).length,
      1,
    );
    assert.include(row, {
      runtime: "antigravity",
      countsAsQuestion: true,
      tokenSource: "provider",
    });
    assert.isAbove(row.promptTokens, 0);
    assert.isAbove(row.completionTokens, 0);
    assert.equal(row.totalTokens, row.promptTokens + row.completionTokens);
  });

  it("continues the same agy session in the same process, and resumes it in a fresh one", async function () {
    const first = await run({ question: "Say hello." });
    const second = await run({
      question: "Say hello again.",
      conversationKey: first.conversationKey,
    });
    assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
    assert.equal(second.storedSessionId, first.storedSessionId);
    assert.equal(second.processes, 1);

    const resumed = await run({
      question: "Say hello after a restart.",
      conversationKey: first.conversationKey,
      newProcess: true,
    });
    assert.equal(resumed.outcomeKind, "completed", JSON.stringify(resumed));
    assert.equal(resumed.processes, 2);
    assert.equal(resumed.storedSessionId, first.storedSessionId);
  });

  it("starts a new agy session when agy's data no longer holds the chat's session", async function () {
    const first = await run({ question: "Say hello." });
    assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
    // A chat from before the plugin ran agy on its own data folder: agy has
    // no record of the session the chat stored.
    store = createMemoryFakeAcpSessionStore();
    const second = await run({
      question: "Say hello again.",
      conversationKey: first.conversationKey,
      newProcess: true,
    });
    assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
    assert.equal(second.deliveredText, "Hello from Antigravity.");
    // The chat now points at a session agy holds, with this turn only.
    const session = store.get(String(second.storedSessionId));
    const asked = (session?.history || []).filter(
      (update) => update.sessionUpdate === "user_message_chunk",
    );
    assert.lengthOf(asked, 1, JSON.stringify(session?.history));
    // The new session holds none of the chat, so its first prompt carries
    // the chat so far before the turn (A7).
    const sentText = asked
      .map((update) =>
        update.sessionUpdate === "user_message_chunk" &&
        update.content.type === "text"
          ? update.content.text
          : "",
      )
      .join("\n");
    assert.include(sentText, "Local Zotero conversation history");
    assert.include(sentText, "1. user: Say hello.");
    assert.include(sentText, "2. assistant: Hello from Antigravity.");
    assert.isBelow(
      sentText.indexOf("Local Zotero conversation history"),
      sentText.indexOf("Say hello again."),
    );
  });

  it("retries in a new agy session that has the chat so far but not the replaced answer", async function () {
    const first = await run({ question: "Say hello." });
    assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
    const retried = await run({
      question: "Say hello again.",
      conversationKey: first.conversationKey,
      retry: true,
    });
    assert.equal(retried.outcomeKind, "completed", JSON.stringify(retried));
    // The old session holds the answer the retry replaces.
    assert.isString(retried.sessionIdBeforeRetry);
    assert.notEqual(retried.storedSessionId, retried.sessionIdBeforeRetry);
    const session = store.get(String(retried.storedSessionId));
    const asked = (session?.history || []).flatMap((update) =>
      update.sessionUpdate === "user_message_chunk" &&
      update.content.type === "text"
        ? [update.content.text]
        : [],
    );
    assert.lengthOf(asked, 1, JSON.stringify(asked));
    assert.include(asked[0], "1. user: Say hello.");
    assert.include(asked[0], "2. assistant: Hello from Antigravity.");
    assert.notInclude(asked[0], "3. user:");
    assert.include(asked[0], "Say hello again.");
  });

  it("sends the paper's PDF file again when a turn that sent it is retried", async function () {
    const pdfPath = String(
      Zotero.Items.get(fixture.pdfAttachmentId).getFilePath() || "",
    );
    assert.isNotEmpty(pdfPath, "the fixture has a PDF file");
    const retried = await run({
      question: "What does the PDF say?",
      localPdf: true,
      retry: true,
    });
    assert.equal(retried.outcomeKind, "completed", JSON.stringify(retried));
    assert.deepEqual(
      retried.localDocumentPaths,
      [[pdfPath], [pdfPath]],
      "the first turn and its retry both carry the PDF file",
    );
    // The retry's new agy session is given the file in its prompt.
    const session = store.get(String(retried.storedSessionId));
    const asked = (session?.history || []).flatMap((update) =>
      update.sessionUpdate === "user_message_chunk" &&
      update.content.type === "text"
        ? [update.content.text]
        : [],
    );
    assert.lengthOf(asked, 1, JSON.stringify(asked));
    assert.include(asked[0], pdfPath);
  });

  it("sends agy a past chat the user attached, before the question", async function () {
    const pastPaper = await api.createPaperWithPdfFixture({
      title: "Antigravity past chat source",
      pages: ["A disposable paper with a past chat."],
    });
    try {
      const pastPanel = await api.renderPanelForItem(pastPaper.parentItemId);
      const seeded = await api.seedPanelStoredTurn(
        pastPanel.panelId,
        "PASTAGY what was the lab rat called?",
        "The lab rat was named BISCUIT.",
      );
      const result = await run({
        question: "What was the rat called in my earlier chat?",
        attachedConversations: [
          {
            system: "upstream",
            conversationKey: seeded.conversationKey,
            title: "PASTAGY",
            libraryID: Zotero.Libraries.userLibraryID,
            kind: "paper",
            paperItemID: pastPaper.parentItemId,
          },
        ],
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      const sent = (
        store.get(String(result.storedSessionId))?.history || []
      ).flatMap((update) =>
        update.sessionUpdate === "user_message_chunk" &&
        update.content.type === "text"
          ? [update.content.text]
          : [],
      );
      assert.lengthOf(sent, 1, JSON.stringify(sent));
      assert.include(sent[0], "Attached past conversations");
      assert.include(sent[0], "The lab rat was named BISCUIT.");
      assert.isBelow(
        sent[0].indexOf("BISCUIT"),
        sent[0].indexOf("What was the rat called in my earlier chat?"),
      );
    } finally {
      await api.cleanupFixture(pastPaper);
    }
  });

  it("lists an Antigravity chat in Add past conversation", async function () {
    const first = await run({ question: "AGYPAST say hello." });
    assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
    const other = await api.createPaperWithPdfFixture({
      title: "Antigravity picker panel",
      pages: ["A disposable paper."],
    });
    try {
      const otherPanel = await api.renderPanelForItem(other.parentItemId);
      const picker = await api.pickPastConversationInPanel(otherPanel.panelId);
      assert.include(
        picker.rowRuntimeLabels,
        "Antigravity",
        JSON.stringify(picker),
      );
    } finally {
      await api.cleanupFixture(other);
    }
  });

  it("shows agy's permission request as a review card and passes the answer on", async function () {
    const allowed = await run({
      question: "Please run the build.",
      approve: true,
    });
    assert.equal(allowed.outcomeKind, "completed", JSON.stringify(allowed));
    assert.equal(allowed.confirmations, 1);
    assert.equal(allowed.deliveredText, "Build output: built");
    assert.includeMembers(allowed.deliveredEvents, [
      "confirmation_required",
      "confirmation_resolved",
      "tool_call",
      "tool_result",
    ]);
  });

  it("explains a turn that agy ended after a declined tool", async function () {
    const denied = await run({
      question: "Please run the build.",
      approve: false,
    });
    assert.equal(denied.outcomeKind, "completed", JSON.stringify(denied));
    assert.equal(denied.confirmations, 1);
    assert.match(denied.outcomeText, /tool request was declined/);
    assert.include(denied.deliveredEvents, "tool_error");
  });

  it("asks nothing in full access, which runs in its own agy process", async function () {
    const result = await run({
      question: "Please run the build.",
      permissionMode: "full-access",
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.confirmations, 0);
    assert.deepEqual(
      result.launches.map((launch) => launch.skipPermissions),
      [true],
    );
  });

  it("lets agy read the library through the Zotero MCP server without a card, and reports the read once", async function () {
    const result = await run({
      question: "Please search my library.",
      mcp: true,
      createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.confirmations, 0);
    assert.equal(result.deliveredText, "Searched the library.");
    assert.include(
      result.deliveredEvents,
      "codex_tool_activity",
      JSON.stringify(result),
    );
    assert.notInclude(
      result.deliveredEvents,
      "tool_call",
      "agy's own row for a Zotero tool is left to the MCP activity row",
    );
  });

  it("gives each chat its own agy, so each reaches Zotero under its own token", async function () {
    const search = {
      question: "Please search my library.",
      mcp: true,
      createChild: (launch: Launch) =>
        fakeAgy(launch, { fetch: zoteroHttpFetch }),
    };
    const first = await run(search);
    assert.equal(first.deliveredText, "Searched the library.");
    // A second chat on the same paper: agy read the first chat's config at
    // start, so the second chat needs an agy of its own.
    const second = await run(search);
    assert.notEqual(second.conversationKey, first.conversationKey);
    assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
    assert.equal(second.deliveredText, "Searched the library.");
    assert.include(second.deliveredEvents, "codex_tool_activity");
    assert.equal(second.processes, 2);
  });

  it("gives agy the whole Zotero catalog: the core tools directly, the rest on demand", async function () {
    const result = await run({
      question: "Give me an outline of this paper.",
      mcp: true,
      createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.confirmations, 0);
    const session = store.get(String(result.storedSessionId));
    // The fake offers directly only what agy would: the tools marked eager
    // that fit agy's budget. The whole core set has to fit.
    assert.sameMembers(session?.directMcpTools || [], [
      "paper_read",
      "paper_digest",
      "library_retrieve",
      "library_search",
      "library_read",
      "context_read",
      "load_skill",
      "submit_document",
      "read_attachment",
      "literature_search",
      "literature_read",
      "note_write",
      "library_cite",
    ]);
    // Every other tool stays reachable, as in Codex and Claude Code.
    assert.includeMembers(session?.callableMcpTools || [], [
      "annotate_pdf",
      "library_update",
      "past_chat_search",
      "file_io",
    ]);
    assert.equal(result.deliveredText, "Read the paper.");
    assert.include(result.deliveredEvents, "codex_tool_activity");
  });

  it("runs a Zotero tool agy calls on demand like one it calls directly", async function () {
    const result = await run({
      question: "Please search my past chats.",
      mcp: true,
      createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.deliveredText, "Searched the chats.");
    const calls = (
      store.get(String(result.storedSessionId))?.history || []
    ).flatMap((update) =>
      update.sessionUpdate === "tool_call" ? [update.name] : [],
    );
    assert.deepEqual(calls, ["call_mcp_tool"], "agy's on-demand tool call");
    assert.equal(result.confirmations, 0, "a safe read runs without a card");
    assert.include(result.deliveredEvents, "codex_tool_activity");
    assert.notInclude(
      result.deliveredEvents,
      "tool_call",
      "agy's own row for a Zotero tool is left to the MCP activity row",
    );
  });

  it("lets agy read files in the Zotero data folder without a card, and still asks elsewhere", async function () {
    const inside = await run({
      question: "Please open the paper's page image.",
    });
    assert.equal(inside.outcomeKind, "completed", JSON.stringify(inside));
    assert.equal(inside.confirmations, 0, "a Zotero data file reads freely");
    assert.include(inside.deliveredText, "Saw the page.");

    const outside = await run({
      question: "Please read a file outside zotero.",
      approve: false,
    });
    assert.equal(outside.confirmations, 1, "any other file still asks");
  });

  it("shows no activity row for agy rereading its own saved output", async function () {
    const result = await run({ question: "Please reread your saved output." });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.deliveredText, "Done rereading.");
    assert.notInclude(result.deliveredEvents, "tool_call");
  });

  it("offers paper_read's full mode: agy reads a paper in a session of its own", async function () {
    const result = await run({
      question: "Give me an outline of this paper.",
      mcp: true,
      createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const schema = store.get(String(result.storedSessionId))?.mcpToolSchemas
      ?.paper_read as { properties?: { mode?: { enum?: string[] } } };
    const modes = schema?.properties?.mode?.enum || [];
    assert.include(modes, "targeted");
    assert.include(modes, "full");
  });

  it("offers the per-paper reader directly, with agy's own model or a picked reader", async function () {
    const DIRECT = [
      "paper_read",
      "paper_digest",
      "library_retrieve",
      "library_search",
      "library_read",
      "context_read",
      "load_skill",
      "submit_document",
      "read_attachment",
      "literature_search",
      "literature_read",
      "note_write",
      "library_cite",
    ];
    for (const readerSelections of [
      undefined,
      { antigravity: { kind: "entry", entryId: "antigravity-reader-entry" } },
    ] as const) {
      const result = await run({
        question: "Give me an outline of this paper.",
        mcp: true,
        createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
        ...(readerSelections ? { readerSelections } : {}),
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      // Offered directly, and the whole direct set fits agy's tool budget.
      assert.sameMembers(
        store.get(String(result.storedSessionId))?.directMcpTools || [],
        DIRECT,
      );
    }
  });

  describe("the paper reader", function () {
    const READ_PROMPT = "READER-TEST paper text: the marker word is LICHEN.";
    const readerAgy = (launch: Launch, steps: FakeAcpScenario["steps"]) =>
      fakeAgy(launch, {
        scenarios: [{ match: /READER-TEST/, title: "Read", steps }],
      });
    const latestSession = () =>
      store
        .list()
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .at(-1);

    it("reads a paper in a fresh tool-free agy session on the chat's model", async function () {
      const answer = '{"answer":"LICHEN"}';
      const result = await api.readWithAntigravityReader({
        createChild: (launch) =>
          readerAgy(launch, [{ type: "text", text: answer }]),
        prompt: READ_PROMPT,
        options: {
          model: "gemini-4-hydrogen",
          systemMessages: ["Reply with JSON."],
        },
      });
      assert.equal(result.text, answer, JSON.stringify(result.error));
      const session = latestSession();
      assert.equal(session?.model, "gemini-4-hydrogen");
      assert.include(session?.systemPrompt || "", "Do not use any tool");
      assert.include(session?.systemPrompt || "", "Reply with JSON.");
      // No Zotero server: the reader's agy has no MCP tools at all.
      assert.isUndefined(session?.callableMcpTools);
      const launch = result.launches[0]!;
      assert.match(launch.profile.configDir, /[\\/]sessions[\\/]reader$/);
      assert.match(launch.profile.dataDir, /[\\/]reader-data$/);
      assert.isFalse(launch.skipPermissions);
      assert.deepEqual([result.holds, result.releases], [1, 1]);
    });

    it("keeps agy's own model when the chat uses agy's default", async function () {
      const result = await api.readWithAntigravityReader({
        createChild: (launch) =>
          readerAgy(launch, [{ type: "text", text: "read" }]),
        prompt: READ_PROMPT,
        options: { model: "antigravity-default" },
      });
      assert.equal(result.text, "read", JSON.stringify(result.error));
      assert.equal(latestSession()?.model, "gemini-4-argon");
    });

    it("declines a tool agy asks for and fails the read with that reason", async function () {
      const result = await api.readWithAntigravityReader({
        createChild: (launch) =>
          readerAgy(launch, [
            {
              type: "tool",
              name: "run_command",
              kind: "execute",
              title: "cat paper.txt",
              askPermission: true,
              result: "ran",
            },
            { type: "text", text: "LICHEN, from the text." },
          ]),
        prompt: READ_PROMPT,
        options: { model: "antigravity-default" },
      });
      // agy ends the turn on a declined tool; the read fails with why.
      assert.match(
        result.error?.message || "",
        /asked to use a tool while reading/,
        JSON.stringify(result),
      );
      assert.deepEqual([result.holds, result.releases], [1, 1]);
    });

    it("stops a read that runs past its time", async function () {
      const result = await api.readWithAntigravityReader({
        createChild: (launch) =>
          readerAgy(launch, [
            { type: "wait", ms: 5_000 },
            { type: "text", text: "too late" },
          ]),
        prompt: READ_PROMPT,
        options: { model: "antigravity-default", timeoutMs: 200 },
      });
      assert.match(result.error?.message || "", /did not answer within/);
      assert.deepEqual([result.holds, result.releases], [1, 1]);
    });
  });

  it("runs a Zotero write without a card in Auto mode, and asks in Default", async function () {
    const writeNote: FakeAcpScenario = {
      match: /write the note/,
      title: "Note",
      steps: [
        {
          type: "mcpTool",
          server: "*",
          tool: "note_write",
          args: {
            mode: "create",
            target: "item",
            targetItemId: fixture.parentItemId,
            content: "Antigravity write-policy test note.",
          },
          // agy asks before every MCP tool, in every mode.
          askPermission: true,
        },
        { type: "text", text: "Wrote it." },
      ],
    };
    const child = (launch: Launch) =>
      fakeAgy(launch, {
        scenarios: [writeNote, ...SCENARIOS],
        fetch: zoteroHttpFetch,
      });
    const auto = await run({
      question: "Please write the note.",
      mcp: true,
      permissionMode: "auto",
      createChild: child,
    });
    assert.equal(auto.outcomeKind, "completed", JSON.stringify(auto));
    assert.equal(auto.confirmations, 0, "Auto runs a Zotero write unasked");
    assert.equal(auto.deliveredText, "Wrote it.");

    const ask = await run({
      question: "Please write the note.",
      mcp: true,
      permissionMode: "default",
      approve: false,
      newProcess: true,
      createChild: child,
    });
    assert.equal(ask.confirmations, 1, "Default asks before a Zotero write");
  });

  describe("a mode picked while a card is open", function () {
    const listFolder: FakeAcpScenario = {
      match: /list the storage folder/,
      title: "List",
      steps: [
        {
          type: "tool",
          name: "run_command",
          kind: "execute",
          title: "ls storage",
          args: { command: "ls storage" },
          result: "a.pdf",
        },
        { type: "text", text: "Listed: {{tool}}" },
      ],
    };
    const child = (launch: Launch) =>
      fakeAgy(launch, { scenarios: [listFolder, ...SCENARIOS] });

    it("applies to the running turn: the open card is allowed under Auto and the command runs in this turn", async function () {
      const result = await run({
        question: "Please list the storage folder.",
        permissionMode: "default",
        switchModeOnFirstCard: "auto",
        createChild: child,
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitch, { applied: 1, deferred: 0 });
      assert.deepEqual(result.withdrawnForModes, ["Auto"]);
      assert.equal(result.confirmations, 1);
      // agy ends its turn on a refusal, so the card is allowed, not
      // withdrawn: the command runs and the turn goes on to its answer.
      assert.include(result.deliveredText, "Listed: a.pdf");
      assert.deepEqual(result.steeredTexts, []);
    });

    it("keeps the card open under a mode that still asks about it", async function () {
      const result = await run({
        question: "Please list the storage folder.",
        permissionMode: "default",
        switchModeOnFirstCard: "plan",
        approve: true,
        createChild: child,
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitch, { applied: 1, deferred: 0 });
      assert.deepEqual(result.withdrawnForModes, []);
      assert.include(result.deliveredText, "Listed: a.pdf");
    });

    it("keeps a command card open under Accept edits, which still asks before commands", async function () {
      const result = await run({
        question: "Please list the storage folder.",
        permissionMode: "default",
        switchModeOnFirstCard: "accept-edits",
        approve: true,
        createChild: child,
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitch, { applied: 1, deferred: 0 });
      assert.deepEqual(result.withdrawnForModes, []);
      assert.include(result.deliveredText, "Listed: a.pdf");
    });

    it("waits for the next turn to switch to full access", async function () {
      const result = await run({
        question: "Please list the storage folder.",
        permissionMode: "default",
        switchModeOnFirstCard: "full-access",
        approve: true,
        createChild: child,
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      assert.deepEqual(result.modeSwitch, { applied: 0, deferred: 1 });
      assert.deepEqual(result.withdrawnForModes, []);
      assert.include(result.deliveredText, "Listed: a.pdf");
    });
  });

  it("asks before a Zotero tool that reaches the computer, even in Auto mode", async function () {
    const result = await run({
      question: "Please run a command through zotero.",
      mcp: true,
      permissionMode: "auto",
      approve: false,
      createChild: (launch) => fakeAgy(launch, { fetch: zoteroHttpFetch }),
    });
    assert.equal(result.confirmations, 1, JSON.stringify(result));
    assert.notInclude(result.deliveredEvents, "codex_tool_activity");
  });

  it("applies the turn's model and thinking level to agy's session", async function () {
    const result = await run({
      question: "Say hello.",
      model: "gemini-4-hydrogen",
      thoughtLevel: "xhigh",
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const session = store.get(String(result.storedSessionId));
    assert.equal(session?.model, "gemini-4-hydrogen");
    assert.equal(session?.thoughtLevel, "xhigh");
  });

  it("starts antigravityThoughtLevel pref at medium while preserving explicit Default (empty)", async function () {
    const prefKey = "extensions.zotero.llmforzotero.antigravityThoughtLevel";
    const previous = Zotero.Prefs.get(prefKey, true);
    try {
      Zotero.Prefs.clear(prefKey, true);
      assert.equal(Zotero.Prefs.get(prefKey, true), "medium");
      Zotero.Prefs.set(prefKey, "", true);
      assert.equal(Zotero.Prefs.get(prefKey, true), "");
      const result = await run({
        question: "Say hello.",
        thoughtLevel: "",
      });
      assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
      const session = store.get(String(result.storedSessionId));
      assert.equal(session?.thoughtLevel, "medium");
    } finally {
      if (previous === undefined) Zotero.Prefs.clear(prefKey, true);
      else Zotero.Prefs.set(prefKey, previous, true);
    }
  });

  it("starts an answer as Claude Code and Codex do: waiting animation and the request rows", async function () {
    const result = await run({ question: "Say hello." });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(result.startingAnswer, {
      waiting: true,
      pendingStatusTexts: [
        "Checking the request against the attached context.",
        "Request and attached context received",
      ],
    });
  });

  /** The model name saved on the chat's `index`th answer. */
  function answerModel(result: AntigravityTurnResult, index: number): string {
    const answers = result.storedMessages.filter(
      (message) => message.role === "assistant",
    );
    return answers[index]?.modelName || "";
  }

  it("labels an answer on agy's default with agy's model, never the built-in agent's", async function () {
    // No model agy has reported yet: the answer carries no model name.
    api.configureAntigravityModelCatalog(null);
    try {
      const first = await run({ question: "Say hello." });
      assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
      assert.equal(answerModel(first, 0), "");
      // The turn's session reported agy's model; the next answer names it.
      const agyModel = store.get(String(first.storedSessionId))?.model;
      assert.isString(agyModel);
      assert.isNotEmpty(agyModel);
      const second = await run({
        question: "Say hello.",
        conversationKey: first.conversationKey,
      });
      assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
      assert.equal(answerModel(second, 1), agyModel);
      assert.equal(store.get(String(second.storedSessionId))?.model, agyModel);
    } finally {
      api.configureAntigravityModelCatalog(null);
    }
  });

  it("labels an answer with the agy model the chat picked", async function () {
    const result = await run({
      question: "Say hello.",
      model: "gemini-4-hydrogen",
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(answerModel(result, 0), "gemini-4-hydrogen");
  });

  it("gives a new agy session the Zotero instructions as its system prompt, not as prompt text", async function () {
    const result = await run({ question: "Say hello." });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const session = store.get(String(result.storedSessionId));
    assert.include(
      session?.systemPrompt || "",
      "Original agent-mode Zotero behavior",
    );
    // agy cuts the middle out of a long tool result; the model is told to
    // open the saved full output.
    assert.include(
      session?.systemPrompt || "",
      "read the whole file it names before you answer",
    );
    const sent = (session?.history || []).flatMap((update) =>
      update.sessionUpdate === "user_message_chunk" &&
      update.content.type === "text"
        ? [update.content.text]
        : [],
    );
    assert.lengthOf(sent, 1, JSON.stringify(sent));
    assert.notInclude(sent[0], "Original agent-mode Zotero behavior");
    // A chat's first turn has no history to carry.
    assert.notInclude(sent[0], "Local Zotero conversation history");
    assert.include(sent[0], "Say hello.");
  });

  it("sends a screenshot as an image and a file as a link that agy reads without a card", async function () {
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const notesPath = "/tmp/llm-for-zotero-antigravity-test/notes v1.txt";
    const result = await run({
      question: "Please read the attached notes.",
      images: [image],
      attachments: [
        {
          id: "notes-1",
          name: "notes v1.txt",
          mimeType: "text/plain",
          sizeBytes: 12,
          category: "text",
          storedPath: notesPath,
        },
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.confirmations, 0, "an attached file reads freely");
    assert.include(result.deliveredText, "The notes say codename HARBOR.");
    const blocks = (
      store.get(String(result.storedSessionId))?.history || []
    ).flatMap((update) =>
      update.sessionUpdate === "user_message_chunk" ? [update.content] : [],
    );
    const imageBlock = blocks.find((block) => block.type === "image");
    assert.deepInclude(imageBlock, { type: "image", mimeType: "image/png" });
    const link = blocks.find((block) => block.type === "resource_link");
    assert.deepInclude(link, {
      type: "resource_link",
      uri: "file:///tmp/llm-for-zotero-antigravity-test/notes%20v1.txt",
      name: "notes v1.txt",
    });
  });

  it("sends each quoted passage with its source and question, not only a count", async function () {
    const quote = "Attention lets every token weigh every other token.";
    const result = await run({
      question: "I don't get this sentence.",
      selectedTextContexts: [
        { text: quote, source: "model" },
        {
          text: "Positional encodings add order information.",
          source: "model",
          userQuery: "Why sinusoids?",
        },
      ],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const sent = (
      store.get(String(result.storedSessionId))?.history || []
    ).flatMap((update) =>
      update.sessionUpdate === "user_message_chunk" &&
      update.content.type === "text"
        ? [update.content.text]
        : [],
    );
    assert.lengthOf(sent, 1, JSON.stringify(sent));
    assert.include(
      sent[0],
      `Selected text 1 [source=model response]:\n"""\n${quote}\n"""`,
    );
    assert.include(
      sent[0],
      'Positional encodings add order information.\n"""\nQuestion about this text:\nWhy sinusoids?',
    );
    // The user's own words follow the passages they ask about.
    assert.isAbove(
      sent[0].indexOf("I don't get this sentence."),
      sent[0].indexOf(quote),
    );
  });

  it("carries the reader model picked for Antigravity, not the agent's", async function () {
    const result = await run({
      question: "Say hello.",
      readerSelections: {
        agent: { kind: "model", model: "agent-reader" },
        antigravity: { kind: "model", model: "antigravity-reader" },
      },
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(result.readerSelection, {
      kind: "model",
      model: "antigravity-reader",
    });
  });

  it("still asks before agy reads a file the user did not attach", async function () {
    const result = await run({
      question: "Please read the attached notes.",
      approve: false,
    });
    assert.equal(result.confirmations, 1, JSON.stringify(result));
    assert.notInclude(result.deliveredText, "codename HARBOR");
  });

  const sentBlocks = (result: { storedSessionId?: string }) =>
    (store.get(String(result.storedSessionId))?.history || []).flatMap(
      (update) =>
        update.sessionUpdate === "user_message_chunk" ? [update.content] : [],
    );

  it("sends a slash message to agy first and on its own, and offers agy's commands", async function () {
    const result = await run({ question: "/compact" });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.outcomeText, "Compacted.");
    const sent = sentBlocks(result);
    // The command is its own first block; the turn's context follows it.
    assert.deepEqual(sent[0], { type: "text", text: "/compact" });
    assert.lengthOf(sent, 2, JSON.stringify(sent));
    assert.include(
      sent[1].type === "text" ? sent[1].text : "",
      "Zotero context for this turn:",
    );
    assert.includeMembers(result.slashCommands, ["goal", "compact", "plan"]);
  });

  it("applies a skill picked from the slash menu: its guidance goes with the turn", async function () {
    const result = await run({
      question: "Compare the two methods.",
      mcp: true,
      forcedSkillIds: ["compare-papers"],
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    const sentText = sentBlocks(result)
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    assert.include(sentText, "Active skills for this turn:");
    assert.include(sentText, "### Skill: compare-papers");
    assert.include(sentText, "Activation: explicit slash selection");
    // The skill's own body, not only its name.
    assert.include(sentText, "## Compare papers");
  });

  it("steers a message into the running turn as a second agy prompt", async function () {
    const result = await run({
      question: "Read slowly so I can steer.",
      steerWhenText: { whenText: "Reading", steer: "focus on the methods" },
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.deepEqual(result.steerResult, { status: "delivered" });
    assert.deepEqual(result.steeredTexts, ["focus on the methods"]);
    assert.include(result.storedEvents, "user_steering");
    // One turn: the answer carries on after the steer and ends once.
    assert.include(
      result.outcomeText,
      "steered: focus on the methods",
      JSON.stringify(result),
    );
    assert.equal(result.runStatus, "completed");
  });

  it("gives a fresh agy session the chat so far when its first message is a slash command", async function () {
    const first = await run({ question: "Say hello." });
    assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
    store = createMemoryFakeAcpSessionStore();
    const second = await run({
      question: "/compact",
      conversationKey: first.conversationKey,
      newProcess: true,
    });
    assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
    const sent = sentBlocks(second);
    assert.deepEqual(sent[0], { type: "text", text: "/compact" });
    const context = sent[1]?.type === "text" ? sent[1].text : "";
    assert.include(context, "Local Zotero conversation history");
    assert.include(context, "1. user: Say hello.");
  });

  it("sends the PDF file and its read permission with a slash command", async function () {
    const pdfPath = String(
      Zotero.Items.get(fixture.pdfAttachmentId).getFilePath() || "",
    );
    // agy reads the selected PDF while running the command; reading a file
    // outside its folder asks, unless the plugin allowed that file.
    const readsPdf: FakeAcpScenario = {
      match: /^\/plan(\n|$)/,
      title: "Plan",
      steps: [
        {
          type: "tool",
          name: "read_file",
          kind: "read",
          title: "File paper.pdf",
          askPermission: true,
          locations: [pdfPath],
          result: "the PDF",
        },
        { type: "text", text: "Planned." },
      ],
    };
    const result = await run({
      question: "/plan",
      localPdf: true,
      createChild: (launch) => fakeAgy(launch, { scenarios: [readsPdf] }),
    });
    assert.equal(result.outcomeKind, "completed", JSON.stringify(result));
    assert.equal(result.outcomeText, "Planned.");
    assert.equal(result.confirmations, 0, "the PDF is read without asking");
    assert.deepEqual(result.localDocumentPaths, [[pdfPath]]);
    const sent = sentBlocks(result);
    assert.deepEqual(sent[0], { type: "text", text: "/plan" });
    assert.include(sent[1]?.type === "text" ? sent[1].text : "", pdfPath);
  });

  it("ends a stopped turn as cancelled", async function () {
    const result = await run({
      question: "Please take your time.",
      abortWhenText: "Starting",
    });
    assert.equal(result.outcomeKind, "cancelled", JSON.stringify(result));
    assert.equal(result.runStatus, "cancelled", JSON.stringify(result));
  });

  it("stops delivering once the chat is cleared mid-turn", async function () {
    const result = await run({
      question: "Please clear midway.",
      clearWhenText: "before-clear",
    });
    assert.include(result.deliveredText, "before-clear");
    assert.notInclude(
      result.deliveredText,
      "after-clear",
      JSON.stringify(result),
    );
  });

  it("reports a missing sign-in as a failed turn with the fix", async function () {
    const result = await run({
      question: "Say hello.",
      createChild: () =>
        createFakeAcpChild({
          scenarios: SCENARIOS,
          authPendingRequests: 100_000,
        }),
    });
    assert.equal(result.outcomeKind, "failed", JSON.stringify(result));
    assert.match(result.outcomeText, /not signed in.*agy/s);
    assert.includeMembers(result.deliveredEvents, ["status", "fallback"]);
    assert.equal(result.runStatus, "failed", JSON.stringify(result));
  });

  it("reopens the same Antigravity library chat after switching tabs and remounting", async function () {
    const prefix = "extensions.zotero.llmforzotero.";
    const prevEnabled = Zotero.Prefs.get(
      prefix + "enableAntigravityMode",
      true,
    );
    const prevSystem = Zotero.Prefs.get(prefix + "conversationSystem", true);
    Zotero.Prefs.set(prefix + "enableAntigravityMode", true, true);
    Zotero.Prefs.set(prefix + "conversationSystem", "antigravity", true);
    try {
      let panel = await api.renderPanelForItem(fixture.parentItemId);
      let diag = await api.getDiagnostics(panel.panelId);
      assert.equal(diag.conversationSystem, "antigravity");
      if (diag.conversationKind !== "global") {
        diag = await api.togglePanelConversationMode(panel.panelId);
      }
      assert.equal(diag.conversationKind, "global");
      const libraryKey = Number(diag.conversationKey);
      assert.isAbove(libraryKey, 0);

      // Switching away to paper chat and back to library chat must reopen the
      // same library conversation instead of creating a new one (...0001).
      diag = await api.togglePanelConversationMode(panel.panelId);
      assert.equal(diag.conversationKind, "paper");
      diag = await api.togglePanelConversationMode(panel.panelId);
      assert.equal(diag.conversationKind, "global");
      assert.equal(
        Number(diag.conversationKey),
        libraryKey,
        "switching back to library chat must reopen the same Antigravity conversation",
      );

      // Remounting the panel must also reopen that exact library conversation.
      panel = await api.remountPanel(panel.panelId);
      diag = await api.getDiagnostics(panel.panelId);
      if (diag.conversationKind !== "global") {
        diag = await api.togglePanelConversationMode(panel.panelId);
      }
      assert.equal(
        Number(diag.conversationKey),
        libraryKey,
        "remounted panel must reopen the same Antigravity library conversation",
      );
    } finally {
      if (prevEnabled === undefined)
        Zotero.Prefs.clear(prefix + "enableAntigravityMode", true);
      else
        Zotero.Prefs.set(prefix + "enableAntigravityMode", prevEnabled, true);
      if (prevSystem === undefined)
        Zotero.Prefs.clear(prefix + "conversationSystem", true);
      else Zotero.Prefs.set(prefix + "conversationSystem", prevSystem, true);
    }
  });

  it("delivers updated standing instructions only when they change mid-chat", async function () {
    const first = await run({ question: "Say hello.", mcp: true });
    assert.equal(first.outcomeKind, "completed", JSON.stringify(first));
    const afterFirst = sentBlocks(first).length;

    // Unchanged standing instructions: turn 2 sends no duplicate standing block.
    const second = await run({
      question: "Follow up.",
      conversationKey: first.conversationKey,
      mcp: true,
    });
    assert.equal(second.outcomeKind, "completed", JSON.stringify(second));
    const secondBlocks = sentBlocks(second).slice(afterFirst);
    const secondText = secondBlocks
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    assert.notInclude(secondText, "Updated session instructions");
    assert.notInclude(secondText, "Installed skill inventory");

    // Toggle Zotero MCP off mid-chat: turn 3 detects the standing change and
    // delivers the updated instructions (including the tools-off notice).
    const afterSecond = sentBlocks(second).length;
    const third = await run({
      question: "Search my library.",
      conversationKey: first.conversationKey,
      mcp: false,
    });
    assert.equal(third.outcomeKind, "completed", JSON.stringify(third));
    const thirdBlocks = sentBlocks(third).slice(afterSecond);
    const thirdText = thirdBlocks
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    assert.include(thirdText, "Updated session instructions");
    assert.include(thirdText, "Zotero tools are off for this turn");
  });
});
