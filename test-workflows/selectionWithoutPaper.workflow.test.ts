import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * Selecting a file the plugin cannot read, or one of the plugin's own sync
 * items, used to leave the library panel stuck on a refusal ("Restoring this conversation…")
 * forever: the panel's host counted the file as its paper while the chat it
 * mounted had none, so the ownership fence refused every mount. A standalone
 * one now opens Library chat, like a standalone note, and a child one opens
 * its parent paper's chat.
 */
describe("workflow: selections without a paper open a chat", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let win: any;
  let paper: WorkflowTestFixture;
  const itemIds: number[] = [];
  const tempPaths: string[] = [];
  const layoutPref = "extensions.zotero.llmforzotero.sidebarLayout";
  let originalLayout: unknown;

  const details = () => win.document.getElementById("zotero-item-details");
  const section = () =>
    details()?.querySelector(".llm-dedicated-chat-pane") as Element | null;
  const panel = () =>
    section()?.querySelector("#llm-main") as HTMLElement | null;
  const describePanel = () => {
    const root = panel();
    return JSON.stringify({
      itemId: root?.dataset.itemId,
      kind: root?.dataset.conversationKind,
      basePaperItemId: root?.dataset.basePaperItemId,
      ownershipBlocked: root?.dataset.ownershipBlocked,
      chat: root?.querySelector("#llm-chat-box")?.textContent?.slice(0, 80),
    });
  };

  async function until(check: () => boolean, message: string) {
    const deadline = Date.now() + 10000;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
    assert.isTrue(check(), `${message}; panel=${describePanel()}`);
  }

  async function openChatPane() {
    const d = details();
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        "chat" ||
      d.sidenav._collapsed
    ) {
      const paneID = (section() as HTMLElement | null)?.dataset.pane;
      const button = Array.from(d.sidenav.querySelectorAll("[data-pane]")).find(
        (node: any) => node.getAttribute("data-pane") === paneID,
      ) as Element | undefined;
      assert.isOk(button, "chat rail icon exists");
      button!.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
      );
    }
    await until(
      () =>
        !d.sidenav._collapsed &&
        (panel()?.getBoundingClientRect().height || 0) > 0 &&
        Boolean(panel()?.dataset.handlersInitialized),
      "chat pane is open",
    );
  }

  const isUsable = () =>
    Boolean(panel()?.dataset.handlersInitialized) &&
    !panel()?.dataset.ownershipBlocked &&
    !panel()?.hasAttribute("inert");

  async function select(itemId: number) {
    await win.ZoteroPane.selectItem(itemId);
    await openChatPane();
  }

  async function expectLibraryChat(itemId: number, label: string) {
    await select(itemId);
    await until(
      () => isUsable() && panel()?.dataset.conversationKind === "global",
      `${label} opens Library chat`,
    );
  }

  async function expectPaperChat(paperId: number, label: string) {
    await until(
      () =>
        isUsable() &&
        panel()?.dataset.conversationKind === "paper" &&
        panel()?.dataset.basePaperItemId === `${paperId}`,
      `${label} opens the paper's chat`,
    );
  }

  async function importFile(input: {
    title: string;
    filename: string;
    contentType: string;
    parentItemID?: number;
  }): Promise<number> {
    const path = PathUtils.join(
      Zotero.getTempDirectory().path,
      `${Date.now()}-${input.filename}`,
    );
    await IOUtils.write(path, new TextEncoder().encode("not readable"));
    tempPaths.push(path);
    const item = await Zotero.Attachments.importFromFile({
      file: path,
      title: input.title,
      contentType: input.contentType,
      ...(input.parentItemID ? { parentItemID: input.parentItemID } : {}),
    } as Parameters<typeof Zotero.Attachments.importFromFile>[0]);
    itemIds.push(item.id);
    return item.id;
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    originalLayout = Zotero.Prefs.get(layoutPref, true);
    Zotero.Prefs.set(layoutPref, "independent", true);
    win = Zotero.getMainWindow();
    paper = await api.createPaperWithPdfFixture({
      title: "Selection without paper",
    });
  });

  after(async function () {
    for (const id of itemIds.reverse()) {
      const item = Zotero.Items.get(id);
      if (item) await Zotero.Items.trashTx([id]);
    }
    for (const path of tempPaths) {
      await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => undefined);
    }
    await api.cleanupFixture(paper);
    await api.reset();
    if (originalLayout === undefined) Zotero.Prefs.clear(layoutPref, true);
    else Zotero.Prefs.set(layoutPref, originalLayout as string, true);
  });

  it("a standalone file the plugin cannot read opens Library chat, and a paper selected next opens its own chat", async function () {
    const zipId = await importFile({
      title: "Standalone archive",
      filename: "archive.zip",
      contentType: "application/zip",
    });
    await select(paper.parentItemId);
    await expectPaperChat(paper.parentItemId, "the paper");

    await expectLibraryChat(zipId, "a standalone zip");

    await select(paper.parentItemId);
    await expectPaperChat(paper.parentItemId, "the paper selected next");
  });

  it("a child file the plugin cannot read opens its parent paper's chat", async function () {
    const childZipId = await importFile({
      title: "Supplementary archive",
      filename: "supplement.zip",
      contentType: "application/zip",
      parentItemID: paper.parentItemId,
    });
    await select(childZipId);
    await expectPaperChat(paper.parentItemId, "a child zip");
  });

  it("the plugin's own sync items open Library chat", async function () {
    const dataFileId = await importFile({
      title: "[LLM for Zotero] Sync data – Workflow",
      filename: "sync-data.zip",
      contentType: "application/zip",
    });
    const picturesParent = new Zotero.Item("document");
    picturesParent.libraryID = Zotero.Libraries.userLibraryID;
    picturesParent.setField("title", "[LLM for Zotero] Chat files – Workflow");
    const picturesParentId = Number(await picturesParent.saveTx());
    itemIds.push(picturesParentId);
    const pictureId = await importFile({
      title: `[LLM for Zotero] Chat file ${"a".repeat(64)}`,
      filename: "picture.png",
      contentType: "image/png",
      parentItemID: picturesParentId,
    });

    await expectLibraryChat(dataFileId, "a sync data file");
    await expectLibraryChat(picturesParentId, "a chat-files item");
    await expectLibraryChat(pictureId, "a chat picture");
  });
});
