/**
 * An in-memory board store with the semantics of the real adapters (ARCHITECTURE.md section 15.1
 * and the desktop shell's rules), plus hooks to hold, fail and inspect writes.
 *
 * `MemoryBoard` is the durable state: everything in it survives a "crash", which is simulated by
 * dropping the session and manager and opening a new session over the same `MemoryBoard`.
 */
import type {
  BlobHash,
  BoardId,
  BoardMeta,
  BoardRepository,
  BoardSession,
  BoardState,
  BoardSummary,
  NewBoard,
  OpBatchEnvelope,
} from '@dvizh/platform';

export interface StoredOp extends OpBatchEnvelope {
  readonly seq: number;
  synced: boolean;
}

const utf8 = new TextDecoder();

export class MemoryBoard {
  id: BoardId;
  title: string;
  createdAt = 1_000;
  actorId: string;
  schemaVersion: number;
  snapshot: Uint8Array | null = null;
  snapshotOpSeq = 0;
  snapshotSchemaVersion: number | null = null;
  readonly ops: StoredOp[] = [];
  readonly blobs = new Map<string, Uint8Array>();
  thumbnail: Uint8Array | null = null;
  sessionState: Uint8Array | null = null;

  /** Every call made through sessions, in order, for assertions. */
  readonly calls: string[] = [];
  /** Appends of batches with `seq` order; one entry per `appendOps` call (rows in that call). */
  readonly appendSizes: number[] = [];
  /** When set, `appendOps` waits for it (and the number of concurrent calls is tracked). */
  hold: Promise<void> | null = null;
  /** How many more calls of each kind reject before they succeed again. */
  readonly failNext = new Map<string, number>();
  concurrent = 0;
  maxConcurrent = 0;

  constructor(id: BoardId, init: { title: string; schemaVersion: number; actorId: string }) {
    this.id = id;
    this.title = init.title;
    this.schemaVersion = init.schemaVersion;
    this.actorId = init.actorId;
  }

  get lastSeq(): number {
    return this.ops.length === 0 ? 0 : (this.ops[this.ops.length - 1]?.seq ?? 0);
  }

  meta(): BoardMeta {
    return {
      id: this.id,
      title: this.title,
      createdAt: this.createdAt,
      actorId: this.actorId,
      schemaVersion: this.schemaVersion,
      snapshotOpSeq: this.snapshotOpSeq,
      snapshotSchemaVersion: this.snapshotSchemaVersion,
      lastSeq: this.lastSeq,
      thumbnail: this.thumbnail,
      sessionState: this.sessionState,
    };
  }

  session(): MemorySession {
    return new MemorySession(this);
  }

  /** Calls of one kind, in order. */
  callsOf(name: string): number {
    return this.calls.filter((c) => c === name).length;
  }
}

export class MemorySession implements BoardSession {
  #closed = false;
  constructor(readonly board: MemoryBoard) {}

  get closed(): boolean {
    return this.#closed;
  }

  #check(name: string): void {
    if (this.#closed) throw Object.assign(new Error('closed'), { code: 'invalid_session' });
    this.board.calls.push(name);
  }

  #maybeFail(name: 'appendOps' | 'writeSnapshot' | 'loadState' | 'setMeta'): void {
    const left = this.board.failNext.get(name) ?? 0;
    if (left > 0) {
      this.board.failNext.set(name, left - 1);
      throw Object.assign(new Error(`injected ${name} failure`), { code: 'io' });
    }
  }

  async loadState(): Promise<BoardState> {
    this.#check('loadState');
    this.#maybeFail('loadState');
    const b = this.board;
    return {
      snapshot: b.snapshot === null ? null : b.snapshot.slice(),
      ops: b.ops.filter((o) => o.seq > b.snapshotOpSeq).map((o) => o.data.slice()),
      meta: b.meta(),
    };
  }

  async appendOps(batch: OpBatchEnvelope[]): Promise<void> {
    this.#check('appendOps');
    const b = this.board;
    b.concurrent += 1;
    b.maxConcurrent = Math.max(b.maxConcurrent, b.concurrent);
    try {
      if (b.hold !== null) await b.hold;
      this.#maybeFail('appendOps');
      let seq = b.lastSeq;
      for (const e of batch) {
        seq += 1;
        b.ops.push({ ...e, data: e.data.slice(), seq, synced: false });
      }
      b.appendSizes.push(batch.length);
    } finally {
      b.concurrent -= 1;
    }
  }

  async writeSnapshot(opSeq: number, data: Uint8Array): Promise<void> {
    this.#check('writeSnapshot');
    this.#maybeFail('writeSnapshot');
    const b = this.board;
    if (opSeq < b.snapshotOpSeq) throw new Error('snapshot would move backwards');
    if (opSeq > b.lastSeq) throw new Error('opSeq beyond the end of the log');
    b.snapshot = data.slice();
    b.snapshotOpSeq = opSeq;
    b.snapshotSchemaVersion = b.schemaVersion;
  }

  async putBlob(hash: BlobHash, _mime: string, data: Uint8Array): Promise<void> {
    this.#check('putBlob');
    if (!this.board.blobs.has(hash)) this.board.blobs.set(hash, data.slice());
  }

  async getBlob(hash: BlobHash): Promise<Uint8Array | null> {
    this.#check('getBlob');
    return this.board.blobs.get(hash) ?? null;
  }

  async setMeta(key: string, value: Uint8Array): Promise<void> {
    this.#check(`setMeta:${key}`);
    this.#maybeFail('setMeta');
    const b = this.board;
    if (key === 'title') b.title = utf8.decode(value);
    else if (key === 'actor_id') b.actorId = utf8.decode(value);
    else if (key === 'schema_version') b.schemaVersion = Number(utf8.decode(value));
    else if (key === 'thumbnail') b.thumbnail = value.slice();
    else if (key === 'session_state') b.sessionState = value.slice();
    else throw new Error('not writable');
  }

  async unsyncedOps(afterSeq: number, limit: number): Promise<OpBatchEnvelope[]> {
    this.#check('unsyncedOps');
    return this.board.ops.filter((o) => o.seq > afterSeq && !o.synced).slice(0, limit);
  }

  async markSynced(seqs: number[]): Promise<void> {
    this.#check('markSynced');
    for (const op of this.board.ops) if (seqs.includes(op.seq)) op.synced = true;
  }

  async close(): Promise<void> {
    this.board.calls.push('close');
    this.#closed = true;
  }
}

/** A `BoardRepository` over `MemoryBoard`s. */
export class MemoryRepository implements BoardRepository {
  readonly boards = new Map<string, MemoryBoard>();
  #n = 0;

  async list(): Promise<BoardSummary[]> {
    return [...this.boards.values()].map((b) => ({
      id: b.id,
      title: b.title,
      createdAt: b.createdAt,
      updatedAt: Math.max(b.createdAt, ...b.ops.map((o) => o.ts)),
      schemaVersion: b.schemaVersion,
    }));
  }

  async create(init: NewBoard): Promise<BoardId> {
    this.#n += 1;
    const id = init.id ?? (`board:${String(this.#n).padStart(26, '0')}` as BoardId);
    if (this.boards.has(id)) throw Object.assign(new Error('exists'), { code: 'already_exists' });
    this.boards.set(
      id,
      new MemoryBoard(id, {
        title: init.title,
        schemaVersion: init.schemaVersion,
        actorId: init.actorId ?? 'actor-generated',
      }),
    );
    return id;
  }

  async open(id: BoardId): Promise<BoardSession> {
    const board = this.boards.get(id);
    if (board === undefined) throw Object.assign(new Error('missing'), { code: 'not_found' });
    return board.session();
  }

  async delete(id: BoardId): Promise<void> {
    if (!this.boards.delete(id)) throw Object.assign(new Error('missing'), { code: 'not_found' });
  }

  async duplicate(): Promise<BoardId> {
    throw new Error('not needed in these tests');
  }

  async importFile(): Promise<BoardId> {
    throw new Error('not needed in these tests');
  }

  async exportFile(): Promise<void> {
    throw new Error('not needed in these tests');
  }
}
