import { dashArray, type PathData } from '@dvizh/draw';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ChunkPathCache,
  DashSplitter,
  MAX_DASH_RUNS,
  MIN_TAIL_RUN,
  splitDashes,
  strokePath,
  type StrokeRenderOptions,
} from '../src/index';

/**
 * QA round 2: adversarial tests for the incremental dash code (DashSplitter, ChunkPathCache).
 * The reference for the splitter is a closed form on a straight line, not the code itself; the
 * reference for the cache is the one-shot strokePath over the whole chunk (what is committed).
 */

const BASE: StrokeRenderOptions = {
  size: 3,
  pressureEnabled: true,
  smoothing: 'medium',
  dash: 'dashed',
};

function joined(paths: readonly PathData[]): { cmds: number[]; coords: number[] } {
  return {
    cmds: paths.flatMap((p) => Array.from(p.cmds)),
    coords: paths.flatMap((p) => Array.from(p.coords)),
  };
}

function sameAsWhole(
  paths: readonly PathData[],
  points: Float32Array,
  o: StrokeRenderOptions,
): void {
  const whole = strokePath(points, o);
  expect(joined(paths)).toEqual({ cmds: Array.from(whole.cmds), coords: Array.from(whole.coords) });
}

describe('DashSplitter against a closed form', () => {
  it('on a straight line the dashes are [k*P, k*P+on], the last one cut at the end', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.array(fc.double({ min: 0.01, max: 15, noNaN: true }), { minLength: 1, maxLength: 60 }),
        (on, off, steps) => {
          const P = on + off;
          const xs = [0];
          for (const s of steps) xs.push((xs[xs.length - 1] as number) + s);
          const L = xs[xs.length - 1] as number;
          const flat: number[] = [];
          for (const x of xs) flat.push(x, 0, 0.5);
          const runs = splitDashes(Float32Array.from(flat), on, off);
          // Expected dashes: every k with k*P < L, except a hair-long tail after the first.
          const expected: [number, number][] = [];
          for (let k = 0; k * P < L; k += 1) {
            const start = k * P;
            const end = Math.min(start + on, L);
            if (k > 0 && end - start <= MIN_TAIL_RUN) continue;
            expected.push([start, end]);
          }
          // Near-degenerate boundaries (within rounding of a cut) are allowed to differ by one.
          const nearCut =
            expected.some(([s, e]) => Math.abs(e - s) < 1e-6) ||
            xs.some((x) => {
              const r = x % P;
              return Math.abs(r - on) < 1e-9 || Math.abs(r) < 1e-9 || Math.abs(r - P) < 1e-9;
            });
          if (nearCut) return;
          expect(runs.length).toBe(expected.length);
          runs.forEach((run, k) => {
            const [s, e] = expected[k] as [number, number];
            expect(run[0]).toBeCloseTo(s, 6);
            expect(run[run.length - 3]).toBeCloseTo(e, 6);
            // Every y is exactly 0 and x is nondecreasing inside a run.
            for (let i = 0; i < run.length; i += 3) {
              expect(run[i + 1]).toBe(0);
              if (i > 0) expect(run[i]!).toBeGreaterThanOrEqual(run[i - 3]!);
            }
          });
        },
      ),
      { numRuns: 300 },
    );
  });

  it('pressure at a cut is the linear interpolation, and nothing is invented elsewhere', () => {
    const s = new DashSplitter(4, 4);
    s.push(0, 0, 0.2);
    s.push(10, 0, 1.0); // cut at x = 4 (t = .4) and x = 8 (t = .8) and the next dash starts at 8
    const runs = s.finish();
    expect(runs).toHaveLength(2);
    const first = runs[0]!;
    expect(Array.from(first.slice(-3))).toEqual([4, 0, expect.closeTo(0.2 + 0.8 * 0.4, 6)]);
    const second = runs[1]!;
    expect(second[0]).toBeCloseTo(8, 9);
    expect(second[2]).toBeCloseTo(0.2 + 0.8 * 0.8, 6);
    expect(second[second.length - 3]).toBe(10);
    expect(second[second.length - 1]).toBeCloseTo(1.0, 9);
  });

  it('exact boundaries with integer geometry (remaining == left) give the same as one big step', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 40 }),
        (on, off, steps) => {
          const xs = [0];
          for (const s of steps) xs.push((xs[xs.length - 1] as number) + s);
          const L = xs[xs.length - 1] as number;
          const fine: number[] = [];
          for (const x of xs) fine.push(x, 0, 0.5);
          const coarse = Float32Array.of(0, 0, 0.5, L, 0, 0.5);
          const a = splitDashes(Float32Array.from(fine), on, off);
          const b = splitDashes(coarse, on, off);
          // Same dashes, whatever the intermediate points: compare the end points of each run.
          expect(a.map((r) => [r[0], r[r.length - 3]])).toEqual(
            b.map((r) => [r[0], r[r.length - 3]]),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  it('forks are isolated: overflow, points and drains in the copy never reach the original', () => {
    const s = new DashSplitter(1, 1);
    s.push(0, 0, 0.5);
    s.push(3.5, 0, 0.5);
    // Two dashes are finished (and not drained), the line is in a gap: a fork has no open dash.
    expect(s.fork().finish()).toEqual([]);
    const f = s.fork();
    f.push(1e9, 0, 0.5);
    expect(f.overflowed).toBe(true);
    expect(s.overflowed).toBe(false);
    const g = s.fork();
    g.push(10, 0, 0.5);
    g.drain();
    expect(s.fork().finish()).toEqual([]);
    const runs = s.finish().map((r) => Array.from(r));
    expect(runs).toEqual([
      [0, 0, 0.5, 1, 0, 0.5],
      [2, 0, 0.5, 3, 0, 0.5],
    ]);
  });

  it('a fork keeps counting the runs its parent finished (the run limit is per stroke)', () => {
    const s = new DashSplitter(1, 1);
    s.push(0, 0, 0.5);
    s.push(2 * MAX_DASH_RUNS - 4, 0, 0.5);
    expect(s.overflowed).toBe(false);
    s.drain();
    const f = s.fork();
    f.push(2 * MAX_DASH_RUNS + 10, 0, 0.5);
    expect(f.overflowed).toBe(true);
    expect(s.overflowed).toBe(false);
  });

  it('non-finite and extreme input: never throws, and overflow is sticky', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 1e308, -1e308]) {
      const s = new DashSplitter(2, 2);
      s.push(0, 0, 0.5);
      s.push(bad, 0, 0.5);
      expect(s.overflowed).toBe(true);
      s.push(1, 1, 0.5);
      expect(s.overflowed).toBe(true);
      expect(s.drain()).toEqual([]);
      expect(s.tailRun()).toBeNull();
      expect(s.finish()).toEqual([]);
      expect(s.fork().overflowed).toBe(true);
    }
  });

  it('a stationary press then a move: the dash begins at the press', () => {
    const s = new DashSplitter(3, 3);
    s.push(5, 5, 0.5);
    s.push(5, 5, 0.9);
    s.push(5, 5, 0.9);
    const only = s.finish();
    expect(only).toHaveLength(1);
    expect(only[0]!.length).toBe(9);
    s.push(7, 5, 0.9);
    const runs = s.finish();
    expect(runs).toHaveLength(1);
    expect(runs[0]![runs[0]!.length - 3]).toBe(7);
  });
});

describe('ChunkPathCache against strokePath over the whole chunk', () => {
  const pointArb = fc.record({
    dx: fc.double({ min: -9, max: 9, noNaN: true }),
    dy: fc.double({ min: -9, max: 9, noNaN: true }),
    p: fc.double({ min: 0, max: 1, noNaN: true }),
  });

  it('random growth, random predictions that change every call, repeated calls: always the whole', () => {
    for (const dash of ['dashed', 'dotted'] as const) {
      fc.assert(
        fc.property(
          fc.array(pointArb, { minLength: 1, maxLength: 120 }),
          fc.array(fc.tuple(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 0, max: 6 })), {
            minLength: 1,
            maxLength: 40,
          }),
          fc.constantFrom(0.5, 1, 3, 8),
          fc.boolean(),
          (steps, plan, size, pressureEnabled) => {
            const o: StrokeRenderOptions = { ...BASE, dash, size, pressureEnabled };
            const flat: number[] = [];
            let x = 0;
            let y = 0;
            for (const s of steps) {
              x += s.dx;
              y += s.dy;
              flat.push(x, y, s.p);
            }
            const pts = Float32Array.from(flat);
            const n = pts.length / 3;
            const cache = new ChunkPathCache(o);
            let stable = 1;
            for (const [grow, ahead] of plan) {
              stable = Math.min(n, stable + grow);
              // Predictions are whatever follows, except they are rewritten each call, so the
              // cache must not remember any of them.
              const view = new Float32Array(Math.min(n, stable + ahead) * 3);
              view.set(pts.subarray(0, view.length));
              for (let i = stable; i < view.length / 3; i += 1) {
                view[i * 3] = view[i * 3]! + (ahead % 2 === 0 ? 1.5 : -2.5);
                view[i * 3 + 1] = view[i * 3 + 1]! + ahead * 0.3;
              }
              sameAsWhole(cache.paths(view, stable), view, o);
              // The same call again gives the same answer.
              sameAsWhole(cache.paths(view, stable), view, o);
            }
            const exact = pts.subarray(0, stable * 3);
            sameAsWhole(cache.paths(exact, stable), exact, o);
          },
        ),
        { numRuns: 60 },
      );
    }
  });

  it('after a wild prediction, the answer without one is as if it had never existed', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 2, dash: 'dotted' };
    const pts = new Float32Array(300 * 3);
    for (let i = 0; i < 300; i += 1) {
      pts[i * 3] = i * 1.7;
      pts[i * 3 + 1] = Math.sin(i / 7) * 20;
      pts[i * 3 + 2] = 0.5;
    }
    const a = new ChunkPathCache(o);
    const b = new ChunkPathCache(o);
    for (let n = 10; n <= 300; n += 10) {
      const part = pts.subarray(0, n * 3);
      const wild = new Float32Array((n + 4) * 3);
      wild.set(part);
      for (let k = 0; k < 4; k += 1) {
        wild[(n + k) * 3] = 1e4 * (k + 1);
        wild[(n + k) * 3 + 1] = -1e4 * (k + 1);
        wild[(n + k) * 3 + 2] = 1;
      }
      a.paths(wild, n);
      expect(joined(a.paths(part, n))).toEqual(joined(b.paths(part, n)));
    }
  });

  it('every size of chunk around the group boundary (127, 128, 129 and 256 finished dashes)', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 1, dash: 'dotted', pressureEnabled: false };
    const [on, off] = dashArray('dotted', 1) as [number, number];
    const P = on + off;
    for (const dashes of [127, 128, 129, 255, 256, 257, 384]) {
      // A straight line that ends mid-gap after exactly `dashes` finished dashes.
      const L = (dashes - 1) * P + on + off * 0.5;
      const pts = Float32Array.of(0, 0, 0.5, L / 2, 0, 0.5, L, 0, 0.5);
      const cache = new ChunkPathCache(o);
      cache.paths(pts.subarray(0, 6), 2);
      sameAsWhole(cache.paths(pts, 3), pts, o);
      // and in one go
      sameAsWhole(new ChunkPathCache(o).paths(pts, 3), pts, o);
    }
  });

  it('frozen paths are never modified by later calls', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 1, dash: 'dotted' };
    const pts = new Float32Array(2000 * 3);
    for (let i = 0; i < 2000; i += 1) {
      pts[i * 3] = i * 1.3;
      pts[i * 3 + 1] = Math.cos(i / 11) * 30;
      pts[i * 3 + 2] = 0.5;
    }
    const cache = new ChunkPathCache(o);
    const first = cache.paths(pts.subarray(0, 1200 * 3), 1200);
    const snap = first.map((p) => ({ cmds: Array.from(p.cmds), coords: Array.from(p.coords) }));
    for (let n = 1250; n <= 2000; n += 50) cache.paths(pts.subarray(0, n * 3), n);
    first.forEach((p, i) => {
      expect({ cmds: Array.from(p.cmds), coords: Array.from(p.coords) }).toEqual(snap[i]);
    });
  });

  it('does not keep a reference to the caller buffer: the builder reuses and grows storage', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 2, dash: 'dashed' };
    const store = new Float32Array(400 * 3);
    const fill = (n: number): void => {
      for (let i = 0; i < n; i += 1) {
        store[i * 3] = i * 2.1;
        store[i * 3 + 1] = Math.sin(i / 5) * 15;
        store[i * 3 + 2] = 0.4;
      }
    };
    fill(400);
    const cache = new ChunkPathCache(o);
    cache.paths(store.subarray(0, 200 * 3), 200);
    // The caller scribbles over the part already handed in.
    const copy = store.slice();
    store.fill(7777, 0, 200 * 3);
    // Handing the real data again (same prefix as before) must still be right.
    store.set(copy);
    sameAsWhole(cache.paths(store.subarray(0, 400 * 3), 400), store.subarray(0, 400 * 3), o);
  });

  it('stable count beyond the points or below zero is clamped, not trusted', () => {
    const o: StrokeRenderOptions = { ...BASE, dash: 'dotted' };
    const pts = Float32Array.of(0, 0, 0.5, 10, 0, 0.5, 20, 0, 0.5);
    sameAsWhole(new ChunkPathCache(o).paths(pts, 99), pts, o);
    sameAsWhole(new ChunkPathCache(o).paths(pts, -5), pts, o);
  });

  it('size zero, negative, NaN and tiny: same as strokePath, no throw', () => {
    for (const size of [0, -3, Number.NaN, Infinity, 1e-9]) {
      const o: StrokeRenderOptions = { ...BASE, size, dash: 'dashed' };
      const pts = Float32Array.of(0, 0, 0.5, 30, 0, 0.5, 60, 5, 0.5);
      const cache = new ChunkPathCache(o);
      cache.paths(pts.subarray(0, 6), 2);
      sameAsWhole(cache.paths(pts, 3), pts, o);
    }
  });

  it('overflow in the middle of growth: switches to solid like strokePath and stays there', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 1, dash: 'dotted', pressureEnabled: false };
    const cache = new ChunkPathCache(o);
    const a = Float32Array.of(0, 0, 0.5, 100, 0, 0.5);
    sameAsWhole(cache.paths(a, 2), a, o);
    const b = Float32Array.of(0, 0, 0.5, 100, 0, 0.5, 1e6, 0, 0.5);
    sameAsWhole(cache.paths(b, 3), b, o);
    const c = Float32Array.of(0, 0, 0.5, 100, 0, 0.5, 1e6, 0, 0.5, 1e6 + 5, 3, 0.5);
    sameAsWhole(cache.paths(c, 4), c, o);
    // With a prediction that alone causes the overflow, the stable state is still fine afterwards.
    const fresh = new ChunkPathCache(o);
    const stable = Float32Array.of(0, 0, 0.5, 100, 0, 0.5);
    const withBad = Float32Array.of(0, 0, 0.5, 100, 0, 0.5, 1e7, 0, 0.5);
    sameAsWhole(fresh.paths(withBad, 2), withBad, o);
    sameAsWhole(fresh.paths(stable, 2), stable, o);
  });

  it('a hair-long last dash comes and goes as the line grows, always matching the whole', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 1, dash: 'dotted', pressureEnabled: false };
    // dotted at size 1: on 1, off 2; the second dash begins at 3.
    for (const end of [2.9, 3, 3.0005, 3.0011, 3.5, 3.999, 4, 4.0001, 6, 6.00001, 6.5]) {
      const pts = Float32Array.of(0, 0, 0.5, 1, 0, 0.5, 2, 0, 0.5, end, 0, 0.5);
      const c = new ChunkPathCache(o);
      c.paths(pts.subarray(0, 9), 3);
      // The last point as a prediction only, and then as a real one.
      sameAsWhole(c.paths(pts, 3), pts, o);
      sameAsWhole(c.paths(pts, 4), pts, o);
    }
  });

  it('pressure that varies along a dash is kept inside the dash and identical to the whole', () => {
    const o: StrokeRenderOptions = { ...BASE, size: 4, dash: 'dashed', pressureEnabled: true };
    const pts = new Float32Array(500 * 3);
    for (let i = 0; i < 500; i += 1) {
      pts[i * 3] = i * 0.5;
      pts[i * 3 + 1] = 0;
      pts[i * 3 + 2] = i % 2 === 0 ? 0.1 : 0.95;
    }
    const cache = new ChunkPathCache(o);
    for (let n = 7; n < 500; n += 7) {
      const view = pts.subarray(0, n * 3);
      sameAsWhole(cache.paths(view, n), view, o);
    }
    sameAsWhole(cache.paths(pts, 500), pts, o);
  });

  it('solid: a prediction never leaks into later answers, and the answer is one subpath', () => {
    const o: StrokeRenderOptions = { ...BASE, dash: 'solid' };
    const cache = new ChunkPathCache(o);
    const base = Float32Array.of(0, 0, 0.5, 10, 0, 0.5, 20, 3, 0.5);
    const ahead = Float32Array.of(0, 0, 0.5, 10, 0, 0.5, 20, 3, 0.5, 90, 90, 0.5);
    sameAsWhole(cache.paths(ahead, 3), ahead, o);
    sameAsWhole(cache.paths(base, 3), base, o);
    expect(cache.paths(base, 3)).toHaveLength(1);
  });
});
