/**
 * The `ItemDef` of a stroke (ARCHITECTURE.md sections 6.4, 10.6 and 13.1).
 *
 * A stroke is drawn as one filled outline of its stored points. The outline is computed once per
 * record (records are immutable, so the record object is the cache key) and again only if the
 * smoothing preference changes. A highlighter multiplies with what is under it.
 */
import type { DrawContext, PathData } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';
import { strokePath, type SmoothingLevel } from '@dvizh/ink';
import { StrokePropsSchema, decodeStrokePoints, type StrokeItem } from '@dvizh/schema';
import { distToSegment, localToWorld, placementMatrix, worldToLocal } from './geometry';
import type { ItemDef, RenderContext } from './item-def';
import { resolveColor } from './theme';

/** World bounds of a stroke item: its local box, grown by the line width, rotated into place. */
export function strokeWorldBounds(item: StrokeItem): Rect {
  const [x0, y0, x1, y1] = item.props.bounds;
  const pad = item.props.style.width + 1;
  const corners: Vec2[] = [
    { x: x0 - pad, y: y0 - pad },
    { x: x1 + pad, y: y0 - pad },
    { x: x1 + pad, y: y1 + pad },
    { x: x0 - pad, y: y1 + pad },
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const corner of corners) {
    const w = localToWorld(item, corner);
    if (w.x < minX) minX = w.x;
    if (w.x > maxX) maxX = w.x;
    if (w.y < minY) minY = w.y;
    if (w.y > maxY) maxY = w.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

interface Outline {
  readonly path: PathData;
  readonly smoothing: SmoothingLevel;
}

const outlines = new WeakMap<StrokeItem, Outline>();
const decoded = new WeakMap<Uint8Array, Float32Array>();

function pointsOf(item: StrokeItem): Float32Array {
  const bytes = item.props.points;
  let flat = decoded.get(bytes);
  if (flat === undefined) {
    flat = decodeStrokePoints(bytes);
    decoded.set(bytes, flat);
  }
  return flat;
}

function outlineOf(item: StrokeItem, smoothing: SmoothingLevel): PathData {
  const cached = outlines.get(item);
  if (cached !== undefined && cached.smoothing === smoothing) return cached.path;
  const path = strokePath(pointsOf(item), {
    size: item.props.style.width,
    pressureEnabled: item.props.pressureEnabled,
    smoothing,
    dash: item.props.style.dash,
  });
  outlines.set(item, { path, smoothing });
  return path;
}

export const strokeDef: ItemDef<StrokeItem> = {
  type: 'stroke',
  schema: StrokePropsSchema,

  bounds: (item) => strokeWorldBounds(item),

  hitTest(item, p, tol) {
    const flat = pointsOf(item);
    const count = flat.length / 3;
    if (count === 0) return false;
    const reach = item.props.style.width / 2 + tol;
    const q = worldToLocal(item, p);
    // Cheap rejection against the cached local box before walking every segment.
    const [x0, y0, x1, y1] = item.props.bounds;
    if (q.x < x0 - reach || q.x > x1 + reach || q.y < y0 - reach || q.y > y1 + reach) {
      return false;
    }
    let ax = flat[0]!;
    let ay = flat[1]!;
    if (count === 1) return Math.hypot(q.x - ax, q.y - ay) <= reach;
    for (let i = 1; i < count; i += 1) {
      const bx = flat[i * 3]!;
      const by = flat[i * 3 + 1]!;
      if (distToSegment(q, { x: ax, y: ay }, { x: bx, y: by }) <= reach) return true;
      ax = bx;
      ay = by;
    }
    return false;
  },

  draw(item: StrokeItem, dc: DrawContext, rc: RenderContext) {
    const path = outlineOf(item, rc.smoothing);
    dc.transform(placementMatrix(item));
    // A highlighter multiplies with what is under it (the ink on this layer). It is one filled
    // outline, so crossing itself does not darken it; only other items do.
    if (item.props.tool === 'highlighter') dc.setBlend('multiply');
    dc.fillPath(path, {
      color: resolveColor(item.props.style.color, rc.theme),
      opacity: item.props.style.opacity * item.opacity,
    });
  },
};
