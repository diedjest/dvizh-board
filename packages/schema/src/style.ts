/**
 * Colors, stroke and fill styles, and the theme file format (ARCHITECTURE.md sections 6.2 and 10.8).
 *
 * Records store `ColorRef`s, never resolved colors. A token resolves per theme at draw time, so a
 * theme change alters no record.
 */
import { z } from 'zod';
import { UnitInterval } from './primitives';

export const COLOR_TOKENS = [
  'ink.default',
  'ink.red',
  'ink.blue',
  'ink.green',
  'ink.orange',
  'ink.purple',
  'highlight.yellow',
  'highlight.green',
  'highlight.pink',
  'plot.1',
  'plot.2',
  'plot.3',
  'plot.4',
  'plot.5',
  'plot.6',
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

export const THEME_NAMES = ['light', 'dark', 'chalkboard'] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

const RGBA_RE = /^#[0-9a-fA-F]{8}$/;

/** `#RRGGBBAA`, exactly eight hex digits. */
export const RgbaHexSchema = z.custom<`#${string}`>(
  (value) => typeof value === 'string' && RGBA_RE.test(value),
  { error: 'Expected a color of the form #RRGGBBAA' },
);

export const ColorTokenSchema = z.enum(COLOR_TOKENS);

export const ColorRefSchema = z.union([
  z.strictObject({ token: ColorTokenSchema }),
  z.strictObject({ rgba: RgbaHexSchema }),
]);
export type ColorRef = z.infer<typeof ColorRefSchema>;

export const DASH_STYLES = ['solid', 'dashed', 'dotted'] as const;

export const StrokeStyleSchema = z.strictObject({
  color: ColorRefSchema,
  width: z.number().nonnegative(),
  dash: z.enum(DASH_STYLES),
  opacity: UnitInterval,
});
export type StrokeStyle = z.infer<typeof StrokeStyleSchema>;

export const FillStyleSchema = z.strictObject({
  color: ColorRefSchema.nullable(),
  opacity: UnitInterval,
  hatch: z.enum(['none', 'diagonal', 'cross']).optional(),
});
export type FillStyle = z.infer<typeof FillStyleSchema>;

export function defaultStrokeStyle(): StrokeStyle {
  return { color: { token: 'ink.default' }, width: 2, dash: 'solid', opacity: 1 };
}

export function defaultFillStyle(): FillStyle {
  return { color: null, opacity: 1 };
}

/**
 * The shape of `assets/themes/<name>.json`. `colors` must define every token (Zod 4 enum-keyed
 * records are exhaustive), so a theme can never be missing a color a record may reference.
 */
export const ThemeSchema = z.strictObject({
  name: z.enum(THEME_NAMES),
  dark: z.boolean(),
  colors: z.record(ColorTokenSchema, RgbaHexSchema),
  background: z.strictObject({
    paper: RgbaHexSchema,
    pattern: RgbaHexSchema,
  }),
});
export type Theme = z.infer<typeof ThemeSchema>;
