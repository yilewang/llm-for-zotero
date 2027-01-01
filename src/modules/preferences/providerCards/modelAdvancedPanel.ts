import {
  createProviderModelEntry,
  resolveModelProtocol,
  type CodexDirectProviderGroup,
  type ModelProviderModel,
  type ProviderModelListing,
  type StandardModelProviderGroup,
} from "../../../utils/modelProviders";
import {
  getProviderPresetProtocolOptions,
  providerPresetRequiresApiKey,
  resolveProviderPresetId,
} from "../../../utils/providerPresets";
import {
  getProviderProtocolSpec,
  isProviderProtocol,
  type ProviderProtocol,
} from "../../../utils/providerProtocol";
import {
  getModelCapabilities,
  getModelDiscoveryAdapter,
  type ModelProfileOverride,
} from "../../../modelCapabilities";
import {
  runCodexAppServerConnectionTest,
  runCodexDirectConnectionTest,
  runProviderConnectionTest,
  runProviderSettingsChecks,
} from "../../../utils/providerConnectionTest";
import {
  DEFAULT_COPILOT_API_BASE,
  resolveCopilotAccessToken,
} from "../../../utils/llmClient";
import { createProviderRequestScope } from "../../../utils/providerTransport";
import { isNativeZoteroMcpToolsEnabled } from "../../../codexAppServer/prefs";
import {
  describeCodexZoteroMcpFailure,
  formatCodexZoteroMcpError,
} from "../../../codexAppServer/mcpErrors";
import {
  getModelInputModeLabel,
  getModelInputModeOptionsForRuntime,
  normalizeModelInputModeForRuntime,
  resolveModelInputMode,
} from "../../../utils/modelInputMode";
import {
  normalizeMaxTokens,
  normalizeOptionalInputTokenCap,
  normalizeTemperature,
} from "../../../utils/normalization";
import { DEFAULT_TEMPERATURE } from "../../../utils/llmDefaults";
import { createElement } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import { createModelProfileEditor } from "../../modelProfileEditor";

/** The request formats the user can choose for a provider or its models. */
export function getProtocolChoices(
  group: StandardModelProviderGroup,
): ProviderProtocol[] {
  switch (group.authMode) {
    case "codex_app_server":
      return ["codex_responses"];
    case "copilot_auth":
      return ["openai_chat_compat", "responses_api"];
    default:
      return getProviderPresetProtocolOptions(
        resolveProviderPresetId(group),
      ).filter(
        (protocol) => protocol !== "codex_responses" && protocol !== "web_sync",
      );
  }
}

/** A menu of request formats, with the automatic choice first. */
export function createProtocolSelect(
  doc: Document,
  choices: ProviderProtocol[],
  current: ProviderProtocol | undefined,
  onChange: (protocol: ProviderProtocol | undefined) => void,
): HTMLSelectElement {
  const select = createSelect(doc, [
    ["", t("Automatic")],
    ...choices.map((protocol): [string, string] => [
      protocol,
      getProviderProtocolSpec(protocol).label,
    ]),
  ]);
  select.value = current || "";
  select.addEventListener("change", () =>
    onChange(isProviderProtocol(select.value) ? select.value : undefined),
  );
  return select;
}

function createSelect(
  doc: Document,
  options: Array<[value: string, label: string]>,
): HTMLSelectElement {
  const select = createElement(doc, "select", "llm-pref-select");
  select.append(
    ...options.map(([value, textContent]) =>
      createElement(doc, "option", undefined, { value, textContent }),
    ),
  );
  return select;
}

type Tone = "good" | "bad" | "warn" | "";

export type ModelAdvancedPanel = {
  element: HTMLElement;
  /** Shows what the plugin has learned about the model since. */
  refresh: () => void;
};

/**
 * What can be tuned for one model, and its connection test. A model the
 * provider lists has no row of its own in the settings until something is
 * changed here; `save` then receives the new row.
 */
export function createModelAdvancedPanel(params: {
  doc: Document;
  group: StandardModelProviderGroup | CodexDirectProviderGroup;
  listing: ProviderModelListing;
  /** The id a chat already stores for the model. */
  entryId: string;
  title: string;
  save: (row: ModelProviderModel, options?: { typing?: boolean }) => void;
  /** Takes the model off the list; absent when the provider lists it. */
  remove?: () => void;
  close: () => void;
}): ModelAdvancedPanel {
  const { doc, group, listing, title, remove, close } = params;
  const element = createElement(doc, "div", "llm-pref-advanced-panel");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", `${t("Advanced options")}: ${title}`);

  const head = createElement(doc, "div", "llm-pref-section-head");
  const closeButton = createElement(doc, "button", "llm-pref-icon-button", {
    type: "button",
    textContent: "×",
    title: t("Close"),
  });
  closeButton.setAttribute("aria-label", t("Close"));
  closeButton.addEventListener("click", close);
  head.append(
    createElement(doc, "span", "llm-pref-section-title", {
      textContent: title,
    }),
    closeButton,
  );

  const actions = createElement(doc, "div", "llm-pref-line");
  const testButton = createElement(doc, "button", "llm-pref-button", {
    type: "button",
    textContent: t("Test"),
  });
  actions.append(testButton);
  if (remove) {
    const removeButton = createElement(
      doc,
      "button",
      "llm-pref-button llm-pref-button--danger",
      { type: "button", textContent: t("Remove model") },
    );
    removeButton.addEventListener("click", remove);
    actions.append(removeButton);
  }
  const status = createElement(doc, "span", "llm-pref-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const report = (text: string, tone: Tone = "") => {
    status.hidden = false;
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const settings =
    group.authMode === "codex_auth"
      ? null
      : createModelSettings({ ...params, group });
  element.append(
    head,
    settings?.element ||
      createElement(doc, "span", "llm-pref-hint", {
        textContent: t("Per-response output limit: Managed by runtime"),
      }),
    actions,
    status,
  );

  testButton.addEventListener("click", async () => {
    testButton.disabled = true;
    report(t("Testing…"));
    try {
      if (group.authMode === "codex_auth") {
        await testCodexDirect(listing.id, report);
      } else {
        await testProvider(group, listing, settings!.getRow(), report);
      }
    } catch (error) {
      report(`✗ ${describeTestFailure(group, error)}`, "bad");
    } finally {
      testButton.disabled = false;
    }
  });

  return { element, refresh: () => settings?.refresh() };
}

function createModelSettings(params: {
  doc: Document;
  group: StandardModelProviderGroup;
  listing: ProviderModelListing;
  entryId: string;
  save: (row: ModelProviderModel, options?: { typing?: boolean }) => void;
}): {
  element: HTMLElement;
  refresh: () => void;
  getRow: () => ModelProviderModel;
} {
  const { doc, group, listing, save } = params;
  const row: ModelProviderModel = (listing.row as ModelProviderModel) || {
    ...createProviderModelEntry(listing.id),
    id: params.entryId,
  };
  const runtimeManaged = group.authMode === "codex_app_server";

  const detect = () =>
    getModelCapabilities({
      // Gateways and local runtimes still need model-family inference.
      // Keep the catalog identity even when the user edits its URL.
      provider: getModelDiscoveryAdapter({
        provider: resolveProviderPresetId(group),
      })?.providerId,
      model: row.model,
      apiBase: group.apiBase,
      protocol: resolveModelProtocol(group, { ...listing, row }),
      authMode: group.authMode,
      scope: group.id,
    });

  const fields = createElement(doc, "div", "llm-pref-compact-fields");
  let fieldCount = 0;
  const addField = (labelText: string, ...controls: HTMLElement[]) => {
    const field = createElement(doc, "div", "llm-pref-compact-field");
    const label = createElement(doc, "label", undefined, {
      textContent: labelText,
    });
    controls[0].id = `llm-model-${params.entryId}-${++fieldCount}`;
    label.setAttribute("for", controls[0].id);
    if (controls.length === 1) field.append(label, controls[0]);
    else {
      const line = createElement(doc, "div", "llm-pref-line");
      line.append(...controls);
      field.append(label, line);
    }
    fields.append(field);
  };
  const createInput = (placeholder: string) => {
    const input = createElement(
      doc,
      "input",
      "llm-pref-input llm-pref-input--sm",
      { type: "text", placeholder },
    );
    return input;
  };

  const temperature = createInput(`${DEFAULT_TEMPERATURE}`);
  addField(t("Temperature"), temperature);

  const outputMode = createSelect(
    doc,
    runtimeManaged
      ? [["managed", t("Managed by runtime")]]
      : [
          ["auto", t("Auto")],
          ["custom", t("Custom")],
        ],
  );
  outputMode.classList.add("llm-pref-input--sm", "llm-pref-input--mode");
  outputMode.disabled = runtimeManaged;
  const outputTokens = createInput("8192");
  outputTokens.type = "number";
  outputTokens.min = outputTokens.step = "1";
  outputTokens.setAttribute("aria-label", t("Per-response output limit"));
  addField(t("Per-response output limit"), outputMode, outputTokens);

  const inputCap = createInput(t("optional"));
  addField(t("Input cap"), inputCap);

  const inputModes = getModelInputModeOptionsForRuntime(group.authMode);
  const inputMode = inputModes.length
    ? createSelect(
        doc,
        inputModes.map((mode) => [mode, t(getModelInputModeLabel(mode))]),
      )
    : null;
  if (inputMode) {
    inputMode.classList.add("llm-pref-input--sm", "llm-pref-input--mode");
    addField(t("Input mode"), inputMode);
  }

  const protocols = getProtocolChoices(group);
  if (protocols.length > 1) {
    const protocol = createProtocolSelect(
      doc,
      protocols,
      row.providerProtocol,
      (chosen) => {
        if (chosen) row.providerProtocol = chosen;
        else delete row.providerProtocol;
        save(row);
      },
    );
    protocol.classList.add("llm-pref-input--sm", "llm-pref-input--protocol");
    addField(t("Protocol"), protocol);
  }

  const showValues = () => {
    temperature.value = `${row.temperature ?? DEFAULT_TEMPERATURE}`;
    const limit = row.outputTokenLimit;
    outputMode.value = runtimeManaged ? "managed" : limit.mode;
    outputTokens.value = limit.mode === "custom" ? `${limit.tokens}` : "";
    outputTokens.hidden = outputMode.value !== "custom";
    inputCap.value = row.inputTokenCap ? `${row.inputTokenCap}` : "";
    if (inputMode)
      inputMode.value = resolveModelInputMode(
        normalizeModelInputModeForRuntime(row.inputMode, group.authMode),
      );
  };
  const commit = () => {
    const before = JSON.stringify(row);
    row.temperature = normalizeTemperature(temperature.value);
    row.outputTokenLimit =
      outputMode.value === "custom"
        ? {
            mode: "custom",
            tokens: Math.min(
              normalizeMaxTokens(outputTokens.value),
              detect().limits.outputTokens || Number.MAX_SAFE_INTEGER,
            ),
          }
        : { mode: "auto" };
    const cap = normalizeOptionalInputTokenCap(inputCap.value);
    if (cap === undefined) delete row.inputTokenCap;
    else row.inputTokenCap = cap;
    const mode =
      inputMode &&
      normalizeModelInputModeForRuntime(inputMode.value, group.authMode);
    if (mode) row.inputMode = mode;
    else delete row.inputMode;
    showValues();
    // Only opening the panel must not turn a listed model into a saved one.
    if (JSON.stringify(row) !== before) save(row);
  };
  showValues();
  for (const control of [
    temperature,
    outputMode,
    outputTokens,
    inputCap,
    inputMode,
  ])
    control?.addEventListener("change", commit);

  const profileEditor = createModelProfileEditor({
    doc,
    t,
    getOverride: () => row.profileOverride,
    getDetected: detect,
    getModelName: () => row.model,
    onChange: (next: ModelProfileOverride | undefined) => {
      if (next) row.profileOverride = next;
      else delete row.profileOverride;
      // The profile editor commits on each keystroke in its fields.
      save(row, { typing: true });
    },
    classes: {
      input: "llm-pref-input",
      inputSm: "llm-pref-input llm-pref-input--sm",
      helper: "llm-pref-hint",
      sectionLabel: "llm-pref-section-title",
      outlineBtn: "llm-pref-button",
    },
  });

  const element = createElement(doc, "div", "llm-pref-advanced-fields");
  element.append(
    fields,
    createElement(doc, "span", "llm-pref-hint", {
      textContent: t(
        inputMode
          ? "Temperature: randomness (0–2)  ·  Output limit applies to one response, including hidden reasoning on some APIs; it does not limit total Agent duration  ·  Input mode: auto/text-only/vision"
          : "Temperature: randomness (0–2)  ·  Output limit applies to one response, including hidden reasoning on some APIs; it does not limit total Agent duration",
      ),
    }),
    createElement(doc, "div", "llm-pref-advanced-rule"),
    profileEditor.element,
  );
  return {
    element,
    refresh: () => profileEditor.refresh(detect()),
    getRow: () => row,
  };
}

async function testCodexDirect(
  model: string,
  report: (text: string, tone?: Tone) => void,
): Promise<void> {
  const result = await runCodexDirectConnectionTest({
    fetchFn: ztoolkit.getGlobal("fetch") as typeof fetch | undefined,
    modelName: model,
  });
  const catalog = `✓ ${t("Catalog:")} ${result.catalogCount} ${t("models; test model:")} ${result.modelName}`;
  if (result.inferenceError) {
    report(
      `${catalog}\n✗ ${t("Inference:")} ${t(result.inferenceError)}`,
      "warn",
    );
  } else {
    report(`${catalog}\n✓ ${t("Inference:")} "${result.reply}"`, "good");
  }
}

async function testProvider(
  group: StandardModelProviderGroup,
  listing: ProviderModelListing,
  row: ModelProviderModel,
  report: (text: string, tone?: Tone) => void,
): Promise<void> {
  const { authMode } = group;
  const modelName = row.model.trim();
  if (authMode === "codex_app_server") {
    const result = await runCodexAppServerConnectionTest({
      modelName,
      codexPath: group.apiBase.trim(),
      testZoteroMcp: isNativeZoteroMcpToolsEnabled(),
    });
    report(
      `${t("Model connection: ")}✓ "${result.reply}"\n` +
        `${t("Agent capability: ")}${result.capabilityLabel}` +
        (result.mcpConnected
          ? `\n${t("Zotero MCP connection verified through Codex.")}`
          : ""),
      "good",
    );
    return;
  }
  const copilot = authMode === "copilot_auth";
  const apiBase = (
    group.apiBase.trim() || (copilot ? DEFAULT_COPILOT_API_BASE : "")
  ).replace(/\/$/, "");
  const key = group.apiKey.trim();
  if (!apiBase) throw new Error(t("API URL is required"));
  if (!key && copilot) {
    throw new Error(t("Copilot token missing. Click Login first."));
  }
  if (!key && providerPresetRequiresApiKey(resolveProviderPresetId(group))) {
    throw new Error(t("API Key is required"));
  }
  const request = {
    requestScope: createProviderRequestScope(),
    fetchFn: ztoolkit.getGlobal("fetch") as typeof fetch,
    protocol: resolveModelProtocol(group, { ...listing, row }),
    authMode,
    apiBase,
    apiKey: copilot
      ? await resolveCopilotAccessToken({ githubToken: key })
      : key,
    modelName,
    profileOverride: row.profileOverride,
  };
  const result = await runProviderConnectionTest(request);
  // The editor validates nothing about a level's meaning — the model is the
  // judge — so the test also tries every customized setting and shows the
  // server's verdict per item.
  report(t("Testing custom settings…"));
  const checks = await runProviderSettingsChecks(request);
  const lines = checks.map((check) => {
    const label =
      check.kind === "extra"
        ? t("extra parameters")
        : `${t("level")} ${check.id}`;
    return check.ok
      ? `✓ ${label}`
      : `✗ ${label} — ${check.error || t("rejected")}`;
  });
  const settingsFailed = checks.some((check) => !check.ok);
  report(
    [
      result.warning
        ? `${t("⚠ Connected, but no answer — ")}${t(result.warning)}`
        : `${t("✓ Success — model says: ")}"${result.reply}"`,
      `${t("Agent capability: ")}${result.capabilityLabel}`,
      ...lines,
    ].join("\n"),
    result.warning || settingsFailed ? "warn" : "good",
  );
}

function describeTestFailure(
  group: StandardModelProviderGroup | CodexDirectProviderGroup,
  error: unknown,
): string {
  const message = error instanceof Error ? error.message : String(error);
  if (group.authMode === "codex_auth") {
    return `${t("Catalog:")} ${message}\n${t("Inference was not run.")}`;
  }
  if (group.authMode !== "codex_app_server") return message;
  if ((error as { mcpConnected?: unknown })?.mcpConnected === true) {
    return `${message}\n${t("Zotero MCP connection verified through Codex.")}`;
  }
  if (isNativeZoteroMcpToolsEnabled() && describeCodexZoteroMcpFailure(error)) {
    return `${t("Zotero MCP connection: ")}${formatCodexZoteroMcpError(error, "Codex provider connection test failed")}\n${t("Model connection was not tested.")}`;
  }
  return message;
}
