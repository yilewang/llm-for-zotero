/**
 * One dot of the recap's pictures, and how it keeps moving while people read.
 */
export const RECAP_PALE = "#d9f2e6";
export const TAU = Math.PI * 2;
/** Turning by this much each time spreads dots evenly around a circle. */
export const GOLDEN = 2.39996;

export type Rect = { x: number; y: number; w: number; h: number };
export type Point = [number, number];

export type Motion =
  | {
      k: "orb";
      cx: number;
      cy: number;
      R: number;
      a: number;
      w: number;
      ky: number;
      rot: number;
      ripple: boolean;
      behind: boolean;
    }
  | {
      k: "ball";
      cx: number;
      cy: number;
      R: number;
      v: number;
      h: number;
      a: number;
      w: number;
    }
  | {
      k: "petal";
      cx: number;
      cy: number;
      r0: number;
      l: number;
      x: number;
      u: number;
      p: number;
      f: number;
    }
  | { k: "sun" }
  | { k: "hand"; th: number }
  | { k: "wave"; z: number }
  | { k: "sail"; cx: number; cy: number; l: number; x: number; f: number }
  | {
      k: "fly";
      cx: number;
      cy: number;
      X: number;
      Y: number;
      S: number;
      /** False keeps the wings fully open. */
      flap: boolean;
    }
  | {
      k: "dna";
      cx: number;
      cy: number;
      X: number;
      J: number;
      A: number;
      e: number;
      f: number;
      c: number;
      s: number;
      on: boolean;
      b: number;
    }
  | {
      k: "shape";
      cx: number;
      cy: number;
      size: number;
      /** Where the dot is in a shape one unit wide and high. */
      at: (t: number, out: PlacedDot) => void;
    }
  | { k: "icon"; cx: number; cy: number; X: number; Y: number; i: number }
  | { k: "off" };

export type RecapDot = {
  x: number;
  y: number;
  r: number;
  c: string;
  a: number;
  m: Motion;
};

export type Deco = (g: CanvasRenderingContext2D, t: number) => void;

/** The wind comes and goes; the sails slow down but never turn back. */
export const sailAt = (t: number) => t * 0.42 + 0.5 * Math.sin(t * 0.45);
export const flyLift = (t: number, S: number) => S * 0.022 * Math.sin(t * 1.2);
export const iconAt = (i: number, t: number) => ({
  rot: 0.05 * Math.sin(t * 1.1 + i * 1.7),
  dy: 4 * Math.sin(t * 1.3 + i * 1.4),
});

export type PlacedDot = {
  x: number;
  y: number;
  r: number;
  a: number;
  /** Behind (-1), among (0) or in front of (1) the others. */
  z: -1 | 0 | 1;
};

/** Where a dot is at time `t`, written into `out` so a frame allocates nothing. */
export function placeDot(dot: RecapDot, t: number, out: PlacedDot): PlacedDot {
  const m = dot.m;
  out.x = dot.x;
  out.y = dot.y;
  out.r = dot.r;
  out.a = dot.a;
  out.z = 0;
  switch (m.k) {
    case "orb": {
      const th = m.a + m.w * t;
      const ex = m.R * Math.cos(th);
      const ey = m.R * Math.sin(th) * m.ky;
      const c = Math.cos(m.rot);
      const s = Math.sin(m.rot);
      out.x = m.cx + ex * c - ey * s;
      out.y = m.cy + ex * s + ey * c;
      if (m.behind) out.z = Math.sin(th) < 0 ? -1 : 1;
      if (m.ripple) out.r *= 1 + 0.2 * Math.sin(m.R * 0.055 - t * 1.7);
      break;
    }
    case "ball": {
      const l = m.a + m.w * t;
      const X = m.h * Math.sin(l);
      const Z = m.h * Math.cos(l);
      const Y = m.v * 0.94 - Z * 0.34;
      const depth = (m.v * 0.34 + Z * 0.94 + 1) / 2;
      out.x = m.cx + m.R * (X * 0.95 - Y * 0.3);
      out.y = m.cy + m.R * (Y * 0.95 + X * 0.3);
      out.a *= 0.3 + 0.7 * depth;
      out.r *= 0.72 + 0.36 * depth;
      break;
    }
    case "petal": {
      const open = Math.sin(t * 0.8 - m.p * 0.8);
      const L = m.r0 + m.l * (1 + 0.045 * open);
      const f =
        m.f + t * 0.035 + 0.07 * m.u * m.u * Math.sin(t * 1.1 + m.p * 1.3);
      const x = m.x * (1 + 0.05 * open);
      const c = Math.cos(f);
      const s = Math.sin(f);
      out.x = m.cx + L * c - x * s;
      out.y = m.cy + L * s + x * c;
      out.r *= 1 + 0.14 * Math.sin(m.u * 7 - t * 1.8);
      break;
    }
    case "sun":
      out.r *= 1 + 0.025 * Math.sin(t * 1.3);
      break;
    case "hand": {
      const behind = (((t * 0.45 - m.th) % TAU) + TAU) % TAU;
      out.r *=
        1 +
        0.42 * Math.exp(-behind * 2.4) +
        0.13 * Math.sin(dot.x * 0.03 + dot.y * 0.02 - t * 1.8);
      break;
    }
    case "wave": {
      const v = Math.sin(dot.x * 0.022 + dot.y * 0.016 - t * 1.6);
      out.y = dot.y + v * 0.7;
      out.r *= 1 + 0.15 * v;
      out.z = m.z < 0 ? -1 : 0;
      break;
    }
    case "sail": {
      const f = m.f + sailAt(t);
      const c = Math.cos(f);
      const s = Math.sin(f);
      out.x = m.cx + m.l * c - m.x * s;
      out.y = m.cy + m.l * s + m.x * c;
      break;
    }
    case "fly": {
      out.x = m.cx + m.X;
      out.y = m.cy + m.Y + flyLift(t, m.S);
      if (m.flap) {
        const reach = Math.abs(m.X);
        out.x -= m.X * 0.2 * (1 - Math.cos(t * 2.4 + (reach / m.S) * 0.7));
        out.y -= reach * 0.07 * Math.sin(t * 2.4);
      }
      break;
    }
    case "dna": {
      const f = m.f + t * 0.7;
      const Y = m.A * Math.cos(f) + m.J;
      const z = m.e * Math.sin(f);
      out.x = m.cx + m.X * m.c - Y * m.s;
      out.y = m.cy + m.X * m.s + Y * m.c;
      out.r *= 1 + 0.3 * z;
      out.a *= m.on ? 1 : m.b + 0.28 * z;
      out.z = z > 0 ? 1 : 0;
      break;
    }
    case "shape":
      m.at(t, out);
      out.x = m.cx + out.x * m.size;
      out.y = m.cy + out.y * m.size;
      out.r *= m.size;
      break;
    case "icon": {
      const icon = iconAt(m.i, t);
      const c = Math.cos(icon.rot);
      const s = Math.sin(icon.rot);
      out.x = m.cx + m.X * c - m.Y * s;
      out.y = m.cy + icon.dy + m.X * s + m.Y * c;
      out.r *= 1 + 0.12 * Math.sin(m.X * 0.05 + m.Y * 0.04 - t * 1.7);
      break;
    }
    case "off":
      break;
  }
  return out;
}

export const newPlacedDot = (): PlacedDot => ({
  x: 0,
  y: 0,
  r: 0,
  a: 0,
  z: 0,
});

export function drawDots(
  g: CanvasRenderingContext2D,
  dots: RecapDot[],
  t: number,
  alpha = 1,
): void {
  const out = newPlacedDot();
  const layers: number[][][] = [[], [], []];
  const colors: string[][] = [[], [], []];
  for (const dot of dots) {
    placeDot(dot, t, out);
    layers[out.z + 1].push([out.x, out.y, out.r, out.a]);
    colors[out.z + 1].push(dot.c);
  }
  layers.forEach((layer, z) =>
    layer.forEach(([x, y, r, a], i) => {
      g.globalAlpha = alpha * Math.max(0, Math.min(1, a));
      g.fillStyle = colors[z][i];
      g.beginPath();
      g.arc(x, y, Math.max(0.1, r), 0, TAU);
      g.fill();
    }),
  );
}
