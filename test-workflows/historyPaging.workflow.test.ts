import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
  WorkflowTestHistoryList,
  WorkflowTestSeededHistoryConversation,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * History lists show the newest 50 chats and a "Show 50 older chats" row
 * that adds the next ones (option A of the paging prototype, 2026-11-28).
 * Every list pages the same way: the panel's History menu, its Search
 * history popup and past-chat picker, the window's sidebar sections, its
 * Search history popup, and the side panel's History tab. A list re-reads
 * only the chats it shows when the chat list changes.
 *
 * Chats are written straight into the built-in runtime's catalog
 * (seedHistoryConversation): no model runs.
 */

const PAGE_SIZE = 50;
const NEWER_CHATS = 55;
const YEAR_AGO = Date.now() - 365 * 24 * 60 * 60 * 1000;

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

function message(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

describe("workflow: history lists show older chats a page at a time", function () {
  this.timeout(240000);

  let api: WorkflowTestApi;
  let paper: WorkflowTestFixture;
  let oldChat: WorkflowTestSeededHistoryConversation;
  const seeded: WorkflowTestSeededHistoryConversation[] = [];

  // One library of chats for every case: the old chat behind more newer
  // chats than one page holds. Seeded before any panel opens.
  before(async function () {
    api = getWorkflowTestApi();
    await api.reset();
    paper = await api.createPaperWithPdfFixture({
      title: "History Paging",
      pdfTitle: "History Paging PDF",
    });
    oldChat = await api.seedHistoryConversation({
      system: "upstream",
      kind: "global",
      userText: "paging-old-library-chat",
      assistantText: "Old answer.",
    });
    seeded.push(oldChat);
    await Zotero.DB.queryAsync(
      `UPDATE llm_for_zotero_global_conversations
          SET last_activity_at = ?, created_at = ?
        WHERE conversation_key = ?`,
      [YEAR_AGO, YEAR_AGO, oldChat.conversationKey],
    );
    for (let index = 0; index < NEWER_CHATS; index++) {
      seeded.push(
        await api.seedHistoryConversation({
          system: "upstream",
          kind: "global",
          userText: `paging-newer-library-chat-${index}`,
          assistantText: "Newer answer.",
        }),
      );
    }
  });

  afterEach(async function () {
    try {
      await api.closeStandalone();
    } catch {
      // No window was open.
    }
  });

  after(async function () {
    while (seeded.length) {
      await api.deleteSeededHistoryConversation(seeded.pop()!);
    }
    if (paper) await api.cleanupFixture(paper);
    await api.reset();
  });

  async function libraryPanel(): Promise<string> {
    const panel = await api.renderPanelForItem(paper.parentItemId);
    const state = await api.togglePanelConversationMode(panel.panelId);
    assert.equal(state.conversationKind, "global", message(state));
    return panel.panelId;
  }

  /** The first page, then the row's click, then every chat. */
  async function assertPagesOlderChatsIn(
    target: WorkflowTestHistoryList,
    readKeys: () => Promise<number[]>,
  ): Promise<void> {
    const firstKeys = await readKeys();
    assert.isAtLeast(firstKeys.length, PAGE_SIZE, message(target));
    assert.isAtMost(
      firstKeys.length,
      PAGE_SIZE + 1,
      `the first page holds ${PAGE_SIZE} chats (and the open draft): ${firstKeys.length}`,
    );
    assert.notInclude(firstKeys, oldChat.conversationKey, message(target));
    const showMore = await api.readHistoryShowMore(target);
    assert.isOk(showMore, `a Show older chats row: ${message(target)}`);
    assert.isAtLeast(showMore!.remaining, NEWER_CHATS + 1 - PAGE_SIZE);
    assert.match(showMore!.label, /^Show \d+ older chats?$/, showMore!.label);
    const after = await api.clickHistoryShowMore(target);
    const allKeys = await readKeys();
    assert.include(
      allKeys,
      oldChat.conversationKey,
      `the old chat is listed after Show older chats: ${allKeys.length} rows`,
    );
    assert.isNull(after, "no row once every chat is shown");
  }

  it("the panel's History menu lists 50 chats and adds the older ones", async function () {
    const panelId = await libraryPanel();
    await assertPagesOlderChatsIn({ list: "panel-menu", panelId }, async () =>
      (await api.listPanelHistory(panelId)).map((row) => row.conversationKey),
    );
  });

  it("a chat-list change re-reads only the shown page", async function () {
    const panelId = await libraryPanel();
    const before = await api.listPanelHistory(panelId);
    assert.isAtMost(before.length, PAGE_SIZE + 1, `rows: ${before.length}`);
    const added = await api.seedHistoryConversation({
      system: "upstream",
      kind: "global",
      userText: "paging-added-while-open",
    });
    seeded.push(added);
    let rows = before;
    const deadline = Date.now() + 8000;
    while (
      !rows.some((row) => row.conversationKey === added.conversationKey) &&
      Date.now() < deadline
    ) {
      await Zotero.Promise.delay(100);
      rows = await api.listPanelHistory(panelId);
    }
    assert.equal(
      rows[0]?.conversationKey,
      added.conversationKey,
      "the new chat tops the list",
    );
    assert.isAtMost(
      rows.length,
      PAGE_SIZE + 1,
      `the reload kept to one page: ${rows.length} rows`,
    );
    assert.isOk(await api.readHistoryShowMore({ list: "panel-menu", panelId }));
  });

  it("the panel's Search history popup lists 50 chats and adds the older ones", async function () {
    const panelId = await libraryPanel();
    await assertPagesOlderChatsIn({ list: "panel-popup", panelId }, async () =>
      (await api.listPanelHistorySearchPopup(panelId)).map(
        (row) => row.conversationKey,
      ),
    );
  });

  it("the past-chat picker lists 50 chats and adds the older ones", async function () {
    const panelId = await libraryPanel();
    const firstRows = await api.pickPastConversationInPanel(panelId);
    assert.isAtLeast(firstRows.rowTitles.length, PAGE_SIZE);
    assert.isAtMost(firstRows.rowTitles.length, PAGE_SIZE + 1);
    assert.notInclude(firstRows.rowTitles, "paging-old-library-chat");
    const showMore = await api.readHistoryShowMore({
      list: "panel-popup",
      panelId,
    });
    assert.isOk(showMore, "a Show older chats row in the picker");
    // The picker lists every runtime's chats, so other suites' chats may
    // add pages: page until the row is gone.
    let after = await api.clickHistoryShowMore({
      list: "panel-popup",
      panelId,
    });
    for (let page = 0; after && page < 10; page++) {
      after = await api.clickHistoryShowMore({ list: "panel-popup", panelId });
    }
    assert.isNull(after, "no row once every chat is shown");
    assert.isAbove(
      (await api.readHistoryRowCount({ list: "panel-popup", panelId })) ?? 0,
      NEWER_CHATS,
    );
  });

  it("the window sidebar's section lists 50 chats, counts them all, and adds the older ones", async function () {
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab("open");
    const target: WorkflowTestHistoryList = {
      list: "window-sidebar",
      section: "upstream",
    };
    const readKeys = async () => {
      // A tab switch redraws the list after a load: read until it settles.
      let rows = await api.listStandaloneSidebarHistory();
      const deadline = Date.now() + 8000;
      while (rows.length < PAGE_SIZE && Date.now() < deadline) {
        await Zotero.Promise.delay(100);
        rows = await api.listStandaloneSidebarHistory();
      }
      return rows
        .filter((row) => row.system === "upstream")
        .map((row) => row.conversationKey);
    };
    await readKeys();
    const showMore = await api.readHistoryShowMore(target);
    assert.isOk(showMore, "a Show older chats row in the Agent section");
    assert.isAtLeast(
      showMore!.sectionTotal ?? 0,
      NEWER_CHATS + 1,
      `the section header counts every chat: ${message(showMore)}`,
    );
    await assertPagesOlderChatsIn(target, readKeys);
  });

  it("the window's Search history popup lists 50 chats and adds the older ones", async function () {
    await api.openStandaloneForItem(paper.parentItemId);
    await assertPagesOlderChatsIn({ list: "window-popup" }, async () =>
      (await api.listStandaloneSearchPopup()).map((row) => row.conversationKey),
    );
  });

  it("the side panel's History tab lists 50 chats and adds the older ones", async function () {
    await api.openStandaloneForItem(paper.parentItemId);
    await api.clickStandaloneTab("open");
    const side = await api.getStandaloneSidePanelDiagnostics();
    if (side.view !== "newtab") {
      await api.clickStandaloneSidePanelControl("new-tab");
    }
    await api.clickStandaloneSidePanelControl("new-history");
    const readKeys = async () => {
      let state = await api.getStandaloneSidePanelDiagnostics();
      const deadline = Date.now() + 8000;
      while (state.historyKeys.length < PAGE_SIZE && Date.now() < deadline) {
        await Zotero.Promise.delay(100);
        state = await api.getStandaloneSidePanelDiagnostics();
      }
      return state.historyKeys;
    };
    await assertPagesOlderChatsIn({ list: "side-panel-history" }, readKeys);
  });

  it("a chat the list cannot show leaves no dead Show older chats row", async function () {
    const PREF = "extensions.zotero.llmforzotero.enableCodexAppServerMode";
    const previous = Zotero.Prefs.get(PREF, true);
    Zotero.Prefs.set(PREF, true, true);
    try {
      // Two Codex chats whose registry entry names another conversation:
      // the catalog counts them, and the scope check drops them when
      // listing, as two stray chats did in a real profile.
      for (let index = 0; index < 2; index++) {
        const stray = await api.seedHistoryConversation({
          system: "codex",
          kind: "paper",
          paperItemId: paper.parentItemId,
          userText: `paging-unlistable-${index}`,
        });
        seeded.push(stray);
        await Zotero.DB.queryAsync(
          `UPDATE llm_for_zotero_conversation_registry
              SET conversation_id = conversation_id || ':elsewhere'
            WHERE legacy_conversation_key = ?`,
          [stray.conversationKey],
        );
      }
      const panelId = await libraryPanel();
      const target: WorkflowTestHistoryList = { list: "panel-popup", panelId };
      await api.listPanelHistorySearchPopup(panelId);
      let showMore = await api.readHistoryShowMore(target);
      assert.isOk(showMore, "the popup starts on one page");
      for (let page = 0; showMore && page < 5; page++) {
        const before = showMore.rowCount;
        showMore = await api.clickHistoryShowMore(target);
        const after = (await api.readHistoryRowCount(target)) ?? 0;
        assert.isAbove(
          after,
          before,
          `each Show older chats adds rows: ${before} -> ${after}`,
        );
      }
      assert.isNull(showMore, "no row once every listable chat is shown");
    } finally {
      Zotero.Prefs.set(PREF, previous as boolean, true);
    }
  });
});
