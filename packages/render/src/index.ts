/**
 * @dvizh/render: Backends, camera math, layers, tiles, item drawers, ItemDef registry.
 *
 * So far: the render foundation (M04a), page backgrounds with theme resolution (M04b), and the
 * item system (M07a): the `ItemDef` registry with the stroke and shape definitions, `SceneIndex`
 * (an rbush of item bounds per page, with top-down hit testing in screen-pixel tolerance) and
 * `SceneContent`, which draws the shown page on L1 through the registry. `Camera`, the on-demand
 * `FrameScheduler`, the `LayerManager` for L0 to L6, `Canvas2DBackend`, device-pixel-ratio
 * handling, `StaticLayer` with a direct culled implementation, and `RenderCore` which wires them
 * to a container. Tiles arrive in a later milestone.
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
export { createItemDefs } from './builtin-items';
export { DuplicateItemDefError, ItemDefRegistry } from './item-def';
export type { ImageProvider, ItemCtx, ItemDef, RenderContext, ResizeInfo } from './item-def';
export { createGroupDef } from './group-def';
export { imageDef } from './image-def';
export {
  EPS,
  axisMap,
  distToSegment,
  localToWorld,
  pointInPolygon,
  worldToLocal,
} from './geometry';
export type { Placement } from './geometry';
export { HIT_TOLERANCE_PX, SceneIndex } from './scene-index';
export type { HitOptions, SceneIndexOptions } from './scene-index';
export { SceneContent } from './scene-content';
export type { SceneContentOptions } from './scene-content';
export { strokeDef, strokeWorldBounds } from './stroke-def';
export { BOUNDS_SLACK, hatchLineWidth, isFilled, shapeDef } from './shape-def';
export {
  FLATTEN_ERROR,
  HATCH_SPACING,
  HEAD_MIN,
  HEAD_PER_WIDTH,
  ROUND_RECT_RATIO,
  isFillable,
  isLineKind,
  isPointKind,
  lineGeometry,
  outlinePolygon,
  polygonVertices,
  regularPolygonVertices,
  roundRectRadius,
} from './shape-geometry';
export type { ArrowHead, LineGeometry, ShapeKind, ShapeProps } from './shape-geometry';
export { hatchSegments } from './hatch';
export type { HatchDirection } from './hatch';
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
