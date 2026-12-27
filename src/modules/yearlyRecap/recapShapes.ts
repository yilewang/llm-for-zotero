/**
 * The shapes three of the recap's pages draw from: the paper of the year, the
 * year's tokens and the biggest chat. Every play picks three different ones,
 * so no two recaps need look the same. In each shape one part is coloured,
 * and that part is the number the page is about.
 */
import {
  type Deco,
  GOLDEN,
  type Motion,
  type PlacedDot,
  type Point,
  RECAP_PALE as PALE,
  type Rect,
  sailAt,
  TAU,
} from "./recapDots";

export type RecapShapeId =
  | "flower"
  | "windmill"
  | "dna"
  | "moon"
  | "jellyfish"
  | "tree"
  | "hourglass"
  | "coffee";

export type ShapePage = "paper" | "tokens" | "bigchat";
export type RecapShapes = Record<ShapePage, RecapShapeId>;

export type ShapePen = {
  box: Rect;
  cx: number;
  cy: number;
  put: (
    x: number,
    y: number,
    r: number,
    c?: string,
    a?: number,
    m?: Motion,
  ) => void;
};

/** Draws `total` dots, `marked` of them in `color`. */
type DrawShape = (
  pen: ShapePen,
  dots: { total: number; marked: number; color: string },
) => Deco | null;

/** Three different shapes, none on the page that had it `last` time. */
export function drawRecapShapes(last: RecapShapes | null = null): RecapShapes {
  const ids = Object.keys(RECAP_SHAPES) as RecapShapeId[];
  const pick = (page: ShapePage, taken: RecapShapeId[]) => {
    const free = ids.filter((id) => id !== last?.[page] && !taken.includes(id));
    return free[Math.floor(Math.random() * free.length)];
  };
  const paper = pick("paper", []);
  const tokens = pick("tokens", [paper]);
  return { paper, tokens, bigchat: pick("bigchat", [paper, tokens]) };
}

/** Points of an even grid that lie inside a shape. */
function gridInside(
  inside: (u: number, v: number) => boolean,
  [x0, y0, x1, y1]: [number, number, number, number],
  step: number,
): Point[] {
  const points: Point[] = [];
  let row = 0;
  for (let v = y0 + step * 0.4; v < y1; v += step * 0.866, row++)
    for (let u = x0 + step * (0.4 + (row % 2) / 2); u < x1; u += step)
      if (inside(u, v)) points.push([u, v]);
  return points;
}

/** The spacing at which a shape holds exactly `count` evenly spread points. */
export function packInside(
  inside: (u: number, v: number) => boolean,
  box: [number, number, number, number],
  count: number,
): { points: Point[]; step: number } {
  const size = Math.max(box[2] - box[0], box[3] - box[1]);
  let lo = size / 500;
  let hi = size;
  let best: Point[] = [];
  let step = lo;
  for (let i = 0; i < 26; i++) {
    const middle = (lo + hi) / 2;
    const points = gridInside(inside, box, middle);
    if (points.length >= count) {
      best = points;
      step = middle;
      lo = middle;
    } else hi = middle;
  }
  return { points: best.slice(best.length - count), step };
}

/** Even, repeatable unevenness: a shape is the same on every visit. */
function createJitter(): () => number {
  let seed = 11;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/** A flat swirl that turns, like the seeds of a sunflower. */
function swirl(
  pen: ShapePen,
  at: { cx: number; cy: number; step: number; speed: number },
  count: number,
  color: string,
  ripple = false,
): void {
  for (let i = 0; i < count; i++)
    pen.put(0, 0, at.step * 0.36, color, 1, {
      k: "orb",
      cx: at.cx,
      cy: at.cy,
      R: at.step * 0.56 * Math.sqrt(i + 0.5),
      a: i * GOLDEN,
      w: at.speed,
      ky: 1,
      rot: 0,
      ripple,
      behind: false,
    });
}

const flower: DrawShape = (pen, { total, marked, color }) => {
  const { box, cx, cy, put } = pen;
  const others = total - marked;
  const reach = Math.min(box.w, box.h) * 0.475;
  const full = others >= 300;
  const petals = full ? 8 : 6;
  const core = reach * (full ? 0.3 : 0.27);
  const length = reach - core * 0.86;
  const half = reach * (full ? 0.245 : 0.31);
  const width = (u: number) =>
    half * Math.pow(Math.sin(Math.PI * Math.pow(u, 1.25)), 0.75);
  const fill = (count: number): Array<[number, number, number]> => {
    let lo = 1;
    let hi = reach;
    let best: Array<[number, number, number]> = [];
    for (let z = 0; z < 24; z++) {
      const step = (lo + hi) / 2;
      const points: Array<[number, number, number]> = [];
      for (let row = 0, l = step * 0.4; l < length; l += step * 0.866, row++) {
        const w = width(l / length);
        const across = Math.ceil(w / step) + 1;
        for (let k = -across; k <= across; k++) {
          const x = (k + (row % 2) / 2) * step;
          if (Math.abs(x) <= w) points.push([l, x, step]);
        }
      }
      if (points.length >= count) {
        best = points;
        lo = step;
      } else hi = step;
    }
    return best.slice(best.length - count);
  };
  for (let p = 0; p < petals; p++) {
    const count = Math.floor(others / petals) + (p < others % petals ? 1 : 0);
    for (const [l, x, step] of fill(count)) {
      const u = l / length;
      const edge = Math.abs(x) / (width(u) + 0.01);
      put(
        0,
        0,
        Math.min(step * 0.37, reach * 0.035),
        PALE,
        0.38 + 0.42 * u + 0.2 * edge * u,
        {
          k: "petal",
          cx,
          cy,
          r0: core * 0.86,
          l,
          x,
          u,
          p,
          f: (p / petals) * TAU - Math.PI / 2,
        },
      );
    }
  }
  const step = Math.min(
    reach * 0.09,
    (core * 0.78) / 0.56 / Math.sqrt(Math.max(1, marked)),
  );
  swirl(pen, { cx, cy, step, speed: -0.12 }, marked, color, true);
  return null;
};

const windmill: DrawShape = (pen, { total, marked, color }) => {
  const { box, cx, cy, put } = pen;
  const others = total - marked;
  const L = Math.min(box.w * 0.49, box.h * 0.41);
  const T = L * 1.34;
  const hub = cy - (L + T) / 2 + L;
  const perSail = Math.round(others * 0.158);
  const sail = packInside(() => true, [L * 0.24, 0, L, L * 0.33], perSail);
  const tower = packInside(
    (u, v) => Math.abs(u) <= L * (0.17 + (0.2 * v) / T),
    [-L * 0.4, L * 0.1, L * 0.4, T],
    others - 4 * perSail,
  );
  for (const [u, v] of tower.points)
    put(cx + u, hub + v, Math.min(tower.step * 0.36, L * 0.05), PALE, 0.45, {
      k: "wave",
      z: -1,
    });
  for (let blade = 0; blade < 4; blade++)
    for (const [l, x] of sail.points)
      put(0, 0, Math.min(sail.step * 0.37, L * 0.05), PALE, 1, {
        k: "sail",
        cx,
        cy: hub,
        l,
        x,
        f: (blade * Math.PI) / 2 + 0.35,
      });
  const step = Math.min(L * 0.09, (L * 0.17) / 0.56 / Math.sqrt(marked));
  swirl(pen, { cx, cy: hub, step, speed: 0.3 }, marked, color);
  return (g, t) => {
    const a = sailAt(t) + 0.35;
    g.strokeStyle = PALE;
    g.lineWidth = 2;
    g.globalAlpha *= 0.6;
    g.beginPath();
    for (let blade = 0; blade < 4; blade++) {
      const f = a + (blade * Math.PI) / 2;
      const c = Math.cos(f);
      const s = Math.sin(f);
      g.moveTo(cx + L * 0.17 * c, hub + L * 0.17 * s);
      g.lineTo(cx + L * c, hub + L * s);
    }
    g.moveTo(cx - L * 0.62, hub + T + 3);
    g.lineTo(cx + L * 0.62, hub + T + 3);
    g.stroke();
  };
};

const dna: DrawShape = (pen, { total, marked, color }) => {
  const { box, cx, cy, put } = pen;
  const amplitude = 0.155;
  const fit = (a: number) =>
    Math.min(
      box.w / (Math.cos(a) + 2.2 * amplitude * Math.sin(a)),
      box.h / (Math.sin(a) + 2.2 * amplitude * Math.cos(a)),
    );
  let tilt = 0.3;
  let L = 0;
  for (let a = 0.3; a <= 1.15; a += 0.025)
    if (fit(a) > L) {
      L = fit(a);
      tilt = a;
    }
  L *= 0.96;
  const rungs = 22;
  const perRung = Math.max(4, Math.round((total * 0.245) / rungs));
  const strands = total - rungs * perRung;
  const size = L * 0.0071 * Math.min(1.9, Math.sqrt(988 / total));
  const spread = 0.0155;
  const points: Array<{
    u: number;
    e: number;
    rung: boolean;
    jx: number;
    jy: number;
  }> = [];
  for (let a = 0; a < rungs; a++)
    for (let b = 0; b < perRung; b++)
      points.push({
        u: (a + 0.5) / rungs,
        e: ((b + 1) / (perRung + 1)) * 2 - 1,
        rung: true,
        jx: 0,
        jy: 0,
      });
  for (let i = 0; i < strands; i++) {
    const q = spread * L * Math.sqrt((i * 0.618034) % 1);
    points.push({
      u: (i + 0.5) / strands,
      e: i % 2 ? 1 : -1,
      rung: false,
      jx: Math.cos(i * GOLDEN) * q,
      jy: Math.sin(i * GOLDEN) * q,
    });
  }
  points.sort((a, b) => a.u - b.u);
  const from = Math.round((total - marked) / 2);
  points.forEach((point, i) => {
    const on = i >= from && i < from + marked;
    put(0, 0, size * (on ? 1.3 : point.rung ? 0.8 : 1), on ? color : PALE, 1, {
      k: "dna",
      cx,
      cy,
      X: (point.u - 0.5) * L + point.jx,
      J: point.jy,
      A: amplitude * L * point.e,
      e: point.e,
      f: point.u * Math.PI * 4.2,
      c: Math.cos(tilt),
      s: -Math.sin(tilt),
      on,
      b: point.rung ? 0.42 : 0.72,
    });
  });
  return null;
};

// ---------------------------------------------- shapes in a box of one unit

type Place = (t: number, out: PlacedDot) => void;

/** Puts dots given in units of the shape, from -0.5 to 0.5 each way. */
function unitPen({ box, cx, cy, put }: ShapePen) {
  const size = Math.min(box.w, box.h) * 0.95;
  return (color: string, at: Place) =>
    put(cx, cy, 0, color, 1, { k: "shape", cx, cy, size, at });
}

/** Larger dots where there are fewer; the sizes below suit about 1000. */
const dotScale = (count: number, usual: number) =>
  Math.min(1.5, Math.max(0.8, Math.sqrt(usual / Math.max(1, count))));

/** The moon is the coloured part, the sea is the rest. */
const moon: DrawShape = (pen, { total, marked, color }) => {
  const dot = unitPen(pen);
  const others = total - marked;
  const big = dotScale(others, 927);
  const rows = Math.max(12, Math.round(22 * Math.sqrt(others / 927)));
  const weights = Array.from({ length: rows }, (_, row) => 1.6 - row / rows);
  const all = weights.reduce((a, b) => a + b, 0);
  let weight = 0;
  let done = 0;
  weights.forEach((w, row) => {
    weight += w;
    const count = Math.round((weight / all) * others) - done;
    done += count;
    const f = row / (rows - 1);
    for (let i = 0; i < count; i++) {
      const u = -0.5 + (i + (row % 2 ? 0.25 : 0.75)) / count;
      const glint = Math.exp(-((u / (0.09 + 0.12 * f)) ** 2));
      dot(PALE, (t, out) => {
        const swell =
          Math.sin(u * (17 - 8 * f) + f * 9 - t * 1.5) +
          0.5 * Math.sin(u * 31 - f * 14 + t * 1.1);
        out.x = u + 0.006 * f * Math.cos(u * 17 + f * 9 - t * 1.5);
        out.y = 0.08 + 0.37 * Math.pow(f, 1.25) + (0.004 + 0.013 * f) * swell;
        out.r = (0.0042 + 0.0055 * f) * big * (1 + 0.16 * swell + 0.25 * glint);
        out.a = 0.3 + 0.25 * f + 0.12 * swell + 0.45 * glint;
      });
    }
  });
  const step = Math.min(0.05, 0.155 / 0.56 / Math.sqrt(marked));
  for (let i = 0; i < marked; i++) {
    const q = step * 0.56 * Math.sqrt(i + 0.5);
    dot(color, (t, out) => {
      const a = i * GOLDEN + t * 0.08;
      out.x = q * Math.cos(a);
      out.y = -0.24 + q * Math.sin(a) + 0.006 * Math.sin(t * 0.7);
      out.r = step * 0.42 * (1 + 0.07 * Math.sin(q * 30 - t * 1.5));
    });
  }
  return null;
};

/** A swimming jellyfish; its glowing heart is the coloured part. */
const jellyfish: DrawShape = (pen, { total, marked, color }) => {
  const dot = unitPen(pen);
  const others = total - marked;
  const big = dotScale(others, 927);
  const bell = Math.round(others * 0.54);
  const arms = 11;
  const perArm = (others - bell) / arms;
  const middle = -0.17;
  const pulse = (t: number) => Math.sin(t * 1.5);
  const drift = (t: number) => 0.018 * Math.sin(t * 1.5 - 1);
  for (let i = 0; i < bell; i++) {
    const v = (i + 0.5) / bell;
    const down = Math.acos(1 - v * 1.12);
    const [across, up] = [Math.sin(down), Math.cos(down)];
    dot(PALE, (t, out) => {
      const p = pulse(t);
      const a = i * GOLDEN + t * 0.16;
      const z = across * Math.sin(a);
      out.x = 0.33 * (1 + 0.07 * p * v) * across * Math.cos(a);
      out.y = middle + 0.05 - 0.27 * (1 - 0.06 * p) * up + z * 0.055 + drift(t);
      out.r = 0.0072 * big * (1 + 0.3 * z);
      out.a = 0.5 + 0.3 * z + 0.2 * Math.pow(v, 6);
      out.z = z > 0 ? 0 : -1;
    });
  }
  for (let i = 0; i < others - bell; i++) {
    const arm = i % arms;
    const u = Math.floor(i / arms) / perArm;
    const x = ((arm - (arms - 1) / 2) / ((arms - 1) / 2)) * 0.27;
    const length = 0.42 + 0.13 * Math.sin(arm * 2.3);
    dot(PALE, (t, out) => {
      const p = pulse(t - u * 0.8);
      out.x =
        x * (1 + 0.07 * p) * (1 - 0.35 * u) +
        0.045 * u * Math.sin(u * 7 - t * 1.7 + arm * 0.6);
      out.y = middle + 0.1 + drift(t) + u * length + 0.01 * p;
      out.r = 0.0075 * big * (1 - 0.5 * u);
      out.a = 0.85 - 0.6 * u;
      out.z = -1;
    });
  }
  const glow = 0.0125 * dotScale(marked, 61);
  for (let i = 0; i < marked; i++) {
    const v = 1 - (2 * (i + 0.5)) / marked;
    const h = Math.sqrt(1 - v * v);
    dot(color, (t, out) => {
      const a = i * GOLDEN + t * 0.5;
      const z = h * Math.sin(a);
      out.x = 0.12 * h * Math.cos(a) * (1 + 0.06 * pulse(t));
      out.y = middle - 0.045 + 0.095 * v + drift(t);
      out.r = glow * (1 + 0.2 * z);
      out.a = 0.7 + 0.3 * z;
      out.z = 1;
    });
  }
  return null;
};

/** A tree in the wind; one branch is the coloured part. */
const tree: DrawShape = (pen, { total, marked, color }) => {
  const dot = unitPen(pen);
  const jitter = createJitter();
  const big = dotScale(total, 988);
  type Branch = { x: number; y: number; dx: number; dy: number; depth: number };
  const branches: Branch[] = [];
  const grow = (
    x: number,
    y: number,
    angle: number,
    length: number,
    depth: number,
  ) => {
    const dx = length * Math.sin(angle);
    const dy = -length * Math.cos(angle);
    branches.push({ x, y, dx, dy, depth });
    if (depth === 7) return;
    const spread = 0.3 + jitter() * 0.2;
    for (const side of [-1, 1])
      grow(
        x + dx,
        y + dy,
        angle + side * spread * (0.8 + jitter() * 0.5),
        length * (0.74 + jitter() * 0.1),
        depth + 1,
      );
  };
  const foot = 0.47;
  grow(0, foot, 0, 0.2, 0);

  /** How many dots a stretch gets, and how thick it is, by depth. */
  const density = [7, 4.5, 3, 2.2, 1.7, 1.5, 1.7, 2.4];
  const thickness = [0.034, 0.02, 0.012, 0.007, 0.005, 0.006, 0.01, 0.016];
  const weights = branches.map(
    ({ dx, dy, depth }) => Math.hypot(dx, dy) * density[depth],
  );
  const all = weights.reduce((a, b) => a + b, 0);
  const points: Array<{ x: number; y: number; depth: number }> = [];
  let weight = 0;
  branches.forEach(({ x, y, dx, dy, depth }, i) => {
    weight += weights[i];
    const upTo = Math.round((weight / all) * total);
    while (points.length < upTo) {
      const f = jitter();
      const w = thickness[depth] * (jitter() * 2 - 1);
      points.push({
        x: x + dx * f + w,
        y: y + dy * f + w * 0.4 * (depth > 4 ? jitter() * 3 - 1.5 : 0.2),
        depth,
      });
    }
  });
  const reach = Math.max(...points.map((point) => Math.abs(point.x)));
  const top = Math.min(...points.map((point) => point.y));
  const wide = Math.min(1, 0.49 / reach);
  const high = 0.96 / (foot - top);

  // Dots next to each other in the list share a branch. The coloured ones are
  // the run furthest from the trunk, nearest to the middle of the right side.
  let from = 0;
  let best = Infinity;
  for (let i = 0; i + marked <= total; i++) {
    let x = 0;
    let low = 0;
    for (let j = i; j < i + marked; j++) {
      x += points[j].x / marked;
      if (points[j].depth < 3) low += 1 / marked;
    }
    const score = low * 10 + Math.abs(x - reach / 2);
    if (score < best) [best, from] = [score, i];
  }
  points.forEach(({ x, y, depth }, i) => {
    const on = i >= from && i < from + marked;
    const h = (foot - y) * high;
    const px = x * wide;
    const py = foot - h;
    const r = (on ? 0.0095 : depth > 4 ? 0.0078 : 0.0068) * big;
    dot(on ? color : PALE, (t, out) => {
      const wind =
        Math.sin(t * 1.1 + h * 2.5) * 0.045 * h * h +
        Math.sin(t * 2.7 + px * 14 + py * 9) * 0.004 * Math.min(1, depth / 4);
      out.x = px + wind;
      out.y = py + wind * 0.25;
      out.r = r;
      out.a = on ? 1 : depth > 5 ? 0.9 : 0.55;
      out.z = on ? 1 : 0;
    });
  });
  return null;
};

/** An hourglass; the falling sand is the coloured part. */
const hourglass: DrawShape = (pen, { total, marked, color }) => {
  const dot = unitPen(pen);
  const others = total - marked;
  const big = dotScale(others, 927);
  const H = 0.43;
  const half = (v: number) =>
    0.022 +
    0.27 *
      Math.pow(
        Math.sin((Math.min(1, (Math.abs(v) / H) * 1.02) * Math.PI) / 2),
        1.5,
      );
  const side = Math.round(others * 0.08);
  const lid = Math.round(others * 0.039);
  const frame: Point[] = [];
  for (const sign of [-1, 1]) {
    for (let i = 0; i < side; i++) {
      const v = -H + (2 * H * (i + 0.5)) / side;
      frame.push([sign * (half(v) + 0.018), v]);
    }
    for (let i = 0; i < lid; i++)
      frame.push([-0.33 + (0.66 * (i + 0.5)) / lid, sign * (H + 0.028)]);
  }
  for (const [x, y] of frame)
    dot(PALE, (_t, out) => {
      out.x = x;
      out.y = y;
      out.r = 0.0062 * big;
    });
  const sand = others - frame.length;
  const above = Math.round(sand * 0.42);
  const inside = (u: number, v: number) => Math.abs(u) < half(v) - 0.004;
  const piles = [
    packInside(
      (u, v) => inside(u, v) && v > -0.25 - 0.3 * Math.abs(u),
      [-0.3, -0.34, 0.3, -0.02],
      above,
    ),
    packInside(
      (u, v) => inside(u, v) && v > 0.2 + Math.abs(u) * 0.55,
      [-0.3, 0.1, 0.3, H],
      sand - above,
    ),
  ];
  piles.forEach(({ points, step }, pile) => {
    for (const [u, v] of points)
      dot(PALE, (t, out) => {
        const wave = Math.sin(u * 22 + v * 14 - t * 1.6);
        out.x = pile ? u : u * (1 - 0.012 * wave);
        out.y = v + 0.003 * wave;
        out.r = step * 0.35 * (1 + 0.12 * wave);
        out.a = 0.55 + 0.1 * wave;
      });
  });
  const jitter = createJitter();
  const grain = 0.0095 * dotScale(marked, 61);
  for (let i = 0; i < marked; i++) {
    const aside = ((i * 0.618034) % 1) - 0.5;
    const lift = jitter() * 0.012;
    dot(color, (t, out) => {
      const k = (t * 0.42 + i / marked) % 1;
      if (k < 0.72) {
        out.x = aside * 0.016;
        out.y = -0.1 + 0.31 * Math.pow(k / 0.72, 1.35);
      } else {
        out.x = aside * 0.5 * ((k - 0.72) / 0.28);
        out.y = 0.2 + Math.abs(out.x) * 0.55 - lift;
      }
      out.r = grain;
      out.z = 1;
    });
  }
  return null;
};

/** A cup of coffee; the steam is the coloured part. */
const coffee: DrawShape = (pen, { total, marked, color }) => {
  const dot = unitPen(pen);
  const { points, step } = packInside(
    (u, v) => {
      const x = Math.abs(u + 0.04);
      const wall = 0.27 - 0.075 * Math.pow(Math.max(0, (v - 0.02) / 0.36), 2.2);
      if (v >= -0.04 && v <= 0.34 && x <= wall) return true;
      const ring = Math.hypot(u - 0.245, (v - 0.12) * 0.95);
      if (u > 0.195 && ring < 0.145 && ring > 0.085) return true;
      return v > 0.375 && v < 0.43 && x <= 0.38 - (v - 0.375) * 1.7;
    },
    [-0.5, -0.05, 0.5, 0.44],
    total - marked,
  );
  for (const [u, v] of points)
    dot(PALE, (t, out) => {
      const wave = Math.sin(u * 13 + v * 9 - t * 1.6);
      out.x = u + 0.02;
      out.y = v + 0.02;
      out.r = step * 0.37 * (1 + 0.15 * wave);
      out.a = 0.82 + 0.15 * wave;
    });
  const puff = 0.0125 * dotScale(marked, 61);
  for (let i = 0; i < marked; i++) {
    const wisp = i % 3;
    const at = Math.floor(i / 3) / (marked / 3);
    dot(color, (t, out) => {
      const f = (at + t * 0.09) % 1;
      out.x =
        -0.02 +
        (wisp - 1) * 0.12 +
        0.035 * Math.sin(f * 8 + wisp * 1.3 - t * 0.8) * (0.4 + f);
      out.y = -0.06 - f * (wisp === 1 ? 0.4 : 0.33);
      out.r = puff * (1 - 0.45 * f);
      out.a = Math.min(1, f * 8) * (1 - 0.75 * f * f);
    });
  }
  return null;
};

export const RECAP_SHAPES: Record<RecapShapeId, DrawShape> = {
  flower,
  windmill,
  dna,
  moon,
  jellyfish,
  tree,
  hourglass,
  coffee,
};
