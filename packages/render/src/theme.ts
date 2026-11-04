/**
 * Theme resolution (ARCHITECTURE.md sections 6.2 and 10.8).
 *
 * Records store `ColorRef`s, never resolved colors. `resolveColor` turns a reference into a CSS
 * color at draw time, so switching theme only repaints: no record changes. The theme tables
 * themselves (`assets/themes/*.json`, validated against `ThemeSchema`) come from `@dvizh/schema`.
 */
import type { DrawColorRef } from '@dvizh/draw';
import {
  COLOR_TOKENS,
  THEMES,
  getTheme,
  type ColorToken,
  type PageBackground,
  type Theme,
} from '@dvizh/schema';

type Rgba = Theme['background']['paper'];

const RGBA_RE = /^#[0-9a-fA-F]{8}$/;
const TOKEN_SET: ReadonlySet<string> = new Set(COLOR_TOKENS);

/**
 * Resolves a color reference against a theme (section 10.8).
 *
 * - `{ token }` looks the token up in the theme, so `ink.default` is light on a dark board.
 * - `{ rgba }` is used verbatim in every theme.
 *
 * Input that does not conform (an unknown token, a malformed `rgba`, which only corrupt data can
 * produce) resolves to the theme's default ink instead of throwing, so one bad record cannot
 * blank a whole canvas. A canvas would otherwise silently keep its previous style on a bad string.
 */
export function resolveColor(ref: DrawColorRef, theme: Theme): string {
  return resolveRgba(ref, theme);
}

function resolveRgba(ref: DrawColorRef, theme: Theme): Rgba {
  if (typeof ref !== 'object' || ref === null) return theme.colors['ink.default'];
  if ('rgba' in ref) {
    const value: unknown = ref.rgba;
    if (typeof value === 'string' && RGBA_RE.test(value)) return value as Rgba;
  } else {
    const token: unknown = ref.token;
    if (typeof token === 'string' && TOKEN_SET.has(token)) {
      return theme.colors[token as ColorToken];
    }
  }
  return theme.colors['ink.default'];
}

/** A `resolveColor` bound to one theme, as `PlaneRenderContext.resolveColor` wants it. */
export function colorResolver(theme: Theme): (ref: DrawColorRef) => string {
  return (ref) => resolveColor(ref, theme);
}

// --- Color math ---------------------------------------------------------------------------------

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** Reads `#RRGGBBAA` (alpha ignored). Callers pass validated strings. */
function parseRgb(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function toHex(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance(color: string): number {
  const { r, g, b } = parseRgb(color);
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `from` moved `amount` (0..1) toward `to`, opaque. */
function mix(from: string, to: string, amount: number): Rgba {
  const a = parseRgb(from);
  const b = parseRgb(to);
  const lerp = (x: number, y: number): number => x + (y - x) * amount;
  return `#${toHex(lerp(a.r, b.r))}${toHex(lerp(a.g, b.g))}${toHex(lerp(a.b, b.b))}FF`;
}

/** Below this luminance white text has more contrast than black: the paper counts as dark. */
const DARK_PAPER_LUMINANCE = 0.179;
/** Minimum contrast between default ink and the paper (WCAG AA for text). */
export const MIN_INK_CONTRAST = 4.5;
/** How far from the paper toward the ink a pattern color derived from a paper override lies. */
const DERIVED_PATTERN_MIX = 0.2;
const BLACK: Rgba = '#000000FF';
const WHITE: Rgba = '#FFFFFFFF';

/**
 * The default ink to use on `paper`: `preferred` when it reads well enough, otherwise the best of
 * the light and dark theme inks, otherwise plain black or white. Black or white always reaches
 * `MIN_INK_CONTRAST` (the worst paper, at the luminance where the two meet, still gives 4.58).
 */
function visibleInk(preferred: Rgba, paper: string): Rgba {
  if (contrastRatio(preferred, paper) >= MIN_INK_CONTRAST) return preferred;
  const candidates = [
    THEMES.light.colors['ink.default'],
    THEMES.dark.colors['ink.default'],
    BLACK,
    WHITE,
  ];
  let best = candidates[0] ?? BLACK;
  for (const candidate of candidates) {
    if (contrastRatio(candidate, paper) >= MIN_INK_CONTRAST) return candidate;
    if (contrastRatio(candidate, paper) > contrastRatio(best, paper)) best = candidate;
  }
  return best;
}

/**
 * The theme a page is drawn with: the page's named theme, then its color overrides.
 *
 * A theme is a draw-time lookup table, so this derives a new table and never touches a record.
 *
 * - `colorOverride` replaces the paper. When its darkness disagrees with the theme, the token set
 *   of the light or dark theme that matches the paper is used, so tokens keep their meaning. Then,
 *   if `ink.default` still has less than `MIN_INK_CONTRAST` against the paper, it is replaced by
 *   the first of the light ink, the dark ink, black and white that does: default ink stays visible
 *   on any paper. Only the paper's RGB counts; its alpha is ignored.
 * - `patternColorOverride` replaces the pattern color. Without it, a paper override derives a
 *   pattern color from paper and ink, because the theme's own pattern color was chosen for its paper.
 */
export function resolvePageTheme(
  background: Pick<PageBackground, 'theme' | 'colorOverride' | 'patternColorOverride'>,
): Theme {
  const base = getTheme(background.theme);
  if (background.colorOverride === null && background.patternColorOverride === null) return base;

  let colors = base.colors;
  let paper: Rgba = base.background.paper;
  let dark = base.dark;

  if (background.colorOverride !== null) {
    paper = resolveRgba(background.colorOverride, base);
    dark = relativeLuminance(paper) < DARK_PAPER_LUMINANCE;
    if (dark !== base.dark) colors = (dark ? THEMES.dark : THEMES.light).colors;
    const ink = visibleInk(colors['ink.default'], paper);
    if (ink !== colors['ink.default']) colors = { ...colors, 'ink.default': ink };
  }

  const pattern =
    background.patternColorOverride !== null
      ? resolveRgba(background.patternColorOverride, base)
      : background.colorOverride !== null
        ? mix(paper, colors['ink.default'], DERIVED_PATTERN_MIX)
        : base.background.pattern;

  const derived: Theme = {
    name: base.name,
    dark,
    colors: { ...colors },
    background: { paper, pattern },
  };
  Object.freeze(derived.colors);
  Object.freeze(derived.background);
  return Object.freeze(derived);
}
