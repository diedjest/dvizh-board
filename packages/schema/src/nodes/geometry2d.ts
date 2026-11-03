/**
 * Definitions for 2D construction nodes: points, lines, curves, polygons, transforms, measures and
 * annotations (ARCHITECTURE.md section 6.5).
 *
 * Geometric inputs are `NodeRef`s. Numeric inputs are `NodeInput`s, so they accept literals with
 * units, expressions and references to sliders. A few fields are plain config because dragging
 * writes them directly (`pt.free`, `pt.onObject.t`, `rootIndex`, `branch`).
 */
import { z } from 'zod';
import { ExtentSchema, NodeInputSchema, NodeRefSchema, TriangleSourceSchema } from '../node-input';
import {
  AngleUnitSchema,
  AreaUnitSchema,
  FiniteNumber,
  LengthUnitSchema,
  PositiveNumber,
} from '../primitives';

const Ref = NodeRefSchema;
const Input = NodeInputSchema;

/** Index of a root among several solutions, in the deterministic order of section 9.2. */
const RootIndex = z.int().nonnegative();

// --- Points ------------------------------------------------------------------------------------

/** A draggable point in the host plane's math coordinates. */
export const PtFreeDef = z.strictObject({ x: FiniteNumber, y: FiniteNumber });

/** A point from coordinate expressions, for example `(a, 2a+1)`. */
export const PtExprDef = z.strictObject({ x: Input, y: Input });

/**
 * A point that stays on `on` (line, circle, arc, conic, polygon boundary or function) and keeps
 * its parameter `t`: distance along the direction for a line, radians for a circle, the x value
 * for a function, the fraction of the perimeter for a polygon.
 */
export const PtOnObjectDef = z.strictObject({ on: Ref, t: FiniteNumber });

export const PtMidpointDef = z.strictObject({ a: Ref, b: Ref });

/** Intersection of two objects; `rootIndex` selects among several. */
export const PtIntersectionDef = z.strictObject({ a: Ref, b: Ref, rootIndex: RootIndex });

/** Foot of the perpendicular from `point` onto `onto` (a line, ray, segment or circle). */
export const PtFootDef = z.strictObject({ point: Ref, onto: Ref });

/** Point of tangency of a tangent from `from` to `curve`; `rootIndex` selects among several. */
export const PtTangencyDef = z.strictObject({ from: Ref, curve: Ref, rootIndex: RootIndex });

/**
 * The point at `distance` and `angle` from `origin`. The angle is counter-clockwise from the
 * direction `origin -> baseDir`, or from the positive x axis when `baseDir` is null. A plain
 * number is read in the board's angle mode.
 */
export const PtPolarFromDef = z.strictObject({
  origin: Ref,
  distance: Input,
  angle: Input,
  baseDir: Ref.nullable(),
});

/** Center of a circle, arc or conic. */
export const PtCenterDef = z.strictObject({ of: Ref });

// --- Triangle centers --------------------------------------------------------------------------

export const PtCentroidDef = z.strictObject({ source: TriangleSourceSchema });
export const PtIncenterDef = z.strictObject({ source: TriangleSourceSchema });
export const PtCircumcenterDef = z.strictObject({ source: TriangleSourceSchema });
export const PtOrthocenterDef = z.strictObject({ source: TriangleSourceSchema });

// --- Lines -------------------------------------------------------------------------------------

export const LnThroughDef = z.strictObject({ a: Ref, b: Ref, extent: ExtentSchema });

/** The line through `through` parallel to the line `to`. */
export const LnParallelDef = z.strictObject({ through: Ref, to: Ref, extent: ExtentSchema });

/** The line through `through` perpendicular to the line `to`. */
export const LnPerpendicularDef = z.strictObject({ through: Ref, to: Ref, extent: ExtentSchema });

export const LnPerpBisectorDef = z.strictObject({ a: Ref, b: Ref, extent: ExtentSchema });

/** Bisector of the angle `a - vertex - b`. */
export const LnAngleBisectorDef = z.strictObject({
  a: Ref,
  vertex: Ref,
  b: Ref,
  extent: ExtentSchema,
});

/**
 * Tangent to `curve` at or through `point`. A point on the curve gives the tangent there; a point
 * off the curve gives the tangents from it, and `branch` selects one.
 */
export const LnTangentDef = z.strictObject({
  curve: Ref,
  point: Ref,
  branch: z.int().nonnegative(),
  extent: ExtentSchema,
});

// --- Curves ------------------------------------------------------------------------------------

export const CirCenterPointDef = z.strictObject({ center: Ref, through: Ref });
export const CirCenterRadiusDef = z.strictObject({ center: Ref, radius: Input });
export const CirThreePointsDef = z.strictObject({ a: Ref, b: Ref, c: Ref });

/** The arc about `center` from the direction of `start` counter-clockwise to the direction of `end`. */
export const ArcCenterDef = z.strictObject({ center: Ref, start: Ref, end: Ref });

/** The arc from `a` through `b` to `c`. */
export const ArcThreePointsDef = z.strictObject({ a: Ref, b: Ref, c: Ref });

export const ConicFivePointsDef = z.strictObject({ points: z.tuple([Ref, Ref, Ref, Ref, Ref]) });

/** An ellipse or hyperbola with foci `f1`, `f2` passing through `through`. */
export const ConicFociDef = z.strictObject({
  f1: Ref,
  f2: Ref,
  through: Ref,
  family: z.enum(['ellipse', 'hyperbola']),
});

// --- Polygons ----------------------------------------------------------------------------------

/** A polygon through ordered vertices. */
export const PolyPointsDef = z.strictObject({ points: z.array(Ref).min(3) });

/** A regular polygon with the given `center` and one `vertex`; `sides` is an integer >= 3. */
export const PolyRegularDef = z.strictObject({ center: Ref, vertex: Ref, sides: Input });

// --- Transforms --------------------------------------------------------------------------------

/** A translation vector from components or from two points (`from -> to`). */
export const VectorSourceSchema = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('components'), dx: Input, dy: Input }),
  z.strictObject({ by: z.literal('points'), from: Ref, to: Ref }),
]);

export const XfTranslateDef = z.strictObject({ source: Ref, vector: VectorSourceSchema });
export const XfRotateDef = z.strictObject({ source: Ref, center: Ref, angle: Input });
/** Reflection of `source` in `mirror`, which is a line (axis reflection) or a point. */
export const XfReflectDef = z.strictObject({ source: Ref, mirror: Ref });
export const XfDilateDef = z.strictObject({ source: Ref, center: Ref, factor: Input });

// --- Measures ----------------------------------------------------------------------------------
// `unit` is an optional display override; without it the host plane's measurement unit applies.

/** Distance between two objects (point-point, point-line...). */
export const MDistanceDef = z.strictObject({ a: Ref, b: Ref, unit: LengthUnitSchema.optional() });

/** The angle `a - vertex - b`. `signed` keeps the orientation instead of the 0..pi magnitude. */
export const MAngleDef = z.strictObject({
  a: Ref,
  vertex: Ref,
  b: Ref,
  signed: z.boolean(),
  unit: AngleUnitSchema.optional(),
});

/** Length of a segment or arc. */
export const MLengthDef = z.strictObject({ of: Ref, unit: LengthUnitSchema.optional() });
export const MPerimeterDef = z.strictObject({ of: Ref, unit: LengthUnitSchema.optional() });
export const MAreaDef = z.strictObject({ of: Ref, unit: AreaUnitSchema.optional() });
/** Slope of a line, or of a function at a point. */
export const MSlopeDef = z.strictObject({ of: Ref });
export const MRadiusDef = z.strictObject({ of: Ref, unit: LengthUnitSchema.optional() });

// --- Annotations -------------------------------------------------------------------------------
// Sizes and offsets are in screen pixels, like all label sizes (section 10.9).

export const AnnAngleMarkDef = z.strictObject({
  a: Ref,
  vertex: Ref,
  b: Ref,
  size: PositiveNumber,
  arcs: z.int().min(1).max(3),
});
export const AnnRightAngleDef = z.strictObject({
  a: Ref,
  vertex: Ref,
  b: Ref,
  size: PositiveNumber,
});
/** A dimension line between `a` and `b`, drawn `offset` pixels away from them. */
export const AnnDimensionDef = z.strictObject({
  a: Ref,
  b: Ref,
  offset: FiniteNumber,
  unit: LengthUnitSchema.optional(),
});
/** `ticks` equal-length marks on the segment `target`. */
export const AnnEqualTickDef = z.strictObject({ target: Ref, ticks: z.int().min(1).max(4) });
/** `arrows` parallel marks on the line or segment `target`. */
export const AnnParallelMarkDef = z.strictObject({ target: Ref, arrows: z.int().min(1).max(3) });
