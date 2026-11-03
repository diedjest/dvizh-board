/**
 * Secondary indexes over the committed records (ARCHITECTURE.md section 7.1, `IndexedQueries`).
 *
 * The store calls `update` for every record that changes, so each index is exact after every
 * commit, undo, redo, remote batch and snapshot load. An update costs O(1); a query returns a
 * cached frozen array that is rebuilt (O(bucket size)) only after its bucket changed.
 *
 * Results come in no particular order: consumers that care sort by `index` (z-order) or `order`.
 * A record with a missing or non-string key field (a dangling or malformed record) is left out of
 * the index it cannot be keyed in, and still appears in the others.
 */
import type { AnyItem, AnyNode, CasCellRecord } from '@dvizh/schema';
import type { DocRecord } from './types';

/** Lookups the store keeps up to date incrementally. They read committed state. */
export interface IndexedQueries {
  /** Every item whose `pageId` is `pageId`, including items nested in groups and frames. */
  itemsByPage(pageId: string): readonly AnyItem[];
  /** Items whose `parentId` is `parentId`: a page's top-level items, or a group's members. */
  childrenOf(parentId: string): readonly AnyItem[];
  /** Every math node on a page. */
  nodesByPage(pageId: string): readonly AnyNode[];
  /** Nodes hosted by the plane or scene item `hostId`. */
  nodesByHost(hostId: string): readonly AnyNode[];
  /** CAS cells on a page. */
  cellsByPage(pageId: string): readonly CasCellRecord[];
}

const EMPTY: readonly never[] = Object.freeze([]);

/** key -> (record id -> record), plus a cache of each bucket's frozen array. */
class Index<T> {
  readonly #buckets = new Map<string, Map<string, T>>();
  readonly #cache = new Map<string, readonly T[]>();

  /** Moves a record between buckets, or refreshes it in place when its bucket did not change. */
  move(
    oldKey: string | undefined,
    newKey: string | undefined,
    id: string,
    next: T | undefined,
  ): void {
    if (oldKey === newKey) {
      if (newKey !== undefined && next !== undefined) this.#put(newKey, id, next);
      return;
    }
    if (oldKey !== undefined) this.#drop(oldKey, id);
    if (newKey !== undefined && next !== undefined) this.#put(newKey, id, next);
  }

  list(key: string): readonly T[] {
    const cached = this.#cache.get(key);
    if (cached !== undefined) return cached;
    const bucket = this.#buckets.get(key);
    if (bucket === undefined) return EMPTY;
    const list = Object.freeze([...bucket.values()]);
    this.#cache.set(key, list);
    return list;
  }

  clear(): void {
    this.#buckets.clear();
    this.#cache.clear();
  }

  #put(key: string, id: string, rec: T): void {
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = new Map();
      this.#buckets.set(key, bucket);
    }
    bucket.set(id, rec);
    this.#cache.delete(key);
  }

  #drop(key: string, id: string): void {
    const bucket = this.#buckets.get(key);
    if (bucket === undefined) return;
    bucket.delete(id);
    if (bucket.size === 0) this.#buckets.delete(key);
    this.#cache.delete(key);
  }
}

type Fields = Readonly<Record<string, unknown>>;

function keyOf(rec: DocRecord | undefined, typeName: string, field: string): string | undefined {
  if (rec === undefined || rec.typeName !== typeName) return undefined;
  const value = (rec as unknown as Fields)[field];
  return typeof value === 'string' ? value : undefined;
}

export class RecordIndexes implements IndexedQueries {
  readonly #itemsByPage = new Index<AnyItem>();
  readonly #childrenOf = new Index<AnyItem>();
  readonly #nodesByPage = new Index<AnyNode>();
  readonly #nodesByHost = new Index<AnyNode>();
  readonly #cellsByPage = new Index<CasCellRecord>();

  /** Reflects that record `id` went from `old` to `next` (either may be absent). */
  update(id: string, old: DocRecord | undefined, next: DocRecord | undefined): void {
    this.#itemsByPage.move(
      keyOf(old, 'item', 'pageId'),
      keyOf(next, 'item', 'pageId'),
      id,
      next as AnyItem | undefined,
    );
    this.#childrenOf.move(
      keyOf(old, 'item', 'parentId'),
      keyOf(next, 'item', 'parentId'),
      id,
      next as AnyItem | undefined,
    );
    this.#nodesByPage.move(
      keyOf(old, 'node', 'pageId'),
      keyOf(next, 'node', 'pageId'),
      id,
      next as AnyNode | undefined,
    );
    this.#nodesByHost.move(
      keyOf(old, 'node', 'hostId'),
      keyOf(next, 'node', 'hostId'),
      id,
      next as AnyNode | undefined,
    );
    this.#cellsByPage.move(
      keyOf(old, 'cell', 'pageId'),
      keyOf(next, 'cell', 'pageId'),
      id,
      next as CasCellRecord | undefined,
    );
  }

  clear(): void {
    this.#itemsByPage.clear();
    this.#childrenOf.clear();
    this.#nodesByPage.clear();
    this.#nodesByHost.clear();
    this.#cellsByPage.clear();
  }

  itemsByPage(pageId: string): readonly AnyItem[] {
    return this.#itemsByPage.list(pageId);
  }
  childrenOf(parentId: string): readonly AnyItem[] {
    return this.#childrenOf.list(parentId);
  }
  nodesByPage(pageId: string): readonly AnyNode[] {
    return this.#nodesByPage.list(pageId);
  }
  nodesByHost(hostId: string): readonly AnyNode[] {
    return this.#nodesByHost.list(hostId);
  }
  cellsByPage(pageId: string): readonly CasCellRecord[] {
    return this.#cellsByPage.list(pageId);
  }
}
