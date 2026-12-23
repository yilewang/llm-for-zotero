import { parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
const blocks = new Set([
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "hr",
]);

/**
 * The root citation registry reduced to the works it registers. Zotero's note
 * editor rewrites each work's cached CSL data whenever the work changes, so
 * only the URIs identify what the note cites.
 */
function registeredWorks(value: string): string {
  try {
    const entries = JSON.parse(decodeURIComponent(value));
    if (!Array.isArray(entries)) return value;
    return JSON.stringify(
      entries
        .map((entry) =>
          Array.isArray(entry?.uris) ? [...entry.uris].map(String).sort() : [],
        )
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  } catch {
    return value;
  }
}

/**
 * A list item's content, with the one plain paragraph Zotero's editor wraps
 * an item's text in read through: `<li><p>Item</p></li>` and `<li>Item</li>`
 * are the same item, and the editor saves the first for a note written as
 * the second.
 */
function listItemContent(node: DefaultTreeAdapterTypes.Element): Node[] {
  if (node.tagName !== "li") return node.childNodes;
  const significant = node.childNodes.filter(
    (n) =>
      n.nodeName !== "#text" ||
      (n as DefaultTreeAdapterTypes.TextNode).value.trim(),
  );
  const only = significant.length === 1 ? significant[0] : undefined;
  return only && "tagName" in only && only.tagName === "p" && !only.attrs.length
    ? only.childNodes
    : node.childNodes;
}

/**
 * A link's `rel` and `target` belong to Zotero's editor: it stores every link
 * without `target` and with its own `rel`, and re-saves an open note that way
 * after another writer saved it. The link is its `href`.
 */
function isEditorOwnedLinkAttribute(
  node: DefaultTreeAdapterTypes.Element,
  name: string,
): boolean {
  return node.tagName === "a" && (name === "rel" || name === "target");
}

// Zotero drops collapsible spaces at a paragraph boundary even when the
// first or last text lies inside ordinary formatting. An inline mark by
// itself is never a boundary: the space in <a>Study </a>results matters.
const inlineMarks = new Set([
  "a",
  "b",
  "em",
  "i",
  "s",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);

/**
 * A heading as the editor keeps it: it has no room for an equation or a
 * picture, so the editor moves the first one and what follows it into a
 * paragraph. Notes are still written with the heading whole, which keeps the
 * note's title whole until the editor has it.
 */
function splitHeading(node: Node): Node[] {
  if (!("tagName" in node) || !/^h[1-6]$/.test(node.tagName)) return [node];
  const holds = (n: Node): boolean =>
    "tagName" in n &&
    (n.tagName === "img" || hasClass(n, "math") || n.childNodes.some(holds));
  const at = node.childNodes.findIndex(holds);
  if (at < 0) return [node];
  return [
    { ...node, childNodes: node.childNodes.slice(0, at) },
    {
      ...node,
      nodeName: "p",
      tagName: "p",
      attrs: [],
      childNodes: node.childNodes.slice(at),
    },
  ];
}

/**
 * Preserve the representation used for stored checksums and action IDs.
 * When both sides of a read-back are available, compare their block edges
 * through formatting as the editor does. Citation and asset data still count.
 */
export function canonicalNoteHtml(
  html: string,
  options: {
    registryWorksOnly?: boolean;
    editorReadback?: boolean;
    splitHeadings?: boolean;
  } = {},
): string {
  const cmpCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  function children(
    rawNodes: Node[],
    preserve: boolean,
    startsBlock: boolean,
    endsBlock = startsBlock,
  ): unknown[] {
    // Drop #comment nodes BEFORE computing adjacent siblings so
    // `<p><!-- c --> hello</p>` canonicalizes identically to `<p>hello</p>`.
    const nodes = rawNodes
      .filter((n) => n.nodeName !== "#comment")
      .flatMap((n) => (options.splitHeadings ? splitHeading(n) : [n]));
    return nodes.flatMap((node, index): unknown[] => {
      const start =
        index === 0 ? startsBlock : blocks.has(nodes[index - 1].nodeName);
      const end =
        index === nodes.length - 1
          ? endsBlock
          : blocks.has(nodes[index + 1].nodeName);
      if (node.nodeName === "#text") {
        let value = (node as DefaultTreeAdapterTypes.TextNode).value;
        if (!preserve) {
          value = value.replace(/[\t\n\r\f ]+/g, " ");
          if (start) value = value.replace(/^ /, "");
          if (end) value = value.replace(/ $/, "");
        }
        return value ? [["text", value]] : [];
      }
      if (!("tagName" in node)) return [];
      const attrs = node.attrs
        .filter((attr) => !isEditorOwnedLinkAttribute(node, attr.name))
        .map(({ name, value, namespace }) => [namespace || "", name, value])
        .sort((a, b) => cmpCodeUnits(JSON.stringify(a), JSON.stringify(b)));
      const verbatim =
        preserve ||
        node.tagName === "pre" ||
        node.tagName === "code" ||
        node.attrs.some(
          (a) => a.name === "class" && a.value.split(/\s+/).includes("math"),
        );
      const block = blocks.has(node.tagName);
      const throughMark =
        options.editorReadback &&
        inlineMarks.has(node.tagName) &&
        !node.attrs.some(
          (a) => a.name === "style" || a.name.startsWith("data-"),
        );
      return [
        [
          node.tagName,
          attrs,
          children(
            listItemContent(node),
            verbatim,
            block || Boolean(throughMark && start),
            block || Boolean(throughMark && end),
          ),
        ],
      ];
    });
  }
  let nodes = parseFragment(html).childNodes;
  const metadata: unknown[] = [];
  // Only root Zotero containers are representation wrappers. Ordinary divs and
  // all citation/asset metadata remain meaningful.
  for (;;) {
    const significant = nodes.filter(
      (n) =>
        n.nodeName !== "#text" ||
        (n as DefaultTreeAdapterTypes.TextNode).value.trim(),
    );
    const root = significant.length === 1 ? significant[0] : undefined;
    if (!root || !("tagName" in root) || root.tagName !== "div") break;
    const legacy = root.attrs.some(
      (a) => a.name === "class" && /^zotero-note znv\d+$/.test(a.value),
    );
    const schema = root.attrs.some((a) => a.name === "data-schema-version");
    if (!legacy && !schema) break;
    metadata.push(
      ...root.attrs
        .filter(
          (a) =>
            !(schema && a.name === "data-schema-version") &&
            !(legacy && a.name === "class"),
        )
        .map((a) => [
          a.name,
          options.registryWorksOnly && a.name === "data-citation-items"
            ? registeredWorks(a.value)
            : a.value,
        ]),
    );
    nodes = root.childNodes;
  }
  const sortedMetadata = metadata.sort((a, b) =>
    cmpCodeUnits(JSON.stringify(a), JSON.stringify(b)),
  );
  return JSON.stringify([sortedMetadata, children(nodes, false, true)]);
}

/** What undo compares: the same before and after the editor saved the note. */
export function noteUndoIdentity(html: string): string {
  return canonicalNoteHtml(html, { splitHeadings: true });
}

/** Containers the editor has no place for: it keeps only what is in them. */
const transparentContainers = new Set([
  "div",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "figure",
  "figcaption",
  "center",
]);

const codeTags = new Set(["code", "kbd", "samp", "tt", "var"]);

/** Elements the editor puts in a paragraph when they stand on their own. */
const inlineContent = new Set([
  ...inlineMarks,
  ...codeTags,
  "abbr",
  "br",
  "cite",
  "del",
  "dfn",
  "font",
  "img",
  "input",
  "mark",
  "q",
  "small",
  "strike",
]);

const isElement = (node: Node | undefined): node is Element =>
  Boolean(node && "tagName" in node);

const isBlankText = (node: Node): boolean =>
  node.nodeName === "#text" &&
  !(node as DefaultTreeAdapterTypes.TextNode).value.trim();

const hasClass = (node: Element, name: string): boolean =>
  node.attrs.some(
    (a) => a.name === "class" && a.value.split(/\s+/).includes(name),
  );

/** Pictures, citations, highlights and equations: stored as written. */
const isInlineEmbed = (node: Element): boolean =>
  node.tagName === "img" ||
  ["math", "citation", "highlight", "underline"].some((name) =>
    hasClass(node, name),
  );

function element(
  tagName: string,
  childNodes: Node[],
  attrs: Element["attrs"] = [],
): Element {
  const node = {
    nodeName: tagName,
    tagName,
    attrs,
    namespaceURI: "http://www.w3.org/1999/xhtml",
    childNodes: [],
    parentNode: null,
  } as unknown as Element;
  return withChildren(node, childNodes);
}

function withChildren(node: Element, childNodes: Node[]): Element {
  node.childNodes = childNodes;
  for (const child of childNodes) child.parentNode = node;
  return node;
}

/** Formatting in the order the editor nests it, outermost first. */
type Mark = { rank: number; tag: string; attrs: Element["attrs"] };

function elementMarks(node: Element): Mark[] {
  const mark = (rank: number, tag: string, attrs: Mark["attrs"] = []) => ({
    rank,
    tag,
    attrs,
  });
  const style = (value: string) => [{ name: "style", value }];
  const struck = () => mark(3, "span", style("text-decoration: line-through;"));
  const { tagName } = node;
  if (codeTags.has(tagName)) return [mark(8, "code")];
  switch (tagName) {
    case "strong":
    case "b":
      return [mark(0, "strong")];
    case "em":
    case "i":
    case "cite":
    case "dfn":
    case "q":
      return [mark(1, "em")];
    case "u":
      return [
        mark(
          2,
          "u",
          node.attrs.filter((a) => a.name === "style"),
        ),
      ];
    case "s":
    case "del":
    case "strike":
      return [struck()];
    case "sub":
    case "sup":
      return [mark(4, tagName)];
    case "a":
      return node.attrs.some((a) => a.name === "href")
        ? [
            mark(
              7,
              "a",
              node.attrs.filter((a) =>
                ["href", "title", "rel", "target"].includes(a.name),
              ),
            ),
          ]
        : [];
  }
  const declared = node.attrs.find((a) => a.name === "style")?.value || "";
  return declared.split(";").flatMap((entry): Mark[] => {
    const at = entry.indexOf(":");
    const name = entry.slice(0, at).trim().toLowerCase();
    const value = entry.slice(at + 1).trim();
    if (at < 0 || !value) return [];
    if (name === "color") return [mark(5, "span", style(`color: ${value};`))];
    if (name === "background-color")
      return [mark(6, "span", style(`background-color: ${value};`))];
    if (name === "font-weight" && /^(bold(er)?|[5-9]\d{2,})$/.test(value))
      return [mark(0, "strong")];
    if (name === "font-style" && value === "italic") return [mark(1, "em")];
    if (name === "text-decoration" || name === "text-decoration-line") {
      if (value === "line-through") return [struck()];
      if (value === "underline") return [mark(2, "u")];
    }
    return [];
  });
}

const sameMarks = (a: Mark | Mark[], b: Mark | Mark[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const textNode = (value: string): Node =>
  ({
    nodeName: "#text",
    value,
    parentNode: null,
  }) as unknown as DefaultTreeAdapterTypes.TextNode;

/**
 * Inline content as the editor nests it: each run of text carries its marks
 * in one fixed order, and code carries no other mark.
 */
function editorInline(nodes: Node[]): Node[] {
  const runs: Array<{ marks: Mark[]; node?: Node; text: string }> = [];
  let hasBlock = false;
  const collect = (children: Node[], marks: Mark[]): void => {
    for (const child of children) {
      if (child.nodeName === "#text") {
        let text = (child as DefaultTreeAdapterTypes.TextNode).value.replace(
          /[\t\n\r\f ]+/g,
          " ",
        );
        const last = runs[runs.length - 1];
        if (
          last &&
          (last.node ? last.node.nodeName === "br" : last.text.endsWith(" "))
        )
          text = text.replace(/^ /, "");
        if (!text) continue;
        if (last && !last.node && sameMarks(last.marks, marks))
          last.text += text;
        else runs.push({ marks, text });
      } else if (isElement(child)) {
        // The editor has no checkboxes.
        if (child.tagName === "input") continue;
        if (child.tagName === "br" || isInlineEmbed(child)) {
          runs.push({ marks, node: child, text: "" });
          continue;
        }
        if (blocks.has(child.tagName)) hasBlock = true;
        let next = marks;
        for (const added of elementMarks(child)) {
          if (next.some((m) => m.tag === "code")) break;
          next =
            added.tag === "code"
              ? [added]
              : [...next.filter((m) => m.rank !== added.rank), added].sort(
                  (a, b) => a.rank - b.rank,
                );
        }
        collect(child.childNodes, next);
      }
    }
  };
  collect(nodes, []);
  if (hasBlock) return nodes;

  const top = element("p", []);
  const open: Array<{ mark: Mark; node: Element }> = [];
  for (const run of runs) {
    let shared = 0;
    while (
      shared < open.length &&
      shared < run.marks.length &&
      sameMarks(open[shared].mark, run.marks[shared])
    )
      shared++;
    open.length = shared;
    for (const mark of run.marks.slice(shared)) {
      const node = element(mark.tag, [], mark.attrs);
      append(open[open.length - 1]?.node || top, node);
      open.push({ mark, node });
    }
    append(open[open.length - 1]?.node || top, run.node || textNode(run.text));
  }
  return top.childNodes;
}

function append(parent: Element, child: Node): void {
  child.parentNode = parent;
  parent.childNodes.push(child);
}

/** A container's content: blocks, with loose text put in paragraphs. */
function editorBlocks(nodes: Node[]): Node[] {
  const out: Node[] = [];
  let loose: Node[] = [];
  const flush = () => {
    const content = editorInline(loose);
    out.push(
      ...(content.every(isBlankText) ? content : [element("p", content)]),
    );
    loose = [];
  };
  for (const node of nodes) {
    if (!isElement(node) || inlineContent.has(node.tagName)) {
      loose.push(node);
      continue;
    }
    flush();
    if (
      transparentContainers.has(node.tagName) &&
      node.attrs.every((a) => a.name === "class")
    )
      out.push(...editorBlocks(node.childNodes));
    else out.push(editorBlock(node));
  }
  flush();
  return out;
}

function editorBlock(node: Element): Element {
  switch (node.tagName) {
    case "p":
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      node.attrs = node.attrs.filter((a) => a.name !== "class");
      return withChildren(node, editorInline(node.childNodes));
    case "ul":
    case "ol":
    case "tbody":
    case "tr":
      return withChildren(
        node,
        node.childNodes.map((n) => (isElement(n) ? editorBlock(n) : n)),
      );
    case "li": {
      const content = withChildren(node, editorBlocks(node.childNodes));
      return withChildren(content, listItemContent(content));
    }
    case "blockquote":
    case "td":
    case "th": {
      const content = editorBlocks(node.childNodes);
      return withChildren(
        node,
        content.every(isBlankText) ? [element("p", [])] : content,
      );
    }
    case "table": {
      const sections = node.childNodes.filter((n) => !isBlankText(n));
      if (
        !sections.length ||
        !sections.every((n) => ["thead", "tbody", "tfoot"].includes(n.nodeName))
      )
        return node;
      const rows = sections.flatMap((n) => (n as Element).childNodes);
      return withChildren(node, [editorBlock(element("tbody", rows))]);
    }
    case "pre": {
      if (hasClass(node, "math")) return node;
      const only =
        node.childNodes.length === 1 ? node.childNodes[0] : undefined;
      const text =
        isElement(only) && only.tagName === "code" ? only.childNodes : [only];
      if (text.length !== 1 || text[0]?.nodeName !== "#text") return node;
      const { value } = text[0] as DefaultTreeAdapterTypes.TextNode;
      return element("pre", [
        // The editor keeps repeated spaces with non-breaking ones.
        textNode(value.replace(/ {2}/g, " \u00a0")),
      ]);
    }
    default:
      return node;
  }
}

/**
 * The note as Zotero's note editor stores it. An open note's editor loads
 * what another writer saved and saves its own form over it, so a note written
 * in any other form changes again right after the write. Covers what the
 * plugin's Markdown renderer produces and plain HTML structure; anything else
 * is left as it is.
 */
export function editorNoteHtml(html: string): string {
  const fragment = parseFragment(html);
  const significant = fragment.childNodes.filter((n) => !isBlankText(n));
  const root = significant.length === 1 ? significant[0] : undefined;
  if (
    isElement(root) &&
    root.tagName === "div" &&
    root.attrs.some(
      (a) =>
        a.name === "data-schema-version" ||
        (a.name === "class" && /^zotero-note znv\d+$/.test(a.value)),
    )
  )
    withChildren(root, editorBlocks(root.childNodes));
  else fragment.childNodes = editorBlocks(fragment.childNodes);
  const stored = serialize(fragment).normalize("NFC");
  // Already in that form: keep the text exactly as it was written.
  return canonicalNoteHtml(stored) === canonicalNoteHtml(html) ? html : stored;
}

export function noteHtmlMatches(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  const [a, b] = [actual, expected].map((html) =>
    canonicalNoteHtml(editorNoteHtml(html), {
      editorReadback: true,
      splitHeadings: true,
    }),
  );
  return a === b;
}
