/**
 * Unit vocabulary and conversion.
 *
 * Dimensions are kept apart on purpose: a length never silently becomes an angle or an area,
 * and the abstract `unit` length (one math unit with no physical size) never silently becomes
 * centimetres. `convert` throws `UnitMismatchError` for such requests instead of guessing.
 */

export const LENGTH_UNITS = ['mm', 'cm', 'dm', 'm', 'km', 'in', 'ft', 'unit'] as const;
export const ANGLE_UNITS = ['rad', 'deg', 'grad', 'turn'] as const;

export type LengthUnit = (typeof LENGTH_UNITS)[number];
export type AngleUnit = (typeof ANGLE_UNITS)[number];
export type AreaUnit = `${LengthUnit}²`;
export type VolumeUnit = `${LengthUnit}³`;
export type AnyUnit = LengthUnit | AngleUnit | AreaUnit | VolumeUnit;
export type UnitKind = 'length' | 'angle' | 'area' | 'volume';

export interface Quantity {
  value: number;
  unit: AnyUnit;
}

export const AREA_UNITS: readonly AreaUnit[] = LENGTH_UNITS.map((u): AreaUnit => `${u}²`);
export const VOLUME_UNITS: readonly VolumeUnit[] = LENGTH_UNITS.map((u): VolumeUnit => `${u}³`);
export const ALL_UNITS: readonly AnyUnit[] = [
  ...LENGTH_UNITS,
  ...ANGLE_UNITS,
  ...AREA_UNITS,
  ...VOLUME_UNITS,
];

/** Size of one physical length unit in tenths of a millimetre. All exact integers. */
const TENTH_MM: Record<Exclude<LengthUnit, 'unit'>, number> = {
  mm: 10,
  cm: 100,
  dm: 1000,
  m: 10_000,
  km: 10_000_000,
  in: 254,
  ft: 3048,
};

/** How many of each angle unit make one full turn. */
const PER_TURN: Record<AngleUnit, number> = {
  turn: 1,
  deg: 360,
  grad: 400,
  rad: 2 * Math.PI,
};

interface UnitInfo {
  readonly kind: UnitKind;
  readonly base: LengthUnit | AngleUnit;
  readonly power: 1 | 2 | 3;
}

const INFO = new Map<string, UnitInfo>();
for (const u of LENGTH_UNITS) INFO.set(u, { kind: 'length', base: u, power: 1 });
for (const u of ANGLE_UNITS) INFO.set(u, { kind: 'angle', base: u, power: 1 });
for (const u of LENGTH_UNITS) INFO.set(`${u}²`, { kind: 'area', base: u, power: 2 });
for (const u of LENGTH_UNITS) INFO.set(`${u}³`, { kind: 'volume', base: u, power: 3 });

export function isAnyUnit(value: unknown): value is AnyUnit {
  return typeof value === 'string' && INFO.has(value);
}

function infoOf(unit: string): UnitInfo {
  const info = INFO.get(unit);
  if (info === undefined) throw new TypeError(`Unknown unit: ${String(unit)}`);
  return info;
}

export function unitKind(unit: AnyUnit): UnitKind {
  return infoOf(unit).kind;
}

/** Display symbol. Identical to the unit string, except degrees which use `°`. */
export function unitSymbol(unit: AnyUnit): string {
  return unit === 'deg' ? '°' : unit;
}

/** Thrown by `convert` when two units do not describe the same dimension and scale family. */
export class UnitMismatchError extends Error {
  readonly from: AnyUnit;
  readonly to: AnyUnit;
  constructor(from: AnyUnit, to: AnyUnit) {
    super(`Cannot convert ${from} to ${to}`);
    this.name = 'UnitMismatchError';
    this.from = from;
    this.to = to;
  }
}

/**
 * Scale turning a value in `from` into a value in `to`, as an exact numerator/denominator
 * pair, or null when the units are incompatible. Compatible means: same kind, and for
 * lengths/areas/volumes both physical or both the abstract `unit`. Keeping the pair
 * (instead of a precomputed quotient) lets `convert` compute `value * num / den`, which
 * rounds once and gives 0.57 for 57 cm in m rather than 0.5700000000000001.
 */
function scale(from: UnitInfo, to: UnitInfo): { num: number; den: number } | null {
  if (from.kind !== to.kind) return null;
  if (from.kind === 'angle') {
    return { num: PER_TURN[to.base as AngleUnit], den: PER_TURN[from.base as AngleUnit] };
  }
  const fromAbstract = from.base === 'unit';
  const toAbstract = to.base === 'unit';
  if (fromAbstract !== toAbstract) return null;
  if (fromAbstract) return { num: 1, den: 1 };
  const f = TENTH_MM[from.base as Exclude<LengthUnit, 'unit'>];
  const t = TENTH_MM[to.base as Exclude<LengthUnit, 'unit'>];
  return { num: f ** from.power, den: t ** from.power };
}

export function canConvert(from: AnyUnit, to: AnyUnit): boolean {
  return scale(infoOf(from), infoOf(to)) !== null;
}

/** Converts `q` to `to`. Throws `UnitMismatchError` for incompatible units. */
export function convert(q: Quantity, to: AnyUnit): Quantity {
  if (q.unit === to) return { value: q.value, unit: to };
  const s = scale(infoOf(q.unit), infoOf(to));
  if (s === null) throw new UnitMismatchError(q.unit, to);
  return { value: (q.value * s.num) / s.den, unit: to };
}
