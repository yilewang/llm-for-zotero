/**
 * Drawing a figure (SVG drawing, HTML page) from code that is still being
 * written. The code is cut back to its last complete piece and its open tags
 * are closed, so each longer prefix draws the same figure with more in it.
 */

export type FigureFenceKind = "svg" | "html" | "mermaid";

export function figureFenceKind(lang: string): FigureFenceKind | null {
  switch (lang.toLowerCase()) {
    case "svg":
      return "svg";
    case "html":
    case "htm":
      return "html";
    case "mermaid":
    case "mmd":
      return "mermaid";
    default:
      return null;
  }
}

export type OpenFigureFence = {
  kind: FigureFenceKind;
  /** The opener's backticks or tildes; a closing line has at least as many. */
  fence: string;
  /** Where the figure's code starts in the text. */
  codeStart: number;
};

const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`~]*)[^\n]*$/;

function closesFence(line: string, fence: string): boolean {
  const text = line.trim();
  return text.length >= fence.length && /^(`+|~+)$/.test(text)
    ? text[0] === fence[0]
    : false;
}

/** The figure block that `text` ends inside of, or null. */
export function findOpenFigureFence(text: string): OpenFigureFence | null {
  let open: { fence: string; lang: string; codeStart: number } | null = null;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) {
      if (open && closesFence(text.slice(start), open.fence)) open = null;
      // Any other unfinished last line can still grow into something else.
      break;
    }
    const line = text.slice(start, newline);
    start = newline + 1;
    if (open) {
      if (closesFence(line, open.fence)) open = null;
      continue;
    }
    const opener = line.match(FENCE_LINE);
    if (opener) open = { fence: opener[1], lang: opener[2], codeStart: start };
  }
  const kind = open && figureFenceKind(open.lang);
  return open && kind
    ? { kind, fence: open.fence, codeStart: open.codeStart }
    : null;
}

/** The code so far, or null once the block's closing line has arrived. */
export function readOpenFigureCode(
  text: string,
  { fence, codeStart }: OpenFigureFence,
): string | null {
  const code = text.slice(codeStart);
  const lastNewline = code.lastIndexOf("\n");
  let start = 0;
  while (start <= lastNewline) {
    const newline = code.indexOf("\n", start);
    if (closesFence(code.slice(start, newline), fence)) return null;
    start = newline + 1;
  }
  if (closesFence(code.slice(start), fence)) return null;
  // The last line may be the closing fence, still being written.
  return /^[ \t]*[`~]+[ \t]*$/.test(code.slice(start))
    ? code.slice(0, start)
    : code;
}

function findTagEnd(source: string, start: number): number {
  let quote = "";
  for (let i = start + 1; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return i + 1;
    }
  }
  return -1;
}

/** SVG elements whose text shows while it is typed. */
const SVG_TEXT_ELEMENTS = new Set(["text", "tspan", "textPath"]);

/** Markup up to its last complete piece, closed; "" before the root opens. */
export function completePartialSvg(code: string): string {
  const stack: string[] = [];
  let cursor = 0;
  let end = 0;
  let sawRoot = false;
  while (cursor < code.length) {
    if (code[cursor] !== "<") {
      const next = code.indexOf("<", cursor);
      if (SVG_TEXT_ELEMENTS.has(stack[stack.length - 1])) {
        const text = code.slice(cursor, next < 0 ? undefined : next);
        end = cursor + text.replace(/&[^;]*$/, "").length;
      }
      if (next < 0) break;
      cursor = next;
      continue;
    }
    const literal = [
      ["<!--", "-->"],
      ["<![CDATA[", "]]>"],
      ["<?", "?>"],
    ].find(([opener]) => code.startsWith(opener, cursor));
    if (literal) {
      const close = code.indexOf(literal[1], cursor + literal[0].length);
      if (close < 0) break;
      cursor = end = close + literal[1].length;
      continue;
    }
    const tagEnd = findTagEnd(code, cursor);
    if (tagEnd < 0) break;
    const tag = code.slice(cursor, tagEnd);
    const name = tag.match(/^<\/?([\w:.-]+)/)?.[1];
    if (tag.startsWith("</")) stack.pop();
    else if (name && !tag.endsWith("/>")) stack.push(name);
    if (name) sawRoot = true;
    cursor = end = tagEnd;
  }
  if (!sawRoot) return "";
  const closers = stack.reverse().map((name) => `</${name}>`);
  return code.slice(0, end) + closers.join("");
}

/**
 * A page's markup and complete style rules so far. Scripts are left out: a
 * half-written one must not run, and the finished page brings its own.
 */
export function completePartialHtml(code: string): string {
  let html = code.replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, "");
  const comment = html.lastIndexOf("<!--");
  if (comment > html.lastIndexOf("-->")) html = html.slice(0, comment);
  const lower = html.toLowerCase();
  const style = lower.lastIndexOf("<style");
  if (style > lower.lastIndexOf("</style")) {
    const rule = html.lastIndexOf("}");
    return rule > style
      ? `${html.slice(0, rule + 1)}</style>`
      : html.slice(0, style);
  }
  const tag = html.lastIndexOf("<");
  return tag > html.lastIndexOf(">") ? html.slice(0, tag) : html;
}

/** Whether a stopped drawing has anything in it to look at. */
export function hasDrawnSvgContent(svg: string): boolean {
  return /<(?:path|rect|circle|ellipse|line|polyline|polygon|text|image|use)\b/i.test(
    svg.replace(/<defs\b[\s\S]*?(?:<\/defs\s*>|$)/gi, ""),
  );
}

/** Whether a stopped page has anything in it to look at. */
export function hasDrawnHtmlContent(html: string): boolean {
  const body = html
    .replace(/<(style|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return (
    /<(?:svg|img|canvas|input|button|hr)\b/i.test(body) ||
    Boolean(body.replace(/<[^>]*>/g, "").trim())
  );
}

const MERMAID_BLOCK_OPENER =
  /^\s*(?:subgraph|loop|alt|opt|par|critical|break|rect|box)\b/;

/**
 * The diagram's complete lines so far, with its open blocks closed. A line
 * still being written could name a box that is about to be called otherwise.
 */
export function completePartialMermaid(code: string): string {
  const lines = code
    .slice(0, code.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line.trim());
  // A block with nothing in it yet would be drawn as a box of its own.
  while (lines.length && MERMAID_BLOCK_OPENER.test(lines[lines.length - 1]))
    lines.pop();
  const open: string[] = [];
  for (const line of lines) {
    if (/^\s*(?:end|\})\s*$/.test(line)) open.pop();
    else if (/\{\s*$/.test(line)) open.push("}");
    else if (MERMAID_BLOCK_OPENER.test(line)) open.push("end");
  }
  return [...lines, ...open.reverse()].join("\n");
}

/** A flowchart line without the text inside its boxes. */
function withoutBoxText(line: string): string {
  let rest = line.replace(/"[^"]*"/g, "");
  for (let before = ""; before !== rest; ) {
    before = rest;
    rest = rest.replace(/\[[^[\]]*\]|\([^()]*\)|\{[^{}]*\}/g, "");
  }
  return rest.trim();
}

/**
 * Many models list every box of a flowchart first and its arrows last. Boxes
 * without arrows sit side by side, so the diagram would be a thin strip that
 * turns into a column at the end. Until a box has an arrow, an invisible link
 * keeps it after the box written before it. The links go last, so a style that
 * names an arrow by number still finds it.
 */
export function stackUnlinkedBoxes(source: string): string {
  const lines = source.split("\n");
  if (
    !lines.some((line) => /^\s*(?:flowchart|graph)\b/.test(line)) ||
    lines.some((line) => /^\s*subgraph\b/.test(line))
  )
    return source;
  const boxes: string[] = [];
  const linked = new Set<string>();
  for (const line of lines) {
    const bare = withoutBoxText(line);
    if (/--|==|-\.|~~~/.test(bare)) {
      for (const id of bare.split(/[^\w]+/)) linked.add(id);
    } else {
      const id = bare.match(/^(\w+)(?::::[\w-]+)?;?$/)?.[1];
      if (id && !boxes.includes(id)) boxes.push(id);
    }
  }
  const links = boxes.flatMap((id, index) =>
    index && !linked.has(id) ? [`${boxes[index - 1]} ~~~ ${id}`] : [],
  );
  return [...lines, ...links].join("\n");
}
