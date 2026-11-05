/**
 * @dvizh/render: Backends, camera math, layers, tiles, item drawers, ItemDef registry.
 *
 * So far: the render foundation (M04a), page backgrounds with theme resolution (M04b), and
 * `StrokeContent`, the minimal stroke drawing for L1 until the `ItemDef` registry (M06a). `Camera`, the on-demand `FrameScheduler`, the `LayerManager`
 * for L0 to L6, `Canvas2DBackend`, device-pixel-ratio handling, `StaticLayer` with a direct culled
 * implementation, and `RenderCore` which wires them to a container. Tiles, item drawers and the
 * `ItemDef` registry arrive in later milestones.
 */
export { drawBackground, paintPattern } from './background';
export type { BackgroundPaint } from './background';
export {
  DOT_RADIUS_CSS,
  MAX_CIRCLE_DOTS,
  LOD_FULL_PX,
  LOD_ZERO_PX,
  MINOR_ALPHA,
  SPOKE_COUNT,
  SPOKE_STEP,
  ladderRungs,
  lodAlpha,
  lodLevel,
  planBackground,
} from './background-plan';
export type { PatternBatch, PatternName, PatternPlan, PlanInput, Rungs } from './background-plan';
export { Camera, DEFAULT_CAMERA, MAX_ZOOM, MIN_ZOOM, clampZoom } from './camera';
export type { CameraState } from './camera';
export { Canvas2DBackend } from './canvas2d-backend';
export type { Canvas2DBackendOptions, Canvas2DContext } from './canvas2d-backend';
export { RenderCore } from './core';
export type { RenderCoreOptions } from './core';
export { DirtyTracker, LAYER_IDS } from './dirty';
export type { LayerId } from './dirty';
export { LayerManager, NORMAL_INK_COMPOSITING } from './layers';
export type {
  CanvasDrawer,
  CanvasDrawerLayer,
  CanvasPaint,
  HostLayer,
  HostPaint,
  HostSync,
  InkCompositing,
  LayerManagerOptions,
} from './layers';
export { measure, observeSize } from './resize';
export type { SizeListener, SizeSample } from './resize';
export { FRAME_PHASES, FrameScheduler, browserFrameHost } from './scheduler';
export type {
  FrameHost,
  FrameInfo,
  FramePhase,
  FrameSchedulerOptions,
  PhaseHandler,
  RasterHandler,
  SchedulerErrorSite,
} from './scheduler';
export { DirectStaticLayer, rectsIntersect } from './static-layer';
export type {
  DirectStaticLayerOptions,
  StaticContentSource,
  StaticDrawable,
  StaticLayer,
} from './static-layer';
export { StrokeContent, strokeWorldBounds } from './strokes';
export type { StrokeContentOptions } from './strokes';
export {
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  MAX_DPR,
  computeViewport,
  sameViewport,
} from './viewport';
export type { DevicePixelSize, Viewport } from './viewport';
export {
  MIN_INK_CONTRAST,
  colorResolver,
  contrastRatio,
  relativeLuminance,
  resolveColor,
  resolvePageTheme,
} from './theme';
