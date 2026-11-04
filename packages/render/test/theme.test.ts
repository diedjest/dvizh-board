import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COLOR_TOKENS,
  THEMES,
  THEME_NAMES,
  type ColorRef,
  type FillStyle,
  type PageBackground,
  type StrokeStyle,
  type ThemeName,
} from '@dvizh/schema';
import {
  MIN_INK_CONTRAST,
  colorResolver,
  contrastRatio,
  relativeLuminance,
  resolveColor,
  resolvePageTheme,
} from '../src/index';

function background(over: Partial<PageBackground> = {}): PageBackground {
  return {
    pattern: 'grid',
    spacing: 40,
    subdivisions: 5,
    theme: 'light',
    colorOverride: null,
    patternColorOverride: null,
    ...over,
  };
}

describe('contrast helpers', () => {
  it('know black, white and identity', () => {
    expect(contrastRatio('#000000FF', '#FFFFFFFF')).toBeCloseTo(21, 9);
    expect(contrastRatio('#FFFFFFFF', '#000000FF')).toBeCloseTo(21, 9);
    expect(contrastRatio('#336699FF', '#336699FF')).toBeCloseTo(1, 12);
    expect(relativeLuminance('#000000FF')).toBe(0);
    expect(relativeLuminance('#FFFFFFFF')).toBeCloseTo(1, 12);
  });
});

describe('resolveColor', () => {
  it('resolves every token in every theme to the theme file value', () => {
    for (const name of THEME_NAMES) {
      const theme = THEMES[name];
      for (const token of COLOR_TOKENS) {
        expect(resolveColor({ token }, theme)).toBe(theme.colors[token]);
      }
    }
  });

  it('gives the same ink token a different color in different themes', () => {
    const inks = new Set(
      THEME_NAMES.map((name) => resolveColor({ token: 'ink.default' }, THEMES[name])),
    );
    expect(inks.size).toBe(3);
    // Every ink and plot token differs between the light theme and each dark one (highlights are
    // shared marker colors and may coincide).
    for (const token of COLOR_TOKENS) {
      if (token.startsWith('highlight')) continue;
      const light = resolveColor({ token }, THEMES.light);
      expect(resolveColor({ token }, THEMES.dark), token).not.toBe(light);
      expect(resolveColor({ token }, THEMES.chalkboard), token).not.toBe(light);
    }
  });

  it('uses an rgba color verbatim in every theme', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^#[0-9a-fA-F]{8}$/),
        fc.constantFrom(...THEME_NAMES),
        (rgba, name) => {
          expect(resolveColor({ rgba: rgba as `#${string}` }, THEMES[name])).toBe(rgba);
        },
      ),
    );
  });

  it('falls back to the default ink for corrupt references instead of throwing', () => {
    const theme = THEMES.dark;
    const ink = theme.colors['ink.default'];
    for (const bad of [
      { token: 'ink.pink' },
      { token: '' },
      { token: '__proto__' },
      { token: 'constructor' },
      { token: 'toString' },
      { token: 'hasOwnProperty' },
      { rgba: 'red' },
      { rgba: '#FFF' },
      { rgba: '#12345' },
      { rgba: '#GGGGGGGG' },
      { rgba: '#FFFFFFFFFF' },
      { rgba: '' },
      {},
      null,
      undefined,
      42,
      'ink.default',
      { token: 7 },
      { rgba: 7 },
      { rgba: null },
    ]) {
      expect(resolveColor(bad as unknown as ColorRef, theme), JSON.stringify(bad)).toBe(ink);
    }
  });

  it('colorResolver binds a theme', () => {
    const resolve = colorResolver(THEMES.chalkboard);
    expect(resolve({ token: 'ink.red' })).toBe(THEMES.chalkboard.colors['ink.red']);
    expect(resolve({ rgba: '#01020304' })).toBe('#01020304');
  });
});

describe('the shipped themes', () => {
  it('keep default ink clearly visible on the paper', () => {
    for (const name of THEME_NAMES) {
      const theme = THEMES[name];
      expect(
        contrastRatio(theme.colors['ink.default'], theme.background.paper),
        name,
      ).toBeGreaterThanOrEqual(7);
    }
  });

  it('keep every ink and plot color readable on the paper', () => {
    for (const name of THEME_NAMES) {
      const theme = THEMES[name];
      for (const token of COLOR_TOKENS) {
        if (token.startsWith('highlight')) continue; // marker colors sit under text
        expect(
          contrastRatio(theme.colors[token], theme.background.paper),
          `${name} ${token}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('draw a pattern that is visible but quieter than the ink', () => {
    for (const name of THEME_NAMES) {
      const theme = THEMES[name];
      const pattern = contrastRatio(theme.background.pattern, theme.background.paper);
      expect(pattern, name).toBeGreaterThanOrEqual(1.25);
      expect(pattern, name).toBeLessThan(
        contrastRatio(theme.colors['ink.default'], theme.background.paper),
      );
    }
  });

  it('mark dark themes as dark and the light one as light', () => {
    expect(THEMES.light.dark).toBe(false);
    expect(THEMES.dark.dark).toBe(true);
    expect(THEMES.chalkboard.dark).toBe(true);
    for (const name of THEME_NAMES) {
      const lum = relativeLuminance(THEMES[name].background.paper);
      expect(lum < 0.179, name).toBe(THEMES[name].dark);
    }
  });

  it('are frozen', () => {
    for (const name of THEME_NAMES) {
      expect(Object.isFrozen(THEMES[name])).toBe(true);
      expect(Object.isFrozen(THEMES[name].colors)).toBe(true);
      expect(Object.isFrozen(THEMES[name].background)).toBe(true);
    }
    expect(Object.isFrozen(THEMES)).toBe(true);
  });
});

describe('resolvePageTheme', () => {
  it('returns the named theme itself when there are no overrides', () => {
    for (const name of THEME_NAMES) {
      expect(resolvePageTheme(background({ theme: name }))).toBe(THEMES[name]);
    }
  });

  it('falls back to the light theme for an unknown theme name', () => {
    expect(resolvePageTheme(background({ theme: 'sepia' as unknown as ThemeName }))).toBe(
      THEMES.light,
    );
  });

  it('lets a paper override replace the paper and derive a pattern color between paper and ink', () => {
    const t = resolvePageTheme(
      background({ theme: 'light', colorOverride: { rgba: '#FFF8DCFF' } }),
    );
    expect(t.background.paper).toBe('#FFF8DCFF');
    expect(t.dark).toBe(false);
    expect(t.colors['ink.default']).toBe(THEMES.light.colors['ink.default']);
    const pattern = contrastRatio(t.background.pattern, t.background.paper);
    expect(pattern).toBeGreaterThan(1);
    expect(pattern).toBeLessThan(contrastRatio(t.colors['ink.default'], t.background.paper));
  });

  it('switches to the dark token set when the paper override is dark', () => {
    const t = resolvePageTheme(
      background({ theme: 'light', colorOverride: { rgba: '#101820FF' } }),
    );
    expect(t.dark).toBe(true);
    expect(t.colors).toEqual(THEMES.dark.colors);
    const lit = resolvePageTheme(
      background({ theme: 'dark', colorOverride: { rgba: '#FFFFFFFF' } }),
    );
    expect(lit.dark).toBe(false);
    expect(lit.colors).toEqual(THEMES.light.colors);
  });

  it('uses a pattern color override verbatim', () => {
    const t = resolvePageTheme(
      background({ theme: 'dark', patternColorOverride: { rgba: '#FF000080' } }),
    );
    expect(t.background.pattern).toBe('#FF000080');
    expect(t.background.paper).toBe(THEMES.dark.background.paper);
    expect(t.colors).toEqual(THEMES.dark.colors);
    const token = resolvePageTheme(
      background({ theme: 'light', patternColorOverride: { token: 'ink.blue' } }),
    );
    expect(token.background.pattern).toBe(THEMES.light.colors['ink.blue']);
  });

  it('keeps default ink visible on a mid-grey paper override, where neither theme ink reads', () => {
    const greys = ['#777777FF', '#808080FF', '#767676FF', '#8A8A8AFF', '#7F7F7FFF', '#6E6E6EFF'];
    for (const paper of greys) {
      for (const name of THEME_NAMES) {
        const t = resolvePageTheme(
          background({ theme: name, colorOverride: { rgba: paper as `#${string}` } }),
        );
        expect(
          contrastRatio(t.colors['ink.default'], t.background.paper),
          `${name} ${paper}`,
        ).toBeGreaterThanOrEqual(MIN_INK_CONTRAST);
      }
    }
  });

  it('keeps default ink visible on every paper (property)', () => {
    const hex = (v: number): string => v.toString(16).padStart(2, '0').toUpperCase();
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.constantFrom(...THEME_NAMES),
        (r, g, b, name) => {
          const paper = `#${hex(r)}${hex(g)}${hex(b)}FF` as const;
          const t = resolvePageTheme(background({ theme: name, colorOverride: { rgba: paper } }));
          expect(contrastRatio(t.colors['ink.default'], paper)).toBeGreaterThanOrEqual(
            MIN_INK_CONTRAST,
          );
          expect(t.background.paper).toBe(paper);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('derives a frozen theme and never touches the shipped ones', () => {
    const before = JSON.stringify(THEMES);
    const t = resolvePageTheme(
      background({
        colorOverride: { rgba: '#202020FF' },
        patternColorOverride: { rgba: '#ABCDEF99' },
      }),
    );
    expect(Object.isFrozen(t)).toBe(true);
    expect(Object.isFrozen(t.colors)).toBe(true);
    expect(Object.isFrozen(t.background)).toBe(true);
    expect(JSON.stringify(THEMES)).toBe(before);
  });

  it('resolves a token paper override against the named theme', () => {
    const t = resolvePageTheme(
      background({ theme: 'chalkboard', colorOverride: { token: 'ink.default' } }),
    );
    expect(t.background.paper).toBe(THEMES.chalkboard.colors['ink.default']);
    expect(contrastRatio(t.colors['ink.default'], t.background.paper)).toBeGreaterThanOrEqual(
      MIN_INK_CONTRAST,
    );
  });
});

describe('a theme change alters no record', () => {
  /** Records as the document holds them: token references, never resolved colors. Deeply frozen. */
  function records(): { colors: ColorRef[]; all: unknown } {
    const stroke: StrokeStyle = {
      color: { token: 'ink.default' },
      width: 2,
      dash: 'solid',
      opacity: 1,
    };
    const fill: FillStyle = { color: { token: 'highlight.yellow' }, opacity: 0.5, hatch: 'cross' };
    const verbatim: StrokeStyle = {
      color: { rgba: '#12345678' },
      width: 1,
      dash: 'dashed',
      opacity: 0.8,
    };
    const items = COLOR_TOKENS.map((token) => ({ id: `item:${token}`, color: { token } }));
    const page = { id: 'page:1', background: background({ theme: 'chalkboard' }) };
    const all = { stroke, fill, verbatim, items, page };
    const freeze = (v: unknown): void => {
      if (typeof v === 'object' && v !== null) {
        Object.freeze(v);
        for (const child of Object.values(v)) freeze(child);
      }
    };
    freeze(all);
    const colors: ColorRef[] = [
      stroke.color,
      ...(fill.color === null ? [] : [fill.color]),
      verbatim.color,
      ...items.map((item) => item.color),
    ];
    return { colors, all };
  }

  it('resolves tokens differently per theme while the records stay byte-identical', () => {
    const { colors, all } = records();
    const before = JSON.stringify(all);
    const resolved = new Map<ThemeName, string[]>();
    for (const name of [...THEME_NAMES, ...THEME_NAMES].reverse()) {
      const theme = resolvePageTheme(background({ theme: name }));
      resolved.set(
        name,
        colors.map((color) => resolveColor(color, theme)),
      );
      expect(JSON.stringify(all)).toBe(before);
    }
    expect(resolved.get('light')).not.toEqual(resolved.get('dark'));
    expect(resolved.get('dark')).not.toEqual(resolved.get('chalkboard'));
    // The verbatim rgba color is the same in all three.
    for (const list of resolved.values()) expect(list).toContain('#12345678');
  });
});
