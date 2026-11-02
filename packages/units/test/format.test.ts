import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOLERANCE,
  MAX_MAGNITUDE,
  formatNumber,
  formatQuantity,
  parseQuantity,
  recognizeExact,
  type FormatOpts,
} from '../src/index';

const fmt = (value: number, opts?: FormatOpts): string =>
  formatNumber(value, { style: 'exact', ...opts });

/**
 * Everything below tests RECOGNITION: a float is shown as an exact-looking form only when it
 * lies within tolerance of that form. Passing here does not mean the float "is" 3π/4.
 */

describe('decimal', () => {
  it('rounds to the requested places and trims trailing zeros', () => {
    expect(formatNumber(1.5)).toBe('1.5');
    expect(formatNumber(1)).toBe('1');
    expect(formatNumber(1.23456)).toBe('1.235');
    expect(formatNumber(1.23456, { precision: 1 })).toBe('1.2');
    expect(formatNumber(1.23456, { precision: 0 })).toBe('1');
    expect(formatNumber(1.23456, { precision: 6 })).toBe('1.23456');
    expect(formatNumber(100, { precision: 3 })).toBe('100');
    expect(formatNumber(-2.5, { precision: 3 })).toBe('-2.5');
  });

  it('never prints a negative zero', () => {
    expect(formatNumber(-0)).toBe('0');
    expect(formatNumber(-1e-12)).toBe('0');
    expect(formatNumber(-0.0004, { precision: 3 })).toBe('0');
    expect(formatNumber(Math.sin(Math.PI))).toBe('0');
  });

  it('clamps and sanitises precision', () => {
    expect(formatNumber(1 / 3, { precision: -4 })).toBe('0');
    expect(formatNumber(1 / 3, { precision: 99 })).toBe('0.333333333333333');
    expect(formatNumber(1 / 3, { precision: NaN })).toBe('0.333');
    expect(formatNumber(1 / 3, { precision: 2.6 })).toBe('0.333');
  });

  it('handles non-finite values', () => {
    expect(formatNumber(NaN)).toBe('NaN');
    expect(formatNumber(Infinity)).toBe('∞');
    expect(formatNumber(-Infinity)).toBe('-∞');
    expect(fmt(NaN)).toBe('NaN');
    expect(fmt(Infinity)).toBe('∞');
  });

  it('keeps large values readable', () => {
    expect(formatNumber(123456789.125)).toBe('123456789.125');
    expect(formatNumber(1e21)).toBe('1e+21');
    expect(formatNumber(1e20)).toBe('100000000000000000000');
  });

  it('decimal style never recognises forms', () => {
    expect(formatNumber(Math.PI / 6)).toBe('0.524');
    expect(formatNumber(0.75, { style: 'decimal' })).toBe('0.75');
    expect(formatNumber(Math.SQRT2, { style: 'decimal', precision: 4 })).toBe('1.4142');
  });
});

describe('fraction recognition', () => {
  it('recognises true matches', () => {
    expect(fmt(0.75, { style: 'fraction' })).toBe('3/4');
    expect(fmt(1 / 3, { style: 'fraction' })).toBe('1/3');
    expect(fmt(2 / 3, { style: 'fraction' })).toBe('2/3');
    expect(fmt(2.5, { style: 'fraction' })).toBe('5/2');
    expect(fmt(-0.125, { style: 'fraction' })).toBe('-1/8');
    expect(fmt(3, { style: 'fraction' })).toBe('3');
    expect(fmt(-7, { style: 'fraction' })).toBe('-7');
    expect(fmt(0.01, { style: 'fraction' })).toBe('1/100');
    expect(fmt(22 / 7, { style: 'fraction' })).toBe('22/7');
  });

  it('absorbs float noise', () => {
    expect(fmt(0.1 + 0.2, { style: 'fraction' })).toBe('3/10');
    expect(fmt(1 - 0.9, { style: 'fraction' })).toBe('1/10');
    expect(fmt(0.1 * 3, { style: 'fraction' })).toBe('3/10');
  });

  it('always returns the reduced fraction', () => {
    fc.assert(
      fc.property(fc.integer({ min: -500, max: 500 }), fc.integer({ min: 1, max: 100 }), (p, q) => {
        const text = fmt(p / q, { style: 'fraction' });
        const m = /^(-?\d+)(?:\/(\d+))?$/.exec(text);
        expect(m).not.toBeNull();
        const num = Number(m?.[1]);
        const den = Number(m?.[2] ?? 1);
        expect(num * q).toBe(p * den);
        const g = (a: number, b: number): number => (b === 0 ? Math.abs(a) : g(b, a % b));
        expect(g(num, den)).toBe(1);
        expect(den).toBeLessThanOrEqual(100);
      }),
      { numRuns: 1000 },
    );
  });

  it('treats near misses as decimals', () => {
    expect(fmt(0.333, { style: 'fraction' })).toBe('0.333');
    expect(fmt(0.3333333, { style: 'fraction', precision: 7 })).toBe('0.3333333');
    expect(fmt(0.5 + 1e-8, { style: 'fraction', precision: 10 })).toBe('0.50000001');
    expect(fmt(0.001, { style: 'fraction' })).toBe('0.001');
  });

  it('respects maxDenominator', () => {
    expect(fmt(1 / 7, { style: 'fraction', maxDenominator: 6 })).toBe('0.143');
    expect(fmt(1 / 7, { style: 'fraction', maxDenominator: 7 })).toBe('1/7');
    expect(fmt(1 / 101, { style: 'fraction', precision: 6 })).toBe('0.009901');
    expect(fmt(1 / 101, { style: 'fraction', maxDenominator: 101 })).toBe('1/101');
    expect(fmt(1 / 7, { style: 'fraction', maxDenominator: 0 })).toBe('0.143');
    expect(fmt(1 / 7, { style: 'fraction', maxDenominator: NaN })).toBe('1/7');
  });

  it('tolerance decides, in both directions', () => {
    const x = 0.5 + 1e-8;
    expect(fmt(x, { style: 'fraction', precision: 10 })).toBe('0.50000001');
    expect(fmt(x, { style: 'fraction', precision: 10, tolerance: 1e-7 })).toBe('1/2');
    expect(fmt(x, { style: 'fraction', precision: 10, tolerance: 1e-9 })).toBe('0.50000001');
    expect(fmt(0.5, { style: 'fraction', tolerance: 0 })).toBe('1/2');
    expect(fmt(0.1 + 0.2, { style: 'fraction', tolerance: 0 })).toBe('3/10');
    expect(fmt(0.5 + 1e-8, { style: 'fraction', tolerance: -1, precision: 10 })).toBe('0.50000001');
    expect(fmt(0.5 + 1e-8, { style: 'fraction', tolerance: NaN, precision: 10 })).toBe(
      '0.50000001',
    );
  });

  it('shows zero for values that are zero within tolerance, and only then', () => {
    expect(fmt(0, { style: 'fraction' })).toBe('0');
    expect(fmt(-0, { style: 'fraction' })).toBe('0');
    expect(fmt(1e-12, { style: 'fraction' })).toBe('0');
    expect(fmt(-1e-12, { style: 'fraction' })).toBe('0');
    expect(fmt(1e-6, { style: 'fraction', precision: 6 })).toBe('0.000001');
  });
});

describe('π-multiple recognition', () => {
  it('formats π itself as π', () => {
    expect(fmt(Math.PI, { style: 'pi' })).toBe('π');
    expect(fmt(Math.PI)).toBe('π');
    expect(fmt(-Math.PI)).toBe('-π');
    expect(formatQuantity({ value: Math.PI, unit: 'rad' }, { style: 'exact' })).toBe('π rad');
  });

  it('recognises common angles', () => {
    expect(fmt(Math.PI / 2)).toBe('π/2');
    expect(fmt(Math.PI / 6)).toBe('π/6');
    expect(fmt(Math.PI / 3)).toBe('π/3');
    expect(fmt((3 * Math.PI) / 4)).toBe('3π/4');
    expect(fmt((5 * Math.PI) / 6)).toBe('5π/6');
    expect(fmt(2 * Math.PI)).toBe('2π');
    expect(fmt(-(3 * Math.PI) / 4)).toBe('-3π/4');
    expect(fmt((7 * Math.PI) / 12, { style: 'pi' })).toBe('7π/12');
  });

  it('recognises computed values with float noise', () => {
    expect(fmt(Math.acos(0))).toBe('π/2');
    expect(fmt(Math.atan(1))).toBe('π/4');
    expect(fmt(Math.atan2(1, -1))).toBe('3π/4');
    expect(fmt(Math.acos(-1))).toBe('π');
    expect(fmt(Math.PI * 0.1 + Math.PI * 0.2)).toBe('3π/10');
  });

  it('does not report near misses', () => {
    expect(fmt(3.1416, { style: 'pi' })).toBe('3.142');
    expect(fmt(3.14159265, { style: 'pi', precision: 8 })).toBe('3.14159265');
    expect(fmt(3.14159265, { style: 'pi', precision: 8, tolerance: 1e-8 })).toBe('π');
    expect(fmt(3.14159265, { style: 'pi', precision: 8, tolerance: 1e-9 })).toBe('3.14159265');
    expect(fmt(22 / 7, { style: 'pi' })).toBe('3.143');
    expect(fmt(355 / 113, { style: 'pi', precision: 7 })).toBe('3.1415929');
    expect(fmt(3.14, { style: 'pi' })).toBe('3.14');
  });

  it('keeps the loose-tolerance trap in check: 1/2 stays 1/2, π stays π', () => {
    expect(fmt(0.5, { tolerance: 1e-3 })).toBe('1/2');
    expect(fmt(Math.PI, { tolerance: 1e-2 })).toBe('π');
    expect(fmt(Math.PI / 6, { tolerance: 1e-2 })).toBe('π/6');
  });

  it('is not triggered by pure fractions in pi style, nor by 0', () => {
    expect(fmt(0.5, { style: 'pi' })).toBe('0.5');
    expect(fmt(2, { style: 'pi' })).toBe('2');
    expect(fmt(0, { style: 'pi' })).toBe('0');
  });

  it('respects maxDenominator', () => {
    expect(fmt(Math.PI / 12, { style: 'pi', maxDenominator: 11 })).toBe('0.262');
    expect(fmt(Math.PI / 12, { style: 'pi', maxDenominator: 12 })).toBe('π/12');
  });

  it('property: p*pi/q with small p, q is recognised, reduced, and parses back', () => {
    fc.assert(
      fc.property(fc.integer({ min: -48, max: 48 }), fc.integer({ min: 1, max: 24 }), (p, q) => {
        fc.pre(p !== 0);
        const text = fmt((p * Math.PI) / q, { style: 'pi' });
        const m = /^(-)?(\d*)π(?:\/(\d+))?$/.exec(text);
        expect(m).not.toBeNull();
        const num = (m?.[1] ? -1 : 1) * Number(m?.[2] || 1);
        const den = Number(m?.[3] ?? 1);
        expect(num * q).toBe(p * den);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('surd recognition', () => {
  it('recognises simple surds', () => {
    expect(fmt(Math.SQRT2)).toBe('√2');
    expect(fmt(-Math.SQRT2)).toBe('-√2');
    expect(fmt(3 * Math.SQRT2)).toBe('3√2');
    expect(fmt(Math.SQRT1_2)).toBe('√2/2');
    expect(fmt(Math.sqrt(3) / 2)).toBe('√3/2');
    expect(fmt((2 * Math.sqrt(3)) / 3)).toBe('2√3/3');
    expect(fmt(Math.sqrt(8))).toBe('2√2');
    expect(fmt(Math.sqrt(12), { style: 'surd' })).toBe('2√3');
    expect(fmt(-Math.sqrt(5) / 2, { style: 'surd' })).toBe('-√5/2');
    expect(fmt(Math.sqrt(7), { style: 'surd' })).toBe('√7');
  });

  it('prefers a plain fraction or integer over a surd form', () => {
    expect(fmt(Math.sqrt(9))).toBe('3');
    expect(fmt(Math.sqrt(0.25))).toBe('1/2');
    expect(fmt(2)).toBe('2');
  });

  it('does not report near misses: 0.7071 is not √2/2 unless tolerance permits it', () => {
    // sqrt(2)/2 = 0.70710678...; 0.7071 differs by about 6.8e-6.
    expect(fmt(0.7071, { precision: 4 })).toBe('0.7071');
    expect(fmt(0.7071, { precision: 2 })).toBe('0.71');
    expect(fmt(0.7071, { style: 'surd', precision: 4 })).toBe('0.7071');
    expect(fmt(0.7071, { style: 'surd', precision: 4, tolerance: 1e-9 })).toBe('0.7071');
    expect(fmt(0.7071, { style: 'surd', precision: 4, tolerance: 1e-6 })).toBe('0.7071');
    expect(fmt(0.7071, { style: 'surd', precision: 4, tolerance: 1e-5 })).toBe('√2/2');
    expect(fmt(0.7071, { style: 'surd', precision: 4, tolerance: 1e-4 })).toBe('√2/2');
    // With the default tolerance, a sqrt(2)/2 carrying 10 correct digits is still recognised
    // while 8 correct digits (error 1.8e-9) is not.
    expect(fmt(0.7071067812)).toBe('√2/2');
    expect(fmt(0.70710678, { precision: 8 })).toBe('0.70710678');
    expect(fmt(0.70710678, { precision: 8, tolerance: 1e-8 })).toBe('√2/2');
  });

  it('does not report 1.4142 as √2 or 1.732 as √3 by default', () => {
    expect(fmt(1.4142, { precision: 4 })).toBe('1.4142');
    expect(fmt(1.732, { precision: 3 })).toBe('1.732');
    expect(fmt(1.4142, { precision: 4, tolerance: 1e-3 })).toBe('√2');
  });

  it('respects maxRadicand and maxDenominator', () => {
    expect(fmt(Math.sqrt(47), { style: 'surd', maxRadicand: 46 })).toBe('6.856');
    expect(fmt(Math.sqrt(47), { style: 'surd', maxRadicand: 47 })).toBe('√47');
    expect(fmt(Math.sqrt(47), { style: 'surd' })).toBe('√47');
    expect(fmt(Math.sqrt(2) / 7, { style: 'surd', maxDenominator: 6, precision: 5 })).toBe(
      '0.20203',
    );
    expect(fmt(Math.sqrt(2) / 7, { style: 'surd', maxDenominator: 7 })).toBe('√2/7');
  });

  it('only uses square-free radicands, so each surd has one canonical spelling', () => {
    for (const b of [4, 8, 9, 12, 18, 20, 27, 32, 45, 50]) {
      const text = fmt(Math.sqrt(b), { style: 'surd' });
      expect(text).not.toMatch(new RegExp(`√${b}(?!\\d)`));
    }
  });

  it('property: p*sqrt(b)/q round-trips through the canonical spelling', () => {
    const squareFree = [2, 3, 5, 6, 7, 10, 11, 13, 14, 15];
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 20 }),
        fc.constantFrom(...squareFree),
        fc.boolean(),
        (p, q, b, negative) => {
          const value = ((negative ? -p : p) * Math.sqrt(b)) / q;
          const text = fmt(value, { style: 'surd' });
          const m = /^(-)?(\d*)√(\d+)(?:\/(\d+))?$/.exec(text);
          expect(m).not.toBeNull();
          const num = (m?.[1] ? -1 : 1) * Number(m?.[2] || 1);
          const den = Number(m?.[4] ?? 1);
          const radicand = Number(m?.[3]);
          // The recognised form equals the value exactly in the reals, whatever spelling won.
          expect(Math.abs((num * Math.sqrt(radicand)) / den - value)).toBeLessThanOrEqual(
            1e-9 + 1e-12,
          );
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('recognizeExact', () => {
  it('returns null instead of a decimal when nothing matches', () => {
    expect(recognizeExact(0.7071, 'exact')).toBeNull();
    expect(recognizeExact(Math.E, 'exact')).toBeNull();
    expect(recognizeExact(NaN, 'exact')).toBeNull();
    expect(recognizeExact(Infinity, 'fraction')).toBeNull();
  });

  it('returns the form when it matches', () => {
    expect(recognizeExact(Math.PI / 4, 'pi')).toBe('π/4');
    expect(recognizeExact(Math.PI / 4, 'fraction')).toBeNull();
    expect(recognizeExact(Math.PI / 4, 'surd')).toBeNull();
    expect(recognizeExact(0.5, 'surd')).toBeNull();
  });

  it('refuses magnitudes where recognition would be noise', () => {
    expect(recognizeExact(MAX_MAGNITUDE * 2, 'fraction')).toBeNull();
    expect(recognizeExact(123456789.123, 'pi')).toBeNull();
    expect(recognizeExact(1e12, 'exact')).toBeNull();
    expect(fmt(1e12)).toBe('1000000000000');
    expect(fmt(123456789.123)).toBe('123456789.123');
  });

  it('has a documented default tolerance', () => {
    expect(DEFAULT_TOLERANCE).toBe(1e-9);
  });

  it('property: arbitrary 6-digit decimals are not claimed as fractions, and any exact claim is sound', () => {
    // x = (3n + 1) / 3e6. Any such x that IS a reduced fraction p/q with q <= 100 is a genuine
    // match (n = 333333 gives 1/3), so those are excluded from the sample. A non-fraction x lies
    // at least 1/(3e6 * q) >= 3.3e-9 from every p/q, outside the 1e-9 tolerance, so 'fraction'
    // must never claim it. 'exact' also tries pi multiples and surds, whose forms are dense enough
    // that a genuine match inside 1e-9 does occur (x = 0.154919333..., which is within 5e-10 of sqrt(15)/25). For 'exact'
    // the property is soundness: a claimed text must parse back to within tolerance of x.
    // The seed is fixed so the run is deterministic.
    const isSimpleFraction = (n: number): boolean => {
      const num = Math.abs(3 * n + 1);
      for (let q = 1; q <= 100; q++) if ((num * q) % 3_000_000 === 0) return true;
      return false;
    };
    expect(isSimpleFraction(333_333)).toBe(true);
    expect(isSimpleFraction(-986_667)).toBe(true);
    expect(isSimpleFraction(1)).toBe(false);
    let sampled = 0;
    fc.assert(
      fc.property(fc.integer({ min: -999_999, max: 999_999 }), (n) => {
        fc.pre(!isSimpleFraction(n));
        sampled++;
        const x = (3 * n + 1) / 3_000_000;
        expect(recognizeExact(x, 'fraction'), `fraction claimed for ${String(x)}`).toBeNull();
        const claim = recognizeExact(x, 'exact');
        if (claim !== null) {
          const back = parseQuantity(`${claim} unit`);
          expect(back, claim).not.toBeNull();
          expect(Math.abs((back?.value ?? NaN) - x), claim).toBeLessThanOrEqual(1e-9 + 1e-12);
        }
      }),
      { numRuns: 2000, seed: 20240601 },
    );
    expect(sampled).toBeGreaterThan(1500);
  });
});

describe('formatQuantity', () => {
  it('appends unit symbols', () => {
    expect(formatQuantity({ value: 5, unit: 'cm' })).toBe('5 cm');
    expect(formatQuantity({ value: 30, unit: 'deg' })).toBe('30°');
    expect(formatQuantity({ value: 100, unit: 'grad' })).toBe('100 grad');
    expect(formatQuantity({ value: 4.5, unit: 'm²' })).toBe('4.5 m²');
    expect(formatQuantity({ value: 8, unit: 'ft³' })).toBe('8 ft³');
    expect(formatQuantity({ value: 2, unit: 'unit' })).toBe('2 unit');
    expect(formatQuantity({ value: 0.25, unit: 'turn' })).toBe('0.25 turn');
  });

  it('formats exact forms with units', () => {
    expect(formatQuantity({ value: Math.PI / 6, unit: 'rad' }, { style: 'exact' })).toBe('π/6 rad');
    expect(formatQuantity({ value: (3 * Math.PI) / 4, unit: 'rad' }, { style: 'pi' })).toBe(
      '3π/4 rad',
    );
    expect(formatQuantity({ value: 3 * Math.SQRT2, unit: 'cm' }, { style: 'surd' })).toBe('3√2 cm');
    expect(formatQuantity({ value: 0.75, unit: 'm' }, { style: 'fraction' })).toBe('3/4 m');
    expect(formatQuantity({ value: 0.5, unit: 'deg' }, { style: 'fraction' })).toBe('1/2°');
  });

  it('can hide the unit', () => {
    expect(formatQuantity({ value: 5, unit: 'cm' }, { showUnit: false })).toBe('5');
    expect(formatQuantity({ value: 30, unit: 'deg' }, { showUnit: false })).toBe('30');
  });

  it('defaults to decimal with 3 places when called without options', () => {
    expect(formatQuantity({ value: Math.PI, unit: 'rad' })).toBe('3.142 rad');
  });
});
