/**
 * ARCHITECTURE.md section 6, transcribed by hand. The schema's inferred types are compared with
 * these at compile time, so changing a Zod schema without changing the spec (or the reverse)
 * fails `pnpm typecheck`. This file contains types only and has no runtime effect.
 */
import type {
  BlobHash,
  BoardId,
  CasStep,
  CellId,
  ColorRef,
  FillStyle,
  FractionalIndex,
  ItemId,
  NodeId,
  PageId,
  StrokeStyle,
} from '../src/index';
import type { AnyUnit, LengthUnit } from '@dvizh/units';

// Section 6.1 is exercised through the ids below; section 6.2 is the shared types.
export type SpecColorRef =
  | {
      token:
        | 'ink.default'
        | 'ink.red'
        | 'ink.blue'
        | 'ink.green'
        | 'ink.orange'
        | 'ink.purple'
        | 'highlight.yellow'
        | 'highlight.green'
        | 'highlight.pink'
        | 'plot.1'
        | 'plot.2'
        | 'plot.3'
        | 'plot.4'
        | 'plot.5'
        | 'plot.6';
    }
  | { rgba: `#${string}` };

export interface SpecStrokeStyle {
  color: ColorRef;
  width: number;
  dash: 'solid' | 'dashed' | 'dotted';
  opacity: number;
}
export interface SpecFillStyle {
  color: ColorRef | null;
  opacity: number;
  hatch?: 'none' | 'diagonal' | 'cross';
}

export interface SpecBoardRecord {
  id: BoardId;
  typeName: 'board';
  title: string;
  createdAt: number;
  pageOrder: PageId[];
  settings: {
    angleMode: 'rad' | 'deg';
    defaultUnit: LengthUnit;
    decimals: number;
    exprParserVersion: number;
  };
}

export interface SpecPageBackground {
  pattern:
    'blank' | 'grid' | 'graph' | 'dots' | 'isometric' | 'isoDots' | 'lined' | 'polar' | 'hex';
  spacing: number;
  subdivisions: number;
  theme: 'light' | 'dark' | 'chalkboard';
  colorOverride: ColorRef | null;
  patternColorOverride: ColorRef | null;
}

export interface SpecPageRecord {
  id: PageId;
  typeName: 'page';
  boardId: BoardId;
  title: string;
  background: SpecPageBackground;
  defaultPlaneId: ItemId | null;
}

export interface SpecItemBase<T extends string, P> {
  id: ItemId;
  typeName: 'item';
  type: T;
  pageId: PageId;
  parentId: PageId | ItemId;
  index: FractionalIndex;
  x: number;
  y: number;
  rotation: number;
  opacity: number;
  locked: boolean;
  props: P;
}

export type SpecStrokeItem = SpecItemBase<
  'stroke',
  {
    tool: 'pen' | 'highlighter';
    style: StrokeStyle;
    pressureEnabled: boolean;
    points: Uint8Array;
    bounds: [number, number, number, number];
  }
>;

export type SpecShapeItem = SpecItemBase<
  'shape',
  {
    kind:
      | 'line'
      | 'arrow'
      | 'doubleArrow'
      | 'rect'
      | 'roundRect'
      | 'ellipse'
      | 'triangle'
      | 'rightTriangle'
      | 'regularPolygon'
      | 'polyline';
    w: number;
    h: number;
    sides?: number;
    points?: [number, number][];
    stroke: StrokeStyle;
    fill: FillStyle;
  }
>;

export type SpecTextItem = SpecItemBase<
  'text',
  {
    content: string;
    fontSize: number;
    fontFamily: 'sans' | 'serif' | 'mono' | 'hand';
    color: ColorRef;
    align: 'left' | 'center' | 'right';
    width: number | null;
  }
>;

export type SpecFormulaItem = SpecItemBase<
  'formula',
  { latex: string; fontSize: number; color: ColorRef; linkedNodeId: NodeId | null }
>;

export type SpecImageItem = SpecItemBase<
  'image',
  {
    blob: BlobHash;
    w: number;
    h: number;
    naturalW: number;
    naturalH: number;
    crop: [number, number, number, number] | null;
  }
>;

export interface SpecAxisConfig {
  visible: boolean;
  label: string;
  scale: 'linear' | 'log';
  step: 'auto' | number;
  tickFormat: 'decimal' | 'fraction' | 'piMultiple' | 'degrees' | 'scientific';
  showNumbers: boolean;
  showArrow: boolean;
}

export type SpecPlaneItem = SpecItemBase<
  'plane',
  {
    bounded: boolean;
    w: number;
    h: number;
    view: { cx: number; cy: number; unitsPerPxX: number; unitsPerPxY: number };
    axes: {
      x: SpecAxisConfig;
      y: SpecAxisConfig;
      showOrigin: boolean;
      equalAspect: boolean;
    };
    grid: {
      mode: 'none' | 'lines' | 'dots' | 'polar';
      major: 'auto' | number;
      minor: number;
      style: StrokeStyle;
    };
    measurement: { unit: LengthUnit; unitsPerMathUnit: number };
    frame: { visible: boolean; background: ColorRef | null };
  }
>;

export type SpecScene3DItem = SpecItemBase<
  'scene3d',
  {
    w: number;
    h: number;
    camera: {
      projection: 'orthographic' | 'perspective' | 'cabinet';
      yaw: number;
      pitch: number;
      distance: number;
      target: [number, number, number];
    };
    renderMode: 'shaded' | 'diagram';
    showAxes: boolean;
    showGridFloor: boolean;
    hiddenEdges: 'dashed' | 'hidden' | 'solid';
  }
>;

export type SpecFrameItem = SpecItemBase<
  'frame',
  { w: number; h: number; title: string; slideOrder: number | null }
>;
export type SpecGroupItem = SpecItemBase<'group', Record<string, never>>;

export type SpecItem =
  | SpecStrokeItem
  | SpecShapeItem
  | SpecTextItem
  | SpecFormulaItem
  | SpecImageItem
  | SpecPlaneItem
  | SpecScene3DItem
  | SpecFrameItem
  | SpecGroupItem;

export type SpecNodeInput =
  { t: 'ref'; id: NodeId } | { t: 'expr'; src: string } | { t: 'num'; v: number; unit?: AnyUnit };

export interface SpecNodeStyle {
  stroke: StrokeStyle;
  fill: FillStyle;
  pointShape: 'dot' | 'cross' | 'ring' | 'hidden';
  pointSize: number;
  label: {
    show: boolean;
    mode: 'name' | 'nameValue' | 'value' | 'custom';
    custom?: string;
    offset: [number, number];
  };
}

export interface SpecMathNodeBase<K extends string, D> {
  id: NodeId;
  typeName: 'node';
  kind: K;
  pageId: PageId;
  hostId: ItemId | null;
  name: string | null;
  order: FractionalIndex;
  def: D;
  style: SpecNodeStyle;
  visible: boolean;
}

export interface SpecCasCellRecord {
  id: CellId;
  typeName: 'cell';
  pageId: PageId;
  index: FractionalIndex;
  op: SpecCasOp;
  inputLatex: string;
  args: Record<string, string>;
  result: { latex: string; ast: unknown; steps?: CasStep[] } | { error: string } | null;
}

export type SpecCasOp =
  | 'simplify'
  | 'expand'
  | 'factor'
  | 'apart'
  | 'solve'
  | 'nsolve'
  | 'solveSystem'
  | 'diff'
  | 'integrate'
  | 'limit'
  | 'series'
  | 'sum'
  | 'dsolve'
  | 'matrixOp'
  | 'gcd'
  | 'lcm'
  | 'factorInt'
  | 'stepsIntegrate'
  | 'stepsDiff';
