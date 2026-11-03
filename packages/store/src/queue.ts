/**
 * The persistence queue: collects committed batches and hands them to storage as envelopes
 * (ARCHITECTURE.md sections 7.3 and 15.2).
 *
 * A drag writes the same field dozens of times a second, but storage needs only the latest value.
 * The queue therefore coalesces by `(record, field)`: while ops wait for a flush, a newer `set` of
 * the same field replaces the older one, and a `put` or `remove` replaces everything pending for
 * that record. Each envelope keeps the `txId` of the transaction that wrote its ops; an envelope
 * whose ops were all superseded disappears. Callers write one `flush()` result in one storage
 * transaction, so coalescing never exposes a state that no sequence of commits produced.
 *
 * Replay of the flushed ops over the persisted state reaches the same document as replay of every
 * unflushed op would. A `remove` is kept even when it cancels a pending `put`: the record may exist
 * in storage already, and removing a missing record is a no-op.
 *
 * Scheduling (the 300 ms timer, flush on blur, page switch and close) belongs to the caller;
 * `onPending` tells it when the queue goes from empty to non-empty.
 */
import { assertActorId } from './clock';
import type { Hlc, Op, PatchBatch, Unsubscribe } from './types';

/** One transaction's surviving ops, ready to become an `oplog` row. */
export interface OpEnvelope {
  readonly txId: string;
  readonly actor: string;
  /** The newest stamp among the transaction's ops. */
  readonly hlc: Hlc;
  /** Wall-clock milliseconds when the transaction reached the queue. */
  readonly ts: number;
  readonly ops: readonly Op[];
}

export interface PersistenceQueueOptions {
  /** The replica that made these changes (`oplog.actor`). */
  actor: string;
  /** Millisecond clock for `ts`. Defaults to `Date.now`. */
  now?: () => number;
  /** Called when an enqueue makes the queue non-empty. */
  onPending?: () => void;
}

/** Anything that delivers committed batches, which is to say a `DocStore`. */
export interface BatchSource {
  subscribe(listener: (batch: PatchBatch) => void): Unsubscribe;
}

interface Slot {
  op: Op | null;
}

interface Pending {
  readonly txId: string;
  readonly hlc: Hlc;
  readonly ts: number;
  readonly slots: Slot[];
}

export class PersistenceQueue {
  readonly #actor: string;
  readonly #now: () => number;
  readonly #onPending: (() => void) | undefined;

  #pending: Pending[] = [];
  /** record id -> the pending `put` or `remove` for it. */
  #base = new Map<string, Slot>();
  /** record id -> field path -> the pending `set`. */
  #fields = new Map<string, Map<string, Slot>>();
  #live = 0;

  constructor(options: PersistenceQueueOptions) {
    assertActorId(options.actor);
    this.#actor = options.actor;
    this.#now = options.now ?? Date.now;
    this.#onPending = options.onPending;
  }

  /** Number of ops waiting, after coalescing. */
  get size(): number {
    return this.#live;
  }

  /**
   * Queues a committed batch. Batches that storage must not log are ignored: a wholesale
   * `loadSnapshot` replacement (`reset`) and `remote` batches, which the sync layer stores itself.
   */
  enqueue(batch: PatchBatch): void {
    if (batch.reset || batch.origin === 'remote' || batch.ops.length === 0) return;
    const wasEmpty = this.#live === 0;

    let hlc = batch.ops[0]?.hlc as Hlc;
    const slots: Slot[] = [];
    for (const op of batch.ops) {
      if (op.hlc > hlc) hlc = op.hlc;
      const slot: Slot = { op };
      slots.push(slot);
      this.#live += 1;
      if (op.o === 'set') {
        let byPath = this.#fields.get(op.id);
        if (byPath === undefined) {
          byPath = new Map();
          this.#fields.set(op.id, byPath);
        }
        this.#retire(byPath.get(op.path));
        byPath.set(op.path, slot);
      } else {
        this.#clearRecord(op.id);
        this.#base.set(op.id, slot);
      }
    }
    this.#pending.push({ txId: batch.txId, hlc, ts: this.#now(), slots });

    if (wasEmpty && this.#live > 0) this.#onPending?.();
  }

  /** Subscribes to `source` so every committed batch is queued. Returns the unsubscribe function. */
  attach(source: BatchSource): Unsubscribe {
    return source.subscribe((batch) => this.enqueue(batch));
  }

  /** Empties the queue and returns its envelopes, oldest first. Empty when nothing is pending. */
  flush(): readonly OpEnvelope[] {
    const out: OpEnvelope[] = [];
    for (const p of this.#pending) {
      const ops: Op[] = [];
      for (const slot of p.slots) if (slot.op !== null) ops.push(slot.op);
      if (ops.length === 0) continue;
      out.push(
        Object.freeze({
          txId: p.txId,
          actor: this.#actor,
          hlc: p.hlc,
          ts: p.ts,
          ops: Object.freeze(ops),
        }),
      );
    }
    this.#pending = [];
    this.#base = new Map();
    this.#fields = new Map();
    this.#live = 0;
    return Object.freeze(out);
  }

  #retire(slot: Slot | undefined): void {
    if (slot === undefined || slot.op === null) return;
    slot.op = null;
    this.#live -= 1;
  }

  /** A `put` or `remove` supersedes every pending op on the record. */
  #clearRecord(id: string): void {
    this.#retire(this.#base.get(id));
    this.#base.delete(id);
    const byPath = this.#fields.get(id);
    if (byPath === undefined) return;
    for (const slot of byPath.values()) this.#retire(slot);
    this.#fields.delete(id);
  }
}
