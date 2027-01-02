/**
 * Which of the plugin's preferences may follow the user to their other
 * computers once multi-device sync exists (sync design v2.2, section 2).
 *
 * Every preference the plugin reads or writes must appear here exactly once:
 *
 * - `synced`: a choice that belongs to the user, not to the computer.
 * - `secret`: an API key. It syncs only while the user keeps the "API keys"
 *   box ticked.
 * - `device`: right only on this computer: program paths, local servers,
 *   permission modes, window layout, features that need a program installed
 *   here.
 * - `never`: sign-ins, tokens, caches, migration markers and bookkeeping that
 *   holds this computer's local numbers.
 *
 * Nothing reads this table yet; sync is not built. The build fails when a
 * preference is missing from it (scripts/check-pref-classification.ts), so a
 * new preference cannot be forgotten and later leak to another computer.
 */

export type PrefSyncClass = "synced" | "secret" | "device" | "never";

/** The preferences declared in addon/prefs.js. */
type DeclaredPrefName = keyof _ZoteroTypes.Prefs["PluginPrefsMap"];

const DECLARED_PREF_CLASSES: Record<DeclaredPrefName, PrefSyncClass> = {
  // Scaffold leftovers nothing reads.
  enable: "never",
  input: "never",

  logLevel: "device",

  // Window layout of the standalone sidebar.
  sidebarLayout: "device",
  standaloneSidebarWidth: "device",
  standaloneChatWidth: "device",
  standalonePinnedPapers: "device",
  standaloneSidebarSectionOptions: "device",
  standaloneSidebarPinnedCollapsed: "device",
  taskProgressStripShown: "device",
  standaloneSidebarGroupOrder: "device",
  standaloneSidebarCollapsedGroups: "device",

  // Model providers. modelProviderGroups mixes plain settings, API keys and
  // GitHub Copilot's device-login token (a sign-in), and an entry whose base
  // URL is a local program or localhost belongs to this computer. The
  // settings sync section splits it per entry (sections/settingsSection.ts)
  // and never syncs the value whole; it stays classed secret so nothing else
  // treats it as plain settings.
  apiBase: "synced",
  apiKey: "secret",
  model: "synced",
  modelProviderGroups: "secret",
  modelProviderGroupsMigrationVersion: "never",
  lastUsedModelEntryId: "synced",
  recentModelEntryIds: "synced",

  readerChoiceAgent: "synced",
  readerChoiceCodex: "synced",
  readerChoiceClaude: "synced",
  readerChoiceAntigravity: "synced",
  readerLevelAgent: "synced",
  readerLevelCodex: "synced",
  readerLevelClaude: "synced",
  readerLevelAntigravity: "synced",

  systemPrompt: "synced",
  memoryEnabled: "synced",
  showPopupAddText: "synced",
  showPopupInlineAsk: "synced",
  noteIncludeUserPrompt: "synced",
  inlineAskPrompts: "synced",
  inlineAskDeletedPrompts: "synced",
  inlineAskModelEntryId: "synced",
  inlineAskReasoning: "synced",
  inlineAskTextSize: "device",
  noteInlinePrompts: "synced",
  noteInlineDeletedPrompts: "synced",

  semanticScholarApiKey: "secret",
  tavilyApiKey: "secret",
  openalexApiKey: "secret",
  anysearchApiKey: "secret",
  webAccessProvider: "synced",

  temperaturePrimary: "synced",
  maxTokensPrimary: "synced",
  temperatureSecondary: "synced",
  maxTokensSecondary: "synced",
  temperatureTertiary: "synced",
  maxTokensTertiary: "synced",
  temperatureQuaternary: "synced",
  maxTokensQuaternary: "synced",

  enableAgentMode: "synced",
  contextCacheTelemetry: "never",
  locale: "synced",
  lastSeenVersion: "never",
  // Which versions this computer installs is its own choice.
  betaUpdates: "device",

  // Which agent runtime is in use and which are turned on: each needs its
  // program installed on this computer. The on/off choice still travels, as
  // a wish each computer applies where it finds the program (the "runtimes"
  // section in modules/runtimeChoiceSync).
  conversationSystem: "device",
  addedRuntimeSystems: "device",
  enableClaudeCodeMode: "device",
  enableCodexAppServerMode: "device",
  enableAntigravityMode: "device",

  // Permission modes stay per computer: a looser mode on one computer must
  // not quietly loosen another.
  agentPermissionMode: "device",
  originalAgentPermissionMode: "device",
  claudeCodePermissionMode: "device",
  antigravityPermissionMode: "device",
  codexAppServerNativeApprovalsEnabled: "device",
  codexAppServerApprovalsReviewer: "device",
  codexAppServerPermissionProfile: "device",
  codexAppServerPermissionState: "device",
  codexAppServerZoteroMcpToolsEnabled: "device",
  mcpToolGroups: "device",
  originalAgentPermissionModeMigrationDone: "never",
  claudeCodePermissionModeMigrationDone: "never",
  codexAppServerPermissionStateMigrationDone: "never",

  // Claude Code.
  agentBackendBridgeUrl: "device",
  claudeCodeBridgeMode: "device",
  claudeCodeNodePath: "device",
  claudeCodeCliPath: "device",
  claudeCodeBridgeExtraArgs: "device",
  agentClaudeConfigSource: "device",
  claudeCodeLegacyDaemonNoticeShown: "never",
  modelPickerDoubleClickUsed: "never",
  claudeCodeLegacyDaemonCheck: "never",
  claudeCodeModel: "synced",
  claudeCodeReasoning: "synced",
  claudeCodeFastMode: "synced",
  claudeCodeBlockStreaming: "synced",
  claudeCodeAutoCompact: "synced",
  claudeCodeAutoCompactThreshold: "synced",
  agentAutoCompact: "synced",
  claudeCodeConversationModeMap: "never",
  claudeCodeGlobalConversationMap: "never",
  claudeCodePaperConversationMap: "never",
  claudeCodeLastAllocatedConversationKeyMap: "never",
  claudeCodeLastAllocatedGlobalConversationKey: "never",
  claudeCodeLastAllocatedPaperConversationKey: "never",

  // Codex.
  codexAppServerModel: "synced",
  codexAppServerCatalogDefaultModel: "never",
  codexAppServerReasoning: "synced",
  codexAppServerServiceTier: "synced",
  codexDirectServiceTier: "synced",
  codexAppServerPath: "device",
  codexHome: "device",
  codexAppServerDefaultProjectId: "device",
  codexNativeSkillMode: "synced",
  codexNativeSkillRoutingMode: "synced",
  codexAppServerConversationModeMap: "never",
  codexAppServerGlobalConversationMap: "never",
  codexAppServerPaperConversationMap: "never",
  codexAppServerLastAllocatedConversationKeyMap: "never",
  codexAppServerLastAllocatedGlobalConversationKey: "never",
  codexAppServerLastAllocatedPaperConversationKey: "never",
  codexZoteroMcpBearerToken: "never",

  // Antigravity.
  antigravityRuntimeModel: "synced",
  antigravityThoughtLevel: "synced",
  antigravityBinaryPath: "device",
  antigravityConversationModeMap: "never",
  antigravityGlobalConversationMap: "never",
  antigravityLastAllocatedConversationKeyMap: "never",

  // Notes folder (Obsidian vault) on this computer's disk.
  obsidianVaultPath: "device",
  obsidianTargetFolder: "device",
  obsidianAttachmentsFolder: "device",
  obsidianNoteTemplate: "device",
  notesDirectoryNickname: "device",

  // MinerU: cloud options follow the user; the local server is this
  // computer's. mineruSyncEnabled is the existing per-computer sync switch.
  mineruMode: "synced",
  mineruCloudModel: "synced",
  mineruForceOcr: "synced",
  mineruAutoWatchCollections: "synced",
  mineruGlobalAutoParse: "synced",
  mineruMaxAutoPages: "synced",
  mineruExcludePatterns: "synced",
  mineruSyncEnabled: "device",
  mineruLocalApiBase: "device",
  mineruLocalBackend: "device",
  mineruLocalTier: "device",
  mineruLocalEffort: "device",
  mineruLocalImageAnalysis: "device",
  mineruLocalServerUrl: "device",
  mineruLocalApiKey: "device",

  // The library text index lives on this computer's disk.
  libraryTextIndexEnabled: "device",
  libraryTextIndexBudgetMB: "device",

  // Sync itself: turned on and chosen per computer; the rest is this
  // computer's own sync state.
  syncEnabled: "device",
  syncData: "device",
  syncIncludeApiKeys: "device",
  syncComputerId: "never",
  syncComputerName: "device",
  syncOwnFile: "never",
  syncOwnFilesFile: "never",
  syncPictures: "never",
  syncPeers: "never",
  syncPrefChangeTimes: "never",
  syncProviderOrderReceived: "never",
  syncRuntimeWanted: "never",
  syncSectionLocations: "never",
  syncPaused: "never",
  syncLastResult: "never",
  syncJoinNotice: "never",
  yearlyRecapDismissed: "synced",
  syncCloneNotice: "never",

  // Keyboard shortcuts: which keys are free depends on each computer's
  // system, keyboard layout and other apps.
  shortcutOpenStandalone: "device",
  shortcutScreenshotAsk: "device",
  shortcutZoomIn: "device",
  shortcutZoomOut: "device",
  shortcutZoomReset: "device",
  shortcutSaveChatNote: "device",
  // The send key and the steer key are typing habits, not free keys: they
  // only use Enter inside the plugin's own boxes, so they follow the user.
  sendKey: "synced",
  shortcutSteer: "synced",
};

/**
 * Preferences the code reads or writes without a default in addon/prefs.js.
 * scripts/check-pref-classification.ts finds them in the source.
 */
const UNDECLARED_PREF_CLASSES = {
  // Read once, to migrate from the first plugin versions.
  apiBasePrimary: "never",
  apiKeyPrimary: "never",
  modelPrimary: "never",
  lastUsedModelProfile: "never",
  agentLibraryWriteMode: "never",

  agentFilesDirectory: "device",
  agentTraceExportEnabled: "device",
  pdftoppmPath: "device",
  popplerPdftoppmPath: "device",
  claudeCodeManagedInstructionTemplate: "synced",
  codexDirectReasoningSelections: "synced",

  // Quick-prompt shortcuts above the composer.
  shortcuts: "synced",
  shortcutLabels: "synced",
  shortcutDeleted: "synced",
  shortcutOrder: "synced",
  customShortcuts: "synced",
  libraryShortcuts: "synced",
  libraryShortcutLabels: "synced",
  libraryShortcutDeleted: "synced",
  libraryShortcutOrder: "synced",
  libraryCustomShortcuts: "synced",
  // Whether each chat type's row shows: a layout choice, like the sidebar's.
  shortcutsHidden: "device",
  libraryShortcutsHidden: "device",
  shortcutDefaultsMigrationVersion: "never",

  // Reading appearance of the chat panel.
  messageFontFamily: "synced",
  messageLineSpacing: "synced",
  messageParagraphSpacing: "synced",
  messageWordSpacing: "synced",
  panelFontScale: "device",
  sideReaderTextSize: "device",
  // The sidebar chat area's dragged height: screens differ between computers.
  sidebarChatShellHeight: "device",
  // Whether the Independent item pane last showed the chat: window layout.
  sidebarChatViewOpen: "device",

  // Last-used state of the chat panel.
  lastUsedReasoningLevel: "synced",
  lastUsedReasoningLevelByProvider: "synced",
  lastUsedRuntimeMode: "device",
  lastReasoningExpanded: "device",
  lastUsedConversationModeMap: "never",
  lastUsedGlobalConversationMap: "never",
  lockedGlobalConversation: "never",
  assistantNoteMap: "never",

  mineruEnabled: "synced",
  mineruApiKey: "secret",
  mineruLocalServerCommand: "device",
  mineruLocalServerIdleMinutes: "device",

  modelCapabilitiesRegistry: "never",
  modelCapabilitiesRegistryFetchedAt: "never",
  outputTokenAutoMigrationNoticePending: "never",
  providerSessionSalt: "never",
  migrationFromZoterollmV1Done: "never",
  migrationAttachmentsVaultRelativeDone: "never",
  migrationMineruContentMdCleanupDone: "never",
  migrationMineruManifestBuildDone: "never",
  migrationNicknameAutoSetDone: "never",
  migrationSystemPromptToAgentsFileDone: "never",
} as const satisfies Record<string, PrefSyncClass> &
  // A declared preference belongs in DECLARED_PREF_CLASSES, never here too.
  Partial<Record<DeclaredPrefName, never>>;

/**
 * Preferences under the separate `extensions.zotero.llmForZotero.` branch,
 * keyed by their full name: the skill loader's records of which skills it
 * seeded and in which folder. They describe this computer's files only.
 */
export const INTERNAL_PREF_SYNC_CLASSES: Readonly<
  Record<string, PrefSyncClass>
> = {
  "extensions.zotero.llmForZotero.seededBuiltinSkills": "never",
  "extensions.zotero.llmForZotero.seededSkillsDir": "never",
  // Skill folders of this computer's earlier data paths, still to copy.
  "extensions.zotero.llmForZotero.ownSkillsCopy": "never",
  "extensions.zotero.llmForZotero.skillBodyHashes": "never",
};

/** Every preference's class, keyed by its short name (no prefix). */
export const PREF_SYNC_CLASSES: Readonly<Record<string, PrefSyncClass>> = {
  ...DECLARED_PREF_CLASSES,
  ...UNDECLARED_PREF_CLASSES,
};
