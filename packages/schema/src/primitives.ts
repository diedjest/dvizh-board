/**
 * Small reusable Zod building blocks. Zod 4 numbers already reject NaN and +-Infinity.
 */
import { z } from 'zod';
import { ALL_UNITS, ANGLE_UNITS, AREA_UNITS, LENGTH_UNITS, VOLUME_UNITS } from '@dvizh/units';

export const FiniteNumber = z.number();
export const NonNegativeNumber = z.number().nonnegative();
export const PositiveNumber = z.number().positive();
export const UnitInterval = z.number().min(0).max(1);
export const NonNegativeInt = z.int().nonnegative();
export const PositiveInt = z.int().positive();

export const Vec2Schema = z.tuple([z.number(), z.number()]);
export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
export type Vec2Tuple = z.infer<typeof Vec2Schema>;
export type Vec3Tuple = z.infer<typeof Vec3Schema>;

/** A non-empty string that is not only whitespace. */
export const NonBlankString = z.string().refine((s) => s.trim().length > 0, {
  error: 'Must not be blank',
});

export const LengthUnitSchema = z.enum(LENGTH_UNITS);
export const AngleUnitSchema = z.enum(ANGLE_UNITS);
export const AreaUnitSchema = z.enum(AREA_UNITS);
export const VolumeUnitSchema = z.enum(VOLUME_UNITS);
export const AnyUnitSchema = z.enum(ALL_UNITS);
