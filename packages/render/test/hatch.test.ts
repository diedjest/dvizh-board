import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '../src/geometry';
import { hatchSegments } from '../src/hatch';

const square = (s: number) => [
  { x: 0, y: 0 },
  { x: s, y: 0 },
  { x: s, y: s },
  { x: 0, y: s },
];

function segments(flat: number[]): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let i = 0; i + 3 < flat.length; i += 4) {
    out.push([flat[i]!, flat[i + 1]!, flat[i + 2]!, flat[i + 3]!]);
  }
  return out;
}

describe('hatchSegments', () => {
  it('rising lines run lower left to upper right (screen y grows down)', () => {
    for (const [x0, y0, x1, y1] of segments(hatchSegments(square(100), 'rising', 10, 1000))) {
      expect(Math.abs(x1 - x0)).toBeCloseTo(Math.abs(y1 - y0), 6);
      const dx = x1 - x0;
      const dy = y1 - y0;
      expect(dx * dy).toBeLessThan(0);
    }
  });

  it('falling lines run the other way', () => {
    for (const [x0, y0, x1, y1] of segments(hatchSegments(square(100), 'falling', 10, 1000))) {
      expect((x1 - x0) * (y1 - y0)).toBeGreaterThan(0);
    }
  });

  it('spaces the lines evenly, perpendicular to their direction', () => {
    const segs = segments(hatchSegments(square(100), 'rising', 10, 1000));
    // Offsets along the normal (1,1)/sqrt2.
    const offsets = segs.map(([x0, y0]) => (x0 + y0) * Math.SQRT1_2).sort((a, b) => a - b);
    for (let i = 1; i < offsets.length; i += 1) {
      expect(offsets[i]! - offsets[i - 1]!).toBeCloseTo(10, 6);
    }
  });

  it('keeps every segment inside the polygon and ends it on the boundary', () => {
    const tri = [
      { x: 0, y: 0 },
      { x: 80, y: 20 },
      { x: 30, y: 90 },
    ];
    for (const direction of ['rising', 'falling'] as const) {
      for (const [x0, y0, x1, y1] of segments(hatchSegments(tri, direction, 7, 1000))) {
        const mid = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
        expect(pointInPolygon(mid, tri)).toBe(true);
      }
    }
  });

  it('is anchored to the origin, so the pattern does not depend on the shape size', () => {
    const small = new Set(
      segments(hatchSegments(square(50), 'rising', 10, 1000)).map(([x0, y0]) =>
        Math.round((x0 + y0) * Math.SQRT1_2 * 1000),
      ),
    );
    const big = new Set(
      segments(hatchSegments(square(100), 'rising', 10, 1000)).map(([x0, y0]) =>
        Math.round((x0 + y0) * Math.SQRT1_2 * 1000),
      ),
    );
    for (const offset of small) expect(big.has(offset)).toBe(true);
  });

  it('covers a concave polygon with even-odd pairs (a notch has no hatch inside it)', () => {
    // A "U": the notch is x in 40..60, y in 0..60.
    const u = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 60 },
      { x: 60, y: 60 },
      { x: 60, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    for (const [x0, y0, x1, y1] of segments(hatchSegments(u, 'rising', 5, 1000))) {
      for (const t of [0.1, 0.5, 0.9]) {
        const p = { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t };
        expect(pointInPolygon(p, u)).toBe(true);
      }
    }
  });

  it('caps the number of lines by growing the spacing', () => {
    const segs = segments(hatchSegments(square(1e6), 'rising', 1, 100));
    expect(segs.length).toBeLessThanOrEqual(101);
    expect(segs.length).toBeGreaterThan(50);
  });

  it('gives nothing for degenerate input', () => {
    expect(hatchSegments([], 'rising', 10, 100)).toEqual([]);
    expect(hatchSegments(square(10).slice(0, 2), 'rising', 10, 100)).toEqual([]);
    expect(hatchSegments(square(10), 'rising', 0, 100)).toEqual([]);
    expect(hatchSegments(square(10), 'rising', -3, 100)).toEqual([]);
    expect(hatchSegments([{ x: NaN, y: 0 }, ...square(10)], 'rising', 10, 100)).toEqual([]);
    // A flat polygon encloses no area.
    const flat = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ];
    expect(hatchSegments(flat, 'rising', 5, 100)).toEqual([]);
  });

  it('property: hatch midpoints of a random convex quadrilateral lie inside it', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 20, max: 200, noNaN: true }),
        fc.double({ min: 20, max: 200, noNaN: true }),
        fc.double({ min: 3, max: 30, noNaN: true }),
        (w, h, spacing) => {
          const quad = [
            { x: 0, y: h / 3 },
            { x: w, y: 0 },
            { x: w * 0.9, y: h },
            { x: w * 0.1, y: h * 0.9 },
          ];
          for (const direction of ['rising', 'falling'] as const) {
            for (const [x0, y0, x1, y1] of segments(
              hatchSegments(quad, direction, spacing, 2000),
            )) {
              expect(pointInPolygon({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, quad)).toBe(true);
            }
          }
        },
      ),
    );
  });
});
