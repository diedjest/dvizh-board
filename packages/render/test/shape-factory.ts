/**
 * A valid `ShapeItem` for the item tests. Box shapes get a 100 x 60 box; point shapes a diagonal.
 */
import {
  ShapeItemSchema,
  deterministicId,
  type ItemId,
  type PageId,
  type ShapeItem,
} from '@dvizh/schema';
import type { ShapeKind } from '../src/index';

export const PAGE = deterministicId('page', 1) as PageId;

export type ShapePatch = Omit<Partial<ShapeItem>, 'props'> & {
  props?: Partial<ShapeItem['props']>;
};

export function shape(kind: ShapeKind, patch: ShapePatch = {}): ShapeItem {
  const { props, ...rest } = patch;
  const isPoints =
    kind === 'line' || kind === 'arrow' || kind === 'doubleArrow' || kind === 'polyline';
  const base: ShapeItem['props'] = {
    kind,
    w: 100,
    h: 60,
    ...(kind === 'regularPolygon' ? { sides: 6 } : {}),
    ...(isPoints
      ? {
          points:
            kind === 'polyline'
              ? [
                  [0, 0],
                  [100, 0],
                  [100, 60],
                  [0, 60],
                ]
              : [
                  [0, 0],
                  [100, 60],
                ],
        }
      : {}),
    stroke: { color: { token: 'ink.default' }, width: 2, dash: 'solid', opacity: 1 },
    fill: { color: null, opacity: 1 },
  };
  const item: ShapeItem = {
    id: deterministicId('item', 1) as ItemId,
    typeName: 'item',
    type: 'shape',
    pageId: PAGE,
    parentId: PAGE,
    index: 'a0',
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: { ...base, ...props } as ShapeItem['props'],
    ...rest,
  };
  return ShapeItemSchema.parse(item);
}
