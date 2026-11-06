/**
 * Drawing the selection on the overlay (L5): outlines of the selected items, the frame with its
 * handles, the marquee and the lasso. Everything is drawn in screen space (CSS pixels) through
 * `DrawContext`, with colors taken from the theme's tokens.
 */
import { PathBuilder, type DrawContext, type PathData } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';
import {
  localToWorld,
  resolveColor,
  type Camera,
  type ItemCtx,
  type ItemDefRegistry,
} from '@dvizh/render';
import type { AnyItem, Theme } from '@dvizh/schema';
import {
  HANDLE_PX,
  frameCorners,
  frameHandles,
  itemCorners,
  type SelectionFrame,
} from './geometry';

/** Beyond this many selected items only the frame is drawn, to keep the overlay cheap. */
export const MAX_ITEM_OUTLINES = 300;

const ACCENT = { token: 'ink.blue' } as const;

function ringPath(points: readonly Vec2[], closed: boolean): PathData {
  const b = new PathBuilder();
  points.forEach((p, i) => (i === 0 ? b.moveTo(p.x, p.y) : b.lineTo(p.x, p.y)));
  if (closed) b.close();
  return b.build();
}

export interface SelectionDrawInput {
  readonly camera: Camera;
  readonly theme: Theme;
  readonly registry: ItemDefRegistry;
  readonly ctx: ItemCtx;
  /** Every selected item. */
  readonly items: readonly AnyItem[];
  /** The frame of the items that can be changed, or null. */
  readonly frame: SelectionFrame | null;
  /** Whether the frame's handles are drawn. */
  readonly handles: boolean;
}

/** Draws the outlines of the selected items, then the frame and its handles. */
export function drawSelection(dc: DrawContext, input: SelectionDrawInput): void {
  const { camera, theme, registry, ctx, items, frame } = input;
  const accent = resolveColor(ACCENT, theme);
  const toScreen = (p: Vec2): Vec2 => camera.worldToScreen(p);

  dc.save();
  try {
    // A lone item that has a frame is outlined by the frame itself.
    const outlineItems = items.length > 1 || frame === null;
    if (outlineItems && items.length <= MAX_ITEM_OUTLINES) {
      for (const item of items) {
        const corners = itemCorners(item, registry, ctx);
        if (corners.length === 0) continue;
        dc.strokePath(ringPath(corners.map(toScreen), true), {
          color: accent,
          width: 1,
          // A locked item is outlined with a dashed line: it will not move.
          dash: item.locked ? 'dashed' : 'solid',
          opacity: 0.6,
          cap: 'butt',
          join: 'miter',
        });
      }
    }
    if (frame === null) return;

    const corners = frameCorners(frame).map(toScreen);
    dc.strokePath(ringPath(corners, true), {
      color: accent,
      width: 1.5,
      dash: 'solid',
      opacity: 0.9,
      cap: 'butt',
      join: 'miter',
    });
    if (!input.handles) return;

    const zoom = camera.zoom;
    const handles = frameHandles(frame, zoom);
    const rotation = frame.place.rotation;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const half = HANDLE_PX / 2;
    const paper = theme.background.paper;
    for (const handle of handles) {
      const c = toScreen(localToWorld(frame.place, handle.local));
      if (handle.id === 'rotate') {
        // A stem from the middle of the top edge to the handle.
        const top = toScreen(localToWorld(frame.place, { x: handle.local.x, y: frame.box.y }));
        dc.strokePath(new PathBuilder().moveTo(top.x, top.y).lineTo(c.x, c.y).build(), {
          color: accent,
          width: 1,
          dash: 'solid',
          opacity: 0.7,
          cap: 'butt',
          join: 'miter',
        });
        const circle = new PathBuilder().circle(c.x, c.y, half + 1).build();
        dc.fillPath(circle, { color: paper, opacity: 1 });
        dc.strokePath(circle, {
          color: accent,
          width: 1.5,
          dash: 'solid',
          opacity: 1,
          cap: 'butt',
          join: 'round',
        });
        continue;
      }
      // A square turned with the frame.
      const square = [
        { x: -half, y: -half },
        { x: half, y: -half },
        { x: half, y: half },
        { x: -half, y: half },
      ].map((v) => ({ x: c.x + cos * v.x - sin * v.y, y: c.y + sin * v.x + cos * v.y }));
      const path = ringPath(square, true);
      dc.fillPath(path, { color: paper, opacity: 1 });
      dc.strokePath(path, {
        color: accent,
        width: 1.5,
        dash: 'solid',
        opacity: 1,
        cap: 'butt',
        join: 'miter',
      });
    }
  } finally {
    dc.restore();
  }
}

/** Draws the marquee rectangle (world coordinates in, screen drawing). */
export function drawMarquee(
  dc: DrawContext,
  camera: Camera,
  theme: Theme,
  rect: Rect,
  crossing: boolean,
): void {
  const a = camera.worldToScreen({ x: rect.x, y: rect.y });
  const b = camera.worldToScreen({ x: rect.x + rect.w, y: rect.y + rect.h });
  const path = new PathBuilder().rect(a.x, a.y, b.x - a.x, b.y - a.y).build();
  const accent = resolveColor(ACCENT, theme);
  dc.save();
  try {
    dc.fillPath(path, { color: accent, opacity: 0.08 });
    dc.strokePath(path, {
      color: accent,
      width: 1,
      // Dashed for a crossing marquee (touches), solid for a window (encloses).
      dash: crossing ? 'dashed' : 'solid',
      opacity: 0.8,
      cap: 'butt',
      join: 'miter',
    });
  } finally {
    dc.restore();
  }
}

/** Draws the lasso path (world points in, screen drawing), closed back to its start. */
export function drawLasso(
  dc: DrawContext,
  camera: Camera,
  theme: Theme,
  points: readonly Vec2[],
): void {
  if (points.length < 2) return;
  const screen = points.map((p) => camera.worldToScreen(p));
  const accent = resolveColor(ACCENT, theme);
  dc.save();
  try {
    dc.fillPath(ringPath(screen, true), { color: accent, opacity: 0.08 });
    dc.strokePath(ringPath(screen, false), {
      color: accent,
      width: 1.5,
      dash: 'solid',
      opacity: 0.9,
      cap: 'round',
      join: 'round',
    });
    const first = screen[0] as Vec2;
    const last = screen[screen.length - 1] as Vec2;
    dc.strokePath(new PathBuilder().moveTo(last.x, last.y).lineTo(first.x, first.y).build(), {
      color: accent,
      width: 1,
      dash: 'dashed',
      opacity: 0.6,
      cap: 'butt',
      join: 'round',
    });
  } finally {
    dc.restore();
  }
}
