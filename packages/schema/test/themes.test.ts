import { describe, expect, it } from 'vitest';
import chalkboard from '../../../assets/themes/chalkboard.json';
import dark from '../../../assets/themes/dark.json';
import light from '../../../assets/themes/light.json';
import {
  COLOR_TOKENS,
  THEMES,
  THEME_NAMES,
  ThemeSchema,
  getTheme,
  type ThemeName,
} from '../src/index';

const THEME_FILES: Record<ThemeName, unknown> = { light, dark, chalkboard };

/** A fresh deep copy, so a test can mutate it. */
function load(name: ThemeName): unknown {
  return JSON.parse(JSON.stringify(THEME_FILES[name]));
}

/** Relative luminance of a `#RRGGBBAA` color, ignoring alpha. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('default themes (assets/themes)', () => {
  it('ships light, dark and chalkboard', () => {
    expect([...THEME_NAMES]).toEqual(['light', 'dark', 'chalkboard']);
  });

  describe.each(THEME_NAMES)('%s', (name: ThemeName) => {
    const raw = load(name);

    it('satisfies ThemeSchema and is named after its file', () => {
      const result = ThemeSchema.safeParse(raw);
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
      expect((raw as { name: string }).name).toBe(name);
    });

    it('defines every color token, and only those', () => {
      const colors = (raw as { colors: Record<string, string> }).colors;
      expect(Object.keys(colors).sort()).toEqual([...COLOR_TOKENS].sort());
    });

    it('keeps default ink readable on the paper (contrast >= 4.5)', () => {
      const t = raw as {
        colors: Record<string, string>;
        background: { paper: string; pattern: string };
      };
      expect(
        contrast(t.colors['ink.default'] as string, t.background.paper),
      ).toBeGreaterThanOrEqual(4.5);
    });

    it('rejects a copy missing a token', () => {
      const copy = JSON.parse(JSON.stringify(raw)) as { colors: Record<string, string> };
      delete copy.colors['plot.6'];
      expect(ThemeSchema.safeParse(copy).success).toBe(false);
    });
  });

  it('the dark flag matches the paper luminance', () => {
    for (const name of THEME_NAMES) {
      const t = load(name) as { dark: boolean; background: { paper: string } };
      expect(luminance(t.background.paper) < 0.18).toBe(t.dark);
    }
  });

  it('the three themes differ', () => {
    const papers = THEME_NAMES.map(
      (n) => (load(n) as { background: { paper: string } }).background.paper,
    );
    expect(new Set(papers).size).toBe(3);
  });

  it('ThemeSchema rejects malformed themes', () => {
    const light = load('light') as Record<string, unknown>;
    for (const bad of [
      { ...light, name: 'sepia' },
      { ...light, dark: 'no' },
      { ...light, extra: 1 },
      { ...light, background: { paper: '#FFF', pattern: '#C9CED6FF' } },
      { ...light, colors: { ...(light['colors'] as object), 'ink.red': 'red' } },
      { ...light, colors: { ...(light['colors'] as object), 'ink.pink': '#FF00FFFF' } },
    ]) {
      expect(ThemeSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('THEMES and getTheme', () => {
  it('load every shipped theme file, validated and named after its key', () => {
    expect(Object.keys(THEMES).sort()).toEqual([...THEME_NAMES].sort());
    for (const name of THEME_NAMES) {
      expect(THEMES[name].name).toBe(name);
      expect(THEMES[name]).toEqual(THEME_FILES[name]);
      expect(Object.keys(THEMES[name].colors).sort()).toEqual([...COLOR_TOKENS].sort());
    }
  });

  it('are deeply frozen, so no caller can recolor a theme at runtime', () => {
    expect(Object.isFrozen(THEMES)).toBe(true);
    for (const name of THEME_NAMES) {
      const theme = THEMES[name];
      expect(Object.isFrozen(theme)).toBe(true);
      expect(Object.isFrozen(theme.colors)).toBe(true);
      expect(Object.isFrozen(theme.background)).toBe(true);
      expect(() => {
        (theme.colors as Record<string, string>)['ink.default'] = '#FF0000FF';
      }).toThrow(TypeError);
    }
  });

  it('getTheme returns the named theme and falls back to light for corrupt names', () => {
    for (const name of THEME_NAMES) expect(getTheme(name)).toBe(THEMES[name]);
    for (const bad of ['sepia', '', '__proto__', 'constructor', 'toString']) {
      expect(getTheme(bad as ThemeName)).toBe(THEMES.light);
    }
  });
});
