import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: custom endpoint reasoning defaults", function () {
  this.timeout(30000);
  it("renders Auto, selects Max, and preserves it through remount", async function () {
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const prefix = "extensions.zotero.llmforzotero.";
    const base = "https://relay.example/v1";
    const settings: Record<string, unknown> = {
      conversationSystem: "upstream",
      lastUsedModelEntryId: "workflow-astra-model",
      lastUsedReasoningLevel: "none",
      lastUsedReasoningLevelByProvider: "{}",
      modelProviderGroupsMigrationVersion: 3,
      modelProviderGroups: JSON.stringify([
        {
          id: "workflow-astra",
          authMode: "api_key",
          apiBase: base,
          apiKey: "workflow-test",
          providerProtocol: "responses_api",
          models: [
            {
              id: "workflow-astra-model",
              model: "gpt-6-astra",
              temperature: 0.3,
              outputTokenLimit: { mode: "auto" },
            },
          ],
        },
      ]),
    };
    const previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(prefix + key, true),
      ]),
    );
    let fixture: WorkflowTestFixture | undefined;
    await api.reset();
    try {
      for (const [key, value] of Object.entries(settings))
        Zotero.Prefs.set(
          prefix + key,
          value as string | number | boolean,
          true,
        );
      fixture = await api.createPaperWithPdfFixture({
        title: "Reasoning default",
        pdfTitle: "Reasoning PDF",
      });
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const doc = Zotero.getMainWindow().document;
      const body = doc.querySelector(
        `[data-workflow-panel-id="${panel.panelId}"]`,
      )!;
      const button =
        body.querySelector<HTMLButtonElement>("#llm-model-toggle")!;
      assert.equal(button.dataset.effortLabel, "Auto");
      // The model button opens its menu on the effort page: Auto first,
      // checked, then the model's levels.
      button.click();
      const page = body.querySelector<HTMLElement>(
        "#llm-model-menu .llm-model-picker-levels",
      )!;
      assert.isOk(page, "the menu opens on its effort page");
      const rows = Array.from(
        page.querySelectorAll(".llm-model-picker-level"),
      ) as HTMLButtonElement[];
      const names = rows.map((row) => (row.textContent || "").trim());
      assert.equal(names[0], "Auto");
      assert.isTrue(rows[0].classList.contains("llm-model-picker-level-on"));
      assert.isFalse(names.some((level) => /off/i.test(level)));
      const maxRow = rows.find((row) =>
        /^max$/i.test((row.textContent || "").trim()),
      );
      assert.isOk(maxRow, "Astra must offer Max");
      maxRow!.click();
      assert.match(button.dataset.effortLabel || "", /^max$/i);
      const remounted = await api.remountPanel(panel.panelId);
      const restored = doc.querySelector(
        `[data-workflow-panel-id="${remounted.panelId}"] #llm-model-toggle`,
      ) as HTMLButtonElement;
      assert.match(restored.dataset.effortLabel || "", /^max$/i);
    } finally {
      if (fixture) await api.cleanupFixture(fixture);
      await api.reset();
      for (const [key, value] of previous) {
        if (value === undefined) Zotero.Prefs.clear(prefix + key, true);
        else Zotero.Prefs.set(prefix + key, value, true);
      }
    }
  });
});
