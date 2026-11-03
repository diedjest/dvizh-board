/**
 * L1, the static content layer (ARCHITECTURE.md sections 10.1 and 10.3).
 *
 * `StaticLayer` is the seam between the layer manager and however static content gets onto the
 * canvas. M04 draws every visible item directly with culling (`DirectStaticLayer`); M10 adds a
 * tile cache behind the same interface. Nothing outside this file may depend on the difference.
 */
import type { DrawContext } from '@dvizh/draw';
import type { Rect } from '@dvizh/geom2d';
import type { Camera } from './camera';
import type { Viewport } from './viewport';

export interface StaticLayer {
  /**
   * Paints the content visible through `camera` onto `dc`, whose transform maps CSS pixels to the
   * canvas. The canvas is already cleared. Must leave `dc` balanced (equal `save`/`restore`).
   */
  draw(dc: DrawContext, camera: Camera, viewport: Viewport): void;
  /**
   * Tells the layer that content inside `worldBounds` changed (before and after bounds of each
   * changed item). `'all'` means everything, as for a theme change. A tiled layer drops the
   * affected tiles; a direct layer has nothing cached and ignores the bounds. The owner must also
   * invalidate L1 on the layer manager to get a repaint.
   */
  invalidate(worldBounds: Rect | 'all'): void;
  dispose?(): void;
}

/** One thing the direct layer can draw, in world space. */
export interface StaticDrawable {
  /** World bounds including the stroke width. A drawable with non-finite bounds is never drawn. */
  readonly bounds: Rect;
  /** Draws in world coordinates; `dc` already carries the camera transform. */
  draw(dc: DrawContext): void;
}

/**
 * Supplies the drawables intersecting a world rectangle, in z-order (bottom first). Implemented
 * later by the scene index; the source may return extras, the layer culls again.
 */
export interface StaticContentSource {
  query(worldRect: Rect): Iterable<StaticDrawable>;
}

export interface DirectStaticLayerOptions {
  /**
   * Extra margin around the view, in CSS pixels, inside which drawables still count as visible.
   * Covers hairline strokes and antialiasing whose bounds were computed without them. Default 2.
   */
  readonly cullMarginPx?: number;
  /** Receives an error thrown by one drawable; the rest of the frame still draws. */
  readonly onItemError?: (error: unknown, drawable: StaticDrawable) => void;
}

/** True when two rectangles share area or touch. False for any non-finite coordinate. */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export class DirectStaticLayer implements StaticLayer {
  readonly #source: StaticContentSource;
  readonly #marginPx: number;
  readonly #onItemError: (error: unknown, drawable: StaticDrawable) => void;
  #lastDrawn = 0;
  #lastQueried = 0;

  constructor(source: StaticContentSource, options: DirectStaticLayerOptions = {}) {
    this.#source = source;
    this.#marginPx = options.cullMarginPx ?? 2;
    this.#onItemError =
      options.onItemError ??
      ((error) => {
        queueMicrotask(() => {
          throw error;
        });
      });
  }

  /** Drawables drawn by the last `draw`. */
  get lastDrawn(): number {
    return this.#lastDrawn;
  }

  /** Drawables the source returned for the last `draw`, before the second cull. */
  get lastQueried(): number {
    return this.#lastQueried;
  }

  draw(dc: DrawContext, camera: Camera, viewport: Viewport): void {
    const margin = this.#marginPx / camera.zoom;
    const visible = camera.visibleWorldRect(viewport.cssWidth, viewport.cssHeight);
    const view: Rect = {
      x: visible.x - margin,
      y: visible.y - margin,
      w: visible.w + 2 * margin,
      h: visible.h + 2 * margin,
    };
    let queried = 0;
    let drawn = 0;
    dc.save();
    try {
      dc.transform(camera.matrix());
      for (const drawable of this.#source.query(view)) {
        queried += 1;
        if (!rectsIntersect(drawable.bounds, view)) continue;
        dc.save();
        try {
          drawable.draw(dc);
          drawn += 1;
        } catch (error) {
          this.#onItemError(error, drawable);
        } finally {
          dc.restore();
        }
      }
    } finally {
      dc.restore();
    }
    this.#lastQueried = queried;
    this.#lastDrawn = drawn;
  }

  invalidate(): void {
    // Nothing is cached: the next draw reads the source again.
  }
}
