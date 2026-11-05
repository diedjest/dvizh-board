/**
 * Theme and touch mode. The chrome reads `html[data-theme]` and `html[data-touch]` (tokens.css);
 * this module decides their values from the preference and the system setting.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { usePrefs } from './context';
import type { ThemePreference, TouchPreference } from './stores/prefs-store';

export type ResolvedTheme = 'light' | 'dark';

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'system') return systemDark ? 'dark' : 'light';
  return preference;
}

/** Touch mode is on for "on", and for "auto" when the main pointer is coarse (a finger). */
export function resolveTouch(preference: TouchPreference, coarsePointer: boolean): boolean {
  if (preference === 'auto') return coarsePointer;
  return preference === 'on';
}

function query(text: string): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(text) : null;
}

/** True when the media query matches now, and updates when it changes. */
function useMediaQuery(text: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = query(text);
      list?.addEventListener('change', onChange);
      return () => list?.removeEventListener('change', onChange);
    },
    () => query(text)?.matches ?? false,
    () => false,
  );
}

/** Sets the theme on `<html>` before the first render, so no frame shows the wrong one. */
export function applyInitialTheme(root: HTMLElement): void {
  root.dataset['theme'] = resolveTheme(
    'system',
    query('(prefers-color-scheme: dark)')?.matches ?? false,
  );
}

/** Keeps `html[data-theme]` and `html[data-touch]` in step with the preferences. */
export function useDocumentAppearance(): void {
  const theme = usePrefs((state) => state.theme);
  const touch = usePrefs((state) => state.touch);
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const coarse = useMediaQuery('(pointer: coarse)');
  const resolvedTheme = resolveTheme(theme, systemDark);
  const touchMode = resolveTouch(touch, coarse);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset['theme'] = resolvedTheme;
    root.dataset['touch'] = String(touchMode);
  }, [resolvedTheme, touchMode]);
}
