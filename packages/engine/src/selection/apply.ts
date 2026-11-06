/**
 * Writing selection changes to the document. Every write goes through a `DocStore` transaction;
 * a drag runs these inside a store mark so the whole drag is one undo step (section 7.3).
 */
import type { AnyItem, ItemId } from '@dvizh/schema';
import type { DocStore, ShallowPatch } from '@dvizh/store';
import type { ItemPatch } from './geometry';
import { ancestorGroups, isFree, subtreeOf } from './tree';

/** What each selected item becomes, by id. */
export type Plan = ReadonlyMap<ItemId, ItemPatch>;

/**
 * Applies `plan` in one transaction. An item that has vanished since the plan was made (removed
 * by another action) is skipped rather than failing the others.
 */
export function applyPlan(store: DocStore, plan: Plan, label: string): void {
  store.transact(
    (tx) => {
      for (const [id, patch] of plan) {
        if (tx.get<AnyItem>(id) === undefined) continue;
        tx.update<AnyItem>(id, patch as ShallowPatch<AnyItem>);
      }
    },
    { label },
  );
}

/** The items of `ids` that exist, in the order given. */
export function existingItems(store: DocStore, ids: readonly ItemId[]): AnyItem[] {
  const out: AnyItem[] = [];
  for (const id of ids) {
    const record = store.get<AnyItem>(id);
    if (record !== undefined && record.typeName === 'item') out.push(record);
  }
  return out;
}

/** Label of the undo step for deleting the selection. */
export const SELECTION_DELETE_LABEL = 'selection.delete';
export const SELECTION_LOCK_LABEL = 'selection.lock';
export const SELECTION_UNLOCK_LABEL = 'selection.unlock';

/**
 * Deletes the unlocked items of `ids` in one transaction, with everything inside a deleted group
 * (and a group left empty by it). A group with any locked item inside is not deleted. Returns the
 * ids that were deleted.
 */
export function deleteItems(store: DocStore, ids: readonly ItemId[]): ItemId[] {
  const roots = existingItems(store, ids).filter((item) => isFree(store, item));
  const doomed = subtreeOf(store, roots);
  if (doomed.length === 0) return [];
  // A group whose children are all going is going too, and so is the group above it.
  const gone = new Set<string>(doomed.map((item) => item.id));
  for (const root of roots) {
    for (const group of ancestorGroups(store, root)) {
      if (gone.has(group.id)) continue;
      if (!store.query.childrenOf(group.id).every((child) => gone.has(child.id))) break;
      gone.add(group.id);
      doomed.push(group);
    }
  }
  store.transact(
    (tx) => {
      for (const item of doomed) tx.remove(item.id);
    },
    { label: SELECTION_DELETE_LABEL },
  );
  return doomed.map((item) => item.id);
}

/**
 * Sets `locked` on the items of `ids` in one transaction, and on everything inside a group among
 * them. Returns how many items changed.
 */
export function setItemsLocked(store: DocStore, ids: readonly ItemId[], locked: boolean): number {
  const changing = subtreeOf(store, existingItems(store, ids)).filter(
    (item) => item.locked !== locked,
  );
  if (changing.length === 0) return 0;
  store.transact(
    (tx) => {
      for (const item of changing) tx.update<AnyItem>(item.id, { locked });
    },
    { label: locked ? SELECTION_LOCK_LABEL : SELECTION_UNLOCK_LABEL },
  );
  return changing.length;
}
