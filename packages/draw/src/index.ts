/**
 * @dvizh/draw: Interfaces and data only: DrawContext, PathData, GlyphRun, TextRun, ImageRef, resolved styles, PlaneRenderContext.
 *
 * Pure: no DOM. `render` implements `DrawContext` for Canvas 2D; `io` will add an SVG backend.
 */
export type { DrawContext } from './context';
export type { FallbackText, GlyphRun } from './glyph';
export { MAT2D_IDENTITY } from './mat2d';
export type { Mat2D } from './mat2d';
export { PATH_CMD, PATH_CMD_ARITY, PathBuilder, isPathWellFormed, pathCoordCount } from './path';
export type { PathCmd, PathData } from './path';
export type { DrawColorRef, PlaneRenderContext } from './plane';
export { dashArray } from './style';
export type { BlendMode, DashStyle, ResolvedFill, ResolvedStroke } from './style';
export type { FontSpec, ImageRef, TextRun } from './text';
