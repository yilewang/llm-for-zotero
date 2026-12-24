import { t } from "../../../utils/i18n";
import {
  buildProviderCatalogIdentity,
  canListProviderModels,
  getProviderGroupLabel,
  isModelShown,
  listProviderModels,
  type ModelProviderGroup,
} from "../../../utils/modelProviders";
import { getCodexDirectCatalogSnapshot } from "../../../codexAuth/modelCatalog";
import {
  getProviderPreset,
  providerPresetCatalogRequiresApiKey,
  providerPresetRequiresApiKey,
  resolveProviderPresetId,
  type SupportedProviderPresetId,
} from "../../../utils/providerPresets";
import { getWebChatTargetByModelName } from "../../../webchat/types";
import {
  getModelCatalogStatus,
  MODEL_MAKERS,
} from "../../../modelCapabilities";
import { createElement } from "../../../utils/domHelpers";

/**
 * A provider is the same collapsible row the Agent tab uses for its runtimes,
 * so its head has to say "does this work, and what does it hold?" without
 * being opened. This module is the single owner of that answer, and of the
 * providers' icons.
 */

/** Suffix of the `.llm-pref-row-icon--*` class the row wears. */
export type ProviderRowIconModifier =
  | "provider"
  | "codex"
  | "webchat"
  | `preset-${Exclude<SupportedProviderPresetId, "local_openai">}`;

/** The class that draws a provider's, or a runtime's, icon. */
export const providerIconClass = (
  icon: ProviderRowIconModifier | "claude" | "antigravity",
) => `llm-pref-row-icon--${icon}`;

const MAKER_ICONS: Record<string, ProviderRowIconModifier> = {
  [MODEL_MAKERS.anthropic]: "preset-anthropic",
  [MODEL_MAKERS.openai]: "preset-openai",
  [MODEL_MAKERS.google]: "preset-gemini",
  [MODEL_MAKERS.deepseek]: "preset-deepseek",
  [MODEL_MAKERS.qwen]: "preset-qwen",
  [MODEL_MAKERS.kimi]: "preset-kimi",
  [MODEL_MAKERS.glm]: "preset-glm",
  [MODEL_MAKERS.minimax]: "preset-minimax",
  [MODEL_MAKERS.grok]: "preset-grok",
  [MODEL_MAKERS.mimo]: "preset-mimo",
};

/** A model maker's icon, or its first letter when we have none. */
export function createMakerMark(doc: Document, maker: string): HTMLElement {
  const icon = MAKER_ICONS[maker];
  const mark = createElement(
    doc,
    "span",
    icon
      ? `llm-model-provider-icon ${providerIconClass(icon)}`
      : "llm-model-provider-icon llm-model-maker-letter",
    icon
      ? undefined
      : { textContent: maker === MODEL_MAKERS.other ? "…" : maker[0] },
  );
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

type AuthFamily = {
  iconModifier: ProviderRowIconModifier;
  /** Where the provider runs, at the right edge of its Settings row. */
  tag: string;
  name: string;
};

function namedModels(group: ModelProviderGroup): string[] {
  return group.models
    .map((entry) => entry.model.trim())
    .filter((model) => model.length > 0);
}

export function describeAuthFamily(group: ModelProviderGroup): AuthFamily {
  switch (group.authMode) {
    case "codex_auth":
      return {
        iconModifier: "codex",
        tag: t("Codex CLI"),
        name: t("Codex Direct"),
      };
    case "codex_app_server":
      return {
        iconModifier: "codex",
        tag: t("Codex CLI"),
        name: t("Codex App Server"),
      };
    case "copilot_auth":
      return {
        iconModifier: "preset-copilot",
        tag: "",
        name: t("GitHub Copilot"),
      };
    case "webchat": {
      const targets = namedModels(group).map(getWebChatTargetByModelName);
      const target = targets[0];
      // A mixed or custom group has no single provider identity.
      if (target && targets.every((entry) => entry?.id === target.id)) {
        const iconModifier = {
          chatgpt: "preset-openai",
          deepseek: "preset-deepseek",
          gemini: "preset-gemini",
          yuanbao: "webchat",
        } as const;
        return {
          iconModifier: iconModifier[target.id as keyof typeof iconModifier],
          tag: t("Browser extension"),
          name: target.label,
        };
      }
      return {
        iconModifier: "webchat",
        tag: t("Browser extension"),
        name: t("WebChat"),
      };
    }
    default: {
      const presetId = resolveProviderPresetId(group);
      return {
        iconModifier:
          presetId === "customized" || presetId === "local_openai"
            ? "provider"
            : `preset-${presetId}`,
        tag: "",
        name:
          presetId === "customized"
            ? t("Customized")
            : getProviderPreset(presetId).label,
      };
    }
  }
}

/**
 * Whether the provider holds the credentials its auth mode needs. Local
 * runtimes serve unauthenticated, so an empty key is a complete setup there;
 * Copilot only counts once its device login has returned a `ghu_` token.
 */
export function hasCredentials(group: ModelProviderGroup): boolean {
  switch (group.authMode) {
    // Codex and WebChat authenticate outside the plugin — through `codex
    // login` and through the browser extension's own session — so there is
    // nothing here to check.
    case "codex_auth":
    case "codex_app_server":
    case "webchat":
      return true;
    case "copilot_auth":
      return group.apiKey.trim().startsWith("ghu_");
    default: {
      if (!group.apiBase.trim()) return false;
      if (!providerPresetRequiresApiKey(resolveProviderPresetId(group))) {
        return true;
      }
      return Boolean(group.apiKey.trim());
    }
  }
}

/** A provider entry with nothing to use or to lose: no address and no key. */
export function isBlankProvider(group: ModelProviderGroup): boolean {
  return (
    group.authMode === "api_key" &&
    !group.presetIdOverride &&
    !group.apiBase.trim() &&
    !group.apiKey.trim() &&
    // The first blank entry used to come with this model filled in.
    namedModels(group).every((model) => model === "gpt-4o-mini")
  );
}

/** The provider's name in its Settings row. */
export function describeProviderName(
  group: ModelProviderGroup,
  index: number,
): string {
  if (group.authMode === "webchat") return t("WebChat");
  if (group.authMode !== "api_key") return describeAuthFamily(group).name;
  return resolveProviderPresetId(group) === "customized" &&
    !group.apiBase.trim()
    ? t("Other provider")
    : getProviderGroupLabel(group, index);
}

export type ProviderState = {
  /** The line under the provider's name. */
  summary: string;
  /** What became of the key, shown under its field. */
  hint: string;
  tone: "good" | "bad" | "";
  /** Whether the provider can answer: the row's dot. */
  ready: boolean;
  /** The provider's own error text. */
  detail?: string;
};

/** Error codes whose message says what to do about them. */
const EXPLAINED_ERRORS = new Set(["rate_limited", "timeout"]);

/**
 * Whether a provider works, and what it holds. A provider's model list is
 * also the check of its key: the list only comes back when the key is good.
 */
export function describeProviderState(
  group: ModelProviderGroup,
  loading: boolean,
): ProviderState {
  if (group.authMode === "webchat") {
    return {
      summary: namedModels(group)
        .map((model) => getWebChatTargetByModelName(model)?.label || model)
        .join(", "),
      hint: "",
      tone: "",
      ready: true,
    };
  }
  const models = listProviderModels(group);
  const shown = models.filter(({ id }) => isModelShown(group, id)).length;
  const count = !models.length
    ? t("No models yet")
    : shown < models.length
      ? t("%n of %m models in the picker")
          .replace("%n", String(shown))
          .replace("%m", String(models.length))
      : models.length === 1
        ? t("1 model in the picker")
        : t("%n models in the picker").replace("%n", String(shown));
  if (!hasCredentials(group)) {
    const text =
      group.authMode === "copilot_auth"
        ? t("Not signed in")
        : group.apiBase.trim()
          ? t("No key yet")
          : t("No API URL yet");
    return { summary: text, hint: "", tone: "", ready: false };
  }
  const ready = models.length > 0;
  if (!canListProviderModels(group)) {
    return { summary: count, hint: "", tone: "", ready };
  }
  const direct = group.authMode === "codex_auth";
  const snapshot = direct
    ? getCodexDirectCatalogSnapshot()
    : getModelCatalogStatus(buildProviderCatalogIdentity(group));
  if (loading) {
    const text =
      group.authMode === "api_key" && group.apiKey.trim()
        ? t("Checking the key…")
        : t("Fetching models…");
    return { summary: ready ? count : text, hint: text, tone: "", ready };
  }
  const error = snapshot?.error;
  if (error) {
    const code =
      snapshot && "errorCode" in snapshot ? snapshot.errorCode : undefined;
    if (code === "unauthorized" || code === "forbidden") {
      const text =
        group.authMode === "api_key"
          ? t("The provider refused this key. Check it and paste it again.")
          : t("The provider refused this sign-in. Sign in again.");
      return {
        summary: text,
        hint: text,
        tone: "bad",
        ready: false,
        detail: error,
      };
    }
    const text =
      direct || (code && EXPLAINED_ERRORS.has(code))
        ? error
        : t(
            "This provider did not return a model list. Add a model ID by hand below.",
          );
    return {
      summary: ready ? count : t("No model list"),
      hint: text,
      tone: "bad",
      ready,
      detail: error,
    };
  }
  if (!snapshot || !snapshot.models.length) {
    return { summary: count, hint: "", tone: "", ready };
  }
  // Some providers list their models to anyone, so a list proves nothing
  // about the key.
  const presetId = resolveProviderPresetId(group);
  const provesKey =
    group.authMode === "api_key" &&
    presetId !== "customized" &&
    Boolean(group.apiKey.trim()) &&
    providerPresetCatalogRequiresApiKey(presetId);
  return {
    summary: count,
    hint: provesKey ? t("Key works.") : t("Model list loaded."),
    tone: "good",
    ready,
  };
}
