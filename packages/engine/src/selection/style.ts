/**
 * Changing the look of the selection (ARCHITECTURE.md sections 6.2 and 13.1, color picker and
 * shape options). The change names parts of a stroke style and of a fill style; each styled item
 * among the selected leaves takes the parts that apply to it, in one transaction.
 *
 * Colors are written as the `ColorRef` the user chose, a token or a custom hex, so a token keeps
 * following the page theme and a hex stays what it was.
 */
import {
  FillStyleSchema,
  StrokeStyleSchema,
  type AnyItem,
  type FillStyle,
  type ItemId,
  type ShapeItem,
  type StrokeItem,
  type StrokeStyle,
} from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { existingItems } from './apply';
import { isFree, leavesOf } from './tree';

export const SELECTION_STYLE_LABEL = 'selection.style';

export interface StyleChange {
  readonly stroke?: Partial<StrokeStyle>;
  readonly fill?: Partial<FillStyle>;
}

/** Shape kinds that are open lines: they have a stroke and no fill. */
const OPEN_KINDS: ReadonlySet<string> = new Set(['line', 'arrow', 'doubleArrow']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when `item` has a stroke style the user can change. */
export function hasStroke(item: AnyItem): item is StrokeItem | ShapeItem {
  return item.type === 'stroke' || item.type === 'shape';
}

/** True when `item` has a fill the user can change. */
export function hasFill(item: AnyItem): item is ShapeItem {
  return item.type === 'shape' && !OPEN_KINDS.has((item as ShapeItem).props.kind);
}

export function strokeOf(item: StrokeItem | ShapeItem): StrokeStyle {
  return item.type === 'stroke' ? item.props.style : item.props.stroke;
}

function mergedStroke(current: StrokeStyle, change: Partial<StrokeStyle>): StrokeStyle {
  const parsed = StrokeStyleSchema.safeParse({ ...current, ...change });
  if (!parsed.success) {
    throw new TypeError(`Invalid stroke style: ${parsed.error.issues[0]?.message ?? ''}`);
  }
  return parsed.data;
}

function mergedFill(current: FillStyle, change: Partial<FillStyle>): FillStyle {
  const merged: Record<string, unknown> = { ...current, ...change };
  if (merged['hatch'] === undefined) delete merged['hatch'];
  const parsed = FillStyleSchema.safeParse(merged);
  if (!parsed.success) {
    throw new TypeError(`Invalid fill style: ${parsed.error.issues[0]?.message ?? ''}`);
  }
  return parsed.data;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Applies `change` to the unlocked styled items among `ids` (a group is applied to what is
 * inside it). Throws `TypeError` for an invalid change, before anything is written. Returns how
 * many items changed (0 makes no undo step).
 */
export function styleItems(store: DocStore, ids: readonly ItemId[], change: StyleChange): number {
  const given: unknown = change;
  if (!isRecord(given)) throw new TypeError('A style change must be an object');
  const roots = existingItems(store, ids).filter((item) => isFree(store, item));
  const patches: { id: ItemId; props: Record<string, unknown> }[] = [];
  for (const item of leavesOf(store, roots)) {
    if (!hasStroke(item)) continue;
    if (item.type === 'stroke') {
      if (change.stroke === undefined) continue;
      const style = mergedStroke(item.props.style, change.stroke);
      if (!same(style, item.props.style)) patches.push({ id: item.id, props: { style } });
      continue;
    }
    const stroke =
      change.stroke === undefined
        ? item.props.stroke
        : mergedStroke(item.props.stroke, change.stroke);
    const fill =
      change.fill === undefined || !hasFill(item)
        ? item.props.fill
        : mergedFill(item.props.fill, change.fill);
    if (!same(stroke, item.props.stroke) || !same(fill, item.props.fill)) {
      patches.push({ id: item.id, props: { stroke, fill } });
    }
  }
  if (patches.length === 0) return 0;
  store.transact(
    (tx) => {
      for (const { id, props } of patches) tx.updateProps(id, props);
    },
    { label: SELECTION_STYLE_LABEL },
  );
  return patches.length;
}
