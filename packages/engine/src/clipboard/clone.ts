/**
 * Cloning items with new identities (ARCHITECTURE.md section 13.1, "ID remap"). Paste and
 * duplicate both come through here: every item gets a fresh id, the references among the cloned
 * items (a child's `parentId`) are rewritten to the new ids, and the clones are placed on the
 * target page, above everything already at its top level, in their old relative order.
 *
 * Nothing about appearance changes: styles, geometry and the order inside a group are copied as
 * they are. Group children keep world coordinates, so an offset moves every item the same way.
 */
import { newId, type AnyItem, type ItemId, type PageId } from '@dvizh/schema';
import { compareSiblings } from '../selection/tree';

export interface CloneOptions {
  readonly pageId: PageId;
  /** World offset applied to every item. */
  readonly dx: number;
  readonly dy: number;
  /** `count` z-order keys above the target page's top level, ascending. */
  readonly topKeys: (count: number) => readonly string[];
}

export interface CloneResult {
  readonly items: AnyItem[];
  /** The ids of the clones that sit on the page (not inside a cloned group), bottom first. */
  readonly roots: ItemId[];
  /** Old id to new id. */
  readonly map: ReadonlyMap<string, ItemId>;
}

export function cloneItems(source: readonly AnyItem[], options: CloneOptions): CloneResult {
  const map = new Map<string, ItemId>();
  for (const item of source) map.set(item.id, newId('item'));
  const rootsOld = source.filter((item) => !map.has(item.parentId)).sort(compareSiblings);
  const keys = options.topKeys(rootsOld.length);
  const rootKey = new Map<string, string>();
  rootsOld.forEach((item, i) => rootKey.set(item.id, keys[i] as string));
  const items = source.map((item): AnyItem => {
    const parent = map.get(item.parentId);
    return {
      ...item,
      id: map.get(item.id) as ItemId,
      pageId: options.pageId,
      parentId: parent ?? options.pageId,
      index: rootKey.get(item.id) ?? item.index,
      x: item.x + options.dx,
      y: item.y + options.dy,
      // A copy is for editing: it starts unlocked.
      locked: false,
    };
  });
  return {
    items,
    roots: rootsOld.map((item) => map.get(item.id) as ItemId),
    map,
  };
}
