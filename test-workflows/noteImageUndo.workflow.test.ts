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
import { noteHtmlMatches } from "../src/utils/noteHtml";

declare const Zotero: any;

/**
 * Zotero's note editor rewrites a picture that is not in its own stored form
 * as soon as the note is open: it fills in a missing size and puts a picture
 * of its own in a paragraph. A picture the agent adds must already be in that
 * form, or the rewrite reads as the user's edit and undo is refused.
 */
describe("workflow: undo of a picture the agent added to a note", function () {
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
        await note.reload(["note"], true);
        assert.isTrue(noteHtmlMatches(note.getNote(), original));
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
