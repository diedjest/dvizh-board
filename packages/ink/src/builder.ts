/**
 * `StrokeBuilder`: collects the samples of one stroke into records-to-be (ARCHITECTURE.md 13.1).
 *
 * - Every sample handed to `append` is kept, in order, unsmoothed. The only thing dropped is an
 *   exact repeat of the previous point (same x, y and pressure once rounded to Float32).
 * - Points are stored as Float32 triples local to the chunk's origin, which is the world position
 *   of the chunk's first point. Small local numbers keep Float32 precise far from the page origin.
 * - A chunk holds at most `maxPoints` points. The next chunk begins with a copy of the previous
 *   chunk's last point, so the pieces join without a gap. A chunk is closed only when a further
 *   point arrives, so a stroke that ends on the limit does not get a one-point tail.
 *
 * Predicted samples must never be appended here; the pen tool draws them straight on the wet layer
 * (`withPredicted`) and they leave no trace in the builder.
 */
import type { Vec2 } from '@dvizh/geom2d';
import { MAX_STROKE_POINTS } from './settings';

export type Bounds = readonly [minX: number, minY: number, maxX: number, maxY: number];

/** One future stroke record: points local to `origin`. Immutable once returned. */
export interface StrokeChunk {
  /** World position of the local origin (where the item's `x`, `y` go). */
  readonly origin: Vec2;
  /** Float32 `x, y, pressure` triples, local to `origin`. */
  readonly points: Float32Array;
  /** Bounding box of the points in local space; `[0, 0, 0, 0]` for an empty chunk. */
  readonly bounds: Bounds;
}

export interface StrokeBuilderOptions {
  /** Points per chunk. Default `MAX_STROKE_POINTS`. */
  readonly maxPoints?: number;
}

export function boundsOfPoints(points: ArrayLike<number>): Bounds {
  const n = Math.floor(points.length / 3);
  if (n === 0) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const x = points[i * 3] as number;
    const y = points[i * 3 + 1] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

interface Active {
  origin: Vec2;
  data: Float32Array;
  count: number;
}

export class StrokeBuilder {
  readonly maxPoints: number;
  readonly #closed: StrokeChunk[] = [];
  #active: Active | null = null;
  /** Points accepted, counting the join point that starts each later chunk once more. */
  #accepted = 0;

  constructor(options: StrokeBuilderOptions = {}) {
    const max = options.maxPoints ?? MAX_STROKE_POINTS;
    if (!Number.isInteger(max) || max < 2) {
      throw new RangeError(`maxPoints must be an integer of at least 2, got ${max}`);
    }
    this.maxPoints = max;
  }

  /** Samples accepted so far (repeats and non-finite samples are not counted). */
  get sampleCount(): number {
    return this.#accepted - this.#closed.length;
  }

  /** Chunks so far, including the one being filled. */
  get chunkCount(): number {
    return this.#closed.length + (this.#active === null ? 0 : 1);
  }

  get isEmpty(): boolean {
    return this.#active === null;
  }

  /**
   * Adds a sample at world position `(x, y)`. Returns false, and changes nothing, for a repeat of
   * the previous point or for a value that is not finite (as Float32).
   */
  append(x: number, y: number, pressure: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(pressure)) return false;
    const lp = Math.fround(pressure);
    if (!Number.isFinite(lp)) return false;
    let active = this.#active;
    if (active === null) {
      active = this.#open({ x, y });
      active.data[0] = 0;
      active.data[1] = 0;
      active.data[2] = lp;
      active.count = 1;
      this.#accepted += 1;
      return true;
    }

    const lx = Math.fround(x - active.origin.x);
    const ly = Math.fround(y - active.origin.y);
    if (!Number.isFinite(lx) || !Number.isFinite(ly)) return false;
    const at = (active.count - 1) * 3;
    if (active.data[at] === lx && active.data[at + 1] === ly && active.data[at + 2] === lp) {
      return false;
    }

    if (active.count >= this.maxPoints) {
      // Close this chunk and continue in a new one that starts where this one ended.
      const join = {
        x: active.origin.x + (active.data[at] as number),
        y: active.origin.y + (active.data[at + 1] as number),
      };
      const nx = Math.fround(x - join.x);
      const ny = Math.fround(y - join.y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
      const joinPressure = active.data[at + 2] as number;
      this.#closed.push(this.#freeze(active));
      active = this.#open(join);
      active.data[0] = 0;
      active.data[1] = 0;
      active.data[2] = joinPressure;
      active.data[3] = nx;
      active.data[4] = ny;
      active.data[5] = lp;
      active.count = 2;
      this.#accepted += 2;
      return true;
    }

    this.#grow(active, active.count + 1);
    const to = active.count * 3;
    active.data[to] = lx;
    active.data[to + 1] = ly;
    active.data[to + 2] = lp;
    active.count += 1;
    this.#accepted += 1;
    return true;
  }

  /** The chunks that are full and will not change. The same objects every call. */
  get closedChunks(): readonly StrokeChunk[] {
    return this.#closed;
  }

  /**
   * The chunk being filled, as a view into live storage: valid until the next `append`. Copy the
   * array (or use `chunks`) to keep it. `null` before the first sample.
   */
  active(): { readonly origin: Vec2; readonly points: Float32Array } | null {
    const active = this.#active;
    if (active === null) return null;
    return { origin: active.origin, points: active.data.subarray(0, active.count * 3) };
  }

  /** Every chunk, in order, as independent copies (what gets stored). Empty before any sample. */
  chunks(): StrokeChunk[] {
    const active = this.#active;
    return active === null ? [...this.#closed] : [...this.#closed, this.#freeze(active)];
  }

  /**
   * The points of the active chunk followed by `predicted` samples, for drawing only. Positions are
   * world coordinates; nothing is stored. Returns a new array, local to the active chunk's origin.
   */
  withPredicted(predicted: readonly { x: number; y: number; pressure: number }[]): {
    readonly origin: Vec2;
    readonly points: Float32Array;
  } | null {
    const active = this.#active;
    if (active === null) return null;
    let extra = 0;
    const out = new Float32Array((active.count + predicted.length) * 3);
    out.set(active.data.subarray(0, active.count * 3));
    let n = active.count;
    for (const p of predicted) {
      const lx = Math.fround(p.x - active.origin.x);
      const ly = Math.fround(p.y - active.origin.y);
      const lp = Math.fround(p.pressure);
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lp)) continue;
      const prev = (n - 1) * 3;
      if (out[prev] === lx && out[prev + 1] === ly && out[prev + 2] === lp) continue;
      out[n * 3] = lx;
      out[n * 3 + 1] = ly;
      out[n * 3 + 2] = lp;
      n += 1;
      extra += 1;
    }
    return {
      origin: active.origin,
      points: extra === predicted.length ? out : out.slice(0, n * 3),
    };
  }

  #open(origin: Vec2): Active {
    const active: Active = { origin, data: new Float32Array(64 * 3), count: 0 };
    this.#active = active;
    return active;
  }

  #grow(active: Active, needed: number): void {
    if (needed * 3 <= active.data.length) return;
    const capacity = Math.min(this.maxPoints, Math.max(needed, (active.data.length / 3) * 2));
    const next = new Float32Array(capacity * 3);
    next.set(active.data.subarray(0, active.count * 3));
    active.data = next;
  }

  #freeze(active: Active): StrokeChunk {
    const points = active.data.slice(0, active.count * 3);
    return {
      origin: active.origin,
      points,
      bounds: boundsOfPoints(points),
    };
  }
}
