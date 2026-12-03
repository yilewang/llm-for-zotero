import { assert } from "chai";
import { config } from "../package.json";
import {
  DEFAULT_STANDALONE_SHORTCUT,
  STANDALONE_SHORTCUT_PREF,
  formatShortcut,
  installStandaloneShortcut,
  parseShortcut,
  removeStandaloneShortcut,
  serializeShortcut,
  shortcutFromKeyEvent,
  watchStandaloneShortcutPref,
} from "../src/modules/standaloneShortcut";

const PREF = `${config.prefsPrefix}.${STANDALONE_SHORTCUT_PREF}`;

type KeyPress = { key: string; code: string; keyCode: number };

/** A trusted key press, as the person makes it; XUL keys ignore synthetic events. */
function pressKeys(
  win: Window,
  modifiers: { key: string; code: string }[],
  press: KeyPress,
): void {
  const tip = (Components.classes as any)[
    "@mozilla.org/text-input-processor;1"
  ].createInstance((Components.interfaces as any).nsITextInputProcessor);
  assert.isTrue(tip.beginInputTransactionForTests(win));
  const KeyboardEventCtor = (win as any).KeyboardEvent;
  const mods = modifiers.map((m) => new KeyboardEventCtor("", m));
  for (const mod of mods) tip.keydown(mod);
  const event = new KeyboardEventCtor("", press);
  tip.keydown(event);
  tip.keyup(event);
  for (const mod of mods.reverse()) tip.keyup(mod);
}

const CTRL = { key: "Control", code: "ControlLeft" };
const META = { key: "Meta", code: "MetaLeft" };
const ALT = { key: "Alt", code: "AltLeft" };
const SHIFT = { key: "Shift", code: "ShiftLeft" };

describe("workflow: standalone window shortcut (#296)", function () {
  this.timeout(30000);

  let savedPref: unknown;
  beforeEach(function () {
    savedPref = Zotero.Prefs.get(PREF, true);
  });
  afterEach(function () {
    if (typeof savedPref === "string") Zotero.Prefs.set(PREF, savedPref, true);
    else Zotero.Prefs.clear(PREF, true);
  });

  it("reads, writes and shows shortcuts", function () {
    const parsed = parseShortcut(DEFAULT_STANDALONE_SHORTCUT);
    assert.deepEqual(parsed, { modifiers: ["Accel", "Shift"], key: "L" });
    assert.equal(formatShortcut(parsed!, false), "Ctrl+Shift+L");
    assert.equal(formatShortcut(parsed!, true), "Cmd+Shift+L");
    assert.equal(
      serializeShortcut(parseShortcut("shift + alt + k")!),
      "Alt+Shift+K",
    );
    assert.equal(serializeShortcut(parseShortcut("F9")!), "F9");
    // A letter alone, or with Shift only, would fire while typing.
    assert.isNull(parseShortcut("K"));
    assert.isNull(parseShortcut("Shift+K"));
    assert.isNull(parseShortcut("Accel+Shift+Enter"));
    assert.isNull(parseShortcut("Hyper+K"));
    assert.isNull(parseShortcut(""));
  });

  it("records the physical key, so Option and Shift do not change the letter", function () {
    const base = {
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    };
    assert.equal(
      serializeShortcut(
        shortcutFromKeyEvent(
          { ...base, code: "KeyK", key: "˚", altKey: true, metaKey: true },
          true,
        )!,
      ),
      "Accel+Alt+K",
    );
    assert.equal(
      serializeShortcut(
        shortcutFromKeyEvent(
          { ...base, code: "Digit7", key: "&", ctrlKey: true, shiftKey: true },
          false,
        )!,
      ),
      "Accel+Shift+7",
    );
    assert.isNull(
      shortcutFromKeyEvent({ ...base, code: "KeyK", key: "k" }, false),
    );
  });

  it("opens on the chosen keys, follows a change at once, and can be turned off", async function () {
    const win = Zotero.getMainWindow() as unknown as Window;
    const doc = win.document;
    win.focus();
    let opened = 0;
    const onCommand = () => {
      opened += 1;
    };
    const accel = Zotero.isMac ? META : CTRL;
    // Registered after the plugin's own watcher, so on each change this
    // test's key, not the real one that opens the window, is the last put in.
    const stopWatching = watchStandaloneShortcutPref(() =>
      installStandaloneShortcut(doc, onCommand),
    );
    try {
      Zotero.Prefs.set(PREF, "Accel+Alt+K", true);
      installStandaloneShortcut(doc, onCommand);
      pressKeys(win, [accel, ALT], { key: "k", code: "KeyK", keyCode: 75 });
      assert.equal(opened, 1, "the chosen keys open the window");

      assert.equal(
        doc.querySelectorAll('[id="llmforzotero-keyset"]').length,
        1,
      );

      Zotero.Prefs.set(PREF, "Accel+Shift+Y", true);
      pressKeys(win, [accel, ALT], { key: "k", code: "KeyK", keyCode: 75 });
      assert.equal(opened, 1, "the old keys no longer open it");
      pressKeys(win, [accel, SHIFT], { key: "Y", code: "KeyY", keyCode: 89 });
      assert.equal(opened, 2, "the new keys open it without a restart");

      Zotero.Prefs.set(PREF, "", true);
      assert.isNull(doc.getElementById("llmforzotero-key-open-standalone"));
      pressKeys(win, [accel, SHIFT], { key: "Y", code: "KeyY", keyCode: 89 });
      assert.equal(opened, 2, "a turned-off shortcut does nothing");
    } finally {
      // afterEach restores the pref, and the plugin's own watcher then puts
      // the real shortcut back.
      stopWatching();
    }
  });

  it("removes the key an older version left in the main keyset", function () {
    const doc = Zotero.getMainWindow().document;
    const legacy = (doc as any).createXULElement("key");
    legacy.id = "llmforzotero-key-standalone";
    doc.getElementById("mainKeyset")?.appendChild(legacy);
    installStandaloneShortcut(doc, () => {});
    try {
      assert.isNull(doc.getElementById("llmforzotero-key-standalone"));
      assert.isNotNull(doc.getElementById("llmforzotero-key-open-standalone"));
    } finally {
      // Turning it off and back on (afterEach) brings the real one back.
      removeStandaloneShortcut(doc);
      Zotero.Prefs.set(PREF, "", true);
    }
  });
});
