/**
 * Pure camera framing: zoom to fit.
 */
import type { Rect } from '@dvizh/geom2d';
import { Camera, DEFAULT_CAMERA } from '@dvizh/render';

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Space kept free around the content when fitting, in CSS pixels. */
export const FIT_MARGIN_PX = 48;
/** Fitting never magnifies beyond this, so a tiny shape is not blown up to the full screen. */
export const FIT_MAX_ZOOM = 4;

/** Below this a bounds extent counts as zero (a point or a hairline). */
const DEGENERATE = 1e-9;

export interface FitOptions {
  readonly margin?: number;
  readonly maxZoom?: number;
}

function isUsable(r: Rect): boolean {
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.w) &&
    Number.isFinite(r.h) &&
    r.w >= 0 &&
    r.h >= 0
  );
}

/**
 * The camera that shows `bounds` centered in `viewport` with a margin, as large as fits (up to
 * `maxZoom`). A `null` or unusable rectangle (an empty page) gives the default camera. A point or
 * a line fits on the axis it has and is shown at the cap on the other.
 */
export function fitCamera(
  bounds: Rect | null,
  viewport: ViewportSize,
  options: FitOptions = {},
): Camera {
  if (bounds === null || !isUsable(bounds)) return DEFAULT_CAMERA;
  const margin = options.margin ?? FIT_MARGIN_PX;
  const maxZoom = options.maxZoom ?? FIT_MAX_ZOOM;
  const center = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
  if (!(viewport.width > 0) || !(viewport.height > 0)) {
    // Nothing to fit into yet: keep 100% and put the content's center at the viewport origin.
    return new Camera({ x: center.x, y: center.y, zoom: 1 });
  }
  const availW = Math.max(viewport.width - 2 * margin, 1);
  const availH = Math.max(viewport.height - 2 * margin, 1);
  const zoomW = bounds.w > DEGENERATE ? availW / bounds.w : Number.POSITIVE_INFINITY;
  const zoomH = bounds.h > DEGENERATE ? availH / bounds.h : Number.POSITIVE_INFINITY;
  let zoom = Math.min(zoomW, zoomH, maxZoom);
  if (bounds.w <= DEGENERATE && bounds.h <= DEGENERATE) zoom = 1;
  const camera = new Camera({ zoom });
  return camera.with({
    x: center.x - viewport.width / 2 / camera.zoom,
    y: center.y - viewport.height / 2 / camera.zoom,
  });
}
