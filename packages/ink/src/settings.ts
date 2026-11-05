/**
 * Ink constants and the small vocabularies the pen is configured with (ARCHITECTURE.md section 13.1).
 *
 * Widths are world units (the diameter of the line at a pressure of 0.5), so a stroke keeps its
 * size relative to the page when the camera zooms.
 */

/** Long strokes are split into records of at most this many points (section 13.1). */
export const MAX_STROKE_POINTS = 5000;

/** The pen's width presets, thinnest first. */
export const PEN_WIDTH_PRESETS = ['fine', 'medium', 'bold', 'marker'] as const;
export type PenWidthPreset = (typeof PEN_WIDTH_PRESETS)[number];

const PEN_WIDTHS: Readonly<Record<PenWidthPreset, number>> = Object.freeze({
  fine: 2,
  medium: 4,
  bold: 8,
  marker: 16,
});

/** The line width of a preset, in world units. */
export function penWidth(preset: PenWidthPreset): number {
  return PEN_WIDTHS[preset];
}

export function isPenWidthPreset(value: unknown): value is PenWidthPreset {
  return typeof value === 'string' && (PEN_WIDTH_PRESETS as readonly string[]).includes(value);
}

/**
 * The highlighter's width, in world units: one constant width, wider than any pen preset. The
 * highlighter has no width presets.
 */
export const HIGHLIGHTER_WIDTH = 20;

/**
 * How strongly the outline softens the stored points. The points themselves are never smoothed
 * (section 13.1); this only shapes the outline that is drawn.
 */
export const SMOOTHING_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type SmoothingLevel = (typeof SMOOTHING_LEVELS)[number];
export const DEFAULT_SMOOTHING: SmoothingLevel = 'medium';

export interface SmoothingParams {
  /** perfect-freehand `streamline`: how far each input point is pulled toward its predecessor. */
  readonly streamline: number;
  /** perfect-freehand `smoothing`: how much the outline's edges are softened. */
  readonly smoothing: number;
}

const SMOOTHING: Readonly<Record<SmoothingLevel, SmoothingParams>> = Object.freeze({
  off: { streamline: 0, smoothing: 0 },
  low: { streamline: 0.2, smoothing: 0.3 },
  medium: { streamline: 0.5, smoothing: 0.5 },
  high: { streamline: 0.75, smoothing: 0.7 },
});

export function smoothingParams(level: SmoothingLevel): SmoothingParams {
  return SMOOTHING[level];
}

export function isSmoothingLevel(value: unknown): value is SmoothingLevel {
  return typeof value === 'string' && (SMOOTHING_LEVELS as readonly string[]).includes(value);
}

/**
 * What a mouse (or a finger) does about width, which it cannot vary by pressure: `velocity` makes
 * the line thinner the faster the pointer moves, `constant` keeps one width (section 11.1).
 */
export const MOUSE_THINNING_MODES = ['velocity', 'constant'] as const;
export type MouseThinning = (typeof MOUSE_THINNING_MODES)[number];
export const DEFAULT_MOUSE_THINNING: MouseThinning = 'velocity';

export function isMouseThinning(value: unknown): value is MouseThinning {
  return typeof value === 'string' && (MOUSE_THINNING_MODES as readonly string[]).includes(value);
}
