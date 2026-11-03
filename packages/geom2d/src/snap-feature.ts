/**
 * `SnapFeature`: the data an item or node kind offers to the snap engine (ARCHITECTURE.md
 * sections 5.1 and 12.2).
 *
 * Features carry geometry only. Priorities, glyphs, labels and bindings belong to `snap`, which
 * also owns the owner ids, so this type has no dependency on `schema`.
 *
 * Two families:
 *  - `point` features are candidates by themselves (vertices, midpoints, centres, quadrants and
 *    the special points of a function curve).
 *  - the geometric features (`line`, `circle`, `arc`, `poly`) describe an object snap can land
 *    ON, and from which it computes intersections, tangents and perpendicular feet lazily.
 *
 * Shapes mirror the math `Value` variants of ARCHITECTURE.md section 9.2 so a node kind can map
 * its value to features without conversion.
 */
import type { Vec2 } from './vec2';

export const SNAP_POINT_KINDS = [
  'vertex',
  'midpoint',
  'center',
  'quadrant',
  'root',
  'extremum',
  'inflection',
  'yIntercept',
] as const;
export type SnapPointKind = (typeof SNAP_POINT_KINDS)[number];

export interface SnapPointFeature {
  readonly t: 'point';
  readonly kind: SnapPointKind;
  readonly p: Vec2;
}

/** A line, ray or segment through `p` with direction `d`. `len` is the segment length from `p`. */
export interface SnapLineFeature {
  readonly t: 'line';
  readonly p: Vec2;
  readonly d: Vec2;
  readonly extent: 'line' | 'ray' | 'segment';
  readonly len?: number;
}

export interface SnapCircleFeature {
  readonly t: 'circle';
  readonly c: Vec2;
  readonly r: number;
}

/** A circular arc from angle `a0` to `a1` (radians, counter-clockwise in math orientation). */
export interface SnapArcFeature {
  readonly t: 'arc';
  readonly c: Vec2;
  readonly r: number;
  readonly a0: number;
  readonly a1: number;
}

/** A polyline or polygon, also used for sampled function curves. */
export interface SnapPolyFeature {
  readonly t: 'poly';
  readonly pts: readonly Vec2[];
  readonly closed: boolean;
}

export type SnapFeature =
  SnapPointFeature | SnapLineFeature | SnapCircleFeature | SnapArcFeature | SnapPolyFeature;
