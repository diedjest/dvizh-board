/**
 * Color helpers for the color picker: pure functions over `ColorRef`.
 *
 * A `ColorRef` is a theme token (it follows the page theme) or a custom `#RRGGBBAA` (the same in
 * every theme). The picker shows tokens resolved against the shown page's theme, so a swatch is
 * what the stroke will look like on this page.
 */
import { ColorRefSchema, type ColorRef, type ColorToken, type Theme } from '@dvizh/schema';

/** The swatches of the palette, in rows: the ink colors, then the plot colors. */
export const PALETTE_ROWS: readonly (readonly ColorToken[])[] = [
  ['ink.default', 'ink.red', 'ink.orange', 'ink.green', 'ink.blue', 'ink.purple'],
  ['plot.1', 'plot.2', 'plot.3', 'plot.4', 'plot.5', 'plot.6'],
];

/** How many recently used colors are kept. */
export const MAX_RECENT_COLORS = 8;

const HEX_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Reads `#RGB`, `#RGBA`, `#RRGGBB` or `#RRGGBBAA` (the `#` is optional, case does not matter) and
 * returns the stored form `#RRGGBBAA` in upper case; a missing alpha is opaque. `null` when the
 * text is anything else.
 */
export function parseHex(text: string): `#${string}` | null {
  const match = HEX_RE.exec(text.trim());
  if (match === null) return null;
  let digits = (match[1] as string).toUpperCase();
  if (digits.length <= 4) digits = [...digits].map((d) => d + d).join('');
  if (digits.length === 6) digits += 'FF';
  return `#${digits}`;
}

/** The custom color for a hex text, or `null`. */
export function customColor(text: string): ColorRef | null {
  const rgba = parseHex(text);
  if (rgba === null) return null;
  const parsed = ColorRefSchema.safeParse({ rgba });
  return parsed.success ? parsed.data : null;
}

/** The CSS color a reference shows as on `theme`. */
export function cssColor(color: ColorRef, theme: Theme): string {
  if ('rgba' in color) return color.rgba;
  return theme.colors[color.token];
}

export function sameColor(a: ColorRef | null, b: ColorRef | null): boolean {
  if (a === null || b === null) return a === b;
  if ('token' in a) return 'token' in b && a.token === b.token;
  return 'rgba' in b && a.rgba.toUpperCase() === b.rgba.toUpperCase();
}

/** `recent` with `color` first and its earlier entry removed, cut to `MAX_RECENT_COLORS`. */
export function pushRecent(recent: readonly ColorRef[], color: ColorRef): ColorRef[] {
  const rest = recent.filter((entry) => !sameColor(entry, color));
  return [color, ...rest].slice(0, MAX_RECENT_COLORS);
}

/** The colors in saved preferences: whatever validates, at most `MAX_RECENT_COLORS`, no repeats. */
export function decodeRecent(value: unknown): ColorRef[] {
  if (!Array.isArray(value)) return [];
  const out: ColorRef[] = [];
  for (const entry of value as unknown[]) {
    const parsed = ColorRefSchema.safeParse(entry);
    if (parsed.success && !out.some((kept) => sameColor(kept, parsed.data))) out.push(parsed.data);
    if (out.length === MAX_RECENT_COLORS) break;
  }
  return out;
}

/** The text of a color for a field: the hex of a custom color, the token's resolved hex otherwise. */
export function hexText(color: ColorRef, theme: Theme): string {
  const css = cssColor(color, theme);
  return css.length === 9 && css.endsWith('FF') ? css.slice(0, 7) : css;
}
