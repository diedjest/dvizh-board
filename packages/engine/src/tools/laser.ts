/**
 * The Laser tool (ARCHITECTURE.md 13.1): a pointer for presenting. While the pointer is down it
 * leaves a trail that fades out 1.5 s after each part was made. The trail lives on the overlay (L5)
 * only. Nothing is stored: no record, no op, no undo step, and the wet layer is not used.
 */
import { PathBuilder, type DrawContext } from '@dvizh/draw';
import { resolveColor } from '@dvizh/render';
import type { BoardPointerEvent } from '../input/types';
import { LaserTrail, laserAlpha, type LaserSegment } from '../ink/laser-trail';
import { IDLE, Tool, ToolState, type ToolContext } from './tool';

export const LASER_TOOL_ID = 'laser';

/** Width of the trail in CSS pixels, from its oldest part to its newest. */
export const LASER_MIN_WIDTH_PX = 2;
export const LASER_MAX_WIDTH_PX = 6;
/** Radius of the dot at the pointer while it is down, in CSS pixels. */
export const LASER_DOT_RADIUS_PX = 7;

/** The child state while the pointer is down. */
export class LaserPointing extends ToolState {
  #pointerId = -1;
  /** Kept from `enter`: the tool lets go of a leaving state (`parent` is null in `exit`). */
  #owner: LaserTool | null = null;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'crosshair';
  }

  override enter(info?: unknown): void {
    const e = info as BoardPointerEvent;
    this.#pointerId = e.pointerId;
    this.#owner = this.parent instanceof LaserTool ? this.parent : null;
    this.#add(e);
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId === this.#pointerId) this.#add(e);
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    this.#add(e);
    this.transition(IDLE);
  }

  override onCancel(): void {
    // Esc or a second finger: the trail goes at once rather than fading.
    const tool = this.#owner;
    if (tool !== null) {
      tool.trail.clear();
      tool.pointer = null;
    }
    this.ctx.overlay.invalidate();
  }

  override exit(): void {
    const tool = this.#owner;
    if (tool !== null) {
      tool.trail.lift();
      tool.pointer = null;
    }
    this.ctx.overlay.invalidate();
  }

  #add(e: BoardPointerEvent): void {
    const tool = this.#owner;
    if (tool === null) return;
    const now = this.ctx.ink.now();
    for (const sample of e.samples) tool.trail.add(sample.world.x, sample.world.y, now);
    tool.pointer = { x: e.world.x, y: e.world.y };
    this.ctx.overlay.invalidate();
  }
}

export class LaserTool extends Tool {
  readonly id: string = LASER_TOOL_ID;
  /** The trail. It belongs to the session: it is not in the document and is never saved. */
  readonly trail = new LaserTrail();
  /** Where the pointer is while it is down (world coordinates), for the dot; null otherwise. */
  pointer: { readonly x: number; readonly y: number } | null = null;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.children = { pointing: LaserPointing };
    this.cursor = 'crosshair';
  }

  override onPointerDown(e: BoardPointerEvent): void {
    if (e.button !== 0) return;
    this.transition('pointing', e);
  }

  override exit(): void {
    this.trail.clear();
    this.pointer = null;
    this.ctx.overlay.invalidate();
  }

  /**
   * Draws the trail on the overlay. While anything is still visible it asks for another frame, so
   * the fade runs by itself and stops, leaving the board idle, as soon as the trail is gone.
   */
  override drawOverlay(dc: DrawContext): void {
    const now = this.ctx.ink.now();
    const trail = this.trail;
    trail.prune(now);
    const fading = !trail.isEmpty(now);
    const pointer = this.pointer;
    if (!fading && pointer === null) return;

    const camera = this.ctx.camera.camera;
    const color = resolveColor({ token: 'ink.red' }, this.ctx.ink.theme());
    dc.save();
    try {
      for (const segment of trail.segments(now)) {
        const a = camera.worldToScreen({ x: segment.x0, y: segment.y0 });
        const b = camera.worldToScreen({ x: segment.x1, y: segment.y1 });
        dc.strokePath(new PathBuilder().moveTo(a.x, a.y).lineTo(b.x, b.y).build(), {
          color,
          width: widthFor(segment),
          dash: 'solid',
          opacity: segment.alpha,
          cap: 'butt',
          join: 'round',
        });
      }
      // The dot: full strength where the pointer is while it is down, else where the trail ended.
      const head = trail.head;
      const at = pointer ?? head;
      if (at !== null) {
        const alpha = pointer !== null ? 1 : laserAlpha(now - (head?.t ?? now), trail.fadeMs);
        if (alpha > 0) {
          const p = camera.worldToScreen({ x: at.x, y: at.y });
          dc.fillPath(new PathBuilder().circle(p.x, p.y, LASER_DOT_RADIUS_PX).build(), {
            color,
            opacity: alpha,
          });
        }
      }
    } finally {
      dc.restore();
    }
    // Part of the trail is still fading, so the next frame fades it further.
    if (fading) this.ctx.overlay.invalidate();
  }
}

function widthFor(segment: LaserSegment): number {
  return LASER_MIN_WIDTH_PX + (LASER_MAX_WIDTH_PX - LASER_MIN_WIDTH_PX) * segment.alpha;
}
