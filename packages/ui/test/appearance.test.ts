import { describe, expect, it } from 'vitest';
import { resolveTheme, resolveTouch } from '../src/appearance';

describe('theme and touch resolution', () => {
  it('follows the system for "system" and ignores it otherwise', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('turns touch mode on for "on", and for "auto" only with a coarse pointer', () => {
    expect(resolveTouch('on', false)).toBe(true);
    expect(resolveTouch('off', true)).toBe(false);
    expect(resolveTouch('auto', true)).toBe(true);
    expect(resolveTouch('auto', false)).toBe(false);
  });
});
