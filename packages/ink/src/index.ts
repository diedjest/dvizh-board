/**
 * @dvizh/ink: Stroke capture, smoothing, outline, and (later) erase splitting.
 *
 * Pure: no DOM. perfect-freehand is wrapped here and nowhere else. The stroke codec itself
 * (`encodeStrokePoints`, `decodeStrokePoints`) lives in `@dvizh/schema`, which the engine and the
 * renderer call; this package works on flat Float32 `x, y, pressure` triples, the decoded form.
 *
 * So far (M06a): `StrokeBuilder` (every sample kept, repeats dropped, chunks of at most 5,000
 * points), `PressureModel` (device, velocity or constant), `strokePath` (outline to `PathData`,
 * with dashes; `ChunkPathCache` for the growing chunk on the wet layer), and the pen's width, smoothing and thinning vocabularies.
 */
export { StrokeBuilder, boundsOfPoints } from './builder';
export type { Bounds, StrokeBuilderOptions, StrokeChunk } from './builder';
export { ChunkPathCache } from './chunk-path';
export { DashSplitter, MAX_DASH_RUNS, MIN_TAIL_RUN, splitDashes } from './dash';
export { PRESSURE_THINNING, polygonsToPath, strokeOutline, strokePath } from './outline';
export type { Polygon, StrokeRenderOptions } from './outline';
export {
  NEUTRAL_PRESSURE,
  PressureModel,
  VELOCITY_PRESSURE_FAST,
  VELOCITY_PRESSURE_SLOW,
  VELOCITY_SCALE_PX_PER_MS,
  VELOCITY_SMOOTHING_MS,
  velocityPressure,
} from './pressure';
export type { PressureInput, PressureMode } from './pressure';
export {
  DEFAULT_MOUSE_THINNING,
  DEFAULT_SMOOTHING,
  HIGHLIGHTER_WIDTH,
  MAX_STROKE_POINTS,
  MOUSE_THINNING_MODES,
  PEN_WIDTH_PRESETS,
  SMOOTHING_LEVELS,
  isMouseThinning,
  isPenWidthPreset,
  isSmoothingLevel,
  penWidth,
  smoothingParams,
} from './settings';
export type { MouseThinning, PenWidthPreset, SmoothingLevel, SmoothingParams } from './settings';
