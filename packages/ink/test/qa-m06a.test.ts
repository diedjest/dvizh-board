import { isPathWellFormed } from '@dvizh/draw';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_DASH_RUNS,
  PEN_WIDTH_PRESETS,
  PressureModel,
  VELOCITY_PRESSURE_FAST,
  VELOCITY_PRESSURE_SLOW,
  StrokeBuilder,
  penWidth,
  splitDashes,
  strokeOutline,
  strokePath,
  type StrokeRenderOptions,
} from '../src/index';

/** QA adversarial tests for M06a: degenerate input, non-finite values, boundaries, extents. */

const BASE: StrokeRenderOptions = {
  size: 4,
  pressureEnabled: true,
  smoothing: 'medium',
  dash: 'solid',
};

function flat(points: readonly (readonly [number, number, number])[]): Float32Array {
  const out = new Float32Array(points.length * 3);
  points.forEach((p, i) => out.set(p, i * 3));
  return out;
}

function allFinite(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i += 1)
    if (!Number.isFinite(values[i] as number)) return false;
  return true;
}

describe('StrokeBuilder at the 5,000 point limit', () => {
  const at = (i: number): [number, number, number] => [i * 1.5, Math.sin(i) * 10, 0.5];

  it.each([
    [4999, 1],
    [5000, 1],
    [5001, 2],
    [9999, 2],
    [10000, 3],
    [10001, 3],
  ])('%i distinct samples make %i chunk(s), none above 5,000 points', (count, chunks) => {
    const b = new StrokeBuilder();
    for (let i = 0; i < count; i += 1) expect(b.append(...at(i))).toBe(true);
    const out = b.chunks();
    expect(out.length).toBe(chunks);
    for (const c of out) expect(c.points.length / 3).toBeLessThanOrEqual(5000);
    expect(b.sampleCount).toBe(count);
    // The pieces join: each later chunk starts exactly where the last one ended.
    for (let k = 1; k < out.length; k += 1) {
      const prev = out[k - 1]!;
      const n = prev.points.length / 3;
      expect(out[k]!.origin.x).toBe(prev.origin.x + prev.points[(n - 1) * 3]!);
      expect(out[k]!.origin.y).toBe(prev.origin.y + prev.points[(n - 1) * 3 + 1]!);
      expect(out[k]!.points[0]).toBe(0);
      expect(out[k]!.points[1]).toBe(0);
    }
  });

  it('a repeat of the last point at the limit does not open a new chunk', () => {
    const b = new StrokeBuilder();
    for (let i = 0; i < 5000; i += 1) b.append(...at(i));
    expect(b.append(...at(4999))).toBe(false);
    expect(b.chunkCount).toBe(1);
    expect(b.append(...at(5000))).toBe(true);
    expect(b.chunkCount).toBe(2);
  });

  it('a pressure change in place is a new sample, not a repeat', () => {
    const b = new StrokeBuilder();
    expect(b.append(10, 10, 0.2)).toBe(true);
    expect(b.append(10, 10, 0.2)).toBe(false);
    expect(b.append(10, 10, 0.9)).toBe(true);
    expect(b.sampleCount).toBe(2);
  });

  it('a first sample that is not finite does not start a stroke', () => {
    const b = new StrokeBuilder();
    expect(b.append(Number.NaN, 0, 0.5)).toBe(false);
    expect(b.append(0, Number.POSITIVE_INFINITY, 0.5)).toBe(false);
    expect(b.append(0, 0, Number.NaN)).toBe(false);
    expect(b.append(0, 0, 1e300)).toBe(false); // overflows Float32 to Infinity
    expect(b.isEmpty).toBe(true);
    expect(b.chunks()).toEqual([]);
  });

  it('far from the page origin the local numbers stay exact enough (1e7 world units)', () => {
    const b = new StrokeBuilder();
    const ox = 1e7;
    const oy = -3e7;
    const pts = Array.from({ length: 300 }, (_, i) => ({
      x: ox + i * 0.25,
      y: oy + Math.sin(i / 5) * 40,
    }));
    for (const p of pts) b.append(p.x, p.y, 0.5);
    const [chunk] = b.chunks();
    for (let i = 0; i < pts.length; i += 1) {
      expect(Math.abs(chunk!.origin.x + chunk!.points[i * 3]! - pts[i]!.x)).toBeLessThan(1e-4);
      expect(Math.abs(chunk!.origin.y + chunk!.points[i * 3 + 1]! - pts[i]!.y)).toBeLessThan(1e-4);
    }
  });

  it('property: predicted samples never change what the builder returns', () => {
    const sample = fc.record({
      x: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
      y: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
      pressure: fc.double({ min: 0, max: 1, noNaN: true }),
    });
    fc.assert(
      fc.property(
        fc.array(sample, { minLength: 1, maxLength: 60 }),
        fc.array(
          fc.record({
            x: fc.oneof(fc.double({ min: -1e9, max: 1e9 }), fc.constant(Number.NaN)),
            y: fc.double({ min: -1e9, max: 1e9, noNaN: true }),
            pressure: fc.double({ min: -5, max: 5, noNaN: true }),
          }),
          { maxLength: 10 },
        ),
        (real, predicted) => {
          const a = new StrokeBuilder({ maxPoints: 7 });
          const b = new StrokeBuilder({ maxPoints: 7 });
          for (const s of real) {
            a.append(s.x, s.y, s.pressure);
            b.append(s.x, s.y, s.pressure);
            b.withPredicted(predicted);
          }
          const ca = a.chunks();
          const cb = b.chunks();
          expect(cb.length).toBe(ca.length);
          for (let i = 0; i < ca.length; i += 1) {
            expect(Array.from(cb[i]!.points)).toEqual(Array.from(ca[i]!.points));
            expect(cb[i]!.bounds).toEqual(ca[i]!.bounds);
            expect(cb[i]!.origin).toEqual(ca[i]!.origin);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('strokePath on degenerate and hostile points', () => {
  it('does not throw or hang on non-finite coordinates, and gives a well-formed path', () => {
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const v of bad) {
      for (const where of [0, 1, 2]) {
        const points = flat([
          [0, 0, 0.5],
          [10, 0, 0.5],
          [20, 5, 0.5],
          [30, 5, 0.5],
        ]);
        points[where * 3 + (v === bad[0] ? 0 : 1)] = v;
        for (const dash of ['solid', 'dashed', 'dotted'] as const) {
          const path = strokePath(points, { ...BASE, dash });
          expect(isPathWellFormed(path)).toBe(true);
        }
      }
    }
  });

  it('a NaN or Infinity pressure in a stored record still gives a well-formed path', () => {
    const points = flat([
      [0, 0, Number.NaN],
      [10, 0, 0.5],
      [20, 5, Number.POSITIVE_INFINITY],
      [30, 5, 0.5],
    ]);
    expect(isPathWellFormed(strokePath(points, BASE))).toBe(true);
  });

  it('property: any stroke with pressure in [0, 1] stays within size + 1 of its points', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.double({ min: -500, max: 500, noNaN: true }),
            fc.double({ min: -500, max: 500, noNaN: true }),
            fc.double({ min: 0, max: 1, noNaN: true }),
          ),
          { minLength: 1, maxLength: 40 },
        ),
        fc.constantFrom(...PEN_WIDTH_PRESETS),
        fc.boolean(),
        (pts, preset, pressureEnabled) => {
          const size = penWidth(preset);
          const path = strokePath(flat(pts), { ...BASE, size, pressureEnabled });
          expect(isPathWellFormed(path)).toBe(true);
          expect(allFinite(path.coords)).toBe(true);
          // The padding strokeWorldBounds adds (width + 1) must cover the whole outline.
          const xs = pts.map((p) => Math.fround(p[0]));
          const ys = pts.map((p) => Math.fround(p[1]));
          const reach = size + 1;
          for (let i = 0; i < path.coords.length; i += 2) {
            expect(path.coords[i]!).toBeGreaterThanOrEqual(Math.min(...xs) - reach);
            expect(path.coords[i]!).toBeLessThanOrEqual(Math.max(...xs) + reach);
            expect(path.coords[i + 1]!).toBeGreaterThanOrEqual(Math.min(...ys) - reach);
            expect(path.coords[i + 1]!).toBeLessThanOrEqual(Math.max(...ys) + reach);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('1000 identical points are one dot; a zero-length segment between two spots is not lost', () => {
    const same = flat(Array.from({ length: 1000 }, () => [5, 5, 0.5] as const));
    const dot = strokeOutline(same, BASE)!;
    expect(dot.length / 2).toBe(24);
    const two = flat([
      [0, 0, 0.5],
      [0, 0, 0.5],
      [30, 0, 0.5],
      [30, 0, 0.5],
    ]);
    const path = strokePath(two, BASE);
    let maxX = -Infinity;
    for (let i = 0; i < path.coords.length; i += 2) maxX = Math.max(maxX, path.coords[i]!);
    expect(maxX).toBeGreaterThan(30);
  });

  it('size is respected for every preset: a straight line is about `size` thick', () => {
    for (const preset of PEN_WIDTH_PRESETS) {
      const size = penWidth(preset);
      const line = flat(Array.from({ length: 80 }, (_, i) => [i * 2, 0, 0.5] as const));
      const poly = strokeOutline(line, { ...BASE, size, pressureEnabled: false })!;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 1; i < poly.length; i += 2) {
        minY = Math.min(minY, poly[i]!);
        maxY = Math.max(maxY, poly[i]!);
      }
      expect(maxY - minY).toBeGreaterThan(size * 0.9);
      expect(maxY - minY).toBeLessThan(size * 1.1);
    }
  });

  it('is symmetric under translation (the path is the same shape wherever the origin is)', () => {
    const base = flat(
      Array.from({ length: 60 }, (_, i) => [i * 3, Math.sin(i / 4) * 20, 0.4] as const),
    );
    const shifted = Float32Array.from(base);
    for (let i = 0; i < shifted.length; i += 3) {
      shifted[i] = shifted[i]! + 64;
      shifted[i + 1] = shifted[i + 1]! - 128;
    }
    const a = strokePath(base, BASE);
    const b = strokePath(shifted, BASE);
    expect(b.coords.length).toBe(a.coords.length);
    for (let i = 0; i < a.coords.length; i += 2) {
      expect(Math.abs(b.coords[i]! - 64 - a.coords[i]!)).toBeLessThan(1e-2);
      expect(Math.abs(b.coords[i + 1]! + 128 - a.coords[i + 1]!)).toBeLessThan(1e-2);
    }
  });
});

describe('splitDashes', () => {
  function runLength(run: Float32Array): number {
    let total = 0;
    for (let i = 1; i < run.length / 3; i += 1) {
      total += Math.hypot(run[i * 3]! - run[(i - 1) * 3]!, run[i * 3 + 1]! - run[(i - 1) * 3 + 1]!);
    }
    return total;
  }

  it('property: on-length is exact for a straight line (each full run is `on` long)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 40, noNaN: true }),
        fc.double({ min: 0.5, max: 40, noNaN: true }),
        fc.double({ min: 10, max: 2000, noNaN: true }),
        fc.integer({ min: 2, max: 50 }),
        (on, off, length, pieces) => {
          const pts: [number, number, number][] = [];
          for (let i = 0; i <= pieces; i += 1) pts.push([(i / pieces) * length, 0, 0.5]);
          const all = splitDashes(flat(pts), on, off);
          // A line that ends within float32 rounding of a cut leaves a zero-length last run (it is
          // drawn as a dot of the line's width: a known P3). Count the runs that have length.
          const runs = all.filter((run, i) => i < all.length - 1 || runLength(run) > 1e-3);
          const period = on + off;
          const full = Math.floor(length / period);
          // Every run but possibly the last is a full `on` long (float32 slack).
          for (let i = 0; i < runs.length - 1; i += 1) {
            expect(Math.abs(runLength(runs[i]!) - on)).toBeLessThan(1e-3 * Math.max(1, length));
          }
          expect(runs.length).toBeGreaterThanOrEqual(full);
          expect(runs.length).toBeLessThanOrEqual(full + 1);
          // And the runs never pass the end of the line.
          for (const run of runs) {
            for (let i = 0; i < run.length / 3; i += 1) {
              expect(run[i * 3]!).toBeLessThanOrEqual(length + 1e-3);
              expect(run[i * 3]!).toBeGreaterThanOrEqual(-1e-3);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('does not hang or throw for NaN or Infinity coordinates', () => {
    const pts = flat([
      [0, 0, 0.5],
      [Number.NaN, 5, 0.5],
      [50, Number.POSITIVE_INFINITY, 0.5],
      [100, 0, 0.5],
    ]);
    const runs = splitDashes(pts, 6, 4);
    expect(Array.isArray(runs)).toBe(true);
  });

  it('stays bounded for a very long stroke with a tiny pattern', () => {
    const pts = flat([
      [0, 0, 0.5],
      [1e7, 0, 0.5],
    ]);
    const runs = splitDashes(pts, 0.5, 0.5);
    expect(runs.length).toBeLessThanOrEqual(MAX_DASH_RUNS + 1);
  });

  it('a stroke that ends exactly on a cut leaves no one-point run', () => {
    // 10 units of line with on=5, off=5: the pattern switches exactly at 5 and ends exactly at 10.
    const runs = splitDashes(
      flat([
        [0, 0, 0.5],
        [5, 0, 0.5],
        [10, 0, 0.5],
      ]),
      5,
      5,
    );
    for (const run of runs) expect(run.length / 3).toBeGreaterThanOrEqual(2);
  });

  it('a dashed stroke through strokePath is several subpaths for every preset size', () => {
    const line = flat(Array.from({ length: 200 }, (_, i) => [i * 4, 0, 0.5] as const));
    for (const preset of PEN_WIDTH_PRESETS) {
      for (const dash of ['dashed', 'dotted'] as const) {
        const path = strokePath(line, { ...BASE, size: penWidth(preset), dash });
        let subpaths = 0;
        for (const c of path.cmds) if (c === 0) subpaths += 1;
        expect(subpaths, `${preset} ${dash}`).toBeGreaterThan(1);
      }
    }
  });
});

describe('PressureModel in the field', () => {
  it('velocity: a jittery stream with repeated and backwards timestamps stays in range', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.double({ min: -2000, max: 2000, noNaN: true }),
            y: fc.double({ min: -2000, max: 2000, noNaN: true }),
            time: fc.double({ min: 0, max: 5000, noNaN: true }),
          }),
          { minLength: 1, maxLength: 100 },
        ),
        (stream) => {
          const m = new PressureModel('velocity');
          for (const s of stream) {
            const p = m.next({ ...s, pressure: 0 });
            expect(p).toBeGreaterThanOrEqual(VELOCITY_PRESSURE_FAST - 1e-12);
            expect(p).toBeLessThanOrEqual(VELOCITY_PRESSURE_SLOW + 1e-12);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('velocity: a stream with NaN positions does not poison later samples', () => {
    const m = new PressureModel('velocity');
    m.next({ x: 0, y: 0, time: 0, pressure: 0 });
    m.next({ x: Number.NaN, y: 0, time: 10, pressure: 0 });
    const p = m.next({ x: 5, y: 5, time: 20, pressure: 0 });
    expect(Number.isFinite(p)).toBe(true);
    const q = m.next({ x: 6, y: 5, time: 30, pressure: 0 });
    expect(Number.isFinite(q)).toBe(true);
  });
});
