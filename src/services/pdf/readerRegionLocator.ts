import {
  getPdfViewerApplication,
  unwrapWrappedJsObject,
} from "./pdfPageCapture";
import { getPageLabelForIndex } from "./livePdfSelectionLocator";

/** A box in some window's viewport, in CSS pixels. */
export type ViewportRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * The element a window is shown in, in the window around it: its iframe, or
 * for a content document (the reader) the browser element that holds it,
 * where `frameElement` stops. Null for a top window.
 */
function outerFrameElement(win: Window): Element | null {
  const frame = win.frameElement as Element | null;
  if (frame) return frame;
  try {
    const holder = (
      win as Window & {
        docShell?: { chromeEventHandler?: Element | null };
      }
    ).docShell?.chromeEventHandler;
    return holder && holder.ownerDocument !== win.document ? holder : null;
  } catch {
    return null;
  }
}

/** The outermost window holding a document (the Zotero window for a reader). */
export function outermostWindowOf(doc: Document): Window | null {
  let win: Window | null = doc.defaultView;
  for (let depth = 0; win && depth < 8; depth += 1) {
    const outer = outerFrameElement(win)?.ownerDocument?.defaultView || null;
    if (!outer || outer === win) return win;
    win = outer;
  }
  return win;
}

/**
 * Moves a box from `fromWin`'s viewport into `doc`'s viewport. `doc` must be
 * `fromWin`'s document or live in a frame nested under it; each frame on the
 * way shifts the box by the frame element's position. Null when `doc` is not
 * under `fromWin`.
 */
export function rectFromWindowToDocument(
  rect: ViewportRect,
  fromWin: Window,
  doc: Document,
): ViewportRect | null {
  let left = rect.left;
  let top = rect.top;
  let win: Window | null = doc.defaultView;
  for (let depth = 0; win && depth < 8; depth += 1) {
    if (win === fromWin)
      return { left, top, width: rect.width, height: rect.height };
    const frame = outerFrameElement(win);
    if (!frame) return null;
    const frameRect = frame.getBoundingClientRect();
    left -= frameRect.left;
    top -= frameRect.top;
    win = frame.ownerDocument?.defaultView || null;
  }
  return null;
}

/** Where a captured box sits on a PDF page. */
export type ReaderRegionOnPage = {
  pageIndex: number;
  pageLabel: string;
  /**
   * The box in PDF points ([x1, y1, x2, y2], origin bottom-left), clamped
   * to the page; null when the box is not wholly on one page.
   */
  pdfRect: number[] | null;
  /** Zotero's sort key for an annotation at that box ("" without pdfRect). */
  sortIndex: string;
};

type PdfPageViewLike = {
  div?: Element;
  viewport?: {
    viewBox?: number[];
    convertToPdfPoint?: (x: number, y: number) => number[];
  };
};

/**
 * Zotero's sort key for an annotation at `pdfRect` (page | character offset
 * | distance from the page's top), from the reader itself, as Zotero keys
 * its own image annotations, so a saved screenshot sorts in reading order
 * among the page's highlights and notes. `fallback` when the reader cannot
 * say (no PDF view, or its page data does not load).
 */
async function readerSortIndex(
  reader: unknown,
  pageIndex: number,
  pdfRect: number[],
  fallback: () => string,
): Promise<string> {
  try {
    const internal = unwrapWrappedJsObject(
      (reader as { _internalReader?: unknown } | null)?._internalReader,
    ) as { _primaryView?: unknown } | undefined;
    const view = unwrapWrappedJsObject(internal?._primaryView) as
      | {
          _iframeWindow?: Window;
          _ensureBasicPageData?: (pageIndex: number) => Promise<unknown>;
          getAnnotationMeta?: (position: unknown) => { sortIndex?: unknown };
        }
      | undefined;
    if (typeof view?.getAnnotationMeta !== "function") return fallback();
    await view._ensureBasicPageData?.(pageIndex);
    // Plain data recreated in the reader's realm, as its helpers expect.
    const readerJSON = (
      unwrapWrappedJsObject(view._iframeWindow) as Window | undefined
    )?.JSON;
    const position = { pageIndex, rects: [pdfRect] };
    const meta = view.getAnnotationMeta(
      readerJSON ? readerJSON.parse(JSON.stringify(position)) : position,
    );
    const sortIndex = String(meta?.sortIndex || "");
    return /^\d{5}\|\d{6}\|\d{5}$/.test(sortIndex) ? sortIndex : fallback();
  } catch {
    return fallback();
  }
}

function pad(value: number, width: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(width, "0");
}

/**
 * The page under the centre of a box captured in `fromWin`, and the box in
 * that page's PDF coordinates. Null when no page of the reader's PDF view
 * is under the box (another view, or no PDF view).
 */
export async function locateReaderRegion(
  reader: unknown,
  rect: ViewportRect,
  fromWin: Window,
): Promise<ReaderRegionOnPage | null> {
  const app = getPdfViewerApplication(reader);
  const viewer = unwrapWrappedJsObject(app?.pdfViewer) as
    | {
        container?: Element;
        getPageView?: (index: number) => PdfPageViewLike | undefined;
      }
    | undefined;
  const viewDoc = viewer?.container?.ownerDocument;
  if (!viewer?.getPageView || !viewDoc) return null;
  const local = rectFromWindowToDocument(rect, fromWin, viewDoc);
  if (!local) return null;
  const centerX = local.left + local.width / 2;
  const centerY = local.top + local.height / 2;
  const pageDivs = viewDoc.querySelectorAll<HTMLElement>(
    ".page[data-page-number]",
  );
  for (let index = 0; index < pageDivs.length; index += 1) {
    const pageDiv = pageDivs[index];
    const box = pageDiv.getBoundingClientRect();
    if (
      centerX < box.left ||
      centerX > box.right ||
      centerY < box.top ||
      centerY > box.bottom
    )
      continue;
    const pageIndex = Number(pageDiv.getAttribute("data-page-number") || 0) - 1;
    if (!Number.isInteger(pageIndex) || pageIndex < 0) return null;
    const pageLabel =
      getPageLabelForIndex(reader, pageIndex) || String(pageIndex + 1);
    const onOnePage =
      local.left >= box.left - 1 &&
      local.top >= box.top - 1 &&
      local.left + local.width <= box.right + 1 &&
      local.top + local.height <= box.bottom + 1;
    const pageView = unwrapWrappedJsObject(viewer.getPageView(pageIndex));
    const viewport = unwrapWrappedJsObject(pageView?.viewport);
    if (!onOnePage || !viewport?.convertToPdfPoint)
      return { pageIndex, pageLabel, pdfRect: null, sortIndex: "" };
    // The page div's border sits outside the viewport's drawing area.
    const style = viewDoc.defaultView?.getComputedStyle(pageDiv);
    const borderLeft = parseFloat(style?.borderLeftWidth || "0") || 0;
    const borderTop = parseFloat(style?.borderTopWidth || "0") || 0;
    const toPdf = (x: number, y: number): number[] =>
      viewport.convertToPdfPoint!(
        x - box.left - borderLeft,
        y - box.top - borderTop,
      );
    const [ax, ay] = toPdf(local.left, local.top);
    const [bx, by] = toPdf(local.left + local.width, local.top + local.height);
    const viewBox = viewport.viewBox || [0, 0, 0, 0];
    const clampX = (x: number) =>
      Math.min(Math.max(x, viewBox[0]), viewBox[2] || x);
    const clampY = (y: number) =>
      Math.min(Math.max(y, viewBox[1]), viewBox[3] || y);
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const pdfRect = [
      round(clampX(Math.min(ax, bx))),
      round(clampY(Math.min(ay, by))),
      round(clampX(Math.max(ax, bx))),
      round(clampY(Math.max(ay, by))),
    ];
    if (pdfRect[2] - pdfRect[0] <= 0 || pdfRect[3] - pdfRect[1] <= 0)
      return { pageIndex, pageLabel, pdfRect: null, sortIndex: "" };
    const sortIndex = await readerSortIndex(reader, pageIndex, pdfRect, () =>
      [
        pad(pageIndex, 5),
        "000000",
        pad((viewBox[3] || 0) - pdfRect[3], 5),
      ].join("|"),
    );
    return { pageIndex, pageLabel, pdfRect, sortIndex };
  }
  return null;
}
