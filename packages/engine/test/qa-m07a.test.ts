/**
 * QA (M07a): the shape tools driven through the real input pipeline, adversarially.
 */
import { type ItemId, type PageId, type ShapeItem } from '@dvizh/schema';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHAPE_TOOLS, constrainAngle, dragGeometry } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { key, raw } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

let clock = 0;
function tick(ms = 20): number {
  clock += ms;
  return clock;
}

interface Pt {
  x: number;
  y: number;
}

function shapesOf(rig: Rig): ShapeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is ShapeItem => item.type === 'shape')
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
}

async function toolRig(tool: string): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate(tool);
  return rig;
}

function drag(
  rig: Rig,
  from: Pt,
  to: Pt,
  options: { shift?: boolean; release?: boolean; id?: number } = {},
): void {
  const input = rig.engine.input;
  const shift = options.shift ?? false;
  const id = options.id ?? 1;
  input.pointer(raw('down', { ...from, id, t: tick(400), shift }));
  for (let i = 1; i <= 4; i += 1) {
    input.pointer(
      raw('move', {
        id,
        x: from.x + ((to.x - from.x) * i) / 4,
        y: from.y + ((to.y - from.y) * i) / 4,
        t: tick(),
        shift,
      }),
    );
  }
  if (options.release !== false) input.pointer(raw('up', { ...to, id, t: tick(), shift }));
}

describe('cancelling a drag', () => {
  it('a pointer cancel mid-drag leaves nothing and the next drag works', async () => {
    const rig = await toolRig('rect');
    drag(rig, { x: 100, y: 100 }, { x: 250, y: 200 }, { release: false });
    expect(rig.engine.tools.busy).toBe(true);
    rig.engine.input.pointer(raw('cancel', { x: 250, y: 200, t: tick() }));
    rig.engine.input.pointer(raw('up', { x: 250, y: 200, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    drag(rig, { x: 10, y: 10 }, { x: 90, y: 70 });
    expect(shapesOf(rig)).toHaveLength(1);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('switching tool mid-drag drops the shape: the release in the new tool makes none', async () => {
    const rig = await toolRig('rect');
    drag(rig, { x: 100, y: 100 }, { x: 250, y: 200 }, { release: false });
    rig.engine.tools.activate('ellipse');
    rig.engine.input.pointer(raw('up', { x: 250, y: 200, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    expect(rig.engine.store.canUndo).toBe(false);
    // And the ellipse tool is clean: a fresh drag makes exactly one ellipse.
    drag(rig, { x: 10, y: 10 }, { x: 90, y: 70 });
    expect(shapesOf(rig).map((s) => s.props.kind)).toEqual(['ellipse']);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a drag by a second, unrelated pointer is ignored by the first drag', async () => {
    const rig = await toolRig('rect');
    const input = rig.engine.input;
    input.pointer(raw('down', { id: 1, x: 100, y: 100, t: tick(400) }));
    input.pointer(raw('move', { id: 1, x: 200, y: 160, t: tick() }));
    // A different mouse-like pointer id moves and lifts elsewhere.
    input.pointer(raw('move', { id: 7, x: 700, y: 700, t: tick() }));
    input.pointer(raw('up', { id: 7, x: 700, y: 700, t: tick() }));
    input.pointer(raw('up', { id: 1, x: 200, y: 160, t: tick() }));
    const [s] = shapesOf(rig);
    expect(shapesOf(rig)).toHaveLength(1);
    expect(s!.props.w).toBeCloseTo(100, 9);
    expect(s!.props.h).toBeCloseTo(60, 9);
    await rig.engine.dispose();
  });
});

describe('Shift constraints (property)', () => {
  const box = SHAPE_TOOLS.filter(
    (t) => !['line', 'arrow', 'doubleArrow', 'polyline'].includes(t.id),
  );

  it('every box shape becomes exactly square in every drag direction, at any zoom', async () => {
    const rig = await openEngine();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...box),
        fc.double({ min: 6, max: 400, noNaN: true }),
        fc.double({ min: 6, max: 400, noNaN: true }),
        fc.constantFrom(-1, 1),
        fc.constantFrom(-1, 1),
        fc.constantFrom(0.5, 1, 4),
        async (spec, mx, my, sx, sy, zoom) => {
          const dx = mx * sx;
          const dy = my * sy;
          for (const s of shapesOf(rig)) {
            rig.engine.store.transact((tx) => tx.remove(s.id as ItemId));
          }
          rig.engine.camera.zoomAbout({ x: 0, y: 0 }, zoom / rig.engine.camera.camera.zoom);
          rig.engine.tools.activate(spec.id);
          const z = rig.engine.camera.camera.zoom;
          const from = { x: 500, y: 400 };
          drag(rig, from, { x: from.x + dx * z, y: from.y + dy * z }, { shift: true });
          const made = shapesOf(rig);
          expect(made).toHaveLength(1);
          const p = made[0]!.props;
          expect(p.w).toBe(p.h);
          // The square grows from the press point toward the pointer and spans the longer side.
          expect(p.w).toBeCloseTo(Math.max(Math.abs(dx), Math.abs(dy)), 6);
        },
      ),
      { numRuns: 120 },
    );
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('every line kind turns to a multiple of 15 degrees and keeps its length', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('line', 'arrow', 'doubleArrow') as fc.Arbitrary<
          'line' | 'arrow' | 'doubleArrow'
        >,
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        (kind, dx, dy) => {
          fc.pre(Math.hypot(dx, dy) > 1);
          const g = dragGeometry(kind, { x: 10, y: 20 }, { x: 10 + dx, y: 20 + dy }, true);
          const [a, b] = g.points!;
          expect(a).toEqual([0, 0]);
          const len = Math.hypot(b![0], b![1]);
          expect(len).toBeCloseTo(Math.hypot(dx, dy), 6);
          const steps = Math.atan2(b![1], b![0]) / (Math.PI / 12);
          expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
          // w and h describe the constrained extent, not the raw drag.
          expect(g.w).toBeCloseTo(Math.abs(b![0]), 9);
          expect(g.h).toBeCloseTo(Math.abs(b![1]), 9);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('constrainAngle is idempotent and handles non-finite or zero input without NaN', () => {
    const once = constrainAngle(37, 91);
    const twice = constrainAngle(once.x, once.y);
    expect(twice.x).toBeCloseTo(once.x, 9);
    expect(twice.y).toBeCloseTo(once.y, 9);
    expect(constrainAngle(0, 0)).toEqual({ x: 0, y: 0 });
    for (const [x, y] of [
      [1e-300, 1e-300],
      [1e300, -1e300],
    ] as const) {
      const v = constrainAngle(x, y);
      expect(Number.isNaN(v.x) || Number.isNaN(v.y)).toBe(false);
    }
  });
});

describe('the size gate at every zoom', () => {
  it('a drag of 2 screen pixels makes nothing and one of 4 does, from 2% to 6400%', async () => {
    for (const zoom of [0.02, 0.5, 1, 8, 64]) {
      const rig = await toolRig('rect');
      rig.engine.camera.zoomAbout({ x: 0, y: 0 }, zoom / rig.engine.camera.camera.zoom);
      drag(rig, { x: 300, y: 300 }, { x: 302, y: 302 });
      expect(shapesOf(rig), `2px at ${zoom}`).toHaveLength(0);
      drag(rig, { x: 300, y: 300 }, { x: 304, y: 304 });
      expect(shapesOf(rig), `4px at ${zoom}`).toHaveLength(1);
      expect(shapesOf(rig)[0]!.props.w).toBeCloseTo(4 / rig.engine.camera.camera.zoom, 9);
      noErrors(rig);
      await rig.engine.dispose();
    }
  });
});

describe('the preview never reaches the document', () => {
  it('while a drag or a polyline is open, the store holds no shape and no draft id', async () => {
    const rig = await toolRig('ellipse');
    drag(rig, { x: 100, y: 100 }, { x: 250, y: 200 }, { release: false });
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.get('item:draft' as ItemId)).toBeUndefined();
    rig.engine.input.pointer(raw('up', { x: 250, y: 200, t: tick() }));
    expect(rig.engine.store.get('item:draft' as ItemId)).toBeUndefined();
    const [s] = shapesOf(rig);
    // The real shape carries a real id, never the draft's.
    expect(s!.id).not.toBe('item:draft');
    await rig.engine.dispose();
  });
});

describe('many shapes, undo and redo, and the index (property)', () => {
  it('after any sequence of drags and undos, the index agrees with a scan of the store', async () => {
    const rig = await openEngine();
    const page = rig.engine.board.view.currentPageId as PageId;
    const kinds = SHAPE_TOOLS.filter((t) => t.kind !== 'polyline').map((t) => t.id);
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({
              op: fc.constant('make' as const),
              tool: fc.constantFrom(...kinds),
              x: fc.integer({ min: 0, max: 800 }),
              y: fc.integer({ min: 0, max: 600 }),
              w: fc.integer({ min: 5, max: 200 }),
              h: fc.integer({ min: 5, max: 200 }),
              shift: fc.boolean(),
            }),
            fc.record({ op: fc.constant('undo' as const) }),
            fc.record({ op: fc.constant('redo' as const) }),
          ),
          { minLength: 1, maxLength: 25 },
        ),
        fc.array(
          fc.record({
            x: fc.double({ min: -50, max: 1100, noNaN: true }),
            y: fc.double({ min: -50, max: 900, noNaN: true }),
          }),
          { minLength: 5, maxLength: 10 },
        ),
        async (ops, probes) => {
          while (rig.engine.store.canUndo) rig.engine.store.undo();
          for (const o of ops) {
            if (o.op === 'make') {
              rig.engine.tools.activate(o.tool);
              drag(rig, { x: o.x, y: o.y }, { x: o.x + o.w, y: o.y + o.h }, { shift: o.shift });
            } else if (o.op === 'undo') {
              if (rig.engine.store.canUndo) rig.engine.store.undo();
            } else if (rig.engine.store.canRedo) rig.engine.store.redo();
          }
          const items = shapesOf(rig);
          const scene = rig.engine.scene;
          const all = scene.query(page, { x: -1e6, y: -1e6, w: 2e6, h: 2e6 });
          expect(all.map((i) => i.id).sort()).toEqual(items.map((i) => i.id).sort());
          // z-order of results is the creation order.
          expect(all.map((i) => i.id)).toEqual(items.map((i) => i.id));
          for (const p of probes) {
            const viaIndex = scene.hitAll(page, p, { zoom: 1 }).map((i) => i.id);
            const viaScan = [...items]
              .reverse()
              .filter((i) => rig.engine.items.hitTest(i, p, 5, scene.ctx))
              .map((i) => i.id);
            expect(viaIndex).toEqual(viaScan);
          }
        },
      ),
      { numRuns: 40 },
    );
    noErrors(rig);
    await rig.engine.dispose();
  });
});

describe('the polyline tool, adversarially', () => {
  async function click(rig: Rig, p: Pt, gap = 700, shift = false): Promise<void> {
    const t = tick(gap);
    rig.engine.input.pointer(raw('down', { ...p, t, shift }));
    rig.engine.input.pointer(raw('up', { ...p, t: t + 5 }));
  }

  it('vertices on top of each other collapse, and a chain that is a single point makes nothing', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 100.2, y: 100 });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    expect(rig.engine.store.canUndo).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('closing a polyline keeps the vertex count and the hit test sees the closing area', async () => {
    const rig = await toolRig('polyline');
    await rig.engine.dispatch('shape.set', { fill: { color: { token: 'ink.red' } } });
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 300, y: 100 });
    await click(rig, { x: 300, y: 300 });
    await click(rig, { x: 100, y: 300 });
    await click(rig, { x: 102, y: 99 });
    const [s] = shapesOf(rig);
    expect(s!.props.points).toEqual([
      [0, 0],
      [200, 0],
      [200, 200],
      [0, 200],
      [0, 0],
    ]);
    const page = rig.engine.board.view.currentPageId as PageId;
    expect(rig.engine.scene.hitTest(page, { x: 200, y: 200 }, { zoom: 1 })?.id).toBe(s!.id);
    expect(rig.engine.scene.hitTest(page, { x: 400, y: 400 }, { zoom: 1 })).toBeNull();
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Shift on a click that is already on a multiple of 15 degrees changes nothing', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 }, 700, true);
    await click(rig, { x: 200, y: 250 }, 700, true);
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)[0]!.props.points).toEqual([
      [0, 0],
      [100, 0],
      [100, 150],
    ]);
    await rig.engine.dispose();
  });

  it('after finishing, a new chain starts from scratch (no vertices leak between chains)', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    await click(rig, { x: 400, y: 400 });
    await click(rig, { x: 500, y: 450 });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    const made = shapesOf(rig);
    expect(made).toHaveLength(2);
    expect(made[1]!.props.points).toEqual([
      [0, 0],
      [100, 50],
    ]);
    expect(made[1]).toMatchObject({ x: 400, y: 400 });
    // Two undo steps, in order.
    rig.engine.store.undo();
    expect(shapesOf(rig)).toHaveLength(1);
    rig.engine.store.undo();
    expect(shapesOf(rig)).toHaveLength(0);
    noErrors(rig);
    await rig.engine.dispose();
  });
});

describe('degenerate pointer data', () => {
  it('a NaN pointer position never stores a shape with a non-finite number', async () => {
    const rig = await toolRig('rect');
    const input = rig.engine.input;
    input.pointer(raw('down', { x: 100, y: 100, t: tick(400) }));
    input.pointer(raw('move', { x: Number.NaN, y: 50, t: tick() }));
    input.pointer(raw('up', { x: Number.NaN, y: 50, t: tick() }));
    for (const s of shapesOf(rig)) {
      expect(Number.isFinite(s.x)).toBe(true);
      expect(Number.isFinite(s.y)).toBe(true);
      expect(Number.isFinite(s.props.w)).toBe(true);
      expect(Number.isFinite(s.props.h)).toBe(true);
    }
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });
});
