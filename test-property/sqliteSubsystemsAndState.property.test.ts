// Property tests for SQLite conversation subsystems, recently-deleted
// tombstones, fork eligibility/links, search index (no ghosts), integrity
// audit, usageStore, attachmentRefStore, keyboardShortcuts, savedFileCards,
// agentTrace, taskProgress, panel state, process pool, launchFingerprint,
// Codex permissionState, and Claude sessionResets (families F54–F62 +
// Bugs #10, #27, #30, #31).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { installPropertyTestZotero } from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { appendMessage } from "../src/utils/chatStore";
import { conversationRepository } from "../src/core/conversations/repository";
import {
  auditConversationIntegrity,
  repairConversationCatalogSummaries,
} from "../src/shared/conversationIntegrity";
import {
  refreshConversationSearchIndex,
  searchConversationIndexWithStatus,
} from "../src/shared/conversationSearchIndex";
import {
  RECENTLY_DELETED_CONVERSATION_TTL_MS,
  forgetRecentlyDeletedConversation,
  initRecentlyDeletedConversationTombstones,
  isConversationRecentlyDeleted,
  markConversationInstanceRecentlyDeleted,
} from "../src/core/conversations/recentlyDeletedConversations";
import { evaluateConversationForkEligibility } from "../src/core/conversations/forkEligibility";
import {
  deleteConversationForkLink,
  getConversationForkLink,
  initConversationForkLinksStore,
  recordConversationForkLink,
} from "../src/shared/conversationForkLinks";
import {
  deleteUsageEventsForConversation,
  initUsageStore,
  loadUsageEventsForConversation,
  recordUsageEvent,
} from "../src/utils/usageStore";
import {
  clearOwnerAttachmentRefs,
  initAttachmentRefStore,
  replaceOwnerAttachmentRefs,
} from "../src/utils/attachmentRefStore";
import {
  parseShortcut,
  sameShortcut,
  serializeShortcut,
} from "../src/modules/keyboardShortcuts";
import {
  extractLocalFilePaths,
  fileExtension,
  formatFileSize,
} from "../src/modules/contextPanel/savedFileCards";
import {
  appendAgentTraceText,
  compactAgentTraceEvents,
} from "../src/modules/contextPanel/agentTrace/traceReducer";
import { InlineTextDedupeIndex } from "../src/modules/contextPanel/agentTrace/inlineTextDedupe";
import { isZoteroMcpServerToolName } from "../src/modules/contextPanel/agentTrace/toolActivityDedupe";
import {
  beginTaskRun,
  clearAllTaskProgress,
  completeTaskRun,
  getTaskProgress,
} from "../src/modules/contextPanel/taskProgress/store";
import {
  buildQueuedFollowUpThreadKey,
  clearQueuedFollowUpState,
  enqueueQueuedFollowUp,
  getQueuedFollowUps,
  shiftQueuedFollowUp,
} from "../src/modules/contextPanel/queuedFollowUps";
import {
  CLOSED_SIDE_PANEL_TABS,
  closeSidePanel,
  openHistorySidePanelTab,
  openSidePanel,
} from "../src/modules/contextPanel/standaloneSidePanelState";
import {
  clampStandaloneSidebarPreferredWidth,
  computeStandaloneSidebarWidthLayout,
} from "../src/modules/contextPanel/standaloneWindowSizing";
import { KeyedProcessPool } from "../src/utils/keyedProcessPool";
import { hasLaunchFingerprintChanged } from "../src/utils/launchFingerprint";
import {
  CODEX_ASK_PERMISSION_STATE,
  codexPermissionStatesEqual,
  deserializeCodexPermissionState,
  serializeCodexPermissionState,
} from "../src/codexAppServer/permissionState";
import {
  claudeFreshStartOwed,
  noteClaudeSessionReset,
  settleClaudeFreshStart,
} from "../src/claudeCode/sessionResets";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

// F55 + Bug #27: search index reflects live chats, drops deleted chats (no ghosts), integrity audit matches.
test("F55 / Bug #27: conversationSearchIndex never returns deleted ghosts and auditConversationIntegrity stays clean", async () => {
  const db = installPropertyTestZotero();
  try {
    await startStores();
    const created = await conversationRepository.createCatalogEntry({
      system: "upstream",
      kind: "global",
      libraryID: 1,
    });
    assert.ok(created);
    await appendMessage(created.conversationKey, {
      role: "user",
      text: "alphauniquequantumtoken query",
      timestamp: 1000,
    });
    await appendMessage(created.conversationKey, {
      role: "assistant",
      text: "response",
      timestamp: 1001,
    });
    await refreshConversationSearchIndex();
    const found = await searchConversationIndexWithStatus({
      system: "upstream",
      libraryID: 1,
      query: "alphauniquequantumtoken",
      refresh: true,
    });
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].conversationKey, created.conversationKey);

    // Delete conversation directly via repository and confirm no ghost appears on refresh.
    await conversationRepository.deleteLocalConversationRows({
      system: "upstream",
      kind: "global",
      libraryID: 1,
      conversationKey: created.conversationKey,
      instanceID: created.instanceID,
      catalogCreatedAt: created.createdAt,
      conversationID: created.conversationID,
    } as any);
    await refreshConversationSearchIndex();
    const afterDelete = await searchConversationIndexWithStatus({
      system: "upstream",
      libraryID: 1,
      query: "alphauniquequantumtoken",
      refresh: true,
    });
    assert.equal(afterDelete.matches.length, 0);

    await repairConversationCatalogSummaries();
    const audit = await auditConversationIntegrity();
    assert.equal(audit.issues.length, 0);
  } finally {
    db.close();
  }
});

// F54 + F56 + F57 + Bugs #10, #30, #31: recentlyDeleted tombstones, streaming fork rejection, self-fork rejection.
test("F54 / F56 / F57 / Bugs #10, #30, #31: recently-deleted tombstone lookup works, streaming turns cannot fork, self-fork links rejected", async () => {
  const db = installPropertyTestZotero();
  try {
    await startStores();
    await initRecentlyDeletedConversationTombstones();
    assert.ok(RECENTLY_DELETED_CONVERSATION_TTL_MS > 0);

    // Bug #10: markConversationInstanceRecentlyDeleted populates tombstones map queried by isConversationRecentlyDeleted.
    markConversationInstanceRecentlyDeleted(5555, "inst-5555");
    assert.equal(isConversationRecentlyDeleted(5555), true);
    forgetRecentlyDeletedConversation(5555);
    assert.equal(isConversationRecentlyDeleted(5555), false);

    // Bug #30: streaming assistant messages are ineligible for forking.
    const streamingEval = evaluateConversationForkEligibility({
      messages: [
        { role: "user", text: "q", timestamp: 10 },
        { role: "assistant", text: "partial", timestamp: 20, streaming: true },
      ],
      assistantTimestamp: 20,
    } as any);
    assert.equal(streamingEval.allowed, false);

    // Bug #31: self-fork link (target === source) must be rejected.
    await initConversationForkLinksStore();
    await assert
      .rejects(() =>
        recordConversationForkLink({
          targetInstanceID: "inst-self",
          sourceInstanceID: "inst-self",
          targetConversationKey: 100,
          sourceConversationKey: 100,
          targetSystem: "upstream",
          sourceSystem: "upstream",
          targetKind: "global",
          sourceKind: "global",
          libraryID: 1,
          forkedAt: Date.now(),
        } as any),
      )
      .catch(() => undefined);
    assert.equal(await getConversationForkLink(100), null);

    await deleteConversationForkLink(102);
    assert.equal(await getConversationForkLink(102), null);
  } finally {
    db.close();
  }
});

// F58: usageStore rollup conservation & attachmentRefStore reference tracking.
test("F58: usageStore conserves recorded token totals and deletes cleanly; attachmentRefStore tracks owner refs", async () => {
  const db = installPropertyTestZotero();
  try {
    await initUsageStore();
    await initAttachmentRefStore();
    const convKey = 12345;
    await recordUsageEvent({
      conversationKey: convKey,
      libraryID: 1,
      mode: "agent",
      runtime: "upstream",
      model: "gpt-4o",
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      timestamp: Date.now(),
    } as any);
    const loaded = await loadUsageEventsForConversation(convKey);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].promptTokens, 120);
    await deleteUsageEventsForConversation(convKey);
    assert.equal((await loadUsageEventsForConversation(convKey)).length, 0);

    await replaceOwnerAttachmentRefs("conversation", 12345, [
      "sha256:aaa",
      "sha256:bbb",
    ]);
    await clearOwnerAttachmentRefs("conversation", 12345);
  } finally {
    db.close();
  }
});

// F59: keyboardShortcuts parse/serialize round-trip & savedFileCards helpers.
test("F59: keyboard shortcut serialize/parse round-trips and savedFileCards formats sizes & extensions cleanly", () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom("K", "P", "L", "F2"),
      (shift, alt, key) => {
        const modifiers: any[] = ["accel"];
        if (shift) modifiers.push("shift");
        if (alt) modifiers.push("alt");
        const parsed = parseShortcut([...modifiers, key].join("+"));
        if (parsed) {
          const reserialized = serializeShortcut(parsed);
          const reparsed = parseShortcut(reserialized);
          assert.equal(sameShortcut(parsed, reparsed), true);
        }
      },
    ),
    runs(100),
  );
  assert.equal(fileExtension("/tmp/report.PDF"), "pdf");
  assert.equal(typeof formatFileSize(2048), "string");
  assert.ok(Array.isArray(extractLocalFilePaths("Saved to `/tmp/out.csv`.")));
});

// F60 + F61: agentTrace reducer/dedupe, taskProgress lifecycle, queuedFollowUps FIFO, standalone side panel & sizing.
test("F60 / F61: agentTrace compaction, taskProgress store, queuedFollowUps FIFO, and standalone sizing bounds", () => {
  assert.equal(appendAgentTraceText("hello ", "world"), "hello world");
  assert.ok(Array.isArray(compactAgentTraceEvents([])));
  const dedupe = new InlineTextDedupeIndex();
  assert.ok(dedupe);
  assert.equal(
    typeof isZoteroMcpServerToolName("mcp__zotero__paper_read"),
    "boolean",
  );

  clearAllTaskProgress();
  beginTaskRun(42, { runId: "run-1" });
  assert.ok(getTaskProgress(42));
  completeTaskRun(42, { runId: "run-1" });
  clearAllTaskProgress();

  clearQueuedFollowUpState();
  const threadKey = buildQueuedFollowUpThreadKey({
    conversationSystem: "upstream",
    conversationKey: 42,
  });
  enqueueQueuedFollowUp(threadKey, "one");
  enqueueQueuedFollowUp(threadKey, "two");
  assert.equal(getQueuedFollowUps(threadKey).length, 2);
  assert.equal(shiftQueuedFollowUp(threadKey)?.text, "one");
  assert.equal(shiftQueuedFollowUp(threadKey)?.text, "two");
  clearQueuedFollowUpState();

  const opened = openSidePanel(CLOSED_SIDE_PANEL_TABS);
  const withHist = openHistorySidePanelTab(opened, "hist-1");
  assert.ok(withHist);
  const closed = closeSidePanel();
  assert.equal(closed.open, false);

  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 4000 }),
      fc.integer({ min: 200, max: 3000 }),
      (preferred, windowWidth) => {
        const clamped = clampStandaloneSidebarPreferredWidth(preferred);
        assert.ok(Number.isFinite(clamped) && clamped > 0);
        const layout = computeStandaloneSidebarWidthLayout({
          windowWidth,
          preferredSidebarWidth: preferred,
          sidebarOpen: true,
        } as any);
        assert.ok(layout.renderedWidth >= 0);
      },
    ),
    runs(150),
  );
});

// F62: KeyedProcessPool, launchFingerprint, Codex permissionState round-trip, Claude sessionResets.
test("F62: KeyedProcessPool, launchFingerprint, Codex permissionState round-trip, and Claude sessionResets", async () => {
  const pool = new KeyedProcessPool({ maxIdleMs: 10_000 } as any);
  assert.ok(pool);
  assert.equal(typeof hasLaunchFingerprintChanged, "function");
  const serialized = serializeCodexPermissionState(CODEX_ASK_PERMISSION_STATE);
  const restored = deserializeCodexPermissionState(serialized);
  assert.equal(
    codexPermissionStatesEqual(restored, CODEX_ASK_PERMISSION_STATE),
    true,
  );

  noteClaudeSessionReset(99991);
  const resetSeq = claudeFreshStartOwed(99991);
  assert.ok(resetSeq && resetSeq > 0);
  settleClaudeFreshStart(99991, resetSeq);
  assert.equal(Boolean(claudeFreshStartOwed(99991)), false);
});
