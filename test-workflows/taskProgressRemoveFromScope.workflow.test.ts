/**
 * "Remove from scope" on a paper's pop-up card in the side pane, and "Undo".
 * A paper added on its own leaves the context bar and comes back to its place;
 * one that came with a folder is excluded from the folder and included again.
 * The square keeps its place until the card closes.
 */
import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

const TITLES = [
  "Added on its own, not read",
  "Added on its own, read",
  "From the folder, read",
  "From the folder, not read",
  "Found by the agent",
];

describe("workflow: remove a paper from the scope on its card", function () {
  this.timeout(180000);
  const prefs: Array<[string, unknown]> = [
    ["extensions.zotero.llmforzotero.enableAgentMode", true],
    ["extensions.zotero.llmforzotero.lastUsedRuntimeMode", "agent"],
  ];
  const saved = new Map<string, unknown>();
  const fixtures: WorkflowTestFixture[] = [];
  let api: WorkflowTestApi;
  let win: any;
  let libraryID: number;
  let folder: Zotero.Collection;
  let panelId: string;
  let root: HTMLElement;
  let main: HTMLElement;

  async function until(check: () => boolean, message: () => string) {
    const deadline = Date.now() + 15000;
    while (!check() && Date.now() < deadline) {
      await Zotero.Promise.delay(25);
      api.flushTaskProgress();
    }
    assert.isTrue(check(), message());
  }

  const idOf = (index: number) => fixtures[index].parentItemId;
  const keyOf = (index: number) => `${libraryID}:${idOf(index)}`;
  const paperRef = (index: number) => ({
    libraryID,
    itemId: idOf(index),
    contextItemId: fixtures[index].pdfAttachmentId,
    title: TITLES[index],
  });
  const strip = () => root.querySelector("#llm-task-strip") as HTMLElement;
  const chip = () =>
    root.querySelector("#llm-shortcuts > .llm-task-chip") as HTMLElement;
  const squares = () =>
    Array.from(
      strip().querySelectorAll(".llm-task-map-square"),
    ) as HTMLButtonElement[];
  const order = () => squares().map((node) => node.dataset.key);
  const square = (index: number) =>
    squares().find((node) => node.dataset.key === keyOf(index))!;
  const card = () => strip().querySelector(".llm-task-map-tip") as HTMLElement;
  const end = () =>
    strip().querySelector(".llm-task-map-card-end") as HTMLElement;
  const action = () =>
    end().querySelector(".llm-task-map-card-scope") as HTMLButtonElement;
  const close = () =>
    (
      card().querySelector(".llm-task-map-card-close") as HTMLButtonElement
    ).click();
  const contexts = () => api.readTaskProgressComposerContexts({ panelId });

  async function open() {
    if (strip().hidden) {
      chip().click();
      await Zotero.Promise.delay(460); // it opens in motion
    }
    assert.isFalse(strip().hidden, "the block is open");
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    win = Zotero.getMainWindow();
    await api.reset();
    for (const [name, value] of prefs) {
      saved.set(name, Zotero.Prefs.get(name, true));
      Zotero.Prefs.set(name, value as never, true);
    }
    libraryID = Zotero.Libraries.userLibraryID;
    folder = new Zotero.Collection();
    (folder as { libraryID: number }).libraryID = libraryID;
    folder.name = `Remove from scope ${Date.now()}`;
    await folder.saveTx();
    for (const title of TITLES)
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title,
          pdfTitle: title,
          pages: [`${title}. Abstract. Drift over days.`],
        }),
      );
    for (const index of [2, 3]) {
      const item = Zotero.Items.get(idOf(index));
      item.addToCollection(folder.id);
      await item.saveTx();
    }
    const panel = await api.renderPanelForItem(idOf(0));
    panelId = panel.panelId;
    root = win.document.querySelector(
      `[data-workflow-panel-id="${panelId}"]`,
    ) as HTMLElement;
    const host = root.closest("[data-llm-workflow-test]") as HTMLElement;
    host.style.left = "0";
    host.style.width = "340px";
    host.style.height = "720px";
    host.style.zIndex = "99999";
    main = root.querySelector("#llm-main") as HTMLElement;
  });

  after(async function () {
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    await folder?.eraseTx().catch(() => undefined);
    for (const [name, value] of saved) {
      if (value === undefined) Zotero.Prefs.clear(name, true);
      else Zotero.Prefs.set(name, value as never, true);
    }
  });

  it("does not offer it for the paper a paper chat is about", async function () {
    if (main.dataset.conversationKind !== "paper")
      await api.togglePanelConversationMode(panelId);
    await until(
      () => main.dataset.conversationKind === "paper",
      () => "the panel shows the paper chat",
    );
    await api.setTaskProgressComposerContexts({
      panelId,
      paperContexts: [paperRef(1)],
    });
    await until(
      () => /2 in scope/.test(chip()?.textContent || ""),
      () => `the chip counts both papers: ${chip()?.outerHTML}`,
    );
    await open();
    square(0).click();
    assert.isFalse(card().hidden);
    assert.isTrue(end().hidden, "its own paper stays");
    square(1).click();
    assert.isFalse(end().hidden, "an added paper can go");
    close();
    await api.setTaskProgressComposerContexts({ panelId, paperContexts: [] });
  });

  it("keeps Undo in reach when the only paper is removed", async function () {
    if (main.dataset.conversationKind !== "global")
      await api.togglePanelConversationMode(panelId);
    await until(
      () => main.dataset.conversationKind === "global",
      () => "the panel shows Library chat",
    );
    await api.startNewPanelConversation(panelId, { allowReusedDraft: true });
    await api.setTaskProgressComposerContexts({
      panelId,
      paperContexts: [paperRef(0)],
    });
    await until(
      () => squares().length === 1 && (Boolean(chip()) || !strip().hidden),
      () => `one paper: ${order().join()}`,
    );
    await open();
    square(0).click();
    action().click();
    await until(
      () => action().textContent === "Undo",
      () => "removed",
    );
    await Zotero.Promise.delay(200);
    assert.deepEqual((await contexts()).paperItemIds, []);
    assert.isFalse(strip().hidden, "the block stays for Undo");
    action().click();
    await until(
      () => action().textContent === "Remove from scope",
      () => "back",
    );
    assert.deepEqual((await contexts()).paperItemIds, [idOf(0)]);
    action().click();
    await until(
      () => action().textContent === "Undo",
      () => "removed again",
    );
    close();
    assert.isTrue(strip().hidden, "with the card closed nothing is left");
  });

  it("takes a paper out, keeps its card open with Undo, and settles when the card closes", async function () {
    if (main.dataset.conversationKind !== "global")
      await api.togglePanelConversationMode(panelId);
    await until(
      () => main.dataset.conversationKind === "global",
      () => "the panel shows Library chat",
    );
    await api.startNewPanelConversation(panelId, { allowReusedDraft: true });
    const folderRef = {
      collectionId: folder.id,
      name: folder.name,
      libraryID,
    };
    const handle = await api.startTaskProgressReplay({
      panelId,
      historyTurns: 1,
      question: "Compare how these papers measure drift.",
      user: {
        paperContexts: [paperRef(0), paperRef(1)],
        selectedCollectionContexts: [folderRef],
      },
    });
    await api.setTaskProgressComposerContexts({
      panelId,
      paperContexts: [paperRef(0), paperRef(1)],
      collectionContexts: [folderRef],
    });
    const read = [1, 2, 4];
    await handle.emit({
      type: "paper_ledger_update",
      callId: "read",
      delta: {
        version: 1,
        callId: "read",
        runId: handle.runId,
        toolName: "library_retrieve",
        papers: read.map((index) => ({
          key: keyOf(index),
          libraryID,
          itemId: idOf(index),
          contextItemId: fixtures[index].pdfAttachmentId,
          title: TITLES[index],
          text: "pdf_text",
          state: "read",
        })),
        reads: read.map((index) => ({
          key: keyOf(index),
          callId: "read",
          toolName: "library_retrieve",
          granularity: "passage",
          method: "bm25",
          label: "Results",
          snippet: `${TITLES[index]} measures drift. ${"Cells change from day to day. ".repeat(6)}`,
        })),
      },
    } as any);
    handle.finish();
    await until(
      () => squares().length === 5 && (Boolean(chip()) || !strip().hidden),
      () => `five papers: ${order().join()}`,
    );
    await open();
    const start = order();
    assert.sameMembers(start, [0, 1, 2, 3, 4].map(keyOf));

    // A paper the agent found by itself was never in the scope.
    square(4).click();
    assert.isTrue(end().hidden, "nothing to remove for a found paper");

    // One added on its own, not read.
    square(0).click();
    assert.equal(action().textContent, "Remove from scope");
    {
      const box = card().getBoundingClientRect();
      const words = action().getBoundingClientRect();
      assert.closeTo(
        words.left + words.width / 2,
        box.left + box.width / 2,
        1.5,
        "centered",
      );
      assert.isAtMost(box.bottom - words.bottom, 14, "at the card's bottom");
    }
    const height = card().getBoundingClientRect().height;
    action().click();
    await until(
      () => action().textContent === "Undo",
      () => `the card offers Undo: ${end().outerHTML}`,
    );
    assert.include(end().textContent || "", "Removed from scope");
    assert.isFalse(card().hidden, "the card stays open");
    assert.closeTo(card().getBoundingClientRect().height, height, 1);
    assert.deepEqual((await contexts()).paperItemIds, [idOf(1)]);
    await until(
      () => /Not read 1/.test(strip().textContent || ""),
      () => `it is no longer counted: ${strip().textContent}`,
    );
    assert.deepEqual(order(), start, "its square keeps its place");
    assert.isTrue(square(0).hasAttribute("data-removed"));
    action().click();
    await until(
      () => action().textContent === "Remove from scope",
      () => "Undo offers the removal again",
    );
    assert.deepEqual(
      (await contexts()).paperItemIds,
      [idOf(0), idOf(1)],
      "back in its place",
    );
    assert.isFalse(square(0).hasAttribute("data-removed"));
    action().click();
    await until(
      () => action().textContent === "Undo",
      () => "removed again",
    );
    close();
    await until(
      () => !square(0),
      () => `an unread paper's square goes: ${order().join()}`,
    );

    // One from the folder, read. A second quick click changes nothing more.
    square(2).click();
    const placed = order();
    action().click();
    action().click();
    await until(
      () => action().textContent === "Undo",
      () => "the folder's paper is out",
    );
    assert.deepEqual((await contexts()).collections, [
      { collectionId: folder.id, excludedItemIds: [idOf(2)] },
    ]);
    assert.deepEqual(order(), placed, "it keeps its place too");
    close();
    await until(
      () => order().at(-1) === keyOf(2) || order().at(-2) === keyOf(2),
      () => `a read paper joins those outside the scope: ${order().join()}`,
    );
    assert.isTrue(square(2).hasAttribute("data-removed"), "faded");
    assert.equal(square(2).dataset.state, "read", "the answer used it");
    square(2).click();
    assert.equal(action().textContent, "Undo", "still there later");
    action().click();
    await until(
      () => action().textContent === "Remove from scope",
      () => "the folder's paper is back",
    );
    assert.deepEqual((await contexts()).collections, [
      { collectionId: folder.id, excludedItemIds: [] },
    ]);
    close();
  });

  it("handles one click once, also after the panel was drawn again", async function () {
    // Set up again on the same body, as a switch of item does.
    for (let pass = 0; pass < 2; pass++) {
      delete main.dataset.handlersInitialized;
      await api.exerciseDuplicatePanelSetup(panelId);
    }
    const service = (Components.classes as any)[
      "@mozilla.org/eventlistenerservice;1"
    ].getService(Components.interfaces.nsIEventListenerService);
    const counts = new Map<string, number>();
    for (let node: Element | null = main; node; node = node.parentElement)
      for (const { type } of service.getListenerInfoFor(node))
        if (/^llm-(task-progress|show-quoted)/.test(type))
          counts.set(type, (counts.get(type) || 0) + 1);
    assert.isAtLeast(counts.size, 6);
    for (const [type, count] of counts) assert.equal(count, 1, type);
  });
});
