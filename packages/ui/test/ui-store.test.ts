import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LAYOUT,
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_TABS,
  MAX_TOASTS,
  TOAST_MS,
  UiStore,
  clampDockWidth,
  decodeLayout,
} from '../src/stores/ui-store';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('clampDockWidth', () => {
  it('keeps a width inside the limits and rounds it', () => {
    expect(clampDockWidth(100)).toBe(DOCK_MIN_WIDTH);
    expect(clampDockWidth(9000)).toBe(DOCK_MAX_WIDTH);
    expect(clampDockWidth(300.4)).toBe(300);
  });

  it('gives the default for a value that is not a number', () => {
    expect(clampDockWidth(Number.NaN)).toBe(DOCK_DEFAULT_WIDTH);
    expect(clampDockWidth(Number.POSITIVE_INFINITY)).toBe(DOCK_DEFAULT_WIDTH);
  });

  it('is always inside the limits', () => {
    fc.assert(
      fc.property(fc.double(), (width) => {
        const clamped = clampDockWidth(width);
        expect(clamped).toBeGreaterThanOrEqual(DOCK_MIN_WIDTH);
        expect(clamped).toBeLessThanOrEqual(DOCK_MAX_WIDTH);
      }),
    );
  });
});

describe('decodeLayout', () => {
  it('reads a valid layout', () => {
    expect(
      decodeLayout({ dockOpen: false, dockTab: 'cas', dockWidth: 400, pageStripOpen: false }),
    ).toEqual({ dockOpen: false, dockTab: 'cas', dockWidth: 400, pageStripOpen: false });
  });

  it('keeps each valid field and drops each bad one', () => {
    expect(
      decodeLayout({ dockOpen: 'yes', dockTab: 'nope', dockWidth: 1e9, pageStripOpen: false }),
    ).toEqual({ dockWidth: DOCK_MAX_WIDTH, pageStripOpen: false });
  });

  it('gives nothing for a value that is not an object', () => {
    for (const bad of [null, undefined, 5, 'text', [], [1, 2]]) {
      expect(decodeLayout(bad)).toEqual({});
    }
  });

  it('never throws and never returns a width outside the limits', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const layout = decodeLayout(value);
        if (layout.dockWidth !== undefined) {
          expect(layout.dockWidth).toBeGreaterThanOrEqual(DOCK_MIN_WIDTH);
          expect(layout.dockWidth).toBeLessThanOrEqual(DOCK_MAX_WIDTH);
        }
        if (layout.dockTab !== undefined) expect(DOCK_TABS).toContain(layout.dockTab);
      }),
    );
  });
});

describe('UiStore layout and palette', () => {
  it('starts from the defaults, with a saved layout laid over them', () => {
    expect(new UiStore().getState()).toMatchObject(DEFAULT_LAYOUT);
    const store = new UiStore({ dockOpen: false, dockWidth: 99999 });
    expect(store.getState().dockOpen).toBe(false);
    expect(store.getState().dockWidth).toBe(DOCK_MAX_WIDTH);
  });

  it('notifies only when something changed', () => {
    const store = new UiStore();
    const heard = vi.fn();
    store.subscribe(heard);
    store.setDockOpen(true); // already open
    store.setDockWidth(DOCK_DEFAULT_WIDTH);
    store.closePalette();
    expect(heard).not.toHaveBeenCalled();
    store.setDockWidth(400);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('toggles the palette', () => {
    const store = new UiStore();
    store.togglePalette();
    expect(store.getState().paletteOpen).toBe(true);
    store.togglePalette();
    expect(store.getState().paletteOpen).toBe(false);
  });

  it('opens a dock tab, and closes the dock when the shown tab is chosen again', () => {
    const store = new UiStore({ dockOpen: false });
    store.toggleDockTab('cas');
    expect(store.getState()).toMatchObject({ dockOpen: true, dockTab: 'cas' });
    store.toggleDockTab('history');
    expect(store.getState()).toMatchObject({ dockOpen: true, dockTab: 'history' });
    store.toggleDockTab('history');
    expect(store.getState().dockOpen).toBe(false);
    store.showDockTab('algebra');
    expect(store.getState()).toMatchObject({ dockOpen: true, dockTab: 'algebra' });
  });

  it('remembers the tool a rail group shows', () => {
    const store = new UiStore();
    store.setGroupTool('ink', 'eraser');
    expect(store.getState().groupTools).toEqual({ ink: 'eraser' });
    const before = store.getState().groupTools;
    store.setGroupTool('ink', 'eraser');
    expect(store.getState().groupTools).toBe(before);
  });
});

describe('UiStore toasts', () => {
  it('shows a message and removes it by itself', () => {
    const store = new UiStore();
    store.toast('info', 'Hello');
    expect(store.getState().toasts.map((t) => t.message)).toEqual(['Hello']);
    vi.advanceTimersByTime(TOAST_MS.info + 1);
    expect(store.getState().toasts).toEqual([]);
  });

  it('keeps an error on screen longer than an info message', () => {
    const store = new UiStore();
    store.toast('error', 'Bad');
    vi.advanceTimersByTime(TOAST_MS.info + 1);
    expect(store.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(TOAST_MS.error);
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('does not repeat a message already on screen, and restarts its timer', () => {
    const store = new UiStore();
    const first = store.toast('info', 'Same');
    vi.advanceTimersByTime(TOAST_MS.info - 100);
    const second = store.toast('info', 'Same');
    expect(second).toBe(first);
    expect(store.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(TOAST_MS.info - 100);
    expect(store.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('drops the oldest beyond the limit, and its timer with it', () => {
    const store = new UiStore();
    for (let i = 0; i < MAX_TOASTS + 2; i++) store.toast('info', `m${i}`);
    const messages = store.getState().toasts.map((t) => t.message);
    expect(messages).toHaveLength(MAX_TOASTS);
    expect(messages[0]).toBe('m2');
    expect(vi.getTimerCount()).toBe(MAX_TOASTS);
  });

  it('dismisses one toast and ignores an unknown id', () => {
    const store = new UiStore();
    const a = store.toast('info', 'a');
    store.toast('info', 'b');
    store.dismissToast(a);
    expect(store.getState().toasts.map((t) => t.message)).toEqual(['b']);
    const before = store.getState().toasts;
    store.dismissToast(9999);
    expect(store.getState().toasts).toBe(before);
  });

  it('cancels every timer when disposed', () => {
    const store = new UiStore();
    store.toast('info', 'a');
    store.toast('error', 'b');
    store.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
