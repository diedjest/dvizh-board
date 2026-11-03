/**
 * The on-demand frame scheduler (ARCHITECTURE.md section 10.2).
 *
 * There is NO loop while idle. `request()` arms one `requestAnimationFrame`; a frame runs the
 * phases below; the scheduler arms the next frame only when something asks for it:
 *
 *   1. input       drain the input queue, run tool handlers
 *   2. flush       flush store batches, graph evaluate, scene index update
 *   3. invalidate  collect invalidations (tiles, hot set, overlay)
 *   4. plot        dispatch plot jobs
 *   5. draw        draw the layers whose dirty flag is set
 *   6. raster      with budget left, raster up to N queued tiles
 *   7. re-arm      only if animation, pending tiles or a running slider animation remain
 *      (a keep-alive predicate returns true), or `request()` was called after phase 4
 *
 * A `request()` made during phases 1 to 4 needs no extra frame: phases 5 and later of the same
 * frame already see its effect. A request from phase 5 onwards schedules the next frame.
 */

export const FRAME_PHASES = ['input', 'flush', 'invalidate', 'plot', 'draw', 'raster'] as const;
export type FramePhase = (typeof FRAME_PHASES)[number];

export interface FrameInfo {
  /** 1 for the first frame this scheduler ran. */
  readonly index: number;
  /** The `requestAnimationFrame` timestamp. */
  readonly time: number;
  /** `host.now()` when the frame began; the frame budget is measured from here. */
  readonly startedAt: number;
}

/** The environment the scheduler needs; the default is the browser's. Tests inject a fake. */
export interface FrameHost {
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(handle: number): void;
  now(): number;
}

export type PhaseHandler = (frame: FrameInfo) => void;
/** A raster handler must stop before `deadline` (a `host.now()` value). */
export type RasterHandler = (frame: FrameInfo, deadline: number) => void;
export type SchedulerErrorSite = FramePhase | 'keepAlive';

export interface FrameSchedulerOptions {
  readonly host?: FrameHost;
  /** Raster runs only if less than this many ms of the frame have elapsed. Default 12. */
  readonly frameBudgetMs?: number;
  /** Time a raster phase may take. Default 4 (section 10.3). */
  readonly rasterBudgetMs?: number;
  /** Receives errors thrown by handlers; a throwing handler never stops the other phases. */
  readonly onError?: (error: unknown, site: SchedulerErrorSite) => void;
}

export function browserFrameHost(): FrameHost {
  // Look the globals up per call, not once, so a page that wraps requestAnimationFrame later is honoured.
  return {
    requestFrame: (callback) => globalThis.requestAnimationFrame(callback),
    cancelFrame: (handle) => globalThis.cancelAnimationFrame(handle),
    now: () => globalThis.performance.now(),
  };
}

function rethrowAsync(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export class FrameScheduler {
  readonly #host: FrameHost;
  readonly #frameBudgetMs: number;
  readonly #rasterBudgetMs: number;
  readonly #onError: (error: unknown, site: SchedulerErrorSite) => void;
  readonly #handlers: Record<Exclude<FramePhase, 'raster'>, PhaseHandler[]> = {
    input: [],
    flush: [],
    invalidate: [],
    plot: [],
    draw: [],
  };
  readonly #rasterHandlers: RasterHandler[] = [];
  readonly #keepAlive: (() => boolean)[] = [];
  #handle: number | undefined;
  #frames = 0;
  #phaseIndex = -1;
  #rearm = false;
  #disposed = false;

  constructor(options: FrameSchedulerOptions = {}) {
    this.#host = options.host ?? browserFrameHost();
    this.#frameBudgetMs = options.frameBudgetMs ?? 12;
    this.#rasterBudgetMs = options.rasterBudgetMs ?? 4;
    this.#onError = options.onError ?? rethrowAsync;
  }

  /** Registers a handler for a phase other than `raster`. Returns its disposer. */
  on(phase: Exclude<FramePhase, 'raster'>, handler: PhaseHandler): () => void {
    return this.#add(this.#handlers[phase], handler);
  }

  onRaster(handler: RasterHandler): () => void {
    return this.#add(this.#rasterHandlers, handler);
  }

  /**
   * Registers a predicate for phase 7: while any returns true after a frame, another frame is
   * armed. Use it for animations and queued tile work, and make it return false when done.
   */
  keepAlive(predicate: () => boolean): () => void {
    return this.#add(this.#keepAlive, predicate);
  }

  /** Asks for a frame. Cheap and idempotent: any number of calls before it runs arm one frame. */
  request(): void {
    if (this.#disposed) return;
    if (this.#phaseIndex >= 0) {
      // Inside a frame: phases up to `plot` have not finished yet, so this frame covers the request.
      if (this.#phaseIndex >= FRAME_PHASES.indexOf('draw')) this.#rearm = true;
      return;
    }
    if (this.#handle !== undefined) return;
    this.#handle = this.#host.requestFrame((time) => this.#run(time));
  }

  /** True while a frame is armed and has not started. False when idle. */
  get armed(): boolean {
    return this.#handle !== undefined;
  }

  /** Frames run so far. */
  get frameCount(): number {
    return this.#frames;
  }

  /** Cancels any armed frame and ignores further requests. */
  dispose(): void {
    this.#disposed = true;
    if (this.#handle !== undefined) this.#host.cancelFrame(this.#handle);
    this.#handle = undefined;
    for (const list of Object.values(this.#handlers)) list.length = 0;
    this.#rasterHandlers.length = 0;
    this.#keepAlive.length = 0;
  }

  #add<T>(list: T[], item: T): () => void {
    list.push(item);
    return () => {
      const at = list.indexOf(item);
      if (at >= 0) list.splice(at, 1);
    };
  }

  #run(time: number): void {
    this.#handle = undefined;
    if (this.#disposed) return;
    this.#frames += 1;
    const startedAt = this.#host.now();
    const frame: FrameInfo = { index: this.#frames, time, startedAt };
    this.#rearm = false;

    try {
      for (const phase of FRAME_PHASES) {
        this.#phaseIndex = FRAME_PHASES.indexOf(phase);
        if (phase === 'raster') {
          this.#runRaster(frame);
          continue;
        }
        // Iterate a copy: a handler may unsubscribe itself or register another.
        for (const handler of [...this.#handlers[phase]]) {
          try {
            handler(frame);
          } catch (error) {
            this.#onError(error, phase);
          }
        }
      }

      let keep = false;
      for (const predicate of [...this.#keepAlive]) {
        try {
          if (predicate()) keep = true;
        } catch (error) {
          this.#onError(error, 'keepAlive');
        }
      }
      // A request made by a predicate lands in #rearm too, so read it last.
      keep ||= this.#rearm;
      this.#phaseIndex = -1;
      if (keep) this.request();
    } finally {
      this.#phaseIndex = -1;
    }
  }

  #runRaster(frame: FrameInfo): void {
    const used = this.#host.now() - frame.startedAt;
    if (used >= this.#frameBudgetMs) return;
    const deadline = Math.min(
      this.#host.now() + this.#rasterBudgetMs,
      frame.startedAt + this.#frameBudgetMs,
    );
    for (const handler of [...this.#rasterHandlers]) {
      try {
        handler(frame, deadline);
      } catch (error) {
        this.#onError(error, 'raster');
      }
    }
  }
}
