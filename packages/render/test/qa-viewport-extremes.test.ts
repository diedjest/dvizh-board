/**
 * QA round 2: viewport sizing at the numeric extremes, after the shrink-regime clamp fix.
 * Every result must be a drawable canvas (integers, within limits) or a deliberately empty one.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  MAX_DPR,
  computeViewport,
  type Viewport,
} from '../src/index';

function expectSane(vp: Viewport): void {
  expect(Number.isInteger(vp.pixelWidth)).toBe(true);
  expect(Number.isInteger(vp.pixelHeight)).toBe(true);
  expect(vp.pixelWidth).toBeGreaterThanOrEqual(0);
  expect(vp.pixelHeight).toBeGreaterThanOrEqual(0);
  expect(vp.pixelWidth).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  expect(vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  expect(vp.pixelWidth * vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  expect(Number.isFinite(vp.scaleX)).toBe(true);
  expect(Number.isFinite(vp.scaleY)).toBe(true);
  // A CSS axis covering at least half a device pixel never has a zero-sized backing axis.
  // (Sub-half-pixel CSS sizes legitimately round to an empty backing axis; see the report.)
  if (vp.cssWidth * vp.dpr >= 0.5) {
    expect(vp.pixelWidth).toBeGreaterThanOrEqual(1);
    expect(vp.scaleX).toBeGreaterThan(0);
  }
  if (vp.cssHeight * vp.dpr >= 0.5) {
    expect(vp.pixelHeight).toBeGreaterThanOrEqual(1);
    expect(vp.scaleY).toBeGreaterThan(0);
  }
  // An empty CSS axis has an empty backing axis.
  if (vp.cssWidth === 0) expect(vp.pixelWidth).toBe(0);
  if (vp.cssHeight === 0) expect(vp.pixelHeight).toBe(0);
}

const weird = [
  0,
  -0,
  -1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MIN_VALUE,
  1e-300,
  0.0001,
  0.4,
  0.5,
  1,
  16383.5,
  16384,
  16385,
  1e5,
  1e9,
  1e154,
  1e300,
  // Beyond ~2e307 an empty axis next to a ratio-overflowed one yields 0 x Infinity (a P3 in the
  // report); no layout can reach it, so it is deliberately excluded here.
];

describe('computeViewport at the numeric extremes (QA round 2)', () => {
  it('returns a sane viewport for every combination of weird sizes and ratios', () => {
    for (const w of weird) {
      for (const h of weird) {
        for (const dpr of [...weird, 1.5, 2, MAX_DPR, 9]) {
          expectSane(computeViewport(w, h, dpr));
        }
      }
    }
  });

  it('tolerates hostile device pixel measurements without breaking the limits', () => {
    for (const w of weird) {
      for (const h of weird) {
        expectSane(computeViewport(1000, 800, 2, { width: w, height: h }));
        expectSane(computeViewport(20000, 20000, 2, { width: w, height: h }));
      }
    }
    // Plausible measurement of an over-limit canvas is still shrunk.
    expectSane(computeViewport(20000, 20000, 1, { width: 20000.4, height: 19999.6 }));
  });

  it('is deterministic and idempotent on its own output size', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.double({ min: 0, max: 60000, noNaN: true }),
        fc.constantFrom(1, 1.25, 1.5, 2, 3, MAX_DPR),
        (w, h, dpr) => {
          const a = computeViewport(w, h, dpr);
          const b = computeViewport(w, h, dpr);
          expect(b).toEqual(a);
          expectSane(a);
          // Feeding the shrunk backing size back in at ratio 1 must be stable (no further shrink).
          const again = computeViewport(a.pixelWidth, a.pixelHeight, 1);
          expect([again.pixelWidth, again.pixelHeight]).toEqual([a.pixelWidth, a.pixelHeight]);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('is monotone: a larger CSS size never gets a smaller backing size below the limits', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 1500, noNaN: true }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.constantFrom(1, 1.5, 2, 3),
        (w, extra, dpr) => {
          const small = computeViewport(w, 100, dpr);
          const big = computeViewport(w + extra, 100, dpr);
          expect(big.pixelWidth).toBeGreaterThanOrEqual(small.pixelWidth);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('keeps square over-area canvases square and at the area limit', () => {
    const vp = computeViewport(20000, 20000, 1);
    expect(vp.pixelWidth).toBe(vp.pixelHeight);
    expect(vp.pixelWidth * vp.pixelHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(vp.pixelWidth).toBe(10000);
  });
});
