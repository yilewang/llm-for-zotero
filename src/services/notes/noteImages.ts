import type { GeneratedChatImage } from "../../shared/types";
import { normalizeGeneratedChatImages } from "../../shared/generatedImages";
import { fileUrlToPath } from "../../utils/localPath";
import { escapeNoteHtml } from "../../utils/textSanitization";
import { appLogger } from "../../core/logging";
import {
  isEmbeddableGeneratedImage,
  resolveGeneratedImageAsset,
} from "../images/generatedImageAssets";

export type NoteImageImportInput = {
  noteItemId: number;
  imagePath?: string;
  bytes?: Uint8Array;
  mimeType?: string;
  saveOptions?: {
    notifierQueue?: unknown;
  };
};

/** A picture stored with a note, with its natural size when it can be drawn. */
export type ImportedNoteImage = {
  key: string;
  width?: number;
  height?: number;
};

export type NoteImageImporter = {
  importNoteImage: (
    params: NoteImageImportInput,
  ) => Promise<ImportedNoteImage | null>;
};

/**
 * The one form a new note picture is written in: with its size, as Zotero's
 * note editor stores it. The editor adds a missing size as soon as the note
 * is open, and that save would read as a change the user made after the
 * agent's, so undo would refuse to touch it.
 */
export function noteImageHtml(image: ImportedNoteImage, alt: string): string {
  const size =
    image.width && image.height
      ? ` width="${image.width}" height="${image.height}"`
      : "";
  return `<img data-attachment-key="${escapeNoteHtml(image.key)}" alt="${escapeNoteHtml(alt)}"${size} />`;
}

/** The pictures stored with a note, whether or not its text shows them. */
export function storedNoteImages(note: Zotero.Item): Zotero.Item[] {
  return Zotero.Items.get(note.getAttachments(true)).filter((item) =>
    item.isEmbeddedImageAttachment(),
  );
}

/** The size the note editor will read, measured as it does: by drawing. */
async function naturalImageSize(
  blob: Blob,
): Promise<{ width: number; height: number } | null> {
  const win = Zotero.getMainWindow() as unknown as
    | (Window & { Image: typeof Image; URL: typeof URL })
    | null;
  if (!win) return null;
  const url = win.URL.createObjectURL(blob);
  try {
    const image = new win.Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  } finally {
    win.URL.revokeObjectURL(url);
  }
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function inferMimeType(path: string | undefined, fallback: string): string {
  const lower = (path || "").trim().toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  return fallback || "image/png";
}

async function readImageBytes(path: string): Promise<Uint8Array | null> {
  const IOUtils = (globalThis as any).IOUtils;
  try {
    if (IOUtils?.read) {
      const result = await IOUtils.read(path);
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      if (ArrayBuffer.isView(result)) {
        const view = result as ArrayBufferView;
        return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      }
    }
  } catch (_err) {
    void _err;
  }

  const OSFile = (globalThis as any).OS?.File;
  try {
    if (OSFile?.read) {
      const result = await OSFile.read(path);
      if (result instanceof Uint8Array) return result;
      if (result instanceof ArrayBuffer) return new Uint8Array(result);
      if (ArrayBuffer.isView(result)) {
        const view = result as ArrayBufferView;
        return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      }
    }
  } catch (_err) {
    void _err;
  }
  return null;
}

export async function importNoteImageAsset(
  params: NoteImageImportInput,
): Promise<ImportedNoteImage | null> {
  try {
    const bytes =
      params.bytes ||
      (params.imagePath ? await readImageBytes(params.imagePath) : null);
    if (!bytes) return null;

    const mimeType =
      params.mimeType || inferMimeType(params.imagePath, "image/png");
    const blob = new Blob([bytesToArrayBuffer(bytes)], { type: mimeType });
    const Attachments = (Zotero as any).Attachments;
    if (!Attachments?.importEmbeddedImage) return null;
    const attachment = await Attachments.importEmbeddedImage({
      blob,
      parentItemID: params.noteItemId,
      saveOptions: params.saveOptions,
    });
    if (!attachment?.key) return null;
    return { key: String(attachment.key), ...(await naturalImageSize(blob)) };
  } catch (error) {
    appLogger.warn(
      `[llm-for-zotero] importNoteImageAsset failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

export async function importLocalImagesIntoNote(
  content: string,
  noteItemId: number,
  importer: NoteImageImporter,
  saveOptions?: NoteImageImportInput["saveOptions"],
  options: {
    /**
     * Import only these files (separators read as "/"); every other local
     * image link is left as it is.
     */
    onlyPaths?: ReadonlySet<string>;
  } = {},
): Promise<string> {
  const markdownPattern = /!\[([^\]]*)\]\((file:\/\/\/?[^)]+)\)/g;
  const htmlPattern = /<img\s+[^>]*src\s*=\s*"(file:\/\/\/?[^"]+)"[^>]*\/?>/gi;
  const allowed = (imagePath: string) =>
    !options.onlyPaths || options.onlyPaths.has(imagePath.replace(/\\/g, "/"));
  let result = content;

  const mdMatches = [...content.matchAll(markdownPattern)];
  for (const match of mdMatches) {
    const fullMatch = match[0];
    const alt = match[1];
    const imagePath = fileUrlToPath(match[2]);
    if (!imagePath || !allowed(imagePath)) continue;
    try {
      const imported = await importer.importNoteImage({
        imagePath,
        noteItemId,
        saveOptions,
      });
      if (imported?.key) {
        result = result.replace(fullMatch, noteImageHtml(imported, alt));
      }
    } catch (_err) {
      void _err;
    }
  }

  const htmlMatches = [...result.matchAll(htmlPattern)];
  for (const match of htmlMatches) {
    const fullMatch = match[0];
    const imagePath = fileUrlToPath(match[1]);
    if (!imagePath || !allowed(imagePath)) continue;
    const altMatch = fullMatch.match(/alt\s*=\s*"([^"]*)"/i);
    const alt = altMatch?.[1] || "";
    try {
      const imported = await importer.importNoteImage({
        imagePath,
        noteItemId,
        saveOptions,
      });
      if (imported?.key) {
        result = result.replace(fullMatch, noteImageHtml(imported, alt));
      }
    } catch (_err) {
      void _err;
    }
  }

  return result;
}

export function normalizeEmbeddableGeneratedImages(
  images: unknown,
): GeneratedChatImage[] {
  return normalizeGeneratedChatImages(images).filter(
    isEmbeddableGeneratedImage,
  );
}

export function formatGeneratedImagesEmbeddedLabel(count: number): string {
  return count === 1
    ? "Generated image embedded"
    : `Generated images embedded (${count})`;
}

export function formatGeneratedImagesMarkdownForNote(
  images: GeneratedChatImage[],
): string {
  const normalized = normalizeGeneratedChatImages(images);
  if (!normalized.length) return "";
  return formatGeneratedImagesEmbeddedLabel(normalized.length);
}

export async function buildGeneratedImagesHtmlForNote(
  images: unknown,
  noteItemId: number,
  importer: NoteImageImporter = { importNoteImage: importNoteImageAsset },
  saveOptions?: NoteImageImportInput["saveOptions"],
): Promise<string> {
  const normalized = normalizeEmbeddableGeneratedImages(images);
  if (!normalized.length) return "";

  const blocks: string[] = [];
  for (let index = 0; index < normalized.length; index += 1) {
    const image = normalized[index]!;
    try {
      const asset = await resolveGeneratedImageAsset(image);
      if (!asset) continue;
      const imported = await importer.importNoteImage({
        noteItemId,
        imagePath: asset.path,
        bytes: asset.bytes,
        mimeType: asset.mimeType,
        saveOptions,
      });
      if (!imported?.key) continue;
      const alt = image.label || `Generated image ${index + 1}`;
      blocks.push(`<p>${noteImageHtml(imported, alt)}</p>`);
    } catch (error) {
      appLogger.warn(
        `[llm-for-zotero] Generated image note import failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (!blocks.length) return "";
  return `<div>${blocks.join("")}</div>`;
}
