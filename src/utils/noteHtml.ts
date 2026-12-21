import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode;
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
 * Preserve the representation used for stored checksums and action IDs.
 * When both sides of a read-back are available, compare their block edges
 * through formatting as the editor does. Citation and asset data still count.
 */
export function canonicalNoteHtml(
  html: string,
  options: { registryWorksOnly?: boolean; editorReadback?: boolean } = {},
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
    const nodes = rawNodes.filter((n) => n.nodeName !== "#comment");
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

export function noteHtmlMatches(actual: string, expected: string): boolean {
  const options = { editorReadback: true };
  return (
    canonicalNoteHtml(actual, options) === canonicalNoteHtml(expected, options)
  );
}
