export const CLAUDE_PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "dontAsk",
  "bypassPermissions",
] as const;

export type ClaudePermissionMode = (typeof CLAUDE_PERMISSION_MODES)[number];

/** The mode a user who never chose one runs in. */
export const DEFAULT_CLAUDE_PERMISSION_MODE: ClaudePermissionMode = "auto";

/**
 * The mode used when the chosen one is unavailable (managed settings can
 * disable auto): file edits still run without asking.
 */
export const FALLBACK_CLAUDE_PERMISSION_MODE: ClaudePermissionMode =
  "acceptEdits";

export function isClaudePermissionMode(
  value: unknown,
): value is ClaudePermissionMode {
  return (CLAUDE_PERMISSION_MODES as readonly unknown[]).includes(value);
}

export function normalizeClaudePermissionMode(
  value: unknown,
): ClaudePermissionMode {
  const normalized = typeof value === "string" ? value.trim() : value;
  return isClaudePermissionMode(normalized)
    ? normalized
    : DEFAULT_CLAUDE_PERMISSION_MODE;
}
