/**
 * From stored points to something drawable (ARCHITECTURE.md section 13.1).
 *
 * perfect-freehand is wrapped here and nowhere else: the rest of the app sees `strokePath`. The
 * same function draws the wet stroke (every frame, over the points so far) and the committed
 * stroke (once, cached by record), with the final point used as it is (`last: true`). Because
 * both run it over the same points with the same options, the stroke does not change shape at
 * the moment it is committed.
 */
import { dashArray, PATH_CMD, type DashStyle, type PathData } from '@dvizh/draw';
import { getStroke } from 'perfect-freehand';
import { splitDashes } from './dash';
import { NEUTRAL_PRESSURE } from './pressure';
import { smoothingParams, type SmoothingLevel } from './settings';

/** How strongly pressure changes the width of a stroke that has it (perfect-freehand `thinning`). */
export const PRESSURE_THINNING = 0.6;

export interface StrokeRenderOptions {
  /** Line width: the diameter at a pressure of 0.5, in world units. */
  readonly size: number;
  /** The record's `pressureEnabled`: pressure changes the width. Otherwise the width is constant. */
  readonly pressureEnabled: boolean;
  readonly smoothing: SmoothingLevel;
  readonly dash: DashStyle;
}

/** A closed polygon as flat `x, y` pairs. */
export type Polygon = Float32Array;

const DOT_SEGMENTS = 24;

function radiusAt(options: StrokeRenderOptions, pressure: number): number {
  const thinning = options.pressureEnabled ? PRESSURE_THINNING : 0;
  const p = options.pressureEnabled ? pressure : NEUTRAL_PRESSURE;
  return Math.max(0.01, options.size * (0.5 - thinning * (0.5 - p)));
}

function dotPolygon(cx: number, cy: number, radius: number): Polygon {
  const out = new Float32Array(DOT_SEGMENTS * 2);
  for (let i = 0; i < DOT_SEGMENTS; i += 1) {
    const a = (i / DOT_SEGMENTS) * 2 * Math.PI;
    out[i * 2] = cx + radius * Math.cos(a);
    out[i * 2 + 1] = cy + radius * Math.sin(a);
  }
  return out;
}

function allAtOnePoint(points: ArrayLike<number>, n: number): boolean {
  const x = points[0] as number;
  const y = points[1] as number;
  for (let i = 1; i < n; i += 1) {
    if (points[i * 3] !== x || points[i * 3 + 1] !== y) return false;
  }
  return true;
}

/**
 * The outline polygon of one run of points (flat `x, y, pressure` triples), or null when it has
 * no points or the width is not positive. A run that stays on one spot is a dot.
 */
export function strokeOutline(
  points: ArrayLike<number>,
  options: StrokeRenderOptions,
): Polygon | null {
  const n = Math.floor(points.length / 3);
  if (n === 0 || !(options.size > 0) || !Number.isFinite(options.size)) return null;
  if (allAtOnePoint(points, n)) {
    // The pressure of the heaviest sample: a press in place that pushed harder is a bigger dot.
    let pressure = points[2] as number;
    for (let i = 1; i < n; i += 1) pressure = Math.max(pressure, points[i * 3 + 2] as number);
    return dotPolygon(points[0] as number, points[1] as number, radiusAt(options, pressure));
  }
  const input: number[][] = new Array<number[]>(n);
  for (let i = 0; i < n; i += 1) {
    input[i] = [points[i * 3] as number, points[i * 3 + 1] as number, points[i * 3 + 2] as number];
  }
  const { streamline, smoothing } = smoothingParams(options.smoothing);
  const outline = getStroke(input, {
    size: options.size,
    thinning: options.pressureEnabled ? PRESSURE_THINNING : 0,
    smoothing,
    streamline,
    simulatePressure: false,
    last: true,
  });
  if (outline.length < 3) return null;
  const flat = new Float32Array(outline.length * 2);
  for (let i = 0; i < outline.length; i += 1) {
    const point = outline[i] as [number, number];
    flat[i * 2] = point[0];
    flat[i * 2 + 1] = point[1];
  }
  return flat;
}

/**
 * Turns polygons into one path: each polygon becomes a closed curve through the midpoints of its
 * edges (quadratic segments with the vertices as control points), which rounds off the corners of
 * the polygon perfect-freehand returns. Filled once, overlapping polygons do not darken each other.
 */
export function polygonsToPath(polygons: readonly Polygon[]): PathData {
  let segments = 0;
  let subpaths = 0;
  for (const polygon of polygons) {
    const count = polygon.length / 2;
    if (count < 3) continue;
    segments += count;
    subpaths += 1;
  }
  const cmds = new Uint8Array(subpaths * 2 + segments);
  const coords = new Float32Array(subpaths * 2 + segments * 4);
  let c = 0;
  let k = 0;
  for (const polygon of polygons) {
    const count = polygon.length / 2;
    if (count < 3) continue;
    const lastX = polygon[(count - 1) * 2] as number;
    const lastY = polygon[(count - 1) * 2 + 1] as number;
    cmds[c++] = PATH_CMD.moveTo;
    coords[k++] = (lastX + (polygon[0] as number)) / 2;
    coords[k++] = (lastY + (polygon[1] as number)) / 2;
    for (let i = 0; i < count; i += 1) {
      const x = polygon[i * 2] as number;
      const y = polygon[i * 2 + 1] as number;
      const next = (i + 1) % count;
      cmds[c++] = PATH_CMD.quadTo;
      coords[k++] = x;
      coords[k++] = y;
      coords[k++] = (x + (polygon[next * 2] as number)) / 2;
      coords[k++] = (y + (polygon[next * 2 + 1] as number)) / 2;
    }
    cmds[c++] = PATH_CMD.close;
  }
  return { cmds, coords };
}

/**
 * The path that fills one stroke chunk, in the chunk's local coordinates (position it with the
 * item's transform). An empty path for no points. For `dashed` and `dotted` the centre line is cut
 * into runs first (see `splitDashes`), using the same pattern lengths as every other backend.
 */
export function strokePath(points: ArrayLike<number>, options: StrokeRenderOptions): PathData {
  const flat = points instanceof Float32Array ? points : Float32Array.from(points);
  const polygons: Polygon[] = [];
  if (options.dash === 'solid' || !(options.size > 0)) {
    const polygon = strokeOutline(flat, options);
    if (polygon !== null) polygons.push(polygon);
  } else {
    const [on, off] = dashArray(options.dash, options.size) as [number, number];
    for (const run of splitDashes(flat, on, off)) {
      const polygon = strokeOutline(run, options);
      if (polygon !== null) polygons.push(polygon);
    }
  }
  return polygonsToPath(polygons);
}
