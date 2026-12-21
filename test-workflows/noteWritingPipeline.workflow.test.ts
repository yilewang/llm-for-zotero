import "./hostSurfaceBootstrap";
import { assert } from "chai";
import { executePreparedNoteChange } from "../src/agent/tools/write/preparedNoteChange";
import { executeNoteCreation } from "../src/agent/services/noteCreation";
import {
  initAgentChangeJournal,
  listJournalActions,
} from "../src/agent/store/changeJournal";
import { canonicalNoteHtml, noteHtmlMatches } from "../src/utils/noteHtml";
import { renderRawNoteHtml } from "../src/services/notes/noteRendering";
import {
  persistVerifiedNoteHtml,
  verifyNativeNoteHtml,
} from "../src/services/notePersistence";

describe("workflow: verified note writing pipeline", function () {
  this.timeout(60000);
  it("creates once, appends once across retries, edits exactly, and preserves native evidence", async function () {
    await initAgentChangeJournal();
    const paper = new Zotero.Item("journalArticle");
    paper.libraryID = Zotero.Libraries.userLibraryID;
    paper.setField("title", "Note pipeline disposable source");
    await paper.saveTx();
    let note: Zotero.Item | undefined;
    try {
      const context = {
        runId: `note-pipeline-${paper.id}`,
        request: { conversationKey: paper.id, libraryID: paper.libraryID },
        item: paper,
      } as never;
      const html = renderRawNoteHtml(
        '# Reading note\n\nA "stable" readout.\n\n- First result\n\n---',
      );
      const first = await executeNoteCreation({
        context,
        libraryID: paper.libraryID,
        parentItemId: paper.id,
        html,
      });
      note = Zotero.Items.get(first.content.noteId);
      const repeated = await executeNoteCreation({
        context,
        libraryID: paper.libraryID,
        parentItemId: paper.id,
        html,
      });
      assert.equal(repeated.content.noteId, note.id);
      await paper.reload(["childItems"], true);
      assert.deepEqual(paper.getNotes(), [note.id]);
      const params = {
        context,
        note,
        mode: "append" as const,
        html: "<p>Appended once.</p>",
      };
      const appended = await executePreparedNoteChange(params);
      const retry = await executePreparedNoteChange(params);
      // The coordinator stamps the journal action id onto the content object.
      const actionIdOf = (output: { content: object }) =>
        (output.content as { actionId?: string }).actionId;
      assert.equal(actionIdOf(appended), actionIdOf(retry));
      await note.reload(["note"], true);
      assert.equal((note.getNote().match(/Appended once/g) || []).length, 1);
      const before = note.getNote();
      const edited = before.replace("Appended once.", "Edited once.");
      const result = await executePreparedNoteChange({
        context,
        note,
        mode: "edit",
        html: edited,
        expectedOriginalHtml: before,
      });
      await note.reload(["note"], true);
      assert.isTrue(noteHtmlMatches(note.getNote(), edited));
      assert.equal(result.content.noteVerification.matches, true);
      assert.equal(result.content.noteChange?.state, "applied");
      const [action] = await listJournalActions({
        actionId: actionIdOf(result),
      });
      assert.equal(action.status, "applied");
      assert.include(action.steps[0].forwardJson, "Edited once.");
      assert.equal(
        canonicalNoteHtml(note.getNote()),
        canonicalNoteHtml(edited),
      );
    } finally {
      if (note) await note.eraseTx();
      await paper.eraseTx();
    }
  });

  it("accepts the recorded editor normalization while native reload still rejects real loss", async function () {
    const note = new Zotero.Item("note");
    note.libraryID = Zotero.Libraries.userLibraryID;
    const html =
      "<h1>Reading note</h1><ul><li>A &quot;stable&quot; readout.</li></ul><hr/>";
    const normalized =
      '<div data-schema-version="9"><h1>Reading note</h1>\n<ul>\n<li>\nA "stable" readout.\n</li>\n</ul>\n<hr>\n</div>';
    const save = note.saveTx.bind(note);
    let writes = 0;
    try {
      // Replay the captured editor serialization at the real native save boundary.
      note.saveTx = async (...args) => {
        writes++;
        note.setNote(normalized);
        return save(...args);
      };
      await persistVerifiedNoteHtml(note, html);
      await note.reload(["note"], true);
      assert.equal(writes, 1);
      assert.isTrue(noteHtmlMatches(note.getNote(), html));
    } finally {
      note.saveTx = save;
      if (note.id) await note.eraseTx();
    }
  });

  it("verifies the editor's trimmed link without accepting changes to the link, word boundaries or literal text", async function () {
    const note = new Zotero.Item("note");
    note.libraryID = Zotero.Libraries.userLibraryID;
    // Recorded after Rewrite and Replace in the open Zotero editor. The
    // dropped space was inside a different paragraph's final link.
    const link =
      '<a href="https://example.org/fixture" rel="noopener noreferrer nofollow">';
    const stored =
      '<div data-schema-version="9"><p>Decoder validation fixture</p>\n' +
      `<p>${link}https://example.org/fixture</a></p>\n` +
      "<p>On day 14, the decoder was fitted again.</p>\n" +
      `<p><strong>${link}Study</a></strong></p>` +
      `<p>${link}Study </a>results</p><p><code>literal </code></p>` +
      '<p><span class="math">$x$ </span></p><p><i>fixed&nbsp;</i></p></div>';
    try {
      note.setNote(stored);
      await note.saveTx();
      const proposed = stored
        .replace("fixture</a>", "fixture </a>")
        .replace(">Study</a>", "> Study </a>");
      assert.isTrue((await verifyNativeNoteHtml(note, proposed)).matches);
      for (const [original, change] of [
        [
          'href="https://example.org/fixture"',
          'href="https://example.org/other"',
        ],
        ["fixture</a>", "other</a>"],
        ["Study </a>results", "Study</a>results"],
        ["day 14", "day 15"],
        ["literal ", "literal"],
        ["$x$ ", "$x$"],
        ["fixed&nbsp;", "fixed"],
      ]) {
        const changed = stored.replace(original, change);
        assert.isFalse(
          (await verifyNativeNoteHtml(note, changed)).matches,
          original,
        );
      }
    } finally {
      if (note.id) await note.eraseTx();
    }
  });
});
