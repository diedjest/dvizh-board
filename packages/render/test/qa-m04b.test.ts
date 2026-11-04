/**
 * QA adversarial tests for M04b (page backgrounds, level of detail, theme resolution). These
 * check independent facts (closed forms, WCAG, invariants), not the planner's own reasoning.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { THEME_NAMES, THEMES, type PageBackground } from '@dvizh/schema';
import {
  LOD_ZERO_PX,
  MAX_ZOOM,
  MIN_ZOOM,
  MIN_INK_CONTRAST,
  contrastRatio,
  ladderRungs,
  lodAlpha,
  planBackground,
  resolveColor,
  resolvePageTheme,
  type PatternName,
  type PatternPlan,
  type PlanInput,
} from '../src/index';

const PATTERNS: PatternName[] = [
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
const SQRT3 = Math.sqrt(3);

function allNumbers(p: PatternPlan): number[] {
  const out: number[] = [];
  for (const b of p.batches) {
    out.push(b.alpha);
    for (const v of b.segments) out.push(v);
    for (const v of b.arcs) out.push(v);
    for (const v of b.dots) out.push(v);
  }
  return out;
}

function planOf(pattern: PatternName, over: Partial<PlanInput> = {}): PatternPlan {
  return planBackground({
    pattern,
    spacing: 24,
    subdivisions: 5,
    cssWidth: 640,
    cssHeight: 400,
    pixelRatio: 1,
    camera: { x: 0, y: 0, zoom: 1 },
    ...over,
  });
}

describe('QA: planBackground survives hostile numbers', () => {
  it('never throws and never emits a non-finite coordinate for any pattern', () => {
    // Zooms inside the camera clamp, plus degenerate ones; cameras up to 1e12 world units.
    const zooms = [MIN_ZOOM, 1, MAX_ZOOM, 0, -1, Number.NaN, Infinity, 1e-300];
    const cams = [0, 1e9, -1e9, 1e12, Number.NaN];
    const spacings = [1e-9, 0.001, 24, 1e6, 1e300];
    const bad: string[] = [];
    for (const pattern of PATTERNS) {
      for (const zoom of zooms) {
        for (const x of cams) {
          for (const spacing of spacings) {
            const started = performance.now();
            const p = planOf(pattern, { spacing, camera: { x, y: -x, zoom } });
            const elapsed = performance.now() - started;
            const label = `${pattern} zoom ${zoom} x ${x} spacing ${spacing}`;
            if (allNumbers(p).some((v) => !Number.isFinite(v))) bad.push(`${label}: non-finite`);
            if (p.lineCount + p.dotCount >= 400_000) bad.push(`${label}: ${p.lineCount} marks`);
            if (elapsed > 500) bad.push(`${label}: ${elapsed.toFixed(0)} ms`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it('fast-check: any camera, size, ratio and spacing gives finite, bounded, in-viewport marks', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PATTERNS),
        fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
        fc.double({ min: -1e7, max: 1e7, noNaN: true }),
        fc.double({ min: -1e7, max: 1e7, noNaN: true }),
        fc.double({ min: 1e-3, max: 1e5, noNaN: true }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 2400 }),
        fc.integer({ min: 1, max: 1400 }),
        fc.constantFrom(1, 1.25, 1.5, 2, 3),
        (pattern, zoom, x, y, spacing, subdivisions, w, h, ratio) => {
          const p = planBackground({
            pattern,
            spacing,
            subdivisions,
            cssWidth: w,
            cssHeight: h,
            pixelRatio: ratio,
            camera: { x, y, zoom },
          });
          for (const v of allNumbers(p)) if (!Number.isFinite(v)) return false;
          for (const b of p.batches) {
            if (!(b.alpha > 0 && b.alpha <= 1)) return false;
            for (let i = 0; i < b.dots.length; i += 2) {
              if (b.dots[i]! < -3 || b.dots[i]! > w + 3) return false;
              if (b.dots[i + 1]! < -3 || b.dots[i + 1]! > h + 3) return false;
            }
          }
          // Bound proportional to the viewport: every mark class is at least 6 px apart.
          const area = (w + 4) * (h + 4);
          const marks = p.lineCount + p.dotCount;
          return marks <= area / 4 + 4000;
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe('QA: isometric geometry against closed forms', () => {
  it('parallel neighbours lie side * sqrt(3) / 2 apart and directions are 30, 90, 150 degrees', () => {
    const spacing = 40;
    const zoom = 1.5;
    const p = planOf('isometric', { spacing, subdivisions: 1, camera: { x: 3.3, y: -7.1, zoom } });
    const byAngle = new Map<number, number[]>();
    for (const b of p.batches) {
      for (let i = 0; i < b.segments.length; i += 4) {
        const dx = b.segments[i + 2]! - b.segments[i]!;
        const dy = b.segments[i + 3]! - b.segments[i + 1]!;
        const len = Math.hypot(dx, dy);
        if (len < 20) continue;
        let a = (Math.atan2(dy, dx) * 180) / Math.PI;
        a = ((a % 180) + 180) % 180;
        const key = Math.round(a * 1e6) / 1e6;
        let nx = -dy / len;
        let ny = dx / len;
        if (nx < 0 || (nx === 0 && ny < 0)) {
          nx = -nx;
          ny = -ny;
        }
        const off = nx * b.segments[i]! + ny * b.segments[i + 1]!;
        byAngle.set(key, [...(byAngle.get(key) ?? []), off]);
      }
    }
    expect([...byAngle.keys()].sort((a, b) => a - b)).toEqual([30, 90, 150]);
    for (const offsets of byAngle.values()) {
      const sorted = [...new Set(offsets.map((v) => Math.round(v * 1e6) / 1e6))].sort(
        (a, b) => a - b,
      );
      expect(sorted.length).toBeGreaterThan(5);
      for (let i = 1; i < sorted.length; i += 1) {
        // Device-pixel snapping only touches vertical lines (by at most one device pixel).
        expect(Math.abs(sorted[i]! - sorted[i - 1]! - (spacing * SQRT3 * zoom) / 2)).toBeLessThan(
          1.01,
        );
      }
    }
  });

  it('unsnapped, line offsets of all three families are whole multiples of side * sqrt(3) / 2', () => {
    const camX = 11.5;
    const camY = 4.25;
    const p = planOf('isometric', {
      spacing: 50,
      subdivisions: 1,
      snap: false,
      camera: { x: camX, y: camY, zoom: 1 },
    });
    const fams = new Map<string, number[]>();
    for (const b of p.batches) {
      for (let i = 0; i < b.segments.length; i += 4) {
        const dx = b.segments[i + 2]! - b.segments[i]!;
        const dy = b.segments[i + 3]! - b.segments[i + 1]!;
        const len = Math.hypot(dx, dy);
        if (len < 20) continue;
        let nx = -dy / len;
        let ny = dx / len;
        if (ny < -1e-9 || (Math.abs(ny) <= 1e-9 && nx < 0)) {
          nx = -nx;
          ny = -ny;
        }
        const c = nx * (b.segments[i]! + camX) + ny * (b.segments[i + 1]! + camY);
        const key = ((Math.atan2(ny, nx) * 180) / Math.PI).toFixed(3);
        fams.set(key, [...(fams.get(key) ?? []), c]);
      }
    }
    expect([...fams.keys()].sort()).toEqual(['0.000', '120.000', '60.000']);
    const h = (50 * SQRT3) / 2;
    for (const offsets of fams.values()) {
      for (const c of offsets) {
        const ratio = c / h;
        expect(Math.abs(ratio - Math.round(ratio))).toBeLessThan(1e-6);
      }
    }
  });
});

describe('QA: level of detail boundaries', () => {
  it('lodAlpha is exactly 0 at 6 px, exactly 1 at 8 px, and ordered between', () => {
    expect(lodAlpha(LOD_ZERO_PX)).toBe(0);
    expect(lodAlpha(8)).toBe(1);
    expect(lodAlpha(7.999999)).toBeLessThan(1);
    expect(lodAlpha(6.000001)).toBeGreaterThan(0);
    expect(lodAlpha(Number.NaN)).toBe(0);
    expect(lodAlpha(-5)).toBe(0);
    expect(lodAlpha(Infinity)).toBe(1);
  });

  it('a grid at exactly 8 px has no fade, at 7.99 px has fading odd lines', () => {
    const eight = planOf('grid', { spacing: 8, camera: { x: 0, y: 0, zoom: 1 } });
    expect(eight.batches.map((b) => b.alpha)).toEqual([1]);
    const under = planOf('grid', { spacing: 7.99, camera: { x: 0, y: 0, zoom: 1 } });
    expect(under.batches.length).toBe(2);
    expect(under.batches[1]!.alpha).toBeLessThan(1);
  });

  it('graph minors are not drawn while minor spacing is 6 px or less', () => {
    const n = 5;
    const p = planOf('graph', {
      spacing: 5.9 * n,
      subdivisions: n,
      camera: { x: 0, y: 0, zoom: 1 },
    });
    expect(p.batches.find((b) => b.alpha === 0.5)).toBeUndefined();
    const q = planOf('graph', { spacing: 9 * n, subdivisions: n, camera: { x: 0, y: 0, zoom: 1 } });
    expect(q.batches.find((b) => b.alpha === 0.5)).toBeDefined();
  });

  it('ladderRungs lines are whole multiples of the (sub)spacing, inside the range, unique', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: 1, max: 1e4, noNaN: true }),
        fc.double({ min: 0.01, max: 500, noNaN: true }),
        fc.integer({ min: 1, max: 10 }),
        fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
        (lo, width, d, n, zoom) => {
          const r = ladderRungs(lo, lo + width, d, n, zoom);
          const all = [...r.full, ...r.fade, ...r.minor];
          for (const v of all) {
            const q = v / (d / n);
            if (Math.abs(q - Math.round(q)) > 1e-6 * Math.max(1, Math.abs(q))) return false;
            if (v < lo - 1e-9 || v > lo + width + 1e-9) return false;
          }
          return new Set(all).size === all.length;
        },
      ),
      { numRuns: 600 },
    );
  });
});

describe('QA: themes and default ink', () => {
  const hex = fc
    .tuple(
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
    )
    .map(
      ([r, g, b, a]): `#${string}` =>
        `#${[r, g, b, a].map((v) => v.toString(16).padStart(2, '0')).join('')}`,
    );

  it('default ink keeps WCAG AA contrast on any paper override, in any theme', () => {
    fc.assert(
      fc.property(fc.constantFrom(...THEME_NAMES), hex, (theme, paper) => {
        const t = resolvePageTheme({
          theme,
          colorOverride: { rgba: paper },
          patternColorOverride: null,
        });
        const ink = resolveColor({ token: 'ink.default' }, t);
        return contrastRatio(ink, t.background.paper) >= MIN_INK_CONTRAST;
      }),
      { numRuns: 1500 },
    );
  });

  // Worst case found by scan: pure red paper (#D70000) derives a pattern at about 1.147:1, i.e. faint.
  it('a derived pattern color is distinguishable from the paper', () => {
    fc.assert(
      fc.property(fc.constantFrom(...THEME_NAMES), hex, (theme, paper) => {
        const t = resolvePageTheme({
          theme,
          colorOverride: { rgba: paper },
          patternColorOverride: null,
        });
        return contrastRatio(t.background.pattern, t.background.paper) > 1.1;
      }),
      { numRuns: 1500 },
    );
  });

  it('shipped themes: ink reads on the paper, pattern is fainter than ink but not invisible', () => {
    for (const name of THEME_NAMES) {
      const t = THEMES[name];
      const inkContrast = contrastRatio(t.colors['ink.default'], t.background.paper);
      const patternContrast = contrastRatio(t.background.pattern, t.background.paper);
      expect(inkContrast).toBeGreaterThanOrEqual(7);
      expect(patternContrast).toBeGreaterThan(1.1);
      expect(patternContrast).toBeLessThan(inkContrast);
    }
  });

  it('resolving never mutates the shared themes or the page record', () => {
    const before = JSON.stringify(THEMES);
    const bg: PageBackground = Object.freeze({
      pattern: 'hex',
      spacing: 10,
      subdivisions: 1,
      theme: 'chalkboard',
      colorOverride: Object.freeze({ rgba: '#FFFFFFFF' as const }),
      patternColorOverride: Object.freeze({ token: 'plot.1' as const }),
    });
    const record = JSON.stringify(bg);
    for (let i = 0; i < 3; i += 1) {
      const t = resolvePageTheme(bg);
      expect(Object.isFrozen(t)).toBe(true);
      expect(Object.isFrozen(t.colors)).toBe(true);
      expect(Object.isFrozen(t.background)).toBe(true);
    }
    expect(JSON.stringify(THEMES)).toBe(before);
    expect(JSON.stringify(bg)).toBe(record);
  });

  it('rgba references are used verbatim in every theme; corrupt refs fall back to default ink', () => {
    for (const name of THEME_NAMES) {
      const t = THEMES[name];
      expect(resolveColor({ rgba: '#12345678' }, t)).toBe('#12345678');
      const corrupt: unknown[] = [
        { rgba: 'red' },
        { rgba: '#12345' },
        { rgba: '#GGGGGGGG' },
        { token: 'ink.pink' },
        { token: '__proto__' },
        { token: 'constructor' },
        {},
        null,
        undefined,
        'ink.default',
        42,
      ];
      for (const bad of corrupt) {
        expect(resolveColor(bad as never, t)).toBe(t.colors['ink.default']);
      }
    }
  });
});
