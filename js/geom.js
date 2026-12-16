// Pure helpers: smoothing, gesture classification, shape snapping.
// No DOM access here so it can be unit tested in Node.

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const alpha = (cut, dt) => {
  const tau = 1 / (2 * Math.PI * cut);
  return 1 / (1 + tau / dt);
};

// One Euro filter: heavy smoothing when slow (kills jitter), light when fast (kills lag).
export class OneEuro {
  constructor(minCutoff = 1.2, beta = 0.02, dCutoff = 1.0) {
    this.mc = minCutoff;
    this.b = beta;
    this.dc = dCutoff;
    this.x = null;
    this.dx = 0;
    this.t = null;
  }
  f(v, t) {
    if (this.x === null) {
      this.x = v;
      this.t = t;
      return v;
    }
    const dt = Math.max((t - this.t) / 1000, 1e-3);
    this.t = t;
    const d = (v - this.x) / dt;
    this.dx += alpha(this.dc, dt) * (d - this.dx);
    const cut = this.mc + this.b * Math.abs(this.dx);
    this.x += alpha(cut, dt) * (v - this.x);
    return this.x;
  }
  reset() {
    this.x = null;
  }
}

export class OneEuro2 {
  constructor(mc, b) {
    this.x = new OneEuro(mc, b);
    this.y = new OneEuro(mc, b);
  }
  f(p, t) {
    return { x: this.x.f(p.x, t), y: this.y.f(p.y, t) };
  }
  reset() {
    this.x.reset();
    this.y.reset();
  }
}

// p: 21 MediaPipe hand landmarks in pixel units (x*videoW, y*videoH) so distances are not skewed.
// prevPinching gives hysteresis so a pinch does not flicker at the threshold.
export function classify(p, prevPinching = false) {
  const size = Math.max(dist(p[0], p[9]), 1e-3);
  const ext = (tip, pip) => dist(p[tip], p[0]) > dist(p[pip], p[0]) * 1.05;
  const idx = ext(8, 6);
  const mid_ = ext(12, 10);
  const ring = ext(16, 14);
  const pinky = ext(20, 18);
  const pinchRatio = dist(p[4], p[8]) / size;
  const pinching = prevPinching ? pinchRatio < 0.42 : pinchRatio < 0.3;

  let g = 'other';
  if (pinching) g = 'pinch';
  else if (idx && !mid_ && !ring && !pinky) g = 'point';
  else if (idx && mid_ && !ring && !pinky) g = 'peace';
  else if (idx && mid_ && ring && pinky) g = 'open';
  else if (!idx && !mid_ && !ring && !pinky) g = 'fist';
  return { g, pinching, pinchRatio, size };
}

export function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
}

export function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

// Turns a rough hand-drawn path into a clean line, ellipse/circle or rectangle.
// Returns {kind, pts} or null when the path is not a recognisable shape.
export function snapShape(pts) {
  if (pts.length < 8) return null;
  const len = pathLength(pts);
  const bb = bbox(pts);
  const maxDim = Math.max(bb.w, bb.h);
  if (maxDim < 40) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const chord = dist(first, last);

  if (chord / len > 0.93) {
    return { kind: 'line', pts: [{ x: first.x, y: first.y }, { x: last.x, y: last.y }] };
  }

  const closed = chord < 0.22 * len;
  if (!closed || Math.min(bb.w, bb.h) < 25) return null;

  const rx = bb.w / 2;
  const ry = bb.h / 2;
  const rad = pts.map((p) => Math.hypot((p.x - bb.cx) / rx, (p.y - bb.cy) / ry));
  const mean = rad.reduce((a, b) => a + b, 0) / rad.length;
  const std = Math.sqrt(rad.reduce((a, b) => a + (b - mean) ** 2, 0) / rad.length);
  const perim = 2 * (bb.w + bb.h);
  const ratio = len / perim;

  // Rectangle: path hugs the bounding box (ratio near 1) and points sit close to its edges.
  if (ratio > 0.9) {
    const m = Math.min(bb.w, bb.h);
    let sum = 0;
    for (const p of pts) {
      sum += Math.min(p.x - bb.x0, bb.x1 - p.x, p.y - bb.y0, bb.y1 - p.y);
    }
    if (sum / pts.length / m < 0.09) {
      return {
        kind: 'rect',
        pts: [
          { x: bb.x0, y: bb.y0 },
          { x: bb.x1, y: bb.y0 },
          { x: bb.x1, y: bb.y1 },
          { x: bb.x0, y: bb.y1 },
          { x: bb.x0, y: bb.y0 },
        ],
      };
    }
  }

  // Ellipse / circle: points stay at a near constant normalised radius, path is ~0.78 of bbox perimeter.
  if (std < 0.1 && ratio > 0.68 && ratio < 0.9) {
    const circle = Math.abs(rx - ry) / Math.max(rx, ry) < 0.15;
    const a = circle ? (rx + ry) / 2 : rx;
    const b = circle ? (rx + ry) / 2 : ry;
    const out = [];
    for (let i = 0; i <= 48; i++) {
      const th = (i / 48) * Math.PI * 2;
      out.push({ x: bb.cx + a * Math.cos(th), y: bb.cy + b * Math.sin(th) });
    }
    return { kind: circle ? 'circle' : 'ellipse', pts: out };
  }
  return null;
}

// Wedge index (0 = top, clockwise) for a radial menu with n items.
export function wedgeIndex(dx, dy, n = 8) {
  const ang = Math.atan2(dy, dx) + Math.PI / 2 + Math.PI / n;
  const t = (ang + Math.PI * 4) % (Math.PI * 2);
  return Math.floor(t / ((Math.PI * 2) / n)) % n;
}
