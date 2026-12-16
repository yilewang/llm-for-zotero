import { assert } from "chai";
import type { WorkflowTestApi } from "../../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;

describe("measurement: opening chat and typing", function () {
  this.timeout(120000);

  it("accepts typing on the first usable frame and keeps the draft", async function () {
    if (Services.env.get("LLM_FOR_ZOTERO_OPENING_BENCH") !== "1") {
      this.skip();
      return;
    }
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    const api = Zotero.LLMForZotero.api.workflowTest as WorkflowTestApi;
    const win = Zotero.getMainWindow();
    const details = win.document.getElementById("zotero-item-details");
    const section = () => details.querySelector(".llm-dedicated-chat-pane");
    const layout = "extensions.zotero.llmforzotero.sidebarLayout";
    const previous = Zotero.Prefs.get(layout, true);
    const samples = [];
    const now = () => win.performance.now();
    const frame = (host: Window) =>
      new Promise<void>((resolve) =>
        host.requestAnimationFrame(() => resolve()),
      );

    await api.reset();
    Zotero.Prefs.set(layout, "independent", true);
    const paper = await api.createPaperWithPdfFixture({
      title: "Opening chat",
    });
    try {
      const id = paper.parentItemId;
      await win.ZoteroPane.selectItem(id);
      const toggle = () => {
        const button = Array.from<Element>(
          details.sidenav.querySelectorAll("[data-pane]"),
        ).find(
          (node) => node.getAttribute("data-pane") === section()?.dataset.pane,
        );
        assert.isOk(button, "chat rail icon exists");
        button!.dispatchEvent(
          new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
        );
      };
      const visible = () =>
        !details.sidenav._collapsed &&
        win.document.documentElement.getAttribute("data-llm-pane-view") ===
          "chat";
      if (visible()) toggle();
      for (const surface of ["sidebar", "window"] as const) {
        const sidebar = surface === "sidebar";
        const getInput = (): HTMLTextAreaElement | null => {
          const root = sidebar
            ? visible() && section()
            : Zotero.LLMForZotero.data.standaloneWindow?.document.querySelector(
                ".llm-standalone-content",
              );
          if (!root) return null;
          const panel = root.querySelector("#llm-main");
          if (
            !panel?.dataset.handlersInitialized ||
            panel.dataset.basePaperItemId !== String(id) ||
            panel.dataset.ownershipBlocked
          )
            return null;
          const input = panel.querySelector("#llm-input");
          return input &&
            !input.disabled &&
            input.getBoundingClientRect().height > 0
            ? input
            : null;
        };
        for (let run = 0; run < 6; run++) {
          await Zotero.Promise.delay(250);
          const start = now();
          if (sidebar) toggle();
          else api.beginOpenStandaloneForTest(id);
          let input: HTMLTextAreaElement | null;
          do {
            await frame(win);
            input = getInput();
            if (now() - start > 10000) assert.fail(`${surface} did not open`);
          } while (!input);
          const readyMs = now() - start;
          const host = input.ownerDocument.defaultView!;
          const inputMs = [];
          const frameMs = [];
          let draft = "";
          for (const letter of "What is the result?") {
            const before = now();
            draft += letter;
            input.value = draft;
            input.dispatchEvent(new win.Event("input", { bubbles: true }));
            inputMs.push(now() - before);
            await frame(host);
            frameMs.push(now() - before);
            assert.equal(
              getInput()?.value,
              draft,
              "the next frame keeps the input",
            );
          }
          await Zotero.Promise.delay(200);
          assert.equal(getInput()?.value, draft, "the draft survives opening");
          samples.push({ surface, run, readyMs, inputMs, frameMs });
          input.value = "";
          input.dispatchEvent(new win.Event("input", { bubbles: true }));
          if (sidebar) toggle();
          else await api.closeStandalone();
        }
      }
      await Zotero.File.putContentsAsync(
        `${Zotero.DataDirectory.dir}/chat-opening.json`,
        JSON.stringify(samples, null, 2),
      );
    } finally {
      await api.closeStandalone();
      await api.cleanupFixture(paper);
      await api.reset();
      if (previous === undefined) Zotero.Prefs.clear(layout, true);
      else Zotero.Prefs.set(layout, previous, true);
    }
  });
});
