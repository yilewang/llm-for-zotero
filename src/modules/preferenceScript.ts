import { bindMineruLocalPreferences } from "./mineruLocalPreferences";
import { registerMemoryPreferencePanel } from "./preferences/memoryPanel";
import { registerKeyboardShortcutsPreferencePanel } from "./preferences/keyboardShortcutsPanel";
import { appLogger } from "../core/logging";
import {
  getSidebarLayout,
  SIDEBAR_LAYOUT_PREF,
} from "./contextPanel/sidebarLayout";
import { config } from "../../package.json";
import {
  NOTE_INCLUDE_USER_PROMPT_PREF,
  includeUserPromptInSavedNotes,
} from "./contextPanel/notes";
import {
  consumeRequestedPreferencesTarget,
  revealPreferencesSection,
} from "../utils/preferencesStartTab";
import { t } from "../utils/i18n";
import { HTML_NS, createElement, el } from "../utils/domHelpers";
import { registerAddonDialog } from "../utils/dialogRegistry";
import {
  getMessageTypography,
  MESSAGE_SPACING_RANGES,
  type MessageSpacingKey,
  onPanelTypographyChange,
  setMessageTypography,
  setPanelFontScale,
} from "./contextPanel/panelTypography";
import {
  consumeOutputTokenAutoMigrationNotice,
  getModelProviderGroups,
  subscribeModelProviderGroups,
} from "../utils/modelProviders";
import { registerProvidersPanel } from "./preferences/providerCards/providersPanel";
import { registerUsagePreferencePanel } from "./preferences/usagePanel";
import { runCodexAppServerConnectionTest } from "../utils/providerConnectionTest";
import { normalizeClaudePermissionMode } from "../shared/claudePermissionMode";
import {
  getOriginalPermissionOptions,
  type PermissionOption,
} from "../shared/permissionOptions";
import { normalizeOriginalAgentPermissionMode } from "../shared/originalAgentPermissionMode";
import {
  getOriginalAgentPermissionMode,
  setOriginalAgentPermissionMode,
} from "../agent/originalAgentPermissionMode";
import { FONT_SCALE_DEFAULT_PERCENT } from "./contextPanel/constants";
import { getFontScalePref } from "./contextPanel/prefHelpers";
import { panelFontScalePercent } from "./contextPanel/state";
import { getAgentTraceExportPath } from "../agent/store/traceStore";
import { joinLocalPath } from "../utils/localPath";
import {
  isMineruEnabled,
  getMineruApiKey,
  getMineruCloudModel,
  isMineruForceOcrEnabled,
  getMineruLocalApiBase,
  getMineruLocalServerCommand,
  getMineruLocalBackend,
  getMineruMode,
  type MineruCloudModel,
  type MineruLocalBackend,
  type MineruMode,
  normalizeMineruCloudModel,
  normalizeMineruLocalBackend,
  setMineruEnabled,
  setMineruApiKey,
  setMineruCloudModel,
  setMineruForceOcrEnabled,
  setMineruLocalApiBase,
  setMineruLocalServerCommand,
  getMineruLocalServerIdleMinutes,
  setMineruLocalServerIdleMinutes,
  setMineruLocalBackend,
  setMineruMode,
  isGlobalAutoParseEnabled,
  setGlobalAutoParseEnabled,
  getMineruMaxAutoPages,
  normalizeMineruMaxAutoPages,
  setMineruMaxAutoPages,
  getMineruExcludePatterns,
  setMineruExcludePatterns,
} from "../utils/mineruConfig";
import {
  getNotesDirectoryPath,
  setNotesDirectoryPath,
  getNotesDirectoryFolder,
  setNotesDirectoryFolder,
  getNotesDirectoryAttachmentsFolder,
  setNotesDirectoryAttachmentsFolder,
  getNotesDirectoryNickname,
  setNotesDirectoryNickname,
} from "../utils/notesDirectoryConfig";
import {
  testMineruConnection,
  testMineruLocalConnection,
} from "../utils/mineruClient";
import {
  getMineruServerStatus,
  startMineruServer,
  stopMineruServer,
  onMineruServerStatusChange,
  syncMineruServerStatus,
  type MineruServerState,
} from "../utils/mineruServerManager";
import {
  MINERU_PARSE_FILTERS_CHANGED_EVENT,
  registerMineruManagerScript,
} from "./mineruManagerScript";
import {
  registerMineruSyncPointer,
  registerSyncPreferencePanel,
} from "./preferences/syncPanel";
import { getRuntimePlatformInfo } from "../utils/runtimePlatform";
import {
  describeLegacyClaudeBridgeRemoval,
  detectLegacyClaudeBridge,
  getClaudeBridgeStatus,
  onClaudeBridgeStatusChange,
  restartClaudeBridge,
  type ClaudeBridgeStatus,
} from "../claudeCode/bridgeProcess";
import { getConversationSystemPref } from "../shared/conversationSystemPrefs";
import {
  getClaudeAutoCompactThresholdPercent,
  getClaudeBridgeExtraArgsPref,
  getClaudeBridgeMode,
  getClaudeBridgeNodePathPref,
  getClaudeBridgeUrl,
  getClaudeCliPathPref,
  getCustomClaudeBridgeUrl,
  setClaudeBridgeExtraArgsPref,
  setClaudeBridgeMode,
  setClaudeBridgeNodePathPref,
  setClaudeCliPathPref,
  getClaudeConfigSourcePref,
  getClaudeManagedInstructionTemplatePref,
  getClaudePermissionModePref,
  getClaudeReasoningModePref,
  getClaudeRuntimeModelPref,
  getClaudeSettingSourcesByPref,
  isClaudeAutoCompactEnabled,
  isClaudeBlockStreamingEnabled,
  getLastUsedClaudeGlobalConversationKey,
  getLastUsedClaudePaperConversationKey,
  isClaudeCodeModeEnabled,
  setClaudeAutoCompactEnabled,
  setClaudeAutoCompactThresholdPercent,
  setClaudeBridgeUrl,
  setClaudeManagedInstructionTemplatePref,
  setClaudePermissionModePref,
  setClaudeReasoningModePref,
  setClaudeRuntimeModelPref,
  setClaudeBlockStreamingEnabled,
} from "../claudeCode/prefs";
import {
  buildClaudeModelPreferenceOptions,
  CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY,
  fetchClaudeModelCatalog,
  resolveClaudeModelPreferenceSelection,
  shouldPreserveClaudeCustomModelDraft,
  type ClaudeModelPreferenceOption,
} from "../claudeCode/modelCatalog";
import {
  fetchClaudePermissionModeCatalog,
  reconcileClaudePermissionMode,
} from "../claudeCode/permissionModes";
import {
  getCodexBinaryPathPref,
  getCodexHomePref,
  setCodexHomePref,
  getCodexReasoningModePref,
  getCodexRuntimeModelPref,
  resolveCodexRuntimeModel,
  isCodexAppServerModeEnabled,
  isNativeZoteroMcpToolsEnabled,
  setCodexBinaryPathPref,
  setNativeZoteroMcpToolsEnabled,
  setCodexReasoningModePref,
  setCodexPermissionStatePref,
  setCodexRuntimeModelPref,
} from "../codexAppServer/prefs";
import {
  getCodexPermissionOptionCatalog,
  getCodexPermissionStatusText,
  subscribeCodexPermissionProcessChanges,
  type CodexPermissionOptionCatalog,
} from "../codexAppServer/permissionProfiles";
import { applyCodexPermissionChoice } from "../codexAppServer/permissionState";
import { applyCodexAppServerModePreferenceChange } from "../codexAppServer/modePreference";
import { getConfiguredCodexAppServerBinaryPath } from "../codexAppServer/binaryPath";
import {
  getCodexAppServerReasoningChoices,
  CODEX_CUSTOMIZED_MODEL_OPTION_KEY,
  loadCodexAppServerModelCatalog,
  resolveCodexAppServerReasoningSelection,
  type CodexAppServerModelCatalogEntry,
} from "../codexAppServer/modelCatalog";
import {
  installOrUpdateCodexZoteroMcpConfig,
  probeCodexZoteroMcpThroughAppServer,
  readCodexNativeMcpSetupStatus,
} from "../codexAppServer/mcpSetup";
import {
  describeCodexZoteroMcpFailure,
  formatCodexZoteroMcpError,
} from "../codexAppServer/mcpErrors";
import {
  getClaudeRuntimeRootDir,
  getClaudeUserHomeDir,
} from "../claudeCode/projectSkills";
import { applyClaudeCodeModePreferenceChange } from "../claudeCode/bootstrapGate";
import {
  getOrCreateZoteroMcpBearerToken,
  getZoteroMcpServerUrl,
  resetZoteroMcpBearerToken,
} from "../agent/mcp/server";
import {
  getTavilyApiKey,
  setTavilyApiKey,
  getOpenAlexApiKey,
  setOpenAlexApiKey,
  isWebAccessConfigured,
} from "../webAccess/prefs";
import { registerWebAccessPreferences } from "./preferences/webAccessPanel";
import {
  registerAntigravityPreferences,
  type AntigravityPreferences,
} from "./preferences/antigravityPanel";
import { registerSavedFilesPreferences } from "./preferences/savedFilesPanel";
import { registerCodexProjectPreference } from "./preferences/codexProjects";
import { registerRuntimeRows } from "./preferences/runtimeRows";
import { getAgentFilesRoot } from "../utils/agentFilesDirectory";
import { TavilyClient } from "../webAccess/tavilyClient";
import {
  clearLibraryTextIndex,
  getLibraryTextIndexOverview,
  rebuildLibraryTextIndex,
  startLibraryTextIndex,
  stopLibraryTextIndex,
  type LibraryTextIndexOverview,
} from "../services/libraryTextIndex";
import {
  INDEX_BUDGET_MB_DEFAULT,
  INDEX_BUDGET_MB_MIN,
} from "../services/libraryTextIndex/constants";
import {
  getDefaultClaudeManagedInstructionBlock,
  readClaudeProjectManagedInstructionBlock,
  updateClaudeProjectManagedInstructionBlock,
} from "../claudeCode/bootstrap";

const CODEX_APP_SERVER_PATH_HELPER_TEXT_WINDOWS =
  "Optional. Leave blank to auto-detect native Windows Codex. WSL Codex is not supported because Zotero MCP uses Windows-local loopback. Or enter a native path such as C:\\nvm4w\\nodejs\\codex.cmd or C:\\Users\\<user>\\AppData\\Roaming\\npm\\codex.cmd.";
const CODEX_APP_SERVER_PATH_HELPER_TEXT_MACOS =
  "Optional. Leave blank to auto-detect. Or enter an absolute path such as /opt/homebrew/bin/codex or /usr/local/bin/codex.";
const CODEX_APP_SERVER_PATH_HELPER_TEXT_LINUX =
  "Optional. Leave blank to auto-detect. Or enter an absolute path such as /usr/local/bin/codex or ~/.local/bin/codex.";

function getCodexAppServerPathHelperText(): string {
  const platform = getRuntimePlatformInfo().platform;
  if (platform === "windows") return CODEX_APP_SERVER_PATH_HELPER_TEXT_WINDOWS;
  if (platform === "macos") return CODEX_APP_SERVER_PATH_HELPER_TEXT_MACOS;
  return CODEX_APP_SERVER_PATH_HELPER_TEXT_LINUX;
}
const DEFAULT_AGENT_BRIDGE_URL = "http://127.0.0.1:19787";

/** One plain-language line (plus details on failure) for the Bridge status. */
export function describeClaudeBridgeStatus(
  status: ClaudeBridgeStatus,
  managed: boolean,
): string {
  if (!managed) {
    return "Using your own bridge at the Bridge URL in Advanced. Zotero does not start one.";
  }
  switch (status.state) {
    case "running":
      return `Running${status.nodeVersion ? ` with Node.js ${status.nodeVersion}` : ""}.`;
    case "starting":
      return "Starting…";
    case "failed":
      return status.message || "The bridge could not start.";
    default:
      return "Not running. It starts when Claude Code mode needs it.";
  }
}

async function confirmCodexFullAccess(): Promise<boolean> {
  const dialogData: { [key: string]: unknown } = {
    loadCallback: () => {
      return;
    },
    unloadCallback: () => {
      return;
    },
  };
  const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      properties: {
        textContent: t(
          "Codex will have unrestricted access to the internet and any file available to Codex.",
        ),
      },
      styles: {
        width: "420px",
        lineHeight: "1.45",
        whiteSpace: "pre-line",
      },
    })
    .addButton(t("Enable full access"), "enable")
    .addButton(t("Cancel"), "cancel")
    .setDialogData(dialogData)
    .open(t("Enable Codex full access?"));
  const unregisterDialog = registerAddonDialog(dialog);
  try {
    await (dialogData as { unloadLock: { promise: Promise<void> } }).unloadLock
      .promise;
  } finally {
    unregisterDialog();
  }
  return (dialogData as { _lastButtonId?: string })._lastButtonId === "enable";
}

// ── Library index section (General tab) ─────────────────────

const LIBRARY_TEXT_INDEX_REFRESH_MS = 5000;
/** How long a failed action's message outlives the periodic refresh. */
const LIBRARY_TEXT_INDEX_ERROR_HOLD_MS = 15000;
const LIBRARY_TEXT_INDEX_CLEAR_FAILED =
  "Could not clear the index. Close other programs that may be using it and try again.";

function formatIndexMegabytes(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  const shown = mb > 0 && mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
  return `${shown.replace(/\.0$/, "")} MB`;
}

/**
 * One status line for the library index: "Indexed 587 of 600 papers · 13
 * queued · 2 could not be indexed · 41 MB of 500 MB", "Building… · " first
 * while it fills, "Index is off" when disabled.
 */
export function formatLibraryTextIndexStatus(
  overview: LibraryTextIndexOverview,
  translate: (en: string) => string,
): string {
  if (!overview.enabled) return translate("Index is off");
  const parts = [
    translate("Indexed {indexed} of {eligible} papers")
      .replace("{indexed}", String(overview.indexed))
      .replace("{eligible}", String(overview.eligible)),
  ];
  if (overview.queued > 0) {
    parts.push(
      translate("{count} queued").replace("{count}", String(overview.queued)),
    );
  }
  if (overview.failed > 0) {
    parts.push(
      translate("{count} could not be indexed").replace(
        "{count}",
        String(overview.failed),
      ),
    );
  }
  parts.push(
    translate("{used} of {budget}")
      .replace("{used}", formatIndexMegabytes(overview.usedBytes))
      .replace("{budget}", formatIndexMegabytes(overview.budgetBytes)),
  );
  if (overview.building) parts.unshift(translate("Building…"));
  return parts.join(" · ");
}

type LibraryTextIndexPrefKey =
  | "libraryTextIndexEnabled"
  | "libraryTextIndexBudgetMB";

export type LibraryTextIndexSettingsDeps = {
  doc: Document;
  addonRef: string;
  t: (en: string) => string;
  getPref: (key: LibraryTextIndexPrefKey) => unknown;
  setPref: (key: LibraryTextIndexPrefKey, value: boolean | number) => void;
  getOverview: () => Promise<LibraryTextIndexOverview>;
  rebuild: () => Promise<void>;
  clear: () => Promise<void>;
  /** A modal yes/no; `Services.prompt.confirm` in Zotero. */
  confirm: (title: string, text: string) => boolean;
  setInterval: (cb: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  /** Whether the Customization panel is showing; the refresh skips otherwise. */
  isVisible: () => boolean;
  /** The toggle applies at once: start/stop the running index. */
  start: () => Promise<void>;
  stop: () => Promise<void>;
  now?: () => number;
};

function readIndexBudgetMb(value: unknown): number {
  const mb = Number(value);
  return Number.isFinite(mb) && mb >= INDEX_BUDGET_MB_MIN
    ? Math.floor(mb)
    : INDEX_BUDGET_MB_DEFAULT;
}

/**
 * Binds the "Library index" block: the index toggle, the size limit, the
 * status line (refreshed on bind, every 5 s while visible, and after each
 * action) and the Rebuild/Clear buttons. Returns `dispose` for pane unload.
 */
export function bindLibraryTextIndexSettings(
  deps: LibraryTextIndexSettingsDeps,
): { refresh: () => Promise<void>; dispose: () => void } {
  const { doc, t: tr } = deps;
  const byId = <T extends Element>(suffix: string) =>
    doc.querySelector(
      `#${deps.addonRef}-library-text-index${suffix}`,
    ) as T | null;
  const setText = (suffix: string, text: string) => {
    const element = byId<HTMLElement>(suffix);
    if (element) element.textContent = tr(text);
  };
  setText("-label", "Library index");
  setText(
    "-hint",
    "Fills from the questions you ask and, while Zotero is idle, in the background.",
  );
  setText("-budget-label", "Size limit");
  setText(
    "-budget-hint",
    "Least-recently-searched papers are dropped above this size.",
  );
  setText("-rebuild", "Rebuild index");
  setText("-clear", "Clear index");

  const enabledInput = byId<HTMLInputElement>("-enabled");
  const budgetInput = byId<HTMLInputElement>("-budget");
  const status = byId<HTMLElement>("-status");
  const rebuildButton = byId<HTMLButtonElement>("-rebuild");
  const clearButton = byId<HTMLButtonElement>("-clear");

  let busy = false;
  let disposed = false;
  let refreshSeq = 0;
  /** A failed action's message stays on the line until then. */
  let errorShownUntil = 0;
  const now = deps.now || Date.now;

  const refresh = async () => {
    if (disposed || busy || now() < errorShownUntil) return;
    const seq = ++refreshSeq;
    let text: string;
    try {
      text = formatLibraryTextIndexStatus(await deps.getOverview(), tr);
    } catch (error) {
      appLogger.debug("LLM index: settings status failed", error);
      return;
    }
    // A newer refresh or an action that started meanwhile owns the line.
    if (disposed || busy || seq !== refreshSeq || !status) return;
    if (now() < errorShownUntil) return;
    status.textContent = text;
  };

  const isIndexOn = () => enabledInput?.checked !== false;
  const syncControls = () => {
    if (enabledInput) enabledInput.disabled = busy;
    // Rebuild with the index off would only delete; Clear stays available.
    if (rebuildButton) rebuildButton.disabled = busy || !isIndexOn();
    if (clearButton) clearButton.disabled = busy;
  };
  const runAction = async (
    action: () => Promise<void>,
    failureMessage: string | null,
  ) => {
    if (busy || disposed) return;
    busy = true;
    errorShownUntil = 0;
    refreshSeq += 1;
    syncControls();
    if (status) status.textContent = tr("Working…");
    let failed = false;
    try {
      await action();
    } catch (error) {
      failed = true;
      appLogger.warn("LLM index: settings action failed", error);
    } finally {
      busy = false;
      if (!disposed) syncControls();
    }
    if (failed && failureMessage && status && !disposed) {
      status.textContent = tr(failureMessage);
      errorShownUntil = now() + LIBRARY_TEXT_INDEX_ERROR_HOLD_MS;
      return;
    }
    await refresh();
  };

  if (enabledInput) {
    const value = deps.getPref("libraryTextIndexEnabled");
    enabledInput.checked =
      value !== false && `${value ?? ""}`.toLowerCase() !== "false";
    enabledInput.addEventListener("change", () => {
      if (busy) {
        // An action owns the index right now; the toggle waits for it.
        enabledInput.checked = !enabledInput.checked;
        return;
      }
      const on = enabledInput.checked;
      deps.setPref("libraryTextIndexEnabled", on);
      void runAction(on ? deps.start : deps.stop, null);
    });
  }

  if (budgetInput) {
    budgetInput.value = String(
      readIndexBudgetMb(deps.getPref("libraryTextIndexBudgetMB")),
    );
    budgetInput.addEventListener("change", () => {
      const stored = readIndexBudgetMb(
        deps.getPref("libraryTextIndexBudgetMB"),
      );
      const raw = `${budgetInput.value ?? ""}`.trim();
      const next = raw ? Number(raw) : NaN;
      if (!Number.isFinite(next) || next < INDEX_BUDGET_MB_MIN) {
        budgetInput.value = String(stored);
        return;
      }
      const mb = Math.floor(next);
      budgetInput.value = String(mb);
      if (mb !== stored) deps.setPref("libraryTextIndexBudgetMB", mb);
      void refresh();
    });
  }

  rebuildButton?.addEventListener("click", () => {
    if (busy || !isIndexOn()) return;
    void runAction(deps.rebuild, LIBRARY_TEXT_INDEX_CLEAR_FAILED);
  });
  clearButton?.addEventListener("click", () => {
    if (busy) return;
    const confirmed = deps.confirm(
      tr("Clear library index"),
      tr(
        "This deletes the local index database. Your library and PDFs are not touched. Library questions will be slower until the index refills.",
      ),
    );
    if (confirmed) void runAction(deps.clear, LIBRARY_TEXT_INDEX_CLEAR_FAILED);
  });

  syncControls();
  const interval = deps.setInterval(() => {
    if (deps.isVisible()) void refresh();
  }, LIBRARY_TEXT_INDEX_REFRESH_MS);
  void refresh();

  return {
    refresh,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      deps.clearInterval(interval);
    },
  };
}

// ── Main export ────────────────────────────────────────────────────

export async function registerPrefsScripts(_window: Window | undefined | null) {
  if (!_window) {
    appLogger.debug("Preferences window not available");
    return;
  }

  const doc = _window.document;
  const notifyMineruParseFiltersChanged = () => {
    _window.dispatchEvent(
      new _window.CustomEvent(MINERU_PARSE_FILTERS_CHANGED_EVENT),
    );
  };
  await new Promise((resolve) => setTimeout(resolve, 100));

  // Loading the provider groups runs preference migrations before the notice
  // is consumed. Keep this informational and nonblocking.
  getModelProviderGroups();
  if (consumeOutputTokenAutoMigrationNotice()) {
    try {
      const notice = new (
        Zotero as unknown as {
          ProgressWindow: new () => {
            changeHeadline: (text: string) => void;
            addDescription: (text: string) => void;
            show: () => void;
            close: () => void;
          };
        }
      ).ProgressWindow();
      notice.changeHeadline(t("Output limits updated"));
      notice.addDescription(
        t(
          "Output limits were reset to Auto in this update. You can set a custom per-response limit in Advanced settings.",
        ),
      );
      notice.show();
      setTimeout(() => notice.close(), 6000);
    } catch (err) {
      appLogger.warn("LLM: failed to show output-limit migration notice", err);
    }
  }

  // ── Translate static XHTML text ────────────────────────────────
  // Tab buttons
  const tabButtons = doc.querySelectorAll("[data-pref-tab]");
  for (let i = 0; i < tabButtons.length; i++) {
    const btn = tabButtons[i] as HTMLElement;
    const text = btn.textContent?.trim();
    if (text) btn.textContent = t(text);
  }
  // Walk all labels, spans, and helper text in the preference panels
  // and translate their text content if it matches a known key.
  // Collapse multi-line whitespace into a single space for translation lookup
  const normalizeWs = (s: string): string => s.replace(/\s+/g, " ").trim();

  const translateTextNodes = (container: Element) => {
    const elements = container.querySelectorAll(
      "label, span, div, summary, button, option, a",
    );
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i] as HTMLElement;
      // For labels with inputs, translate the text node after the input
      if (el.tagName.toLowerCase() === "label" && el.querySelector("input")) {
        for (const child of Array.from(el.childNodes)) {
          if (
            child &&
            child.nodeType === 3 /* TEXT_NODE */ &&
            child.textContent &&
            child.textContent.trim()
          ) {
            const original = normalizeWs(child.textContent);
            const translated = t(original);
            if (translated !== original) {
              child.textContent = ` ${translated}`;
            }
          }
        }
        continue;
      }
      // For plain text elements (no children) — replace directly
      if (el.children.length === 0) {
        const text = normalizeWs(el.textContent || "");
        if (text) {
          const translated = t(text);
          if (translated !== text) {
            el.textContent = translated;
          }
        }
        continue;
      }
      // For elements with inline children (e.g., <a>, <br>, <strong>) —
      // translate each text node individually
      for (const child of Array.from(el.childNodes)) {
        if (
          child &&
          child.nodeType === 3 /* TEXT_NODE */ &&
          child.textContent &&
          child.textContent.trim()
        ) {
          const original = normalizeWs(child.textContent);
          const translated = t(original);
          if (translated !== original) {
            child.textContent = ` ${translated} `;
          }
        }
      }
    }
  };
  const translateAttributes = (container: Element) => {
    const elements = container.querySelectorAll(
      "[placeholder], [title], [aria-label]",
    );
    const attrs = ["placeholder", "title", "aria-label"] as const;
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      for (const attr of attrs) {
        const value = el.getAttribute(attr);
        if (!value?.trim()) continue;
        const translated = t(normalizeWs(value));
        if (translated !== value) el.setAttribute(attr, translated);
      }
    }
  };
  const prefPanels = doc.querySelectorAll("[data-pref-panel]");
  for (let i = 0; i < prefPanels.length; i++) {
    translateTextNodes(prefPanels[i]);
    translateAttributes(prefPanels[i]);
  }
  const mineruApiKeyEl = doc.querySelector(
    `#${config.addonRef}-mineru-api-key`,
  ) as HTMLInputElement | null;
  if (mineruApiKeyEl?.placeholder) {
    mineruApiKeyEl.placeholder = t(mineruApiKeyEl.placeholder);
  }
  const mineruLocalApiBaseEl = doc.querySelector(
    `#${config.addonRef}-mineru-local-api-base`,
  ) as HTMLInputElement | null;
  if (mineruLocalApiBaseEl?.placeholder) {
    mineruLocalApiBaseEl.placeholder = t(mineruLocalApiBaseEl.placeholder);
  }
  const mineruLocalServerCommandEl = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-command`,
  ) as HTMLInputElement | null;
  if (mineruLocalServerCommandEl?.placeholder) {
    mineruLocalServerCommandEl.placeholder = t(
      mineruLocalServerCommandEl.placeholder,
    );
  }
  // Translate language dropdown options
  const localeSelectEl = doc.querySelector(
    `#${config.addonRef}-locale-select`,
  ) as HTMLSelectElement | null;
  if (localeSelectEl) {
    const autoOption = localeSelectEl.querySelector(
      'option[value="auto"]',
    ) as HTMLOptionElement | null;
    if (autoOption) autoOption.textContent = t("Auto (follow Zotero)");
  }
  // Translate restart hint
  const restartHint = doc.querySelector(
    `#${config.addonRef}-locale-restart-hint`,
  ) as HTMLElement | null;
  if (restartHint)
    restartHint.textContent = t("Restart Zotero to apply language change.");

  // ── Tab bar switching ───────────────────────────────────────────
  const tabBar = doc.querySelector(
    `#${config.addonRef}-pref-tab-bar`,
  ) as HTMLElement | null;
  if (tabBar) {
    const switchTab = (tabId: string) => {
      // Hide all panels
      const panels = doc.querySelectorAll("[data-pref-panel]");
      for (let i = 0; i < panels.length; i++) {
        (panels[i] as HTMLElement).style.display = "none";
      }
      // Show target panel
      const target = doc.querySelector(
        `[data-pref-panel="${tabId}"]`,
      ) as HTMLElement | null;
      if (target) target.style.display = "flex";
      // Update tab button styles
      const tabs = tabBar.querySelectorAll("[data-pref-tab]");
      for (let i = 0; i < tabs.length; i++) {
        const btn = tabs[i] as HTMLElement;
        if (btn.getAttribute("data-pref-tab") === tabId) {
          btn.style.color = "FieldText";
          btn.style.background = "Field";
          btn.style.fontWeight = "600";
          btn.style.boxShadow = "0 1px 3px rgba(0,0,0,0.12)";
        } else {
          btn.style.color = "var(--fill-secondary, #888)";
          btn.style.background = "transparent";
          btn.style.fontWeight = "500";
          btn.style.boxShadow = "none";
        }
      }
    };
    // Wire click handlers
    const tabBtns = tabBar.querySelectorAll("[data-pref-tab]");
    for (let i = 0; i < tabBtns.length; i++) {
      const btn = tabBtns[i] as HTMLElement;
      btn.addEventListener("click", () => {
        switchTab(btn.getAttribute("data-pref-tab") || "models");
      });
    }
    // Activate first tab
    const requested = consumeRequestedPreferencesTarget();
    const requestedTab =
      requested && tabBar.querySelector(`[data-pref-tab="${requested.tab}"]`)
        ? requested.tab
        : null;
    switchTab(requestedTab || "models");
    if (requestedTab && requested?.section) {
      revealPreferencesSection(doc, requested.section);
    }
  }

  const modelSections = doc.querySelector(
    `#${config.addonRef}-model-sections`,
  ) as HTMLDivElement | null;
  const providerAdder = doc.querySelector(
    `#${config.addonRef}-add-provider`,
  ) as HTMLDivElement | null;
  const popupAddTextEnabledInput = doc.querySelector(
    `#${config.addonRef}-popup-add-text-enabled`,
  ) as HTMLInputElement | null;
  const popupInlineAskEnabledInput = doc.querySelector(
    `#${config.addonRef}-popup-inline-ask-enabled`,
  ) as HTMLInputElement | null;
  const noteIncludeUserPromptInput = doc.querySelector(
    `#${config.addonRef}-note-include-user-prompt`,
  ) as HTMLInputElement | null;
  const enableAgentModeInput = doc.querySelector(
    `#${config.addonRef}-enable-agent-mode`,
  ) as HTMLInputElement | null;
  const tavilyApiKeyInput = doc.querySelector(
    `#${config.addonRef}-tavily-api-key`,
  ) as HTMLInputElement | null;
  const tavilyTestButton = doc.querySelector(
    `#${config.addonRef}-tavily-test`,
  ) as HTMLButtonElement | null;
  const tavilyStatus = doc.querySelector(
    `#${config.addonRef}-tavily-status`,
  ) as HTMLSpanElement | null;
  const tavilyKeyLink = doc.querySelector(
    `#${config.addonRef}-tavily-key-link`,
  ) as HTMLAnchorElement | null;
  const openalexApiKeyInput = doc.querySelector(
    `#${config.addonRef}-openalex-api-key`,
  ) as HTMLInputElement | null;
  const openalexTestButton = doc.querySelector(
    `#${config.addonRef}-openalex-test`,
  ) as HTMLButtonElement | null;
  const openalexStatus = doc.querySelector(
    `#${config.addonRef}-openalex-status`,
  ) as HTMLSpanElement | null;
  const openalexKeyLink = doc.querySelector(
    `#${config.addonRef}-openalex-key-link`,
  ) as HTMLAnchorElement | null;
  const codexAppServerEnableToggle = doc.querySelector(
    `#${config.addonRef}-codex-app-server-enable`,
  ) as HTMLInputElement | null;
  const codexAppServerSettingsWrap = doc.querySelector(
    `#${config.addonRef}-codex-app-server-settings`,
  ) as HTMLDivElement | null;
  const codexAppServerModelSelect = doc.querySelector(
    `#${config.addonRef}-codex-app-server-model`,
  ) as HTMLSelectElement | null;
  const codexAppServerCustomModelWrap = doc.querySelector(
    `#${config.addonRef}-codex-app-server-custom-model-wrap`,
  ) as HTMLDivElement | null;
  const codexAppServerCustomModelInput = doc.querySelector(
    `#${config.addonRef}-codex-app-server-custom-model`,
  ) as HTMLInputElement | null;
  const codexAppServerModelStatus = doc.querySelector(
    `#${config.addonRef}-codex-app-server-model-status`,
  ) as HTMLSpanElement | null;
  const codexAppServerModelRefreshButton = doc.querySelector(
    `#${config.addonRef}-codex-app-server-model-refresh`,
  ) as HTMLButtonElement | null;
  // The Codex model is whatever the catalog select names, unless the user
  // picked "Customized" and typed one the installed CLI knows about.
  const resolveCodexModelValue = (): string =>
    codexAppServerModelSelect?.value === CODEX_CUSTOMIZED_MODEL_OPTION_KEY
      ? codexAppServerCustomModelInput?.value.trim() || ""
      : codexAppServerModelSelect?.value.trim() || "";
  const codexAppServerReasoningSelect = doc.querySelector(
    `#${config.addonRef}-codex-app-server-reasoning`,
  ) as HTMLSelectElement | null;
  const codexPermissionProfileSelect = doc.querySelector(
    `#${config.addonRef}-codex-app-server-permission-profile`,
  ) as HTMLSelectElement | null;
  const codexPermissionProfileStatus = doc.querySelector(
    `#${config.addonRef}-codex-app-server-permission-status`,
  ) as HTMLSpanElement | null;
  const codexPermissionProfileRefresh = doc.querySelector(
    `#${config.addonRef}-codex-app-server-permission-refresh`,
  ) as HTMLButtonElement | null;
  const codexAppServerPathInput = doc.querySelector(
    `#${config.addonRef}-codex-app-server-path`,
  ) as HTMLInputElement | null;
  const codexHomeInput = doc.querySelector(
    `#${config.addonRef}-codex-home`,
  ) as HTMLInputElement | null;
  const codexAppServerPathHelper = doc.querySelector(
    `#${config.addonRef}-codex-app-server-path-helper`,
  ) as HTMLSpanElement | null;
  const codexAppServerTestBtn = doc.querySelector(
    `#${config.addonRef}-codex-app-server-test`,
  ) as HTMLButtonElement | null;
  const codexAppServerStatus = doc.querySelector(
    `#${config.addonRef}-codex-app-server-status`,
  ) as HTMLSpanElement | null;
  const codexAppServerMcpEnableInput = doc.querySelector(
    `#${config.addonRef}-codex-app-server-mcp-enable`,
  ) as HTMLInputElement | null;
  const codexAppServerMcpSetupBtn = doc.querySelector(
    `#${config.addonRef}-codex-app-server-mcp-setup`,
  ) as HTMLButtonElement | null;
  const codexAppServerMcpStatus = doc.querySelector(
    `#${config.addonRef}-codex-app-server-mcp-status`,
  ) as HTMLSpanElement | null;
  if (!modelSections || !providerAdder) return;

  registerProvidersPanel({
    window: _window,
    container: modelSections,
    adder: providerAdder,
  });

  // ── Global settings ────────────────────────────────────────────

  if (popupAddTextEnabledInput) {
    const prefValue = Zotero.Prefs.get(
      `${config.prefsPrefix}.showPopupAddText`,
      true,
    );
    popupAddTextEnabledInput.checked =
      prefValue !== false && `${prefValue || ""}`.toLowerCase() !== "false";
    popupAddTextEnabledInput.addEventListener("change", () => {
      Zotero.Prefs.set(
        `${config.prefsPrefix}.showPopupAddText`,
        popupAddTextEnabledInput.checked,
        true,
      );
    });
  }

  if (popupInlineAskEnabledInput) {
    const prefValue = Zotero.Prefs.get(
      `${config.prefsPrefix}.showPopupInlineAsk`,
      true,
    );
    popupInlineAskEnabledInput.checked =
      prefValue !== false && `${prefValue || ""}`.toLowerCase() !== "false";
    popupInlineAskEnabledInput.addEventListener("change", () => {
      Zotero.Prefs.set(
        `${config.prefsPrefix}.showPopupInlineAsk`,
        popupInlineAskEnabledInput.checked,
        true,
      );
    });
  }

  if (noteIncludeUserPromptInput) {
    noteIncludeUserPromptInput.checked = includeUserPromptInSavedNotes();
    noteIncludeUserPromptInput.addEventListener("change", () => {
      Zotero.Prefs.set(
        `${config.prefsPrefix}.${NOTE_INCLUDE_USER_PROMPT_PREF}`,
        noteIncludeUserPromptInput.checked,
        true,
      );
    });
  }

  if (doc.querySelector(`#${config.addonRef}-library-text-index-section`)) {
    const customizationPanel = doc.querySelector(
      `#${config.addonRef}-pref-panel-customization`,
    ) as HTMLElement | null;
    const libraryTextIndexSettings = bindLibraryTextIndexSettings({
      doc,
      addonRef: config.addonRef,
      t,
      getPref: (key) => Zotero.Prefs.get(`${config.prefsPrefix}.${key}`, true),
      setPref: (key, value) =>
        Zotero.Prefs.set(`${config.prefsPrefix}.${key}`, value, true),
      getOverview: () => getLibraryTextIndexOverview(),
      rebuild: () => rebuildLibraryTextIndex(),
      clear: () => clearLibraryTextIndex(),
      start: () => startLibraryTextIndex(),
      stop: () => stopLibraryTextIndex(),
      confirm: (title, text) => {
        const prompt = (
          globalThis as {
            Services?: {
              prompt?: {
                confirm?: (win: Window, title: string, text: string) => boolean;
              };
            };
          }
        ).Services?.prompt;
        return prompt?.confirm
          ? prompt.confirm(_window, title, text)
          : _window.confirm(text);
      },
      setInterval: (cb, ms) => _window.setInterval(cb, ms),
      clearInterval: (handle) => _window.clearInterval(handle as number),
      isVisible: () =>
        !_window.closed &&
        (!customizationPanel || customizationPanel.style.display !== "none"),
    });
    _window.addEventListener("unload", libraryTextIndexSettings.dispose, {
      once: true,
    });
  }

  const sidebarLayoutSelect = doc.querySelector(
    `#${config.addonRef}-sidebar-layout`,
  ) as HTMLSelectElement | null;
  if (sidebarLayoutSelect) {
    const label = doc.querySelector(
      `label[for="${config.addonRef}-sidebar-layout"]`,
    );
    if (label) label.textContent = t("Sidebar layout");
    const hint = doc.getElementById(`${config.addonRef}-sidebar-layout-hint`);
    if (hint)
      hint.textContent = t(
        "Show chat in its own sidebar or alongside Zotero’s other item sections. Changes apply immediately.",
      );
    for (const option of Array.from(sidebarLayoutSelect.options)) {
      option.textContent = t(
        option.getAttribute("value") === "stacked"
          ? "Stacked (default)"
          : "Independent",
      );
    }
    sidebarLayoutSelect.value = getSidebarLayout();
    sidebarLayoutSelect.addEventListener("change", () => {
      Zotero.Prefs.set(
        SIDEBAR_LAYOUT_PREF,
        sidebarLayoutSelect.value === "stacked" ? "stacked" : "independent",
        true,
      );
    });
    sidebarLayoutSelect.dataset.preferenceBound = "true";
  }

  const fontScaleSlider = doc.querySelector(
    `#${config.addonRef}-panel-font-scale`,
  ) as HTMLInputElement | null;
  const fontScaleReadout = doc.querySelector(
    `#${config.addonRef}-panel-font-scale-readout`,
  ) as HTMLSpanElement | null;
  const fontScaleResetBtn = doc.querySelector(
    `#${config.addonRef}-panel-font-scale-reset`,
  ) as HTMLButtonElement | null;
  const messageLineSpacingSlider = doc.querySelector(
    `#${config.addonRef}-message-line-spacing`,
  ) as HTMLInputElement | null;
  const messageLineSpacingReadout = doc.querySelector(
    `#${config.addonRef}-message-line-spacing-readout`,
  ) as HTMLSpanElement | null;
  const messageLineSpacingResetBtn = doc.querySelector(
    `#${config.addonRef}-message-line-spacing-reset`,
  ) as HTMLButtonElement | null;
  const messageParagraphSpacingSlider = doc.querySelector(
    `#${config.addonRef}-message-paragraph-spacing`,
  ) as HTMLInputElement | null;
  const messageParagraphSpacingReadout = doc.querySelector(
    `#${config.addonRef}-message-paragraph-spacing-readout`,
  ) as HTMLSpanElement | null;
  const messageParagraphSpacingResetBtn = doc.querySelector(
    `#${config.addonRef}-message-paragraph-spacing-reset`,
  ) as HTMLButtonElement | null;
  const messageWordSpacingSlider = doc.querySelector(
    `#${config.addonRef}-message-word-spacing`,
  ) as HTMLInputElement | null;
  const messageWordSpacingReadout = doc.querySelector(
    `#${config.addonRef}-message-word-spacing-readout`,
  ) as HTMLSpanElement | null;
  const messageWordSpacingResetBtn = doc.querySelector(
    `#${config.addonRef}-message-word-spacing-reset`,
  ) as HTMLButtonElement | null;
  const messageFontFamilyInput = doc.querySelector(
    `#${config.addonRef}-message-font-family`,
  ) as HTMLInputElement | null;
  const messageFontFamilyResetBtn = doc.querySelector(
    `#${config.addonRef}-message-font-family-reset`,
  ) as HTMLButtonElement | null;

  if (fontScaleSlider) {
    const showFontScale = (value: number) => {
      fontScaleSlider.value = String(value);
      if (fontScaleReadout) fontScaleReadout.textContent = `${value}%`;
    };
    const applyFontScale = (value: number) => {
      // Saves the setting and updates every open panel.
      setPanelFontScale(value);
      showFontScale(panelFontScalePercent);
    };

    showFontScale(getFontScalePref());
    // The composer's More menu and Cmd/Ctrl + - 0 change it too.
    const stopFollowingFontScale = onPanelTypographyChange(() =>
      showFontScale(panelFontScalePercent),
    );
    doc.defaultView?.addEventListener("unload", stopFollowingFontScale, {
      once: true,
    });

    fontScaleSlider.addEventListener("input", () => {
      const next = Number(fontScaleSlider.value);
      if (!Number.isFinite(next)) return;
      applyFontScale(next);
    });

    if (fontScaleResetBtn) {
      fontScaleResetBtn.addEventListener("click", () => {
        applyFontScale(FONT_SCALE_DEFAULT_PERCENT);
      });
    }
  }

  // Message typography: the composer's More menu changes it too, so each
  // control shows the current value after every change.
  const formatPx = (value: number) =>
    `${Number.isInteger(value) ? String(value) : value.toFixed(1)}px`;
  const spacingControls: {
    key: MessageSpacingKey;
    slider: HTMLInputElement | null;
    readout: HTMLSpanElement | null;
    reset: HTMLButtonElement | null;
    format: (value: number) => string;
  }[] = [
    {
      key: "lineSpacing",
      slider: messageLineSpacingSlider,
      readout: messageLineSpacingReadout,
      reset: messageLineSpacingResetBtn,
      format: (value) => `${value}%`,
    },
    {
      key: "paragraphSpacing",
      slider: messageParagraphSpacingSlider,
      readout: messageParagraphSpacingReadout,
      reset: messageParagraphSpacingResetBtn,
      format: formatPx,
    },
    {
      key: "wordSpacing",
      slider: messageWordSpacingSlider,
      readout: messageWordSpacingReadout,
      reset: messageWordSpacingResetBtn,
      format: formatPx,
    },
  ];
  const showMessageTypography = () => {
    const current = getMessageTypography();
    for (const { key, slider, readout, format } of spacingControls) {
      if (slider) slider.value = String(current[key]);
      if (readout) readout.textContent = format(current[key]);
    }
    // The field is not rewritten while it is being typed in.
    if (
      messageFontFamilyInput &&
      doc.activeElement !== messageFontFamilyInput &&
      messageFontFamilyInput.value !== current.fontFamily
    ) {
      messageFontFamilyInput.value = current.fontFamily;
    }
  };
  for (const { key, slider, reset } of spacingControls) {
    if (!slider) continue;
    slider.addEventListener("input", () => {
      const next = Number(slider.value);
      if (!Number.isFinite(next)) return;
      setMessageTypography({ [key]: next });
    });
    reset?.addEventListener("click", () => {
      setMessageTypography({
        [key]: MESSAGE_SPACING_RANGES[key].defaultValue,
      });
    });
  }
  if (messageFontFamilyInput) {
    messageFontFamilyInput.addEventListener("input", () => {
      setMessageTypography({ fontFamily: messageFontFamilyInput.value });
    });
    messageFontFamilyResetBtn?.addEventListener("click", () => {
      setMessageTypography({ fontFamily: "" });
      messageFontFamilyInput.value = "";
    });
  }
  showMessageTypography();
  const stopFollowingMessageTypography = onPanelTypographyChange(
    showMessageTypography,
  );
  doc.defaultView?.addEventListener("unload", stopFollowingMessageTypography, {
    once: true,
  });

  // Every collapsed Agent row carries a summary line, so the tab answers "how
  // is this set up?" without opening anything. The real implementation is
  // installed once every control exists; the async catalog refreshes defined
  // above call through this holder.
  let refreshAgentRowSummaries: () => void = () => undefined;

  const claudeCodeEnableToggle = doc.querySelector(
    `#${config.addonRef}-agent-backend-mode`,
  ) as HTMLInputElement | null;
  const agentBridgeSettingsWrap = doc.querySelector(
    `#${config.addonRef}-agent-bridge-settings`,
  ) as HTMLDivElement | null;
  const agentBridgeUrlInput = doc.querySelector(
    `#${config.addonRef}-agent-bridge-url`,
  ) as HTMLInputElement | null;
  const agentClaudeConfigSourceSelect = doc.querySelector(
    `#${config.addonRef}-agent-claude-config-source`,
  ) as HTMLSelectElement | null;
  const originalAgentPermissionModeSelect = doc.querySelector(
    `#${config.addonRef}-original-agent-permission-mode`,
  ) as HTMLSelectElement | null;
  const originalAgentPermissionModeDescription = doc.querySelector(
    `#${config.addonRef}-original-agent-permission-mode-description`,
  ) as HTMLSpanElement | null;
  const agentPermissionModeSelect = doc.querySelector(
    `#${config.addonRef}-agent-permission-mode`,
  ) as HTMLSelectElement | null;
  const claudePermissionModeStatus = doc.querySelector(
    `#${config.addonRef}-claude-code-permission-status`,
  ) as HTMLSpanElement | null;
  const claudePermissionModeRefresh = doc.querySelector(
    `#${config.addonRef}-claude-code-permission-refresh`,
  ) as HTMLButtonElement | null;
  const claudeConfigPathsWrap = doc.querySelector(
    `#${config.addonRef}-claude-config-paths`,
  ) as HTMLDivElement | null;
  const claudeCodeModelSelect = doc.querySelector(
    `#${config.addonRef}-claude-code-model`,
  ) as HTMLSelectElement | null;
  const claudeCodeCustomModelWrap = doc.querySelector(
    `#${config.addonRef}-claude-code-custom-model-wrap`,
  ) as HTMLDivElement | null;
  const claudeCodeCustomModelInput = doc.querySelector(
    `#${config.addonRef}-claude-code-custom-model`,
  ) as HTMLInputElement | null;
  const claudeCodeModelStatus = doc.querySelector(
    `#${config.addonRef}-claude-code-model-status`,
  ) as HTMLSpanElement | null;
  const claudeCodeModelRefreshButton = doc.querySelector(
    `#${config.addonRef}-claude-code-model-refresh`,
  ) as HTMLButtonElement | null;
  const claudeCodeReasoningSelect = doc.querySelector(
    `#${config.addonRef}-claude-code-reasoning`,
  ) as HTMLSelectElement | null;
  const claudeCodeBlockStreamingInput = doc.querySelector(
    `#${config.addonRef}-claude-code-block-streaming`,
  ) as HTMLInputElement | null;
  const claudeCodeAutoCompactInput = doc.querySelector(
    `#${config.addonRef}-claude-code-auto-compact`,
  ) as HTMLInputElement | null;
  const claudeCodeAutoCompactThresholdInput = doc.querySelector(
    `#${config.addonRef}-claude-code-auto-compact-threshold`,
  ) as HTMLInputElement | null;
  const claudeCodeAutoCompactThresholdValue = doc.querySelector(
    `#${config.addonRef}-claude-code-auto-compact-threshold-value`,
  ) as HTMLSpanElement | null;
  const claudeConfigDocLink = doc.querySelector(
    `#${config.addonRef}-claude-config-doc-link`,
  ) as HTMLAnchorElement | null;
  const claudeTraceEnabledInput = doc.querySelector(
    `#${config.addonRef}-claude-trace-enabled`,
  ) as HTMLInputElement | null;
  const claudeTracePathEl = doc.querySelector(
    `#${config.addonRef}-claude-trace-path`,
  ) as HTMLDivElement | null;
  const claudeTraceCopyBtn = doc.querySelector(
    `#${config.addonRef}-claude-trace-copy-path`,
  ) as HTMLButtonElement | null;
  const claudeManagedInstructionTemplateInput = doc.querySelector(
    `#${config.addonRef}-claude-managed-instruction-template`,
  ) as HTMLTextAreaElement | null;
  const claudeManagedInstructionUpdateBtn = doc.querySelector(
    `#${config.addonRef}-claude-managed-instruction-update`,
  ) as HTMLButtonElement | null;
  const claudeManagedInstructionResetBtn = doc.querySelector(
    `#${config.addonRef}-claude-managed-instruction-reset`,
  ) as HTMLButtonElement | null;
  const claudeManagedInstructionStatus = doc.querySelector(
    `#${config.addonRef}-claude-managed-instruction-status`,
  ) as HTMLSpanElement | null;

  if (enableAgentModeInput) {
    const prefValue = Zotero.Prefs.get(
      `${config.prefsPrefix}.enableAgentMode`,
      true,
    );
    enableAgentModeInput.checked =
      prefValue === true || `${prefValue || ""}`.toLowerCase() === "true";
    enableAgentModeInput.addEventListener("change", () => {
      Zotero.Prefs.set(
        `${config.prefsPrefix}.enableAgentMode`,
        enableAgentModeInput.checked,
        true,
      );
    });
  }

  registerWebAccessPreferences(doc);

  if (tavilyApiKeyInput) {
    tavilyApiKeyInput.value = getTavilyApiKey();
    const commitTavilyKey = () => {
      setTavilyApiKey(tavilyApiKeyInput.value);
      tavilyApiKeyInput.value = getTavilyApiKey();
      if (tavilyStatus) {
        tavilyStatus.style.display = "none";
        tavilyStatus.textContent = "";
      }
      refreshAgentRowSummaries();
    };
    tavilyApiKeyInput.addEventListener("change", commitTavilyKey);
    tavilyApiKeyInput.addEventListener("blur", commitTavilyKey);
  }

  if (tavilyKeyLink) {
    tavilyKeyLink.addEventListener("click", (event) => {
      event.preventDefault();
      Zotero.launchURL("https://app.tavily.com");
    });
  }

  if (tavilyTestButton && tavilyStatus) {
    tavilyTestButton.addEventListener("click", () => {
      void (async () => {
        const key = tavilyApiKeyInput?.value.trim() || getTavilyApiKey();
        tavilyStatus.style.display = "inline";
        if (!key) {
          tavilyStatus.style.color = "red";
          tavilyStatus.textContent = t("Enter a Tavily API key first.");
          return;
        }
        setTavilyApiKey(key);
        if (tavilyApiKeyInput) tavilyApiKeyInput.value = key;
        tavilyTestButton.disabled = true;
        tavilyStatus.style.color = "var(--fill-secondary, #888)";
        tavilyStatus.textContent = t("Testing…");
        try {
          const usage = await new TavilyClient(key).getUsage();
          tavilyStatus.style.color = "green";
          tavilyStatus.textContent = `${t("Connected")} · ${usage.plan}`;
        } catch (error) {
          tavilyStatus.style.color = "red";
          tavilyStatus.textContent = t(
            error instanceof Error ? error.message : String(error),
          );
        } finally {
          tavilyTestButton.disabled = false;
        }
      })();
    });
  }

  if (openalexApiKeyInput) {
    openalexApiKeyInput.value = getOpenAlexApiKey();
    const commitOpenAlexKey = () => {
      setOpenAlexApiKey(openalexApiKeyInput.value);
      openalexApiKeyInput.value = getOpenAlexApiKey();
      if (openalexStatus) {
        openalexStatus.style.display = "none";
        openalexStatus.textContent = "";
      }
    };
    openalexApiKeyInput.addEventListener("change", commitOpenAlexKey);
    openalexApiKeyInput.addEventListener("blur", commitOpenAlexKey);
  }

  if (openalexKeyLink) {
    openalexKeyLink.addEventListener("click", (event) => {
      event.preventDefault();
      Zotero.launchURL("https://openalex.org/settings/api-key");
    });
  }

  if (openalexTestButton && openalexStatus) {
    openalexTestButton.addEventListener("click", () => {
      void (async () => {
        const key = openalexApiKeyInput?.value.trim() || getOpenAlexApiKey();
        openalexStatus.style.display = "inline";
        if (!key) {
          openalexStatus.style.color = "red";
          openalexStatus.textContent = t("Enter an OpenAlex API key first.");
          return;
        }
        setOpenAlexApiKey(key);
        if (openalexApiKeyInput) openalexApiKeyInput.value = key;
        openalexTestButton.disabled = true;
        openalexStatus.style.color = "var(--fill-secondary, #888)";
        openalexStatus.textContent = t("Testing…");
        try {
          const response = await fetch(
            "https://api.openalex.org/works?per_page=1&select=id",
            {
              headers: {
                Accept: "application/json",
                Authorization: `Bearer ${key}`,
              },
            },
          );
          if (response.ok) {
            openalexStatus.style.color = "green";
            openalexStatus.textContent = t("Connected");
          } else {
            openalexStatus.style.color = "red";
            openalexStatus.textContent =
              response.status === 401 || response.status === 403
                ? t("OpenAlex rejected this API key.")
                : response.status === 429
                  ? t("OpenAlex rate limit reached. Try again later.")
                  : t(
                      "Could not reach OpenAlex. Check the network connection.",
                    );
          }
        } catch {
          openalexStatus.style.color = "red";
          openalexStatus.textContent = t(
            "Could not reach OpenAlex. Check the network connection.",
          );
        } finally {
          openalexTestButton.disabled = false;
        }
      })();
    });
  }

  const renderPermissionPreferenceOptions = (params: {
    select: HTMLSelectElement;
    options: PermissionOption[];
    selectedKey: string;
  }): boolean => {
    const optionElements = params.options.map((entry) => {
      const option = el(doc, "option") as HTMLOptionElement;
      option.value = entry.selectionKey;
      option.textContent = entry.fullLabel;
      option.title = entry.description;
      option.disabled = !entry.available;
      return option;
    });
    const selectedOption = params.options.find(
      (entry) => entry.selectionKey === params.selectedKey,
    );
    if (!selectedOption) {
      const invalid = el(doc, "option") as HTMLOptionElement;
      invalid.value = params.selectedKey;
      invalid.textContent = "Unavailable";
      invalid.disabled = true;
      optionElements.push(invalid);
    }
    params.select.replaceChildren(...optionElements);
    params.select.value = params.selectedKey;
    return selectedOption?.available === true;
  };

  let claudePermissionRefreshId = 0;
  const refreshClaudePermissionOptions = async () => {
    if (!agentPermissionModeSelect) return;
    const refreshId = ++claudePermissionRefreshId;
    agentPermissionModeSelect.disabled = true;
    if (claudePermissionModeRefresh) {
      claudePermissionModeRefresh.disabled = true;
    }
    if (claudePermissionModeStatus) {
      claudePermissionModeStatus.textContent =
        "Loading Claude Code permission modes…";
      claudePermissionModeStatus.style.color = "var(--fill-secondary, #777)";
    }
    try {
      const catalog = await fetchClaudePermissionModeCatalog({
        bridgeUrl: getClaudeBridgeUrl(),
        settingSources: getClaudeSettingSourcesByPref(),
      });
      if (refreshId !== claudePermissionRefreshId) return;
      const reconciliation = reconcileClaudePermissionMode({
        selectedId: getClaudePermissionModePref(),
        options: catalog.options,
      });
      if (reconciliation.selectedId !== getClaudePermissionModePref()) {
        setClaudePermissionModePref(reconciliation.selectedId);
      }
      renderPermissionPreferenceOptions({
        select: agentPermissionModeSelect,
        options: catalog.options,
        selectedKey: `claude:${reconciliation.selectedId}`,
      });
      agentPermissionModeSelect.disabled = false;
      if (claudePermissionModeStatus) {
        const selected = catalog.options.find(
          (option) =>
            option.selectionKey === `claude:${reconciliation.selectedId}`,
        );
        const selectedDescription = selected
          ? `${selected.fullLabel}: ${selected.description} `
          : "";
        const configured = catalog.configuredDefaultMode
          ? ` Claude configuration default: ${catalog.configuredDefaultMode}.`
          : "";
        claudePermissionModeStatus.textContent = `${reconciliation.warning ? `${reconciliation.warning} ` : ""}${selectedDescription}Descriptions and availability come from the active Claude Code settings.${configured}`;
        claudePermissionModeStatus.style.color = reconciliation.warning
          ? "#f39c12"
          : "var(--fill-secondary, #777)";
      }
    } catch (error) {
      if (refreshId !== claudePermissionRefreshId) return;
      agentPermissionModeSelect.replaceChildren();
      agentPermissionModeSelect.disabled = true;
      if (claudePermissionModeStatus) {
        claudePermissionModeStatus.textContent =
          error instanceof Error ? error.message : String(error);
        claudePermissionModeStatus.style.color = "#e74c3c";
      }
    } finally {
      if (
        refreshId === claudePermissionRefreshId &&
        claudePermissionModeRefresh
      ) {
        claudePermissionModeRefresh.disabled = false;
      }
      refreshAgentRowSummaries();
    }
  };

  let currentCodexPermissionCatalog: CodexPermissionOptionCatalog | null = null;
  let codexPermissionRefreshId = 0;
  const refreshCodexPermissionOptions = async () => {
    if (!codexPermissionProfileSelect) return;
    const refreshId = ++codexPermissionRefreshId;
    codexPermissionProfileSelect.disabled = true;
    if (codexPermissionProfileRefresh) {
      codexPermissionProfileRefresh.disabled = true;
    }
    if (codexPermissionProfileStatus) {
      codexPermissionProfileStatus.textContent =
        "Loading Codex permission profiles…";
      codexPermissionProfileStatus.style.color = "var(--fill-secondary, #777)";
    }
    try {
      const catalog = await getCodexPermissionOptionCatalog({
        codexPath: getConfiguredCodexAppServerBinaryPath(),
        fresh: true,
      });
      if (refreshId !== codexPermissionRefreshId) return;
      currentCodexPermissionCatalog = catalog;
      const selectedAvailable = renderPermissionPreferenceOptions({
        select: codexPermissionProfileSelect,
        options: catalog.options,
        selectedKey: catalog.selectedKey,
      });
      codexPermissionProfileSelect.disabled = false;
      if (codexPermissionProfileStatus) {
        const selected = catalog.options.find(
          (option) => option.selectionKey === catalog.selectedKey,
        );
        const boundary = catalog.state.boundary;
        const providerDescription =
          boundary.kind === "profile"
            ? catalog.capabilities.profiles.find(
                (profile) => profile.id === boundary.profileId,
              )?.description
            : selected?.description;
        const selectedDescription = selected
          ? `${getCodexPermissionStatusText(catalog.state)}.${providerDescription ? ` ${providerDescription}` : ""} ${selected.disabledReason || ""}`
          : `${catalog.selectedKey}: Unavailable. `;
        codexPermissionProfileStatus.textContent = `${catalog.preferenceError ? `${catalog.preferenceError} ` : ""}${selectedDescription}${
          selectedAvailable
            ? catalog.capabilities.protocol === "legacy"
              ? "Update Codex to use named permission profiles."
              : "Profiles and managed availability come from Codex."
            : "Choose an allowed Codex permission mode before sending."
        }`;
        codexPermissionProfileStatus.style.color = selectedAvailable
          ? "var(--fill-secondary, #777)"
          : "#e74c3c";
      }
    } catch (error) {
      if (refreshId !== codexPermissionRefreshId) return;
      currentCodexPermissionCatalog = null;
      codexPermissionProfileSelect.replaceChildren();
      codexPermissionProfileSelect.disabled = true;
      if (codexPermissionProfileStatus) {
        codexPermissionProfileStatus.textContent =
          error instanceof Error ? error.message : String(error);
        codexPermissionProfileStatus.style.color = "#e74c3c";
      }
    } finally {
      if (
        refreshId === codexPermissionRefreshId &&
        codexPermissionProfileRefresh
      ) {
        codexPermissionProfileRefresh.disabled = false;
      }
      refreshAgentRowSummaries();
    }
  };

  agentPermissionModeSelect?.addEventListener("change", () => {
    setClaudePermissionModePref(
      normalizeClaudePermissionMode(
        agentPermissionModeSelect.value.replace(/^claude:/, ""),
      ),
    );
  });
  claudePermissionModeRefresh?.addEventListener("click", () => {
    void refreshClaudePermissionOptions();
  });
  codexPermissionProfileSelect?.addEventListener("change", () => {
    const catalog = currentCodexPermissionCatalog;
    const selectedKey = codexPermissionProfileSelect.value;
    const choice = catalog?.choices.get(selectedKey);
    if (!catalog || !choice) return;
    void (async () => {
      if (choice.kind === "preset" && choice.preset === "full") {
        codexPermissionProfileSelect.disabled = true;
        const confirmed = await confirmCodexFullAccess();
        if (catalog !== currentCodexPermissionCatalog) return;
        codexPermissionProfileSelect.disabled = false;
        if (codexPermissionProfileSelect.value !== selectedKey) return;
        if (!confirmed) {
          codexPermissionProfileSelect.value = catalog.selectedKey;
          return;
        }
      }
      setCodexPermissionStatePref(
        applyCodexPermissionChoice({ current: catalog.state, choice }),
      );
    })();
  });
  codexPermissionProfileRefresh?.addEventListener("click", () => {
    void refreshCodexPermissionOptions();
  });
  const permissionPreferenceObserverIds: symbol[] = [];
  const observePermissionPreference = (
    key: string,
    refresh: () => void,
  ): void => {
    try {
      permissionPreferenceObserverIds.push(
        (Zotero as any).Prefs.registerObserver(key, refresh, true),
      );
    } catch {
      // Preference observers are available in Zotero but not every test DOM.
    }
  };
  observePermissionPreference(
    `${config.prefsPrefix}.claudeCodePermissionMode`,
    () => void refreshClaudePermissionOptions(),
  );
  observePermissionPreference(
    `${config.prefsPrefix}.codexAppServerPermissionState`,
    () => void refreshCodexPermissionOptions(),
  );
  const unsubscribeCodexPermissionProcessChanges =
    subscribeCodexPermissionProcessChanges(
      () => void refreshCodexPermissionOptions(),
    );
  _window.addEventListener(
    "unload",
    () => {
      unsubscribeCodexPermissionProcessChanges();
      for (const observerId of permissionPreferenceObserverIds.splice(0)) {
        try {
          (Zotero as any).Prefs.unregisterObserver(observerId);
        } catch {
          void 0;
        }
      }
    },
    { once: true },
  );
  void refreshClaudePermissionOptions();
  void refreshCodexPermissionOptions();

  // ── Agent tab rows: disclosure + summary lines ───────────────────
  const selectedOptionLabel = (select: HTMLSelectElement | null): string => {
    if (!select || select.selectedIndex < 0) return "";
    return select.options[select.selectedIndex]?.textContent?.trim() || "";
  };
  const inputValue = (selector: string): string => {
    const element = doc.querySelector(
      `#${config.addonRef}-${selector}`,
    ) as HTMLInputElement | null;
    return element?.value.trim() || "";
  };

  const setAgentRowSummary = (
    row: string,
    on: boolean,
    parts: string[],
  ): void => {
    const dot = doc.querySelector(
      `[data-llm-row-dot="${row}"]`,
    ) as HTMLElement | null;
    if (dot) dot.setAttribute("data-on", String(on));
    const target = doc.querySelector(
      `[data-llm-row-summary="${row}"]`,
    ) as HTMLElement | null;
    if (!target) return;
    target.textContent = parts.filter((part) => part.length > 0).join(" · ");
  };

  let antigravityPreferences: AntigravityPreferences | null = null;
  refreshAgentRowSummaries = () => {
    const originalOn = !!enableAgentModeInput?.checked;
    setAgentRowSummary(
      "original",
      originalOn,
      originalOn
        ? [
            selectedOptionLabel(originalAgentPermissionModeSelect),
            isWebAccessConfigured() ? t("Web search on") : t("Web search off"),
          ]
        : [t("Off")],
    );
    const codexOn = !!codexAppServerEnableToggle?.checked;
    setAgentRowSummary(
      "codex",
      codexOn,
      codexOn
        ? [
            resolveCodexModelValue() || t("Default model"),
            selectedOptionLabel(codexPermissionProfileSelect),
          ]
        : [t("Off")],
    );
    const claudeOn = !!claudeCodeEnableToggle?.checked;
    // "Customized" names the entry mode, not the model — show what was typed.
    const claudeModel =
      claudeCodeModelSelect?.value === CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY
        ? claudeCodeCustomModelInput?.value.trim() ||
          selectedOptionLabel(claudeCodeModelSelect)
        : selectedOptionLabel(claudeCodeModelSelect);
    setAgentRowSummary(
      "claude",
      claudeOn,
      claudeOn
        ? [claudeModel, selectedOptionLabel(agentPermissionModeSelect)]
        : [t("Off")],
    );
    if (antigravityPreferences) {
      const antigravity = antigravityPreferences.summary();
      setAgentRowSummary("antigravity", antigravity.on, antigravity.parts);
    }
    const notesPath = inputValue("obsidian-vault-path");
    setAgentRowSummary(
      "notes",
      !!notesPath,
      notesPath
        ? [inputValue("notes-dir-nickname") || t("Notes"), notesPath]
        : [t("Not set")],
    );
    const savedFilesRoot = getAgentFilesRoot();
    setAgentRowSummary("saved-files", !!savedFilesRoot, [
      savedFilesRoot || t("Not set"),
    ]);
  };

  // Collapsible rows on the Agent and General tabs: the head's toggle
  // opens and closes the body it controls.
  for (const row of Array.from(
    doc.querySelectorAll(
      `#${config.addonRef}-pref-panel-agent [data-llm-agent-row], #${config.addonRef}-pref-panel-customization .llm-pref-row`,
    ),
  ) as HTMLElement[]) {
    const toggle = row.querySelector(
      ".llm-pref-row-toggle",
    ) as HTMLButtonElement | null;
    const bodyId = toggle?.getAttribute("aria-controls");
    const body = bodyId
      ? (doc.getElementById(bodyId) as HTMLElement | null)
      : null;
    if (!toggle || !body) continue;
    toggle.addEventListener("click", () => {
      const open = row.getAttribute("data-open") !== "true";
      row.setAttribute("data-open", String(open));
      toggle.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
    });
  }

  // One delegated listener keeps every summary honest without threading a
  // refresh call through each control's own handler.
  const agentPanel = doc.querySelector(
    `#${config.addonRef}-pref-panel-agent`,
  ) as HTMLElement | null;
  if (agentPanel) {
    const onAgentPanelEdit = () => refreshAgentRowSummaries();
    agentPanel.addEventListener("change", onAgentPanelEdit);
    agentPanel.addEventListener("input", onAgentPanelEdit);
  }
  antigravityPreferences = registerAntigravityPreferences(doc, {
    confirm: (title, text) => {
      const prompt = (
        globalThis as {
          Services?: {
            prompt?: {
              confirm?: (win: Window, title: string, text: string) => boolean;
            };
          };
        }
      ).Services?.prompt;
      return prompt?.confirm
        ? prompt.confirm(_window, title, text)
        : _window.confirm(text);
    },
    onChange: () => refreshAgentRowSummaries(),
  });
  registerRuntimeRows(doc);
  refreshAgentRowSummaries();
  // A DeepSeek model profile can turn web search on or off.
  _window.addEventListener(
    "unload",
    subscribeModelProviderGroups(() => refreshAgentRowSummaries()),
    { once: true },
  );

  const refreshCodexProjects = registerCodexProjectPreference(doc);
  if (codexAppServerEnableToggle) {
    const applyCodexAppServerUi = (enabled: boolean) => {
      codexAppServerEnableToggle.checked = enabled;
      if (codexAppServerSettingsWrap) {
        codexAppServerSettingsWrap.style.display = enabled ? "flex" : "none";
      }
      refreshAgentRowSummaries();
    };
    applyCodexAppServerUi(isCodexAppServerModeEnabled());
    codexAppServerEnableToggle.addEventListener("change", () => {
      const enabled = codexAppServerEnableToggle.checked;
      applyCodexAppServerUi(enabled);
      applyCodexAppServerModePreferenceChange(enabled);
      void refreshCodexProjects?.();
      if (enabled) {
        void refreshCodexCatalog();
        void refreshCodexPermissionOptions();
      }
    });
  }

  let codexReasoningCatalogRefreshId = 0;
  // The Codex CLI is the only authority on which models it accepts, so the
  // picker is filled from its own catalog rather than typed by hand.
  const renderCodexModelOptions = (
    models: CodexAppServerModelCatalogEntry[],
    catalogReady: boolean,
  ) => {
    if (!codexAppServerModelSelect) return;
    const stored = resolveCodexRuntimeModel(getCodexRuntimeModelPref());
    const options = models.map((entry) => {
      const option = el(doc, "option") as HTMLOptionElement;
      option.value = entry.model;
      option.textContent = entry.displayName || entry.model;
      if (entry.description) option.title = entry.description;
      return option;
    });
    const customized = el(doc, "option") as HTMLOptionElement;
    customized.value = CODEX_CUSTOMIZED_MODEL_OPTION_KEY;
    customized.textContent = t("Customized");
    options.push(customized);
    codexAppServerModelSelect.replaceChildren(...options);
    codexAppServerModelSelect.removeAttribute("aria-busy");

    const known = models.some((entry) => entry.model === stored);
    if (known) {
      codexAppServerModelSelect.value = stored;
    } else {
      codexAppServerModelSelect.value = CODEX_CUSTOMIZED_MODEL_OPTION_KEY;
      if (codexAppServerCustomModelInput && stored) {
        codexAppServerCustomModelInput.value = stored;
      }
    }
    const customizedSelected =
      codexAppServerModelSelect.value === CODEX_CUSTOMIZED_MODEL_OPTION_KEY;
    if (codexAppServerCustomModelWrap) {
      codexAppServerCustomModelWrap.hidden = !customizedSelected;
    }
    if (codexAppServerCustomModelInput) {
      codexAppServerCustomModelInput.disabled = !customizedSelected;
    }
    if (codexAppServerModelStatus) {
      codexAppServerModelStatus.textContent = catalogReady
        ? ""
        : t(
            "Could not read models from the Codex CLI. Use Customized to enter one manually.",
          );
    }
  };
  const renderCodexReasoningOptions = (
    models: CodexAppServerModelCatalogEntry[],
    catalogReady: boolean,
  ) => {
    if (!codexAppServerReasoningSelect) return;
    const currentMode = getCodexReasoningModePref();
    const selection = resolveCodexAppServerReasoningSelection({
      mode: currentMode,
      choices: getCodexAppServerReasoningChoices({
        models,
        selectedModel:
          resolveCodexModelValue() ||
          resolveCodexRuntimeModel(getCodexRuntimeModelPref()),
      }),
      catalogReady,
    });
    if (catalogReady && selection.mode !== currentMode) {
      setCodexReasoningModePref(selection.mode);
    }
    const options = selection.choices.map((choice) => {
      const option = el(doc, "option") as HTMLOptionElement;
      option.value = choice.value;
      option.textContent = choice.label;
      return option;
    });
    codexAppServerReasoningSelect.replaceChildren(...options);
    codexAppServerReasoningSelect.value = selection.mode;
  };
  // One catalog read fills both the model picker and the reasoning levels it
  // supports; they come from the same Codex response.
  const refreshCodexCatalog = async () => {
    if (!isCodexAppServerModeEnabled()) return;
    const refreshId = ++codexReasoningCatalogRefreshId;
    if (codexAppServerModelRefreshButton) {
      codexAppServerModelRefreshButton.disabled = true;
    }
    if (codexAppServerModelStatus) {
      codexAppServerModelStatus.textContent = t("Reading models…");
    }
    try {
      const catalog = await loadCodexAppServerModelCatalog({
        codexPath: getConfiguredCodexAppServerBinaryPath(),
      });
      if (refreshId !== codexReasoningCatalogRefreshId) return;
      renderCodexModelOptions(catalog.models, true);
      renderCodexReasoningOptions(catalog.models, true);
    } catch (error) {
      if (refreshId !== codexReasoningCatalogRefreshId) return;
      appLogger.warn(
        "Codex app-server: failed to load the model catalog in preferences",
        error,
      );
      renderCodexModelOptions([], false);
      renderCodexReasoningOptions([], false);
    } finally {
      if (refreshId === codexReasoningCatalogRefreshId) {
        if (codexAppServerModelRefreshButton) {
          codexAppServerModelRefreshButton.disabled = false;
        }
        refreshAgentRowSummaries();
      }
    }
  };

  if (codexAppServerModelSelect) {
    const syncCodexCustomModelVisibility = () => {
      const customized =
        codexAppServerModelSelect.value === CODEX_CUSTOMIZED_MODEL_OPTION_KEY;
      if (codexAppServerCustomModelWrap) {
        codexAppServerCustomModelWrap.hidden = !customized;
      }
      if (codexAppServerCustomModelInput) {
        codexAppServerCustomModelInput.disabled = !customized;
      }
    };
    const commitCodexModel = () => {
      const model = resolveCodexModelValue();
      if (!model) return;
      setCodexRuntimeModelPref(model);
      void refreshCodexCatalog();
      void refreshCodexPermissionOptions();
    };
    codexAppServerModelSelect.addEventListener("change", () => {
      syncCodexCustomModelVisibility();
      commitCodexModel();
    });
    codexAppServerCustomModelInput?.addEventListener(
      "change",
      commitCodexModel,
    );
    codexAppServerCustomModelInput?.addEventListener("blur", commitCodexModel);
    codexAppServerModelRefreshButton?.addEventListener("click", () => {
      void refreshCodexCatalog();
    });
    renderCodexModelOptions([], false);
    syncCodexCustomModelVisibility();
  }

  if (codexAppServerReasoningSelect) {
    codexAppServerReasoningSelect.value = getCodexReasoningModePref();
    void refreshCodexCatalog();
    codexAppServerReasoningSelect.addEventListener("change", () => {
      setCodexReasoningModePref(codexAppServerReasoningSelect.value);
    });
  }

  if (codexAppServerPathInput) {
    codexAppServerPathInput.value = getCodexBinaryPathPref();
    const commitCodexPath = () => {
      setCodexBinaryPathPref(codexAppServerPathInput.value);
      codexAppServerPathInput.value = getCodexBinaryPathPref();
      void refreshCodexCatalog();
      void refreshCodexPermissionOptions();
    };
    codexAppServerPathInput.addEventListener("change", commitCodexPath);
    codexAppServerPathInput.addEventListener(
      "change",
      () => void refreshCodexProjects?.(),
    );
    codexAppServerPathInput.addEventListener("blur", commitCodexPath);
    codexAppServerPathInput.addEventListener("input", () => {
      setCodexBinaryPathPref(codexAppServerPathInput.value);
    });
  }

  if (codexHomeInput) {
    codexHomeInput.value = getCodexHomePref();
    const commitCodexHome = () => {
      setCodexHomePref(codexHomeInput.value);
      codexHomeInput.value = getCodexHomePref();
      void refreshCodexCatalog();
      void refreshCodexPermissionOptions();
    };
    codexHomeInput.addEventListener("change", commitCodexHome);
    codexHomeInput.addEventListener(
      "change",
      () => void refreshCodexProjects?.(),
    );
    codexHomeInput.addEventListener("blur", commitCodexHome);
    codexHomeInput.addEventListener("input", () => {
      setCodexHomePref(codexHomeInput.value);
    });
  }

  if (codexAppServerPathHelper) {
    codexAppServerPathHelper.textContent = t(getCodexAppServerPathHelperText());
  }

  if (codexAppServerTestBtn && codexAppServerStatus) {
    codexAppServerTestBtn.addEventListener("click", () => {
      void (async () => {
        codexAppServerTestBtn.disabled = true;
        codexAppServerStatus.style.display = "inline";
        codexAppServerStatus.style.color = "var(--fill-secondary, #888)";
        codexAppServerStatus.textContent = t("Testing…");
        try {
          const result = await runCodexAppServerConnectionTest({
            modelName:
              resolveCodexModelValue() ||
              resolveCodexRuntimeModel(getCodexRuntimeModelPref()),
            codexPath: getConfiguredCodexAppServerBinaryPath(),
            testZoteroMcp: isNativeZoteroMcpToolsEnabled(),
          });
          codexAppServerStatus.textContent =
            `${t("Model connection: ")}✓ "${result.reply}"` +
            (result.mcpConnected
              ? `\n${t("Zotero MCP connection verified through Codex.")}`
              : "");
          codexAppServerStatus.style.color = "green";
        } catch (err) {
          const mcpFailure = describeCodexZoteroMcpFailure(err);
          const mcpConnectedBeforeModelFailure =
            (err as { mcpConnected?: unknown })?.mcpConnected === true;
          codexAppServerStatus.textContent = mcpConnectedBeforeModelFailure
            ? `${t("Zotero MCP connection verified through Codex.")}\n${t("Model connection: ")}✗ ${err instanceof Error ? err.message : String(err)}`
            : isNativeZoteroMcpToolsEnabled() && mcpFailure
              ? `${t("Zotero MCP connection: ")}✗ ${formatCodexZoteroMcpError(err, "Codex connection test failed")}\n${t("Model connection was not tested.")}`
              : `${t("Test failed: ")}${err instanceof Error ? err.message : String(err)}`;
          codexAppServerStatus.style.color = "red";
        } finally {
          codexAppServerTestBtn.disabled = false;
        }
      })();
    });
  }

  const renderCodexMcpStatus = (
    message: string,
    color = "var(--fill-secondary, #888)",
  ) => {
    if (!codexAppServerMcpStatus) return;
    codexAppServerMcpStatus.style.display = "inline";
    codexAppServerMcpStatus.style.color = color;
    codexAppServerMcpStatus.textContent = message;
  };

  if (codexAppServerMcpEnableInput) {
    codexAppServerMcpEnableInput.checked = isNativeZoteroMcpToolsEnabled();
    codexAppServerMcpEnableInput.addEventListener("change", () => {
      setNativeZoteroMcpToolsEnabled(codexAppServerMcpEnableInput.checked);
      renderCodexMcpStatus(
        codexAppServerMcpEnableInput.checked
          ? t(
              "Zotero MCP tools enabled for native Codex, Claude Code, and Antigravity turns.",
            )
          : t(
              "Zotero MCP tools disabled for native Codex, Claude Code, and Antigravity turns.",
            ),
      );
    });
  }

  if (codexAppServerMcpSetupBtn) {
    codexAppServerMcpSetupBtn.addEventListener("click", () => {
      void (async () => {
        codexAppServerMcpSetupBtn.disabled = true;
        renderCodexMcpStatus(t("Configuring Zotero MCP tools…"));
        try {
          const status = await installOrUpdateCodexZoteroMcpConfig({
            codexPath: getConfiguredCodexAppServerBinaryPath(),
          });
          setNativeZoteroMcpToolsEnabled(true);
          if (codexAppServerMcpEnableInput) {
            codexAppServerMcpEnableInput.checked = true;
          }
          const toolCount = status.toolNames.length;
          renderCodexMcpStatus(
            toolCount > 0
              ? t("Zotero MCP connected with %n tools.").replace(
                  "%n",
                  String(toolCount),
                )
              : t("Zotero MCP connection verified through Codex."),
            "green",
          );
        } catch (error) {
          renderCodexMcpStatus(
            `${t("Zotero MCP setup failed: ")}${formatCodexZoteroMcpError(error, "Zotero MCP setup failed")}`,
            "red",
          );
        } finally {
          codexAppServerMcpSetupBtn.disabled = false;
        }
      })();
    });
  }

  if (
    codexAppServerMcpStatus &&
    isCodexAppServerModeEnabled() &&
    isNativeZoteroMcpToolsEnabled()
  ) {
    renderCodexMcpStatus(t("Checking Zotero MCP setup…"));
    void readCodexNativeMcpSetupStatus({
      codexPath: getConfiguredCodexAppServerBinaryPath(),
    })
      .then(async (status) => {
        if (status.configured) {
          await probeCodexZoteroMcpThroughAppServer({
            codexPath: getConfiguredCodexAppServerBinaryPath(),
          });
        }
        renderCodexMcpStatus(
          status.configured
            ? status.toolNames.length > 0
              ? t("Zotero MCP connected with %n tools.").replace(
                  "%n",
                  String(status.toolNames.length),
                )
              : t("Zotero MCP connection verified through Codex.")
            : t("Zotero MCP tools enabled but not configured yet."),
          status.configured ? "green" : "var(--fill-secondary, #888)",
        );
      })
      .catch((error) => {
        renderCodexMcpStatus(
          `${t("Could not read Codex MCP status: ")}${formatCodexZoteroMcpError(error, "Could not verify Codex MCP status")}`,
          "red",
        );
      });
  }

  let claudeModelCatalogRequestId = 0;
  let claudeModelPreferenceOptions: ClaudeModelPreferenceOption[] = [];
  const renderClaudeModelCatalogStatus = (
    message: string,
    color = "var(--fill-secondary, #777)",
  ) => {
    if (!claudeCodeModelStatus) return;
    claudeCodeModelStatus.textContent = message;
    claudeCodeModelStatus.style.color = color;
  };
  const setClaudeCustomModelVisible = (visible: boolean) => {
    if (claudeCodeCustomModelWrap) {
      claudeCodeCustomModelWrap.hidden = !visible;
      claudeCodeCustomModelWrap.style.display = visible ? "flex" : "none";
    }
    if (claudeCodeCustomModelInput) {
      claudeCodeCustomModelInput.disabled = !visible;
    }
  };
  const syncClaudeModelPreferenceUi = (preserveCustomDraft = false) => {
    if (!claudeCodeModelSelect) return;
    const customDraft = claudeCodeCustomModelInput?.value ?? "";
    const selection = resolveClaudeModelPreferenceSelection({
      options: claudeModelPreferenceOptions,
      selectedModel: getClaudeRuntimeModelPref(),
    });
    claudeCodeModelSelect.replaceChildren();
    for (const model of claudeModelPreferenceOptions) {
      const option = doc.createElementNS(
        HTML_NS,
        "option",
      ) as HTMLOptionElement;
      option.value = model.key;
      option.textContent = model.label;
      option.title = model.description;
      claudeCodeModelSelect.appendChild(option);
    }
    const customizedOption = doc.createElementNS(
      HTML_NS,
      "option",
    ) as HTMLOptionElement;
    customizedOption.value = CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY;
    customizedOption.textContent = t("Customized");
    claudeCodeModelSelect.appendChild(customizedOption);

    const customized = preserveCustomDraft || selection.customized;
    claudeCodeModelSelect.value = customized
      ? CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY
      : selection.selectedKey;
    if (claudeCodeCustomModelInput) {
      claudeCodeCustomModelInput.value = preserveCustomDraft
        ? customDraft
        : selection.customValue;
    }
    setClaudeCustomModelVisible(customized);
    const selectedOption = claudeModelPreferenceOptions.find(
      (option) => option.key === claudeCodeModelSelect.value,
    );
    claudeCodeModelSelect.title =
      selectedOption?.description || selectedOption?.model || "";
  };
  const refreshClaudeModelSuggestions = async (
    forceRefresh = false,
    clearExisting = false,
  ) => {
    if (!claudeCodeModelSelect) return;
    const requestId = ++claudeModelCatalogRequestId;
    const preserveCustomDraft = shouldPreserveClaudeCustomModelDraft({
      customized:
        claudeCodeModelSelect.value === CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY,
      draftValue: claudeCodeCustomModelInput?.value ?? "",
      selectedModel: getClaudeRuntimeModelPref(),
      focused: doc.activeElement === claudeCodeCustomModelInput,
    });
    if (clearExisting) {
      claudeModelPreferenceOptions = [];
    }
    claudeCodeModelSelect.disabled = true;
    claudeCodeModelSelect.setAttribute("aria-busy", "true");
    if (claudeCodeModelRefreshButton) {
      claudeCodeModelRefreshButton.disabled = true;
    }
    renderClaudeModelCatalogStatus(t("Loading available models…"));
    try {
      const catalog = await fetchClaudeModelCatalog({
        bridgeUrl: getClaudeBridgeUrl(),
        settingSources: getClaudeSettingSourcesByPref(),
        forceRefresh,
      });
      if (requestId !== claudeModelCatalogRequestId) return;
      if (claudeCodeModelStatus) claudeCodeModelStatus.title = "";
      claudeModelPreferenceOptions = buildClaudeModelPreferenceOptions(
        catalog.models,
      );
      syncClaudeModelPreferenceUi(preserveCustomDraft);
      if (!catalog.models.length) {
        renderClaudeModelCatalogStatus(
          t(
            "Claude Code did not return any available models. Use Customized to enter one.",
          ),
        );
      } else if (catalog.legacy) {
        renderClaudeModelCatalogStatus(
          t(
            "Using a legacy adapter model list. Update the adapter for model details.",
          ),
        );
      } else {
        renderClaudeModelCatalogStatus(
          t("%n models available.").replace(
            "%n",
            String(catalog.models.length),
          ),
        );
      }
    } catch (error) {
      if (requestId !== claudeModelCatalogRequestId) return;
      const message = error instanceof Error ? error.message : String(error);
      if (!claudeModelPreferenceOptions.length) {
        syncClaudeModelPreferenceUi(preserveCustomDraft);
      }
      renderClaudeModelCatalogStatus(
        t("Could not load models. Use Customized to enter one manually."),
        "var(--fill-secondary, #777)",
      );
      if (claudeCodeModelStatus) claudeCodeModelStatus.title = message;
    } finally {
      if (requestId === claudeModelCatalogRequestId) {
        claudeCodeModelSelect.disabled = false;
        claudeCodeModelSelect.setAttribute("aria-busy", "false");
        if (claudeCodeModelRefreshButton) {
          claudeCodeModelRefreshButton.disabled = false;
        }
        // The row summary names the customized model, which only exists once
        // the catalog has settled and filled the custom field.
        refreshAgentRowSummaries();
      }
    }
  };

  if (claudeCodeEnableToggle) {
    const applyAgentBackendUi = (enabled: boolean) => {
      claudeCodeEnableToggle.checked = enabled;
      if (agentBridgeSettingsWrap) {
        agentBridgeSettingsWrap.style.display = enabled ? "flex" : "none";
      }
      refreshAgentRowSummaries();
    };
    applyAgentBackendUi(isClaudeCodeModeEnabled());
    claudeCodeEnableToggle.addEventListener("change", () => {
      const enabled = claudeCodeEnableToggle.checked;
      void applyClaudeCodeModePreferenceChange(enabled, applyAgentBackendUi);
      // The bridge only starts once the mode is on, so load its lists now.
      if (enabled) refreshClaudeBridgeConsumers();
      refreshClaudeBridgeStatusUi();
      refreshClaudeBridgeLegacyNotice();
    });
  }

  const claudeBridgeUseOwnToggle = doc.querySelector(
    `#${config.addonRef}-claude-bridge-use-own`,
  ) as HTMLInputElement | null;
  const applyClaudeBridgeModeUi = () => {
    const custom = getClaudeBridgeMode() === "custom";
    if (claudeBridgeUseOwnToggle) claudeBridgeUseOwnToggle.checked = custom;
    if (agentBridgeUrlInput) agentBridgeUrlInput.disabled = !custom;
  };
  const refreshClaudeBridgeConsumers = () => {
    void refreshClaudeModelSuggestions(true, true);
    void refreshClaudePermissionOptions();
  };

  if (agentBridgeUrlInput) {
    agentBridgeUrlInput.value =
      getCustomClaudeBridgeUrl() || DEFAULT_AGENT_BRIDGE_URL;
    const commitBridgeUrl = () => {
      if (getCustomClaudeBridgeUrl() === agentBridgeUrlInput.value.trim()) {
        return;
      }
      setClaudeBridgeUrl(agentBridgeUrlInput.value);
      refreshClaudeBridgeConsumers();
    };
    agentBridgeUrlInput.addEventListener("change", commitBridgeUrl);
    agentBridgeUrlInput.addEventListener("blur", commitBridgeUrl);
  }
  if (claudeBridgeUseOwnToggle) {
    claudeBridgeUseOwnToggle.addEventListener("change", () => {
      setClaudeBridgeMode(
        claudeBridgeUseOwnToggle.checked ? "custom" : "managed",
      );
      applyClaudeBridgeModeUi();
      refreshClaudeBridgeStatusUi();
      refreshClaudeBridgeLegacyNotice();
      refreshClaudeBridgeConsumers();
    });
  }
  applyClaudeBridgeModeUi();

  const bindClaudeBridgeTextPref = (
    id: string,
    read: () => string,
    write: (value: string) => void,
  ) => {
    const input = doc.querySelector(
      `#${config.addonRef}-${id}`,
    ) as HTMLInputElement | null;
    if (!input) return;
    input.value = read();
    const commit = () => {
      if (input.value.trim() === read()) return;
      write(input.value);
    };
    input.addEventListener("change", commit);
    input.addEventListener("blur", commit);
  };
  bindClaudeBridgeTextPref(
    "claude-bridge-node-path",
    getClaudeBridgeNodePathPref,
    setClaudeBridgeNodePathPref,
  );
  bindClaudeBridgeTextPref(
    "claude-bridge-cli-path",
    getClaudeCliPathPref,
    setClaudeCliPathPref,
  );
  bindClaudeBridgeTextPref(
    "claude-bridge-extra-args",
    getClaudeBridgeExtraArgsPref,
    setClaudeBridgeExtraArgsPref,
  );

  const claudeBridgeStatusText = doc.querySelector(
    `#${config.addonRef}-claude-bridge-status`,
  ) as HTMLSpanElement | null;
  const claudeBridgeRestartButton = doc.querySelector(
    `#${config.addonRef}-claude-bridge-restart`,
  ) as HTMLButtonElement | null;
  const claudeBridgeOpenLogButton = doc.querySelector(
    `#${config.addonRef}-claude-bridge-open-log`,
  ) as HTMLButtonElement | null;
  function refreshClaudeBridgeStatusUi(): void {
    const managed = getClaudeBridgeMode() === "managed";
    const bridgeStatus = getClaudeBridgeStatus();
    if (claudeBridgeStatusText) {
      claudeBridgeStatusText.textContent = describeClaudeBridgeStatus(
        bridgeStatus,
        managed,
      );
    }
    if (claudeBridgeRestartButton) {
      claudeBridgeRestartButton.disabled =
        !isClaudeCodeModeEnabled() ||
        !managed ||
        bridgeStatus.state === "starting";
    }
    if (claudeBridgeOpenLogButton) {
      claudeBridgeOpenLogButton.disabled = !managed || !bridgeStatus.logFile;
    }
  }
  refreshClaudeBridgeStatusUi();
  const claudeBridgeLegacyNotice = doc.querySelector(
    `#${config.addonRef}-claude-bridge-legacy-notice`,
  ) as HTMLElement | null;
  let claudeBridgeWindowClosed = false;
  _window.addEventListener(
    "unload",
    () => {
      claudeBridgeWindowClosed = true;
    },
    { once: true },
  );
  function refreshClaudeBridgeLegacyNotice(): void {
    if (!claudeBridgeLegacyNotice) return;
    // Someone who uses their own bridge may run it on the old port on purpose.
    const wanted = () =>
      isClaudeCodeModeEnabled() && getClaudeBridgeMode() !== "custom";
    if (!wanted()) {
      claudeBridgeLegacyNotice.style.display = "none";
      return;
    }
    void detectLegacyClaudeBridge().then((found) => {
      if (!found || claudeBridgeWindowClosed || !wanted()) {
        return;
      }
      const isMac = getRuntimePlatformInfo().platform === "macos";
      claudeBridgeLegacyNotice.textContent = "";
      for (const line of describeLegacyClaudeBridgeRemoval(isMac)) {
        const row = doc.createElement("div");
        row.textContent = line || "\u00a0";
        if (line.startsWith("    ")) row.style.fontFamily = "monospace";
        claudeBridgeLegacyNotice.appendChild(row);
      }
      claudeBridgeLegacyNotice.style.display = "block";
    });
  }
  refreshClaudeBridgeLegacyNotice();
  const unsubscribeClaudeBridgeStatus = onClaudeBridgeStatusChange(
    refreshClaudeBridgeStatusUi,
  );
  _window.addEventListener("unload", unsubscribeClaudeBridgeStatus, {
    once: true,
  });
  claudeBridgeRestartButton?.addEventListener("click", () => {
    void restartClaudeBridge()
      .then(refreshClaudeBridgeConsumers)
      .catch(() => {
        // The status line shows the reason.
      });
  });
  claudeBridgeOpenLogButton?.addEventListener("click", () => {
    const logFile = getClaudeBridgeStatus().logFile;
    if (!logFile) return;
    try {
      (
        Zotero as unknown as { launchFile?: (path: string) => void }
      ).launchFile?.(logFile);
    } catch (error) {
      ztoolkit.log("LLM: could not open the Claude bridge log", error);
    }
  });

  const copyTextToClipboard = async (text: string) => {
    const value = text.trim();
    if (!value) return;
    const win = doc.defaultView;
    if (win?.navigator?.clipboard?.writeText) {
      try {
        await win.navigator.clipboard.writeText(value);
        return;
      } catch {
        /* ignore */
      }
    }
    try {
      const helper = (globalThis as any).Components;
      const svc = helper?.classes?.[
        "@mozilla.org/widget/clipboardhelper;1"
      ]?.getService?.(helper?.interfaces?.nsIClipboardHelper) as
        | { copyString?: (v: string) => void }
        | undefined;
      svc?.copyString?.(value);
    } catch {
      /* ignore */
    }
  };

  // ── Other AI apps: connection settings, token, and tool groups ──
  const mcpById = <T extends Element>(suffix: string) =>
    doc.querySelector(`#${config.addonRef}-${suffix}`) as T | null;
  const mcpPresetSelect = mcpById<HTMLSelectElement>("mcp-client-preset");
  const mcpConfigPreview = mcpById<HTMLPreElement>("mcp-config-preview");
  const mcpCopyConfigButton = mcpById<HTMLButtonElement>("mcp-copy-config");
  const mcpRegenerateButton = mcpById<HTMLButtonElement>(
    "mcp-regenerate-token",
  );
  const mcpRegenerateConfirm = mcpById<HTMLElement>("mcp-regenerate-confirm");
  const mcpStatusLine = mcpById<HTMLSpanElement>("mcp-status");
  const mcpGroupSwitches: Array<[string, HTMLInputElement | null]> = [
    ["literature", mcpById<HTMLInputElement>("mcp-group-literature")],
    ["write", mcpById<HTMLInputElement>("mcp-group-write")],
    ["agent", mcpById<HTMLInputElement>("mcp-group-agent")],
  ];
  const mcpToolGroupsPrefKey = `${config.prefsPrefix}.mcpToolGroups`;

  const setMcpStatus = (message: string, color = "green") => {
    if (!mcpStatusLine) return;
    mcpStatusLine.textContent = message;
    mcpStatusLine.style.color = color;
  };

  const readMcpToolGroups = (): string[] =>
    String(Zotero.Prefs.get(mcpToolGroupsPrefKey, true) || "core,literature")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

  for (const [groupName, toggle] of mcpGroupSwitches) {
    if (!toggle) continue;
    toggle.checked = readMcpToolGroups().includes(groupName);
    toggle.addEventListener("change", () => {
      const groups = readMcpToolGroups().filter(
        (name) => name !== groupName && name !== "core",
      );
      if (toggle.checked) groups.push(groupName);
      Zotero.Prefs.set(
        mcpToolGroupsPrefKey,
        ["core", ...groups].join(","),
        true,
      );
      if (groupName === "write") {
        setMcpStatus(
          toggle.checked
            ? t(
                "Other apps can now change your library. Zotero keeps undo data for each change.",
              )
            : t("Other apps can no longer change your library."),
          toggle.checked ? "#b45309" : "green",
        );
      } else {
        setMcpStatus(t("Saved."));
      }
    });
  }

  // The token appears only in what is copied; the preview masks it.
  const buildMcpClientConfig = (preset: string, maskToken: boolean) => {
    const fullToken = getOrCreateZoteroMcpBearerToken();
    const token = maskToken
      ? `${fullToken.slice(0, 4)}${"•".repeat(12)}`
      : fullToken;
    const url = getZoteroMcpServerUrl();
    if (preset === "dsh") {
      return [
        "- id: panel-mcp-zotero",
        '  name: "@deepseek-ai/dsh-mcp-client"',
        "  config:",
        "    serverName: zotero",
        "    transport: streamable-http",
        `    url: ${url}`,
        "    headers:",
        `      Authorization: Bearer ${token}`,
      ].join("\n");
    }
    return JSON.stringify(
      {
        mcpServers: {
          zotero: {
            type: "http",
            url,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      },
      null,
      2,
    );
  };
  const renderMcpConfigPreview = () => {
    if (!mcpConfigPreview) return;
    mcpConfigPreview.textContent = buildMcpClientConfig(
      mcpPresetSelect?.value || "http",
      true,
    );
  };
  renderMcpConfigPreview();
  mcpPresetSelect?.addEventListener("change", renderMcpConfigPreview);

  mcpCopyConfigButton?.addEventListener("click", async () => {
    await copyTextToClipboard(
      buildMcpClientConfig(mcpPresetSelect?.value || "http", false),
    );
    setMcpStatus(
      t("Settings copied. Paste them into your app's MCP configuration."),
    );
  });

  const setMcpRegenerateAsking = (asking: boolean) => {
    if (mcpRegenerateButton) mcpRegenerateButton.hidden = asking;
    if (mcpRegenerateConfirm) mcpRegenerateConfirm.hidden = !asking;
  };
  mcpRegenerateButton?.addEventListener("click", () =>
    setMcpRegenerateAsking(true),
  );
  mcpById<HTMLButtonElement>("mcp-regenerate-no")?.addEventListener(
    "click",
    () => setMcpRegenerateAsking(false),
  );
  mcpById<HTMLButtonElement>("mcp-regenerate-yes")?.addEventListener(
    "click",
    () => {
      resetZoteroMcpBearerToken();
      setMcpRegenerateAsking(false);
      renderMcpConfigPreview();
      setMcpStatus(t("New token made. Copy the settings again for each app."));
    },
  );

  const ensureDirectory = async (dirPath: string) => {
    const IOUtils = (globalThis as any).IOUtils as
      | {
          exists?: (path: string) => Promise<boolean>;
          makeDirectory?: (
            path: string,
            options?: { ignoreExisting?: boolean; createAncestors?: boolean },
          ) => Promise<void>;
        }
      | undefined;
    if (IOUtils?.exists && IOUtils?.makeDirectory) {
      const exists = await IOUtils.exists(dirPath);
      if (!exists) {
        await IOUtils.makeDirectory(dirPath, {
          ignoreExisting: true,
          createAncestors: true,
        });
      }
    }
  };

  const ensureFileIfMissing = async (filePath: string, content: string) => {
    const IOUtils = (globalThis as any).IOUtils as
      | {
          exists?: (path: string) => Promise<boolean>;
          write?: (
            path: string,
            data: Uint8Array<ArrayBufferLike>,
          ) => Promise<unknown>;
        }
      | undefined;
    if (!IOUtils?.exists || !IOUtils?.write) return;
    const exists = await IOUtils.exists(filePath).catch(() => false);
    if (exists) return;
    await IOUtils.write(filePath, new TextEncoder().encode(content));
  };

  const openDirectory = async (dirPath: string) => {
    await ensureDirectory(dirPath);
    try {
      const Cc = (
        globalThis as unknown as {
          Components?: {
            classes?: Record<
              string,
              { createInstance?: (iface: unknown) => unknown }
            >;
            interfaces?: Record<string, unknown>;
          };
        }
      ).Components?.classes;
      const Ci = (
        globalThis as unknown as {
          Components?: { interfaces?: Record<string, unknown> };
        }
      ).Components?.interfaces;
      if (
        Cc &&
        Ci &&
        typeof Cc["@mozilla.org/file/local;1"]?.createInstance === "function"
      ) {
        const f = Cc["@mozilla.org/file/local;1"].createInstance(
          Ci.nsIFile as unknown,
        ) as
          | { initWithPath?: (p: string) => void; reveal?: () => void }
          | undefined;
        if (f?.initWithPath) {
          f.initWithPath(dirPath);
          f.reveal?.();
          return;
        }
      }
    } catch {
      /* ignore */
    }
    try {
      (Zotero as unknown as { launchFile?: (p: string) => void }).launchFile?.(
        dirPath,
      );
    } catch {
      /* ignore */
    }
  };

  const getCurrentClaudeLocalDir = (): string => {
    const runtimeRoot = getClaudeRuntimeRootDir();
    const scopesRoot = joinLocalPath(runtimeRoot, "scopes");
    const conversationSystem = getConversationSystemPref();
    if (conversationSystem !== "claude_code") {
      return scopesRoot;
    }
    const pane = Zotero.getMainWindow?.()?.LLMForZoteroPane;
    const paneItem = pane?.item;
    const libraryID = Number(paneItem?.libraryID);
    const itemID = Number(paneItem?.id);
    const isPaper = Number.isFinite(itemID) && itemID > 0;
    const scope = isPaper ? "paper" : "open";
    const scopeId =
      isPaper && Number.isFinite(libraryID) && libraryID > 0
        ? `${Math.floor(libraryID)}:${Math.floor(itemID)}`
        : `${Number.isFinite(libraryID) && libraryID > 0 ? Math.floor(libraryID) : 1}`;
    const conversationKey =
      isPaper && Number.isFinite(libraryID) && libraryID > 0
        ? getLastUsedClaudePaperConversationKey(
            Math.floor(libraryID),
            Math.floor(itemID),
          )
        : Number.isFinite(libraryID) && libraryID > 0
          ? getLastUsedClaudeGlobalConversationKey(Math.floor(libraryID))
          : null;
    if (!conversationKey) {
      return joinLocalPath(scopesRoot, scope, scopeId);
    }
    return joinLocalPath(
      scopesRoot,
      scope,
      scopeId,
      "conversations",
      String(conversationKey),
      ".claude",
    );
  };

  const renderClaudeConfigPaths = () => {
    if (!claudeConfigPathsWrap) return;
    claudeConfigPathsWrap.replaceChildren();
    let home = "";
    try {
      home = getClaudeUserHomeDir();
    } catch {
      home = "";
    }
    let runtimeRoot = "";
    try {
      runtimeRoot = getClaudeRuntimeRootDir();
    } catch {
      runtimeRoot = joinLocalPath(".", "Zotero", "agent-runtime", "<profile>");
    }
    const projectClaudeDir = joinLocalPath(runtimeRoot, ".claude");
    const localConversationDir = joinLocalPath(
      runtimeRoot,
      "scopes",
      "<scope>",
      "<scope-id>",
      "conversations",
      "<conversation-key>",
      ".claude",
    );
    const rows = [
      {
        id: "user",
        label: t("User"),
        path: home ? joinLocalPath(home, ".claude") : "~/.claude",
        openPath: home ? joinLocalPath(home, ".claude") : "~/.claude",
        description: t(
          "Global defaults shared across Claude Code on this machine.",
        ),
      },
      {
        id: "project",
        label: t("Project"),
        path: projectClaudeDir,
        openPath: projectClaudeDir,
        description: t(
          "Shared settings for all Claude runtimes launched by Zotero.",
        ),
      },
      {
        id: "local",
        label: t("Local"),
        path: localConversationDir,
        openPath: localConversationDir,
        description: t(
          "Each conversation stores its own override folder under the scopes tree.",
        ),
      },
    ];
    for (const row of rows) {
      const wrap = el(
        doc,
        "div",
        "display:flex; align-items:center; justify-content:space-between; gap:12px; padding:8px 10px; border:1px solid var(--llm-pref-stroke); border-radius:8px; background: rgba(255,255,255,0.02);",
      );
      const textWrap = el(
        doc,
        "div",
        "display:flex; flex-direction:column; gap:2px; min-width:0;",
      );
      const label = el(
        doc,
        "div",
        "font-size:11px; font-weight:600; color: var(--fill-secondary, #666);",
        row.label,
      );
      const description = el(
        doc,
        "div",
        "font-size:10.5px; color: var(--fill-secondary, #666);",
        row.description,
      );
      const path = el(
        doc,
        "div",
        "font-size:11px; color: var(--fill-secondary, #666); word-break: break-all;",
        row.path,
      );
      const openBtn = el(
        doc,
        "button",
        "padding:4px 10px; font-size:11px; border:1px solid var(--llm-pref-stroke); border-radius:6px; cursor:pointer; flex:0 0 auto;",
        t("Open folder"),
      ) as HTMLButtonElement;
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        if (row.id === "local") {
          void (async () => {
            const localDir = getCurrentClaudeLocalDir();
            const localSettingsPath = joinLocalPath(
              localDir,
              "settings.local.json",
            );
            await ensureDirectory(localDir);
            await ensureFileIfMissing(localSettingsPath, "{}\n");
            await openDirectory(localDir);
          })();
          return;
        }
        void openDirectory(row.openPath || row.path);
      });
      textWrap.append(label, description, path);
      wrap.append(textWrap, openBtn);
      claudeConfigPathsWrap.appendChild(wrap);
    }
  };

  if (agentClaudeConfigSourceSelect) {
    agentClaudeConfigSourceSelect.value = getClaudeConfigSourcePref();
    agentClaudeConfigSourceSelect.addEventListener("change", () => {
      const next =
        agentClaudeConfigSourceSelect.value === "user-only" ||
        agentClaudeConfigSourceSelect.value === "zotero-only"
          ? agentClaudeConfigSourceSelect.value
          : "default";
      Zotero.Prefs.set(
        `${config.prefsPrefix}.agentClaudeConfigSource`,
        next,
        true,
      );
      renderClaudeConfigPaths();
      void refreshClaudeModelSuggestions(true, true);
      void refreshClaudePermissionOptions();
    });
  }
  renderClaudeConfigPaths();

  if (claudeConfigDocLink) {
    claudeConfigDocLink.addEventListener("click", (event) => {
      event.preventDefault();
      const launch = (
        Zotero as unknown as { launchURL?: (url: string) => void }
      ).launchURL;
      launch?.("https://code.claude.com/docs/en/settings");
    });
  }

  if (claudeTracePathEl) {
    claudeTracePathEl.textContent = getAgentTraceExportPath(
      "latest-run",
    ).replace(/[\\/]latest-run\.json$/i, "");
  }
  if (claudeTraceEnabledInput) {
    const raw = Zotero.Prefs.get(
      `${config.prefsPrefix}.agentTraceExportEnabled`,
      true,
    );
    claudeTraceEnabledInput.checked =
      raw === true || `${raw || ""}`.toLowerCase() === "true";
    claudeTraceEnabledInput.addEventListener("change", () => {
      Zotero.Prefs.set(
        `${config.prefsPrefix}.agentTraceExportEnabled`,
        claudeTraceEnabledInput.checked,
        true,
      );
    });
  }
  if (claudeTraceCopyBtn) {
    claudeTraceCopyBtn.addEventListener("click", () => {
      void copyTextToClipboard(
        getAgentTraceExportPath("latest-run").replace(
          /[\\/]latest-run\.json$/i,
          "",
        ),
      );
    });
  }

  if (claudeManagedInstructionTemplateInput) {
    const defaultManagedBlock = getDefaultClaudeManagedInstructionBlock();
    const syncManagedInstructionStatus = (message: string, color: string) => {
      if (!claudeManagedInstructionStatus) return;
      claudeManagedInstructionStatus.style.display = "inline";
      claudeManagedInstructionStatus.style.color = color;
      claudeManagedInstructionStatus.textContent = message;
    };
    const loadManagedInstructionTemplate = () => {
      const saved = getClaudeManagedInstructionTemplatePref();
      claudeManagedInstructionTemplateInput.value =
        saved || defaultManagedBlock;
      if (!saved.trim()) {
        void (async () => {
          const onDisk = await readClaudeProjectManagedInstructionBlock();
          if (!onDisk) return;
          claudeManagedInstructionTemplateInput.value = onDisk;
          setClaudeManagedInstructionTemplatePref(onDisk);
        })();
      }
    };
    loadManagedInstructionTemplate();
    claudeManagedInstructionTemplateInput.addEventListener("input", () => {
      setClaudeManagedInstructionTemplatePref(
        claudeManagedInstructionTemplateInput.value,
      );
      if (claudeManagedInstructionStatus?.style.display !== "none") {
        syncManagedInstructionStatus(
          t("Template updated locally"),
          "var(--fill-secondary, #888)",
        );
      }
    });
    if (claudeManagedInstructionResetBtn) {
      claudeManagedInstructionResetBtn.addEventListener("click", () => {
        claudeManagedInstructionTemplateInput.value = defaultManagedBlock;
        setClaudeManagedInstructionTemplatePref(defaultManagedBlock);
        syncManagedInstructionStatus(
          t("Reset to default template"),
          "var(--fill-secondary, #888)",
        );
      });
    }
    if (claudeManagedInstructionUpdateBtn) {
      claudeManagedInstructionUpdateBtn.addEventListener("click", async () => {
        const template =
          setClaudeManagedInstructionTemplatePref(
            claudeManagedInstructionTemplateInput.value,
          ) || defaultManagedBlock;
        claudeManagedInstructionUpdateBtn.disabled = true;
        syncManagedInstructionStatus(
          t("Updating CLAUDE.md…"),
          "var(--fill-secondary, #888)",
        );
        try {
          await updateClaudeProjectManagedInstructionBlock(template);
          syncManagedInstructionStatus(t("Managed block updated"), "green");
        } catch (error) {
          syncManagedInstructionStatus(
            `${t("Failed to update CLAUDE.md")}: ${(error as Error).message}`,
            "red",
          );
        } finally {
          claudeManagedInstructionUpdateBtn.disabled = false;
        }
      });
    }
  }

  if (originalAgentPermissionModeSelect) {
    const originalPermissionOptions = getOriginalPermissionOptions();
    const updateOriginalPermissionDescription = () => {
      if (!originalAgentPermissionModeDescription) return;
      const selected = originalPermissionOptions.find(
        (option) =>
          option.selectionKey ===
          `original:${originalAgentPermissionModeSelect.value.replace(/^original:/, "")}`,
      );
      originalAgentPermissionModeDescription.textContent = selected
        ? `${selected.fullLabel}: ${t(selected.description)}`
        : "";
    };
    renderPermissionPreferenceOptions({
      select: originalAgentPermissionModeSelect,
      options: originalPermissionOptions,
      selectedKey: `original:${getOriginalAgentPermissionMode()}`,
    });
    updateOriginalPermissionDescription();
    observePermissionPreference(
      `${config.prefsPrefix}.originalAgentPermissionMode`,
      () => {
        originalAgentPermissionModeSelect.value = `original:${getOriginalAgentPermissionMode()}`;
        updateOriginalPermissionDescription();
      },
    );
    originalAgentPermissionModeSelect.addEventListener("change", () => {
      setOriginalAgentPermissionMode(
        normalizeOriginalAgentPermissionMode(
          originalAgentPermissionModeSelect.value.replace(/^original:/, ""),
        ),
      );
      updateOriginalPermissionDescription();
    });
  }
  if (claudeCodeModelSelect) {
    claudeCodeModelSelect.addEventListener("change", () => {
      const selectedKey = claudeCodeModelSelect.value;
      if (selectedKey === CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY) {
        setClaudeCustomModelVisible(true);
        if (
          claudeCodeCustomModelInput &&
          !claudeCodeCustomModelInput.value.trim()
        ) {
          claudeCodeCustomModelInput.value = getClaudeRuntimeModelPref();
        }
        doc.defaultView?.setTimeout(() => {
          claudeCodeCustomModelInput?.focus();
          claudeCodeCustomModelInput?.select();
        }, 0);
        return;
      }
      const selected = claudeModelPreferenceOptions.find(
        (option) => option.key === selectedKey,
      );
      if (!selected) return;
      setClaudeRuntimeModelPref(selected.model);
      setClaudeCustomModelVisible(false);
      claudeCodeModelSelect.title =
        selected.description || selected.model || "";
    });
    void refreshClaudeModelSuggestions(true);
  }

  if (claudeCodeCustomModelInput) {
    const commitClaudeCustomModel = () => {
      const model = claudeCodeCustomModelInput.value.trim();
      if (!model) {
        claudeCodeCustomModelInput.value = getClaudeRuntimeModelPref();
        return;
      }
      setClaudeRuntimeModelPref(model);
      claudeCodeCustomModelInput.value = getClaudeRuntimeModelPref();
      if (claudeCodeModelSelect) {
        claudeCodeModelSelect.value = CLAUDE_CUSTOMIZED_MODEL_OPTION_KEY;
      }
    };
    claudeCodeCustomModelInput.addEventListener(
      "change",
      commitClaudeCustomModel,
    );
    claudeCodeCustomModelInput.addEventListener(
      "blur",
      commitClaudeCustomModel,
    );
    claudeCodeCustomModelInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      commitClaudeCustomModel();
    });
  }

  if (claudeCodeModelRefreshButton) {
    claudeCodeModelRefreshButton.addEventListener("click", () => {
      void refreshClaudeModelSuggestions(true);
    });
  }

  if (claudeCodeReasoningSelect) {
    claudeCodeReasoningSelect.value = getClaudeReasoningModePref();
    claudeCodeReasoningSelect.addEventListener("change", () => {
      const next =
        claudeCodeReasoningSelect.value === "low" ||
        claudeCodeReasoningSelect.value === "medium" ||
        claudeCodeReasoningSelect.value === "high" ||
        claudeCodeReasoningSelect.value === "xhigh" ||
        claudeCodeReasoningSelect.value === "max"
          ? claudeCodeReasoningSelect.value
          : "auto";
      setClaudeReasoningModePref(next);
    });
  }

  if (claudeCodeBlockStreamingInput) {
    claudeCodeBlockStreamingInput.checked = isClaudeBlockStreamingEnabled();
    claudeCodeBlockStreamingInput.addEventListener("change", () => {
      setClaudeBlockStreamingEnabled(claudeCodeBlockStreamingInput.checked);
    });
  }

  if (claudeCodeAutoCompactInput) {
    claudeCodeAutoCompactInput.checked = isClaudeAutoCompactEnabled();
    claudeCodeAutoCompactInput.addEventListener("change", () => {
      setClaudeAutoCompactEnabled(claudeCodeAutoCompactInput.checked);
    });
  }
  if (claudeCodeAutoCompactThresholdInput) {
    const syncThresholdLabel = (value: number) => {
      if (claudeCodeAutoCompactThresholdValue) {
        claudeCodeAutoCompactThresholdValue.textContent = `${value}%`;
      }
    };
    const persistThreshold = () => {
      setClaudeAutoCompactThresholdPercent(
        Number(claudeCodeAutoCompactThresholdInput.value),
      );
      syncThresholdLabel(getClaudeAutoCompactThresholdPercent());
    };
    const initialValue = getClaudeAutoCompactThresholdPercent();
    claudeCodeAutoCompactThresholdInput.value = String(initialValue);
    syncThresholdLabel(initialValue);
    claudeCodeAutoCompactThresholdInput.addEventListener("input", () => {
      persistThreshold();
    });
    claudeCodeAutoCompactThresholdInput.addEventListener("change", () => {
      persistThreshold();
    });
  }

  // ── Notes Directory settings ─────────────────────────────────────
  {
    const notesDirNicknameInput = doc.querySelector(
      `#${config.addonRef}-notes-dir-nickname`,
    ) as HTMLInputElement | null;
    const notesDirPathInput = doc.querySelector(
      `#${config.addonRef}-obsidian-vault-path`,
    ) as HTMLInputElement | null;
    const notesDirFolderInput = doc.querySelector(
      `#${config.addonRef}-obsidian-target-folder`,
    ) as HTMLInputElement | null;
    const notesDirTestBtn = doc.querySelector(
      `#${config.addonRef}-obsidian-test`,
    ) as HTMLButtonElement | null;
    const notesDirTestStatus = doc.querySelector(
      `#${config.addonRef}-obsidian-test-status`,
    ) as HTMLSpanElement | null;

    if (notesDirNicknameInput) {
      notesDirNicknameInput.value = getNotesDirectoryNickname();
      notesDirNicknameInput.addEventListener("input", () => {
        setNotesDirectoryNickname(notesDirNicknameInput.value);
      });
    }
    if (notesDirPathInput) {
      notesDirPathInput.value = getNotesDirectoryPath();
      notesDirPathInput.addEventListener("input", () => {
        setNotesDirectoryPath(notesDirPathInput.value);
      });
    }
    if (notesDirFolderInput) {
      notesDirFolderInput.value = getNotesDirectoryFolder();
      notesDirFolderInput.addEventListener("input", () => {
        setNotesDirectoryFolder(notesDirFolderInput.value);
      });
    }
    const notesDirAttachmentsInput = doc.querySelector(
      `#${config.addonRef}-obsidian-attachments-folder`,
    ) as HTMLInputElement | null;
    if (notesDirAttachmentsInput) {
      notesDirAttachmentsInput.value = getNotesDirectoryAttachmentsFolder();
      notesDirAttachmentsInput.addEventListener("input", () => {
        setNotesDirectoryAttachmentsFolder(notesDirAttachmentsInput.value);
      });
    }
    if (notesDirTestBtn && notesDirTestStatus) {
      notesDirTestBtn.addEventListener("click", async () => {
        const dirPath = (notesDirPathInput?.value || "").trim();
        if (!dirPath) {
          notesDirTestStatus.style.display = "inline";
          notesDirTestStatus.style.color = "#dc2626";
          notesDirTestStatus.textContent = t("Enter a directory path first");
          return;
        }
        const targetFolder = (notesDirFolderInput?.value || "").trim();
        const fullPath = targetFolder
          ? joinLocalPath(dirPath, targetFolder)
          : dirPath;

        notesDirTestBtn.disabled = true;
        notesDirTestStatus.style.display = "inline";
        notesDirTestStatus.style.color = "var(--fill-secondary, #888)";
        notesDirTestStatus.textContent = t("Testing…");

        try {
          const IOUtils = (globalThis as any).IOUtils;
          if (!IOUtils?.exists || !IOUtils?.write || !IOUtils?.remove) {
            throw new Error("File I/O not available");
          }
          const exists = await IOUtils.exists(fullPath);
          if (!exists) {
            throw new Error(`Directory not found: ${fullPath}`);
          }
          const testFile = joinLocalPath(fullPath, ".llm-for-zotero-test");
          const bytes = new TextEncoder().encode("test");
          await IOUtils.write(testFile, bytes);
          await IOUtils.remove(testFile);
          notesDirTestStatus.style.color = "#16a34a";
          notesDirTestStatus.textContent = t("Write access verified");
        } catch (err) {
          notesDirTestStatus.style.color = "#dc2626";
          notesDirTestStatus.textContent =
            err instanceof Error ? err.message : String(err);
        } finally {
          notesDirTestBtn.disabled = false;
        }
      });
    }
  }

  // ── Saved files: the agent's folder and its cleanup ─────────────
  registerSavedFilesPreferences(doc, () => refreshAgentRowSummaries());

  // ── MinerU settings ─────────────────────────────────────────────

  const mineruEnabledInput = doc.querySelector(
    `#${config.addonRef}-mineru-enabled`,
  ) as HTMLInputElement | null;
  const mineruSubSettings = doc.querySelector(
    `#${config.addonRef}-mineru-sub-settings`,
  ) as HTMLDivElement | null;
  const mineruCloudModeButton = doc.querySelector(
    `#${config.addonRef}-mineru-mode-cloud`,
  ) as HTMLButtonElement | null;
  const mineruLocalModeButton = doc.querySelector(
    `#${config.addonRef}-mineru-mode-local`,
  ) as HTMLButtonElement | null;
  const mineruApiKeySection = doc.querySelector(
    `#${config.addonRef}-mineru-api-key-section`,
  ) as HTMLDivElement | null;
  const mineruApiKeyInput = doc.querySelector(
    `#${config.addonRef}-mineru-api-key`,
  ) as HTMLInputElement | null;
  const mineruCloudModelSection = doc.querySelector(
    `#${config.addonRef}-mineru-cloud-model-section`,
  ) as HTMLDivElement | null;
  const mineruCloudModelSelect = doc.querySelector(
    `#${config.addonRef}-mineru-cloud-model`,
  ) as HTMLSelectElement | null;
  const mineruLocalSection = doc.querySelector(
    `#${config.addonRef}-mineru-local-section`,
  ) as HTMLDivElement | null;
  const mineruLocalApiBaseInput = doc.querySelector(
    `#${config.addonRef}-mineru-local-api-base`,
  ) as HTMLInputElement | null;
  const mineruLocalBackendSelect = doc.querySelector(
    `#${config.addonRef}-mineru-local-backend`,
  ) as HTMLSelectElement | null;
  const mineruForceOcrInput = doc.querySelector(
    `#${config.addonRef}-mineru-force-ocr`,
  ) as HTMLInputElement | null;
  const mineruTestBtn = doc.querySelector(
    `#${config.addonRef}-mineru-test`,
  ) as HTMLButtonElement | null;
  const mineruTestStatus = doc.querySelector(
    `#${config.addonRef}-mineru-test-status`,
  ) as HTMLSpanElement | null;

  let selectedMineruMode: MineruMode = getMineruMode();
  const getSelectedMineruMode = (): MineruMode => selectedMineruMode;
  const clearMineruTestStatus = () => {
    if (!mineruTestStatus) return;
    mineruTestStatus.style.display = "none";
    mineruTestStatus.textContent = "";
  };
  const updateMineruLocalOptions = bindMineruLocalPreferences(
    doc,
    clearMineruTestStatus,
  );
  updateMineruLocalOptions();
  const applyMineruModeButtonState = () => {
    const updateButton = (
      button: HTMLButtonElement | null,
      buttonMode: MineruMode,
    ) => {
      if (!button) return;
      const isActive = selectedMineruMode === buttonMode;
      button.setAttribute("aria-pressed", isActive ? "true" : "false");
      button.style.color = isActive
        ? "FieldText"
        : "var(--fill-secondary, #888)";
      button.style.background = isActive ? "Field" : "transparent";
      button.style.fontWeight = isActive ? "600" : "500";
      button.style.boxShadow = isActive ? "0 1px 3px rgba(0,0,0,0.12)" : "none";
    };
    updateButton(mineruCloudModeButton, "cloud");
    updateButton(mineruLocalModeButton, "local");
  };
  const syncMineruModeVisibility = () => {
    const mode = getSelectedMineruMode();
    if (mineruApiKeySection) {
      mineruApiKeySection.style.display = mode === "cloud" ? "flex" : "none";
    }
    if (mineruCloudModelSection) {
      mineruCloudModelSection.style.display =
        mode === "cloud" ? "flex" : "none";
    }
    if (mineruLocalSection) {
      mineruLocalSection.style.display = mode === "local" ? "flex" : "none";
    }
  };
  const selectMineruMode = (mode: MineruMode) => {
    selectedMineruMode = mode;
    setMineruMode(mode);
    applyMineruModeButtonState();
    syncMineruModeVisibility();
    clearMineruTestStatus();
  };

  if (mineruEnabledInput) {
    mineruEnabledInput.checked = isMineruEnabled();
    const syncSubVisibility = () => {
      if (mineruSubSettings) {
        mineruSubSettings.style.display = mineruEnabledInput.checked
          ? "flex"
          : "none";
      }
      syncMineruModeVisibility();
    };
    syncSubVisibility();
    mineruEnabledInput.addEventListener("change", () => {
      setMineruEnabled(mineruEnabledInput.checked);
      syncSubVisibility();
    });
  }

  // MinerU results sync with the rest of the plugin data; the PDF Parsing tab
  // only says whether they do and points to the Sync tab.
  if (_window) registerMineruSyncPointer(_window);

  const mineruGlobalAutoParseInput = doc.querySelector(
    `#${config.addonRef}-mineru-global-auto-parse`,
  ) as HTMLInputElement | null;
  if (mineruGlobalAutoParseInput) {
    mineruGlobalAutoParseInput.checked = isGlobalAutoParseEnabled();
    mineruGlobalAutoParseInput.addEventListener("change", () => {
      setGlobalAutoParseEnabled(mineruGlobalAutoParseInput.checked);
    });
  }

  if (mineruCloudModeButton || mineruLocalModeButton) {
    selectedMineruMode = getMineruMode();
    applyMineruModeButtonState();
    syncMineruModeVisibility();

    mineruCloudModeButton?.addEventListener("click", () => {
      selectMineruMode("cloud");
    });
    mineruLocalModeButton?.addEventListener("click", () => {
      selectMineruMode("local");
    });
  } else {
    syncMineruModeVisibility();
  }

  if (mineruApiKeyInput) {
    mineruApiKeyInput.value = getMineruApiKey();
    const getSelectedMineruApiKeyText = () => {
      const start = mineruApiKeyInput.selectionStart;
      const end = mineruApiKeyInput.selectionEnd;
      if (typeof start === "number" && typeof end === "number") {
        if (start === end) return "";
        return mineruApiKeyInput.value.slice(
          Math.min(start, end),
          Math.max(start, end),
        );
      }
      return mineruApiKeyInput.value;
    };
    const copySelectedMineruApiKeyText = (event?: ClipboardEvent) => {
      const text = getSelectedMineruApiKeyText();
      if (!text) return false;
      const clipboardData = event?.clipboardData;
      if (clipboardData) {
        clipboardData.setData("text/plain", text);
        event.preventDefault();
        return true;
      }
      void copyTextToClipboard(text);
      return true;
    };
    mineruApiKeyInput.addEventListener("input", () => {
      setMineruApiKey(mineruApiKeyInput.value);
    });
    mineruApiKeyInput.addEventListener("copy", (event) => {
      copySelectedMineruApiKeyText(event);
    });
    mineruApiKeyInput.addEventListener("keydown", (event) => {
      if (
        event.key.toLowerCase() !== "c" ||
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (copySelectedMineruApiKeyText()) {
        event.preventDefault();
      }
    });
  }

  if (mineruCloudModelSelect) {
    mineruCloudModelSelect.value = getMineruCloudModel();
    mineruCloudModelSelect.addEventListener("change", () => {
      const next: MineruCloudModel = normalizeMineruCloudModel(
        mineruCloudModelSelect.value,
      );
      setMineruCloudModel(next);
      mineruCloudModelSelect.value = next;
      clearMineruTestStatus();
    });
  }

  if (mineruLocalApiBaseInput) {
    mineruLocalApiBaseInput.value = getMineruLocalApiBase();
    const commitMineruLocalApiBase = () => {
      setMineruLocalApiBase(mineruLocalApiBaseInput.value);
      mineruLocalApiBaseInput.value = getMineruLocalApiBase();
      updateMineruLocalOptions();
      clearMineruTestStatus();
    };
    mineruLocalApiBaseInput.addEventListener(
      "change",
      commitMineruLocalApiBase,
    );
    mineruLocalApiBaseInput.addEventListener("blur", commitMineruLocalApiBase);
  }

  const mineruLocalServerCommandInput = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-command`,
  ) as HTMLInputElement | null;
  const mineruLocalServerManagedContainer = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-managed-container`,
  ) as HTMLDivElement | null;
  const mineruLocalServerIdleMinutesInput = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-idle-minutes`,
  ) as HTMLInputElement | null;
  const mineruLocalServerStatusSpan = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-status`,
  ) as HTMLSpanElement | null;
  const mineruLocalServerToggleBtn = doc.querySelector(
    `#${config.addonRef}-mineru-local-server-toggle-btn`,
  ) as HTMLButtonElement | null;

  const syncManagedServerVisibility = () => {
    if (mineruLocalServerManagedContainer) {
      const hasCommand = Boolean(getMineruLocalServerCommand());
      mineruLocalServerManagedContainer.style.display = hasCommand
        ? "flex"
        : "none";
    }
  };
  syncManagedServerVisibility();

  if (mineruLocalServerCommandInput) {
    mineruLocalServerCommandInput.value = getMineruLocalServerCommand();
    const commitMineruLocalServerCommand = () => {
      setMineruLocalServerCommand(mineruLocalServerCommandInput.value);
      mineruLocalServerCommandInput.value = getMineruLocalServerCommand();
      syncManagedServerVisibility();
    };
    mineruLocalServerCommandInput.addEventListener(
      "change",
      commitMineruLocalServerCommand,
    );
    mineruLocalServerCommandInput.addEventListener(
      "blur",
      commitMineruLocalServerCommand,
    );
  }

  if (mineruLocalServerIdleMinutesInput) {
    mineruLocalServerIdleMinutesInput.value = `${getMineruLocalServerIdleMinutes()}`;
    const commitIdleMinutes = () => {
      setMineruLocalServerIdleMinutes(
        Number(mineruLocalServerIdleMinutesInput.value),
      );
      mineruLocalServerIdleMinutesInput.value = `${getMineruLocalServerIdleMinutes()}`;
    };
    mineruLocalServerIdleMinutesInput.addEventListener(
      "change",
      commitIdleMinutes,
    );
    mineruLocalServerIdleMinutesInput.addEventListener(
      "blur",
      commitIdleMinutes,
    );
  }

  const renderManagedServerStatus = (state: MineruServerState) => {
    if (!mineruLocalServerStatusSpan || !mineruLocalServerToggleBtn) return;
    switch (state) {
      case "running":
        mineruLocalServerStatusSpan.textContent = t("Running");
        mineruLocalServerStatusSpan.style.color = "green";
        mineruLocalServerToggleBtn.disabled = false;
        mineruLocalServerToggleBtn.textContent = t("Stop Server");
        break;
      case "starting":
        mineruLocalServerStatusSpan.textContent = t("Starting…");
        mineruLocalServerStatusSpan.style.color = "#b45309";
        mineruLocalServerToggleBtn.disabled = true;
        mineruLocalServerToggleBtn.textContent = t("Starting…");
        break;
      case "stopping":
        mineruLocalServerStatusSpan.textContent = t("Stopping…");
        mineruLocalServerStatusSpan.style.color = "#b45309";
        mineruLocalServerToggleBtn.disabled = true;
        mineruLocalServerToggleBtn.textContent = t("Stopping…");
        break;
      case "stopped":
      default:
        mineruLocalServerStatusSpan.textContent = t("Stopped");
        mineruLocalServerStatusSpan.style.color = "var(--fill-secondary, #888)";
        mineruLocalServerToggleBtn.disabled = false;
        mineruLocalServerToggleBtn.textContent = t("Start Server");
        break;
    }
  };

  renderManagedServerStatus(getMineruServerStatus());
  const unsubscribeStatus = onMineruServerStatusChange((state) =>
    renderManagedServerStatus(state),
  );
  _window?.addEventListener("unload", unsubscribeStatus, { once: true });

  void syncMineruServerStatus(getMineruLocalApiBase());

  if (mineruLocalServerToggleBtn) {
    mineruLocalServerToggleBtn.addEventListener("click", () => {
      const current = getMineruServerStatus();
      if (current === "running") {
        void stopMineruServer("manual");
      } else if (current === "stopped") {
        void startMineruServer(getMineruLocalApiBase(), (stage) => {
          if (mineruLocalServerStatusSpan) {
            mineruLocalServerStatusSpan.textContent = stage;
          }
        }).catch((err) => {
          if (mineruLocalServerStatusSpan) {
            mineruLocalServerStatusSpan.textContent = `\u2717 ${(err as Error).message}`;
            mineruLocalServerStatusSpan.style.color = "red";
          }
        });
      }
    });
  }

  if (mineruLocalBackendSelect) {
    mineruLocalBackendSelect.value = getMineruLocalBackend();
    mineruLocalBackendSelect.addEventListener("change", () => {
      const next: MineruLocalBackend = normalizeMineruLocalBackend(
        mineruLocalBackendSelect.value,
      );
      setMineruLocalBackend(next);
      mineruLocalBackendSelect.value = next;
      clearMineruTestStatus();
    });
  }

  if (mineruForceOcrInput) {
    mineruForceOcrInput.checked = isMineruForceOcrEnabled();
    mineruForceOcrInput.addEventListener("change", () => {
      setMineruForceOcrEnabled(mineruForceOcrInput.checked);
      clearMineruTestStatus();
    });
  }

  if (mineruTestBtn && mineruTestStatus) {
    const runMineruTest = async () => {
      const mode = getSelectedMineruMode();
      if (mode === "local" && mineruLocalApiBaseInput) {
        setMineruLocalApiBase(mineruLocalApiBaseInput.value);
        mineruLocalApiBaseInput.value = getMineruLocalApiBase();
      }
      mineruTestBtn.disabled = true;
      mineruTestStatus.style.display = "inline";
      mineruTestStatus.textContent = t("Testing…");
      mineruTestStatus.style.color = "var(--fill-secondary, #888)";
      try {
        if (mode === "local") {
          const service = await testMineruLocalConnection(
            getMineruLocalApiBase(),
          );
          updateMineruLocalOptions(service);
        } else {
          const apiKey = getMineruApiKey().trim();
          if (apiKey) {
            await testMineruConnection(apiKey);
          } else {
            mineruTestStatus.textContent = t("Enter your MinerU API key first");
            mineruTestStatus.style.color = "#b45309";
            return;
          }
        }
        mineruTestStatus.textContent = t(
          "✓ Service reachable; PDF parsing has not been tested",
        );
        mineruTestStatus.style.color = "green";
      } catch (error) {
        // A failed test must not leave the last detected server on screen.
        if (mode === "local") updateMineruLocalOptions();
        mineruTestStatus.textContent = `\u2717 ${(error as Error).message}`;
        mineruTestStatus.style.color = "red";
      } finally {
        mineruTestBtn.disabled = false;
      }
    };
    mineruTestBtn.addEventListener("click", () => void runMineruTest());
    mineruTestBtn.addEventListener("command", () => void runMineruTest());
  }

  // ── MinerU advanced parse filters ──────────────────────────────
  const mineruMaxAutoPagesPreset = doc.querySelector(
    `#${config.addonRef}-mineru-max-auto-pages-preset`,
  ) as HTMLSelectElement | null;
  const mineruMaxAutoPagesInput = doc.querySelector(
    `#${config.addonRef}-mineru-max-auto-pages`,
  ) as HTMLInputElement | null;
  if (mineruMaxAutoPagesPreset && mineruMaxAutoPagesInput) {
    let editingPageLimit = false;
    const showSavedPageLimit = () => {
      editingPageLimit = false;
      const maxPages = getMineruMaxAutoPages();
      let savedOption = mineruMaxAutoPagesPreset.querySelector(
        'option[value="saved-custom"]',
      ) as HTMLOptionElement | null;
      if (savedOption) savedOption.remove();
      if ([0, 100, 200, 500, 1000].includes(maxPages)) {
        mineruMaxAutoPagesPreset.value = String(maxPages);
      } else {
        savedOption = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "option",
        ) as HTMLOptionElement;
        savedOption.value = "saved-custom";
        savedOption.textContent = String(maxPages);
        mineruMaxAutoPagesPreset.prepend(savedOption);
        mineruMaxAutoPagesPreset.value = "saved-custom";
      }
      mineruMaxAutoPagesInput.value = String(maxPages || 100);
      mineruMaxAutoPagesInput.hidden = true;
      mineruMaxAutoPagesPreset.hidden = false;
    };
    const finishPageLimitEdit = (save: boolean, restoreFocus: boolean) => {
      if (!editingPageLimit) return;
      // Hiding the input can fire blur; finish this edit only once.
      editingPageLimit = false;
      if (save) {
        setMineruMaxAutoPages(
          normalizeMineruMaxAutoPages(mineruMaxAutoPagesInput.value),
        );
        notifyMineruParseFiltersChanged();
      }
      showSavedPageLimit();
      if (restoreFocus) mineruMaxAutoPagesPreset.focus();
    };
    showSavedPageLimit();
    mineruMaxAutoPagesPreset.addEventListener("change", () => {
      if (mineruMaxAutoPagesPreset.value === "custom") {
        editingPageLimit = true;
        mineruMaxAutoPagesPreset.hidden = true;
        mineruMaxAutoPagesInput.hidden = false;
        mineruMaxAutoPagesInput.focus();
        mineruMaxAutoPagesInput.select();
      } else if (mineruMaxAutoPagesPreset.value !== "saved-custom") {
        setMineruMaxAutoPages(Number(mineruMaxAutoPagesPreset.value));
        showSavedPageLimit();
        notifyMineruParseFiltersChanged();
      }
    });
    mineruMaxAutoPagesInput.addEventListener("input", () => {
      mineruMaxAutoPagesInput.value = mineruMaxAutoPagesInput.value.replace(
        /[^\d]/g,
        "",
      );
    });
    mineruMaxAutoPagesInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        finishPageLimitEdit(event.key === "Enter", true);
      }
    });
    mineruMaxAutoPagesInput.addEventListener("blur", () => {
      finishPageLimitEdit(true, false);
    });
  }

  const mineruExcludePatternsInput = doc.querySelector(
    `#${config.addonRef}-mineru-exclude-patterns`,
  ) as HTMLInputElement | null;
  if (mineruExcludePatternsInput) {
    const patterns = getMineruExcludePatterns();
    mineruExcludePatternsInput.value = patterns.join(", ");
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    mineruExcludePatternsInput.addEventListener("input", () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const parsed = mineruExcludePatternsInput.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        setMineruExcludePatterns(parsed);
        notifyMineruParseFiltersChanged();
      }, 500);
    });
  }

  // ── Language selector ────────────────────────────────────────────
  const localeSelect = doc.querySelector(
    `#${config.addonRef}-locale-select`,
  ) as HTMLSelectElement | null;
  const localeRestartHint = doc.querySelector(
    `#${config.addonRef}-locale-restart-hint`,
  ) as HTMLSpanElement | null;
  if (localeSelect) {
    const prefsPrefix = config.prefsPrefix;
    const currentLocale =
      (Zotero.Prefs.get(`${prefsPrefix}.locale`, true) as string) || "auto";
    localeSelect.value = currentLocale;
    localeSelect.addEventListener("change", () => {
      Zotero.Prefs.set(`${prefsPrefix}.locale`, localeSelect.value, true);
      if (localeRestartHint) {
        localeRestartHint.style.display = "block";
      }
    });
  }

  // ── Embedded MinerU manager ──────────────────────────────────────
  const mineruMgrSidebar = doc.querySelector(
    `#${config.addonRef}-mineru-mgr-sidebar`,
  );
  if (mineruMgrSidebar && _window) {
    void registerMineruManagerScript(_window, config.addonRef);
  }

  // ── Usage (bottom of the Models tab) ─────────────────────────
  // Registration only wires the section; the ledger is read the first time
  // it scrolls into view, so the preferences window still opens immediately.
  if (_window) {
    registerUsagePreferencePanel(_window);
  }

  // ── Sync tab ─────────────────────────────────────────────────────
  if (_window) {
    registerSyncPreferencePanel(_window);
  }

  // ── Memory card (General tab) ─────────────────────────────
  if (_window) {
    registerMemoryPreferencePanel(_window);
  }

  // ── Keyboard shortcuts (General tab) ──────────────────────
  if (_window) {
    registerKeyboardShortcutsPreferencePanel(_window);
  }
}
