import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

const PREFIX = "extensions.zotero.llmforzotero.";

/** What the stand-in agy answers to `session/new`: two models with levels. */
const SESSION = {
  sessionId: "settings-fetch",
  models: {
    currentModelId: "gemini-4-argon-high",
    availableModels: [
      "gemini-4-argon-low",
      "gemini-4-argon-medium",
      "gemini-4-argon-high",
      "gemini-4-flint-low",
    ].map((modelId) => ({ modelId, name: modelId })),
  },
  configOptions: [
    {
      id: "model",
      type: "select",
      currentValue: "gemini-4-argon",
      options: [
        { value: "gemini-4-argon", name: "Gemini 4 Argon" },
        { value: "gemini-4-flint", name: "Gemini 4 Flint" },
      ],
    },
    {
      id: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
  ],
};

/**
 * A stand-in `agy acp`: answers `initialize`, a new session with SESSION,
 * and every other request (`session/list`, `session/close`) with an empty
 * result.
 */
function fakeAgyScript(): string {
  const session = JSON.stringify(SESSION).replace(/'/g, "");
  return [
    "#!/bin/sh",
    "while IFS= read -r line; do",
    `  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9][0-9]*\\).*/\\1/p')`,
    '  [ -n "$id" ] || continue',
    '  case "$line" in',
    `    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentInfo":{"name":"agy","version":"99.0.0"}}}\\n' "$id" ;;`,
    `    *'"method":"session/new"'*) printf '{"jsonrpc":"2.0","id":%s,"result":%s}\\n' "$id" '${session}' ;;`,
    `    *) printf '{"jsonrpc":"2.0","id":%s,"result":{"sessions":[]}}\\n' "$id" ;;`,
    "  esac",
    "done",
    "",
  ].join("\n");
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(50);
  assert.isTrue(check(), message);
}

function optionValues(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map(
    (option) => (option as HTMLOptionElement).value,
  );
}

describe("workflow: Antigravity models fetched in Settings", function () {
  this.timeout(60000);
  let api: WorkflowTestApi;
  let preferences: Window | undefined;
  let previous: Map<string, unknown>;
  let root = "";

  beforeEach(async function () {
    if (Zotero.isWin) this.skip();
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    await api.stopAntigravityProcesses();
    root = PathUtils.join(
      PathUtils.tempDir,
      `llm-agy-settings-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await IOUtils.makeDirectory(root, { createAncestors: true });
    const agyPath = PathUtils.join(root, "agy");
    await IOUtils.writeUTF8(agyPath, fakeAgyScript());
    await IOUtils.setPermissions(agyPath, 0o755);
    const settings: Record<string, string | boolean> = {
      enableAntigravityMode: true,
      antigravityBinaryPath: agyPath,
      antigravityRuntimeModel: "",
      antigravityThoughtLevel: "medium",
    };
    previous = new Map(
      Object.keys(settings).map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    // Nothing reported yet: as right after Zotero starts.
    api.configureAntigravityModelCatalog(null);
  });

  afterEach(async function () {
    preferences?.close();
    if (preferences)
      await waitFor(() => preferences!.closed, "Settings must close");
    preferences = undefined;
    await api.stopAntigravityProcesses();
    api.configureAntigravityModelCatalog(null);
    await api.reset();
    for (const [key, value] of previous ?? []) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else
        Zotero.Prefs.set(
          PREFIX + key,
          value as string | number | boolean,
          true,
        );
    }
    if (root) await IOUtils.remove(root, { recursive: true }).catch(() => {});
  });

  it("opening the Antigravity row lists agy's models and levels without Refresh", async function () {
    preferences = (Zotero.Utilities.Internal as any).openPreferences(
      "llmforzotero-preferences",
    );
    const doc = () => preferences!.document;
    const toggle = () =>
      doc().querySelector<HTMLButtonElement>(
        "#llmforzotero-antigravity-card .llm-pref-row-toggle",
      );
    // The row's button is in the static page; the pane's script is running
    // once it has written the row's summary.
    await waitFor(
      () =>
        Boolean(
          preferences?.document &&
          toggle() &&
          doc()
            .querySelector('[data-llm-row-summary="antigravity"]')
            ?.textContent?.trim(),
        ),
      "the Antigravity row must render",
    );
    const model = doc().querySelector<HTMLSelectElement>(
      "#llmforzotero-antigravity-model",
    )!;
    const level = doc().querySelector<HTMLSelectElement>(
      "#llmforzotero-antigravity-thought-level",
    )!;
    assert.deepEqual(optionValues(model), [""], "nothing is known yet");

    const card = doc().querySelector("#llmforzotero-antigravity-card")!;
    if (card.getAttribute("data-open") === "true") toggle()!.click();
    toggle()!.click();
    assert.equal(card.getAttribute("data-open"), "true");

    await waitFor(
      () => optionValues(model).includes("gemini-4-flint"),
      "opening the row must fetch agy's models",
    );
    assert.deepEqual(optionValues(model), [
      "",
      "gemini-4-argon",
      "gemini-4-flint",
    ]);
    assert.isFalse(level.disabled, "the default model's levels are offered");
    assert.deepEqual(optionValues(level), ["", "low", "medium", "high"]);
    assert.equal(level.value, "medium", "the saved level is shown");
    assert.equal(
      doc()
        .querySelector("#llmforzotero-antigravity-model-status")
        ?.textContent?.trim(),
      "2 models",
    );
  });
});
