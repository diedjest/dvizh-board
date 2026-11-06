/**
 * Small 2D helpers the item definitions share: item transforms, distances, polygon tests.
 *
 * Items have no scale field, so an item's local-to-world map is a rotation about its origin
 * followed by a translation. That is rigid: a distance measured in local space is the same
 * distance in world space, so hit tolerance needs no conversion.
 *
 * Nothing here compares floats with `===`; degenerate cases use explicit epsilons.
 */
import type { Mat2D } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';

/** The part of an item that places it in the world. */
export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
}

/** An axis-aligned box as the spatial index wants it. */
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Lengths below this count as zero (world units). */
export const EPS = 1e-9;

/**
 * Maps one coordinate when an interval starting at `from` with extent `fromSize` is stretched to
 * start at `to` with extent `toSize`. An interval with no extent (under `EPS`) cannot grow: its
 * scale is 1 and it is only translated.
 */
export function axisMap(
  from: number,
  fromSize: number,
  to: number,
  toSize: number,
): { readonly scale: number; map(v: number): number } {
  const scale = fromSize > EPS ? toSize / fromSize : 1;
  return { scale, map: (v) => to + (v - from) * scale };
}

/** The local-to-world matrix of an item, in `DrawContext.transform` order. */
export function placementMatrix(p: Placement): Mat2D {
  const cos = Math.cos(p.rotation);
  const sin = Math.sin(p.rotation);
  return [cos, sin, -sin, cos, p.x, p.y];
}

export function localToWorld(p: Placement, v: Vec2): Vec2 {
  const cos = Math.cos(p.rotation);
  const sin = Math.sin(p.rotation);
  return { x: cos * v.x - sin * v.y + p.x, y: sin * v.x + cos * v.y + p.y };
}

export function worldToLocal(p: Placement, v: Vec2): Vec2 {
  const cos = Math.cos(p.rotation);
  const sin = Math.sin(p.rotation);
  const dx = v.x - p.x;
  const dy = v.y - p.y;
  return { x: cos * dx + sin * dy, y: -sin * dx + cos * dy };
}

export function emptyBox(): Box {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function growBox(b: Box, x: number, y: number): void {
  if (x < b.minX) b.minX = x;
  if (x > b.maxX) b.maxX = x;
  if (y < b.minY) b.minY = y;
  if (y > b.maxY) b.maxY = y;
}

export function boxIsEmpty(b: Box): boolean {
  return !(b.minX <= b.maxX && b.minY <= b.maxY);
}

export function padBox(b: Box, pad: number): Box {
  return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

export function boxToRect(b: Box): Rect {
  return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

export function rectToBox(r: Rect): Box {
  return { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
}

/** The world box of a set of local points under a placement. */
export function worldBoxOfPoints(p: Placement, points: readonly Vec2[]): Box {
  const box = emptyBox();
  for (const v of points) {
    const w = localToWorld(p, v);
    growBox(box, w.x, w.y);
  }
  return box;
}

/** Distance from `p` to the segment `a`-`b`. A zero-length segment is the point `a`. */
export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > EPS * EPS) {
    t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
  }
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Distance from `p` to a polyline; with `closed`, also to the edge from the last point to the first. */
export function distToPolyline(p: Vec2, pts: readonly Vec2[], closed: boolean): number {
  const n = pts.length;
  if (n === 0) return Infinity;
  const first = pts[0]!;
  if (n === 1) return Math.hypot(p.x - first.x, p.y - first.y);
  let best = Infinity;
  for (let i = 0; i + 1 < n; i += 1) {
    const d = distToSegment(p, pts[i]!, pts[i + 1]!);
    if (d < best) best = d;
  }
  if (closed && n > 2) {
    const d = distToSegment(p, pts[n - 1]!, first);
    if (d < best) best = d;
  }
  return best;
}

/** Even-odd containment of `p` in the polygon `pts` (implicitly closed). */
export function pointInPolygon(p: Vec2, pts: readonly Vec2[]): boolean {
  const n = pts.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/**
 * Distance from `(px, py)` to the boundary of the axis-aligned ellipse centred at the origin with
 * semi-axes `rx`, `ry` (Eberly's bisection; exact to double precision, no sampling). A degenerate
 * ellipse (an axis under `EPS`) is a segment.
 */
export function distToEllipse(px: number, py: number, rx: number, ry: number): number {
  const ax = Math.abs(px);
  const ay = Math.abs(py);
  if (rx < EPS && ry < EPS) return Math.hypot(ax, ay);
  if (ry < EPS) return distToSegment({ x: ax, y: ay }, { x: 0, y: 0 }, { x: rx, y: 0 });
  if (rx < EPS) return distToSegment({ x: ax, y: ay }, { x: 0, y: 0 }, { x: 0, y: ry });
  // The algorithm wants the first semi-axis to be the longer one.
  if (rx >= ry) return distFirstQuadrant(rx, ry, ax, ay);
  return distFirstQuadrant(ry, rx, ay, ax);
}

function distFirstQuadrant(e0: number, e1: number, y0: number, y1: number): number {
  // A coordinate that is only noise next to its semi-axis is an axis point. (The root search below
  // divides by quantities that vanish with it.)
  if (y0 < 1e-12 * e0) y0 = 0;
  if (y1 < 1e-12 * e1) y1 = 0;
  if (y1 > 0) {
    if (y0 > 0) {
      const z0 = y0 / e0;
      const z1 = y1 / e1;
      const g = z0 * z0 + z1 * z1 - 1;
      if (Math.abs(g) < 1e-15) return 0;
      const r0 = (e0 / e1) * (e0 / e1);
      const sbar = ellipseRoot(r0, z0, z1, g);
      const x0 = (r0 * y0) / (sbar + r0);
      const x1 = y1 / (sbar + 1);
      return Math.hypot(x0 - y0, x1 - y1);
    }
    return Math.abs(y1 - e1);
  }
  const numer0 = e0 * y0;
  const denom0 = e0 * e0 - e1 * e1;
  if (numer0 < denom0) {
    const xde0 = numer0 / denom0;
    const x0 = e0 * xde0;
    const x1 = e1 * Math.sqrt(Math.max(0, 1 - xde0 * xde0));
    return Math.hypot(x0 - y0, x1);
  }
  return Math.abs(y0 - e0);
}

function ellipseRoot(r0: number, z0: number, z1: number, g0: number): number {
  const n0 = r0 * z0;
  let s0 = z1 - 1;
  let s1 = g0 < 0 ? 0 : Math.hypot(n0, z1) - 1;
  let s = 0;
  for (let i = 0; i < 200; i += 1) {
    s = (s0 + s1) / 2;
    if (s === s0 || s === s1) break;
    const ratio0 = n0 / (s + r0);
    const ratio1 = z1 / (s + 1);
    const g = ratio0 * ratio0 + ratio1 * ratio1 - 1;
    if (g > 0) s0 = s;
    else if (g < 0) s1 = s;
    else break;
  }
  return s;
}

/**
 * Signed distance from `(px, py)` to a rounded rectangle centred at the origin with half extents
 * `hx`, `hy` and corner radius `r` (negative inside). Exact.
 */
export function signedDistRoundRect(
  px: number,
  py: number,
  hx: number,
  hy: number,
  r: number,
): number {
  const qx = Math.abs(px) - (hx - r);
  const qy = Math.abs(py) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** `n` points of an ellipse centred at `(cx, cy)`, starting at the top and going clockwise on screen. */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n: number): Vec2[] {
  const out: Vec2[] = [];
  for (let k = 0; k < n; k += 1) {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
    out.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return out;
}

/** A segment count that keeps a chord within `err` of a circle of radius `r`, clamped. */
export function arcSegments(r: number, err: number, min: number, max: number): number {
  if (!(r > err)) return min;
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - err / r)));
  if (!(step > 0)) return max;
  return Math.max(min, Math.min(max, Math.ceil((2 * Math.PI) / step)));
}
