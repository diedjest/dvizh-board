/**
 * `NodeInput`, `NodeStyle` and the shared definition parts used by every node kind
 * (ARCHITECTURE.md section 6.5).
 */
import { z } from 'zod';
import { NodeIdSchema, type NodeId } from './ids';
import { AnyUnitSchema, NonBlankString, Vec2Schema } from './primitives';
import { FillStyleSchema, StrokeStyleSchema, defaultFillStyle, defaultStrokeStyle } from './style';

/** A reference to another node's value. */
export const NodeRefSchema = z.strictObject({ t: z.literal('ref'), id: NodeIdSchema });
/** LaTeX that may name other nodes, for example `2a+1`. */
export const NodeExprInputSchema = z.strictObject({ t: z.literal('expr'), src: NonBlankString });
export const NodeNumInputSchema = z.strictObject({
  t: z.literal('num'),
  v: z.number(),
  unit: AnyUnitSchema.optional(),
});

/**
 * How a definition refers to values. Numeric inputs can be literals, expressions or references.
 * Geometric inputs (points, lines, solids...) use `NodeRefSchema`, which is a `NodeInput`
 * restricted to its `ref` variant.
 */
export const NodeInputSchema = z.discriminatedUnion('t', [
  NodeRefSchema,
  NodeExprInputSchema,
  NodeNumInputSchema,
]);
export type NodeInput = z.infer<typeof NodeInputSchema>;
export type NodeRef = z.infer<typeof NodeRefSchema>;

export function nodeRef(id: NodeId): NodeRef {
  return { t: 'ref', id };
}
export function nodeExpr(src: string): z.infer<typeof NodeExprInputSchema> {
  return { t: 'expr', src };
}
export function nodeNum(v: number, unit?: z.infer<typeof AnyUnitSchema>): NodeInput {
  return unit === undefined ? { t: 'num', v } : { t: 'num', v, unit };
}

export const NODE_POINT_SHAPES = ['dot', 'cross', 'ring', 'hidden'] as const;
export const NODE_LABEL_MODES = ['name', 'nameValue', 'value', 'custom'] as const;

export const NodeStyleSchema = z.strictObject({
  stroke: StrokeStyleSchema,
  fill: FillStyleSchema,
  pointShape: z.enum(NODE_POINT_SHAPES),
  pointSize: z.number().positive(),
  label: z
    .strictObject({
      show: z.boolean(),
      mode: z.enum(NODE_LABEL_MODES),
      custom: z.string().optional(),
      offset: Vec2Schema,
    })
    .refine((label) => label.mode !== 'custom' || label.custom !== undefined, {
      error: 'A custom label needs its text',
      path: ['custom'],
    }),
});
export type NodeStyle = z.infer<typeof NodeStyleSchema>;

export function defaultNodeStyle(): NodeStyle {
  return {
    stroke: defaultStrokeStyle(),
    fill: defaultFillStyle(),
    pointShape: 'dot',
    pointSize: 5,
    label: { show: true, mode: 'name', offset: [8, -8] },
  };
}

// --- Shared definition parts -------------------------------------------------------------------

/** Where a line-like object stops. */
export const ExtentSchema = z.enum(['line', 'ray', 'segment']);

/** Both bounds required, for example a parametric curve's `t` range. */
export const RangeSchema = z
  .strictObject({ lo: NodeInputSchema, hi: NodeInputSchema })
  .refine((r) => boundsOrdered(r.lo, r.hi), { error: 'lo must not exceed hi', path: ['hi'] });

/** Optional bounds; `null` means unbounded (the host plane's view decides). */
export const DomainSchema = z
  .strictObject({ lo: NodeInputSchema.nullable(), hi: NodeInputSchema.nullable() })
  .refine((d) => d.lo === null || d.hi === null || boundsOrdered(d.lo, d.hi), {
    error: 'lo must not exceed hi',
    path: ['hi'],
  });

/** Literal bounds are checked; anything involving an expression or a reference is not. */
function boundsOrdered(lo: NodeInput, hi: NodeInput): boolean {
  if (lo.t !== 'num' || hi.t !== 'num') return true;
  if (lo.unit !== hi.unit) return true;
  return lo.v <= hi.v;
}

export const Vec3InputSchema = z.strictObject({
  x: NodeInputSchema,
  y: NodeInputSchema,
  z: NodeInputSchema,
});
export type Vec3Input = z.infer<typeof Vec3InputSchema>;

/**
 * Placement of a solid. `position` is the world position of the solid's local origin;
 * `rotation` holds Euler angles about the x, y and z axes, applied as Rz * Ry * Rx.
 * Plain numbers in `rotation` are radians unless the input carries an angle unit.
 */
export const Transform3Schema = z.strictObject({
  position: Vec3InputSchema,
  rotation: Vec3InputSchema,
});

/** A triangle given by three points or by a polygon node (centers of a triangle). */
export const TriangleSourceSchema = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('points'), a: NodeRefSchema, b: NodeRefSchema, c: NodeRefSchema }),
  z.strictObject({ by: z.literal('polygon'), polygon: NodeRefSchema }),
]);

/** A plane given by a plane node, or by one face of a solid. */
export const PlaneSourceSchema = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('plane'), plane: NodeRefSchema }),
  z.strictObject({
    by: z.literal('face'),
    solid: NodeRefSchema,
    face: z.int().nonnegative(),
  }),
]);
