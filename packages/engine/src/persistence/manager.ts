/**
 * `PersistenceManager`: moves a `DocStore` to and from a `BoardSession` (ARCHITECTURE.md 15.2).
 *
 * Loading reads the snapshot, replays the ops after it, migrates, and validates. While the board
 * is open, committed batches are coalesced by a `PersistenceQueue` and appended at most 300 ms
 * after the first unwritten change, and also on blur, page switch and close. A snapshot is written
 * at close and whenever more than 5,000 ops have piled up since the last one.
 *
 * Writes are strictly one at a time. While one is in flight, new changes keep coalescing in the
 * queue and the next write takes everything at once, so a slow disk costs freshness, never memory
 * growth proportional to the edit rate, and the op log's order is the commit order.
 *
 * A snapshot is taken in the same synchronous step that drains the queue. At that instant the
 * document equals "persisted log plus the drained envelopes", so `writeSnapshot(lastSeq, ...)`
 * issued right after `appendOps` is exactly consistent, however much the document changes while
 * the writes are in flight.
 */
import {
  MigrationError,
  SCHEMA_VERSION,
  SchemaTooNewError,
  migrate,
  type Migration,
  type RawRecord,
} from '@dvizh/schema';
import type { BoardMeta, BoardSession, BoardState, OpBatchEnvelope } from '@dvizh/platform';
import {
  DocStore,
  PersistenceQueue,
  compareHlc,
  createActorId,
  decodeOps,
  decodeRecords,
  encodeOps,
  encodeRecords,
  type DocRecord,
  type Op,
  type OpEnvelope,
  type Unsubscribe,
} from '@dvizh/store';
import { BoardLoadError } from './errors';
import { replayRaw } from './replay';
import type {
  FlushReason,
  LoadIssue,
  LoadReport,
  PersistenceOptions,
  PersistenceState,
  PersistenceStatus,
  ReadOnlyReason,
} from './types';

const DEFAULT_FLUSH_DELAY_MS = 300;
const DEFAULT_COMPACT_AFTER_OPS = 5_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 10_000;

const encoder = new TextEncoder();

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** What `loadState` yields once decoded, migrated and ready to hand to a store. */
interface Prepared {
  readonly readOnlyReason: ReadOnlyReason | null;
  readonly records: readonly unknown[];
  /** Op batches to apply on top of `records`; empty when they were folded in before migrating. */
  readonly batches: readonly (readonly Op[])[];
  readonly lastHlc: string | undefined;
  readonly migrated: boolean;
  /** Ops after the snapshot, whether or not they could be applied. */
  readonly opCount: number;
  readonly batchCount: number;
  readonly issues: LoadIssue[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function prepare(state: BoardState, migrations: readonly Migration[] | undefined): Prepared {
  const { meta } = state;
  const issues: LoadIssue[] = [];
  const dataVersion =
    state.snapshot === null
      ? meta.schemaVersion
      : (meta.snapshotSchemaVersion ?? meta.schemaVersion);
  const newer = meta.schemaVersion > SCHEMA_VERSION || dataVersion > SCHEMA_VERSION;

  // Decode every op batch first; one bad row is skipped, not fatal.
  const batches: Op[][] = [];
  let opCount = 0;
  let lastHlc: string | undefined;
  state.ops.forEach((bytes, index) => {
    try {
      const ops = decodeOps(bytes);
      batches.push(ops);
      opCount += ops.length;
      for (const op of ops) {
        if (lastHlc === undefined || compareHlc(op.hlc, lastHlc) > 0) lastHlc = op.hlc;
      }
    } catch (error) {
      issues.push({
        kind: 'op-batch-skipped',
        message: `Op batch ${index + 1} of ${state.ops.length} is unreadable: ${describe(error)}`,
      });
    }
  });

  if (newer) {
    let records: readonly unknown[] = [];
    if (state.snapshot !== null) {
      try {
        records = decodeRecords(state.snapshot);
      } catch (error) {
        issues.push({
          kind: 'newer-schema-unreadable',
          message: `The snapshot of a newer schema could not be read: ${describe(error)}`,
        });
      }
    }
    return {
      readOnlyReason: 'schema-too-new',
      records,
      batches,
      lastHlc,
      migrated: false,
      opCount,
      batchCount: batches.length,
      issues,
    };
  }

  let records: DocRecord[];
  try {
    records = state.snapshot === null ? [] : decodeRecords(state.snapshot);
  } catch (error) {
    throw new BoardLoadError('snapshot-unreadable', 'The board snapshot could not be read.', {
      cause: error,
    });
  }

  if (dataVersion === SCHEMA_VERSION) {
    return {
      readOnlyReason: null,
      records,
      batches,
      lastHlc,
      migrated: false,
      opCount,
      batchCount: batches.length,
      issues,
    };
  }

  // Older data: ops were written under the snapshot's version, so fold them in first and migrate
  // the result (section 15.3).
  try {
    const folded = replayRaw(records as unknown as RawRecord[], batches);
    const result = migrate(folded, dataVersion, migrations === undefined ? {} : { migrations });
    return {
      readOnlyReason: null,
      records: result.records,
      batches: [],
      lastHlc,
      migrated: true,
      opCount,
      batchCount: batches.length,
      issues,
    };
  } catch (error) {
    if (error instanceof SchemaTooNewError) throw error;
    throw new BoardLoadError(
      'migration-failed',
      error instanceof MigrationError ? error.message : 'The board could not be migrated.',
      { cause: error },
    );
  }
}

export class PersistenceManager {
  /** The document. Edit it with `store.transact`; the manager persists what commits. */
  readonly store: DocStore;
  /** Container facts as loaded. */
  readonly meta: BoardMeta;
  readonly readOnly: boolean;
  readonly readOnlyReason: ReadOnlyReason | null;
  readonly report: LoadReport;

  readonly #session: BoardSession;
  readonly #now: () => number;
  readonly #flushDelay: number;
  readonly #compactAfter: number;
  readonly #retryBase: number;
  readonly #retryMax: number;
  readonly #queue: PersistenceQueue;
  readonly #unattach: Unsubscribe | null;
  readonly #onFlush: ((reason: FlushReason) => void) | undefined;
  readonly #listeners = new Set<(status: PersistenceStatus) => void>();

  /** Envelopes whose write failed; they go out again, ahead of newer ones. */
  #retry: OpEnvelope[] = [];
  #lastSeq: number;
  #opsSinceSnapshot: number;
  /** Serialises writes; each drain waits for the previous one. */
  #chain: Promise<unknown> = Promise.resolve();
  #inFlight = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #failures = 0;
  #state: PersistenceState;
  #error: Error | null = null;
  #lastSavedAt: number | null = null;
  #closing: Promise<void> | null = null;
  #status: PersistenceStatus;

  private constructor(
    session: BoardSession,
    store: DocStore,
    meta: BoardMeta,
    loaded: {
      readonly readOnlyReason: ReadOnlyReason | null;
      readonly lastSeq: number;
      readonly opsSinceSnapshot: number;
      readonly issues: readonly LoadIssue[];
      readonly migrated: boolean;
      readonly replayedBatches: number;
    },
    options: PersistenceOptions,
  ) {
    this.#session = session;
    this.store = store;
    this.meta = meta;
    this.readOnlyReason = loaded.readOnlyReason;
    this.readOnly = loaded.readOnlyReason !== null;
    this.#now = options.now ?? Date.now;
    this.#flushDelay = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
    this.#compactAfter = options.compactAfterOps ?? DEFAULT_COMPACT_AFTER_OPS;
    this.#retryBase = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.#retryMax = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
    this.#onFlush = options.onFlush;
    this.#lastSeq = loaded.lastSeq;
    this.#opsSinceSnapshot = loaded.opsSinceSnapshot;
    this.#queue = new PersistenceQueue({
      actor: store.actorId,
      now: this.#now,
      onPending: () => this.#onPending(),
    });
    this.#state = this.readOnly ? 'read-only' : 'saved';
    this.#status = this.#makeStatus();
    // A read-only board never logs anything, so it never listens.
    this.#unattach = this.readOnly ? null : this.#queue.attach(store);
    // Repairs go through the store like any change, so the queue (attached above) logs them.
    const board = store.validateBoard({ repair: !this.readOnly });
    this.report = Object.freeze({
      issues: Object.freeze([...loaded.issues]),
      board,
      migrated: loaded.migrated,
      replayedBatches: loaded.replayedBatches,
    });
  }

  /**
   * Loads a board: snapshot, then the ops after it, then migrations and validation.
   *
   * The caller owns `session` and must close it if this rejects. Rejects with `BoardLoadError`
   * when the snapshot is unreadable or a migration fails. A board from a newer schema opens
   * read-only (`readOnly`); damaged op batches are skipped and listed in `report.issues`.
   */
  static async open(
    session: BoardSession,
    options: PersistenceOptions = {},
  ): Promise<PersistenceManager> {
    const state = await session.loadState();
    const prepared = prepare(state, options.migrations);
    const readOnly = prepared.readOnlyReason !== null;

    let actorId = state.meta.actorId;
    if (actorId === '') {
      actorId = createActorId();
      if (!readOnly) await session.setMeta('actor_id', encoder.encode(actorId));
    }

    const store = new DocStore({
      actorId,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(prepared.lastHlc === undefined ? {} : { lastHlc: prepared.lastHlc }),
      ...(options.validate === undefined ? {} : { validate: options.validate }),
    });
    const issues = prepared.issues;
    try {
      store.loadSnapshot({
        schemaVersion: SCHEMA_VERSION,
        records: prepared.records as DocRecord[],
      });
    } catch (error) {
      if (!readOnly) {
        throw new BoardLoadError('snapshot-rejected', 'The board snapshot was rejected.', {
          cause: error,
        });
      }
      issues.push({
        kind: 'record-rejected',
        message: `A snapshot of a newer schema was rejected: ${describe(error)}`,
      });
    }
    prepared.batches.forEach((batch, index) => {
      try {
        store.applyRemote(batch);
      } catch (error) {
        issues.push({
          kind: 'op-batch-skipped',
          message: `Op batch ${index + 1} could not be applied: ${describe(error)}`,
        });
      }
    });

    let opsSinceSnapshot = prepared.opCount;
    if (prepared.migrated && !readOnly) {
      try {
        await options.beforeMigratedWrite?.();
        // The snapshot is stamped with `meta.schema_version`, so bump that first.
        await session.setMeta('schema_version', encoder.encode(String(SCHEMA_VERSION)));
        await session.writeSnapshot(state.meta.lastSeq, encodeRecords(store.getSnapshot().records));
      } catch (error) {
        throw new BoardLoadError(
          'migration-write-failed',
          'The migrated board could not be saved.',
          { cause: error },
        );
      }
      opsSinceSnapshot = 0;
    }

    return new PersistenceManager(
      session,
      store,
      state.meta,
      {
        readOnlyReason: prepared.readOnlyReason,
        lastSeq: state.meta.lastSeq,
        opsSinceSnapshot,
        issues,
        migrated: prepared.migrated,
        replayedBatches: prepared.batchCount,
      },
      options,
    );
  }

  // --- Status --------------------------------------------------------------------------------

  get status(): PersistenceStatus {
    return this.#status;
  }

  /** Calls `listener` whenever the status changes. Returns the unsubscribe function. */
  subscribe(listener: (status: PersistenceStatus) => void): Unsubscribe {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // --- Writing -------------------------------------------------------------------------------

  /**
   * Writes everything committed so far and resolves when it is on disk. Call on blur and page
   * switch; the 300 ms timer calls it for you. Rejects if the write fails (the changes are kept
   * and retried later). Does nothing for a read-only or closed board.
   */
  flush(reason: FlushReason = 'manual'): Promise<void> {
    this.#onFlush?.(reason);
    if (this.readOnly || this.#closing !== null) return this.#closing ?? Promise.resolve();
    this.#clearTimer();
    return this.#drain(false);
  }

  /**
   * Writes the device-local session state into `meta` (section 8: the session tier is saved to
   * board `meta`). It is not part of the document: no op, no undo step, not synced. The write is
   * queued behind any document write in flight, so the session is never closed under it. Does
   * nothing for a read-only or closing board.
   */
  writeSessionState(bytes: Uint8Array): Promise<void> {
    if (this.readOnly || this.#closing !== null) return Promise.resolve();
    const run = this.#chain.then(() => this.#session.setMeta('session_state', bytes));
    this.#chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Flushes, writes a final snapshot if anything changed since the last one, and closes the
   * session. Edits made after this call are not saved. Rejects with the first failure, but the
   * session is closed regardless.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#clearTimer();
    this.#clearRetryTimer();
    // Stop listening first: whatever is queued now is the final state to write.
    this.#unattach?.();
    let failure: unknown;
    if (!this.readOnly) {
      try {
        await this.#drain(true);
      } catch (error) {
        failure = error;
      }
    }
    this.#setState('closed');
    try {
      await this.#session.close();
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) throw asError(failure);
  }

  #onPending(): void {
    if (this.#timer === null && this.#closing === null) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.#background('timer');
      }, this.#flushDelay);
    }
    if (this.#error === null) this.#setState(this.#inFlight > 0 ? 'saving' : 'dirty');
    else this.#setState('error');
  }

  /** A flush nobody awaits: failures land in the status and are retried. */
  #background(reason: FlushReason): void {
    this.flush(reason).catch(() => undefined);
  }

  #drain(closing: boolean): Promise<void> {
    const run = this.#chain.then(() => this.#drainOnce(closing));
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #drainOnce(closing: boolean): Promise<void> {
    const envelopes = [...this.#retry, ...this.#queue.flush()];
    this.#retry = [];
    const opCount = envelopes.reduce((sum, envelope) => sum + envelope.ops.length, 0);
    const compact =
      this.#opsSinceSnapshot + opCount > this.#compactAfter ||
      (closing && this.#opsSinceSnapshot + opCount > 0);
    if (envelopes.length === 0 && !compact) {
      this.#settle();
      return;
    }

    // Synchronous with the drain above: see the module comment.
    let snapshot: Uint8Array | null = null;
    let rows: OpBatchEnvelope[];
    try {
      if (compact) snapshot = encodeRecords(this.store.getSnapshot().records);
      rows = envelopes.map((envelope) => ({
        txId: envelope.txId,
        actor: envelope.actor,
        hlc: envelope.hlc,
        ts: envelope.ts,
        data: encodeOps(envelope.ops),
      }));
    } catch (error) {
      this.#retry = envelopes;
      throw this.#fail(error);
    }

    this.#inFlight += 1;
    this.#setState('saving');
    try {
      if (rows.length > 0) {
        try {
          await this.#session.appendOps(rows);
        } catch (error) {
          this.#retry = envelopes;
          throw error;
        }
        this.#lastSeq += rows.length;
        this.#opsSinceSnapshot += opCount;
      }
      if (snapshot !== null) {
        await this.#session.writeSnapshot(this.#lastSeq, snapshot);
        this.#opsSinceSnapshot = 0;
      }
    } catch (error) {
      this.#inFlight -= 1;
      throw this.#fail(error);
    }
    this.#inFlight -= 1;
    this.#failures = 0;
    this.#error = null;
    this.#lastSavedAt = this.#now();
    this.#settle();
  }

  #fail(error: unknown): Error {
    const failure = asError(error);
    this.#error = failure;
    this.#failures += 1;
    this.#setState('error');
    this.#scheduleRetry();
    return failure;
  }

  #scheduleRetry(): void {
    if (this.#retryTimer !== null || this.#closing !== null) return;
    const delay = Math.min(this.#retryBase * 2 ** (this.#failures - 1), this.#retryMax);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      this.#background('retry');
    }, delay);
  }

  /** After a successful drain: saved, unless more changes arrived meanwhile. */
  #settle(): void {
    this.#clearRetryTimer();
    this.#setState(this.#queue.size > 0 || this.#retry.length > 0 ? 'dirty' : 'saved');
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #clearRetryTimer(): void {
    if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  #pendingOps(): number {
    return this.#queue.size + this.#retry.reduce((sum, e) => sum + e.ops.length, 0);
  }

  #makeStatus(): PersistenceStatus {
    return Object.freeze({
      state: this.#state,
      pendingOps: this.#pendingOps(),
      error: this.#error,
      lastSavedAt: this.#lastSavedAt,
    });
  }

  #setState(state: PersistenceState): void {
    this.#state = state;
    const next = this.#makeStatus();
    const prev = this.#status;
    if (
      prev.state === next.state &&
      prev.pendingOps === next.pendingOps &&
      prev.error === next.error &&
      prev.lastSavedAt === next.lastSavedAt
    ) {
      return;
    }
    this.#status = next;
    for (const listener of [...this.#listeners]) {
      try {
        listener(next);
      } catch {
        // A bad listener must not break persistence.
      }
    }
  }
}
