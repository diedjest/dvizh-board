import type { Platform } from '@dvizh/platform';
import { WebBoardRepository, type BoardLocks } from './boards';
import { WebFilePort, WebShellPort } from './files';
import { DEFAULT_DATABASE_NAME, openDatabase } from './idb';
import { WebSettingsPort } from './settings';
import { WebWorkerPort, type WorkerFactories } from './workers';

export interface WebPlatformOptions {
  /** IndexedDB database name. Tests use a fresh one per case. Defaults to `dvizh-board`. */
  readonly databaseName?: string;
  /** Replaces `globalThis.indexedDB`. */
  readonly indexedDB?: IDBFactory;
  /**
   * Replaces `navigator.locks`. Pass `null` to run without cross-tab locking. By default the
   * browser's lock manager is used when it exists.
   */
  readonly locks?: BoardLocks | null;
  /** Millisecond clock for `createdAt`. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Worker constructors, supplied by the app because the entry points live in higher packages. */
  readonly workers?: WorkerFactories;
  /** Base URL of the bundled resources; defaults to the page URL. */
  readonly resourceBase?: string;
  /** Application version reported in `info`. */
  readonly version?: string;
}

function detectOs(): string {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  const agent = (nav?.userAgent ?? '').toLowerCase();
  if (agent.includes('windows')) return 'windows';
  if (agent.includes('android')) return 'android';
  if (agent.includes('iphone') || agent.includes('ipad')) return 'ios';
  if (agent.includes('mac')) return 'macos';
  if (agent.includes('linux')) return 'linux';
  return 'unknown';
}

/**
 * Builds the browser {@link Platform}: boards, snapshots, ops and blobs in IndexedDB, preferences
 * in the same database, files through a file input and downloads.
 *
 * The database opens on first use and the connection is shared by every port.
 */
export function createWebPlatform(options: WebPlatformOptions = {}): Platform {
  let database: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    const factory = options.indexedDB ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (factory === undefined) {
      return Promise.reject(new Error('IndexedDB is not available in this environment.'));
    }
    database ??= openDatabase(factory, options.databaseName ?? DEFAULT_DATABASE_NAME).catch(
      (error: unknown) => {
        database = null; // Let a later call retry.
        throw error;
      },
    );
    return database;
  };
  const locks =
    options.locks !== undefined
      ? options.locks
      : ((globalThis as { navigator?: { locks?: BoardLocks } }).navigator?.locks ?? null);

  return {
    boards: new WebBoardRepository(open, locks, options.now ?? Date.now),
    settings: new WebSettingsPort(open),
    files: new WebFilePort(),
    workers: new WebWorkerPort(options.workers, options.resourceBase),
    shell: new WebShellPort(),
    info: {
      kind: 'web',
      os: detectOs(),
      version: options.version ?? '0.0.0',
      features: { lowLatencyCanvas: false, predictedEvents: false },
    },
  };
}
