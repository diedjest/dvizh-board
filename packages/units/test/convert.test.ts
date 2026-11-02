import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALL_UNITS,
  ANGLE_UNITS,
  AREA_UNITS,
  LENGTH_UNITS,
  UnitMismatchError,
  VOLUME_UNITS,
  canConvert,
  convert,
  isAnyUnit,
  unitKind,
  unitSymbol,
  type AnyUnit,
} from '../src/index';

const PAIRS: [AnyUnit, AnyUnit][] = ALL_UNITS.flatMap((a) =>
  ALL_UNITS.filter((b) => canConvert(a, b)).map((b): [AnyUnit, AnyUnit] => [a, b]),
);

/** Relative error bound for a few float multiplications; plus an absolute floor for denormals. */
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-12 * Math.abs(b) + 1e-300;

describe('unit catalogue', () => {
  it('has the documented members', () => {
    expect(LENGTH_UNITS).toEqual(['mm', 'cm', 'dm', 'm', 'km', 'in', 'ft', 'unit']);
    expect(ANGLE_UNITS).toEqual(['rad', 'deg', 'grad', 'turn']);
    expect(AREA_UNITS).toContain('cm²');
    expect(VOLUME_UNITS).toContain('ft³');
    expect(ALL_UNITS).toHaveLength(8 + 4 + 8 + 8);
  });

  it('classifies units and rejects non-units', () => {
    expect(unitKind('cm')).toBe('length');
    expect(unitKind('grad')).toBe('angle');
    expect(unitKind('in²')).toBe('area');
    expect(unitKind('unit³')).toBe('volume');
    expect(isAnyUnit('cm')).toBe(true);
    expect(isAnyUnit('cm⁴')).toBe(false);
    expect(isAnyUnit(5)).toBe(false);
    expect(unitSymbol('deg')).toBe('°');
    expect(unitSymbol('m²')).toBe('m²');
  });
});

describe('convert: known values', () => {
  const v = (value: number, from: AnyUnit, to: AnyUnit): number =>
    convert({ value, unit: from }, to).value;

  it('converts lengths', () => {
    expect(v(1, 'm', 'cm')).toBe(100);
    expect(v(1, 'km', 'm')).toBe(1000);
    expect(v(1, 'dm', 'mm')).toBe(100);
    expect(v(1, 'in', 'cm')).toBeCloseTo(2.54, 12);
    expect(v(1, 'ft', 'in')).toBeCloseTo(12, 12);
    expect(v(5, 'cm', 'mm')).toBe(50);
    expect(v(2.5, 'unit', 'unit')).toBe(2.5);
  });

  it('converts angles', () => {
    expect(v(180, 'deg', 'rad')).toBeCloseTo(Math.PI, 12);
    expect(v(100, 'grad', 'deg')).toBeCloseTo(90, 12);
    expect(v(1, 'turn', 'deg')).toBe(360);
    expect(v(1, 'turn', 'grad')).toBe(400);
    expect(v(Math.PI / 6, 'rad', 'deg')).toBeCloseTo(30, 12);
  });

  it('converts areas and volumes by the square and cube of the length factor', () => {
    expect(v(1, 'm²', 'cm²')).toBe(10_000);
    expect(v(1, 'ft²', 'in²')).toBeCloseTo(144, 10);
    expect(v(1, 'km³', 'm³')).toBe(1e9);
    expect(v(1, 'in³', 'cm³')).toBeCloseTo(2.54 ** 3, 10);
  });

  it('returns the identical value for identical units', () => {
    expect(convert({ value: 0.1 + 0.2, unit: 'cm' }, 'cm')).toEqual({
      value: 0.1 + 0.2,
      unit: 'cm',
    });
  });

  it('does not mutate its input', () => {
    const q = { value: 3, unit: 'm' as const };
    convert(q, 'cm');
    expect(q).toEqual({ value: 3, unit: 'm' });
  });

  it('passes NaN and infinities through', () => {
    expect(Number.isNaN(v(NaN, 'cm', 'm'))).toBe(true);
    expect(v(Infinity, 'cm', 'm')).toBe(Infinity);
  });
});

describe('convert: incompatible units', () => {
  it('throws UnitMismatchError across dimensions', () => {
    expect(() => convert({ value: 1, unit: 'cm' }, 'deg')).toThrow(UnitMismatchError);
    expect(() => convert({ value: 1, unit: 'cm' }, 'cm²')).toThrow(UnitMismatchError);
    expect(() => convert({ value: 1, unit: 'm²' }, 'm³')).toThrow(UnitMismatchError);
    expect(() => convert({ value: 1, unit: 'rad' }, 'm')).toThrow(UnitMismatchError);
  });

  it('never equates the abstract unit with a physical length', () => {
    expect(canConvert('unit', 'cm')).toBe(false);
    expect(canConvert('cm', 'unit')).toBe(false);
    expect(canConvert('unit²', 'm²')).toBe(false);
    expect(canConvert('unit', 'unit')).toBe(true);
    expect(canConvert('unit²', 'unit²')).toBe(true);
    expect(() => convert({ value: 1, unit: 'unit' }, 'cm')).toThrow(UnitMismatchError);
  });

  it('carries the offending units on the error', () => {
    try {
      convert({ value: 1, unit: 'cm' }, 'deg');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(UnitMismatchError);
      expect((e as UnitMismatchError).from).toBe('cm');
      expect((e as UnitMismatchError).to).toBe('deg');
    }
  });

  it('throws TypeError for strings that are not units (untyped callers)', () => {
    expect(() => convert({ value: 1, unit: 'furlong' as AnyUnit }, 'cm')).toThrow(TypeError);
    expect(() => convert({ value: 1, unit: 'cm' }, 'furlong' as AnyUnit)).toThrow(TypeError);
  });
});

describe('convert: round trip', () => {
  it('covers every compatible pair of the 28 units (166 ordered pairs)', () => {
    // 4x4 angle pairs, plus per dimension (length, area, volume): 7 physical units pairwise and the abstract unit with itself.
    expect(PAIRS.length).toBe(4 * 4 + 3 * (7 * 7 + 1));
  });

  it('is symmetric: a to b is convertible iff b to a is', () => {
    for (const a of ALL_UNITS) {
      for (const b of ALL_UNITS) expect(canConvert(a, b)).toBe(canConvert(b, a));
    }
  });

  it('property: convert(convert(q, b), a) == q for all unit pairs', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PAIRS),
        fc.double({ min: -1e9, max: 1e9, noNaN: true }),
        ([a, b], value) => {
          const there = convert({ value, unit: a }, b);
          expect(there.unit).toBe(b);
          const back = convert(there, a);
          expect(back.unit).toBe(a);
          expect(close(back.value, value)).toBe(true);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('property: conversion is linear and sign-symmetric', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PAIRS),
        fc.double({ min: 1e-6, max: 1e6, noNaN: true }),
        ([a, b], value) => {
          const pos = convert({ value, unit: a }, b).value;
          const neg = convert({ value: -value, unit: a }, b).value;
          expect(neg).toBe(-pos);
          const double = convert({ value: 2 * value, unit: a }, b).value;
          expect(close(double, 2 * pos)).toBe(true);
        },
      ),
    );
  });

  it('rounds once: common decimal conversions give the nearest double', () => {
    expect(convert({ value: 57, unit: 'cm' }, 'm').value).toBe(0.57);
    expect(convert({ value: 3, unit: 'mm' }, 'm').value).toBe(0.003);
    expect(convert({ value: 7, unit: 'cm' }, 'm').value).toBe(0.07);
    expect(convert({ value: 57, unit: 'cm²' }, 'm²').value).toBe(0.0057);
    expect(convert({ value: 90, unit: 'deg' }, 'turn').value).toBe(0.25);
  });

  it('property: converting through a third unit agrees with converting directly', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PAIRS),
        fc.constantFrom(...ALL_UNITS),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        ([a, b], mid, value) => {
          fc.pre(canConvert(a, mid) && canConvert(mid, b));
          const direct = convert({ value, unit: a }, b).value;
          const via = convert(convert({ value, unit: a }, mid), b).value;
          expect(Math.abs(direct - via)).toBeLessThanOrEqual(1e-12 * Math.abs(direct) + 1e-300);
        },
      ),
    );
  });
});
