import type {
  BoardId,
  BoardRepository,
  BoardSession,
  BoardSummary,
  NewBoard,
} from '@dvizh/platform';
import { invalidArgument, notFound, WebPlatformError } from './errors';
import { result, STORES, transaction, type BlobRow, type BoardRow, type OpRow } from './idb';
import { assertBoardId, newBoardId, newUlid } from './ids';
import { checkTitle, WebBoardSession } from './session';

/** The part of the Web Locks API this adapter needs. `navigator.locks` satisfies it. */
export interface BoardLocks {
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
}

/**
 * Takes the per-board lock that keeps a second tab from writing the same op log. Resolves with a
 * release function, or `null` when another holder has the board.
 */
function acquire(locks: BoardLocks | null, id: string): Promise<(() => void) | null> {
  if (locks === null) return Promise.resolve(() => undefined);
  return new Promise((resolve, reject) => {
    locks
      .request(`dvizh-board:${id}`, { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve(null);
          return undefined;
        }
        // Holding the callback's promise open holds the lock.
        return new Promise<void>((release) => resolve(() => release()));
      })
      .catch(reject);
  });
}

function summary(row: BoardRow): BoardSummary {
  return {
    id: row.id as BoardId,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: Math.max(row.updatedAt, row.createdAt),
    schemaVersion: row.schemaVersion,
  };
}

/** Boards stored in IndexedDB. The browser has no files, so import and export are unsupported. */
export class WebBoardRepository implements BoardRepository {
  readonly #open: () => Promise<IDBDatabase>;
  readonly #locks: BoardLocks | null;
  readonly #now: () => number;

  constructor(open: () => Promise<IDBDatabase>, locks: BoardLocks | null, now: () => number) {
    this.#open = open;
    this.#locks = locks;
    this.#now = now;
  }

  async list(): Promise<BoardSummary[]> {
    const db = await this.#open();
    const rows = await transaction(db, [STORES.boards], 'readonly', async (tx) => {
      return (await result(tx.objectStore(STORES.boards).getAll())) as BoardRow[];
    });
    return rows
      .map(summary)
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async create(init: NewBoard): Promise<BoardId> {
    const id = init.id ?? newBoardId();
    assertBoardId(id);
    if (typeof init.title !== 'string') throw invalidArgument('A board needs a title.');
    checkTitle(init.title);
    if (!Number.isSafeInteger(init.schemaVersion) || init.schemaVersion < 0) {
      throw invalidArgument('schemaVersion must be a non-negative integer.');
    }
    const actorId = init.actorId ?? newUlid();
    if (actorId.length === 0 || actorId.length > 256) {
      throw invalidArgument('An actor id must be 1-256 characters.');
    }
    const createdAt = this.#now();
    const row: BoardRow = {
      id,
      title: init.title,
      createdAt,
      schemaVersion: init.schemaVersion,
      actorId,
      lastSeq: 0,
      updatedAt: createdAt,
      snapshotOpSeq: 0,
      snapshotSchemaVersion: null,
      thumbnail: null,
      sessionState: null,
    };
    const db = await this.#open();
    await transaction(db, [STORES.boards], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.boards);
      if ((await result(store.getKey(id))) !== undefined) {
        throw new WebPlatformError('already_exists', 'A board with this id already exists.');
      }
      await result(store.add(row));
    });
    return id;
  }

  async open(id: BoardId): Promise<BoardSession> {
    assertBoardId(id);
    const db = await this.#open();
    const exists = await transaction(db, [STORES.boards], 'readonly', async (tx) => {
      return (await result(tx.objectStore(STORES.boards).getKey(id))) !== undefined;
    });
    if (!exists) throw notFound('board');
    const release = await acquire(this.#locks, id);
    if (release === null) {
      throw new WebPlatformError('busy', 'The board is open in another window.');
    }
    return new WebBoardSession(db, id, release);
  }

  async delete(id: BoardId): Promise<void> {
    assertBoardId(id);
    const db = await this.#open();
    const release = await acquire(this.#locks, id);
    if (release === null) {
      throw new WebPlatformError('busy', 'The board is open in another window.');
    }
    try {
      await transaction(
        db,
        [STORES.boards, STORES.snapshots, STORES.oplog, STORES.blobs],
        'readwrite',
        async (tx) => {
          const boards = tx.objectStore(STORES.boards);
          if ((await result(boards.getKey(id))) === undefined) throw notFound('board');
          await result(boards.delete(id));
          await result(tx.objectStore(STORES.snapshots).delete(id));
          await result(
            tx
              .objectStore(STORES.oplog)
              .delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])),
          );
          await result(tx.objectStore(STORES.blobs).delete(IDBKeyRange.bound([id, ''], [id, '￿'])));
        },
      );
    } finally {
      release();
    }
  }

  async duplicate(id: BoardId): Promise<BoardId> {
    assertBoardId(id);
    const copyId = newBoardId();
    const db = await this.#open();
    await transaction(
      db,
      [STORES.boards, STORES.snapshots, STORES.oplog, STORES.blobs],
      'readwrite',
      async (tx) => {
        const boards = tx.objectStore(STORES.boards);
        const source = (await result(boards.get(id))) as BoardRow | undefined;
        if (source === undefined) throw notFound('board');
        await result(boards.add({ ...source, id: copyId }));
        const snapshot = await result(tx.objectStore(STORES.snapshots).get(id));
        if (snapshot !== undefined) {
          await result(tx.objectStore(STORES.snapshots).add({ ...snapshot, boardId: copyId }));
        }
        const rows = (await result(
          tx
            .objectStore(STORES.oplog)
            .getAll(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])),
        )) as OpRow[];
        for (const row of rows) {
          await result(tx.objectStore(STORES.oplog).add({ ...row, boardId: copyId }));
        }
        const blobs = (await result(
          tx.objectStore(STORES.blobs).getAll(IDBKeyRange.bound([id, ''], [id, '￿'])),
        )) as BlobRow[];
        for (const blob of blobs) {
          await result(tx.objectStore(STORES.blobs).add({ ...blob, boardId: copyId }));
        }
      },
    );
    return copyId;
  }

  importFile(): Promise<BoardId> {
    return Promise.reject(
      new WebPlatformError(
        'unsupported',
        'Importing a board file is not available in the browser.',
      ),
    );
  }

  exportFile(): Promise<void> {
    return Promise.reject(
      new WebPlatformError(
        'unsupported',
        'Exporting a board file is not available in the browser.',
      ),
    );
  }
}
