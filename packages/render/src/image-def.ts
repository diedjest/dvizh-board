/**
 * The `ItemDef` of an image (ARCHITECTURE.md sections 6.4 and 10.6).
 *
 * An image item is a `w` by `h` box whose top-left corner is the item's origin. The pixels live in
 * a blob (`props.blob`); the renderer asks `RenderContext.images` for them by hash. While a blob
 * is still loading (or cannot be decoded) the box is drawn as a quiet placeholder, so the item
 * can be seen, selected and moved before its pixels arrive. `crop` is in natural image pixels.
 */
import { PathBuilder, type DrawContext } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';
import { ImagePropsSchema, type ImageItem } from '@dvizh/schema';
import {
  axisMap,
  localToWorld,
  placementMatrix,
  worldBoxOfPoints,
  boxToRect,
  worldToLocal,
} from './geometry';
import type { ItemDef, RenderContext, ResizeInfo } from './item-def';
import { resolveColor } from './theme';

/** Extra room around the box for antialiasing, in world units. */
const SLACK = 0.5;

function corners(item: ImageItem): Vec2[] {
  const { w, h } = item.props;
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

function resizeImage(item: ImageItem, { from, to }: ResizeInfo): Partial<ImageItem> {
  const mx = axisMap(from.x, from.w, to.x, to.w);
  const my = axisMap(from.y, from.h, to.y, to.h);
  const origin = localToWorld(item, { x: mx.map(0), y: my.map(0) });
  return {
    x: origin.x,
    y: origin.y,
    props: { ...item.props, w: item.props.w * mx.scale, h: item.props.h * my.scale },
  };
}

function drawImage(item: ImageItem, dc: DrawContext, rc: RenderContext): void {
  const { w, h, blob, naturalW, naturalH, crop } = item.props;
  dc.transform(placementMatrix(item));
  const ref = rc.images?.get(blob, naturalW, naturalH);
  if (ref?._native !== undefined) {
    dc.setAlpha(item.opacity);
    const dst: Rect = { x: 0, y: 0, w, h };
    if (crop === null) dc.image(ref, dst);
    else dc.image(ref, dst, { x: crop[0], y: crop[1], w: crop[2], h: crop[3] });
    return;
  }
  const box = new PathBuilder().rect(0, 0, w, h).build();
  const color = resolveColor({ token: 'ink.default' }, rc.theme);
  dc.fillPath(box, { color, opacity: 0.08 * item.opacity });
  dc.strokePath(box, {
    color,
    width: 1,
    dash: 'dashed',
    opacity: 0.4 * item.opacity,
    cap: 'butt',
    join: 'round',
  });
}

export const imageDef: ItemDef<ImageItem> = {
  type: 'image',
  schema: ImagePropsSchema,
  bounds: (item): Rect => {
    const box = worldBoxOfPoints(item, corners(item));
    return boxToRect({
      minX: box.minX - SLACK,
      minY: box.minY - SLACK,
      maxX: box.maxX + SLACK,
      maxY: box.maxY + SLACK,
    });
  },
  hitTest: (item, p, tol) => {
    const q = worldToLocal(item, p);
    return q.x >= -tol && q.y >= -tol && q.x <= item.props.w + tol && q.y <= item.props.h + tol;
  },
  draw: drawImage,
  localBox: (item) => ({ x: 0, y: 0, w: item.props.w, h: item.props.h }),
  onResize: resizeImage,
  outline: (item) => {
    const ring = corners(item);
    return [...ring, ring[0] as Vec2].map((v) => localToWorld(item, v));
  },
};
