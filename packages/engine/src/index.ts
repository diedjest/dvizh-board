/**
 * @dvizh/engine: BoardEngine, tools, input, selection, commands, plot scheduling.
 *
 * So far: persistence (`PersistenceManager`), the board library, and the open-board handle the UI
 * drives (M03b); and the engine skeleton (M05a): `BoardEngine`, `SessionStore`, the input
 * pipeline, the tool framework with the Select and Hand tools, `CommandRegistry` with the
 * Appendix C shortcuts, and the camera. The rest arrives with the milestones that own it.
 */
export { OpenBoard, MAX_TITLE_LENGTH, normalizeTitle } from './board';
export type {
  BoardCommand,
  BoardView,
  DispatchResult,
  OpenBoardOptions,
  PageSummary,
} from './board';
export { BoardLibrary, InvalidTitleError, OpenBoardHandle } from './library';
export { BoardLoadError } from './persistence/errors';
export type { BoardLoadErrorCode } from './persistence/errors';
export { flushOnLifecycle } from './persistence/lifecycle';
export type { Flushable, LifecycleHost } from './persistence/lifecycle';
export { PersistenceManager } from './persistence/manager';
export type {
  FlushReason,
  LoadIssue,
  LoadReport,
  PersistenceOptions,
  PersistenceState,
  PersistenceStatus,
  ReadOnlyReason,
} from './persistence/types';

// --- Engine skeleton (M05a) ---
export { BoardEngine, EngineDisposedError } from './engine';
export type { EngineDeps, EngineErrorSite, EngineOptions, Registries } from './engine';
export { BoardRenderer } from './renderer';
export type { BoardRendererOptions } from './renderer';

export {
  CasUnavailableError,
  NULL_CAS_PROVIDER,
  NULL_HUD,
  NULL_MATH_GRAPH,
  NULL_SNAP_ENGINE,
  nullServiceNames,
  nullServices,
} from './services';
export type {
  CasProvider,
  EngineServices,
  HudHandle,
  Implementation,
  MathGraph,
  OverlayHandle,
  SnapEngine,
  SnapResult,
} from './services';

export { SessionStore } from './session/store';
export type { SessionListener } from './session/store';
export {
  DEFAULT_SESSION_DEBOUNCE_MS,
  DEFAULT_SESSION_MAX_WAIT_MS,
  SessionPersistence,
} from './session/persist';
export type { SessionPersistenceOptions } from './session/persist';
export {
  DEFAULT_TOOL,
  SESSION_FORMAT_VERSION,
  decodeSession,
  encodeSession,
  initialSessionState,
} from './session/state';
export type { CameraSnapshot, PersistedSession, SessionState, ToolId } from './session/state';

export { CameraController, ZOOM_STEP } from './camera/controller';
export type { CameraListener } from './camera/controller';
export { FIT_MARGIN_PX, FIT_MAX_ZOOM, fitCamera } from './camera/fit';
export type { FitOptions, ViewportSize } from './camera/fit';

export {
  DEFAULT_WHEEL_ZOOM_SENSITIVITY,
  GestureRecognizer,
  MAX_WHEEL_ZOOM_DELTA,
} from './input/gestures';
export type { CameraSink, GestureOptions, PointerVerdict } from './input/gestures';
export { attachInput, hostOrigin, isEditableElement } from './input/dom';
export type { AttachInputOptions, InputHost } from './input/dom';
export {
  InvalidChordError,
  canonicalChord,
  chordFromEvent,
  formatChord,
  parseChord,
} from './input/keys';
export type { Chord } from './input/keys';
export {
  CLICK_SLOP_PX,
  DOUBLE_CLICK_MS,
  DOUBLE_CLICK_SLOP_PX,
  EventNormalizer,
  WHEEL_LINE_PX,
  WHEEL_PAGE_PX,
} from './input/normalizer';
export type { NormalizerOptions } from './input/normalizer';
export { DEFAULT_HOVER_TIMEOUT_MS, PalmRejector } from './input/palm';
export type { PalmRejectorOptions } from './input/palm';
export { InputPipeline } from './input/pipeline';
export type { InputPipelineOptions } from './input/pipeline';
export { NO_MODIFIERS } from './input/types';
export type {
  BoardKeyEvent,
  BoardPointerEvent,
  BoardPointerType,
  BoardWheelEvent,
  Modifiers,
  PointerKind,
  PointerSample,
  RawKeyEvent,
  RawPointerEvent,
  RawPointerSample,
  RawPointerType,
  RawWheelEvent,
} from './input/types';

export { IDLE, Tool, ToolState } from './tools/tool';
export type { InkContext, ToolCommands, ToolContext, ToolStateClass } from './tools/tool';
export { ERASER_TOOL_ID, ToolManager, UnknownToolError } from './tools/manager';
export type { ToolErrorSite, ToolFactory, ToolManagerOptions } from './tools/manager';
export { HandPanning, HandTool } from './tools/hand';
export {
  DRAG_SLOP_PX,
  LASSO_SPACING_PX,
  LASSO_TOOL_ID,
  LassoTool,
  SELECTION_MOVE_LABEL,
  SELECTION_RESIZE_LABEL,
  SELECTION_ROTATE_LABEL,
  SELECTION_TOOL_IDS,
  SELECT_TOOL_ID,
  SelectTool,
  SelectionTool,
} from './tools/select';
export type { SelectionSnapshot } from './tools/select';
export type { SelectionContext } from './tools/tool';
export {
  EDGE_HANDLE_MIN_PX,
  HANDLE_HIT_PX,
  HANDLE_HIT_TOUCH_PX,
  HANDLE_PX,
  MAX_EXTENT,
  MIN_AXIS_EXTENT,
  MIN_RESIZE_PX,
  ROTATE_OFFSET_PX,
  ROTATE_STEP,
  WORLD_PLACE,
  boundsOfPoints,
  computeFrame,
  frameCenter,
  frameCorners,
  frameHandles,
  handleAxes,
  insideLasso,
  insideWindow,
  isResizeHandle,
  itemCorners,
  normalizeAngle,
  pickHandle,
  resizeBox,
  resizeCursor,
  resizePatch,
  rotatePatch,
  segmentTouchesRect,
  snapAngle,
  touchesWindow,
  translatePatch,
} from './selection/geometry';
export type {
  FrameHandle,
  HandleId,
  ItemPatch,
  ResizeHandleId,
  ResizeOptions,
  SelectionFrame,
} from './selection/geometry';
export {
  SELECTION_DELETE_LABEL,
  SELECTION_LOCK_LABEL,
  SELECTION_UNLOCK_LABEL,
  applyPlan,
  deleteItems,
  existingItems,
  setItemsLocked,
} from './selection/apply';
export type { Plan } from './selection/apply';

// --- Object operations (M07c): groups, arrangement, style, clipboard, images ---
export {
  childrenInOrder,
  descendantsOf,
  isFree,
  isGroup,
  leavesOf,
  subtreeOf,
} from './selection/tree';
export {
  SELECTION_GROUP_LABEL,
  SELECTION_UNGROUP_LABEL,
  groupItems,
  ungroupItems,
} from './selection/groups';
export { SELECTION_ORDER_LABEL, assignKeys, moveInOrder, reorder } from './selection/order';
export type { OrderMove } from './selection/order';
export {
  ALIGN_MODES,
  DISTRIBUTE_AXES,
  SELECTION_ALIGN_LABEL,
  SELECTION_DISTRIBUTE_LABEL,
  alignItems,
  distributeItems,
  isAlignMode,
  isDistributeAxis,
} from './selection/arrange';
export type { AlignMode, DistributeAxis } from './selection/arrange';
export { SELECTION_STYLE_LABEL, hasFill, hasStroke, strokeOf, styleItems } from './selection/style';
export type { StyleChange } from './selection/style';
export { NO_SELECTION, describeSelection, sameSelectionInfo } from './selection/info';
export type { SelectionInfo } from './selection/info';
export { cloneItems } from './clipboard/clone';
export type { CloneOptions, CloneResult } from './clipboard/clone';
export {
  InternalClipboard,
  decodeClipboard,
  encodeClipboard,
  sharedClipboard,
} from './clipboard/payload';
export type { ClipboardBlob, ClipboardPayload } from './clipboard/payload';
export { CLIPBOARD_MARKER_TYPE, attachClipboard } from './clipboard/dom';
export type { ClipboardActions, ClipboardDocument } from './clipboard/dom';
export {
  ClipboardService,
  EDIT_DUPLICATE_LABEL,
  EDIT_PASTE_IMAGE_LABEL,
  EDIT_PASTE_LABEL,
  PASTE_OFFSET,
} from './clipboard/service';
export type { BlobStore, ClipboardServiceOptions } from './clipboard/service';
export {
  ImageStore,
  MAX_IMAGE_BYTES,
  browserImageDecoder,
  sha256Hash,
  sniffImageMime,
} from './images/images';
export type { DecodedImage, ImageDecoder, ImageStoreOptions } from './images/images';

export { BUILTIN_COMMAND_LABEL_KEYS, registerBuiltinCommands } from './commands/builtin';
export type { PenSetArgs, SelectionStyleArgs, ShapeSetArgs, ZoomFitArgs } from './commands/builtin';

export { DEFAULT_PEN_SETTINGS, InkSettingsStore, decodePenSettings } from './ink/settings';
export type { PenSettings, PenSettingsListener } from './ink/settings';
// The pen's vocabularies, for the UI (`ui` reaches `ink` only through `engine`).
export {
  MOUSE_THINNING_MODES,
  PEN_WIDTH_PRESETS,
  SMOOTHING_LEVELS,
  isMouseThinning,
  isPenWidthPreset,
  isSmoothingLevel,
  penWidth,
  HIGHLIGHTER_WIDTH,
} from '@dvizh/ink';
export type { MouseThinning, PenWidthPreset, SmoothingLevel } from '@dvizh/ink';
export { DEFAULT_FEATURES, decodeFeatures } from './features';
export type { EngineFeatures } from './features';
export {
  HIGHLIGHTER_TOOL_ID,
  HighlighterDrawing,
  HighlighterTool,
  STROKE_ADD_LABEL,
  PEN_TOOL_ID,
  PenDrawing,
  PenTool,
} from './tools/pen';
export {
  LASER_DOT_RADIUS_PX,
  LASER_MAX_WIDTH_PX,
  LASER_MIN_WIDTH_PX,
  LASER_TOOL_ID,
  LaserPointing,
  LaserTool,
} from './tools/laser';
export { LASER_FADE_MS, LASER_MAX_POINTS, LaserTrail, laserAlpha } from './ink/laser-trail';
export type { LaserPoint, LaserSegment, LaserTrailOptions } from './ink/laser-trail';
// --- Items and shapes (M07a) ---
export {
  DEFAULT_POLYGON_SIDES,
  MAX_POLYGON_SIDES,
  MIN_POLYGON_SIDES,
  ShapeSettingsStore,
  defaultShapeSettings,
} from './shapes/settings';
export type { ShapeSettings, ShapeSettingsChange, ShapeSettingsListener } from './shapes/settings';
export {
  ANGLE_STEP,
  constrainAngle,
  constrainPoint,
  dragGeometry,
  isBigEnough,
  polylineGeometry,
} from './shapes/geometry';
export type { ShapeGeometry } from './shapes/geometry';
export { shapeRecord } from './shapes/records';
export type { ShapeRecordInput } from './shapes/records';
export {
  MIN_SHAPE_PX,
  POLYLINE_CLOSE_PX,
  PolylineChaining,
  SHAPE_ADD_LABEL,
  SHAPE_TOOLS,
  ShapeDragging,
  ShapeTool,
} from './tools/shape';
export type { ShapeToolSpec } from './tools/shape';
export type { ShapeContext } from './tools/tool';
export { strokeRecords, topIndexes } from './ink/records';
export type { StrokeRecordInput } from './ink/records';
export { WET_STATS_WINDOW, WetInk } from './ink/wet';
export type { WetInkOptions, WetPainter, WetStats } from './ink/wet';
export { DEFAULT_SHORTCUTS } from './commands/keymap';
export { CommandRegistry, DuplicateCommandError, UnknownCommandError } from './commands/registry';
export type { CommandHost } from './commands/registry';
export type {
  Command,
  CommandEngine,
  CommandId,
  CommandInfo,
  CommandOutcome,
  EngineSnapshot,
} from './commands/types';

// --- Spike S1 harness (M06b): development only; apps import it behind `import.meta.env.DEV` ---
export { mountLowLatencyHarness, stat } from './dev/low-latency-harness';
export type {
  FlickerMark,
  HandoffRecord,
  LowLatencyHarness,
  LowLatencyHarnessOptions,
  ModeReport,
  S1Report,
  Stat,
} from './dev/low-latency-harness';
