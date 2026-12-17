import { assert } from "chai";
import {
  getMemoryDirectory,
  readMemoryFile,
  resetMemoryStateForTests,
  writeMemoryFile,
} from "../src/utils/memoryFiles";

declare const Zotero: any;
declare const IOUtils: {
  remove: (
    path: string,
    options?: { recursive?: boolean; ignoreAbsent?: boolean },
  ) => Promise<void>;
};

const REF = "llmforzotero";

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Zotero.Promise.delay(50);
  }
  assert.isTrue(await check(), message);
}

async function closePreferences(win: Window) {
  const components = (globalThis as any).Components;
  const mediator = components.classes[
    "@mozilla.org/appshell/window-mediator;1"
  ].getService(components.interfaces.nsIWindowMediator);
  win.close();
  await waitFor(
    () =>
      win.closed && !mediator.getEnumerator("zotero:pref").hasMoreElements(),
    10000,
    "preferences close",
  );
}

async function clearMemoryFolder() {
  await IOUtils.remove(getMemoryDirectory()!, {
    recursive: true,
    ignoreAbsent: true,
  });
  resetMemoryStateForTests();
}

describe("workflow: Memory card in Settings", function () {
  this.timeout(120000);
  let win: Window | null = null;
  const created: number[] = [];
  const createdItems: number[] = [];

  before(clearMemoryFolder);
  after(async function () {
    if (win && !win.closed) await closePreferences(win);
    for (const id of createdItems) {
      try {
        await Zotero.Items.get(id)?.eraseTx();
      } catch {
        /* already gone */
      }
    }
    for (const id of created.reverse()) {
      try {
        await Zotero.Collections.get(id)?.eraseTx();
      } catch {
        /* already gone */
      }
    }
    await clearMemoryFolder();
  });

  const card = () =>
    win!.document.querySelector(".llm-memory-card") as HTMLElement | null;
  const tab = (id: string) =>
    win!.document.querySelector(
      `.llm-memory-tab[data-memory-doc="${id}"]`,
    ) as HTMLButtonElement;
  const buttonNamed = (label: string) =>
    Array.from(win!.document.querySelectorAll(".llm-memory-card button")).find(
      (node) => node?.textContent === label,
    ) as HTMLButtonElement | undefined;

  it("replaces the Custom System Prompt with User, AGENTS.md and Library", async function () {
    win = (Zotero.Utilities.Internal as any).openPreferences(
      `${REF}-preferences`,
    ) as Window;
    await waitFor(
      () =>
        Boolean(
          win?.document?.querySelector('[data-pref-tab="customization"]'),
        ),
      20000,
      "preferences open",
    );
    (
      win.document.querySelector(
        '[data-pref-tab="customization"]',
      ) as HTMLButtonElement
    ).click();
    await waitFor(() => Boolean(card()), 20000, "the Memory card renders");
    assert.isNull(
      win.document.querySelector(`#${REF}-system-prompt`),
      "the old field is gone",
    );
    const names = Array.from(
      win.document.querySelectorAll(".llm-memory-tab"),
    ).map((node) => node?.textContent);
    assert.deepEqual(names, ["User", "Library wiki", "AGENTS.md"]);
    assert.equal(
      tab("library").getAttribute("aria-selected"),
      "true",
      "the card opens on Library wiki",
    );
    tab("user").click();
    await waitFor(
      () => tab("user").getAttribute("aria-selected") === "true",
      5000,
      "User is selected",
    );
    assert.include(card()!.textContent || "", "Nothing here yet");
    const toggle = win.document.querySelector(
      ".llm-memory-switch",
    ) as HTMLInputElement;
    assert.isTrue(toggle.checked, "Memory is on by default");
  });

  it("edits AGENTS.md and saves it to the file", async function () {
    tab("agents").click();
    await waitFor(
      () => tab("agents").getAttribute("aria-selected") === "true",
      5000,
      "AGENTS.md is selected",
    );
    buttonNamed("Edit")!.click();
    await waitFor(
      () => Boolean(win!.document.querySelector(".llm-memory-editor")),
      5000,
      "the editor opens",
    );
    const editor = win!.document.querySelector(
      ".llm-memory-editor",
    ) as HTMLTextAreaElement;
    editor.value = "- Answer in English\n- APA citations\n";
    buttonNamed("Save")!.click();
    await waitFor(
      async () => (await readMemoryFile("agents")).includes("APA citations"),
      5000,
      "the file is saved",
    );
    await waitFor(
      () =>
        Boolean(win!.document.querySelector(".llm-memory-rendered li")) &&
        (card()!.textContent || "").includes("Last edited by you"),
      5000,
      "the saved text shows formatted, with who edited it",
    );
  });

  it("shows the library briefing as area cards with live counts and activity, and as a map that opens at any depth", async function () {
    const collection = async (name: string, parentID?: number) => {
      const col = new Zotero.Collection();
      col.libraryID = Zotero.Libraries.userLibraryID;
      col.name = name;
      if (parentID) col.parentID = parentID;
      await col.saveTx();
      created.push(col.id);
      return col;
    };
    const parent = await collection("Memcard Drought");
    const child = await collection("Field trials", parent.id);
    const grandchild = await collection("Plot A", child.id);
    const paper = new Zotero.Item("journalArticle");
    paper.libraryID = Zotero.Libraries.userLibraryID;
    paper.setField("title", "Stomatal closure in Plot A");
    paper.setCollections([grandchild.id]);
    await paper.saveTx();
    createdItems.push(paper.id);
    await writeMemoryFile(
      "library",
      [
        "### Summary",
        "A drought lab library.",
        "",
        "### Research areas",
        "- **Drought & water stress**: Field studies. Where: Memcard Drought › Field trials › Plot A",
        "",
        "### How it's organised",
        "- Field trials hold field studies.",
      ].join("\n"),
      "refresh",
    );
    tab("library").click();
    await waitFor(
      () => Boolean(win!.document.querySelector(".llm-memory-area")),
      20000,
      "an area card renders",
    );
    const area = win!.document.querySelector(".llm-memory-area")!;
    assert.include(area.textContent || "", "Drought & water stress");
    assert.equal(
      area.querySelector(".llm-memory-area-count")?.textContent,
      "1",
      "the area's item count is live",
    );
    assert.isOk(area.querySelector(".llm-memory-share i"), "a size bar shows");
    assert.include(
      area.querySelector(".llm-memory-activity")?.textContent || "",
      "1 added this month",
    );
    assert.notInclude(
      area.textContent || "",
      "Plot A",
      "cards leave collections to the map",
    );
    assert.isOk(
      win!.document.querySelector(".llm-memory-numbers"),
      "library totals show under the summary",
    );
    assert.isOk(buttonNamed("Refresh"), "Refresh is a link at the bottom");
    // The Cards | Map switch: each label sits centred in its segment, with
    // no part of a button outside the switch's border (Zotero's default
    // button margins once pushed both labels low and to the side).
    (
      win!.document.querySelector(
        '[data-pref-tab="customization"]',
      ) as HTMLButtonElement
    ).click();
    const seg = win!.document.querySelector(".llm-memory-seg") as HTMLElement;
    await waitFor(
      () => seg.getBoundingClientRect().height > 0,
      5000,
      "the switch is laid out",
    );
    const segBox = seg.getBoundingClientRect();
    const segStyle = win!.getComputedStyle(seg)!;
    const border = (side: string) =>
      parseFloat(segStyle.getPropertyValue(`border-${side}-width`)) || 0;
    const inner = {
      top: segBox.top + border("top"),
      bottom: segBox.bottom - border("bottom"),
      left: segBox.left + border("left"),
      right: segBox.right - border("right"),
    };
    for (const option of Array.from(
      seg.querySelectorAll("button"),
    ) as HTMLButtonElement[]) {
      const box = option.getBoundingClientRect();
      const range = win!.document.createRange();
      range.selectNodeContents(option);
      const text = range.getBoundingClientRect();
      const label = option.textContent;
      assert.isAtLeast(box.top, inner.top - 0.01, `${label} top`);
      assert.isAtMost(box.bottom, inner.bottom + 0.01, `${label} bottom`);
      assert.isAtLeast(box.left, inner.left - 0.01, `${label} left`);
      assert.isAtMost(box.right, inner.right + 0.01, `${label} right`);
      assert.closeTo(
        text.top - inner.top,
        inner.bottom - text.bottom,
        0.5,
        `${label} is centred vertically`,
      );
    }
    buttonNamed("Map")!.click();
    await waitFor(
      () => Boolean(win!.document.querySelector(".llm-memory-map")),
      5000,
      "the map renders",
    );
    const rowTexts = () =>
      Array.from(
        win!.document.querySelectorAll(".llm-memory-map-row-text"),
      ).map((node) => node?.textContent);
    assert.include(rowTexts(), "Memcard Drought");
    assert.notInclude(
      rowTexts(),
      "Field trials",
      "subcollections start closed",
    );
    const open = async (label: string, shows: string) => {
      const opener = Array.from(
        win!.document.querySelectorAll(".llm-memory-map-opener"),
      ).find(
        (node) =>
          (node as Element | null)?.getAttribute("aria-label") === label,
      ) as SVGGElement | undefined;
      assert.isOk(opener, `${label} can be opened`);
      opener!.dispatchEvent(new win!.MouseEvent("click", { bubbles: true }));
      await waitFor(
        () => rowTexts().includes(shows),
        5000,
        `${label} opens to show ${shows}`,
      );
    };
    await open("Memcard Drought", "Field trials");
    await open("Field trials", "Plot A");
  });
});
