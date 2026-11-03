/**
 * Schema-valid records, for the tests that exercise validation, the codec and stroke bytes.
 * (`helpers.ts` builds loose records on purpose: the store itself does not validate by default.)
 */
import {
  defaultNodeStyle,
  defaultStrokeStyle,
  deterministicId,
  encodeStrokePoints,
  nodeRef,
  type BoardRecord,
  type CasCellRecord,
  type MathNode,
  type PageRecord,
  type StrokeItem,
} from '@dvizh/schema';
import type { DocRecord } from '../src/index';

export const boardId = deterministicId('board', 1);
export const page1 = deterministicId('page', 1);
export const page2 = deterministicId('page', 2);
export const itemId = (n: number) => deterministicId('item', n);
export const nodeId = (n: number) => deterministicId('node', n);
export const cellId = (n: number) => deterministicId('cell', n);

export function validBoard(pageOrder: readonly string[] = [page1, page2]): DocRecord {
  const board: BoardRecord = {
    id: boardId,
    typeName: 'board',
    title: 'Algebra II',
    createdAt: 1_730_000_000_000,
    pageOrder: pageOrder as BoardRecord['pageOrder'],
    settings: { angleMode: 'deg', defaultUnit: 'cm', decimals: 3, exprParserVersion: 1 },
  };
  return board;
}

export function validPage(id = page1, defaultPlaneId: string | null = null): DocRecord {
  const page: PageRecord = {
    id: id as PageRecord['id'],
    typeName: 'page',
    boardId,
    title: 'Page',
    background: {
      pattern: 'graph',
      spacing: 40,
      subdivisions: 5,
      theme: 'light',
      colorOverride: null,
      patternColorOverride: null,
    },
    defaultPlaneId: defaultPlaneId as PageRecord['defaultPlaneId'],
  };
  return page;
}

function itemBase(n: number, type: string, pageId = page1, parentId: string = pageId) {
  return {
    id: itemId(n),
    typeName: 'item' as const,
    type,
    pageId,
    parentId,
    index: 'a0',
    x: 10,
    y: -20,
    rotation: 0.5,
    opacity: 1,
    locked: false,
  };
}

/** Three points (x, y, pressure) as little-endian Float32 bytes. */
export const STROKE_BYTES = encodeStrokePoints([0, 0, 0.5, 10, 5, 0.6, 20, 12, 0.7]);

export function validStroke(n = 1, pageId = page1, parentId: string = pageId): DocRecord {
  const stroke: StrokeItem = {
    ...itemBase(n, 'stroke', pageId, parentId),
    props: {
      tool: 'pen',
      style: defaultStrokeStyle(),
      pressureEnabled: true,
      points: STROKE_BYTES,
      bounds: [0, 0, 20, 12],
    },
  } as StrokeItem;
  return stroke;
}

export function validGroup(n: number, pageId = page1, parentId: string = pageId): DocRecord {
  return { ...itemBase(n, 'group', pageId, parentId), props: {} } as unknown as DocRecord;
}

export function validShape(n: number, pageId = page1, parentId: string = pageId): DocRecord {
  return {
    ...itemBase(n, 'shape', pageId, parentId),
    props: {
      kind: 'rect',
      w: 120,
      h: 80,
      stroke: defaultStrokeStyle(),
      fill: { color: { token: 'highlight.yellow' }, opacity: 0.4, hatch: 'diagonal' },
    },
  } as unknown as DocRecord;
}

export function validFormula(n: number, linkedNodeId: string | null): DocRecord {
  return {
    ...itemBase(n, 'formula'),
    props: { latex: 'y=x^2', fontSize: 28, color: { rgba: '#112233FF' }, linkedNodeId },
  } as unknown as DocRecord;
}

const axis = {
  visible: true,
  label: 'x',
  scale: 'linear',
  step: 'auto',
  tickFormat: 'decimal',
  showNumbers: true,
  showArrow: true,
} as const;

export function validPlane(n: number, pageId = page1): DocRecord {
  return {
    ...itemBase(n, 'plane', pageId),
    props: {
      bounded: true,
      w: 600,
      h: 400,
      view: { cx: 0, cy: 0, unitsPerPxX: 0.02, unitsPerPxY: 0.02 },
      axes: { x: axis, y: { ...axis, label: 'y', step: 2 }, showOrigin: true, equalAspect: true },
      grid: { mode: 'lines', major: 'auto', minor: 5, style: defaultStrokeStyle() },
      measurement: { unit: 'unit', unitsPerMathUnit: 1 },
      frame: { visible: true, background: null },
    },
  } as unknown as DocRecord;
}

export function validPoint(
  n: number,
  hostId: string | null = null,
  name: string | null = null,
  pageId = page1,
): DocRecord {
  return {
    id: nodeId(n),
    typeName: 'node',
    kind: 'pt.free',
    pageId,
    hostId,
    name,
    order: 'a0',
    def: { x: 1, y: 2 },
    style: defaultNodeStyle(),
    visible: true,
  } as unknown as DocRecord;
}

/** A midpoint node that references nodes `a` and `b`. */
export function validMidpoint(n: number, a: number, b: number, hostId: string | null = null) {
  const node: MathNode = {
    id: nodeId(n),
    typeName: 'node',
    kind: 'pt.midpoint',
    pageId: page1,
    hostId: hostId as MathNode['hostId'],
    name: null,
    order: 'a0',
    def: { a: nodeRef(nodeId(a)), b: nodeRef(nodeId(b)) },
    style: defaultNodeStyle(),
    visible: true,
  } as MathNode;
  return node as unknown as DocRecord;
}

export function validCell(n: number, pageId = page1): DocRecord {
  const cell: CasCellRecord = {
    id: cellId(n),
    typeName: 'cell',
    pageId: pageId as CasCellRecord['pageId'],
    index: 'a0',
    op: 'integrate',
    inputLatex: '\\int x^2\\,dx',
    args: { variable: 'x' },
    result: null,
  };
  return cell;
}

/** A small consistent document: a board, two pages, a plane with a point, a stroke, a cell. */
export function validDocument(): DocRecord[] {
  return [
    validBoard(),
    validPage(page1, itemId(6)),
    validPage(page2),
    validPlane(6),
    validStroke(1),
    validShape(2),
    validPoint(1, itemId(6), 'A'),
    validPoint(2, itemId(6), 'B'),
    validMidpoint(3, 1, 2, itemId(6)),
    validCell(1),
  ];
}
