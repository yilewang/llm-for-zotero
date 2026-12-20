import { assert } from "chai";
import { createPdfFixture } from "../test/helpers/pdfFixture";
import { composeRetrievalCandidateInvalidation } from "../test/helpers/hostSurfaces";
import { mineruLegacyHealth } from "../test/helpers/mineruLegacyHealth";
import { mineruResultFixture } from "../test/helpers/mineruResultFixture";
import {
  getMineruItemDir,
  invalidateMineruMd,
  writeMineruCacheFiles,
} from "../src/services/mineru/mineruCache";
import {
  MINERU_SYNC_ATTACHMENT_TITLE_PREFIX,
  getMineruAvailabilityForAttachment,
  publishMineruCachePackageForAttachment,
} from "../src/services/mineru/sync";
import { forgetLibraryItems } from "./helpers/unreadLibrary";

const PREFIX = "extensions.zotero.llmforzotero.";
const MGR = "#llmforzotero-mineru-mgr";

async function waitFor(test: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 20000;
  while (!test() && Date.now() < end) await Zotero.Promise.delay(50);
  assert.isTrue(test(), what);
}

async function openManager(): Promise<Window> {
  const win = (Zotero.Utilities.Internal as any).openPreferences(
    "llmforzotero-preferences",
  ) as Window;
  await waitFor(
    () => Boolean(win.document.querySelector('[data-pref-tab="mineru"]')),
    "the MinerU settings tab exists",
  );
  await waitFor(
    () =>
      Boolean(
        win.document.querySelector(`${MGR}-sidebar [data-folder-scope="all"]`),
      ),
    "the manager draws its library tree",
  );
  // The tabs answer clicks only once the pane has finished loading, so keep
  // asking until the PDF Parsing tab is the one on screen.
  await waitFor(() => {
    (
      win.document.querySelector('[data-pref-tab="mineru"]') as HTMLElement
    ).click();
    const sidebar = win.document.querySelector(`${MGR}-sidebar`);
    return (sidebar?.getBoundingClientRect().width ?? 0) > 0;
  }, "the PDF Parsing tab is on screen");
  return win;
}

async function closeWindow(win: Window): Promise<void> {
  win.close();
  await waitFor(() => win.closed, "the settings window closes");
  await Zotero.Promise.delay(100);
}

function sidebarRow(
  win: Window,
  libraryID: number,
  scope: number | "all" | "unfiled",
): HTMLElement | null {
  return win.document.querySelector(
    `${MGR}-sidebar [data-library-id="${libraryID}"][data-folder-scope="${scope}"]`,
  );
}

/** The PDF count a tree row shows: its last cell. */
function rowCount(row: HTMLElement): string {
  return (row.lastElementChild as HTMLElement).textContent || "";
}

function listedParentIds(win: Window): number[] {
  return Array.from(
    win.document.querySelectorAll(`${MGR}-items-list [data-parent-id]`),
  ).map((row) => Number((row as HTMLElement).dataset.parentId));
}

function hasDot(win: Window, parentId: number, status: string): boolean {
  return Boolean(
    win.document.querySelector(
      `${MGR}-items-list [data-parent-id="${parentId}"] [data-status="${status}"]`,
    ),
  );
}

function text(win: Window, id: string): string {
  return (win.document.querySelector(`${MGR}-${id}`)?.textContent || "").trim();
}

function packageIdsUnder(parentId: number): number[] {
  return Zotero.Items.get(parentId)
    .getAttachments()
    .map((id: number) => Zotero.Items.get(id))
    .filter(
      (item: Zotero.Item) =>
        !item.deleted &&
        String(item.getField("title")).startsWith(
          MINERU_SYNC_ATTACHMENT_TITLE_PREFIX,
        ),
    )
    .map((item: Zotero.Item) => item.id);
}

async function hasLocalCache(pdfId: number): Promise<boolean> {
  return (globalThis as any).IOUtils.exists(getMineruItemDir(pdfId));
}

describe("workflow: MinerU manager lists group libraries", function () {
  this.timeout(120000);

  const settings: Record<string, string | number | boolean> = {
    libraryTextIndexEnabled: false,
    mineruEnabled: true,
    mineruMode: "local",
    mineruForceOcr: false,
    mineruMaxAutoPages: 0,
    mineruGlobalAutoParse: false,
    mineruSyncEnabled: true,
    syncEnabled: true,
  };
  const oldSettings = new Map<string, unknown>();
  const files: string[] = [];
  const pdfIds: number[] = [];
  const personalParentIds: number[] = [];
  let originalToolkit: unknown;
  let restoreInvalidator: () => void = () => undefined;
  let win: Window | undefined;

  let userLibraryID: number;
  let group: Zotero.Group;
  let folder: Zotero.Collection;
  // My Library: one parsed PDF with a sync package, one not parsed.
  let personalCached: { parentId: number; pdfId: number };
  let personalPending: { parentId: number; pdfId: number };
  // The group: the same pair, the parsed one inside a folder.
  let sharedCached: { parentId: number; pdfId: number };
  let sharedPending: { parentId: number; pdfId: number };

  async function addPaper(
    libraryID: number,
    title: string,
    options: { collectionId?: number; tag: string; parsed: boolean },
  ): Promise<{ parentId: number; pdfId: number }> {
    const parent = new Zotero.Item("journalArticle");
    parent.libraryID = libraryID;
    parent.setField("title", title);
    parent.addTag(options.tag);
    if (options.collectionId) parent.addToCollection(options.collectionId);
    await parent.saveTx();
    const file = PathUtils.join(
      Zotero.getTempDirectory().path,
      `mineru-manager-groups-${Date.now()}-${files.length}.pdf`,
    );
    files.push(file);
    // A different page count per file keeps every PDF's fingerprint distinct.
    await (globalThis as any).IOUtils.write(
      file,
      createPdfFixture(files.length),
    );
    const pdf = await Zotero.Attachments.importFromFile({
      file,
      parentItemID: parent.id,
      contentType: "application/pdf",
    } as any);
    pdfIds.push(pdf.id);
    if (options.parsed) {
      await writeMineruCacheFiles(pdf.id, `# ${title}\n\nParsed text.`, []);
      const published = await publishMineruCachePackageForAttachment(pdf.id);
      assert.equal(published.status, "published", published.reason);
    }
    return { parentId: parent.id, pdfId: pdf.id };
  }

  before(async function () {
    for (const [key, value] of Object.entries(settings)) {
      oldSettings.set(key, Zotero.Prefs.get(PREFIX + key, true));
      Zotero.Prefs.set(PREFIX + key, value, true);
    }
    originalToolkit = (globalThis as any).ztoolkit;
    (globalThis as any).ztoolkit = (Zotero as any).LLMForZotero.data.ztoolkit;
    restoreInvalidator = composeRetrievalCandidateInvalidation();

    userLibraryID = Zotero.Libraries.userLibraryID;
    group = new Zotero.Group({
      groupID:
        Number(
          await Zotero.DB.valueQueryAsync("SELECT MAX(groupID) FROM groups"),
        ) + 1,
      name: `Manager <b>group</b> ${Date.now()}`,
      description: "Disposable MinerU manager group",
      version: 0,
    });
    group.editable = true;
    group.filesEditable = true;
    await group.saveTx();
    folder = new Zotero.Collection();
    (folder as { libraryID: number }).libraryID = group.libraryID;
    folder.name = "Shared reading";
    await folder.saveTx();

    personalCached = await addPaper(userLibraryID, "Manager personal parsed", {
      tag: "manager-personal-tag",
      parsed: true,
    });
    personalPending = await addPaper(
      userLibraryID,
      "Manager personal pending",
      { tag: "manager-personal-tag", parsed: false },
    );
    personalParentIds.push(personalCached.parentId, personalPending.parentId);
    sharedCached = await addPaper(group.libraryID, "Manager shared parsed", {
      collectionId: folder.id,
      tag: "manager-shared-tag",
      parsed: true,
    });
    sharedPending = await addPaper(group.libraryID, "Manager shared pending", {
      tag: "manager-shared-tag",
      parsed: false,
    });
  });

  afterEach(async function () {
    if (win && !win.closed) await closeWindow(win);
    win = undefined;
  });

  after(async function () {
    for (const id of pdfIds) await invalidateMineruMd(id);
    await (Zotero.Libraries.get(group.libraryID) as any).waitForDataLoad(
      "item",
    );
    await group.eraseTx();
    for (const parentId of personalParentIds) {
      const parent = Zotero.Items.get(parentId);
      for (const id of parent.getAttachments()) {
        await Zotero.Items.get(id).eraseTx();
      }
      await parent.eraseTx();
    }
    for (const file of files) {
      await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
    }
    restoreInvalidator();
    (globalThis as any).ztoolkit = originalToolkit;
    for (const [key, value] of oldSettings) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else Zotero.Prefs.set(PREFIX + key, value as string, true);
    }
  });

  it("lists a group under My Library and reads its PDFs only when it is opened", async function () {
    await forgetLibraryItems(group.libraryID);
    const library = Zotero.Libraries.get(group.libraryID) as any;
    const [unread] = await Zotero.Items.getAll(
      group.libraryID,
      true,
      false,
      false,
    );
    assert.throws(
      () => unread.getAttachments(),
      /not loaded/,
      "Zotero has not read the group's items, as after a restart",
    );

    win = await openManager();
    await waitFor(
      () => listedParentIds(win!).includes(personalCached.parentId),
      "My Library's PDFs are listed first",
    );

    // The tree: My Library, then a "Group Libraries" label, then the group.
    const sidebar = win.document.querySelector(`${MGR}-sidebar`) as HTMLElement;
    const rows = Array.from(
      sidebar.querySelectorAll("[data-library-id]"),
    ) as HTMLElement[];
    assert.equal(rows[0].dataset.libraryId, String(userLibraryID));
    assert.equal(rows[0].dataset.folderScope, "all");
    const groupRow = sidebarRow(win, group.libraryID, "all")!;
    assert.isOk(groupRow, "the group library has a row");
    const label = Array.from(sidebar.querySelectorAll("div")).find(
      (el) => el?.textContent === "Group Libraries",
    )!;
    assert.isOk(label, "the group rows sit under a Group Libraries label");
    assert.isOk(
      rows[0].compareDocumentPosition(label) &
        win.Node.DOCUMENT_POSITION_FOLLOWING,
      "the label comes after My Library",
    );
    assert.isOk(
      label.compareDocumentPosition(groupRow) &
        win.Node.DOCUMENT_POSITION_FOLLOWING,
      "the group comes after the label",
    );
    // A group name is shown as written, not read as markup.
    assert.include(groupRow.textContent, group.name);
    assert.isNull(groupRow.querySelector("b"));

    // Closed and unread: no folders, no count, and Zotero was not made to
    // read the group just because Settings opened.
    assert.isOk(groupRow.querySelector('[data-twisty="collapsed"]'));
    assert.isNull(sidebarRow(win, group.libraryID, folder.id));
    assert.equal(rowCount(groupRow), "");
    assert.isNotOk(library.getDataLoaded("item"));
    assert.notInclude(listedParentIds(win), sharedCached.parentId);
    assert.include(sidebar.textContent, "manager-personal-tag");
    assert.notInclude(sidebar.textContent, "manager-shared-tag");

    // Opening the group reads it and shows only its PDFs.
    groupRow.click();
    await waitFor(
      () => listedParentIds(win!).includes(sharedCached.parentId),
      "the group's PDFs are listed after it is opened",
    );
    assert.isTrue(library.getDataLoaded("item"));
    assert.sameMembers(listedParentIds(win), [
      sharedCached.parentId,
      sharedPending.parentId,
    ]);
    assert.isTrue(hasDot(win, sharedCached.parentId, "cached"));
    assert.isTrue(hasDot(win, sharedPending.parentId, "idle"));
    const openGroupRow = sidebarRow(win, group.libraryID, "all")!;
    assert.isOk(openGroupRow.querySelector('[data-twisty="expanded"]'));
    assert.equal(rowCount(openGroupRow), "2");
    assert.equal(rowCount(sidebarRow(win, group.libraryID, folder.id)!), "1");
    assert.equal(rowCount(sidebarRow(win, group.libraryID, "unfiled")!), "1");
    // The group's long name shortens to fit: the tree does not grow sideways
    // and every row keeps its count in view.
    const folderTree = sidebar.firstElementChild as HTMLElement;
    const treeRight = folderTree.getBoundingClientRect().right;
    assert.isAtMost(folderTree.scrollWidth, folderTree.clientWidth);
    for (const row of [openGroupRow, sidebarRow(win, userLibraryID, "all")!]) {
      const count = row.lastElementChild!.getBoundingClientRect();
      assert.isAbove(count.width, 0);
      assert.isAtMost(count.right, treeRight);
    }
    assert.include(sidebar.textContent, "manager-shared-tag");
    assert.notInclude(sidebar.textContent, "manager-personal-tag");

    // The count and both buttons follow the library being shown.
    assert.equal(text(win, "progress-label"), "1 / 2");
    assert.equal(text(win, "start-btn"), "Start All");
    assert.equal(text(win, "delete-btn"), "Delete All Cache");

    // A folder of the group narrows the list and the buttons.
    sidebarRow(win, group.libraryID, "unfiled")!.click();
    await waitFor(
      () => listedParentIds(win!).length === 1,
      "the folder narrows the list",
    );
    assert.deepEqual(listedParentIds(win), [sharedPending.parentId]);
    assert.equal(text(win, "start-btn"), "Start Filtered (1)");
    sidebarRow(win, group.libraryID, folder.id)!.click();
    await waitFor(
      () => listedParentIds(win!)[0] === sharedCached.parentId,
      "the other folder shows its own PDF",
    );
    assert.deepEqual(listedParentIds(win), [sharedCached.parentId]);
    assert.equal(text(win, "start-btn"), "Start Filtered (0)");

    // Closing the group with its arrow hides its folders again.
    (
      sidebarRow(win, group.libraryID, "all")!.querySelector(
        "[data-twisty]",
      ) as HTMLElement
    ).click();
    assert.isNull(sidebarRow(win, group.libraryID, folder.id));

    // Back to My Library: its PDFs, its tags, none of the group's.
    sidebarRow(win, userLibraryID, "all")!.click();
    await waitFor(
      () => listedParentIds(win!).includes(personalPending.parentId),
      "My Library's PDFs are listed again",
    );
    assert.notInclude(listedParentIds(win), sharedCached.parentId);
    assert.notInclude(listedParentIds(win), sharedPending.parentId);
    assert.equal(text(win, "start-btn"), "Start All");
  });

  it("Delete All Cache clears the library being shown, not the others", async function () {
    assert.isTrue(await hasLocalCache(sharedCached.pdfId));
    assert.lengthOf(packageIdsUnder(sharedCached.parentId), 1);
    const personalPackages = packageIdsUnder(personalCached.parentId);
    assert.lengthOf(personalPackages, 1);

    win = await openManager();
    const SHARED = "Other members will lose the shared results too.";
    const dialogs: Set<{ window?: Window }> = (Zotero as any).LLMForZotero.data
      .dialogs;
    const dialogButton = (id: string) =>
      [...dialogs]
        .filter((dialog) => dialog.window && !dialog.window.closed)
        .map((dialog) => dialog.window!.document?.querySelector(`#${id}`))
        .find(Boolean) as HTMLElement | undefined;
    /** Presses the delete button and returns the question it asks. */
    const askDelete = async (): Promise<string> => {
      (win!.document.querySelector(`${MGR}-delete-btn`) as HTMLElement).click();
      await waitFor(
        () => Boolean(dialogButton("ok")),
        "the delete confirmation opens",
      );
      return dialogButton("ok")!.ownerDocument!.body.textContent || "";
    };
    const cancel = async (): Promise<void> => {
      dialogButton("cancel")!.click();
      await waitFor(() => !dialogButton("ok"), "the confirmation closes");
    };

    // My Library's results are this person's own: nothing about members.
    await waitFor(
      () => hasDot(win!, personalCached.parentId, "cached"),
      "My Library's parsed PDF is listed",
    );
    const personalQuestion = await askDelete();
    assert.include(personalQuestion, "My Library");
    assert.notInclude(personalQuestion, SHARED);
    await cancel();

    sidebarRow(win, group.libraryID, "all")!.click();
    await waitFor(
      () => hasDot(win!, sharedCached.parentId, "cached"),
      "the group's parsed PDF is listed",
    );
    assert.equal(text(win, "progress-label"), "1 / 2");

    // A group keeps its results inside the group, so every delete question
    // there says that the other members lose them too.
    (
      win.document.querySelector(
        `${MGR}-items-list [data-parent-id="${sharedCached.parentId}"]`,
      ) as HTMLElement
    ).click();
    await waitFor(
      () => text(win!, "delete-btn") === "Delete Cache (1)",
      "one group paper is selected",
    );
    assert.include(await askDelete(), SHARED);
    await cancel();
    sidebarRow(win, group.libraryID, "all")!.click();
    await waitFor(
      () => text(win!, "delete-btn") === "Delete All Cache",
      "nothing is selected",
    );

    // The confirmation names the library it is about to clear.
    const message = await askDelete();
    assert.include(message, group.name);
    assert.include(message, "This cannot be undone.");
    assert.include(message, SHARED);
    const okButton = () => dialogButton("ok");
    okButton()!.click();

    await waitFor(
      () =>
        hasDot(win!, sharedCached.parentId, "idle") &&
        text(win!, "progress-label") === "0 / 2",
      "the group's PDFs show as not parsed",
    );
    assert.isFalse(await hasLocalCache(sharedCached.pdfId));
    assert.lengthOf(packageIdsUnder(sharedCached.parentId), 0);
    assert.equal(
      (
        await getMineruAvailabilityForAttachment(
          Zotero.Items.get(sharedCached.pdfId),
        )
      ).status,
      "missing",
    );

    // My Library was not shown, so it keeps its cache and its sync package.
    assert.isTrue(await hasLocalCache(personalCached.pdfId));
    assert.deepEqual(
      packageIdsUnder(personalCached.parentId),
      personalPackages,
    );
    sidebarRow(win, userLibraryID, "all")!.click();
    await waitFor(
      () => hasDot(win!, personalCached.parentId, "cached"),
      "My Library's parsed PDF is still parsed",
    );
  });

  it("Start All parses the library being shown, not the others", async function () {
    const toolkit = (Zotero as any).LLMForZotero.data.ztoolkit;
    const getGlobal = toolkit.getGlobal;
    let uploads = 0;
    toolkit.getGlobal = function (name: string) {
      if (name !== "fetch") return getGlobal.call(this, name);
      return async (url: string) => {
        const health = mineruLegacyHealth(String(url));
        if (health) return health;
        assert.isTrue(String(url).endsWith("/file_parse"));
        uploads += 1;
        const data = mineruResultFixture(uploads);
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/zip" },
          arrayBuffer: async () => data.buffer,
        };
      };
    };
    try {
      win = await openManager();
      sidebarRow(win, group.libraryID, "all")!.click();
      await waitFor(
        () => hasDot(win!, sharedPending.parentId, "idle"),
        "the group's PDFs wait to be parsed",
      );
      const pending = listedParentIds(win).filter((id) =>
        hasDot(win!, id, "idle"),
      );
      assert.equal(text(win, "start-btn"), "Start All");
      (win.document.querySelector(`${MGR}-start-btn`) as HTMLElement).click();
      await waitFor(
        () => pending.every((id) => hasDot(win!, id, "cached")),
        "every PDF of the group is parsed",
      );
      assert.equal(uploads, pending.length, "one upload per group PDF");
      assert.isTrue(await hasLocalCache(sharedPending.pdfId));
      // Each parse also stores its sync package in the group.
      await waitFor(
        () => packageIdsUnder(sharedPending.parentId).length === 1,
        "the parsed group PDF gets its sync package",
      );

      // My Library's unparsed PDF was not sent anywhere.
      assert.isFalse(await hasLocalCache(personalPending.pdfId));
      sidebarRow(win, userLibraryID, "all")!.click();
      await waitFor(
        () => hasDot(win!, personalPending.parentId, "idle"),
        "My Library's unparsed PDF is still waiting",
      );
    } finally {
      toolkit.getGlobal = getGlobal;
    }
  });

  it("Repair Cache reaches a group library Zotero has not read yet", async function () {
    // A parsed group PDF keeps its sync package but loses its local cache.
    assert.lengthOf(packageIdsUnder(sharedPending.parentId), 1);
    await invalidateMineruMd(sharedPending.pdfId);
    assert.isFalse(await hasLocalCache(sharedPending.pdfId));
    await forgetLibraryItems(group.libraryID);

    win = await openManager();
    const repair = win.document.querySelector(
      `${MGR}-repair-btn`,
    ) as HTMLButtonElement;
    // The run of the test before may still be winding down.
    await waitFor(() => !repair.disabled, "the manager is idle");
    repair.click();
    assert.isTrue(repair.disabled, "Repair starts");
    await waitFor(() => !repair.disabled, "Repair finishes");
    const summary = text(win, "status");
    assert.match(summary, /^Checked \d+ PDFs\. Restored 1\./, summary);
    assert.match(summary, /Failed 0\.$/, summary);
    assert.isTrue(
      await hasLocalCache(sharedPending.pdfId),
      "the group PDF's cache was rebuilt from its sync package",
    );
  });

  it("keeps the tree where it was scrolled when a group is opened", async function () {
    // Enough folders in My Library that the groups sit below the fold, as
    // they do in a real library.
    const fillers: Zotero.Collection[] = [];
    try {
      for (let i = 0; i < 16; i += 1) {
        const filler = new Zotero.Collection();
        (filler as { libraryID: number }).libraryID = userLibraryID;
        filler.name = `Manager filler ${String(i).padStart(2, "0")}`;
        await filler.saveTx();
        fillers.push(filler);
      }
      win = await openManager();
      const sidebar = win.document.querySelector(
        `${MGR}-sidebar`,
      ) as HTMLElement;
      const tree = () => sidebar.firstElementChild as HTMLElement;
      const groupRowTop = () =>
        sidebarRow(win!, group.libraryID, "all")!.getBoundingClientRect().top -
        tree().getBoundingClientRect().top;
      assert.isAbove(tree().scrollHeight, tree().clientHeight);
      tree().scrollTop = tree().scrollHeight;
      const before = groupRowTop();
      assert.isBelow(before, tree().clientHeight, "the group row is in view");

      // Opening the group redraws the tree twice: at once, and again when
      // its PDFs have been read.
      sidebarRow(win, group.libraryID, "all")!.click();
      await waitFor(
        () => listedParentIds(win!).includes(sharedCached.parentId),
        "the group's PDFs are listed",
      );
      assert.closeTo(groupRowTop(), before, 1, "the clicked row stays put");

      // The same for a folder inside the group.
      const folderTop = () =>
        sidebarRow(win!, group.libraryID, folder.id)!.getBoundingClientRect()
          .top - tree().getBoundingClientRect().top;
      const folderBefore = folderTop();
      sidebarRow(win, group.libraryID, folder.id)!.click();
      await waitFor(
        () => listedParentIds(win!).length === 1,
        "the folder narrows the list",
      );
      assert.closeTo(folderTop(), folderBefore, 1, "the clicked row stays put");
    } finally {
      for (const filler of fillers) await filler.eraseTx();
    }
  });
});
