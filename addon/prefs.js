pref("enable", true);
pref("logLevel", "warn");
pref("sidebarLayout", "stacked");
pref("standaloneSidebarWidth", 266);
pref("standaloneChatWidth", "");
pref("standalonePinnedPapers", "");
pref("standaloneSidebarSectionOptions", "");
pref("standaloneSidebarPinnedCollapsed", false);
pref("standaloneSidebarGroupOrder", "upstream,codex,claude_code");
pref("standaloneSidebarCollapsedGroups", "");
pref("input", "This is input");
pref("apiBase", "");
pref("apiKey", "");
pref("model", "gpt-4o-mini");
pref("modelProviderGroups", "");
pref("modelProviderGroupsMigrationVersion", 0);
pref("lastUsedModelEntryId", "");
pref("readerChoiceAgent", "");
pref("readerChoiceCodex", "");
pref("readerChoiceClaude", "");
pref("readerChoiceAntigravity", "");
pref("readerLevelAgent", "low");
pref("readerLevelCodex", "low");
pref("readerLevelClaude", "low");
pref("readerLevelAntigravity", "low");
pref("systemPrompt", "");
pref("memoryEnabled", true);
pref("showPopupAddText", true);
pref("showPopupInlineAsk", true);
pref("shortcutOpenStandalone", "Accel+Shift+L");
pref("shortcutScreenshotAsk", "Accel+Shift+X");
pref("shortcutZoomIn", "Accel+=");
pref("shortcutZoomOut", "Accel+-");
pref("shortcutZoomReset", "Accel+0");
// "auto": follows the send key (keyboardShortcuts.ts).
pref("shortcutSteer", "auto");
// "enter" or "accelEnter": which key sends a message.
pref("sendKey", "enter");
pref("noteIncludeUserPrompt", true);
pref("inlineAskPrompts", "");
pref("inlineAskDeletedPrompts", "");
pref("inlineAskModelEntryId", "");
pref("inlineAskReasoning", "");
pref("inlineAskTextSize", 100);
pref("noteInlinePrompts", "");
pref("noteInlineDeletedPrompts", "");
pref("semanticScholarApiKey", "");
pref("temperaturePrimary", "0.3");
pref("maxTokensPrimary", "4096");
pref("temperatureSecondary", "0.3");
pref("maxTokensSecondary", "4096");
pref("temperatureTertiary", "0.3");
pref("maxTokensTertiary", "4096");
pref("temperatureQuaternary", "0.3");
pref("maxTokensQuaternary", "4096");
pref("enableAgentMode", true);
pref("contextCacheTelemetry", "");
pref("enableClaudeCodeMode", false);
pref("agentBackendBridgeUrl", "http://127.0.0.1:19787");
pref("claudeCodeBridgeMode", "");
pref("claudeCodeNodePath", "");
pref("claudeCodeCliPath", "");
pref("claudeCodeBridgeExtraArgs", "");
pref("claudeCodeLegacyDaemonNoticeShown", false);
pref("claudeCodeLegacyDaemonCheck", true);
pref("agentClaudeConfigSource", "default");
pref("agentPermissionMode", "safe");
pref("claudeCodePermissionMode", "auto");
// Claude Code fast mode, on models that report supportsFastMode.
pref("claudeCodeFastMode", false);
pref("claudeCodePermissionModeMigrationDone", false);
// Complete permission mode for the in-plugin Original Agent. Claude Code and
// Codex retain their independent native permission profiles.
pref("originalAgentPermissionMode", "auto");
pref("originalAgentPermissionModeMigrationDone", false);
pref("tavilyApiKey", "");
pref("openalexApiKey", "");
pref("webAccessProvider", "tavily");
pref("anysearchApiKey", "");
pref("conversationSystem", "upstream");
pref("enableCodexAppServerMode", false);
pref("codexAppServerModel", "");
pref("codexAppServerCatalogDefaultModel", "");
pref("codexAppServerReasoning", "auto");
// Codex speed: "" = Codex's default, "default" = standard, else a tier id.
pref("codexAppServerServiceTier", "");
pref("codexDirectServiceTier", "");
pref("codexAppServerPath", "");
pref("codexHome", "");
pref("codexAppServerConversationModeMap", "");
pref("codexAppServerZoteroMcpToolsEnabled", true);
pref("codexAppServerNativeApprovalsEnabled", false);
pref("codexAppServerApprovalsReviewer", "user");
pref("codexAppServerPermissionProfile", ":read-only");
// Empty: Codex uses "Approve for me" when guardian approval is available,
// and "Ask for approval" otherwise (permissionProfiles.ts).
pref("codexAppServerPermissionState", "");
pref("codexAppServerPermissionStateMigrationDone", false);
pref("codexNativeSkillMode", "native");
pref("codexNativeSkillRoutingMode", "hybrid");
pref("codexAppServerGlobalConversationMap", "");
pref("codexAppServerPaperConversationMap", "");
pref("codexAppServerLastAllocatedConversationKeyMap", "");
pref("codexAppServerLastAllocatedGlobalConversationKey", 0);
pref("codexAppServerLastAllocatedPaperConversationKey", 0);
pref("enableAntigravityMode", false);
pref("addedRuntimeSystems", "");
pref("antigravityConversationModeMap", "");
pref("antigravityGlobalConversationMap", "");
pref("antigravityLastAllocatedConversationKeyMap", "");
pref("antigravityPermissionMode", "auto");
pref("antigravityRuntimeModel", "");
pref("antigravityThoughtLevel", "medium");
pref("antigravityBinaryPath", "");
pref("claudeCodeConversationModeMap", "");
pref("claudeCodeGlobalConversationMap", "");
pref("claudeCodePaperConversationMap", "");
pref("claudeCodeLastAllocatedConversationKeyMap", "");
pref("claudeCodeLastAllocatedGlobalConversationKey", 0);
pref("claudeCodeLastAllocatedPaperConversationKey", 0);
pref("claudeCodeModel", "sonnet");
pref("claudeCodeReasoning", "auto");
pref("claudeCodeBlockStreaming", false);
pref("claudeCodeAutoCompact", false);
pref("claudeCodeAutoCompactThreshold", 50);
pref("agentAutoCompact", "");
pref("obsidianVaultPath", "");
pref("obsidianTargetFolder", "Zotero Notes");
pref("obsidianAttachmentsFolder", "assets");
pref("obsidianNoteTemplate", "");
pref("notesDirectoryNickname", "");
pref("locale", "auto");
pref("mineruMode", "cloud");
pref("mineruCloudModel", "vlm");
pref("mineruLocalApiBase", "http://127.0.0.1:8000");
pref("mineruLocalBackend", "pipeline");
pref("mineruLocalTier", "auto");
pref("mineruLocalEffort", "medium");
pref("mineruLocalImageAnalysis", true);
pref("mineruLocalServerUrl", "");
pref("mineruLocalApiKey", "");
pref("mineruForceOcr", false);
pref("mineruAutoWatchCollections", "");
pref("mineruGlobalAutoParse", false);
pref("mineruSyncEnabled", false);
pref("mineruMaxAutoPages", 200);
pref("mineruExcludePatterns", "");
pref("libraryTextIndexEnabled", true);
pref("libraryTextIndexBudgetMB", 500);
pref("lastSeenVersion", "");
// Offer beta versions in the chat window's version pill: "on", "off", or
// "" when never chosen (then on only while running a beta). Not a boolean:
// Gecko drops a value equal to the default, which would lose "off".
pref("betaUpdates", "");
pref("codexZoteroMcpBearerToken", "");
// Which MCP tool groups this server lists: core always, plus any of
// literature, write, agent, or "all". Kept narrow because a catalog is paid
// for on every request.
pref("mcpToolGroups", "core,literature");
// Multi-device sync (src/services/sync). All of it is this computer's own
// state: the switch and choices, its sync ID and name, and what it last
// wrote and read.
pref("syncEnabled", false);
pref("syncData", true);
pref("syncIncludeApiKeys", false);
pref("syncComputerId", "");
pref("syncComputerName", "");
pref("syncOwnFile", "");
pref("syncOwnFilesFile", "");
pref("syncPictures", "");
pref("syncPeers", "");
pref("syncPrefChangeTimes", "");
pref("syncProviderOrderReceived", "");
pref("syncRuntimeWanted", "");
pref("syncSectionLocations", "");
pref("syncPaused", "");
pref("syncLastResult", "");
pref("syncJoinNotice", "");
pref("syncCloneNotice", "");
