/**
 * Container records, CAS cells and record scopes (ARCHITECTURE.md sections 6.3, 6.6 and 6.7).
 */
import { z } from 'zod';
import {
  BoardIdSchema,
  CellIdSchema,
  FractionalIndexSchema,
  ItemIdSchema,
  PageIdSchema,
} from './ids';
import { LengthUnitSchema, NonNegativeInt, PositiveInt, PositiveNumber } from './primitives';
import { ColorRefSchema, THEME_NAMES } from './style';

// --- Board and page ----------------------------------------------------------------------------

export const BoardSettingsSchema = z.strictObject({
  /** How trig functions interpret plain numbers. */
  angleMode: z.enum(['rad', 'deg']),
  /** Display default for measurements. */
  defaultUnit: LengthUnitSchema,
  /** Decimal places shown by default. */
  decimals: z.int().min(0).max(15),
  exprParserVersion: PositiveInt,
});

export const BoardRecordSchema = z.strictObject({
  id: BoardIdSchema,
  typeName: z.literal('board'),
  title: z.string(),
  /** Milliseconds since the Unix epoch. */
  createdAt: NonNegativeInt,
  /** Atomic list; last-writer-wins is acceptable for page ordering. */
  pageOrder: z.array(PageIdSchema).refine((ids) => new Set(ids).size === ids.length, {
    error: 'pageOrder must not repeat a page',
  }),
  settings: BoardSettingsSchema,
});
export type BoardRecord = z.infer<typeof BoardRecordSchema>;

export const PAGE_PATTERNS = [
  'blank',
  'grid',
  'graph',
  'dots',
  'isometric',
  'isoDots',
  'lined',
  'polar',
  'hex',
] as const;

export const PageBackgroundSchema = z.strictObject({
  pattern: z.enum(PAGE_PATTERNS),
  /** World units. */
  spacing: PositiveNumber,
  /** For example 5 for graph paper. */
  subdivisions: PositiveInt,
  theme: z.enum(THEME_NAMES),
  colorOverride: ColorRefSchema.nullable(),
  patternColorOverride: ColorRefSchema.nullable(),
});
export type PageBackground = z.infer<typeof PageBackgroundSchema>;

export const PageRecordSchema = z.strictObject({
  id: PageIdSchema,
  typeName: z.literal('page'),
  boardId: BoardIdSchema,
  title: z.string(),
  background: PageBackgroundSchema,
  /** Unbounded plane, created lazily on first geometry use. */
  defaultPlaneId: ItemIdSchema.nullable(),
});
export type PageRecord = z.infer<typeof PageRecordSchema>;

// --- CAS cells ---------------------------------------------------------------------------------

export const CAS_OPS = [
  'simplify',
  'expand',
  'factor',
  'apart',
  'solve',
  'nsolve',
  'solveSystem',
  'diff',
  'integrate',
  'limit',
  'series',
  'sum',
  'dsolve',
  'matrixOp',
  'gcd',
  'lcm',
  'factorInt',
  'stepsIntegrate',
  'stepsDiff',
] as const;
export const CasOpSchema = z.enum(CAS_OPS);
export type CasOp = z.infer<typeof CasOpSchema>;

/**
 * One step of a worked solution. `rule` is a stable identifier that the UI maps to text through
 * `t()`, so persisted steps never contain display strings. `args` holds values for that text.
 */
export const CasStepSchema = z.strictObject({
  rule: z.string().min(1),
  latex: z.string(),
  args: z.record(z.string(), z.string()).optional(),
});
export type CasStep = z.infer<typeof CasStepSchema>;

export const CasResultSchema = z.union([
  z.strictObject({
    latex: z.string(),
    /** The result as `@dvizh/expr` AST JSON. Validated by `expr`, not here. */
    ast: z.unknown(),
    steps: z.array(CasStepSchema).optional(),
  }),
  z.strictObject({ error: z.string() }),
]);
export type CasResult = z.infer<typeof CasResultSchema>;

export const CasCellRecordSchema = z.strictObject({
  id: CellIdSchema,
  typeName: z.literal('cell'),
  pageId: PageIdSchema,
  index: FractionalIndexSchema,
  op: CasOpSchema,
  inputLatex: z.string(),
  args: z.record(z.string(), z.string()),
  /** null until the cell has been evaluated. */
  result: CasResultSchema.nullable(),
});
export type CasCellRecord = z.infer<typeof CasCellRecordSchema>;

// --- Record scopes -----------------------------------------------------------------------------

export const DOCUMENT_TYPE_NAMES = ['board', 'page', 'item', 'node', 'cell'] as const;
export type DocumentTypeName = (typeof DOCUMENT_TYPE_NAMES)[number];

/** Session state lives in `meta`, is device-local and is never a document record. */
export const SESSION_STATE_KEYS = ['camera', 'selection', 'activeTool', 'lastStyle'] as const;
export type SessionStateKey = (typeof SESSION_STATE_KEYS)[number];

export type RecordScope = 'document' | 'session';

export interface ScopeTraits {
  readonly undoable: boolean;
  readonly inOpLog: boolean;
  readonly synced: boolean;
}

export const RECORD_SCOPES: Readonly<Record<RecordScope, ScopeTraits>> = {
  document: { undoable: true, inOpLog: true, synced: true },
  session: { undoable: false, inOpLog: false, synced: false },
};

/** Scope of a document record type or a session state key; null for anything else. */
export function scopeOf(name: string): RecordScope | null {
  if ((DOCUMENT_TYPE_NAMES as readonly string[]).includes(name)) return 'document';
  if ((SESSION_STATE_KEYS as readonly string[]).includes(name)) return 'session';
  return null;
}
