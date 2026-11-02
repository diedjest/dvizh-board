/**
 * Exact-looking form RECOGNITION, not exact arithmetic.
 *
 * A float such as 0.7071067811865476 carries no memory of how it was produced. This module
 * looks for a "simple" closed form (fraction, rational multiple of ПЂ, rational multiple of a
 * square root) whose value lies within a tolerance of the float, and reports the first good
 * match. A match means "this float is indistinguishable from that form at the requested
 * tolerance", never "this number IS that form". Every function here is therefore tolerance
 * driven, and the tests pin both true matches and near misses.
 *
 * Tolerance is absolute (in the same units as the value) with a floor of a few ulps of the
 * value, so float noise at large magnitudes cannot make recognition impossible. Values above
 * `MAX_MAGNITUDE` are never recognised: at that size the ulp floor alone is wide enough for
 * arbitrary garbage to land within tolerance of some p/q or pПЂ/q.
 */

export type ExactStyle = 'fraction' | 'pi' | 'surd';

export interface RecognizeOpts {
  /** Absolute tolerance. Default 1e-9. Non-finite or negative values fall back to the default. */
  tolerance?: number;
  /** Largest denominator tried, 1..10000. Default 100. */
  maxDenominator?: number;
  /** Largest square-free radicand tried, 2..1000. Default 50. */
  maxRadicand?: number;
}

export const DEFAULT_TOLERANCE = 1e-9;
export const DEFAULT_MAX_DENOMINATOR = 100;
export const DEFAULT_MAX_RADICAND = 50;
export const MAX_MAGNITUDE = 1e6;

interface Candidate {
  text: string;
  error: number;
}

function clampInt(v: number | undefined, lo: number, hi: number, dflt: number): number {
  if (v === undefined || !Number.isFinite(v)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/** Smallest q in 1..maxDen with |a - p*scale/q| <= tol for p = round(a*q/scale), p >= minP. */
function search(
  a: number,
  scale: number,
  tol: number,
  maxDen: number,
  minP: number,
): { p: number; q: number; error: number } | null {
  for (let q = 1; q <= maxDen; q++) {
    const p = Math.round((a * q) / scale);
    if (p < minP || !Number.isSafeInteger(p)) continue;
    const error = Math.abs(a - (p * scale) / q);
    if (error <= tol) {
      const g = gcd(p, q) || 1;
      return { p: p / g, q: q / g, error };
    }
  }
  return null;
}

function fraction(a: number, tol: number, maxDen: number): Candidate | null {
  const m = search(a, 1, tol, maxDen, 0);
  if (m === null) return null;
  return { text: m.q === 1 ? `${m.p}` : `${m.p}/${m.q}`, error: m.error };
}

function piMultiple(a: number, tol: number, maxDen: number): Candidate | null {
  const m = search(a, Math.PI, tol, maxDen, 1);
  if (m === null) return null;
  const num = m.p === 1 ? 'ПЂ' : `${m.p}ПЂ`;
  return { text: m.q === 1 ? num : `${num}/${m.q}`, error: m.error };
}

function isSquareFree(n: number): boolean {
  for (let k = 2; k * k <= n; k++) if (n % (k * k) === 0) return false;
  return true;
}

function surd(a: number, tol: number, maxDen: number, maxRad: number): Candidate | null {
  for (let b = 2; b <= maxRad; b++) {
    if (!isSquareFree(b)) continue;
    const m = search(a, Math.sqrt(b), tol, maxDen, 1);
    if (m === null) continue;
    const num = m.p === 1 ? `в€љ${b}` : `${m.p}в€љ${b}`;
    return { text: m.q === 1 ? num : `${num}/${m.q}`, error: m.error };
  }
  return null;
}

/**
 * Returns the recognised closed form of `value` for the given style(s), or null when no
 * form lies within tolerance. `style` may be one form or `'exact'`, which tries fraction,
 * ПЂ-multiple and surd and keeps the one that lies closest to the float. A later form
 * replaces an earlier one only if it is closer by more than float noise, so 1/2 is never
 * displayed as 7ПЂ/44 merely because both pass a loose tolerance.
 */
export function recognizeExact(
  value: number,
  style: ExactStyle | 'exact',
  opts: RecognizeOpts = {},
): string | null {
  if (!Number.isFinite(value)) return null;
  const a = Math.abs(value);
  if (a > MAX_MAGNITUDE) return null;
  const requested = opts.tolerance;
  const base =
    requested !== undefined && Number.isFinite(requested) && requested >= 0
      ? requested
      : DEFAULT_TOLERANCE;
  const noise = 8 * Number.EPSILON * Math.max(1, a);
  const tol = Math.max(base, noise);
  const maxDen = clampInt(opts.maxDenominator, 1, 10_000, DEFAULT_MAX_DENOMINATOR);
  const maxRad = clampInt(opts.maxRadicand, 2, 1000, DEFAULT_MAX_RADICAND);

  const candidates: (Candidate | null)[] = [];
  if (style === 'fraction' || style === 'exact') candidates.push(fraction(a, tol, maxDen));
  if (style === 'pi' || style === 'exact') candidates.push(piMultiple(a, tol, maxDen));
  if (style === 'surd' || style === 'exact') candidates.push(surd(a, tol, maxDen, maxRad));

  let best: Candidate | null = null;
  for (const c of candidates) {
    if (c !== null && (best === null || c.error < best.error - noise)) best = c;
  }
  if (best === null) return null;
  const nonZero = best.text !== '0';
  return value < 0 && nonZero ? `-${best.text}` : best.text;
}
