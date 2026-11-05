/**
 * Turning a drag into a shape's geometry (ARCHITECTURE.md sections 6.4 and 13.1). Pure.
 *
 * A box shape fills the dragged rectangle: its origin (the item's `x`, `y`) is the top-left corner
 * and `w`, `h` are the extents. A point shape starts at the pointer-down position, which is its
 * origin, with `points` relative to it. Shift constrains: lines to multiples of 15 degrees, box
 * shapes to equal width and height (a square, a circle, a regular polygon, an isosceles right
 * triangle).
 */
import type { Vec2 } from '@dvizh/geom2d';
import { isPointKind, type ShapeKind } from '@dvizh/render';

/** Shift snaps line directions to multiples of this angle. */
export const ANGLE_STEP = Math.PI / 12;

export interface ShapeGeometry {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Point shapes only; relative to `(x, y)`. */
  readonly points?: [number, number][];
}

/** Zero for values that are only rounding noise next to `scale`. */
function clean(value: number, scale: number): number {
  return Math.abs(value) <= 1e-12 * Math.max(scale, 1) ? 0 : value;
}

/** The vector `(dx, dy)` turned to the nearest multiple of `step` radians, with its length kept. */
export function constrainAngle(dx: number, dy: number, step: number = ANGLE_STEP): Vec2 {
  const length = Math.hypot(dx, dy);
  if (length === 0) return { x: 0, y: 0 };
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: clean(length * Math.cos(angle), length), y: clean(length * Math.sin(angle), length) };
}

/** `end` constrained relative to `from`: the nearest 15-degree direction, same distance. */
export function constrainPoint(from: Vec2, end: Vec2, shift: boolean): Vec2 {
  if (!shift) return end;
  const v = constrainAngle(end.x - from.x, end.y - from.y);
  return { x: from.x + v.x, y: from.y + v.y };
}

/** The geometry of a shape dragged from `a` to `b`. */
export function dragGeometry(kind: ShapeKind, a: Vec2, b: Vec2, shift: boolean): ShapeGeometry {
  if (isPointKind(kind)) {
    const end = constrainPoint(a, b, shift);
    const dx = end.x - a.x;
    const dy = end.y - a.y;
    return {
      x: a.x,
      y: a.y,
      w: Math.abs(dx),
      h: Math.abs(dy),
      points: [
        [0, 0],
        [dx, dy],
      ],
    };
  }
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (shift) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = dx < 0 ? -side : side;
    dy = dy < 0 ? -side : side;
  }
  return {
    x: Math.min(a.x, a.x + dx),
    y: Math.min(a.y, a.y + dy),
    w: Math.abs(dx),
    h: Math.abs(dy),
  };
}

/** The geometry of a polyline through `world` points: origin at the first point. */
export function polylineGeometry(world: readonly Vec2[]): ShapeGeometry {
  const first = world[0] ?? { x: 0, y: 0 };
  const points = world.map((p): [number, number] => [p.x - first.x, p.y - first.y]);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    x: first.x,
    y: first.y,
    w: points.length === 0 ? 0 : maxX - minX,
    h: points.length === 0 ? 0 : maxY - minY,
    points,
  };
}

/**
 * Whether a drag is big enough to make a shape: a line needs `minPx` of length on screen, a box
 * shape needs `minPx` on both sides, so a click or a twitch creates nothing.
 */
export function isBigEnough(
  kind: ShapeKind,
  g: ShapeGeometry,
  zoom: number,
  minPx: number,
): boolean {
  if (isPointKind(kind)) {
    let extent = 0;
    for (const [x, y] of g.points ?? []) extent = Math.max(extent, Math.hypot(x, y));
    return extent * zoom >= minPx;
  }
  return g.w * zoom >= minPx && g.h * zoom >= minPx;
}
