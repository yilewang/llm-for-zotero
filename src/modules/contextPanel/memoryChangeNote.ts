import { isEphemeralConversationKey } from "../../shared/conversationKeySpace";
import { t } from "../../utils/i18n";
import {
  listMemoryHistory,
  reconcileMemoryFiles,
  undoMemoryVersion,
  type MemoryFileId,
  type MemoryVersion,
} from "../../utils/memoryFiles";
import { renderDiffPreviewField } from "./agentTrace/diffPreviewField";
import type { TurnWindow } from "./savedFileCards";

/**
 * "Memory updated · View changes · Undo" under a finished reply.
 *
 * The agent edits the memory files with its own file tools on every runtime,
 * so the plugin cannot see the edit as it happens. When a reply is shown, the
 * files are compared with their last recorded text; what changed since is
 * recorded as the agent's, and the changes made inside this turn's window are
 * listed here. The same works for every runtime, as saved-file cards do.
 */

const FILE_LABELS: Readonly<Record<MemoryFileId, string>> = {
  user: "User",
  agents: "AGENTS.md",
  library: "Library",
};

/**
 * How long after a reply its edits are still taken as the agent's. Showing an
 * older reply again (reopening a chat) only lists what was recorded; an edit
 * made by hand since then is the user's, recorded when the next turn starts.
 */
const AGENT_EDIT_RECENCY_MS = 10 * 60 * 1000;

export async function resolveTurnMemoryChanges(params: {
  conversationKey: number;
  window: TurnWindow;
  /** When the reply finished; edits are attributed only to a recent reply. */
  assistantTimestamp: number;
  now?: number;
}): Promise<MemoryVersion[]> {
  if (isEphemeralConversationKey(params.conversationKey)) return [];
  const now = params.now ?? Date.now();
  if (now - params.assistantTimestamp < AGENT_EDIT_RECENCY_MS) {
    await reconcileMemoryFiles("agent");
  }
  const history = await listMemoryHistory();
  return history
    .filter(
      (version) =>
        version.source === "agent" &&
        version.at >= params.window.start &&
        version.at < params.window.end,
    )
    .sort((a, b) => a.at - b.at);
}

export async function mountMemoryChangeNote(
  host: HTMLElement,
  params: {
    conversationKey: number;
    window: TurnWindow;
    assistantTimestamp: number;
    onMounted?: () => void;
  },
): Promise<void> {
  const versions = await resolveTurnMemoryChanges(params);
  if (!versions.length || !host.isConnected) return;
  const doc = host.ownerDocument;
  host.replaceChildren(renderMemoryChangeNote(doc, versions, params.onMounted));
  host.hidden = false;
  params.onMounted?.();
}

export function renderMemoryChangeNote(
  doc: Document,
  versions: readonly MemoryVersion[],
  onResize?: () => void,
): HTMLElement {
  const note = doc.createElement("div");
  note.className = "llm-memory-note";
  note.dataset.memoryVersionIds = versions.map((v) => v.id).join(" ");

  const row = doc.createElement("div");
  row.className = "llm-memory-note-row";
  const label = doc.createElement("span");
  label.className = "llm-memory-note-label";
  const strong = doc.createElement("b");
  strong.textContent = t("Memory updated");
  const files = Array.from(new Set(versions.map((v) => v.file)))
    .map((file) => t(FILE_LABELS[file]))
    .join(", ");
  label.append(strong, ` · ${files}`);
  row.appendChild(label);

  const viewButton = doc.createElement("button");
  viewButton.type = "button";
  viewButton.className = "llm-memory-note-link";
  viewButton.dataset.memoryAction = "view";
  viewButton.textContent = t("View changes");

  const undoButton = doc.createElement("button");
  undoButton.type = "button";
  undoButton.className = "llm-memory-note-link";
  undoButton.dataset.memoryAction = "undo";
  undoButton.textContent = t("Undo");

  const status = doc.createElement("span");
  status.className = "llm-memory-note-status";
  row.append(viewButton, undoButton, status);
  note.appendChild(row);

  const diffs = doc.createElement("div");
  diffs.className = "llm-memory-note-diffs";
  diffs.hidden = true;
  for (const version of versions) {
    const heading = doc.createElement("div");
    heading.className = "llm-memory-note-diff-title";
    heading.textContent = t(FILE_LABELS[version.file]);
    const { element } = renderDiffPreviewField(doc, {
      id: `memory-${version.id}`,
      type: "diff_preview",
      before: version.before,
      after: version.after,
      contextLines: 1,
    });
    diffs.append(heading, element);
  }
  note.appendChild(diffs);

  viewButton.addEventListener("click", () => {
    diffs.hidden = !diffs.hidden;
    viewButton.textContent = diffs.hidden
      ? t("View changes")
      : t("Hide changes");
    onResize?.();
  });

  undoButton.addEventListener("click", async () => {
    undoButton.disabled = true;
    // Newest first, so each undo meets the text it expects.
    const ordered = [...versions].sort((a, b) => b.at - a.at);
    let blocked = false;
    for (const version of ordered) {
      const result = await undoMemoryVersion(version.id);
      if (result === "changed_since") blocked = true;
    }
    status.textContent = blocked
      ? t(
          "Changed again since; restore it from Settings › Customization › Memory › History.",
        )
      : t("Undone");
    undoButton.hidden = !blocked;
    undoButton.disabled = false;
    onResize?.();
  });

  return note;
}
