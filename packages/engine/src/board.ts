/**
 * `OpenBoard`: one board open for viewing and editing, as the UI sees it.
 *
 * The UI never touches the `DocStore`. It reads an immutable `BoardView` (`view`, `subscribe`) and
 * changes the board with `dispatch`. This is the seed of the command layer: only the handful of
 * commands persistence needs to be demonstrable end to end exist so far (pages).
 */
import type { BoardId, BoardSession } from '@dvizh/platform';
import { newId, type BoardRecord, type PageId, type PageRecord } from '@dvizh/schema';
import type { DocStore, PatchBatch, Unsubscribe } from '@dvizh/store';
import { PersistenceManager } from './persistence/manager';
import { flushOnLifecycle, type LifecycleHost } from './persistence/lifecycle';
import type {
  LoadIssue,
  PersistenceOptions,
  PersistenceStatus,
  ReadOnlyReason,
} from './persistence/types';

export const MAX_TITLE_LENGTH = 200;

/** Trims a user-entered title; `null` when it is empty or too long. */
export function normalizeTitle(title: string): string | null {
  const trimmed = title.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TITLE_LENGTH ? trimmed : null;
}

export interface PageSummary {
  readonly id: PageId;
  readonly title: string;
}

export interface BoardView {
  readonly id: BoardId;
  readonly title: string;
  readonly pages: readonly PageSummary[];
  /** The page being shown, or `null` for a board without pages. */
  readonly currentPageId: PageId | null;
  readonly readOnly: boolean;
  readonly readOnlyReason: ReadOnlyReason | null;
  readonly save: PersistenceStatus;
  /** Things the loader worked around (skipped op batches and the like). */
  readonly loadIssues: readonly LoadIssue[];
  /** False when `validateBoard` still reports errors after its repairs. */
  readonly valid: boolean;
}

export type BoardCommand =
  /** Appends a page. `title` is already translated. */
  | { readonly type: 'page.add'; readonly title: string }
  | { readonly type: 'page.rename'; readonly pageId: PageId; readonly title: string }
  /** Switches the shown page. View state: nothing is written to the document, but it flushes. */
  | { readonly type: 'page.select'; readonly pageId: PageId };

export type DispatchResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'read-only' | 'closed' | 'not-found' | 'invalid' };

export interface OpenBoardOptions extends PersistenceOptions {
  /** Title of the first page of a new board. Already translated. */
  readonly initialPageTitle: string;
  /** Flush on blur, hide and unload. Omit in non-browser hosts. */
  readonly lifecycle?: LifecycleHost;
}

function defaultBackground(): PageRecord['background'] {
  return {
    pattern: 'blank',
    spacing: 40,
    subdivisions: 1,
    theme: 'light',
    colorOverride: null,
    patternColorOverride: null,
  };
}

export class OpenBoard {
  readonly id: BoardId;

  readonly #manager: PersistenceManager;
  readonly #listeners = new Set<() => void>();
  readonly #unsubscribes: Unsubscribe[] = [];
  readonly #boardRecordId: BoardRecord['id'] | null;
  #current: PageId | null = null;
  #closed = false;
  #view: BoardView;

  private constructor(
    id: BoardId,
    manager: PersistenceManager,
    boardRecordId: BoardRecord['id'] | null,
  ) {
    this.id = id;
    this.#manager = manager;
    this.#boardRecordId = boardRecordId;
    this.#current = this.#pagesOf()[0]?.id ?? null;
    this.#view = this.#buildView();
    this.#unsubscribes.push(
      manager.store.subscribe((batch: PatchBatch) => {
        if (batch.reset) return;
        this.#refresh();
      }),
      manager.subscribe(() => this.#refresh()),
    );
  }

  /**
   * Opens `session` as a board. A board that was just created has no records yet; it gets its
   * board record and first page here, and is flushed at once, so a new board is immediately a
   * complete file. The caller owns `session` and closes it if this rejects.
   */
  static async open(
    id: BoardId,
    session: BoardSession,
    options: OpenBoardOptions,
  ): Promise<{ board: OpenBoard; unbindLifecycle: () => void }> {
    const manager = await PersistenceManager.open(session, options);
    return OpenBoard.#start(id, manager, options);
  }

  /** Like `open`, for a caller that holds only the session: the board id is read from its `meta`. */
  static async openSession(
    session: BoardSession,
    options: OpenBoardOptions,
  ): Promise<{ board: OpenBoard; unbindLifecycle: () => void }> {
    const manager = await PersistenceManager.open(session, options);
    return OpenBoard.#start(manager.meta.id, manager, options);
  }

  static async #start(
    id: BoardId,
    manager: PersistenceManager,
    options: OpenBoardOptions,
  ): Promise<{ board: OpenBoard; unbindLifecycle: () => void }> {
    const { store, meta } = manager;
    const records = store.getSnapshot().records;
    let boardRecord = records.find((r) => r.typeName === 'board') as BoardRecord | undefined;
    if (boardRecord === undefined && records.length === 0 && !manager.readOnly) {
      boardRecord = seedBoard(store, id, meta.title, meta.createdAt, options.initialPageTitle);
    } else if (
      boardRecord !== undefined &&
      !manager.readOnly &&
      meta.title !== '' &&
      boardRecord.title !== meta.title
    ) {
      // A rename from the library only touches `meta`; the document follows it.
      store.transact(
        (tx) => {
          tx.update(boardRecord!.id, { title: meta.title });
        },
        { origin: 'system', label: 'syncTitle' },
      );
    }
    const board = new OpenBoard(id, manager, boardRecord?.id ?? null);
    const unbindLifecycle =
      options.lifecycle === undefined
        ? () => undefined
        : flushOnLifecycle(manager, options.lifecycle);
    if (!manager.readOnly) await manager.flush('manual').catch(() => undefined);
    return { board, unbindLifecycle };
  }

  get view(): BoardView {
    return this.#view;
  }

  /** The document. Only the engine writes to it (`store.transact`); the UI goes through commands. */
  get store(): DocStore {
    return this.#manager.store;
  }

  /** The session state saved by an earlier run (`meta.session_state`), or `null`. */
  get savedSessionState(): Uint8Array | null {
    return this.#manager.meta.sessionState;
  }

  /** Saves the device-local session state next to the board; see `PersistenceManager`. */
  saveSessionState(bytes: Uint8Array): Promise<void> {
    return this.#manager.writeSessionState(bytes);
  }

  /** Calls `listener` after the view changes. Returns the unsubscribe function. */
  subscribe(listener: () => void): Unsubscribe {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  dispatch(command: BoardCommand): DispatchResult {
    if (this.#closed) return { ok: false, reason: 'closed' };
    if (command.type === 'page.select') {
      if (!this.#pagesOf().some((page) => page.id === command.pageId)) {
        return { ok: false, reason: 'not-found' };
      }
      if (command.pageId !== this.#current) {
        this.#current = command.pageId;
        this.#manager.flush('page-switch').catch(() => undefined);
        this.#refresh();
      }
      return { ok: true };
    }
    if (this.#manager.readOnly) return { ok: false, reason: 'read-only' };
    const boardId = this.#boardRecordId;
    if (boardId === null) return { ok: false, reason: 'not-found' };
    const store = this.#manager.store;
    switch (command.type) {
      case 'page.add': {
        const title = normalizeTitle(command.title);
        if (title === null) return { ok: false, reason: 'invalid' };
        const pageId = newId('page');
        store.transact(
          (tx) => {
            const board = tx.get<BoardRecord>(boardId);
            if (board === undefined) return;
            tx.put({
              id: pageId,
              typeName: 'page',
              boardId: board.id,
              title,
              background: defaultBackground(),
              defaultPlaneId: null,
            } satisfies PageRecord);
            tx.update<BoardRecord>(boardId, { pageOrder: [...board.pageOrder, pageId] });
          },
          { label: 'page.add' },
        );
        this.#current = pageId;
        this.#manager.flush('page-switch').catch(() => undefined);
        this.#refresh();
        return { ok: true };
      }
      case 'page.rename': {
        const title = normalizeTitle(command.title);
        if (title === null) return { ok: false, reason: 'invalid' };
        if (store.get<PageRecord>(command.pageId) === undefined) {
          return { ok: false, reason: 'not-found' };
        }
        store.transact(
          (tx) => {
            tx.update<PageRecord>(command.pageId, { title });
          },
          { label: 'page.rename' },
        );
        return { ok: true };
      }
    }
  }

  /** Writes pending changes now. */
  flush(): Promise<void> {
    return this.#manager.flush('manual');
  }

  /** Flushes, snapshots, and closes the session. The board accepts no further commands. */
  async close(unbindLifecycle?: () => void): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    unbindLifecycle?.();
    try {
      await this.#manager.close();
    } finally {
      for (const unsubscribe of this.#unsubscribes) unsubscribe();
      this.#unsubscribes.length = 0;
      this.#refresh();
    }
  }

  #pagesOf(): PageSummary[] {
    const store: DocStore = this.#manager.store;
    if (this.#boardRecordId === null) return [];
    const board = store.get<BoardRecord>(this.#boardRecordId);
    if (board === undefined) return [];
    const pages: PageSummary[] = [];
    for (const pageId of board.pageOrder) {
      const page = store.get<PageRecord>(pageId);
      if (page !== undefined) pages.push({ id: page.id, title: page.title });
    }
    return pages;
  }

  #buildView(): BoardView {
    const manager = this.#manager;
    const store = manager.store;
    const board =
      this.#boardRecordId === null ? undefined : store.get<BoardRecord>(this.#boardRecordId);
    const pages = this.#pagesOf();
    if (this.#current !== null && !pages.some((p) => p.id === this.#current)) {
      this.#current = pages[0]?.id ?? null;
    }
    return Object.freeze({
      id: this.id,
      title: board?.title ?? manager.meta.title,
      pages: Object.freeze(pages),
      currentPageId: this.#current,
      readOnly: manager.readOnly,
      readOnlyReason: manager.readOnlyReason,
      save: manager.status,
      loadIssues: manager.report.issues,
      valid: manager.report.board.ok,
    });
  }

  #refresh(): void {
    this.#view = this.#buildView();
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch {
        // A bad listener must not break the board.
      }
    }
  }
}

function seedBoard(
  store: DocStore,
  id: BoardId,
  title: string,
  createdAt: number,
  pageTitle: string,
): BoardRecord {
  const pageId = newId('page');
  const board: BoardRecord = {
    id,
    typeName: 'board',
    title,
    createdAt,
    pageOrder: [pageId],
    settings: { angleMode: 'rad', defaultUnit: 'unit', decimals: 3, exprParserVersion: 1 },
  };
  store.transact(
    (tx) => {
      tx.put(board);
      tx.put({
        id: pageId,
        typeName: 'page',
        boardId: id,
        title: pageTitle,
        background: defaultBackground(),
        defaultPlaneId: null,
      } satisfies PageRecord);
    },
    { origin: 'system', label: 'createBoard' },
  );
  return board;
}
