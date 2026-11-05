/**
 * The laser pointer's trail (ARCHITECTURE.md 13.1): session-only, drawn on the overlay, gone 1.5 s
 * after it was made. It is plain data over a clock the caller supplies, so it is easy to test, and
 * it is never part of the document: nothing here touches the store, an op or a record.
 */

/** How long a point of the trail lasts, in milliseconds. */
export const LASER_FADE_MS = 1500;

/** The trail keeps at most this many points; the oldest go first. Far more than 1.5 s of input. */
export const LASER_MAX_POINTS = 2048;

export interface LaserPoint {
  /** World position. */
  readonly x: number;
  readonly y: number;
  /** When the point was made, in the caller's milliseconds. */
  readonly t: number;
  /** True for the first point after the pointer was lifted: a new line starts here. */
  readonly start: boolean;
}

/** One piece of the trail: a line from one point to the next, with how visible it still is. */
export interface LaserSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** 0 (gone) to 1 (just made), from the age of the segment's newer end. */
  readonly alpha: number;
}

export interface LaserTrailOptions {
  readonly fadeMs?: number;
  readonly maxPoints?: number;
}

/** How visible something `age` milliseconds old is: 1 when new, 0 at `fadeMs`, linear between. */
export function laserAlpha(age: number, fadeMs: number = LASER_FADE_MS): number {
  if (!(age > 0)) return 1;
  if (age >= fadeMs) return 0;
  return 1 - age / fadeMs;
}

export class LaserTrail {
  readonly fadeMs: number;
  readonly maxPoints: number;
  #points: LaserPoint[] = [];
  #startNext = true;

  constructor(options: LaserTrailOptions = {}) {
    this.fadeMs = options.fadeMs ?? LASER_FADE_MS;
    this.maxPoints = options.maxPoints ?? LASER_MAX_POINTS;
    if (!(this.fadeMs > 0) || !Number.isFinite(this.fadeMs)) {
      throw new RangeError(`fadeMs must be a positive number, got ${options.fadeMs}`);
    }
    if (!Number.isInteger(this.maxPoints) || this.maxPoints < 2) {
      throw new RangeError(`maxPoints must be an integer of at least 2, got ${options.maxPoints}`);
    }
  }

  /** Adds a point at world position `(x, y)` made at time `t`. A non-finite value is ignored. */
  add(x: number, y: number, t: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return;
    this.#points.push({ x, y, t, start: this.#startNext });
    this.#startNext = false;
    if (this.#points.length > this.maxPoints) {
      this.#points.splice(0, this.#points.length - this.maxPoints);
      this.#restartFirst();
    }
  }

  /** The pointer was lifted: the next point starts a new line instead of continuing this one. */
  lift(): void {
    this.#startNext = true;
  }

  /** Forgets the points that have faded out by `now`. */
  prune(now: number): void {
    const points = this.#points;
    let drop = 0;
    while (drop < points.length && now - (points[drop] as LaserPoint).t >= this.fadeMs) drop += 1;
    if (drop === 0) return;
    points.splice(0, drop);
    this.#restartFirst();
  }

  /** Forgets everything at once. */
  clear(): void {
    this.#points = [];
    this.#startNext = true;
  }

  /** True when nothing is left to show at `now` (the caller can stop asking for frames). */
  isEmpty(now: number): boolean {
    const last = this.#points[this.#points.length - 1];
    return last === undefined || now - last.t >= this.fadeMs;
  }

  get size(): number {
    return this.#points.length;
  }

  /** The points still held, oldest first. */
  get points(): readonly LaserPoint[] {
    return this.#points;
  }

  /** The newest point, or null. */
  get head(): LaserPoint | null {
    return this.#points[this.#points.length - 1] ?? null;
  }

  /** The visible lines at `now`, oldest first. */
  segments(now: number): LaserSegment[] {
    const out: LaserSegment[] = [];
    const points = this.#points;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1] as LaserPoint;
      const b = points[i] as LaserPoint;
      if (b.start) continue;
      const alpha = laserAlpha(now - b.t, this.fadeMs);
      if (alpha <= 0) continue;
      out.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, alpha });
    }
    return out;
  }

  /** Whatever is first now begins a line: it must not join a point that was dropped. */
  #restartFirst(): void {
    const first = this.#points[0];
    if (first !== undefined && !first.start) this.#points[0] = { ...first, start: true };
  }
}
