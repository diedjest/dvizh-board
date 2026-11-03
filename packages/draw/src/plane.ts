import type { Rect } from '@dvizh/geom2d';

/**
 * A color reference as drawers hold it. Structurally the same as `schema`'s `ColorRef`, so a
 * `ColorRef` can be passed directly without `draw` depending on `schema`.
 */
export type DrawColorRef = { readonly token: string } | { readonly rgba: string };

/**
 * What a node drawer needs to know about the plane it draws into (ARCHITECTURE.md sections 9.2 and
 * 10.9). The drawer receives a `DrawContext` already transformed to plane math coordinates.
 */
export interface PlaneRenderContext {
  /** `screen` for the live board, `export` for PNG, SVG and PDF output. */
  readonly mode: 'screen' | 'export';
  /** The visible region in plane math coordinates, for culling and sampling extents. */
  readonly view: Rect;
  /** CSS pixels per math unit along each axis. */
  readonly pxPerUnitX: number;
  readonly pxPerUnitY: number;
  /** Device pixels per CSS pixel of the target surface. */
  readonly pixelRatio: number;
  /**
   * Multiplier that turns a size given in screen pixels into the backend's units. It is 1 on screen;
   * export backends set it so line widths and label sizes scale consistently (section 10.9).
   */
  readonly pxScale: number;
  /** True when the active theme is dark. */
  readonly dark: boolean;
  /** Resolves a color against the active theme at draw time. */
  resolveColor(ref: DrawColorRef): string;
}
