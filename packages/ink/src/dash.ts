/**
 * Dashing a stroke's centre line (ARCHITECTURE.md section 13.1, "dashed option").
 *
 * A pen stroke is a filled outline, not a stroked path, so a dash pattern cannot be handed to the
 * canvas. Instead the centre line is cut into the "on" runs of the pattern by arc length, and each
 * run is outlined on its own. Run ends are interpolated, including pressure, so the width stays
 * continuous along the line.
 *
 * `DashSplitter` does this one point at a time, so the wet layer can keep the runs that are
 * finished and only redo the one still being drawn. `splitDashes` is the same splitter run over a
 * whole stroke, which is what makes the committed stroke match what the wet layer showed.
 *
 * The pattern starts again at the first point of every chunk: a chunk is a record of its own and
 * records carry no dash phase, so a stroke of more than 5,000 points has a fresh dash at each join.
 */

/** Past this many runs a stroke is drawn solid, so a tiny pattern on a huge stroke stays cheap. */
export const MAX_DASH_RUNS = 20_000;

/**
 * A last run shorter than this (world units) is not drawn unless it is the stroke's only run. It
 * appears when a line ends within rounding of the cut that starts a dash, and would be drawn as a
 * dot of the full line width at the very end of the stroke.
 */
export const MIN_TAIL_RUN = 1e-3;

function usablePattern(on: number, off: number): boolean {
  return on > 0 && off > 0 && Number.isFinite(on) && Number.isFinite(off);
}

/**
 * Cuts a growing centre line into the runs where a pattern of `on` then `off` (arc length, world
 * units) is drawn. The pattern starts "on" at the first point. Feed points with `push`; the runs
 * that are finished come out of `drain`, the one in progress is `tailRun`.
 *
 * `overflowed` becomes true when the stroke would need more than `MAX_DASH_RUNS` runs, or has a
 * coordinate that is not finite: the caller then draws the stroke solid, and the splitter ignores
 * every later point.
 */
export class DashSplitter {
  readonly on: number;
  readonly off: number;
  readonly #period: number;
  #finished: Float32Array[] = [];
  /** Runs finished over the splitter's life, drained or not (a fork keeps its parent's count). */
  #finishedTotal = 0;
  #run: number[] = [];
  #drawing = true;
  /** Arc length left before the pattern switches between on and off. */
  #left: number;
  #started = false;
  #px = 0;
  #py = 0;
  #pp = 0;
  #total = 0;
  #overflowed = false;

  constructor(on: number, off: number) {
    this.on = on;
    this.off = off;
    this.#period = on + off;
    this.#left = on;
    // An unusable pattern cannot be dashed: say so the same way as running out of runs.
    this.#overflowed = !usablePattern(on, off);
  }

  get overflowed(): boolean {
    return this.#overflowed;
  }

  /**
   * A copy that continues from here, for trying out points (the browser's predicted samples) that
   * may never happen. It does not hold the runs this one has finished and not yet drained, so it is
   * cheap, and nothing the copy is given reaches this splitter.
   */
  fork(): DashSplitter {
    const copy = new DashSplitter(this.on, this.off);
    copy.#finishedTotal = this.#finishedTotal;
    copy.#run = this.#run.slice();
    copy.#drawing = this.#drawing;
    copy.#left = this.#left;
    copy.#started = this.#started;
    copy.#px = this.#px;
    copy.#py = this.#py;
    copy.#pp = this.#pp;
    copy.#total = this.#total;
    copy.#overflowed = this.#overflowed;
    return copy;
  }

  /** Takes the runs finished since the last call, oldest first. */
  drain(): Float32Array[] {
    const out = this.#finished;
    this.#finished = [];
    return out;
  }

  /**
   * The dash being drawn right now, with the end of the line as its end, or null while the line is
   * in a gap, or when the dash has only just begun (see `MIN_TAIL_RUN`).
   */
  tailRun(): Float32Array | null {
    if (!this.#started || this.#overflowed || !this.#drawing || this.#run.length < 3) return null;
    if (this.#finishedTotal > 0 && this.on - this.#left <= MIN_TAIL_RUN) return null;
    return Float32Array.from(this.#run);
  }

  /** Adds the next point of the line. */
  push(x: number, y: number, pressure: number): void {
    if (this.#overflowed) return;
    if (!this.#started) {
      this.#started = true;
      this.#px = x;
      this.#py = y;
      this.#pp = pressure;
      this.#run = [x, y, pressure];
      return;
    }
    let ax = this.#px;
    let ay = this.#py;
    let ap = this.#pp;
    this.#px = x;
    this.#py = y;
    this.#pp = pressure;
    let remaining = Math.hypot(x - ax, y - ay);
    this.#total += remaining;
    if (!Number.isFinite(this.#total) || this.#total / this.#period > MAX_DASH_RUNS) {
      this.#overflow();
      return;
    }
    if (remaining === 0) {
      // Same place, new pressure: carry it along while drawing.
      if (this.#drawing) this.#run.push(x, y, pressure);
      return;
    }
    while (remaining > this.#left) {
      // The current interval ends strictly inside this segment, at the cut C.
      const t = this.#left / remaining;
      const cx = ax + (x - ax) * t;
      const cy = ay + (y - ay) * t;
      const cp = ap + (pressure - ap) * t;
      if (this.#drawing) {
        this.#run.push(cx, cy, cp);
        this.#finished.push(Float32Array.from(this.#run));
        this.#finishedTotal += 1;
        this.#run = [];
        this.#drawing = false;
        this.#left = this.off;
        if (this.#finishedTotal > MAX_DASH_RUNS) {
          this.#overflow();
          return;
        }
      } else {
        this.#run = [cx, cy, cp];
        this.#drawing = true;
        this.#left = this.on;
      }
      ax = cx;
      ay = cy;
      ap = cp;
      remaining = Math.hypot(x - ax, y - ay);
    }
    this.#left -= remaining;
    if (this.#drawing) this.#run.push(x, y, pressure);
  }

  /** The runs not yet drained, then the one in progress: what `splitDashes` returns. */
  finish(): Float32Array[] {
    const out = this.drain();
    const tail = this.tailRun();
    if (tail !== null) out.push(tail);
    return out;
  }

  #overflow(): void {
    this.#overflowed = true;
    this.#finished = [];
    this.#run = [];
  }
}

/**
 * Splits flat `x, y, pressure` triples into the runs where a pattern of `on` then `off` (arc
 * length, world units) is drawn. The pattern starts "on" at the first point. Returns the input
 * as the single run when the pattern is unusable (non-positive or non-finite lengths), when the
 * stroke has fewer than two points, or when it would need more than `MAX_DASH_RUNS` runs.
 */
export function splitDashes(points: Float32Array, on: number, off: number): Float32Array[] {
  const n = Math.floor(points.length / 3);
  if (n < 2 || !usablePattern(on, off)) return [points];
  const splitter = new DashSplitter(on, off);
  for (let i = 0; i < n; i += 1) {
    splitter.push(
      points[i * 3] as number,
      points[i * 3 + 1] as number,
      points[i * 3 + 2] as number,
    );
    if (splitter.overflowed) return [points];
  }
  return splitter.finish();
}
