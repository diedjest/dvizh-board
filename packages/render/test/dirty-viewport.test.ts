import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DirtyTracker,
  LAYER_IDS,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  MAX_DPR,
  computeViewport,
  sameViewport,
  type LayerId,
} from '../src/index';

const layerArb = fc.constantFrom<LayerId>(...LAYER_IDS);

describe('DirtyTracker', () => {
  it('starts clean and reports nothing to take', () => {
    const t = new DirtyTracker();
    expect(t.any).toBe(false);
    expect(t.take()).toEqual([]);
  });

  it('takes dirty layers bottom to top and clears them', () => {
    const t = new DirtyTracker();
    t.invalidate('L5');
    t.invalidate('L0');
    t.invalidate('L3');
    expect(t.take()).toEqual(['L0', 'L3', 'L5']);
    expect(t.any).toBe(false);
  });

  it('cascades L1 to L2 only', () => {
    const t = new DirtyTracker();
    t.invalidate('L1');
    expect(t.take()).toEqual(['L1', 'L2']);
  });

  it('never dirties a layer below the invalidated one (property)', () => {
    fc.assert(
      fc.property(layerArb, (layer) => {
        const t = new DirtyTracker();
        t.invalidate(layer);
        const taken = t.take();
        const rank = LAYER_IDS.indexOf(layer);
        for (const dirty of taken) expect(LAYER_IDS.indexOf(dirty)).toBeGreaterThanOrEqual(rank);
      }),
    );
  });

  it('leaves L0 and L1 clean for any invalidation above L1 except the shared L2 (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom<LayerId>('L2', 'L3', 'L4', 'L5', 'L6')), (layers) => {
        const t = new DirtyTracker();
        for (const layer of layers) t.invalidate(layer);
        expect(t.isDirty('L0')).toBe(false);
        expect(t.isDirty('L1')).toBe(false);
      }),
    );
  });

  it('invalidates everything on request', () => {
    const t = new DirtyTracker();
    t.invalidateAll();
    expect(t.take()).toEqual([...LAYER_IDS]);
  });
});

describe('computeViewport', () => {
  it('has one backing pixel per CSS pixel at DPR 1', () => {
    const vp = computeViewport(800, 600, 1);
    expect([vp.pixelWidth, vp.pixelHeight, vp.scaleX, vp.scaleY]).toEqual([800, 600, 1, 1]);
  });

  it('is exact at DPR 1.5 and 2 for whole results', () => {
    const a = computeViewport(800, 600, 1.5);
    expect([a.pixelWidth, a.pixelHeight, a.scaleX, a.scaleY]).toEqual([1200, 900, 1.5, 1.5]);
    const b = computeViewport(800, 600, 2);
    expect([b.pixelWidth, b.pixelHeight, b.scaleX, b.scaleY]).toEqual([1600, 1200, 2, 2]);
  });

  it('rounds to whole device pixels and keeps the scale consistent with the rounding', () => {
    const vp = computeViewport(801, 601, 1.5);
    expect(vp.pixelWidth).toBe(1202);
    expect(vp.pixelHeight).toBe(902);
    expect(Number.isInteger(vp.pixelWidth)).toBe(true);
    expect(vp.scaleX * vp.cssWidth).toBeCloseTo(vp.pixelWidth, 9);
  });

  it('stays within half a device pixel of the ideal size below the canvas limits (property)', () => {
    // 2000 CSS px at ratio 3 is 6000 device px per side, 3.6e7 in area: always under the limits,
    // so no shrinking applies and the rounding bound is exact. The shrink regime has its own
    // properties below.
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 2000, noNaN: true }),
        fc.double({ min: 1, max: 2000, noNaN: true }),
        fc.constantFrom(1, 1.25, 1.5, 1.75, 2, 2.5, 3),
        (w, h, dpr) => {
          const vp = computeViewport(w, h, dpr);
          expect(Math.abs(vp.pixelWidth - w * dpr)).toBeLessThanOrEqual(0.5 + 1e-6);
          expect(Math.abs(vp.pixelHeight - h * dpr)).toBeLessThanOrEqual(0.5 + 1e-6);
          expect(Number.isInteger(vp.pixelWidth) && Number.isInteger(vp.pixelHeight)).toBe(true);
        },
      ),
    );
  });

  it('prefers the browser measured device pixel size', () => {
    const vp = computeViewport(801, 601, 1.5, { width: 1201, height: 901 });
    expect([vp.pixelWidth, vp.pixelHeight]).toEqual([1201, 901]);
    expect(vp.scaleX).toBeCloseTo(1201 / 801, 12);
  });

  it('ignores an unusable or implausible measured size', () => {
    const nan = computeViewport(100, 100, 2, { width: Number.NaN, height: 5 });
    expect([nan.pixelWidth, nan.pixelHeight]).toEqual([200, 200]);
    // A measurement taken at another ratio (here 1) does not describe this one.
    const stale = computeViewport(800, 600, 1.5, { width: 800, height: 600 });
    expect([stale.pixelWidth, stale.pixelHeight]).toEqual([1200, 900]);
    // Within one pixel is accepted: layout snapping.
    const snapped = computeViewport(801, 601, 1.5, { width: 1201, height: 902 });
    expect([snapped.pixelWidth, snapped.pixelHeight]).toEqual([1201, 902]);
  });

  it('sanitises the ratio and the CSS size', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(computeViewport(100, 50, bad).pixelWidth).toBe(100);
    }
    expect(computeViewport(100, 50, 99).dpr).toBe(MAX_DPR);
    const empty = computeViewport(Number.NaN, -5, 2);
    expect([empty.cssWidth, empty.cssHeight, empty.pixelWidth, empty.pixelHeight]).toEqual([
      0, 0, 0, 0,
    ]);
    expect([empty.scaleX, empty.scaleY]).toEqual([2, 2]);
  });

  it('shrinks oversized canvases below the browser limits', () => {
    const wide = computeViewport(30000, 100, 1);
    expect(wide.pixelWidth).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    const huge = computeViewport(12000, 12000, 2);
    expect(huge.pixelWidth * huge.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(huge.pixelWidth).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(huge.scaleX).toBeLessThan(2);
  });

  it('keeps a very thin canvas drawable instead of collapsing an axis to zero', () => {
    const wide = computeViewport(30000, 1, 1);
    expect([wide.pixelWidth, wide.pixelHeight]).toEqual([MAX_CANVAS_SIDE, 1]);
    expect(wide.scaleY).toBe(1);
    const tall = computeViewport(1, 40000, 2);
    expect([tall.pixelWidth, tall.pixelHeight]).toEqual([1, MAX_CANVAS_SIDE]);
    // A genuinely empty axis stays empty.
    const empty = computeViewport(0, 40000, 1);
    expect([empty.pixelWidth, empty.pixelHeight]).toEqual([0, MAX_CANVAS_SIDE]);
  });

  it('shrinks to whole pixels under both limits, keeping the aspect and a consistent scale (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 40000, noNaN: true }),
        fc.double({ min: 1, max: 40000, noNaN: true }),
        fc.constantFrom(1, 1.5, 2, 3, 4, MAX_DPR),
        (w, h, dpr) => {
          const vp = computeViewport(w, h, dpr);
          const idealW = Math.round(w * dpr);
          const idealH = Math.round(h * dpr);
          expect(Number.isInteger(vp.pixelWidth) && Number.isInteger(vp.pixelHeight)).toBe(true);
          expect(vp.pixelWidth).toBeGreaterThanOrEqual(1);
          expect(vp.pixelHeight).toBeGreaterThanOrEqual(1);
          expect(vp.pixelWidth).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
          expect(vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
          expect(vp.pixelWidth * vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
          // Never grows past the ideal size, and the scale describes the actual backing size.
          expect(vp.pixelWidth).toBeLessThanOrEqual(idealW);
          expect(vp.pixelHeight).toBeLessThanOrEqual(idealH);
          expect(vp.scaleX * vp.cssWidth).toBeCloseTo(vp.pixelWidth, 6);
          expect(vp.scaleY * vp.cssHeight).toBeCloseTo(vp.pixelHeight, 6);
          // Aspect: flooring moves each side by under one pixel, so by under 1/side relatively.
          // Skip canvases thin enough that the one pixel floor itself dominates.
          if (vp.pixelWidth >= 2 && vp.pixelHeight >= 2) {
            const drift = Math.abs(vp.pixelWidth / vp.pixelHeight / (idealW / idealH) - 1);
            expect(drift).toBeLessThanOrEqual(1 / vp.pixelWidth + 1 / vp.pixelHeight + 1e-9);
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it('shrinks the earlier flaky counterexample deterministically', () => {
    // Area 8333.5 x 11999.5 device px exceeds the limit: floored, not rounded, by design.
    const vp = computeViewport(2777.833333333333, 3999.8333336666665, 3);
    expect(vp.pixelWidth * vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(vp.pixelWidth * vp.pixelHeight).toBeGreaterThan(MAX_CANVAS_PIXELS * 0.99);
    expect(vp.pixelWidth / vp.pixelHeight).toBeCloseTo(8333.5 / 11999.5, 3);
  });

  it('compares viewports by size', () => {
    expect(sameViewport(computeViewport(10, 10, 1), computeViewport(10, 10, 1))).toBe(true);
    expect(sameViewport(computeViewport(10, 10, 1), computeViewport(10, 10, 2))).toBe(false);
  });
});
