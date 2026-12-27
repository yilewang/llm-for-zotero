/**
 * The recap's pictures. Every page arranges the same set of dots, so a page
 * change is the dots of one picture travelling to their places in the next.
 *
 * `layRecapScene` says where the dots of a page go, and `placeDot` in
 * recapDots.ts where a dot is at a given time.
 */
import {
  type Deco,
  drawDots,
  flyLift,
  GOLDEN,
  iconAt,
  type Point,
  RECAP_PALE,
  type RecapDot,
  type Rect,
  TAU,
} from "./recapDots";
import { RECAP_OTHER, type RecapAgentKind, type RecapData } from "./recapTypes";
import {
  drawRecapShapes,
  packInside,
  RECAP_SHAPES,
  type RecapShapes,
  type ShapePage,
  type ShapePen,
} from "./recapShapes";
import { createRecapText, type RecapPageId, type RecapText } from "./recapText";

export const RECAP_BACKGROUND = "#0c3b3a";
const HOT = "#ff9a6b";
const GOLD = "#ffd166";
const OTHERS_GREY = "#a9c4bb";
const PALE = RECAP_PALE;
const FONT = 'ui-rounded, -apple-system, "Segoe UI", system-ui, sans-serif';

/** More dots than this and a slow computer drops frames. */
const MAX_DOTS = 1200;
/**
 * With fewer dots a shape does not read as one, so in a quiet year it shows
 * shares rather than a dot for each question.
 */
const MIN_SHAPE_DOTS = 500;

export type RecapLabel = {
  x: number;
  y: number;
  text: string;
  align: CanvasTextAlign;
  size: number;
};

export type RecapScene = {
  dots: RecapDot[];
  labels: RecapLabel[];
  /** Drawn under the dots: outlines and stems the dots alone cannot show. */
  deco: Deco | null;
  /** The rings of the solar system. */
  orbits: Array<{ cx: number; cy: number; r: number; ky: number; rot: number }>;
  /** Where the share picture sits, and its scale. */
  picture: { x: number; y: number; scale: number } | null;
};

/** Counts turned into dots: one dot is `unit` questions. */
export type RecapDots = {
  data: RecapData;
  text: RecapText;
  unit: number;
  /** Dots that stand for the year's questions. */
  total: number;
  /** Dots of a drawn shape, and of the year's tokens. */
  shapeTotal: number;
  /** The shapes this play of the recap drew. */
  shapes: RecapShapes;
  /** Dots on the stage; the ones a page has no use for wait below it. */
  capacity: number;
  measure: CanvasRenderingContext2D;
  doc: Document;
};

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

export function createRecapDots(
  doc: Document,
  data: RecapData,
  zh: boolean,
  shapes: RecapShapes = drawRecapShapes(),
  shared = false,
): RecapDots {
  const unit = Math.max(1, Math.ceil(data.questions / MAX_DOTS));
  const total = Math.ceil(data.questions / unit);
  const shapeTotal = Math.max(total, MIN_SHAPE_DOTS);
  const scaled = (values: number[]) =>
    sum(values.map((value) => dotsFor(value, unit)));
  const needed = Math.max(
    shapeTotal,
    scaled(data.days.map((day) => day.count)),
    scaled(data.months.flatMap((month) => month.byModel)),
    ...[
      data.library.added,
      sum(data.highlights.map((highlight) => highlight.count)),
      sum(data.agent.map((work) => work.count)),
      sum(data.topics.map((topic) => topic.questions)),
    ].map((count) => Math.min(MAX_DOTS, count)),
  );
  const canvas = htmlCanvas(doc);
  return {
    data,
    text: createRecapText(data, unit, zh, shapes, shared),
    unit,
    total,
    shapeTotal,
    shapes,
    // The month chart's legend adds a few dots of its own.
    capacity: needed + 8,
    measure: canvas.getContext("2d")!,
    doc,
  };
}

export function htmlCanvas(doc: Document): HTMLCanvasElement {
  return doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
}

/** A count is never drawn as nothing. */
function dotsFor(count: number, unit: number): number {
  return count > 0 ? Math.max(1, Math.round(count / unit)) : 0;
}

/** How many of `count` one dot stands for, on a page that counts its own. */
export function recapDotUnit(dots: RecapDots, id: RecapPageId): number {
  const { data } = dots;
  const count =
    id === "library"
      ? data.library.added
      : id === "marks"
        ? sum(data.highlights.map((highlight) => highlight.count))
        : id === "agent"
          ? sum(data.agent.map((work) => work.count))
          : id === "topics"
            ? sum(data.topics.map((topic) => topic.questions))
            : 0;
  if (id === "tokens") return dots.shapeTotal;
  return Math.max(1, Math.ceil(count / (dots.capacity - 8)));
}

/** The pages this year has something to show on, in order. */
export function recapPages(data: RecapData): RecapPageId[] {
  const shown: Array<[RecapPageId, boolean]> = [
    ["cover", true],
    ["first", data.first !== null],
    ["year", true],
    ["hours", data.questions >= 100],
    ["paper", (data.topPaper?.questions || 0) >= 5],
    ["topics", data.topics.length >= 2],
    ["models", data.models.length > 0],
    ["months", data.months.filter((month) => month.questions).length >= 2],
    ["tokens", data.tokens > 0],
    ["runtimes", data.runtimes.length >= 2],
    ["bigchat", data.biggestChat !== null],
    ["library", data.library.added >= 10],
    ["marks", sum(data.highlights.map((h) => h.count)) >= 30],
    ["agent", sum(data.agent.map((work) => work.count)) >= 20],
    ["share", true],
  ];
  return shown.filter(([, show]) => show).map(([id]) => id);
}

// ------------------------------------------------------------ shape helpers

function insidePolygon(shape: Point[], u: number, v: number): boolean {
  let inside = false;
  for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
    const [xi, yi] = shape[i];
    const [xj, yj] = shape[j];
    if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

/** The shape with every edge moved out by `by`. */
function growPolygon(shape: Point[], by: number): Point[] {
  const edges = shape.map(([x, y], i) => {
    const [nextX, nextY] = shape[(i + 1) % shape.length];
    const length = Math.hypot(nextX - x, nextY - y);
    const [dx, dy] = [(nextX - x) / length, (nextY - y) / length];
    return { x: x + dy * by, y: y - dx * by, dx, dy };
  });
  return edges.map((edge, i) => {
    const last = edges[(i + edges.length - 1) % edges.length];
    const along =
      ((edge.x - last.x) * edge.dy - (edge.y - last.y) * edge.dx) /
      (last.dx * edge.dy - last.dy * edge.dx);
    return [last.x + last.dx * along, last.y + last.dy * along];
  });
}

function insideEllipse(
  u: number,
  v: number,
  [x, y, a, b, turn]: [number, number, number, number, number],
): boolean {
  const dx = u - x;
  const dy = v - y;
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return ((dx * c + dy * s) / a) ** 2 + ((dy * c - dx * s) / b) ** 2 <= 1;
}

/** Corners in clockwise order. */
const AGENT_SHAPES: Record<RecapAgentKind, Point[]> = {
  tagged: [
    [-0.5, 0],
    [-0.24, -0.3],
    [0.5, -0.3],
    [0.5, 0.3],
    [-0.24, 0.3],
  ],
  filed: [
    [-0.5, -0.38],
    [-0.12, -0.38],
    [-0.02, -0.25],
    [0.5, -0.25],
    [0.5, 0.38],
    [-0.5, 0.38],
  ],
  notes: [
    [-0.36, -0.48],
    [0.14, -0.48],
    [0.36, -0.26],
    [0.36, 0.48],
    [-0.36, 0.48],
  ],
  imported: [
    [-0.15, -0.48],
    [0.15, -0.48],
    [0.15, 0],
    [0.38, 0],
    [0, 0.46],
    [-0.38, 0],
    [-0.15, 0],
  ],
};

// ------------------------------------------------------------------ scenes

type Pen = ShapePen & {
  dots: RecapDots;
  scene: RecapScene;
  label: (
    x: number,
    y: number,
    text: string,
    align?: CanvasTextAlign,
    size?: number,
    /** Longer text is cut to this width. */
    max?: number,
  ) => void;
  /** Small, repeatable unevenness, the same on every visit to a page. */
  jitter: () => number;
};

const labelFont = (size: number) => `500 ${size}px ${FONT}`;

function fitText(
  g: CanvasRenderingContext2D,
  text: string,
  size: number,
  max: number,
): string {
  g.font = labelFont(size);
  if (g.measureText(text).width <= max) return text;
  const letters = [...text];
  while (letters.length > 1) {
    letters.pop();
    const cut = `${letters.join("").trimEnd()}…`;
    if (g.measureText(cut).width <= max) return cut;
  }
  return text;
}

/** The year in figures, one dot per question. */
function sceneYearFigures(pen: Pen): void {
  const { box, dots } = pen;
  const canvas = htmlCanvas(dots.doc);
  const w = (canvas.width = Math.max(1, Math.ceil(box.w)));
  const h = (canvas.height = Math.max(1, Math.ceil(box.h)));
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const year = String(dots.data.year);
  const few = dots.total < 300;
  const font = (size: number) => `${few ? 500 : 800} ${size}px ${FONT}`;
  const stacked = box.h > box.w * 0.8;
  g.font = font(200);
  const width = g.measureText(stacked ? year.slice(0, 2) : year).width;
  const size = Math.min(
    ((200 * box.w) / width) * 0.98,
    stacked ? box.h * (few ? 0.52 : 0.58) : box.h * 1.1,
  );
  g.font = font(size);
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (stacked) {
    const gap = size * (few ? 0.46 : 0.39);
    g.fillText(year.slice(0, 2), w / 2, h / 2 - gap);
    g.fillText(year.slice(2), w / 2, h / 2 + gap);
  } else g.fillText(year, w / 2, h / 2);
  const pixels = g.getImageData(0, 0, w, h).data;
  const inside = (x: number, y: number) =>
    pixels[(Math.floor(y) * w + Math.floor(x)) * 4 + 3] > 128;
  let points: Point[] = [];
  let step = 2;
  for (; step < 60; step += 0.25) {
    points = [];
    for (let y = step / 2, row = 0; y < h; y += step * 0.87, row++)
      for (let x = step / 2 + ((row % 2) * step) / 2; x < w; x += step)
        if (inside(x, y)) points.push([x, y]);
    if (points.length <= dots.total) break;
  }
  if (!points.length) return;
  for (let i = 0; i < dots.total; i++) {
    const [x, y] = points[Math.floor((i * points.length) / dots.total)];
    pen.put(box.x + x, box.y + y, step * 0.38);
  }
}

/** The first question is the sun; the later ones on its paper circle it. */
function sceneFirst(pen: Pen): void {
  const { box, cx, cy, put, scene, jitter } = pen;
  const later = dotsFor(pen.dots.data.first!.later, pen.dots.unit);
  const ky = box.w > box.h * 1.25 ? 0.42 : 0.6;
  const rot = -0.3;
  const reach = Math.min(
    box.w * 0.49,
    (box.h * 0.5) / Math.hypot(ky * Math.cos(rot), Math.sin(rot)),
  );
  const rings = Math.max(2, Math.min(5, Math.ceil(later / 5)));
  put(cx, cy, reach * 0.17, HOT, 1, { k: "sun" });
  if (!later) return;
  let left = later;
  for (let ring = 0; ring < rings; ring++) {
    const r = reach * (0.36 + (0.62 * ring) / (rings - 1));
    const share = Math.max(
      1,
      Math.round((later * (ring + 1.6)) / ((rings * (rings + 2.2)) / 2)),
    );
    const count = ring === rings - 1 ? left : Math.min(left, share);
    left -= count;
    scene.orbits.push({ cx, cy, r, ky, rot });
    for (let i = 0; i < count; i++)
      put(0, 0, reach * (0.021 + 0.013 * jitter()), PALE, 1, {
        k: "orb",
        cx,
        cy,
        R: r,
        a: ((i + jitter() * 0.5) / count) * TAU + ring,
        w: 0.34 * Math.pow(r / (reach * 0.36), -1.5),
        ky,
        rot,
        ripple: false,
        behind: true,
      });
  }
}

/** A calendar: a row for each month, a cluster for each day. */
function sceneYear(pen: Pen): void {
  const { box, cy, put, label, dots } = pen;
  const { data, text, unit } = dots;
  const left = 38;
  const w = (box.w - left) / 31;
  const h = Math.min(box.h / 12, 34);
  const top = cy - h * 6;
  const k = Math.sqrt(w * h) * 0.125;
  for (let month = 0; month < 12; month++)
    label(box.x, top + h * (month + 0.5) + 4, text.monthName(month, "short"));
  const reach = (count: number) => k * (Math.sqrt(count) + 0.62);
  const clusters = data.days.map((day) => ({
    day,
    count: dotsFor(day.count, unit),
  }));
  for (const { day, count } of clusters) {
    const touches = clusters.some(
      (other) =>
        other.day !== day &&
        other.day.month === day.month &&
        w * Math.abs(other.day.day - day.day) <
          reach(count) + reach(other.count),
    );
    // Beside another busy day a cluster keeps to its own column.
    const r = Math.max(1, k * 0.62);
    const rx = touches ? Math.min(reach(count), w * 0.47) : reach(count);
    const ry = touches ? Math.min(reach(count) ** 2 / rx, h * 0.47) : rx;
    const size = Math.min(r, 0.62 * Math.sqrt((rx * ry) / count));
    for (let i = 0; i < count; i++) {
      const at = Math.sqrt(i / count);
      put(
        box.x +
          left +
          w * (day.day - 0.5) +
          (rx - size) * at * Math.cos(i * GOLDEN),
        top + h * (day.month + 0.5) + (ry - size) * at * Math.sin(i * GOLDEN),
        size,
        day === data.busiestDay ? HOT : PALE,
      );
    }
  }
}

/** A clock face with an arm for every hour. */
function sceneHours(pen: Pen): void {
  const { box, cx, cy, put, label, dots } = pen;
  const { data, text } = dots;
  const hours = data.hours.map((count) => dotsFor(count, dots.unit));
  const outer = Math.min(box.w, box.h) / 2 - 16;
  const inner = outer * 0.42;
  // As many dots side by side as lets them be largest.
  const { abreast, step } = [2, 3, 4]
    .map((side) => ({
      abreast: side,
      step: Math.min(
        (inner * 0.262) / side,
        (outer - inner) / (Math.max(...hours) / side),
      ),
    }))
    .reduce((best, next) => (next.step > best.step ? next : best));
  hours.forEach((count, hour) => {
    const a = (hour / 24) * TAU - Math.PI / 2;
    for (let i = 0; i < count; i++) {
      const r = inner + Math.floor(i / abreast) * step;
      const side = ((i % abreast) - (abreast - 1) / 2) * step;
      const x = cx + r * Math.cos(a) - side * Math.sin(a);
      const y = cy + r * Math.sin(a) + side * Math.cos(a);
      put(x, y, step * 0.4, hour === text.peakHour ? HOT : PALE, 1, {
        k: "hand",
        th: Math.atan2(y - cy, x - cx),
      });
    }
  });
  text.clock.forEach((name, i) => {
    const a = (i / 4) * TAU - Math.PI / 2;
    const r = outer * (i % 2 ? 0.2 : 0.17);
    label(cx + r * Math.cos(a), cy + r * Math.sin(a) + 4, name, "center", 11);
  });
}

/** Named rows of dots, as many to a line as fit. */
function sceneRows(
  pen: Pen,
  rows: Array<{ name: string; value: string; count: number; color: string }>,
  size: number,
  valueSize: number,
  gap: number,
): void {
  const { box, cy, put, label, dots } = pen;
  let step = 14;
  let across = 1;
  let lines = 0;
  for (; step > 3; step -= 0.25) {
    across = Math.floor(box.w / step);
    lines = sum(rows.map((row) => Math.ceil(row.count / across)));
    if (lines * step + rows.length * (26 + gap) <= box.h) break;
  }
  let y = cy - (lines * step + rows.length * (26 + gap)) / 2;
  for (const row of rows) {
    dots.measure.font = labelFont(valueSize);
    const room = box.w - dots.measure.measureText(row.value).width - 12;
    label(box.x, y + 16, row.name, "left", size, room);
    label(box.x + box.w, y + 16, row.value, "right", valueSize);
    y += 26;
    for (let i = 0; i < row.count; i++)
      put(
        box.x + ((i % across) + 0.5) * step,
        y + (Math.floor(i / across) + 0.5) * step,
        step * 0.38,
        row.color,
      );
    y += Math.ceil(row.count / across) * step + gap;
  }
}

/** Twelve columns, coloured by model, with the month's tokens below. */
function sceneMonths(pen: Pen): void {
  const { box, put, label, dots } = pen;
  const { data, text, unit } = dots;
  const months = data.months.map((month) =>
    month.byModel.map((count) => dotsFor(count, unit)),
  );
  const w = box.w / 12;
  const tallest = Math.max(1, ...months.map(sum));
  const wide = box.w > 400;
  const abreast = wide ? 5 : 4;
  // The first three models keep their colour; the rest share one.
  const together = data.models.length > 4;
  const color = (i: number) =>
    together && i >= 3 ? OTHERS_GREY : data.models[i].color;
  const legend = data.models
    .slice(0, together ? 3 : 4)
    .map((model, i) => ({ name: text.modelName(model.name), color: color(i) }));
  if (together) legend.push({ name: text.others, color: OTHERS_GREY });
  const lines: Array<typeof legend> = [[]];
  const xs = new Map<(typeof legend)[number], number>();
  let x = 0;
  dots.measure.font = labelFont(13);
  for (const entry of legend) {
    const entryWidth = dots.measure.measureText(entry.name).width + 32;
    if (x && x + entryWidth > box.w + 12) {
      lines.push([]);
      x = 0;
    }
    xs.set(entry, x);
    lines[lines.length - 1].push(entry);
    x += entryWidth;
  }
  const legendHeight = lines.length * 22 + 12;
  const step = Math.min(
    (w - 4) / abreast,
    (box.h - legendHeight - 62) / Math.ceil(tallest / abreast),
  );
  const base = box.y + box.h - 42;
  const top = base - Math.ceil(tallest / abreast) * step - 22 - legendHeight;
  lines.forEach((line, row) => {
    for (const entry of line) {
      const at = box.x + xs.get(entry)!;
      put(at + 5, top + row * 22 + 10, 5, entry.color);
      label(at + 16, top + row * 22 + 14.5, entry.name, "left", 13);
    }
  });
  months.forEach((counts, month) => {
    const centre = box.x + w * (month + 0.5);
    let i = 0;
    counts.forEach((count, model) => {
      for (let k = 0; k < count; k++, i++)
        put(
          centre + ((i % abreast) - (abreast - 1) / 2) * step,
          base - step / 2 - Math.floor(i / abreast) * step,
          step * 0.4,
          color(model),
        );
    });
    label(
      centre,
      base + 17,
      text.monthName(month, wide ? "short" : "narrow"),
      "center",
      13,
    );
    if (!i) return;
    label(
      centre,
      base - Math.ceil(i / abreast) * step - 6,
      String(data.months[month].questions),
      "center",
      12,
    );
    label(
      centre,
      base + 35,
      text.shortTokens(data.months[month].tokens, true),
      "center",
      wide ? 12 : 10,
    );
  });
}

/** The shape this play drew for the page; `share` of its dots are coloured. */
function sceneShape(
  pen: Pen,
  page: ShapePage,
  share: number,
  color: string,
): void {
  const { shapeTotal: total, shapes } = pen.dots;
  // The coloured part stays large enough to see, and leaves the rest its shape.
  const marked = Math.round(total * Math.min(0.4, Math.max(0.03, share)));
  pen.scene.deco = RECAP_SHAPES[shapes[page]](pen, { total, marked, color });
}

/** Fewer dots than this do not read as a planet. */
const MIN_PLANET_DOTS = 24;

/** A planet for each way of working, all to one scale. */
function sceneRuntimes(pen: Pen): void {
  const { box, cx, put, label, dots } = pen;
  const { data, text, shapeTotal } = dots;
  const least = (MIN_PLANET_DOTS / shapeTotal) * data.tokens;
  const large = data.runtimes.filter((runtime) => runtime.tokens > least);
  const share =
    (shapeTotal - MIN_PLANET_DOTS * (data.runtimes.length - large.length)) /
    sum(large.map((runtime) => runtime.tokens));
  const [lead, ...rest] = data.runtimes.map((runtime) => ({
    runtime,
    count: Math.max(
      MIN_PLANET_DOTS,
      runtime.tokens > least ? Math.floor(runtime.tokens * share) : 0,
    ),
  }));
  const h1 = rest.length > 2 ? box.h * 0.44 : box.h * 0.52;
  const w2 = box.w / Math.max(1, Math.min(2, rest.length));
  const h2 = (box.h - h1) / Math.ceil(rest.length / 2);
  const fit = (count: number, w: number, h: number) =>
    Math.min(w - 8, h - 46) / 2 / 0.58 / Math.sqrt(count + 1);
  const step = Math.min(
    16,
    fit(lead.count, box.w, h1),
    ...rest.map((entry) => fit(entry.count, w2, h2)),
  );
  const planet = (
    { runtime, count }: typeof lead,
    at: { x: number; y: number; h: number; speed: number; w: number },
  ) => {
    for (let i = 0; i < count; i++) {
      const v = 1 - (2 * (i + 0.5)) / count;
      put(0, 0, step * 0.34, runtime.color, 1, {
        k: "ball",
        cx: at.x,
        cy: at.y + (at.h - 42) / 2,
        R: step * 0.56 * Math.sqrt(count),
        v,
        h: Math.sqrt(1 - v * v),
        a: i * GOLDEN,
        w: at.speed,
      });
    }
    label(
      at.x,
      at.y + at.h - 24,
      `${text.runtimeName(runtime.name)}${text.comma}${text.shortTokens(runtime.tokens)}`,
      "center",
      14,
      at.w,
    );
    label(
      at.x,
      at.y + at.h - 7,
      text.questions(runtime.questions),
      "center",
      12,
    );
  };
  planet(lead, { x: cx, y: box.y, h: h1, speed: 0.3, w: box.w });
  rest.forEach((entry, i) => {
    const alone = rest.length % 2 === 1 && i === rest.length - 1;
    planet(entry, {
      x: alone ? cx : box.x + w2 * ((i % 2) + 0.5),
      y: box.y + h1 + h2 * Math.floor(i / 2),
      h: h2,
      speed: (i % 2 ? -1 : 1) * (0.35 + 0.08 * i),
      w: w2 - 4,
    });
  });
}

/** Papers added each month, the waiting ones on top. */
function sceneLibrary(pen: Pen, unit: number): void {
  const { box, put, label, dots } = pen;
  const { months, waiting } = dots.data.library;
  const added = months.map((count) => dotsFor(count, unit));
  const w = box.w / 12;
  const step = Math.min(
    w / 2.5,
    (box.h - 24) / Math.ceil(Math.max(...added) / 2),
  );
  added.forEach((count, month) => {
    const waits = Math.min(count, dotsFor(waiting[month], unit));
    for (let i = 0; i < count; i++) {
      const isWaiting = i >= count - waits;
      put(
        box.x + w * (month + 0.5) + ((i % 2) - 0.5) * step,
        box.y + box.h - 28 - Math.floor(i / 2) * step,
        step * 0.4,
        isWaiting ? HOT : PALE,
        isWaiting ? 1 : 0.55,
      );
    }
    label(
      box.x + w * (month + 0.5),
      box.y + box.h - 4,
      dots.text.monthName(month, box.w < 380 ? "narrow" : "short"),
      "center",
    );
  });
}

/** A butterfly: each highlight colour is a band as wide as its share. */
function sceneHighlights(pen: Pen, unit: number): void {
  const { box, cx, cy, put, scene, dots } = pen;
  const colors = dots.data.highlights.flatMap(({ color, count }) =>
    Array<string>(dotsFor(count, unit)).fill(color),
  );
  const S = Math.min(box.w / 2.02, box.h / 1.62);
  const by = cy + S * 0.03;
  const wing = packInside(
    (x, y) => {
      const u = x / S;
      const v = y / S;
      return (
        u > 0.05 &&
        (insideEllipse(u, v, [0.51, -0.36, 0.53, 0.31, -0.62]) ||
          insideEllipse(u, v, [0.36, 0.34, 0.4, 0.25, 0.75]))
      );
    },
    [0, -S, S, S],
    Math.ceil(colors.length / 2),
  );
  wing.points
    .sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]))
    .forEach(([u, v], i) => {
      for (const side of [1, -1]) {
        const j = i * 2 + (side < 0 ? 1 : 0);
        if (j < colors.length)
          put(0, 0, Math.min(wing.step * 0.38, S * 0.055), colors[j], 1, {
            k: "fly",
            cx,
            cy: by,
            X: u * side,
            Y: v,
            S,
            flap: true,
          });
      }
    });
  scene.deco = (g, t) => {
    const y = by + flyLift(t, S);
    g.strokeStyle = PALE;
    g.fillStyle = PALE;
    g.lineWidth = 2;
    g.lineCap = "round";
    g.beginPath();
    for (const side of [1, -1]) {
      g.moveTo(cx, y - S * 0.3);
      g.quadraticCurveTo(
        cx + side * S * 0.03,
        y - S * 0.6,
        cx + side * S * (0.17 + 0.02 * Math.sin(t * 2)),
        y - S * 0.72,
      );
    }
    g.stroke();
    g.beginPath();
    g.ellipse(cx, y + S * 0.02, S * 0.026, S * 0.34, 0, 0, TAU);
    g.fill();
  };
}

/** A shape for each kind of work, evenly filled, so bigger is more. */
function sceneAgent(pen: Pen, unit: number): void {
  const { box, put, label, scene, dots } = pen;
  const work = dots.data.agent;
  const columns = work.length > 1 ? 2 : 1;
  const w = box.w / columns;
  const h = box.h / Math.ceil(work.length / columns);
  const size = Math.min(w * 0.82, h - 76);
  const packed = work.map((entry, index) => {
    const shape = AGENT_SHAPES[entry.kind];
    return {
      ...entry,
      shape,
      index,
      fill: packInside(
        (u, v) => insidePolygon(shape, u, v),
        [-0.5, -0.5, 0.5, 0.5],
        dotsFor(entry.count, unit),
      ),
    };
  });
  const step = Math.min(22, ...packed.map((entry) => entry.fill.step * size));
  const icons = packed.map((entry) => {
    const { index } = entry;
    const bottom = box.y + h * (Math.floor(index / columns) + 1);
    const icon = {
      index,
      outline: growPolygon(
        entry.shape.map(([x, y]): Point => {
          const scale = step / entry.fill.step;
          return [x * scale, y * scale];
        }),
        step * 0.5,
      ),
      scale: step / entry.fill.step,
      cx: box.x + w * ((index % columns) + 0.5),
      cy: bottom - h + (h - 50) / 2,
      color: index ? PALE : HOT,
    };
    for (const [u, v] of entry.fill.points)
      put(0, 0, step * 0.37, icon.color, 1, {
        k: "icon",
        cx: icon.cx,
        cy: icon.cy,
        X: u * icon.scale,
        Y: v * icon.scale,
        i: index,
      });
    label(icon.cx, bottom - 24, dots.text.count(entry.count), "center", 19);
    label(icon.cx, bottom - 7, dots.text.agentKind[entry.kind], "center", 13);
    return icon;
  });
  scene.deco = (g, t) => {
    g.globalAlpha *= 0.45;
    g.lineWidth = 1.5;
    g.lineJoin = "round";
    for (const icon of icons) {
      const move = iconAt(icon.index, t);
      g.save();
      g.translate(icon.cx, icon.cy + move.dy);
      g.rotate(move.rot);
      g.strokeStyle = icon.color;
      g.beginPath();
      icon.outline.forEach(([x, y], i) =>
        i ? g.lineTo(x, y) : g.moveTo(x, y),
      );
      g.closePath();
      g.stroke();
      g.restore();
    }
  };
}

function createPen(dots: RecapDots, box: Rect): Pen {
  const scene: RecapScene = {
    dots: [],
    labels: [],
    deco: null,
    orbits: [],
    picture: null,
  };
  let seed = 7;
  return {
    dots,
    box,
    cx: box.x + box.w / 2,
    cy: box.y + box.h / 2,
    scene,
    put: (x, y, r, c = PALE, a = 1, m = { k: "wave", z: 0 }) =>
      scene.dots.push({ x, y, r, c, a, m }),
    label: (x, y, text, align = "left", size = 13, max) =>
      scene.labels.push({
        x,
        y,
        text: max ? fitText(dots.measure, text, size, max) : text,
        align,
        size,
      }),
    jitter: () => (seed = (seed * 16807) % 2147483647) / 2147483647,
  };
}

/** The dots of a page, laid out in `box`; `wide` puts the text beside it. */
export function layRecapScene(
  dots: RecapDots,
  id: RecapPageId,
  box: Rect,
  wide = false,
): RecapScene {
  const pen = createPen(dots, box);
  const { data, text, unit } = dots;
  const per = recapDotUnit(dots, id);
  switch (id) {
    case "cover":
      sceneYearFigures(pen);
      break;
    case "first":
      sceneFirst(pen);
      break;
    case "year":
      sceneYear(pen);
      break;
    case "hours":
      sceneHours(pen);
      break;
    case "paper":
      sceneShape(pen, id, data.topPaper!.questions / data.questions, HOT);
      break;
    case "topics":
      sceneRows(
        pen,
        data.topics.map((topic, i) => ({
          name: topic.name,
          value: text.count(topic.questions),
          count: dotsFor(topic.questions, per),
          color: i ? PALE : HOT,
        })),
        15,
        15,
        6,
      );
      break;
    case "models":
      sceneRows(
        pen,
        data.models.map((model) => ({
          name: text.modelName(model.name),
          value: model.tokens
            ? `${text.questions(model.questions)}${text.comma}${text.shortTokens(model.tokens)}`
            : text.questions(model.questions),
          count: dotsFor(model.questions, unit),
          color: model.name === RECAP_OTHER ? OTHERS_GREY : model.color,
        })),
        box.w < 350 ? 14 : 15,
        box.w < 350 ? 13 : 14,
        8,
      );
      break;
    case "months":
      sceneMonths(pen);
      break;
    case "tokens":
      sceneShape(pen, id, data.wroteTokens / data.tokens, GOLD);
      break;
    case "runtimes":
      sceneRuntimes(pen);
      break;
    case "bigchat":
      sceneShape(pen, id, data.biggestChat!.tokens / data.tokens, GOLD);
      break;
    case "library":
      sceneLibrary(pen, per);
      break;
    case "marks":
      sceneHighlights(pen, per);
      break;
    case "agent":
      sceneAgent(pen, per);
      break;
    case "share":
      scenePicturePage(pen, wide);
      break;
  }
  return pen.scene;
}

/** A flower, for the card that opens the recap. */
export function layRecapFlower(size: number): RecapDot[] {
  const dots: RecapDot[] = [];
  RECAP_SHAPES.flower(
    {
      box: { x: 0, y: 0, w: size, h: size },
      cx: size / 2,
      cy: size / 2,
      put: (x, y, r, c = PALE, a = 1, m = { k: "wave", z: 0 }) =>
        dots.push({ x, y, r, c, a, m }),
    },
    { total: 240, marked: 22, color: HOT },
  );
  return dots;
}

// ----------------------------------------------------------- share picture

export const RECAP_PICTURE = { width: 360, height: 450 };

/** A QR code of the plugin's website, one bit per module. */
const QR_ROWS = [
  "11111110011001001011101111111",
  "10000010001101110110101000001",
  "10111010110000100010101011101",
  "10111010111011101110101011101",
  "10111010110000101111101011101",
  "10000010100110111100001000001",
  "11111110101010101010101111111",
  "00000000110110011010000000000",
  "10111110011001100101001111100",
  "11010101101110000111101110001",
  "01101011101100110010000110000",
  "11001101101110100000101111010",
  "00100011110101111100100001100",
  "00010000111110101111111110001",
  "11000111010001011100110011100",
  "01111000110100001000000100010",
  "00110011111011100111000001100",
  "10010001110111001111111110101",
  "10111111011101110100101110100",
  "10011100100100101001111000010",
  "10110110000100010100111110111",
  "00000000100001001110100011111",
  "11111110011001111001101011100",
  "10000010110111011011100010000",
  "10111010100100100100111110111",
  "10111010110000000110100001111",
  "10111010111000011001111111110",
  "10000010011000011010100111010",
  "11111110101100000100001001100",
];

const cellAt = (i: number): Rect => ({
  x: 24 + (i % 3) * 104,
  y: 70 + Math.floor(i / 3) * 134,
  w: 104,
  h: 88,
});

type PictureCell = { id: RecapPageId; value: string; name: string };

/** Up to six of the year's shapes, one number each; the figures come last. */
function pictureCells(dots: RecapDots): PictureCell[] {
  const { data, text } = dots;
  const words = text.picture;
  const pages = recapPages(data);
  const cells: Array<PictureCell | false> = [
    pages.includes("paper") && {
      id: "paper",
      value: text.count(data.topPaper!.questions),
      name: words.onePaper,
    },
    pages.includes("tokens") && {
      id: "tokens",
      value: text.shortTokens(data.tokens),
      name: words.tokens,
    },
    pages.includes("bigchat") && {
      id: "bigchat",
      value: text.shortTokens(data.biggestChat!.tokens),
      name: words.oneChat,
    },
    pages.includes("hours") && {
      id: "hours",
      value: text.hour(text.peakHour),
      name: words.hour,
    },
    pages.includes("marks") && {
      id: "marks",
      value: text.count(text.highlightTotal),
      name: words.highlights,
    },
    // Stand-ins for a year without one of the shapes above.
    { id: "year", value: text.count(data.activeDays), name: words.days },
    pages.includes("models") && {
      id: "models",
      value: text.count(data.modelCount),
      name: words.models,
    },
  ];
  return [
    ...cells.filter((cell): cell is PictureCell => cell !== false).slice(0, 5),
    {
      id: "cover",
      value: text.count(data.questions),
      name: words.questions,
    },
  ];
}

/** What the picture says, for people who cannot see it. */
export function describeRecapPicture(dots: RecapDots): string {
  const { title, mostly } = dots.text.picture;
  return [
    title,
    mostly,
    ...pictureCells(dots).map((cell) => `${cell.value} ${cell.name}`),
  ]
    .filter(Boolean)
    .join(". ");
}

export type RecapPictureDraw = (
  g: CanvasRenderingContext2D,
  t: number,
  options?: { alpha?: number; withoutFigures?: boolean; still?: boolean },
) => void;

/** The share picture, drawn in 360 by 450 units. */
export function createRecapPicture(dots: RecapDots): RecapPictureDraw {
  const cells = pictureCells(dots).map((cell, i) => {
    const at = cellAt(i);
    // These are drawn large and scaled down, to keep their proportions.
    const scale =
      cell.id === "hours"
        ? 0.3
        : cell.id === "year" || cell.id === "models"
          ? 0.3
          : 1;
    const box =
      scale === 1
        ? { x: at.x + 4, y: at.y + 2, w: at.w - 8, h: at.h }
        : {
            x: -(at.w - 8) / 2 / scale,
            y: -at.h / 2 / scale,
            w: (at.w - 8) / scale,
            h: at.h / scale,
          };
    const scene = layRecapScene(dots, cell.id, box);
    // A saved picture catches one moment, so there the butterfly's wings are
    // fully open.
    const stillDots = scene.dots.map((dot) =>
      dot.m.k === "fly" ? { ...dot, m: { ...dot.m, flap: false } } : dot,
    );
    return { ...cell, at, scale, scene, stillDots };
  });
  const write = (
    g: CanvasRenderingContext2D,
    text: string,
    at: { x: number; y: number; size: number; weight?: number; max?: number },
    align: CanvasTextAlign = "left",
  ) => {
    g.fillStyle = PALE;
    g.textAlign = align;
    g.textBaseline = "alphabetic";
    let size = at.size;
    do {
      g.font = `${at.weight || 500} ${size}px ${FONT}`;
      size -= 0.5;
    } while (at.max && size > 8 && g.measureText(text).width > at.max);
    g.fillText(text, at.x, at.y);
  };
  const { title, mostly } = dots.text.picture;
  return (g, t, { alpha = 1, withoutFigures = false, still = false } = {}) => {
    g.globalAlpha = alpha;
    g.fillStyle = "#124a47";
    g.beginPath();
    g.roundRect(0, 0, RECAP_PICTURE.width, RECAP_PICTURE.height, 8);
    g.fill();
    write(g, title, { x: 24, y: 42, size: 27, weight: 350, max: 312 });
    write(g, mostly, { x: 24, y: 61, size: 13.5, max: 312 });
    for (const cell of cells) {
      const x = cell.at.x + cell.at.w / 2;
      const y = cell.at.y + cell.at.h;
      g.globalAlpha = alpha;
      write(
        g,
        cell.value,
        { x, y: y + 20, size: 18, weight: 650, max: 96 },
        "center",
      );
      write(g, cell.name, { x, y: y + 34, size: 12, max: 100 }, "center");
      if (withoutFigures && cell.id === "cover") continue;
      g.save();
      if (cell.scale !== 1) {
        g.translate(x, cell.at.y + 2 + cell.at.h / 2);
        g.scale(cell.scale, cell.scale);
      }
      cell.scene.deco?.(g, t);
      drawDots(g, still ? cell.stillDots : cell.scene.dots, t, alpha);
      g.restore();
    }
    g.globalAlpha = alpha * 0.25;
    g.fillStyle = PALE;
    g.fillRect(24, 346, 312, 1);
    g.globalAlpha = alpha;
    const side = 74;
    const left = 262;
    const module = side / (QR_ROWS.length + 4);
    g.fillStyle = "#fff";
    g.beginPath();
    g.roundRect(left, 359, side, side, 6);
    g.fill();
    g.fillStyle = "#0c2222";
    QR_ROWS.forEach((row, j) => {
      for (let i = 0; i < row.length; i++)
        if (row[i] === "1")
          g.fillRect(
            left + (i + 2) * module - 0.05,
            359 + (j + 2) * module - 0.05,
            module + 0.1,
            module + 0.1,
          );
    });
    g.globalAlpha = 1;
  };
}

/** The last page: the picture, with the stage's own dots as its "2026". */
function scenePicturePage(pen: Pen, wide: boolean): void {
  const { box, scene, dots } = pen;
  const scale = Math.min(
    box.w / RECAP_PICTURE.width,
    box.h / RECAP_PICTURE.height,
    1.35,
  );
  // Beside the words it keeps the right margin, and the credits get the rest.
  const x = box.x + (box.w - RECAP_PICTURE.width * scale) / (wide ? 1 : 2);
  const y = box.y + (box.h - RECAP_PICTURE.height * scale) / 2;
  scene.picture = { x, y, scale };
  const draw = createRecapPicture(dots);
  scene.deco = (g, t) => {
    const alpha = g.globalAlpha;
    g.save();
    g.translate(x, y);
    g.scale(scale, scale);
    draw(g, t, { alpha, withoutFigures: true });
    g.restore();
  };
  const cell = cellAt(pictureCells(dots).length - 1);
  const figures = layRecapScene(dots, "cover", {
    x: cell.x + 4,
    y: cell.y + 2,
    w: cell.w - 8,
    h: cell.h,
  });
  for (const dot of figures.dots)
    pen.put(x + dot.x * scale, y + dot.y * scale, dot.r * scale);
}
