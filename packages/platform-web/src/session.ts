import type {
  BlobHash,
  BoardId,
  BoardMeta,
  BoardSession,
  BoardState,
  OpBatchEnvelope,
} from '@dvizh/platform';
import { invalidArgument, notFound, sessionClosed, WebPlatformError } from './errors';
import {
  assertBytes,
  copyBytes,
  result,
  STORES,
  transaction,
  type BlobRow,
  type BoardRow,
  type OpRow,
  type SnapshotRow,
} from './idb';
import { assertBlobHash, assertMime } from './ids';

const MAX_TITLE_BYTES = 1024;
const MAX_TOKEN_BYTES = 256;
const MAX_META_VALUE_BYTES = 16 * 1024 * 1024;
const MAX_ROWS_PER_APPEND = 100_000;
const MAX_UNSYNCED_PAGE = 10_000;
const MAX_MARK_SYNCED = 100_000;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

function assertToken(name: string, value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    utf8Encoder.encode(value).length > MAX_TOKEN_BYTES
  ) {
    throw invalidArgument(`${name} must be 1-${MAX_TOKEN_BYTES} bytes.`);
  }
}

function decodeText(value: Uint8Array, what: string): string {
  try {
    return utf8Decoder.decode(value);
  } catch {
    throw invalidArgument(`${what} is not valid UTF-8.`);
  }
}

/** The desktop shell's rule for a board title, so both adapters accept the same input. */
export function checkTitle(title: string): void {
  if (utf8Encoder.encode(title).length > MAX_TITLE_BYTES) {
    throw new WebPlatformError('too_large', 'The title is too long.');
  }
}

export function toMeta(row: BoardRow): BoardMeta {
  return {
    id: row.id as BoardId,
    title: row.title,
    createdAt: row.createdAt,
    actorId: row.actorId,
    schemaVersion: row.schemaVersion,
    snapshotOpSeq: row.snapshotOpSeq,
    snapshotSchemaVersion: row.snapshotSchemaVersion,
    lastSeq: row.lastSeq,
    thumbnail: row.thumbnail === null ? null : copyBytes(row.thumbnail),
    sessionState: row.sessionState === null ? null : copyBytes(row.sessionState),
  };
}

/**
 * One open board. Commands run strictly one after another in call order, as in the desktop
 * adapter: the op log's sequence is the replay order, so a fast `appendOps` pair must never
 * overtake each other.
 */
export class WebBoardSession implements BoardSession {
  readonly #db: IDBDatabase;
  readonly #id: BoardId;
  readonly #release: () => void;
  #tail: Promise<unknown> = Promise.resolve();
  #closing: Promise<void> | null = null;

  constructor(db: IDBDatabase, id: BoardId, release: () => void) {
    this.#db = db;
    this.#id = id;
    this.#release = release;
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closing !== null) return Promise.reject(sessionClosed());
    return this.#enqueue(work);
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  loadState(): Promise<BoardState> {
    return this.#run(() =>
      transaction(
        this.#db,
        [STORES.boards, STORES.snapshots, STORES.oplog],
        'readonly',
        async (tx) => {
          const board = await this.#board(tx);
          const snapshot = (await result(tx.objectStore(STORES.snapshots).get(this.#id))) as
            SnapshotRow | undefined;
          const rows = (await result(
            tx
              .objectStore(STORES.oplog)
              .getAll(
                IDBKeyRange.bound(
                  [this.#id, board.snapshotOpSeq + 1],
                  [this.#id, Number.MAX_SAFE_INTEGER],
                ),
              ),
          )) as OpRow[];
          return {
            snapshot: snapshot === undefined ? null : copyBytes(snapshot.data),
            ops: rows.map((row) => copyBytes(row.data)),
            meta: toMeta(board),
          };
        },
      ),
    );
  }

  appendOps(batch: OpBatchEnvelope[]): Promise<void> {
    return this.#run(async () => {
      if (batch.length === 0) return;
      if (batch.length > MAX_ROWS_PER_APPEND) {
        throw new WebPlatformError('too_large', 'Too many op batches in one append.');
      }
      for (const envelope of batch) {
        assertToken('txId', envelope.txId);
        assertToken('actor', envelope.actor);
        assertToken('hlc', envelope.hlc);
        if (!Number.isSafeInteger(envelope.ts) || envelope.ts < 0) {
          throw invalidArgument('An op batch timestamp must be a non-negative integer.');
        }
        assertBytes(envelope.data, 'Op data');
      }
      await transaction(this.#db, [STORES.boards, STORES.oplog], 'readwrite', async (tx) => {
        const board = await this.#board(tx);
        const log = tx.objectStore(STORES.oplog);
        let seq = board.lastSeq;
        let updatedAt = board.updatedAt;
        for (const envelope of batch) {
          seq += 1;
          const row: OpRow = {
            boardId: this.#id,
            seq,
            txId: envelope.txId,
            actor: envelope.actor,
            hlc: envelope.hlc,
            ts: envelope.ts,
            data: copyBytes(envelope.data),
            synced: 0,
          };
          await result(log.add(row));
          updatedAt = Math.max(updatedAt, envelope.ts);
        }
        const next: BoardRow = { ...board, lastSeq: seq, updatedAt };
        await result(tx.objectStore(STORES.boards).put(next));
      });
    });
  }

  writeSnapshot(opSeq: number, data: Uint8Array): Promise<void> {
    return this.#run(async () => {
      if (!Number.isSafeInteger(opSeq) || opSeq < 0) {
        throw invalidArgument('opSeq must be a non-negative integer.');
      }
      assertBytes(data, 'Snapshot data');
      await transaction(this.#db, [STORES.boards, STORES.snapshots], 'readwrite', async (tx) => {
        const board = await this.#board(tx);
        if (opSeq < board.snapshotOpSeq) {
          throw invalidArgument('opSeq would move the snapshot backwards.');
        }
        if (opSeq > board.lastSeq) {
          throw invalidArgument('opSeq is beyond the end of the op log.');
        }
        const row: SnapshotRow = {
          boardId: this.#id,
          opSeq,
          schemaVersion: board.schemaVersion,
          data: copyBytes(data),
        };
        await result(tx.objectStore(STORES.snapshots).put(row));
        const next: BoardRow = {
          ...board,
          snapshotOpSeq: opSeq,
          snapshotSchemaVersion: board.schemaVersion,
        };
        await result(tx.objectStore(STORES.boards).put(next));
      });
    });
  }

  putBlob(hash: BlobHash, mime: string, data: Uint8Array): Promise<void> {
    return this.#run(async () => {
      assertBlobHash(hash);
      assertMime(mime);
      assertBytes(data, 'Blob data');
      await transaction(this.#db, [STORES.boards, STORES.blobs], 'readwrite', async (tx) => {
        await this.#board(tx);
        const blobs = tx.objectStore(STORES.blobs);
        // Content-addressed: the first bytes written under a hash win.
        const existing = await result(blobs.getKey([this.#id, hash]));
        if (existing !== undefined) return;
        const row: BlobRow = {
          boardId: this.#id,
          hash,
          mime,
          size: data.length,
          data: copyBytes(data),
        };
        await result(blobs.add(row));
      });
    });
  }

  getBlob(hash: BlobHash): Promise<Uint8Array | null> {
    return this.#run(async () => {
      assertBlobHash(hash);
      return transaction(this.#db, [STORES.boards, STORES.blobs], 'readonly', async (tx) => {
        await this.#board(tx);
        const row = (await result(tx.objectStore(STORES.blobs).get([this.#id, hash]))) as
          BlobRow | undefined;
        return row === undefined ? null : copyBytes(row.data);
      });
    });
  }

  setMeta(key: string, value: Uint8Array): Promise<void> {
    return this.#run(async () => {
      assertBytes(value, 'A meta value');
      await transaction(this.#db, [STORES.boards], 'readwrite', async (tx) => {
        const board = await this.#board(tx);
        await result(tx.objectStore(STORES.boards).put(applyMeta(board, key, value)));
      });
    });
  }

  unsyncedOps(afterSeq: number, limit: number): Promise<OpBatchEnvelope[]> {
    return this.#run(async () => {
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        throw invalidArgument('afterSeq must be a non-negative integer.');
      }
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_UNSYNCED_PAGE) {
        throw invalidArgument(`limit must be between 1 and ${MAX_UNSYNCED_PAGE}.`);
      }
      return transaction(this.#db, [STORES.boards, STORES.oplog], 'readonly', async (tx) => {
        await this.#board(tx);
        const rows = (await result(
          tx
            .objectStore(STORES.oplog)
            .getAll(
              IDBKeyRange.bound([this.#id, afterSeq + 1], [this.#id, Number.MAX_SAFE_INTEGER]),
            ),
        )) as OpRow[];
        const out: OpBatchEnvelope[] = [];
        for (const row of rows) {
          if (row.synced !== 0) continue;
          out.push({
            seq: row.seq,
            txId: row.txId,
            actor: row.actor,
            hlc: row.hlc,
            ts: row.ts,
            data: copyBytes(row.data),
          });
          if (out.length >= limit) break;
        }
        return out;
      });
    });
  }

  markSynced(seqs: number[]): Promise<void> {
    return this.#run(async () => {
      if (seqs.length > MAX_MARK_SYNCED) {
        throw new WebPlatformError('too_large', 'Too many sequence numbers.');
      }
      for (const seq of seqs) {
        if (!Number.isSafeInteger(seq) || seq < 1) {
          throw invalidArgument('A sequence number must be a positive integer.');
        }
      }
      await transaction(this.#db, [STORES.boards, STORES.oplog], 'readwrite', async (tx) => {
        await this.#board(tx);
        const log = tx.objectStore(STORES.oplog);
        for (const seq of seqs) {
          const row = (await result(log.get([this.#id, seq]))) as OpRow | undefined;
          if (row !== undefined && row.synced === 0) {
            const next: OpRow = { ...row, synced: 1 };
            await result(log.put(next));
          }
        }
      });
    });
  }

  /** Waits for queued commands, then releases the board. Safe to call twice. */
  close(): Promise<void> {
    this.#closing ??= this.#enqueue(async () => {
      this.#release();
    });
    return this.#closing;
  }

  async #board(tx: IDBTransaction): Promise<BoardRow> {
    const row = (await result(tx.objectStore(STORES.boards).get(this.#id))) as BoardRow | undefined;
    if (row === undefined) throw notFound('board');
    return row;
  }
}

/** Validates one meta write exactly as the desktop shell does and returns the updated row. */
function applyMeta(board: BoardRow, key: string, value: Uint8Array): BoardRow {
  switch (key) {
    case 'title': {
      const title = decodeText(value, 'The title');
      checkTitle(title);
      return { ...board, title };
    }
    case 'actor_id': {
      const actorId = decodeText(value, 'The actor id');
      assertToken('The actor id', actorId);
      return { ...board, actorId };
    }
    case 'schema_version': {
      const text = decodeText(value, 'schema_version');
      if (!/^[0-9]{1,10}$/.test(text) || Number(text) > 0xffff_ffff) {
        throw invalidArgument('schema_version must be decimal digits.');
      }
      return { ...board, schemaVersion: Number(text) };
    }
    case 'thumbnail':
    case 'session_state': {
      if (value.length > MAX_META_VALUE_BYTES) {
        throw new WebPlatformError('too_large', 'The meta value is too large.');
      }
      const copy = copyBytes(value);
      return key === 'thumbnail' ? { ...board, thumbnail: copy } : { ...board, sessionState: copy };
    }
    default:
      throw invalidArgument('The meta key is not writable.');
  }
}
