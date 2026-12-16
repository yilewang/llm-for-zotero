/**
 * With the Independent sidebar layout, the item pane reopens on the view the
 * user left it on: a chat left open shows again after the plugin starts
 * (as at a Zotero start) and in a newly opened reader tab, and a chat the
 * user closed stays closed, showing Zotero's own item details.
 *
 * The plugin is stopped and started through AddonManager, the way Zotero
 * runs its startup; the tests run in the separate scaffold test plugin.
 */
import { assert } from "chai";
import { config } from "../package.json";
import { getReaderContextPanelForTab } from "../src/modules/contextPanel/readerPopupPanelRouting";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const ChromeUtils: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero";
const LAYOUT_PREF = `${PREF_PREFIX}.sidebarLayout`;
const VIEW_PREF = `${PREF_PREFIX}.sidebarChatViewOpen`;

describe("workflow: Independent chat reopens", function () {
  this.timeout(120_000);

  let win: any;
  let addon: any;
  const fixtures: WorkflowTestFixture[] = [];
  const readerTabs: string[] = [];
  const savedPrefs = new Map<string, unknown>();

  function pluginGlobal(): any {
    return (Zotero as any)[config.addonInstance];
  }

  function api(): WorkflowTestApi {
    return pluginGlobal().api.workflowTest as WorkflowTestApi;
  }

  async function until(
    check: () => boolean,
    label: string,
    timeout = 15_000,
  ): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (check()) return;
      } catch {
        // Not ready yet.
      }
      await Zotero.Promise.delay(50);
    }
    assert.fail(`Timed out waiting for ${label}`);
  }

  async function restartPlugin(): Promise<void> {
    const previous = pluginGlobal();
    await addon.disable();
    await until(() => !pluginGlobal(), "the plugin stops");
    await addon.enable();
    await until(
      () =>
        pluginGlobal() !== previous &&
        pluginGlobal()?.data?.initialized === true,
      "the plugin starts again",
    );
  }

  // An ordinary Zotero launch can show only the library item count until
  // the user selects a paper. A plugin restart with a paper selected misses it.
  async function clearSelectionAndRestart(open: boolean): Promise<void> {
    assert.equal(Zotero.Prefs.get(VIEW_PREF, true), open);
    win.ZoteroPane.itemsView.selection.clearSelection();
    await until(
      () => view() === "details" && !win.ZoteroPane.getSelectedItems().length,
      "the empty library shows its item count",
    );
    await restartPlugin();
    await until(
      () => view() === "details",
      "the empty library still shows its item count after launch",
    );
    assert.equal(Zotero.Prefs.get(VIEW_PREF, true), open);
  }

  function libraryDetails(): any {
    return Array.from(win.document.querySelectorAll("item-details")).find(
      (node: any) =>
        node.tabType === "library" && node.getBoundingClientRect().width > 0,
    );
  }

  function view(): string | null {
    return win.document.documentElement.getAttribute("data-llm-pane-view");
  }

  /** The chat panel in `details` takes space on screen. */
  function chatShown(details: any): boolean {
    const rect = details
      ?.querySelector(".llm-dedicated-chat-pane #llm-main")
      ?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  }

  function clickRailIcon(details: any): void {
    const section = details.querySelector(".llm-dedicated-chat-pane");
    const button = Array.from(
      details.sidenav.querySelectorAll("[data-pane]"),
    ).find(
      (node: any) => node.getAttribute("data-pane") === section.dataset.pane,
    ) as Element;
    button.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
    );
  }

  async function selectPaper(index: number): Promise<any> {
    win.Zotero_Tabs.select("zotero-pane");
    await win.ZoteroPane.selectItem(fixtures[index].parentItemId);
    let details: any = null;
    await until(() => {
      details = libraryDetails();
      return Boolean(details?.querySelector(".llm-dedicated-chat-pane"));
    }, "the library item pane with the chat section");
    return details;
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    win = Zotero.getMainWindow();
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    addon = await AddonManager.getAddonByID(config.addonID);
    await api().reset();
    for (const key of [LAYOUT_PREF, VIEW_PREF]) {
      savedPrefs.set(key, Zotero.Prefs.get(key, true));
    }
    Zotero.Prefs.clear(VIEW_PREF, true);
    Zotero.Prefs.set(LAYOUT_PREF, "independent", true);
    for (const index of [1, 2]) {
      fixtures.push(
        await api().createPaperWithPdfFixture({
          title: `Independent reopen paper ${index}`,
          pdfTitle: `Independent reopen PDF ${index}`,
        }),
      );
    }
  });

  after(async function () {
    for (const tabID of readerTabs) win.Zotero_Tabs.close(tabID);
    win.Zotero_Tabs.select("zotero-pane");
    if (!addon.isActive) await addon.enable();
    await until(
      () => pluginGlobal()?.data?.initialized === true,
      "the plugin runs after the tests",
    );
    await api().reset();
    for (const fixture of fixtures) await api().cleanupFixture(fixture);
    for (const [key, value] of savedPrefs) {
      if (value === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, value as never, true);
    }
  });

  it("shows the chat again after a start when it was left open", async function () {
    let details = await selectPaper(0);
    // Switching from Stacked can show chat without a saved rail choice.
    // Exercise an actual open click even if another workflow left it showing.
    if (view() === "chat" && !details.sidenav._collapsed) {
      clickRailIcon(details);
      await until(() => view() === "details", "the rail starts closed");
    }
    clickRailIcon(details);
    assert.isTrue(
      Zotero.Prefs.get(VIEW_PREF, true),
      "the open choice was saved",
    );
    await until(
      () => view() === "chat" && chatShown(details),
      "the chat opens from the rail icon",
    );

    await restartPlugin();
    details = await selectPaper(1);
    await until(
      () => view() === "chat" && chatShown(details),
      "the chat shows after a restart with a paper selected",
    );
    await clearSelectionAndRestart(true);
    details = await selectPaper(1);
    await until(
      () => view() === "chat" && chatShown(details),
      `the chat shows after the start (view ${view()})`,
    );

    // A reader tab opened now starts on the chat too.
    const reader = await Zotero.Reader.open(fixtures[0].pdfAttachmentId);
    readerTabs.push(reader.tabID);
    await reader._initPromise;
    await reader._waitForReader();
    win.Zotero_Tabs.select(reader.tabID);
    await until(() => {
      const readerDetails = getReaderContextPanelForTab(
        win.document,
        reader.tabID,
      );
      return view() === "chat" && chatShown(readerDetails);
    }, "the new reader tab shows the chat");
  });

  it("keeps Zotero's item details after a start when the chat was closed", async function () {
    let details = await selectPaper(0);
    if (view() !== "chat" || details.sidenav._collapsed) clickRailIcon(details);
    await until(
      () => view() === "chat" && chatShown(details),
      "the chat opens",
    );
    clickRailIcon(details);
    await until(() => view() === "details", "the chat closes");

    await restartPlugin();
    details = await selectPaper(1);
    await Zotero.Promise.delay(500);
    assert.equal(
      view(),
      "details",
      "a closed chat stays closed with a paper selected",
    );
    assert.isFalse(chatShown(details));
    await clearSelectionAndRestart(false);
    details = await selectPaper(1);
    await Zotero.Promise.delay(500);
    assert.equal(view(), "details", "the item details show after the start");
    assert.isFalse(chatShown(details), "the chat stays closed");
  });
});
