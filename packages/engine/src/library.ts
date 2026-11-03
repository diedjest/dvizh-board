/**
 * `BoardLibrary`: the list of boards and the operations on it (section 15.2: Rename, create, open).
 *
 * The UI talks to this, never to the platform ports directly.
 */
import type { BoardId, BoardSummary, Platform } from '@dvizh/platform';
import { SCHEMA_VERSION } from '@dvizh/schema';
import { createActorId } from '@dvizh/store';
import { OpenBoard, normalizeTitle, type OpenBoardOptions } from './board';

const encoder = new TextEncoder();

/** The title was empty after trimming, or too long. */
export class InvalidTitleError extends Error {
  constructor() {
    super('A board title must be between 1 and 200 characters.');
    this.name = 'InvalidTitleError';
  }
}

export class BoardLibrary {
  readonly #boards: Platform['boards'];

  constructor(platform: Pick<Platform, 'boards'>) {
    this.#boards = platform.boards;
  }

  /** Most recently updated first. */
  list(): Promise<readonly BoardSummary[]> {
    return this.#boards.list();
  }

  /** Creates an empty board file. Its content is written the first time it is opened. */
  async create(title: string): Promise<BoardId> {
    const normalized = normalizeTitle(title);
    if (normalized === null) throw new InvalidTitleError();
    return this.#boards.create({
      title: normalized,
      schemaVersion: SCHEMA_VERSION,
      actorId: createActorId(),
    });
  }

  /** Opens a board. Close it with `OpenBoardHandle.close()` when done. */
  async open(id: BoardId, options: OpenBoardOptions): Promise<OpenBoardHandle> {
    const session = await this.#boards.open(id);
    try {
      const { board, unbindLifecycle } = await OpenBoard.open(id, session, options);
      return new OpenBoardHandle(board, unbindLifecycle);
    } catch (error) {
      await session.close().catch(() => undefined);
      throw error;
    }
  }

  /** Changes the title in the board file's `meta`; the document follows when next opened. */
  async rename(id: BoardId, title: string): Promise<void> {
    const normalized = normalizeTitle(title);
    if (normalized === null) throw new InvalidTitleError();
    const session = await this.#boards.open(id);
    try {
      await session.setMeta('title', encoder.encode(normalized));
    } finally {
      await session.close();
    }
  }

  delete(id: BoardId): Promise<void> {
    return this.#boards.delete(id);
  }
}

/** An open board plus what is needed to close it cleanly. */
export class OpenBoardHandle {
  readonly board: OpenBoard;
  readonly #unbind: () => void;

  constructor(board: OpenBoard, unbind: () => void) {
    this.board = board;
    this.#unbind = unbind;
  }

  /** Flushes, writes the closing snapshot, and releases the board. */
  close(): Promise<void> {
    return this.board.close(this.#unbind);
  }
}
