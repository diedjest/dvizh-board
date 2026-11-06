/**
 * Z-order (ARCHITECTURE.md sections 6.4 and 13.1): the order of siblings is their fractional
 * index, so changing it means giving some items new keys between their new neighbours and leaving
 * every other record alone. That keeps an undo step small and a merge of two edits harmless.
 */
import type { AnyItem, ItemId } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { generateNKeysBetween } from 'fractional-indexing';
import { existingItems } from './apply';
import { childrenInOrder, isFree } from './tree';

export const SELECTION_ORDER_LABEL = 'selection.order';

export type OrderMove = 'front' | 'forward' | 'backward' | 'back';

/**
 * New keys that make `order` the z-order while changing as few records as possible: only the
 * items in `moved` get keys, each maximal run of them between the keys of the unmoved neighbours.
 * When a neighbour pair is not strictly ascending (damaged or tied keys) the whole list is
 * renumbered instead. The result maps an item id to its new key.
 */
export function assignKeys(
  order: readonly AnyItem[],
  moved: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  try {
    let i = 0;
    while (i < order.length) {
      if (!moved.has((order[i] as AnyItem).id)) {
        i += 1;
        continue;
      }
      let j = i;
      while (j < order.length && moved.has((order[j] as AnyItem).id)) j += 1;
      const left = i > 0 ? (order[i - 1] as AnyItem).index : null;
      const right = j < order.length ? (order[j] as AnyItem).index : null;
      const keys = generateNKeysBetween(left, right, j - i);
      for (let k = i; k < j; k += 1) out.set((order[k] as AnyItem).id, keys[k - i] as string);
      i = j;
    }
    return out;
  } catch {
    out.clear();
    const keys = generateNKeysBetween(null, null, order.length);
    order.forEach((item, k) => out.set(item.id, keys[k] as string));
    return out;
  }
}

/**
 * The order of `siblings` (bottom first) after moving the items in `chosen` as `move` says: all
 * the way to an end, or past one unchosen sibling (a chosen run moves as a block).
 */
export function reorder(
  siblings: readonly AnyItem[],
  chosen: ReadonlySet<string>,
  move: OrderMove,
): AnyItem[] {
  const order = [...siblings];
  if (move === 'front') {
    return [...order.filter((s) => !chosen.has(s.id)), ...order.filter((s) => chosen.has(s.id))];
  }
  if (move === 'back') {
    return [...order.filter((s) => chosen.has(s.id)), ...order.filter((s) => !chosen.has(s.id))];
  }
  if (move === 'forward') {
    for (let i = order.length - 2; i >= 0; i -= 1) {
      const a = order[i] as AnyItem;
      const b = order[i + 1] as AnyItem;
      if (chosen.has(a.id) && !chosen.has(b.id)) {
        order[i] = b;
        order[i + 1] = a;
      }
    }
    return order;
  }
  for (let i = 1; i < order.length; i += 1) {
    const a = order[i - 1] as AnyItem;
    const b = order[i] as AnyItem;
    if (chosen.has(b.id) && !chosen.has(a.id)) {
      order[i - 1] = b;
      order[i] = a;
    }
  }
  return order;
}

/**
 * Moves the unlocked items of `ids` in z-order, among their siblings, in one transaction. Items
 * with different parents are ordered within their own parent. Returns how many items got a new
 * key (0 when the order did not change, so no undo step is made).
 */
export function moveInOrder(store: DocStore, ids: readonly ItemId[], move: OrderMove): number {
  const chosen = existingItems(store, ids).filter((item) => isFree(store, item));
  const byParent = new Map<string, AnyItem[]>();
  for (const item of chosen) {
    const list = byParent.get(item.parentId);
    if (list === undefined) byParent.set(item.parentId, [item]);
    else list.push(item);
  }
  const keys = new Map<string, string>();
  for (const [parent, members] of byParent) {
    const siblings = childrenInOrder(store, parent);
    const set = new Set(members.map((m) => m.id));
    const order = reorder(siblings, set, move);
    if (order.every((item, i) => item === siblings[i])) continue;
    for (const [id, key] of assignKeys(order, set)) {
      if (store.get<AnyItem>(id as ItemId)?.index !== key) keys.set(id, key);
    }
  }
  if (keys.size === 0) return 0;
  store.transact(
    (tx) => {
      for (const [id, key] of keys) tx.update<AnyItem>(id as ItemId, { index: key });
    },
    { label: SELECTION_ORDER_LABEL },
  );
  return keys.size;
}
