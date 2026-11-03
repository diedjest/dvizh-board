/**
 * @dvizh/engine: BoardEngine, tools, input, selection, commands, plot scheduling.
 *
 * So far: persistence (`PersistenceManager`), the board library, and the open-board handle the UI
 * drives. The rest arrives with the milestones that own it.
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
