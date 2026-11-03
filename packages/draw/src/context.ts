import type { Rect } from '@dvizh/geom2d';
import type { GlyphRun } from './glyph';
import type { Mat2D } from './mat2d';
import type { PathData } from './path';
import type { BlendMode, ResolvedFill, ResolvedStroke } from './style';
import type { ImageRef, TextRun } from './text';

/**
 * The only surface item and node drawers may draw through (ARCHITECTURE.md section 10.5). Because
 * every backend implements it, exported output matches the screen.
 *
 * State (transform, clip, alpha, blend) is scoped by `save` and `restore`; they must balance.
 */
export interface DrawContext {
  save(): void;
  restore(): void;
  /** Multiplies the current transform by `m` (the new transform applies first). */
  transform(m: Mat2D): void;
  /** Intersects the clip with `r`, in the current transform. */
  clipRect(r: Rect): void;
  fillPath(p: PathData, fill: ResolvedFill): void;
  strokePath(p: PathData, s: ResolvedStroke): void;
  text(run: TextRun, x: number, y: number): void;
  /** Paints a typeset run with its top-left corner at `(x, y)`, scaled by `scale`. */
  glyphs(run: GlyphRun, color: string, x: number, y: number, scale: number): void;
  /** Draws `src` into `dst`. `crop` selects a sub-rectangle in natural image pixels. */
  image(src: ImageRef, dst: Rect, crop?: Rect): void;
  setBlend(mode: BlendMode): void;
  /** Sets the alpha for the following draws, 0..1. */
  setAlpha(a: number): void;
}
