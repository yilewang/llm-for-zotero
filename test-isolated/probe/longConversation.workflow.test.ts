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
      };
      results.push(result);
    }
    await IOUtils.writeUTF8(
      PathUtils.join(Zotero.DataDirectory.dir, "long-conversation-probe.json"),
      JSON.stringify(results, null, 2),
    );
    for (const result of results) {
      const label = JSON.stringify(result);
      assert.equal(result.openedSystem, result.system, label);
      assert.equal(result.loadedMessages, 200, label);
      assert.equal(result.exportedMessages, TOTAL, label);
      assert.isTrue(result.exportHasFirst, label);
      assert.isTrue(result.exportHasLast, label);
      assert.isTrue(result.searchFindsFirst, label);
      assert.isTrue(result.earlyAttachmentRecorded, label);
    }
  });
});
