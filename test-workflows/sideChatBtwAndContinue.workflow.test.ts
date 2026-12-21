import { assert } from "chai";
import {
  getModelEntryById,
  setModelProviderGroups,
} from "../src/utils/modelProviders";
import { getConversationForkLink } from "../src/shared/conversationForkLinks";
import {
  getOrCreateZoteroMcpBearerToken,
  ZOTERO_MCP_ENDPOINT_PATH,
  ZOTERO_MCP_SCOPE_HEADER,
} from "../src/agent/mcp/server";
import {
  classifyConversationKey,
  isEphemeralConversationKey,
} from "../src/shared/conversationKeySpace";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
  WorkflowTestStandaloneSidePanelDiagnostics,
} from "../src/modules/contextPanel/workflowTestTypes";
import {
  installHeldChatProvider,
  type HeldChatProvider,
} from "./helpers/heldChatProvider";

/**
 * The standalone window's "/btw" command and a side chat's "Continue as
 * main chat".
 *
 * - "/btw" in the main chat's "/" menu puts a "/btw" chip in the composer;
 *   the next send asks the typed question in a new side chat, with the
 *   composer's context, and the main chat sends nothing.
 * - "Continue as main chat" saves the side chat's turns as a new chat in
 *   the main chat's runtime, linked back to the main chat, and the window
 *   switches to it; the old main chat stays saved.
 *
 * Everything runs in the real window; sends go through the real composers
 * and send flow, and only the network is scripted (a held fake provider).
 */

declare const Zotero: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero.";
const API_BASE = "https://workflow-side-chat-btw.invalid/v1";
const GROUP_ID = "workflow-side-chat-btw-group";
const ENTRY_ID = "workflow-side-chat-btw-model";
const MODEL = "side-chat-btw-model";

const SAVED_PREF_KEYS = [
  "modelProviderGroups",
  "modelProviderGroupsMigrationVersion",
  "lastUsedModelEntryId",
  "lastUsedRuntimeMode",
  "conversationSystem",
  "enableCodexAppServerMode",
  "enableClaudeCodeMode",
  "outputTokenAutoMigrationNoticePending",
];

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

describe("workflow: side chat /btw and Continue as main chat", function () {
  this.timeout(240_000);

  let api: WorkflowTestApi;
  let provider: HeldChatProvider;
  const previousPrefs = new Map<string, unknown>();
  const fixtures: WorkflowTestFixture[] = [];

  async function waitForSide(
    check: (state: WorkflowTestStandaloneSidePanelDiagnostics) => boolean,
    label: string,
    timeoutMs = 10_000,
  ): Promise<WorkflowTestStandaloneSidePanelDiagnostics> {
    let state = await api.getStandaloneSidePanelDiagnostics();
    const deadline = Date.now() + timeoutMs;
    while (!check(state) && Date.now() < deadline) {
      await Zotero.Promise.delay(100);
      state = await api.getStandaloneSidePanelDiagnostics();
    }
    assert.isTrue(check(state), `${label}: ${JSON.stringify(state)}`);
    return state;
  }

  /** History lists a chat with a user turn; a seed does not count one. */
  async function markListed(
    table: "paper" | "global",
    key: number,
    title: string,
    lastActivityAt = Date.now(),
  ) {
    await Zotero.DB.queryAsync(
      `UPDATE llm_for_zotero_${table}_conversations
          SET user_turn_count = 1, title = ?, last_activity_at = ?
        WHERE conversation_key = ?`,
      [title, lastActivityAt, key],
    );
  }

  async function storedTexts(key: number): Promise<string[]> {
    const state = await api.readChatTurnLifecycle(key);
    return state.storedRows.map((row) => String(row.text || ""));
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = getWorkflowTestApi();
    for (const key of SAVED_PREF_KEYS) {
      previousPrefs.set(key, Zotero.Prefs.get(PREF_PREFIX + key, true));
    }
    provider = installHeldChatProvider(API_BASE);
    Zotero.Prefs.set(PREF_PREFIX + "conversationSystem", "upstream", true);
    Zotero.Prefs.set(PREF_PREFIX + "enableCodexAppServerMode", false, true);
    Zotero.Prefs.set(PREF_PREFIX + "enableClaudeCodeMode", false, true);
    Zotero.Prefs.set(PREF_PREFIX + "lastUsedRuntimeMode", "chat", true);
    setModelProviderGroups([
      {
        id: GROUP_ID,
        authMode: "api_key",
        apiBase: API_BASE,
        apiKey: "workflow-dummy-key",
        providerProtocol: "openai_chat_compat",
        models: [
          {
            id: ENTRY_ID,
            model: MODEL,
            temperature: 0.3,
            outputTokenLimit: { mode: "auto" },
          },
        ],
      },
    ] as any);
    Zotero.Prefs.set(PREF_PREFIX + "lastUsedModelEntryId", ENTRY_ID, true);
    assert.isOk(getModelEntryById(ENTRY_ID), "the fake model is configured");
  });

  after(async function () {
    provider?.restore();
    await api.closeStandalone();
    await api.reset();
    for (const [key, value] of previousPrefs) {
      if (value === undefined) Zotero.Prefs.clear(PREF_PREFIX + key, true);
      else Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    }
  });

  beforeEach(async function () {
    await api.reset();
    api.enableLiveAgentSending();
  });

  afterEach(async function () {
    provider.failOpenStreams("workflow case ended");
    await Zotero.Promise.delay(300);
    await api.closeStandalone();
    for (const fixture of fixtures.splice(0)) {
      await api.cleanupFixture(fixture);
    }
    await api.reset();
  });

  it("asks /btw in a new side chat with the composer's context, then continues it as the main chat", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat btw paper",
      pdfTitle: "Side chat btw paper PDF",
      pages: ["Side chat btw paper: one short page of text."],
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    // A saved main chat on a catalog key (the paper's first chat sits on its
    // legacy default key, which History does not list).
    await api.startNewStandaloneConversation();
    const MAIN_QUESTION = "btw-main-question-marker";
    const MAIN_ANSWER = "btw-main-answer-marker";
    const seeded = await api.seedStandaloneConversation([
      { role: "user", text: MAIN_QUESTION },
      { role: "assistant", text: MAIN_ANSWER },
    ]);
    const mainKey = Number(seeded.conversationKey);
    assert.isAbove(mainKey, 0);
    await markListed("paper", mainKey, "Btw main chat");

    // Typing "/btw" opens the "/" menu with "/btw" selected; Enter opens a
    // new side chat at once, holding the composer's context, with the caret
    // in its composer. The main composer keeps no chip.
    let side = await api.getStandaloneSidePanelDiagnostics();
    assert.isFalse(side.open, "the side panel starts closed");
    const CONTEXT = "btw-composer-context-marker";
    assert.isTrue(await api.addStandaloneMainTextContext(CONTEXT));
    const menu = await api.typeStandaloneMainComposer("/btw");
    assert.isTrue(menu.open, JSON.stringify(menu));
    assert.include(menu.visibleItemIds, "llm-slash-btw-option");
    assert.equal(menu.activeItemId, "llm-slash-btw-option");
    await api.pressStandaloneMainComposerKey("Enter");
    side = await waitForSide(
      (state) =>
        state.open &&
        state.view === "sidechat" &&
        Boolean(state.sideChat?.conversationKey) &&
        Boolean(state.sideChat?.composerFocused) &&
        Boolean(state.sideChat?.selectedContextTexts.includes(CONTEXT)),
      "a new side chat opens with the context, ready to type in",
    );
    assert.deepEqual(
      side.tabs.map((tab) => tab.kind),
      ["sidechat"],
    );
    assert.deepEqual(side.sideChat!.messageTexts, [], "nothing is sent yet");
    assert.equal(side.main.conversationKey, mainKey, "the main chat stays");
    assert.equal(side.main.commandChip, "", "the main composer has no chip");
    assert.equal(side.main.inputValue, "", "the typed command is consumed");
    assert.notInclude(
      side.main.selectedContextTexts,
      CONTEXT,
      "the context left the main composer, as after a send",
    );

    // The question typed in the side chat carries that context.
    const QUESTION = "btw-side-question-marker";
    const ANSWER = "btw-side-answer-marker";
    await api.sendStandaloneSideChat(QUESTION);
    const stream = await provider.waitForStream(QUESTION, 20_000);
    assert.include(
      stream.requestBody,
      CONTEXT,
      "the side chat's request carries the main composer's context",
    );
    side = await waitForSide(
      (state) => Boolean(state.sideChat?.continueDisabled),
      "the side chat is answering",
    );
    assert.isTrue(
      side.sideChat!.continueDisabled,
      "Continue as main chat is greyed while the side chat answers",
    );
    {
      const main = await api.readChatTurnLifecycle(mainKey);
      assert.lengthOf(main.memory, 2, "the main chat sent nothing");
      assert.isFalse(main.requestPending);
    }
    stream.push(ANSWER);
    stream.finish();
    side = await waitForSide(
      (state) =>
        Boolean(
          state.sideChat?.messageTexts.some((text) => text.includes(ANSWER)) &&
          !state.sideChat.continueDisabled,
        ),
      "the side answer arrives and Continue as main chat is enabled",
      30_000,
    );

    // Continue as main chat: a new saved chat holds the side turns, the
    // window shows it, the side chat's tab closes, and the old main chat
    // takes the tab's place read-only.
    await api.clickStandaloneSidePanelControl("sidechat-continue-main");
    side = await waitForSide(
      (state) =>
        state.main.conversationKey !== mainKey &&
        state.main.conversationKey > 0 &&
        !state.tabs.some((tab) => tab.kind === "sidechat"),
      "the window switches to the promoted chat",
    );
    const promotedKey = side.main.conversationKey;
    assert.deepEqual(classifyConversationKey(promotedKey), {
      system: "upstream",
      kind: "paper",
    });
    side = await waitForSide(
      (state) =>
        state.readOnly?.conversationKey === mainKey &&
        state.main.forkMarkers > 0,
      "the old main chat shows read-only and the new chat links back to it",
    );
    assert.deepEqual(await storedTexts(promotedKey), [QUESTION, ANSWER]);
    assert.deepEqual(
      await storedTexts(mainKey),
      [MAIN_QUESTION, MAIN_ANSWER],
      "the old main chat stays saved, unchanged",
    );
    const link = await getConversationForkLink(promotedKey);
    assert.isOk(link, "the promoted chat records a fork link");
    assert.equal(link!.sourceConversationKey, mainKey);

    // The promoted chat goes on as a normal chat: the next request carries
    // the side turns as history.
    const NEXT = "btw-promoted-follow-up-marker";
    await api.typeStandaloneMainComposer(NEXT);
    await api.clickStandaloneMainSend();
    const next = await provider.waitForStream(NEXT, 20_000);
    assert.include(next.requestBody, QUESTION);
    assert.include(next.requestBody, ANSWER);
    next.push("btw-promoted-follow-up-answer");
    next.finish();
  });

  it("asks /btw while the main chat is answering, and keeps Continue greyed until it finishes", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat btw busy paper",
      pdfTitle: "Side chat btw busy paper PDF",
      pages: ["Side chat btw busy paper: one short page of text."],
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.startNewStandaloneConversation();
    const MAIN_QUESTION = "btw-busy-main-question";
    await api.typeStandaloneMainComposer(MAIN_QUESTION);
    let side = await api.clickStandaloneMainSend();
    const mainKey = side.main.conversationKey;
    const mainStream = await provider.waitForStream(MAIN_QUESTION, 20_000);

    // Typed out in full while the main chat answers: the question goes to a
    // side chat, not into the main chat's follow-up queue.
    const QUESTION = "btw-busy-side-question";
    const ANSWER = "btw-busy-side-answer";
    await api.typeStandaloneMainComposer(`/btw ${QUESTION}`);
    side = await api.clickStandaloneMainSend();
    const sideStream = await provider.waitForStream(QUESTION, 20_000);
    assert.equal(side.main.inputValue, "", "the main composer is cleared");
    sideStream.push(ANSWER);
    sideStream.finish();
    side = await waitForSide(
      (state) =>
        Boolean(
          state.sideChat?.messageTexts.some((text) => text.includes(ANSWER)),
        ),
      "the side answer arrives while the main chat still answers",
      30_000,
    );
    assert.isTrue(
      side.sideChat!.continueDisabled,
      "Continue as main chat is greyed while the main chat answers",
    );
    {
      const main = await api.readChatTurnLifecycle(mainKey);
      assert.isTrue(main.requestPending, "the main chat still answers");
      const userTexts = main.memory
        .filter((message) => message.role === "user")
        .map((message) => String(message.text || ""));
      assert.deepEqual(userTexts, [MAIN_QUESTION], "nothing was queued");
    }
    mainStream.push("btw-busy-main-answer");
    mainStream.finish();
    await waitForSide(
      (state) => state.sideChat?.continueDisabled === false,
      "Continue as main chat is enabled once the main chat finishes",
      30_000,
    );
  });

  it("continues a Library-chat side chat as the main chat", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat continue library",
      pdfTitle: "Side chat continue library PDF",
      pages: ["Side chat continue library: one short page of text."],
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.clickStandaloneTab("open");
    await api.startNewStandaloneConversation();
    const seeded = await api.seedStandaloneConversation([
      { role: "user", text: "continue-library-main-question" },
      { role: "assistant", text: "continue-library-main-answer" },
    ]);
    const mainKey = Number(seeded.conversationKey);
    assert.deepEqual(classifyConversationKey(mainKey), {
      system: "upstream",
      kind: "global",
    });
    await markListed("global", mainKey, "Continue library main chat");

    await api.clickStandaloneSidePanelControl("toggle");
    let side = await api.clickStandaloneSidePanelControl("new-sidechat");
    assert.equal(side.view, "sidechat");
    assert.isTrue(
      side.sideChat!.continueDisabled,
      "an empty side chat has nothing to continue",
    );
    const QUESTION = "continue-library-side-question";
    const ANSWER = "continue-library-side-answer";
    await api.sendStandaloneSideChat(QUESTION);
    const stream = await provider.waitForStream(QUESTION, 20_000);
    stream.push(ANSWER);
    stream.finish();
    await waitForSide(
      (state) =>
        Boolean(
          state.sideChat?.messageTexts.some((text) => text.includes(ANSWER)) &&
          !state.sideChat.continueDisabled,
        ),
      "the side answer arrives",
      30_000,
    );

    await api.clickStandaloneSidePanelControl("sidechat-continue-main");
    side = await waitForSide(
      (state) =>
        state.main.conversationKey !== mainKey &&
        state.main.conversationKey > 0 &&
        !state.tabs.some((tab) => tab.kind === "sidechat"),
      "the window switches to the promoted Library chat",
    );
    const promotedKey = side.main.conversationKey;
    assert.deepEqual(classifyConversationKey(promotedKey), {
      system: "upstream",
      kind: "global",
    });
    assert.deepEqual(await storedTexts(promotedKey), [QUESTION, ANSWER]);
    const link = await getConversationForkLink(promotedKey);
    assert.equal(link?.sourceConversationKey, mainKey);
  });

  it("lets the main chat's model read an open side chat in pages, to its last word", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat read by main",
      pdfTitle: "Side chat read by main PDF",
      pages: ["Side chat read by main: one short page of text."],
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.startNewStandaloneConversation();
    await api.clickStandaloneSidePanelControl("toggle");
    let side = await api.clickStandaloneSidePanelControl("new-sidechat");
    const mainKey = side.main.conversationKey;
    const paper = Zotero.Items.get(fixture.parentItemId);
    const callRead = async (
      conversationKey: number,
      args: Record<string, unknown>,
    ): Promise<any> => {
      const scope = api.registerScopedMcpScope({
        conversationKey,
        libraryID: paper.libraryID,
        kind: "paper",
        runId: `side-chat-read:${Date.now()}:${Math.random()}`,
        runtimeAuthority: "claude",
      });
      try {
        const EndpointClass = Zotero.Server.Endpoints[ZOTERO_MCP_ENDPOINT_PATH];
        const [status, , body] = await new EndpointClass().init({
          method: "POST",
          headers: {
            Authorization: `Bearer ${getOrCreateZoteroMcpBearerToken()}`,
            [ZOTERO_MCP_SCOPE_HEADER]: scope.token,
          },
          data: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "past_chat_read", arguments: args },
          },
        });
        assert.equal(status, 200);
        return JSON.parse(JSON.parse(body).result.content[0].text).result;
      } finally {
        api.clearScopedMcpScope(scope.token);
      }
    };

    // An empty side chat is open: it reads as a chat with no messages.
    let read = await callRead(mainKey, { chat: "sidechat" });
    assert.isTrue(read.ok, JSON.stringify(read));
    assert.equal(read.totalMessages, 0);

    // A side chat far longer than the old 24,000-character hand-over.
    const QUESTION = "read-by-main-side-question";
    const FIRST = "read-by-main-first-word";
    const LAST = "read-by-main-last-word";
    const ANSWER = `${FIRST} ${"filler sentence for a long answer. ".repeat(1200)}${LAST}`;
    assert.isAbove(ANSWER.length, 40_000);
    await api.sendStandaloneSideChat(QUESTION);
    const stream = await provider.waitForStream(QUESTION, 20_000);
    read = await callRead(mainKey, { chat: "sidechat" });
    assert.equal(
      read.totalMessages,
      1,
      "an answer still being written is not read",
    );
    stream.push(ANSWER);
    stream.finish();
    await waitForSide(
      (state) => Boolean(state.sideChat && !state.sideChat.continueDisabled),
      "the side answer arrives",
      30_000,
    );

    read = await callRead(mainKey, { chat: "sidechat" });
    assert.isTrue(read.ok, JSON.stringify(read));
    assert.equal(read.chat, "sidechat:1");
    assert.equal(read.totalMessages, 2);
    assert.include(read.mode, "Side chat");
    assert.include(JSON.stringify(read.questions), QUESTION);

    // Page through the whole answer: nothing is cut off.
    let text = "";
    let next: { message?: number; textOffset?: number } = { message: 2 };
    for (let page = 0; next.message !== undefined && page < 60; page += 1) {
      read = await callRead(mainKey, { chat: "sidechat", ...next });
      assert.isTrue(read.ok, JSON.stringify(read).slice(0, 400));
      text += read.messages.map((entry: any) => entry.text).join("");
      next =
        read.nextMessage !== undefined
          ? { message: read.nextMessage, textOffset: read.nextTextOffset }
          : {};
    }
    assert.equal(text, ANSWER, "every page together is the whole answer");

    read = await callRead(mainKey, { chat: "sidechat", query: LAST });
    assert.equal(read.totalMatches, 1, JSON.stringify(read));

    // With two side chats open, "sidechat" lists them by tab.
    await api.clickStandaloneSidePanelControl("new-tab");
    side = await api.clickStandaloneSidePanelControl("new-sidechat");
    read = await callRead(mainKey, { chat: "sidechat" });
    assert.lengthOf(read.sideChats, 2, JSON.stringify(read));
    read = await callRead(mainKey, { chat: "sidechat:1", message: 1 });
    assert.include(read.messages[0].text, QUESTION);
    read = await callRead(mainKey, { chat: "sidechat:3" });
    assert.isFalse(read.ok);

    // Another chat, and a side chat itself, have no side chat to read.
    read = await callRead(side.sideChat!.conversationKey, { chat: "sidechat" });
    assert.isFalse(read.ok, JSON.stringify(read));
    read = await callRead(mainKey + 1, { chat: "sidechat" });
    assert.isFalse(read.ok, JSON.stringify(read));
  });

  it("moves a side chat to another runtime from its own badge, keeping its turns and the main chat's runtime (#644)", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat runtime switch",
      pdfTitle: "Side chat runtime switch PDF",
      pages: ["Side chat runtime switch: one short page of text."],
    });
    fixtures.push(fixture);
    Zotero.Prefs.set(PREF_PREFIX + "enableClaudeCodeMode", true, true);
    try {
      await api.openStandaloneForItem(fixture.parentItemId);
      await api.startNewStandaloneConversation();
      await api.clickStandaloneSidePanelControl("toggle");
      let side = await api.clickStandaloneSidePanelControl("new-sidechat");
      const firstKey = side.sideChat!.conversationKey;
      assert.equal(classifyConversationKey(firstKey)?.system, "upstream");
      assert.isTrue(isEphemeralConversationKey(firstKey));

      const QUESTION = "runtime-switch-side-question";
      const ANSWER = "runtime-switch-side-answer";
      await api.sendStandaloneSideChat(QUESTION);
      const stream = await provider.waitForStream(QUESTION, 20_000);
      stream.push(ANSWER);
      stream.finish();
      await waitForSide(
        (state) =>
          Boolean(
            state.sideChat?.messageTexts.some((text) =>
              text.includes(ANSWER),
            ) && !state.sideChat.continueDisabled,
          ),
        "the side answer arrives",
        30_000,
      );

      side = await api.pickStandaloneSideChatRuntime("claude_code");
      const claudeKey = side.sideChat!.conversationKey;
      assert.equal(classifyConversationKey(claudeKey)?.system, "claude_code");
      assert.equal(classifyConversationKey(claudeKey)?.kind, "paper");
      assert.isTrue(
        isEphemeralConversationKey(claudeKey),
        "the side chat stays temporary on Claude Code",
      );
      assert.isTrue(
        side.sideChat!.messageTexts.some((text) => text.includes(QUESTION)) &&
          side.sideChat!.messageTexts.some((text) => text.includes(ANSWER)),
        `the side chat keeps its turns: ${JSON.stringify(side.sideChat!.messageTexts)}`,
      );
      assert.equal(
        classifyConversationKey(side.main.conversationKey)?.system,
        "upstream",
        "the main chat keeps its own runtime",
      );
      assert.deepEqual(await storedTexts(firstKey), []);
      assert.deepEqual(await storedTexts(claudeKey), []);

      // A second side chat starts on the runtime the side chats last used.
      await api.clickStandaloneSidePanelControl("new-tab");
      side = await api.clickStandaloneSidePanelControl("new-sidechat");
      assert.equal(
        classifyConversationKey(side.sideChat!.conversationKey)?.system,
        "claude_code",
      );
      assert.notEqual(side.sideChat!.conversationKey, claudeKey);
    } finally {
      Zotero.Prefs.set(PREF_PREFIX + "enableClaudeCodeMode", false, true);
    }
  });

  it("shows an old main chat read-only after Continue, behind more than a hundred newer chats", async function () {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Side chat continue old main",
      pdfTitle: "Side chat continue old main PDF",
      pages: ["Side chat continue old main: one short page of text."],
    });
    fixtures.push(fixture);
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.clickStandaloneTab("open");
    await api.startNewStandaloneConversation();
    const seeded = await api.seedStandaloneConversation([
      { role: "user", text: "continue-old-main-question" },
      { role: "assistant", text: "continue-old-main-answer" },
    ]);
    const mainKey = Number(seeded.conversationKey);
    const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
    await markListed(
      "global",
      mainKey,
      "Continue old main chat",
      Date.now() - YEAR_MS,
    );
    // More newer chats than the History list holds, so the main chat is not
    // among the chats that list shows.
    const newer = [];
    try {
      for (let index = 0; index < 101; index++) {
        newer.push(
          await api.seedHistoryConversation({
            system: "upstream",
            kind: "global",
            userText: `continue-old-main-newer-${index}`,
            assistantText: `continue-old-main-newer-answer-${index}`,
          }),
        );
      }

      await api.clickStandaloneSidePanelControl("toggle");
      await api.clickStandaloneSidePanelControl("new-sidechat");
      const QUESTION = "continue-old-main-side-question";
      const ANSWER = "continue-old-main-side-answer";
      await api.sendStandaloneSideChat(QUESTION);
      const stream = await provider.waitForStream(QUESTION, 20_000);
      stream.push(ANSWER);
      stream.finish();
      await waitForSide(
        (state) =>
          Boolean(
            state.sideChat?.messageTexts.some((text) =>
              text.includes(ANSWER),
            ) && !state.sideChat.continueDisabled,
          ),
        "the side answer arrives",
        30_000,
      );

      await api.clickStandaloneSidePanelControl("sidechat-continue-main");
      await waitForSide(
        (state) =>
          state.main.conversationKey !== mainKey &&
          state.main.conversationKey > 0 &&
          state.readOnly?.conversationKey === mainKey,
        "the old main chat shows read-only",
      );
    } finally {
      for (const chat of newer) {
        await api.deleteSeededHistoryConversation(chat);
      }
    }
  });
});
