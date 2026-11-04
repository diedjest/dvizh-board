/**
 * The shipped themes (ARCHITECTURE.md section 10.8). Tokens live in `assets/themes/*.json`; this
 * module loads them once, validates them against `ThemeSchema` and freezes them, so a theme that
 * is missing a token cannot ship and nothing can mutate one at runtime.
 *
 * Themes are draw-time lookup tables. Records store `ColorRef`s and never a resolved color, so
 * choosing another theme alters no record.
 */
import chalkboardFile from '../../../assets/themes/chalkboard.json';
import darkFile from '../../../assets/themes/dark.json';
import lightFile from '../../../assets/themes/light.json';
import { ThemeSchema, type Theme, type ThemeName } from './style';

function freezeTheme(theme: Theme): Theme {
  Object.freeze(theme.colors);
  Object.freeze(theme.background);
  return Object.freeze(theme);
}

/** The three shipped themes, validated and deeply frozen. */
export const THEMES: Readonly<Record<ThemeName, Theme>> = Object.freeze({
  light: freezeTheme(ThemeSchema.parse(lightFile)),
  dark: freezeTheme(ThemeSchema.parse(darkFile)),
  chalkboard: freezeTheme(ThemeSchema.parse(chalkboardFile)),
});

/** The theme with this name. An unknown name (corrupt data) falls back to `light`. */
export function getTheme(name: ThemeName): Theme {
  return Object.hasOwn(THEMES, name) ? THEMES[name] : THEMES.light;
}
