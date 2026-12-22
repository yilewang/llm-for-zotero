import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

const prefix = "extensions.zotero.llmforzotero.";
const groupId = "workflow-codex-direct-discovery";
const newRowId = "workflow-codex-direct-new";
const rowSelector = `[data-llm-provider-row="${groupId}"]`;

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(50);
  assert.isTrue(check(), message);
}

describe("workflow: Codex Direct model discovery in Preferences", function () {
  this.timeout(30000);
  let api: WorkflowTestApi;
  let preferences: Window | undefined;
  let previous: Map<string, unknown>;

  const settings = {
    modelProviderGroupsMigrationVersion: 3,
    lastUsedModelEntryId: "workflow-codex-direct-old",
    modelProviderGroups: JSON.stringify([
      {
        id: groupId,
        authMode: "codex_auth",
        providerProtocol: "codex_responses",
        apiBase: "https://chatgpt.com/backend-api/codex/responses",
        apiKey: "",
        models: [
          { id: "workflow-codex-direct-old", model: "gpt-6-astra" },
          { id: newRowId, model: "" },
        ],
      },
    ]),
  };

  async function openPreferences(): Promise<Window> {
    preferences = (Zotero.Utilities.Internal as any).openPreferences(
      "llmforzotero-preferences",
    );
    await waitFor(
      () => Boolean(preferences?.document.querySelector(rowSelector)),
      "Codex Direct provider card must render",
    );
    const row = preferences!.document.querySelector(rowSelector)!;
    if (row.getAttribute("data-open") !== "true")
      row.querySelector<HTMLButtonElement>(".llm-pref-row-toggle")!.click();
    return preferences!;
  }

  async function closePreferences(): Promise<void> {
    preferences?.close();
    await waitFor(
      () => !Services.wm.getMostRecentWindow("zotero:pref"),
      "Preferences must close",
    );
    preferences = undefined;
  }

  const listed = (win: Window, model: string) =>
    win.document.querySelector<HTMLElement>(
      `${rowSelector} [data-model="${model}"]`,
    );

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(prefix + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(prefix + key, value, true);
  });

  afterEach(async function () {
    await closePreferences();
    await api.reset();
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(prefix + key, true);
      else
        Zotero.Prefs.set(
          prefix + key,
          value as string | number | boolean,
          true,
        );
    }
  });

  for (const cachedClientVersion of ["0.0.0", "0.200.0"]) {
    it(`offers GPT-6.1 Sol when the local cache version is ${cachedClientVersion}`, async function () {
      api.configureCodexDirectCatalog({ cachedClientVersion });
      const win = await openPreferences();
      await waitFor(
        () => Boolean(listed(win, "gpt-6.1-sol")),
        "Settings must list GPT-6.1 Sol from the live catalog",
      );
      assert.include(listed(win, "gpt-6.1-sol")!.textContent!, "GPT-6.1-Sol");
      assert.lengthOf(
        win.document.querySelectorAll(
          `${rowSelector} [data-model="gpt-6-astra"]`,
        ),
        1,
        "a model saved earlier is listed once",
      );
      const offered = () => api.getOfferedModels().map((entry) => entry.model);
      assert.includeMembers(offered(), ["gpt-6.1-sol", "gpt-6-astra"]);
      const expectedVersion =
        cachedClientVersion === "0.0.0" ? "0.162.1" : cachedClientVersion;
      assert.isNotEmpty(api.getCodexDirectCatalogRequests());
      for (const url of api.getCodexDirectCatalogRequests())
        assert.equal(
          new URL(url).searchParams.get("client_version"),
          expectedVersion,
        );

      listed(win, "gpt-6.1-sol")!
        .querySelector<HTMLInputElement>(".llm-pref-switch")!
        .click();
      assert.notInclude(offered(), "gpt-6.1-sol");
      await closePreferences();
      const reopened = await openPreferences();
      await waitFor(
        () =>
          listed(reopened, "gpt-6.1-sol")?.getAttribute("data-shown") ===
          "false",
        "the choice to hide it must survive reopening Preferences",
      );
    });
  }
});
