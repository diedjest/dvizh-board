/**
 * @dvizh/platform-web: port adapters over IndexedDB (ARCHITECTURE.md section 16.3).
 *
 * `createWebPlatform()` builds a `Platform` whose boards, settings, files and shell calls need
 * nothing but a browser. Document data stays opaque bytes end to end, as on the desktop.
 */
export { WebPlatformError } from './errors';
export { createWebPlatform } from './platform';
export type { WebPlatformOptions } from './platform';
export type { BoardLocks } from './boards';
export type { WorkerFactories } from './workers';
