/**
 * `DocStore`: the single write path for document state (ARCHITECTURE.md section 7).
 */
import {
  SCHEMA_VERSION,
  SchemaTooNewError,
  createIdGenerator,
  scopeOf,
  type IdGenerator,
  type Item,
  type ItemId,
} from '@dvizh/schema';
import { createOpClock, type OpClock } from './clock';
import { deepEqual, ingest, isPlainObject } from './data';
import { Draft, type Edit, type Settled } from './draft';
import type {
  DocRecord,
  HistoryPeek,
  Op,
  PatchBatch,
  ShallowPatch,
  Snapshot,
  Tx,
  TxOptions,
  TxOrigin,
  Unsubscribe,
} from './types';

export interface DocStoreOptions {
  /** Identifies this replica in op stamps. Defaults to `local`. */
  actorId?: string;
  /** Millisecond wall clock for op stamps. Defaults to `Date.now`. */
  now?: () => number;
  /** Source of transaction ids. Defaults to a monotonic ULID generator. */
  newId?: IdGenerator;
  /** Most undo steps kept; the oldest are dropped first. Defaults to 1000. */
  historyLimit?: number;
  /**
   * Receives an error a subscriber threw. A bad subscriber must not undo a committed transaction or
   * starve the other subscribers. The default rethrows the error from a microtask so it is reported
   * as an uncaught error.
   */
  onListenerError?: (error: unknown) => void;
}

interface HistoryEntry {
  readonly label: string | undefined;
  /** Edits that undo the step. They touch distinct records or fields, so order does not matter. */
  readonly inverse: readonly Edit[];
  readonly ids: readonly string[];
}

const DEFAULT_HISTORY_LIMIT = 1000;

function defaultListenerError(error: unknown): void {
  const queue = (globalThis as { queueMicrotask?: (callback: () => void) => void }).queueMicrotask;
  if (queue === undefined) throw error;
  queue(() => {
    throw error;
  });
}

function isThenable(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function idsOf(edits: Iterable<{ readonly id: string }>): string[] {
  const seen = new Set<string>();
  for (const edit of edits) seen.add(edit.id);
  return [...seen];
}

/** Validates and takes ownership of a record passed to `put` or a snapshot. */
function ingestRecord(record: unknown): DocRecord {
  if (!isPlainObject(record)) throw new TypeError('A record must be a plain object');
  const { id, typeName } = record;
  if (typeof id !== 'string' || id === '') throw new TypeError('A record needs a non-empty id');
  if (typeof typeName !== 'string' || scopeOf(typeName) !== 'document') {
    throw new TypeError(`${String(typeName)} is not a document record type`);
  }
  return ingest(record) as DocRecord;
}

class TxImpl implements Tx {
  #open = true;

  constructor(private readonly draft: Draft) {}

  close(): void {
    this.#open = false;
  }

  #live(): Draft {
    if (!this.#open)
      throw new Error('This transaction has ended; writes must happen inside transact');
    return this.draft;
  }

  get<T extends DocRecord>(id: T['id']): T | undefined {
    return this.#live().read(id) as T | undefined;
  }

  put(record: DocRecord): void {
    const rec = ingestRecord(record);
    this.#live().apply({ o: 'put', id: rec.id, rec }, true);
  }

  update<T extends DocRecord>(id: T['id'], patch: ShallowPatch<T>): void {
    this.#live().update(id, patch);
  }

  updateProps<P extends object = Item['props']>(id: ItemId, patch: Partial<P>): void {
    this.#live().updateProps(id, patch);
  }

  remove(id: string): void {
    this.#live().apply({ o: 'remove', id }, true);
  }
}

interface ActiveTx {
  readonly draft: Draft;
  readonly tx: TxImpl;
  readonly origin: TxOrigin;
}

export class DocStore {
  readonly #records = new Map<string, DocRecord>();
  readonly #clock: OpClock;
  readonly #newId: IdGenerator;
  readonly #historyLimit: number;
  readonly #onListenerError: (error: unknown) => void;

  readonly #listeners = new Set<(batch: PatchBatch) => void>();
  readonly #recordListeners = new Map<string, Set<() => void>>();
  readonly #delivery: PatchBatch[] = [];
  #delivering = false;

  #active: ActiveTx | null = null;
  #undo: HistoryEntry[] = [];
  #redo: HistoryEntry[] = [];

  constructor(options: DocStoreOptions = {}) {
    this.#clock = createOpClock(options.actorId ?? 'local', options.now ?? Date.now);
    this.#newId = options.newId ?? createIdGenerator();
    const limit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('historyLimit must be a positive integer');
    }
    this.#historyLimit = limit;
    this.#onListenerError = options.onListenerError ?? defaultListenerError;
  }

  // --- Reading -------------------------------------------------------------------------------

  /** The record with this id, or `undefined`. Inside a transaction it includes the tx's writes. */
  get<T extends DocRecord>(id: T['id']): T | undefined {
    const rec = this.#active === null ? this.#records.get(id) : this.#active.draft.read(id);
    return rec as T | undefined;
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  /** What the next `undo()` would touch, or `undefined` when there is nothing to undo. */
  peekUndo(): HistoryPeek | undefined {
    return peek(this.#undo);
  }

  /** What the next `redo()` would touch, or `undefined` when there is nothing to redo. */
  peekRedo(): HistoryPeek | undefined {
    return peek(this.#redo);
  }

  // --- Writing -------------------------------------------------------------------------------

  /**
   * Runs `fn` as one atomic transaction and returns its result.
   *
   * If `fn` throws, nothing is committed and the error propagates. On success the effective ops
   * are committed together, subscribers receive one `PatchBatch`, and a `user` transaction becomes
   * one undo step. A transaction that changes nothing commits nothing and emits nothing.
   *
   * Calling `transact` inside `fn` joins the running transaction (section 7.2, rule 5): its writes
   * undo together, and if the inner `fn` throws, only the inner writes are rolled back.
   */
  transact<R>(fn: (tx: Tx) => R, opts: TxOptions = {}): R {
    const origin = opts.origin ?? 'user';
    if (origin === 'undo' || origin === 'remote') {
      throw new RangeError(`The ${origin} origin is reserved for the store's own entry points`);
    }

    const active = this.#active;
    if (active !== null) {
      if (opts.origin !== undefined && opts.origin !== active.origin) {
        throw new Error(
          `Cannot join a ${active.origin} transaction with a ${opts.origin} one; run them separately`,
        );
      }
      const point = active.draft.savepoint();
      try {
        return fn(active.tx);
      } catch (error) {
        active.draft.rollback(point);
        throw error;
      }
    }

    const draft = new Draft(this.#records, origin);
    const tx = new TxImpl(draft);
    this.#active = { draft, tx, origin };
    let result: R;
    try {
      result = fn(tx);
      if (isThenable(result)) {
        void Promise.resolve(result).catch(() => undefined);
        throw new TypeError(
          'transact needs a synchronous function; a transaction cannot span awaits',
        );
      }
    } finally {
      tx.close();
      this.#active = null;
    }

    const settled = draft.settle(() => this.#clock.next());
    const batch = this.#commit(draft, settled, origin, opts.label);
    if (batch !== null && origin === 'user') {
      this.#pushHistory(this.#undo, settled, opts.label);
      this.#redo = [];
    }
    if (batch !== null) this.#emit(batch);
    return result;
  }

  /** Reverts the latest undoable step by emitting new forward ops. Does nothing when empty. */
  undo(): void {
    this.#step(this.#undo, this.#redo);
  }

  /** Re-applies the most recently undone step by emitting new forward ops. */
  redo(): void {
    this.#step(this.#redo, this.#undo);
  }

  #step(from: HistoryEntry[], to: HistoryEntry[]): void {
    if (this.#active !== null) throw new Error('undo and redo cannot run inside a transaction');
    const entry = from[from.length - 1];
    if (entry === undefined) return;

    const draft = new Draft(this.#records, 'undo');
    for (const edit of entry.inverse) draft.apply(edit, false);
    const settled = draft.settle(() => this.#clock.next());
    from.pop();
    const batch = this.#commit(draft, settled, 'undo', entry.label);
    if (batch === null) return; // Everything it would revert has already gone.
    this.#pushHistory(to, settled, entry.label);
    this.#emit(batch);
  }

  // --- Snapshots -----------------------------------------------------------------------------

  getSnapshot(): Snapshot {
    this.#assertIdle('getSnapshot');
    const records = [...this.#records.values()].sort(byId);
    return Object.freeze({ schemaVersion: SCHEMA_VERSION, records: Object.freeze(records) });
  }

  /**
   * Replaces the whole document and clears undo history. Subscribers receive one batch of
   * `remove` and `put` ops (flagged `reset`) that turns the old document into the new one. The
   * snapshot is validated first; if it is rejected the store is unchanged.
   */
  loadSnapshot(snapshot: Snapshot): void {
    this.#assertIdle('loadSnapshot');
    if (typeof snapshot !== 'object' || snapshot === null) {
      throw new TypeError('A snapshot must be an object');
    }
    const { schemaVersion, records } = snapshot as Partial<Snapshot>;
    if (
      typeof schemaVersion !== 'number' ||
      !Number.isInteger(schemaVersion) ||
      schemaVersion < 0
    ) {
      throw new TypeError('A snapshot needs an integer schemaVersion');
    }
    if (schemaVersion > SCHEMA_VERSION) throw new SchemaTooNewError(schemaVersion, SCHEMA_VERSION);
    if (schemaVersion < SCHEMA_VERSION) {
      throw new RangeError(
        `Snapshot schema version ${schemaVersion} is older than ${SCHEMA_VERSION}; migrate it first`,
      );
    }
    if (!Array.isArray(records)) throw new TypeError('A snapshot needs a records array');

    const next = new Map<string, DocRecord>();
    for (const raw of records as unknown[]) {
      const rec = ingestRecord(raw);
      if (next.has(rec.id)) throw new RangeError(`Snapshot contains ${rec.id} twice`);
      next.set(rec.id, rec);
    }

    const ops: Op[] = [];
    for (const id of this.#records.keys()) {
      if (!next.has(id)) ops.push(Object.freeze({ o: 'remove', id, hlc: this.#clock.next() }));
    }
    for (const [id, rec] of next) {
      const old = this.#records.get(id);
      if (old === undefined || !deepEqual(old, rec)) {
        ops.push(Object.freeze({ o: 'put', id, rec, hlc: this.#clock.next() }));
      }
    }

    this.#records.clear();
    for (const [id, rec] of next) this.#records.set(id, rec);
    this.#undo = [];
    this.#redo = [];
    if (ops.length === 0) return;
    this.#emit(
      Object.freeze({
        txId: this.#newId('tx'),
        origin: 'system',
        label: 'loadSnapshot',
        ops: Object.freeze(ops),
        ids: Object.freeze(idsOf(ops)),
        reset: true,
      }),
    );
  }

  // --- Subscribing ---------------------------------------------------------------------------

  /** Called once per committed transaction, in commit order, after the state is updated. */
  subscribe(listener: (batch: PatchBatch) => void): Unsubscribe {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Called once per committed transaction that touched record `id` (changed, added or removed). */
  subscribeRecord(id: string, listener: () => void): Unsubscribe {
    let set = this.#recordListeners.get(id);
    if (set === undefined) {
      set = new Set();
      this.#recordListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = this.#recordListeners.get(id);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.#recordListeners.delete(id);
    };
  }

  // --- Internals -----------------------------------------------------------------------------

  #assertIdle(what: string): void {
    if (this.#active !== null) throw new Error(`${what} cannot run inside a transaction`);
  }

  /** Folds a settled draft into committed state. Returns the batch to deliver, or null if nothing changed. */
  #commit(
    draft: Draft,
    settled: Settled,
    origin: TxOrigin,
    label: string | undefined,
  ): PatchBatch | null {
    if (settled.ops.length === 0) return null;
    for (const [id, rec] of draft.overlay) {
      if (rec === null) this.#records.delete(id);
      else this.#records.set(id, rec);
    }
    return Object.freeze({
      txId: this.#newId('tx'),
      origin,
      label,
      ops: Object.freeze([...settled.ops]),
      ids: Object.freeze(idsOf(settled.ops)),
      reset: false,
    });
  }

  #pushHistory(stack: HistoryEntry[], settled: Settled, label: string | undefined): void {
    stack.push({ label, inverse: settled.inverse, ids: idsOf(settled.inverse) });
    if (stack.length > this.#historyLimit) stack.splice(0, stack.length - this.#historyLimit);
  }

  /**
   * Delivers batches strictly in commit order. A subscriber that writes during delivery commits
   * immediately, but its batch waits until every subscriber has seen the current one.
   */
  #emit(batch: PatchBatch): void {
    this.#delivery.push(batch);
    if (this.#delivering) return;
    this.#delivering = true;
    try {
      for (let next = this.#delivery.shift(); next !== undefined; next = this.#delivery.shift()) {
        this.#deliver(next);
      }
    } finally {
      this.#delivering = false;
    }
  }

  #deliver(batch: PatchBatch): void {
    for (const listener of [...this.#listeners]) {
      if (!this.#listeners.has(listener)) continue;
      this.#call(() => listener(batch));
    }
    for (const id of batch.ids) {
      const set = this.#recordListeners.get(id);
      if (set === undefined) continue;
      for (const listener of [...set]) {
        if (!set.has(listener)) continue;
        this.#call(listener);
      }
    }
  }

  #call(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.#onListenerError(error);
    }
  }
}

function peek(stack: readonly HistoryEntry[]): HistoryPeek | undefined {
  const entry = stack[stack.length - 1];
  return entry === undefined ? undefined : { label: entry.label, ids: entry.ids };
}

function byId(a: DocRecord, b: DocRecord): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
