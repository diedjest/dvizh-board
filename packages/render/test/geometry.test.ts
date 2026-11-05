import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  distToEllipse,
  distToPolyline,
  distToSegment,
  ellipsePoints,
  localToWorld,
  pointInPolygon,
  signedDistRoundRect,
  worldToLocal,
} from '../src/geometry';

const finite = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

describe('placement', () => {
  it('worldToLocal inverts localToWorld', () => {
    fc.assert(
      fc.property(
        finite(-1e4, 1e4),
        finite(-1e4, 1e4),
        finite(-10, 10),
        finite(-1e3, 1e3),
        finite(-1e3, 1e3),
        (x, y, rotation, px, py) => {
          const placement = { x, y, rotation };
          const back = worldToLocal(placement, localToWorld(placement, { x: px, y: py }));
          expect(back.x).toBeCloseTo(px, 6);
          expect(back.y).toBeCloseTo(py, 6);
        },
      ),
    );
  });

  it('is rigid: distances are the same in both spaces', () => {
    fc.assert(
      fc.property(finite(-5, 5), finite(-100, 100), finite(-100, 100), (rotation, ax, ay) => {
        const placement = { x: 30, y: -12, rotation };
        const a = localToWorld(placement, { x: ax, y: ay });
        const b = localToWorld(placement, { x: 0, y: 0 });
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(Math.hypot(ax, ay), 6);
      }),
    );
  });
});

describe('distToSegment', () => {
  it('measures to the nearest point, including the end points', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };
    expect(distToSegment({ x: 5, y: 3 }, a, b)).toBe(3);
    expect(distToSegment({ x: -4, y: 3 }, a, b)).toBe(5);
    expect(distToSegment({ x: 13, y: 4 }, a, b)).toBe(5);
  });

  it('treats a zero-length segment as a point', () => {
    const a = { x: 2, y: 2 };
    expect(distToSegment({ x: 5, y: 6 }, a, a)).toBe(5);
  });
});

describe('distToPolyline', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  it('includes the closing edge only when closed', () => {
    expect(distToPolyline({ x: 0, y: 5 }, square, true)).toBe(0);
    expect(distToPolyline({ x: 0, y: 5 }, square, false)).toBe(5);
  });
  it('handles an empty and a one point list', () => {
    expect(distToPolyline({ x: 0, y: 0 }, [], false)).toBe(Infinity);
    expect(distToPolyline({ x: 3, y: 4 }, [{ x: 0, y: 0 }], false)).toBe(5);
  });
});

describe('pointInPolygon', () => {
  const tri = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 0, y: 10 },
  ];
  it('is even-odd', () => {
    expect(pointInPolygon({ x: 2, y: 2 }, tri)).toBe(true);
    expect(pointInPolygon({ x: 8, y: 8 }, tri)).toBe(false);
    expect(pointInPolygon({ x: 1, y: 1 }, [])).toBe(false);
  });
  it('does not count a ray through a vertex twice', () => {
    const diamond = [
      { x: 0, y: -5 },
      { x: 5, y: 0 },
      { x: 0, y: 5 },
      { x: -5, y: 0 },
    ];
    expect(pointInPolygon({ x: -2, y: 0 }, diamond)).toBe(true);
    expect(pointInPolygon({ x: -7, y: 0 }, diamond)).toBe(false);
    expect(pointInPolygon({ x: 7, y: 0 }, diamond)).toBe(false);
  });
});

describe('distToEllipse', () => {
  /** Reference: the nearest of 20,000 points on the ellipse, refined by a local search. */
  function sampled(px: number, py: number, rx: number, ry: number): number {
    const n = 20000;
    let best = Infinity;
    for (let k = 0; k < n; k += 1) {
      const a = (2 * Math.PI * k) / n;
      best = Math.min(best, Math.hypot(px - rx * Math.cos(a), py - ry * Math.sin(a)));
    }
    return best;
  }

  it('matches dense sampling (property)', () => {
    fc.assert(
      fc.property(
        finite(-50, 50),
        finite(-50, 50),
        finite(0.5, 40),
        finite(0.5, 40),
        (px, py, rx, ry) => {
          const exact = distToEllipse(px, py, rx, ry);
          const ref = sampled(px, py, rx, ry);
          // Sampling can only overestimate; 20,000 samples bound the error by the chord length.
          const chord = ((2 * Math.PI) / 20000) * Math.max(rx, ry);
          expect(exact).toBeLessThanOrEqual(ref + 1e-9);
          expect(exact).toBeGreaterThanOrEqual(ref - chord);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('is zero on the boundary and exact on the axes', () => {
    expect(distToEllipse(10, 0, 10, 5)).toBeCloseTo(0, 9);
    expect(distToEllipse(0, 5, 10, 5)).toBeCloseTo(0, 9);
    expect(distToEllipse(0, 0, 10, 5)).toBeCloseTo(5, 9);
    expect(distToEllipse(0, 0, 5, 10)).toBeCloseTo(5, 9);
    expect(distToEllipse(13, 0, 10, 5)).toBeCloseTo(3, 9);
    expect(distToEllipse(0, -9, 10, 5)).toBeCloseTo(4, 9);
  });

  it('is symmetric in the signs of the point', () => {
    const d = distToEllipse(3, 4, 10, 6);
    expect(distToEllipse(-3, 4, 10, 6)).toBeCloseTo(d, 12);
    expect(distToEllipse(3, -4, 10, 6)).toBeCloseTo(d, 12);
  });

  it('handles a degenerate ellipse as a segment or a point', () => {
    expect(distToEllipse(3, 4, 0, 0)).toBe(5);
    expect(distToEllipse(3, 4, 10, 0)).toBe(4);
    expect(distToEllipse(3, 4, 0, 10)).toBe(3);
  });

  it('a circle is the distance to its radius', () => {
    expect(distToEllipse(6, 8, 20, 20)).toBeCloseTo(10, 9);
  });
});

describe('signedDistRoundRect', () => {
  it('is negative inside, zero on the edge and positive outside', () => {
    // 20 x 10 box (half extents 10, 5) with radius 2.
    expect(signedDistRoundRect(0, 0, 10, 5, 2)).toBeCloseTo(-5, 9);
    expect(signedDistRoundRect(10, 0, 10, 5, 2)).toBeCloseTo(0, 9);
    expect(signedDistRoundRect(14, 0, 10, 5, 2)).toBeCloseTo(4, 9);
  });

  it('is rounded at the corner: the box corner is outside the shape', () => {
    // The corner (10, 5) is sqrt(2)*2 - 2 beyond the arc's apex.
    const d = signedDistRoundRect(10, 5, 10, 5, 2);
    expect(d).toBeCloseTo(2 * Math.SQRT2 - 2, 9);
    expect(d).toBeGreaterThan(0);
  });

  it('agrees with the distance to a fine polygon of the outline (property)', () => {
    const hx = 12;
    const hy = 7;
    const r = 3;
    const outline: { x: number; y: number }[] = [];
    const corner = (cx: number, cy: number, a0: number) => {
      for (let i = 0; i <= 400; i += 1) {
        const a = a0 + ((Math.PI / 2) * i) / 400;
        outline.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    };
    corner(hx - r, -hy + r, -Math.PI / 2);
    corner(hx - r, hy - r, 0);
    corner(-hx + r, hy - r, Math.PI / 2);
    corner(-hx + r, -hy + r, Math.PI);
    fc.assert(
      fc.property(finite(-30, 30), finite(-20, 20), (x, y) => {
        const sd = Math.abs(signedDistRoundRect(x, y, hx, hy, r));
        const ref = distToPolyline({ x, y }, outline, true);
        expect(sd).toBeCloseTo(ref, 3);
      }),
    );
  });
});

describe('ellipsePoints', () => {
  it('starts at the top and lies on the ellipse', () => {
    const pts = ellipsePoints(5, 3, 5, 3, 8);
    expect(pts[0]!.x).toBeCloseTo(5, 9);
    expect(pts[0]!.y).toBeCloseTo(0, 9);
    for (const p of pts) {
      expect(((p.x - 5) / 5) ** 2 + ((p.y - 3) / 3) ** 2).toBeCloseTo(1, 9);
    }
  });
});
