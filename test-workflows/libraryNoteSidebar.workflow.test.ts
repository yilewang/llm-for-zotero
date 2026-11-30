import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestNoteFixture,
  WorkflowTestStandaloneNoteFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { getReaderContextPanelForTab } from "../src/modules/contextPanel/readerPopupPanelRouting";

/**
 * A note selected in the library tab keeps Zotero's right pane: the chat
 * waits behind it with its conversation, the plugin icon is greyed out, and
 * selecting a paper again shows the chat as it was. A note's own tab keeps
 * the chat sidebar as before.
 */
describe("workflow: a library note keeps the sidebar", function () {
  this.timeout(90000);
  let api: WorkflowTestApi;
  let win: any;
  let paper: WorkflowTestNoteFixture;
  let standalone: WorkflowTestStandaloneNoteFixture;
  const layoutPref = "extensions.zotero.llmforzotero.sidebarLayout";
  let originalLayout: unknown;

  async function until(check: () => boolean, message: string) {
    const deadline = Date.now() + 10000;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(50);
    assert.isTrue(check(), `${message}; ${JSON.stringify(describeState())}`);
  }

  function shown(node: Element | null | undefined): boolean {
    if (!node?.isConnected) return false;
    const rect = node.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      win.getComputedStyle(node).visibility === "visible"
    );
  }

  const root = () => win.document.documentElement as Element;
  const details = () => win.document.getElementById("zotero-item-details");
  const noteEditor = () => win.document.getElementById("zotero-note-editor");
  const chat = () =>
    details().querySelector(
      ".llm-dedicated-chat-pane #llm-main",
    ) as HTMLElement | null;

  function railIcon(): any {
    const paneID = details().querySelector(".llm-dedicated-chat-pane")?.dataset
      .pane;
    return Array.from(details().sidenav.querySelectorAll("[data-pane]")).find(
      (node: any) => node.getAttribute("data-pane") === paneID,
    );
  }

  function describeState() {
    return {
      tab: win.Zotero_Tabs.selectedID,
      paneView: root().getAttribute("data-llm-pane-view"),
      noteView: root().hasAttribute("data-llm-library-note-view"),
      viewType: win.document
        .getElementById("zotero-item-pane")
        ?.getAttribute("view-type"),
      noteShown: shown(noteEditor()),
      chatShown: shown(chat()),
      collapsed: details().sidenav._collapsed,
      iconDisabled: railIcon()?.hasAttribute("disabled"),
    };
  }

  async function clickIcon() {
    railIcon().dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
    );
    await Zotero.Promise.delay(300);
  }

  async function openChatOnPaper() {
    await win.ZoteroPane.selectItem(paper.parentItemId);
    await until(
      () =>
        win.document
          .getElementById("zotero-item-pane")
          ?.getAttribute("view-type") === "item",
      "the paper shows",
    );
    if (!shown(chat()) || details().sidenav._collapsed) await clickIcon();
    await until(() => shown(chat()), "the chat shows on the paper");
    return chat()!.dataset.itemId;
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    originalLayout = Zotero.Prefs.get(layoutPref, true);
    win = Zotero.getMainWindow();
    win.Zotero_Tabs.select("zotero-pane");
    paper = await api.createItemNoteFixture({
      title: "Library note sidebar paper",
      pdfTitle: "Library note sidebar paper",
      noteHtml: "<h1>Child note</h1><p>Notes about the paper.</p>",
    });
    standalone = await api.createStandaloneNoteFixture({
      noteHtml: "<h1>Standalone note</h1><p>An idea of my own.</p>",
    });
  });

  after(async function () {
    win.Zotero_Tabs.select("zotero-pane");
    if (paper) await api.cleanupFixture(paper);
    if (standalone) await api.cleanupFixture(standalone);
    await api.reset();
    if (originalLayout === undefined) Zotero.Prefs.clear(layoutPref, true);
    else Zotero.Prefs.set(layoutPref, originalLayout as string, true);
  });

  for (const layout of ["independent", "stacked"] as const) {
    it(`shows a selected note over an open chat, then the same chat again on the paper (${layout})`, async function () {
      Zotero.Prefs.set(layoutPref, layout, true);
      const conversation = await openChatOnPaper();
      const paneView = root().getAttribute("data-llm-pane-view");
      for (const [kind, noteId] of [
        ["standalone", standalone.noteItemId],
        ["child", paper.noteItemId],
      ] as const) {
        await win.ZoteroPane.selectItem(noteId);
        await until(
          () => shown(noteEditor()) && !shown(chat()),
          `the ${kind} note shows instead of the chat`,
        );
        assert.isTrue(root().hasAttribute("data-llm-library-note-view"));
        assert.equal(
          root().getAttribute("data-llm-pane-view"),
          paneView,
          "the chat keeps its view behind the note",
        );
        assert.isTrue(
          railIcon().hasAttribute("disabled"),
          "the plugin icon is greyed out",
        );
        assert.equal(
          railIcon().getAttribute("data-l10n-id"),
          "llm-panel-sidenav-note-tooltip",
          "the icon's hint points to the writing popup",
        );
        await clickIcon();
        assert.isTrue(
          shown(noteEditor()) && !shown(chat()),
          `a click on the greyed icon leaves the ${kind} note`,
        );
        assert.isFalse(details().sidenav._collapsed, "the pane stays open");
      }
      await win.ZoteroPane.selectItem(paper.parentItemId);
      await until(() => shown(chat()), "the chat is back on the paper");
      assert.equal(chat()!.dataset.itemId, conversation, "same conversation");
      assert.isFalse(root().hasAttribute("data-llm-library-note-view"));
      assert.isFalse(railIcon().hasAttribute("disabled"));
      assert.equal(
        railIcon().getAttribute("data-l10n-id"),
        "llm-panel-sidenav-tooltip",
      );
    });
  }

  it("keeps the chat sidebar in a note's own tab", async function () {
    Zotero.Prefs.set(layoutPref, "independent", true);
    await win.ZoteroPane.selectItem(standalone.noteItemId);
    await until(() => shown(noteEditor()), "the note shows in the library");
    await (Zotero as any).Notes.open(paper.noteItemId, undefined, {
      openInWindow: false,
    });
    try {
      // The note tab's own item pane, as reader tabs have.
      const tabDetails = (): any =>
        getReaderContextPanelForTab(win.document, win.Zotero_Tabs.selectedID);
      const tabIcon = (): any => {
        const paneID = tabDetails()?.querySelector(".llm-dedicated-chat-pane")
          ?.dataset.pane;
        return Array.from(
          tabDetails()?.sidenav?.querySelectorAll("[data-pane]") || [],
        ).find((node: any) => node.getAttribute("data-pane") === paneID);
      };
      await until(
        () =>
          win.Zotero_Tabs.selectedID !== "zotero-pane" && Boolean(tabIcon()),
        "the note tab's pane has the plugin icon",
      );
      assert.isFalse(root().hasAttribute("data-llm-library-note-view"));
      assert.isFalse(
        tabIcon().hasAttribute("disabled"),
        "the icon is live in the note tab",
      );
      const chatShown = () =>
        shown(
          tabDetails()?.querySelector(".llm-dedicated-chat-pane #llm-main"),
        );
      if (!chatShown() || tabDetails().sidenav._collapsed)
        tabIcon().dispatchEvent(
          new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
        );
      await until(chatShown, "the note tab shows the chat sidebar");

      // As in a PDF tab: the paper's chat, a live Paper | Library switch,
      // and the open note carried as a chip.
      const chatRoot = (): HTMLElement =>
        tabDetails()?.querySelector(".llm-dedicated-chat-pane #llm-main");
      assert.equal(chatRoot().dataset.conversationKind, "paper");
      assert.equal(
        Number(chatRoot().dataset.basePaperItemId),
        paper.parentItemId,
      );
      const modeTabs = Array.from(
        chatRoot().querySelectorAll(".llm-header-mode-tab"),
      ) as HTMLButtonElement[];
      assert.isAbove(modeTabs.length, 0, "the mode switch is shown");
      assert.isTrue(
        modeTabs.every((tab) => !tab.disabled),
        "both chats can be picked",
      );
      await until(
        () =>
          Boolean(
            chatRoot().querySelector(
              `.llm-note-context-chip[data-note-id='${paper.noteItemId}']`,
            ),
          ),
        "the open note is attached to the chat",
      );
    } finally {
      win.Zotero_Tabs.close(win.Zotero_Tabs.selectedID);
      win.Zotero_Tabs.select("zotero-pane");
    }
  });
});
