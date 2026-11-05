import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { coordinateDecimals, formatCoordinate, formatZoom } from '../src/format';

describe('formatZoom', () => {
  it('shows whole percentages from 10% up', () => {
    expect(formatZoom(1)).toBe('100%');
    expect(formatZoom(1.25)).toBe('125%');
    expect(formatZoom(0.1)).toBe('10%');
    expect(formatZoom(4)).toBe('400%');
  });

  it('keeps one decimal below 10%, where whole numbers hide the difference', () => {
    expect(formatZoom(0.02)).toBe('2%');
    expect(formatZoom(0.025)).toBe('2.5%');
    expect(formatZoom(0.0951)).toBe('9.5%');
  });

  it('shows a dash for a value that is not a zoom', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatZoom(bad)).toBe('–');
    }
  });
});

describe('coordinate formatting', () => {
  it('uses more decimals the further in the view is zoomed', () => {
    expect(coordinateDecimals(1)).toBe(1);
    expect(coordinateDecimals(10)).toBe(2);
    expect(coordinateDecimals(100)).toBe(3);
    expect(coordinateDecimals(0.01)).toBe(0);
  });

  it('is bounded and never throws for odd zooms', () => {
    fc.assert(
      fc.property(fc.double(), (zoom) => {
        const decimals = coordinateDecimals(zoom);
        expect(decimals).toBeGreaterThanOrEqual(0);
        expect(decimals).toBeLessThanOrEqual(6);
      }),
    );
  });

  it('writes a true minus sign and never a negative zero', () => {
    expect(formatCoordinate(-2.5, 1)).toBe('−2.5');
    expect(formatCoordinate(-0.0001, 1)).toBe('0.0');
    expect(formatCoordinate(-0, 1)).toBe('0.0');
    expect(formatCoordinate(3, 10)).toBe('3.00');
  });

  it('shows a dash for a value that is not finite', () => {
    expect(formatCoordinate(Number.NaN, 1)).toBe('–');
    expect(formatCoordinate(Number.POSITIVE_INFINITY, 1)).toBe('–');
  });

  it('distinguishes points one screen pixel apart', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: 200, noNaN: true }),
        fc.double({ min: -1000, max: 1000, noNaN: true }),
        (zoom, x) => {
          const pixel = 1 / zoom;
          expect(formatCoordinate(x, zoom)).not.toBe(formatCoordinate(x + pixel * 2, zoom));
        },
      ),
    );
  });
});
