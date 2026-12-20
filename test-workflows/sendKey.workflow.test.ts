import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The send key (#642): Settings › Keyboard shortcuts chooses whether Enter
 * or Cmd/Ctrl+Enter sends in the chat box, and the steer key (its default
 * follows that choice) steers a running answer. The panel's real composer,
 * queue bar and steering path run; sends stop at the provider boundary and
 * the turn's model is scripted.
 */

declare const Zotero: any;

const PREF_PREFIX = "extensions.zotero.llmforzotero.";
const SAVED_PREFS = ["sendKey", "shortcutSteer"];

const isMac = () => Boolean(Zotero.isMac);
const accel = (extra: KeyboardEventInit = {}): KeyboardEventInit => ({
  key: "Enter",
  code: "Enter",
  ...(isMac() ? { metaKey: true } : { ctrlKey: true }),
  ...extra,
});
const accelLabel = (shift = false) =>
  isMac() ? `${shift ? "⇧" : ""}⌘Enter` : `Ctrl+${shift ? "Shift+" : ""}Enter`;

describe("workflow: the send key", function () {
  this.timeout(90_000);

  let api: WorkflowTestApi;
  const saved = new Map<string, unknown>();

  before(function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    for (const name of SAVED_PREFS) {
      saved.set(name, Zotero.Prefs.get(PREF_PREFIX + name, true));
    }
  });

  afterEach(function () {
    for (const [name, value] of saved) {
      if (value === undefined) Zotero.Prefs.clear(PREF_PREFIX + name, true);
      else Zotero.Prefs.set(PREF_PREFIX + name, value, true);
    }
  });

  async function withPanel<T>(
    run: (panelId: string) => Promise<T>,
  ): Promise<T> {
    const fixture = await api.createPaperWithPdfFixture({
      title: "Send key fixture",
      pages: ["A disposable paper for send key tests."],
    });
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      return await run(panel.panelId);
    } finally {
      await api.cleanupFixture(fixture);
    }
  }

  it("sends with Enter by default, and with Cmd/Ctrl+Enter once chosen", async function () {
    await withPanel(async (panelId) => {
      Zotero.Prefs.set(PREF_PREFIX + "sendKey", "enter", true);
      Zotero.Prefs.set(PREF_PREFIX + "shortcutSteer", "auto", true);
      const enterMode = await api.pressComposerKeys({
        panelId,
        presses: [
          {
            label: "Shift+Enter",
            text: "line one",
            init: { key: "Enter", code: "Enter", shiftKey: true },
          },
          {
            label: "Enter while choosing characters",
            text: "ni hao",
            init: { key: "Enter", code: "Enter", isComposing: true },
          },
          {
            label: "Enter",
            text: "enter-mode question",
            init: { key: "Enter", code: "Enter" },
          },
        ],
      });
      const m1 = JSON.stringify(enterMode);
      assert.deepInclude(
        enterMode[0],
        { defaultPrevented: false, sent: false },
        m1,
      );
      assert.deepInclude(
        enterMode[1],
        { defaultPrevented: false, sent: false },
        m1,
      );
      assert.deepInclude(
        enterMode[2],
        {
          defaultPrevented: true,
          sent: true,
          sentQuestion: "enter-mode question",
        },
        m1,
      );

      Zotero.Prefs.set(PREF_PREFIX + "sendKey", "accelEnter", true);
      const accelMode = await api.pressComposerKeys({
        panelId,
        presses: [
          {
            label: "Enter",
            text: "line one",
            init: { key: "Enter", code: "Enter" },
          },
          {
            label: "Shift+Enter",
            text: "line one",
            init: { key: "Enter", code: "Enter", shiftKey: true },
          },
          {
            label: "Cmd/Ctrl+Enter",
            text: "accel-mode question",
            init: accel(),
          },
        ],
      });
      const m2 = JSON.stringify(accelMode);
      assert.deepInclude(
        accelMode[0],
        { defaultPrevented: false, sent: false },
        m2,
      );
      assert.deepInclude(
        accelMode[1],
        { defaultPrevented: false, sent: false },
        m2,
      );
      assert.deepInclude(
        accelMode[2],
        {
          defaultPrevented: true,
          sent: true,
          sentQuestion: "accel-mode question",
        },
        m2,
      );
    });
  });

  it("queues with the send key and steers with the default steer key, and the hints name them (Enter mode)", async function () {
    Zotero.Prefs.set(PREF_PREFIX + "sendKey", "enter", true);
    Zotero.Prefs.set(PREF_PREFIX + "shortcutSteer", "auto", true);
    await withPanel(async (panelId) => {
      const result = await api.exerciseSteeringReplay({
        panelId,
        byKeys: true,
      });
      const m = JSON.stringify(result);
      assert.equal(
        result.queueHint,
        `Enter queues · ${accelLabel()} steers now`,
        m,
      );
      assert.equal(
        result.steerButtonTitle,
        `Send into the running turn now (${accelLabel()})`,
        m,
      );
      assert.deepEqual(
        result.storedSteerTexts,
        ["Focus on the methods section only."],
        m,
      );
      assert.deepEqual(result.queueAfterTurn, [], m);
    });
  });

  it("queues with Cmd/Ctrl+Enter and steers with Cmd/Ctrl+Shift+Enter once Cmd/Ctrl+Enter sends", async function () {
    Zotero.Prefs.set(PREF_PREFIX + "sendKey", "accelEnter", true);
    Zotero.Prefs.set(PREF_PREFIX + "shortcutSteer", "auto", true);
    await withPanel(async (panelId) => {
      const result = await api.exerciseSteeringReplay({
        panelId,
        byKeys: true,
      });
      const m = JSON.stringify(result);
      assert.equal(
        result.queueHint,
        `${accelLabel()} queues · ${accelLabel(true)} steers now`,
        m,
      );
      assert.equal(
        result.steerButtonTitle,
        `Send into the running turn now (${accelLabel(true)})`,
        m,
      );
      assert.deepEqual(
        result.storedSteerTexts,
        ["Focus on the methods section only."],
        m,
      );
    });
  });

  it("keeps a steer key the user recorded when the send key changes", async function () {
    Zotero.Prefs.set(PREF_PREFIX + "shortcutSteer", "Alt+Enter", true);
    const altLabel = isMac() ? "⌥Enter" : "Alt+Enter";
    for (const sendKey of ["enter", "accelEnter"]) {
      Zotero.Prefs.set(PREF_PREFIX + "sendKey", sendKey, true);
      await withPanel(async (panelId) => {
        const result = await api.exerciseSteeringReplay({
          panelId,
          byKeys: true,
        });
        const m = JSON.stringify(result);
        const send = sendKey === "enter" ? "Enter" : accelLabel();
        assert.equal(
          result.queueHint,
          `${send} queues · ${altLabel} steers now`,
          m,
        );
        assert.deepEqual(
          result.storedSteerTexts,
          ["Focus on the methods section only."],
          m,
        );
      });
    }
  });
});
