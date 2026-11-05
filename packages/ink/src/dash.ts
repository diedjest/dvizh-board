/**
 * Dashing a stroke's centre line (ARCHITECTURE.md section 13.1, "dashed option").
 *
 * A pen stroke is a filled outline, not a stroked path, so a dash pattern cannot be handed to the
 * canvas. Instead the centre line is cut into the "on" runs of the pattern by arc length, and each
 * run is outlined on its own. Run ends are interpolated, including pressure, so the width stays
 * continuous along the line.
 */

/** Past this many runs a stroke is drawn solid, so a tiny pattern on a huge stroke stays cheap. */
export const MAX_DASH_RUNS = 20_000;

/**
 * Splits flat `x, y, pressure` triples into the runs where a pattern of `on` then `off` (arc
 * length, world units) is drawn. The pattern starts "on" at the first point. Returns the input
 * as the single run when the pattern is unusable (non-positive or non-finite lengths), when the
 * stroke has fewer than two points, or when it would need more than `MAX_DASH_RUNS` runs.
 */
export function splitDashes(points: Float32Array, on: number, off: number): Float32Array[] {
  const n = Math.floor(points.length / 3);
  if (n < 2 || !(on > 0) || !(off > 0) || !Number.isFinite(on) || !Number.isFinite(off)) {
    return [points];
  }
  let total = 0;
  for (let i = 1; i < n; i += 1) {
    total += Math.hypot(
      (points[i * 3] as number) - (points[(i - 1) * 3] as number),
      (points[i * 3 + 1] as number) - (points[(i - 1) * 3 + 1] as number),
    );
  }
  const period = on + off;
  if (!Number.isFinite(total) || total / period > MAX_DASH_RUNS) return [points];

  const runs: Float32Array[] = [];
  let run: number[] = [points[0] as number, points[1] as number, points[2] as number];
  let drawing = true;
  // Arc length left before the pattern switches between on and off.
  let left = on;
  let toggles = 0;

  for (let i = 1; i < n; i += 1) {
    let ax = points[(i - 1) * 3] as number;
    let ay = points[(i - 1) * 3 + 1] as number;
    let ap = points[(i - 1) * 3 + 2] as number;
    const bx = points[i * 3] as number;
    const by = points[i * 3 + 1] as number;
    const bp = points[i * 3 + 2] as number;
    let remaining = Math.hypot(bx - ax, by - ay);
    if (remaining === 0) {
      // Same place, new pressure: carry it along while drawing.
      if (drawing) run.push(bx, by, bp);
      continue;
    }
    while (remaining > left) {
      // The current interval ends strictly inside this segment, at the cut C.
      toggles += 1;
      if (toggles > 2 * MAX_DASH_RUNS + n) return [points];
      const t = left / remaining;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      const cp = ap + (bp - ap) * t;
      if (drawing) {
        run.push(cx, cy, cp);
        runs.push(Float32Array.from(run));
        run = [];
        drawing = false;
        left = off;
      } else {
        run = [cx, cy, cp];
        drawing = true;
        left = on;
      }
      ax = cx;
      ay = cy;
      ap = cp;
      remaining = Math.hypot(bx - ax, by - ay);
    }
    left -= remaining;
    if (drawing) run.push(bx, by, bp);
  }
  if (drawing && run.length >= 3) runs.push(Float32Array.from(run));
  return runs;
}
