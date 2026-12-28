import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import {
  getModelProviderGroups,
  setModelProviderGroups,
} from "../src/utils/modelProviders";
import { resolveProviderTransportEndpoint } from "../src/utils/providerTransport";
import type { ProviderProtocol } from "../src/utils/providerProtocol";
import type { ProviderPresetId } from "../src/utils/providerPresets";

const prefix = "extensions.zotero.llmforzotero";
const groupId = "workflow-provider-selection";
const urlSelector = `#llmforzotero-api-base-${groupId}`;

async function waitFor(condition: () => boolean, message: string) {
  const deadline = Date.now() + 10000;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.isTrue(condition(), message);
}

async function openPreferences(): Promise<Window> {
  const win = (
    Zotero.Utilities.Internal as unknown as {
      openPreferences: (pane: string) => Window;
    }
  ).openPreferences("llmforzotero-preferences");
  await waitFor(
    () => Boolean(win.document.querySelector("[data-llm-provider-row]")),
    "provider preferences should render",
  );
  return win;
}

async function closePreferences(win: Window) {
  win.close();
  // Until it is gone for good, opening Preferences returns this same window.
  await waitFor(
    () => !Services.wm.getMostRecentWindow("zotero:pref"),
    "preferences should finish closing",
  );
}

function openRow(win: Window, id = groupId): HTMLElement {
  const row = win.document.querySelector<HTMLElement>(
    `[data-llm-provider-row="${id}"]`,
  )!;
  if (row.getAttribute("data-open") !== "true")
    row.querySelector<HTMLButtonElement>(".llm-pref-row-toggle")!.click();
  return row;
}

function changeValue(
  element: HTMLInputElement | HTMLSelectElement,
  value: string,
  type: string,
) {
  element.value = value;
  const event = element.ownerDocument.createEvent("Event");
  event.initEvent(type, true, false);
  element.dispatchEvent(event);
}

async function assertIconLoads(win: Window, icon: Element, asset: string) {
  const style = win.getComputedStyle(icon)!;
  const image =
    style.backgroundImage !== "none" ? style.backgroundImage : style.maskImage;
  assert.include(image, asset, "native CSS resolves the bundled asset");
  const url = image.match(/url\(["']?(.*?)["']?\)/)![1];
  const img = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "img",
  ) as HTMLImageElement;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`Could not load ${asset}`));
    img.src = url;
  });
  assert.isAbove(img.naturalWidth, 0, "SVG decodes in Zotero");
}

describe("workflow: explicit provider selection", function () {
  this.timeout(30000);
  let api: WorkflowTestApi;

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    // Nothing here is about the providers' own lists.
    api.configureModelCatalogFetch({ status: 404 });
  });
  afterEach(async function () {
    await api.reset();
  });

  it("shows each provider under its own name and bundled logo", async function () {
    const keys = [
      "modelProviderGroups",
      "modelProviderGroupsMigrationVersion",
      "lastUsedModelEntryId",
      "outputTokenAutoMigrationNoticePending",
    ];
    const previous = new Map(
      keys.map((key) => [key, Zotero.Prefs.get(`${prefix}.${key}`, true)]),
    );
    let win: Window | undefined;
    try {
      const providers = [
        ["openai", "preset-openai", "OpenAI", "providers/openai.svg"],
        ["gemini", "preset-gemini", "Gemini", "providers/gemini.svg"],
        ["kimi", "preset-kimi", "Kimi", "providers/kimi.svg"],
        ["xindu", "preset-xindu", "Xindu", "providers/xindu.svg"],
        ["customized", "provider", "Other provider", "custom-api.svg"],
      ] as const;
      setModelProviderGroups([
        ...providers.map(([preset]) => ({
          id: `${groupId}-${preset}`,
          authMode: "api_key" as const,
          apiBase: "",
          apiKey: "",
          presetIdOverride: preset,
          providerProtocol: "openai_chat_compat" as const,
          models: [
            {
              id: `workflow-logo-${preset}`,
              model: "demo-model",
              temperature: 0.3,
              outputTokenLimit: { mode: "auto" as const },
            },
          ],
        })),
        {
          id: "workflow-webchat-icon",
          authMode: "webchat",
          providerProtocol: "web_sync",
          models: ["chatgpt.com", "chat.deepseek.com"].map((model, index) => ({
            id: `workflow-webchat-model-${index}`,
            model,
            temperature: 0.3,
            outputTokenLimit: { mode: "auto" as const },
          })),
        },
      ]);
      win = await openPreferences();
      for (const [preset, modifier, label, asset] of providers) {
        const row = win.document.querySelector(
          `[data-llm-provider-row="${groupId}-${preset}"]`,
        )!;
        const icon = row.querySelector(`.llm-pref-row-icon--${modifier}`)!;
        assert.isOk(icon, `${preset} header icon`);
        assert.equal(
          row.querySelector(".llm-pref-row-name")!.textContent,
          label,
        );
        await assertIconLoads(win, icon, asset);
        if (preset === "kimi") {
          const style = win.getComputedStyle(icon)!;
          assert.equal(style.backgroundColor, "rgb(34, 34, 34)");
          // Gecko 153 serializes the implicit height as "auto".
          assert.oneOf(style.backgroundSize, ["85%", "85% auto"]);
        }
        if (preset === "xindu") {
          const link = row.querySelector("a.llm-pref-link");
          assert.equal(link?.getAttribute("href"), "https://xindu.xyz");
        }
        const toggle = row.querySelector(
          ".llm-pref-row-toggle",
        ) as HTMLButtonElement;
        // Without a key the row starts open, on the field that is missing.
        assert.equal(row.getAttribute("data-open"), "true");
        toggle.click();
        assert.equal(row.getAttribute("data-open"), "false");
        toggle.click();
        assert.equal(row.getAttribute("data-open"), "true");
      }
      const webchatIcon = win.document.querySelector(
        ".llm-pref-row-icon--webchat",
      )!;
      assert.isOk(webchatIcon, "mixed WebChat keeps its generic icon");
      assert.equal(
        win.getComputedStyle(webchatIcon)!.maskImage,
        "none",
        "WebChat artwork retains its colors",
      );
      await assertIconLoads(win, webchatIcon, "webchat-connection.svg");
    } finally {
      if (win && !win.closed) await closePreferences(win);
      for (const [key, value] of previous) {
        if (value === undefined) Zotero.Prefs.clear(`${prefix}.${key}`, true);
        else Zotero.Prefs.set(`${prefix}.${key}`, value, true);
      }
    }
  });

  for (const scenario of [
    {
      preset: "opencode",
      url: "https://opencode.ai/zen/v1",
      protocol: "anthropic_messages",
      model: "claude-sonnet-4-6",
      levels: ["low", "medium", "high", "max", "none"],
    },
    {
      preset: "opencode_go",
      url: "https://opencode.ai/zen/go/v1",
      protocol: "anthropic_messages",
      model: "claude-sonnet-4-6",
      levels: ["low", "medium", "high", "max", "none"],
    },
    {
      preset: "local_openai",
      url: "http://localhost:1234/v1",
      protocol: "openai_chat_compat",
      model: "qwen3-8b",
      levels: ["off", "on"],
    },
    {
      preset: "ollama",
      url: "http://localhost:11434",
      protocol: "ollama_native",
      model: "qwen3:8b",
      levels: ["minimal", "default"],
    },
  ]) {
    it(`preserves ${scenario.preset} reasoning levels when reopening preferences`, async function () {
      const keys = [
        "modelProviderGroups",
        "modelProviderGroupsMigrationVersion",
        "lastUsedModelEntryId",
        "outputTokenAutoMigrationNoticePending",
      ];
      const previous = new Map(
        keys.map((key) => [key, Zotero.Prefs.get(`${prefix}.${key}`, true)]),
      );
      let win: Window | undefined;
      try {
        setModelProviderGroups([
          {
            id: groupId,
            authMode: "api_key",
            apiBase: scenario.url,
            apiKey: "",
            presetIdOverride: scenario.preset as ProviderPresetId,
            providerProtocol: scenario.protocol as ProviderProtocol,
            models: [
              {
                id: "workflow-reasoning-model",
                model: scenario.model,
                temperature: 0.3,
                outputTokenLimit: { mode: "auto" },
              },
            ],
          },
        ]);
        const openAdvanced = () => {
          const row = openRow(win!);
          row
            .querySelector<HTMLButtonElement>(
              ".llm-pref-icon-button--settings",
            )!
            .click();
          const advanced = row.querySelector<HTMLElement>(
            ".llm-pref-advanced-panel",
          )!;
          assert.isAbove(advanced.getBoundingClientRect().height, 0);
          return advanced;
        };
        const levels = (panel: HTMLElement) =>
          (
            Array.from(
              panel.querySelectorAll<HTMLInputElement>(
                'input[list^="llm-reasoning-levels-"]',
              ),
            ) as HTMLInputElement[]
          ).map((input) => input.value);

        win = await openPreferences();
        assert.sameMembers(
          levels(openAdvanced()),
          scenario.levels,
          "detected model-family levels are visible without catalog metadata",
        );
        await closePreferences(win);
        win = await openPreferences();
        assert.sameMembers(
          levels(openAdvanced()),
          scenario.levels,
          "levels survive reopening Preferences",
        );
        assert.notProperty(
          getModelProviderGroups()[0].models[0],
          "profileOverride",
          "displaying detected levels does not persist an override",
        );
      } finally {
        if (win && !win.closed) await closePreferences(win);
        for (const [key, value] of previous) {
          if (value === undefined) Zotero.Prefs.clear(`${prefix}.${key}`, true);
          else Zotero.Prefs.set(`${prefix}.${key}`, value, true);
        }
      }
    });
  }

  for (const scenario of [
    {
      preset: "local_openai",
      url: "http://localhost:11434/v1",
      endpoint: "http://localhost:11434/v1/chat/completions",
      protocol: "openai_chat_compat",
    },
    {
      preset: "ollama",
      url: "http://localhost:1234",
      endpoint: "http://localhost:1234/api/chat",
      protocol: "ollama_native",
    },
  ]) {
    it(`keeps ${scenario.preset} after editing the port and reopening preferences`, async function () {
      const keys = [
        "modelProviderGroups",
        "modelProviderGroupsMigrationVersion",
        "lastUsedModelEntryId",
        "outputTokenAutoMigrationNoticePending",
      ];
      const previous = new Map(
        keys.map((key) => [key, Zotero.Prefs.get(`${prefix}.${key}`, true)]),
      );
      let win: Window | undefined;
      try {
        setModelProviderGroups([
          {
            id: groupId,
            authMode: "api_key",
            apiBase: "",
            apiKey: "",
            providerProtocol: scenario.protocol as ProviderProtocol,
            presetIdOverride: scenario.preset as ProviderPresetId,
            models: [
              {
                id: "workflow-provider-model",
                model: "local-model",
                temperature: 0.3,
                outputTokenLimit: { mode: "auto" },
              },
            ],
          },
        ]);
        win = await openPreferences();
        const input =
          openRow(win).querySelector<HTMLInputElement>(urlSelector)!;
        assert.isAbove(
          input.getBoundingClientRect().height,
          0,
          "a local provider shows its address without another click",
        );
        changeValue(input, scenario.url, "input");
        changeValue(input, scenario.url, "change");
        await closePreferences(win);
        win = await openPreferences();
        assert.equal(
          (win.document.querySelector(urlSelector) as HTMLInputElement).value,
          scenario.url,
        );
        const [saved] = getModelProviderGroups();
        const [runtime] = api.getOfferedModels();
        assert.equal(saved.presetIdOverride, scenario.preset);
        assert.equal(runtime.providerProtocol, scenario.protocol);
        assert.equal(
          resolveProviderTransportEndpoint({
            apiBase: runtime.apiBase,
            protocol: runtime.providerProtocol,
          }),
          scenario.endpoint,
        );
      } finally {
        if (win && !win.closed) await closePreferences(win);
        for (const [key, value] of previous) {
          if (value === undefined) Zotero.Prefs.clear(`${prefix}.${key}`, true);
          else Zotero.Prefs.set(`${prefix}.${key}`, value, true);
        }
      }
    });
  }
});
