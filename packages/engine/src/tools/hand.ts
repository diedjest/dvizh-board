/**
 * The Hand tool: drag to pan. Wheel, Space-drag, middle-drag and two-finger gestures work with
 * every tool (see `GestureRecognizer`); this tool makes a plain drag pan too.
 */
import type { Vec2 } from '@dvizh/geom2d';
import type { BoardPointerEvent } from '../input/types';
import { IDLE, Tool, ToolState, type ToolContext } from './tool';

/** The child state while a drag is panning. */
export class HandPanning extends ToolState {
  #pointerId = -1;
  #last: Vec2 = { x: 0, y: 0 };

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'grabbing';
  }

  override enter(info?: unknown): void {
    const e = info as BoardPointerEvent;
    this.#pointerId = e.pointerId;
    this.#last = e.screen;
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    this.ctx.camera.panBy(e.screen.x - this.#last.x, e.screen.y - this.#last.y);
    this.#last = e.screen;
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId === this.#pointerId) this.transition(IDLE);
  }

  // Panning only moves the view, and what was moved stays moved. Cancelling stops the drag (the
  // tool returns to idle) without jumping the view back.
}

export class HandTool extends Tool {
  readonly id = 'hand';

  constructor(ctx: ToolContext) {
    super(ctx);
    this.children = { panning: HandPanning };
    this.cursor = 'grab';
  }

  override onPointerDown(e: BoardPointerEvent): void {
    // The primary button, or a pen or finger touching down. Other buttons are not ours.
    if (e.button !== 0) return;
    this.transition('panning', e);
  }
}
