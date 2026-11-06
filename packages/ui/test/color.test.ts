import { getTheme } from '@dvizh/schema';
import type { ColorRef } from '@dvizh/schema';
import type { SettingsPort } from '@dvizh/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_RECENT_COLORS,
  PALETTE_ROWS,
  cssColor,
  customColor,
  decodeRecent,
  hexText,
  parseHex,
  pushRecent,
  sameColor,
} from '../src/color';
import { PrefsStore } from '../src/stores/prefs-store';

describe('parseHex', () => {
  it('reads the four hex forms, with or without #, any case, into #RRGGBBAA', () => {
    expect(parseHex('#3a7bd5')).toBe('#3A7BD5FF');
    expect(parseHex('3a7bd5')).toBe('#3A7BD5FF');
    expect(parseHex('#abc')).toBe('#AABBCCFF');
    expect(parseHex('#abcd')).toBe('#AABBCCDD');
    expect(parseHex('  #3A7BD580 ')).toBe('#3A7BD580');
  });

  it('refuses everything else', () => {
    for (const bad of [
      '',
      '#',
      '#12',
      '#12345',
      '#1234567',
      '#GGGGGG',
      'red',
      '#3a7bd5ff00',
      '3a 7b',
    ]) {
      expect(parseHex(bad), bad).toBeNull();
      expect(customColor(bad), bad).toBeNull();
    }
  });

  it('customColor builds a schema-valid rgba reference', () => {
    expect(customColor('#0f0')).toEqual({ rgba: '#00FF00FF' });
  });
});

describe('theme-aware swatches', () => {
  it('a token shows the theme color; a custom color shows itself in every theme', () => {
    const token: ColorRef = { token: 'ink.default' };
    const hex: ColorRef = { rgba: '#12AB34FF' };
    expect(cssColor(token, getTheme('light'))).toBe(getTheme('light').colors['ink.default']);
    expect(cssColor(token, getTheme('light'))).not.toBe(cssColor(token, getTheme('dark')));
    expect(cssColor(hex, getTheme('light'))).toBe('#12AB34FF');
    expect(cssColor(hex, getTheme('dark'))).toBe('#12AB34FF');
  });

  it('the palette only names tokens that every theme defines', () => {
    for (const name of ['light', 'dark', 'chalkboard'] as const) {
      for (const row of PALETTE_ROWS) {
        for (const token of row) expect(getTheme(name).colors[token]).toBeTruthy();
      }
    }
  });

  it('hexText drops an opaque alpha and keeps a translucent one', () => {
    expect(hexText({ rgba: '#12AB34FF' }, getTheme('light'))).toBe('#12AB34');
    expect(hexText({ rgba: '#12AB3480' }, getTheme('light'))).toBe('#12AB3480');
  });
});

describe('sameColor and recent colors', () => {
  it('compares tokens by name and hex without case', () => {
    expect(sameColor({ token: 'ink.red' }, { token: 'ink.red' })).toBe(true);
    expect(sameColor({ token: 'ink.red' }, { rgba: '#FF0000FF' })).toBe(false);
    expect(sameColor({ rgba: '#abcdefff' }, { rgba: '#ABCDEFFF' })).toBe(true);
    expect(sameColor(null, null)).toBe(true);
    expect(sameColor(null, { token: 'ink.red' })).toBe(false);
  });

  it('puts the newest first, removes its earlier entry, and cuts to the limit', () => {
    let recent: ColorRef[] = [];
    for (let i = 0; i < MAX_RECENT_COLORS + 3; i += 1) {
      recent = pushRecent(recent, { rgba: `#0000${i.toString(16).padStart(2, '0')}FF` });
    }
    expect(recent).toHaveLength(MAX_RECENT_COLORS);
    expect(recent[0]).toEqual({ rgba: '#00000aFF' });
    const again = pushRecent(recent, recent[3] as ColorRef);
    expect(again).toHaveLength(MAX_RECENT_COLORS);
    expect(again[0]).toEqual(recent[3]);
    expect(again.filter((c) => sameColor(c, recent[3] as ColorRef))).toHaveLength(1);
  });

  it('decodes saved colors, dropping anything invalid or repeated', () => {
    expect(decodeRecent('nope')).toEqual([]);
    expect(
      decodeRecent([
        { token: 'ink.red' },
        { token: 'not.a.token' },
        { rgba: 'red' },
        null,
        { token: 'ink.red' },
        { rgba: '#112233FF' },
      ]),
    ).toEqual([{ token: 'ink.red' }, { rgba: '#112233FF' }]);
    const many = Array.from({ length: 30 }, (_, i) => ({
      rgba: `#0000${i.toString(16).padStart(2, '0')}FF`,
    }));
    expect(decodeRecent(many)).toHaveLength(MAX_RECENT_COLORS);
  });
});

describe('PrefsStore: recent colors', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  class Memory implements SettingsPort {
    saved: Record<string, unknown>[] = [];
    constructor(public value: Record<string, unknown> = {}) {}
    load(): Promise<Readonly<Record<string, unknown>>> {
      return Promise.resolve(this.value);
    }
    save(settings: Readonly<Record<string, unknown>>): Promise<void> {
      this.value = { ...settings };
      this.saved.push({ ...settings });
      return Promise.resolve();
    }
  }

  it('remembers, notifies, saves, and reloads them', async () => {
    const memory = new Memory({ theme: 'dark' });
    const prefs = new PrefsStore(memory);
    await prefs.load();
    const seen = vi.fn();
    prefs.subscribeRecentColors(seen);
    prefs.addRecentColor({ token: 'ink.red' });
    prefs.addRecentColor({ rgba: '#112233FF' });
    prefs.addRecentColor({ token: 'ink.red' });
    expect(prefs.recentColors).toEqual([{ token: 'ink.red' }, { rgba: '#112233FF' }]);
    expect(seen).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(memory.value['recentColors']).toEqual([{ token: 'ink.red' }, { rgba: '#112233FF' }]);
    expect(memory.value['theme']).toBe('dark');

    const next = new PrefsStore(memory);
    await next.load();
    expect(next.recentColors).toEqual([{ token: 'ink.red' }, { rgba: '#112233FF' }]);
  });

  it('choosing the color that is already first changes nothing', async () => {
    const prefs = new PrefsStore(new Memory());
    await prefs.load();
    prefs.addRecentColor({ token: 'ink.blue' });
    const seen = vi.fn();
    prefs.subscribeRecentColors(seen);
    prefs.addRecentColor({ token: 'ink.blue' });
    expect(seen).not.toHaveBeenCalled();
  });
});
