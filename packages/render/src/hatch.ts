/**
 * Hatch lines clipped to a polygon.
 *
 * `DrawContext` can clip to a rectangle only, so a hatched shape is drawn as the segments of the
 * hatch lines that lie inside its outline, computed here. Lines are anchored to the shape's local
 * origin (offset `k * spacing`), so a shape that moves, or rotates with its item, keeps its pattern.
 */
import type { Vec2 } from '@dvizh/geom2d';

export type HatchDirection = 'rising' | 'falling';

const SQRT_HALF = Math.SQRT1_2;

/**
 * Even-odd clip of parallel lines to `polygon` (implicitly closed). `rising` lines run from the
 * lower left to the upper right on screen (like `/`), `falling` ones like `\`. Returns flat
 * `[x0, y0, x1, y1, ...]` segments. `spacing` grows when needed so that no more than `maxLines`
 * lines are produced.
 */
export function hatchSegments(
  polygon: readonly Vec2[],
  direction: HatchDirection,
  spacing: number,
  maxLines: number,
): number[] {
  const n = polygon.length;
  if (n < 3 || !(spacing > 0)) return [];
  // Line direction d and unit normal nrm. Points on one line share the value nrm . p.
  const dx = SQRT_HALF;
  const dy = direction === 'rising' ? -SQRT_HALF : SQRT_HALF;
  const nx = direction === 'rising' ? SQRT_HALF : SQRT_HALF;
  const ny = direction === 'rising' ? SQRT_HALF : -SQRT_HALF;

  let cMin = Infinity;
  let cMax = -Infinity;
  for (const p of polygon) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return [];
    const c = nx * p.x + ny * p.y;
    if (c < cMin) cMin = c;
    if (c > cMax) cMax = c;
  }
  let step = spacing;
  if ((cMax - cMin) / step > maxLines) step = (cMax - cMin) / maxLines;
  const k0 = Math.ceil(cMin / step);
  const k1 = Math.floor(cMax / step);

  const out: number[] = [];
  const ts: number[] = [];
  for (let k = k0; k <= k1; k += 1) {
    const c = k * step;
    ts.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const a = polygon[j]!;
      const b = polygon[i]!;
      const sa = nx * a.x + ny * a.y - c;
      const sb = nx * b.x + ny * b.y - c;
      // Half-open rule: a vertex exactly on the line counts as being on the positive side, so it
      // is crossed once or twice, never an odd mix.
      if (sa < 0 !== sb < 0) {
        const t = sa / (sa - sb);
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        ts.push(dx * x + dy * y);
      }
    }
    ts.sort((p, q) => p - q);
    for (let m = 0; m + 1 < ts.length; m += 2) {
      const t0 = ts[m]!;
      const t1 = ts[m + 1]!;
      if (t1 - t0 < 1e-9) continue;
      // The point on the line with parameter t: c * nrm + t * d.
      out.push(c * nx + t0 * dx, c * ny + t0 * dy, c * nx + t1 * dx, c * ny + t1 * dy);
    }
  }
  return out;
}
