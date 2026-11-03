/**
 * The two geometric value types shared by packages below the plane model.
 *
 * Only data lives here. Arithmetic, intersections and projections arrive with the geom2d
 * primitives milestone; keeping this file minimal means that milestone extends it without churn.
 */

/** A point or vector in the plane. */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * An axis-aligned rectangle: top-left corner `(x, y)` and non-negative extent `w`, `h`.
 * Y grows in whatever direction the surrounding space uses (down on screen, up in math planes).
 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
