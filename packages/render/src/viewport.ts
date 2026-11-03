/**
 * Viewport sizing and device-pixel-ratio handling.
 *
 * A canvas is crisp only when its backing store has exactly one pixel per device pixel it covers.
 * So the backing size is `round(cssSize * dpr)` (or the browser's own device-pixel measurement when
 * available), and drawing is scaled by `backing / css` so layers keep working in CSS pixels.
 */

/** Browsers cap a canvas side (Chromium: 16384) and total area; stay below both. */
export const MAX_CANVAS_SIDE = 16384;
export const MAX_CANVAS_PIXELS = 100_000_000;
export const MAX_DPR = 8;

export interface Viewport {
  /** Layout size in CSS pixels. */
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Canvas backing-store size in device pixels (integers). */
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  /** Backing pixels per CSS pixel along each axis; the base scale applied to every canvas layer. */
  readonly scaleX: number;
  readonly scaleY: number;
  /** The device pixel ratio this viewport was computed for (sanitised). */
  readonly dpr: number;
}

export interface DevicePixelSize {
  readonly width: number;
  readonly height: number;
}

function sanitiseDpr(dpr: number): number {
  if (!Number.isFinite(dpr) || dpr <= 0) return 1;
  return Math.min(dpr, MAX_DPR);
}

function sanitiseCss(size: number): number {
  return Number.isFinite(size) && size > 0 ? size : 0;
}

/**
 * The browser's device-pixel footprint is the rounded product of CSS size and ratio, snapped to
 * the layout grid, so it can differ from the product by at most about one pixel. A larger gap means
 * the measurement does not describe this ratio (an emulated ratio, a page mid-zoom, a stale entry),
 * and the plain product is the safer answer.
 */
function isPlausibleDeviceSize(
  measured: DevicePixelSize,
  expectedWidth: number,
  expectedHeight: number,
): boolean {
  return (
    Number.isFinite(measured.width) &&
    Number.isFinite(measured.height) &&
    Math.abs(measured.width - expectedWidth) <= 1 &&
    Math.abs(measured.height - expectedHeight) <= 1
  );
}

/**
 * Computes the canvas backing size for a CSS size and device pixel ratio. `devicePx`, when given
 * (from `ResizeObserver`'s `devicePixelContentBoxSize`), is the browser's exact pixel footprint of
 * the element and wins over the rounded product when it is within one pixel of it. The result is shrunk, keeping the aspect, when it
 * would exceed the canvas limits; such a canvas is no longer pixel-exact but still works.
 */
export function computeViewport(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  devicePx?: DevicePixelSize,
): Viewport {
  const ratio = sanitiseDpr(dpr);
  const cw = sanitiseCss(cssWidth);
  const ch = sanitiseCss(cssHeight);
  let pw = Math.round(cw * ratio);
  let ph = Math.round(ch * ratio);
  if (devicePx !== undefined && isPlausibleDeviceSize(devicePx, cw * ratio, ch * ratio)) {
    pw = Math.round(devicePx.width);
    ph = Math.round(devicePx.height);
  }
  const shrink = Math.min(
    1,
    MAX_CANVAS_SIDE / Math.max(pw, 1),
    MAX_CANVAS_SIDE / Math.max(ph, 1),
    Math.sqrt(MAX_CANVAS_PIXELS / Math.max(pw * ph, 1)),
  );
  if (shrink < 1) {
    // Flooring keeps the area under the limit; the floor of 1 stops an extremely thin canvas
    // from collapsing to a zero-sized (undrawable) axis. A genuinely empty axis stays empty.
    pw = pw > 0 ? Math.max(1, Math.floor(pw * shrink)) : 0;
    ph = ph > 0 ? Math.max(1, Math.floor(ph * shrink)) : 0;
  }
  return {
    cssWidth: cw,
    cssHeight: ch,
    pixelWidth: pw,
    pixelHeight: ph,
    scaleX: cw > 0 ? pw / cw : ratio,
    scaleY: ch > 0 ? ph / ch : ratio,
    dpr: ratio,
  };
}

export function sameViewport(a: Viewport, b: Viewport): boolean {
  return (
    a.pixelWidth === b.pixelWidth &&
    a.pixelHeight === b.pixelHeight &&
    a.cssWidth === b.cssWidth &&
    a.cssHeight === b.cssHeight
  );
}
