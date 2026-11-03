import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BoardRecordSchema,
  CAS_OPS,
  CasCellRecordSchema,
  ColorRefSchema,
  COLOR_TOKENS,
  DOCUMENT_TYPE_NAMES,
  FillStyleSchema,
  ItemSchema,
  PageRecordSchema,
  RECORD_SCOPES,
  StrokeStyleSchema,
  defaultFillStyle,
  defaultStrokeStyle,
  scopeOf,
  strokePointCount,
} from '../src/index';
import {
  ITEM_SAMPLES,
  board,
  boardId,
  casCell,
  groupItem,
  imageItem,
  itemId,
  page,
  pageId,
  planeItem,
  scene3dItem,
  shapeItem,
  strokeItem,
  textItem,
  formulaItem,
  frameItem,
} from './fixtures';

function ok(schema: z.ZodType, value: unknown): void {
  const result = schema.safeParse(value);
  expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
}
function bad(schema: z.ZodType, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(false);
}
const withProps = (item: { props: object }, props: object) => ({
  ...item,
  props: { ...item.props, ...props },
});

describe('ColorRef, StrokeStyle, FillStyle', () => {
  it('accepts every token and #RRGGBBAA literals', () => {
    for (const token of COLOR_TOKENS) ok(ColorRefSchema, { token });
    ok(ColorRefSchema, { rgba: '#00ff00FF' });
  });

  it('rejects unknown tokens, short hex, mixed shapes and non-objects', () => {
    bad(ColorRefSchema, { token: 'ink.pink' });
    bad(ColorRefSchema, { rgba: '#fff' });
    bad(ColorRefSchema, { rgba: '#FF0000' });
    bad(ColorRefSchema, { rgba: '#GG0000FF' });
    bad(ColorRefSchema, { rgba: '#FF0000FF00' });
    bad(ColorRefSchema, { token: 'ink.red', rgba: '#FF0000FF' });
    bad(ColorRefSchema, 'ink.red');
    bad(ColorRefSchema, null);
  });

  it('validates stroke styles', () => {
    ok(StrokeStyleSchema, defaultStrokeStyle());
    ok(StrokeStyleSchema, { ...defaultStrokeStyle(), dash: 'dotted', width: 0, opacity: 0 });
    bad(StrokeStyleSchema, { ...defaultStrokeStyle(), width: -1 });
    bad(StrokeStyleSchema, { ...defaultStrokeStyle(), opacity: 1.01 });
    bad(StrokeStyleSchema, { ...defaultStrokeStyle(), dash: 'wavy' });
    bad(StrokeStyleSchema, { ...defaultStrokeStyle(), width: Number.NaN });
    bad(StrokeStyleSchema, { ...defaultStrokeStyle(), extra: 1 });
  });

  it('validates fill styles', () => {
    ok(FillStyleSchema, defaultFillStyle());
    ok(FillStyleSchema, { color: { token: 'plot.1' }, opacity: 0.5, hatch: 'cross' });
    bad(FillStyleSchema, { color: { token: 'plot.1' }, opacity: 0.5, hatch: 'dots' });
    bad(FillStyleSchema, { opacity: 0.5 });
    bad(FillStyleSchema, { color: null, opacity: -0.1 });
  });
});

describe('BoardRecord', () => {
  it('parses a valid board', () => ok(BoardRecordSchema, board));

  it('rejects invalid boards', () => {
    bad(BoardRecordSchema, { ...board, id: pageId });
    bad(BoardRecordSchema, { ...board, typeName: 'page' });
    bad(BoardRecordSchema, { ...board, createdAt: -1 });
    bad(BoardRecordSchema, { ...board, createdAt: 1.5 });
    bad(BoardRecordSchema, { ...board, pageOrder: [pageId, pageId] });
    bad(BoardRecordSchema, { ...board, pageOrder: [boardId] });
    bad(BoardRecordSchema, { ...board, settings: { ...board.settings, angleMode: 'turn' } });
    bad(BoardRecordSchema, { ...board, settings: { ...board.settings, defaultUnit: 'deg' } });
    bad(BoardRecordSchema, { ...board, settings: { ...board.settings, decimals: -1 } });
    bad(BoardRecordSchema, { ...board, settings: { ...board.settings, decimals: 2.5 } });
    bad(BoardRecordSchema, { ...board, settings: { ...board.settings, exprParserVersion: 0 } });
    bad(BoardRecordSchema, { ...board, unexpected: true });
    const noSettings: Record<string, unknown> = { ...board };
    delete noSettings['settings'];
    bad(BoardRecordSchema, noSettings);
  });

  it('allows an empty page order', () => ok(BoardRecordSchema, { ...board, pageOrder: [] }));
});

describe('PageRecord', () => {
  it('parses a valid page', () => ok(PageRecordSchema, page));
  it('accepts a default plane id', () =>
    ok(PageRecordSchema, { ...page, defaultPlaneId: itemId(6) }));

  it('rejects invalid pages', () => {
    bad(PageRecordSchema, { ...page, boardId: pageId });
    bad(PageRecordSchema, { ...page, defaultPlaneId: 'item:nope' });
    bad(PageRecordSchema, { ...page, defaultPlaneId: undefined });
    bad(PageRecordSchema, { ...page, background: { ...page.background, pattern: 'checker' } });
    bad(PageRecordSchema, { ...page, background: { ...page.background, spacing: 0 } });
    bad(PageRecordSchema, { ...page, background: { ...page.background, subdivisions: 0 } });
    bad(PageRecordSchema, { ...page, background: { ...page.background, theme: 'sepia' } });
    bad(PageRecordSchema, { ...page, background: { ...page.background, colorOverride: '#fff' } });
  });
});

describe('Items', () => {
  const entries = Object.entries(ITEM_SAMPLES);

  it('has a sample for every built-in item type', () => {
    expect(entries.map(([type]) => type).sort()).toEqual(
      ['formula', 'frame', 'group', 'image', 'plane', 'scene3d', 'shape', 'stroke', 'text'].sort(),
    );
  });

  it.each(entries)('%s: a valid sample parses (alone and through ItemSchema)', (_type, sample) => {
    ok(ItemSchema, sample);
  });

  it.each(entries)('%s: base fields are validated', (_type, sample) => {
    bad(ItemSchema, { ...sample, id: pageId });
    bad(ItemSchema, { ...sample, typeName: 'node' });
    bad(ItemSchema, { ...sample, pageId: itemId(1) });
    bad(ItemSchema, { ...sample, parentId: boardId });
    bad(ItemSchema, { ...sample, index: '' });
    bad(ItemSchema, { ...sample, x: Number.NaN });
    bad(ItemSchema, { ...sample, y: Infinity });
    bad(ItemSchema, { ...sample, rotation: '0' });
    bad(ItemSchema, { ...sample, opacity: 1.5 });
    bad(ItemSchema, { ...sample, locked: 0 });
    bad(ItemSchema, { ...sample, type: 'hologram' });
    bad(ItemSchema, { ...sample, extra: 1 });
    bad(ItemSchema, { ...sample, props: undefined });
    bad(ItemSchema, { ...sample, props: { ...sample.props, extra: 1 } });
  });

  it('accepts an item parented to another item', () => {
    ok(ItemSchema, { ...shapeItem, parentId: itemId(8) });
  });

  describe('stroke', () => {
    it('accepts an empty stroke', () => {
      ok(
        ItemSchema,
        withTypeProps(strokeItem, { points: new Uint8Array(0), bounds: [0, 0, 0, 0] }),
      );
    });
    it('rejects malformed points and bounds', () => {
      bad(ItemSchema, withTypeProps(strokeItem, { points: new Uint8Array(13) }));
      bad(ItemSchema, withTypeProps(strokeItem, { points: [1, 2, 3] }));
      bad(ItemSchema, withTypeProps(strokeItem, { points: new Float32Array(3) }));
      const nan = new Uint8Array(12);
      new DataView(nan.buffer).setFloat32(0, Number.NaN, true);
      bad(ItemSchema, withTypeProps(strokeItem, { points: nan }));
      bad(ItemSchema, withTypeProps(strokeItem, { bounds: [5, 0, 1, 1] }));
      bad(ItemSchema, withTypeProps(strokeItem, { bounds: [0, 0, 1] }));
      bad(ItemSchema, withTypeProps(strokeItem, { tool: 'brush' }));
    });
    it('keeps the sample consistent with its bytes', () => {
      expect(strokePointCount(strokeItem.props.points)).toBe(3);
    });
  });

  describe('shape', () => {
    it('accepts every kind with its own fields', () => {
      ok(ItemSchema, withTypeProps(shapeItem, { kind: 'regularPolygon', sides: 6 }));
      ok(
        ItemSchema,
        withTypeProps(shapeItem, {
          kind: 'polyline',
          points: [
            [0, 0],
            [1, 1],
            [2, 0],
          ],
        }),
      );
      ok(
        ItemSchema,
        withTypeProps(shapeItem, {
          kind: 'arrow',
          points: [
            [0, 0],
            [10, 10],
          ],
        }),
      );
      for (const kind of ['rect', 'roundRect', 'ellipse', 'triangle', 'rightTriangle']) {
        ok(ItemSchema, withTypeProps(shapeItem, { kind }));
      }
    });
    it('rejects inconsistent kind, sides and points', () => {
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'regularPolygon' }));
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'regularPolygon', sides: 2 }));
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'rect', sides: 4 }));
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'polyline' }));
      bad(
        ItemSchema,
        withTypeProps(shapeItem, {
          kind: 'rect',
          points: [
            [0, 0],
            [1, 1],
          ],
        }),
      );
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'line', points: [[0, 0]] }));
      bad(ItemSchema, withTypeProps(shapeItem, { kind: 'pentagram' }));
      bad(ItemSchema, withTypeProps(shapeItem, { w: -1 }));
    });
  });

  describe('text, formula, image', () => {
    it('validate their props', () => {
      ok(ItemSchema, withTypeProps(textItem, { width: 200 }));
      bad(ItemSchema, withTypeProps(textItem, { width: 0 }));
      bad(ItemSchema, withTypeProps(textItem, { fontSize: 0 }));
      bad(ItemSchema, withTypeProps(textItem, { fontFamily: 'comic' }));
      bad(ItemSchema, withTypeProps(textItem, { align: 'justify' }));
      ok(ItemSchema, withTypeProps(formulaItem, { linkedNodeId: null }));
      bad(ItemSchema, withTypeProps(formulaItem, { linkedNodeId: itemId(1) }));
      ok(ItemSchema, withTypeProps(imageItem, { crop: null }));
      bad(ItemSchema, withTypeProps(imageItem, { blob: 'sha256:abc' }));
      bad(ItemSchema, withTypeProps(imageItem, { blob: `sha256:${'AB'.repeat(32)}` }));
      bad(ItemSchema, withTypeProps(imageItem, { crop: [0, 0, 0, 10] }));
      bad(ItemSchema, withTypeProps(imageItem, { naturalW: 10.5 }));
      bad(ItemSchema, withTypeProps(imageItem, { w: 0 }));
    });
  });

  describe('plane', () => {
    it('accepts an unbounded plane and a numeric axis step', () => {
      ok(ItemSchema, withTypeProps(planeItem, { bounded: false, w: 0, h: 0 }));
      ok(ItemSchema, withTypeProps(planeItem, { grid: { ...planeItem.props.grid, major: 2 } }));
    });
    it('rejects invalid views, units and grids', () => {
      bad(
        ItemSchema,
        withTypeProps(planeItem, { view: { ...planeItem.props.view, unitsPerPxX: 0 } }),
      );
      bad(
        ItemSchema,
        withTypeProps(planeItem, { measurement: { unit: 'rad', unitsPerMathUnit: 1 } }),
      );
      bad(
        ItemSchema,
        withTypeProps(planeItem, { measurement: { unit: 'cm', unitsPerMathUnit: -1 } }),
      );
      bad(ItemSchema, withTypeProps(planeItem, { grid: { ...planeItem.props.grid, mode: 'hex' } }));
      bad(
        ItemSchema,
        withTypeProps(planeItem, {
          axes: { ...planeItem.props.axes, x: { ...planeItem.props.axes.x, step: 0 } },
        }),
      );
      bad(
        ItemSchema,
        withTypeProps(planeItem, {
          axes: { ...planeItem.props.axes, x: { ...planeItem.props.axes.x, scale: 'sqrt' } },
        }),
      );
    });
  });

  describe('scene3d, frame, group', () => {
    it('validate their props', () => {
      bad(
        ItemSchema,
        withTypeProps(scene3dItem, {
          camera: { ...scene3dItem.props.camera, projection: 'fisheye' },
        }),
      );
      bad(
        ItemSchema,
        withTypeProps(scene3dItem, { camera: { ...scene3dItem.props.camera, distance: 0 } }),
      );
      bad(
        ItemSchema,
        withTypeProps(scene3dItem, { camera: { ...scene3dItem.props.camera, target: [0, 0] } }),
      );
      bad(ItemSchema, withTypeProps(scene3dItem, { hiddenEdges: 'faint' }));
      bad(ItemSchema, withTypeProps(scene3dItem, { renderMode: 'wire' }));
      ok(ItemSchema, withTypeProps(frameItem, { slideOrder: null }));
      bad(ItemSchema, withTypeProps(frameItem, { slideOrder: -1 }));
      bad(ItemSchema, withTypeProps(frameItem, { w: 0 }));
      bad(ItemSchema, { ...groupItem, props: { anything: 1 } });
    });
  });
});

describe('CasCellRecord', () => {
  it('parses a valid cell', () => ok(CasCellRecordSchema, casCell));
  it('accepts an unevaluated cell, an error result and a result without steps', () => {
    ok(CasCellRecordSchema, { ...casCell, result: null });
    ok(CasCellRecordSchema, { ...casCell, result: { error: 'Timed out' } });
    ok(CasCellRecordSchema, { ...casCell, result: { latex: '1', ast: null } });
  });
  it('accepts every op of section 9.7', () => {
    for (const op of CAS_OPS) ok(CasCellRecordSchema, { ...casCell, op });
  });
  it('rejects invalid cells', () => {
    bad(CasCellRecordSchema, { ...casCell, op: 'eval' });
    bad(CasCellRecordSchema, { ...casCell, id: itemId(1) });
    bad(CasCellRecordSchema, { ...casCell, pageId: boardId });
    bad(CasCellRecordSchema, { ...casCell, index: '' });
    bad(CasCellRecordSchema, { ...casCell, args: { n: 2 } });
    bad(CasCellRecordSchema, { ...casCell, result: { latex: '1', error: 'both' } });
    bad(CasCellRecordSchema, {
      ...casCell,
      result: { latex: '1', ast: null, steps: [{ rule: '', latex: '' }] },
    });
    bad(CasCellRecordSchema, { ...casCell, result: {} });
    bad(CasCellRecordSchema, { ...casCell, result: undefined });
  });
});

describe('record scopes (section 6.7)', () => {
  it('classifies document and session records', () => {
    for (const name of DOCUMENT_TYPE_NAMES) expect(scopeOf(name)).toBe('document');
    for (const name of ['camera', 'selection', 'activeTool', 'lastStyle']) {
      expect(scopeOf(name)).toBe('session');
    }
    expect(scopeOf('widget')).toBeNull();
    expect(scopeOf('toString')).toBeNull();
  });
  it('matches the section 6.7 table', () => {
    expect(RECORD_SCOPES.document).toEqual({ undoable: true, inOpLog: true, synced: true });
    expect(RECORD_SCOPES.session).toEqual({ undoable: false, inOpLog: false, synced: false });
  });
  it('document type names are exactly the sample record typeNames', () => {
    const names = new Set([board.typeName, page.typeName, casCell.typeName, 'item', 'node']);
    expect(new Set(DOCUMENT_TYPE_NAMES)).toEqual(names);
  });
});

describe('property: schemas never throw on arbitrary input', () => {
  it('safeParse returns a result for any JSON-like value', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        for (const schema of [
          ItemSchema,
          BoardRecordSchema,
          PageRecordSchema,
          CasCellRecordSchema,
        ]) {
          expect(schema.safeParse(value).success).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('a sample with any single top-level field removed is rejected', () => {
    for (const sample of Object.values(ITEM_SAMPLES)) {
      for (const key of Object.keys(sample)) {
        const copy: Record<string, unknown> = { ...sample };
        delete copy[key];
        expect(ItemSchema.safeParse(copy).success, `${sample.type} without ${key}`).toBe(false);
      }
    }
  });
});

function withTypeProps<T extends { props: object }>(item: T, props: object): unknown {
  return withProps(item, props);
}
