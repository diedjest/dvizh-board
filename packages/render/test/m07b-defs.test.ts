/**
 * The selection hooks of the item definitions (M07b): `localBox`, `onResize` and `outline`. An
 * item has no scale field, so a resize rewrites geometry; every patch must keep the record valid
 * and put every point where the stretch says, whatever the rotation.
 */
import {
  ItemSchema,
  decodeStrokePoints,
  defaultStrokeStyle,
  deterministicId,
  encodeStrokePoints,
  type ItemId,
  type ShapeItem,
  type StrokeItem,
} from '@dvizh/schema';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createItemDefs, localToWorld, shapeDef, strokeDef, type ItemCtx } from '../src/index';
import { PAGE, shape } from './shape-factory';

const registry = createItemDefs();
const ctx: ItemCtx = { item: () => undefined, children: () => [] };
const num = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

type Bounds = [number, number, number, number];

function stroke(points: [number, number][], patch: Partial<StrokeItem> = {}): StrokeItem {
  const f = points.map(([x, y]) => [Math.fround(x), Math.fround(y)] as const);
  const bounds: Bounds =
    f.length === 0
      ? [0, 0, 0, 0]
      : [
          Math.min(...f.map((p) => p[0])),
          Math.min(...f.map((p) => p[1])),
          Math.max(...f.map((p) => p[0])),
          Math.max(...f.map((p) => p[1])),
        ];
  return {
    id: deterministicId('item', 9) as ItemId,
    typeName: 'item',
    type: 'stroke',
    pageId: PAGE,
    parentId: PAGE,
    index: 'a0',
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {
      tool: 'pen',
      style: { ...defaultStrokeStyle(), width: 5 },
      pressureEnabled: true,
      points: encodeStrokePoints(f.flatMap(([x, y], i) => [x, y, 0.25 + (i % 3) * 0.25])),
      bounds,
    },
    ...patch,
  };
}

describe('stroke selection hooks', () => {
  const s = stroke([
    [-10, 5],
    [40, 25],
    [90, -15],
  ]);

  it('the local box is the stored bounds, without the width', () => {
    expect(strokeDef.localBox!(s, ctx)).toEqual({ x: -10, y: -15, w: 100, h: 40 });
  });

  it('a resize to the same box changes nothing', () => {
    const box = strokeDef.localBox!(s, ctx);
    const patch = strokeDef.onResize!(s, { from: box, to: box });
    expect(Array.from(decodeStrokePoints(patch.props!.points))).toEqual(
      Array.from(decodeStrokePoints(s.props.points)),
    );
    expect(patch.props!.bounds).toEqual(s.props.bounds);
  });

  it('stretches points, keeps pressure and width, and measures the bounds from the stored points', () => {
    const from = strokeDef.localBox!(s, ctx);
    const to = { x: 0, y: 100, w: 300, h: 20 };
    const patch = strokeDef.onResize!(s, { from, to });
    const got = decodeStrokePoints(patch.props!.points);
    const was = decodeStrokePoints(s.props.points);
    for (let i = 0; i < was.length; i += 3) {
      expect(got[i]).toBeCloseTo(((was[i]! + 10) / 100) * 300, 4);
      expect(got[i + 1]).toBeCloseTo(100 + ((was[i + 1]! + 15) / 40) * 20, 4);
      expect(got[i + 2]).toBe(was[i + 2]);
    }
    expect(patch.props!.style).toEqual(s.props.style);
    expect(patch.props!.pressureEnabled).toBe(true);
    expect(patch.props!.bounds[0]).toBeCloseTo(0, 4);
    expect(patch.props!.bounds[2]).toBeCloseTo(300, 4);
    expect(ItemSchema.safeParse({ ...s, props: patch.props }).success).toBe(true);
  });

  it('an axis without extent is only moved, never stretched', () => {
    const flat = stroke([
      [0, 10],
      [50, 10],
      [100, 10],
    ]);
    const from = strokeDef.localBox!(flat, ctx);
    expect(from.h).toBe(0);
    const patch = strokeDef.onResize!(flat, { from, to: { x: 0, y: 40, w: 200, h: 0 } });
    const got = decodeStrokePoints(patch.props!.points);
    expect([got[1], got[4], got[7]]).toEqual([40, 40, 40]);
    expect([got[0], got[3], got[6]]).toEqual([0, 100, 200]);
  });

  it('an empty stroke is left alone', () => {
    const empty = stroke([]);
    const patch = strokeDef.onResize!(empty, {
      from: { x: 0, y: 0, w: 0, h: 0 },
      to: { x: 5, y: 5, w: 9, h: 9 },
    });
    expect(patch).toEqual({});
  });

  it('the outline follows the points in the world, and is capped', () => {
    const rotated = stroke(
      [
        [0, 0],
        [10, 0],
      ],
      { x: 100, y: 100, rotation: Math.PI / 2 },
    );
    const outline = strokeDef.outline!(rotated, ctx);
    expect(outline).toHaveLength(2);
    expect(outline[1]!.x).toBeCloseTo(100, 6);
    expect(outline[1]!.y).toBeCloseTo(110, 6);
    const long = stroke(Array.from({ length: 5000 }, (_, i) => [i, i % 7] as [number, number]));
    const o = strokeDef.outline!(long, ctx);
    expect(o.length).toBeLessThanOrEqual(257);
    // The first and the last point are always kept.
    expect(o[o.length - 1]).toEqual({ x: 4999, y: 4999 % 7 });
    expect(o[0]).toEqual({ x: 0, y: 0 });
  });
});

describe('shape selection hooks', () => {
  const BOX_KINDS = [
    'rect',
    'roundRect',
    'ellipse',
    'triangle',
    'rightTriangle',
    'regularPolygon',
  ] as const;

  it('the local box of a box shape is [0,w] x [0,h]; of a point shape the extent of its points', () => {
    expect(shapeDef.localBox!(shape('rect'), ctx)).toEqual({ x: 0, y: 0, w: 100, h: 60 });
    const poly = shape('polyline', {
      props: {
        points: [
          [-20, 5],
          [30, -10],
          [60, 40],
        ],
        w: 80,
        h: 50,
      },
    });
    expect(shapeDef.localBox!(poly, ctx)).toEqual({ x: -20, y: -10, w: 80, h: 50 });
  });

  it('every kind can be resized, and the record stays valid (property)', () => {
    const kinds = [...BOX_KINDS, 'line', 'arrow', 'doubleArrow', 'polyline'] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...kinds),
        num(-500, 500),
        num(-500, 500),
        num(-7, 7),
        num(0.5, 600),
        num(0.5, 600),
        num(-300, 300),
        num(-300, 300),
        (kind, x, y, rotation, w, h, tx, ty) => {
          const points: [number, number][] | undefined =
            kind === 'polyline'
              ? [
                  [0, 0],
                  [w, 0],
                  [w, h],
                  [0, h],
                ]
              : kind === 'line' || kind === 'arrow' || kind === 'doubleArrow'
                ? [
                    [0, 0],
                    [w, h],
                  ]
                : undefined;
          const item = shape(kind, {
            x,
            y,
            rotation,
            props: { w, h, ...(points === undefined ? {} : { points }) },
          });
          const from = shapeDef.localBox!(item, ctx);
          const to = {
            x: from.x + tx,
            y: from.y + ty,
            w: Math.max(0.1, w * 1.7),
            h: Math.max(0.1, h * 0.4),
          };
          const patch = shapeDef.onResize!(item, { from, to });
          const next: ShapeItem = { ...item, ...patch };
          expect(ItemSchema.safeParse(next).success).toBe(true);
          // The old box's corners land on the stretched box's corners, in the world.
          const after = shapeDef.localBox!(next, ctx);
          const c0 = localToWorld(next, { x: after.x, y: after.y });
          const c1 = localToWorld(next, { x: after.x + after.w, y: after.y + after.h });
          const e0 = localToWorld(item, { x: to.x, y: to.y });
          const e1 = localToWorld(item, { x: to.x + to.w, y: to.y + to.h });
          const tol = 1e-6 * (1 + Math.abs(x) + Math.abs(y) + w + h);
          expect(Math.abs(c0.x - e0.x)).toBeLessThan(tol);
          expect(Math.abs(c0.y - e0.y)).toBeLessThan(tol);
          expect(Math.abs(c1.x - e1.x)).toBeLessThan(tol);
          expect(Math.abs(c1.y - e1.y)).toBeLessThan(tol);
          // Rotation and styling are not touched.
          expect(next.rotation).toBe(rotation);
          expect(next.props.stroke).toEqual(item.props.stroke);
          expect(next.props.fill).toEqual(item.props.fill);
          expect(next.props.sides).toBe(item.props.sides);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('a polyline with vertices left of its origin is stretched about the box it occupies', () => {
    const poly = shape('polyline', {
      x: 50,
      y: 50,
      props: {
        points: [
          [-20, -10],
          [0, 20],
          [40, -10],
        ],
        w: 60,
        h: 30,
      },
    });
    const from = shapeDef.localBox!(poly, ctx);
    const patch = shapeDef.onResize!(poly, { from, to: { x: -20, y: -10, w: 120, h: 60 } });
    expect(patch.props!.points).toEqual([
      [-20, -10],
      [20, 50],
      [100, -10],
    ]);
    expect(patch.props!.w).toBe(120);
    expect(patch.props!.h).toBe(60);
    expect(patch.x).toBeUndefined();
  });

  it('a rotated box shape moves its origin along its own axes', () => {
    const rect = shape('rect', { x: 100, y: 100, rotation: Math.PI / 2 });
    const patch = shapeDef.onResize!(rect, {
      from: { x: 0, y: 0, w: 100, h: 60 },
      to: { x: -10, y: -20, w: 130, h: 80 },
    });
    // Local (-10, -20) under a quarter turn is the world offset (20, -10).
    expect(patch.x).toBeCloseTo(120, 9);
    expect(patch.y).toBeCloseTo(90, 9);
    expect(patch.props).toMatchObject({ w: 130, h: 80 });
  });

  it('the outline of a closed shape repeats its first point; a line is open', () => {
    const rect = shape('rect', { x: 10, y: 20 });
    const ring = shapeDef.outline!(rect, ctx);
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[4]);
    expect(ring[2]).toEqual({ x: 110, y: 80 });
    const line = shape('line');
    expect(shapeDef.outline!(line, ctx)).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 60 },
    ]);
    const circle = shape('ellipse', { props: { w: 100, h: 100 } });
    const o = shapeDef.outline!(circle, ctx);
    expect(o.length).toBeGreaterThan(16);
    expect(o.length).toBeLessThanOrEqual(721);
  });
});

describe('the registry helpers', () => {
  it('know what can be resized, and answer undefined for a type without a definition', () => {
    const unknown = { ...shape('rect'), type: 'mystery' };
    expect(registry.canResize(shape('rect'))).toBe(true);
    expect(registry.canResize(unknown)).toBe(false);
    expect(registry.localBox(unknown, ctx)).toBeUndefined();
    expect(
      registry.resize(unknown, {
        from: { x: 0, y: 0, w: 1, h: 1 },
        to: { x: 0, y: 0, w: 2, h: 2 },
      }),
    ).toBeUndefined();
    expect(registry.outline(unknown, ctx)).toBeUndefined();
  });
});
