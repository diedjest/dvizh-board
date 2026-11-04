/**
 * `SessionPersistence`: saves the session to board `meta` on a debounce (ARCHITECTURE.md section 8).
 *
 * Every change to a saved field restarts a trailing timer, so a drag of the camera costs one write
 * after it stops. A hard cap (`maxWaitMs`) keeps a long continuous change from postponing the
 * write forever. Only one write is in flight; changes that arrive meanwhile are written after it,
 * as a single newer state. A failed write is reported and retried on the next change or flush.
 */
import type { Flushable } from '../persistence/lifecycle';
import type { FlushReason } from '../persistence/types';
import { encodeSession, samePersisted, type SessionState } from './state';
import type { SessionStore } from './store';

export interface SessionPersistenceOptions {
  /** Writes the encoded state. */
  readonly save: (bytes: Uint8Array) => Promise<void>;
  /** Quiet time before a write. Default 500 ms. */
  readonly debounceMs?: number;
  /** The longest a change may wait. Default 5000 ms. */
  readonly maxWaitMs?: number;
  /** Receives write failures. Default: ignore (the next change retries). */
  readonly onError?: (error: unknown) => void;
  /** Timer functions; tests inject fakes. Default: the globals. */
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly now?: () => number;
}

export const DEFAULT_SESSION_DEBOUNCE_MS = 500;
export const DEFAULT_SESSION_MAX_WAIT_MS = 5000;

export class SessionPersistence implements Flushable {
  readonly #session: SessionStore;
  readonly #options: SessionPersistenceOptions;
  readonly #debounce: number;
  readonly #maxWait: number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #now: () => number;
  readonly #unsubscribe: () => void;
  /** The state that was last written, or is being written; `null` after a failed write. */
  #saved: SessionState | null;
  #timer: unknown = null;
  #firstChangeAt = 0;
  #inFlight: Promise<void> | null = null;
  #disposed = false;
  #writes = 0;

  constructor(session: SessionStore, options: SessionPersistenceOptions) {
    this.#session = session;
    this.#options = options;
    this.#debounce = options.debounceMs ?? DEFAULT_SESSION_DEBOUNCE_MS;
    this.#maxWait = options.maxWaitMs ?? DEFAULT_SESSION_MAX_WAIT_MS;
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer =
      options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.#now = options.now ?? Date.now;
    this.#saved = session.getState();
    this.#unsubscribe = session.subscribe((state) => this.#onChange(state));
  }

  /** How many writes were started. For tests and diagnostics. */
  get writeCount(): number {
    return this.#writes;
  }

  /** True when a change is waiting for its write. */
  get pending(): boolean {
    return this.#timer !== null || !this.#isSaved(this.#session.getState());
  }

  /**
   * Writes now if anything changed, and resolves when it is on disk (including a write already in
   * flight). Rejects if the write fails.
   */
  flush(reason?: FlushReason): Promise<void>;
  async flush(): Promise<void> {
    this.#cancelTimer();
    for (;;) {
      if (this.#inFlight !== null) {
        await this.#inFlight;
        continue;
      }
      if (this.#isSaved(this.#session.getState())) return;
      await this.#write();
    }
  }

  /** Stops listening. Pending changes are NOT written; call `flush` first if they should be. */
  dispose(): void {
    this.#disposed = true;
    this.#cancelTimer();
    this.#unsubscribe();
  }

  #onChange(state: SessionState): void {
    if (this.#disposed || this.#isSaved(state)) return;
    const now = this.#now();
    if (this.#timer === null) this.#firstChangeAt = now;
    else this.#clearTimer(this.#timer);
    const waited = now - this.#firstChangeAt;
    const delay = Math.max(0, Math.min(this.#debounce, this.#maxWait - waited));
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      this.flush('timer').catch(() => undefined);
    }, delay);
  }

  #isSaved(state: SessionState): boolean {
    return this.#saved !== null && samePersisted(this.#saved, state);
  }

  #cancelTimer(): void {
    if (this.#timer === null) return;
    this.#clearTimer(this.#timer);
    this.#timer = null;
  }

  #write(): Promise<void> {
    const state = this.#session.getState();
    this.#saved = state;
    this.#writes += 1;
    const run = this.#options
      .save(encodeSession(state))
      .catch((error: unknown) => {
        // Forget that it was saved, so the next change or flush tries again.
        if (this.#saved === state) this.#saved = null;
        this.#options.onError?.(error);
        throw error;
      })
      .finally(() => {
        this.#inFlight = null;
      });
    this.#inFlight = run.catch(() => undefined);
    return run;
  }
}
