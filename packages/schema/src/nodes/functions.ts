/**
 * Definitions for scalar and function nodes (ARCHITECTURE.md section 6.5).
 *
 * Source strings are LaTeX handled by `@dvizh/expr`. Variables are fixed by the kind: `x` and `y`
 * for explicit and implicit curves, `t` for parametric, `\theta` for polar, `n` for sequences.
 */
import { z } from 'zod';
import { DomainSchema, NodeRefSchema, RangeSchema } from '../node-input';
import { AnyUnitSchema, NonBlankString, PositiveNumber } from '../primitives';

export const ANIMATION_MODES = ['off', 'loop', 'bounce'] as const;

/** A slider. `value`, `min`, `max` and `step` are plain numbers because the slider writes them. */
export const ParamDef = z
  .strictObject({
    value: z.number(),
    min: z.number(),
    max: z.number(),
    step: PositiveNumber,
    unit: AnyUnitSchema.optional(),
    /** `speed` is in slider units per second. */
    anim: z.strictObject({ mode: z.enum(ANIMATION_MODES), speed: PositiveNumber }),
  })
  .refine((d) => d.min <= d.max, { error: 'min must not exceed max', path: ['max'] });

/** A named scalar expression. */
export const ExprDef = z.strictObject({ src: NonBlankString });

/**
 * `dependent: 'y'` is `y = f(x)`; `'x'` is `x = f(y)`. `src` is the right-hand side only, and
 * `domain` restricts the independent variable.
 */
export const FnExplicitDef = z.strictObject({
  dependent: z.enum(['y', 'x']),
  src: NonBlankString,
  domain: DomainSchema,
});

/** `(xSrc, ySrc)` as functions of `t` over `range`. */
export const FnParametricDef = z.strictObject({
  xSrc: NonBlankString,
  ySrc: NonBlankString,
  range: RangeSchema,
});

/** `r = src(theta)` over `range`. */
export const FnPolarDef = z.strictObject({ src: NonBlankString, range: RangeSchema });

/** The curve `lhs = rhs`. */
export const FnImplicitDef = z.strictObject({ lhs: NonBlankString, rhs: NonBlankString });

/** The region `lhs op rhs`. Strict operators draw a dashed boundary. */
export const FnInequalityDef = z.strictObject({
  lhs: NonBlankString,
  op: z.enum(['<', '<=', '>', '>=']),
  rhs: NonBlankString,
});

/** `a_n = src(n)` for integer `n` in `range` (inclusive). */
export const FnSequenceDef = z.strictObject({ src: NonBlankString, range: RangeSchema });

/** The `order`-th derivative of a function node. */
export const FnDerivativeDef = z.strictObject({
  of: NodeRefSchema,
  order: z.int().min(1).max(10),
});

/** Signed area between the function node `of` and the x axis over `range`. */
export const FnIntegralAreaDef = z.strictObject({ of: NodeRefSchema, range: RangeSchema });
