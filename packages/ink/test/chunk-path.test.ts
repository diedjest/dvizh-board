import type { PathData } from '@dvizh/draw';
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

const BASE: StrokeRenderOptions = {
  size: 3,
  pressureEnabled: true,
  smoothing: 'medium',
  dash: 'dashed',
};

function wave(count: number, step = 4): Float32Array {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    out[i * 3] = i * step + Math.cos(i / 6) * 5;
    out[i * 3 + 1] = Math.sin(i / 9) * 40 + Math.cos(i / 6) * 25;
    out[i * 3 + 2] = 0.3 + 0.4 * Math.abs(Math.sin(i / 20));
  }
  return out;
}

/** The paths joined into one, as drawing them one after another would draw them. */
function joined(paths: readonly PathData[]): { cmds: number[]; coords: number[] } {
  return {
    cmds: paths.flatMap((p) => Array.from(p.cmds)),
    coords: paths.flatMap((p) => Array.from(p.coords)),
  };
}

function expectSameAsStrokePath(
  paths: readonly PathData[],
  points: Float32Array,
  o: StrokeRenderOptions,
): void {
  const whole = strokePath(points, o);
  expect(joined(paths)).toEqual({ cmds: Array.from(whole.cmds), coords: Array.from(whole.coords) });
}

describe('DashSplitter', () => {
  it('gives the runs splitDashes gives, however the points are fed and forked', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.double({ min: -30, max: 30, noNaN: true }),
            fc.double({ min: -30, max: 30, noNaN: true }),
          ),
          { minLength: 2, maxLength: 80 },
        ),
        fc.double({ min: 0.5, max: 20, noNaN: true }),
        fc.double({ min: 0.5, max: 20, noNaN: true }),
        fc.integer({ min: 1, max: 9 }),
        (steps, on, off, every) => {
          const flat: number[] = [];
          let x = 0;
          let y = 0;
          for (const [dx, dy] of steps) {
            x += dx;
            y += dy;
            flat.push(x, y, 0.5);
          }
          const points = Float32Array.from(flat);
          const whole = splitDashes(points, on, off);
          const s = new DashSplitter(on, off);
          const got: Float32Array[] = [];
          for (let i = 0; i < points.length / 3; i += 1) {
            s.push(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!);
            if (i % every === 0) {
              // Trying out some other points on a fork must not disturb the real one.
              const f = s.fork();
              f.push(1e3, 1e3, 0.1);
              f.push(-1e3, 5, 0.9);
              f.finish();
              got.push(...s.drain());
            }
          }
          got.push(...s.finish());
          expect(got.map((r) => Array.from(r))).toEqual(whole.map((r) => Array.from(r)));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('drops a last run that has only just begun, but keeps a stroke that is nothing else', () => {
    // on = 5, off = 5: a dash would begin at 10.
    const hair = MIN_TAIL_RUN / 10;
    expect(splitDashes(Float32Array.of(0, 0, 0.5, 10 + hair, 0, 0.5), 5, 5)).toHaveLength(1);
    expect(splitDashes(Float32Array.of(0, 0, 0.5, 10.5, 0, 0.5), 5, 5)).toHaveLength(2);
    expect(splitDashes(Float32Array.of(0, 0, 0.5, 10, 0, 0.5), 5, 5)).toHaveLength(1);
    // A tap, or a stroke shorter than the hair, is still one run (a dot).
    const tap = splitDashes(Float32Array.of(2, 2, 0.5, 2, 2, 0.6), 5, 5);
    expect(tap).toHaveLength(1);
    expect(tap[0]).toHaveLength(6);
    expect(splitDashes(Float32Array.of(0, 0, 0.5, hair, 0, 0.5), 5, 5)).toHaveLength(1);
  });

  it('a line that ends where a dash would begin has no dot there', () => {
    const line = Float32Array.of(0, 0, 0.5, 5, 0, 0.5, 10, 0, 0.5, 10.0000001, 0, 0.5);
    const runs = splitDashes(line, 5, 5);
    expect(runs).toHaveLength(1);
    const last = runs[0]!;
    expect(last[last.length - 3]).toBeCloseTo(5, 5);
  });

  it('gives up (solid) past the run limit, and for an unusable pattern', () => {
    const s = new DashSplitter(1, 1);
    s.push(0, 0, 0.5);
    s.push(MAX_DASH_RUNS * 2 + 10, 0, 0.5);
    expect(s.overflowed).toBe(true);
    expect(s.finish()).toEqual([]);
    expect(new DashSplitter(0, 3).overflowed).toBe(true);
    expect(new DashSplitter(3, Number.NaN).overflowed).toBe(true);
    const t = new DashSplitter(1, 1);
    t.push(0, 0, 0.5);
    t.push(Number.NaN, 0, 0.5);
    expect(t.overflowed).toBe(true);
  });
});

describe('ChunkPathCache', () => {
  for (const dash of ['solid', 'dashed', 'dotted'] as const) {
    it(`${dash}: grown a few points at a time, with predictions, it ends as strokePath over the whole`, () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 150 }),
          fc.integer({ min: 3, max: 25 }),
          fc.constantFrom(1, 3, 6, 12),
          fc.boolean(),
          (count, batch, size, pressureEnabled) => {
            const o = { ...BASE, dash, size, pressureEnabled };
            const points = wave(count);
            const cache = new ChunkPathCache(o);
            for (let n = batch; n < count + batch; n += batch) {
              const upTo = Math.min(n, count);
              // The next few points stand in for the browser's prediction of the pen.
              const ahead = Math.min(count, upTo + 3);
              const part = points.subarray(0, ahead * 3);
              expectSameAsStrokePath(cache.paths(part, upTo), part, o);
            }
            expectSameAsStrokePath(cache.paths(points, count), points, o);
          },
        ),
        { numRuns: 12 },
      );
    }, 30_000);
  }

  it('does the same for a stroke with a hair-long last dash and a stationary press', () => {
    const o = { ...BASE, size: 1, dash: 'dotted' as const };
    const points = Float32Array.of(0, 0, 0.5, 1, 0, 0.5, 3, 0, 0.5, 3, 0, 0.9, 3.0000001, 0, 0.5);
    const cache = new ChunkPathCache(o);
    for (let n = 1; n <= 5; n += 1) cache.paths(points.subarray(0, n * 3), n);
    expectSameAsStrokePath(cache.paths(points, 5), points, o);
  });

  it('an empty chunk and a one-point chunk are fine', () => {
    const o = { ...BASE, dash: 'dotted' as const };
    const cache = new ChunkPathCache(o);
    expect(joined(cache.paths(new Float32Array(0), 0)).cmds).toEqual([]);
    expectSameAsStrokePath(
      cache.paths(Float32Array.of(5, 5, 0.5), 1),
      Float32Array.of(5, 5, 0.5),
      o,
    );
  });

  it('refuses to go back: a chunk only grows', () => {
    const cache = new ChunkPathCache(BASE);
    cache.paths(wave(10), 10);
    expect(() => cache.paths(wave(5), 5)).toThrow(RangeError);
  });

  it('falls back to a solid outline past the run limit', () => {
    const o = { ...BASE, size: 1, dash: 'dotted' as const };
    const points = Float32Array.of(0, 0, 0.5, 1e6, 0, 0.5);
    const cache = new ChunkPathCache(o);
    expectSameAsStrokePath(cache.paths(points, 2), points, o);
    // A solid stroke is one subpath.
    expect(cache.paths(points, 2)[0]!.cmds.filter((c) => c === 0)).toHaveLength(1);
  });

  it('keeps the finished dashes: their paths are the same objects from one call to the next', () => {
    const o = { ...BASE, size: 2, dash: 'dotted' as const };
    const points = wave(1500);
    const cache = new ChunkPathCache(o);
    const before = cache.paths(points.subarray(0, 1400 * 3), 1400);
    const after = cache.paths(points.subarray(0, 1500 * 3), 1500);
    // Many groups of finished dashes, and the last path (still changing) on the end.
    expect(before.length).toBeGreaterThan(3);
    for (let i = 0; i < before.length - 1; i += 1) expect(after[i]).toBe(before[i]);
    expect(after.length).toBeGreaterThanOrEqual(before.length);
  });
});
