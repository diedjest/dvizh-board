/**
 * Resolved styles: what a drawer hands to a `DrawContext` after tokens were resolved against the
 * active theme (ARCHITECTURE.md section 10.8). Records store `ColorRef`s; these never reach a record.
 */

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface ResolvedFill {
  /** A CSS color, `#RRGGBBAA` for everything the theme layer produces. */
  readonly color: string;
  /** 0..1, multiplied with the context alpha. */
  readonly opacity: number;
}

export interface ResolvedStroke {
  readonly color: string;
  /** Line width in the units of the current transform. */
  readonly width: number;
  readonly dash: DashStyle;
  /** 0..1, multiplied with the context alpha. */
  readonly opacity: number;
  /** Default `round`. */
  readonly cap?: 'butt' | 'round' | 'square';
  /** Default `round`. */
  readonly join?: 'miter' | 'round' | 'bevel';
}

export type BlendMode = 'normal' | 'multiply';

/**
 * The dash array for a style at a given width, shared by every backend so the screen, PNG and SVG
 * outputs match. Lengths scale with the width and never fall under one unit, so a hairline stays
 * visibly dashed.
 */
export function dashArray(dash: DashStyle, width: number): number[] {
  if (dash === 'solid' || !Number.isFinite(width) || width <= 0) return [];
  const w = Math.max(width, 1);
  return dash === 'dashed' ? [6 * w, 4 * w] : [w, 2 * w];
}
