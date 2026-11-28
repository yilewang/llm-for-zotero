import type { ConversationSystem } from "../../shared/types";
import {
  assertNeverConversationSystem,
  getRuntimeConversationSystemDescriptor,
  type RuntimeConversationSystem,
  type RuntimeConversationSystemDescriptor,
} from "../../core/conversations/conversationSystems";
import type { OriginalAgentPermissionMode } from "../../shared/originalAgentPermissionMode";
import type { ClaudePermissionMode } from "../../shared/claudePermissionMode";
import { t } from "../../utils/i18n";
import {
  buildPermissionAccessibleLabel,
  getAntigravityPermissionModeFromSelectionKey,
  getAntigravityPermissionOptions,
  getClaudePermissionModeFromSelectionKey,
  getOriginalPermissionModeFromSelectionKey,
  getOriginalPermissionOptions,
  type PermissionOption,
} from "../../shared/permissionOptions";
import {
  getOriginalAgentPermissionMode,
  setOriginalAgentPermissionMode,
} from "../../agent/originalAgentPermissionMode";
import {
  getClaudeBridgeUrl,
  getClaudePermissionModePref,
  getClaudeSettingSourcesByPref,
  setClaudePermissionModePref,
} from "../../claudeCode/prefs";
import {
  fetchClaudePermissionModeCatalog,
  reconcileClaudePermissionMode,
} from "../../claudeCode/permissionModes";
import { getConfiguredCodexAppServerBinaryPath } from "../../codexAppServer/binaryPath";
import {
  getCodexPermissionOptionCatalog,
  subscribeCodexPermissionProcessChanges,
  type CodexPermissionOptionCatalog,
} from "../../codexAppServer/permissionProfiles";
import { setCodexPermissionStatePref } from "../../codexAppServer/prefs";
import { applySavedPermissionModeToRunningTurns } from "../../agent/steering/livePermissionMode";
import { applyCodexPermissionChoice } from "../../codexAppServer/permissionState";
import { resolveCodexNativeRuntimeCwd } from "../../codexAppServer/runtimeCwd";
import {
  positionFloatingMenu,
  setFloatingMenuOpen,
} from "./setupHandlers/controllers/menuController";
import {
  getAntigravityPermissionModePref,
  setAntigravityPermissionModePref,
} from "../../antigravity/prefs";
import type { AntigravityPermissionMode } from "../../shared/antigravityPermissionMode";
import { showStandaloneConfirmationDialog } from "./standaloneConfirmationDialog";

export const FOOTER_PERMISSION_MENU_OPEN_CLASS = "llm-permission-menu-open";

type VisiblePermissionSurface = {
  kind: "original" | "claude" | "codex" | "antigravity";
  selectedKey: string;
  options: PermissionOption[];
};

export type PermissionSurface =
  | { kind: "hidden" }
  | VisiblePermissionSurface
  | {
      kind: "loading";
      provider: "claude" | "codex";
      message: string;
    }
  | {
      kind: "error";
      provider: RuntimeConversationSystemDescriptor["permissionProvider"];
      message: string;
    };

type PermissionCatalogLoaders = {
  loadClaudeOptions: () => Promise<PermissionOption[]>;
  loadCodexCatalog: () => Promise<CodexPermissionOptionCatalog>;
};

let permissionCatalogLoadersForTests: PermissionCatalogLoaders | null = null;

export function setFooterPermissionCatalogLoadersForTests(
  loaders?: PermissionCatalogLoaders,
): void {
  permissionCatalogLoadersForTests = loaders ?? null;
}

type RuntimeMode = "chat" | "agent";

export function resolvePermissionSurface(params: {
  conversationSystem: ConversationSystem;
  runtimeMode: RuntimeMode;
  originalSelectedId: OriginalAgentPermissionMode;
  claudeSelectedId: ClaudePermissionMode;
  antigravitySelectedId: AntigravityPermissionMode;
  claudeOptions?: PermissionOption[];
  codexCatalog?: CodexPermissionOptionCatalog;
}): PermissionSurface {
  switch (params.conversationSystem) {
    case "claude_code":
      return params.claudeOptions
        ? {
            kind: "claude",
            selectedKey: `claude:${params.claudeSelectedId}`,
            options: params.claudeOptions,
          }
        : {
            kind: "loading",
            provider: "claude",
            message: "Loading permissions…",
          };
    case "codex":
      return params.codexCatalog
        ? {
            kind: "codex",
            selectedKey: params.codexCatalog.selectedKey,
            options: params.codexCatalog.options,
          }
        : {
            kind: "loading",
            provider: "codex",
            message: "Loading permissions…",
          };
    // agy's modes are fixed (D6), so there is no catalog to load.
    case "antigravity":
      return {
        kind: "antigravity",
        selectedKey: `antigravity:${params.antigravitySelectedId}`,
        options: getAntigravityPermissionOptions(),
      };
    case "upstream":
      break;
    default:
      return assertNeverConversationSystem(params.conversationSystem);
  }
  if (params.runtimeMode !== "agent") return { kind: "hidden" };
  return {
    kind: "original",
    selectedKey: `original:${params.originalSelectedId}`,
    options: getOriginalPermissionOptions(),
  };
}

export function attachFooterPermissionControl(params: {
  body: Element;
  control: HTMLDivElement | null;
  button: HTMLButtonElement | null;
  menu: HTMLDivElement | null;
  getConversationSystem: () => ConversationSystem;
  getRuntimeMode: () => RuntimeMode;
  onWarning?: (message: string) => void;
  loadClaudeOptions?: () => Promise<PermissionOption[]>;
  loadCodexCatalog?: () => Promise<CodexPermissionOptionCatalog>;
  confirmFullAccess?: (
    runtime: "codex" | "antigravity",
  ) => boolean | Promise<boolean>;
}) {
  const { control, button, menu } = params;
  let generation = 0;
  let activeProvider: ConversationSystem | null = null;
  let disposed = false;
  let surface: PermissionSurface = { kind: "hidden" };
  let codexCatalog: CodexPermissionOptionCatalog | null = null;
  let inFlightCatalog: {
    provider: RuntimeConversationSystem;
    key: string;
    promise: Promise<PermissionOption[] | CodexPermissionOptionCatalog>;
  } | null = null;

  const close = () => {
    if (!menu || !button) return;
    setFloatingMenuOpen(menu, FOOTER_PERMISSION_MENU_OPEN_CLASS, false);
    menu.replaceChildren();
    button.setAttribute("aria-expanded", "false");
  };

  const FULL_ACCESS_DIALOG = {
    codex: {
      title: "Enable Codex full access?",
      message:
        "Codex will have unrestricted access to the internet and any file available to Codex.",
    },
    antigravity: {
      title: "Enable Antigravity full access?",
      message:
        "Antigravity will run every tool without asking, including commands and file changes, with the access your computer account has.",
    },
  } as const;
  const confirmFullAccess = async (
    runtime: "codex" | "antigravity",
  ): Promise<boolean> => {
    if (params.confirmFullAccess)
      return Boolean(await params.confirmFullAccess(runtime));
    close();
    button?.focus();
    return await showStandaloneConfirmationDialog(params.body.ownerDocument, {
      title: t(FULL_ACCESS_DIALOG[runtime].title),
      message: t(FULL_ACCESS_DIALOG[runtime].message),
      confirmLabel: t("Enable full access"),
      cancelLabel: t("Cancel"),
      destructive: true,
    });
  };

  /**
   * A runtime's running turns take the newly saved mode; one that can only
   * take it next turn gets the status note.
   */
  const applyToRunningTurns = (
    system: "claude_code" | "codex" | "antigravity",
    option: PermissionOption,
  ) => {
    void applySavedPermissionModeToRunningTurns(system).then(({ deferred }) => {
      if (deferred && !disposed)
        params.onWarning?.(
          `${option.fullLabel} applies from your next message.`,
        );
    });
  };

  const persistSelection = async (
    next: VisiblePermissionSurface,
    option: PermissionOption,
  ): Promise<void> => {
    if (next.kind === "original") {
      const mode = getOriginalPermissionModeFromSelectionKey(
        option.selectionKey,
      );
      if (mode) setOriginalAgentPermissionMode(mode);
      return;
    }
    if (next.kind === "claude") {
      const mode = getClaudePermissionModeFromSelectionKey(option.selectionKey);
      if (!mode) return;
      setClaudePermissionModePref(mode);
      applyToRunningTurns("claude_code", option);
      return;
    }
    if (next.kind === "antigravity") {
      const mode = getAntigravityPermissionModeFromSelectionKey(
        option.selectionKey,
      );
      if (!mode) return;
      if (
        mode === "full-access" &&
        getAntigravityPermissionModePref() !== "full-access"
      ) {
        if (!(await confirmFullAccess("antigravity"))) return;
        if (
          disposed ||
          surface !== next ||
          params.getConversationSystem() !== "antigravity"
        ) {
          return;
        }
      }
      setAntigravityPermissionModePref(mode);
      applyToRunningTurns("antigravity", option);
      return;
    }
    const activeCatalog = codexCatalog;
    const choice = activeCatalog?.choices.get(option.selectionKey);
    if (!activeCatalog || !choice) return;
    if (choice.kind === "preset" && choice.preset === "full") {
      if (!(await confirmFullAccess("codex"))) return;
      if (
        disposed ||
        surface !== next ||
        activeCatalog !== codexCatalog ||
        params.getConversationSystem() !== "codex"
      ) {
        return;
      }
    }
    setCodexPermissionStatePref(
      applyCodexPermissionChoice({
        current: activeCatalog.state,
        choice,
      }),
    );
    applyToRunningTurns("codex", option);
  };

  const render = (next: PermissionSurface) => {
    surface = next;
    if (!control || !button || !menu) return;
    close();
    if (next.kind === "hidden") {
      control.style.display = "none";
      return;
    }
    control.style.display = "inline-flex";
    if (next.kind === "loading" || next.kind === "error") {
      button.disabled = true;
      button.textContent = next.kind === "loading" ? "loading…" : "unavailable";
      button.title = next.message;
      button.setAttribute("aria-label", next.message);
      return;
    }
    button.disabled = false;
    const selected = next.options.find(
      (option) => option.selectionKey === next.selectedKey,
    );
    const fallback: PermissionOption = {
      provider: next.kind,
      selectionKey: next.selectedKey,
      fullLabel: "Unavailable",
      compactLabel: "unavailable",
      description: "The saved permission value is not available.",
      available: false,
    };
    const selectedOption = selected ?? fallback;
    button.textContent = selectedOption.compactLabel;
    button.title = buildPermissionAccessibleLabel(selectedOption);
    button.setAttribute(
      "aria-label",
      buildPermissionAccessibleLabel(selectedOption),
    );

    for (const option of next.options) {
      const row = params.body.ownerDocument.createElement("button");
      row.type = "button";
      row.className = "llm-permission-option";
      row.dataset.permissionProvider = option.provider;
      row.dataset.selectionKey = option.selectionKey;
      row.dataset.permissionId = option.selectionKey;
      row.disabled = !option.available;
      row.setAttribute("role", "menuitemradio");
      row.setAttribute(
        "aria-checked",
        String(option.selectionKey === next.selectedKey),
      );
      row.classList.toggle(
        "llm-permission-option-selected",
        option.selectionKey === next.selectedKey,
      );
      const accessibleLabel = buildPermissionAccessibleLabel(option);
      row.setAttribute("aria-label", accessibleLabel);
      row.title = option.disabledReason
        ? `${accessibleLabel} — ${option.disabledReason}`
        : accessibleLabel;
      row.textContent = option.fullLabel;
      row.addEventListener("click", () => {
        if (!option.available) return;
        void (async () => {
          await persistSelection(next, option);
          close();
          await sync();
        })();
      });
      menu.appendChild(row);
    }
  };

  const loadClaude =
    params.loadClaudeOptions ??
    permissionCatalogLoadersForTests?.loadClaudeOptions ??
    (async () => {
      const catalog = await fetchClaudePermissionModeCatalog({
        bridgeUrl: getClaudeBridgeUrl(),
        settingSources: getClaudeSettingSourcesByPref(),
      });
      return catalog.options;
    });
  const loadCodex =
    params.loadCodexCatalog ??
    permissionCatalogLoadersForTests?.loadCodexCatalog ??
    (() =>
      getCodexPermissionOptionCatalog({
        codexPath: getConfiguredCodexAppServerBinaryPath(),
        cwd: resolveCodexNativeRuntimeCwd(),
      }));
  // Null when the runtime has no permission catalog to load.
  const catalogLoaders: Record<
    RuntimeConversationSystem,
    (() => Promise<PermissionOption[] | CodexPermissionOptionCatalog>) | null
  > = {
    claude_code: loadClaude,
    codex: loadCodex,
    // agy's modes are fixed: nothing to load.
    antigravity: null,
  };
  const resolveCatalogKey = (provider: RuntimeConversationSystem): string => {
    switch (provider) {
      case "claude_code":
        return `${getClaudeBridgeUrl()}\u0000${getClaudeSettingSourcesByPref().join(",")}`;
      case "codex":
        return `${getConfiguredCodexAppServerBinaryPath()}\u0000${resolveCodexNativeRuntimeCwd()}`;
      // Never keyed: Antigravity has no catalog loader.
      case "antigravity":
        return "";
      default:
        return assertNeverConversationSystem(provider);
    }
  };

  const sync = async () => {
    if (disposed) return;
    const currentGeneration = ++generation;
    const provider = params.getConversationSystem();
    if (provider !== activeProvider) {
      close();
      activeProvider = provider;
      codexCatalog = null;
      inFlightCatalog = null;
    }
    const common = {
      conversationSystem: provider,
      runtimeMode: params.getRuntimeMode(),
      originalSelectedId: getOriginalAgentPermissionMode(),
      claudeSelectedId: getClaudePermissionModePref(),
      antigravitySelectedId: getAntigravityPermissionModePref(),
    };
    if (provider === "upstream") {
      render(resolvePermissionSurface(common));
      return;
    }
    render(resolvePermissionSurface(common));
    const loadCatalog = catalogLoaders[provider];
    if (!loadCatalog) return;
    const catalogKey = resolveCatalogKey(provider);
    let requestedPromise =
      inFlightCatalog?.provider === provider &&
      inFlightCatalog.key === catalogKey
        ? inFlightCatalog.promise
        : null;
    if (!requestedPromise) {
      requestedPromise = loadCatalog();
      inFlightCatalog = {
        provider,
        key: catalogKey,
        promise: requestedPromise,
      };
    }
    try {
      const result = await requestedPromise;
      if (
        disposed ||
        currentGeneration !== generation ||
        provider !== params.getConversationSystem()
      ) {
        return;
      }
      if (inFlightCatalog?.promise === requestedPromise) inFlightCatalog = null;
      switch (provider) {
        case "claude_code": {
          const options = result as PermissionOption[];
          const reconciliation = reconcileClaudePermissionMode({
            selectedId: getClaudePermissionModePref(),
            options,
          });
          if (reconciliation.selectedId !== getClaudePermissionModePref()) {
            setClaudePermissionModePref(reconciliation.selectedId);
            if (reconciliation.warning)
              params.onWarning?.(reconciliation.warning);
          }
          render(
            resolvePermissionSurface({
              ...common,
              claudeSelectedId: reconciliation.selectedId,
              claudeOptions: options,
            }),
          );
          break;
        }
        case "codex":
          codexCatalog = result as CodexPermissionOptionCatalog;
          render(resolvePermissionSurface({ ...common, codexCatalog }));
          break;
        // Not reached: Antigravity has no catalog loader.
        case "antigravity":
          break;
        default:
          assertNeverConversationSystem(provider);
      }
    } catch (error) {
      if (inFlightCatalog?.promise === requestedPromise) inFlightCatalog = null;
      if (
        disposed ||
        currentGeneration !== generation ||
        provider !== params.getConversationSystem()
      ) {
        return;
      }
      render({
        kind: "error",
        provider:
          getRuntimeConversationSystemDescriptor(provider).permissionProvider,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const onButtonClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!button || !menu || button.disabled) return;
    if (button.getAttribute("aria-expanded") === "true") {
      close();
      return;
    }
    if (
      surface.kind === "hidden" ||
      surface.kind === "loading" ||
      surface.kind === "error"
    ) {
      return;
    }
    render(surface);
    positionFloatingMenu(params.body, menu, button, {
      horizontalAlignment: "center",
      verticalPlacement: "above",
    });
    if (menu.scrollHeight <= menu.clientHeight) menu.style.overflowY = "hidden";
    setFloatingMenuOpen(menu, FOOTER_PERMISSION_MENU_OPEN_CLASS, true);
    button.setAttribute("aria-expanded", "true");
  };
  const stopMenuPointerEvent = (event: Event) => event.stopPropagation();
  const onOutsidePointerDown = (event: Event) => {
    if (!menu || menu.style.display === "none") return;
    const target = event.target as Node | null;
    if (target && (control?.contains(target) || menu.contains(target))) return;
    close();
  };
  const onEscape = (event: Event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (
      keyboardEvent.key !== "Escape" ||
      !menu ||
      menu.style.display === "none"
    ) {
      return;
    }
    close();
    button?.focus();
    keyboardEvent.preventDefault();
    keyboardEvent.stopPropagation();
  };
  button?.addEventListener("click", onButtonClick);
  menu?.addEventListener("pointerdown", stopMenuPointerEvent);
  menu?.addEventListener("mousedown", stopMenuPointerEvent);
  params.body.ownerDocument.addEventListener(
    "pointerdown",
    onOutsidePointerDown,
    true,
  );
  params.body.ownerDocument.addEventListener("keydown", onEscape, true);
  const unsubscribeCodexProcessChanges = subscribeCodexPermissionProcessChanges(
    () => {
      if (params.getConversationSystem() !== "codex") return;
      inFlightCatalog = null;
      close();
      void sync();
    },
  );

  return {
    sync,
    close,
    dispose() {
      disposed = true;
      generation += 1;
      unsubscribeCodexProcessChanges();
      close();
      button?.removeEventListener("click", onButtonClick);
      menu?.removeEventListener("pointerdown", stopMenuPointerEvent);
      menu?.removeEventListener("mousedown", stopMenuPointerEvent);
      params.body.ownerDocument.removeEventListener(
        "pointerdown",
        onOutsidePointerDown,
        true,
      );
      params.body.ownerDocument.removeEventListener("keydown", onEscape, true);
    },
  };
}
