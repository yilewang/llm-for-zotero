import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The composer row shows the model name and effort as text together, or
 * both as icons once the row runs short. Seen live on a Codex chat in a
 * narrow sidebar: the row kept both as text and clipped the model name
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

describe("workflow: composer model and effort collapse together", function () {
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
    const effort = panel.querySelector(
      "#llm-reasoning-toggle",
    ) as HTMLButtonElement;
    // Load Codex's catalog the way the effort menu does, then close it.
    effort.click();
    await until(
      () => api.getCodexModelCatalogRequests().length > 0,
      "Codex's catalog",
    );
    await Zotero.Promise.delay(200);
    effort.click();
    const model = panel.querySelector("#llm-model-toggle") as HTMLElement;
    const problems: string[] = [];
    let sawFull = false;
    let sawIcons = false;
    for (let width = 420; width >= 200; width -= 4) {
      panel.style.maxWidth = `${width}px`;
      await Zotero.Promise.delay(150);
      const modelIcon = model.classList.contains("llm-model-btn-collapsed");
      const effortIcon = effort.classList.contains(
        "llm-reasoning-btn-collapsed",
      );
      if (modelIcon !== effortIcon) {
        problems.push(
          `${width}px: model icon ${modelIcon}, effort icon ${effortIcon}`,
        );
      }
      if (!modelIcon) {
        sawFull = true;
        const clipped = model.scrollWidth - model.clientWidth;
        if (clipped > 1) {
          problems.push(
            `${width}px: "${model.textContent}" clipped by ${clipped}px (effort "${effort.textContent}")`,
          );
        }
      } else {
        sawIcons = true;
        // The collapsed effort is a gauge at the chat's level, with the
        // speed badge while Fast is on.
        const view = panel.ownerDocument.defaultView!;
        const icon = view.getComputedStyle(effort, "::before")!;
        const badge = view.getComputedStyle(effort, "::after")!;
        if (effort.dataset.effortLevel !== "xhigh") {
          problems.push(
            `${width}px: gauge level ${effort.dataset.effortLevel}`,
          );
        }
        if (!String(icon.maskImage).includes("action-effort-gauge-xhigh")) {
          problems.push(`${width}px: collapsed icon ${icon.maskImage}`);
        }
        const badgeShown =
          badge.content !== "none" && parseFloat(badge.width) > 0;
        if (badgeShown !== fast) {
          problems.push(`${width}px: Fast badge shown ${badgeShown}`);
        }
      }
    }
    assert.isTrue(sawFull, "a wide panel shows the labels as text");
    assert.isTrue(sawIcons, "a narrow panel shows the labels as icons");
    if (fast) {
      assert.isTrue(
        effort.classList.contains("llm-reasoning-btn-fast"),
        "the bolt shows",
      );
    }
    assert.deepEqual(problems, []);
  }

  it("never clips the model name: both labels fit as text, or both are icons", async function () {
    await sweep(false);
  });

  it("never clips the model name with the speed bolt shown", async function () {
    await sweep(true);
  });
});
