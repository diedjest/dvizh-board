import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALL_UNITS,
  MAX_MAGNITUDE,
  UnitMismatchError,
  convert,
  formatNumber,
  formatQuantity,
  isAnyUnit,
  parseQuantity,
  recognizeExact,
  type AnyUnit,
  type ExactStyle,
} from '../src/index';

/**
 * QA adversarial tests for M01a. Independent references (textbook conversion factors) and
 * property checks that do not reuse the implementation's own arithmetic.
 */

const v = (value: number, from: AnyUnit, to: AnyUnit): number =>
  convert({ value, unit: from }, to).value;

describe('QA: parseQuantity never returns a non-unit', () => {
  // Words that exist on Object.prototype (and so on every plain-object lookup table).
  const PROTO_WORDS = [
    'constructor',
    'Constructor',
    'CONSTRUCTOR',
    'toString',
    'valueOf',
    'hasOwnProperty',
    '__proto__',
    'prototype',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
  ];

  it('returns null for Object.prototype property names used as units', () => {
    for (const w of PROTO_WORDS) {
      for (const suffix of ['', '2', '3', '^2', '^3']) {
        expect(parseQuantity(`5 ${w}${suffix}`), `5 ${w}${suffix}`).toBeNull();
      }
    }
  });

  it('property: any non-null result carries a unit from the catalogue', () => {
    const word = fc.constantFrom(
      ...PROTO_WORDS,
      ...ALL_UNITS,
      'cm',
      'deg',
      'pi',
      'sqrt',
      'rad',
      'inch',
      'feet',
    );
    const piece = fc.oneof(
      fc.constantFrom(
        '5',
        '2.5',
        '-1',
        'π',
        '√2',
        '/',
        '*',
        ' ',
        '°',
        '²',
        '^',
        '(',
        ')',
        ',',
        'e',
      ),
      word,
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 8 }), (parts) => {
        const q = parseQuantity(parts.join(' '));
        if (q !== null) {
          expect(typeof q.unit).toBe('string');
          expect(isAnyUnit(q.unit)).toBe(true);
          expect(Number.isFinite(q.value)).toBe(true);
        }
      }),
      { numRuns: 3000 },
    );
  });

  it('property: arbitrary unicode strings never throw and never yield a bad unit', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 30 }), (s) => {
        const q = parseQuantity(s);
        if (q !== null) {
          expect(isAnyUnit(q.unit)).toBe(true);
          expect(Number.isFinite(q.value)).toBe(true);
        }
      }),
      { numRuns: 3000 },
    );
  });
});

describe('QA: parseQuantity garbage', () => {
  it.each([
    '',
    '   ',
    'cm',
    '5',
    '5 cm cm',
    '5 cmm',
    '5 c m',
    '5 / cm',
    '/ 5 cm',
    '5 cm /',
    '5 cm²²',
    '5 cm^4',
    '5 rad²',
    '5 deg^3',
    'NaN cm',
    'Infinity m',
    '-Infinity m',
    '∞ m',
    '1e999 m',
    '-1e999 m',
    '5/0 m',
    'π/0 rad',
    '√-1 m',
    'sqrt(-4) m',
    '5 m; drop table',
    '5 m\u0000',
    '0x10 m',
    '1_000 m',
    '--5 cm',
    '+-5 cm',
    '5 + 3 cm',
    '(5) cm',
    'π/6/2 rad',
  ])('rejects %j', (s) => {
    expect(parseQuantity(s)).toBeNull();
  });

  it('rejects non-string input without throwing', () => {
    for (const bad of [null, undefined, 5, {}, [], Symbol.iterator]) {
      expect(parseQuantity(bad as unknown as string)).toBeNull();
    }
  });

  it('is linear-time on hostile long inputs', () => {
    const t0 = Date.now();
    for (const s of [
      `${'9'.repeat(200_000)} cm`,
      `5${' '.repeat(200_000)}cm`,
      `5 ${'a'.repeat(200_000)}`,
      `${'π'.repeat(20_000)} rad`,
      `5 ${'^'.repeat(100_000)}`,
    ]) {
      parseQuantity(s);
    }
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('QA: convert against textbook factors', () => {
  it('lengths', () => {
    expect(v(1, 'in', 'mm')).toBeCloseTo(25.4, 12);
    expect(v(1, 'ft', 'cm')).toBeCloseTo(30.48, 12);
    expect(v(1, 'km', 'ft')).toBeCloseTo(3280.839895013123, 8);
    expect(v(1, 'm', 'in')).toBeCloseTo(39.37007874015748, 10);
  });

  it('areas and volumes use the square and cube of the factor', () => {
    expect(v(1, 'ft²', 'cm²')).toBeCloseTo(929.0304, 9);
    expect(v(1, 'in³', 'cm³')).toBeCloseTo(16.387064, 9);
    expect(v(1, 'km²', 'm²')).toBe(1e6);
    expect(v(1, 'm³', 'cm³')).toBe(1e6);
    expect(v(1, 'cm²', 'mm²')).toBeCloseTo(100, 12);
    expect(v(1, 'mm³', 'cm³')).toBeCloseTo(1e-3, 15);
  });

  it('angles', () => {
    expect(v(1, 'turn', 'rad')).toBeCloseTo(2 * Math.PI, 14);
    expect(v(90, 'deg', 'grad')).toBeCloseTo(100, 12);
    expect(v(Math.PI, 'rad', 'grad')).toBeCloseTo(200, 12);
    expect(v(Math.PI / 2, 'rad', 'turn')).toBeCloseTo(0.25, 14);
    expect(v(1, 'rad', 'deg')).toBeCloseTo(57.29577951308232, 12);
  });

  it('zero stays zero (and keeps its sign) for every compatible pair', () => {
    for (const a of ALL_UNITS) {
      for (const b of ALL_UNITS) {
        try {
          expect(v(0, a, b)).toBe(0);
          expect(Object.is(v(-0, a, b), -0)).toBe(true);
        } catch (e) {
          expect(e).toBeInstanceOf(UnitMismatchError);
        }
      }
    }
  });

  it('every pair either converts or throws UnitMismatchError, never anything else', () => {
    for (const a of ALL_UNITS) {
      for (const b of ALL_UNITS) {
        try {
          const r = convert({ value: 3, unit: a }, b);
          expect(r.unit).toBe(b);
          expect(Number.isFinite(r.value)).toBe(true);
        } catch (e) {
          expect(e).toBeInstanceOf(UnitMismatchError);
        }
      }
    }
  });

  it('is monotone: larger input gives larger output for every compatible pair', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_UNITS),
        fc.constantFrom(...ALL_UNITS),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: 1e-3, max: 1e6, noNaN: true }),
        (a, b, x, dx) => {
          let lo: number;
          let hi: number;
          try {
            lo = v(x, a, b);
            hi = v(x + dx, a, b);
          } catch {
            return;
          }
          expect(hi).toBeGreaterThanOrEqual(lo);
        },
      ),
    );
  });
});

describe('QA: recognition never lies beyond its tolerance', () => {
  const styles: ExactStyle[] = ['fraction', 'pi', 'surd'];

  /** Evaluate a recognised string independently, using parseQuantity as the reader. */
  const evalForm = (text: string): number => {
    const q = parseQuantity(text, 'unit');
    if (q === null) throw new Error(`unreadable form: ${text}`);
    return q.value;
  };

  it('property: the recognised form lies within tolerance (+ a few ulps) of the float', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1000, max: 1000, noNaN: true }),
        fc.constantFrom(1e-12, 1e-9, 1e-6, 1e-4, 1e-2),
        fc.constantFrom<ExactStyle | 'exact'>(...styles, 'exact'),
        (x, tolerance, style) => {
          const text = recognizeExact(x, style, { tolerance });
          if (text === null) return;
          const slack = 16 * Number.EPSILON * Math.max(1, Math.abs(x));
          expect(Math.abs(evalForm(text) - x)).toBeLessThanOrEqual(Math.max(tolerance, slack));
        },
      ),
      { numRuns: 5000 },
    );
  });

  it('property: true p/q, p*pi/q, p*sqrt(b)/q are always recognised at the default tolerance', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -60, max: 60 }),
        fc.integer({ min: 1, max: 60 }),
        fc.constantFrom(2, 3, 5, 6, 7, 10, 11, 13),
        (p, q, b) => {
          expect(recognizeExact(p / q, 'fraction')).not.toBeNull();
          if (p !== 0) {
            expect(recognizeExact((p * Math.PI) / q, 'pi')).not.toBeNull();
            expect(recognizeExact((p * Math.sqrt(b)) / q, 'surd')).not.toBeNull();
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('property: recognition is monotone in tolerance', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -50, max: 50, noNaN: true }),
        fc.constantFrom(1e-10, 1e-8, 1e-6, 1e-4),
        fc.constantFrom<ExactStyle | 'exact'>(...styles, 'exact'),
        (x, tolerance, style) => {
          if (recognizeExact(x, style, { tolerance }) !== null) {
            expect(recognizeExact(x, style, { tolerance: tolerance * 10 })).not.toBeNull();
          }
        },
      ),
      { numRuns: 3000 },
    );
  });

  it('property: negation mirrors the text', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 1, max: 30 }),
        fc.constantFrom<ExactStyle | 'exact'>(...styles, 'exact'),
        (p, q, style) => {
          for (const x of [p / q, (p * Math.PI) / q, (p * Math.SQRT2) / q]) {
            const pos = recognizeExact(x, style);
            const neg = recognizeExact(-x, style);
            expect(neg).toBe(pos === null ? null : `-${pos}`);
          }
        },
      ),
    );
  });

  it('property: format -> parse -> format is stable for exact styles', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 24 }),
        fc.constantFrom(1, 2, 3, 5, 6, 7),
        fc.boolean(),
        (p, q, kind, negative) => {
          const base = kind === 1 ? Math.PI : Math.sqrt(kind);
          const x = ((negative ? -p : p) * base) / q;
          const text = formatNumber(x, { style: 'exact' });
          const back = parseQuantity(text, 'unit');
          expect(back, text).not.toBeNull();
          expect(Math.abs((back?.value ?? NaN) - x)).toBeLessThanOrEqual(1e-9);
          expect(formatNumber(back?.value ?? NaN, { style: 'exact' })).toBe(text);
        },
      ),
      { numRuns: 1500 },
    );
  });

  it('property: formatQuantity text parses back to the same unit and value (decimal)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_UNITS),
        fc.double({ min: -1e4, max: 1e4, noNaN: true }),
        (unit, value) => {
          const text = formatQuantity({ value, unit }, { precision: 6 });
          const back = parseQuantity(text);
          expect(back, text).not.toBeNull();
          expect(back?.unit).toBe(unit);
          expect(Math.abs((back?.value ?? NaN) - value)).toBeLessThanOrEqual(5e-7 + 1e-12);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('QA: recognition boundaries', () => {
  it('the magnitude cap is inclusive at MAX_MAGNITUDE and exclusive above it', () => {
    expect(recognizeExact(MAX_MAGNITUDE, 'fraction')).toBe('1000000');
    expect(recognizeExact(MAX_MAGNITUDE + 1, 'fraction')).toBeNull();
    expect(recognizeExact(-MAX_MAGNITUDE - 1, 'exact')).toBeNull();
  });

  it('tolerance equal to the error is accepted, just below it is not', () => {
    const x = 0.5 + 1e-6;
    const err = Math.abs(x - 0.5);
    expect(recognizeExact(x, 'fraction', { tolerance: err })).toBe('1/2');
    expect(recognizeExact(x, 'fraction', { tolerance: err * 0.99 })).toBeNull();
  });

  it('zero is never a pi multiple or surd, only a plain 0', () => {
    expect(recognizeExact(0, 'pi')).toBeNull();
    expect(recognizeExact(0, 'surd')).toBeNull();
    expect(recognizeExact(0, 'fraction')).toBe('0');
    expect(recognizeExact(-0, 'fraction')).toBe('0');
    expect(recognizeExact(Number.MIN_VALUE, 'exact')).toBe('0');
    expect(recognizeExact(-Number.MIN_VALUE, 'exact')).toBe('0');
  });

  it('the headline near misses', () => {
    expect(formatNumber(0.7071, { style: 'exact', precision: 4 })).toBe('0.7071');
    expect(formatNumber(0.7071, { style: 'surd', precision: 4, tolerance: 1e-5 })).toBe('√2/2');
    expect(formatNumber(Math.SQRT1_2, { style: 'surd' })).toBe('√2/2');
    expect(formatNumber(Math.PI, { style: 'exact' })).toBe('π');
    expect(formatNumber(Math.PI, { style: 'pi' })).toBe('π');
    expect(formatQuantity({ value: Math.PI, unit: 'rad' }, { style: 'pi' })).toBe('π rad');
    expect(formatNumber(3.14159, { style: 'pi', precision: 5 })).toBe('3.14159');
  });

  it('hostile options never throw and never produce non-text', () => {
    const odd = [NaN, Infinity, -Infinity, -1, 0, 1e300, 0.5, 1e-300];
    for (const t of odd) {
      for (const d of odd) {
        for (const r of odd) {
          const s = formatNumber(Math.PI / 4, {
            style: 'exact',
            tolerance: t,
            maxDenominator: d,
            maxRadicand: r,
            precision: d,
          });
          expect(typeof s).toBe('string');
          expect(s.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('extreme values format without throwing or scientific-notation surprises in range', () => {
    expect(formatNumber(Number.MAX_VALUE)).toMatch(/e\+308$/);
    expect(formatNumber(-Number.MAX_VALUE, { style: 'exact' })).toMatch(/^-.*e\+308$/);
    expect(formatNumber(Number.MIN_VALUE)).toBe('0');
    expect(formatNumber(Number.MIN_VALUE, { style: 'exact' })).toBe('0');
    expect(formatNumber(999999.9999999999, { style: 'fraction' })).toBe('1000000');
  });

  it('formatQuantity with non-finite values', () => {
    expect(formatQuantity({ value: NaN, unit: 'cm' })).toBe('NaN cm');
    expect(formatQuantity({ value: Infinity, unit: 'deg' })).toBe('∞°');
    expect(formatQuantity({ value: -Infinity, unit: 'm' }, { style: 'exact' })).toBe('-∞ m');
  });
});
