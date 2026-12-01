import { assert } from "chai";

declare const Zotero: any;

const REF = "llmforzotero";

async function waitFor(
  check: () => boolean,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await Zotero.Promise.delay(50);
  }
  assert.isTrue(check(), message);
}

describe("workflow: number fields in Settings", function () {
  this.timeout(60000);
  let win: Window | null = null;
  // The idle timeout shows only for a local MinerU server with a start
  // command, so the test chooses that and puts the prefs back afterwards.
  const MINERU_PREFS: Record<string, unknown> = {
    mineruEnabled: true,
    mineruMode: "local",
    mineruLocalServerCommand: "true",
  };
  const savedPrefs = new Map<string, unknown>();

  before(function () {
    for (const [key, value] of Object.entries(MINERU_PREFS)) {
      const name = `extensions.zotero.${REF}.${key}`;
      savedPrefs.set(name, Zotero.Prefs.get(name, true));
      Zotero.Prefs.set(name, value, true);
    }
  });

  after(async function () {
    if (win && !win.closed) {
      win.close();
      await waitFor(() => Boolean(win?.closed), 10000, "preferences close");
    }
    for (const [name, value] of savedPrefs) {
      if (value === undefined) Zotero.Prefs.clear(name, true);
      else Zotero.Prefs.set(name, value, true);
    }
  });

  // Each number field is one box holding the value and its unit (500 MB):
  // no native spinner, the bare input inside draws no border of its own, and
  // the value and unit sit on one centred line inside the box.
  const checkField = (inputId: string, unit: string) => {
    const input = win!.document.getElementById(inputId) as HTMLInputElement;
    assert.isOk(input, `${inputId} exists`);
    const box = input.parentElement as HTMLElement;
    assert.isTrue(box.classList.contains("llm-num-field"), "boxed with a unit");
    const unitNode = box.querySelector(".llm-num-unit") as HTMLElement;
    assert.equal(unitNode?.textContent, unit);
    const style = win!.getComputedStyle(input)!;
    assert.equal(
      style.getPropertyValue("appearance"),
      "textfield",
      "no spinner",
    );
    assert.equal(style.getPropertyValue("border-top-style"), "none");
    const outer = box.getBoundingClientRect();
    assert.isAbove(outer.height, 0, "the field is laid out");
    const boxStyle = win!.getComputedStyle(box)!;
    const top = outer.top + (parseFloat(boxStyle.borderTopWidth) || 0);
    const bottom = outer.bottom - (parseFloat(boxStyle.borderBottomWidth) || 0);
    for (const part of [input, unitNode]) {
      const rect = part.getBoundingClientRect();
      assert.isAtLeast(rect.left, outer.left, `${unit}: inside on the left`);
      assert.isAtMost(rect.right, outer.right, `${unit}: inside on the right`);
      assert.closeTo(
        rect.top - top,
        bottom - rect.bottom,
        1,
        `${unit}: centred vertically`,
      );
    }
    const inputRect = input.getBoundingClientRect();
    const unitRect = unitNode.getBoundingClientRect();
    assert.isAtLeast(
      unitRect.left,
      inputRect.right,
      "the unit follows the value",
    );
    assert.isAtMost(unitRect.left - inputRect.right, 8, "and sits next to it");
  };

  const openTab = async (tab: string, inputId: string) => {
    (
      win!.document.querySelector(
        `[data-pref-tab="${tab}"]`,
      ) as HTMLButtonElement
    ).click();
    await waitFor(
      () =>
        (win!.document.getElementById(inputId)?.getBoundingClientRect()
          .height ?? 0) > 0,
      10000,
      `${inputId} shows`,
    );
  };

  it("shows Index size limit and Idle shutdown timeout as value-and-unit boxes", async function () {
    win = (Zotero.Utilities.Internal as any).openPreferences(
      `${REF}-preferences`,
    ) as Window;
    await waitFor(
      () =>
        Boolean(
          win?.document
            ?.querySelector(`#${REF}-library-text-index-status`)
            ?.textContent?.trim(),
        ),
      20000,
      "the settings script has bound the panes",
    );
    const budgetId = `${REF}-library-text-index-budget`;
    await openTab("customization", budgetId);
    assert.equal(
      win.document.getElementById(`${REF}-library-text-index-budget-label`)
        ?.textContent,
      "Index size limit",
    );
    checkField(budgetId, "MB");

    const idleId = `${REF}-mineru-local-server-idle-minutes`;
    await openTab("mineru", idleId);
    checkField(idleId, "min");
  });
});
