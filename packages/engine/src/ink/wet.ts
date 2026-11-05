/**
 * The wet layer (L3): where a stroke is drawn while the pen is down (ARCHITECTURE.md 10.1, 13.1).
 *
 * `WetInk` holds the current painter and measures how long ink takes to reach the layer. It knows
 * nothing about canvases: the renderer draws L3 through `paint`, and is told when a painter appears,
 * disappears or needs a redraw. A tool sets a painter when the pen goes down and clears it when the
 * stroke is committed or cancelled; clearing is a redraw of an empty layer, so the wet ink vanishes
 * in the same frame in which the committed stroke appears on L1.
 */
import type { DrawContext } from '@dvizh/draw';
import { NORMAL_INK_COMPOSITING, type Camera, type InkCompositing } from '@dvizh/render';

/** Draws the wet content in world space; `dc` is in screen space, so use `camera.matrix()`. */
export type WetPainter = (dc: DrawContext, camera: Camera) => void;

export interface WetInkOptions {
  /** High-resolution milliseconds (`performance.now`). */
  readonly now: () => number;
  /** Frames the scheduler has run so far, to tell which frame an input waited for. */
  readonly frameCount: () => number;
  /** A painter appeared or went away: add or remove the L3 drawer. */
  readonly onActive: (active: boolean) => void;
  /** The layer needs a redraw: mark L3 dirty and ask for a frame. */
  readonly onDirty: () => void;
  /** How the layer combines with L1 changed (a highlighter's multiply, back to normal). */
  readonly onCompositing?: (compositing: InkCompositing) => void;
}

/** What has been measured since the last `resetStats`. Durations are milliseconds. */
export interface WetStats {
  /** Pointer events that reached the wet layer (`markInput` calls). */
  readonly inputs: number;
  /** Times the wet layer was drawn. */
  readonly paints: number;
  /** For each input: time from the event reaching the tool to the end of the wet draw. */
  readonly latencies: readonly number[];
  /** For each input: frames between the event and the frame that drew it (1 = the next frame). */
  readonly frameGaps: readonly number[];
  /** How long each wet draw took. */
  readonly paintDurations: readonly number[];
}

/** The most recent measurements are kept; older ones are dropped. */
export const WET_STATS_WINDOW = 4096;

interface Pending {
  readonly at: number;
  readonly frame: number;
}

export class WetInk {
  readonly #options: WetInkOptions;
  #painter: WetPainter | null = null;
  #compositing: InkCompositing = NORMAL_INK_COMPOSITING;
  #pending: Pending[] = [];
  #inputs = 0;
  #paints = 0;
  #latencies: number[] = [];
  #frameGaps: number[] = [];
  #durations: number[] = [];

  constructor(options: WetInkOptions) {
    this.#options = options;
  }

  /** True while a painter is set. */
  get active(): boolean {
    return this.#painter !== null;
  }

  /** How the layer is combined with L1 right now. Normal whenever nothing is shown. */
  get compositing(): InkCompositing {
    return this.#compositing;
  }

  /**
   * Shows `painter` on the wet layer, or clears the layer with `null`. Redraws either way.
   * `compositing` says how the layer is blended with L1 while the painter is shown: a highlighter
   * paints opaque here and asks for `multiply`, so the stroke multiplies with the page as a
   * whole, like the committed stroke will. It returns to normal when the layer is cleared.
   */
  set(painter: WetPainter | null, compositing: InkCompositing = NORMAL_INK_COMPOSITING): void {
    const was = this.#painter !== null;
    this.#painter = painter;
    if (painter === null) this.#pending = [];
    const next = painter === null ? NORMAL_INK_COMPOSITING : compositing;
    if (next.blend !== this.#compositing.blend || next.opacity !== this.#compositing.opacity) {
      this.#compositing = next;
      this.#options.onCompositing?.(next);
    }
    if (was !== (painter !== null)) this.#options.onActive(painter !== null);
    this.#options.onDirty();
  }

  /** Clears the layer only if `painter` is still the one shown (a stale owner cannot clear another's). */
  clear(painter: WetPainter): void {
    if (this.#painter === painter) this.set(null);
  }

  /** Asks for a redraw of what is on the layer. */
  invalidate(): void {
    if (this.#painter !== null) this.#options.onDirty();
  }

  /** A pointer event has reached the tool and the wet layer needs to show it. */
  markInput(): void {
    this.#inputs += 1;
    if (this.#painter === null) return;
    if (this.#pending.length < WET_STATS_WINDOW) {
      this.#pending.push({ at: this.#options.now(), frame: this.#options.frameCount() });
    }
    this.#options.onDirty();
  }

  /** Draws the layer. Called by the renderer's L3 drawer, with the index of the frame it runs in. */
  paint(dc: DrawContext, camera: Camera, frameIndex: number | undefined): void {
    const painter = this.#painter;
    if (painter === null) return;
    const start = this.#options.now();
    try {
      painter(dc, camera);
    } finally {
      const end = this.#options.now();
      this.#paints += 1;
      this.#push(this.#durations, end - start);
      for (const input of this.#pending) {
        this.#push(this.#latencies, end - input.at);
        if (frameIndex !== undefined) this.#push(this.#frameGaps, frameIndex - input.frame);
      }
      this.#pending = [];
    }
  }

  stats(): WetStats {
    return {
      inputs: this.#inputs,
      paints: this.#paints,
      latencies: [...this.#latencies],
      frameGaps: [...this.#frameGaps],
      paintDurations: [...this.#durations],
    };
  }

  resetStats(): void {
    this.#inputs = 0;
    this.#paints = 0;
    this.#latencies = [];
    this.#frameGaps = [];
    this.#durations = [];
  }

  #push(list: number[], value: number): void {
    list.push(value);
    if (list.length > WET_STATS_WINDOW) list.splice(0, list.length - WET_STATS_WINDOW);
  }
}
