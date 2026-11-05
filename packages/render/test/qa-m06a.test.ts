import type { DrawContext, Mat2D, PathData, ResolvedFill } from '@dvizh/draw';
import { PEN_WIDTH_PRESETS, penWidth, strokePath } from '@dvizh/ink';
import {
  decodeStrokePoints,
  deterministicId,
  encodeStrokePoints,
  getTheme,
  type ItemId,
  type PageId,
  type StrokeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { strokeWorldBounds } from '../src/index';
import { StrokeContent } from './stroke-content';

/** QA adversarial tests for M06a: the L1 stroke drawing and the culling bounds. */

const PAGE = deterministicId('page', 1) as PageId;

function make(
  n: number,
  flat: number[],
  patch: { x?: number; y?: number; rotation?: number; width?: number; pressure?: boolean } = {},
): StrokeItem {
  const xs = flat.filter((_, i) => i % 3 === 0);
  const ys = flat.filter((_, i) => i % 3 === 1);
  return {
    id: deterministicId('item', n) as ItemId,
    typeName: 'item',
    type: 'stroke',
    pageId: PAGE,
    parentId: PAGE,
    index: `a${String(n).padStart(4, '0')}`,
    x: patch.x ?? 0,
    y: patch.y ?? 0,
    rotation: patch.rotation ?? 0,
    opacity: 1,
    locked: false,
    props: {
      tool: 'pen',
      style: {
        color: { token: 'ink.default' },
        width: patch.width ?? 4,
        dash: 'solid',
        opacity: 1,
      },
      pressureEnabled: patch.pressure ?? true,
      points: encodeStrokePoints(flat),
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    },
  };
}

class Recorder implements DrawContext {
  readonly fills: { path: PathData; fill: ResolvedFill; matrix: Mat2D }[] = [];
  #stack: Mat2D[] = [[1, 0, 0, 1, 0, 0]];
  #top(): Mat2D {
    return this.#stack[this.#stack.length - 1] as Mat2D;
  }
  save(): void {
    this.#stack.push(this.#top());
  }
  restore(): void {
    this.#stack.pop();
  }
  transform(m: Mat2D): void {
    const [a, b, c, d, e, f] = this.#top();
    const [a2, b2, c2, d2, e2, f2] = m;
    this.#stack[this.#stack.length - 1] = [
      a * a2 + c * b2,
      b * a2 + d * b2,
      a * c2 + c * d2,
      b * c2 + d * d2,
      a * e2 + c * f2 + e,
      b * e2 + d * f2 + f,
    ];
  }
  clipRect(): void {}
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({ path, fill, matrix: this.#top() });
  }
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}

function content(store: DocStore): StrokeContent {
  return new StrokeContent({
    store,
    pageId: () => PAGE,
    theme: () => getTheme('light'),
    smoothing: () => 'medium',
  });
}

describe('the culling bounds of a stroke cover everything that is drawn', () => {
  it('property: every drawn coordinate, in world space, lies inside strokeWorldBounds', () => {
    const point = fc.tuple(
      fc.double({ min: -400, max: 400, noNaN: true }),
      fc.double({ min: -400, max: 400, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
    );
    fc.assert(
      fc.property(
        fc.array(point, { minLength: 1, maxLength: 60 }),
        fc.constantFrom(...PEN_WIDTH_PRESETS),
        fc.constantFrom('solid', 'dashed', 'dotted' as const),
        fc.boolean(),
        fc.double({ min: -Math.PI, max: Math.PI, noNaN: true }),
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        (pts, preset, dash, pressure, rotation, x) => {
          const flat = Float32Array.from(pts.flat());
          const item = make(1, Array.from(flat), {
            width: penWidth(preset),
            pressure,
            rotation,
            x,
            y: -x / 2,
          });
          const withDash: StrokeItem = {
            ...item,
            props: { ...item.props, style: { ...item.props.style, dash } },
          };
          const store = new DocStore();
          store.transact((tx) => tx.put(withDash));
          const [drawable] = [...content(store).query({ x: -1e9, y: -1e9, w: 2e9, h: 2e9 })];
          const dc = new Recorder();
          drawable!.draw(dc);
          const b = strokeWorldBounds(withDash);
          expect(drawable!.bounds).toEqual(b);
          const eps = 1e-3;
          // Plain arithmetic in the inner loop (one vitest expect per coordinate was what made this
          // test slow under load); the same four bounds are checked, through the worst overshoot.
          let overshoot = -Infinity;
          for (const { path, matrix } of dc.fills) {
            const [a, bb, c, d, e, f] = matrix;
            for (let i = 0; i < path.coords.length; i += 2) {
              const px = path.coords[i]!;
              const py = path.coords[i + 1]!;
              const wx = a * px + c * py + e;
              const wy = bb * px + d * py + f;
              overshoot = Math.max(
                overshoot,
                b.x - wx,
                wx - (b.x + b.w),
                b.y - wy,
                wy - (b.y + b.h),
              );
            }
          }
          expect(overshoot).toBeLessThanOrEqual(eps);
        },
      ),
      { numRuns: 50 },
    );
  }, 60_000);

  it('a stroke on the very edge of the viewport is offered, one beyond it is not', () => {
    const store = new DocStore();
    store.transact((tx) => tx.put(make(1, [100, 100, 0.5, 140, 100, 0.5])));
    const c = content(store);
    // Bounds are the box [100..140] grown by width + 1 = 5.
    expect([...c.query({ x: 0, y: 0, w: 96, h: 200 })].length).toBe(1); // reaches into the stroke's pad
    expect([...c.query({ x: 0, y: 0, w: 94, h: 200 })].length).toBe(0);
    expect([...c.query({ x: 144, y: 0, w: 50, h: 200 })].length).toBe(1);
    expect([...c.query({ x: 146, y: 0, w: 50, h: 200 })].length).toBe(0);
  });
});

describe('what L1 draws is what the wet layer would have drawn', () => {
  it('draws exactly strokePath of the decoded record with the record options', () => {
    const flat = [0, 0, 0.3, 10, 4, 0.6, 22, 3, 0.9, 40, 10, 0.2];
    const item = make(1, flat, { x: 33, y: -7, width: 8 });
    const store = new DocStore();
    store.transact((tx) => tx.put(item));
    const [drawable] = [...content(store).query({ x: -1e6, y: -1e6, w: 2e6, h: 2e6 })];
    const dc = new Recorder();
    drawable!.draw(dc);
    expect(dc.fills.length).toBe(1);
    const expected = strokePath(decodeStrokePoints(item.props.points), {
      size: 8,
      pressureEnabled: true,
      smoothing: 'medium',
      dash: 'solid',
    });
    expect(Array.from(dc.fills[0]!.path.coords)).toEqual(Array.from(expected.coords));
    expect(Array.from(dc.fills[0]!.path.cmds)).toEqual(Array.from(expected.cmds));
    expect(dc.fills[0]!.matrix).toEqual([1, 0, 0, 1, 33, -7]);
  });

  it('drawing twice leaves the same context state (save and restore are not needed, the layer wraps it)', () => {
    const store = new DocStore();
    store.transact((tx) => tx.put(make(1, [0, 0, 0.5, 10, 0, 0.5])));
    const [drawable] = [...content(store).query({ x: -50, y: -50, w: 200, h: 200 })];
    const a = new Recorder();
    const b = new Recorder();
    drawable!.draw(a);
    drawable!.draw(b);
    expect(Array.from(b.fills[0]!.path.coords)).toEqual(Array.from(a.fills[0]!.path.coords));
  });
});

describe('many strokes', () => {
  it('2,000 strokes list in z-order and a repeated query returns the same drawables', () => {
    const store = new DocStore();
    store.transact((tx) => {
      for (let i = 0; i < 2000; i += 1) tx.put(make(i, [i, 0, 0.5, i + 5, 5, 0.5]));
    });
    const c = content(store);
    const rect = { x: -10, y: -10, w: 1e5, h: 100 };
    const first = [...c.query(rect)];
    const second = [...c.query(rect)];
    expect(first.length).toBe(2000);
    for (let i = 0; i < first.length; i += 1) expect(second[i]).toBe(first[i]);
    const order = c.strokes().map((s) => s.index);
    expect(order).toEqual([...order].sort());
  });
});
