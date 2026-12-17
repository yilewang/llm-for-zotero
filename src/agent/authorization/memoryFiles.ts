import { isMemoryEnabled, isMemoryFilePath } from "../../utils/memoryFiles";
import type { AgentPendingAction } from "../types";
import type { ActionProposal } from "./types";

/**
 * The user's rule for the memory files (user.md, AGENTS.md, library.md): the
 * agent keeps them up to date without a permission prompt, in every mode, on
 * every runtime. Each edit is shown afterwards in the chat with Undo, and the
 * Memory card's switch turns the rule off.
 *
 * This is the one place that decides it. The original agent's policy asks
 * `isMemoryFileWriteProposal`; each external runtime's approval point (Claude
 * Code confirmations, Codex approvals, Antigravity permission requests) asks
 * `areMemoryFileWriteTargets` with the paths its tool call names.
 */
export function areMemoryFileWriteTargets(
  paths: readonly (string | undefined | null)[],
): boolean {
  return (
    isMemoryEnabled() &&
    paths.length > 0 &&
    paths.every((path) => isMemoryFilePath(path))
  );
}

export function isMemoryFileWriteProposal(proposal: ActionProposal): boolean {
  return (
    proposal.domains.length > 0 &&
    proposal.domains.every((domain) => domain === "filesystem") &&
    proposal.effects.length > 0 &&
    proposal.effects.every(
      (effect) => effect === "create" || effect === "modify",
    ) &&
    proposal.riskSignals.length === 0 &&
    proposal.invocationPlan.impact === "state_change" &&
    proposal.invocationPlan.assurance !== "unknown" &&
    areMemoryFileWriteTargets(proposal.targets)
  );
}

/**
 * The files a Claude Code permission request would write: Write, Edit and
 * MultiEdit name one `file_path` in the tool input the bridge sends as the
 * card's "input" field. Any other tool, or an input that cannot be read,
 * writes nothing we can name.
 */
export function claudeEditTargets(action: AgentPendingAction): string[] {
  const toolName = (action as { toolName?: unknown }).toolName;
  if (toolName !== "Write" && toolName !== "Edit" && toolName !== "MultiEdit")
    return [];
  const field = action.fields?.find((entry) => entry.id === "input");
  const raw = field && "value" in field ? field.value : undefined;
  if (typeof raw !== "string") return [];
  try {
    const input = JSON.parse(raw) as { file_path?: unknown };
    return typeof input.file_path === "string" ? [input.file_path] : [];
  } catch {
    return [];
  }
}
