/**
 * The board camera: a pure mapping between world coordinates and screen (CSS pixel) coordinates.
 *
 * `screen = (world - origin) * zoom`, where `origin` is the world point at the top-left corner of
 * the viewport and `zoom` is CSS pixels per world unit (1 is 100%). Subtracting the origin before
 * scaling keeps the arithmetic accurate far from the world origin.
 *
 * `Camera` is immutable: every operation returns a new camera, or the same instance when nothing
 * changed. That makes "did the camera change" a reference comparison for the layer invalidation.
 */
import type { Mat2D } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';

/** 2%. */
export const MIN_ZOOM = 0.02;
/** 6400%. */
export const MAX_ZOOM = 64;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    throw new RangeError(`Zoom must be a positive finite number, got ${zoom}`);
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

function requireFinite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be finite, got ${value}`);
  return value;
}

export interface CameraState {
  /** World X at the viewport's left edge. */
  readonly x: number;
  /** World Y at the viewport's top edge. */
  readonly y: number;
  /** CSS pixels per world unit, always within [MIN_ZOOM, MAX_ZOOM]. */
  readonly zoom: number;
}

export class Camera implements CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;

  /** Throws `RangeError` for non-finite input. A zoom outside the range is clamped, not rejected. */
  constructor(state: Partial<CameraState> = {}) {
    this.x = requireFinite(state.x ?? 0, 'Camera x');
    this.y = requireFinite(state.y ?? 0, 'Camera y');
    this.zoom = clampZoom(state.zoom ?? 1);
  }

  /** The same camera with some fields replaced. */
  with(patch: Partial<CameraState>): Camera {
    return new Camera({ x: this.x, y: this.y, zoom: this.zoom, ...patch });
  }

  /** True when both cameras map every point identically. Exact comparison on purpose: it detects change. */
  isSame(other: CameraState): boolean {
    return this.x === other.x && this.y === other.y && this.zoom === other.zoom;
  }

  worldToScreen(p: Vec2): Vec2 {
    return { x: (p.x - this.x) * this.zoom, y: (p.y - this.y) * this.zoom };
  }

  screenToWorld(p: Vec2): Vec2 {
    return { x: p.x / this.zoom + this.x, y: p.y / this.zoom + this.y };
  }

  /** Length in world units to length in CSS pixels. */
  worldToScreenLength(length: number): number {
    return length * this.zoom;
  }

  screenToWorldLength(length: number): number {
    return length / this.zoom;
  }

  /** Moves the content by `(dx, dy)` CSS pixels, as a drag does: the point under the pointer follows it. */
  panBy(dx: number, dy: number): Camera {
    requireFinite(dx, 'Pan dx');
    requireFinite(dy, 'Pan dy');
    return this.with({ x: this.x - dx / this.zoom, y: this.y - dy / this.zoom });
  }

  /**
   * Multiplies the zoom by `factor` about the screen point `anchor`: the world point under
   * `anchor` stays under it. The result is clamped to the zoom range, and the anchor stays fixed
   * at the clamped zoom as well. Returns `this` when the clamp leaves the zoom unchanged.
   */
  zoomAbout(anchor: Vec2, factor: number): Camera {
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new RangeError(`Zoom factor must be a positive finite number, got ${factor}`);
    }
    return this.zoomToAbout(anchor, this.zoom * factor);
  }

  /** Like `zoomAbout`, with an absolute target zoom. */
  zoomToAbout(anchor: Vec2, zoom: number): Camera {
    requireFinite(anchor.x, 'Anchor x');
    requireFinite(anchor.y, 'Anchor y');
    const next = clampZoom(zoom);
    if (next === this.zoom) return this;
    // world under the anchor: w = a / z + o. Keep w fixed: o' = o + a / z - a / z'.
    return new Camera({
      x: this.x + anchor.x / this.zoom - anchor.x / next,
      y: this.y + anchor.y / this.zoom - anchor.y / next,
      zoom: next,
    });
  }

  /** The world rectangle visible in a viewport of the given CSS size. */
  visibleWorldRect(width: number, height: number): Rect {
    return { x: this.x, y: this.y, w: width / this.zoom, h: height / this.zoom };
  }

  /** The world-to-screen transform in `DrawContext.transform` order. */
  matrix(): Mat2D {
    return [this.zoom, 0, 0, this.zoom, -this.x * this.zoom, -this.y * this.zoom];
  }

  /** Zoom as a percentage, for display. */
  get percent(): number {
    return this.zoom * 100;
  }
}

/** The camera a new page starts with: 100%, world origin at the top-left corner. */
export const DEFAULT_CAMERA: Camera = new Camera();
