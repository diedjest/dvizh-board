/**
 * @dvizh/schema: record types, Zod schemas, IDs, migrations, color tokens.
 *
 * Every record type is inferred from its Zod schema, so a type and its validator cannot drift.
 * Pure: no DOM, no I/O.
 */

// Identifiers
export {
  BlobHashSchema,
  BoardIdSchema,
  CellIdSchema,
  FractionalIndexSchema,
  ID_PREFIXES,
  ItemIdSchema,
  NodeIdSchema,
  PageIdSchema,
  blobHashFromHex,
  createIdGenerator,
  deterministicId,
  idPrefix,
  idSchema,
  isBlobHash,
  isId,
  isUlid,
  newId,
} from './ids';
export type {
  BlobHash,
  BoardId,
  CellId,
  FractionalIndex,
  Id,
  IdGenerator,
  IdGeneratorOptions,
  IdPrefix,
  ItemId,
  NodeId,
  PageId,
} from './ids';

// Shared building blocks
export {
  AngleUnitSchema,
  AnyUnitSchema,
  AreaUnitSchema,
  FiniteNumber,
  LengthUnitSchema,
  NonBlankString,
  NonNegativeInt,
  NonNegativeNumber,
  PositiveInt,
  PositiveNumber,
  UnitInterval,
  Vec2Schema,
  Vec3Schema,
  VolumeUnitSchema,
} from './primitives';
export type { Vec2Tuple, Vec3Tuple } from './primitives';

// Colors, styles, themes
export {
  COLOR_TOKENS,
  ColorRefSchema,
  ColorTokenSchema,
  DASH_STYLES,
  FillStyleSchema,
  RgbaHexSchema,
  StrokeStyleSchema,
  THEME_NAMES,
  ThemeSchema,
  defaultFillStyle,
  defaultStrokeStyle,
} from './style';
export type { ColorRef, ColorToken, FillStyle, StrokeStyle, Theme, ThemeName } from './style';
export { THEMES, getTheme } from './themes';

// Stroke points
export {
  STROKE_POINT_BYTES,
  decodeStrokePointList,
  decodeStrokePoints,
  encodeStrokePointList,
  encodeStrokePoints,
  isValidStrokeBytes,
  strokePointCount,
} from './stroke-codec';
export type { StrokePoint } from './stroke-codec';

// Node inputs and shared definition parts
export {
  DomainSchema,
  ExtentSchema,
  NODE_LABEL_MODES,
  NODE_POINT_SHAPES,
  NodeExprInputSchema,
  NodeInputSchema,
  NodeNumInputSchema,
  NodeRefSchema,
  NodeStyleSchema,
  PlaneSourceSchema,
  RangeSchema,
  Transform3Schema,
  TriangleSourceSchema,
  Vec3InputSchema,
  defaultNodeStyle,
  nodeExpr,
  nodeNum,
  nodeRef,
} from './node-input';
export type { NodeInput, NodeRef, NodeStyle, Vec3Input } from './node-input';

// Items
export {
  AxisConfigSchema,
  BUILTIN_ITEM_KINDS,
  FormulaItemKind,
  FormulaItemSchema,
  FormulaPropsSchema,
  FrameItemKind,
  FrameItemSchema,
  FramePropsSchema,
  GroupItemKind,
  GroupItemSchema,
  GroupPropsSchema,
  ITEM_TYPE_RE,
  ImageCropSchema,
  ImageItemKind,
  ImageItemSchema,
  ImagePropsSchema,
  ItemSchema,
  PlaneItemKind,
  PlaneItemSchema,
  PlanePropsSchema,
  SHAPE_KINDS,
  Scene3DItemKind,
  Scene3DItemSchema,
  Scene3DPropsSchema,
  ShapeItemKind,
  ShapeItemSchema,
  ShapePropsSchema,
  StrokeBoundsSchema,
  StrokeItemKind,
  StrokeItemSchema,
  StrokePropsSchema,
  TextItemKind,
  TextItemSchema,
  TextPropsSchema,
  defineItem,
  itemBaseShape,
} from './items';
export type {
  AxisConfig,
  FormulaItem,
  FrameItem,
  GroupItem,
  ImageItem,
  Item,
  ItemBase,
  ItemKindSchema,
  ItemType,
  PlaneItem,
  Scene3DItem,
  ShapeItem,
  StrokeItem,
  TextItem,
} from './items';

// Math nodes
export { NODE_KIND_RE, NODE_NAME_RE, NodeNameSchema, defineNode, nodeBaseShape } from './node';
export type { MathNodeBase, NodeKindSchema } from './node';
export { NODE_DEFS, NODE_KINDS, NODE_KIND_SCHEMAS, NodeSchema, isNodeKind } from './nodes/catalog';
export type { MathNode, MathNodeOf, NodeDef, NodeDefs, NodeKind } from './nodes/catalog';
export * as nodeDefs from './nodes/defs';

// Containers, CAS cells, scopes
export {
  BoardRecordSchema,
  BoardSettingsSchema,
  CAS_OPS,
  CasCellRecordSchema,
  CasOpSchema,
  CasResultSchema,
  CasStepSchema,
  DOCUMENT_TYPE_NAMES,
  PAGE_PATTERNS,
  PageBackgroundSchema,
  PageRecordSchema,
  RECORD_SCOPES,
  SESSION_STATE_KEYS,
  scopeOf,
} from './records';
export type {
  BoardRecord,
  CasCellRecord,
  CasOp,
  CasResult,
  CasStep,
  DocumentTypeName,
  PageBackground,
  PageRecord,
  RecordScope,
  ScopeTraits,
  SessionStateKey,
} from './records';

// Registries (extension points)
export { KindRegistry, SchemaRegistry, createSchemaRegistry } from './registry';
export type { AnyItem, AnyNode, AnyRecord, ItemRegistration, NodeRegistration } from './registry';

// Migrations
export {
  MIGRATIONS,
  MigrationError,
  SCHEMA_VERSION,
  SchemaTooNewError,
  isWritableVersion,
  migrate,
} from './migrate';
export type { MigrateOptions, Migration, MigrationResult, RawRecord } from './migrate';
