/**
 * Building a `ShapeItem` record from a drag and the current shape settings (section 6.4).
 */
import { isFillable, type ShapeKind } from '@dvizh/render';
import { defaultFillStyle, newId, type ItemId, type PageId, type ShapeItem } from '@dvizh/schema';
import type { ShapeGeometry } from './geometry';
import type { ShapeSettings } from './settings';

export interface ShapeRecordInput {
  readonly kind: ShapeKind;
  readonly geometry: ShapeGeometry;
  readonly settings: ShapeSettings;
  readonly pageId: PageId;
  /** Z-order key. */
  readonly index: string;
  /** Id factory; defaults to fresh ULIDs. */
  readonly newItemId?: () => ItemId;
}

export function shapeRecord(input: ShapeRecordInput): ShapeItem {
  const { kind, geometry, settings } = input;
  const props: ShapeItem['props'] = {
    kind,
    w: geometry.w,
    h: geometry.h,
    ...(kind === 'regularPolygon' ? { sides: settings.sides } : {}),
    ...(geometry.points === undefined
      ? {}
      : { points: geometry.points.map(([x, y]): [number, number] => [x, y]) }),
    stroke: { ...settings.stroke },
    // A line has no area to fill, so it never carries a fill.
    fill: isFillable(kind) ? { ...settings.fill } : defaultFillStyle(),
  };
  return {
    id: (input.newItemId ?? ((): ItemId => newId('item')))(),
    typeName: 'item',
    type: 'shape',
    pageId: input.pageId,
    parentId: input.pageId,
    index: input.index,
    x: geometry.x,
    y: geometry.y,
    rotation: 0,
    opacity: 1,
    locked: false,
    props,
  };
}
