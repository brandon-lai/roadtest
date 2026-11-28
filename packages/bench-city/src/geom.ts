/**
 * Polylines for lane centrelines, turn paths and walking routes.
 *
 * Headings are computed with the deterministic atan2 at build time, so a
 * vehicle following a path gets bit-identical poses on every platform.
 */
import { datan2, dcos, dsin, len, PI, wrapAngle } from '@roadtest/sim';

export type Pt = readonly [number, number];

export interface Polyline {
  /** Flat x0, y0, x1, y1, ... */
  readonly xy: Float64Array;
  /** Cumulative length at each vertex. */
  readonly cum: Float64Array;
  /** Heading of each segment. */
  readonly heads: Float64Array;
  readonly length: number;
  readonly count: number;
}

export function polyline(points: readonly Pt[]): Polyline {
  const clean: Pt[] = [];
  for (const p of points) {
    const last = clean[clean.length - 1];
    if (!last || len(p[0] - last[0], p[1] - last[1]) > 1e-6) clean.push(p);
  }
  if (clean.length < 2) throw new Error('A polyline needs two distinct points');
  const n = clean.length;
  const xy = new Float64Array(n * 2);
  const cum = new Float64Array(n);
  const heads = new Float64Array(n - 1);
  for (let i = 0; i < n; i++) {
    xy[i * 2] = clean[i]![0];
    xy[i * 2 + 1] = clean[i]![1];
    if (i > 0) {
      const dx = xy[i * 2]! - xy[(i - 1) * 2]!;
      const dy = xy[i * 2 + 1]! - xy[(i - 1) * 2 + 1]!;
      cum[i] = cum[i - 1]! + len(dx, dy);
      heads[i - 1] = datan2(dy, dx);
    }
  }
  return { xy, cum, heads, length: cum[n - 1]!, count: n };
}

function segAt(pl: Polyline, s: number): number {
  let lo = 0;
  let hi = pl.count - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pl.cum[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface Pose {
  x: number;
  y: number;
  heading: number;
}

/** Position and heading at arc length s (clamped to the ends). */
export function poseAt(pl: Polyline, s: number, out: Pose = { x: 0, y: 0, heading: 0 }): Pose {
  const sc = s <= 0 ? 0 : s >= pl.length ? pl.length : s;
  const i = segAt(pl, sc);
  const s0 = pl.cum[i]!;
  const s1 = pl.cum[i + 1]!;
  const t = s1 > s0 ? (sc - s0) / (s1 - s0) : 0;
  out.x = pl.xy[i * 2]! + (pl.xy[(i + 1) * 2]! - pl.xy[i * 2]!) * t;
  out.y = pl.xy[i * 2 + 1]! + (pl.xy[(i + 1) * 2 + 1]! - pl.xy[i * 2 + 1]!) * t;
  // Blend headings across a vertex so followers turn smoothly.
  const h = pl.heads[i]!;
  if (t > 0.5 && i + 1 < pl.heads.length) {
    out.heading = h + wrapAngle(pl.heads[i + 1]! - h) * (t - 0.5);
  } else if (t < 0.5 && i > 0) {
    out.heading = h + wrapAngle(pl.heads[i - 1]! - h) * (0.5 - t);
  } else {
    out.heading = h;
  }
  out.heading = wrapAngle(out.heading);
  return out;
}

export interface Projection {
  /** Arc length of the nearest point. */
  s: number;
  /** Signed distance: positive to the left of the direction of travel. */
  lateral: number;
  dist: number;
  seg: number;
}

/** Nearest point on the polyline. `from`/`to` limit the search to a window of arc length. */
export function project(pl: Polyline, x: number, y: number, from = -Infinity, to = Infinity): Projection {
  let best: Projection = { s: 0, lateral: 0, dist: Infinity, seg: 0 };
  for (let i = 0; i < pl.count - 1; i++) {
    if (pl.cum[i + 1]! < from || pl.cum[i]! > to) continue;
    const ax = pl.xy[i * 2]!;
    const ay = pl.xy[i * 2 + 1]!;
    const dx = pl.xy[(i + 1) * 2]! - ax;
    const dy = pl.xy[(i + 1) * 2 + 1]! - ay;
    const L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t;
    const py = ay + dy * t;
    const d = len(x - px, y - py);
    if (d < best.dist) {
      const L = Math.sqrt(L2);
      const cross = L > 0 ? (dx * (y - ay) - dy * (x - ax)) / L : 0;
      best = { s: pl.cum[i]! + t * L, lateral: cross, dist: d, seg: i };
    }
  }
  return best;
}

/** Points along a circular arc from angle a0 to a1 about (cx, cy). */
export function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number, spacing: number): Pt[] {
  const sweep = a1 - a0;
  const steps = Math.max(2, Math.ceil((Math.abs(sweep) * r) / spacing));
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    out.push([cx + r * dcos(a), cy + r * dsin(a)]);
  }
  return out;
}

/** An axis-aligned rectangle with rounded corners, counter-clockwise from the bottom edge. */
export function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number, spacing: number): Pt[] {
  const rr = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  return [
    ...arcPoints(x1 - rr, y0 + rr, rr, -PI / 2, 0, spacing),
    ...arcPoints(x1 - rr, y1 - rr, rr, 0, PI / 2, spacing),
    ...arcPoints(x0 + rr, y1 - rr, rr, PI / 2, PI, spacing),
    ...arcPoints(x0 + rr, y0 + rr, rr, PI, (3 * PI) / 2, spacing),
  ];
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function inRect(r: Rect, x: number, y: number, pad = 0): boolean {
  return x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;
}

/** Point in convex/concave polygon (even-odd). */
export function inPolygon(poly: readonly { x: number; y: number }[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Do a rectangle (axis-aligned) and a convex quad overlap? Separating-axis test. */
export function quadHitsRect(quad: readonly { x: number; y: number }[], r: Rect): boolean {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of quad) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (maxX < r.x0 || minX > r.x1 || maxY < r.y0 || minY > r.y1) return false;
  const corners = [
    { x: r.x0, y: r.y0 },
    { x: r.x1, y: r.y0 },
    { x: r.x1, y: r.y1 },
    { x: r.x0, y: r.y1 },
  ];
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % quad.length]!;
    const nx = -(b.y - a.y);
    const ny = b.x - a.x;
    let qmin = Infinity;
    let qmax = -Infinity;
    for (const p of quad) {
      const v = p.x * nx + p.y * ny;
      if (v < qmin) qmin = v;
      if (v > qmax) qmax = v;
    }
    let rmin = Infinity;
    let rmax = -Infinity;
    for (const p of corners) {
      const v = p.x * nx + p.y * ny;
      if (v < rmin) rmin = v;
      if (v > rmax) rmax = v;
    }
    if (qmax < rmin || rmax < qmin) return false;
  }
  return true;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return len(ax - bx, ay - by);
}
