/**
 * A transaction's working copy.
 *
 * A draft overlays the committed records: reads fall through to them, writes land in the overlay.
 * Nothing touches committed state until the owner commits the draft, so a transaction that throws
 * is discarded and leaves no trace.
 *
 * What a transaction emits is its net effect, computed once when it finishes (`settle`): per
 * touched record, a `put` if it appeared, a `remove` if it vanished, and otherwise one `set` for
 * each field whose value differs. A record removed and re-put inside one transaction therefore
 * becomes field edits, and a field written twice becomes one op. Alongside each op the draft derives
 * the edit that undoes it (ARCHITECTURE.md section 7.2, rule 4). Edits to different records or
 * fields are independent, so the order of ops and inverses carries no meaning.
 */
import { deepEqual, ingest } from './data';
import {
  diffRecords,
  fieldEdits,
  hasContainer,
  isViewPath,
  parsePath,
  readField,
  viewPathOf,
  writeField,
} from './fields';
import type { DocRecord, FieldPath, Hlc, Op, TxOrigin } from './types';

/** An op without its clock stamp. History stores these as inverses. */
export type Edit =
  | { readonly o: 'put'; readonly id: string; readonly rec: DocRecord }
  | { readonly o: 'set'; readonly id: string; readonly path: FieldPath; readonly val: unknown }
  | { readonly o: 'remove'; readonly id: string };

/** A view-origin transaction wrote something other than view state (ADR-021). */
export class ViewOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ViewOriginError';
  }
}

export class RecordNotFoundError extends Error {
  constructor(readonly recordId: string) {
    super(`Record not found: ${recordId}`);
    this.name = 'RecordNotFoundError';
  }
}

/** The net effect of a finished draft. */
export interface Settled {
  readonly ops: readonly Op[];
  /** Edits that undo `ops`, in no particular order. */
  readonly inverse: readonly Edit[];
}

export type Overlay = Map<string, DocRecord | null>;

export class Draft {
  /** `null` marks a record this draft removed. */
  readonly #overlay: Overlay = new Map();

  constructor(
    private readonly base: ReadonlyMap<string, DocRecord>,
    readonly origin: TxOrigin,
  ) {}

  /** The records this draft wrote, for the owner to fold into committed state. */
  get overlay(): ReadonlyMap<string, DocRecord | null> {
    return this.#overlay;
  }

  read(id: string): DocRecord | undefined {
    const written = this.#overlay.get(id);
    if (written !== undefined) return written === null ? undefined : written;
    return this.base.get(id);
  }

  savepoint(): Overlay {
    return new Map(this.#overlay);
  }

  rollback(point: Overlay): void {
    this.#overlay.clear();
    for (const [id, rec] of point) this.#overlay.set(id, rec);
  }

  /**
   * Applies one edit. With `strict`, editing a record that does not exist or a container that is
   * missing throws; otherwise the edit is skipped, which is how undo and redo treat records that
   * changed underneath them.
   */
  apply(edit: Edit, strict: boolean): void {
    switch (edit.o) {
      case 'put':
        this.#overlay.set(edit.rec.id, edit.rec);
        return;
      case 'set':
        this.#set(edit.id, edit.path, edit.val, strict);
        return;
      case 'remove':
        if (this.read(edit.id) !== undefined) this.#overlay.set(edit.id, null);
        return;
    }
  }

  /**
   * Gives records this draft brings back (undo or redo of a removal or creation) the latest view
   * state their id was seen with, instead of the stale view stored in history. View state is never
   * undoable (ADR-021), so history must not be able to resurrect an old view.
   */
  restoreViews(latest: ReadonlyMap<string, unknown>): void {
    for (const [id, rec] of this.#overlay) {
      if (rec === null || this.base.has(id)) continue;
      const path = viewPathOf(rec);
      const view = latest.get(id);
      if (path === null || view === undefined) continue;
      const parsed = parsePath(path);
      if (!hasContainer(rec, parsed) || deepEqual(readField(rec, parsed), view)) continue;
      this.#overlay.set(id, writeField(rec, parsed, view));
    }
  }

  /** `Tx.update`: replaces top-level fields, diffing `props`, `def` and `style` one level deep. */
  update(id: string, patch: unknown): void {
    const rec = this.read(id);
    if (rec === undefined) throw new RecordNotFoundError(id);
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new TypeError('A patch must be an object');
    }
    const fields = patch as Record<string, unknown>;
    for (const key of Object.keys(fields)) {
      if (key === 'id' || key === 'typeName') {
        if (fields[key] !== (rec as unknown as Record<string, unknown>)[key]) {
          throw new TypeError(`The ${key} of a record cannot change`);
        }
        continue;
      }
      const val = ingest(fields[key]);
      for (const edit of fieldEdits(this.read(id) ?? rec, key, val)) this.apply(edit, true);
    }
  }

  /** `Tx.updateProps`: merges fields into an item's `props`. */
  updateProps(id: string, patch: unknown): void {
    const rec = this.read(id);
    if (rec === undefined) throw new RecordNotFoundError(id);
    const props = (rec as { props?: unknown }).props;
    if (rec.typeName !== 'item' || typeof props !== 'object' || props === null) {
      throw new TypeError(`${id} is not an item with props`);
    }
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new TypeError('A props patch must be an object');
    }
    const fields = patch as Record<string, unknown>;
    for (const key of Object.keys(fields)) {
      this.apply({ o: 'set', id, path: `props.${key}`, val: ingest(fields[key]) }, true);
    }
  }

  /**
   * Computes the net ops and their inverses against the committed records, stamping each op.
   * For a `view` draft, throws `ViewOriginError` if the net effect is anything but view state.
   */
  settle(stamp: () => Hlc): Settled {
    const ops: Op[] = [];
    const inverse: Edit[] = [];
    for (const [id, after] of this.#overlay) {
      const before = this.base.get(id);
      if (before === undefined && after === null) continue;
      if (before === undefined && after !== null) {
        this.#assertMayAddOrRemove(id);
        ops.push(Object.freeze({ o: 'put', id, rec: after, hlc: stamp() }));
        inverse.push({ o: 'remove', id });
      } else if (before !== undefined && after === null) {
        this.#assertMayAddOrRemove(id);
        ops.push(Object.freeze({ o: 'remove', id, hlc: stamp() }));
        inverse.push({ o: 'put', id, rec: before });
      } else if (before !== undefined && after !== null) {
        for (const edit of diffRecords(before, after)) {
          if (this.origin === 'view' && !isViewPath(before, edit.path)) {
            throw new ViewOriginError(`A view write cannot change ${id} ${edit.path}`);
          }
          ops.push(Object.freeze({ ...edit, hlc: stamp() }));
          inverse.push({
            o: 'set',
            id,
            path: edit.path,
            val: readField(before, parsePath(edit.path)),
          });
        }
      }
    }
    return { ops, inverse };
  }

  #assertMayAddOrRemove(id: string): void {
    if (this.origin === 'view') {
      throw new ViewOriginError(`A view write cannot add or remove a record (${id})`);
    }
  }

  #set(id: string, path: FieldPath, rawVal: unknown, strict: boolean): void {
    const rec = this.read(id);
    if (rec === undefined) {
      if (strict) throw new RecordNotFoundError(id);
      return;
    }
    const parsed = parsePath(path);
    if (parsed.container === null && parsed.key === 'id') {
      throw new TypeError('The id of a record cannot change');
    }
    if (!hasContainer(rec, parsed)) {
      if (strict) throw new TypeError(`${id} has no ${String(parsed.container)} to write into`);
      return;
    }
    const val = ingest(rawVal);
    if (deepEqual(readField(rec, parsed), val)) return;
    this.#overlay.set(id, writeField(rec, parsed, val));
  }
}
