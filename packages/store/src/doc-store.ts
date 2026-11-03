/**
 * `DocStore`: the single write path for document state (ARCHITECTURE.md section 7).
 */
import {
  SCHEMA_VERSION,
  SchemaTooNewError,
  createIdGenerator,
  createSchemaRegistry,
  type IdGenerator,
  type Item,
  type ItemId,
  type SchemaRegistry,
} from '@dvizh/schema';
import { HlcClock } from './clock';
import { deepEqual } from './data';
import { Draft, type Edit, type Settled } from './draft';
import { readViewState } from './fields';
import { RecordIndexes, type IndexedQueries } from './indexes';
import { ingestRecord, normalizeOp } from './ops';
import { assertRecordValid, validateBoard, type BoardIssue, type BoardReport } from './validate';
import type {
  DocRecord,
  HistoryPeek,
  Hlc,
  MarkId,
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
  /**
   * Identifies this replica in op stamps. Defaults to `local`. A real board generates one id when
   * the file is created, stores it in `meta`, and passes the same id on every open.
   */
  actorId?: string;
  /** Millisecond wall clock for op stamps. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * The newest stamp already in the persisted log. Seeds the clock so a restart with a slow or
   * regressed wall clock still stamps above it.
   */
  lastHlc?: Hlc;
  /** How far ahead of the local clock a remote stamp may be before it is ignored. Default 24 h. */
  maxClockDriftMs?: number;
  /**
   * Dev-mode check: validate every record a transaction writes against its schema and refuse the
   * transaction on a violation. Costly, so it defaults to off; the composition root passes
   * `import.meta.env.DEV`, which keeps it out of production.
   */
  validate?: boolean;
  /** Schemas for `validate` and `validateBoard`. Defaults to the built-in item types and nodes. */
  registry?: SchemaRegistry;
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

/** An interaction group opened by `mark` and not yet closed. */
interface OpenMark {
  readonly label: string;
  /** Length of the undo stack when the mark was set. History does not trim while a mark is open. */
  readonly depth: number;
  /** The redo stack at that moment, restored if the interaction is cancelled. */
  readonly redo: HistoryEntry[];
}

function toEdit(op: Op): Edit {
  switch (op.o) {
    case 'put':
      return { o: 'put', id: op.id, rec: op.rec };
    case 'set':
      return { o: 'set', id: op.id, path: op.path, val: op.val };
    case 'remove':
      return { o: 'remove', id: op.id };
  }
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
  readonly #indexes = new RecordIndexes();
  /**
   * The latest view state written by a `view`-origin transaction for each
   * plane or scene id. Undo and redo use it when they bring a record back, so history cannot
   * resurrect a stale view (ADR-021).
   */
  readonly #lastView = new Map<string, unknown>();
  readonly #clock: HlcClock;
  readonly #newId: IdGenerator;
  readonly #historyLimit: number;
  readonly #onListenerError: (error: unknown) => void;
  readonly #validate: boolean;
  readonly #registryOption: SchemaRegistry | undefined;
  #registry: SchemaRegistry | undefined;

  readonly #listeners = new Set<(batch: PatchBatch) => void>();
  readonly #recordListeners = new Map<string, Set<() => void>>();
  readonly #delivery: PatchBatch[] = [];
  #delivering = false;

  #active: ActiveTx | null = null;
  #undo: HistoryEntry[] = [];
  #redo: HistoryEntry[] = [];
  readonly #marks = new Map<MarkId, OpenMark>();
  #markSeq = 0;

  /**
   * Lookups kept up to date incrementally (itemsByPage, childrenOf, nodesByPage, nodesByHost,
   * cellsByPage). They read committed records: inside `transact`, use `tx.get` to see its writes.
   */
  readonly query: IndexedQueries;

  constructor(options: DocStoreOptions = {}) {
    this.#clock = new HlcClock({
      actorId: options.actorId ?? 'local',
      now: options.now ?? Date.now,
      ...(options.lastHlc === undefined ? {} : { after: options.lastHlc }),
      ...(options.maxClockDriftMs === undefined ? {} : { maxDriftMs: options.maxClockDriftMs }),
    });
    this.#newId = options.newId ?? createIdGenerator();
    const limit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('historyLimit must be a positive integer');
    }
    this.#historyLimit = limit;
    this.#onListenerError = options.onListenerError ?? defaultListenerError;
    this.#validate = options.validate ?? false;
    this.#registryOption = options.registry;
    const indexes = this.#indexes;
    this.query = Object.freeze({
      itemsByPage: (pageId: string) => indexes.itemsByPage(pageId),
      childrenOf: (parentId: string) => indexes.childrenOf(parentId),
      nodesByPage: (pageId: string) => indexes.nodesByPage(pageId),
      nodesByHost: (hostId: string) => indexes.nodesByHost(hostId),
      cellsByPage: (pageId: string) => indexes.cellsByPage(pageId),
    });
  }

  // --- Reading -------------------------------------------------------------------------------

  /** This replica's actor id: the tail of every stamp it issues. */
  get actorId(): string {
    return this.#clock.actorId;
  }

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
      if (this.#validate) this.#validateDraft(draft);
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

  // --- Interaction grouping (section 7.3) ----------------------------------------------------

  /**
   * Starts an interaction group, such as a drag. Transactions committed from now on take effect
   * immediately (subscribers and storage see every frame) and stay individual steps until the
   * group is closed with `squashToMark` or `bailToMark`.
   *
   * Marks nest: closing a mark also closes the marks opened after it. While any mark is open,
   * `undo` and `redo` throw, and the history limit is not enforced.
   */
  mark(label: string): MarkId {
    this.#assertIdle('mark');
    const id = `mark:${++this.#markSeq}` as MarkId;
    this.#marks.set(id, { label, depth: this.#undo.length, redo: this.#redo });
    return id;
  }

  /**
   * Ends the interaction: every undo step recorded since the mark becomes one step, labelled with
   * the mark's label. The step undoes the net change per record and field, so a 100-frame drag
   * undoes with one batch holding one op per field it moved. A group that changed nothing, or
   * returned to where it started, leaves no step at all. Throws `RangeError` for a mark that is
   * unknown or already closed.
   */
  squashToMark(id: MarkId): void {
    const mark = this.#closeMark(id);
    const group = this.#undo.splice(mark.depth);
    if (group.length > 0) {
      const inverse = this.#composeInverse(group).map(toEdit);
      if (inverse.length > 0) {
        this.#undo.push({ label: mark.label, inverse, ids: idsOf(inverse) });
      }
    }
    this.#trimIfIdle();
  }

  /**
   * Cancels the interaction (Escape): the document returns to the state it had at the mark. The
   * revert is emitted as new forward ops with the `undo` origin, so subscribers and storage follow
   * along, and it leaves no undo step; redo is restored to what it was. Changes made by other
   * origins in the meantime (view state, remote edits) stay. Throws `RangeError` for a mark that is
   * unknown or already closed.
   */
  bailToMark(id: MarkId): void {
    const mark = this.#closeMark(id);
    const group = this.#undo.splice(mark.depth);
    this.#redo = mark.redo;
    this.#trimIfIdle();
    if (group.length === 0) return;

    const draft = this.#revert(group);
    draft.restoreViews(this.#lastView);
    const settled = draft.settle(() => this.#clock.next());
    const batch = this.#commit(draft, settled, 'undo', mark.label);
    if (batch !== null) this.#emit(batch);
  }

  /** Validates a mark id and closes it together with every mark opened after it. */
  #closeMark(id: MarkId): OpenMark {
    this.#assertIdle('squashToMark and bailToMark');
    const mark = this.#marks.get(id);
    if (mark === undefined) throw new RangeError(`Unknown or already closed mark: ${String(id)}`);
    let found = false;
    for (const key of [...this.#marks.keys()]) {
      if (key === id) found = true;
      if (found) this.#marks.delete(key);
    }
    return mark;
  }

  /** A draft with the inverse of `group` applied, latest step first. */
  #revert(group: readonly HistoryEntry[]): Draft {
    const draft = new Draft(this.#records, 'undo');
    for (let i = group.length - 1; i >= 0; i--) {
      for (const edit of (group[i] as HistoryEntry).inverse) draft.apply(edit, false);
    }
    return draft;
  }

  /** The net ops that turn the current records into those before `group`, without stamping. */
  #composeInverse(group: readonly HistoryEntry[]): readonly Op[] {
    return this.#revert(group).settle(() => '').ops;
  }

  #step(from: HistoryEntry[], to: HistoryEntry[]): void {
    if (this.#active !== null) throw new Error('undo and redo cannot run inside a transaction');
    if (this.#marks.size > 0) {
      throw new Error('undo and redo cannot run while an interaction is open; close it first');
    }
    const entry = from[from.length - 1];
    if (entry === undefined) return;

    const draft = new Draft(this.#records, 'undo');
    for (const edit of entry.inverse) draft.apply(edit, false);
    draft.restoreViews(this.#lastView);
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
    this.#indexes.clear();
    this.#lastView.clear();
    for (const [id, rec] of next) {
      this.#records.set(id, rec);
      this.#indexes.update(id, undefined, rec);
    }
    this.#undo = [];
    this.#redo = [];
    this.#marks.clear();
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

  // --- Remote changes ------------------------------------------------------------------------

  /**
   * Applies ops that another replica produced (the Phase 2 sync entry point). They bypass the undo
   * history, keep their own stamps, and reach subscribers as one batch with the `remote` origin.
   *
   * Only the ops that change something are applied and delivered: a `set` on a missing record, a
   * `remove` of a missing record, and a `put` or `set` that restates the current value are skipped.
   * The batch is all-or-nothing: if any op is malformed it throws before touching the document.
   * Stamps are absorbed into this replica's clock so its next local op orders after them. Merge
   * rules for concurrent edits are not applied here; ops are applied in the order given.
   */
  applyRemote(ops: readonly Op[]): void {
    this.#assertIdle('applyRemote');
    if (!Array.isArray(ops)) throw new TypeError('applyRemote needs an array of ops');
    const normalized = (ops as readonly unknown[]).map(normalizeOp);

    const draft = new Draft(this.#records, 'remote');
    const effective: Op[] = [];
    for (const op of normalized) {
      const before = draft.read(op.id);
      if (op.o === 'put') {
        if (before !== undefined && deepEqual(before, op.rec)) continue;
        draft.apply({ o: 'put', id: op.id, rec: op.rec }, false);
      } else {
        draft.apply(toEdit(op), false);
        if (draft.read(op.id) === before) continue;
      }
      effective.push(op);
    }
    for (const op of normalized) this.#clock.receive(op.hlc);
    if (effective.length === 0) return;

    this.#fold(draft, false);
    this.#emit(
      Object.freeze({
        txId: this.#newId('tx'),
        origin: 'remote',
        label: undefined,
        ops: Object.freeze(effective),
        ids: Object.freeze(idsOf(effective)),
        reset: false,
      }),
    );
  }

  // --- Validation ----------------------------------------------------------------------------

  /**
   * Checks the committed document (section 7.4) and never throws. Reports bad records and
   * dangling references. With `repair: true` it also applies the fixes that have a single correct
   * answer, in one `system` transaction that is not undoable; if that transaction fails, the
   * report carries a `repair-failed` error and the document is unchanged.
   */
  validateBoard(options: { repair?: boolean } = {}): BoardReport {
    this.#registry ??= this.#registryOption ?? createSchemaRegistry();
    const report = validateBoard(this.#records.values(), { registry: this.#registry });
    if (options.repair !== true || report.repairs.length === 0) return report;

    try {
      this.transact(
        (tx) => {
          for (const fix of report.repairs) {
            tx.update(
              fix.id as DocRecord['id'],
              { [fix.field]: fix.val } as ShallowPatch<DocRecord>,
            );
          }
        },
        { origin: 'system', label: 'validateBoard' },
      );
    } catch (error) {
      const failed: BoardIssue = {
        code: 'repair-failed',
        severity: 'error',
        recordId: '',
        detail: error instanceof Error ? error.message : String(error),
      };
      const issues = Object.freeze([...report.issues, failed]);
      return Object.freeze({ ...report, ok: false, issues });
    }
    // `issues` stays what was found; `ok` reflects the document as it is now, after the repair.
    const now = validateBoard(this.#records.values(), { registry: this.#registry });
    return Object.freeze({
      ...report,
      ok: now.ok,
      repaired: Object.freeze(report.repairs.flatMap((r) => [...r.issues])),
    });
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
    this.#fold(draft, origin === 'view');
    return Object.freeze({
      txId: this.#newId('tx'),
      origin,
      label,
      ops: Object.freeze([...settled.ops]),
      ids: Object.freeze(idsOf(settled.ops)),
      reset: false,
    });
  }

  /** Writes a draft's records into committed state and keeps the indexes in step. */
  #fold(draft: Draft, noteViews: boolean): void {
    for (const [id, rec] of draft.overlay) {
      const old = this.#records.get(id);
      if (rec === null) this.#records.delete(id);
      else this.#records.set(id, rec);
      this.#indexes.update(id, old, rec ?? undefined);
      if (noteViews && rec !== null) this.#noteView(id, rec);
    }
  }

  #noteView(id: string, rec: DocRecord): void {
    const view = readViewState(rec);
    if (view !== undefined) this.#lastView.set(id, view);
  }

  #pushHistory(stack: HistoryEntry[], settled: Settled, label: string | undefined): void {
    stack.push({ label, inverse: settled.inverse, ids: idsOf(settled.inverse) });
    // An open interaction needs every step back to its mark, so trimming waits for it to close.
    if (this.#marks.size === 0) this.#trim(stack);
  }

  /** Trims the undo stack, unless an outer interaction is still open and needs its depth intact. */
  #trimIfIdle(): void {
    if (this.#marks.size === 0) this.#trim(this.#undo);
  }

  #trim(stack: HistoryEntry[]): void {
    if (stack.length > this.#historyLimit) stack.splice(0, stack.length - this.#historyLimit);
  }

  /** Dev mode: refuses a transaction whose written records violate their schemas. */
  #validateDraft(draft: Draft): void {
    this.#registry ??= this.#registryOption ?? createSchemaRegistry();
    for (const [id, rec] of draft.overlay) {
      if (rec !== null && rec !== this.#records.get(id)) assertRecordValid(rec, this.#registry);
    }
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
