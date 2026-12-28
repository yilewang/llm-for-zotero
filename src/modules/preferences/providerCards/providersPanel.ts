import { config } from "../../../../package.json";
import { subscribeToCodexDirectCatalog } from "../../../codexAuth/modelCatalog";
import { subscribeModelCapabilities } from "../../../modelCapabilities";
import { recordProviderRemovedByUser } from "../../../services/sync/sections/settingsSection";
import { createElement } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import { DEFAULT_COPILOT_API_BASE } from "../../../utils/llmClient";
import {
  canListProviderModels,
  catalogModelEntryId,
  createProviderGroup,
  createWebChatTargetRow,
  getFirstSelectableModelEntryId,
  getLastUsedModelEntryId,
  getModelProviderGroups,
  notifyModelProviderGroupsChanged,
  refreshProviderModelCatalog,
  setLastUsedModelEntryId,
  setModelProviderGroups,
  type ModelProviderGroup,
  type NewProviderKind,
  type StandardModelProviderGroup,
  type WebChatProviderGroup,
} from "../../../utils/modelProviders";
import { PREFERENCES_REVEAL_EVENT } from "../../../utils/preferencesStartTab";
import {
  getProviderPreset,
  PROVIDER_PRESETS,
  providerPresetRequiresApiKey,
  resolveProviderPresetId,
} from "../../../utils/providerPresets";
import { WEBCHAT_TARGETS } from "../../../webchat/types";
import { createDeferredNotifier } from "../deferredNotifier";
import { createCopilotSignIn } from "./copilotSignIn";
import { createProtocolSelect, getProtocolChoices } from "./modelAdvancedPanel";
import {
  createSwitch,
  ProviderModelSection,
  type SaveProviders,
} from "./providerModelSection";
import {
  describeAuthFamily,
  describeProviderName,
  describeProviderState,
  hasCredentials,
  isBlankProvider,
  providerIconClass,
} from "./providerRowHeader";

/** A key is checked once typing pauses this long, or when its field is left. */
const CHECK_DELAY_MS = 800;

const CODEX_DIRECT_HELP =
  "Uses credentials from `codex login` to call the Codex backend directly through the llm-for-zotero harness. This convenient legacy mode does not provide App Server sessions, MCP or runtime management, sandbox controls, approvals, or permission settings. Use Codex App Server for the full Codex runtime experience.";
const CODEX_APP_SERVER_HELP =
  "Recommended official Codex integration. Runs the local `codex app-server` CLI as the native Codex runtime. Run `codex login` first.";
const WEBCHAT_HELP =
  'Relay questions to %targets% via the Sync for Zotero browser extension. Download extension: github.com/yilewang/sync-for-zotero → Releases. Unzip, open chrome://extensions, enable Developer Mode, click "Load unpacked", select the extension folder. Keep the corresponding chat tab open while using WebChat mode.';

type ProviderCard = {
  element: HTMLElement;
  /** Shows the provider's state and models as they are now. */
  update: () => void;
  /** Asks the provider for its models, which also checks the key. */
  check: (options?: { force?: boolean }) => Promise<void>;
  open: () => void;
};

/**
 * The Models tab: the providers the user has, each with its key and the models
 * it brings to the picker, and the tiles that add another one.
 */
export function registerProvidersPanel(params: {
  window: Window;
  /** Holds the provider rows. */
  container: HTMLElement;
  /** Holds the button or the tiles that add a provider. */
  adder: HTMLElement;
}): void {
  const { window: win, container, adder } = params;
  const doc = win.document;
  const groups = getModelProviderGroups().filter(
    (group) => !isBlankProvider(group),
  );
  const cards = new Map<string, ProviderCard>();

  // Text fields save on every keystroke, and each save used to rebuild every
  // open chat panel. The value is still stored at once; only the notification
  // to open panels waits for a pause, a blur, or the window closing.
  const typedNotifier = createDeferredNotifier({
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
    notify: notifyModelProviderGroupsChanged,
    delayMs: 300,
  });
  const save: SaveProviders = ({ typing = false } = {}) => {
    if (!typing) typedNotifier.cancel();
    setModelProviderGroups(groups, { notify: !typing });
    if (typing) typedNotifier.schedule();
  };
  const flushTyped = () => typedNotifier.flush();
  container.addEventListener("focusout", flushTyped);

  const removeProvider = (group: ModelProviderGroup) => {
    const lastUsed = getLastUsedModelEntryId();
    groups.splice(groups.indexOf(group), 1);
    if (
      lastUsed.startsWith(catalogModelEntryId(group.id, "")) ||
      group.models.some((model) => model.id === lastUsed)
    )
      setLastUsedModelEntryId(getFirstSelectableModelEntryId(groups));
    save();
    recordProviderRemovedByUser(group.id);
    cards.get(group.id)?.element.remove();
    cards.delete(group.id);
    drawAdder(!groups.length);
  };

  const addCard = (group: ModelProviderGroup) => {
    const card = createProviderCard({
      doc,
      group,
      name: () => describeProviderName(group, groups.indexOf(group)),
      save,
      remove: () => removeProvider(group),
      redraw: () => {
        const previous = cards.get(group.id);
        const next = addCard(group);
        previous?.element.replaceWith(next.element);
        next.open();
        return next;
      },
    });
    cards.set(group.id, card);
    return card;
  };

  const drawAdder = (choosing: boolean) => {
    if (!choosing) {
      const button = createElement(doc, "button", "llm-pref-add-runtime-btn", {
        type: "button",
        textContent: `+ ${t("Add provider")}`,
      });
      button.addEventListener("click", () => {
        drawAdder(true);
        adder.querySelector("button")?.focus();
      });
      adder.replaceChildren(button);
      return;
    }
    const tiles = createElement(doc, "div", "llm-pref-provider-tiles");
    tiles.setAttribute("role", "group");
    tiles.setAttribute("aria-label", t("Add provider"));
    for (const { kind, name, iconClass } of providerChoices(groups)) {
      const tile = createElement(doc, "button", undefined, { type: "button" });
      tile.dataset.provider = kind;
      const icon = createElement(doc, "span", `llm-pref-row-icon ${iconClass}`);
      icon.setAttribute("aria-hidden", "true");
      tile.append(
        icon,
        createElement(doc, "span", undefined, { textContent: name }),
      );
      tile.addEventListener("click", () => {
        const group = createProviderGroup(kind);
        groups.push(group);
        save();
        const card = addCard(group);
        container.append(card.element);
        card.open();
        drawAdder(false);
        card.element
          .querySelector<HTMLElement>(
            ".llm-pref-row-body input, .llm-pref-row-body button",
          )
          ?.focus();
      });
      tiles.append(tile);
    }
    tiles.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !groups.length) return;
      event.preventDefault();
      event.stopPropagation();
      drawAdder(false);
      adder.querySelector("button")?.focus();
    });
    adder.replaceChildren(tiles);
  };
  // The picker's "+" and "Open Settings" come here to add a provider.
  adder.addEventListener(PREFERENCES_REVEAL_EVENT, () => drawAdder(true));

  container.replaceChildren();
  for (const group of groups) {
    const card = addCard(group);
    container.append(card.element);
    if (!hasCredentials(group)) card.open();
    void card.check();
  }
  drawAdder(!groups.length);

  const updateCards = () => {
    for (const card of cards.values()) card.update();
  };
  const unsubscribes = [
    subscribeModelCapabilities(updateCards),
    subscribeToCodexDirectCatalog(updateCards),
  ];
  win.addEventListener(
    "unload",
    () => {
      flushTyped();
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
    { once: true },
  );
}

function providerChoices(
  groups: readonly ModelProviderGroup[],
): Array<{ kind: NewProviderKind; name: string; iconClass: string }> {
  const has = (authMode: ModelProviderGroup["authMode"]) =>
    groups.some((group) => group.authMode === authMode);
  return [
    ...PROVIDER_PRESETS.map(({ id, label }) => ({
      kind: id,
      name: t(label),
      iconClass: providerIconClass(
        id === "local_openai" ? "provider" : `preset-${id}`,
      ),
    })),
    // One sign-in and one browser extension serve all of their models.
    ...(has("webchat")
      ? []
      : [
          {
            kind: "webchat" as const,
            name: t("WebChat"),
            iconClass: providerIconClass("webchat"),
          },
        ]),
    ...(has("codex_auth")
      ? []
      : [
          {
            kind: "codex_auth" as const,
            name: t("Codex Direct (Legacy)"),
            iconClass: providerIconClass("codex"),
          },
        ]),
    {
      kind: "customized" as const,
      name: t("Other (API URL)"),
      iconClass: providerIconClass("provider"),
    },
  ];
}

function createProviderCard(params: {
  doc: Document;
  group: ModelProviderGroup;
  name: () => string;
  save: SaveProviders;
  remove: () => void;
  /** Builds the card anew, for a change of what it asks for. */
  redraw: () => ProviderCard;
}): ProviderCard {
  const { doc, group, name, save, remove, redraw } = params;
  const family = describeAuthFamily(group);
  const element = createElement(doc, "div", "llm-pref-row");
  element.dataset.llmProviderRow = group.id;
  element.dataset.open = "false";

  const head = createElement(
    doc,
    "div",
    "llm-pref-row-head llm-pref-row-head--plain",
  );
  const toggle = createElement(doc, "button", "llm-pref-row-toggle", {
    type: "button",
  });
  const title = createElement(doc, "span", "llm-pref-row-name");
  const dot = createElement(doc, "span", "llm-pref-row-dot");
  const summary = createElement(doc, "span", "llm-pref-row-summary");
  const sub = createElement(doc, "span", "llm-pref-row-sub");
  sub.append(dot, summary);
  toggle.append(title, sub);
  head.append(
    createElement(
      doc,
      "span",
      `llm-pref-row-icon ${providerIconClass(family.iconModifier)}`,
    ),
    toggle,
    createElement(doc, "span", "llm-pref-row-tag", { textContent: family.tag }),
    createElement(doc, "span", "llm-pref-row-chevron", { textContent: "›" }),
  );
  const body = createElement(doc, "div", "llm-pref-row-body");
  body.id = `${config.addonRef}-provider-row-${group.id}-body`;
  toggle.setAttribute("aria-controls", body.id);
  const setOpen = (open: boolean) => {
    element.dataset.open = String(open);
    toggle.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
  };
  setOpen(false);
  toggle.addEventListener("click", () => setOpen(body.hidden));
  element.append(head, body);

  let checks = 0;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let loading = false;
  const hint = createHint(doc);
  hint.setAttribute("role", "status");

  const updateHead = () => {
    const state = describeProviderState(group, loading);
    title.textContent = name();
    dot.dataset.on = String(state.ready);
    summary.textContent = state.summary;
    hint.textContent = state.hint;
    hint.title = state.detail || "";
    hint.dataset.tone = state.tone;
    hint.hidden = !state.hint;
  };
  const saveAndShow: SaveProviders = (options) => {
    save(options);
    updateHead();
  };
  const models =
    group.authMode === "webchat"
      ? null
      : new ProviderModelSection({
          doc,
          group,
          save: saveAndShow,
          refresh: () => void check({ force: true }),
        });
  const update = () => {
    updateHead();
    if (!models) return;
    // Without a key there is nothing to list yet, unless models were added
    // by hand before.
    models.element.hidden = !hasCredentials(group) && !group.models.length;
    models.update(loading);
  };
  const check = async (options?: { force?: boolean }) => {
    clearTimeout(checkTimer);
    const number = ++checks;
    loading = canListProviderModels(group);
    update();
    if (!loading) return;
    try {
      await refreshProviderModelCatalog(group, options);
    } catch {
      // The model list keeps the error, and the hint shows it.
    }
    if (number !== checks) return;
    loading = false;
    update();
  };
  /** After an edit of what the provider is asked with. */
  const bindEdited = (input: HTMLInputElement, store: () => void) => {
    let checked = input.value;
    const checkEdit = () => {
      if (input.value === checked) return;
      checked = input.value;
      void check({ force: true });
    };
    input.addEventListener("input", () => {
      store();
      saveAndShow({ typing: true });
      clearTimeout(checkTimer);
      checkTimer = setTimeout(checkEdit, CHECK_DELAY_MS);
    });
    input.addEventListener("change", checkEdit);
  };

  if (group.authMode === "webchat") {
    body.append(...webChatFields(doc, group, saveAndShow));
  } else if (group.authMode === "codex_auth") {
    body.append(
      createElement(doc, "span", "llm-pref-hint", {
        textContent: t(CODEX_DIRECT_HELP),
      }),
      hint,
      models!.element,
    );
  } else {
    const fields = connectionFields({ doc, group, bindEdited, saveAndShow });
    if (group.authMode === "copilot_auth") {
      const signIn = createField(doc, t("Sign-in"));
      signIn.control.append(
        createCopilotSignIn({
          doc,
          token: group.apiKey,
          setToken: (token) => {
            group.apiKey = token;
            save();
            void redraw().check({ force: true });
          },
        }),
        hint,
      );
      body.append(signIn.field);
    } else {
      body.append(...fields.top);
      body.querySelector(".llm-pref-field:last-child > div")?.append(hint);
    }
    body.append(models!.element, fields.details);
  }

  const footer = createElement(
    doc,
    "div",
    "llm-pref-section llm-pref-section--footer",
  );
  // Removing a provider is destructive, so it lives at the foot of the open
  // body rather than in the head, where the Agent tab puts a switch.
  const removeButton = createElement(
    doc,
    "button",
    "llm-pref-button llm-pref-button--danger",
    { type: "button", textContent: t("Remove provider") },
  );
  removeButton.addEventListener("click", () => {
    clearTimeout(checkTimer);
    checks += 1;
    remove();
  });
  footer.append(removeButton);
  body.append(footer);
  update();
  return { element, update, check, open: () => setOpen(true) };
}

function createHint(doc: Document, text = ""): HTMLSpanElement {
  const hint = createElement(doc, "span", "llm-pref-hint", {
    textContent: text,
  });
  hint.hidden = !text;
  return hint;
}

/** One row of the label column that lines up down the whole tab. */
function createField(doc: Document, text: string, control?: HTMLElement) {
  const field = createElement(doc, "div", "llm-pref-field");
  const label = createElement(doc, "label", undefined, { textContent: text });
  const holder = createElement(doc, "div", "llm-pref-control");
  if (control) {
    if (control.id) label.setAttribute("for", control.id);
    holder.append(control);
  }
  field.append(label, holder);
  return { field, control: holder };
}

/**
 * The key, and where requests go. Only what the provider needs from the user
 * stays in sight; what has a working default is in "Connection details".
 */
function connectionFields(params: {
  doc: Document;
  group: StandardModelProviderGroup;
  bindEdited: (input: HTMLInputElement, store: () => void) => void;
  saveAndShow: SaveProviders;
}): { top: HTMLElement[]; details: HTMLElement } {
  const { doc, group, bindEdited, saveAndShow } = params;
  const presetId = resolveProviderPresetId(group);
  const copilot = group.authMode === "copilot_auth";
  const codex = group.authMode === "codex_app_server";
  const preset = presetId === "customized" ? null : getProviderPreset(presetId);
  const defaultUrl = copilot
    ? DEFAULT_COPILOT_API_BASE
    : preset?.defaultApiBase;

  const url = createElement(doc, "input", "llm-pref-input", {
    type: "text",
    id: `${config.addonRef}-api-base-${group.id}`,
    placeholder: codex
      ? t("Optional absolute path to codex executable")
      : defaultUrl || "https://api.example.com/v1",
    value: group.apiBase === defaultUrl ? "" : group.apiBase,
    spellcheck: false,
  });
  bindEdited(url, () => {
    // The address must not change which provider this is.
    if (group.authMode === "api_key") group.presetIdOverride ||= presetId;
    group.apiBase = url.value.trim() || defaultUrl || "";
  });
  const urlField = createField(
    doc,
    codex ? t("Codex CLI path") : t("API URL"),
    url,
  );
  const urlHelp = codex
    ? t(CODEX_APP_SERVER_HELP)
    : preset
      ? t(preset.helperText)
      : copilot
        ? ""
        : t("The base URL or full endpoint your provider documents.");
  if (urlHelp) urlField.control.append(createHint(doc, urlHelp));

  const keyNeeded = providerPresetRequiresApiKey(presetId);
  const key = createElement(doc, "input", "llm-pref-input", {
    type: "password",
    id: `${config.addonRef}-api-key-${group.id}`,
    placeholder: keyNeeded
      ? t("Paste an API key")
      : t("Leave blank unless your server requires auth"),
    value: group.apiKey,
  });
  key.setAttribute("autocomplete", "off");
  bindEdited(key, () => {
    group.apiKey = key.value.trim();
  });
  const keyField = createField(
    doc,
    keyNeeded ? t("API key") : t("API key (optional)"),
    key,
  );

  const keyUrl = preset?.apiKeyUrl;
  if (keyUrl) {
    const link = createElement(doc, "a", "llm-pref-link", {
      href: keyUrl,
      textContent: t("Get an API key from %s").replace("%s", preset.label),
    });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      Zotero.launchURL(keyUrl);
    });
    keyField.control.append(link);
  }

  const top: HTMLElement[] = [];
  const folded: HTMLElement[] = [];
  const urlOnTop = codex || (!copilot && (!preset || !keyNeeded));
  (urlOnTop ? top : folded).push(urlField.field);
  if (!copilot && !codex) (keyNeeded ? top : folded).push(keyField.field);

  const protocols = getProtocolChoices(group);
  if (protocols.length > 1) {
    const select = createProtocolSelect(
      doc,
      protocols,
      group.protocolOverride,
      (protocol) => {
        if (protocol) group.protocolOverride = protocol;
        else delete group.protocolOverride;
        saveAndShow();
      },
    );
    select.id = `${config.addonRef}-protocol-${group.id}`;
    folded.push(createField(doc, t("Protocol"), select).field);
  }

  const details = createElement(
    doc,
    "details",
    "llm-pref-section llm-pref-fold",
  );
  const summary = createElement(doc, "summary");
  summary.append(
    createElement(doc, "span", "llm-pref-fold-chevron", { textContent: "›" }),
    t("Connection details"),
  );
  const foldBody = createElement(doc, "div", "llm-pref-fold-body");
  foldBody.append(...folded);
  details.append(summary, foldBody);
  details.hidden = !folded.length;
  return { top, details };
}

function webChatFields(
  doc: Document,
  group: WebChatProviderGroup,
  save: SaveProviders,
): HTMLElement[] {
  const section = createElement(doc, "div", "llm-pref-section");
  const list = createElement(doc, "div", "llm-pref-models");
  const syncs: Array<() => void> = [];
  for (const { modelName, label } of WEBCHAT_TARGETS) {
    const row = createElement(doc, "div", "llm-pref-model-line");
    row.dataset.model = modelName;
    const control = createSwitch(
      doc,
      t("Show %s").replace("%s", label),
      (on) => {
        if (on) group.models.push(createWebChatTargetRow(modelName));
        else
          group.models = group.models.filter(
            ({ model }) => model !== modelName,
          );
        save();
        for (const sync of syncs) sync();
      },
    );
    const sync = () => {
      control.checked = group.models.some(({ model }) => model === modelName);
      row.dataset.shown = String(control.checked);
      // WebChat without a site would have nothing to talk to.
      control.disabled = control.checked && group.models.length === 1;
    };
    syncs.push(sync);
    sync();
    row.append(
      createElement(doc, "span", "llm-pref-model-name", { textContent: label }),
      createElement(doc, "span", "llm-pref-model-id", {
        textContent: modelName,
      }),
      control,
    );
    list.append(row);
  }
  section.append(
    createElement(doc, "span", "llm-pref-section-title", {
      textContent: t("Models"),
    }),
    list,
  );
  return [
    createElement(doc, "span", "llm-pref-hint", {
      textContent: t(WEBCHAT_HELP).replace(
        "%targets%",
        WEBCHAT_TARGETS.map(({ label }) => label).join(" / "),
      ),
    }),
    section,
  ];
}
