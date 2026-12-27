/** Claude Code's short names for its current models. */
const CLAUDE_ALIAS = /^(opus|sonnet|haiku|fable)\b/i;

/**
 * A model id as people say it: "claude-opus-5-5" is "Claude Opus 5.5" and
 * "openai/gpt-5.4-mini" is "GPT-5.4 Mini". Ids that differ only by a date or
 * a preview mark are one model here.
 */
export function recapModelName(id: string): string {
  const base = (id.split("/").pop() || "")
    .trim()
    .replace(/\[.*\]$/, "")
    .replace(/[-@](?:20\d{6}|20\d\d-\d\d-\d\d|preview|latest)\b.*$/i, "");
  if (!base) return "";
  const words = (CLAUDE_ALIAS.test(base) ? `claude-${base}` : base)
    .replace(/(\d)-(?=\d{1,2}(?:-|$))/g, "$1.")
    .split(/[-_\s]+/)
    .map((word) =>
      /^(gpt|glm)$/i.test(word)
        ? word.toUpperCase()
        : /^deepseek$/i.test(word)
          ? "DeepSeek"
          : word.charAt(0).toUpperCase() + word.slice(1),
    );
  return words.join(" ").replace(/^(GPT|GLM) (?=\d)/, "$1-");
}
