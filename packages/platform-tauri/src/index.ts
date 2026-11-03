/**
 * @dvizh/platform-tauri: port adapters over Tauri IPC (ARCHITECTURE.md section 16.2).
 *
 * `createTauriPlatform()` builds a `Platform` whose boards, settings, files and shell calls go to
 * the native shell in `apps/desktop/src-tauri`. Document data stays opaque bytes end to end.
 */
export { decodeBinary } from './binary';
export { TauriPlatformError } from './errors';
export { createTauriPlatform } from './platform';
export type { TauriPlatformOptions } from './platform';
export type { IpcTransport } from './ipc';
export type { WorkerFactories } from './workers';
