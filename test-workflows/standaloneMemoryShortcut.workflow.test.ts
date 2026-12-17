import { assert } from "chai";
import { config } from "../package.json";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { isMemoryEnabled, setMemoryEnabled } from "../src/utils/memoryFiles";

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

async function until(
  check: () => boolean,
  message: string,
  timeoutMs = 20000,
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

function preferencesWindows(): Window[] {
  const components = (globalThis as any).Components;
  const mediator = components.classes[
    "@mozilla.org/appshell/window-mediator;1"
  ].getService(components.interfaces.nsIWindowMediator);
  const windows: Window[] = [];
  const enumerator = mediator.getEnumerator("zotero:pref");
  while (enumerator.hasMoreElements()) windows.push(enumerator.getNext());
  return windows;
}

async function closePreferences(): Promise<void> {
  for (const win of preferencesWindows()) win.close();
  await until(
    () => preferencesWindows().length === 0,
    "preferences windows close",
  );
}

describe("workflow: sidebar Memory shortcut", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;
  let memoryWasOn = true;

  function standaloneDoc(): Document {
    const win = (Zotero as any).LLMForZotero?.data?.standaloneWindow as
      | Window
      | undefined;
    assert.isOk(win && !win.closed, "standalone window is open");
    return win!.document;
  }
  const memoryRow = () =>
    standaloneDoc().querySelector(
      '.llm-standalone-nav-row[data-sidebar-action="memory"]',
    ) as HTMLButtonElement | null;
  const status = () =>
    memoryRow()?.querySelector(".llm-standalone-nav-status") as HTMLElement;

  before(async function () {
    memoryWasOn = isMemoryEnabled();
    // Only the pref matters here: the window reads it when it opens.
    setMemoryEnabled(true);
    api = getWorkflowTestApi();
    await api.reset();
    await closePreferences();
    fixture = await api.createPaperWithPdfFixture({
      title: "Workflow Memory Shortcut Paper",
      pdfTitle: "Workflow Memory Shortcut PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    await until(() => Boolean(memoryRow()), "the Memory row renders");
  });

  after(async function () {
    setMemoryEnabled(memoryWasOn);
    await closePreferences();
    await api.closeStandalone();
    if (fixture) await api.cleanupFixture(fixture);
    fixture = null;
    await api.reset();
  });

  it("sits under Skills and shows whether memory is on", async function () {
    const actions = Array.from(
      standaloneDoc().querySelectorAll(
        ".llm-standalone-primary-nav [data-sidebar-action]",
      ),
    ).map((node) => (node as HTMLElement).dataset.sidebarAction);
    assert.deepEqual(actions, [
      "new-chat",
      "search-history",
      "skills",
      "memory",
    ]);

    await until(() => status().dataset.state === "on", "status shows On");
    assert.equal(status().textContent, "On");
    assert.equal(memoryRow()!.getAttribute("aria-label"), "Memory (On)");
  });

  it("opens Preferences on Customization, scrolled to the ringed Memory card", async function () {
    memoryRow()!.click();
    let prefs: Window | undefined;
    await until(() => {
      prefs = preferencesWindows()[0];
      return Boolean(
        prefs?.document?.querySelector(
          `#${config.addonRef}-memory-root .llm-memory-card`,
        ),
      );
    }, "Preferences opens with the Memory card rendered");
    const doc = prefs!.document;
    const panel = doc.querySelector(
      '[data-pref-panel="customization"]',
    ) as HTMLElement;
    assert.equal(panel.style.display, "flex", "Customization is the tab shown");
    assert.isOk(
      doc.querySelector(".llm-memory-head > .llm-memory-icon"),
      "the card's title carries the row's brain icon",
    );
    const root = doc.getElementById(`${config.addonRef}-memory-root`)!;
    await until(
      () => root.getAttribute("data-pref-highlight") === "true",
      "the Memory card is ringed",
    );
    // Its top edge lands just below the pinned tab bar, neither under it
    // nor far down the pane.
    const tabBar = doc.getElementById(`${config.addonRef}-pref-tab-bar`)!;
    await until(() => {
      const gap =
        root.getBoundingClientRect().top -
        tabBar.getBoundingClientRect().bottom;
      return gap >= 0 && gap <= 40;
    }, "the Memory card's top shows just below the tab bar");
    await until(
      () => !root.hasAttribute("data-pref-highlight"),
      "the ring fades",
      5000,
    );

    // The card's switch is the plugin's own path; the row follows it.
    const toggle = doc.querySelector(".llm-memory-switch") as HTMLInputElement;
    toggle.click();
    await until(() => status().dataset.state === "off", "status shows Off");
    assert.equal(status().textContent, "Off");
    assert.equal(memoryRow()!.getAttribute("aria-label"), "Memory (Off)");
    (doc.querySelector(".llm-memory-switch") as HTMLInputElement).click();
    await until(() => status().dataset.state === "on", "status back to On");

    // Already open: a second click shows the same place in that window.
    (
      doc.querySelector('[data-pref-tab="models"]') as HTMLButtonElement
    ).click();
    memoryRow()!.click();
    await until(
      () => panel.style.display === "flex",
      "the open window switches back to Customization",
    );
    assert.lengthOf(preferencesWindows(), 1, "no second Preferences window");
  });
});
