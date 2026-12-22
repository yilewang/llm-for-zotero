/**
 * A figure that grows while the model is still writing its code.
 *
 * The streaming renderer leaves a placeholder for the figure block its text
 * ends inside of. The figure draws into one frame that stays mounted, and each
 * redraw adds only the pieces that are new. The finished block then takes its
 * place (streamingMarkdown.ts).
 */
import { t } from "../../utils/i18n";
import { buildSafeSvgMarkup, svgMarkupToDataUri } from "../../utils/markdown";
import {
  completePartialHtml,
  completePartialMermaid,
  completePartialSvg,
  readOpenFigureCode,
  stackUnlinkedBoxes,
  type FigureFenceKind,
  type OpenFigureFence,
} from "../../utils/partialFigure";
import {
  PREVIEW_SURFACE_ATTRIBUTE,
  PREVIEW_THEME_ATTRIBUTE,
  SVG_THEME_ATTRIBUTE,
  buildHtmlPreviewThemeSheet,
  buildSvgPreviewThemeCss,
  getPreviewThemeKey,
  needsPreviewThemeSheet,
  previewSurfaceSoFar,
  type PreviewSurface,
  type PreviewThemeKey,
} from "../../utils/previewTheme";
import {
  appendContentCaption,
  parseHtmlTitle,
  parseMermaidTitle,
  parseSvgTitle,
} from "./contentChrome";
import {
  buildChatMatchRules,
  createLiveFigureFrame,
  measurePageHeight,
} from "./htmlPreviewFrame";
import { isLiveDocument } from "./panelLiveness";
import {
  FLAT_HTML_FOLD_HEIGHT,
  mountLiveMermaidSvg,
  readChatBackground,
  renderMermaidSourceToSvg,
} from "./renderedMarkdown";
import { captureDiagram, moveDiagram } from "./liveDiagramMotion";

/** Redraw at most this often, and never for more than a tenth of the time. */
const REDRAW_INTERVAL_MS = 100;
const REDRAW_COST_FACTOR = 10;

/** Marks a piece while it enters; removed when its entrance is over. */
const ENTERING_ATTRIBUTE = "data-llm-entering";
const ENTRANCE_MS = 500;

/**
 * An entrance repaints the whole figure on every frame. New pieces of a figure
 * larger than this, or more of them at once, appear without one, so a big
 * drawing never slows Zotero.
 */
const ENTRANCE_MAX_FIGURE_PIECES = 300;
const ENTRANCE_MAX_NEW_PIECES = 24;

const ENTRANCE_SHEET = `@media (prefers-reduced-motion:no-preference){
[${ENTERING_ATTRIBUTE}]{animation:llm-fade ${ENTRANCE_MS}ms ease-out}
[${ENTERING_ATTRIBUTE}="trace"]{animation:llm-trace ${ENTRANCE_MS}ms ease-out}
[${ENTERING_ATTRIBUTE}="wipe"]{animation:llm-wipe ${ENTRANCE_MS}ms ease-out}}
@keyframes llm-fade{from{opacity:0}}
@keyframes llm-trace{from{stroke-dasharray:0 1}to{stroke-dasharray:1 0}}
@keyframes llm-wipe{from{clip-path:inset(-20% 100% -20% 0)}to{clip-path:inset(-20% 0 -20% 0)}}`;

const FRAME_SHEET: Record<"svg" | "html", string> = {
  svg: `html,body{margin:0;height:100%;overflow:hidden;background:transparent}
body>svg{display:block!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important}
${ENTRANCE_SHEET}`,
  html: ENTRANCE_SHEET,
};

const SVG_NS = "http://www.w3.org/2000/svg";

const TRACED_SHAPES = new Set([
  "path",
  "line",
  "polyline",
  "polygon",
  "circle",
  "ellipse",
  "rect",
]);

/** Page parts that load, navigate or run; none has a place in a live page. */
const INERT_PAGE_EXCLUDED =
  "script,style,link,meta,base,title,iframe,frame,object,embed";

function parserFor(doc: Document): DOMParser {
  const Parser = (doc.defaultView as unknown as { DOMParser: typeof DOMParser })
    .DOMParser;
  return new Parser();
}

type Entrance = "fade" | "trace" | "wipe";

/** Outlines trace, labels wipe in, and the rest fades; null inside a defs. */
function entranceOf(piece: Element): Entrance | null {
  if (piece.closest("defs, marker, symbol, clipPath, mask, pattern"))
    return null;
  if (piece.localName === "text") return "wipe";
  const traced =
    TRACED_SHAPES.has(piece.localName) &&
    piece.namespaceURI === SVG_NS &&
    !piece.hasAttribute("stroke-dasharray") &&
    !piece.hasAttribute("pathLength") &&
    piece.ownerDocument?.defaultView?.getComputedStyle(piece)?.stroke !==
      "none";
  return traced ? "trace" : "fade";
}

/** Reads every style before the first write, so the page lays out once. */
function enterAll(
  pieces: Element[],
  win: Window,
  isMounted: () => boolean,
): void {
  if (pieces.length > ENTRANCE_MAX_NEW_PIECES) return;
  const entering = pieces
    .map((piece) => ({ piece, entrance: entranceOf(piece) }))
    .filter(({ entrance }) => entrance !== null);
  if (!entering.length) return;
  for (const { piece, entrance } of entering) {
    if (entrance === "trace") piece.setAttribute("pathLength", "1");
    piece.setAttribute(ENTERING_ATTRIBUTE, entrance as Entrance);
  }
  win.setTimeout(() => {
    // The pieces are dead objects once their frame has left.
    if (!isMounted()) return;
    for (const { piece, entrance } of entering) {
      piece.removeAttribute(ENTERING_ATTRIBUTE);
      if (entrance === "trace") piece.removeAttribute("pathLength");
    }
  }, ENTRANCE_MS + 50);
}

/** Makes `live` match `next`, keeping every node that is already there. */
function grow(live: Node, next: Node, added: Element[]): void {
  const page = live.ownerDocument as Document;
  const current = Array.from(live.childNodes) as Node[];
  const wanted = Array.from(next.childNodes) as Node[];
  wanted.forEach((node, index) => {
    const old = current[index];
    if (old && old.nodeName === node.nodeName) {
      if (node.nodeType === 1) {
        syncAttributes(old as Element, node as Element);
        grow(old, node, added);
      } else if (old.nodeValue !== node.nodeValue) {
        old.nodeValue = node.nodeValue;
      }
      return;
    }
    const copy = page.importNode(node, true);
    if (old) live.replaceChild(copy, old);
    else live.appendChild(copy);
    if (copy.nodeType === 1) added.push(copy as Element);
  });
  for (const extra of current.slice(wanted.length)) live.removeChild(extra);
}

function syncAttributes(live: Element, next: Element): void {
  for (const { name, value } of Array.from(next.attributes)) {
    if (live.getAttribute(name) !== value) live.setAttribute(name, value);
  }
}

export type LiveFigure = {
  /**
   * Takes the longer text. False when the block closed or its code became
   * something the plugin does not draw: the caller then renders it normally.
   */
  extend: (text: string) => boolean;
  dispose: () => void;
};

export function mountLiveFigure(params: {
  root: HTMLElement;
  text: string;
  fence: OpenFigureFence;
  doc: Document;
  /** Runs a change that can move the text around the figure. */
  resize: (change: () => void) => void;
  /** A redraw found code the plugin does not draw. */
  onRefused: () => void;
}): LiveFigure | null {
  const { root, fence, doc } = params;
  const kind: FigureFenceKind = fence.kind;
  const win = doc.defaultView;
  const block = root.querySelector(
    `[data-llm-live-figure="${kind}"]`,
  ) as HTMLElement | null;
  const shell = block?.firstElementChild as HTMLElement | null;
  const preview = shell?.firstElementChild as HTMLElement | null;
  if (!win || !block || !shell || !preview) return null;
  block.classList.add("llm-copyable", "llm-copyable-flat-preview");
  shell.classList.add("llm-codeblock-flat-preview");

  let code = "";
  let page: Document | null = null;
  let frame: HTMLIFrameElement | null = null;
  let sizer: HTMLImageElement | null = null;
  let sizeObserver: ResizeObserver | null = null;
  let timer: number | null = null;
  let disposed = false;
  let refused = false;
  let lastDrawn = -Infinity;
  let interval = REDRAW_INTERVAL_MS;
  let captionText: string | null = null;
  let height = 0;

  const kindLabel = () =>
    kind === "svg"
      ? t("Drawing")
      : kind === "html"
        ? t("Web page")
        : t("Diagram");

  const showCaption = () => {
    const title =
      kind === "svg"
        ? parseSvgTitle(code)
        : kind === "html"
          ? parseHtmlTitle(code)
          : parseMermaidTitle(code);
    const text = [title, t("in progress…")].filter(Boolean).join(" · ");
    if (text === captionText) return;
    captionText = text;
    params.resize(() => {
      const caption = appendContentCaption(
        shell,
        { kind: kindLabel(), text },
        doc,
      );
      const dot = doc.createElement("span");
      dot.className = "llm-live-figure-dot";
      caption.insertBefore(dot, caption.firstChild);
    });
  };

  const setSheet = (id: string, css: string) => {
    const sheet = page?.getElementById(id);
    if (sheet && sheet.textContent !== css) sheet.textContent = css;
  };

  const syncSurface = (source: string) => {
    const surface: PreviewSurface = previewSurfaceSoFar(source);
    const theme: PreviewThemeKey =
      surface === "themed" ? getPreviewThemeKey(doc, preview) : "light";
    if (preview.getAttribute(PREVIEW_SURFACE_ATTRIBUTE) !== surface) {
      params.resize(() =>
        preview.setAttribute(PREVIEW_SURFACE_ATTRIBUTE, surface),
      );
    }
    frame?.setAttribute(PREVIEW_THEME_ATTRIBUTE, theme);
    return { surface, theme, named: needsPreviewThemeSheet(source) };
  };

  /** The frame lies exactly over the picture the finished block will show. */
  const coverSizer = () => {
    if (!sizer || !frame) return;
    frame.style.left = `${sizer.offsetLeft}px`;
    frame.style.top = `${sizer.offsetTop}px`;
    frame.style.width = `${sizer.offsetWidth}px`;
    frame.style.height = `${sizer.offsetHeight}px`;
  };

  const mountFrame = () => {
    if (kind === "mermaid" || frame) return;
    frame = createLiveFigureFrame(
      doc,
      kindLabel(),
      FRAME_SHEET[kind],
      (loaded) => {
        page = loaded;
        if (kind === "html") {
          // As the finished page: the chat's font, and no margin on the chat.
          const style = win.getComputedStyle(preview);
          const rules = buildChatMatchRules({
            readFont: () =>
              style
                ? `${style.fontSize}/${style.lineHeight} ${style.fontFamily}`
                : "",
            readBackground: () => readChatBackground(doc, preview),
          });
          const match = loaded.createElement("style");
          match.textContent = rules;
          loaded.head?.insertBefore(match, loaded.head.firstChild);
        }
        redraw();
      },
    );
    if (kind === "html") frame.style.height = "0px";
    preview.appendChild(frame);
  };

  const drawSvg = (): boolean => {
    const partial = completePartialSvg(code);
    if (!partial) return true;
    const markup = buildSafeSvgMarkup(partial);
    if (!markup) return false;
    const { theme, named } = syncSurface(markup);
    if (!sizer) {
      const opening = markup.match(/<svg\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i)?.[0];
      if (!opening) return true;
      const picture = doc.createElement("img");
      picture.alt = "";
      picture.addEventListener("load", () => params.resize(coverSizer), true);
      picture.src = svgMarkupToDataUri(
        `${opening.replace(/\/?>$/, ">")}</svg>`,
      );
      sizer = picture;
      params.resize(() => preview.insertBefore(picture, frame));
      const Observer = (
        win as unknown as { ResizeObserver?: typeof ResizeObserver }
      ).ResizeObserver;
      if (Observer) {
        sizeObserver = new Observer(coverSizer);
        sizeObserver.observe(picture);
      }
    }
    if (!page) return true;
    const next = parserFor(doc).parseFromString(markup, "image/svg+xml");
    const drawing = next.documentElement;
    // Keep the last good picture when this moment's code does not parse.
    if (!drawing || next.querySelector("parsererror")) return true;
    if (!drawing.hasAttribute("viewBox")) {
      const width = parseFloat(drawing.getAttribute("width") || "");
      const tall = parseFloat(drawing.getAttribute("height") || "");
      if (width > 0 && tall > 0)
        drawing.setAttribute("viewBox", `0 0 ${width} ${tall}`);
    }
    setSheet(
      "llm-live-theme",
      `html{color-scheme:${theme}}${named ? buildSvgPreviewThemeCss(theme) : ""}`,
    );
    if (named) drawing.setAttribute(SVG_THEME_ATTRIBUTE, theme);
    const holder = next.createElementNS("http://www.w3.org/1999/xhtml", "body");
    holder.appendChild(drawing);
    addPieces(page.body, holder);
    return true;
  };

  const drawHtml = (): boolean => {
    const markup = completePartialHtml(code);
    const { surface, theme, named } = syncSurface(markup);
    if (!page) return true;
    const next = parserFor(doc).parseFromString(markup, "text/html");
    const margin = surface === "themed" ? "0" : "12px 14px";
    setSheet(
      "llm-live-theme",
      `${buildHtmlPreviewThemeSheet(theme, surface, named || surface === "themed").replace(/<\/?style>/g, "")}body{margin:${margin}}`,
    );
    setSheet(
      "llm-live-page",
      Array.from(next.querySelectorAll("style"))
        .map((style) => (style as Element).textContent)
        .join("\n"),
    );
    next.querySelectorAll(INERT_PAGE_EXCLUDED).forEach((el) => el.remove());
    if (page.documentElement && next.documentElement)
      syncAttributes(page.documentElement, next.documentElement);
    syncAttributes(page.body, next.body);
    addPieces(page.body, next.body);
    const hasContent = Boolean(
      page.body.firstElementChild || page.body.textContent?.trim(),
    );
    const full = hasContent ? Math.ceil(measurePageHeight(page)) : 0;
    const shown = Math.min(FLAT_HTML_FOLD_HEIGHT, full);
    if (shown !== height) {
      height = shown;
      params.resize(() => {
        if (frame) frame.style.height = `${shown}px`;
      });
    }
    // A tall page folds at this height when it is finished. Until then the
    // view follows the part being written.
    if (full > shown) frame?.contentWindow?.scrollTo(0, full);
    return true;
  };

  let drawnDiagram = "";
  let diagram: SVGSVGElement | null = null;
  /** Every complete line lays the diagram out again. */
  const drawMermaid = async (): Promise<void> => {
    const source = completePartialMermaid(code);
    if (source === drawnDiagram || !source.includes("\n")) return;
    drawnDiagram = source;
    // Keep the last good picture when these lines do not make a diagram yet.
    const markup = await renderMermaidSourceToSvg(
      stackUnlinkedBoxes(source),
      doc,
      preview,
    ).catch(() => null);
    if (!markup || disposed || !isLiveDocument(doc)) return;
    params.resize(() => {
      const before = diagram && captureDiagram(diagram);
      const next = mountLiveMermaidSvg(preview, doc, markup);
      if (!next) return;
      diagram = next;
      moveDiagram(next, before, ENTRANCE_MS);
      // A new layout can be shorter; the text below must not bounce.
      height = Math.max(height, preview.offsetHeight);
      preview.style.minHeight = `${height}px`;
      preview.style.alignItems = "flex-start";
    });
  };

  const addPieces = (live: Element, next: Element) => {
    const added: Element[] = [];
    grow(live, next, added);
    if (live.getElementsByTagName("*").length > ENTRANCE_MAX_FIGURE_PIECES)
      return;
    enterAll(
      added.flatMap((piece) =>
        piece.localName === "svg" || piece.localName === "g"
          ? (Array.from(piece.querySelectorAll("*")) as Element[]).filter(
              (el) =>
                TRACED_SHAPES.has(el.localName) || el.localName === "text",
            )
          : [piece],
      ),
      win,
      () => !disposed && Boolean(frame?.isConnected),
    );
  };

  let drawing = false;
  const scheduleRedraw = () => {
    if (timer !== null || drawing || disposed) return;
    const wait = lastDrawn + interval - win.performance.now();
    timer = win.setTimeout(redraw, Math.max(0, wait));
  };

  const redraw = () => {
    timer = null;
    if (disposed || refused || !block.isConnected || !isLiveDocument(doc))
      return;
    const started = win.performance.now();
    showCaption();
    const finish = () => {
      lastDrawn = win.performance.now();
      interval = Math.max(
        REDRAW_INTERVAL_MS,
        (lastDrawn - started) * REDRAW_COST_FACTOR,
      );
    };
    if (kind === "mermaid") {
      drawing = true;
      const drawnCode = code;
      const isFirst = !diagram;
      void drawMermaid().finally(() => {
        drawing = false;
        finish();
        // The first diagram also loads the renderer, which happens once.
        if (isFirst) interval = REDRAW_INTERVAL_MS;
        if (code !== drawnCode) scheduleRedraw();
      });
      return;
    }
    const drawn = kind === "svg" ? drawSvg() : drawHtml();
    finish();
    if (!drawn) {
      refused = true;
      params.onRefused();
    }
  };

  const dispose = () => {
    disposed = true;
    if (timer !== null) win.clearTimeout(timer);
    sizeObserver?.disconnect();
  };

  const extend = (text: string): boolean => {
    if (disposed || refused) return false;
    const next = readOpenFigureCode(text, fence);
    if (next === null) return false;
    if (next === code) return true;
    code = next;
    scheduleRedraw();
    return true;
  };

  mountFrame();
  code = readOpenFigureCode(params.text, fence) ?? "";
  showCaption();
  timer = win.setTimeout(redraw, 0);
  return { extend, dispose };
}
