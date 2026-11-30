import { appLogger } from "../core/logging";
import { config } from "../../package.json";
import { joinLocalPath } from "./localPath";
import {
  CODEX_APPROVE_PERMISSION_STATE,
  CODEX_ASK_PERMISSION_STATE,
  serializeCodexPermissionState,
} from "../codexAppServer/permissionState";

declare const Services:
  | {
      prefs?: {
        prefHasUserValue(prefName: string): boolean;
      };
    }
  | undefined;

const LEGACY_PREFS_PREFIX = "extensions.zotero.zoterollm";
const PREF_MIGRATION_MARKER_KEY = `${config.prefsPrefix}.migrationFromZoterollmV1Done`;
const PREF_MINERU_CONTENT_MD_CLEANUP = `${config.prefsPrefix}.migrationMineruContentMdCleanupDone`;
const PREF_MINERU_MANIFEST_BUILD = `${config.prefsPrefix}.migrationMineruManifestBuildDone`;
const PREF_NICKNAME_MIGRATION = `${config.prefsPrefix}.migrationNicknameAutoSetDone`;
const PREF_SYSTEM_PROMPT_TO_AGENTS_FILE = `${config.prefsPrefix}.migrationSystemPromptToAgentsFileDone`;
const PREF_ATTACHMENTS_VAULT_RELATIVE = `${config.prefsPrefix}.migrationAttachmentsVaultRelativeDone`;
const PREF_CLAUDE_PERMISSION_MODE = `${config.prefsPrefix}.claudeCodePermissionMode`;
const PREF_CLAUDE_PERMISSION_MODE_MIGRATION = `${config.prefsPrefix}.claudeCodePermissionModeMigrationDone`;
const PREF_LEGACY_AGENT_PERMISSION_MODE = `${config.prefsPrefix}.agentPermissionMode`;
const PREF_LEGACY_ORIGINAL_AGENT_PERMISSION_MODE = `${config.prefsPrefix}.agentLibraryWriteMode`;
const PREF_ORIGINAL_AGENT_PERMISSION_MODE = `${config.prefsPrefix}.originalAgentPermissionMode`;
const PREF_ORIGINAL_AGENT_PERMISSION_MODE_MIGRATION = `${config.prefsPrefix}.originalAgentPermissionModeMigrationDone`;
const PREF_CODEX_PERMISSION_STATE = `${config.prefsPrefix}.codexAppServerPermissionState`;
const PREF_CODEX_PERMISSION_STATE_MIGRATION = `${config.prefsPrefix}.codexAppServerPermissionStateMigrationDone`;
const PREF_CODEX_APPROVALS_REVIEWER = `${config.prefsPrefix}.codexAppServerApprovalsReviewer`;

const MIGRATABLE_PREF_KEYS = [
  "enable",
  "input",
  "apiBase",
  "apiKey",
  "model",
  "systemPrompt",
  "showPopupAddText",
  "showPopupInlineAsk",
  "embeddingModel",
  "apiBasePrimary",
  "apiKeyPrimary",
  "modelPrimary",
  "apiBaseSecondary",
  "apiKeySecondary",
  "modelSecondary",
  "apiBaseTertiary",
  "apiKeyTertiary",
  "modelTertiary",
  "apiBaseQuaternary",
  "apiKeyQuaternary",
  "modelQuaternary",
  "temperaturePrimary",
  "maxTokensPrimary",
  "inputTokenCapPrimary",
  "temperatureSecondary",
  "maxTokensSecondary",
  "inputTokenCapSecondary",
  "temperatureTertiary",
  "maxTokensTertiary",
  "inputTokenCapTertiary",
  "temperatureQuaternary",
  "maxTokensQuaternary",
  "inputTokenCapQuaternary",
  "shortcuts",
  "shortcutLabels",
  "shortcutDeleted",
  "customShortcuts",
  "shortcutOrder",
  "assistantNoteMap",
] as const;

function hasUserPref(prefKey: string): boolean {
  try {
    if (typeof Services !== "undefined" && Services?.prefs?.prefHasUserValue) {
      return Services.prefs.prefHasUserValue(prefKey);
    }
  } catch (_err) {
    // fall back to value-based detection below
  }
  return Zotero.Prefs.get(prefKey, true) !== undefined;
}

function migrateLegacyPrefs(): void {
  if (config.prefsPrefix === LEGACY_PREFS_PREFIX) return;
  if (Zotero.Prefs.get(PREF_MIGRATION_MARKER_KEY, true)) return;

  let migrated = 0;
  for (const key of MIGRATABLE_PREF_KEYS) {
    const legacyPrefKey = `${LEGACY_PREFS_PREFIX}.${key}`;
    const nextPrefKey = `${config.prefsPrefix}.${key}`;
    if (!hasUserPref(legacyPrefKey) || hasUserPref(nextPrefKey)) {
      continue;
    }

    const legacyValue = Zotero.Prefs.get(legacyPrefKey, true);
    if (legacyValue === undefined) {
      continue;
    }
    Zotero.Prefs.set(nextPrefKey, legacyValue as never, true);
    migrated += 1;
  }

  Zotero.Prefs.set(PREF_MIGRATION_MARKER_KEY, true, true);
  if (migrated > 0) {
    appLogger.info(`LLM: Migrated ${migrated} legacy preference value(s).`);
  }
}

async function migrateMineruContentMdCleanup(): Promise<void> {
  if (Zotero.Prefs.get(PREF_MINERU_CONTENT_MD_CLEANUP, true)) return;
  try {
    const { cleanupLegacyContentMdFiles } =
      await import("../services/mineru/mineruCache");
    await cleanupLegacyContentMdFiles();
  } catch {
    /* ignore – cache dir may not exist yet */
  }
  Zotero.Prefs.set(PREF_MINERU_CONTENT_MD_CLEANUP, true, true);
}

/**
 * Build manifest.json for existing MinerU cached papers that don't have one yet.
 * Runs in the background — non-blocking best-effort.
 */
async function migrateMineruManifestBuild(): Promise<void> {
  if (Zotero.Prefs.get(PREF_MINERU_MANIFEST_BUILD, true)) return;
  try {
    const { getMineruCacheDir, buildAndWriteManifest } =
      await import("../services/mineru/mineruCache");
    const cacheDir = getMineruCacheDir();
    const IOUtils = (globalThis as Record<string, unknown>).IOUtils as
      | {
          getChildren?: (path: string) => Promise<string[]>;
          exists?: (path: string) => Promise<boolean>;
        }
      | undefined;
    if (!IOUtils?.getChildren || !IOUtils?.exists) {
      Zotero.Prefs.set(PREF_MINERU_MANIFEST_BUILD, true, true);
      return;
    }
    if (!(await IOUtils.exists(cacheDir))) {
      Zotero.Prefs.set(PREF_MINERU_MANIFEST_BUILD, true, true);
      return;
    }
    const entries = await IOUtils.getChildren(cacheDir);
    let built = 0;
    for (const entry of entries) {
      const basename = entry.split(/[\\/]/).pop() || "";
      if (!/^\d+$/.test(basename)) continue;
      const id = parseInt(basename, 10);
      // Skip if manifest already exists
      const manifestPath = entry + "/manifest.json";
      if (await IOUtils.exists(manifestPath)) continue;
      // Skip if no full.md
      const mdPath = entry + "/full.md";
      if (!(await IOUtils.exists(mdPath))) continue;
      try {
        await buildAndWriteManifest(id);
        built += 1;
      } catch {
        // Non-critical — skip this paper
      }
    }
    if (built > 0) {
      appLogger.info(
        `LLM: Built manifest.json for ${built} existing MinerU cached paper(s).`,
      );
    }
  } catch {
    /* ignore – cache dir may not exist yet */
  }
  Zotero.Prefs.set(PREF_MINERU_MANIFEST_BUILD, true, true);
}

/**
 * Auto-set notesDirectoryNickname to "Obsidian" for existing users who have
 * obsidianVaultPath configured but no nickname set. This ensures the nickname-
 * based skill activation works for users who configured Obsidian before the
 * nickname feature was added.
 */
function migrateNickname(): void {
  if (Zotero.Prefs.get(PREF_NICKNAME_MIGRATION, true)) return;

  const vaultPath = Zotero.Prefs.get(
    `${config.prefsPrefix}.obsidianVaultPath`,
    true,
  );
  const nickname = Zotero.Prefs.get(
    `${config.prefsPrefix}.notesDirectoryNickname`,
    true,
  );

  if (
    typeof vaultPath === "string" &&
    vaultPath.trim() &&
    (typeof nickname !== "string" || !nickname.trim())
  ) {
    Zotero.Prefs.set(
      `${config.prefsPrefix}.notesDirectoryNickname`,
      "Obsidian",
      true,
    );
    appLogger.info(
      "LLM: Auto-set notes directory nickname to 'Obsidian' for existing Obsidian user.",
    );
  }

  Zotero.Prefs.set(PREF_NICKNAME_MIGRATION, true, true);
}

/**
 * Migrate attachments folder from notes-folder-relative to vault-relative.
 *
 * Previously the attachments folder (e.g., "imgs") was treated as a subfolder
 * of the notes folder (e.g., vault/Logs/imgs). Now it's relative to the vault
 * root. To preserve existing behavior, prepend the target folder:
 *   "imgs" with targetFolder "Logs" → "Logs/imgs"
 */
function migrateAttachmentsVaultRelative(): void {
  if (Zotero.Prefs.get(PREF_ATTACHMENTS_VAULT_RELATIVE, true)) return;

  const vaultPath = Zotero.Prefs.get(
    `${config.prefsPrefix}.obsidianVaultPath`,
    true,
  );

  // Only users with an existing Obsidian configuration had the old
  // notes-folder-relative semantic. Fresh users are already on the new
  // semantic (defaults were updated alongside this migration), so there's
  // nothing to rewrite — marking the migration done prevents silent mutation
  // of default prefs for non-Obsidian users.
  if (typeof vaultPath !== "string" || !vaultPath.trim()) {
    Zotero.Prefs.set(PREF_ATTACHMENTS_VAULT_RELATIVE, true, true);
    return;
  }

  const targetFolder = Zotero.Prefs.get(
    `${config.prefsPrefix}.obsidianTargetFolder`,
    true,
  );
  const attachments = Zotero.Prefs.get(
    `${config.prefsPrefix}.obsidianAttachmentsFolder`,
    true,
  );

  if (
    typeof targetFolder === "string" &&
    targetFolder.trim() &&
    typeof attachments === "string" &&
    attachments.trim()
  ) {
    // Only migrate if the attachments folder doesn't already start with the
    // target folder (avoid double-prefixing on re-run edge cases).
    const tf = targetFolder.trim();
    const af = attachments.trim();
    if (!af.startsWith(tf + "/") && !af.startsWith(tf + "\\")) {
      const migrated = joinLocalPath(tf, af);
      Zotero.Prefs.set(
        `${config.prefsPrefix}.obsidianAttachmentsFolder`,
        migrated,
        true,
      );
      appLogger.info(
        `LLM: Migrated attachments folder to vault-relative: "${af}" → "${migrated}"`,
      );
    }
  }

  Zotero.Prefs.set(PREF_ATTACHMENTS_VAULT_RELATIVE, true, true);
}

export function migrateClaudePermissionMode(): void {
  if (Zotero.Prefs.get(PREF_CLAUDE_PERMISSION_MODE_MIGRATION, true)) return;

  // Only an explicit legacy choice is carried over; without one the
  // shipped default applies.
  if (
    !hasUserPref(PREF_CLAUDE_PERMISSION_MODE) &&
    hasUserPref(PREF_LEGACY_AGENT_PERMISSION_MODE)
  ) {
    const legacyValue = Zotero.Prefs.get(
      PREF_LEGACY_AGENT_PERMISSION_MODE,
      true,
    );
    Zotero.Prefs.set(
      PREF_CLAUDE_PERMISSION_MODE,
      legacyValue === "yolo" ? "bypassPermissions" : "default",
      true,
    );
  }

  Zotero.Prefs.set(PREF_CLAUDE_PERMISSION_MODE_MIGRATION, true, true);
}

export function migrateOriginalAgentPermissionMode(): void {
  if (Zotero.Prefs.get(PREF_ORIGINAL_AGENT_PERMISSION_MODE_MIGRATION, true)) {
    return;
  }
  if (!hasUserPref(PREF_ORIGINAL_AGENT_PERMISSION_MODE)) {
    const legacyValue = hasUserPref(PREF_LEGACY_ORIGINAL_AGENT_PERMISSION_MODE)
      ? Zotero.Prefs.get(PREF_LEGACY_ORIGINAL_AGENT_PERMISSION_MODE, true)
      : undefined;
    const migrated =
      legacyValue === "safe" || legacyValue === "auto" || legacyValue === "yolo"
        ? legacyValue
        : "auto";
    Zotero.Prefs.set(PREF_ORIGINAL_AGENT_PERMISSION_MODE, migrated, true);
  }
  Zotero.Prefs.set(PREF_ORIGINAL_AGENT_PERMISSION_MODE_MIGRATION, true, true);
}

export function migrateCodexPermissionState(): void {
  if (Zotero.Prefs.get(PREF_CODEX_PERMISSION_STATE_MIGRATION, true)) return;

  if (!hasUserPref(PREF_CODEX_PERMISSION_STATE)) {
    if (hasUserPref(PREF_CODEX_APPROVALS_REVIEWER)) {
      const reviewer = Zotero.Prefs.get(PREF_CODEX_APPROVALS_REVIEWER, true);
      Zotero.Prefs.set(
        PREF_CODEX_PERMISSION_STATE,
        serializeCodexPermissionState(
          reviewer === "auto_review"
            ? CODEX_APPROVE_PERMISSION_STATE
            : CODEX_ASK_PERMISSION_STATE,
        ),
        true,
      );
    }
  }

  Zotero.Prefs.set(PREF_CODEX_PERMISSION_STATE_MIGRATION, true, true);
}

export function runStartupPreferenceMigrations(): void {
  migrateLegacyPrefs();
  migrateOriginalAgentPermissionMode();
  migrateClaudePermissionMode();
  migrateCodexPermissionState();
  migrateNickname();
  migrateAttachmentsVaultRelative();
}

/**
 * The "Custom System Prompt" preference became the memory file AGENTS.md.
 * Its text moves there once, only when AGENTS.md is still empty; the old
 * preference is left as it was and is no longer read. The marker is set only
 * after the file is safely written, so a failed write is retried next start.
 */
export async function migrateSystemPromptToAgentsFile(): Promise<void> {
  const { readAllMemoryFiles, readMemoryFile, writeMemoryFile } =
    await import("./memoryFiles");
  if (!Zotero.Prefs.get(PREF_SYSTEM_PROMPT_TO_AGENTS_FILE, true)) {
    const legacy = String(
      Zotero.Prefs.get(`${config.prefsPrefix}.systemPrompt`, true) || "",
    ).trim();
    try {
      if (legacy && !(await readMemoryFile("agents")).trim()) {
        await writeMemoryFile("agents", `${legacy}\n`, "user");
      }
      Zotero.Prefs.set(PREF_SYSTEM_PROMPT_TO_AGENTS_FILE, true, true);
    } catch (error) {
      appLogger.warn(
        `LLM: Could not move the custom system prompt to AGENTS.md: ${String(error)}`,
      );
    }
  }
  // Plain chat reads the memory text synchronously; load it once at start.
  await readAllMemoryFiles();
}

export async function runDeferredLegacyMigrations(): Promise<void> {
  await migrateSystemPromptToAgentsFile();
  await migrateMineruContentMdCleanup();
  // Run manifest build in background — non-blocking
  migrateMineruManifestBuild().catch(() => {});
}
