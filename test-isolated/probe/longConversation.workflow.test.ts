// Real-Zotero check for "keep every message": a chat of 450 messages in each
// runtime, saved through the save path a finished turn uses. Until
// 2026-12-05 that path deleted all but the newest 200. Checks what is stored,
// what the panel loads, that search and the whole-chat export reach the
// first message, and that an early attachment is still recorded as in use.
// No model calls.
import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
  WorkflowTestSeededHistoryConversation,
} from "../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;
declare const IOUtils: any;
declare const PathUtils: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_LONG_CHAT_PROBE") === "1";
const SYSTEMS = ["upstream", "claude_code", "codex", "antigravity"] as const;
const PREF_PREFIX = "extensions.zotero.llmforzotero";
const PREFS = {
  enableAgentMode: true,
  enableClaudeCodeMode: true,
  enableCodexAppServerMode: true,
  enableAntigravityMode: true,
  conversationSystem: "upstream",
};
const TOTAL = 450;

/**
 * Saves a PNG of the sidebar panel the harness renders. Its host sits off
 * screen, so it is moved into view for the picture and back afterwards.
 */
async function shootPanel(name: string): Promise<void> {
  const docs = [
    (globalThis as any).document,
    Zotero.getMainWindow()?.document,
  ].filter(Boolean);
  for (const doc of docs) {
    const hosts = doc.querySelectorAll(".llm-workflow-test-host");
    const host = hosts[hosts.length - 1];
    if (!host) continue;
    const left = host.style.left;
    host.style.left = "0";
    host.style.zIndex = "2147483647";
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      await shoot(doc.defaultView, name, { width: 720, height: 960 });
    } finally {
      host.style.left = left;
      host.style.zIndex = "";
    }
    return;
  }
  throw new Error("No workflow test panel host to picture");
}

/** Saves a PNG of `win` next to the probe's result file. */
async function shoot(
  win: any,
  name: string,
  size?: { width: number; height: number },
): Promise<void> {
  const width = Math.ceil(size?.width ?? win.innerWidth);
  const height = Math.ceil(size?.height ?? win.innerHeight);
  const scale = Number(win.devicePixelRatio) || 1;
  const canvas = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  );
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.drawWindow(win, 0, 0, width, height, "#ffffff");
  const binary = win.atob(canvas.toDataURL("image/png").split(",")[1] || "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  await IOUtils.write(
    PathUtils.join(Zotero.DataDirectory.dir, `long-conversation-${name}`),
    bytes,
  );
}

describe("probe: a long conversation keeps every message", function () {
  const fixtures: WorkflowTestFixture[] = [];
  const seeded: WorkflowTestSeededHistoryConversation[] = [];
  const previous = new Map<string, unknown>();
  const blobHashes: string[] = [];
  let api: WorkflowTestApi;

  afterEach(async function () {
    if (!api) return;
    while (seeded.length) {
      await api.deleteSeededHistoryConversation(seeded.pop()!);
    }
    while (fixtures.length) await api.cleanupFixture(fixtures.pop()!);
    while (blobHashes.length) {
      const hash = blobHashes.pop();
      await Zotero.DB.queryAsync(
        "DELETE FROM llm_for_zotero_attachment_refs WHERE blob_hash = ?",
        [hash],
      );
      await Zotero.DB.queryAsync(
        "DELETE FROM llm_for_zotero_attachment_blobs WHERE hash = ?",
        [hash],
      );
    }
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear?.(key, true);
      else Zotero.Prefs.set(key, value, true);
    }
    await api.reset();
  });

  it("stores, loads, searches and exports 450 messages in all four runtimes", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    this.timeout(600_000);
    for (
      let waited = 0;
      waited < 100 && !Zotero.LLMForZotero?.api?.workflowTest;
      waited++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
    for (const [key, value] of Object.entries(PREFS)) {
      const fullKey = `${PREF_PREFIX}.${key}`;
      previous.set(fullKey, Zotero.Prefs.get(fullKey, true));
      Zotero.Prefs.set(fullKey, value, true);
    }
    const paper = await api.createPaperWithPdfFixture({
      title: "Long Conversation Probe",
      pdfTitle: "Long Conversation Probe PDF",
    });
    fixtures.push(paper);
    const panel = await api.renderPanelForItem(paper.parentItemId);
    let state = await api.getDiagnostics(panel.panelId);
    if (state.conversationKind !== "global") {
      state = await api.togglePanelConversationMode(panel.panelId);
    }
    assert.equal(state.conversationKind, "global");

    const results: Record<string, unknown>[] = [];
    let windowResult: Record<string, unknown> = {};
    for (const system of SYSTEMS) {
      const stamp = `${Date.now().toString(36)}${system.replace("_", "")}`;
      const firstWord = `firstword${stamp}`;
      const bodyWord = `bodyword${stamp}`;
      const hash = (system.length.toString(16) + "c").repeat(32).slice(0, 64);
      const chat = await api.seedHistoryConversation({
        system,
        kind: "global",
        userText: `Where is the ${firstWord} note?`,
        assistantText: "First answer.",
      });
      seeded.push(chat);

      // Only a file the plugin knows can be recorded as in use.
      await Zotero.DB.queryAsync(
        `CREATE TABLE IF NOT EXISTS llm_for_zotero_attachment_blobs (
           hash TEXT PRIMARY KEY,
           path TEXT NOT NULL UNIQUE,
           size_bytes INTEGER NOT NULL,
           created_at INTEGER NOT NULL
         )`,
      );
      await Zotero.DB.queryAsync(
        `INSERT OR REPLACE INTO llm_for_zotero_attachment_blobs
           (hash, path, size_bytes, created_at) VALUES (?, ?, 1, ?)`,
        [hash, `/long-conversation-probe/${hash}`, Date.now()],
      );
      blobHashes.push(hash);

      const saveStart = Date.now();
      await api.saveSeededHistoryMessages({
        seeded: chat,
        count: TOTAL - 2,
        textPrefix: bodyWord,
        attachmentAt: 3,
        attachmentHash: hash,
      });
      const saveMs = Date.now() - saveStart;

      const refs = await Zotero.DB.queryAsync(
        `SELECT blob_hash AS hash FROM llm_for_zotero_attachment_refs
         WHERE owner_type = 'conversation' AND owner_id = ?`,
        [chat.conversationKey],
      );
      const refHashes = (refs || []).map((row: any) => String(row.hash));

      const found = await api.searchPanelHistory(panel.panelId, firstWord);
      const foundKeys = found.entries.map((entry) => entry.conversationKey);

      const openStart = Date.now();
      const opened = await api.clickPanelHistoryRow(
        panel.panelId,
        chat.conversationKey,
      );
      const openMs = Date.now() - openStart;
      const exported = await api.readPanelWholeChatExport(panel.panelId);

      // Scroll to the top three times: 200 more, the last 50, then nothing.
      // The first read is held back once so the loading line can be seen.
      let firstScrollTask: ReturnType<WorkflowTestApi["scrollPanelChatToTop"]>;
      if (system === "upstream") {
        const db = Zotero.DB;
        const originalQuery = db.queryAsync;
        db.queryAsync = async function (
          this: unknown,
          sql: string,
          ...rest: unknown[]
        ) {
          if (/< \(\?, \?, \?\)/.test(String(sql))) {
            await new Promise((resolve) => setTimeout(resolve, 2500));
          }
          return originalQuery.call(this, sql, ...rest);
        };
        try {
          firstScrollTask = api.scrollPanelChatToTop(panel.panelId);
          await new Promise((resolve) => setTimeout(resolve, 1200));
          await shootPanel("sidebar-loading.png");
          await firstScrollTask;
        } finally {
          db.queryAsync = originalQuery;
        }
      } else {
        firstScrollTask = api.scrollPanelChatToTop(panel.panelId);
      }
      const firstScroll = await firstScrollTask;
      const secondScroll = await api.scrollPanelChatToTop(panel.panelId);
      const thirdScroll = await api.scrollPanelChatToTop(panel.panelId);
      if (system === "upstream") {
        await shootPanel("sidebar-start.png");
        // The other theme than the one this computer is in.
        const dark = Zotero.getMainWindow().matchMedia(
          "(prefers-color-scheme: dark)",
        ).matches;
        Services.prefs.setIntPref("ui.systemUsesDarkTheme", dark ? 0 : 1);
        await new Promise((resolve) => setTimeout(resolve, 800));
        await shootPanel("sidebar-start-other-theme.png");
        Services.prefs.clearUserPref("ui.systemUsesDarkTheme");

        // The separate chat window shares the message list.
        await api.openStandaloneForItem(paper.parentItemId);
        await api.clickStandaloneSidebarHistoryRow(chat.conversationKey);
        let windowBox: any = null;
        const windows = Services.wm.getEnumerator(null);
        while (windows.hasMoreElements()) {
          const win = windows.getNext();
          if (win === Zotero.getMainWindow()) continue;
          const box = win.document?.querySelector?.("#llm-chat-box");
          if (box) windowBox = box;
        }
        const windowLine = () =>
          windowBox?.querySelector(":scope > .llm-earlier-messages");
        for (let tries = 0; tries < 40 && windowBox && !windowLine(); tries++) {
          windowBox.scrollTop = 0;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const windowDrawn = () =>
          windowBox
            ? windowBox.querySelectorAll(
                ":scope > .llm-message-wrapper[data-message-index]",
              ).length
            : 0;
        for (let tries = 0; tries < 40 && windowDrawn() < TOTAL; tries++) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        windowResult = {
          found: Boolean(windowBox),
          lineText: String(windowLine()?.textContent || ""),
          drawn: windowBox
            ? windowBox.querySelectorAll(
                ":scope > .llm-message-wrapper[data-message-index]",
              ).length
            : 0,
        };
        if (windowBox) {
          windowBox.scrollTop = 0;
          await new Promise((resolve) => setTimeout(resolve, 400));
          await shoot(windowBox.ownerDocument.defaultView, "window-start.png");
        }
      }

      const result = {
        system,
        saveMsPerMessage: Number((saveMs / (TOTAL - 2)).toFixed(1)),
        openMs,
        openedKey: opened.conversationKey,
        openedSystem: opened.conversationSystem,
        loadedMessages: exported.loadedMessages,
        exportedMessages: exported.messages,
        exportHasFirst: exported.text.includes(firstWord),
        exportHasLast: exported.text.includes(`${bodyWord} ${TOTAL - 3}`),
        searchFindsFirst: foundKeys.includes(chat.conversationKey),
        earlyAttachmentRecorded: refHashes.includes(hash),
        firstWord,
        firstScroll,
        secondScroll,
        thirdScroll,
      };
      results.push(result);
    }
    await IOUtils.writeUTF8(
      PathUtils.join(Zotero.DataDirectory.dir, "long-conversation-probe.json"),
      JSON.stringify({ results, windowResult }, null, 2),
    );
    assert.isTrue(windowResult.found, "the chat window has a chat box");
    assert.include(String(windowResult.lineText), "Start of chat");
    assert.equal(windowResult.drawn, TOTAL, "the window draws the whole chat");
    for (const result of results) {
      const label = JSON.stringify(result);
      assert.equal(result.openedSystem, result.system, label);
      assert.equal(result.loadedMessages, 200, label);
      assert.equal(result.exportedMessages, TOTAL, label);
      assert.isTrue(result.exportHasFirst, label);
      assert.isTrue(result.exportHasLast, label);
      assert.isTrue(result.searchFindsFirst, label);
      assert.isTrue(result.earlyAttachmentRecorded, label);
      const [first, second, third] = [
        result.firstScroll,
        result.secondScroll,
        result.thirdScroll,
      ] as Awaited<ReturnType<WorkflowTestApi["scrollPanelChatToTop"]>>[];
      assert.equal(first.loadedAfter, 400, label);
      assert.equal(first.lineState, "more", "the line keeps its place unseen");
      assert.isAtMost(Math.abs(first.anchorShiftPx ?? 999), 2, label);
      assert.equal(second.loadedAfter, TOTAL, label);
      assert.equal(second.lineState, "start", label);
      assert.isTrue(second.lineIsFirst, label);
      assert.include(second.lineText, "Start of chat", label);
      assert.notInclude(second.lineRule, "rgba(0, 0, 0, 0)", "a drawn rule");
      assert.isAtMost(Math.abs(second.anchorShiftPx ?? 999), 2, label);
      assert.equal(third.loadedAfter, TOTAL, label);
      assert.equal(third.drawnMessages, TOTAL, label);
      assert.include(third.firstDrawnText, String(result.firstWord), label);
      assert.equal(third.scrollTop, 0, label);
    }
  });
});
