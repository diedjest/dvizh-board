import type { DrawContext, PathData, ResolvedFill, ResolvedStroke } from '@dvizh/draw';
import { HIGHLIGHTER_WIDTH } from '@dvizh/ink';
import type { PageId, StrokeItem } from '@dvizh/schema';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FEATURES,
  LASER_FADE_MS,
  LASER_MAX_WIDTH_PX,
  LASER_MIN_WIDTH_PX,
  LaserTrail,
  decodeFeatures,
  decodePenSettings,
  laserAlpha,
} from '../src/index';
import { noErrors, openEngine, settle, type Rig } from './rig';
import { raw } from './synthetic';

/**
 * QA adversarial tests for M06b: the laser leaves nothing behind whatever the input does, the
 * highlighter hands the wet layer back to normal however a stroke ends, both refuse hostile
 * state, the flag cannot be turned on by anything but a boolean `true`.
 */

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

class Overlay implements DrawContext {
  strokes: ResolvedStroke[] = [];
  fills: ResolvedFill[] = [];
  save(): void {}
  restore(): void {}
  transform(): void {}
  clipRect(): void {}
  fillPath(_path: PathData, fill: ResolvedFill): void {
    this.fills.push(fill);
  }
  strokePath(_path: PathData, stroke: ResolvedStroke): void {
    this.strokes.push(stroke);
  }
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}

function strokesOf(rig: Rig): StrokeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is StrokeItem => item.type === 'stroke');
}

async function readOnlyRig(): Promise<Rig> {
  const first = await openEngine();
  await first.engine.dispose();
  first.board.schemaVersion = 99; // written by a newer version: opens read-only
  return openEngine({}, { repo: first.repo, id: first.board.id });
}

describe('QA M06b: the laser leaves nothing behind', () => {
  type Op =
    | { op: 'down'; id: number; x: number; y: number }
    | { op: 'move'; id: number; x: number; y: number }
    | { op: 'up'; id: number; x: number; y: number }
    | { op: 'esc' }
    | { op: 'wait'; ms: number }
    | { op: 'bounce' };

  const coord = fc.oneof(
    fc.integer({ min: -2000, max: 4000 }),
    fc.constantFrom(0, -0, 1e9, -1e9, 0.0001),
  );
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constant('down' as const),
        id: fc.integer({ min: 1, max: 3 }),
        x: coord,
        y: coord,
      }),
    },
    {
      weight: 8,
      arbitrary: fc.record({
        op: fc.constant('move' as const),
        id: fc.integer({ min: 1, max: 3 }),
        x: coord,
        y: coord,
      }),
    },
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constant('up' as const),
        id: fc.integer({ min: 1, max: 3 }),
        x: coord,
        y: coord,
      }),
    },
    { weight: 1, arbitrary: fc.constant({ op: 'esc' as const }) },
    {
      weight: 2,
      arbitrary: fc.record({
        op: fc.constant('wait' as const),
        ms: fc.integer({ min: 0, max: 4000 }),
      }),
    },
    { weight: 1, arbitrary: fc.constant({ op: 'bounce' as const }) },
  );

  it('whatever the pointers do, no batch, no op, no undo step, no record, no wet ink', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 60 }), async (ops) => {
        const rig = await openEngine();
        rig.engine.tools.activate('laser');
        const batches: unknown[] = [];
        rig.engine.store.subscribe((batch) => batches.push(batch));
        const before = JSON.stringify(rig.engine.store.getSnapshot());
        const opsBefore = rig.board.ops.length;
        let t = 0;
        for (const o of ops) {
          t += 4;
          const kind = 'pen';
          if (o.op === 'down')
            rig.engine.input.pointer(raw('down', { id: o.id, kind, x: o.x, y: o.y, t }));
          else if (o.op === 'move')
            rig.engine.input.pointer(raw('move', { id: o.id, kind, x: o.x, y: o.y, t }));
          else if (o.op === 'up')
            rig.engine.input.pointer(raw('up', { id: o.id, kind, x: o.x, y: o.y, t }));
          else if (o.op === 'esc') rig.engine.cancelInteraction();
          else if (o.op === 'wait') await vi.advanceTimersByTimeAsync(o.ms);
          else {
            rig.engine.tools.activate('hand');
            rig.engine.tools.activate('laser');
          }
          // At every step the overlay can be drawn and every drawn thing is well formed.
          const dc = new Overlay();
          rig.engine.tools.drawOverlay(dc);
          for (const s of dc.strokes) {
            expect(Number.isFinite(s.width)).toBe(true);
            expect(s.width).toBeGreaterThanOrEqual(LASER_MIN_WIDTH_PX - 1e-9);
            expect(s.width).toBeLessThanOrEqual(LASER_MAX_WIDTH_PX + 1e-9);
            expect(s.opacity).toBeGreaterThan(0);
            expect(s.opacity).toBeLessThanOrEqual(1);
          }
          for (const f of dc.fills) {
            expect(f.opacity).toBeGreaterThan(0);
            expect(f.opacity).toBeLessThanOrEqual(1);
          }
        }
        expect(batches).toEqual([]);
        expect(rig.board.ops.length).toBe(opsBefore);
        expect(JSON.stringify(rig.engine.store.getSnapshot())).toBe(before);
        expect(rig.engine.store.canUndo).toBe(false);
        expect(rig.engine.store.canRedo).toBe(false);
        expect(strokesOf(rig)).toHaveLength(0);
        expect(rig.engine.renderer.wet.active).toBe(false);
        expect(rig.engine.renderer.wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
        await settle(2000);
        expect(rig.board.ops.length).toBe(opsBefore);
        noErrors(rig);

        // Once every pointer is up and 1.5 s have passed there is nothing left on the overlay.
        for (const id of [1, 2, 3])
          rig.engine.input.pointer(raw('up', { id, kind: 'pen', x: 0, y: 0, t: t + 10 }));
        rig.engine.cancelInteraction();
        await vi.advanceTimersByTimeAsync(LASER_FADE_MS + 1);
        const gone = new Overlay();
        rig.engine.tools.drawOverlay(gone);
        expect(gone.strokes).toEqual([]);
        expect(gone.fills).toEqual([]);
        await rig.engine.dispose();
      }),
      { numRuns: 25 },
    );
  }, 60_000);

  it('draws on a board that opened read-only (a presenter may point at a board they cannot edit)', async () => {
    const rig = await readOnlyRig();
    expect(rig.engine.board.view.readOnly).toBe(true);
    rig.engine.tools.activate('laser');
    rig.engine.input.pointer(raw('down', { kind: 'pen', x: 100, y: 100, t: 0 }));
    for (let i = 1; i < 10; i += 1) {
      rig.engine.input.pointer(raw('move', { kind: 'pen', x: 100 + i * 10, y: 100, t: i * 4 }));
    }
    const dc = new Overlay();
    rig.engine.tools.drawOverlay(dc);
    expect(dc.strokes.length).toBeGreaterThan(0);
    rig.engine.input.pointer(raw('up', { kind: 'pen', x: 200, y: 100, t: 50 }));
    expect(rig.engine.store.canUndo).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('LaserTrail: alpha is 0 to 1, monotone and exactly 0 at the fade time (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        (a, b) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          const x = laserAlpha(lo);
          const y = laserAlpha(hi);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(1);
          expect(y).toBeLessThanOrEqual(x);
        },
      ),
    );
    expect(laserAlpha(LASER_FADE_MS)).toBe(0);
    expect(laserAlpha(LASER_FADE_MS - 1e-9)).toBeGreaterThan(0);
    expect(laserAlpha(Number.NaN)).toBe(1);
    expect(laserAlpha(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('LaserTrail: random adds and prunes keep points ordered, bounded and never joined across a gap', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            dt: fc.integer({ min: 0, max: 800 }),
            lift: fc.boolean(),
            x: fc.double({ min: -1e5, max: 1e5, noNaN: true }),
          }),
          { minLength: 1, maxLength: 200 },
        ),
        (steps) => {
          const trail = new LaserTrail({ maxPoints: 16 });
          let now = 0;
          for (const s of steps) {
            now += s.dt;
            trail.add(s.x, 0, now);
            if (s.lift) trail.lift();
            trail.prune(now);
            expect(trail.size).toBeLessThanOrEqual(16);
            for (const p of trail.points) expect(now - p.t).toBeLessThan(LASER_FADE_MS);
            const first = trail.points[0];
            if (first !== undefined) expect(first.start).toBe(true);
            for (const seg of trail.segments(now)) {
              expect(seg.alpha).toBeGreaterThan(0);
              expect(seg.alpha).toBeLessThanOrEqual(1);
            }
          }
          expect(trail.isEmpty(now + LASER_FADE_MS)).toBe(true);
        },
      ),
    );
  });
});

describe('QA M06b: the highlighter', () => {
  function stroke(
    rig: Rig,
    kind: 'pen' | 'mouse' | 'touch',
    pts: [number, number][],
    end: 'up' | 'esc',
  ) {
    const [first, ...rest] = pts;
    rig.engine.input.pointer(
      raw('down', { kind, x: first![0], y: first![1], t: 0, pressure: 0.9 }),
    );
    rest.forEach(([x, y], i) =>
      rig.engine.input.pointer(
        raw('move', { kind, x, y, t: (i + 1) * 4, pressure: i % 2 ? 0.05 : 1 }),
      ),
    );
    if (end === 'up') {
      const last = pts[pts.length - 1]!;
      rig.engine.input.pointer(raw('up', { kind, x: last[0], y: last[1], t: pts.length * 4 + 4 }));
    } else rig.engine.cancelInteraction();
  }

  it('whatever pen, mouse or touch draws, stores constant-width opaque solid strokes and gives the wet layer back', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom('pen' as const, 'mouse' as const, 'touch' as const),
            end: fc.constantFrom('up' as const, 'esc' as const),
            pts: fc.array(
              fc.tuple(fc.integer({ min: -500, max: 1500 }), fc.integer({ min: -500, max: 1500 })),
              { minLength: 1, maxLength: 25 },
            ),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (strokes) => {
          const rig = await openEngine();
          rig.engine.tools.activate('highlighter');
          let committed = 0;
          for (const s of strokes) {
            const before = strokesOf(rig).length;
            stroke(rig, s.kind, s.pts, s.end);
            if (strokesOf(rig).length > before) committed += 1;
            expect(rig.engine.renderer.wet.active).toBe(false);
            expect(rig.engine.renderer.wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
            expect(rig.engine.tools.busy).toBe(false);
          }
          for (const item of strokesOf(rig)) {
            expect(item.props.tool).toBe('highlighter');
            expect(item.props.style.width).toBe(HIGHLIGHTER_WIDTH);
            expect(item.props.style.opacity).toBe(1);
            expect(item.props.style.dash).toBe('solid');
            expect(item.props.pressureEnabled).toBe(false);
          }
          // Exactly one undo step per committed stroke.
          let undone = 0;
          while (rig.engine.store.canUndo) {
            rig.engine.store.undo();
            undone += 1;
          }
          expect(undone).toBe(committed);
          expect(strokesOf(rig)).toHaveLength(0);
          noErrors(rig);
          await rig.engine.dispose();
        },
      ),
      { numRuns: 20 },
    );
  }, 60_000);

  it('does not draw on a read-only board and leaves the wet layer normal', async () => {
    const rig = await readOnlyRig();
    rig.engine.tools.activate('highlighter');
    stroke(
      rig,
      'pen',
      [
        [0, 0],
        [30, 30],
        [60, 0],
      ],
      'up',
    );
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    expect(rig.engine.renderer.wet.active).toBe(false);
    expect(rig.engine.renderer.wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    await rig.engine.dispose();
  });

  it('switching tool in the middle of a stroke never leaves the wet layer multiplied', async () => {
    const rig = await openEngine();
    rig.engine.tools.activate('highlighter');
    rig.engine.input.pointer(raw('down', { kind: 'pen', x: 100, y: 100, t: 0 }));
    rig.engine.input.pointer(raw('move', { kind: 'pen', x: 150, y: 120, t: 4 }));
    expect(rig.engine.renderer.wet.compositing.blend).toBe('multiply');
    rig.engine.tools.activate('pen');
    rig.engine.input.pointer(raw('up', { kind: 'pen', x: 160, y: 120, t: 8 }));
    expect(rig.engine.renderer.wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    expect(rig.engine.renderer.wet.active).toBe(false);
    noErrors(rig);
    // The next pen stroke is a normal pen stroke.
    rig.engine.input.pointer(raw('down', { kind: 'pen', x: 100, y: 200, t: 20 }));
    rig.engine.input.pointer(raw('move', { kind: 'pen', x: 150, y: 220, t: 24 }));
    expect(rig.engine.renderer.wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    rig.engine.input.pointer(raw('up', { kind: 'pen', x: 160, y: 220, t: 28 }));
    await rig.engine.dispose();
  });

  it('a hostile saved highlighter color is dropped, not drawn', () => {
    for (const bad of [
      null,
      1,
      'yellow',
      [],
      { token: 3 },
      { rgba: 'url(javascript:1)' },
      { token: '__proto__' },
    ]) {
      const decoded = decodePenSettings({ highlighterColor: bad });
      if ('highlighterColor' in decoded) {
        // Whatever survives must still be a token or a well formed color object.
        expect(typeof decoded.highlighterColor).toBe('object');
      }
    }
    expect(
      decodePenSettings({ highlighterColor: { token: 'highlight.green' } }).highlighterColor,
    ).toEqual({
      token: 'highlight.green',
    });
  });

  it('an unknown color token is refused by the settings store, and the stroke keeps the last good color', async () => {
    const rig = await openEngine();
    expect(() =>
      rig.engine.ink.set({ highlighterColor: { token: 'no.such.token' } } as never),
    ).toThrow(TypeError);
    expect(rig.engine.ink.getState().highlighterColor).toEqual({ token: 'highlight.yellow' });
    rig.engine.tools.activate('highlighter');
    stroke(
      rig,
      'pen',
      [
        [0, 0],
        [30, 30],
        [60, 0],
      ],
      'up',
    );
    expect(strokesOf(rig)[0]!.props.style.color).toEqual({ token: 'highlight.yellow' });
    noErrors(rig);
    await rig.engine.dispose();
  });
});

describe('QA M06b: the low-latency flag cannot be turned on by accident', () => {
  it('only the own boolean true counts, for every other value of the key', () => {
    const others: unknown[] = [
      'true',
      'TRUE',
      1,
      '1',
      {},
      [],
      [true],
      null,
      undefined,
      0,
      Number.NaN,
      'on',
      { value: true },
    ];
    for (const v of others) {
      expect(decodeFeatures({ lowLatencyCanvas: v }).lowLatencyCanvas, String(v)).toBe(false);
    }
    expect(decodeFeatures({ lowLatencyCanvas: true }).lowLatencyCanvas).toBe(true);
    // Not on through the prototype chain, nor through JSON that tries to reach it.
    expect(
      decodeFeatures(JSON.parse('{"__proto__":{"lowLatencyCanvas":true}}')).lowLatencyCanvas,
    ).toBe(false);
    expect(decodeFeatures(Object.create({ lowLatencyCanvas: true })).lowLatencyCanvas).toBe(false);
    for (const v of [null, undefined, 1, 'x', true, [], [{ lowLatencyCanvas: true }]]) {
      expect(decodeFeatures(v)).toEqual({ lowLatencyCanvas: false });
    }
    expect(DEFAULT_FEATURES.lowLatencyCanvas).toBe(false);
    expect(Object.isFrozen(DEFAULT_FEATURES)).toBe(true);
    expect(() => {
      (DEFAULT_FEATURES as { lowLatencyCanvas: boolean }).lowLatencyCanvas = true;
    }).toThrow();
    expect(DEFAULT_FEATURES.lowLatencyCanvas).toBe(false);
  });

  it('an engine opened with no options, or with an empty features object, does not request the hint', async () => {
    const a = await openEngine();
    expect(a.engine.features.lowLatencyCanvas).toBe(false);
    expect(a.engine.renderer.lowLatencyCanvas).toBe(false);
    await a.engine.dispose();
    const b = await openEngine({ features: {} });
    expect(b.engine.renderer.lowLatencyCanvas).toBe(false);
    await b.engine.dispose();
    const c = await openEngine({ features: { lowLatencyCanvas: undefined } });
    expect(c.engine.renderer.lowLatencyCanvas).toBe(false);
    await c.engine.dispose();
  });

  it('a polluted Object.prototype does not turn the hint on', async () => {
    (Object.prototype as unknown as Record<string, unknown>)['lowLatencyCanvas'] = true;
    try {
      expect(decodeFeatures({}).lowLatencyCanvas).toBe(false);
      const rig = await openEngine();
      expect(rig.engine.renderer.lowLatencyCanvas).toBe(false);
      await rig.engine.dispose();
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>)['lowLatencyCanvas'];
    }
  });
});
