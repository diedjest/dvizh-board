/**
 * Paints a page background (ARCHITECTURE.md sections 10.7 and 10.8) through a `DrawContext`.
 *
 * `planBackground` decides which marks exist; this module resolves the page's theme, fills the
 * paper and strokes or fills each batch of marks. Everything goes through `DrawContext`, so the
 * screen, the PNG export and the SVG export draw the same pattern.
 */
import { PathBuilder, type DrawContext, type PathData } from '@dvizh/draw';
import type { PageBackground, Theme } from '@dvizh/schema';
import type { CameraState } from './camera';
import {
  planBackground,
  type DotShape,
  type PatternBatch,
  type PatternPlan,
} from './background-plan';
import { resolvePageTheme } from './theme';

/**
 * Longest arc that is sent to the path builder in one piece. Its cubic approximation errs by about
 * 3e-4 of the radius per quarter turn and by far less per 30 degrees (the error falls with the
 * sixth power of the angle), so a large circle stays within a fraction of a pixel.
 */
const MAX_ARC_SWEEP = Math.PI / 6;

export interface BackgroundPaint {
  readonly background: Pick<
    PageBackground,
    'pattern' | 'spacing' | 'subdivisions' | 'theme' | 'colorOverride' | 'patternColorOverride'
  >;
  readonly camera: CameraState;
  /** Viewport size in CSS pixels; the context maps CSS pixels to the canvas. */
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Device pixels per CSS pixel. */
  readonly pixelRatio: number;
  /** The theme to use. Defaults to `resolvePageTheme(background)`. */
  readonly theme?: Theme;
  /** Keep marks off the device pixel grid (export backends scale their own output). Default false. */
  readonly noSnap?: boolean;
}

/** The marks of a batch as one stroked path: segments and arcs. Null when the batch has none. */
function strokePathOf(batch: PatternBatch): PathData | null {
  const { segments, arcs } = batch;
  if (segments.length === 0 && arcs.length === 0) return null;
  const path = new PathBuilder();
  for (let i = 0; i + 3 < segments.length; i += 4) {
    path.moveTo(segments[i] as number, segments[i + 1] as number);
    path.lineTo(segments[i + 2] as number, segments[i + 3] as number);
  }
  for (let i = 0; i + 4 < arcs.length; i += 5) {
    const cx = arcs[i] as number;
    const cy = arcs[i + 1] as number;
    const r = arcs[i + 2] as number;
    const a0 = arcs[i + 3] as number;
    const a1 = arcs[i + 4] as number;
    const pieces = Math.max(1, Math.ceil(Math.abs(a1 - a0) / MAX_ARC_SWEEP));
    path.moveTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0));
    for (let p = 0; p < pieces; p += 1) {
      const from = a0 + ((a1 - a0) * p) / pieces;
      const to = a0 + ((a1 - a0) * (p + 1)) / pieces;
      path.arc(cx, cy, r, from, to);
    }
  }
  return path.build();
}

/**
 * The dots of a batch as one filled path. Null when the batch has none. A crowded field (see
 * `MAX_CIRCLE_DOTS`) uses squares of the same area: at a radius of one CSS pixel the two cover the
 * same share of every pixel they touch, and a square costs a third of a circle to build and fill,
 * which matters when a zoomed-out page repaints tens of thousands of dots on every pan step.
 *
 * Subpaths are not closed explicitly: filling closes an open subpath, and `Path2D.closePath` is
 * quadratic in the size of the path in Chromium (40,000 closed circles took 9 s to build, against 10
 * ms without the `close`).
 */
function dotPathOf(batch: PatternBatch, radius: number, shape: DotShape): PathData | null {
  const { dots } = batch;
  if (dots.length === 0) return null;
  const path = new PathBuilder();
  const asSquares = shape === 'square';
  const half = (radius * Math.sqrt(Math.PI)) / 2;
  for (let i = 0; i + 1 < dots.length; i += 2) {
    const x = dots[i] as number;
    const y = dots[i + 1] as number;
    if (asSquares) {
      path
        .moveTo(x - half, y - half)
        .lineTo(x + half, y - half)
        .lineTo(x + half, y + half)
        .lineTo(x - half, y + half);
    } else {
      path.moveTo(x + radius, y).arc(x, y, radius, 0, 2 * Math.PI);
    }
  }
  return path.build();
}

/** Paints the marks of a plan in the theme's pattern color. The paper is not touched. */
export function paintPattern(dc: DrawContext, plan: PatternPlan, theme: Theme): void {
  const color = theme.background.pattern;
  for (const batch of plan.batches) {
    const strokes = strokePathOf(batch);
    if (strokes !== null) {
      dc.strokePath(strokes, {
        color,
        width: plan.lineWidth,
        dash: 'solid',
        opacity: batch.alpha,
        cap: 'butt',
        join: 'miter',
      });
    }
    const dots = dotPathOf(batch, plan.dotRadius, plan.dotShape);
    if (dots !== null) dc.fillPath(dots, { color, opacity: batch.alpha });
  }
}

/**
 * Fills the viewport with the page's paper and draws its pattern over it. Returns the plan that was
 * drawn (its counts are what the performance overlay and the tests look at).
 */
export function drawBackground(dc: DrawContext, paint: BackgroundPaint): PatternPlan {
  const theme = paint.theme ?? resolvePageTheme(paint.background);
  const { cssWidth, cssHeight } = paint;
  dc.save();
  dc.fillPath(new PathBuilder().rect(0, 0, cssWidth, cssHeight).build(), {
    color: theme.background.paper,
    opacity: 1,
  });
  const plan = planBackground({
    pattern: paint.background.pattern,
    spacing: paint.background.spacing,
    subdivisions: paint.background.subdivisions,
    cssWidth,
    cssHeight,
    pixelRatio: paint.pixelRatio,
    camera: paint.camera,
    snap: paint.noSnap !== true,
  });
  paintPattern(dc, plan, theme);
  dc.restore();
  return plan;
}
