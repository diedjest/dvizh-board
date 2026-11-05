/**
 * The geometry of a `ShapeItem` in its local space (ARCHITECTURE.md section 6.4).
 *
 * Local space: the origin is the item's `(x, y)`. Box shapes (rect, roundRect, ellipse, triangle,
 * rightTriangle, regularPolygon) fill the box `[0, w] x [0, h]` (origin at the top-left corner, as
 * for a plane). Point shapes (line, arrow, doubleArrow, polyline) are given by `points`, also
 * local; their `w` and `h` are the extent of the points' bounding box.
 *
 * Everything here is pure data in, data out: drawing, hit testing, bounds and snap features all
 * read the same geometry, so they cannot disagree.
 */
import type { Vec2 } from '@dvizh/geom2d';
import type { ShapeItem } from '@dvizh/schema';
import { EPS, arcSegments, ellipsePoints } from './geometry';

export type ShapeProps = ShapeItem['props'];
export type ShapeKind = ShapeProps['kind'];

/** A rounded rectangle's corner radius as a fraction of its shorter side. */
export const ROUND_RECT_RATIO = 0.2;
/** Arrowhead length: at least this, in world units. */
export const HEAD_MIN = 10;
/** Arrowhead length per unit of stroke width. */
export const HEAD_PER_WIDTH = 5;
/** An arrowhead is never longer than this fraction of the segment it sits on. */
export const HEAD_MAX_FRACTION = 0.6;
/** Half the head's width as a fraction of its length. */
export const HEAD_HALF_WIDTH_RATIO = 0.4;
/** The shaft stops this fraction of the head length from the tip, so the head hides its end. */
export const HEAD_SHAFT_OVERLAP = 0.8;
/** Distance between hatch lines, in world units. */
export const HATCH_SPACING = 12;
/** Hatch line count above which the spacing grows, so a huge shape stays cheap to draw. */
export const MAX_HATCH_LINES = 1500;
/** Greatest chord error when a curve is flattened for hatching and snapping, in world units. */
export const FLATTEN_ERROR = 0.25;

const LINE_KINDS: ReadonlySet<string> = new Set(['line', 'arrow', 'doubleArrow']);

/** Line, arrow, doubleArrow: an open path, possibly with heads, never filled. */
export function isLineKind(kind: ShapeKind): boolean {
  return LINE_KINDS.has(kind);
}

/** Shapes given by `points`: the line kinds and the polyline. */
export function isPointKind(kind: ShapeKind): boolean {
  return LINE_KINDS.has(kind) || kind === 'polyline';
}

/** Shapes whose outline encloses an area that a fill can cover. */
export function isFillable(kind: ShapeKind): boolean {
  return !LINE_KINDS.has(kind);
}

export function roundRectRadius(w: number, h: number): number {
  return ROUND_RECT_RATIO * Math.min(w, h);
}

/** The vertices of a point shape. A record without `points` falls back to its diagonal. */
export function pointsOf(props: ShapeProps): Vec2[] {
  const given = props.points;
  if (given !== undefined && given.length >= 2) {
    return given.map(([x, y]) => ({ x, y }));
  }
  return [
    { x: 0, y: 0 },
    { x: props.w, y: props.h },
  ];
}

/** The corners of a regular polygon fitted to the box, first vertex at the top, clockwise on screen. */
export function regularPolygonVertices(sides: number, w: number, h: number): Vec2[] {
  const n = Math.max(3, Math.min(256, Math.floor(sides)));
  const raw: Vec2[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < n; k += 1) {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
    const x = Math.cos(a);
    const y = Math.sin(a);
    raw.push({ x, y });
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  return raw.map((v) => ({ x: ((v.x - minX) / sx) * w, y: ((v.y - minY) / sy) * h }));
}

/**
 * The vertices of a polygon shape: a rectangle's corners, a triangle's, and so on. For a
 * roundRect these are the corners of its box; an ellipse has none (use `outlinePolygon`).
 */
export function polygonVertices(props: ShapeProps): Vec2[] {
  const { w, h } = props;
  switch (props.kind) {
    case 'rect':
    case 'roundRect':
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'triangle':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'rightTriangle':
      return [
        { x: 0, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'regularPolygon':
      return regularPolygonVertices(props.sides ?? 5, w, h);
    case 'polyline':
      return pointsOf(props);
    case 'ellipse':
    case 'line':
    case 'arrow':
    case 'doubleArrow':
      return [];
  }
}

/** A rounded rectangle's outline as a closed polygon, corners flattened within `err`. */
export function roundRectPolygon(w: number, h: number, err: number): Vec2[] {
  const r = roundRectRadius(w, h);
  if (r < EPS) {
    return [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ];
  }
  const per = Math.max(2, Math.ceil(arcSegments(r, err, 8, 256) / 4));
  const out: Vec2[] = [];
  const corner = (cx: number, cy: number, a0: number): void => {
    for (let i = 0; i <= per; i += 1) {
      const a = a0 + ((Math.PI / 2) * i) / per;
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  };
  corner(w - r, r, -Math.PI / 2);
  corner(w - r, h - r, 0);
  corner(r, h - r, Math.PI / 2);
  corner(r, r, Math.PI);
  return out;
}

/**
 * The boundary of an area shape as a closed polygon: exact for the polygon kinds, flattened for
 * the round ones. Used for hatching and for snap features. `[]` for the line kinds.
 */
export function outlinePolygon(props: ShapeProps, err: number = FLATTEN_ERROR): Vec2[] {
  switch (props.kind) {
    case 'ellipse': {
      const rx = props.w / 2;
      const ry = props.h / 2;
      return ellipsePoints(rx, ry, rx, ry, arcSegments(Math.max(rx, ry), err, 16, 720));
    }
    case 'roundRect':
      return roundRectPolygon(props.w, props.h, err);
    case 'line':
    case 'arrow':
    case 'doubleArrow':
      return [];
    default:
      return polygonVertices(props);
  }
}

// --- Arrowheads -----------------------------------------------------------------------------

export interface ArrowHead {
  readonly tip: Vec2;
  readonly left: Vec2;
  readonly right: Vec2;
  /** The middle of the head's back edge. */
  readonly base: Vec2;
  readonly length: number;
}

function headAt(tip: Vec2, from: Vec2, width: number): ArrowHead | null {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const segment = Math.hypot(dx, dy);
  if (segment < EPS) return null;
  const length = Math.min(Math.max(HEAD_MIN, HEAD_PER_WIDTH * width), HEAD_MAX_FRACTION * segment);
  const ux = dx / segment;
  const uy = dy / segment;
  const base = { x: tip.x - ux * length, y: tip.y - uy * length };
  const half = HEAD_HALF_WIDTH_RATIO * length;
  return {
    tip,
    base,
    length,
    left: { x: base.x - uy * half, y: base.y + ux * half },
    right: { x: base.x + uy * half, y: base.y - ux * half },
  };
}

/** The first point after `i` (going `step` along `pts`) that is not on top of `pts[i]`. */
function distinctNeighbour(pts: readonly Vec2[], i: number, step: 1 | -1): Vec2 | null {
  const here = pts[i]!;
  for (let j = i + step; j >= 0 && j < pts.length; j += step) {
    const p = pts[j]!;
    if (Math.hypot(p.x - here.x, p.y - here.y) >= EPS) return p;
  }
  return null;
}

export interface LineGeometry {
  /** The vertices as stored. */
  readonly points: Vec2[];
  /** The path to stroke: the vertices with each headed end pulled back under its head. */
  readonly shaft: Vec2[];
  readonly heads: ArrowHead[];
}

/** The shaft and heads of a line, arrow or doubleArrow (a polyline has no heads). */
export function lineGeometry(props: ShapeProps): LineGeometry {
  const points = pointsOf(props);
  const shaft = points.map((p) => ({ ...p }));
  const heads: ArrowHead[] = [];
  const width = props.stroke.width;
  const last = points.length - 1;
  if (props.kind === 'arrow' || props.kind === 'doubleArrow') {
    const from = distinctNeighbour(points, last, -1);
    const head = from === null ? null : headAt(points[last]!, from, width);
    if (head !== null) {
      heads.push(head);
      shaft[last] = pullBack(head, HEAD_SHAFT_OVERLAP);
    }
  }
  if (props.kind === 'doubleArrow') {
    const from = distinctNeighbour(points, 0, 1);
    const head = from === null ? null : headAt(points[0]!, from, width);
    if (head !== null) {
      heads.push(head);
      shaft[0] = pullBack(head, HEAD_SHAFT_OVERLAP);
    }
  }
  return { points, shaft, heads };
}

function pullBack(head: ArrowHead, fraction: number): Vec2 {
  return {
    x: head.tip.x + (head.base.x - head.tip.x) * fraction,
    y: head.tip.y + (head.base.y - head.tip.y) * fraction,
  };
}

/** The three corners of a head as a polygon. */
export function headPolygon(head: ArrowHead): Vec2[] {
  return [head.tip, head.left, head.right];
}
