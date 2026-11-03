/**
 * Public types of the document store (ARCHITECTURE.md sections 7.1 and 7.2).
 */
import type { AnyRecord, Item, ItemId } from '@dvizh/schema';

/** Hybrid logical clock stamp: `${wallMs}-${counter}-${actorId}`, lexicographically ordered. */
export type Hlc = string;

/** A top-level field name, or `props.<name>` / `def.<name>` / `style.<name>`. */
export type FieldPath = string;

/** Any record of document scope (board, page, item, node, cell), including extension kinds. */
export type DocRecord = AnyRecord;

export type TxOrigin = 'user' | 'undo' | 'view' | 'remote' | 'system' | 'migration';

export interface TxOptions {
  /** Defaults to `user`. `undo` and `remote` are reserved for the store's own entry points. */
  origin?: TxOrigin;
  /** Shown by undo UI; kept on the history entry. */
  label?: string;
}

/**
 * One change to the document.
 *
 * - `put` creates a record, or replaces a whole record (a remote replica applies it as a replace).
 * - `set` writes one field. `val === undefined` removes the field. A `set` on a missing record is a
 *   no-op, because remote merges can legally produce it.
 * - `remove` deletes a record; removing a missing record is a no-op.
 */
export type Op =
  | { readonly o: 'put'; readonly id: string; readonly rec: DocRecord; readonly hlc: Hlc }
  | {
      readonly o: 'set';
      readonly id: string;
      readonly path: FieldPath;
      readonly val: unknown;
      readonly hlc: Hlc;
    }
  | { readonly o: 'remove'; readonly id: string; readonly hlc: Hlc };

/** Everything one committed transaction changed. Delivered to subscribers exactly once. */
export interface PatchBatch {
  readonly txId: string;
  readonly origin: TxOrigin;
  readonly label: string | undefined;
  /** Effective ops in application order; never empty. */
  readonly ops: readonly Op[];
  /** Ids of the records the ops touched, without repeats, in first-touch order. */
  readonly ids: readonly string[];
  /**
   * True when the batch replaced the document wholesale (`loadSnapshot`). Derived state should
   * rebuild instead of patching, and a persistence layer should not log it as user edits.
   */
  readonly reset: boolean;
}

export type Unsubscribe = () => void;

declare const markBrand: unique symbol;
/** Identifies an interaction group opened by `DocStore.mark`. */
export type MarkId = string & { readonly [markBrand]: true };

/** The fields of `T` a patch may change. `id` and `typeName` never change. */
export type ShallowPatch<T> = {
  [K in keyof T as K extends 'id' | 'typeName' ? never : K]?: T[K];
};

export interface Tx {
  /** Reads a record as this transaction currently sees it (including its own writes). */
  get<T extends DocRecord>(id: T['id']): T | undefined;
  /**
   * Adds a record. Over an existing record it replaces it, emitting field-level `set` ops for what
   * differs, so concurrent edits to other fields survive a merge.
   */
  put(record: DocRecord): void;
  /**
   * Replaces top-level fields. `props`, `def` and `style` are replaced whole but diffed one level
   * deep, so only the changed `props.<name>` / `def.<name>` / `style.<name>` fields become ops.
   * A field set to `undefined` is removed. Throws when the record does not exist.
   */
  update<T extends DocRecord>(id: T['id'], patch: ShallowPatch<T>): void;
  /** Merges fields into an item's `props`; a field set to `undefined` is removed. */
  updateProps<P extends object = Item['props']>(id: ItemId, patch: Partial<P>): void;
  /** Deletes a record. Removing a missing record does nothing. */
  remove(id: string): void;
}

/** The whole document at one moment. Records are immutable and shared with the store. */
export interface Snapshot {
  readonly schemaVersion: number;
  /** Sorted by id so equal documents have equal snapshots. */
  readonly records: readonly DocRecord[];
}

/** What the next undo or redo would affect, for UIs that need to prepare (section 7.2 rule 7). */
export interface HistoryPeek {
  readonly label: string | undefined;
  /** Ids of the records the step would touch. */
  readonly ids: readonly string[];
}
