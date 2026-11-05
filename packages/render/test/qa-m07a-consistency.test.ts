/**
 * QA (M07a): cross-checks between the parts of one ItemDef that must agree: the snap features it
 * offers lie on what it draws, so they must be hit by its hit test and sit inside its bounds; a
 * record survives the document codec; a translucent arrow must not double-darken its head.
 */
import fc from 'fast-check';
import type { Vec2 } from '@dvizh/geom2d';
import { ItemSchema, deterministicId, getTheme, type ItemId, type ShapeItem } from '@dvizh/schema';
import { DocStore, decodeRecord, encodeRecord } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import { SceneIndex, createItemDefs, shapeDef, type ShapeKind } from '../src/index';
import { Recorder, anchorPoints } from './recorder';
import { PAGE, shape } from './shape-factory';

const ALL_KINDS: ShapeKind[] = [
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
];

const CTX = { item: () => undefined, children: () => [] };

const kindArb = fc.constantFrom(...ALL_KINDS);

/** Points that every snap feature says lie ON the drawn outline (centres excluded). */
function onOutline(item: ShapeItem): Vec2[] {
  const out: Vec2[] = [];
  for (const f of shapeDef.snapFeatures!(item)) {
    if (f.t === 'point') {
      if (f.kind !== 'center') out.push(f.p);
    } else if (f.t === 'poly') {
      out.push(...f.pts);
    } else if (f.t === 'line') {
      // Shapes only offer segments, which carry their length.
      expect(f.extent).toBe('segment');
      const len = f.len ?? 0;
      out.push(f.p, { x: f.p.x + f.d.x * len, y: f.p.y + f.d.y * len });
    } else if (f.t === 'circle') {
      for (let k = 0; k < 12; k += 1) {
        const a = (2 * Math.PI * k) / 12;
        out.push({ x: f.c.x + f.r * Math.cos(a), y: f.c.y + f.r * Math.sin(a) });
      }
    }
  }
  return out;
}

describe('snap features, hit test and bounds agree (property)', () => {
  it('every outline snap feature is hit at half a pixel tolerance and lies inside the bounds', () => {
    fc.assert(
      fc.property(
        kindArb,
        fc.double({ min: -400, max: 400, noNaN: true }),
        fc.double({ min: -400, max: 400, noNaN: true }),
        fc.double({ min: 8, max: 300, noNaN: true }),
        fc.double({ min: 8, max: 300, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.integer({ min: 3, max: 40 }),
        fc.boolean(),
        fc.constantFrom(0.02, 0.5, 1, 16, 64),
        fc.array(
          fc.tuple(
            fc.double({ min: -150, max: 150, noNaN: true }),
            fc.double({ min: -150, max: 150, noNaN: true }),
          ),
          { minLength: 3, maxLength: 6 },
        ),
        (kind, x, y, w, h, rotation, sides, filled, zoom, pts) => {
          const isLine = kind === 'line' || kind === 'arrow' || kind === 'doubleArrow';
          const points: [number, number][] | undefined = isLine
            ? [pts[0]!, pts[1]!]
            : kind === 'polyline'
              ? pts
              : undefined;
          // Skip degenerate point shapes (two coincident points): nothing to snap to.
          if (points !== undefined) {
            fc.pre(Math.hypot(points[0]![0] - points[1]![0], points[0]![1] - points[1]![1]) > 1e-3);
          }
          const item = shape(kind, {
            x,
            y,
            rotation,
            props: {
              w,
              h,
              ...(kind === 'regularPolygon' ? { sides } : {}),
              ...(points === undefined ? {} : { points }),
              fill: filled
                ? { color: { token: 'ink.red' }, opacity: 1 }
                : { color: null, opacity: 1 },
            },
          });
          const b = shapeDef.bounds(item, CTX);
          const tol = 0.5 / zoom;
          for (const p of onOutline(item)) {
            expect(shapeDef.hitTest(item, p, tol, CTX), `${kind} feature at ${p.x},${p.y}`).toBe(
              true,
            );
            expect(p.x).toBeGreaterThanOrEqual(b.x - 1e-6);
            expect(p.x).toBeLessThanOrEqual(b.x + b.w + 1e-6);
            expect(p.y).toBeGreaterThanOrEqual(b.y - 1e-6);
            expect(p.y).toBeLessThanOrEqual(b.y + b.h + 1e-6);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('a center feature of a hollow shape is not hit, of a filled area shape it is', () => {
    for (const kind of ['rect', 'roundRect', 'ellipse', 'triangle', 'rightTriangle'] as const) {
      const hollow = shape(kind, { rotation: 0.7, x: 30, y: -20, props: { w: 200, h: 140 } });
      const filled = shape(kind, {
        rotation: 0.7,
        x: 30,
        y: -20,
        props: { w: 200, h: 140, fill: { color: { token: 'ink.red' }, opacity: 1 } },
      });
      const center = shapeDef.snapFeatures!(hollow).find(
        (f) => f.t === 'point' && f.kind === 'center',
      );
      expect(center).toBeDefined();
      const p = (center as { p: Vec2 }).p;
      expect(shapeDef.hitTest(hollow, p, 1, CTX), kind).toBe(false);
      expect(shapeDef.hitTest(filled, p, 1, CTX), kind).toBe(true);
    }
  });
});

describe('records survive the document codec (property)', () => {
  it('every kind, with any style, encodes and decodes to an equal, still valid record', () => {
    fc.assert(
      fc.property(
        kindArb,
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        fc.double({ min: 0, max: 1e3, noNaN: true }),
        fc.double({ min: 0, max: 1e3, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.constantFrom('solid', 'dashed', 'dotted') as fc.Arbitrary<'solid' | 'dashed' | 'dotted'>,
        fc.constantFrom('none', 'diagonal', 'cross', undefined),
        fc.integer({ min: 3, max: 256 }),
        (kind, x, y, w, h, rotation, dash, hatch, sides) => {
          const isLine = kind === 'line' || kind === 'arrow' || kind === 'doubleArrow';
          const item = shape(kind, {
            x,
            y,
            rotation,
            props: {
              w,
              h,
              ...(kind === 'regularPolygon' ? { sides } : {}),
              ...(isLine
                ? {
                    points: [
                      [0, 0],
                      [w, h],
                    ] as [number, number][],
                  }
                : {}),
              stroke: { color: { rgba: '#12345678' }, width: 3, dash, opacity: 0.5 },
              fill: {
                color: { token: 'ink.blue' },
                opacity: 0.25,
                ...(hatch === undefined ? {} : { hatch }),
              },
            },
          });
          const back = decodeRecord(encodeRecord(item));
          // Negative zero is stored as zero; that is the only difference msgpack may make.
          expect(JSON.stringify(back)).toBe(JSON.stringify(item));
          expect(ItemSchema.safeParse(back).success).toBe(true);
          // And the decoded copy hits and bounds exactly as the original does.
          const a = shapeDef.bounds(item, CTX);
          const b = shapeDef.bounds(back as ShapeItem, CTX);
          expect(b).toEqual(a);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('the index and the codec', () => {
  it('a document rebuilt from a snapshot hits exactly like the live one', () => {
    const live = new DocStore();
    const liveScene = new SceneIndex({ store: live, registry: createItemDefs() });
    live.transact((tx) => {
      ALL_KINDS.forEach((kind, i) =>
        tx.put(
          shape(kind, {
            id: deterministicId('item', i + 1) as ItemId,
            index: `a${i}`,
            x: i * 40,
            y: (i % 3) * 25,
            rotation: i * 0.37,
            props: { fill: { color: { token: 'ink.green' }, opacity: 1, hatch: 'cross' } },
          }),
        ),
      );
    });
    const copy = new DocStore();
    const copyScene = new SceneIndex({ store: copy, registry: createItemDefs() });
    copy.loadSnapshot(live.getSnapshot());
    for (let gx = -50; gx <= 500; gx += 17) {
      for (let gy = -50; gy <= 200; gy += 13) {
        const a = liveScene.hitAll(PAGE, { x: gx, y: gy }, { zoom: 2 }).map((i) => i.id);
        const b = copyScene.hitAll(PAGE, { x: gx, y: gy }, { zoom: 2 }).map((i) => i.id);
        expect(b).toEqual(a);
      }
    }
  });
});

describe('translucent arrows', () => {
  // KNOWN DEFECT (QA M07a, P2): the shaft of an arrow is pulled back only 80 percent of the head
  // length, so the last fifth of the head and the shaft's round cap are drawn twice. With a stroke
  // opacity below 1 the overlap is visibly darker than the rest of the head. When it is fixed this
  // turns red: remove `it.fails`.
  it.fails('the shaft does not overlap the head when the stroke is translucent', () => {
    const item = shape('arrow', {
      props: {
        w: 200,
        h: 0,
        points: [
          [0, 0],
          [200, 0],
        ],
        stroke: { color: { token: 'ink.default' }, width: 8, dash: 'solid', opacity: 0.5 },
      },
    });
    const dc = new Recorder();
    shapeDef.draw(item, dc, { theme: getTheme('light'), smoothing: 'medium' });
    const head = anchorPoints(dc.fills[0]!.path);
    const baseX = Math.min(...head.map((p) => p.x));
    const shaftEnd = anchorPoints(dc.strokes[0]!.path).at(-1)!;
    // Round caps reach half the width past the last vertex.
    expect(shaftEnd.x + 4).toBeLessThanOrEqual(baseX + 1e-6);
  });
});
