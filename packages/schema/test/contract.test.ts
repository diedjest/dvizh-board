import { describe, expect, it } from 'vitest';
import type {
  BoardRecord,
  CasCellRecord,
  CasOp,
  ColorRef,
  FillStyle,
  Item,
  MathNode,
  MathNodeOf,
  NodeDef,
  NodeKind,
  NodeInput,
  NodeStyle,
  PageBackground,
  PageRecord,
  PlaneItem,
  Scene3DItem,
  StrokeItem,
  StrokeStyle,
  AxisConfig,
  ShapeItem,
  TextItem,
  FormulaItem,
  ImageItem,
  FrameItem,
  GroupItem,
} from '../src/index';
import { CAS_OPS, NODE_KINDS } from '../src/index';
import type {
  SpecAxisConfig,
  SpecBoardRecord,
  SpecCasCellRecord,
  SpecCasOp,
  SpecColorRef,
  SpecFillStyle,
  SpecFormulaItem,
  SpecFrameItem,
  SpecGroupItem,
  SpecImageItem,
  SpecItem,
  SpecMathNodeBase,
  SpecNodeInput,
  SpecNodeStyle,
  SpecPageBackground,
  SpecPageRecord,
  SpecPlaneItem,
  SpecScene3DItem,
  SpecShapeItem,
  SpecStrokeItem,
  SpecStrokeStyle,
  SpecTextItem,
} from './spec-types';

/**
 * Compile-time contract: the types inferred from the Zod schemas must be mutually assignable with
 * the hand-written ARCHITECTURE.md section 6 types. If either side drifts, `pnpm typecheck` fails
 * on the `Expect<...>` line, because `Mutual` collapses to `false`.
 */
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;

export type Checks = [
  Expect<Mutual<ColorRef, SpecColorRef>>,
  Expect<Mutual<StrokeStyle, SpecStrokeStyle>>,
  Expect<Mutual<FillStyle, SpecFillStyle>>,
  Expect<Mutual<BoardRecord, SpecBoardRecord>>,
  Expect<Mutual<PageBackground, SpecPageBackground>>,
  Expect<Mutual<PageRecord, SpecPageRecord>>,
  Expect<Mutual<StrokeItem, SpecStrokeItem>>,
  Expect<Mutual<ShapeItem, SpecShapeItem>>,
  Expect<Mutual<TextItem, SpecTextItem>>,
  Expect<Mutual<FormulaItem, SpecFormulaItem>>,
  Expect<Mutual<ImageItem, SpecImageItem>>,
  Expect<Mutual<AxisConfig, SpecAxisConfig>>,
  Expect<Mutual<PlaneItem, SpecPlaneItem>>,
  Expect<Mutual<Scene3DItem, SpecScene3DItem>>,
  Expect<Mutual<FrameItem, SpecFrameItem>>,
  Expect<Mutual<GroupItem, SpecGroupItem>>,
  Expect<Mutual<Item, SpecItem>>,
  Expect<Mutual<NodeInput, SpecNodeInput>>,
  Expect<Mutual<NodeStyle, SpecNodeStyle>>,
  Expect<Mutual<CasCellRecord, SpecCasCellRecord>>,
  Expect<Mutual<CasOp, SpecCasOp>>,
  // Every node of every kind shares the section 6.5 base, with `kind` and `def` specialised.
  Expect<Mutual<MathNodeOf<'param'>, SpecMathNodeBase<'param', NodeDef<'param'>>>>,
  Expect<Mutual<MathNode, { [K in NodeKind]: SpecMathNodeBase<K, NodeDef<K>> }[NodeKind]>>,
  Expect<Mutual<MathNode['kind'], NodeKind>>,
  // The negative control: the checker really does reject a mismatch.
  Expect<Mutual<Mutual<number, string>, false>>,
];

describe('schema types match ARCHITECTURE.md section 6', () => {
  it('lists every CAS op of section 9.7', () => {
    expect(CAS_OPS).toHaveLength(19);
    const ops: SpecCasOp[] = [...CAS_OPS];
    expect(ops).toHaveLength(19);
  });

  it('has the 83 node kinds of the section 6.5 catalog', () => {
    expect(NODE_KINDS).toHaveLength(83);
  });
});
