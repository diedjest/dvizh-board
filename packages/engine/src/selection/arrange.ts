/**
 * Align and distribute (ARCHITECTURE.md section 13.1). The unlocked top-level items of the
 * selection are moved as units (a group moves with everything inside it); each is measured by the
 * world-aligned box around its geometry, so a turned item counts by how much room it takes. Both
 * operations are one transaction, so one undo step.
 */
import type { ItemCtx, ItemDefRegistry } from '@dvizh/render';
import type { AnyItem, ItemId } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { applyPlan, existingItems, type Plan } from './apply';
import { itemCorners, translatePatch } from './geometry';
import { isFree, leavesOf } from './tree';

export const SELECTION_ALIGN_LABEL = 'selection.align';
export const SELECTION_DISTRIBUTE_LABEL = 'selection.distribute';

/** Offsets smaller than this (world units) are rounding noise. */
const NO_MOVE = 1e-9;

export const ALIGN_MODES = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const;
export type AlignMode = (typeof ALIGN_MODES)[number];
export const DISTRIBUTE_AXES = ['horizontal', 'vertical'] as const;
export type DistributeAxis = (typeof DISTRIBUTE_AXES)[number];

export function isAlignMode(value: unknown): value is AlignMode {
  return typeof value === 'string' && (ALIGN_MODES as readonly string[]).includes(value);
}
export function isDistributeAxis(value: unknown): value is DistributeAxis {
  return typeof value === 'string' && (DISTRIBUTE_AXES as readonly string[]).includes(value);
}

interface Extent {
  readonly item: AnyItem;
  readonly leaves: readonly AnyItem[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** The movable unit and the box around it, or null when it has no geometry. */
function extentOf(
  store: DocStore,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  item: AnyItem,
): Extent | null {
  const leaves = leavesOf(store, [item]);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const leaf of leaves) {
    for (const c of itemCorners(leaf, registry, ctx)) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
  }
  if (!(minX <= maxX && minY <= maxY)) return null;
  return { item, leaves, minX, maxX, minY, maxY };
}

function extents(
  store: DocStore,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  ids: readonly ItemId[],
): Extent[] {
  const out: Extent[] = [];
  for (const item of existingItems(store, ids)) {
    if (!isFree(store, item)) continue;
    const extent = extentOf(store, registry, ctx, item);
    if (extent !== null) out.push(extent);
  }
  return out;
}

/** The plan that moves each extent's leaves by its own offset; offsets of 0 are left out. */
function planMoves(moves: ReadonlyMap<Extent, { dx: number; dy: number }>): Plan {
  const plan = new Map<ItemId, ReturnType<typeof translatePatch>>();
  for (const [extent, { dx, dy }] of moves) {
    // Float noise from the arithmetic is not a move (and must not make an undo step).
    if (Math.abs(dx) < NO_MOVE && Math.abs(dy) < NO_MOVE) continue;
    for (const leaf of extent.leaves) plan.set(leaf.id, translatePatch(leaf, dx, dy));
  }
  return plan;
}

/** Aligns the selection to its own box: all left edges to the leftmost, centres to the middle... */
export function alignItems(
  store: DocStore,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  ids: readonly ItemId[],
  mode: AlignMode,
): number {
  const list = extents(store, registry, ctx, ids);
  if (list.length < 2) return 0;
  const left = Math.min(...list.map((e) => e.minX));
  const right = Math.max(...list.map((e) => e.maxX));
  const top = Math.min(...list.map((e) => e.minY));
  const bottom = Math.max(...list.map((e) => e.maxY));
  const moves = new Map<Extent, { dx: number; dy: number }>();
  for (const e of list) {
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = left - e.minX;
    else if (mode === 'right') dx = right - e.maxX;
    else if (mode === 'hcenter') dx = (left + right) / 2 - (e.minX + e.maxX) / 2;
    else if (mode === 'top') dy = top - e.minY;
    else if (mode === 'bottom') dy = bottom - e.maxY;
    else dy = (top + bottom) / 2 - (e.minY + e.maxY) / 2;
    moves.set(e, { dx, dy });
  }
  const plan = planMoves(moves);
  if (plan.size === 0) return 0;
  applyPlan(store, plan, SELECTION_ALIGN_LABEL);
  return plan.size;
}

/**
 * Spreads the selection along an axis so the gaps between neighbours are equal. The selection
 * keeps its extent (its leftmost edge and its rightmost edge stay where they are). Needs three
 * items or more.
 */
export function distributeItems(
  store: DocStore,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  ids: readonly ItemId[],
  axis: DistributeAxis,
): number {
  const list = extents(store, registry, ctx, ids);
  if (list.length < 3) return 0;
  const horizontal = axis === 'horizontal';
  const lo = (e: Extent): number => (horizontal ? e.minX : e.minY);
  const hi = (e: Extent): number => (horizontal ? e.maxX : e.maxY);
  // Order by centre along the axis; ties keep the selection order (a stable sort). The whole
  // selection keeps its extent: it starts where the first edge was and ends where the last was.
  const sorted = [...list].sort((a, b) => lo(a) + hi(a) - (lo(b) + hi(b)));
  const start = Math.min(...list.map(lo));
  const end = Math.max(...list.map(hi));
  const used = sorted.reduce((sum, e) => sum + (hi(e) - lo(e)), 0);
  const gap = (end - start - used) / (sorted.length - 1);
  const moves = new Map<Extent, { dx: number; dy: number }>();
  let cursor = start;
  for (const e of sorted) {
    const delta = cursor - lo(e);
    moves.set(e, horizontal ? { dx: delta, dy: 0 } : { dx: 0, dy: delta });
    cursor += hi(e) - lo(e) + gap;
  }
  const plan = planMoves(moves);
  if (plan.size === 0) return 0;
  applyPlan(store, plan, SELECTION_DISTRIBUTE_LABEL);
  return plan.size;
}
