import { readAttachmentBytes } from "../attachmentStorage";
import {
  getCloneInto,
  getPdfViewerApplication,
  unwrapWrappedJsObject,
} from "./pdfPageCapture";
import {
  getActiveReaderForSelectedTab,
  getAllOpenReaders,
} from "./zoteroReaderTabs";

type PdfDocument = { numPages: number };
export type PdfSource = { reader: unknown; app: { pdfDocument: PdfDocument } };

type PdfLoadingTask = {
  promise: Promise<PdfDocument>;
  destroy(): Promise<void>;
};

type PdfWindow = Window & {
  pdfjsLib?: {
    version: string;
    GlobalWorkerOptions: { workerSrc: string };
    getDocument(options: object): PdfLoadingTask;
  };
};

function loadedPdf(itemID: number): PdfSource | null {
  for (const reader of [
    getActiveReaderForSelectedTab(),
    ...getAllOpenReaders(),
  ]) {
    try {
      if (!reader || reader._isTabClosed || reader._isUninitialized) continue;
      if (Number(reader._item?.id || reader.itemID) !== itemID) continue;
      const app = getPdfViewerApplication(reader);
      if (app?.pdfDocument) return { reader, app };
    } catch {
      // A reader can close while its view is being inspected.
    }
  }
  return null;
}

/**
 * Reader.open can select an existing or unloaded tab even with openInBackground.
 * Reuse an already loaded PDF, or give Zotero's bundled PDF.js a temporary
 * content window that lives only for the duration of this read.
 */
export async function withPdfForReading<T>(
  itemID: number,
  read: (source: PdfSource) => Promise<T>,
): Promise<T> {
  const loaded = loadedPdf(itemID);
  if (loaded) return read(loaded);

  const item = Zotero.Items.get(itemID);
  const path = item?.isPDFAttachment?.() && (await item.getFilePathAsync());
  if (!path) throw new Error("Could not locate the PDF attachment");
  const doc = Zotero.getMainWindow()?.document;
  const clone = getCloneInto();
  if (!doc?.createXULElement || !clone) {
    throw new Error("Zotero's PDF renderer is unavailable");
  }
  const frame = doc.createXULElement("browser");
  frame.setAttribute("type", "content");
  frame.setAttribute("disableglobalhistory", "true");
  frame.setAttribute("tabindex", "-1");
  frame.style.display = "none";
  frame.setAttribute(
    "src",
    "resource://zotero/reader/pdf/web/viewer.html?file=",
  );
  let task: PdfLoadingTask | undefined;
  try {
    doc.documentElement.appendChild(frame);
    const deadline = Date.now() + 8000;
    let win: PdfWindow | null = unwrapWrappedJsObject(frame.contentWindow);
    while (!win?.pdfjsLib?.getDocument) {
      if (!frame.isConnected || Date.now() >= deadline) {
        throw new Error("Could not start Zotero's background PDF renderer");
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      win = unwrapWrappedJsObject(frame.contentWindow);
    }
    const lib = win.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc ||=
      Number.parseInt(lib.version, 10) < 4
        ? "../build/pdf.worker.js"
        : "../build/pdf.worker.mjs";
    // PDF.js requires the bytes and options in its own JS compartment.
    task = lib.getDocument(
      clone(
        {
          data: await readAttachmentBytes(path),
          cMapPacked: true,
          cMapUrl: "../web/cmaps/",
          standardFontDataUrl: "../web/standard_fonts/",
          wasmUrl: "../web/wasm/",
          iccUrl: "../web/iccs/",
        },
        win,
      ),
    );
    const app = { pdfDocument: unwrapWrappedJsObject(await task.promise) };
    // Only the handles the existing page renderer and text extractor use.
    const reader = {
      itemID,
      _iframeWindow: { document: win.document, PDFViewerApplication: app },
    };
    return await read({ reader, app });
  } finally {
    try {
      await task?.destroy();
    } catch {
      // The window may already have been torn down during shutdown.
    }
    frame.remove();
  }
}
