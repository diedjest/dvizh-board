/**
 * IndexedDB plumbing: the schema, row types and promise helpers.
 *
 * One database holds every board. Object stores mirror the tables of the desktop file
 * (ARCHITECTURE.md section 15.1): `boards` (the `meta` table plus log positions), `snapshots`,
 * `oplog` and `blobs`, each keyed by board id first, plus one `settings` store.
 */
import { toPlatformError, WebPlatformError } from './errors';

export const DEFAULT_DATABASE_NAME = 'dvizh-board';
const DATABASE_VERSION = 1;

export const STORES = {
  boards: 'boards',
  snapshots: 'snapshots',
  oplog: 'oplog',
  blobs: 'blobs',
  settings: 'settings',
} as const;

/** One board: container facts and log positions, updated in the same transaction as the data. */
export interface BoardRow {
  id: string;
  title: string;
  createdAt: number;
  schemaVersion: number;
  actorId: string;
  /** Highest `seq` ever assigned in this board's op log; 0 when none. */
  lastSeq: number;
  /** Time of the newest recorded change, or `createdAt`. */
  updatedAt: number;
  /** Ops with `seq` up to here are inside the snapshot; 0 without one. */
  snapshotOpSeq: number;
  snapshotSchemaVersion: number | null;
  thumbnail: Uint8Array | null;
  sessionState: Uint8Array | null;
}

export interface SnapshotRow {
  boardId: string;
  opSeq: number;
  schemaVersion: number;
  data: Uint8Array;
}

export interface OpRow {
  boardId: string;
  seq: number;
  txId: string;
  actor: string;
  hlc: string;
  ts: number;
  data: Uint8Array;
  synced: 0 | 1;
}

export interface BlobRow {
  boardId: string;
  hash: string;
  mime: string;
  size: number;
  data: Uint8Array;
}

export interface SettingsRow {
  key: string;
  json: string;
}

export function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name, DATABASE_VERSION);
    } catch (error) {
      reject(toPlatformError(error));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(STORES.boards, { keyPath: 'id' });
      db.createObjectStore(STORES.snapshots, { keyPath: 'boardId' });
      db.createObjectStore(STORES.oplog, { keyPath: ['boardId', 'seq'] });
      db.createObjectStore(STORES.blobs, { keyPath: ['boardId', 'hash'] });
      db.createObjectStore(STORES.settings, { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading the database must not be blocked by this connection.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(toPlatformError(request.error));
    request.onblocked = () =>
      reject(new WebPlatformError('busy', 'The board database is blocked by another tab.'));
  });
}

/** Resolves with a request's result. An error rejects instead of aborting the transaction. */
export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(toPlatformError(request.error));
  });
}

/**
 * Runs `work` inside one transaction and resolves with its value once the transaction has
 * committed. If `work` throws, the transaction aborts and nothing is written.
 *
 * `work` may only await IDB requests (through {@link result}); awaiting anything else lets the
 * transaction close early.
 */
export function transaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx =
        mode === 'readwrite'
          ? db.transaction([...stores], mode, { durability: 'strict' })
          : db.transaction([...stores], mode);
    } catch (error) {
      reject(toPlatformError(error));
      return;
    }
    let value: T;
    let failure: unknown;
    let failed = false;
    tx.oncomplete = () => {
      if (failed) reject(toPlatformError(failure));
      else resolve(value);
    };
    tx.onabort = () => reject(toPlatformError(failed ? failure : tx.error));
    tx.onerror = () => {
      // The request-level handler reports the cause; this just keeps the event from bubbling.
    };
    work(tx).then(
      (v) => {
        value = v;
      },
      (error: unknown) => {
        failed = true;
        failure = error;
        try {
          tx.abort();
        } catch {
          // Already finished.
        }
      },
    );
  });
}

/** Copies bytes so the caller can reuse its buffer and a stored value never aliases it. */
export function copyBytes(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
}

export function assertBytes(value: unknown, what: string): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new WebPlatformError('invalid_argument', `${what} must be a Uint8Array.`);
  }
}
