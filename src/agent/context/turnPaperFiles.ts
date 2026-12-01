/**
 * The local file each of a turn's papers is read from, for a runtime that
 * can open files itself (Claude Code, Codex, Antigravity).
 *
 * A paper with MinerU Markdown is read from its `full.md`, the file
 * paper_read reads for it; any other paper from its attachment file. With
 * the Zotero MCP tools off these paths are the runtime's only way to the
 * papers' text (#598: Antigravity, which had no path, could not read an MD
 * paper's Markdown).
 */

import { joinLocalPath } from "../../utils/localPath";
import { trimmedString } from "../../core/values";
import type { TurnPaperScope, TurnScopedPaper } from "./turnPaperScope";

export type TurnPaperFile = Readonly<{
  paper: TurnScopedPaper["paper"];
  kind: "markdown" | "attachment";
  path: string;
}>;

function attachmentFilePath(contextItemId: number): string | undefined {
  const attachment = Zotero.Items.get(contextItemId);
  if (!attachment?.isAttachment?.()) return undefined;
  const path = attachment.getFilePath?.();
  return typeof path === "string" && path.trim() ? path.trim() : undefined;
}

/** The turn's papers' local files; raw-PDF papers carry their own paths. */
export function listTurnPaperFiles(
  scope: TurnPaperScope,
): readonly TurnPaperFile[] {
  const files: TurnPaperFile[] = [];
  for (const { paper, roles } of scope.papers) {
    if (roles.includes("raw_pdf")) continue;
    const mineruCacheDir = trimmedString(paper.mineruCacheDir);
    if (mineruCacheDir) {
      files.push({
        paper,
        kind: "markdown",
        path: joinLocalPath(mineruCacheDir, "full.md"),
      });
      continue;
    }
    const path = attachmentFilePath(paper.contextItemId);
    if (path) files.push({ paper, kind: "attachment", path });
  }
  return files;
}

export function renderTurnPaperFilesBlock(
  scope: TurnPaperScope,
  options: { zoteroTools: boolean },
): string {
  const files = listTurnPaperFiles(scope);
  if (!files.length) return "";
  return [
    options.zoteroTools
      ? "Local files of the turn's papers (paper_read reads the same papers; read a file directly only when paper_read cannot serve the request):"
      : "Local files of the turn's papers (read them with your own file tools):",
    ...files.map(
      ({ paper, kind, path }) =>
        `- ${JSON.stringify(paper.title || "Untitled paper")} (itemId=${paper.itemId}, contextItemId=${paper.contextItemId}): ${
          kind === "markdown" ? "Markdown parsed by MinerU" : "attachment file"
        } ${path}`,
    ),
  ].join("\n");
}
