/**
 * The path that fills a stroke chunk while it is still growing (ARCHITECTURE.md sections 1.4 and
 * 13.1), without redoing the parts that cannot change.
 *
 * The wet layer redraws the chunk being drawn every frame, and a chunk holds up to 5,000 points.
 * A solid stroke is one outline over all of them (cheap enough to redo). A dashed or dotted one is
 * many outlines, one per dash, and all but the last are final as soon as the pattern has moved on
 * from them: they are outlined once, kept in groups, and only the dash in progress (plus any
 * predicted samples) is outlined again. The result is the same polygons, in the same order, that
 * `strokePath` makes over the whole chunk, so the stroke does not change when it is committed.
 */
import { dashArray, type PathData } from '@dvizh/draw';
import { DashSplitter } from './dash';
import {
  polygonsToPath,
  strokeOutline,
  strokePath,
  type Polygon,
  type StrokeRenderOptions,
} from './outline';

/** Finished dashes are joined into one path per this many, so there is not one path call per dash. */
const RUNS_PER_PATH = 128;

/**
 * Builds the fill paths of one chunk as its points grow. One instance serves one chunk with fixed
 * options; make a new one when the chunk or the options change.
 */
export class ChunkPathCache {
  readonly #options: StrokeRenderOptions;
  readonly #splitter: DashSplitter | null;
  #fed = 0;
  /** Paths of finished dashes, `RUNS_PER_PATH` dashes each. */
  readonly #frozen: PathData[] = [];
  /** Outlines of finished dashes not yet in a path of their own. */
  #pending: Polygon[] = [];

  constructor(options: StrokeRenderOptions) {
    this.#options = options;
    if (options.dash === 'solid' || !(options.size > 0)) {
      this.#splitter = null;
    } else {
      const [on, off] = dashArray(options.dash, options.size) as [number, number];
      this.#splitter = new DashSplitter(on, off);
    }
  }

  /**
   * The paths that fill `points` (flat `x, y, pressure` triples, local to the chunk), to be drawn
   * with the chunk's transform. The first `stableCount` points are final and must be the same ones,
   * in the same order, on every call: they are remembered. Any points after them are provisional
   * (the browser's predicted samples) and are drawn but not remembered.
   */
  paths(points: Float32Array, stableCount: number): readonly PathData[] {
    const splitter = this.#splitter;
    const total = Math.floor(points.length / 3);
    const stable = Math.max(0, Math.min(stableCount, total));
    if (splitter === null || splitter.overflowed) return [strokePath(points, this.#options)];

    if (stable < this.#fed) {
      throw new RangeError('A chunk path cache cannot go back: its points only grow');
    }
    for (; this.#fed < stable; this.#fed += 1) {
      const i = this.#fed * 3;
      splitter.push(points[i] as number, points[i + 1] as number, points[i + 2] as number);
    }
    if (splitter.overflowed) return [strokePath(points, this.#options)];
    this.#keepFinished(splitter);

    // The dash in progress, and whatever the provisional points add to it, is redone every call.
    const tail: Polygon[] = [];
    let ahead = splitter;
    if (total > stable) {
      ahead = splitter.fork();
      for (let i = stable; i < total; i += 1) {
        ahead.push(
          points[i * 3] as number,
          points[i * 3 + 1] as number,
          points[i * 3 + 2] as number,
        );
      }
      if (ahead.overflowed) return [strokePath(points, this.#options)];
      for (const run of ahead.drain()) this.#add(tail, run);
    }
    const open = ahead.tailRun();
    if (open !== null) this.#add(tail, open);
    return [...this.#frozen, polygonsToPath([...this.#pending, ...tail])];
  }

  #keepFinished(splitter: DashSplitter): void {
    for (const run of splitter.drain()) {
      this.#add(this.#pending, run);
      if (this.#pending.length >= RUNS_PER_PATH) {
        this.#frozen.push(polygonsToPath(this.#pending));
        this.#pending = [];
      }
    }
  }

  #add(into: Polygon[], run: Float32Array): void {
    const polygon = strokeOutline(run, this.#options);
    if (polygon !== null) into.push(polygon);
  }
}
