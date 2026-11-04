/**
 * Page background patterns as geometry (ARCHITECTURE.md sections 6.3 and 10.7).
 *
 * `planBackground` is pure: it turns a page background, a camera and a viewport size into lines,
 * arcs and dots in screen (CSS pixel) coordinates. `drawBackground` (see `background.ts`) paints a
 * plan through a `DrawContext`. Keeping the two apart lets tests assert on the geometry itself.
 *
 * World anchoring. Every mark is a pure function of its world position and the camera: line `k`
 * of a family sits at world offset `k * spacing`, never at "previous line plus spacing". So panning
 * cannot make the pattern drift, and a pan by any amount lands on the same marks as a fresh draw.
 *
 * Level of detail. Marks form nested ladders: level `k` keeps every `2^k`-th mark of level 0. A
 * mark's opacity depends only on the zoom and on the coarsest ladder it belongs to, and it falls
 * smoothly to zero as that ladder's screen spacing drops from `LOD_FULL_PX` (8 px) to `LOD_ZERO_PX`.
 * Spacing therefore doubles as you zoom out, the marks that disappear fade first instead of
 * popping, and the drawn count stays proportional to the viewport instead of to the zoom. Minor
 * (subdivision) lines fade out the same way and never come back as majors. The honeycomb is the
 * one pattern whose levels do not nest, so two levels are cross-faded.
 */
import type { PageBackground } from '@dvizh/schema';
import type { CameraState } from './camera';

/** From this on-screen spacing (CSS px) a mark class is drawn at full strength. */
export const LOD_FULL_PX = 8;
/** At or under this spacing a mark class is not drawn at all. */
export const LOD_ZERO_PX = 6;
/** Strength of subdivision (minor) lines relative to major lines. */
export const MINOR_ALPHA = 0.5;
/** Dot radius in CSS pixels. */
export const DOT_RADIUS_CSS = 1;
/** Angle between polar spokes: 15 degrees. */
export const SPOKE_STEP = Math.PI / 12;
export const SPOKE_COUNT = 24;
/** Marks are generated this far (CSS px) outside the viewport so their ends are never visible. */
export const PLAN_MARGIN_PX = 2;

/** Hard limits that keep a pathological input (a huge viewport, a tiny spacing) from freezing a frame. */
const MAX_RUNGS_PER_FAMILY = 8192;
const MAX_DOTS = 250_000;
const MAX_HEXES = 60_000;
/** Circles up to this radius (CSS px) are emitted as arcs; larger ones as short chords. */
const MAX_ARC_RADIUS_PX = 50_000;
/** Chord error for large circles, CSS px. */
const CHORD_TOLERANCE_PX = 0.05;
const MAX_CHORDS_PER_CIRCLE = 2048;
/** All chords of one plan together; only a viewport far larger than any canvas gets near it. */
const MAX_CHORDS_PER_PLAN = 100_000;

/** Beyond this many doublings the spacing is meaningless (and `2 ** k` would overflow). */
const MAX_LOD_LEVEL = 1000;

const SQRT3 = Math.sqrt(3);
const TWO_PI = 2 * Math.PI;
const EPS_SNAP = 1e-7;

export type PatternName = PageBackground['pattern'];

export interface PlanInput {
  readonly pattern: PatternName;
  /** World units. For `isometric`, `isoDots` and `hex` this is the side of the lattice triangle or hexagon. */
  readonly spacing: number;
  /** Minor lines per major cell. Used by `graph`, `isometric` and `polar` (circles); others ignore it. */
  readonly subdivisions: number;
  /** Viewport size in CSS pixels. */
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Device pixels per CSS pixel; axis-aligned lines are placed on the device pixel grid. */
  readonly pixelRatio: number;
  readonly camera: CameraState;
  /** Place axis-aligned lines and dots on whole device pixels. Default true. */
  readonly snap?: boolean;
}

/** Marks of one opacity. Coordinates are CSS pixels in the viewport. */
export interface PatternBatch {
  /** 0..1, multiplies the pattern color. Always above 0. */
  readonly alpha: number;
  /** `x0 y0 x1 y1` per line segment. */
  readonly segments: Float64Array;
  /** `cx cy r a0 a1` per circular arc (radians, sweeping from `a0` to `a1`). */
  readonly arcs: Float64Array;
  /** `x y` per dot center. */
  readonly dots: Float64Array;
}

/**
 * Dots are circles up to this many per viewport and equal-area squares beyond (see `dotShape`).
 * The decision uses the expected count (viewport area over cell area), never the count of the
 * batch, so panning cannot flip it and make dots change shape under the cursor.
 */
export const MAX_CIRCLE_DOTS = 1500;

export type DotShape = 'circle' | 'square';

export interface PatternPlan {
  readonly pattern: PatternName;
  /** Line width in CSS px: a whole number of device pixels. */
  readonly lineWidth: number;
  /** Dot radius in CSS px. */
  readonly dotRadius: number;
  /** How to draw the dots: a circle each, or a square of the same area when they are crowded. */
  readonly dotShape: DotShape;
  readonly batches: readonly PatternBatch[];
  /** Segments plus arcs, over all batches. */
  readonly lineCount: number;
  readonly dotCount: number;
}

// --- Level of detail ------------------------------------------------------------------------------

/**
 * Strength of a mark class whose on-screen spacing is `px`: 1 from `LOD_FULL_PX` up, 0 at
 * `LOD_ZERO_PX` and below, smooth and monotonic in between (so it has no visible step).
 */
export function lodAlpha(px: number): number {
  if (!(px > LOD_ZERO_PX)) return 0;
  if (px >= LOD_FULL_PX) return 1;
  const t = (px - LOD_ZERO_PX) / (LOD_FULL_PX - LOD_ZERO_PX);
  return t * t * (3 - 2 * t);
}

/**
 * The finest ladder level that is allowed on screen: the smallest `k >= 0` with `px * 2^k` at least
 * `LOD_ZERO_PX`. Returns -1 when `px` is not a positive finite number or the level is absurd.
 */
export function lodLevel(px: number): number {
  if (!(px > 0) || !Number.isFinite(px)) return -1;
  if (px >= LOD_ZERO_PX) return 0;
  // Logs of the two numbers, not the log of their ratio: the ratio overflows for denormal `px`.
  const estimate = Math.ceil(Math.log2(LOD_ZERO_PX) - Math.log2(px));
  if (!(estimate <= MAX_LOD_LEVEL)) return -1;
  let k = Math.max(0, estimate);
  // The estimate can be off by one near a power of two; settle it exactly.
  while (k <= MAX_LOD_LEVEL && px * 2 ** k < LOD_ZERO_PX) k += 1;
  while (k > 0 && px * 2 ** (k - 1) >= LOD_ZERO_PX) k -= 1;
  return k > MAX_LOD_LEVEL ? -1 : k;
}

// --- Batches --------------------------------------------------------------------------------------

class BatchBuilder {
  readonly segments: number[] = [];
  readonly arcs: number[] = [];
  readonly dots: number[] = [];
  constructor(readonly alpha: number) {}

  get isEmpty(): boolean {
    return this.segments.length === 0 && this.arcs.length === 0 && this.dots.length === 0;
  }
}

class PlanBuilder {
  readonly #batches = new Map<number, BatchBuilder>();

  /**
   * The builder for marks of this opacity (one batch per distinct opacity). Marks with no opacity
   * go to a builder that is never read, so callers need no special case.
   */
  batch(alpha: number): BatchBuilder {
    if (!(alpha > 0)) return new BatchBuilder(0);
    const a = Math.min(1, alpha);
    let batch = this.#batches.get(a);
    if (batch === undefined) {
      batch = new BatchBuilder(a);
      this.#batches.set(a, batch);
    }
    return batch;
  }

  build(
    pattern: PatternName,
    lineWidth: number,
    dotRadius: number,
    dotShape: DotShape,
  ): PatternPlan {
    const batches: PatternBatch[] = [];
    let lineCount = 0;
    let dotCount = 0;
    for (const b of [...this.#batches.values()].sort((x, y) => y.alpha - x.alpha)) {
      if (b.isEmpty) continue;
      batches.push({
        alpha: b.alpha,
        segments: Float64Array.from(b.segments),
        arcs: Float64Array.from(b.arcs),
        dots: Float64Array.from(b.dots),
      });
      lineCount += b.segments.length / 4 + b.arcs.length / 5;
      dotCount += b.dots.length / 2;
    }
    return { pattern, lineWidth, dotRadius, dotShape, batches, lineCount, dotCount };
  }
}

// --- One-dimensional ladders ----------------------------------------------------------------------

/** Offsets (world units along a line normal) of the lines to draw, grouped by opacity. */
export interface Rungs {
  readonly full: number[];
  readonly fade: number[];
  readonly fadeAlpha: number;
  readonly minor: number[];
  readonly minorAlpha: number;
}

const NO_RUNGS: Rungs = { full: [], fade: [], fadeAlpha: 0, minor: [], minorAlpha: 0 };

/**
 * The lines `k * d` (major) and `k * d / n` (minor) within `[lo, hi]` that are worth drawing at
 * `zoom`, with their opacities.
 *
 * Majors form the doubling ladder described in the file header; minors are drawn only while their
 * own spacing is above the fade limit. Offsets are computed directly from the integer index, so
 * the same line has bit-identical offset whatever the camera.
 */
export function ladderRungs(lo: number, hi: number, d: number, n: number, zoom: number): Rungs {
  const majorPx = d * zoom;
  const level = lodLevel(majorPx);
  if (level < 0 || !(hi >= lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return NO_RUNGS;
  const minorAlpha = n > 1 ? lodAlpha(majorPx / n) : 0;

  if (minorAlpha > 0) {
    // Level 0 with visible minors: every fine line, split into majors and minors.
    const i0 = Math.ceil((lo * n) / d);
    const i1 = Math.floor((hi * n) / d);
    if (i1 - i0 + 1 > MAX_RUNGS_PER_FAMILY) return NO_RUNGS;
    const full: number[] = [];
    const minor: number[] = [];
    for (let i = i0; i <= i1; i += 1) {
      if (i % n === 0) full.push((i / n) * d);
      else minor.push((i * d) / n);
    }
    return { full, fade: [], fadeAlpha: 1, minor, minorAlpha };
  }

  const stride = 2 ** level;
  const step = d * stride;
  const j0 = Math.ceil(lo / step);
  const j1 = Math.floor(hi / step);
  if (j1 - j0 + 1 > MAX_RUNGS_PER_FAMILY) return NO_RUNGS;
  const fadeAlpha = lodAlpha(majorPx * stride);
  const full: number[] = [];
  const fade: number[] = [];
  for (let j = j0; j <= j1; j += 1) {
    const value = j * stride * d;
    // Odd multiples exist only at this level; even ones also belong to the next, coarser, level.
    if (fadeAlpha < 1 && Math.abs(j) % 2 === 1) fade.push(value);
    else full.push(value);
  }
  return { full, fade, fadeAlpha, minor: [], minorAlpha: 0 };
}

// --- Geometry helpers -----------------------------------------------------------------------------

interface Frame {
  readonly zoom: number;
  readonly camX: number;
  readonly camY: number;
  readonly ratio: number;
  readonly snap: boolean;
  /** Device pixel width of a line, and the same in CSS px. */
  readonly lineDevice: number;
  /** Clip rectangle with margin. */
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
}

function snapLine(frame: Frame, c: number): number {
  if (!frame.snap) return c;
  const v = c * frame.ratio;
  const snapped =
    frame.lineDevice % 2 === 1 ? Math.floor(v + EPS_SNAP) + 0.5 : Math.floor(v + 0.5 + EPS_SNAP);
  return snapped / frame.ratio;
}

function snapPoint(frame: Frame, c: number): number {
  if (!frame.snap) return c;
  return Math.floor(c * frame.ratio + 0.5 + EPS_SNAP) / frame.ratio;
}

/** World range of `n . p` over the viewport rectangle (with margin), for unit normal `n`. */
function worldRange(frame: Frame, nx: number, ny: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const sx of [frame.xMin, frame.xMax]) {
    for (const sy of [frame.yMin, frame.yMax]) {
      const v = nx * (frame.camX + sx / frame.zoom) + ny * (frame.camY + sy / frame.zoom);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return [lo, hi];
}

/** Clips the ray `from + s * (ux, uy)`, `s` in `[sLo, sHi]`, to the frame. Returns the `s` range or null. */
function clipRay(
  frame: Frame,
  px: number,
  py: number,
  ux: number,
  uy: number,
  sLo: number,
  sHi: number,
): [number, number] | null {
  let lo = sLo;
  let hi = sHi;
  const axes: [number, number, number, number][] = [
    [px, ux, frame.xMin, frame.xMax],
    [py, uy, frame.yMin, frame.yMax],
  ];
  for (const [p, u, min, max] of axes) {
    if (Math.abs(u) < 1e-12) {
      if (p < min || p > max) return null;
      continue;
    }
    const a = (min - p) / u;
    const b = (max - p) / u;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  return hi > lo ? [lo, hi] : null;
}

/** Appends the screen segment of the line `n . p = value` (world) to `out`. */
function pushLine(out: number[], frame: Frame, nx: number, ny: number, value: number): void {
  const c = (value - (nx * frame.camX + ny * frame.camY)) * frame.zoom;
  if (ny === 0) {
    const x = snapLine(frame, c);
    if (x >= frame.xMin && x <= frame.xMax) out.push(x, frame.yMin, x, frame.yMax);
    return;
  }
  if (nx === 0) {
    const y = snapLine(frame, c);
    if (y >= frame.yMin && y <= frame.yMax) out.push(frame.xMin, y, frame.xMax, y);
    return;
  }
  const tx = -ny;
  const ty = nx;
  const bx = c * nx;
  const by = c * ny;
  const s = clipRay(frame, bx, by, tx, ty, -Infinity, Infinity);
  if (s === null) return;
  out.push(bx + s[0] * tx, by + s[0] * ty, bx + s[1] * tx, by + s[1] * ty);
}

/** Adds the lines of one family (unit normal, spacing `d`, `n` subdivisions) to the plan. */
function addFamily(
  plan: PlanBuilder,
  frame: Frame,
  nx: number,
  ny: number,
  d: number,
  n: number,
): void {
  const [lo, hi] = worldRange(frame, nx, ny);
  const r = ladderRungs(lo, hi, d, n, frame.zoom);
  const put = (alpha: number, values: number[]): void => {
    const batch = plan.batch(alpha);
    for (const v of values) pushLine(batch.segments, frame, nx, ny, v);
  };
  put(1, r.full);
  put(r.fadeAlpha, r.fade);
  put(r.minorAlpha * MINOR_ALPHA, r.minor);
}

// --- Patterns -------------------------------------------------------------------------------------

/** Whole subdivisions per cell, at least 1; a non-finite value (corrupt data) counts as 1. */
function subdivisionsOf(input: PlanInput): number {
  return Number.isFinite(input.subdivisions) ? Math.max(1, Math.floor(input.subdivisions)) : 1;
}

function planLines(plan: PlanBuilder, frame: Frame, input: PlanInput): void {
  const d = input.spacing;
  const n = subdivisionsOf(input);
  switch (input.pattern) {
    case 'grid':
      addFamily(plan, frame, 1, 0, d, 1);
      addFamily(plan, frame, 0, 1, d, 1);
      return;
    case 'graph':
      addFamily(plan, frame, 1, 0, d, n);
      addFamily(plan, frame, 0, 1, d, n);
      return;
    case 'lined':
      addFamily(plan, frame, 0, 1, d, 1);
      return;
    case 'isometric': {
      // Three families at 90, 30 and 150 degrees. `spacing` is the triangle side, so the distance
      // between neighbouring parallel lines is side * sqrt(3) / 2. All three pass through the
      // origin, and with normals n1, n2, n1 + n2 their crossings form the triangular lattice.
      const h = (d * SQRT3) / 2;
      addFamily(plan, frame, 1, 0, h, n);
      addFamily(plan, frame, -0.5, SQRT3 / 2, h, n);
      addFamily(plan, frame, 0.5, SQRT3 / 2, h, n);
      return;
    }
    default:
      return;
  }
}

/** Visible index range of a lattice with the given step along one axis. */
function indexRange(lo: number, hi: number, step: number): [number, number] {
  return [Math.ceil(lo / step), Math.floor(hi / step)];
}

/** Circles while the viewport holds few dots, squares of the same area when it holds many. */
function dotShapeFor(input: PlanInput, cellAreaPx: number): DotShape {
  return (input.cssWidth * input.cssHeight) / cellAreaPx > MAX_CIRCLE_DOTS ? 'square' : 'circle';
}

function planDots(plan: PlanBuilder, frame: Frame, input: PlanInput): DotShape {
  const px = input.spacing * frame.zoom;
  let level = lodLevel(px);
  if (level < 0) return 'circle';
  const wxLo = frame.camX + frame.xMin / frame.zoom;
  const wxHi = frame.camX + frame.xMax / frame.zoom;
  const wyLo = frame.camY + frame.yMin / frame.zoom;
  const wyHi = frame.camY + frame.yMax / frame.zoom;

  let step = input.spacing * 2 ** level;
  let [i0, i1] = indexRange(wxLo, wxHi, step);
  let [j0, j1] = indexRange(wyLo, wyHi, step);
  while ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_DOTS && level < MAX_LOD_LEVEL) {
    level += 1;
    step = input.spacing * 2 ** level;
    [i0, i1] = indexRange(wxLo, wxHi, step);
    [j0, j1] = indexRange(wyLo, wyHi, step);
  }
  const alpha = lodAlpha(px * 2 ** level);
  const full = plan.batch(1);
  const fade = plan.batch(alpha < 1 ? alpha : 0);
  const stride = 2 ** level;
  for (let j = j0; j <= j1; j += 1) {
    const y = snapPoint(frame, (j * stride * input.spacing - frame.camY) * frame.zoom);
    for (let i = i0; i <= i1; i += 1) {
      const x = snapPoint(frame, (i * stride * input.spacing - frame.camX) * frame.zoom);
      // Points with an odd index exist only at this level; the rest also belong to the next one.
      const odd = Math.abs(i) % 2 === 1 || Math.abs(j) % 2 === 1;
      (alpha < 1 && odd ? fade : full).dots.push(x, y);
    }
  }
  const cellPx = step * frame.zoom;
  return dotShapeFor(input, cellPx * cellPx);
}

function planIsoDots(plan: PlanBuilder, frame: Frame, input: PlanInput): DotShape {
  // Lattice points i * u + j * v with u = (0, s) and v = (s * sqrt(3) / 2, s / 2): columns a
  // distance h = s * sqrt(3) / 2 apart, every other column shifted down by half a side.
  const px = ((input.spacing * SQRT3) / 2) * frame.zoom;
  let level = lodLevel(px);
  if (level < 0) return 'circle';
  const wxLo = frame.camX + frame.xMin / frame.zoom;
  const wxHi = frame.camX + frame.xMax / frame.zoom;
  const wyLo = frame.camY + frame.yMin / frame.zoom;
  const wyHi = frame.camY + frame.yMax / frame.zoom;

  const count = (lvl: number): number => {
    const side = input.spacing * 2 ** lvl;
    const [a, b] = indexRange(wxLo, wxHi, (side * SQRT3) / 2);
    return (b - a + 1) * ((wyHi - wyLo) / side + 2);
  };
  while (count(level) > MAX_DOTS && level < MAX_LOD_LEVEL) level += 1;

  const stride = 2 ** level;
  const side = input.spacing * stride;
  const h = (side * SQRT3) / 2;
  const alpha = lodAlpha(px * stride);
  const full = plan.batch(1);
  const fade = plan.batch(alpha < 1 ? alpha : 0);
  const [j0, j1] = indexRange(wxLo, wxHi, h);
  for (let j = j0; j <= j1; j += 1) {
    const x = snapPoint(frame, (j * h - frame.camX) * frame.zoom);
    const shift = (j * side) / 2;
    const [i0, i1] = indexRange(wyLo - shift, wyHi - shift, side);
    for (let i = i0; i <= i1; i += 1) {
      const y = snapPoint(frame, (i * side + shift - frame.camY) * frame.zoom);
      const odd = Math.abs(i) % 2 === 1 || Math.abs(j) % 2 === 1;
      (alpha < 1 && odd ? fade : full).dots.push(x, y);
    }
  }
  const sidePx = side * frame.zoom;
  return dotShapeFor(input, sidePx * ((sidePx * SQRT3) / 2));
}

/** Number of flat-top cells of circumradius `side` that cover a world rectangle (an estimate, rounded up). */
function hexCellCount(
  side: number,
  wxLo: number,
  wxHi: number,
  wyLo: number,
  wyHi: number,
): number {
  return ((wxHi - wxLo) / (1.5 * side) + 3) * ((wyHi - wyLo) / (SQRT3 * side) + 3);
}

/**
 * Appends the segments of a honeycomb of circumradius `side`. Each cell draws three of its six
 * edges, as one chain V0 (right), V1 (lower right), V2 (lower left), V3 (left): the edges whose
 * outward normals point at 30, 90 and 150 degrees. A shared edge has opposite normals on its two
 * cells, so exactly one of the two draws it.
 */
function pushHexLevel(
  out: number[],
  frame: Frame,
  side: number,
  wxLo: number,
  wxHi: number,
  wyLo: number,
  wyHi: number,
): void {
  // Flat-top cells with centers at (1.5 s q, sqrt(3) s (r + q / 2)).
  const colStep = 1.5 * side;
  const rowStep = SQRT3 * side;
  const half = side / 2;
  const tall = (SQRT3 / 2) * side;
  const z = frame.zoom;
  const [q0, q1] = indexRange(wxLo - side, wxHi + side, colStep);
  for (let q = q0; q <= q1; q += 1) {
    const cx = q * colStep;
    const shift = (q * rowStep) / 2;
    const [r0, r1] = indexRange(wyLo - rowStep - shift, wyHi + rowStep - shift, rowStep);
    const v0x = (cx + side - frame.camX) * z;
    const v1x = (cx + half - frame.camX) * z;
    const v2x = (cx - half - frame.camX) * z;
    const v3x = (cx - side - frame.camX) * z;
    for (let r = r0; r <= r1; r += 1) {
      const cy = rowStep * r + shift;
      const topY = (cy - frame.camY) * z;
      const bottomY = (cy + tall - frame.camY) * z;
      out.push(
        v0x,
        topY,
        v1x,
        bottomY, // V0 -> V1
        v1x,
        bottomY,
        v2x,
        bottomY, // V1 -> V2
        v2x,
        bottomY,
        v3x,
        topY, // V2 -> V3
      );
    }
  }
}

function planHex(plan: PlanBuilder, frame: Frame, input: PlanInput): void {
  // The metric is the distance between neighbouring cell centers.
  const px = SQRT3 * input.spacing * frame.zoom;
  let level = lodLevel(px);
  if (level < 0) return;
  const wxLo = frame.camX + frame.xMin / frame.zoom;
  const wxHi = frame.camX + frame.xMax / frame.zoom;
  const wyLo = frame.camY + frame.yMin / frame.zoom;
  const wyHi = frame.camY + frame.yMax / frame.zoom;
  while (
    level < MAX_LOD_LEVEL &&
    hexCellCount(input.spacing * 2 ** level, wxLo, wxHi, wyLo, wyHi) > MAX_HEXES
  ) {
    level += 1;
  }

  // Honeycomb levels do not nest, so while this level fades out the next one fades in.
  const alpha = lodAlpha(px * 2 ** level);
  pushHexLevel(
    plan.batch(alpha).segments,
    frame,
    input.spacing * 2 ** level,
    wxLo,
    wxHi,
    wyLo,
    wyHi,
  );
  if (alpha < 1) {
    pushHexLevel(
      plan.batch(1 - alpha).segments,
      frame,
      input.spacing * 2 ** (level + 1),
      wxLo,
      wxHi,
      wyLo,
      wyHi,
    );
  }
}

/** Distance bounds from `(cx, cy)` to the frame rectangle. */
function distanceRange(frame: Frame, cx: number, cy: number): [number, number] {
  const nearX = Math.min(Math.max(cx, frame.xMin), frame.xMax);
  const nearY = Math.min(Math.max(cy, frame.yMin), frame.yMax);
  const far = Math.max(
    Math.hypot(frame.xMin - cx, frame.yMin - cy),
    Math.hypot(frame.xMax - cx, frame.yMin - cy),
    Math.hypot(frame.xMin - cx, frame.yMax - cy),
    Math.hypot(frame.xMax - cx, frame.yMax - cy),
  );
  return [Math.hypot(nearX - cx, nearY - cy), far];
}

function wrapAngle(a: number): number {
  let x = a % TWO_PI;
  if (x > Math.PI) x -= TWO_PI;
  else if (x <= -Math.PI) x += TWO_PI;
  return x;
}

/** Appends the visible part of a circle as an arc, or as chords when the radius is huge. */
function pushCircle(
  batch: BatchBuilder,
  frame: Frame,
  cx: number,
  cy: number,
  r: number,
  chordBudget: { left: number },
): void {
  const inside = cx >= frame.xMin && cx <= frame.xMax && cy >= frame.yMin && cy <= frame.yMax;
  let a0 = 0;
  let a1 = TWO_PI;
  if (!inside) {
    const mx = (frame.xMin + frame.xMax) / 2;
    const my = (frame.yMin + frame.yMax) / 2;
    const center = Math.atan2(my - cy, mx - cx);
    let lo = 0;
    let hi = 0;
    for (const x of [frame.xMin, frame.xMax]) {
      for (const y of [frame.yMin, frame.yMax]) {
        const delta = wrapAngle(Math.atan2(y - cy, x - cx) - center);
        lo = Math.min(lo, delta);
        hi = Math.max(hi, delta);
      }
    }
    const pad = Math.min(0.5, 2 / r);
    a0 = center + lo - pad;
    a1 = center + hi + pad;
  }
  if (r <= MAX_ARC_RADIUS_PX) {
    batch.arcs.push(cx, cy, r, a0, a1);
    return;
  }
  const dTheta = 2 * Math.acos(Math.max(-1, 1 - CHORD_TOLERANCE_PX / r));
  const wanted = Math.min(MAX_CHORDS_PER_CIRCLE, Math.max(1, Math.ceil((a1 - a0) / dTheta)));
  const chords = Math.min(wanted, chordBudget.left);
  if (chords < 1) return;
  chordBudget.left -= chords;
  let px = cx + r * Math.cos(a0);
  let py = cy + r * Math.sin(a0);
  for (let i = 1; i <= chords; i += 1) {
    const a = a0 + ((a1 - a0) * i) / chords;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    batch.segments.push(px, py, x, y);
    px = x;
    py = y;
  }
}

function planPolar(plan: PlanBuilder, frame: Frame, input: PlanInput): void {
  const n = subdivisionsOf(input);
  const cx = -frame.camX * frame.zoom;
  const cy = -frame.camY * frame.zoom;
  const [near, far] = distanceRange(frame, cx, cy);

  const r = ladderRungs(near / frame.zoom, far / frame.zoom, input.spacing, n, frame.zoom);
  const chordBudget = { left: MAX_CHORDS_PER_PLAN };
  const put = (alpha: number, radii: number[]): void => {
    const batch = plan.batch(alpha);
    for (const radius of radii) {
      const px = radius * frame.zoom;
      if (px > 0) pushCircle(batch, frame, cx, cy, px, chordBudget);
    }
  };
  put(1, r.full);
  put(r.fadeAlpha, r.fade);
  put(r.minorAlpha * MINOR_ALPHA, r.minor);

  // Spokes start where neighbours are LOD_ZERO_PX apart, a fixed screen radius, so zooming never
  // changes them and the crowded hub stays clean.
  const hub = LOD_ZERO_PX / SPOKE_STEP;
  const major = plan.batch(1);
  const minor = plan.batch(MINOR_ALPHA);
  const axis: [number, number][] = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  for (let k = 0; k < SPOKE_COUNT; k += 1) {
    const isMajor = k % 2 === 0;
    const axisDir = k % 6 === 0 ? axis[k / 6] : undefined;
    const ux = axisDir !== undefined ? axisDir[0] : Math.cos(k * SPOKE_STEP);
    const uy = axisDir !== undefined ? axisDir[1] : Math.sin(k * SPOKE_STEP);
    const target = isMajor ? major : minor;
    // The four axis spokes are axis-aligned lines, so they sit on whole device pixels like every
    // other horizontal or vertical line. The circles keep the exact center.
    const ox = axisDir !== undefined && ux === 0 ? snapLine(frame, cx) : cx;
    const oy = axisDir !== undefined && uy === 0 ? snapLine(frame, cy) : cy;
    const s = clipRay(frame, ox, oy, ux, uy, hub, Infinity);
    if (s === null) continue;
    target.segments.push(ox + s[0] * ux, oy + s[0] * uy, ox + s[1] * ux, oy + s[1] * uy);
  }
}

// --- Entry point ----------------------------------------------------------------------------------

const EMPTY_PLAN = (pattern: PatternName): PatternPlan => ({
  pattern,
  lineWidth: 1,
  dotRadius: DOT_RADIUS_CSS,
  dotShape: 'circle',
  batches: [],
  lineCount: 0,
  dotCount: 0,
});

/**
 * The marks of a pattern for one camera and viewport. Returns an empty plan for `blank`, for an
 * invalid spacing, and for an empty viewport.
 */
export function planBackground(input: PlanInput): PatternPlan {
  const { pattern } = input;
  const ratio = Number.isFinite(input.pixelRatio) && input.pixelRatio > 0 ? input.pixelRatio : 1;
  if (
    pattern === 'blank' ||
    !(input.spacing > 0) ||
    !Number.isFinite(input.spacing) ||
    !(input.cssWidth > 0) ||
    !(input.cssHeight > 0)
  ) {
    return EMPTY_PLAN(pattern);
  }
  const lineDevice = Math.max(1, Math.round(ratio));
  const frame: Frame = {
    zoom: input.camera.zoom,
    camX: input.camera.x,
    camY: input.camera.y,
    ratio,
    snap: input.snap !== false,
    lineDevice,
    xMin: -PLAN_MARGIN_PX,
    xMax: input.cssWidth + PLAN_MARGIN_PX,
    yMin: -PLAN_MARGIN_PX,
    yMax: input.cssHeight + PLAN_MARGIN_PX,
  };
  const plan = new PlanBuilder();
  let dotShape: DotShape = 'circle';
  switch (pattern) {
    case 'grid':
    case 'graph':
    case 'lined':
    case 'isometric':
      planLines(plan, frame, input);
      break;
    case 'dots':
      dotShape = planDots(plan, frame, input);
      break;
    case 'isoDots':
      dotShape = planIsoDots(plan, frame, input);
      break;
    case 'polar':
      planPolar(plan, frame, input);
      break;
    case 'hex':
      planHex(plan, frame, input);
      break;
  }
  return plan.build(pattern, lineDevice / ratio, DOT_RADIUS_CSS, dotShape);
}
