/**
 * QA (M07a): the exact geometry under hit testing and hatching, against independent oracles.
 */
import fc from 'fast-check';
import type { Vec2 } from '@dvizh/geom2d';
import { describe, expect, it } from 'vitest';
import { distToEllipse, signedDistRoundRect } from '../src/geometry';
import { hatchSegments } from '../src/index';

/** Distance to the ellipse boundary by dense sampling followed by golden-section refinement. */
function ellipseDistanceOracle(px: number, py: number, rx: number, ry: number): number {
  const at = (t: number): number => Math.hypot(px - rx * Math.cos(t), py - ry * Math.sin(t));
  const N = 40000;
  let best = Infinity;
  let bestT = 0;
  for (let k = 0; k < N; k += 1) {
    const t = (2 * Math.PI * k) / N;
    const d = at(t);
    if (d < best) {
      best = d;
      bestT = t;
    }
  }
  // Refine in the bracket around the best sample, then around the other local minima too.
  let lo = bestT - (2 * Math.PI) / N;
  let hi = bestT + (2 * Math.PI) / N;
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 100; i += 1) {
    const a = hi - phi * (hi - lo);
    const b = lo + phi * (hi - lo);
    if (at(a) < at(b)) hi = b;
    else lo = a;
  }
  return Math.min(best, at((lo + hi) / 2));
}

describe('distToEllipse at extreme shapes (property)', () => {
  it('matches a refined sampling oracle even for needle-thin ellipses and points near the axes', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 1000, noNaN: true }),
        fc.double({ min: 0.5, max: 1000, noNaN: true }),
        fc.double({ min: -1.5, max: 1.5, noNaN: true }),
        fc.double({ min: -1.5, max: 1.5, noNaN: true }),
        fc.constantFrom('random', 'on-x-axis', 'on-y-axis', 'tiny-offset'),
        (rx, ry, fx, fy, mode) => {
          let px = fx * rx;
          let py = fy * ry;
          if (mode === 'on-x-axis') py = 0;
          if (mode === 'on-y-axis') px = 0;
          if (mode === 'tiny-offset') {
            px = fx * rx;
            py = 1e-13 * ry;
          }
          const got = distToEllipse(px, py, rx, ry);
          const want = ellipseDistanceOracle(Math.abs(px), Math.abs(py), rx, ry);
          expect(Number.isFinite(got)).toBe(true);
          // Both are distances to the same curve: equal to a part in a million of the larger axis.
          expect(Math.abs(got - want)).toBeLessThanOrEqual(1e-6 * Math.max(rx, ry) + 1e-9);
        },
      ),
      { numRuns: 400 },
    );
  });

  it('is zero on the boundary for any rational-point parameterisation', () => {
    for (const [rx, ry] of [
      [1, 1],
      [300, 2],
      [2, 300],
      [0.5, 0.5],
    ] as const) {
      for (let k = 0; k < 360; k += 7) {
        const t = (k * Math.PI) / 180;
        expect(distToEllipse(rx * Math.cos(t), ry * Math.sin(t), rx, ry)).toBeLessThan(
          1e-6 * Math.max(rx, ry),
        );
      }
    }
  });

  it('is continuous: a point moved by e changes the distance by at most e', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 500, noNaN: true }),
        fc.double({ min: 1, max: 500, noNaN: true }),
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        (rx, ry, px, py, ex, ey) => {
          const a = distToEllipse(px, py, rx, ry);
          const b = distToEllipse(px + ex, py + ey, rx, ry);
          expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.hypot(ex, ey) + 1e-6 * Math.max(rx, ry));
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe('signedDistRoundRect (property)', () => {
  it('is 1-Lipschitz and the zero level set is the outline', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 5, max: 400, noNaN: true }),
        fc.double({ min: 5, max: 400, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: -2, max: 2, noNaN: true }),
        fc.double({ min: -2, max: 2, noNaN: true }),
        (w, h, px, py, ex, ey) => {
          const hx = w / 2;
          const hy = h / 2;
          const r = 0.2 * Math.min(w, h);
          const a = signedDistRoundRect(px, py, hx, hy, r);
          const b = signedDistRoundRect(px + ex, py + ey, hx, hy, r);
          expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.hypot(ex, ey) + 1e-9);
          // Symmetric in all four quadrants.
          expect(signedDistRoundRect(-px, py, hx, hy, r)).toBeCloseTo(a, 9);
          expect(signedDistRoundRect(px, -py, hx, hy, r)).toBeCloseTo(a, 9);
        },
      ),
      { numRuns: 300 },
    );
  });
});

// --- Hatching ----------------------------------------------------------------------------------

/** The chord of a convex polygon along the line `n . p = c`, by Cyrus-Beck clipping. */
function chordOracle(
  polygon: readonly Vec2[],
  nx: number,
  ny: number,
  dx: number,
  dy: number,
  c: number,
): [number, number] | null {
  // Orientation of the polygon: positive for counter-clockwise (y up) order.
  let area = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  const sign = area >= 0 ? 1 : -1;
  let t0 = -Infinity;
  let t1 = Infinity;
  const ox = c * nx;
  const oy = c * ny;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    // Inside is to the left of a->b for a counter-clockwise polygon: cross >= 0.
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const f0 = sign * (ex * (oy - a.y) - ey * (ox - a.x));
    const df = sign * (ex * dy - ey * dx);
    if (Math.abs(df) < 1e-14) {
      if (f0 < 0) return null;
    } else {
      const t = -f0 / df;
      if (df > 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  return t0 < t1 ? [t0, t1] : null;
}

describe('hatchSegments equals the exact chords of a convex polygon (property)', () => {
  it('every line at k * spacing yields the polygon chord, and nothing else is drawn', () => {
    const R = Math.SQRT1_2;
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 9 }),
        fc.double({ min: 5, max: 300, noNaN: true }),
        fc.double({ min: 5, max: 300, noNaN: true }),
        fc.double({ min: -100, max: 100, noNaN: true }),
        fc.double({ min: -100, max: 100, noNaN: true }),
        fc.double({ min: 0, max: Math.PI, noNaN: true }),
        fc.constantFrom('rising', 'falling') as fc.Arbitrary<'rising' | 'falling'>,
        fc.double({ min: 4, max: 40, noNaN: true }),
        (n, rx, ry, cx, cy, spin, direction, spacing) => {
          const poly: Vec2[] = Array.from({ length: n }, (_, k) => {
            const a = spin + (2 * Math.PI * k) / n;
            return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
          });
          const flat = hatchSegments(poly, direction, spacing, 100000);
          const nx = R;
          const ny = direction === 'rising' ? R : -R;
          const dx = R;
          const dy = direction === 'rising' ? -R : R;
          const cs = poly.map((p) => nx * p.x + ny * p.y);
          const k0 = Math.ceil(Math.min(...cs) / spacing);
          const k1 = Math.floor(Math.max(...cs) / spacing);
          const expected: { c: number; t0: number; t1: number }[] = [];
          for (let k = k0; k <= k1; k += 1) {
            const chord = chordOracle(poly, nx, ny, dx, dy, k * spacing);
            if (chord !== null && chord[1] - chord[0] > 1e-6) {
              expected.push({ c: k * spacing, t0: chord[0], t1: chord[1] });
            }
          }
          // A vertex lying exactly on a hatch line makes a zero-length chord: skip those cases.
          const actual: { c: number; t0: number; t1: number }[] = [];
          for (let i = 0; i + 3 < flat.length; i += 4) {
            const ax = flat[i]!;
            const ay = flat[i + 1]!;
            const bx = flat[i + 2]!;
            const by = flat[i + 3]!;
            const c = nx * ax + ny * ay;
            // The two ends lie on one line of the family, in the stated direction.
            expect(Math.abs(nx * bx + ny * by - c)).toBeLessThan(1e-7);
            const t0 = dx * ax + dy * ay;
            const t1 = dx * bx + dy * by;
            expect(t1).toBeGreaterThanOrEqual(t0 - 1e-9);
            if (t1 - t0 > 1e-6) actual.push({ c, t0, t1 });
          }
          expect(actual).toHaveLength(expected.length);
          for (let i = 0; i < expected.length; i += 1) {
            expect(actual[i]!.c).toBeCloseTo(expected[i]!.c, 6);
            expect(actual[i]!.t0).toBeCloseTo(expected[i]!.t0, 5);
            expect(actual[i]!.t1).toBeCloseTo(expected[i]!.t1, 5);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it('caps the line count however huge the polygon is, and stays finite', () => {
    const big: Vec2[] = [
      { x: 0, y: 0 },
      { x: 1e9, y: 0 },
      { x: 1e9, y: 1e9 },
      { x: 0, y: 1e9 },
    ];
    const flat = hatchSegments(big, 'rising', 12, 1500);
    expect(flat.length / 4).toBeLessThanOrEqual(1501);
    expect(flat.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('a polygon with a non-finite vertex or fewer than three vertices gives nothing', () => {
    expect(
      hatchSegments(
        [
          { x: 0, y: 0 },
          { x: NaN, y: 5 },
          { x: 10, y: 10 },
        ],
        'rising',
        12,
        100,
      ),
    ).toEqual([]);
    expect(
      hatchSegments(
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
        'rising',
        12,
        100,
      ),
    ).toEqual([]);
    expect(
      hatchSegments(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 5, y: 8 },
        ],
        'rising',
        0,
        100,
      ),
    ).toEqual([]);
  });
});
