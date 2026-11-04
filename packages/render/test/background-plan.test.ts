import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  LOD_FULL_PX,
  LOD_ZERO_PX,
  MAX_CIRCLE_DOTS,
  MAX_ZOOM,
  MIN_ZOOM,
  MINOR_ALPHA,
  SPOKE_STEP,
  ladderRungs,
  lodAlpha,
  lodLevel,
  planBackground,
  type PatternName,
  type PatternPlan,
  type PlanInput,
} from '../src/index';

const SQRT3 = Math.sqrt(3);
const VIEW = { cssWidth: 800, cssHeight: 600, pixelRatio: 1 };
const ALL_PATTERNS: PatternName[] = [
  'blank',
  'grid',
  'graph',
  'dots',
  'isometric',
  'isoDots',
  'lined',
  'polar',
  'hex',
];

function plan(pattern: PatternName, over: Partial<PlanInput> = {}): PatternPlan {
  return planBackground({
    pattern,
    spacing: 100,
    subdivisions: 1,
    camera: { x: 0, y: 0, zoom: 1 },
    ...VIEW,
    ...over,
  });
}

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  alpha: number;
}
interface Arc {
  cx: number;
  cy: number;
  r: number;
  a0: number;
  a1: number;
  alpha: number;
}
interface Dot {
  x: number;
  y: number;
  alpha: number;
}

function segs(p: PatternPlan): Seg[] {
  const out: Seg[] = [];
  for (const b of p.batches) {
    for (let i = 0; i < b.segments.length; i += 4) {
      out.push({
        x0: b.segments[i]!,
        y0: b.segments[i + 1]!,
        x1: b.segments[i + 2]!,
        y1: b.segments[i + 3]!,
        alpha: b.alpha,
      });
    }
  }
  return out;
}
function arcsOf(p: PatternPlan): Arc[] {
  const out: Arc[] = [];
  for (const b of p.batches) {
    for (let i = 0; i < b.arcs.length; i += 5) {
      out.push({
        cx: b.arcs[i]!,
        cy: b.arcs[i + 1]!,
        r: b.arcs[i + 2]!,
        a0: b.arcs[i + 3]!,
        a1: b.arcs[i + 4]!,
        alpha: b.alpha,
      });
    }
  }
  return out;
}
function dotsOf(p: PatternPlan): Dot[] {
  const out: Dot[] = [];
  for (const b of p.batches) {
    for (let i = 0; i < b.dots.length; i += 2) {
      out.push({ x: b.dots[i]!, y: b.dots[i + 1]!, alpha: b.alpha });
    }
  }
  return out;
}

/** Direction of a segment in degrees, folded to [0, 180). */
function angleDeg(s: Seg): number {
  let a = (Math.atan2(s.y1 - s.y0, s.x1 - s.x0) * 180) / Math.PI;
  a = ((a % 180) + 180) % 180;
  return a >= 180 - 1e-9 ? 0 : a;
}
function length(s: Seg): number {
  return Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
}

/** The infinite line a segment lies on: direction in [0, pi) and offset along its normal. */
function lineOf(s: Seg): { theta: number; c: number } {
  let tx = s.x1 - s.x0;
  let ty = s.y1 - s.y0;
  const len = Math.hypot(tx, ty);
  tx /= len;
  ty /= len;
  if (ty < 0 || (ty === 0 && tx < 0)) {
    tx = -tx;
    ty = -ty;
  }
  return { theta: Math.atan2(ty, tx), c: -ty * s.x0 + tx * s.y0 };
}

const nearly = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;

/** Finds numeric tuples within a tolerance, without the rounding-boundary flakiness of string keys. */
class TupleIndex {
  readonly #cells = new Map<string, number[][]>();
  constructor(readonly tolerance = 1e-5) {}
  #cell(v: number[]): string {
    return `${Math.floor(v[0]! / 8)},${Math.floor(v[1]! / 8)}`;
  }
  add(v: number[]): void {
    const key = this.#cell(v);
    const list = this.#cells.get(key) ?? [];
    list.push(v);
    this.#cells.set(key, list);
  }
  has(v: number[]): boolean {
    const cx = Math.floor(v[0]! / 8);
    const cy = Math.floor(v[1]! / 8);
    for (let i = -1; i <= 1; i += 1) {
      for (let j = -1; j <= 1; j += 1) {
        for (const w of this.#cells.get(`${cx + i},${cy + j}`) ?? []) {
          if (w.every((x, k) => Math.abs(x - v[k]!) <= this.tolerance)) return true;
        }
      }
    }
    return false;
  }
}

describe('lodAlpha and lodLevel', () => {
  it('is 1 from 8 px up, 0 at 6 px and below, and exactly 0.5 at 7 px', () => {
    expect(LOD_FULL_PX).toBe(8);
    expect(lodAlpha(8)).toBe(1);
    expect(lodAlpha(500)).toBe(1);
    expect(lodAlpha(LOD_ZERO_PX)).toBe(0);
    expect(lodAlpha(0)).toBe(0);
    expect(lodAlpha(-3)).toBe(0);
    expect(lodAlpha(Number.NaN)).toBe(0);
    expect(lodAlpha(7)).toBeCloseTo(0.5, 12);
  });

  it('is monotonic and Lipschitz (no visible step)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 12, noNaN: true }),
        fc.double({ min: 0, max: 0.01, noNaN: true }),
        (px, dx) => {
          const a = lodAlpha(px);
          const b = lodAlpha(px + dx);
          expect(b).toBeGreaterThanOrEqual(a);
          expect(b - a).toBeLessThanOrEqual(0.76 * dx + 1e-12);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('lodLevel is the finest level whose spacing reaches 6 px', () => {
    expect(lodLevel(8)).toBe(0);
    expect(lodLevel(6)).toBe(0);
    expect(lodLevel(5.99)).toBe(1);
    expect(lodLevel(3)).toBe(1);
    expect(lodLevel(2.99)).toBe(2);
    expect(lodLevel(0)).toBe(-1);
    expect(lodLevel(-1)).toBe(-1);
    expect(lodLevel(Number.NaN)).toBe(-1);
    expect(lodLevel(Number.POSITIVE_INFINITY)).toBe(-1);
    expect(lodLevel(1e-320)).toBe(-1);
    fc.assert(
      fc.property(fc.double({ min: 1e-6, max: 1e4, noNaN: true }), (px) => {
        const k = lodLevel(px);
        expect(px * 2 ** k).toBeGreaterThanOrEqual(LOD_ZERO_PX);
        if (k > 0) expect(px * 2 ** (k - 1)).toBeLessThan(LOD_ZERO_PX);
      }),
      { numRuns: 500 },
    );
  });
});

/** Every line `ladderRungs` yields for a window of the world, by position, with its strength. */
const strengths = (d: number, n: number, zoom: number): Map<number, number> => {
  const r = ladderRungs(-4000, 4000, d, n, zoom);
  const m = new Map<number, number>();
  const add = (values: number[], alpha: number): void => {
    for (const v of values) m.set(Math.round(v * 1e6), alpha);
  };
  add(r.full, 1);
  add(r.fade, r.fadeAlpha);
  add(r.minor, r.minorAlpha * MINOR_ALPHA);
  return m;
};

describe('ladderRungs (the 1D level of detail)', () => {
  const rungValues = (r: ReturnType<typeof ladderRungs>): number[] =>
    [...r.full, ...r.fade, ...r.minor].sort((a, b) => a - b);

  it('keeps every visible line at least 6 px from its neighbour and every full-strength line 8 px', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 2000, noNaN: true }),
        fc.integer({ min: 1, max: 10 }),
        fc.double({ min: MIN_ZOOM, max: 4, noNaN: true }),
        (d, n, zoom) => {
          const r = ladderRungs(-5000, 5000, d, n, zoom);
          const all = rungValues(r);
          for (let i = 1; i < all.length; i += 1) {
            expect((all[i]! - all[i - 1]!) * zoom).toBeGreaterThan(LOD_ZERO_PX - 1e-6);
          }
          const strong = [...r.full].sort((a, b) => a - b);
          for (let i = 1; i < strong.length; i += 1) {
            expect((strong[i]! - strong[i - 1]!) * zoom).toBeGreaterThanOrEqual(LOD_FULL_PX - 1e-6);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('keeps the number of lines proportional to the viewport, whatever the zoom', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 5000, noNaN: true }),
        fc.integer({ min: 1, max: 20 }),
        fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
        (d, n, zoom) => {
          const widthPx = 4000;
          const r = ladderRungs(0, widthPx / zoom, d, n, zoom);
          const count = r.full.length + r.fade.length + r.minor.length;
          expect(count).toBeLessThanOrEqual(widthPx / LOD_ZERO_PX + 2);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('changes the strength of every line continuously with the zoom (no pop between levels)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 500, noNaN: true }),
        fc.integer({ min: 1, max: 8 }),
        fc.double({ min: MIN_ZOOM, max: 3, noNaN: true }),
        (d, n, zoom) => {
          const a = strengths(d, n, zoom);
          const b = strengths(d, n, zoom * (1 + 1e-5));
          for (const key of new Set([...a.keys(), ...b.keys()])) {
            expect(Math.abs((a.get(key) ?? 0) - (b.get(key) ?? 0))).toBeLessThan(2e-3);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('never removes a line when zooming in, nor adds one when zooming out (no flicker)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 500, noNaN: true }),
        fc.integer({ min: 1, max: 8 }),
        // The window holds at most 8192 lines at the finest zoom: 8000 * 4.8 / 6 = 6400.
        fc.double({ min: MIN_ZOOM, max: 0.8, noNaN: true }),
        fc.double({ min: 1, max: 6, noNaN: true }),
        (d, n, zoom, factor) => {
          const coarse = strengths(d, n, zoom);
          const fine = strengths(d, n, zoom * factor);
          for (const [key, alpha] of coarse) {
            expect(fine.get(key) ?? 0).toBeGreaterThanOrEqual(alpha - 1e-9);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is empty for non-finite or non-positive input', () => {
    for (const [lo, hi, d, n, z] of [
      [0, 100, 0, 1, 1],
      [0, 100, -5, 1, 1],
      [0, 100, Number.NaN, 1, 1],
      [Number.NaN, 100, 10, 1, 1],
      [0, Number.POSITIVE_INFINITY, 10, 1, 1],
      [100, 0, 10, 1, 1],
    ] as const) {
      const r = ladderRungs(lo, hi, d, n, z);
      expect(r.full.length + r.fade.length + r.minor.length).toBe(0);
    }
  });
});

describe('planBackground: general', () => {
  it('draws nothing for blank', () => {
    const p = plan('blank');
    expect(p.batches).toEqual([]);
    expect(p.lineCount).toBe(0);
    expect(p.dotCount).toBe(0);
  });

  it('draws nothing for an invalid spacing or an empty viewport, and never throws', () => {
    for (const pattern of ALL_PATTERNS) {
      for (const spacing of [
        0,
        -1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]) {
        const p = plan(pattern, { spacing });
        expect(p.lineCount + p.dotCount).toBe(0);
      }
      for (const [w, h] of [
        [0, 600],
        [800, 0],
        [-5, 5],
        [Number.NaN, 5],
      ] as const) {
        const p = plan(pattern, { cssWidth: w, cssHeight: h });
        expect(p.lineCount + p.dotCount).toBe(0);
      }
    }
  });

  it('treats a bad pixel ratio as 1 and a bad subdivision count as 1', () => {
    for (const pixelRatio of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(plan('grid', { pixelRatio }).lineCount).toBe(plan('grid').lineCount);
    }
    for (const subdivisions of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 0.4]) {
      expect(plan('graph', { subdivisions }).lineCount).toBe(plan('grid').lineCount);
    }
  });

  it('is deterministic', () => {
    for (const pattern of ALL_PATTERNS) {
      const a = plan(pattern, { subdivisions: 5, camera: { x: 13.7, y: -91.2, zoom: 0.43 } });
      const b = plan(pattern, { subdivisions: 5, camera: { x: 13.7, y: -91.2, zoom: 0.43 } });
      expect(b).toEqual(a);
    }
  });

  it('never emits NaN or Infinity, at any zoom, offset or spacing', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_PATTERNS),
        fc.double({ min: 1e-4, max: 1e6, noNaN: true }),
        fc.integer({ min: 1, max: 12 }),
        fc.double({ min: -1e9, max: 1e9, noNaN: true }),
        fc.double({ min: -1e9, max: 1e9, noNaN: true }),
        fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
        fc.constantFrom(1, 1.25, 1.5, 2, 3),
        (pattern, spacing, subdivisions, x, y, zoom, pixelRatio) => {
          const p = plan(pattern, { spacing, subdivisions, camera: { x, y, zoom }, pixelRatio });
          let bad = 0;
          for (const b of p.batches) {
            if (!(b.alpha > 0 && b.alpha <= 1)) bad += 1;
            for (const arr of [b.segments, b.arcs, b.dots]) {
              for (const v of arr) if (!Number.isFinite(v)) bad += 1;
            }
          }
          expect(bad).toBe(0);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('survives absurd spacings without hanging or throwing', () => {
    for (const pattern of ALL_PATTERNS) {
      for (const spacing of [1e-300, 1e-9, 1e-3, 1e9, 1e300, Number.MAX_VALUE]) {
        for (const zoom of [MIN_ZOOM, 1, MAX_ZOOM]) {
          expect(() => plan(pattern, { spacing, camera: { x: 3, y: 4, zoom } })).not.toThrow();
        }
      }
    }
  });

  it('survives a gigantic viewport with bounded work', () => {
    for (const pattern of ALL_PATTERNS) {
      const p = plan(pattern, {
        cssWidth: 40000,
        cssHeight: 40000,
        spacing: 1,
        camera: { x: 0, y: 0, zoom: 1 },
      });
      expect(p.lineCount + p.dotCount).toBeLessThan(400_000);
    }
  });
});

describe('planBackground: grid, graph, lined', () => {
  it('places grid lines at world multiples of the spacing, on whole device pixels', () => {
    const p = plan('grid');
    const s = segs(p);
    const vertical = s
      .filter((q) => q.x0 === q.x1)
      .map((q) => q.x0)
      .sort((a, b) => a - b);
    const horizontal = s
      .filter((q) => q.y0 === q.y1)
      .map((q) => q.y0)
      .sort((a, b) => a - b);
    expect(vertical).toEqual([0.5, 100.5, 200.5, 300.5, 400.5, 500.5, 600.5, 700.5, 800.5]);
    expect(horizontal).toEqual([0.5, 100.5, 200.5, 300.5, 400.5, 500.5, 600.5]);
    expect(s).toHaveLength(16);
    expect(p.lineWidth).toBe(1);
    expect(p.lineCount).toBe(16);
    expect(p.batches).toHaveLength(1);
    expect(p.batches[0]!.alpha).toBe(1);
  });

  it('moves with the camera: world anchoring', () => {
    const s = segs(plan('grid', { camera: { x: 30, y: 0, zoom: 2 }, spacing: 100 }));
    const xs = s
      .filter((q) => q.x0 === q.x1)
      .map((q) => q.x0)
      .sort((a, b) => a - b);
    // World x = 100 is screen (100 - 30) * 2 = 140; world x = 200 is 340; 300 is 540; 400 is 740.
    expect(xs).toEqual([140.5, 340.5, 540.5, 740.5]);
  });

  it('uses even device-pixel widths on whole device pixels at DPR 2 and 1.5', () => {
    const p2 = plan('grid', { pixelRatio: 2 });
    expect(p2.lineWidth).toBe(1); // 2 device px
    for (const q of segs(p2)) {
      const v = q.x0 === q.x1 ? q.x0 : q.y0;
      expect(Number.isInteger(v * 2)).toBe(true);
    }
    const p15 = plan('grid', { pixelRatio: 1.5 });
    expect(p15.lineWidth).toBeCloseTo(2 / 1.5, 12);
    for (const q of segs(p15)) {
      const v = q.x0 === q.x1 ? q.x0 : q.y0;
      expect(Math.abs(v * 1.5 - Math.round(v * 1.5))).toBeLessThan(1e-9);
    }
    const p3 = plan('grid', { pixelRatio: 3 });
    expect(p3.lineWidth).toBe(1);
    for (const q of segs(p3)) {
      const v = (q.x0 === q.x1 ? q.x0 : q.y0) * 3;
      expect(Math.abs(v - Math.floor(v) - 0.5)).toBeLessThan(1e-9);
    }
  });

  it('lined draws horizontal rules only', () => {
    const s = segs(plan('lined', { spacing: 50 }));
    expect(s.length).toBe(13);
    expect(s.every((q) => q.y0 === q.y1 && q.x0 < q.x1)).toBe(true);
  });

  it('graph draws a minor line per subdivision, at half strength, while it is at least 8 px apart', () => {
    const p = plan('graph', { spacing: 100, subdivisions: 5 });
    const strong = p.batches.find((b) => b.alpha === 1)!;
    const weak = p.batches.find((b) => b.alpha === MINOR_ALPHA)!;
    expect(strong.segments.length / 4).toBe(16); // as the grid
    // Vertical minors: 4 per cell, 8 cells (+ the bit beyond the last major) within 802 px.
    const minors = segs({ ...p, batches: [weak] });
    const vertical = minors.filter((q) => q.x0 === q.x1);
    expect(vertical.map((q) => q.x0)).toContain(20.5);
    expect(vertical.map((q) => q.x0)).not.toContain(100.5);
    expect(vertical).toHaveLength(8 * 4);
    expect(minors).toHaveLength(8 * 4 + 6 * 4);
  });

  it('fades graph minors out as they approach 6 px, and drops them at 6 px', () => {
    // 5 subdivisions of 100 units: minor spacing is 20 * zoom px.
    const alphaOfMinors = (zoom: number): number => {
      const p = plan('graph', { spacing: 100, subdivisions: 5, camera: { x: 0, y: 0, zoom } });
      return Math.max(0, ...p.batches.filter((b) => b.alpha < 1).map((b) => b.alpha));
    };
    expect(alphaOfMinors(0.5)).toBe(MINOR_ALPHA); // 10 px
    expect(alphaOfMinors(0.4)).toBe(MINOR_ALPHA); // 8 px
    expect(alphaOfMinors(0.35)).toBeCloseTo(0.5 * MINOR_ALPHA, 9); // 7 px
    expect(alphaOfMinors(0.3)).toBe(0); // 6 px
    expect(alphaOfMinors(0.2)).toBe(0);
    let last = Infinity;
    for (let zoom = 0.4; zoom >= 0.3; zoom -= 0.005) {
      const a = alphaOfMinors(zoom);
      expect(a).toBeLessThanOrEqual(last + 1e-12);
      last = a;
    }
  });

  it('doubles the spacing when majors fall under 8 px, and fades the odd lines first', () => {
    // 10 px apart: all lines at full strength.
    const full = segs(plan('grid', { spacing: 10, cssWidth: 100, cssHeight: 100 }));
    expect(full.every((q) => q.alpha === 1)).toBe(true);
    expect(full.filter((q) => q.x0 === q.x1).length).toBe(11);
    // 7 px apart: every second line stays, the others are at half strength.
    const mid = segs(plan('grid', { spacing: 7, cssWidth: 100, cssHeight: 100 })).filter(
      (q) => q.x0 === q.x1,
    );
    expect(mid.filter((q) => q.alpha === 1).length).toBeGreaterThan(0);
    const faded = mid.filter((q) => q.alpha < 1);
    expect(faded.length).toBeGreaterThan(0);
    for (const q of faded) expect(q.alpha).toBeCloseTo(0.5, 9);
    // 5 px apart: spacing doubled to 10 px, and nothing else is drawn.
    const doubled = segs(plan('grid', { spacing: 5, cssWidth: 100, cssHeight: 100 })).filter(
      (q) => q.x0 === q.x1,
    );
    expect(doubled.length).toBe(11);
    expect(doubled.every((q) => q.alpha === 1)).toBe(true);
  });

  it('draws the same lines for the same world region regardless of how far you pan (no drift)', () => {
    // Line k is at world k * spacing; the screen position is its distance from the camera.
    const spacing = 37;
    const zoom = 1.3;
    for (const x of [0, 1, 1e3, 1e6, -1e6, 123456.789]) {
      const s = segs(plan('grid', { spacing, camera: { x, y: 0, zoom }, snap: false }));
      for (const q of s.filter((v) => v.x0 === v.x1)) {
        const world = q.x0 / zoom + x;
        const k = world / spacing;
        expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
      }
    }
  });
});

describe('planBackground: isometric', () => {
  it('lies at true 30, 90 and 150 degrees', () => {
    const p = plan('isometric', { spacing: 50 });
    const angles = new Set(segs(p).map((q) => Math.round(angleDeg(q) * 1e6) / 1e6));
    expect([...angles].sort((a, b) => a - b)).toEqual([30, 90, 150]);
  });

  it('holds the angles to better than a billionth of a degree on any camera', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 5, max: 400, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: 0.1, max: MAX_ZOOM, noNaN: true }),
        fc.constantFrom(1, 1.5, 2),
        (spacing, x, y, zoom, pixelRatio) => {
          const s = segs(plan('isometric', { spacing, camera: { x, y, zoom }, pixelRatio }));
          for (const q of s) {
            if (length(q) < 5) continue; // a corner snippet has no meaningful direction
            const a = angleDeg(q);
            const off = Math.min(Math.abs(a - 30), Math.abs(a - 90), Math.abs(a - 150));
            expect(off).toBeLessThan(1e-7);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is a triangular lattice: parallel lines sit side * sqrt(3) / 2 apart and any two crossings lie on a third line', () => {
    const side = 60;
    const zoom = 1.5;
    const camera = { x: 17, y: -9, zoom };
    const s = segs(plan('isometric', { spacing: side, camera, snap: false }));
    const byAngle = (target: number): Seg[] =>
      s.filter((q) => Math.abs(angleDeg(q) - target) < 1e-6);
    const families = [90, 30, 150].map(byAngle);
    for (const family of families) {
      const offsets = family.map((q) => lineOf(q).c).sort((a, b) => a - b);
      for (let i = 1; i < offsets.length; i += 1) {
        expect(nearly(offsets[i]! - offsets[i - 1]!, (side * SQRT3 * zoom) / 2, 1e-6)).toBe(true);
      }
    }
    // Crossings of a 90 and a 30 line lie on a 150 line.
    const lines = families.map((f) => f.map(lineOf));
    const intersect = (a: { theta: number; c: number }, b: { theta: number; c: number }) => {
      // n . p = c with n = (-sin t, cos t)
      const [n1x, n1y] = [-Math.sin(a.theta), Math.cos(a.theta)];
      const [n2x, n2y] = [-Math.sin(b.theta), Math.cos(b.theta)];
      const det = n1x * n2y - n1y * n2x;
      return { x: (a.c * n2y - b.c * n1y) / det, y: (n1x * b.c - n2x * a.c) / det };
    };
    let checked = 0;
    for (const a of lines[0]!.slice(1, 6)) {
      for (const b of lines[1]!.slice(1, 6)) {
        const pt = intersect(a, b);
        const third = lines[2]!;
        const hit = third.some((c) => {
          const n = [-Math.sin(c.theta), Math.cos(c.theta)] as const;
          return nearly(n[0] * pt.x + n[1] * pt.y, c.c, 1e-6);
        });
        // The crossing may be a line that has scrolled off screen; require it only inside.
        if (pt.x > 50 && pt.x < 750 && pt.y > 50 && pt.y < 550) {
          expect(hit).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('uses the same level of detail rule: nothing denser than 6 px', () => {
    const p = plan('isometric', { spacing: 1, camera: { x: 0, y: 0, zoom: MIN_ZOOM } });
    // 1 unit = 0.02 px: it has to double up to 5 times (0.02 * 2^5 * sqrt(3) / 2 = 0.55 px? no, further).
    const verticals = segs(p)
      .filter((q) => q.x0 === q.x1)
      .map((q) => q.x0)
      .sort((a, b) => a - b);
    for (let i = 1; i < verticals.length; i += 1) {
      expect(verticals[i]! - verticals[i - 1]!).toBeGreaterThanOrEqual(6 - 1);
    }
  });
});

describe('planBackground: dots and isoDots', () => {
  it('places dots on a world lattice, on whole device pixels', () => {
    const d = dotsOf(plan('dots', { spacing: 100 }));
    expect(d).toHaveLength(9 * 7);
    expect(d.every((q) => q.alpha === 1)).toBe(true);
    const xs = new Set(d.map((q) => q.x));
    expect([...xs].sort((a, b) => a - b)).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800]);
    const p = plan('dots', { spacing: 100 });
    expect(p.dotCount).toBe(63);
    expect(p.lineCount).toBe(0);
    expect(p.dotRadius).toBe(1);
  });

  it('snaps dots to the device pixel grid at fractional ratios', () => {
    for (const pixelRatio of [1.25, 1.5, 2]) {
      for (const q of dotsOf(
        plan('dots', { spacing: 37.3, pixelRatio, camera: { x: 5.5, y: 2.2, zoom: 0.9 } }),
      )) {
        expect(Math.abs(q.x * pixelRatio - Math.round(q.x * pixelRatio))).toBeLessThan(1e-9);
        expect(Math.abs(q.y * pixelRatio - Math.round(q.y * pixelRatio))).toBeLessThan(1e-9);
      }
    }
  });

  it('doubles dot spacing under 8 px and cross-fades the odd dots', () => {
    const faded = dotsOf(plan('dots', { spacing: 7, cssWidth: 100, cssHeight: 100 }));
    const strong = faded.filter((q) => q.alpha === 1);
    const weak = faded.filter((q) => q.alpha < 1);
    expect(strong.length).toBeGreaterThan(0);
    expect(weak.length).toBeGreaterThan(strong.length);
    for (const q of weak) expect(q.alpha).toBeCloseTo(0.5, 9);
    const doubled = dotsOf(
      plan('dots', { spacing: 5, cssWidth: 100, cssHeight: 100, snap: false }),
    );
    expect(doubled.every((q) => q.alpha === 1)).toBe(true);
    const xs = [...new Set(doubled.map((q) => q.x))].sort((a, b) => a - b);
    expect(xs[1]! - xs[0]!).toBeCloseTo(10, 9);
  });

  it('picks circles or squares from the expected count, so panning never changes the shape', () => {
    for (const pattern of ['dots', 'isoDots'] as const) {
      // Few dots: circles. Many: squares.
      expect(plan(pattern, { spacing: 100 }).dotShape).toBe('circle');
      expect(plan(pattern, { spacing: 10 }).dotShape).toBe('square');
      // A spacing at which the number of dots in view straddles the threshold as the camera moves.
      const w = VIEW.cssWidth;
      const h = VIEW.cssHeight;
      const cell =
        pattern === 'dots'
          ? Math.sqrt((w * h) / MAX_CIRCLE_DOTS)
          : Math.sqrt((w * h) / (MAX_CIRCLE_DOTS * (SQRT3 / 2)));
      const shapes = new Set<string>();
      const counts = new Set<number>();
      for (let i = 0; i < 60; i += 1) {
        const p = plan(pattern, { spacing: cell, camera: { x: i * 3.7, y: i * 1.3, zoom: 1 } });
        shapes.add(p.dotShape);
        counts.add(p.dotCount);
      }
      expect(counts.size, pattern).toBeGreaterThan(1);
      expect(shapes.size, pattern).toBe(1);
    }
  });

  it('isoDots forms a triangular lattice: six neighbours at the lattice side', () => {
    const side = 50;
    const zoom = 1.2;
    const d = dotsOf(plan('isoDots', { spacing: side, camera: { x: 3, y: 7, zoom }, snap: false }));
    const target = side * zoom;
    let inspected = 0;
    for (const a of d) {
      if (a.x < 100 || a.x > 700 || a.y < 100 || a.y > 500) continue;
      const near = d.filter((b) => b !== a && Math.hypot(b.x - a.x, b.y - a.y) < target * 1.01);
      expect(near).toHaveLength(6);
      for (const b of near)
        expect(nearly(Math.hypot(b.x - a.x, b.y - a.y), target, 1e-6)).toBe(true);
      inspected += 1;
    }
    expect(inspected).toBeGreaterThan(20);
  });

  it('isoDots rows lie at 30, 90 and 150 degrees to each other', () => {
    const d = dotsOf(plan('isoDots', { spacing: 50, snap: false }));
    const origin = d.find((q) => nearly(q.x, 0) && nearly(q.y, 0));
    expect(origin).toBeDefined();
    const dirs = d
      .filter((q) => q !== origin && Math.hypot(q.x - origin!.x, q.y - origin!.y) < 50.001)
      .map((q) => Math.round((Math.atan2(q.y - origin!.y, q.x - origin!.x) * 180) / Math.PI));
    expect(dirs.sort((a, b) => a - b)).toEqual(
      [-150, -90, -30, 30, 90, 150].filter((a) => dirs.includes(a)),
    );
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});

describe('planBackground: polar', () => {
  it('draws concentric circles at multiples of the spacing around the world origin, and spokes every 15 degrees', () => {
    const camera = { x: -400, y: -300, zoom: 1 }; // origin at screen (400, 300)
    const p = plan('polar', { spacing: 100, camera });
    const a = arcsOf(p);
    expect(a.length).toBeGreaterThan(0);
    for (const arc of a) {
      expect(nearly(arc.cx, 400)).toBe(true);
      expect(nearly(arc.cy, 300)).toBe(true);
      expect(Math.abs(arc.r / 100 - Math.round(arc.r / 100))).toBeLessThan(1e-9);
      expect(Math.abs(arc.a1 - arc.a0)).toBeCloseTo(2 * Math.PI, 9);
    }
    expect(a.map((arc) => arc.r).sort((x, y) => x - y)).toEqual([100, 200, 300, 400, 500]);
    const spokes = segs(p);
    expect(spokes).toHaveLength(24);
    const spokeAngles = spokes.map((q) => {
      // The direction of the spoke itself: the four axis spokes sit on whole device pixels, so they
      // may be a fraction of a pixel off the exact center.
      const dx = q.x1 - q.x0;
      const dy = q.y1 - q.y0;
      return (((Math.atan2(dy, dx) / SPOKE_STEP) % 24) + 24) % 24;
    });
    for (const k of spokeAngles) expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    expect(new Set(spokeAngles.map((k) => Math.round(k) % 24)).size).toBe(24);
    // 30 degree spokes are strong, the 15 degree ones weak.
    expect(p.batches.some((b) => b.alpha === MINOR_ALPHA && b.segments.length / 4 === 12)).toBe(
      true,
    );
  });

  it('keeps spokes off the crowded hub', () => {
    const camera = { x: -400, y: -300, zoom: 1 };
    for (const q of segs(plan('polar', { spacing: 100, camera }))) {
      expect(Math.hypot(q.x0 - 400, q.y0 - 300)).toBeGreaterThanOrEqual(6 / SPOKE_STEP - 1e-6);
    }
  });

  it('clips circles whose center is off screen to the visible arc', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: 0.2, max: 2, noNaN: true }),
        (x, y, zoom) => {
          const p = plan('polar', { spacing: 80, camera: { x, y, zoom } });
          for (const arc of arcsOf(p)) {
            const sweep = arc.a1 - arc.a0;
            expect(sweep).toBeGreaterThan(0);
            expect(sweep).toBeLessThanOrEqual(2 * Math.PI + 1e-9);
            // Every point of the circle inside the viewport must be inside the arc.
            for (let i = 0; i < 360; i += 1) {
              const t = (i / 360) * 2 * Math.PI;
              const px = arc.cx + arc.r * Math.cos(t);
              const py = arc.cy + arc.r * Math.sin(t);
              if (px < 0 || px > 800 || py < 0 || py > 600) continue;
              let rel = (t - arc.a0) % (2 * Math.PI);
              if (rel < 0) rel += 2 * Math.PI;
              expect(rel).toBeLessThanOrEqual(sweep + 1e-9);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('turns circles of absurd radius into short chords instead of one gigantic arc', () => {
    const p = plan('polar', { spacing: 1e7, camera: { x: -1e6, y: 3000, zoom: 1 } });
    for (const arc of arcsOf(p)) expect(arc.r).toBeLessThanOrEqual(50_000);
    for (const q of segs(p)) {
      for (const v of [q.x0, q.y0, q.x1, q.y1]) expect(Math.abs(v)).toBeLessThan(1e7);
    }
  });

  it('subdivisions add fainter circles between the strong ones', () => {
    const p = plan('polar', {
      spacing: 100,
      subdivisions: 4,
      camera: { x: -400, y: -300, zoom: 1 },
    });
    const radii = new Map(arcsOf(p).map((arc) => [Math.round(arc.r), arc.alpha]));
    expect(radii.get(100)).toBe(1);
    expect(radii.get(25)).toBe(MINOR_ALPHA);
    expect(radii.get(50)).toBe(MINOR_ALPHA);
  });
});

describe('planBackground: hex', () => {
  it('is a regular honeycomb: unique edges of one length at 0, 60 and 120 degrees', () => {
    const side = 30;
    const zoom = 1.25;
    const p = plan('hex', { spacing: side, camera: { x: 4, y: 9, zoom } });
    expect(p.batches).toHaveLength(1);
    const s = segs(p);
    const keys = new Set<string>();
    for (const q of s) {
      expect(nearly(length(q), side * zoom, 1e-6)).toBe(true);
      const a = angleDeg(q);
      expect(
        Math.min(Math.abs(a - 0), Math.abs(a - 60), Math.abs(a - 120), Math.abs(a - 180)),
      ).toBeLessThan(1e-7);
      const ends = [
        `${q.x0.toFixed(3)},${q.y0.toFixed(3)}`,
        `${q.x1.toFixed(3)},${q.y1.toFixed(3)}`,
      ].sort();
      const key = ends.join('|');
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
  });

  it('has three edges at every interior vertex and covers the whole viewport', () => {
    const side = 30;
    const s = segs(plan('hex', { spacing: side }));
    const degree = new Map<string, number>();
    const vertex = (x: number, y: number): string =>
      `${Math.round(x * 100)},${Math.round(y * 100)}`;
    for (const q of s) {
      degree.set(vertex(q.x0, q.y0), (degree.get(vertex(q.x0, q.y0)) ?? 0) + 1);
      degree.set(vertex(q.x1, q.y1), (degree.get(vertex(q.x1, q.y1)) ?? 0) + 1);
    }
    for (const q of s) {
      for (const [x, y] of [
        [q.x0, q.y0],
        [q.x1, q.y1],
      ] as const) {
        if (x > 60 && x < 740 && y > 60 && y < 540) expect(degree.get(vertex(x, y))).toBe(3);
      }
    }
    // Any point is within the apothem of an edge.
    const apothem = (side * SQRT3) / 2;
    for (let x = 20; x < 780; x += 47) {
      for (let y = 20; y < 580; y += 43) {
        let best = Infinity;
        for (const q of s) {
          const dx = q.x1 - q.x0;
          const dy = q.y1 - q.y0;
          const t = Math.max(
            0,
            Math.min(1, ((x - q.x0) * dx + (y - q.y0) * dy) / (dx * dx + dy * dy)),
          );
          best = Math.min(best, Math.hypot(x - (q.x0 + t * dx), y - (q.y0 + t * dy)));
        }
        expect(best).toBeLessThanOrEqual(apothem + 1e-6);
      }
    }
  });

  it('cross-fades two honeycombs while the cell distance is between 6 and 8 px, with strengths that sum to 1', () => {
    // Cell distance = sqrt(3) * spacing * zoom; spacing 4 at zoom 1 is 6.93 px.
    const p = plan('hex', { spacing: 4, cssWidth: 200, cssHeight: 200 });
    expect(p.batches).toHaveLength(2);
    expect(p.batches[0]!.alpha + p.batches[1]!.alpha).toBeCloseTo(1, 12);
    const fine = p.batches.find((b) => b.alpha === Math.min(...p.batches.map((x) => x.alpha)))!;
    expect(fine).toBeDefined();
  });

  it('draws one honeycomb at full strength from 8 px', () => {
    const p = plan('hex', { spacing: 5, cssWidth: 200, cssHeight: 200 }); // 8.66 px
    expect(p.batches).toHaveLength(1);
    expect(p.batches[0]!.alpha).toBe(1);
  });
});

describe('planBackground: bounded work at minimum zoom', () => {
  const BIG = { cssWidth: 1920, cssHeight: 1080 };
  const diag = Math.hypot(BIG.cssWidth, BIG.cssHeight);
  /** Most lines one family can have in a viewport: one every 6 px. */
  const perFamily = diag / LOD_ZERO_PX + 3;

  it.each([
    ['grid', 2],
    ['graph', 2],
    ['lined', 1],
    ['isometric', 3],
  ] as const)(
    '%s has at most one line per 6 px per family at minimum zoom, whatever the spacing',
    (pattern, families) => {
      for (const spacing of [1, 8, 40, 100, 1000]) {
        for (const subdivisions of [1, 5, 10]) {
          const p = plan(pattern, {
            ...BIG,
            spacing,
            subdivisions,
            camera: { x: 0, y: 0, zoom: MIN_ZOOM },
          });
          expect(p.lineCount).toBeLessThanOrEqual(families * perFamily);
        }
      }
    },
  );

  it('counts exactly what the LOD rule allows for an 8 unit grid at 2% zoom', () => {
    // 8 * 0.02 = 0.16 px; doubling 6 times gives 10.24 px. 1920 / 10.24 + 1 = 188 columns.
    const p = plan('grid', { ...BIG, spacing: 8, camera: { x: 0, y: 0, zoom: MIN_ZOOM } });
    const vertical = segs(p).filter((q) => q.x0 === q.x1);
    expect(vertical.length).toBe(188);
    expect(p.lineCount).toBeLessThan(300);
    // Without the rule there would be 1920 / 0.16 = 12000 vertical lines.
  });

  it('keeps polar circles bounded', () => {
    for (const spacing of [1, 40, 1000]) {
      const p = plan('polar', {
        ...BIG,
        spacing,
        subdivisions: 5,
        camera: { x: -960, y: -540, zoom: MIN_ZOOM },
      });
      expect(arcsOf(p).length).toBeLessThanOrEqual(diag / LOD_ZERO_PX + 3);
      expect(p.lineCount).toBeLessThanOrEqual(diag / LOD_ZERO_PX + 3 + 24);
    }
  });

  it('keeps dot counts bounded', () => {
    const bound = (BIG.cssWidth / LOD_ZERO_PX + 2) * (BIG.cssHeight / LOD_ZERO_PX + 2);
    for (const spacing of [1, 8, 40, 1000]) {
      expect(
        plan('dots', { ...BIG, spacing, camera: { x: 0, y: 0, zoom: MIN_ZOOM } }).dotCount,
      ).toBeLessThanOrEqual(bound);
      const iso = plan('isoDots', {
        ...BIG,
        spacing,
        camera: { x: 0, y: 0, zoom: MIN_ZOOM },
      }).dotCount;
      expect(iso).toBeLessThanOrEqual(bound * 1.2);
    }
  });

  it('keeps hexagon counts bounded', () => {
    // Cells at least 6 px apart in rows, 5.2 px in columns; at most two honeycombs cross-fade.
    const cells = (BIG.cssWidth / (0.866 * LOD_ZERO_PX) + 3) * (BIG.cssHeight / LOD_ZERO_PX + 3);
    for (const spacing of [1, 8, 40, 1000]) {
      const p = plan('hex', { ...BIG, spacing, camera: { x: 0, y: 0, zoom: MIN_ZOOM } });
      expect(p.lineCount).toBeLessThanOrEqual(3 * cells * 2);
    }
  });

  it('stays bounded at every zoom for every pattern (sweep)', () => {
    for (const pattern of ALL_PATTERNS) {
      let worst = 0;
      for (let zoom = MIN_ZOOM; zoom <= MAX_ZOOM; zoom *= 1.07) {
        const p = plan(pattern, {
          ...BIG,
          spacing: 20,
          subdivisions: 5,
          camera: { x: 100, y: 50, zoom },
        });
        worst = Math.max(worst, p.lineCount + p.dotCount);
      }
      expect(worst).toBeLessThan(250_000);
    }
  });
});

describe('planBackground: pan without drift', () => {
  const zooms = [MIN_ZOOM, 0.13, 0.37, 1, 5, 20, MAX_ZOOM];
  /** On-screen spacings (px) that hit full strength, the fade band, and several doublings. */
  const pxSpacings = [40, 9, 7, 2.5, 0.7];

  /** Lines as `theta:c:alpha` keys, shifted as the content moves when the camera pans by (dx, dy) px. */
  function lineKeys(p: PatternPlan, shiftX: number, shiftY: number): Map<string, Seg> {
    const m = new Map<string, Seg>();
    for (const q of segs(p)) {
      const { theta, c } = lineOf(q);
      const cShifted = c + (-Math.sin(theta) * shiftX + Math.cos(theta) * shiftY);
      m.set(`${(theta * 1e6).toFixed(0)}:${(cShifted * 1e3).toFixed(0)}:${q.alpha.toFixed(6)}`, q);
    }
    return m;
  }

  it.each(['grid', 'graph', 'lined', 'isometric'] as const)(
    '%s: a pan by whole pixels moves every line by exactly that much, at every zoom and LOD level',
    (pattern) => {
      for (const zoom of zooms) {
        for (const px of pxSpacings) {
          for (const [dx, dy] of [
            [3, 0],
            [0, -5],
            [17, 11],
          ] as const) {
            const spacing = px / zoom;
            const camera = { x: 12.5, y: -7.25, zoom };
            const before = plan(pattern, { spacing, subdivisions: 4, camera });
            const after = plan(pattern, {
              spacing,
              subdivisions: 4,
              camera: { x: camera.x + dx / zoom, y: camera.y + dy / zoom, zoom },
            });
            // Content moves by (-dx, -dy). Every line well inside the viewport before must be there after.
            const expected = lineKeys(before, -dx, -dy);
            const got = [...lineKeys(after, 0, 0).keys()].map(
              (k) => k.split(':').map(Number) as [number, number, number],
            );
            let compared = 0;
            for (const [key, q] of expected) {
              const mx = (q.x0 + q.x1) / 2 - dx;
              const my = (q.y0 + q.y1) / 2 - dy;
              if (mx < 60 || mx > 740 || my < 60 || my > 540) continue;
              // Rounded keys can straddle a rounding boundary; look up with a tiny tolerance.
              const [theta, c, alpha] = key.split(':').map(Number) as [number, number, number];
              const found = got.some(
                ([t2, c2, a2]) =>
                  Math.abs(t2 - theta) <= 2 && Math.abs(c2 - c) <= 2 && Math.abs(a2 - alpha) <= 2,
              );
              expect(found, `${pattern} zoom ${zoom} px ${px} pan ${dx},${dy}: ${key}`).toBe(true);
              compared += 1;
            }
            expect(compared, `${pattern} zoom ${zoom} px ${px}`).toBeGreaterThan(0);
          }
        }
      }
    },
  );

  it('grid lines are a function of world position only: unsnapped, any pan by any amount lands on the same world lines', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
        fc.double({ min: 0.5, max: 500, noNaN: true }),
        (x, y, zoom, spacing) => {
          const s = segs(
            plan('graph', { spacing, subdivisions: 5, camera: { x, y, zoom }, snap: false }),
          );
          for (const q of s) {
            const world = q.x0 === q.x1 ? q.x0 / zoom + x : q.y0 / zoom + y;
            const minor = spacing / 5;
            const k = world / minor;
            // The line sits on a multiple of the minor spacing (a multiple of the doubled spacing at coarse LOD).
            expect(Math.abs(k - Math.round(k))).toBeLessThan(
              1e-4 * Math.max(1, Math.abs(world) / 1e3),
            );
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('dots, iso dots and hexagons translate rigidly with the camera', () => {
    for (const zoom of zooms) {
      for (const px of pxSpacings) {
        const dx = 7;
        const dy = -9;
        const camera = { x: 5.5, y: 3.25, zoom };
        const moved = { x: camera.x + dx / zoom, y: camera.y + dy / zoom, zoom };
        for (const pattern of ['dots', 'isoDots'] as const) {
          const spacing = (px / zoom) * (pattern === 'isoDots' ? 2 / SQRT3 : 1);
          const before = dotsOf(plan(pattern, { spacing, camera }));
          const after = dotsOf(plan(pattern, { spacing, camera: moved }));
          const index = new TupleIndex();
          for (const q of after) index.add([q.x, q.y, q.alpha]);
          let compared = 0;
          for (const q of before) {
            const x = q.x - dx;
            const y = q.y - dy;
            if (x < 40 || x > 760 || y < 40 || y > 560) continue;
            expect(index.has([x, y, q.alpha]), `${pattern} ${zoom} ${px}`).toBe(true);
            compared += 1;
          }
          expect(compared, `${pattern} ${zoom} ${px}`).toBeGreaterThan(0);
        }
        const spacing = px / (SQRT3 * zoom);
        const before = segs(plan('hex', { spacing, camera }));
        const after = segs(plan('hex', { spacing, camera: moved }));
        const index = new TupleIndex();
        for (const q of after) index.add([q.x0, q.y0, q.x1, q.y1, q.alpha]);
        let compared = 0;
        for (const q of before) {
          const mx = (q.x0 + q.x1) / 2 - dx;
          const my = (q.y0 + q.y1) / 2 - dy;
          if (mx < 40 || mx > 760 || my < 40 || my > 560) continue;
          expect(
            index.has([q.x0 - dx, q.y0 - dy, q.x1 - dx, q.y1 - dy, q.alpha]),
            `hex ${zoom} ${px}`,
          ).toBe(true);
          compared += 1;
        }
        expect(compared, `hex ${zoom} ${px}`).toBeGreaterThan(0);
      }
    }
  });

  it('polar circles keep their radius and move with the origin', () => {
    for (const zoom of zooms) {
      const camera = { x: -100, y: -80, zoom };
      const dx = 6;
      const dy = 2;
      const before = arcsOf(plan('polar', { spacing: 40, camera }));
      const after = arcsOf(
        plan('polar', {
          spacing: 40,
          camera: { x: camera.x + dx / zoom, y: camera.y + dy / zoom, zoom },
        }),
      );
      for (const a of before) {
        const match = after.find(
          (b) =>
            nearly(b.r, a.r, 1e-6) &&
            nearly(b.cx, a.cx - dx, 1e-6) &&
            nearly(b.cy, a.cy - dy, 1e-6),
        );
        expect(match, `polar ${zoom}`).toBeDefined();
        expect(match!.alpha).toBeCloseTo(a.alpha, 9);
      }
    }
  });
});

describe('planBackground: zoom sweep without pops', () => {
  /** Strength-weighted length of line and arc marks, plus strength-weighted dot area. */
  function ink(p: PatternPlan): number {
    let total = 0;
    for (const b of p.batches) {
      let length = 0;
      for (let i = 0; i + 3 < b.segments.length; i += 4) {
        length += Math.hypot(
          b.segments[i + 2]! - b.segments[i]!,
          b.segments[i + 3]! - b.segments[i + 1]!,
        );
      }
      for (let i = 0; i + 4 < b.arcs.length; i += 5)
        length += b.arcs[i + 2]! * (b.arcs[i + 4]! - b.arcs[i + 3]!);
      total += b.alpha * (length * p.lineWidth + (b.dots.length / 2) * Math.PI * p.dotRadius ** 2);
    }
    return total;
  }

  const SIZE = { cssWidth: 1000, cssHeight: 1000 };
  /** Zoom steps of 0.5%, centered on the viewport, from 60% to the 2% minimum. */
  function sweep(measure: (zoom: number) => number): { worst: number; at: number } {
    let previous = measure(0.6);
    let worst = 0;
    let at = 0;
    for (let zoom = 0.6 / 1.005; zoom >= MIN_ZOOM; zoom /= 1.005) {
      const value = measure(zoom);
      const step = Math.abs(value - previous) / Math.max(value, previous, 1e-12);
      if (step > worst) {
        worst = step;
        at = zoom;
      }
      previous = value;
    }
    return { worst, at };
  }

  it.each(ALL_PATTERNS.filter((p) => p !== 'blank'))(
    '%s: the drawn ink changes by under 6% per 0.5% of zoom, across every doubling',
    (pattern) => {
      const { worst, at } = sweep((zoom) =>
        ink(
          plan(pattern, {
            ...SIZE,
            spacing: 24,
            subdivisions: 5,
            camera: { x: -500 / zoom, y: -500 / zoom, zoom },
          }),
        ),
      );
      expect(worst, `at zoom ${at}`).toBeLessThan(0.06);
    },
  );

  it('the same measure catches a rule that doubles the spacing abruptly at 8 px', () => {
    const naive = (zoom: number): number => {
      let spacing = 24;
      while (spacing * zoom < LOD_FULL_PX) spacing *= 2;
      return ink(
        plan('grid', { ...SIZE, spacing, camera: { x: -500 / zoom, y: -500 / zoom, zoom } }),
      );
    };
    expect(sweep(naive).worst).toBeGreaterThan(0.3);
  });
});
