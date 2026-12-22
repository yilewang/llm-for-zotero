import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { getModelProviderGroups } from "../src/utils/modelProviders";

/**
 * The providers in Settings: a key is all a provider needs, its models follow
 * from it, and the page decides which of them the picker shows.
 */

const PREFIX = "extensions.zotero.llmforzotero.";
const ID = "workflow-provider-settings";
const RESELLER_MODELS = [
  "deepseek-ai/DeepSeek-V4",
  "Pro/deepseek-ai/DeepSeek-V4",
  "Qwen/Qwen4-32B",
  "Qwen/Qwen4-8B",
  "moonshotai/Kimi-K3",
];

async function waitFor(
  check: () => boolean,
  message: string,
  state: () => unknown = () => "",
): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), `${message} ${check() ? "" : state()}`);
}

describe("workflow: providers in Settings", function () {
  this.timeout(30000);
  let api: WorkflowTestApi;
  let win: any;
  let previous: Map<string, unknown>;

  const provider = (fields: Record<string, unknown> = {}) => ({
    id: ID,
    authMode: "api_key",
    providerProtocol: "openai_chat_compat",
    presetIdOverride: "deepseek",
    apiBase: "https://api.deepseek.com/anthropic",
    // The list of an earlier test must not answer for this one.
    apiKey: `workflow-key-${Date.now()}-${Math.random()}`,
    models: [],
    ...fields,
  });
  const list = (ids: string[], status = 200) =>
    api.configureModelCatalogFetch({
      status,
      body: { data: ids.map((id) => ({ id })) },
    });

  async function open(...groups: unknown[]): Promise<void> {
    Zotero.Prefs.set(
      PREFIX + "modelProviderGroups",
      JSON.stringify(groups),
      true,
    );
    await reopen();
  }
  async function reopen(): Promise<void> {
    await close();
    win = (Zotero.Utilities.Internal as any).openPreferences(
      "llmforzotero-preferences",
    );
    await waitFor(
      () => Boolean(adder()?.childElementCount),
      "the Models tab renders",
    );
  }
  async function close(): Promise<void> {
    win?.close();
    // Until it is gone for good, opening Preferences returns this same window.
    await waitFor(
      () => !Services.wm.getMostRecentWindow("zotero:pref"),
      "Preferences close",
    );
    win = undefined;
  }

  const adder = () =>
    win?.document.querySelector("#llmforzotero-add-provider") as HTMLElement;
  const row = (id = ID) =>
    win.document.querySelector(
      `[data-llm-provider-row="${id}"]`,
    ) as HTMLElement;
  const part = <T extends HTMLElement = HTMLElement>(selector: string) =>
    row().querySelector(selector) as T;
  const summary = () => part(".llm-pref-row-summary").textContent;
  const hint = () => part(".llm-pref-hint[role=status]");
  const key = () => part<HTMLInputElement>("input[type=password]");
  const modelRows = () =>
    Array.from(row().querySelectorAll("[data-model]")) as HTMLElement[];
  const model = (id: string) =>
    modelRows().find((line) => line.dataset.model === id)!;
  const maker = (name: string) => part(`[data-maker="${name}"]`);
  const toggleOpen = () => part(".llm-pref-row-toggle").click();
  const flip = (line: HTMLElement) =>
    line.querySelector<HTMLInputElement>(".llm-pref-switch")!.click();
  const type = (input: HTMLInputElement, value: string, ...types: string[]) => {
    input.value = value;
    for (const type of types)
      input.dispatchEvent(new win.Event(type, { bubbles: true }));
  };
  const addByHand = async (id: string) => {
    const button = (
      Array.from(
        row().querySelectorAll(".llm-pref-text-button"),
      ) as HTMLElement[]
    ).at(-1)!;
    button.click();
    const input = part<HTMLInputElement>('input[aria-label="Model ID"]');
    input.value = id;
    input.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await waitFor(() => Boolean(model(id)), `${id} joins the list`);
  };
  const offered = () => api.getOfferedModels().map((entry) => entry.model);
  const saved = (id = ID) =>
    getModelProviderGroups().find((group) => group.id === id) as any;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    previous = new Map(
      [
        "modelProviderGroups",
        "modelProviderGroupsMigrationVersion",
        "lastUsedModelEntryId",
      ].map((name) => [name, Zotero.Prefs.get(PREFIX + name, true)]),
    );
    Zotero.Prefs.set(PREFIX + "modelProviderGroupsMigrationVersion", 3, true);
    Zotero.Prefs.set(PREFIX + "lastUsedModelEntryId", "", true);
  });

  afterEach(async function () {
    await close();
    await api.reset();
    for (const [name, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + name, true);
      else Zotero.Prefs.set(PREFIX + name, value as string, true);
    }
  });

  it("adds a provider from its tile, and a pasted key brings its models", async function () {
    list(["deepseek-reasoner", "deepseek-chat"]);
    // An entry nothing was ever filled into is not a provider in use.
    await open(
      provider({ presetIdOverride: undefined, apiBase: "", apiKey: "" }),
    );
    assert.isNull(row(), "a blank entry is not shown");
    const tile = adder().querySelector<HTMLElement>(
      '[data-provider="deepseek"]',
    );
    assert.exists(tile, "without a provider, the tiles are open");
    tile!.click();
    const id = win.document.querySelector("[data-llm-provider-row]").dataset
      .llmProviderRow;
    const added = row(id);
    assert.equal(added.dataset.open, "true");
    assert.include(added.textContent!, "No key yet");
    const input = added.querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    assert.strictEqual(win.document.activeElement, input);
    type(input, "workflow-pasted-key", "input", "change");
    await waitFor(
      () => added.textContent!.includes("Key works."),
      "the key is checked",
      () => added.textContent,
    );
    assert.include(added.textContent!, "2 models in the picker");
    assert.sameMembers(offered(), ["deepseek-reasoner", "deepseek-chat"]);
    assert.equal(saved(id).apiKey, "workflow-pasted-key");
    assert.isEmpty(saved(id).models, "nothing had to be set up per model");

    const remove = Array.from(added.querySelectorAll("button")).at(
      -1,
    ) as HTMLButtonElement;
    remove.click();
    assert.isNull(row(id));
    assert.isEmpty(getModelProviderGroups());
  });

  it("says when a key is refused", async function () {
    list([], 401);
    await open(provider());
    await waitFor(
      () => summary()!.startsWith("The provider refused this key."),
      "the refusal shows on the closed row",
      summary,
    );
    toggleOpen();
    assert.equal(hint().dataset.tone, "bad");
    assert.include(hint().title, "401");
    assert.equal(part(".llm-pref-row-dot").dataset.on, "false");

    list(["deepseek-chat"]);
    type(key(), "workflow-better-key", "input");
    await waitFor(
      () => hint().textContent === "Key works.",
      "a new key is checked once typing pauses",
      () => hint().textContent,
    );
  });

  it("keeps a provider without a model list usable, and recovers on Refresh", async function () {
    list([], 404);
    await open(provider());
    toggleOpen();
    await waitFor(
      () => hint().textContent!.startsWith("This provider did not return"),
      "the missing list is explained",
      () => hint().textContent,
    );
    assert.include(hint().title, "404");
    await addByHand("deepseek-secret");
    assert.deepEqual(offered(), ["deepseek-secret"]);

    list(["deepseek-chat"]);
    (
      Array.from(
        row().querySelectorAll(".llm-pref-section-head button"),
      ) as HTMLElement[]
    )[0].click();
    await waitFor(() => Boolean(model("deepseek-chat")), "Refresh lists it");
    assert.exists(model("deepseek-secret"), "the model added by hand stays");

    // Only a model the provider does not list can be taken off the list.
    model("deepseek-chat")
      .querySelector<HTMLElement>(".llm-pref-icon-button")!
      .click();
    assert.notInclude(row().textContent!, "Remove model");
    model("deepseek-secret")
      .querySelector<HTMLElement>(".llm-pref-icon-button")!
      .click();
    part(".llm-pref-advanced-panel .llm-pref-button--danger").click();
    assert.notExists(model("deepseek-secret"));
    assert.deepEqual(offered(), ["deepseek-chat"]);
  });

  it("asks for the models beside the address chats go to, with or without a key", async function () {
    for (const { fields, url, id } of [
      {
        fields: {
          presetIdOverride: "customized",
          apiBase: "https://llm.example.test/v1",
        },
        url: "https://llm.example.test/v1/models",
        id: "workflow-custom-a",
      },
      {
        // As saved by versions that wrote Google's OpenAI-style address.
        fields: {
          presetIdOverride: "gemini",
          providerProtocol: "gemini_native",
          apiBase:
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        },
        url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
        id: "gemini-workflow",
      },
      {
        fields: {
          presetIdOverride: "anthropic",
          providerProtocol: "anthropic_messages",
          apiBase: "https://api.anthropic.com",
        },
        url: "https://api.anthropic.com/v1/models?limit=1000",
        id: "claude-workflow",
      },
      {
        fields: {
          presetIdOverride: "opencode",
          apiBase: "https://zen.example.test/v1",
          apiKey: "",
        },
        url: "https://zen.example.test/v1/models",
        id: "workflow-zen-a",
      },
    ]) {
      list([id, `${id}-live-1`]);
      await open(provider(fields));
      toggleOpen();
      await waitFor(
        () => api.getModelCatalogRequests().includes(url),
        `${url} is asked`,
        () => api.getModelCatalogRequests(),
      );
      await waitFor(() => offered().includes(id), `${id} is offered`, offered);
      assert.notInclude(offered(), `${id}-live-1`, "voice models stay out");
    }
    for (const headers of api.getModelCatalogRequestHeaders())
      assert.notProperty(headers, "Authorization");
  });

  it("groups a reseller's models by maker, and hides a whole maker at once", async function () {
    list(RESELLER_MODELS);
    await open(
      provider({
        presetIdOverride: "siliconflow",
        apiBase: "https://api.siliconflow.cn/v1",
      }),
    );
    toggleOpen();
    await waitFor(() => Boolean(maker("Qwen")), "the makers are listed");
    assert.isEmpty(modelRows(), "the groups start closed");
    assert.equal(summary(), "5 models in the picker");

    maker("Qwen").querySelector("button")!.click();
    assert.lengthOf(modelRows(), 2);
    flip(model("Qwen/Qwen4-8B"));
    assert.equal(summary(), "4 of 5 models in the picker");
    assert.include(maker("Qwen").textContent!, "1 of 2");
    flip(maker("DeepSeek"));
    assert.sameMembers(offered(), ["Qwen/Qwen4-32B", "moonshotai/Kimi-K3"]);

    // A new model of a hidden maker stays out of the picker too.
    list([...RESELLER_MODELS, "deepseek-ai/DeepSeek-V5"]);
    part(".llm-pref-section-head button").click();
    await waitFor(
      () => summary() === "2 of 6 models in the picker",
      "the new model is counted, and hidden",
      summary,
    );

    const search = part<HTMLInputElement>('input[type="search"]');
    type(search, "deepseek pro", "input");
    assert.deepEqual(
      modelRows().map((line) => line.dataset.model),
      ["Pro/deepseek-ai/DeepSeek-V4"],
    );
    flip(maker("DeepSeek"));
    assert.include(offered(), "Pro/deepseek-ai/DeepSeek-V4");
    assert.notInclude(
      offered(),
      "deepseek-ai/DeepSeek-V4",
      "during a search the maker's switch covers what was found",
    );

    await reopen();
    await waitFor(
      () => summary() === "3 of 6 models in the picker",
      "the choices are kept",
      summary,
    );
  });

  it("saves settings for a listed model under the id its chats already use", async function () {
    list(["deepseek-reasoner", "deepseek-chat"]);
    await open(provider());
    toggleOpen();
    await waitFor(() => Boolean(model("deepseek-chat")), "the list arrives");
    const before = api
      .getOfferedModels()
      .find((entry) => entry.model === "deepseek-chat")!;
    const gear = () =>
      model("deepseek-chat").querySelector<HTMLElement>(
        ".llm-pref-icon-button",
      )!;
    gear().click();
    const temperature = part<HTMLInputElement>(
      ".llm-pref-advanced-panel input[type=text]",
    );
    type(temperature, temperature.value, "change");
    assert.isEmpty(saved().models, "looking at the settings changes nothing");
    type(temperature, "0.9", "change");
    assert.lengthOf(saved().models, 1);
    const after = api
      .getOfferedModels()
      .filter((entry) => entry.model === "deepseek-chat");
    assert.deepEqual(
      after.map((entry) => entry.entryId),
      [before.entryId],
    );
    assert.equal(after[0].advanced!.temperature, 0.9);
  });

  it("applies the provider's protocol to every model, and a model's own first", async function () {
    list(["deepseek-reasoner", "deepseek-chat"]);
    await open(
      provider({
        models: [
          {
            id: "workflow-own-protocol",
            model: "deepseek-chat",
            providerProtocol: "anthropic_messages",
          },
        ],
      }),
    );
    toggleOpen();
    await waitFor(() => offered().length === 2, "the list arrives", offered);
    const protocol = part<HTMLSelectElement>(
      `#llmforzotero-protocol-${ID}`,
    ) as any;
    assert.equal(protocol.selectedOptions[0].textContent, "Automatic");
    type(protocol, "openai_chat_compat", "change");
    const protocols = () =>
      Object.fromEntries(
        api
          .getOfferedModels()
          .map((entry) => [entry.model, entry.providerProtocol]),
      );
    assert.deepEqual(protocols(), {
      "deepseek-reasoner": "openai_chat_compat",
      "deepseek-chat": "anthropic_messages",
    });
    type(protocol, "", "change");
    assert.equal(protocols()["deepseek-reasoner"], "anthropic_messages");
  });

  it("returns to the provider's own address when the field is emptied", async function () {
    list(["deepseek-chat"]);
    await open(provider());
    toggleOpen();
    const url = part<HTMLInputElement>(`#llmforzotero-api-base-${ID}`);
    assert.equal(url.value, "");
    assert.equal(url.placeholder, "https://api.deepseek.com/anthropic");
    type(url, "https://relay.example.test/v1", "input", "change");
    assert.equal(saved().apiBase, "https://relay.example.test/v1");
    assert.equal(saved().presetIdOverride, "deepseek");
    type(url, "", "input", "change");
    assert.equal(saved().apiBase, "https://api.deepseek.com/anthropic");
  });

  it("switches WebChat's sites, and keeps at least one", async function () {
    await open({
      id: ID,
      authMode: "webchat",
      providerProtocol: "web_sync",
      models: [{ id: "workflow-webchat", model: "chatgpt.com" }],
    });
    toggleOpen();
    const sites = modelRows();
    const control = (line: HTMLElement) =>
      line.querySelector<HTMLInputElement>(".llm-pref-switch")!;
    const only = sites.find((line) => control(line).checked)!;
    assert.equal(only.dataset.model, "chatgpt.com");
    assert.isTrue(control(only).disabled);
    const other = sites.find((line) => line !== only)!;
    flip(other);
    assert.isFalse(control(only).disabled);
    flip(only);
    assert.deepEqual(offered(), [other.dataset.model!]);
  });

  it("opens the provider tiles from the picker's settings link", async function () {
    list(["deepseek-chat"]);
    await open(provider());
    assert.notExists(adder().querySelector("[data-provider]"));
    adder().dispatchEvent(new win.CustomEvent("llm-pref-reveal"));
    assert.exists(adder().querySelector('[data-provider="customized"]'));
    adder()
      .querySelector("button")!
      .dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    assert.notExists(adder().querySelector("[data-provider]"));
  });
});
