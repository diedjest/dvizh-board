/**
 * @dvizh/platform: port interfaces only (ARCHITECTURE.md section 16.1).
 *
 * `platform-tauri` and `platform-web` implement them. The one runtime export is the list of error
 * codes, which both adapters and the native shell share.
 */
export { PLATFORM_ERROR_CODES, isPlatformErrorCode } from './errors';
export type { PlatformErrorCode, PlatformErrorInfo } from './errors';
/** Id types the ports are written in, re-exported so adapters need no `schema` dependency. */
export type { BlobHash, BoardId } from '@dvizh/schema';
export type {
  BoardMeta,
  BoardRepository,
  BoardSession,
  BoardState,
  BoardSummary,
  FileFilter,
  FileHandleRef,
  FilePort,
  NewBoard,
  OpBatchEnvelope,
  PickOptions,
  Platform,
  PlatformInfo,
  PlatformWorker,
  SettingsPort,
  ShellPort,
  WorkerPort,
} from './ports';
