import type { ConversationSystem } from "../../shared/types";
import { isRuntimeConversationSystem } from "../../core/conversations/conversationSystems";
import type { ChatRuntimeMode } from "./types";

export type SlashActionChatMode = "paper" | "library";
export type SlashBaseMenuItem =
  | "upload"
  | "reference"
  | "pastConversation"
  | "pdfPage"
  | "pdfMultiplePages";

export function resolveSlashActionChatMode(
  displayConversationKind: "global" | "paper" | null | undefined,
): SlashActionChatMode {
  return displayConversationKind === "global" ? "library" : "paper";
}

export function getBaseSlashMenuItems(
  mode: SlashActionChatMode,
): SlashBaseMenuItem[] {
  return mode === "library"
    ? ["upload", "reference", "pastConversation"]
    : [
        "upload",
        "reference",
        "pastConversation",
        "pdfPage",
        "pdfMultiplePages",
      ];
}

/**
 * Whether the agent slash menu (agent actions and the skill list) shows: on
 * every agent turn, which includes every external runtime. A picked skill
 * reaches each runtime's turn as `forcedSkillIds`: the activeSkills block
 * (turnPromptBlocks.ts), or Codex's native skill input.
 */
export function shouldRenderDynamicSlashMenu(params: {
  itemPresent?: boolean;
  isWebChat?: boolean;
  runtimeMode?: ChatRuntimeMode | string | null;
  conversationSystem?: ConversationSystem | string | null;
}): boolean {
  if (params.itemPresent === false || params.isWebChat) return false;
  if (params.runtimeMode === "agent") return true;
  return isRuntimeConversationSystem(params.conversationSystem);
}
