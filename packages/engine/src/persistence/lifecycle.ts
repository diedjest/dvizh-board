import type { FlushReason } from './types';

/** What flush-on-lifecycle needs from the page. `window` and `document` satisfy it. */
export interface LifecycleHost {
  readonly window: EventTarget;
  readonly document?: EventTarget & { readonly visibilityState?: string };
}

export interface Flushable {
  flush(reason?: FlushReason): Promise<void>;
}

/**
 * Flushes on blur, when the page is hidden, and when it is being unloaded (section 15.2). The
 * writes are asynchronous, so an unload flush is best effort; the 300 ms timer bounds the loss.
 * Returns a function that removes the listeners.
 */
export function flushOnLifecycle(target: Flushable, host: LifecycleHost): () => void {
  const run = (reason: FlushReason) => () => {
    target.flush(reason).catch(() => undefined);
  };
  const onBlur = run('blur');
  const onHide = run('close');
  const onVisibility = () => {
    if (host.document?.visibilityState === 'hidden') onBlur();
  };
  host.window.addEventListener('blur', onBlur);
  host.window.addEventListener('pagehide', onHide);
  host.window.addEventListener('beforeunload', onHide);
  host.document?.addEventListener('visibilitychange', onVisibility);
  return () => {
    host.window.removeEventListener('blur', onBlur);
    host.window.removeEventListener('pagehide', onHide);
    host.window.removeEventListener('beforeunload', onHide);
    host.document?.removeEventListener('visibilitychange', onVisibility);
  };
}
