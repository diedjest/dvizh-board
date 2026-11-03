import type {
  BlobHash,
  BoardId,
  BoardMeta,
  BoardRepository,
  BoardSession,
  BoardState,
  BoardSummary,
  FileHandleRef,
  NewBoard,
  OpBatchEnvelope,
} from '@dvizh/platform';
import { optionalBytes } from './binary';
import { invalidArgument, invalidResponse, TauriPlatformError } from './errors';
import { decodeFrame, encodeFrame } from './frame';
import { COMMANDS, HEADERS, type Ipc } from './ipc';
import { boardId, boardSummary, loadHeader, sessionId, storedOpHeaders } from './validate';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function jsonPart(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function parseJsonPart(part: Uint8Array | undefined): unknown {
  if (part === undefined) throw invalidResponse('a frame without a header');
  try {
    return JSON.parse(decoder.decode(part));
  } catch {
    throw invalidResponse('a header that is not valid JSON');
  }
}

/** Opens boards in the native library. */
export class TauriBoardRepository implements BoardRepository {
  readonly #ipc: Ipc;

  constructor(ipc: Ipc) {
    this.#ipc = ipc;
  }

  async list(): Promise<BoardSummary[]> {
    const rows = await this.#ipc.json(COMMANDS.boardList);
    if (!Array.isArray(rows)) throw invalidResponse('a board list that is not an array');
    return rows.map(boardSummary);
  }

  async create(init: NewBoard): Promise<BoardId> {
    const payload: Record<string, unknown> = {
      title: init.title,
      schemaVersion: init.schemaVersion,
    };
    if (init.id !== undefined) payload['id'] = init.id;
    if (init.actorId !== undefined) payload['actorId'] = init.actorId;
    return boardId(await this.#ipc.json(COMMANDS.boardCreate, { init: payload }));
  }

  async open(id: BoardId): Promise<BoardSession> {
    const session = sessionId(await this.#ipc.json(COMMANDS.sessionOpen, { boardId: id }));
    return new TauriBoardSession(this.#ipc, session, id);
  }

  async delete(id: BoardId): Promise<void> {
    await this.#ipc.json(COMMANDS.boardDelete, { id });
  }

  async duplicate(id: BoardId): Promise<BoardId> {
    return boardId(await this.#ipc.json(COMMANDS.boardDuplicate, { id }));
  }

  async importFile(source: FileHandleRef): Promise<BoardId> {
    return boardId(await this.#ipc.json(COMMANDS.boardImport, { handle: source.id }));
  }

  async exportFile(id: BoardId, target: FileHandleRef): Promise<void> {
    await this.#ipc.json(COMMANDS.boardExport, { id, handle: target.id });
  }
}

/**
 * One open board. Commands run strictly one after another in call order: the shell executes them
 * on a thread pool, so without this a fast `appendOps` pair could be stored out of order, and the
 * op log's sequence is the replay order.
 */
export class TauriBoardSession implements BoardSession {
  readonly #ipc: Ipc;
  readonly #session: number;
  readonly #boardId: BoardId;
  #tail: Promise<unknown> = Promise.resolve();
  #closing: Promise<void> | null = null;

  constructor(ipc: Ipc, session: number, boardId: BoardId) {
    this.#ipc = ipc;
    this.#session = session;
    this.#boardId = boardId;
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closing !== null) {
      return Promise.reject(
        new TauriPlatformError('invalid_session', 'The board session is closed.'),
      );
    }
    return this.#enqueue(work);
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(work, work);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    return { [HEADERS.session]: String(this.#session), ...extra };
  }

  loadState(): Promise<BoardState> {
    return this.#run(async () => {
      const bytes = await this.#ipc.bytes(COMMANDS.sessionLoad, { session: this.#session });
      const parts = decodeFrame(bytes);
      const header = loadHeader(parseJsonPart(parts[0]));
      if (parts.length !== 4 + header.opCount) throw invalidResponse('an op count mismatch');
      const snapshot = header.hasSnapshot ? (parts[1] ?? null) : null;
      const thumbnail = header.hasThumbnail ? (parts[2] ?? null) : null;
      const sessionState = header.hasSessionState ? (parts[3] ?? null) : null;
      const meta: BoardMeta = { ...header.meta, id: this.#boardId, thumbnail, sessionState };
      return { snapshot, ops: parts.slice(4), meta };
    });
  }

  appendOps(batch: OpBatchEnvelope[]): Promise<void> {
    return this.#run(async () => {
      if (batch.length === 0) return;
      for (const envelope of batch) {
        if (!Number.isSafeInteger(envelope.ts) || envelope.ts < 0) {
          throw invalidArgument('An op batch timestamp must be a non-negative integer.');
        }
      }
      const header = jsonPart(batch.map(({ txId, actor, hlc, ts }) => ({ txId, actor, hlc, ts })));
      const body = encodeFrame([header, ...batch.map((envelope) => envelope.data)]);
      await this.#ipc.send(COMMANDS.sessionAppendOps, body, this.#headers());
    });
  }

  writeSnapshot(opSeq: number, data: Uint8Array): Promise<void> {
    return this.#run(async () => {
      if (!Number.isSafeInteger(opSeq) || opSeq < 0) {
        throw invalidArgument('opSeq must be a non-negative integer.');
      }
      await this.#ipc.send(
        COMMANDS.sessionWriteSnapshot,
        data,
        this.#headers({ [HEADERS.opSeq]: String(opSeq) }),
      );
    });
  }

  putBlob(hash: BlobHash, mime: string, data: Uint8Array): Promise<void> {
    return this.#run(async () => {
      await this.#ipc.send(
        COMMANDS.blobPut,
        data,
        this.#headers({ [HEADERS.hash]: hash, [HEADERS.mime]: mime }),
      );
    });
  }

  getBlob(hash: BlobHash): Promise<Uint8Array | null> {
    return this.#run(async () => {
      const bytes = await this.#ipc.bytes(COMMANDS.blobGet, {
        session: this.#session,
        hash,
      });
      return optionalBytes(bytes);
    });
  }

  setMeta(key: string, value: Uint8Array): Promise<void> {
    return this.#run(async () => {
      await this.#ipc.send(COMMANDS.metaSet, value, this.#headers({ [HEADERS.key]: key }));
    });
  }

  unsyncedOps(afterSeq: number, limit: number): Promise<OpBatchEnvelope[]> {
    return this.#run(async () => {
      const bytes = await this.#ipc.bytes(COMMANDS.sessionUnsyncedOps, {
        session: this.#session,
        afterSeq,
        limit,
      });
      const parts = decodeFrame(bytes);
      const headers = storedOpHeaders(parseJsonPart(parts[0]));
      if (parts.length !== 1 + headers.length) throw invalidResponse('an op count mismatch');
      return headers.map((header, index) => ({
        ...header,
        data: parts[1 + index] ?? new Uint8Array(0),
      }));
    });
  }

  markSynced(seqs: number[]): Promise<void> {
    return this.#run(async () => {
      await this.#ipc.json(COMMANDS.sessionMarkSynced, { session: this.#session, seqs });
    });
  }

  /** Waits for queued commands, then closes the native session. Safe to call twice. */
  close(): Promise<void> {
    this.#closing ??= this.#enqueue(async () => {
      await this.#ipc.json(COMMANDS.sessionClose, { session: this.#session });
    });
    return this.#closing;
  }
}
