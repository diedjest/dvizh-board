/**
 * Walking the item tree (ARCHITECTURE.md section 6.4): children in z-order, descendants, leaves.
 *
 * A group is a container record with no transform of its own (see `group-def.ts` in `render`):
 * its children keep world coordinates. So a tool that moves, turns or resizes a group changes its
 * leaves, the non-group descendants.
 */
import type { AnyItem, GroupItem, ItemId } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';

/** Groups nest at most this deep when walked; deeper (or cyclic) data is cut off. */
const MAX_DEPTH = 64;

type Reader = Pick<DocStore, 'get' | 'query'>;

export function isGroup(item: AnyItem): item is GroupItem {
  return item.type === 'group';
}

/** The direct children of `id`, bottom first (fractional index, then id). */
export function childrenInOrder(store: Pick<DocStore, 'query'>, id: string): AnyItem[] {
  return [...store.query.childrenOf(id)].sort(compareSiblings);
}

export function compareSiblings(a: AnyItem, b: AnyItem): number {
  if (a.index !== b.index) return a.index < b.index ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every descendant of `root`, depth first, parents before children, each level bottom first.
 * `root` itself is not included. A cycle or a very deep tree is cut off.
 */
export function descendantsOf(store: Pick<DocStore, 'query'>, root: AnyItem): AnyItem[] {
  const out: AnyItem[] = [];
  const seen = new Set<string>([root.id]);
  const walk = (id: string, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    for (const child of childrenInOrder(store, id)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      if (isGroup(child)) walk(child.id, depth + 1);
    }
  };
  if (isGroup(root)) walk(root.id, 0);
  return out;
}

/** `roots` and everything below them, each item once, parents before children. */
export function subtreeOf(store: Pick<DocStore, 'query'>, roots: readonly AnyItem[]): AnyItem[] {
  const out: AnyItem[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    out.push(root);
    for (const item of descendantsOf(store, root)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** The items that carry geometry: `items` with each group replaced by its non-group descendants. */
export function leavesOf(store: Pick<DocStore, 'query'>, items: readonly AnyItem[]): AnyItem[] {
  return subtreeOf(store, items).filter((item) => !isGroup(item));
}

/**
 * True when `item` can be changed: it is not locked and neither is anything below it. (Locking a
 * group locks its descendants too, so a mix only arises from remote or damaged data.)
 */
export function isFree(store: Pick<DocStore, 'query'>, item: AnyItem): boolean {
  if (item.locked) return false;
  return !descendantsOf(store, item).some((d) => d.locked);
}

/** The ids of the groups above `item`, nearest first. */
export function ancestorGroups(store: Reader, item: AnyItem): GroupItem[] {
  const out: GroupItem[] = [];
  let parent: string = item.parentId;
  for (let depth = 0; depth < MAX_DEPTH && parent.startsWith('item:'); depth += 1) {
    const up = store.get<AnyItem>(parent as ItemId);
    if (up === undefined || !isGroup(up)) break;
    out.push(up);
    parent = up.parentId;
  }
  return out;
}
