/**
 * `MathNodeBase` and `defineNode` (ARCHITECTURE.md section 6.5).
 *
 * `defineNode` is the extension point for new node kinds: give it a kind name and an exact `def`
 * schema and it returns the full record schema. `@dvizh/graph` builds its `NodeKindDef` on top.
 */
import { z } from 'zod';
import {
  FractionalIndexSchema,
  ItemIdSchema,
  NodeIdSchema,
  PageIdSchema,
  type ItemId,
  type NodeId,
  type PageId,
} from './ids';
import { NodeStyleSchema, type NodeStyle } from './node-input';

export interface MathNodeBase<K extends string, D> {
  id: NodeId;
  typeName: 'node';
  kind: K;
  /** Name scope: names are unique within a page. */
  pageId: PageId;
  /** Plane or Scene3D that draws it; null = non-visual. */
  hostId: ItemId | null;
  /** "A", "f", "a_1". */
  name: string | null;
  /** Construction order; a topological order of the graph. */
  order: string;
  /** Definition; every field is a NodeInput or plain config. */
  def: D;
  style: NodeStyle;
  visible: boolean;
}

/**
 * A node name: a letter run or a LaTeX command (`\alpha`), with an optional subscript
 * (`a_1`, `a_{max}`). Uniqueness within a page and reserved names are checked by `graph`.
 */
export const NODE_NAME_RE =
  /^(?:\p{L}[\p{L}\p{N}]*|\\[A-Za-z]+)(?:_(?:\{[\p{L}\p{N}]+\}|[\p{L}\p{N}]+))?$/u;

export const NodeNameSchema = z
  .string()
  .max(64)
  .regex(NODE_NAME_RE, { error: 'Not a valid node name' });

export const nodeBaseShape = {
  id: NodeIdSchema,
  typeName: z.literal('node'),
  pageId: PageIdSchema,
  hostId: ItemIdSchema.nullable(),
  name: NodeNameSchema.nullable(),
  order: FractionalIndexSchema,
  style: NodeStyleSchema,
  visible: z.boolean(),
};

/** Kind names are dotted lower-camel words, for example `fn.explicit` or `pt.onObject`. */
export const NODE_KIND_RE = /^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)*$/;

export interface NodeKindSchema<K extends string, Def extends z.ZodType> {
  readonly kind: K;
  readonly def: Def;
  /** The full record schema: base fields plus `kind` and `def`. */
  readonly schema: ReturnType<typeof buildNodeSchema<K, Def>>;
}

function buildNodeSchema<K extends string, Def extends z.ZodType>(kind: K, def: Def) {
  return z.strictObject({ ...nodeBaseShape, kind: z.literal(kind), def });
}

/** Builds the record schema for a node kind from its `def` schema. */
export function defineNode<K extends string, Def extends z.ZodType>(
  kind: K,
  def: Def,
): NodeKindSchema<K, Def> {
  if (!NODE_KIND_RE.test(kind)) throw new RangeError(`Invalid node kind name: ${kind}`);
  return { kind, def, schema: buildNodeSchema(kind, def) };
}
