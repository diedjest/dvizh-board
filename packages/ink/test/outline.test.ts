import { isPathWellFormed, PATH_CMD } from '@dvizh/draw';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_STROKE_POINTS,
  PRESSURE_THINNING,
  polygonsToPath,
  splitDashes,
  strokeOutline,
  strokePath,
  type StrokeRenderOptions,
} from '../src/index';

const SOLID: StrokeRenderOptions = {
  size: 4,
  pressureEnabled: true,
  smoothing: 'medium',
  dash: 'solid',
};

function wave(count: number, pressure = 0.5, step = 1.5): Float32Array {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    out[i * 3] = i * step;
    out[i * 3 + 1] = Math.sin(i / 8) * 30;
    out[i * 3 + 2] = pressure;
  }
  return out;
}

function extent(coords: Float32Array): { w: number; h: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < coords.length; i += 2) {
    minX = Math.min(minX, coords[i] as number);
    maxX = Math.max(maxX, coords[i] as number);
    minY = Math.min(minY, coords[i + 1] as number);
    maxY = Math.max(maxY, coords[i + 1] as number);
  }
  return { w: maxX - minX, h: maxY - minY };
}

function subpaths(cmds: Uint8Array): number {
  return cmds.reduce((n, c) => n + (c === PATH_CMD.moveTo ? 1 : 0), 0);
}

describe('strokePath', () => {
  it('builds a well-formed, finite, closed path for a stroke', () => {
    const path = strokePath(wave(200), SOLID);
    expect(isPathWellFormed(path)).toBe(true);
    expect(path.cmds.length).toBeGreaterThan(10);
    expect(subpaths(path.cmds)).toBe(1);
    expect(path.cmds[path.cmds.length - 1]).toBe(PATH_CMD.close);
    for (const v of path.coords) expect(Number.isFinite(v)).toBe(true);
  });

  it('is empty for no points and for a width that is not positive', () => {
    expect(strokePath(new Float32Array(0), SOLID).cmds.length).toBe(0);
    expect(strokePath(wave(10), { ...SOLID, size: 0 }).cmds.length).toBe(0);
    expect(strokePath(wave(10), { ...SOLID, size: -3 }).cmds.length).toBe(0);
    expect(strokePath(wave(10), { ...SOLID, size: Number.NaN }).cmds.length).toBe(0);
  });

  it('draws one point, or many points on one spot, as a round dot of the right size', () => {
    const one = strokePath(Float32Array.of(10, 20, 0.5), { ...SOLID, size: 10 });
    const { w, h } = extent(one.coords);
    // Diameter 10 at the neutral pressure (curve control points sit on the polygon, so ~10).
    expect(w).toBeGreaterThan(9.5);
    expect(w).toBeLessThan(10.5);
    expect(h).toBeCloseTo(w, 3);
    const same = strokePath(Float32Array.of(10, 20, 0.5, 10, 20, 0.5, 10, 20, 0.5), {
      ...SOLID,
      size: 10,
    });
    expect(extent(same.coords).w).toBeCloseTo(w, 3);
  });

  it('a dot takes the heaviest pressure of a press in place', () => {
    const light = strokePath(Float32Array.of(0, 0, 0.5), SOLID);
    const heavy = strokePath(Float32Array.of(0, 0, 0.3, 0, 0, 1), SOLID);
    expect(extent(heavy.coords).w).toBeGreaterThan(extent(light.coords).w);
  });

  it('higher pressure draws a wider line; without pressure the width is constant', () => {
    const light = extent(strokePath(wave(80, 0.2), SOLID).coords);
    const heavy = extent(strokePath(wave(80, 0.9), SOLID).coords);
    expect(heavy.h).toBeGreaterThan(light.h);
    const a = strokePath(wave(80, 0.2), { ...SOLID, pressureEnabled: false });
    const b = strokePath(wave(80, 0.9), { ...SOLID, pressureEnabled: false });
    expect(Array.from(a.coords)).toEqual(Array.from(b.coords));
    expect(PRESSURE_THINNING).toBeGreaterThan(0);
  });

  it('the line is about as wide as asked: a straight line of size s is about s thick', () => {
    const straight = new Float32Array(60 * 3);
    for (let i = 0; i < 60; i += 1) {
      straight[i * 3] = i * 2;
      straight[i * 3 + 2] = 0.5;
    }
    const { h } = extent(
      strokePath(straight, { ...SOLID, size: 8, smoothing: 'off', pressureEnabled: false }).coords,
    );
    expect(h).toBeGreaterThan(7.5);
    expect(h).toBeLessThan(8.5);
  });

  it('is deterministic: the same points and options give the same path (wet equals committed)', () => {
    const points = wave(500);
    const a = strokePath(points, SOLID);
    const b = strokePath(Float32Array.from(points), SOLID);
    expect(Array.from(a.cmds)).toEqual(Array.from(b.cmds));
    expect(Array.from(a.coords)).toEqual(Array.from(b.coords));
  });

  it('smoothing levels change the outline but never the stored points', () => {
    const points = wave(300);
    const copy = Float32Array.from(points);
    const off = strokePath(points, { ...SOLID, smoothing: 'off' });
    const high = strokePath(points, { ...SOLID, smoothing: 'high' });
    expect(Array.from(points)).toEqual(Array.from(copy));
    expect(Array.from(off.coords)).not.toEqual(Array.from(high.coords));
  });

  it('dashed and dotted strokes are several pieces of one path; solid is one', () => {
    const points = wave(400);
    const solid = strokePath(points, SOLID);
    const dashed = strokePath(points, { ...SOLID, dash: 'dashed' });
    const dotted = strokePath(points, { ...SOLID, dash: 'dotted' });
    expect(subpaths(solid.cmds)).toBe(1);
    expect(subpaths(dashed.cmds)).toBeGreaterThan(5);
    expect(subpaths(dotted.cmds)).toBeGreaterThan(subpaths(dashed.cmds));
    expect(isPathWellFormed(dashed)).toBe(true);
    expect(isPathWellFormed(dotted)).toBe(true);
  });

  it('draws a 5,000 point chunk well inside a frame', () => {
    const points = wave(MAX_STROKE_POINTS, 0.6, 0.4);
    strokePath(points, SOLID); // warm up
    const t0 = Date.now();
    for (let i = 0; i < 20; i += 1) strokePath(points, SOLID);
    const each = (Date.now() - t0) / 20;
    expect(each).toBeLessThan(8);
  });

  it('property: any stroke gives a well-formed finite path', () => {
    const point = fc.tuple(
      fc.double({ min: -500, max: 500, noNaN: true }),
      fc.double({ min: -500, max: 500, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
    );
    fc.assert(
      fc.property(
        fc.array(point, { maxLength: 120 }),
        fc.constantFrom('solid', 'dashed', 'dotted'),
        fc.boolean(),
        fc.constantFrom('off', 'low', 'medium', 'high'),
        fc.double({ min: 0.1, max: 40, noNaN: true }),
        (pts, dash, pressureEnabled, smoothing, size) => {
          const flat = Float32Array.from(pts.flat());
          const path = strokePath(flat, { size, pressureEnabled, smoothing, dash });
          expect(isPathWellFormed(path)).toBe(true);
          for (const v of path.coords) expect(Number.isFinite(v)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('strokeOutline', () => {
  it('is null for nothing to draw', () => {
    expect(strokeOutline([], SOLID)).toBeNull();
    expect(strokeOutline([0, 0, 0.5], { ...SOLID, size: 0 })).toBeNull();
  });
});

describe('polygonsToPath', () => {
  it('skips polygons with fewer than three vertices', () => {
    const path = polygonsToPath([Float32Array.of(0, 0, 1, 1), Float32Array.of(0, 0, 4, 0, 2, 3)]);
    expect(subpaths(path.cmds)).toBe(1);
    expect(isPathWellFormed(path)).toBe(true);
    expect(polygonsToPath([]).cmds.length).toBe(0);
  });

  it('the curve starts and ends at the midpoint of the closing edge', () => {
    const path = polygonsToPath([Float32Array.of(0, 0, 10, 0, 10, 10, 0, 10)]);
    expect([path.coords[0], path.coords[1]]).toEqual([0, 5]);
    const n = path.coords.length;
    expect([path.coords[n - 2], path.coords[n - 1]]).toEqual([0, 5]);
  });
});

describe('splitDashes', () => {
  function runLength(run: Float32Array): number {
    let total = 0;
    for (let i = 1; i < run.length / 3; i += 1) {
      total += Math.hypot(
        (run[i * 3] as number) - (run[(i - 1) * 3] as number),
        (run[i * 3 + 1] as number) - (run[(i - 1) * 3 + 1] as number),
      );
    }
    return total;
  }

  it('cuts a straight line into runs of the "on" length with "off" gaps between', () => {
    const line = new Float32Array(101 * 3);
    for (let i = 0; i <= 100; i += 1) {
      line[i * 3] = i;
      line[i * 3 + 2] = 0.5;
    }
    const runs = splitDashes(line, 6, 4);
    expect(runs.length).toBe(10);
    runs.forEach((run, i) => {
      expect(run[0]).toBeCloseTo(i * 10, 4);
      expect(runLength(run)).toBeCloseTo(6, 4);
    });
  });

  it('interpolates pressure at the cuts and keeps the order of the points', () => {
    const line = Float32Array.of(0, 0, 0, 100, 0, 1);
    const runs = splitDashes(line, 10, 10);
    const first = runs[0] as Float32Array;
    expect(first.length).toBe(6);
    expect(first[5]).toBeCloseTo(0.1, 5);
    const second = runs[1] as Float32Array;
    expect(second[0]).toBeCloseTo(20, 4);
    expect(second[2]).toBeCloseTo(0.2, 5);
  });

  it('keeps bends: a run that turns a corner has the corner as a point', () => {
    const l = Float32Array.of(0, 0, 0.5, 8, 0, 0.5, 8, 8, 0.5);
    const runs = splitDashes(l, 12, 3);
    expect(runs.length).toBe(2);
    expect(Array.from(runs[0] as Float32Array).slice(0, 6)).toEqual([0, 0, 0.5, 8, 0, 0.5]);
    expect(runLength(runs[0] as Float32Array)).toBeCloseTo(12, 4);
  });

  it('returns the stroke unchanged when the pattern is unusable or the stroke too short', () => {
    const l = Float32Array.of(0, 0, 0.5, 10, 0, 0.5);
    expect(splitDashes(l, 0, 3)).toEqual([l]);
    expect(splitDashes(l, 3, -1)).toEqual([l]);
    expect(splitDashes(l, Number.NaN, 3)).toEqual([l]);
    expect(splitDashes(Float32Array.of(0, 0, 0.5), 3, 3)).toHaveLength(1);
    expect(splitDashes(new Float32Array(0), 3, 3)).toHaveLength(1);
  });

  it('falls back to solid when the pattern would need too many runs', () => {
    const l = Float32Array.of(0, 0, 0.5, 1e6, 0, 0.5);
    expect(splitDashes(l, 0.01, 0.01)).toEqual([l]);
  });

  it('a stroke that stops in place keeps its pressure while drawing', () => {
    const l = Float32Array.of(0, 0, 0.2, 5, 0, 0.3, 5, 0, 0.9);
    const runs = splitDashes(l, 100, 100);
    expect(runs).toHaveLength(1);
    expect(Array.from(runs[0] as Float32Array)).toEqual(Array.from(l).map((v) => Math.fround(v)));
  });

  it('property: runs lie on the line, in order, and never overlap', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0.5, max: 20, noNaN: true }), { minLength: 1, maxLength: 40 }),
        fc.double({ min: 0.5, max: 30, noNaN: true }),
        fc.double({ min: 0.5, max: 30, noNaN: true }),
        (steps, on, off) => {
          // A straight line along x with the given step lengths.
          const flat: number[] = [0, 0, 0.5];
          let x = 0;
          for (const s of steps) {
            x += s;
            flat.push(x, 0, 0.5);
          }
          const runs = splitDashes(Float32Array.from(flat), on, off);
          let previousEnd = -Infinity;
          for (const run of runs) {
            const n = run.length / 3;
            expect(n).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < n; i += 1) {
              expect(run[i * 3 + 1]).toBe(0);
              if (i > 0)
                expect(run[i * 3] as number).toBeGreaterThanOrEqual(run[(i - 1) * 3] as number);
            }
            expect(run[0] as number).toBeGreaterThanOrEqual(previousEnd - 1e-3);
            previousEnd = run[(n - 1) * 3] as number;
            expect(runLength(run)).toBeLessThanOrEqual(on + 1e-3);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
