import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

function getWorkflowTestApi(): WorkflowTestApi {
  const api = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(api, "workflow test API should be installed");
  return api as WorkflowTestApi;
}

function diagnosticsMessage(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

type MainTabs = {
  _tabs?: Array<{ id: string; type?: string }>;
  close?: (tabId: string) => void;
};

function getMainTabs(): MainTabs | null {
  return (Zotero.getMainWindow() as any)?.Zotero_Tabs || null;
}

/** Closes every reader tab, so a test starts from a known tab bar. */
async function closeAllReaderTabs(): Promise<void> {
  const tabs = getMainTabs();
  for (const tab of [...(tabs?._tabs || [])]) {
    if (tab.type?.startsWith("reader")) tabs?.close?.(tab.id);
  }
  await Zotero.Promise.delay(100);
}

async function openReaderTab(attachmentId: number): Promise<void> {
  const reader = await Zotero.Reader.open(attachmentId);
  await (reader as any)?._initPromise;
}

/**
 * The @ picker lists the papers open in reader tabs in an "Open tabs" section
 * above Folders, so they can be added to the chat context without browsing.
 */
describe("workflow: @ picker open tabs", function () {
  this.timeout(60000);

  let api: WorkflowTestApi;
  const fixtures: WorkflowTestFixture[] = [];
  const runTag = Date.now().toString(36);
  // Each title carries a one-word marker: an @ query ends at a space.
  const markerOf = (name: string) => `${name}${runTag}`;
  const titleOf = (name: string) => `OPENTAB ${markerOf(name)} geometry`;

  const createPaper = async (name: string, creator: string) => {
    const fixture = await api.createPaperWithPdfFixture({
      title: titleOf(name),
      pdfTitle: `${name} PDF`,
      creators: [creator],
      date: "2021",
    });
    fixtures.push(fixture);
    return fixture;
  };

  beforeEach(async function () {
    api = getWorkflowTestApi();
    await api.reset();
    await closeAllReaderTabs();
  });

  afterEach(async function () {
    await closeAllReaderTabs();
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await api.cleanupFixture(fixture);
    }
    await api.reset();
  });

  it("lists open reader papers first, in tab order, and Add all adds them", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    const beta = await createPaper("Beta", "Chung");
    const gamma = await createPaper("Gamma", "Bernardi");
    await openReaderTab(alpha.pdfAttachmentId);
    await openReaderTab(beta.pdfAttachmentId);
    const panel = await api.renderPanelForItem(gamma.parentItemId);

    const { before, after } = await api.openAtPickerInPanel(panel.panelId, {
      addAllOpenTabs: true,
    });
    const section = before.openTabs;
    assert.isOk(section, diagnosticsMessage(before));
    assert.isTrue(section!.isFirstPanel, diagnosticsMessage(before));
    assert.deepEqual(
      section!.rows.map((row) => row.title),
      [titleOf("Alpha"), titleOf("Beta")],
      "one row per open paper, in tab-bar order; unopened papers are absent",
    );
    assert.equal(section!.count, "2");
    assert.include(section!.rows[0]!.meta, "Kriegeskorte");
    assert.isFalse(section!.rows[0]!.selected);
    assert.isFalse(section!.addAllDisabled);
    assert.isTrue(
      before.activeRowIsOpenTab,
      `the keyboard starts in Open tabs: ${diagnosticsMessage(before)}`,
    );
    assert.isFalse(section!.collapsed, diagnosticsMessage(before));
    assert.sameMembers(
      before.foldedSections,
      ["folders", "items", "tags"],
      "with papers to add, Open tabs is the only unfolded section",
    );

    assert.isTrue(
      after.openTabs!.rows.every((row) => row.selected),
      diagnosticsMessage(after),
    );
    assert.isTrue(after.openTabs!.addAllDisabled, diagnosticsMessage(after));
    const diagnostics = await api.getDiagnostics(panel.panelId);
    for (const fixture of [alpha, beta]) {
      assert.include(
        diagnostics.composerPaperContextKeys,
        `${fixture.parentItemId}:${fixture.pdfAttachmentId}`,
        diagnosticsMessage(diagnostics),
      );
    }

    // Reopened with every open paper in context: the library layout.
    await api.closeAtPickerInPanel(panel.panelId);
    const reopened = (await api.openAtPickerInPanel(panel.panelId)).before;
    assert.isTrue(reopened.openTabs!.collapsed, diagnosticsMessage(reopened));
    assert.deepEqual(reopened.foldedSections, ["tags"]);
  });

  it("opens with the library layout when only the chat's own paper is open", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    await openReaderTab(alpha.pdfAttachmentId);
    const panel = await api.renderPanelForItem(alpha.parentItemId);

    const { before } = await api.openAtPickerInPanel(panel.panelId);
    assert.isOk(before.openTabs, diagnosticsMessage(before));
    assert.isTrue(before.openTabs!.collapsed, diagnosticsMessage(before));
    assert.deepEqual(before.foldedSections, ["tags"]);
    assert.isFalse(before.activeRowIsOpenTab, diagnosticsMessage(before));
  });

  it("arrow keys stay in Open tabs while Items is folded", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    const beta = await createPaper("Beta", "Chung");
    const gamma = await createPaper("Gamma", "Bernardi");
    await openReaderTab(alpha.pdfAttachmentId);
    await openReaderTab(beta.pdfAttachmentId);
    const panel = await api.renderPanelForItem(gamma.parentItemId);

    // Two open-tab rows and nothing else navigable: two presses wrap back.
    const { before, after } = await api.openAtPickerInPanel(panel.panelId, {
      arrowDownPresses: 2,
    });
    assert.include(before.foldedSections, "items");
    assert.isTrue(after.activeRowIsOpenTab, diagnosticsMessage(after));
    assert.equal(after.activeRowTitle, titleOf("Alpha"));
  });

  it("the top edge drags the picker taller with Open tabs unfolded", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    const gamma = await createPaper("Gamma", "Bernardi");
    await openReaderTab(alpha.pdfAttachmentId);
    const panel = await api.renderPanelForItem(gamma.parentItemId);

    const { before, after } = await api.openAtPickerInPanel(panel.panelId, {
      dragTopEdgeBy: 120,
    });
    assert.isFalse(before.openTabs!.collapsed, diagnosticsMessage(before));
    assert.isTrue(before.topEdgeHandle, diagnosticsMessage(before));
    assert.isFalse(
      before.topEdgeLine,
      "the top edge is the picker's border, with no divider line of its own",
    );
    assert.isAtLeast(
      after.pickerHeight - before.pickerHeight,
      100,
      diagnosticsMessage({ before, after }),
    );
  });

  it("the top edge still resizes the picker with Open tabs folded", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    await openReaderTab(alpha.pdfAttachmentId);
    const panel = await api.renderPanelForItem(alpha.parentItemId);

    // The library layout may already fill the picker's height, so how far it
    // moves depends on the window; the drag must resize Folders, the first
    // unfolded panel, through the folded Open tabs header on top.
    const { before, draggedPanels } = await api.openAtPickerInPanel(
      panel.panelId,
      { dragTopEdgeBy: 60 },
    );
    assert.isTrue(before.openTabs!.collapsed, diagnosticsMessage(before));
    assert.isTrue(before.topEdgeHandle, diagnosticsMessage(before));
    assert.deepEqual(draggedPanels, ["folders"]);
  });

  it("a query filters the section and pressing a row adds only that paper", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    const beta = await createPaper("Beta", "Chung");
    const gamma = await createPaper("Gamma", "Bernardi");
    await openReaderTab(alpha.pdfAttachmentId);
    await openReaderTab(beta.pdfAttachmentId);
    const panel = await api.renderPanelForItem(gamma.parentItemId);

    const { before, after } = await api.openAtPickerInPanel(panel.panelId, {
      query: markerOf("Beta"),
      pressOpenTabTitle: titleOf("Beta"),
    });
    assert.deepEqual(
      before.openTabs?.rows.map((row) => row.title),
      [titleOf("Beta")],
      diagnosticsMessage(before),
    );
    assert.isTrue(after.openTabs!.rows[0]!.selected, diagnosticsMessage(after));
    const diagnostics = await api.getDiagnostics(panel.panelId);
    assert.include(
      diagnostics.composerPaperContextKeys,
      `${beta.parentItemId}:${beta.pdfAttachmentId}`,
    );
    assert.notInclude(
      diagnostics.composerPaperContextKeys,
      `${alpha.parentItemId}:${alpha.pdfAttachmentId}`,
    );
  });

  it("greys out a paper with no file and says why it cannot be added", async function () {
    const gamma = await createPaper("Gamma", "Bernardi");
    const bare = new Zotero.Item("journalArticle");
    bare.libraryID = Zotero.Libraries.userLibraryID;
    bare.setField("title", titleOf("Bare"));
    await bare.saveTx();
    try {
      const panel = await api.renderPanelForItem(gamma.parentItemId);
      const { before } = await api.openAtPickerInPanel(panel.panelId, {
        query: markerOf("Bare"),
      });
      const doc = Zotero.getMainWindow().document;
      const composer = (
        Array.from(doc.querySelectorAll("#llm-input")) as HTMLTextAreaElement[]
      ).find((input) => input.value === `@${markerOf("Bare")}`);
      assert.isOk(composer, diagnosticsMessage(before));
      const bareRow = (
        Array.from(
          doc.querySelectorAll(".llm-paper-picker-group-row"),
        ) as HTMLElement[]
      ).find((row) => row.textContent?.includes(titleOf("Bare")));
      assert.equal(bareRow?.getAttribute("aria-disabled"), "true");
      assert.isNull(bareRow!.querySelector(".llm-paper-picker-row-action"));
      composer!.dispatchEvent(
        new (doc.defaultView as any).KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await Zotero.Promise.delay(100);
      const diagnostics = await api.getDiagnostics(panel.panelId);
      assert.equal(
        diagnostics.statusText,
        "This paper has no file to read",
        diagnosticsMessage(before),
      );
      assert.isFalse(
        diagnostics.composerPaperContextKeys.some((key) =>
          key.startsWith(`${bare.id}:`),
        ),
      );
    } finally {
      await bare.eraseTx();
    }
  });

  it("collapsing the section takes its rows out of keyboard order", async function () {
    const alpha = await createPaper("Alpha", "Kriegeskorte");
    const gamma = await createPaper("Gamma", "Bernardi");
    await openReaderTab(alpha.pdfAttachmentId);
    const panel = await api.renderPanelForItem(gamma.parentItemId);

    const { after } = await api.openAtPickerInPanel(panel.panelId, {
      toggleOpenTabsSection: true,
    });
    assert.isTrue(after.openTabs!.collapsed, diagnosticsMessage(after));
    assert.lengthOf(after.openTabs!.rows, 0);
    assert.isFalse(after.activeRowIsOpenTab, diagnosticsMessage(after));
  });

  it("draws no section when no paper is open in a reader tab", async function () {
    const gamma = await createPaper("Gamma", "Bernardi");
    const panel = await api.renderPanelForItem(gamma.parentItemId);
    const { before } = await api.openAtPickerInPanel(panel.panelId);
    assert.isTrue(before.open, diagnosticsMessage(before));
    assert.isNull(before.openTabs, diagnosticsMessage(before));
  });
});
