import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsPort } from '@dvizh/platform';
import { DEFAULT_PREFS, PrefsStore } from '../src/stores/prefs-store';
import { DEFAULT_LAYOUT, type UiLayout } from '../src/stores/ui-store';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

class MemorySettings implements SettingsPort {
  saved: Record<string, unknown>[] = [];
  failNext = 0;
  constructor(public value: Record<string, unknown> = {}) {}
  load(): Promise<Readonly<Record<string, unknown>>> {
    return Promise.resolve(this.value);
  }
  save(settings: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.reject(new Error('disk full'));
    }
    this.value = { ...settings };
    this.saved.push({ ...settings });
    return Promise.resolve();
  }
}

describe('PrefsStore: loading', () => {
  it('starts from the defaults and reads saved values', async () => {
    const settings = new MemorySettings({ theme: 'dark', touch: 'on' });
    const prefs = new PrefsStore(settings);
    expect(prefs.getState()).toEqual(DEFAULT_PREFS);
    await prefs.load();
    expect(prefs.getState()).toEqual({ theme: 'dark', touch: 'on' });
  });

  it('keeps the default for each bad field on its own', async () => {
    const prefs = new PrefsStore(new MemorySettings({ theme: 'neon', touch: 'off' }));
    await prefs.load();
    expect(prefs.getState()).toEqual({ theme: 'system', touch: 'off' });
  });

  it('survives a settings file that cannot be read', async () => {
    const settings = new MemorySettings();
    settings.load = () => Promise.reject(new Error('corrupt'));
    const prefs = new PrefsStore(settings);
    await expect(prefs.load()).resolves.toBeUndefined();
    expect(prefs.getState()).toEqual(DEFAULT_PREFS);
  });

  it('survives a settings file that is not an object', async () => {
    const settings = new MemorySettings();
    settings.load = () => Promise.resolve(null as never);
    const prefs = new PrefsStore(settings);
    await expect(prefs.load()).resolves.toBeUndefined();
    expect(prefs.getState()).toEqual(DEFAULT_PREFS);
  });

  it('exposes the saved layout, dropping what is damaged', async () => {
    const prefs = new PrefsStore(
      new MemorySettings({ ui: { dockOpen: false, dockTab: 'bogus', dockWidth: 300 } }),
    );
    await prefs.load();
    expect(prefs.savedLayout).toEqual({ dockOpen: false, dockWidth: 300 });
  });
});

describe('PrefsStore: saving', () => {
  it('writes after a quiet moment, once, with the latest values', async () => {
    const settings = new MemorySettings();
    const prefs = new PrefsStore(settings, { saveDelayMs: 100 });
    await prefs.load();
    prefs.setTheme('dark');
    prefs.setTheme('light');
    prefs.setTouch('on');
    expect(settings.saved).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(settings.saved).toEqual([{ theme: 'light', touch: 'on' }]);
  });

  it('writes nothing when a value is set to what it already is', async () => {
    const settings = new MemorySettings();
    const prefs = new PrefsStore(settings, { saveDelayMs: 100 });
    await prefs.load();
    prefs.setTheme('system');
    prefs.setTouch('auto');
    await vi.advanceTimersByTimeAsync(500);
    expect(settings.saved).toEqual([]);
  });

  it('keeps keys it does not own', async () => {
    const settings = new MemorySettings({ shortcuts: { 'edit.undo': 'Ctrl+u' }, theme: 'light' });
    const prefs = new PrefsStore(settings);
    await prefs.load();
    prefs.setTheme('dark');
    await prefs.flush();
    expect(settings.value).toEqual({
      shortcuts: { 'edit.undo': 'Ctrl+u' },
      theme: 'dark',
      touch: 'auto',
    });
  });

  it('saves the layout, but not the layout it was handed at start', async () => {
    const settings = new MemorySettings();
    const prefs = new PrefsStore(settings, { saveDelayMs: 100 });
    await prefs.load();
    prefs.setLayout(DEFAULT_LAYOUT);
    await vi.advanceTimersByTimeAsync(500);
    expect(settings.saved).toEqual([]);
    const changed: UiLayout = { ...DEFAULT_LAYOUT, dockWidth: 400 };
    prefs.setLayout(changed);
    prefs.setLayout({ ...changed });
    await vi.advanceTimersByTimeAsync(100);
    expect(settings.saved).toHaveLength(1);
    expect(settings.saved[0]?.['ui']).toEqual(changed);
  });

  it('flush writes a pending change at once and resolves when it is written', async () => {
    const settings = new MemorySettings();
    const prefs = new PrefsStore(settings, { saveDelayMs: 10_000 });
    await prefs.load();
    prefs.setTouch('off');
    await prefs.flush();
    expect(settings.saved).toHaveLength(1);
    await prefs.flush();
    expect(settings.saved).toHaveLength(1);
  });

  it('reports a failed save, keeps its values, and writes again on the next change', async () => {
    const settings = new MemorySettings();
    const onSaveError = vi.fn();
    const prefs = new PrefsStore(settings, { saveDelayMs: 10, onSaveError });
    await prefs.load();
    settings.failNext = 1;
    prefs.setTheme('dark');
    await prefs.flush();
    expect(onSaveError).toHaveBeenCalledTimes(1);
    expect(prefs.getState().theme).toBe('dark');
    prefs.setTouch('on');
    await prefs.flush();
    expect(settings.value).toMatchObject({ theme: 'dark', touch: 'on' });
  });

  it('never has two writes in flight', async () => {
    let inFlight = 0;
    let worst = 0;
    const settings = new MemorySettings();
    settings.save = async () => {
      inFlight += 1;
      worst = Math.max(worst, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 50));
      inFlight -= 1;
    };
    const prefs = new PrefsStore(settings, { saveDelayMs: 10 });
    await prefs.load();
    prefs.setTheme('dark');
    const first = prefs.flush();
    prefs.setTouch('on');
    const second = prefs.flush();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([first, second]);
    expect(worst).toBe(1);
  });

  it('works without a settings port, holding values for the session', async () => {
    const prefs = new PrefsStore(null);
    await prefs.load();
    prefs.setTheme('dark');
    await prefs.flush();
    expect(prefs.getState().theme).toBe('dark');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('dispose cancels the pending write timer', async () => {
    const settings = new MemorySettings();
    const prefs = new PrefsStore(settings, { saveDelayMs: 100 });
    await prefs.load();
    prefs.setTheme('dark');
    prefs.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(settings.saved).toEqual([]);
  });
});

describe('PrefsStore: feature flags', () => {
  it('has every flag off with no file, before load, and with no settings port', async () => {
    expect(new PrefsStore(null).features).toEqual({ lowLatencyCanvas: false });
    const prefs = new PrefsStore(new MemorySettings());
    expect(prefs.features).toEqual({ lowLatencyCanvas: false });
    await prefs.load();
    expect(prefs.features).toEqual({ lowLatencyCanvas: false });
  });

  it('turns lowLatencyCanvas on only for a saved boolean true', async () => {
    const on = new PrefsStore(new MemorySettings({ features: { lowLatencyCanvas: true } }));
    await on.load();
    expect(on.features.lowLatencyCanvas).toBe(true);
    for (const bad of ['true', 1, null, {}]) {
      const prefs = new PrefsStore(new MemorySettings({ features: { lowLatencyCanvas: bad } }));
      await prefs.load();
      expect(prefs.features.lowLatencyCanvas).toBe(false);
    }
  });

  it('keeps the saved flags when other preferences are written, and never writes them itself', async () => {
    const settings = new MemorySettings({ features: { lowLatencyCanvas: true } });
    const prefs = new PrefsStore(settings, { saveDelayMs: 10 });
    await prefs.load();
    prefs.setTheme('dark');
    await prefs.flush();
    expect(settings.saved.at(-1)).toMatchObject({ features: { lowLatencyCanvas: true } });

    const fresh = new MemorySettings();
    const other = new PrefsStore(fresh, { saveDelayMs: 10 });
    await other.load();
    other.setTheme('dark');
    await other.flush();
    expect(Object.keys(fresh.saved.at(-1) ?? {})).not.toContain('features');
  });
});
