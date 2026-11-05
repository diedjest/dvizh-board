/**
 * The shape tools (ARCHITECTURE.md sections 6.4 and 13.1): line, arrow, double arrow, rectangle,
 * rounded rectangle, ellipse, triangle, right triangle, regular polygon and polyline.
 *
 * Every tool but the polyline is a drag from one corner (or end) to the other; the shape follows
 * the pointer on the overlay (L5), drawn by the same `ItemDef` that draws the finished shape, and
 * pointer up commits one `ShapeItem` in one transaction (one undo step). Shift constrains: lines
 * to multiples of 15 degrees, boxes to equal sides. A drag too small to see makes nothing.
 *
 * The polyline is a chain of clicks: each click adds a vertex, a double click or Enter finishes,
 * a click on the first vertex closes it, Backspace removes the last vertex, Esc discards it.
 */
import type { DrawContext } from '@dvizh/draw';
import type { Vec2 } from '@dvizh/geom2d';
import type { ShapeKind } from '@dvizh/render';
import type { ShapeItem } from '@dvizh/schema';
import {
  constrainPoint,
  dragGeometry,
  isBigEnough,
  polylineGeometry,
  type ShapeGeometry,
} from '../shapes/geometry';
import { shapeRecord } from '../shapes/records';
import { topIndexes } from '../ink/records';
import type { BoardKeyEvent, BoardPointerEvent } from '../input/types';
import { IDLE, Tool, ToolState, type ToolContext } from './tool';

/** The label a shape's transaction carries: what the history shows for the undo step. */
export const SHAPE_ADD_LABEL = 'shape.add';

/** A drag shorter than this many CSS pixels (on a side, or along a line) creates nothing. */
export const MIN_SHAPE_PX = 3;
/** A click this close (CSS pixels) to a polyline's first vertex closes the polyline. */
export const POLYLINE_CLOSE_PX = 8;

export interface ShapeToolSpec {
  /** The tool id; its command is `tool.<id>`. */
  readonly id: string;
  readonly kind: ShapeKind;
}

/** Every shape tool, in the order the rail lists them. */
export const SHAPE_TOOLS: readonly ShapeToolSpec[] = [
  { id: 'line', kind: 'line' },
  { id: 'arrow', kind: 'arrow' },
  { id: 'doubleArrow', kind: 'doubleArrow' },
  { id: 'rect', kind: 'rect' },
  { id: 'roundRect', kind: 'roundRect' },
  { id: 'ellipse', kind: 'ellipse' },
  { id: 'triangle', kind: 'triangle' },
  { id: 'rightTriangle', kind: 'rightTriangle' },
  { id: 'polygon', kind: 'regularPolygon' },
  { id: 'polyline', kind: 'polyline' },
];

function specOf(state: ToolState): ShapeToolSpec {
  const parent = state.parent;
  if (!(parent instanceof ShapeTool)) throw new Error('A shape state needs a shape tool');
  return parent.spec;
}

/** The draft record shown while the shape is being made. Never stored. */
function draftItem(ctx: ToolContext, kind: ShapeKind, geometry: ShapeGeometry): ShapeItem | null {
  const pageId = ctx.shapes.page();
  if (pageId === null) return null;
  return shapeRecord({
    kind,
    geometry,
    settings: ctx.shapes.settings.getState(),
    pageId,
    index: 'a0',
    newItemId: () => 'item:draft',
  });
}

function drawDraft(ctx: ToolContext, dc: DrawContext, draft: ShapeItem | null): void {
  if (draft === null) return;
  dc.save();
  try {
    dc.transform(ctx.camera.camera.matrix());
    ctx.shapes.draw(draft, dc);
  } finally {
    dc.restore();
  }
}

/** Adds the shape to the document as one transaction. Returns false when nothing was made. */
function commit(ctx: ToolContext, kind: ShapeKind, geometry: ShapeGeometry): boolean {
  const pageId = ctx.shapes.page();
  if (pageId === null || ctx.shapes.readOnly()) return false;
  if (!isBigEnough(kind, geometry, ctx.camera.camera.zoom, MIN_SHAPE_PX)) return false;
  const record = shapeRecord({
    kind,
    geometry,
    settings: ctx.shapes.settings.getState(),
    pageId,
    index: topIndexes(ctx.store, pageId, 1)[0] as string,
  });
  ctx.store.transact((tx) => tx.put(record), { label: SHAPE_ADD_LABEL });
  return true;
}

/** The child state while a box or line shape is dragged out. */
export class ShapeDragging extends ToolState {
  #pointerId = -1;
  #start: Vec2 = { x: 0, y: 0 };
  #end: Vec2 = { x: 0, y: 0 };
  #shift = false;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'crosshair';
  }

  override enter(info?: unknown): void {
    const e = info as BoardPointerEvent;
    this.#pointerId = e.pointerId;
    this.#start = e.world;
    this.#end = e.world;
    this.#shift = e.modifiers.shift;
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    this.#end = e.world;
    this.#shift = e.modifiers.shift;
    this.ctx.overlay.invalidate();
  }

  override onKeyDown(e: BoardKeyEvent): void {
    // Pressing Shift mid-drag constrains without waiting for the next move.
    if (e.key === 'Shift' && !this.#shift) {
      this.#shift = true;
      this.ctx.overlay.invalidate();
    }
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    this.#end = e.world;
    this.#shift = e.modifiers.shift;
    const kind = specOf(this).kind;
    try {
      commit(this.ctx, kind, this.#geometry(kind));
    } finally {
      this.transition(IDLE);
    }
  }

  override onCancel(): void {
    this.ctx.overlay.invalidate();
  }

  override drawOverlay(dc: DrawContext): void {
    const kind = specOf(this).kind;
    drawDraft(this.ctx, dc, draftItem(this.ctx, kind, this.#geometry(kind)));
  }

  #geometry(kind: ShapeKind): ShapeGeometry {
    return dragGeometry(kind, this.#start, this.#end, this.#shift);
  }
}

/** The child state while a polyline is being clicked out. */
export class PolylineChaining extends ToolState {
  #points: Vec2[] = [];
  #cursor: Vec2 | null = null;
  #shift = false;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'crosshair';
  }

  override enter(info?: unknown): void {
    const e = info as BoardPointerEvent;
    this.#points = [e.world];
    this.#cursor = null;
    this.#shift = e.modifiers.shift;
  }

  override onPointerDown(e: BoardPointerEvent): void {
    if (e.button !== 0) return;
    // The second press of a double click ends the chain; it must not add a vertex first.
    if (e.clickCount >= 2) return;
    this.#shift = e.modifiers.shift;
    const first = this.#points[0];
    const camera = this.ctx.camera.camera;
    if (first !== undefined && this.#points.length >= 3) {
      const a = camera.worldToScreen(first);
      if (Math.hypot(a.x - e.screen.x, a.y - e.screen.y) <= POLYLINE_CLOSE_PX) {
        this.#points.push({ ...first });
        this.#finish();
        return;
      }
    }
    this.#points.push(this.#constrained(e.world));
    this.#cursor = null;
    this.ctx.overlay.invalidate();
  }

  override onPointerMove(e: BoardPointerEvent): void {
    this.#shift = e.modifiers.shift;
    this.#cursor = this.#constrained(e.world);
    this.ctx.overlay.invalidate();
  }

  override onDoubleClick(): void {
    this.#finish();
  }

  override onKeyDown(e: BoardKeyEvent): void {
    if (e.key === 'Enter') {
      this.#finish();
    } else if (e.key === 'Backspace') {
      this.#points.pop();
      if (this.#points.length === 0) this.transition(IDLE);
      else this.ctx.overlay.invalidate();
    }
  }

  override onCancel(): void {
    this.#points = [];
    this.#cursor = null;
    this.ctx.overlay.invalidate();
  }

  override drawOverlay(dc: DrawContext): void {
    const pts = this.#cursor === null ? this.#points : [...this.#points, this.#cursor];
    if (pts.length < 2) return;
    drawDraft(this.ctx, dc, draftItem(this.ctx, 'polyline', polylineGeometry(pts)));
  }

  #constrained(world: Vec2): Vec2 {
    const last = this.#points[this.#points.length - 1];
    return last === undefined ? world : constrainPoint(last, world, this.#shift);
  }

  /** Commits the vertices so far (dropping repeats at the end) and returns to idle. */
  #finish(): void {
    const zoom = this.ctx.camera.camera.zoom;
    const pts: Vec2[] = [];
    for (const p of this.#points) {
      const prev = pts[pts.length - 1];
      if (prev === undefined || Math.hypot(p.x - prev.x, p.y - prev.y) * zoom >= 1) pts.push(p);
    }
    try {
      if (pts.length >= 2) commit(this.ctx, 'polyline', polylineGeometry(pts));
    } finally {
      this.#points = [];
      this.transition(IDLE);
    }
  }
}

export class ShapeTool extends Tool {
  readonly id: string;
  readonly spec: ShapeToolSpec;

  constructor(ctx: ToolContext, spec: ShapeToolSpec) {
    super(ctx);
    this.spec = spec;
    this.id = spec.id;
    this.children = { drag: ShapeDragging, chain: PolylineChaining };
    this.cursor = 'crosshair';
  }

  override onPointerDown(e: BoardPointerEvent): void {
    // The primary button, a finger, or a pen tip. A barrel button or eraser end is not a shape.
    if (e.button !== 0 || e.eraser) return;
    if (this.ctx.shapes.readOnly() || this.ctx.shapes.page() === null) return;
    this.transition(this.spec.kind === 'polyline' ? 'chain' : 'drag', e);
  }
}
