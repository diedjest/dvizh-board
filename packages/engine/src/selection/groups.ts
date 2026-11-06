/**
 * Grouping and ungrouping (ARCHITECTURE.md sections 6.4 and 13.1). Grouping changes only
 * `parentId` and `index`, never geometry (see `tree.ts`). Every write here is one `DocStore`
 * transaction.
 */
import { newId, type AnyItem, type GroupItem, type ItemId, type PageId } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { existingItems } from './apply';
import { assignKeys } from './order';
import { childrenInOrder, compareSiblings, isFree, isGroup } from './tree';

export const SELECTION_GROUP_LABEL = 'selection.group';
export const SELECTION_UNGROUP_LABEL = 'selection.ungroup';

/**
 * Groups the unlocked top-level items of `ids` on `pageId` into one new group, in one
 * transaction. The group sits where the topmost of them was; its children keep their relative
 * order. Needs two items or more. Returns the new group, or null when nothing was done.
 */
export function groupItems(
  store: DocStore,
  ids: readonly ItemId[],
  pageId: PageId,
): GroupItem | null {
  const members = existingItems(store, ids)
    .filter((item) => item.pageId === pageId && item.parentId === pageId && isFree(store, item))
    .sort(compareSiblings);
  if (members.length < 2) return null;
  const top = members[members.length - 1] as AnyItem;
  const group: GroupItem = {
    id: newId('item'),
    typeName: 'item',
    type: 'group',
    pageId,
    parentId: pageId,
    index: top.index,
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {},
  };
  store.transact(
    (tx) => {
      // The top member leaves its index to the group; every member keeps its own key as a child
      // of the group (a key only has to be unique among siblings, and these have a new parent).
      tx.put(group);
      for (const member of members) tx.update<AnyItem>(member.id, { parentId: group.id });
    },
    { label: SELECTION_GROUP_LABEL },
  );
  return group;
}

/**
 * Dissolves the unlocked groups of `ids` in one transaction: each one's children move up to the
 * group's parent, in the group's place in the z-order and in their own order. Returns the ids of
 * the freed children (empty when nothing was a group).
 */
export function ungroupItems(store: DocStore, ids: readonly ItemId[]): ItemId[] {
  const candidates = existingItems(store, ids).filter((item) => isGroup(item) && !item.locked);
  // A group inside another group on the list is not dissolved: it comes out as a child of the
  // outer one, which is what the user sees, and it keeps its own children.
  const listed = new Set(candidates.map((g) => g.id as string));
  const groups = candidates.filter((g) => !listed.has(g.parentId));
  if (groups.length === 0) return [];
  const dissolving = new Set(groups.map((g) => g.id as string));
  const freed: ItemId[] = [];
  const patches = new Map<ItemId, { parentId: AnyItem['parentId']; index?: string }>();
  const parents = new Set<AnyItem['parentId']>(groups.map((g) => g.parentId));
  for (const parent of parents) {
    // The siblings with each dissolving group replaced by its children, in place.
    const moved = new Set<string>();
    const order: AnyItem[] = [];
    for (const sibling of childrenInOrder(store, parent)) {
      if (!dissolving.has(sibling.id)) {
        order.push(sibling);
        continue;
      }
      for (const kid of childrenInOrder(store, sibling.id)) {
        order.push(kid);
        moved.add(kid.id);
      }
    }
    const keys = assignKeys(order, moved);
    for (const kid of order) {
      if (!moved.has(kid.id)) {
        // A fallback renumbering may also have given unmoved siblings new keys.
        const key = keys.get(kid.id);
        if (key !== undefined && key !== kid.index) {
          patches.set(kid.id, { parentId: kid.parentId, index: key });
        }
        continue;
      }
      patches.set(kid.id, { parentId: parent, index: keys.get(kid.id) ?? kid.index });
      freed.push(kid.id);
    }
  }
  store.transact(
    (tx) => {
      for (const [id, patch] of patches) tx.update<AnyItem>(id, patch);
      for (const group of groups) tx.remove(group.id);
    },
    { label: SELECTION_UNGROUP_LABEL },
  );
  return freed;
}
