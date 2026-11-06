/**
 * `SceneIndex`: the spatial index over the items of each page, and hit testing
 * (ARCHITECTURE.md section 10.11).
 *
 * It is derived state (section 8): one rbush of item bounds per page, built lazily the first time
 * a page is asked about and then kept up to date from the store's patch batches. It never writes
 * to the document and can always be rebuilt from it.
 *
 * Z-order is the order of siblings (fractional index, then id) with an item's ancestors compared
 * first, so a group's children stay together. Query results come bottom first; hit tests go top
 * down. Items whose type has no definition are not indexed (they cannot be drawn either).
 */
import type { Rect, Vec2 } from '@dvizh/geom2d';
import type { AnyItem, PageId } from '@dvizh/schema';
import type { DocStore, PatchBatch } from '@dvizh/store';
import RBush from 'rbush';
import { rectToBox } from './geometry';
import type { ItemCtx, ItemDefRegistry } from './item-def';

/** Hit tolerance in screen pixels: how far from an item's ink a click still counts. */
export const HIT_TOLERANCE_PX = 5;

export interface HitOptions {
  /** The camera zoom: CSS pixels per world unit. Tolerance is in pixels, so it scales with this. */
  readonly zoom: number;
  /** Tolerance in CSS pixels. Default `HIT_TOLERANCE_PX`. */
  readonly tolerancePx?: number;
  /** Items for which this returns false are ignored (for example locked ones). */
  readonly filter?: (item: AnyItem) => boolean;
}

export interface SceneIndexOptions {
  readonly store: Pick<DocStore, 'get' | 'query' | 'subscribe'>;
  readonly registry: ItemDefRegistry;
  /** Receives an error thrown by one item's definition; that item is left out of the index. */
  readonly onError?: (error: unknown, item: AnyItem) => void;
}

interface Entry {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  readonly item: AnyItem;
}

interface PageIndex {
  readonly tree: RBush<Entry>;
  readonly entries: Map<string, Entry>;
}

type ZKey = readonly (readonly [index: string, id: string])[];

const MAX_DEPTH = 64;

function compareZ(a: ZKey, b: ZKey): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const [ai, aid] = a[i]!;
    const [bi, bid] = b[i]!;
    if (ai !== bi) return ai < bi ? -1 : 1;
    if (aid !== bid) return aid < bid ? -1 : 1;
  }
  return a.length - b.length;
}

export class SceneIndex {
  readonly #store: SceneIndexOptions['store'];
  readonly #registry: ItemDefRegistry;
  readonly #onError: (error: unknown, item: AnyItem) => void;
  readonly #pages = new Map<string, PageIndex>();
  readonly #owner = new Map<string, PageIndex>();
  readonly #unsubscribe: () => void;
  readonly ctx: ItemCtx;

  constructor(options: SceneIndexOptions) {
    this.#store = options.store;
    this.#registry = options.registry;
    this.#onError =
      options.onError ??
      ((error) => {
        queueMicrotask(() => {
          throw error;
        });
      });
    this.ctx = {
      item: (id) => this.#itemById(id),
      children: (parentId) => this.#sortedBottomFirst([...this.#store.query.childrenOf(parentId)]),
    };
    this.#unsubscribe = this.#store.subscribe((batch) => this.#apply(batch));
  }

  dispose(): void {
    this.#unsubscribe();
    this.#pages.clear();
    this.#owner.clear();
  }

  // --- Queries -------------------------------------------------------------------------------

  /** The items of `pageId` whose bounds touch `rect`, bottom first. */
  query(pageId: PageId, rect: Rect): AnyItem[] {
    const page = this.#page(pageId);
    const found = page.tree.search(rectToBox(rect)).map((entry) => entry.item);
    return this.#sortedBottomFirst(found);
  }

  /** The bounds of one item as the index holds them, or undefined if it is not indexed. */
  boundsOf(item: AnyItem): Rect | undefined {
    const entry = this.#page(item.pageId).entries.get(item.id);
    if (entry === undefined) return undefined;
    return {
      x: entry.minX,
      y: entry.minY,
      w: entry.maxX - entry.minX,
      h: entry.maxY - entry.minY,
    };
  }

  /** The union of every indexed item's bounds on `pageId`, or null for an empty page. */
  contentBounds(pageId: PageId): Rect | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const entry of this.#page(pageId).entries.values()) {
      if (entry.minX < minX) minX = entry.minX;
      if (entry.minY < minY) minY = entry.minY;
      if (entry.maxX > maxX) maxX = entry.maxX;
      if (entry.maxY > maxY) maxY = entry.maxY;
    }
    return minX <= maxX && minY <= maxY
      ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
      : null;
  }

  /** Every item hit at `p`, top first. */
  hitAll(pageId: PageId, p: Vec2, options: HitOptions): AnyItem[] {
    const zoom = options.zoom;
    if (!(zoom > 0) || !Number.isFinite(zoom)) {
      throw new RangeError(`Hit test zoom must be a positive finite number, got ${zoom}`);
    }
    const tol = (options.tolerancePx ?? HIT_TOLERANCE_PX) / zoom;
    const page = this.#page(pageId);
    const near = page.tree
      .search({ minX: p.x - tol, minY: p.y - tol, maxX: p.x + tol, maxY: p.y + tol })
      .map((entry) => entry.item);
    const out: AnyItem[] = [];
    for (const item of this.#sortedBottomFirst(near).reverse()) {
      if (options.filter !== undefined && !options.filter(item)) continue;
      let hit = false;
      try {
        hit = this.#registry.hitTest(item, p, tol, this.ctx);
      } catch (error) {
        this.#onError(error, item);
      }
      if (hit) out.push(item);
    }
    return out;
  }

  /** The topmost item hit at `p`, or null. */
  hitTest(pageId: PageId, p: Vec2, options: HitOptions): AnyItem | null {
    return this.hitAll(pageId, p, options)[0] ?? null;
  }

  // --- Maintenance ---------------------------------------------------------------------------

  #itemById(id: string): AnyItem | undefined {
    const record = this.#store.get<AnyItem>(id as AnyItem['id']);
    return record !== undefined && record.typeName === 'item' ? record : undefined;
  }

  #page(pageId: string): PageIndex {
    let page = this.#pages.get(pageId);
    if (page === undefined) {
      page = { tree: new RBush<Entry>(), entries: new Map() };
      this.#pages.set(pageId, page);
      const entries: Entry[] = [];
      for (const item of this.#store.query.itemsByPage(pageId)) {
        const entry = this.#entryFor(item);
        if (entry === null) continue;
        page.entries.set(item.id, entry);
        this.#owner.set(item.id, page);
        entries.push(entry);
      }
      page.tree.load(entries);
    }
    return page;
  }

  #entryFor(item: AnyItem): Entry | null {
    if (!this.#registry.has(item.type)) return null;
    try {
      const r = this.#registry.bounds(item, this.ctx);
      if (r === undefined) return null;
      const entry: Entry = { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h, item };
      if (
        !Number.isFinite(entry.minX) ||
        !Number.isFinite(entry.minY) ||
        !Number.isFinite(entry.maxX) ||
        !Number.isFinite(entry.maxY)
      ) {
        return null;
      }
      return entry;
    } catch (error) {
      this.#onError(error, item);
      return null;
    }
  }

  #apply(batch: PatchBatch): void {
    if (batch.reset) {
      this.#pages.clear();
      this.#owner.clear();
      return;
    }
    // A group's bounds are the union of its descendants', so a change to an item also changes the
    // bounds of every group above it, before and after the change (a child may have left one).
    const touched = new Set<string>();
    for (const id of batch.ids) {
      if (!id.startsWith('item:')) continue;
      touched.add(id);
      const before = this.#owner.get(id)?.entries.get(id)?.item;
      if (before !== undefined) this.#addGroupAncestors(before, touched);
      const after = this.#itemById(id);
      if (after !== undefined) this.#addGroupAncestors(after, touched);
    }
    for (const id of touched) {
      const old = this.#owner.get(id);
      if (old !== undefined) {
        const entry = old.entries.get(id);
        if (entry !== undefined) old.tree.remove(entry);
        old.entries.delete(id);
        this.#owner.delete(id);
      }
      const item = this.#itemById(id);
      if (item === undefined) continue;
      // A page nobody has asked about is built from the store when it is first asked about.
      const page = this.#pages.get(item.pageId);
      if (page === undefined) continue;
      const entry = this.#entryFor(item);
      if (entry === null) continue;
      page.entries.set(id, entry);
      page.tree.insert(entry);
      this.#owner.set(id, page);
    }
  }

  /** Adds the ids of the groups above `item` (nearest first) to `into`. */
  #addGroupAncestors(item: AnyItem, into: Set<string>): void {
    let parent = item.parentId;
    for (let depth = 0; depth < MAX_DEPTH && parent.startsWith('item:'); depth += 1) {
      const up = this.#itemById(parent);
      if (up === undefined || up.type !== 'group') return;
      into.add(up.id);
      parent = up.parentId;
    }
  }

  /**
   * The outermost group `item` belongs to, or `item` itself when it is in no group. A hit on a
   * child of a group selects the group, so tools resolve hits through this.
   */
  groupRoot(item: AnyItem): AnyItem {
    let top = item;
    for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
      if (!top.parentId.startsWith('item:')) return top;
      const up = this.#itemById(top.parentId);
      if (up === undefined || up.type !== 'group') return top;
      top = up;
    }
    return top;
  }

  /** Sorts items bottom first by the z-order of their ancestors and themselves. */
  #sortedBottomFirst(items: AnyItem[]): AnyItem[] {
    if (items.length < 2) return items;
    const keys = new Map<string, ZKey>();
    const keyOf = (item: AnyItem): ZKey => {
      let key = keys.get(item.id);
      if (key === undefined) {
        const path: [string, string][] = [[item.index, item.id]];
        let parent = item.parentId;
        for (let depth = 0; depth < MAX_DEPTH && parent.startsWith('item:'); depth += 1) {
          const up = this.#itemById(parent);
          if (up === undefined) break;
          path.push([up.index, up.id]);
          parent = up.parentId;
        }
        key = path.reverse();
        keys.set(item.id, key);
      }
      return key;
    };
    return items.sort((a, b) => compareZ(keyOf(a), keyOf(b)));
  }
}
