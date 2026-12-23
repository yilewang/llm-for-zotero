import { assert } from "chai";
import { config, version } from "../package.json";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

// Zotero applies a plugin update inside the running app: the old shutdown
// runs, then the new startup runs in the same main windows. These tests stop
// and start the real plugin through AddonManager (the tests themselves run in
// the separate scaffold test plugin, so they keep running) and check that the
// windows end in the same state as after a fresh Zotero start.
describe("workflow: plugin in-place update", function () {
  this.timeout(90000);

  const STYLE_ID = `${config.addonRef}-styles`;
  const KATEX_STYLE_ID = `${config.addonRef}-katex-styles`;
  // The window shortcuts live in one keyset (keyboardShortcuts.ts); older
  // versions put a single key straight into Zotero's main keyset.
  const KEYSET_ID = `${config.addonRef}-shortcuts-keyset`;
  const LEGACY_KEY_ID = `${config.addonRef}-key-standalone`;
  const FTL_HREF = `${config.addonRef}-mainWindow.ftl`;
  const REOPEN_MARKER = "__llmForZoteroReopenStandalone";
  const SECTION_SELECTOR = "item-pane-custom-section.llm-dedicated-chat-pane";
  const OLD_SECTION_MARK = "data-update-test-old-section";

  function pluginGlobal(): any {
    return (Zotero as any)[config.addonInstance];
  }

  async function getPluginAddon(): Promise<any> {
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    ) as any;
    const addon = await AddonManager.getAddonByID(config.addonID);
    assert.isOk(addon, "the plugin is installed");
    return addon;
  }

  async function until(
    check: () => boolean,
    message: string,
    timeoutMs = 30000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (check()) return;
      } catch {
        // Not ready yet.
      }
      await Zotero.Promise.delay(50);
    }
    assert.fail(message);
  }

  function count(doc: Document, selector: string): number {
    return doc.querySelectorAll(selector).length;
  }

  function windowState(win: Window) {
    const doc = win.document;
    const link = (id: string) =>
      doc.getElementById(id) as HTMLLinkElement | null;
    return {
      styles: count(doc, `[id="${STYLE_ID}"]`),
      katexStyles: count(doc, `[id="${KATEX_STYLE_ID}"]`),
      keys: count(doc, `[id="${KEYSET_ID}"]`),
      legacyKeys: count(doc, `[id="${LEGACY_KEY_ID}"]`),
      ftlLinks: count(doc, `link[rel="localization"][href="${FTL_HREF}"]`),
      sections: count(doc, SECTION_SELECTOR),
      styleHref: link(STYLE_ID)?.href || "",
      katexHref: link(KATEX_STYLE_ID)?.href || "",
    };
  }

  function sheetRuleCount(win: Window, id: string): number {
    const link = win.document.getElementById(id) as HTMLLinkElement | null;
    return link?.sheet?.cssRules.length || 0;
  }

  /** Every stylesheet `sheet` imports, at any depth. */
  function importedSheets(sheet: CSSStyleSheet): CSSStyleSheet[] {
    return Array.from(sheet.cssRules).flatMap((rule) => {
      const imported = (rule as CSSImportRule).styleSheet;
      return imported ? [imported, ...importedSheets(imported)] : [];
    });
  }

  async function stopPlugin(addon: any): Promise<any> {
    const previous = pluginGlobal();
    await addon.disable();
    await until(() => !pluginGlobal(), "the plugin global is removed");
    return previous;
  }

  async function startPlugin(addon: any, previous: unknown): Promise<void> {
    await addon.enable();
    await until(
      () =>
        pluginGlobal() !== previous &&
        pluginGlobal()?.data?.initialized === true,
      "the restarted plugin finishes startup",
    );
  }

  function api(): WorkflowTestApi {
    const testApi = pluginGlobal()?.api?.workflowTest;
    assert.isOk(testApi, "workflow test API should be installed");
    return testApi as WorkflowTestApi;
  }

  // An old version's shutdown left its window DOM behind and, when it threw,
  // its addon object as well. The new startup must replace all of it.
  function leaveOldVersionBehind(): { staleHooksCalled: () => boolean } {
    let called = false;
    for (const win of Zotero.getMainWindows()) {
      const doc = win.document;
      const staleLink = (id: string, path: string) => {
        const link = doc.createElement("link") as HTMLLinkElement;
        link.id = id;
        link.rel = "stylesheet";
        link.type = "text/css";
        link.href = `chrome://${config.addonRef}/content/${path}`;
        doc.documentElement?.appendChild(link);
      };
      staleLink(STYLE_ID, "zoteroPane.css");
      staleLink(KATEX_STYLE_ID, "vendor/katex/katex.min.css");
      const keyset = doc.getElementById("mainKeyset");
      for (let i = 0; i < 2; i += 1) {
        const key = (doc as any).createXULElement("key");
        key.id = LEGACY_KEY_ID;
        keyset?.appendChild(key);
        const ownKeyset = (doc as any).createXULElement("keyset");
        ownKeyset.id = KEYSET_ID;
        doc.documentElement?.appendChild(ownKeyset);
      }
      const ftl = doc.createElementNS("http://www.w3.org/1999/xhtml", "link");
      ftl.setAttribute("rel", "localization");
      ftl.setAttribute("href", FTL_HREF);
      (doc.head || doc.documentElement)?.appendChild(ftl);
    }
    const noop = async () => {
      called = true;
    };
    (Zotero as any)[config.addonInstance] = {
      // Versions before this fix stored no version.
      data: { alive: true, initialized: true },
      hooks: {
        onStartup: noop,
        onShutdown: noop,
        onMainWindowLoad: noop,
        onMainWindowUnload: noop,
      },
    };
    return { staleHooksCalled: () => called };
  }

  let pluginAddon: any;

  before(async function () {
    pluginAddon = await getPluginAddon();
  });

  after(async function () {
    // Leave a working plugin for the workflow tests that follow. A fake
    // global left by a failed restart must not pass for the real plugin, so
    // require this version's own data and a live standalone-capable API.
    delete (Zotero as any)[REOPEN_MARKER];
    if (!pluginAddon.isActive) await pluginAddon.enable();
    await until(
      () =>
        pluginGlobal()?.data?.initialized === true &&
        pluginGlobal()?.data?.version === version &&
        pluginGlobal()?.data?.alive === true &&
        typeof pluginGlobal()?.hooks?.onShutdown === "function" &&
        Boolean(pluginGlobal()?.api?.workflowTest),
      "the real plugin is running again after the update tests",
    );
  });

  it("restarts into one fresh copy of its window DOM, replacing an old version's leftovers", async function () {
    const before = Zotero.getMainWindows().map(windowState);
    for (const state of before) {
      assert.deepInclude(state, {
        styles: 1,
        katexStyles: 1,
        keys: 1,
        legacyKeys: 0,
      });
    }

    // Zotero reuses an item pane section element whose paneID is registered
    // again, and that element keeps the old version's hooks and chat panel.
    for (const win of Zotero.getMainWindows()) {
      win.document
        .querySelectorAll(SECTION_SELECTOR)
        .forEach((node: Element) => node.setAttribute(OLD_SECTION_MARK, "1"));
    }

    for (const win of Zotero.getMainWindows()) {
      assert.isAtLeast(
        count(win.document, SECTION_SELECTOR),
        1,
        "the item pane has a section to clean up",
      );
    }

    const previous = await stopPlugin(pluginAddon);
    for (const win of Zotero.getMainWindows()) {
      assert.deepInclude(
        windowState(win),
        {
          styles: 0,
          katexStyles: 0,
          keys: 0,
          legacyKeys: 0,
          ftlLinks: 0,
          sections: 0,
        },
        "shutdown removes the plugin's window DOM",
      );
    }

    const stale = leaveOldVersionBehind();
    const staleObject = pluginGlobal();
    await startPlugin(pluginAddon, staleObject);

    assert.isFalse(
      stale.staleHooksCalled(),
      "bootstrap calls the new version's hooks, not the old object's",
    );
    assert.notStrictEqual(pluginGlobal(), previous);
    assert.equal(pluginGlobal().data.version, version);
    assert.isTrue(pluginGlobal().data.alive);

    for (const win of Zotero.getMainWindows()) {
      const state = windowState(win);
      const message = JSON.stringify(state);
      assert.equal(state.styles, 1, message);
      assert.equal(state.katexStyles, 1, message);
      assert.equal(state.keys, 1, message);
      assert.equal(state.legacyKeys, 0, message);
      assert.equal(state.ftlLinks, 1, message);
      assert.equal(
        count(win.document, `${SECTION_SELECTOR}[${OLD_SECTION_MARK}]`),
        0,
        `no item pane keeps the old section: ${message}`,
      );
      assert.include(state.styleHref, `?v=${version}`, message);
      assert.include(state.katexHref, `?v=${version}`, message);
      // A versioned chrome:// URL must still load, or the panel has no CSS.
      await until(
        () =>
          sheetRuleCount(win, STYLE_ID) > 0 &&
          sheetRuleCount(win, KATEX_STYLE_ID) > 0,
        `the versioned stylesheets load: ${message}`,
        10000,
      );
      // Gecko caches an imported sheet by its own URL, so a versioned main
      // sheet still gets the previous release's copy of an unversioned import.
      const imported = importedSheets(
        (win.document.getElementById(STYLE_ID) as HTMLLinkElement).sheet!,
      ).map((sheet) => sheet.href || "");
      assert.isAtLeast(imported.length, 2, "the picker and provider icons");
      for (const href of imported) assert.include(href, `?v=${version}`);
    }
    // Settings imports its sheet from markup, not through a link element.
    const settings = await (
      await Zotero.getMainWindow().fetch(
        `chrome://${config.addonRef}/content/preferences.xhtml`,
      )
    ).text();
    const settingsImports = settings.match(/@import[^;]+;/g) || [];
    assert.isNotEmpty(settingsImports);
    for (const rule of settingsImports) assert.include(rule, `?v=${version}`);
  });

  // Not covered here: a startup that finds an old version's section element
  // still in the item pane. Zotero builds those elements from its own section
  // registry, so a stand-in element would not exercise the real removal path.
  // The shutdown-side removal above is the tested half.

  // The chat's zoom keys and its close-menus-on-click listener sit on the
  // window document, once for all its panels. A window that stays open
  // through an update must get the new version's listeners, not keep the
  // old version's.
  it("keeps the chat's zoom keys working in a window that stays open through an update", async function () {
    const FONT_PREF = `${config.prefsPrefix}.panelFontScale`;
    const savedFontScale = Zotero.Prefs.get(FONT_PREF, true);
    const win = Zotero.getMainWindows()[0] as any;
    const fixture = await api().createPaperWithPdfFixture({
      title: "In-place Update Zoom Paper",
      pdfTitle: "In-place Update Zoom Paper PDF",
    });
    try {
      await openSidebarChat(win, fixture.parentItemId);
      const previous = await stopPlugin(pluginAddon);
      await startPlugin(pluginAddon, previous);

      const panel = await openSidebarChat(win, fixture.parentItemId);
      const scale = () => panel.style.getPropertyValue("--llm-font-scale");
      // The open Text size menu shows the size the key sets.
      (panel.querySelector("#llm-text-size") as HTMLButtonElement).click();
      const menuValue = () =>
        panel.querySelector(
          '#llm-text-size-menu [data-llm-composer-text-size-value="true"]',
        )?.textContent || "";
      await until(() => Boolean(menuValue()), "the Text size menu");
      const before = scale();
      const menuBefore = menuValue();
      const input = panel.querySelector("#llm-input") as HTMLElement;
      input.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "=",
          code: "Equal",
          metaKey: Boolean(Zotero.isMac),
          ctrlKey: !Zotero.isMac,
          bubbles: true,
          cancelable: true,
        }),
      );
      await until(
        () => Number(scale()) > Number(before),
        `the zoom key steps the text size after the update (was ${before})`,
        10000,
      );
      await until(
        () => menuValue() !== menuBefore,
        `the open menu shows the new size (was ${menuBefore})`,
        10000,
      );
      panel.ownerDocument.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    } finally {
      if (savedFontScale === undefined) Zotero.Prefs.clear(FONT_PREF, true);
      else Zotero.Prefs.set(FONT_PREF, savedFontScale, true);
      await api().cleanupFixture(fixture);
    }
  });

  /** The item pane's chat for `itemId`, shown and set up. */
  async function openSidebarChat(win: any, itemId: number) {
    win.Zotero_Tabs?.select?.("zotero-pane");
    await win.ZoteroPane.selectItem(itemId);
    const details = win.document.getElementById("zotero-item-details");
    let section: HTMLElement | null = null;
    await until(() => {
      section = details.querySelector(".llm-dedicated-chat-pane");
      return Boolean(section);
    }, "the chat section");
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        "chat" ||
      details.sidenav._collapsed
    ) {
      const button = Array.from(
        details.sidenav.querySelectorAll("[data-pane]"),
      ).find(
        (node: any) => node.getAttribute("data-pane") === section!.dataset.pane,
      ) as Element;
      button.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, button: 0 }),
      );
    }
    let panel: HTMLElement | null = null;
    await until(() => {
      panel = section!.querySelector("#llm-main") as HTMLElement | null;
      return Boolean(
        panel?.dataset.handlersInitialized &&
        panel.getBoundingClientRect().width > 0,
      );
    }, "the sidebar chat panel");
    return panel! as HTMLElement;
  }

  it("reopens the standalone window on the same paper after an update", async function () {
    const fixture = await api().createPaperWithPdfFixture({
      title: "In-place Update Reopen Paper",
      pdfTitle: "In-place Update Reopen Paper PDF",
    });
    try {
      await reopenCheck(fixture.parentItemId);
    } finally {
      await api().closeStandalone();
      await api().cleanupFixture(fixture);
    }
  });

  it("reopens the library chat after an update when no paper was open", async function () {
    await reopenCheck(null);
  });

  async function reopenCheck(paperItemID: number | null): Promise<void> {
    const before = paperItemID
      ? await api().openStandaloneForItem(paperItemID)
      : await api().openStandaloneForLibraryAfterRestart();
    assert.equal(before.activeTab, paperItemID ? "paper" : "open");
    const standalone = pluginGlobal().data.standaloneWindow as Window;
    assert.isOk(standalone && !standalone.closed, "standalone window is open");
    const mainCss = standalone.document.querySelector(
      'link[rel="stylesheet"][href*="zoteroPane.css"]',
    ) as HTMLLinkElement | null;
    assert.include(mainCss?.href || "", `?v=${version}`);
    assert.isAbove(mainCss?.sheet?.cssRules.length || 0, 0);

    // The bootstrap shutdown for an update; disable/enable below only
    // unloads and reloads the script, as Zotero does between the two calls.
    const previous = pluginGlobal();
    await previous.hooks.onShutdown({ isUpgrade: true });
    assert.deepEqual(
      (Zotero as any)[REOPEN_MARKER],
      { initialItemID: paperItemID },
      "shutdown records the open chat",
    );
    await until(() => standalone.closed, "shutdown closes the window");
    await stopPlugin(pluginAddon);
    await startPlugin(pluginAddon, previous);

    await until(() => {
      const win = pluginGlobal().data.standaloneWindow as Window | undefined;
      return Boolean(win && !win.closed);
    }, "the new version reopens the standalone window");
    assert.isUndefined(
      (Zotero as any)[REOPEN_MARKER],
      "the reopen marker is cleared",
    );
    // Clicking the tab that is already active reads the window's state.
    const after = await api().clickStandaloneTab(
      paperItemID ? "paper" : "open",
    );
    assert.equal(after.activeTab, before.activeTab, "same chat kind");
    assert.equal(
      after.conversationKey,
      before.conversationKey,
      "the same chat comes back",
    );
    await api().closeStandalone();
  }
});
