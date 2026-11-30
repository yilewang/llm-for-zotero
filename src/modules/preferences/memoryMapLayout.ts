import {
  COLLECTION_PATH_SEPARATOR,
  type BriefingArea,
  type CollectionNode,
  type LibraryCollectionTree,
} from "../../services/memory/libraryBriefing";

/**
 * Geometry for the Library map on the Memory card. Research areas sit on the
 * left as a name ending in a dot; the collections they live in sit on the
 * right as a tree like Zotero's own collection pane. A line joins an area to
 * each collection it names; thicker lines carry more of the area's items.
 *
 * Only top-level collections show at first. Any folder with subfolders opens
 * on click, at any depth, and each line moves to the deepest folder of its
 * path that is showing. Top-level collections no area names fold into one
 * "in no area" row. A collection holding two or more areas gets a number.
 * Pure: the panel draws what this returns.
 */

export const MAP_WIDTH = 520;
const AREA_ROW = 36;
const COLLECTION_ROW = 26;
const TOP = 26;
/** The dot that ends each area name; lines start here. */
export const AREA_DOT_X = 240;
export const COLLECTION_X = 318;
export const INDENT = 18;

export type MapArea = { name: string; y: number };

export type MapRow = {
  /**
   * The row's own collection, as a string. Sibling collections may share a
   * name, so the path does not tell rows apart.
   */
  key: string;
  /** The collection path, parts joined by " › ". */
  path: string;
  label: string;
  depth: number;
  x: number;
  y: number;
  itemCount: number;
  childCount: number;
  expanded: boolean;
  /** How many research areas have a line to this row. */
  areaCount: number;
};

export type MapLink = {
  area: string;
  rowKey: string;
  /** Items the area has in this row (each counted once). */
  items: number;
};

export type MapGuide = {
  x: number;
  fromY: number;
  toY: number;
  ticks: number[];
};

export type MapLayout = {
  width: number;
  height: number;
  areas: MapArea[];
  rows: MapRow[];
  links: MapLink[];
  /** Vertical lines from an open folder down to its direct subfolders. */
  guides: MapGuide[];
  /** Top-level collections no area names. */
  unlinked: string[];
  unlinkedY: number | null;
};

export function layoutBriefingMap(params: {
  areas: readonly BriefingArea[];
  tree: LibraryCollectionTree;
  /** Keys of the rows the user opened. */
  expanded: ReadonlySet<string>;
}): MapLayout {
  const { areas, tree, expanded } = params;
  const topOf = (path: string) => path.split(COLLECTION_PATH_SEPARATOR)[0];
  const linkedTops = new Set(areas.flatMap((area) => area.where.map(topOf)));
  const tops = tree.roots.filter((root) => linkedTops.has(root.name));
  const unlinked = tree.roots
    .filter((root) => !linkedTops.has(root.name))
    .map((root) => root.name);

  type RowSpec = Omit<MapRow, "y" | "areaCount">;
  const specs: RowSpec[] = [];
  const nodeByKey = new Map<string, CollectionNode>();
  const add = (node: CollectionNode, depth: number) => {
    const key = String(node.collectionId);
    const open = expanded.has(key) && node.children.length > 0;
    nodeByKey.set(key, node);
    specs.push({
      key,
      path: node.path,
      label: node.name,
      depth,
      x: COLLECTION_X + depth * INDENT,
      itemCount: node.itemIds.size,
      childCount: node.children.length,
      expanded: open,
    });
    if (open) for (const child of node.children) add(child, depth + 1);
  };
  for (const root of tops) add(root, 0);
  const rowsByPath = new Map<string, RowSpec[]>();
  for (const spec of specs) {
    rowsByPath.set(spec.path, [...(rowsByPath.get(spec.path) || []), spec]);
  }

  // Each path's line goes to the deepest folder of the path that is showing;
  // a path that names two same-named folders has a line to each, carrying
  // the items that folder holds.
  const links: MapLink[] = [];
  for (const area of areas) {
    const itemsByRow = new Map<string, Set<number>>();
    for (const path of area.where) {
      const parts = path.split(COLLECTION_PATH_SEPARATOR);
      let rows: RowSpec[] = [];
      for (let depth = parts.length; depth >= 1 && !rows.length; depth--) {
        const prefix = parts.slice(0, depth).join(COLLECTION_PATH_SEPARATOR);
        rows = rowsByPath.get(prefix) || [];
      }
      const pathItems = tree.byPath.get(path)?.itemIds || new Set<number>();
      for (const row of rows) {
        const rowItems = nodeByKey.get(row.key)!.itemIds;
        const items = itemsByRow.get(row.key) || new Set<number>();
        for (const id of pathItems) if (rowItems.has(id)) items.add(id);
        itemsByRow.set(row.key, items);
      }
    }
    for (const [rowKey, items] of itemsByRow) {
      links.push({ area: area.name, rowKey, items: items.size });
    }
  }

  const rowCount = specs.length + (unlinked.length ? 1 : 0);
  const areaHeight = areas.length * AREA_ROW;
  const rowsHeight = rowCount * COLLECTION_ROW;
  const inner = Math.max(areaHeight, rowsHeight, AREA_ROW);
  const areaY = (i: number) =>
    TOP + (inner - areaHeight) / 2 + i * AREA_ROW + AREA_ROW / 2;
  const rowY = (i: number) =>
    TOP + (inner - rowsHeight) / 2 + i * COLLECTION_ROW + COLLECTION_ROW / 2;

  const rows: MapRow[] = specs.map((spec, i) => ({
    ...spec,
    y: rowY(i),
    areaCount: new Set(
      links.filter((link) => link.rowKey === spec.key).map((l) => l.area),
    ).size,
  }));

  const guides: MapGuide[] = [];
  rows.forEach((row, i) => {
    if (!row.expanded) return;
    const ticks: number[] = [];
    for (let k = i + 1; k < rows.length && rows[k].depth > row.depth; k++) {
      if (rows[k].depth === row.depth + 1) ticks.push(rows[k].y);
    }
    if (ticks.length) {
      guides.push({
        x: row.x + 6,
        fromY: row.y + 8,
        toY: ticks[ticks.length - 1],
        ticks,
      });
    }
  });

  return {
    width: MAP_WIDTH,
    height: TOP + inner + 6,
    areas: areas.map((area, i) => ({ name: area.name, y: areaY(i) })),
    rows,
    links,
    guides,
    unlinked,
    unlinkedY: unlinked.length ? rowY(specs.length) : null,
  };
}

/** A curve from an area's dot to just before a collection row's twisty. */
export function mapLinkPath(
  area: MapArea,
  row: Pick<MapRow, "x" | "y">,
): string {
  const x1 = AREA_DOT_X + 4;
  const x2 = row.x - 10;
  const mid = (x1 + x2) / 2;
  return `M${x1},${area.y} C${mid},${area.y} ${mid},${row.y} ${x2},${row.y}`;
}
