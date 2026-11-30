import type { AgentToolArtifact } from "../../../agent/types";
import type { GeneratedChatImage } from "../../../shared/types";
import { compactCodexNativePathBasename } from "../../../codexAppServer/nativeActivityStages";
import { sanitizeText } from "../../../utils/textSanitization";

/**
 * Image artifacts a tool returned, as the chat's image boxes draw them. The
 * trace's image grids, the figure strip and the figures an answer places
 * all read artifacts through here.
 */

type ImageAgentToolArtifact = Extract<AgentToolArtifact, { kind: "image" }>;

function normalizeImageArtifacts(artifacts: unknown): ImageAgentToolArtifact[] {
  if (!Array.isArray(artifacts)) return [];
  const images: ImageAgentToolArtifact[] = [];
  const seenPaths = new Set<string>();
  for (const artifact of artifacts) {
    if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
      continue;
    }
    const record = artifact as Partial<ImageAgentToolArtifact>;
    const storedPath =
      typeof record.storedPath === "string" ? record.storedPath.trim() : "";
    const mimeType =
      typeof record.mimeType === "string" ? record.mimeType.trim() : "";
    if (record.kind !== "image" || !storedPath || !/^image\//i.test(mimeType)) {
      continue;
    }
    if (seenPaths.has(storedPath)) continue;
    seenPaths.add(storedPath);
    images.push({
      kind: "image",
      mimeType,
      storedPath,
      ...(typeof record.contentHash === "string" && record.contentHash.trim()
        ? { contentHash: record.contentHash.trim() }
        : {}),
      ...(typeof record.figureId === "string" && record.figureId.trim()
        ? { figureId: record.figureId.trim() }
        : {}),
      ...(typeof record.title === "string" && record.title.trim()
        ? { title: sanitizeText(record.title).trim() }
        : {}),
      ...(Number.isFinite(record.pageIndex)
        ? { pageIndex: Math.floor(Number(record.pageIndex)) }
        : {}),
      ...(typeof record.pageLabel === "string" && record.pageLabel.trim()
        ? { pageLabel: sanitizeText(record.pageLabel).trim() }
        : {}),
      ...(record.paperContext ? { paperContext: record.paperContext } : {}),
    });
  }
  return images;
}

function imageArtifactLabel(artifact: ImageAgentToolArtifact): string {
  const title = sanitizeText(artifact.title || "").trim();
  if (title) return title;
  const basename = sanitizeText(
    compactCodexNativePathBasename(artifact.storedPath),
  );
  if (basename) return basename;
  const pageLabel = sanitizeText(artifact.pageLabel || "").trim();
  return pageLabel ? `Page ${pageLabel}` : "Image artifact";
}

function imageArtifactTooltip(artifact: ImageAgentToolArtifact): string {
  const parts = [
    artifact.paperContext?.title,
    artifact.pageLabel ? `Page ${artifact.pageLabel}` : "",
    artifact.storedPath,
  ]
    .map((part) => sanitizeText(part || "").trim())
    .filter(Boolean);
  return parts.join(" · ");
}

/** The page and paper an image artifact came from, for its figure box. */
function imageArtifactFigure(
  artifact: ImageAgentToolArtifact,
): GeneratedChatImage["figure"] | undefined {
  const paper = artifact.paperContext;
  const itemId = Math.floor(Number(paper?.itemId));
  const contextItemId = Math.floor(Number(paper?.contextItemId));
  const pageIndex = Number.isFinite(artifact.pageIndex)
    ? Math.floor(Number(artifact.pageIndex))
    : undefined;
  const pageLabel = artifact.pageLabel?.trim();
  const title = sanitizeText(paper?.title || "").trim();
  const figure: NonNullable<GeneratedChatImage["figure"]> = {
    ...(pageIndex !== undefined && pageIndex >= 0 ? { pageIndex } : {}),
    ...(pageLabel ? { pageLabel } : {}),
    ...(itemId > 0 && contextItemId > 0
      ? {
          paper: { itemId, contextItemId, ...(title ? { title } : {}) },
        }
      : {}),
  };
  return Object.keys(figure).length ? figure : undefined;
}

export function imageArtifactsToGeneratedImages(
  artifacts: unknown,
  keyPrefix: string,
): GeneratedChatImage[] {
  return normalizeImageArtifacts(artifacts).map((artifact, index) => ({
    id: `${keyPrefix}:${index}:${artifact.storedPath}${
      artifact.contentHash ? `:${artifact.contentHash}` : ""
    }`.slice(0, 200),
    label: imageArtifactLabel(artifact),
    path: artifact.storedPath,
    ...(imageArtifactTooltip(artifact)
      ? { revisedPrompt: imageArtifactTooltip(artifact) }
      : {}),
    ...(imageArtifactFigure(artifact)
      ? { figure: imageArtifactFigure(artifact) }
      : {}),
  }));
}
