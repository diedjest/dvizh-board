/**
 * Definitions for 3D nodes: points, lines, planes, solids, sections and 3D measures
 * (ARCHITECTURE.md section 6.5). These nodes are hosted by a Scene3D item.
 *
 * Solid dimensions are `NodeInput`s so that sliders can drive them (section 13.4). Every solid has a
 * `transform`; see `Transform3Schema` for its conventions.
 */
import { z } from 'zod';
import {
  ExtentSchema,
  NodeInputSchema,
  NodeRefSchema,
  PlaneSourceSchema,
  Transform3Schema,
  Vec3InputSchema,
} from '../node-input';
import {
  AngleUnitSchema,
  AreaUnitSchema,
  FiniteNumber,
  LengthUnitSchema,
  VolumeUnitSchema,
} from '../primitives';

const Ref = NodeRefSchema;
const Input = NodeInputSchema;
const Index = z.int().nonnegative();

// --- 3D points ---------------------------------------------------------------------------------

export const P3FreeDef = z.strictObject({ x: FiniteNumber, y: FiniteNumber, z: FiniteNumber });

/** Vertex number `index` of `solid`, in the solid's own vertex order. */
export const P3VertexDef = z.strictObject({ solid: Ref, index: Index });

/** The point at `ratio` (0 at the first end, 1 at the second) along edge number `edge` of `solid`. */
export const P3OnEdgeDef = z.strictObject({ solid: Ref, edge: Index, ratio: Input });

/**
 * A point on face number `face` of `solid`, at `V0 + u (V1 - V0) + v (Vn - V0)` where `V0`, `V1`
 * and `Vn` are the face's first, second and last vertices. It is undefined outside the face.
 */
export const P3OnFaceDef = z.strictObject({ solid: Ref, face: Index, u: Input, v: Input });

export const P3MidpointDef = z.strictObject({ a: Ref, b: Ref });

// --- 3D lines and planes -----------------------------------------------------------------------

export const L3ThroughDef = z.strictObject({ a: Ref, b: Ref, extent: ExtentSchema });

export const PlThreePointsDef = z.strictObject({ a: Ref, b: Ref, c: Ref });

/** The plane through `point` with the given normal. The normal must be non-zero. */
export const PlPointNormalDef = z.strictObject({ point: Ref, normal: Vec3InputSchema });

/** The plane `a x + b y + c z = d`. `a`, `b`, `c` must not all be zero. */
export const PlEquationDef = z.strictObject({ a: Input, b: Input, c: Input, d: Input });

/** The plane through `through` parallel to a plane node or to a face of a solid. */
export const PlParallelToDef = z.strictObject({ to: PlaneSourceSchema, through: Ref });

// --- Solids ------------------------------------------------------------------------------------

export const SCubeDef = z.strictObject({ edge: Input, transform: Transform3Schema });

export const SBoxDef = z.strictObject({
  width: Input,
  depth: Input,
  height: Input,
  transform: Transform3Schema,
});

/** A right prism over a regular polygon with `sides` sides (integer >= 3) of length `baseEdge`. */
export const SPrismDef = z.strictObject({
  sides: Input,
  baseEdge: Input,
  height: Input,
  transform: Transform3Schema,
});

/** A right pyramid over a regular polygon with `sides` sides (integer >= 3) of length `baseEdge`. */
export const SPyramidDef = z.strictObject({
  sides: Input,
  baseEdge: Input,
  height: Input,
  transform: Transform3Schema,
});

// The regular polyhedra below are given by edge length.
export const STetrahedronDef = z.strictObject({ edge: Input, transform: Transform3Schema });
export const SOctahedronDef = z.strictObject({ edge: Input, transform: Transform3Schema });
export const SDodecahedronDef = z.strictObject({ edge: Input, transform: Transform3Schema });
export const SIcosahedronDef = z.strictObject({ edge: Input, transform: Transform3Schema });

export const SSphereDef = z.strictObject({ radius: Input, transform: Transform3Schema });
export const SCylinderDef = z.strictObject({
  radius: Input,
  height: Input,
  transform: Transform3Schema,
});
export const SConeDef = z.strictObject({
  radius: Input,
  height: Input,
  transform: Transform3Schema,
});
/** A cone cut parallel to its base: `bottomRadius` at the base, `topRadius` at `height`. */
export const SFrustumDef = z.strictObject({
  bottomRadius: Input,
  topRadius: Input,
  height: Input,
  transform: Transform3Schema,
});

// --- Sections ----------------------------------------------------------------------------------

export const SecSolidPlaneDef = z.strictObject({ solid: Ref, plane: Ref });

/**
 * The true shape of a section laid flat. The target plane is the node's `hostId` (a Plane item).
 * `placement` is where the section's local origin lands in that plane's math coordinates, and
 * `rotation` turns it counter-clockwise, in radians.
 */
export const SecFlattenDef = z.strictObject({
  section: Ref,
  placement: z.strictObject({ x: FiniteNumber, y: FiniteNumber, rotation: FiniteNumber }),
});

// --- 3D measures -------------------------------------------------------------------------------
// `unit` is an optional display override.

export const M3VolumeDef = z.strictObject({ solid: Ref, unit: VolumeUnitSchema.optional() });
export const M3SurfaceAreaDef = z.strictObject({ solid: Ref, unit: AreaUnitSchema.optional() });
/** Dihedral angle between two planes or faces. */
export const M3DihedralDef = z.strictObject({
  a: PlaneSourceSchema,
  b: PlaneSourceSchema,
  unit: AngleUnitSchema.optional(),
});
export const M3SectionAreaDef = z.strictObject({ section: Ref, unit: AreaUnitSchema.optional() });
/** Distance between two 3D objects (point-point, point-line, point-plane...). */
export const M3DistanceDef = z.strictObject({ a: Ref, b: Ref, unit: LengthUnitSchema.optional() });
