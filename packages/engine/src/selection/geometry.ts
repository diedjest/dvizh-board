/**
 * Selection geometry (ARCHITECTURE.md sections 10.6 and 13.1). Pure: no store, no DOM.
 *
 * A selection is shown with a frame: a box in a local space with a handle on each corner, each
 * edge, and above the top edge for rotating. One selected item gets its own frame, so the box and
 * the handles turn with a rotated item and stay on its sides. Several items get a frame with no
 * rotation around all of them.
 *
 * Items have no scale field, so every change is a patch to ordinary fields:
 * - move: `x`, `y`;
 * - rotate: `rotation`, and `x`, `y` so the item turns about the pivot;
 * - resize: whatever the item's `onResize` returns (a stroke rewrites its points and bounds, a
 *   shape its size and origin). The frame's box is stretched to a new box (`BoxMap`). A single
 *   item stretches exactly along its own axes. For several items, an item that is turned against
 *   the frame cannot be sheared (an item cannot be), so its centre follows the map and each of its
 *   own axes takes the length the map gives that axis: exact when the map is uniform or the item
 *   lines up with the frame, the nearest rigid result otherwise.
 *
 * Nothing here compares floats with `===` except where a value is exactly known (a handle that
 * does not move an axis).
 */
import type { Rect, Vec2 } from '@dvizh/geom2d';
import {
  EPS,
  axisMap,
  localToWorld,
  pointInPolygon,
  worldToLocal,
  type ItemCtx,
  type ItemDefRegistry,
  type Placement,
} from '@dvizh/render';
import type { AnyItem } from '@dvizh/schema';

/** Side of a handle's square, in CSS pixels. */
export const HANDLE_PX = 8;
/** How far above the top edge the rotation handle sits, in CSS pixels. */
export const ROTATE_OFFSET_PX = 24;
/** A pointer within this many CSS pixels of a handle's centre grabs it (mouse). */
export const HANDLE_HIT_PX = 10;
/** The same for a finger or a pen tip. */
export const HANDLE_HIT_TOUCH_PX = 16;
/** A box with less extent than this (world units) on an axis cannot be resized along it. */
export const MIN_AXIS_EXTENT = 1e-3;
/** A resize never makes an axis shorter than this many CSS pixels (or than it already was). */
export const MIN_RESIZE_PX = 2;
/** A resize never makes an axis longer than this (world units); keeps stored numbers finite. */
export const MAX_EXTENT = 1e7;
/** Shift snaps rotation to multiples of this angle. */
export const ROTATE_STEP = Math.PI / 12;
/** An edge handle is shown only when its edge is at least this long on screen (CSS pixels). */
export const EDGE_HANDLE_MIN_PX = 3 * HANDLE_PX;

export type ResizeHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type HandleId = ResizeHandleId | 'rotate';

/** The sign of the edge a handle moves on each axis: -1 left/top, +1 right/bottom, 0 none. */
const AXES: Readonly<Record<ResizeHandleId, readonly [number, number]>> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

export function handleAxes(id: ResizeHandleId): readonly [number, number] {
  return AXES[id];
}

export function isResizeHandle(id: HandleId): id is ResizeHandleId {
  return id !== 'rotate';
}

// --- Frame ----------------------------------------------------------------------------------

export interface SelectionFrame {
  /** Where the frame's local space sits in the world. */
  readonly place: Placement;
  /** The box, in the frame's local space. */
  readonly box: Rect;
  /** Every selected item can be resized (otherwise only the rotation handle is offered). */
  readonly resizable: boolean;
}

export const WORLD_PLACE: Placement = Object.freeze({ x: 0, y: 0, rotation: 0 });

function rectCorners(r: Rect): Vec2[] {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
}

/** The corners of a frame's box in the world, clockwise from the top-left. */
export function frameCorners(frame: SelectionFrame): Vec2[] {
  return rectCorners(frame.box).map((p) => localToWorld(frame.place, p));
}

/** The centre of a frame's box in the world: the pivot of a rotation. */
export function frameCenter(frame: SelectionFrame): Vec2 {
  return localToWorld(frame.place, {
    x: frame.box.x + frame.box.w / 2,
    y: frame.box.y + frame.box.h / 2,
  });
}

/**
 * The four corners of an item's geometry box in the world (turned with the item), or the corners
 * of its world bounds for an item whose definition has no local box. Empty for an unknown type.
 */
export function itemCorners(item: AnyItem, registry: ItemDefRegistry, ctx: ItemCtx): Vec2[] {
  const box = registry.localBox(item, ctx);
  if (box !== undefined) return rectCorners(box).map((p) => localToWorld(item, p));
  const bounds = registry.bounds(item, ctx);
  // A group with nothing in it has no bounds (non-finite): it has no corners either.
  if (bounds === undefined || !Number.isFinite(bounds.x + bounds.y + bounds.w + bounds.h))
    return [];
  return rectCorners(bounds);
}

/**
 * The frame for the items that can be changed, or null for none. One item with a local box gets a
 * frame of its own; anything else gets the world-aligned box around the items' geometry boxes.
 */
export function computeFrame(
  items: readonly AnyItem[],
  registry: ItemDefRegistry,
  ctx: ItemCtx,
): SelectionFrame | null {
  if (items.length === 0) return null;
  if (items.length === 1) {
    const item = items[0] as AnyItem;
    const box = registry.localBox(item, ctx);
    if (box !== undefined) {
      return {
        place: { x: item.x, y: item.y, rotation: item.rotation },
        box,
        resizable: registry.canResize(item),
      };
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    for (const c of itemCorners(item, registry, ctx)) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
  }
  if (!(minX <= maxX && minY <= maxY)) return null;
  return {
    place: WORLD_PLACE,
    box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    resizable: items.every((item) => registry.canResize(item)),
  };
}

// --- Handles --------------------------------------------------------------------------------

export interface FrameHandle {
  readonly id: HandleId;
  /** Position in the frame's local space. */
  readonly local: Vec2;
}

/** The handles to offer for `frame` at camera zoom `zoom`. Corners come first, then edges. */
export function frameHandles(frame: SelectionFrame, zoom: number): FrameHandle[] {
  const { box } = frame;
  const xr = frame.resizable && box.w > MIN_AXIS_EXTENT;
  const yr = frame.resizable && box.h > MIN_AXIS_EXTENT;
  const out: FrameHandle[] = [];
  const at = (id: ResizeHandleId): void => {
    const [hx, hy] = AXES[id];
    out.push({
      id,
      local: { x: box.x + ((hx + 1) / 2) * box.w, y: box.y + ((hy + 1) / 2) * box.h },
    });
  };
  if (xr && yr) for (const id of ['nw', 'ne', 'se', 'sw'] as const) at(id);
  // An edge handle needs room between the corners; a box with no extent on the other axis has no
  // corners, so its edge handles are always offered.
  if (yr && (!xr || box.w * zoom >= EDGE_HANDLE_MIN_PX)) {
    at('n');
    at('s');
  }
  if (xr && (!yr || box.h * zoom >= EDGE_HANDLE_MIN_PX)) {
    at('e');
    at('w');
  }
  out.push({
    id: 'rotate',
    local: { x: box.x + box.w / 2, y: box.y - ROTATE_OFFSET_PX / zoom },
  });
  return out;
}

/**
 * The handle under `screen` (CSS pixels), or null. `toScreen` maps a world point to the screen.
 * The nearest handle within `hitPx` wins; on a tie the earlier one (a corner) does.
 */
export function pickHandle(
  frame: SelectionFrame,
  zoom: number,
  toScreen: (world: Vec2) => Vec2,
  screen: Vec2,
  hitPx: number,
): FrameHandle | null {
  let best: FrameHandle | null = null;
  let bestDistance = Infinity;
  for (const handle of frameHandles(frame, zoom)) {
    const p = toScreen(localToWorld(frame.place, handle.local));
    const d = Math.hypot(p.x - screen.x, p.y - screen.y);
    if (d <= hitPx && d < bestDistance) {
      best = handle;
      bestDistance = d;
    }
  }
  return best;
}

/** The CSS cursor for a resize handle on a frame turned by `rotation` radians. */
export function resizeCursor(id: ResizeHandleId, rotation: number): string {
  const [hx, hy] = AXES[id];
  const angle = Math.atan2(hy, hx) + rotation;
  // Directions an eighth of a turn apart; a cursor is the same for opposite directions.
  const bucket = (((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return (['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const)[bucket];
}

// --- Resize ---------------------------------------------------------------------------------

export interface ResizeOptions {
  /** Keep the proportions of the box. */
  readonly shift: boolean;
  /** The shortest an axis may become, in world units (it may stay shorter if it already was). */
  readonly minSize: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/**
 * The box `box` becomes when `handle` is dragged to `q` (a point in the frame's local space). The
 * opposite side stays where it is, and an axis never flips: dragging past the opposite side stops
 * at the minimum size. With `shift` the proportions are kept: a corner follows whichever axis the
 * pointer has stretched more, an edge scales the other axis about the box's middle. An axis with
 * no extent is never changed.
 */
export function resizeBox(
  box: Rect,
  handle: ResizeHandleId,
  q: Vec2,
  options: ResizeOptions,
): Rect {
  const [hx, hy] = AXES[handle];
  const xr = box.w > MIN_AXIS_EXTENT;
  const yr = box.h > MIN_AXIS_EXTENT;
  const canX = hx !== 0 && xr;
  const canY = hy !== 0 && yr;

  let sx = 1;
  let sy = 1;
  if (canX) sx = (hx > 0 ? q.x - box.x : box.x + box.w - q.x) / box.w;
  if (canY) sy = (hy > 0 ? q.y - box.y : box.y + box.h - q.y) / box.h;
  if (!Number.isFinite(sx)) sx = 1;
  if (!Number.isFinite(sy)) sy = 1;

  const loX = xr ? Math.min(1, options.minSize / box.w) : 1;
  const hiX = xr ? Math.max(1, MAX_EXTENT / box.w) : 1;
  const loY = yr ? Math.min(1, options.minSize / box.h) : 1;
  const hiY = yr ? Math.max(1, MAX_EXTENT / box.h) : 1;

  if (options.shift) {
    const s = canX && canY ? Math.max(sx, sy) : canX ? sx : canY ? sy : 1;
    const lo = Math.max(xr ? loX : 0, yr ? loY : 0);
    const hi = Math.min(xr ? hiX : Infinity, yr ? hiY : Infinity);
    sx = clamp(s, lo, hi);
    sy = sx;
  } else {
    sx = clamp(sx, loX, hiX);
    sy = clamp(sy, loY, hiY);
  }

  const w = box.w * sx;
  const h = box.h * sy;
  const x =
    hx > 0 ? box.x : hx < 0 ? box.x + box.w - w : options.shift ? box.x + (box.w - w) / 2 : box.x;
  const y =
    hy > 0 ? box.y : hy < 0 ? box.y + box.h - h : options.shift ? box.y + (box.h - h) / 2 : box.y;
  return { x, y, w, h };
}

// --- Patches --------------------------------------------------------------------------------

/** The fields of an item a selection change replaces. `props` is given whole. */
export interface ItemPatch {
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
  readonly props?: unknown;
}

/** An angle in radians as the equivalent one in (-pi, pi]. */
export function normalizeAngle(angle: number): number {
  const turns = Math.round(angle / (2 * Math.PI));
  const a = angle - turns * 2 * Math.PI;
  return a <= -Math.PI ? a + 2 * Math.PI : a;
}

/** `angle` rounded to a multiple of `step`. */
export function snapAngle(angle: number, step: number = ROTATE_STEP): number {
  return Math.round(angle / step) * step;
}

export function translatePatch(item: AnyItem, dx: number, dy: number): ItemPatch {
  return { x: item.x + dx, y: item.y + dy };
}

/**
 * Turns an item by `delta` radians about `pivot`: every point of the item moves as the world does
 * under that rotation. With a `delta` of exactly zero the item's own values come back unchanged.
 */
export function rotatePatch(item: AnyItem, pivot: Vec2, delta: number): ItemPatch {
  if (delta === 0) return { x: item.x, y: item.y, rotation: item.rotation };
  const cos = Math.cos(delta);
  const sin = Math.sin(delta);
  const dx = item.x - pivot.x;
  const dy = item.y - pivot.y;
  return {
    x: pivot.x + cos * dx - sin * dy,
    y: pivot.y + sin * dx + cos * dy,
    rotation: normalizeAngle(item.rotation + delta),
  };
}

/**
 * The patch that resizes `item` when the frame's box `from` is stretched to `to` (both in the
 * local space of `frame`). See the module comment for what happens to an item that is turned
 * against the frame. An item that cannot be resized is moved by what its centre moves.
 */
export function resizePatch(
  item: AnyItem,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  frame: Placement,
  from: Rect,
  to: Rect,
): ItemPatch {
  const mx = axisMap(from.x, from.w, to.x, to.w);
  const my = axisMap(from.y, from.h, to.y, to.h);
  const map = (p: Vec2): Vec2 => {
    const q = worldToLocal(frame, p);
    return localToWorld(frame, { x: mx.map(q.x), y: my.map(q.y) });
  };

  const box = registry.localBox(item, ctx);
  const bounds = box === undefined ? registry.bounds(item, ctx) : undefined;
  const centerLocal: Vec2 | undefined =
    box !== undefined
      ? { x: box.x + box.w / 2, y: box.y + box.h / 2 }
      : bounds === undefined
        ? undefined
        : worldToLocal(item, { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 });
  if (centerLocal === undefined) return {};
  const center = localToWorld(item, centerLocal);
  const moved = map(center);

  if (box === undefined || !registry.canResize(item)) {
    return { x: item.x + (moved.x - center.x), y: item.y + (moved.y - center.y) };
  }

  // How the map stretches the item's own axes. The item's x axis in the frame's coordinates is at
  // `angle` to the frame's; the map is diagonal there, so the length it gives that axis is:
  const angle = item.rotation - frame.rotation;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const kx = Math.hypot(mx.scale * cos, my.scale * sin);
  const ky = Math.hypot(mx.scale * sin, my.scale * cos);

  const target = worldToLocal(item, moved);
  const w = kx * box.w;
  const h = ky * box.h;
  const patch = registry.resize(item, {
    from: box,
    to: { x: target.x - w / 2, y: target.y - h / 2, w, h },
  });
  return patch ?? {};
}

// --- Picking by area ------------------------------------------------------------------------

function insideRect(p: Vec2, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** True when the segment `a`-`b` has a point in the closed rectangle `r` (Liang-Barsky). */
export function segmentTouchesRect(a: Vec2, b: Vec2, r: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p: number, q: number): boolean => {
    // Parallel to this edge (or a point): inside when on the inner side, to within rounding.
    if (Math.abs(p) < EPS) return q >= -EPS;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return (
    clip(-dx, a.x - r.x) &&
    clip(dx, r.x + r.w - a.x) &&
    clip(-dy, a.y - r.y) &&
    clip(dy, r.y + r.h - a.y) &&
    t0 <= t1
  );
}

/** The outline used for area picking: the definition's, else the item's box as a closed ring. */
function outlineOf(item: AnyItem, registry: ItemDefRegistry, ctx: ItemCtx): Vec2[] {
  const outline = registry.outline(item, ctx);
  if (outline !== undefined && outline.length > 0) return outline;
  const corners = itemCorners(item, registry, ctx);
  const first = corners[0];
  return first === undefined ? [] : [...corners, first];
}

/** Window selection: every corner of the item's geometry box lies inside `rect`. */
export function insideWindow(
  item: AnyItem,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  rect: Rect,
): boolean {
  const corners = itemCorners(item, registry, ctx);
  return corners.length > 0 && corners.every((c) => insideRect(c, rect));
}

/** Crossing selection: the item's outline has a point in `rect`. */
export function touchesWindow(
  item: AnyItem,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  rect: Rect,
): boolean {
  const ring = outlineOf(item, registry, ctx);
  if (ring.some((p) => insideRect(p, rect))) return true;
  for (let i = 0; i + 1 < ring.length; i += 1) {
    if (segmentTouchesRect(ring[i] as Vec2, ring[i + 1] as Vec2, rect)) return true;
  }
  return false;
}

/** Lasso selection: every point of the item's outline lies inside the polygon. */
export function insideLasso(
  item: AnyItem,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  polygon: readonly Vec2[],
): boolean {
  if (polygon.length < 3) return false;
  const ring = outlineOf(item, registry, ctx);
  return ring.length > 0 && ring.every((p) => pointInPolygon(p, polygon));
}

/** The smallest rectangle around `points`, or null for none. */
export function boundsOfPoints(points: readonly Vec2[]): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return minX <= maxX ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null;
}
