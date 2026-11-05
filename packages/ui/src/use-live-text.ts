import { useEffect, useRef, type RefObject } from 'react';

/**
 * Keeps an element's text in step with a source that changes at pointer rate (the zoom, the
 * cursor position) without a React render per change (ARCHITECTURE.md section 8, rule 4).
 *
 * The element renders no children; this writes its `textContent` at most once per animation
 * frame. `subscribe` is called with the function to run on a change and returns the unsubscribe.
 * `read` and `subscribe` must be stable (`useCallback`).
 */
export function useLiveText<E extends HTMLElement>(
  subscribe: (changed: () => void) => () => void,
  read: () => string,
): RefObject<E | null> {
  const ref = useRef<E>(null);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    let frame = 0;
    const paint = (): void => {
      frame = 0;
      const text = read();
      if (element.textContent !== text) element.textContent = text;
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    };
    paint();
    const unsubscribe = subscribe(schedule);
    return () => {
      unsubscribe();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [subscribe, read]);
  return ref;
}
