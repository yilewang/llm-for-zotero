import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { config } from "../package.json";
import { pressRealKey } from "./helpers/realKeys";

/**
 * Cmd/Ctrl+S saves the whole chat as a note (#653), and pressing it again
 * makes no second copy until the chat has something new.
 */
describe("workflow: the save key saves the chat as a note", function () {
  this.timeout(60000);
  const PREF = `${config.prefsPrefix}.shortcutSaveChatNote`;
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;
  const chat = () => (Zotero as any).LLMForZotero.data.standaloneWindow as any;
  const notes = () =>
    (Zotero.Items.get(fixture.parentItemId) as Zotero.Item).getNotes();
  const status = () =>
    chat().document.querySelector("#llm-main .llm-status")?.textContent || "";
  const pressSave = (init: KeyboardEventInit = {}) =>
    pressRealKey("s", {
      code: "KeyS",
      keyCode: 83,
      ...((Zotero as any).isMac ? { metaKey: true } : { ctrlKey: true }),
      ...init,
    });
  const until = async (read: () => unknown, message: string) => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (read()) return;
      await Zotero.Promise.delay(40);
    }
    assert.fail(`${message} (status: ${status()}, notes: ${notes().length})`);
  };
  const focusNothing = (win: any) => {
    win.focus();
    (globalThis as any).Services.focus.clearFocus(win);
  };

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({
      title: "Save key paper",
      pdfTitle: "Save key PDF",
    });
    await api.openStandaloneForItem(fixture.parentItemId);
    await api.seedStandaloneConversation([
      { role: "user", text: "A question." },
      { role: "assistant", text: "An answer." },
    ]);
  });

  after(async function () {
    Zotero.Prefs.clear(PREF, true);
    await api.closeStandalone();
    await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("saves once, says so on the next press, and saves again after new messages", async function () {
    focusNothing(chat());
    const start = notes().length;
    pressSave();
    pressSave();
    await until(
      () => status() === "Saved chat history to new note",
      "the first press saves",
    );
    assert.lengthOf(notes(), start + 1, "two quick presses make one note");
    const saved = Zotero.Items.get(notes()[start]) as Zotero.Item;
    assert.include(saved.getNote(), "A question.");
    assert.include(saved.getNote(), "An answer.");

    pressSave();
    await until(
      () => status() === "Already saved as a note",
      "the next press reports the saved note",
    );
    assert.lengthOf(notes(), start + 1);

    await api.seedStandaloneConversation([
      { role: "user", text: "A question." },
      { role: "assistant", text: "An answer." },
      { role: "user", text: "Another question." },
      { role: "assistant", text: "Another answer." },
    ]);
    focusNothing(chat());
    pressSave();
    await until(() => notes().length === start + 2, "new messages save again");
    assert.notInclude(saved.getNote(), "Another", "the old note is untouched");
  });

  it("saves again when the saved note was moved to the trash", async function () {
    focusNothing(chat());
    await until(() => status() !== "", "the panel is ready");
    const latest = Zotero.Items.get(notes().at(-1)!) as Zotero.Item;
    latest.deleted = true;
    await latest.saveTx();
    const start = notes().length;
    pressSave();
    await until(() => notes().length === start + 1, "a new note is made");
  });

  it("leaves Shift with the key, a held key and a turned-off key alone", async function () {
    const latest = Zotero.Items.get(notes().at(-1)!) as Zotero.Item;
    latest.deleted = true;
    await latest.saveTx();
    const start = notes().length;
    const doc = chat().document as Document;
    const send = (init: KeyboardEventInit) => {
      const event = new (chat().KeyboardEvent)("keydown", {
        key: "s",
        code: "KeyS",
        bubbles: true,
        cancelable: true,
        ...((Zotero as any).isMac ? { metaKey: true } : { ctrlKey: true }),
        ...init,
      });
      doc.querySelector("#llm-input")!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.isFalse(send({ shiftKey: true, key: "S" }), "Shift is not ours");
    assert.isTrue(send({ repeat: true }), "a held key is taken, not saved");
    Zotero.Prefs.set(PREF, "", true);
    assert.isFalse(send({}), "off means off");
    Zotero.Prefs.clear(PREF, true);
    await Zotero.Promise.delay(800);
    assert.lengthOf(notes(), start);
  });

  it("in a Zotero window, works only while the keyboard is in the chat panel", async function () {
    const main = Zotero.getMainWindow() as any;
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const body = main.document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    const start = notes().length;
    focusNothing(main);
    pressSave();
    await Zotero.Promise.delay(800);
    assert.lengthOf(notes(), start, "the key in Zotero is Zotero's");
    (body.querySelector("#llm-input") as HTMLElement).focus();
    pressSave();
    await until(() => notes().length === start + 1, "the panel saves its chat");
  });

  it("shows the key in both Export menus, and nothing when it is off", async function () {
    const keysIn = (item: HTMLElement) =>
      item.querySelector(".llm-menu-item-keys")?.textContent || "";
    const main = Zotero.getMainWindow() as any;
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const body = main.document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    const doc = chat().document as Document;
    const menus = [
      {
        name: "panel",
        button: body.querySelector("#llm-export") as HTMLElement,
        menu: body.querySelector("#llm-export-menu") as HTMLElement,
      },
      {
        name: "chat window",
        button: doc.querySelector(".llm-standalone-icon-export") as HTMLElement,
        menu: doc.querySelector(".llm-standalone-export-popup") as HTMLElement,
      },
    ];
    const expected = (Zotero as any).isMac ? "⌘S" : "Ctrl+S";
    for (const { name, button, menu } of menus) {
      const note = menu.querySelector("button:last-child") as HTMLElement;
      for (const [pref, keys] of [
        [undefined, expected],
        ["", ""],
        [undefined, expected],
      ] as const) {
        if (pref === undefined) Zotero.Prefs.clear(PREF, true);
        else Zotero.Prefs.set(PREF, pref, true);
        button.click();
        assert.notEqual(menu.style.display, "none", `${name}: menu opens`);
        assert.equal(keysIn(note), keys, `${name}: key text`);
        if (keys) {
          const label = note.ownerDocument!.createRange();
          label.selectNodeContents(note.firstChild!);
          const row = note.getBoundingClientRect();
          const hint = note
            .querySelector(".llm-menu-item-keys")!
            .getBoundingClientRect();
          const text = label.getBoundingClientRect();
          assert.isAtLeast(hint.left, text.right, `${name}: beside the label`);
          assert.isAtMost(hint.right, row.right, `${name}: inside the item`);
          assert.isBelow(
            Math.abs(hint.bottom - text.bottom),
            3,
            `${name}: on the same line`,
          );
        }
        button.click();
        assert.equal(menu.style.display, "none", `${name}: menu closes`);
      }
    }
  });
});
