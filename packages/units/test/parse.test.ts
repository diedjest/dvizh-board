import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ALL_UNITS, formatQuantity, parseQuantity, unitSymbol, type AnyUnit } from '../src/index';

function parsed(text: string): { value: number; unit: AnyUnit } {
  const q = parseQuantity(text);
  if (q === null) throw new Error(`expected "${text}" to parse`);
  return q;
}

describe('parseQuantity: accepted input', () => {
  it('parses the headline examples', () => {
    expect(parsed('5 cm')).toEqual({ value: 5, unit: 'cm' });
    expect(parsed('2.5in')).toEqual({ value: 2.5, unit: 'in' });
    expect(parsed('30°')).toEqual({ value: 30, unit: 'deg' });
    expect(parsed('100 grad')).toEqual({ value: 100, unit: 'grad' });
    const half = parsed('π/6 rad');
    expect(half.unit).toBe('rad');
    expect(half.value).toBeCloseTo(Math.PI / 6, 14);
  });

  it('parses every length and angle unit', () => {
    for (const u of [
      'mm',
      'cm',
      'dm',
      'm',
      'km',
      'in',
      'ft',
      'unit',
      'rad',
      'deg',
      'grad',
      'turn',
    ]) {
      expect(parsed(`7 ${u}`)).toEqual({ value: 7, unit: u });
    }
  });

  it('parses area and volume units in ², ³, ^2, ^3 and plain-digit spellings', () => {
    expect(parsed('4 cm²')).toEqual({ value: 4, unit: 'cm²' });
    expect(parsed('4 cm^2')).toEqual({ value: 4, unit: 'cm²' });
    expect(parsed('4 cm ^ 2')).toEqual({ value: 4, unit: 'cm²' });
    expect(parsed('4cm2')).toEqual({ value: 4, unit: 'cm²' });
    expect(parsed('8 m³')).toEqual({ value: 8, unit: 'm³' });
    expect(parsed('8 ft^3')).toEqual({ value: 8, unit: 'ft³' });
    expect(parsed('1 unit²')).toEqual({ value: 1, unit: 'unit²' });
  });

  it('accepts aliases and any letter case', () => {
    expect(parsed('5 CM')).toEqual({ value: 5, unit: 'cm' });
    expect(parsed('5 Inches')).toEqual({ value: 5, unit: 'in' });
    expect(parsed('5 feet')).toEqual({ value: 5, unit: 'ft' });
    expect(parsed('90 degrees')).toEqual({ value: 90, unit: 'deg' });
    expect(parsed('90 deg')).toEqual({ value: 90, unit: 'deg' });
    expect(parsed('2 radians')).toEqual({ value: 2, unit: 'rad' });
    expect(parsed('50 gon')).toEqual({ value: 50, unit: 'grad' });
    expect(parsed('0.25 turns')).toEqual({ value: 0.25, unit: 'turn' });
    expect(parsed('3 units')).toEqual({ value: 3, unit: 'unit' });
  });

  it('tolerates surrounding and inner whitespace, including nbsp', () => {
    expect(parsed('  5   cm  ')).toEqual({ value: 5, unit: 'cm' });
    expect(parsed('5 cm')).toEqual({ value: 5, unit: 'cm' });
    expect(parsed('30 °')).toEqual({ value: 30, unit: 'deg' });
    expect(parsed('\t7\nm')).toEqual({ value: 7, unit: 'm' });
  });

  it('parses signs, including the Unicode minus', () => {
    expect(parsed('-5 cm').value).toBe(-5);
    expect(parsed('+5 cm').value).toBe(5);
    expect(parsed('−5 cm').value).toBe(-5);
    expect(parsed('- 5 cm').value).toBe(-5);
    expect(parsed('-π/6 rad').value).toBeCloseTo(-Math.PI / 6, 14);
  });

  it('parses decimals, leading dot, trailing dot, exponent and decimal comma', () => {
    expect(parsed('.5 m').value).toBe(0.5);
    expect(parsed('5. m').value).toBe(5);
    expect(parsed('1e3 m').value).toBe(1000);
    expect(parsed('1.5E-2 m').value).toBe(0.015);
    expect(parsed('2,5 cm').value).toBe(2.5);
    expect(parsed('2,50 cm').value).toBe(2.5);
    expect(parsed('2,5000 cm').value).toBe(2.5);
  });

  it('rejects a comma followed by exactly three digits as an ambiguous thousands separator', () => {
    for (const text of ['1,000 m', '2,500 cm', '1,234 m', '1,234,567 m', '0,125 m']) {
      expect(parseQuantity(text), text).toBeNull();
    }
  });

  it('does not treat inherited Object.prototype names as units', () => {
    for (const name of [
      'constructor',
      'constructor2',
      'constructor^3',
      'toString',
      'valueOf',
      'hasOwnProperty',
      '__proto__',
      'isPrototypeOf',
    ]) {
      expect(parseQuantity(`5 ${name}`), name).toBeNull();
    }
  });

  it('parses π multiples, fractions and surds', () => {
    expect(parsed('π rad').value).toBe(Math.PI);
    expect(parsed('pi rad').value).toBe(Math.PI);
    expect(parsed('PI rad').value).toBe(Math.PI);
    expect(parsed('2π rad').value).toBeCloseTo(2 * Math.PI, 14);
    expect(parsed('2 pi rad').value).toBeCloseTo(2 * Math.PI, 14);
    expect(parsed('2*π rad').value).toBeCloseTo(2 * Math.PI, 14);
    expect(parsed('3π/4 rad').value).toBeCloseTo((3 * Math.PI) / 4, 14);
    expect(parsed('1/2 m').value).toBe(0.5);
    expect(parsed('-3/4 ft').value).toBe(-0.75);
    expect(parsed('√2 m').value).toBeCloseTo(Math.SQRT2, 14);
    expect(parsed('3√2 m').value).toBeCloseTo(3 * Math.SQRT2, 14);
    expect(parsed('√2/2 m').value).toBeCloseTo(Math.SQRT1_2, 14);
    expect(parsed('sqrt(3)/2 m').value).toBeCloseTo(Math.sqrt(3) / 2, 14);
    expect(parsed('2 sqrt3 / 3 m').value).toBeCloseTo((2 * Math.sqrt(3)) / 3, 14);
    expect(parsed('√(8) m').value).toBeCloseTo(Math.sqrt(8), 14);
    expect(parsed('π / 6 rad').value).toBeCloseTo(Math.PI / 6, 14);
  });

  it('does not confuse the "in" unit or the "pi" word with each other', () => {
    expect(parsed('3 in')).toEqual({ value: 3, unit: 'in' });
    expect(parsed('2 pi in').unit).toBe('in');
  });

  it('uses defaultUnit only for unit-less input', () => {
    expect(parseQuantity('5')).toBeNull();
    expect(parseQuantity('5', 'cm')).toEqual({ value: 5, unit: 'cm' });
    expect(parseQuantity('5 m', 'cm')).toEqual({ value: 5, unit: 'm' });
    expect(parseQuantity('π/2', 'rad')?.value).toBeCloseTo(Math.PI / 2, 14);
    expect(parseQuantity('abc', 'cm')).toBeNull();
    expect(parseQuantity('', 'cm')).toBeNull();
  });
});

describe('parseQuantity: garbage returns null', () => {
  const garbage = [
    '',
    '   ',
    'abc',
    'cm',
    '5',
    'π',
    '5 xyz',
    '5 cm cm',
    '5 cm 3',
    '5 c m',
    '5 cm²²',
    '5 cm⁴',
    '5 cm^4',
    '5 cm ² ',
    '--5 cm',
    '+-5 cm',
    '5 - 3 cm',
    '5 + 3 cm',
    '2 3 cm',
    '5 °C',
    '30°²',
    '30 rad^2',
    '30 deg3',
    '1/0 m',
    '1/ m',
    '/2 m',
    '1/2/3 m',
    '1/2π rad',
    'π/ rad',
    '√ m',
    '√-2 m',
    '√(2 m',
    '√2) m',
    'sqrt m',
    '1e999 m',
    '1e m',
    '5,5,5 cm',
    '1,000 2 cm',
    'NaN m',
    'Infinity m',
    '0x10 m',
    '5 cm; drop table',
    'eval(1) m',
    '()',
    '5%',
    '5 /* */ cm',
    '5 cm\u0000',
  ];

  it.each(garbage)('rejects %j', (text) => {
    expect(parseQuantity(text)).toBeNull();
  });

  it('rejects non-string input from untyped callers', () => {
    expect(parseQuantity(undefined as unknown as string)).toBeNull();
    expect(parseQuantity(null as unknown as string)).toBeNull();
    expect(parseQuantity(5 as unknown as string)).toBeNull();
    expect(parseQuantity({} as unknown as string)).toBeNull();
  });

  it('never throws and never returns a non-finite value, whatever the input', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        const q = parseQuantity(text);
        if (q !== null) expect(Number.isFinite(q.value)).toBe(true);
      }),
      { numRuns: 3000 },
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[0-9a-zA-Z .,+\-*/^()π√°²³e]{0,16}$/), (text) => {
        const q = parseQuantity(text);
        if (q !== null) expect(Number.isFinite(q.value)).toBe(true);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('parseQuantity: round trips', () => {
  it('property: "<number> <symbol>" parses back to the same number and unit', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e12, max: 1e12, noNaN: true }),
        fc.constantFrom(...ALL_UNITS),
        (value, unit) => {
          const text = `${value} ${unitSymbol(unit)}`;
          const q = parseQuantity(text);
          expect(q).toEqual({ value: value + 0, unit }); // +0 folds -0, which prints as "0"
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('property: exact-style formatted text parses back within the recognition tolerance', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -60, max: 60 }),
        fc.integer({ min: 1, max: 24 }),
        fc.constantFrom('fraction', 'pi', 'surd', 'exact'),
        fc.constantFrom('rad', 'deg', 'cm', 'unit'),
        (p, q, style, unit) => {
          const value = (p / q) * (style === 'pi' ? Math.PI : style === 'surd' ? Math.SQRT2 : 1);
          const text = formatQuantity({ value, unit }, { style, precision: 12 });
          const back = parseQuantity(text);
          expect(back?.unit).toBe(unit);
          expect(Math.abs((back?.value ?? NaN) - value)).toBeLessThanOrEqual(1e-9);
        },
      ),
      { numRuns: 1000 },
    );
  });
});
