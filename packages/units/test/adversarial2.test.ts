import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALL_UNITS,
  canConvert,
  convert,
  formatQuantity,
  isAnyUnit,
  parseQuantity,
  recognizeExact,
  unitKind,
  type AnyUnit,
} from '../src/index';

/**
 * QA round 2 for M01a: the second-round fixes (Map alias table, ambiguous thousands comma,
 * single-rounding convert, deterministic false-positive property) attacked from outside.
 */

describe('QA2: ambiguous thousands comma', () => {
  it('rejects exactly-three-digits-after-comma in every position, with or without default unit', () => {
    for (const t of [
      '1,000 m',
      '12,345 cm',
      '999,999 mm',
      '0,125 m',
      '1,000',
      '1,000,000 m',
      '3,141 rad',
    ]) {
      expect(parseQuantity(t), t).toBeNull();
      expect(parseQuantity(t, 'm'), `${t} (default unit)`).toBeNull();
    }
    expect(parseQuantity('√1,000 m')).toBeNull();
    expect(parseQuantity('2*1,000 m')).toBeNull();
    expect(parseQuantity('1,000/3 m')).toBeNull();
    expect(parseQuantity('1/1,000 m')).toBeNull();
  });

  it('keeps every other comma shape a decimal comma', () => {
    const cases: [string, number][] = [
      ['1,5 m', 1.5],
      ['1,50 m', 1.5],
      ['1,0000 m', 1],
      ['0,5 m', 0.5],
      ['10,25 m', 10.25],
      ['1,5e3 m', 1500],
      ['2,25*2 m', 4.5],
      ['1,5/3 m', 0.5],
      ['-2,5 cm', -2.5],
    ];
    for (const [t, expected] of cases) {
      expect(parseQuantity(t)?.value, t).toBeCloseTo(expected, 12);
    }
  });

  it('rejects stray commas and a comma-led number', () => {
    for (const t of [
      ',5 m',
      '1, 5 m',
      '1,,5 m',
      '1,5,5 m',
      '1, m',
      '1,234.5 m',
      '1.234,5 m',
      ',m',
    ]) {
      expect(parseQuantity(t), t).toBeNull();
    }
  });

  it('property: n,ddd never parses; n,d{k} for k != 3 parses to n.d{k}', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 99999 }),
        fc.stringMatching(/^[0-9]{1,8}$/),
        (n, digits) => {
          const parsed = parseQuantity(`${String(n)},${digits} m`);
          if (digits.length === 3) {
            expect(parsed).toBeNull();
          } else {
            expect(parsed).not.toBeNull();
            expect(parsed?.value).toBe(Number(`${String(n)}.${digits}`));
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('QA2: alias table is closed (Map, not object)', () => {
  it('every parsed unit is a catalogue member, for hostile unit words', () => {
    const words = [
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'get',
      'set',
      'has',
      'size',
      'entries',
      'keys',
      'values',
      'forEach',
      'length',
      'name',
      'call',
      'apply',
      'bind',
      'toJSON',
      'undefined',
      'null',
      'NaN',
      'Infinity',
      '',
      ' ',
      'm m',
      'cm cm',
      'mm2x',
      'kmm',
      'deg2',
      'rad^2',
      '°^2',
      '°3',
    ];
    for (const w of words) {
      const q = parseQuantity(`5 ${w}`);
      if (q !== null) expect(isAnyUnit(q.unit), `5 ${w} -> ${q.unit}`).toBe(true);
    }
    for (const w of ['deg2', 'rad^2', '°^2', '°3', 'turn2', 'grad^3', 'kmm', 'cm cm']) {
      expect(parseQuantity(`5 ${w}`), w).toBeNull();
    }
  });

  it('case-insensitive aliases and all documented spellings resolve', () => {
    const cases: [string, AnyUnit][] = [
      ['5 CM', 'cm'],
      ['5 Km', 'km'],
      ['5 M', 'm'],
      ['5 Inches', 'in'],
      ['5 FEET', 'ft'],
      ['5 Units', 'unit'],
      ['5 RADIANS', 'rad'],
      ['5 Degrees', 'deg'],
      ['5°', 'deg'],
      ['5 gon', 'grad'],
      ['5 gradians', 'grad'],
      ['5 Turns', 'turn'],
      ['5 m²', 'm²'],
      ['5 m^2', 'm²'],
      ['5 m ^ 3', 'm³'],
      ['5 cm3', 'cm³'],
      ['5 m³', 'm³'],
    ];
    for (const [t, unit] of cases) expect(parseQuantity(t)?.unit, t).toBe(unit);
  });
});

describe('QA2: convert rounds once', () => {
  // Independent reference: the decimal string parsed by the JS engine is the correctly rounded
  // nearest double to the true quotient. An integer times an exact integer factor, divided once,
  // is also correctly rounded, so the two must agree bit for bit.
  const exp10: [AnyUnit, AnyUnit, number][] = [
    ['cm', 'm', -2],
    ['mm', 'm', -3],
    ['mm', 'cm', -1],
    ['dm', 'm', -1],
    ['m', 'km', -3],
    ['cm', 'km', -5],
    ['mm', 'km', -6],
    ['cm²', 'm²', -4],
    ['mm²', 'cm²', -2],
    ['cm³', 'm³', -6],
    ['m', 'cm', 2],
    ['km', 'm', 3],
    ['m²', 'cm²', 4],
  ];

  it('integers between power-of-ten units give the nearest double of the decimal result', () => {
    for (const [from, to, e] of exp10) {
      for (let v = -2000; v <= 2000; v++) {
        const got = convert({ value: v, unit: from }, to).value;
        const want = Number(`${String(v)}e${String(e)}`);
        expect(
          Object.is(got, want) || got === want,
          `${String(v)} ${from} -> ${to}: ${String(got)} vs ${String(want)}`,
        ).toBe(true);
      }
    }
  });

  it('property: non-integer decimals stay within a few ulp of the reference (input decimal is itself rounded)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.integer({ min: 0, max: 4 }),
        (n, d) => {
          const text = `${String(n)}e-${String(d)}`;
          const x = Number(text);
          const got = convert({ value: x, unit: 'cm' }, 'm').value;
          const want = Number(`${String(n)}e-${String(d + 2)}`);
          const ulp = Math.max(Math.abs(want) * 4 * Number.EPSILON, Number.MIN_VALUE);
          expect(Math.abs(got - want)).toBeLessThanOrEqual(ulp);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('unit-to-same-unit and zero stay exact; sign of zero is kept', () => {
    for (const u of ALL_UNITS) {
      expect(convert({ value: 0.1 + 0.2, unit: u }, u).value).toBe(0.1 + 0.2);
      for (const w of ALL_UNITS) {
        if (!canConvert(u, w)) continue;
        expect(Object.is(convert({ value: -0, unit: u }, w).value, -0), `${u}->${w}`).toBe(true);
      }
    }
  });

  it('round trip over every compatible ordered pair, tight relative tolerance', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_UNITS),
        fc.constantFrom(...ALL_UNITS),
        fc.double({ min: -1e9, max: 1e9, noNaN: true }),
        (a, b, value) => {
          if (!canConvert(a, b)) {
            expect(() => convert({ value, unit: a }, b)).toThrow();
            return;
          }
          const back = convert(convert({ value, unit: a }, b), a).value;
          const tol = 1e-13 * Math.max(Math.abs(value), 1e-300);
          expect(Math.abs(back - value)).toBeLessThanOrEqual(
            tol + (Math.abs(value) < 1e-290 ? 1e-300 : 0),
          );
        },
      ),
      { numRuns: 5000 },
    );
  });

  it('unitKind throws on prototype names, never returns undefined', () => {
    for (const w of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(() => unitKind(w as AnyUnit), w).toThrow(TypeError);
      expect(isAnyUnit(w), w).toBe(false);
      expect(() => convert({ value: 1, unit: w as AnyUnit }, 'm'), w).toThrow(TypeError);
      expect(() => convert({ value: 1, unit: 'm' }, w as AnyUnit), w).toThrow(TypeError);
    }
  });
});

describe('QA2: recognition false-positive density stays negligible', () => {
  // Deterministic stand-in for the (now soundness-only) 'exact' branch of the 6-digit-decimals
  // property. Genuine tolerance matches of pi multiples and surds do occur for random decimals
  // (about one per few thousand draws at the defaults), so the bound is on the RATE, not zero.
  // A regression that widened recognition (a broken tolerance, ulp floor, or denominator search)
  // would raise the rate by orders of magnitude and fail here.
  function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  it('random 6-digit decimals in (-1, 1) are claimed by at most 0.5% of draws (exact) and 0.05% (fraction)', () => {
    const rnd = lcg(12345);
    const draws = 20000;
    let exact = 0;
    let fraction = 0;
    for (let i = 0; i < draws; i++) {
      const n = Math.floor(rnd() * 2_000_000) - 1_000_000;
      const x = (3 * n + 1) / 3_000_000; // never a decimal with <= 6 places
      if (recognizeExact(x, 'exact') !== null) exact++;
      if (recognizeExact(x, 'fraction') !== null) fraction++;
    }
    expect(exact).toBeLessThanOrEqual(draws * 0.005);
    // Only true p/q with q <= 100 can match; (3n+1)/3e6 with n drawn at random hits one rarely.
    expect(fraction).toBeLessThanOrEqual(draws * 0.0005);
  });

  it('every exact claim for those draws is sound against an independent evaluation', () => {
    const rnd = lcg(99);
    for (let i = 0; i < 5000; i++) {
      const x = (3 * (Math.floor(rnd() * 2_000_000) - 1_000_000) + 1) / 3_000_000;
      const claim = recognizeExact(x, 'exact');
      if (claim === null) continue;
      const m = /^(-)?(\d*)(π|√\d+)?(?:\/(\d+))?$/.exec(claim);
      // fraction p/q, p*pi/q, or p*sqrt(b)/q
      const sign = m?.[1] === '-' ? -1 : 1;
      const p = m?.[2] === '' || m?.[2] === undefined ? 1 : Number(m[2]);
      const kind = m?.[3];
      const q = Number(m?.[4] ?? 1);
      const base =
        kind === undefined ? 1 : kind === 'π' ? Math.PI : Math.sqrt(Number(kind.slice(1)));
      const surdMatch = /^(-)?(\d*)√(\d+)(?:\/(\d+))?$/.exec(claim);
      if (surdMatch !== null) {
        const sp = surdMatch[2] === '' ? 1 : Number(surdMatch[2]);
        const v = (sign * sp * Math.sqrt(Number(surdMatch[3]))) / Number(surdMatch[4] ?? 1);
        expect(Math.abs(v - x), claim).toBeLessThanOrEqual(1e-9 + 1e-12);
      } else {
        expect(m, claim).not.toBeNull();
        expect(Math.abs((sign * p * base) / q - x), claim).toBeLessThanOrEqual(1e-9 + 1e-12);
      }
    }
  });
});

describe('QA2: formatQuantity headline cases still hold after the fix commit', () => {
  it('acceptance examples', () => {
    expect(formatQuantity({ value: Math.PI, unit: 'rad' }, { style: 'pi' })).toBe('π rad');
    expect(formatQuantity({ value: (3 * Math.PI) / 4, unit: 'rad' }, { style: 'pi' })).toBe(
      '3π/4 rad',
    );
    expect(formatQuantity({ value: 3 * Math.SQRT2, unit: 'cm' }, { style: 'surd' })).toBe('3√2 cm');
    expect(formatQuantity({ value: 0.7071, unit: 'unit' }, { style: 'surd', precision: 2 })).toBe(
      '0.71 unit',
    );
    expect(
      formatQuantity(
        { value: 0.7071, unit: 'unit' },
        { style: 'surd', precision: 2, tolerance: 1e-3 },
      ),
    ).toBe('√2/2 unit');
    expect(formatQuantity({ value: 0.75, unit: 'm' }, { style: 'fraction' })).toBe('3/4 m');
  });

  it('parse of the headline strings', () => {
    expect(parseQuantity('5 cm')).toEqual({ value: 5, unit: 'cm' });
    expect(parseQuantity('2.5in')).toEqual({ value: 2.5, unit: 'in' });
    expect(parseQuantity('30°')).toEqual({ value: 30, unit: 'deg' });
    expect(parseQuantity('100 grad')).toEqual({ value: 100, unit: 'grad' });
    const pi6 = parseQuantity('π/6 rad');
    expect(pi6?.unit).toBe('rad');
    expect(pi6?.value).toBeCloseTo(Math.PI / 6, 15);
    for (const g of [
      '',
      ' ',
      'abc',
      '5',
      '5 xyz',
      'cm',
      '5 cm cm',
      '5 cm 6',
      '--5 cm',
      '1/0 m',
      'NaN m',
      'Infinity m',
    ]) {
      expect(parseQuantity(g), g).toBeNull();
    }
  });
});
