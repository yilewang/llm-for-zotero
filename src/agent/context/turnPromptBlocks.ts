/**
 * The single list of what a turn tells the model, and each runtime's
 * decision about every item on it.
 *
 * The plugin's own agent (messageBuilder.ts) is the reference: every prompt
 * section and turn block it sends carries one of the ids below. Claude Code,
 * Antigravity and Codex each fill in a delivery table over the same ids, so
 * a new block fails to compile until every runtime decides about it.
 *
 * The table is not documentation only. `renderRuntimePromptBlocks` renders
 * exactly the blocks a runtime marks `send`, grouped by where the runtime
 * puts them, so what the table says and what the runtime sends cannot drift
 * apart. A runtime's transport decides only where "standing" and "turn"
 * text go (Claude's system-prompt append, agy's session `_meta`, the Codex
 * turn's user message).
 *
 * Kinds of decision:
 * - `send`: the shared renderer below produces the text; `placement` says
 *   whether it is standing (instructions the runtime keeps for the session)
 *   or turn (sent with each turn). A block that can change between turns
 *   must be "turn" for a runtime whose standing text is fixed at session
 *   start (Antigravity: agy stacks re-sent instructions instead of replacing
 *   them, probed on agy 1.5.17).
 * - `transport`: the runtime's own transport carries it (images as content
 *   blocks, history as the runtime's session); `how` names where.
 * - `replaced`: the runtime gets the same effect another way; `by` names it.
 * - `notApplicable`: the block has no meaning for the runtime.
 */

import type { AgentRuntimeRequest } from "../types";
import type { RuntimeConversationSystem } from "../../core/conversations/conversationSystems";
import { assertNeverConversationSystem } from "../../core/conversations/conversationSystems";
import { AGENT_PERSONA_INSTRUCTIONS } from "../model/agentPersona";
import { buildSkillInventory, getAllSkills } from "../skills";
import type { AgentSkill } from "../skills";
import { getSkillCustomizationNotice } from "../skills/managedBlock";
import { SKILL_SCOPE_GUARD } from "../skills/scopeGuard";
import { skillBodyForRuntime } from "../skills/runtimeSections";
import { buildEphemeralBackgroundContextBlock } from "../../shared/ephemeralBackgroundContext";
import { listOpenSideChats } from "../../shared/sideChatSources";
import { PAST_CHAT_READ_TOOL_NAME } from "../../services/pastConversations/pastConversationText";
import { renderToolGuidanceLines } from "../tools/guidance";
import { buildNotesDirectoryConfigSection } from "../../utils/notesDirectoryConfig";
import { RAW_PDF_TRANSPORT_POLICY_BLOCK } from "./rawPdfTransportPolicy";
import { buildVisibleTurnContextBlock } from "./turnContextEnvelope";
import { renderTurnPaperFilesBlock } from "./turnPaperFiles";
import { renderTurnMaterialForModel } from "./turnMaterial";
import { isSinglePaperConversation } from "./requestTurnPaperScope";
import { COLLECTION_SCOPE_RULES, TAG_SCOPE_RULES } from "./resourceContextPlan";

// ---------------------------------------------------------------------------
// Block ids
// ---------------------------------------------------------------------------

/**
 * Blocks the shared renderer below can produce as text. The order is the
 * order a runtime's standing and turn text list them in.
 */
export const TEXT_PROMPT_BLOCK_IDS = [
  // Standing instructions.
  "persona",
  "zoteroAccess",
  "searchRoutes",
  "longToolResults",
  "directAgentWorkflow",
  "noteWriteRule",
  "notesFolder",
  "agentFiles",
  "rawPdfPolicy",
  "skillInventory",
  "runtimePlatform",
  "modelLimitations",
  // The user's own files (AGENTS.md, memory) come last: the prompt cache
  // reuses the longest unchanged prefix, so an edit to them must not change
  // the shared instructions above, which every chat repeats.
  "customInstructions",
  "userMemory",
  // Per-turn context.
  "sideChatBackground",
  "libraryOverview",
  "visibleTurnContext",
  "paperFiles",
  "executionCheckpoint",
  "turnMaterial",
  "scopeRules",
  "attachmentsNotice",
  "priorReads",
  "coverage",
  "earlierSources",
  "clarifications",
  "openSideChats",
  "permissionMode",
  "singlePaperHint",
  "workingDirectory",
  "toolGuidance",
  "activeSkills",
] as const;

/**
 * Blocks that are not text from this module: native builds them from its
 * own state (caches, ledgers, the transcript), and an external runtime's
 * transport carries them or replaces them.
 */
export const TRANSPORT_PROMPT_BLOCK_IDS = [
  "paperContext",
  "stableResources",
  "continuityNotes",
  "history",
  "pastChats",
  "userRequest",
  "images",
  "pdfFiles",
] as const;

export type TextPromptBlockId = (typeof TEXT_PROMPT_BLOCK_IDS)[number];
export type TransportPromptBlockId =
  (typeof TRANSPORT_PROMPT_BLOCK_IDS)[number];
export type TurnPromptBlockId = TextPromptBlockId | TransportPromptBlockId;

// ---------------------------------------------------------------------------
// Delivery tables
// ---------------------------------------------------------------------------

export type BlockPlacement = "standing" | "turn";

export type SendDelivery = { kind: "send"; placement: BlockPlacement };
export type TransportDelivery = { kind: "transport"; how: string };
export type ReplacedDelivery = { kind: "replaced"; by: string };
export type NotApplicableDelivery = { kind: "notApplicable"; reason: string };

/** A text block may be sent; a transport block may only be carried. */
type DeliveryFor<Id extends TurnPromptBlockId> = Id extends TextPromptBlockId
  ? SendDelivery | ReplacedDelivery | NotApplicableDelivery
  : TransportDelivery | ReplacedDelivery | NotApplicableDelivery;

export type RuntimePromptDeliveryTable = {
  readonly [Id in TurnPromptBlockId]: DeliveryFor<Id>;
};

const standing: SendDelivery = { kind: "send", placement: "standing" };
const turn: SendDelivery = { kind: "send", placement: "turn" };

/** The original agent's own loop state; no external runtime has it (D2). */
const RUNTIME_SESSION_MEMORY =
  "the runtime's own session memory and the review_coverage MCP tool";

const CLAUDE_CODE_DELIVERY: RuntimePromptDeliveryTable = {
  customInstructions: standing,
  // Fixed for the conversation (memoryForConversation), so the standing
  // text and the hot query stay the same from turn to turn.
  userMemory: standing,
  persona: standing,
  zoteroAccess: standing,
  searchRoutes: standing,
  longToolResults: {
    kind: "notApplicable",
    reason: "Claude Code shows the model a tool result whole",
  },
  directAgentWorkflow: {
    kind: "replaced",
    by: "Claude Code's own agent loop; the Zotero MCP tool descriptions carry their rules",
  },
  noteWriteRule: standing,
  notesFolder: standing,
  agentFiles: standing,
  rawPdfPolicy: standing,
  skillInventory: standing,
  runtimePlatform: {
    kind: "replaced",
    by: "Claude Code's own environment description",
  },
  modelLimitations: {
    kind: "notApplicable",
    reason: "Claude models read images",
  },
  libraryOverview: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  visibleTurnContext: turn,
  paperFiles: turn,
  executionCheckpoint: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  turnMaterial: turn,
  scopeRules: turn,
  attachmentsNotice: {
    kind: "replaced",
    by: "the bridge's attachment path list (buildPromptText)",
  },
  priorReads: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  coverage: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  earlierSources: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  clarifications: turn,
  openSideChats: turn,
  permissionMode: {
    kind: "replaced",
    by: "Claude Code's own permission mode (the panel's permission chip)",
  },
  singlePaperHint: turn,
  workingDirectory: {
    kind: "replaced",
    by: "Claude Code's own working directory",
  },
  toolGuidance: turn,
  // The skills the user picked from the slash menu; the model loads any
  // other skill from the inventory with load_skill.
  activeSkills: turn,
  paperContext: {
    kind: "transport",
    how: "prepareSinglePaperExternalContext on a fresh single-paper session; paper_read over Zotero MCP otherwise",
  },
  stableResources: {
    kind: "replaced",
    by: "visibleTurnContext and scopeRules, rendered for each turn",
  },
  // The main chat so far changes between a side chat's turns.
  sideChatBackground: turn,
  continuityNotes: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  history: {
    kind: "transport",
    how: "the Claude session (resume), or the bridge's fallback history (runtimeHistory.ts)",
  },
  pastChats: {
    kind: "transport",
    how: "buildExternalRuntimeUserText, before the user's words",
  },
  userRequest: { kind: "transport", how: "the bridge's userText" },
  images: { kind: "transport", how: "runtimeRequest.screenshots" },
  pdfFiles: {
    kind: "transport",
    how: "runtimeRequest.localDocuments and attachment paths",
  },
};

const ANTIGRAVITY_DELIVERY: RuntimePromptDeliveryTable = {
  // agy keeps standing text from session start only, so conversation-level
  // instructions (persona, Zotero access/routes, note/file rules, skill
  // inventory, AGENTS.md, and user memory) go once in the session's system
  // prompt instead of piling duplicate copies into every turn's history and
  // defeating prompt caching. Only genuinely per-turn state (such as raw-PDF
  // mode, turn context, and selected material) goes with each turn.
  customInstructions: standing,
  userMemory: standing,
  persona: standing,
  zoteroAccess: standing,
  searchRoutes: standing,
  longToolResults: standing,
  directAgentWorkflow: {
    kind: "replaced",
    by: "agy's own agent loop; the Zotero MCP tool descriptions carry their rules",
  },
  noteWriteRule: standing,
  notesFolder: standing,
  agentFiles: standing,
  // Empty on normal turns; stays per-turn so attaching a raw PDF mid-chat
  // still delivers the raw-PDF policy on an existing session.
  rawPdfPolicy: turn,
  skillInventory: standing,
  runtimePlatform: {
    kind: "replaced",
    by: "agy's own environment description",
  },
  modelLimitations: {
    kind: "notApplicable",
    reason: "agy's models read images",
  },
  libraryOverview: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  visibleTurnContext: turn,
  paperFiles: turn,
  executionCheckpoint: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  turnMaterial: turn,
  scopeRules: turn,
  attachmentsNotice: {
    kind: "replaced",
    by: "resource_link blocks for the attached files (promptInput.ts)",
  },
  priorReads: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  coverage: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  earlierSources: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  clarifications: turn,
  openSideChats: turn,
  permissionMode: {
    kind: "replaced",
    by: "the agy session mode (the panel's permission chip)",
  },
  singlePaperHint: turn,
  workingDirectory: {
    kind: "replaced",
    by: "agy's own working directory",
  },
  toolGuidance: turn,
  // The skills the user picked from the slash menu; the model loads any
  // other skill from the inventory with load_skill.
  activeSkills: turn,
  paperContext: {
    kind: "transport",
    how: "prepareSinglePaperExternalContext on a fresh single-paper session; paper_read over Zotero MCP otherwise",
  },
  stableResources: {
    kind: "replaced",
    by: "visibleTurnContext and scopeRules, rendered for each turn",
  },
  // The main chat so far changes between a side chat's turns.
  sideChatBackground: turn,
  continuityNotes: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  history: {
    kind: "transport",
    how: "the agy session (load or resume); a new session gets the chat history before its first turn (runtimeHistory.ts)",
  },
  pastChats: {
    kind: "transport",
    how: "buildExternalRuntimeUserText, before the user's words",
  },
  userRequest: { kind: "transport", how: "the prompt's last text" },
  images: { kind: "transport", how: "ACP image blocks (promptInput.ts)" },
  pdfFiles: {
    kind: "transport",
    how: "resource_link blocks and local PDF paths (promptInput.ts)",
  },
};

/** Codex's standing text is its environment manifest (nativeClient.ts). */
const CODEX_MANIFEST =
  "the Codex Zotero environment manifest (buildZoteroEnvironmentManifest)";

const CODEX_DELIVERY: RuntimePromptDeliveryTable = {
  customInstructions: {
    kind: "replaced",
    by: "the panel's system message, sent as developer instructions",
  },
  userMemory: {
    kind: "replaced",
    by: "the panel's system message (getApiConfig), sent as developer instructions",
  },
  persona: { kind: "replaced", by: CODEX_MANIFEST },
  // The manifest describes the tools; with them off, this says so.
  zoteroAccess: turn,
  searchRoutes: { kind: "replaced", by: CODEX_MANIFEST },
  longToolResults: {
    kind: "notApplicable",
    reason: "Codex shows the model a tool result whole",
  },
  directAgentWorkflow: {
    kind: "replaced",
    by: "Codex's own agent loop; the Zotero MCP tool descriptions carry their rules",
  },
  noteWriteRule: { kind: "replaced", by: CODEX_MANIFEST },
  notesFolder: { kind: "replaced", by: CODEX_MANIFEST },
  agentFiles: { kind: "replaced", by: CODEX_MANIFEST },
  rawPdfPolicy: { kind: "replaced", by: CODEX_MANIFEST },
  skillInventory: {
    kind: "replaced",
    by: "Codex's native skills (skills/list over the projected skill copies)",
  },
  runtimePlatform: {
    kind: "replaced",
    by: "Codex's own environment description",
  },
  modelLimitations: {
    kind: "notApplicable",
    reason: "Codex models read images",
  },
  libraryOverview: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  visibleTurnContext: turn,
  paperFiles: turn,
  executionCheckpoint: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  turnMaterial: turn,
  scopeRules: turn,
  attachmentsNotice: {
    kind: "replaced",
    by: "the attached files' text, inlined after the user's words",
  },
  priorReads: {
    kind: "replaced",
    by: "the Codex context ledger (nativeContextLedger.ts)",
  },
  coverage: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  earlierSources: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  clarifications: turn,
  openSideChats: turn,
  permissionMode: {
    kind: "replaced",
    by: "the Codex thread's permission profile (the panel's permission chip)",
  },
  singlePaperHint: turn,
  workingDirectory: {
    kind: "replaced",
    by: "Codex's own working directory",
  },
  toolGuidance: turn,
  activeSkills: {
    kind: "replaced",
    by: "Codex native skill inputs, or the manifest's skill block",
  },
  paperContext: {
    kind: "transport",
    how: "prepareSinglePaperExternalContext on a fresh single-paper session; paper_read over Zotero MCP otherwise",
  },
  stableResources: {
    kind: "replaced",
    by: "visibleTurnContext and scopeRules, rendered for each turn",
  },
  sideChatBackground: {
    kind: "replaced",
    by: "the panel's system message, sent as developer instructions",
  },
  continuityNotes: { kind: "replaced", by: RUNTIME_SESSION_MEMORY },
  history: {
    kind: "transport",
    how: "the Codex thread (resume), or injected history items",
  },
  pastChats: {
    kind: "transport",
    how: "attachedPastChatText, a turn input of its own",
  },
  userRequest: { kind: "transport", how: "the turn's latest user message" },
  images: { kind: "transport", how: "image parts of the latest user message" },
  pdfFiles: {
    kind: "transport",
    how: "local PDF paths read with Codex's own file tools",
  },
};

export const RUNTIME_PROMPT_DELIVERY: Readonly<
  Record<RuntimeConversationSystem, RuntimePromptDeliveryTable>
> = {
  claude_code: CLAUDE_CODE_DELIVERY,
  codex: CODEX_DELIVERY,
  antigravity: ANTIGRAVITY_DELIVERY,
};

// ---------------------------------------------------------------------------
// Shared renderers (also used by the original agent)
// ---------------------------------------------------------------------------

/** The installed skills the model may load, as the original agent lists them. */
export function renderSkillInventoryBlock(
  request: AgentRuntimeRequest,
): string {
  return `Installed skill inventory (workflow playbooks for multi-step tasks: notes, comparisons, reviews, imports, figure work; ordinary paper questions need no skill. When one matches and its guidance is not already active, call load_skill with its id): ${JSON.stringify(
    // Manual skills apply only when the user selects them.
    buildSkillInventory(getAllSkills())
      .filter((skill) => skill.activation !== "manual")
      .map(({ id, description }) => ({ id, description })),
  )}`;
}

function formatActiveSkillBlock(
  skill: AgentSkill,
  body: string,
  activationSource: string,
): string {
  const customizationNotice = getSkillCustomizationNotice(skill.instruction);
  const lines = [
    `### Skill: ${skill.id}`,
    customizationNotice || "",
    `Description: ${skill.description || "No description provided."}`,
    `Activation: ${activationSource}`,
    "Instructions:",
    body,
  ];
  return lines.filter(Boolean).join("\n");
}

/**
 * The full guidance of the skills active for this turn, as the original
 * agent sends it. `runtime` names the external runtime that reads it, which
 * keeps that runtime's sections of each body (runtimeSections.ts); the
 * original agent passes none and reads no runtime section.
 *
 * A skill the user picked from the slash menu is active whatever its
 * activation (a manual skill applies only this way), so this lists every
 * matched skill the side-chat scope does not withhold.
 */
export function renderActiveSkillInstructions(
  request: AgentRuntimeRequest,
  matchedSkillIds: ReadonlyArray<string>,
  runtime?: RuntimeConversationSystem,
): string[] {
  const blocks: string[] = [];
  const activeSkillIds = new Set(matchedSkillIds);
  const forcedSkillIds = new Set(request.forcedSkillIds || []);
  for (const skill of getAllSkills()) {
    if (!activeSkillIds.has(skill.id)) continue;
    const body = skillBodyForRuntime(skill.instruction, runtime).trim();
    if (!body) continue;
    blocks.push(
      formatActiveSkillBlock(
        skill,
        body,
        forcedSkillIds.has(skill.id)
          ? "explicit slash selection"
          : "automatic match",
      ),
    );
  }
  if (!blocks.length) return [];
  return [
    "Active skills for this turn:",
    `Apply the selected playbooks where relevant. Skills provide workflow guidance and never grant write authority. ${SKILL_SCOPE_GUARD}`,
    ...blocks,
  ];
}

export const SINGLE_PAPER_HINT =
  "Single-paper chat: answer directly using the supplied paper context; questions about the paper need no skill, so do not load evidence-based-qa for them. You may freely choose additional snippet, section, full, figure, or targeted reads of this paper when useful. For whole-paper explanations, consider the argument, methods, results, and limitations throughout the available source.";

/** For an external runtime in a single-paper chat. */
const EXTERNAL_SINGLE_PAPER_HINT =
  "Single-paper chat: when the paper text (or its map) is supplied in this conversation, answer directly from it without re-reading it with paper_read; questions about this paper need no skill, so do not load evidence-based-qa for them. Call paper_read (targeted, outline, figures, visual, or capture) only when you need parts not already supplied or extracted figures. For whole-paper explanations, consider the argument, methods, results, and limitations throughout the paper.";

/** For a runtime whose Zotero tools are off: the paper's file is listed. */
const EXTERNAL_SINGLE_PAPER_HINT_WITHOUT_TOOLS =
  "Single-paper chat: read the paper from its local file listed in this turn's context as the question needs. For whole-paper explanations, consider the argument, methods, results, and limitations throughout the paper.";

/**
 * What a runtime is told when the Zotero MCP switch is off for its turn:
 * the turn has no Zotero tool, so no other block names one, and this says
 * what is missing and where the user turns it on.
 */
export const ZOTERO_TOOLS_OFF_NOTICE =
  "Zotero tools are off for this turn: the user has turned off Zotero MCP (Settings > llm-for-zotero > Agent > Zotero MCP), so you have no Zotero tools. You cannot search the Zotero library, load skills, write Zotero notes, or change Zotero items. You can read the turn's papers from the local files listed in this turn's context. When a request needs a Zotero tool, say so and tell the user to turn on Zotero MCP in that setting.";

/**
 * One line that tells the model a side chat is open beside this chat and how
 * to read it. The side chat's text is not sent: the model opens it with
 * past_chat_read when the user refers to it. Without this line a model has
 * no way to know the side chat exists, and answers from whatever else it
 * remembers. "" when no side chat with a finished turn is open.
 */
export function renderOpenSideChatsBlock(
  request: Pick<AgentRuntimeRequest, "conversationKey">,
): string {
  const open = (listOpenSideChats(request.conversationKey) || []).filter(
    (chat) => chat.messages.length > 0,
  );
  if (!open.length) return "";
  const subject =
    open.length === 1
      ? "A temporary side chat is open beside this chat"
      : `${open.length} temporary side chats are open beside this chat`;
  return `${subject}; ${open.length === 1 ? "it is" : "they are"} not part of this conversation. When the user refers to ${open.length === 1 ? "the side chat" : "a side chat"}, read it with ${PAST_CHAT_READ_TOOL_NAME}({ chat: "sidechat" }) before answering; do not answer about it from memory.`;
}

export function renderClarificationsBlock(
  request: Pick<AgentRuntimeRequest, "clarificationHistory">,
): string {
  if (!request.clarificationHistory?.length) return "";
  return [
    "Clarifications supplied for this request:",
    ...request.clarificationHistory.map(
      (entry) => `- ${entry.question}: ${entry.answer}`,
    ),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Runtime-specific text for shared blocks
// ---------------------------------------------------------------------------

/**
 * The Claude Code bridge's map from the search-routing source families
 * (SEARCH_ROUTING_CONTRACT) to its own tools: the Zotero MCP tools for the
 * turn's papers, the library and scholarly sources, and Claude Code's
 * WebSearch and WebFetch for the web (user decision 2a, 2026-10-20). The
 * bridge allows WebFetch and WebSearch by default (start-bridge-server.ts
 * --default-allowed-tools), but extra bridge arguments, the user's Claude
 * settings or the model provider can remove them, so the line says "when
 * available". Native web search has no tool description that carries the
 * query-language rule, so the line states it.
 */
export const CLAUDE_BRIDGE_SEARCH_TOOL_ROUTES =
  "Search tools: the Zotero MCP tools, when listed, read the turn's papers (paper_read), search the library (library_retrieve, library_search) search scholarly sources (literature_search) and read a found paper's abstract and open-access text (literature_read); Claude Code's WebSearch and WebFetch search and read the web when available. Write web search queries in the user's language by default.";

/** Claude Code's web tools, for a turn whose Zotero tools are off. */
const CLAUDE_BRIDGE_WEB_SEARCH_ROUTES =
  "Search tools: Claude Code's WebSearch and WebFetch search and read the web when available. Write web search queries in the user's language by default.";

const ANTIGRAVITY_SEARCH_ROUTES =
  "Search tools: the Zotero MCP tools read the turn's papers (paper_read), search the library (library_retrieve, library_search), search scholarly sources (literature_search), and read a found paper's abstract and open-access text (literature_read). Write web search queries in the user's language by default.";

/**
 * agy shows its model a tool result whole only up to about 10 KB. A longer
 * one arrives with its middle removed and a note naming the file that holds
 * all of it, and the model answers from the shortened result unless it is
 * told to open that file (probed on agy 1.5.17: a summary used a fifth of a
 * 40 KB result without this instruction, and all of it with).
 */
const ANTIGRAVITY_LONG_RESULT_RULE =
  "A tool result longer than about 10 KB reaches you with its middle removed and a note naming the file that holds the full output. Whenever a result carries that note, read the whole file it names before you answer; never answer from a shortened result.";

function renderZoteroAccess(
  system: RuntimeConversationSystem,
  rawPdfMode: boolean,
  zoteroTools: boolean,
): string {
  if (!zoteroTools) return ZOTERO_TOOLS_OFF_NOTICE;
  switch (system) {
    case "claude_code":
      return rawPdfMode
        ? "Claude Code receives Zotero MCP access for metadata and write operations. For raw-PDF identities, use the exact current-turn local paths instead of Zotero paper-content retrieval."
        : "Claude Code receives Zotero access through the scoped MCP tools for this turn. When those tools are available, use library_search, library_retrieve, library_read, and paper_read for Zotero library or paper-content questions before relying on filesystem exploration or conversation-visible snippets. Use zotero_script for Zotero-native API inspection or scripted library operations only when the semantic Zotero tools cannot cover the request.";
    case "antigravity":
      return rawPdfMode
        ? "You receive Zotero MCP access for metadata and write operations. For raw-PDF identities, use the exact current-turn local paths instead of Zotero paper-content retrieval."
        : "You receive Zotero access through the scoped Zotero MCP tools. Use library_search, library_retrieve, library_read, and paper_read for Zotero library or paper-content questions before relying on filesystem exploration or conversation-visible snippets.";
    case "codex":
      return "";
    default:
      return assertNeverConversationSystem(system);
  }
}

function renderSearchRoutes(
  system: RuntimeConversationSystem,
  zoteroTools: boolean,
): string {
  switch (system) {
    case "claude_code":
      return zoteroTools
        ? CLAUDE_BRIDGE_SEARCH_TOOL_ROUTES
        : CLAUDE_BRIDGE_WEB_SEARCH_ROUTES;
    case "antigravity":
      return zoteroTools ? ANTIGRAVITY_SEARCH_ROUTES : "";
    case "codex":
      return "";
    default:
      return assertNeverConversationSystem(system);
  }
}

function renderNoteWriteRule(system: RuntimeConversationSystem): string {
  switch (system) {
    case "claude_code":
      // Unconditional on purpose: where notes belong is a property of
      // Zotero, not of whether this user happens to have configured a notes
      // directory. The directory block only carves out the file writes that
      // are not notes.
      return "A note you are asked to write is a Zotero note: use the Zotero note_write tool, not Claude Code's Write tool. note_write is the only note path Zotero can authorize, journal, and verify against the saved note, so a note written straight to disk leaves the host with no record of what changed.";
    case "antigravity":
      return "A note you are asked to write is a Zotero note: use the Zotero note_write tool, not a file-writing tool. note_write is the only note path Zotero can authorize, journal, and verify against the saved note.";
    case "codex":
      return "";
    default:
      return assertNeverConversationSystem(system);
  }
}

function renderNotesFolder(
  system: RuntimeConversationSystem,
  zoteroTools: boolean,
): string {
  const configSection = buildNotesDirectoryConfigSection().trim();
  if (!configSection) return "";
  const rediscoverTools =
    system === "claude_code"
      ? "Bash, Glob, Find, LS, or Read"
      : "shell commands or file-listing and file-reading tools";
  const heading =
    system === "claude_code"
      ? "Claude Code note-directory rules:"
      : "Note-directory rules:";
  return [
    configSection,
    heading,
    `- The notes directory is already configured by the user. Do not use ${rediscoverTools} to rediscover the vault path, inspect likely note folders, or probe write access when this section is present.`,
    "- When the user asks to save a file-based note into the configured notes directory, use the configured Default target path unless the user explicitly names a different folder or absolute path.",
    "- Do not create a Papers, papers, Notes, or other alternate subfolder unless the user explicitly requested that exact folder.",
    // The file_io route is a Zotero tool.
    ...(zoteroTools
      ? [
          `- For a requested file-based note, finalize it with submit_document and call the Zotero MCP file_io tool with its documentId, exact visibleMarkdown, and a \`.md\` path under the configured Default target path. file_io exports and verifies the complete figure bundle without ${system === "claude_code" ? "native shell or Write access" : "native shell or file-writing access"}.`,
        ]
      : []),
  ].join("\n");
}

/**
 * The selected collection and tag scopes' rules for a runtime reached over
 * Zotero MCP. The original agent's own rules (resourceContextPlan.ts) also
 * declare digest parts with task_update, which MCP does not list, so those
 * stay out.
 */
function renderExternalScopeRules(request: AgentRuntimeRequest): string {
  const { collections, tags } = request.turnPaperScope;
  if (!collections.length && !tags.length) return "";
  return [
    'The turn includes selected collection or tag scopes: resolve phrases like "this folder", "this collection", "inside this folder", and "this tag" against them. Do not ask the user which folder or tag they mean unless several selected scopes make the reference genuinely ambiguous.',
    ...(collections.length ? COLLECTION_SCOPE_RULES : []),
    ...(tags.length ? TAG_SCOPE_RULES : []),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Rendering for one runtime
// ---------------------------------------------------------------------------

export type RuntimePromptInput = {
  request: AgentRuntimeRequest;
  /** The turn reads local PDFs directly and has no paper_read. */
  rawPdfMode: boolean;
  /** Where saved files go (buildAgentFilesInstructionForScope); "" for none. */
  agentFilesInstruction: string;
  /**
   * The turn has the Zotero MCP tools. When the user's Zotero MCP switch is
   * off it has none, and no block may name one.
   */
  zoteroTools: boolean;
  /**
   * The Zotero MCP tools' guidance that matches this turn, for the tools
   * whose catalog description does not already carry it
   * (collectZoteroMcpTurnToolGuidance).
   */
  toolGuidance: readonly string[];
};

export type RenderedRuntimePrompt = {
  /** Instructions the runtime keeps for its session. */
  standing: string;
  /** Context sent with this turn, before the user's words. */
  turn: string;
};

type BlockRenderer = (
  system: RuntimeConversationSystem,
  input: RuntimePromptInput,
) => string;

const unrendered: BlockRenderer = () => "";

/**
 * One renderer per text block. A block whose meaning belongs to the
 * original agent's own loop renders nothing here: no runtime marks it
 * `send` (asserted by the parity test).
 */
const TEXT_BLOCK_RENDERERS: Readonly<Record<TextPromptBlockId, BlockRenderer>> =
  {
    customInstructions: (_system, { request }) =>
      (request.systemPrompt || "").trim(),
    userMemory: (_system, { request }) => (request.userMemory || "").trim(),
    persona: () =>
      [
        "## Original agent-mode Zotero behavior",
        ...AGENT_PERSONA_INSTRUCTIONS,
      ].join("\n\n"),
    zoteroAccess: (system, { rawPdfMode, zoteroTools }) =>
      renderZoteroAccess(system, rawPdfMode, zoteroTools),
    searchRoutes: (system, { zoteroTools }) =>
      renderSearchRoutes(system, zoteroTools),
    longToolResults: (system) =>
      system === "antigravity" ? ANTIGRAVITY_LONG_RESULT_RULE : "",
    directAgentWorkflow: unrendered,
    noteWriteRule: (system, { zoteroTools }) =>
      zoteroTools ? renderNoteWriteRule(system) : "",
    notesFolder: (system, { zoteroTools }) =>
      renderNotesFolder(system, zoteroTools),
    // A raw-PDF turn reads only the given PDFs and saves no files.
    agentFiles: (_system, { rawPdfMode, agentFilesInstruction }) =>
      rawPdfMode ? "" : agentFilesInstruction,
    rawPdfPolicy: (_system, { rawPdfMode }) =>
      rawPdfMode ? RAW_PDF_TRANSPORT_POLICY_BLOCK : "",
    // Skills are loaded with load_skill, a Zotero tool.
    skillInventory: (_system, { request, zoteroTools }) =>
      zoteroTools ? renderSkillInventoryBlock(request) : "",
    runtimePlatform: unrendered,
    modelLimitations: unrendered,
    sideChatBackground: (_system, { request }) =>
      buildEphemeralBackgroundContextBlock(request.conversationKey),
    libraryOverview: unrendered,
    visibleTurnContext: (_system, { request, zoteroTools }) =>
      buildVisibleTurnContextBlock(request, { libraryTools: zoteroTools }),
    // A raw-PDF turn reads only the given PDFs.
    paperFiles: (_system, { request, rawPdfMode, zoteroTools }) =>
      rawPdfMode
        ? ""
        : renderTurnPaperFilesBlock(request.turnPaperScope, { zoteroTools }),
    executionCheckpoint: unrendered,
    turnMaterial: (_system, { request, rawPdfMode, zoteroTools }) =>
      renderTurnMaterialForModel(request, {
        // A raw-PDF turn, or one without Zotero tools, has no paper_read, so
        // a page hint names no call.
        readCalls: !rawPdfMode && zoteroTools,
        // One line apart, as the original agent's turn message has them.
      }).join("\n"),
    // The scope rules route through the Zotero library tools.
    scopeRules: (_system, { request, zoteroTools }) =>
      zoteroTools ? renderExternalScopeRules(request) : "",
    attachmentsNotice: unrendered,
    priorReads: unrendered,
    coverage: unrendered,
    earlierSources: unrendered,
    clarifications: (_system, { request }) =>
      renderClarificationsBlock(request),
    // The reader is a Zotero tool: without the tools there is nothing to call.
    openSideChats: (_system, { request, zoteroTools }) =>
      zoteroTools ? renderOpenSideChatsBlock(request) : "",
    permissionMode: unrendered,
    singlePaperHint: (_system, { request, zoteroTools }) =>
      !isSinglePaperConversation(request)
        ? ""
        : zoteroTools
          ? EXTERNAL_SINGLE_PAPER_HINT
          : EXTERNAL_SINGLE_PAPER_HINT_WITHOUT_TOOLS,
    workingDirectory: unrendered,
    toolGuidance: (_system, { toolGuidance }) =>
      renderToolGuidanceLines(toolGuidance).join("\n"),
    // An external runtime routes no skills before the turn, so only the
    // skills the user picked are active; each arrives whole, so it applies
    // without a load_skill call.
    activeSkills: (system, { request }) =>
      renderActiveSkillInstructions(
        request,
        request.forcedSkillIds || [],
        system,
      ).join("\n\n"),
  };

/** True for a text block that has a renderer for external runtimes. */
export function isRenderedTextPromptBlock(id: TextPromptBlockId): boolean {
  return TEXT_BLOCK_RENDERERS[id] !== unrendered;
}

/**
 * The text blocks one runtime marks `send`, rendered and grouped by
 * placement. Each block is one paragraph; empty blocks are left out.
 */
export function renderRuntimePromptBlocks(
  system: RuntimeConversationSystem,
  input: RuntimePromptInput,
): RenderedRuntimePrompt {
  const table = RUNTIME_PROMPT_DELIVERY[system];
  const placed: Record<BlockPlacement, string[]> = { standing: [], turn: [] };
  for (const id of TEXT_PROMPT_BLOCK_IDS) {
    const delivery = table[id];
    if (delivery.kind !== "send") continue;
    const text = TEXT_BLOCK_RENDERERS[id](system, input).trim();
    if (text) placed[delivery.placement].push(text);
  }
  return {
    standing: placed.standing.join("\n\n"),
    turn: placed.turn.join("\n\n"),
  };
}

/** Each block's text for one runtime, for the parity test. */
export function renderRuntimePromptBlocksById(
  system: RuntimeConversationSystem,
  input: RuntimePromptInput,
): Partial<Record<TextPromptBlockId, string>> {
  const table = RUNTIME_PROMPT_DELIVERY[system];
  const result: Partial<Record<TextPromptBlockId, string>> = {};
  for (const id of TEXT_PROMPT_BLOCK_IDS) {
    if (table[id].kind !== "send") continue;
    result[id] = TEXT_BLOCK_RENDERERS[id](system, input).trim();
  }
  return result;
}
