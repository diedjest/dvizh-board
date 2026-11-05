/**
 * Render counting for tests. A test installs `window.__dvizhRenders = {}` before the app loads;
 * a component that must not re-render calls `countRender` from an effect, and the test reads how
 * often it ran. Without the global this does nothing, so production pays one property read.
 */
declare global {
  interface Window {
    __dvizhRenders?: Record<string, number>;
  }
}

export function countRender(name: string): void {
  const counts = typeof window === 'undefined' ? undefined : window.__dvizhRenders;
  if (counts !== undefined) counts[name] = (counts[name] ?? 0) + 1;
}
