import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The composer's one model button shows the model name and the effort word,
 * then the name and an effort gauge, then the gauge alone as the row runs
 * short. The name is always shown in full or hidden. In a narrow
 * sidebar: the row kept both as text and clipped the model name
 * ("GPT-6.1-SoXHigh"). This sweeps the panel width and checks the rule at
 * every step.
 */

declare const Zotero: any;

const PREFIX = "extensions.zotero.llmforzotero.";

function entry(model: string): CodexAppServerModelCatalogEntry {
  return {
    id: model,
    model,
    displayName: model,
    description: "",
    hidden: false,
    supportedReasoningEfforts: ["low", "high", "xhigh"],
    isDefault: true,
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "2x speed, increased usage",
      },
    ],
  };
}

describe("workflow: composer model button collapses to its gauge", function () {
  this.timeout(120_000);
  let api: WorkflowTestApi;
  let win: any;
  let fixture: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >;
  let previous: Map<string, unknown>;
  let savedPaneWidth = "";
  const settings: Record<string, string | boolean> = {
    enableCodexAppServerMode: true,
    conversationSystem: "codex",
    codexAppServerModel: "gpt-6.1-sol",
    codexAppServerReasoning: "xhigh",
    codexAppServerServiceTier: "default",
    codexAppServerPath: "/workflow/codex",
    lastUsedRuntimeMode: "chat",
  };

  async function until<T>(
    read: () => T,
    label: string,
  ): Promise<NonNullable<T>> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value as NonNullable<T>;
      await Zotero.Promise.delay(40);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  async function openPanel(): Promise<HTMLElement> {
    win.Zotero_Tabs?.select?.("zotero-pane");
    await win.ZoteroPane.selectItem(fixture.parentItemId);
    const details = win.document.getElementById("zotero-item-details");
    const section = await until(
      () => details.querySelector(".llm-dedicated-chat-pane"),
      "the chat section",
    );
    if (
      win.document.documentElement.getAttribute("data-llm-pane-view") !==
        "chat" ||
      details.sidenav._collapsed
    ) {
      const button = Array.from(
        details.sidenav.querySelectorAll("[data-pane]"),
      ).find(
        (node: any) => node.getAttribute("data-pane") === section.dataset.pane,
      ) as Element;
      button.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, button: 0 }),
      );
    }
    return until(() => {
      const panel = section.querySelector("#llm-main") as HTMLElement | null;
      return panel?.dataset.handlersInitialized &&
        panel.getBoundingClientRect().width > 0
        ? panel
        : null;
    }, "the sidebar chat panel");
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    api.configureCodexModelCatalogs([{ models: [entry("gpt-6.1-sol")] }]);
    const pane = win.document.getElementById("zotero-item-pane");
    savedPaneWidth = pane?.getAttribute("width") || "";
    pane?.setAttribute("width", "720");
    fixture = await api.createPaperWithPdfFixture({
      title: "Composer collapse",
      pdfTitle: "Composer collapse fixture",
    });
  });

  after(async function () {
    const panel = (await openPanel().catch(() => null)) as HTMLElement | null;
    if (panel) panel.style.maxWidth = "";
    const pane = win.document.getElementById("zotero-item-pane");
    if (savedPaneWidth) pane?.setAttribute("width", savedPaneWidth);
    else pane?.removeAttribute("width");
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else
        Zotero.Prefs.set(
          PREFIX + key,
          value as string | number | boolean,
          true,
        );
    }
  });

  async function sweep(fast: boolean): Promise<void> {
    Zotero.Prefs.set(
      PREFIX + "codexAppServerServiceTier",
      fast ? "priority" : "default",
      true,
    );
    const panel = await openPanel();
    const model = panel.querySelector("#llm-model-toggle") as HTMLElement;
    const slot = panel.querySelector("#llm-model-dropdown") as HTMLElement;
    // Load Codex's catalog the way the model card does, then close it.
    model.click();
    await until(
      () => api.getCodexModelCatalogRequests().length > 0,
      "Codex's catalog",
    );
    await Zotero.Promise.delay(200);
    model.click();
    const view = panel.ownerDocument.defaultView!;
    const fontScale =
      parseFloat(
        view.getComputedStyle(panel)!.getPropertyValue("--llm-font-scale"),
      ) || 1;
    const modes = ["full", "gauge", "icon"];
    const problems: string[] = [];
    const seen = new Set<string>();
    let lastRank = 0;
    for (let width = 420; width >= 200; width -= 4) {
      panel.style.maxWidth = `${width}px`;
      await Zotero.Promise.delay(150);
      const mode = model.dataset.labelMode || "";
      const rank = modes.indexOf(mode);
      seen.add(mode);
      if (rank < 0) {
        problems.push(`${width}px: label mode "${mode}"`);
        continue;
      }
      // Narrowing only ever steps full → gauge → icon.
      if (rank < lastRank) problems.push(`${width}px: back to ${mode}`);
      lastRank = Math.max(lastRank, rank);
      const collapsed = model.classList.contains("llm-model-btn-collapsed");
      if (collapsed !== (mode === "icon")) {
        problems.push(`${width}px: ${mode} with collapsed class ${collapsed}`);
      }
      const slotWidth = slot.getBoundingClientRect().width;
      if (slotWidth > 140 + 80 * fontScale + 0.5) {
        problems.push(`${width}px: slot ${slotWidth}px wide`);
      }
      const name = model.querySelector<HTMLElement>(".llm-model-btn-name");
      const label = model.dataset.modelLabel!;
      if (
        !model.title.includes(label) ||
        !model.getAttribute("aria-label")?.includes(label)
      ) {
        problems.push(
          `${width}px: missing model name in tooltip or accessible label`,
        );
      }
      if (mode === "icon") {
        if (name || model.textContent?.trim())
          problems.push(`${width}px: text beside the lone gauge`);
      } else {
        const clipped = model.scrollWidth - model.clientWidth;
        if (clipped > 0) {
          problems.push(
            `${width}px: "${model.textContent}" clipped by ${clipped}px (${mode})`,
          );
        }
        if (name && name.scrollWidth > name.clientWidth)
          problems.push(`${width}px: truncated name in ${mode} mode`);
        if (name?.textContent !== model.dataset.modelLabel) {
          problems.push(`${width}px: name shown "${name?.textContent}"`);
        }
      }
      if (mode === "full") {
        const effort = model.querySelector(".llm-model-btn-effort");
        if (effort?.textContent !== model.dataset.effortLabel) {
          problems.push(`${width}px: effort shown "${effort?.textContent}"`);
        }
      } else {
        // The gauge's needle sits at the chat's level.
        const gauge = model.querySelector<HTMLElement>(".llm-model-btn-gauge");
        if (gauge?.dataset.effortLevel !== "xhigh") {
          problems.push(
            `${width}px: gauge level ${gauge?.dataset.effortLevel}`,
          );
        }
        const mask = gauge
          ? String(view.getComputedStyle(gauge)!.maskImage)
          : "";
        if (!mask.includes("action-effort-gauge-xhigh")) {
          problems.push(`${width}px: gauge icon ${mask}`);
        }
      }
      // The speed bolt shows beside the effort in every mode while Fast is on.
      const bolt = model.querySelector<HTMLElement>(".llm-model-btn-bolt");
      const boltShown = Boolean(bolt && bolt.getBoundingClientRect().width > 0);
      if (boltShown !== fast) {
        problems.push(`${width}px: ${mode} Fast bolt shown ${boltShown}`);
      }
    }
    panel.style.maxWidth = "420px";
    await until(
      () => model.dataset.labelMode === "full",
      "full label after widening",
    );
    assert.equal(
      view.getComputedStyle(model, "::after")!.maskImage,
      "none",
      "no dropdown arrow next to the model",
    );
    assert.isTrue(seen.has("full"), "a wide panel shows name and effort word");
    assert.isTrue(seen.has("gauge"), "a narrower panel shows name and gauge");
    assert.isTrue(seen.has("icon"), "a narrow panel shows the gauge alone");
    assert.equal(model.dataset.fast, fast ? "true" : "");
    assert.deepEqual(problems, []);
  }

  it("never clips the model name: name and effort, name and gauge, or the gauge alone", async function () {
    await sweep(false);
  });

  it("never clips the model name with the speed bolt shown", async function () {
    await sweep(true);
  });
});
