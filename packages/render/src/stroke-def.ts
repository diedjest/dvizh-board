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
import {
  StrokePropsSchema,
  decodeStrokePoints,
  encodeStrokePoints,
  type StrokeItem,
} from '@dvizh/schema';
import { axisMap, distToSegment, localToWorld, placementMatrix, worldToLocal } from './geometry';
import type { ItemDef, RenderContext, ResizeInfo } from './item-def';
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

/** An outline has at most this many points; a longer stroke is sampled at an even stride. */
const MAX_OUTLINE_POINTS = 256;

/**
 * Resizes a stroke by rewriting its stored points and bounds in one patch. A stroke has no scale
 * field, so the geometry itself changes; the width stays as styled and pressure is untouched. The
 * new bounds are measured from the points as they are stored (Float32), so they match them exactly.
 */
function resizeStroke(item: StrokeItem, { from, to }: ResizeInfo): Partial<StrokeItem> {
  const flat = pointsOf(item);
  if (flat.length === 0) return {};
  const mx = axisMap(from.x, from.w, to.x, to.w);
  const my = axisMap(from.y, from.h, to.y, to.h);
  const out = new Float32Array(flat.length);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < flat.length; i += 3) {
    // Rounded to Float32 first, so the bounds are those of the points that will be stored.
    const x = Math.fround(mx.map(flat[i]!));
    const y = Math.fround(my.map(flat[i + 1]!));
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = flat[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    props: {
      ...item.props,
      points: encodeStrokePoints(out),
      bounds: [minX, minY, maxX, maxY],
    },
  };
}

export const strokeDef: ItemDef<StrokeItem> = {
  type: 'stroke',
  schema: StrokePropsSchema,

  bounds: (item) => strokeWorldBounds(item),

  localBox(item) {
    const [x0, y0, x1, y1] = item.props.bounds;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  },

  onResize: resizeStroke,

  outline(item) {
    const flat = pointsOf(item);
    const count = flat.length / 3;
    const stride = Math.max(1, Math.ceil(count / MAX_OUTLINE_POINTS));
    const out: Vec2[] = [];
    for (let i = 0; i < count; i += stride) {
      out.push(localToWorld(item, { x: flat[i * 3]!, y: flat[i * 3 + 1]! }));
    }
    if (count > 0 && (count - 1) % stride !== 0) {
      out.push(localToWorld(item, { x: flat[(count - 1) * 3]!, y: flat[(count - 1) * 3 + 1]! }));
    }
    return out;
  },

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
