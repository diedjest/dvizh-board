/**
 * Item records (ARCHITECTURE.md section 6.4).
 *
 * Every type is inferred from its Zod schema. `defineItem` is the extension point: a later package
 * builds an item schema from its own props schema and registers it (see `registry.ts`).
 */
import { z } from 'zod';
import {
  BlobHashSchema,
  FractionalIndexSchema,
  ItemIdSchema,
  NodeIdSchema,
  PageIdSchema,
  type ItemId,
  type PageId,
} from './ids';
import { isValidStrokeBytes } from './stroke-codec';
import {
  FiniteNumber,
  LengthUnitSchema,
  PositiveNumber,
  UnitInterval,
  Vec2Schema,
  Vec3Schema,
} from './primitives';
import { ColorRefSchema, FillStyleSchema, StrokeStyleSchema } from './style';

/** Fields shared by every item. `props` is specific to `type`. */
export interface ItemBase<T extends string, P> {
  id: ItemId;
  typeName: 'item';
  type: T;
  pageId: PageId;
  /** Page, or a group/frame item. */
  parentId: PageId | ItemId;
  /** Z-order among siblings. */
  index: string;
  /** World position of the local origin. */
  x: number;
  y: number;
  /** Radians. */
  rotation: number;
  opacity: number;
  locked: boolean;
  props: P;
}

export const itemBaseShape = {
  id: ItemIdSchema,
  typeName: z.literal('item'),
  pageId: PageIdSchema,
  parentId: z.union([PageIdSchema, ItemIdSchema]),
  index: FractionalIndexSchema,
  x: FiniteNumber,
  y: FiniteNumber,
  rotation: FiniteNumber,
  opacity: UnitInterval,
  locked: z.boolean(),
};

/** Item type names are lower-case words; extension packages must follow the same shape. */
export const ITEM_TYPE_RE = /^[a-z][a-zA-Z0-9]*$/;

export interface ItemKindSchema<T extends string, Props extends z.ZodType> {
  readonly type: T;
  readonly props: Props;
  /** The full record schema: base fields plus `type` and `props`. */
  readonly schema: ReturnType<typeof buildItemSchema<T, Props>>;
}

function buildItemSchema<T extends string, Props extends z.ZodType>(type: T, props: Props) {
  return z.strictObject({ ...itemBaseShape, type: z.literal(type), props });
}

/** Builds the record schema for an item type from its props schema. */
export function defineItem<T extends string, Props extends z.ZodType>(
  type: T,
  props: Props,
): ItemKindSchema<T, Props> {
  if (!ITEM_TYPE_RE.test(type)) throw new RangeError(`Invalid item type name: ${type}`);
  return { type, props, schema: buildItemSchema(type, props) };
}

// --- stroke ------------------------------------------------------------------------------------

/** `[minX, minY, maxX, maxY]` in the stroke's local space. An empty stroke has `[0, 0, 0, 0]`. */
export const StrokeBoundsSchema = z
  .tuple([FiniteNumber, FiniteNumber, FiniteNumber, FiniteNumber])
  .refine(([x0, y0, x1, y1]) => x0 <= x1 && y0 <= y1, {
    error: 'Bounds must be [minX, minY, maxX, maxY] with min <= max',
  });

export const StrokePropsSchema = z.strictObject({
  tool: z.enum(['pen', 'highlighter']),
  style: StrokeStyleSchema,
  pressureEnabled: z.boolean(),
  /** Little-endian Float32 triples (x, y, pressure), local to the item's (x, y). See `stroke-codec`. */
  points: z.custom<Uint8Array>((v) => v instanceof Uint8Array && isValidStrokeBytes(v), {
    error: 'Points must be a Uint8Array of whole, finite Float32 (x, y, p) triples',
  }),
  bounds: StrokeBoundsSchema,
});

// --- shape -------------------------------------------------------------------------------------

export const SHAPE_KINDS = [
  'line',
  'arrow',
  'doubleArrow',
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'rightTriangle',
  'regularPolygon',
  'polyline',
] as const;
const POINT_SHAPES = new Set<string>(['line', 'arrow', 'doubleArrow', 'polyline']);

export const ShapePropsSchema = z
  .strictObject({
    kind: z.enum(SHAPE_KINDS),
    w: z.number().nonnegative(),
    h: z.number().nonnegative(),
    /** Regular polygon only. */
    sides: z.int().min(3).max(256).optional(),
    /** Polyline, line and arrow vertices in local space. */
    points: z.array(Vec2Schema).optional(),
    stroke: StrokeStyleSchema,
    fill: FillStyleSchema,
  })
  .superRefine((p, ctx) => {
    if (p.kind === 'regularPolygon' && p.sides === undefined) {
      ctx.addIssue({ code: 'custom', message: 'regularPolygon needs sides', path: ['sides'] });
    }
    if (p.kind !== 'regularPolygon' && p.sides !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'sides is only for regularPolygon',
        path: ['sides'],
      });
    }
    if (p.points !== undefined) {
      if (!POINT_SHAPES.has(p.kind)) {
        ctx.addIssue({
          code: 'custom',
          message: `points is not used by ${p.kind}`,
          path: ['points'],
        });
      } else if (p.points.length < 2) {
        ctx.addIssue({ code: 'custom', message: 'points needs at least 2', path: ['points'] });
      }
    }
    if (p.kind === 'polyline' && p.points === undefined) {
      ctx.addIssue({ code: 'custom', message: 'polyline needs points', path: ['points'] });
    }
  });

// --- text, formula, image ----------------------------------------------------------------------

export const TextPropsSchema = z.strictObject({
  /** Plain text; `$...$` is inline math; `{{expr}}` is a live value. */
  content: z.string(),
  fontSize: PositiveNumber,
  fontFamily: z.enum(['sans', 'serif', 'mono', 'hand']),
  color: ColorRefSchema,
  align: z.enum(['left', 'center', 'right']),
  /** null = auto width. */
  width: PositiveNumber.nullable(),
});

export const FormulaPropsSchema = z.strictObject({
  latex: z.string(),
  fontSize: PositiveNumber,
  color: ColorRefSchema,
  /** Bidirectional link with a function or expression node. */
  linkedNodeId: NodeIdSchema.nullable(),
});

/** `[x, y, w, h]` in natural image pixels, with `w` and `h` positive. */
export const ImageCropSchema = z
  .tuple([FiniteNumber, FiniteNumber, FiniteNumber, FiniteNumber])
  .refine(([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0, {
    error: 'Crop must be [x, y, w, h] with x, y >= 0 and w, h > 0',
  });

export const ImagePropsSchema = z.strictObject({
  blob: BlobHashSchema,
  w: PositiveNumber,
  h: PositiveNumber,
  naturalW: z.int().positive(),
  naturalH: z.int().positive(),
  crop: ImageCropSchema.nullable(),
});

// --- plane -------------------------------------------------------------------------------------

export const AxisConfigSchema = z.strictObject({
  visible: z.boolean(),
  label: z.string(),
  scale: z.enum(['linear', 'log']),
  step: z.union([z.literal('auto'), PositiveNumber]),
  tickFormat: z.enum(['decimal', 'fraction', 'piMultiple', 'degrees', 'scientific']),
  showNumbers: z.boolean(),
  showArrow: z.boolean(),
});

export const PlanePropsSchema = z.strictObject({
  /** false = page default plane: no frame, fills the page. */
  bounded: z.boolean(),
  /** Ignored when unbounded. */
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  view: z.strictObject({
    cx: FiniteNumber,
    cy: FiniteNumber,
    unitsPerPxX: PositiveNumber,
    unitsPerPxY: PositiveNumber,
  }),
  axes: z.strictObject({
    x: AxisConfigSchema,
    y: AxisConfigSchema,
    showOrigin: z.boolean(),
    equalAspect: z.boolean(),
  }),
  grid: z.strictObject({
    mode: z.enum(['none', 'lines', 'dots', 'polar']),
    major: z.union([z.literal('auto'), PositiveNumber]),
    /** Minor subdivisions per major step; 0 = none. */
    minor: z.number().nonnegative(),
    style: StrokeStyleSchema,
  }),
  measurement: z.strictObject({ unit: LengthUnitSchema, unitsPerMathUnit: PositiveNumber }),
  frame: z.strictObject({ visible: z.boolean(), background: ColorRefSchema.nullable() }),
});

// --- scene3d, frame, group ---------------------------------------------------------------------

export const Scene3DPropsSchema = z.strictObject({
  w: PositiveNumber,
  h: PositiveNumber,
  camera: z.strictObject({
    projection: z.enum(['orthographic', 'perspective', 'cabinet']),
    yaw: FiniteNumber,
    pitch: FiniteNumber,
    distance: PositiveNumber,
    target: Vec3Schema,
  }),
  renderMode: z.enum(['shaded', 'diagram']),
  showAxes: z.boolean(),
  showGridFloor: z.boolean(),
  hiddenEdges: z.enum(['dashed', 'hidden', 'solid']),
});

export const FramePropsSchema = z.strictObject({
  w: PositiveNumber,
  h: PositiveNumber,
  title: z.string(),
  slideOrder: z.int().nonnegative().nullable(),
});

export const GroupPropsSchema = z.strictObject({});

// --- Built-in kinds ----------------------------------------------------------------------------

export const StrokeItemKind = defineItem('stroke', StrokePropsSchema);
export const ShapeItemKind = defineItem('shape', ShapePropsSchema);
export const TextItemKind = defineItem('text', TextPropsSchema);
export const FormulaItemKind = defineItem('formula', FormulaPropsSchema);
export const ImageItemKind = defineItem('image', ImagePropsSchema);
export const PlaneItemKind = defineItem('plane', PlanePropsSchema);
export const Scene3DItemKind = defineItem('scene3d', Scene3DPropsSchema);
export const FrameItemKind = defineItem('frame', FramePropsSchema);
export const GroupItemKind = defineItem('group', GroupPropsSchema);

export const StrokeItemSchema = StrokeItemKind.schema;
export const ShapeItemSchema = ShapeItemKind.schema;
export const TextItemSchema = TextItemKind.schema;
export const FormulaItemSchema = FormulaItemKind.schema;
export const ImageItemSchema = ImageItemKind.schema;
export const PlaneItemSchema = PlaneItemKind.schema;
export const Scene3DItemSchema = Scene3DItemKind.schema;
export const FrameItemSchema = FrameItemKind.schema;
export const GroupItemSchema = GroupItemKind.schema;

export const BUILTIN_ITEM_KINDS = [
  StrokeItemKind,
  ShapeItemKind,
  TextItemKind,
  FormulaItemKind,
  ImageItemKind,
  PlaneItemKind,
  Scene3DItemKind,
  FrameItemKind,
  GroupItemKind,
] as const;

export const ItemSchema = z.discriminatedUnion('type', [
  StrokeItemSchema,
  ShapeItemSchema,
  TextItemSchema,
  FormulaItemSchema,
  ImageItemSchema,
  PlaneItemSchema,
  Scene3DItemSchema,
  FrameItemSchema,
  GroupItemSchema,
]);

export type StrokeItem = z.infer<typeof StrokeItemSchema>;
export type ShapeItem = z.infer<typeof ShapeItemSchema>;
export type TextItem = z.infer<typeof TextItemSchema>;
export type FormulaItem = z.infer<typeof FormulaItemSchema>;
export type ImageItem = z.infer<typeof ImageItemSchema>;
export type PlaneItem = z.infer<typeof PlaneItemSchema>;
export type Scene3DItem = z.infer<typeof Scene3DItemSchema>;
export type FrameItem = z.infer<typeof FrameItemSchema>;
export type GroupItem = z.infer<typeof GroupItemSchema>;
export type Item = z.infer<typeof ItemSchema>;
export type ItemType = Item['type'];
export type AxisConfig = z.infer<typeof AxisConfigSchema>;
