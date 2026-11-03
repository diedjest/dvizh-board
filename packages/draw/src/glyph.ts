import type { Rect } from '@dvizh/geom2d';
import type { Mat2D } from './mat2d';

/** A character with no glyph outline, drawn as plain text. */
export interface FallbackText {
  readonly text: string;
  /** Left baseline position in run space. */
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly family?: string;
}

/**
 * Typeset math (ARCHITECTURE.md section 9.8), produced by `tex` and painted by `DrawContext.glyphs`.
 *
 * Run space has its origin at the top-left corner of the run box and Y growing down. `width`,
 * `height` and `baseline` (distance from the top to the baseline) are at scale 1. Colour is not
 * stored, so a theme change never re-typesets.
 */
export interface GlyphRun {
  readonly paths: readonly {
    readonly d: string;
    readonly transform: Mat2D;
    readonly kind: 'fill';
  }[];
  /** Fraction bars and similar rules. */
  readonly rects: readonly Rect[];
  readonly fallbackText: readonly FallbackText[];
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
  /** Backend cache (for Canvas 2D, the parsed `Path2D` per entry of `paths`). */
  _native?: unknown;
}
