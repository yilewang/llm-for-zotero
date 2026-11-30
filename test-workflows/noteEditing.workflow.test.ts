import { assert } from "chai";
import { isConversationKeyForKind } from "../src/shared/conversationKeySpace";
import type { ConversationSystem } from "../src/shared/types";
import type {
  WorkflowTestApi,
  WorkflowTestDiagnostics,
  WorkflowTestNoteFixture,
  WorkflowTestStandaloneNoteFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * An open note has no chat of its own. It behaves as a PDF tab does: a child
 * note shows its paper's chats and a standalone note its library's, with the
 * usual Paper chat | Library chat switch and history. The note rides along
 * as a removable chip (a child note's paper chat also carries its PDF), the
 * agent edits that note, and a selection in it becomes an "Editing" chip.
 */

const PREF_PREFIX = "extensions.zotero.llmforzotero";

async function withPrefs<T>(
  prefs: Record<string, unknown>,
  task: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, unknown>();
  for (const [key, value] of Object.entries(prefs)) {
    const fullKey = `${PREF_PREFIX}.${key}`;
    previous.set(fullKey, Zotero.Prefs.get(fullKey, true));
    Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
  }
  try {
    return await task();
  } finally {
    for (const [fullKey, value] of previous) {
      if (value === undefined) {
        Zotero.Prefs.clear?.(fullKey, true);
      } else {
        Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
      }
    }
  }
}

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

function assertDualRuntimeControls(
  diagnostics: Pick<WorkflowTestDiagnostics, "runtimeMenuEntries">,
  activeSystem?: "codex" | "claude_code",
): void {
  const visible = diagnostics.runtimeMenuEntries.filter(
    (toggle) => toggle.visible,
  );
  assert.deepEqual(
    visible.map((toggle) => toggle.system),
    ["codex", "claude_code"],
  );
  assert.deepEqual(
    visible.filter((toggle) => toggle.active).map((toggle) => toggle.system),
    activeSystem ? [activeSystem] : [],
  );
  assert.isTrue(
    visible.every((toggle) => !toggle.disabled),
    "the runtime switch is settled before the next interaction",
  );
}

async function diagnosticsMessage(
  api: WorkflowTestApi,
  panelId?: string,
): Promise<string> {
  const diagnostics = await api.getDiagnostics(panelId);
  return JSON.stringify(
    {
      activeItemId: diagnostics.activeItemId,
      conversationKey: diagnostics.conversationKey,
      conversationKind: diagnostics.conversationKind,
      conversationSystem: diagnostics.conversationSystem,
      openNoteId: diagnostics.openNoteId,
      contextSnapshot: diagnostics.contextSnapshot,
      composerPaperContextKeys: diagnostics.composerPaperContextKeys,
      selectedContextLabels: diagnostics.selectedContextLabels,
      lastSend: diagnostics.lastSend
        ? {
            question: diagnostics.lastSend.question,
            conversationKey: diagnostics.lastSend.conversationKey,
            selectedTexts: diagnostics.lastSend.selectedTexts,
            selectedTextSources: diagnostics.lastSend.selectedTextSources,
            contextSource: diagnostics.lastSend.contextSource,
          }
        : null,
    },
    null,
    2,
  );
}

type Send = Awaited<ReturnType<WorkflowTestApi["ask"]>>;

/** The texts a send carried from one source. */
function textsFrom(send: Send, source: string): string[] {
  return (send.selectedTexts || []).filter(
    (_text, index) => send.selectedTextSources?.[index] === source,
  );
}

/** The send carried the whole open note as its chip. */
function assertCarriesNote(send: Send, noteItemId: number, noteText: string) {
  const index = (send.selectedTextSources || []).indexOf("note");
  assert.isAtLeast(index, 0, JSON.stringify(send.selectedTextSources));
  assert.equal(send.selectedTextNoteContexts?.[index]?.noteItemId, noteItemId);
  assert.include(send.selectedTexts?.[index] || "", noteText);
}

function assertKey(
  system: ConversationSystem,
  kind: "global" | "paper",
  key: number | undefined,
) {
  assert.isTrue(
    isConversationKeyForKind(system, kind, key || 0),
    `expected ${key} to be a ${system} ${kind} key`,
  );
}

function panelBody(panelId: string): HTMLElement {
  const win = Zotero.getMainWindow() as any;
  return win.document.querySelector(
    `[data-workflow-panel-id='${panelId}']`,
  ) as HTMLElement;
}

describe("workflow: an open note joins the chats beside it", function () {
  this.timeout(60000);

  let api: WorkflowTestApi;
  let fixture:
    | WorkflowTestNoteFixture
    | WorkflowTestStandaloneNoteFixture
    | null = null;

  beforeEach(async function () {
    api = getWorkflowTestApi();
    await api.reset();
  });

  afterEach(async function () {
    if (fixture) {
      await api.cleanupFixture(fixture);
      fixture = null;
    }
    await api.reset();
  });

  it("a child note opens its paper's chat carrying the note and the paper", async function () {
    const selectedSentence =
      "Stable subspaces remain readable while dynamic components drift.";
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Note Parent Paper",
      pdfTitle: "Workflow Note Parent PDF",
      noteHtml: `<p>${selectedSentence}</p><p>Additional note detail.</p>`,
    });
    fixture = itemNote;

    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    const opened = await api.getDiagnostics(panel.panelId);
    const message = await diagnosticsMessage(api, panel.panelId);
    assert.equal(opened.conversationKind, "paper", message);
    assertKey("upstream", "paper", opened.conversationKey);
    assert.equal(opened.openNoteId, itemNote.noteItemId, message);
    assert.include(
      opened.selectedContextLabels,
      `Note ${itemNote.noteItemId}`,
      message,
    );
    assert.isTrue(opened.historyNewVisible, message);
    assert.isTrue(opened.historyToggleVisible, message);

    await api.selectNoteEditorText(panel.panelId, selectedSentence);
    const send = await api.ask(panel.panelId, "Rewrite the selected sentence");

    assert.deepEqual(textsFrom(send, "note-edit"), [selectedSentence]);
    const editing = (send.selectedTextSources || []).indexOf("note-edit");
    assert.equal(
      send.selectedTextNoteContexts?.[editing]?.noteItemId,
      itemNote.noteItemId,
    );
    assert.equal(send.selectedTextNoteContexts?.[editing]?.noteKind, "item");
    assert.equal(
      send.selectedTextNoteContexts?.[editing]?.parentItemId,
      itemNote.parentItemId,
    );
    assertCarriesNote(send, itemNote.noteItemId, "Additional note detail.");
    assert.equal(
      send.contextSource?.paperContext?.contextItemId,
      itemNote.pdfAttachmentId,
      await diagnosticsMessage(api, panel.panelId),
    );
    assertKey("upstream", "paper", send.conversationKey);
  });

  it("a child note's chat switches to Library chat and keeps carrying the note", async function () {
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Note Library Switch",
      pdfTitle: "Workflow Note Library Switch PDF",
      noteHtml: "<p>Library chat reads this note too.</p>",
    });
    fixture = itemNote;

    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    const library = await api.togglePanelConversationMode(panel.panelId);
    assert.equal(
      library.conversationKind,
      "global",
      await diagnosticsMessage(api, panel.panelId),
    );
    assertKey("upstream", "global", library.conversationKey);

    const deadline = Date.now() + 10000;
    let diagnostics = await api.getDiagnostics(panel.panelId);
    while (diagnostics.openNoteId !== itemNote.noteItemId) {
      if (Date.now() > deadline) break;
      await Zotero.Promise.delay(100);
      diagnostics = await api.getDiagnostics(panel.panelId);
    }
    assert.equal(
      diagnostics.openNoteId,
      itemNote.noteItemId,
      await diagnosticsMessage(api, panel.panelId),
    );
    const send = await api.ask(panel.panelId, "What does my note say?");
    assertCarriesNote(
      send,
      itemNote.noteItemId,
      "Library chat reads this note too.",
    );
    assert.notOk(send.contextSource?.paperContext);

    const back = await api.togglePanelConversationMode(panel.panelId);
    assert.equal(back.conversationKind, "paper");
  });

  it("a standalone note opens Library chat, where Paper chat has no paper", async function () {
    const selectedSentence =
      "Standalone notes should not borrow a paper unless the user adds one.";
    const standalone = await api.createStandaloneNoteFixture({
      noteHtml: `<p>${selectedSentence}</p>`,
    });
    fixture = standalone;

    const panel = await api.renderPanelForItem(standalone.noteItemId);
    const opened = await api.getDiagnostics(panel.panelId);
    const message = await diagnosticsMessage(api, panel.panelId);
    assert.equal(opened.conversationKind, "global", message);
    assertKey("upstream", "global", opened.conversationKey);
    assert.equal(opened.openNoteId, standalone.noteItemId, message);

    // Paper chat has no paper to open: the panel stays in Library chat.
    (
      panelBody(panel.panelId).querySelector(
        ".llm-header-mode-tab[data-tab='paper']",
      ) as HTMLElement
    ).click();
    await Zotero.Promise.delay(500);
    assert.equal(
      (await api.getDiagnostics(panel.panelId)).conversationKind,
      "global",
      await diagnosticsMessage(api, panel.panelId),
    );

    await api.selectNoteEditorText(panel.panelId, selectedSentence);
    const send = await api.ask(panel.panelId, "Rewrite this note sentence");
    assert.deepEqual(textsFrom(send, "note-edit"), [selectedSentence]);
    const editing = (send.selectedTextSources || []).indexOf("note-edit");
    assert.equal(
      send.selectedTextNoteContexts?.[editing]?.noteKind,
      "standalone",
    );
    assertCarriesNote(send, standalone.noteItemId, selectedSentence);
    assert.notOk(send.contextSource?.paperContext);
    assertKey("upstream", "global", send.conversationKey);
  });

  it("the note's chip and its paper's chip can each be removed, and stay removed", async function () {
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Removable Note Parent",
      pdfTitle: "Workflow Removable Note PDF",
      noteHtml: "<p>Removable note body.</p>",
    });
    fixture = itemNote;

    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    const body = panelBody(panel.panelId);
    const paperKey = `${itemNote.parentItemId}:`;
    const hasPaper = async () =>
      (
        (await api.getDiagnostics(panel.panelId)).composerPaperContextKeys || []
      ).some((key) => key.startsWith(paperKey));
    assert.isTrue(await hasPaper(), "the paper is attached");

    const paperRemove = body.querySelector(
      ".llm-paper-context-chip[data-auto-loaded='true'] .llm-paper-context-clear",
    ) as HTMLElement | null;
    assert.ok(paperRemove, "the paper chip has a remove button");
    paperRemove!.click();
    await Zotero.Promise.delay(200);
    assert.isFalse(await hasPaper(), "the removed paper leaves the composer");

    (
      body.querySelector(
        ".llm-note-context-chip .llm-selected-context-clear",
      ) as HTMLElement
    ).click();
    // The note tracker's safety-net check runs every two seconds.
    await Zotero.Promise.delay(3000);
    const after = await api.getDiagnostics(panel.panelId);
    assert.notInclude(
      after.selectedContextLabels,
      `Note ${itemNote.noteItemId}`,
    );
    assert.isFalse(await hasPaper(), "the paper stays removed");
    assert.notOk(after.openNoteId, "a removed note is out of the turn");

    const send = await api.ask(panel.panelId, "Answer without either");
    assert.notInclude(send.selectedTextSources || [], "note");
    assert.notOk(send.contextSource?.paperContext);
  });

  it("attaches the open note even when the composer holds the most text chips", async function () {
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Full Composer Parent",
      pdfTitle: "Workflow Full Composer PDF",
      noteHtml: "<p>The note still rides along.</p>",
    });
    fixture = itemNote;

    const paperPanel = await api.renderPanelForItem(itemNote.parentItemId);
    await api.seedPanelTextContexts(
      paperPanel.panelId,
      ["one", "two", "three", "four", "five"].map(
        (word) => `Reader passage ${word}.`,
      ),
    );
    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    const opened = await api.getDiagnostics(panel.panelId);
    assert.equal(
      opened.openNoteId,
      itemNote.noteItemId,
      await diagnosticsMessage(api, panel.panelId),
    );
    const send = await api.ask(panel.panelId, "What does my note say?");
    assertCarriesNote(send, itemNote.noteItemId, "The note still rides along.");
    assert.lengthOf(textsFrom(send, "pdf"), 5);
  });

  for (const kind of ["standalone", "item"] as const) {
    it(`new and deleted chats beside an open ${kind} note keep carrying it`, async function () {
      const created =
        kind === "standalone"
          ? await api.createStandaloneNoteFixture({
              noteHtml: "<p>Conversation navigation sentence.</p>",
            })
          : await api.createItemNoteFixture({
              title: "Note navigation parent",
              pdfTitle: "Note navigation PDF",
              noteHtml: "<p>Conversation navigation sentence.</p>",
            });
      fixture = created;
      const panel = await api.renderPanelForItem(created.noteItemId);
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Original note question",
        "Original answer",
      );
      const before = await api.getDiagnostics(panel.panelId);
      const fresh = await api.startNewPanelConversation(panel.panelId);
      assert.notEqual(fresh.conversationKey, before.conversationKey);
      await api.seedPanelStoredTurn(
        panel.panelId,
        "Temporary note question",
        "Temporary answer",
      );
      await api.clickPanelDelete(panel.panelId);
      const deleted = await api.getDiagnostics(panel.panelId);
      assert.notEqual(deleted.conversationKey, fresh.conversationKey);

      const deadline = Date.now() + 10000;
      let diagnostics = deleted;
      while (diagnostics.openNoteId !== created.noteItemId) {
        if (Date.now() > deadline) break;
        await Zotero.Promise.delay(100);
        diagnostics = await api.getDiagnostics(panel.panelId);
      }
      const send = await api.ask(
        panel.panelId,
        "Explain this note after navigation",
      );
      assertCarriesNote(
        send,
        created.noteItemId,
        "Conversation navigation sentence.",
      );
    });
  }

  it("routes a child note's sends through each runtime's paper chat", async function () {
    const selectedSentence = "Runtime-specific note chats must stay isolated.";
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Runtime Note Parent",
      pdfTitle: "Workflow Runtime Note PDF",
      noteHtml: `<p>${selectedSentence}</p>`,
    });
    fixture = itemNote;

    for (const system of ["upstream", "codex", "claude_code"] as const) {
      await api.reset();
      await withPrefs(
        {
          enableCodexAppServerMode: true,
          enableClaudeCodeMode: true,
          conversationSystem: system,
        },
        async () => {
          const panel = await api.renderPanelForItem(itemNote.noteItemId);
          await api.selectNoteEditorText(panel.panelId, selectedSentence);
          const send = await api.ask(
            panel.panelId,
            `Route this note through ${system}`,
          );
          const diagnostics = await api.getDiagnostics(panel.panelId);
          assert.equal(
            diagnostics.conversationKind,
            "paper",
            await diagnosticsMessage(api, panel.panelId),
          );
          assert.equal(diagnostics.conversationSystem, system);
          assertKey(system, "paper", diagnostics.conversationKey);
          assertKey(system, "paper", send.conversationKey);
          assert.deepEqual(textsFrom(send, "note-edit"), [selectedSentence]);
          assertCarriesNote(send, itemNote.noteItemId, selectedSentence);
        },
      );
    }
  });

  it("keeps the note selection across runtime switches", async function () {
    const selectedSentence =
      "Mode switches must not leave note selection rendering on the old key.";
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Switched Runtime Parent",
      pdfTitle: "Workflow Switched Runtime PDF",
      noteHtml: `<p>${selectedSentence}</p>`,
    });
    fixture = itemNote;

    await withPrefs(
      {
        enableCodexAppServerMode: true,
        enableClaudeCodeMode: true,
        conversationSystem: "upstream",
      },
      async () => {
        const panel = await api.renderPanelForItem(itemNote.noteItemId);
        const initial = await api.getDiagnostics(panel.panelId);
        assert.equal(initial.conversationSystem, "upstream");
        assertDualRuntimeControls(initial);

        const codex = await api.togglePanelRuntime(panel.panelId, "codex");
        assert.equal(codex.conversationSystem, "codex");
        assert.equal(codex.panelConversationKey, codex.conversationKey);
        assertKey("codex", "paper", codex.conversationKey);
        assertDualRuntimeControls(codex, "codex");

        const claude = await api.togglePanelRuntime(
          panel.panelId,
          "claude_code",
        );
        assert.equal(claude.conversationSystem, "claude_code");
        assertKey("claude_code", "paper", claude.conversationKey);
        assertDualRuntimeControls(claude, "claude_code");

        await api.selectNoteEditorText(panel.panelId, selectedSentence);
        const selected = await api.getDiagnostics(panel.panelId);
        assert.include(
          selected.selectedContextLabels,
          "Editing",
          await diagnosticsMessage(api, panel.panelId),
        );
      },
    );
  });

  it("the window opened for a standalone note shows Library chat with the note", async function () {
    const standalone = await api.createStandaloneNoteFixture({
      noteHtml: "<p>Standalone note window.</p>",
    });
    fixture = standalone;
    const opened = await api.openStandaloneForItem(standalone.noteItemId);
    try {
      assert.equal(opened.paperTabText, "Paper chat");
      assert.equal(opened.conversationKind, "global");
      assertKey("upstream", "global", opened.conversationKey);
      assert.include(
        opened.selectedContextLabels,
        `Note ${standalone.noteItemId}`,
        "the window carries the note it was opened from",
      );
    } finally {
      await api.closeStandalone();
    }
  });

  it("the window opened for a child note shows its paper chat and the note in every runtime", async function () {
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Standalone Runtime Parent",
      pdfTitle: "Workflow Standalone Runtime PDF",
      noteHtml: "<p>Standalone window routing must follow its toolbar.</p>",
    });
    fixture = itemNote;

    await withPrefs(
      {
        enableCodexAppServerMode: true,
        enableClaudeCodeMode: true,
        conversationSystem: "upstream",
      },
      async () => {
        const initial = await api.openStandaloneForItem(itemNote.noteItemId);
        try {
          assert.equal(initial.conversationSystem, "upstream");
          assert.equal(initial.paperTabText, "Paper chat");
          assertKey("upstream", "paper", initial.conversationKey);
          assert.include(
            initial.selectedContextLabels,
            `Note ${itemNote.noteItemId}`,
            "the window carries the note it was opened from",
          );
          assertDualRuntimeControls(initial);

          const codex = await api.toggleStandaloneRuntime("codex");
          assert.equal(codex.conversationSystem, "codex");
          assertKey("codex", "paper", codex.conversationKey);
          assertDualRuntimeControls(codex, "codex");

          const claude = await api.toggleStandaloneRuntime("claude_code");
          assert.equal(claude.conversationSystem, "claude_code");
          assertKey("claude_code", "paper", claude.conversationKey);
          assertDualRuntimeControls(claude, "claude_code");
        } finally {
          await api.closeStandalone();
        }
      },
    );
  });

  it("clears only the transient note-edit selection", async function () {
    const selectedSentence = "This selected sentence is transient.";
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Clear Note Parent",
      pdfTitle: "Workflow Clear Note PDF",
      noteHtml: `<p>${selectedSentence}</p><p>Persistent note body.</p>`,
    });
    fixture = itemNote;

    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    await api.selectNoteEditorText(panel.panelId, selectedSentence);
    await api.selectNoteEditorText(panel.panelId, "");
    const send = await api.ask(panel.panelId, "Use the note without selection");

    assert.deepEqual(textsFrom(send, "note-edit"), []);
    assertCarriesNote(send, itemNote.noteItemId, "Persistent note body.");
    assert.equal(
      send.contextSource?.paperContext?.itemId,
      itemNote.parentItemId,
      await diagnosticsMessage(api, panel.panelId),
    );
  });

  it("a selection handed over from the note goes with its message", async function () {
    const selectedSentence = "Handed note selections go with one message.";
    const itemNote = await api.createItemNoteFixture({
      title: "Workflow Handed Note Parent",
      pdfTitle: "Workflow Handed Note PDF",
      noteHtml: `<p>${selectedSentence}</p><p>Persistent note body.</p>`,
    });
    fixture = itemNote;

    const panel = await api.renderPanelForItem(itemNote.noteItemId);
    await api.selectNoteEditorText(panel.panelId, selectedSentence);
    assert.include(
      (await api.getDiagnostics(panel.panelId)).selectedContextLabels,
      "Editing",
    );

    const firstSend = await api.ask(panel.panelId, "Rewrite selected text");
    assert.deepEqual(textsFrom(firstSend, "note-edit"), [selectedSentence]);
    const afterFirstSend = await api.getDiagnostics(panel.panelId);
    assert.notInclude(
      afterFirstSend.selectedContextLabels,
      "Editing",
      await diagnosticsMessage(api, panel.panelId),
    );
    assert.include(
      afterFirstSend.selectedContextLabels,
      `Note ${itemNote.noteItemId}`,
      "the open note's own chip stays",
    );

    const followUpSend = await api.ask(panel.panelId, "Try again");
    assert.deepEqual(textsFrom(followUpSend, "note-edit"), []);
    assertCarriesNote(followUpSend, itemNote.noteItemId, selectedSentence);
  });
});
