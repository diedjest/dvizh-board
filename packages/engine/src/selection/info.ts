/**
 * What the UI needs to know about the selection to offer the right controls: how many items, what
 * can be done with them, and the style they share (the first styled item's, as other editors do).
 * A plain, comparable value, so a component can tell cheaply whether it changed.
 */
import type { FillStyle, ItemId, PageId, StrokeStyle } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { existingItems } from './apply';
import { hasFill, hasStroke, strokeOf } from './style';
import { isFree, isGroup, leavesOf } from './tree';

export interface SelectionInfo {
  /** Selected items that exist. */
  readonly count: number;
  /** The unlocked ones that sit at the top level of the page (a group counts once). */
  readonly free: number;
  /** Selected items that are locked, or hold a locked item. */
  readonly locked: number;
  /** Unlocked groups among the selection. */
  readonly groups: number;
  readonly canGroup: boolean;
  readonly canUngroup: boolean;
  readonly canAlign: boolean;
  readonly canDistribute: boolean;
  /** Any unlocked item to reorder, copy or duplicate. */
  readonly canArrange: boolean;
  /** The stroke style of the first selected item that has one, or null. */
  readonly stroke: StrokeStyle | null;
  /** The fill of the first selected item that has one (null color: no fill), or null. */
  readonly fill: FillStyle | null;
}

export const NO_SELECTION: SelectionInfo = Object.freeze({
  count: 0,
  free: 0,
  locked: 0,
  groups: 0,
  canGroup: false,
  canUngroup: false,
  canAlign: false,
  canDistribute: false,
  canArrange: false,
  stroke: null,
  fill: null,
});

export function describeSelection(
  store: DocStore,
  ids: readonly ItemId[],
  pageId: PageId | null,
  readOnly: boolean,
): SelectionInfo {
  const items = existingItems(store, ids);
  if (items.length === 0) return NO_SELECTION;
  const unlocked = items.filter((item) => isFree(store, item));
  const free = readOnly ? [] : unlocked;
  const top = free.filter((item) => item.parentId === pageId);
  const groups = free.filter(isGroup).length;
  let stroke: StrokeStyle | null = null;
  let fill: FillStyle | null = null;
  for (const leaf of leavesOf(store, free)) {
    if (stroke === null && hasStroke(leaf)) stroke = strokeOf(leaf);
    if (fill === null && hasFill(leaf)) fill = leaf.props.fill;
  }
  return {
    count: items.length,
    free: free.length,
    locked: items.length - unlocked.length,
    groups,
    canGroup: top.length >= 2,
    canUngroup: groups > 0,
    canAlign: top.length >= 2,
    canDistribute: top.length >= 3,
    canArrange: free.length > 0,
    stroke,
    fill,
  };
}

/** Whether two descriptions say the same (they are plain data). */
export function sameSelectionInfo(a: SelectionInfo, b: SelectionInfo): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
