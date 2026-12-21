/**
 * The agy profile the plugin owns: where agy reads its config and keeps its
 * data when Zotero starts it.
 *
 * Why agy needs one. agy offers the model an MCP server's tools in two ways.
 * A server a client passes when it opens a session gets only the tools whose
 * definitions fit agy's tool budget; the rest are dropped without an error,
 * and the budget shrinks as the user installs agy plugins. A server listed
 * in agy's own `mcp_config.json` keeps every tool: the ones marked `eager`
 * are offered directly, and the model reaches the others through agy's
 * `call_mcp_tool`. So the Zotero server goes in a config file.
 *
 * That file carries the conversation's scope token, and agy reads it once at
 * start, so each conversation has its own config folder (a few KB) and its
 * own agy process. agy's data (its built-in files, session history, logs)
 * is shared by every conversation of the Zotero profile:
 *
 *   <runtime root>/antigravity-profile/
 *     data/                              agy's data folder (`--app-data-dir`)
 *     sessions/<name>/                   one per conversation (`--gemini-dir`)
 *       config/mcp_config.json
 *       config/skills.json               the user's own skills
 *
 * agy's sign-in comes from the system keychain, so it is the user's own.
 * The user's agy plugins, rules, and settings live in their own profile and
 * do not apply here, which is what keeps the tool budget the same for
 * everyone. The user's skills do apply: a skill adds no tool definition, so
 * `skills.json` points agy at the skills of the user's own profile
 * (`buildAgySkillsConfig`).
 */

import { getZoteroAgentRuntimeRootDir } from "../agent/skills/nativeSkillPaths";
import { readRuntimeEnvValue } from "../utils/childProcessEnvironment";
import { fnv1a32 } from "../utils/fnv1a";
import {
  ensureDir,
  readFileBytes,
  removePathQuietly,
  writeFileBytes,
} from "../utils/geckoFs";
import { joinLocalPath } from "../utils/localPath";
import { getRuntimePlatformInfo } from "../utils/runtimePlatform";

/**
 * The Zotero tools agy offers the model directly, most needed first. They
 * cover reading (paper_digest when a reader model is picked), search, paging
 * a long result, skills, document submission, citing, and note writing, and
 * fit agy's tool budget (well under the 58 KB a profile without plugins
 * has). Every other Zotero tool (including rarely used tools like `undo`)
 * stays reachable through agy's `call_mcp_tool`.
 */
export const ANTIGRAVITY_EAGER_ZOTERO_TOOL_NAMES = [
  "paper_read",
  // Offered only once a reader model is picked for Antigravity; then it is
  // how agy reads many papers, as Codex and Claude Code do.
  "paper_digest",
  "library_retrieve",
  "library_search",
  "library_read",
  "context_read",
  "load_skill",
  "submit_document",
  "read_attachment",
  "literature_search",
  "literature_read",
  "note_write",
  "library_cite",
] as const;

/** One HTTP MCP server for agy's `mcp_config.json`. */
export type AgyMcpServer = {
  name: string;
  url: string;
  headers: Record<string, string>;
  /** The tools agy offers the model directly; the rest load on demand. */
  eagerTools: readonly string[];
};

/**
 * The config folder of the user's own agy profile (`~/.gemini/config`), or
 * empty when the home folder is unknown.
 */
export function getUserAgyConfigDir(): string {
  const home =
    readRuntimeEnvValue("HOME") || readRuntimeEnvValue("USERPROFILE") || "";
  return home ? joinLocalPath(home, ".gemini", "config") : "";
}

/**
 * The content of agy's `skills.json` that gives a plugin profile the skills
 * of the user's own profile: the `skills/` folder agy scans there, and the
 * folders the user's own `skills.json` declares. agy skips a path that does
 * not exist. agy does not resolve the relative paths of an inherited
 * `skills.json`, so only its absolute ones apply.
 */
export function buildAgySkillsConfig(userConfigDir: string): {
  inherits: { path: string }[];
  entries: { path: string }[];
} {
  return {
    inherits: [{ path: joinLocalPath(userConfigDir, "skills.json") }],
    entries: [{ path: joinLocalPath(userConfigDir, "skills") }],
  };
}

/** What an agy process needs to run on a profile folder. */
export type AgyProfile = {
  /** The folder agy reads its config from (`--gemini-dir`). */
  configDir: string;
  /** agy's data folder, as a path relative to `configDir`. */
  dataDirFromConfigDir: string;
  /** agy's data folder. */
  dataDir: string;
  /** Names the config's content; agy reads it once, at start. */
  configSignature: string;
};

const PROFILE_FOLDER = "antigravity-profile";
/** agy's data folder, shared by every conversation of the Zotero profile. */
const DATA_FOLDER = "data";
const SESSIONS_FOLDER = "sessions";
/** The config folder of an agy that serves no conversation (the pickers). */
const NO_CONVERSATION_NAME = "no-conversation";
/**
 * The paper reader's agy: its config (no MCP server, so no Zotero tools) and
 * its own data folder, so its one-shot sessions never mix with the
 * conversations' (`prepareAgyReaderProfile`).
 */
const READER_NAME = "reader";
const READER_DATA_FOLDER = "reader-data";

/** The folder every agy of the plugin runs in. */
export function getAntigravityRuntimeCwd(): string {
  return joinLocalPath(getZoteroAgentRuntimeRootDir(), "antigravity");
}

export function getAgyProfileRootDir(): string {
  return joinLocalPath(getZoteroAgentRuntimeRootDir(), PROFILE_FOLDER);
}

function configDirName(conversationKey: number | undefined): string {
  return conversationKey && Number.isFinite(conversationKey)
    ? `conversation-${Math.floor(conversationKey)}`
    : NO_CONVERSATION_NAME;
}

export function getAgyConfigDir(conversationKey?: number): string {
  return joinLocalPath(
    getAgyProfileRootDir(),
    SESSIONS_FOLDER,
    configDirName(conversationKey),
  );
}

/** The content of agy's `mcp_config.json` for these servers. */
export function buildAgyMcpConfig(servers: readonly AgyMcpServer[]): {
  mcpServers: Record<string, unknown>;
} {
  return {
    mcpServers: Object.fromEntries(
      servers.map((server) => [
        server.name,
        {
          url: server.url,
          headers: server.headers,
          tools: Object.fromEntries(
            server.eagerTools.map((tool) => [tool, { eager: true }]),
          ),
        },
      ]),
    ),
  };
}

/**
 * Writes the config for a conversation's agy (or, without a conversation,
 * for an agy that only lists models and commands) and returns its profile.
 * The file is rewritten only when its content changes.
 */
export async function prepareAgyProfile(params: {
  conversationKey?: number;
  servers: readonly AgyMcpServer[];
}): Promise<AgyProfile> {
  return writeAgyProfile({
    configDir: getAgyConfigDir(params.conversationKey),
    dataFolder: DATA_FOLDER,
    servers: params.servers,
    userConfigDir: getUserAgyConfigDir(),
  });
}

/**
 * Removes the config folder written for a conversation's agy. A temporary
 * side chat leaves none behind when it closes or moves to another key.
 */
export async function removeAgyConversationProfile(
  conversationKey: number,
): Promise<void> {
  if (!Number.isFinite(conversationKey) || conversationKey <= 0) return;
  await removePathQuietly(getAgyConfigDir(conversationKey));
}

/** Whether this Zotero session already cleared the reader's data folder. */
let readerDataCleared = false;

/**
 * The profile of the agy that reads papers for the host: no MCP server, and
 * a data folder of its own, cleared the first time a Zotero session uses it
 * so the reader's sessions do not pile up. agy's sign-in comes from the
 * keychain, so the reader is the user's own agy all the same.
 */
export async function prepareAgyReaderProfile(): Promise<AgyProfile> {
  if (!readerDataCleared) {
    readerDataCleared = true;
    await removePathQuietly(
      joinLocalPath(getAgyProfileRootDir(), READER_DATA_FOLDER),
    );
  }
  return writeAgyProfile({
    configDir: joinLocalPath(
      getAgyProfileRootDir(),
      SESSIONS_FOLDER,
      READER_NAME,
    ),
    dataFolder: READER_DATA_FOLDER,
    servers: [],
    // The reader only reads the text it is given; it needs no skill.
    userConfigDir: "",
  });
}

async function writeAgyProfile(params: {
  configDir: string;
  dataFolder: string;
  servers: readonly AgyMcpServer[];
  /** The user's own agy config folder whose skills apply; empty for none. */
  userConfigDir: string;
}): Promise<AgyProfile> {
  const { configDir } = params;
  const dataDir = joinLocalPath(getAgyProfileRootDir(), params.dataFolder);
  // agy reads `<gemini dir>/config/mcp_config.json` and `skills.json`.
  const agyConfigDir = joinLocalPath(configDir, "config");
  const mcpText = `${JSON.stringify(buildAgyMcpConfig(params.servers), null, 2)}\n`;
  const skillsFile = joinLocalPath(agyConfigDir, "skills.json");
  await ensureDir(agyConfigDir);
  await ensureDir(dataDir);
  await writeConfigFile(
    joinLocalPath(agyConfigDir, "mcp_config.json"),
    mcpText,
  );
  let skillsText = "";
  if (params.userConfigDir) {
    skillsText = `${JSON.stringify(buildAgySkillsConfig(params.userConfigDir), null, 2)}\n`;
    await writeConfigFile(skillsFile, skillsText);
  } else {
    await removePathQuietly(skillsFile);
  }
  const separator =
    getRuntimePlatformInfo().platform === "windows" ? "\\" : "/";
  return {
    configDir,
    // agy takes its data folder only as a path relative to the config one.
    dataDirFromConfigDir: ["..", "..", params.dataFolder].join(separator),
    dataDir,
    configSignature: fnv1a32(mcpText + skillsText),
  };
}

/** Writes an agy config file, only when its content changes. */
async function writeConfigFile(path: string, text: string): Promise<void> {
  const existing = await readFileBytes(path);
  if (existing && new TextDecoder().decode(existing) === text) return;
  const written = await writeFileBytes(path, new TextEncoder().encode(text), {
    atomic: true,
  });
  if (!written) {
    throw new Error(`Could not write the Antigravity config: ${path}`);
  }
}
