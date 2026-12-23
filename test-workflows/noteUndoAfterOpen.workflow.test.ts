import "./hostSurfaceBootstrap";
import { assert } from "chai";
import { finalizeDocumentNoteHtml } from "../src/agent/documents/actions";
import { revertActions } from "../src/agent/services/changeReverter";
import { ZoteroGateway } from "../src/agent/services/zoteroGateway";
import {
  initAgentChangeJournal,
  listJournalActions,
} from "../src/agent/store/changeJournal";
import { sha256Bytes } from "../src/agent/store/journalRecoveryBlobStore";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { editorNoteHtml, noteHtmlMatches } from "../src/utils/noteHtml";

declare const Zotero: any;

/**
 * Zotero's note editor rewrites content that is not in its own stored form as
 * soon as the note is open: it sizes pictures, puts table cells and bare text
 * in paragraphs, and drops the markup it has no place for. What the agent
 * adds must already be in that form, or the rewrite reads as another change:
 * the write is reported as failed and its undo is refused.
 */
describe("workflow: what the agent adds to a note is in the editor's form", function () {
  this.timeout(60000);

  const original = "<p>User text.</p>";
  let api: WorkflowTestApi;
  let fixture: Awaited<ReturnType<WorkflowTestApi["createItemNoteFixture"]>>;
  let note: any;
  let created: any;
  let pictures = 0;
  const files: string[] = [];

  before(function () {
    return initAgentChangeJournal();
  });

  beforeEach(async function () {
    api = Zotero.LLMForZotero.api.workflowTest;
    await api.reset();
    created = undefined;
    fixture = await api.createItemNoteFixture({
      title: "Picture undo parent",
      pdfTitle: "Picture undo source",
      noteHtml: original,
    });
    note = Zotero.Items.get(fixture.noteItemId);
  });

  afterEach(async function () {
    await api.reset();
    if (created) await created.eraseTx();
    await api.cleanupFixture(fixture);
    for (const file of files.splice(0))
      await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
  });

  /** A picture no other test shows, since Zotero caches decoded pictures. */
  async function picture(): Promise<{ url: string; bytes: Uint8Array }> {
    pictures += 1;
    const win = Zotero.getMainWindow() as any;
    const canvas = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    );
    canvas.width = 60 + pictures;
    canvas.height = 40;
    const paint = canvas.getContext("2d");
    paint.fillStyle = `rgb(${pictures * 9}, 90, 160)`;
    paint.fillRect(0, 0, canvas.width, canvas.height);
    const bytes = Uint8Array.from(
      win.atob(canvas.toDataURL("image/png").split(",")[1]),
      (c: string) => c.charCodeAt(0),
    );
    const file = (globalThis as any).PathUtils.join(
      Zotero.getTempDirectory().path,
      `note-image-undo-${Date.now()}-${pictures}.png`,
    );
    await (globalThis as any).IOUtils.write(file, bytes);
    files.push(file);
    return { url: Zotero.File.pathToFileURI(file), bytes };
  }

  /** Show the note in Zotero's editor until its picture has been drawn. */
  async function open(target: any): Promise<any> {
    await api.renderPanelForItem(target.id);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const editor = Zotero.Notes._editorInstances.find(
        (entry: any) => entry.itemID === target.id,
      );
      const images = [
        ...(editor?._iframeWindow?.document.querySelectorAll(
          ".regular-image img",
        ) || []),
      ] as any[];
      const wanted = (target.getNote().match(/<img\b/g) || []).length;
      if (
        editor?._iframeWindow?.wrappedJSObject?.getDataSync &&
        images.length === wanted &&
        images.every((image) => image.complete && image.naturalWidth)
      ) {
        // The editor saves what it changed on its own right after the draw.
        await Zotero.Promise.delay(700);
        await target.reload(["note"], true);
        return editor;
      }
      await Zotero.Promise.delay(50);
    }
    throw new Error("The note editor did not draw the picture");
  }

  function contextFor(what: string): any {
    return {
      request: {
        conversationKey: fixture.parentItemId,
        mode: "agent",
        libraryID: note.libraryID,
        userText: "Add the figure",
        activeItemId: note.id,
      },
      runId: `picture-undo:${what}:${note.key}`,
      item: note,
      modelName: "workflow",
      currentAnswerText: "",
    };
  }

  async function write(args: Record<string, unknown>, context: any) {
    const tool = Zotero.LLMForZotero.api.agent.getToolDefinition("note_write");
    const input = tool.validate(args);
    assert.isTrue(input.ok, JSON.stringify(input));
    await tool.planInvocation(input.value, context);
    return tool.execute(input.value, context);
  }

  async function undo(context: any) {
    const actions = await listJournalActions({ runId: context.runId });
    assert.lengthOf(actions, 1);
    assert.equal(actions[0].status, "applied");
    return revertActions({
      actions,
      zoteroGateway: new ZoteroGateway(),
      context,
    });
  }

  function assertFullyUndone(outcome: Awaited<ReturnType<typeof undo>>) {
    assert.deepEqual(outcome.residuals, []);
    assert.equal(outcome.partiallyReverted, 0);
    assert.equal(outcome.reverted, 1);
  }

  /** A picture stored with the note, as when the user pastes one. */
  async function embed(bytes: Uint8Array): Promise<any> {
    return Zotero.Attachments.importEmbeddedImage({
      blob: new (Zotero.getMainWindow() as any).Blob([bytes], {
        type: "image/png",
      }),
      parentItemID: note.id,
    });
  }

  /** The user types a word at the end of the open note, and it is saved. */
  async function editByHand(target: any) {
    const html = target.getNote();
    const at = html.lastIndexOf("</p>");
    target.setNote(`${html.slice(0, at)} Mine.${html.slice(at)}`);
    await target.saveTx();
  }

  const placements: Array<[string, (url: string, second: string) => string]> = [
    ["inside a sentence", (url) => `See ![Figure](${url}) here.`],
    ["on its own line", (url) => `Added.\n\n![Figure](${url})\n\nAfter.`],
    ["above its caption", (url) => `![Figure](${url})\n*Figure 1. Caption*`],
    ["in a list item", (url) => `- One\n- ![Figure](${url})`],
    ["beside another", (a, b) => `![Figure](${a})\n\n![Figure](${b})`],
  ];

  for (const [placement, content] of placements)
    for (const when of ["before", "after"] as const)
      it(`undoes an added picture ${placement} when the note is opened ${when} the change`, async function () {
        const [first, second] = [await picture(), await picture()];
        const context = contextFor(`${placement}:${when}`);
        if (when === "before") await open(note);
        const result = await write(
          {
            mode: "append",
            targetNoteId: note.id,
            content: content(first.url, second.url),
          },
          context,
        );
        assert.equal(result.content.status, "appended");
        await open(note);
        assert.match(note.getNote(), /data-attachment-key=/);
        const outcome = await undo(context);
        assert.deepEqual(outcome.conflicts, [], note.getNote());
        assertFullyUndone(outcome);
        await note.reload(["note"], true);
        assert.isTrue(noteHtmlMatches(note.getNote(), original));
      });

  it("removes the picture file when the undone note is closed", async function () {
    const context = contextFor("closed");
    // Kept by the undo: one the note shows, and one it no longer uses.
    const shown = await embed((await picture()).bytes);
    const unused = await embed((await picture()).bytes);
    note.setNote(
      `${original}<p><img data-attachment-key="${shown.key}" width="61" height="40"></p>`,
    );
    await note.saveTx();
    await write(
      {
        mode: "append",
        targetNoteId: note.id,
        content: `![Figure](${(await picture()).url})`,
      },
      context,
    );
    assert.lengthOf(note.getAttachments(true), 3);
    assertFullyUndone(await undo(context));
    assert.sameMembers(note.getAttachments(true), [shown.id, unused.id]);
  });

  it("leaves the picture file to Zotero while the undone note is open", async function () {
    const context = contextFor("still-open");
    await write(
      {
        mode: "append",
        targetNoteId: note.id,
        content: `![Figure](${(await picture()).url})`,
      },
      context,
    );
    await open(note);
    assertFullyUndone(await undo(context));
    // The user can still bring the picture back with the editor's own undo.
    assert.lengthOf(note.getAttachments(true), 1);
    await api.renderPanelForItem(fixture.parentItemId);
    for (const editor of [...Zotero.Notes._editorInstances])
      if (editor.itemID === note.id) await editor.uninit();
    assert.lengthOf(note.getAttachments(true), 0);
  });

  it("says what is left when the picture file cannot be removed", async function () {
    const context = contextFor("stuck");
    await write(
      {
        mode: "append",
        targetNoteId: note.id,
        content: `![Figure](${(await picture()).url})`,
      },
      context,
    );
    const [added] = Zotero.Items.get(note.getAttachments(true));
    added.eraseTx = async () => {
      throw new Error("The file is locked");
    };
    try {
      const outcome = await undo(context);
      assert.equal(outcome.partiallyReverted, 1);
      assert.include(outcome.residuals[0].reason, "The file is locked");
    } finally {
      delete added.eraseTx;
    }
    await note.reload(["note"], true);
    assert.isTrue(noteHtmlMatches(note.getNote(), original));
  });

  const contents: Array<[string, string]> = [
    ["a table", "Added.\n\n| A | B |\n|---|:-:|\n| **a** | $x$ |\n| | b |"],
    ["a table in a quote", "> | A | B |\n> |---|---|\n> | 1 | 2 |"],
    ["a code block", "Added.\n\n```js\nlet a = 1;\n\nlet b = 2;\n```"],
    ["a nested list", "1. One\n   - Two\n   - Three\n2. Four"],
    ["a list item with code", "- One\n  ```\n  code\n  ```"],
    ["a checklist", "- [ ] To do\n- [x] Done"],
    ["struck text", "Some ~~old~~ new *text*."],
    [
      "nested formatting",
      "# Title with `code` and **bold**\n\nSee [**bold link**](https://example.org), **bold `code` after**, ***both*** and *a **b** c*, `a  b`, **$x$**, cafe\u0301.",
    ],
    ["a heading with an equation", "## The value of $x$ here\n\nText."],
    ["raw HTML", "Added.\n\n<div>In a div</div>\n\n<b>bold</b><br> next"],
  ];

  for (const [what, content] of contents)
    for (const when of ["before", "after"] as const)
      it(`adds and undoes ${what} when the note is opened ${when} the change`, async function () {
        const context = contextFor(`${what}:${when}`);
        if (when === "before") await open(note);
        const result = await write(
          { mode: "append", targetNoteId: note.id, content },
          context,
        );
        assert.equal(result.content.status, "appended", note.getNote());
        await open(note);
        const outcome = await undo(context);
        assert.deepEqual(outcome.conflicts, [], note.getNote());
        await note.reload(["note"], true);
        assert.isTrue(noteHtmlMatches(note.getNote(), original));
      });

  it("keeps a hand edit made after a table was added", async function () {
    const context = contextFor("table-hand-edit");
    await write(
      { mode: "append", targetNoteId: note.id, content: contents[0][1] },
      context,
    );
    await open(note);
    await editByHand(note);
    const outcome = await undo(context);
    assert.lengthOf(outcome.conflicts, 1);
    await note.reload(["note"], true);
    assert.include(note.getNote(), "Mine.");
    assert.include(note.getNote(), "<table>");
  });

  // The structures the editor rewrites, as stored by the editor itself.
  const structures = [
    '<h2>The value of <span class="math">$x$</span> here</h2><p>t</p>',
    '<h3><span class="math">$x$</span> first</h3>',
    "bare <strong>b</strong> text<p>para</p>tail",
    "<div>a<p>b</p>c</div>",
    '<div class="x"><div>in</div>ner</div>',
    "<blockquote>a<p>b</p></blockquote><blockquote></blockquote>",
    "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>",
    "<table><tr><td><p>a</p><p>b</p></td><td>a<p>b</p></td><td><ul><li>x</li></ul></td><td></td></tr></table>",
    "<ul><li>a<p>b</p></li><li><p>c</p>d</li><li></li></ul>",
    '<pre class="lang-js"><code>a &lt; b\n  c</code></pre>',
    "<section><p>s</p></section><figure><p>x</p><figcaption>c</figcaption></figure>",
    "<p>a <b>b</b> <i>i</i> <s>s</s><br> next</p>",
    '<p><a href="https://example.org"><b>b</b></a> <i>a <b>b <code>c  d</code> e</b></i> <kbd>k</kbd> <mark>m</mark></p>',
    '<p class="x"><span style="color: red; font-weight: bold">r</span> <u>u</u> x<sup>2</sup></p>',
    "<pre>\n\n  a\n    b</pre>",
  ];

  it("knows the form the editor stores", async function () {
    await open(note);
    for (const html of structures) {
      note.setNote(`<div data-schema-version="9"><p>S</p>${html}</div>`);
      await note.saveTx();
      await Zotero.Promise.delay(1200);
      await note.reload(["note"], true);
      const stored = note.getNote();
      assert.isTrue(
        noteHtmlMatches(
          stored,
          `<div data-schema-version="9"><p>S</p>${html}</div>`,
        ),
        `${html}\n${stored}`,
      );
      assert.equal(editorNoteHtml(stored), stored);
    }
  });

  it("keeps a hand edit made after the picture was added", async function () {
    const context = contextFor("hand-edit");
    await write(
      {
        mode: "append",
        targetNoteId: note.id,
        content: `Added.\n\n![Figure](${(await picture()).url})`,
      },
      context,
    );
    await open(note);
    await editByHand(note);
    const outcome = await undo(context);
    assert.lengthOf(outcome.conflicts, 1);
    await note.reload(["note"], true);
    assert.include(note.getNote(), "Mine.");
    assert.include(note.getNote(), "data-attachment-key");
  });

  for (const edited of [false, true])
    it(
      edited
        ? "keeps a created note the user edited"
        : "undoes a created note with a picture after it was opened",
      async function () {
        const context = contextFor(`create:${edited}`);
        const result = await write(
          {
            mode: "create",
            target: "item",
            targetItemId: fixture.parentItemId,
            content: `# Figures\n\nIntro.\n\n![Figure](${(await picture()).url})\n\nAfter.`,
          },
          context,
        );
        created = Zotero.Items.get(result.content.noteId);
        await open(created);
        if (edited) await editByHand(created);
        const outcome = await undo(context);
        assert.lengthOf(outcome.conflicts, edited ? 1 : 0, created.getNote());
        if (!edited) assertFullyUndone(outcome);
        assert.equal(Boolean(created.deleted), !edited);
      },
    );

  it("stores a document's figures as the editor keeps them", async function () {
    const { bytes } = await picture();
    const { html, warnings } = await finalizeDocumentNoteHtml(
      {
        visibleHtml: "<h1>Document</h1><p>Body.</p>",
        assets: [
          {
            assetId: "figure-1",
            caption: "Figure 1. Caption",
            mimeType: "image/png",
            durablePath: files[files.length - 1],
            contentHash: `sha256:${await sha256Bytes(bytes)}`,
            byteLength: bytes.length,
          },
        ],
      } as any,
      { noteId: note.id },
    );
    assert.deepEqual(warnings, []);
    note.setNote(html);
    await note.saveTx();
    await open(note);
    assert.isTrue(noteHtmlMatches(note.getNote(), html), note.getNote());
  });
});
