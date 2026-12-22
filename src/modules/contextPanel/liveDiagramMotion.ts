/**
 * Motion for a diagram that is laid out again whenever a line is added: parts
 * that were already there glide to their new place, and new parts fade in.
 */

/** Larger diagrams change without motion, so they never slow Zotero. */
const MOTION_MAX_PARTS = 120;

const PARTS =
  "g.node, g.cluster, .edgeLabel, .edgePaths > *, path.flowchart-link, path.relation, " +
  "text.messageText, .messageLine0, .messageLine1, .actor, .loopText, .labelText, .note, .noteText, .activation0";

type Box = { x: number; y: number; width: number; height: number };

function partsByKey(svg: SVGSVGElement): Map<string, SVGGraphicsElement> {
  const parts = new Map<string, SVGGraphicsElement>();
  const seen = new Map<string, number>();
  for (const el of Array.from(
    svg.querySelectorAll(PARTS),
  ) as SVGGraphicsElement[]) {
    // Ids carry the id of the render they came from.
    const id = (el.id || el.getAttribute("data-id") || "").replace(
      /llmMermaid\d+-?/g,
      "",
    );
    const name = `${el.localName}|${id || `${el.getAttribute("class")}|${el.textContent?.trim()}`}`;
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    parts.set(`${name}|${count}`, el);
  }
  return parts;
}

function boxIn(el: Element, origin: DOMRect): Box {
  const box = el.getBoundingClientRect();
  return {
    x: box.x + box.width / 2 - origin.x,
    y: box.y + box.height / 2 - origin.y,
    width: box.width,
    height: box.height,
  };
}

export type DiagramSnapshot = Map<string, Box>;

/** Where every part of the mounted diagram is, relative to its block. */
export function captureDiagram(svg: SVGSVGElement): DiagramSnapshot | null {
  const parts = partsByKey(svg);
  const block = svg.closest(".llm-mermaid-preview");
  if (!block || parts.size > MOTION_MAX_PARTS) return null;
  const origin = block.getBoundingClientRect();
  const boxes: DiagramSnapshot = new Map();
  for (const [key, el] of parts) boxes.set(key, boxIn(el, origin));
  return boxes;
}

export function moveDiagram(
  svg: SVGSVGElement,
  before: DiagramSnapshot | null,
  duration: number,
): void {
  const win = svg.ownerDocument.defaultView;
  const block = svg.closest(".llm-mermaid-preview");
  if (!win || !block) return;
  if (win.matchMedia("(prefers-reduced-motion: reduce)")?.matches) return;
  const parts = partsByKey(svg);
  if (parts.size > MOTION_MAX_PARTS) return;
  const origin = block.getBoundingClientRect();
  // Read every place before the first animation, so layout runs once.
  const places = Array.from(parts, ([key, el]) => ({
    el,
    from: before?.get(key),
    to: boxIn(el, origin),
  }));
  const options = { duration, easing: "ease-out" };
  const scale = (svg.getScreenCTM()?.a || 1) as number;
  for (const { el, from, to } of places) {
    if (!from) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], options);
      continue;
    }
    const dx = (from.x - to.x) / scale;
    const dy = (from.y - to.y) / scale;
    const stretched =
      Math.abs(from.width - to.width) > 1 ||
      Math.abs(from.height - to.height) > 1;
    if (el.localName === "path" || el.localName === "line") {
      // A line that bends elsewhere cannot glide; it returns once the boxes
      // are almost in place.
      if (stretched || Math.hypot(dx, dy) > 1) {
        el.animate(
          [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }],
          options,
        );
      }
    } else if (Math.hypot(dx, dy) > 0.5) {
      el.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
        options,
      );
    }
  }
}
