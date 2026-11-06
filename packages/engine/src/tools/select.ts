/**
 * The Select and Lasso tools (ARCHITECTURE.md sections 11.3 and 13.1): picking, area selection,
 * move, resize and rotate. They are one machine; the tools differ only in what a drag on empty
 * space does (a marquee, or a lasso).
 *
 * Press on a handle: resize or rotate. Press on an item: select it (Shift adds or removes it),
 * and a drag moves the selection. Press on empty space: clear the selection (unless Shift) and
 * drag out a marquee or lasso.
 *
 * Selection is session state (`SessionStore`), never the document. The changes a drag makes are
 * real document writes at frame rate inside one store mark (section 7.3): releasing squashes them
 * into a single undo step, Esc bails to the mark and restores the exact prior state. Locked items
 * are selectable but never changed.
 */
import type { DrawContext } from '@dvizh/draw';
import type { Rect, Vec2 } from '@dvizh/geom2d';
import { worldToLocal } from '@dvizh/render';
import type { AnyItem, ItemId } from '@dvizh/schema';
import type { MarkId } from '@dvizh/store';
import type { BoardKeyEvent, BoardPointerEvent } from '../input/types';
import { applyPlan, existingItems, type Plan } from '../selection/apply';
import {
  HANDLE_HIT_PX,
  HANDLE_HIT_TOUCH_PX,
  MIN_RESIZE_PX,
  boundsOfPoints,
  computeFrame,
  frameCenter,
  handleAxes,
  insideLasso,
  insideWindow,
  isResizeHandle,
  normalizeAngle,
  pickHandle,
  resizeBox,
  resizeCursor,
  resizePatch,
  rotatePatch,
  snapAngle,
  touchesWindow,
  translatePatch,
  type HandleId,
  type ResizeHandleId,
  type SelectionFrame,
} from '../selection/geometry';
import { drawLasso, drawMarquee, drawSelection } from '../selection/overlay';
import { isFree, isGroup, leavesOf } from '../selection/tree';
import { IDLE, Tool, ToolState, type ToolContext } from './tool';

export const SELECT_TOOL_ID = 'select';
export const LASSO_TOOL_ID = 'lasso';
/** The tools that show and edit the selection. Choosing any other tool clears the selection. */
export const SELECTION_TOOL_IDS: ReadonlySet<string> = new Set([SELECT_TOOL_ID, LASSO_TOOL_ID]);

/** The labels of the undo steps the drags leave. */
export const SELECTION_MOVE_LABEL = 'selection.move';
export const SELECTION_RESIZE_LABEL = 'selection.resize';
export const SELECTION_ROTATE_LABEL = 'selection.rotate';

/** A press moves this far (CSS pixels) before it counts as a drag. */
export const DRAG_SLOP_PX = 3;
/** A lasso point is kept only when it is this far (CSS pixels) from the last one. */
export const LASSO_SPACING_PX = 2;
/** Live lasso and marquee updates are skipped when more items than this are candidates. */
const MAX_LIVE_CANDIDATES = 300;

/** What the tool knows about the selection at this moment. */
export interface SelectionSnapshot {
  /** The selected items that exist, in selection order. */
  readonly items: readonly AnyItem[];
  /** Those that can be changed, as the items the user selected: a group counts as one. */
  readonly roots: readonly AnyItem[];
  /**
   * What a drag changes: the geometry of the unlocked selected items, on a board that can be
   * edited. A group is replaced by the items inside it (a group has no transform of its own).
   */
  readonly movable: readonly AnyItem[];
  /** The frame around the movable items, or null. */
  readonly frame: SelectionFrame | null;
}

interface PressInfo {
  readonly event: BoardPointerEvent;
  readonly hit: AnyItem;
}
interface DragInfo {
  readonly event: BoardPointerEvent;
  /** Where the press happened, in the world. */
  readonly origin: Vec2;
  readonly items: readonly AnyItem[];
}
interface HandleInfo {
  readonly event: BoardPointerEvent;
  readonly frame: SelectionFrame;
  readonly handle: HandleId;
  readonly items: readonly AnyItem[];
}
interface AreaInfo {
  readonly event: BoardPointerEvent;
  /** The selection before the press, restored by Esc. */
  readonly previous: readonly ItemId[];
}

function unique(ids: readonly ItemId[]): ItemId[] {
  return [...new Set(ids)];
}

/** Base of the tool's child states: reaches the owning tool and the common queries. */
abstract class SelectionState extends ToolState {
  /** Kept from `enter`: the tool lets go of a leaving state (`parent` is null in `exit`). */
  protected owner: SelectionTool | null = null;

  protected get tool(): SelectionTool {
    const owner = this.owner ?? this.parent;
    if (!(owner instanceof SelectionTool)) throw new Error('A selection state needs its tool');
    return owner;
  }

  override enter(info?: unknown): void {
    this.owner = this.parent instanceof SelectionTool ? this.parent : null;
    this.begin(info);
  }

  /** Called by `enter` once the owner is known. */
  protected begin(info?: unknown): void;
  protected begin(): void {}

  protected get zoom(): number {
    return this.ctx.camera.camera.zoom;
  }
}

/** The state while the pointer is down on an item and has not (yet) moved far enough to drag. */
class Pressing extends SelectionState {
  #pointerId = -1;
  #start: Vec2 = { x: 0, y: 0 };
  #hit: AnyItem | null = null;
  #wasSelected = false;
  #shift = false;
  #dragged = false;
  /** Where the drag starts: the press, so the item does not jump by the slop. */
  #origin: Vec2 = { x: 0, y: 0 };

  protected override begin(info?: unknown): void {
    const { event, hit } = info as PressInfo;
    this.#pointerId = event.pointerId;
    this.#start = event.screen;
    this.#hit = hit;
    this.#shift = event.modifiers.shift;
    const session = this.ctx.session;
    const selection = session.getState().selection;
    this.#wasSelected = selection.includes(hit.id);
    if (!this.#wasSelected) {
      session.setSelection(this.#shift ? [...selection, hit.id] : [hit.id]);
    }
    this.#origin = event.world;
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId || this.#dragged) return;
    if (Math.hypot(e.screen.x - this.#start.x, e.screen.y - this.#start.y) < DRAG_SLOP_PX) return;
    this.#dragged = true;
    const movable = this.tool.snapshot().movable;
    // Dragging a locked item (or on a board that cannot be edited) does nothing.
    if (movable.length === 0) return;
    const info: DragInfo = { event: e, origin: this.#origin, items: movable };
    this.transition('moving', info);
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    const hit = this.#hit;
    if (!this.#dragged && hit !== null && this.#wasSelected) {
      // A click on an already selected item: Shift takes it out, a plain click narrows to it.
      const selection = this.ctx.session.getState().selection;
      if (this.#shift) this.ctx.session.setSelection(selection.filter((id) => id !== hit.id));
      else if (selection.length > 1) this.ctx.session.setSelection([hit.id]);
    }
    this.transition(IDLE);
  }
}

/** Shared by the three drags that write to the document inside a store mark. */
abstract class Transforming extends SelectionState {
  #mark: MarkId | null = null;
  protected pointerId = -1;
  protected abstract readonly label: string;

  /** Opens the mark. A drag that changes nothing leaves no undo step. */
  protected open(): void {
    this.#mark = this.ctx.store.mark(this.label);
  }

  protected write(plan: Plan): void {
    applyPlan(this.ctx.store, plan, this.label);
  }

  /** Ends the drag: squash into one undo step, or bail to the exact state before it. */
  protected close(keep: boolean): void {
    const mark = this.#mark;
    if (mark === null) return;
    this.#mark = null;
    if (keep) this.ctx.store.squashToMark(mark);
    else this.ctx.store.bailToMark(mark);
  }

  override onCancel(): void {
    this.close(false);
    this.ctx.overlay.invalidate();
  }

  override exit(): void {
    // Normally closed by pointer up or cancel. Anything else must not leave a mark open: an open
    // mark disables undo.
    this.close(false);
  }
}

/** Moving the selection. */
class Moving extends Transforming {
  protected readonly label = SELECTION_MOVE_LABEL;
  #items: readonly AnyItem[] = [];
  #origin: Vec2 = { x: 0, y: 0 };
  #last: Vec2 = { x: 0, y: 0 };
  #shift = false;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'move';
  }

  protected override begin(info?: unknown): void {
    const { event, origin, items } = info as DragInfo;
    this.pointerId = event.pointerId;
    this.#items = items;
    this.#origin = origin;
    this.#last = event.world;
    this.#shift = event.modifiers.shift;
    this.open();
    this.#update();
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    this.#update();
  }

  override onKeyDown(e: BoardKeyEvent): void {
    // Pressing Shift mid-drag locks the axis without waiting for the next move.
    if (e.key === 'Shift' && !this.#shift) {
      this.#shift = true;
      this.#update();
    }
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    try {
      this.#update();
      this.close(true);
    } finally {
      this.transition(IDLE);
    }
  }

  #update(): void {
    let dx = this.#last.x - this.#origin.x;
    let dy = this.#last.y - this.#origin.y;
    if (this.#shift) {
      // Shift keeps the drag on the axis the pointer has moved along most.
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    const plan = new Map<ItemId, ReturnType<typeof translatePatch>>();
    for (const item of this.#items) plan.set(item.id, translatePatch(item, dx, dy));
    this.write(plan);
  }
}

/** Dragging a resize handle. */
class Resizing extends Transforming {
  protected readonly label = SELECTION_RESIZE_LABEL;
  #items: readonly AnyItem[] = [];
  #frame: SelectionFrame | null = null;
  #handle: ResizeHandleId = 'se';
  /** The press was this far from the handle's exact position, in the frame's space. */
  #grab: Vec2 = { x: 0, y: 0 };
  #shift = false;
  #last: Vec2 = { x: 0, y: 0 };

  protected override begin(info?: unknown): void {
    const { event, frame, handle, items } = info as HandleInfo;
    if (!isResizeHandle(handle)) throw new Error('Resizing needs a resize handle');
    this.pointerId = event.pointerId;
    this.#items = items;
    this.#frame = frame;
    this.#handle = handle;
    const [hx, hy] = handleAxes(handle);
    const press = worldToLocal(frame.place, event.world);
    const { box } = frame;
    this.#grab = {
      x: press.x - (box.x + ((hx + 1) / 2) * box.w),
      y: press.y - (box.y + ((hy + 1) / 2) * box.h),
    };
    this.#last = event.world;
    this.#shift = event.modifiers.shift;
    this.cursor = resizeCursor(handle, frame.place.rotation);
    this.open();
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    this.#update();
  }

  override onKeyDown(e: BoardKeyEvent): void {
    if (e.key === 'Shift' && !this.#shift) {
      this.#shift = true;
      this.#update();
    }
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    try {
      this.#update();
      this.close(true);
    } finally {
      this.transition(IDLE);
    }
  }

  #update(): void {
    const frame = this.#frame;
    if (frame === null) return;
    const local = worldToLocal(frame.place, this.#last);
    const q = { x: local.x - this.#grab.x, y: local.y - this.#grab.y };
    const to = resizeBox(frame.box, this.#handle, q, {
      shift: this.#shift,
      minSize: MIN_RESIZE_PX / this.zoom,
    });
    const registry = this.ctx.selection.registry;
    const itemCtx = this.ctx.scene.ctx;
    const plan = new Map<ItemId, ReturnType<typeof resizePatch>>();
    for (const item of this.#items) {
      plan.set(item.id, resizePatch(item, registry, itemCtx, frame.place, frame.box, to));
    }
    this.write(plan);
  }
}

/** Dragging the rotation handle. */
class Rotating extends Transforming {
  protected readonly label = SELECTION_ROTATE_LABEL;
  #items: readonly AnyItem[] = [];
  #pivot: Vec2 = { x: 0, y: 0 };
  #angle0 = 0;
  #rotation0 = 0;
  #shift = false;
  #last: Vec2 = { x: 0, y: 0 };

  protected override begin(info?: unknown): void {
    const { event, frame, items } = info as HandleInfo;
    this.pointerId = event.pointerId;
    this.#items = items;
    this.#pivot = frameCenter(frame);
    this.#angle0 = Math.atan2(event.world.y - this.#pivot.y, event.world.x - this.#pivot.x);
    this.#rotation0 = frame.place.rotation;
    this.#last = event.world;
    this.#shift = event.modifiers.shift;
    this.cursor = 'grabbing';
    this.open();
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    this.#update();
  }

  override onKeyDown(e: BoardKeyEvent): void {
    if (e.key === 'Shift' && !this.#shift) {
      this.#shift = true;
      this.#update();
    }
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#last = e.world;
    this.#shift = e.modifiers.shift;
    try {
      this.#update();
      this.close(true);
    } finally {
      this.transition(IDLE);
    }
  }

  #update(): void {
    const pivot = this.#pivot;
    const now = Math.atan2(this.#last.y - pivot.y, this.#last.x - pivot.x);
    let delta = normalizeAngle(now - this.#angle0);
    // Shift turns the frame to a multiple of 15 degrees, not just by one.
    if (this.#shift) delta = snapAngle(this.#rotation0 + delta) - this.#rotation0;
    const plan = new Map<ItemId, ReturnType<typeof rotatePatch>>();
    for (const item of this.#items) plan.set(item.id, rotatePatch(item, pivot, delta));
    this.write(plan);
  }
}

/** Items selectable by area on the shown page: unlocked and at the top level. */
function areaCandidates(ctx: ToolContext, rect: Rect): AnyItem[] {
  const page = ctx.selection.page();
  if (page === null) return [];
  return ctx.scene.query(page, rect).filter((item) => !item.locked && item.parentId === page);
}

/**
 * Whether `item` is caught by an area test on single items. A group is caught when all of what
 * is inside it is (`every`) or when any of it is (`some`): it has no outline of its own.
 */
function caught(
  ctx: ToolContext,
  item: AnyItem,
  mode: 'every' | 'some',
  test: (leaf: AnyItem) => boolean,
): boolean {
  if (!isGroup(item)) return test(item);
  const leaves = leavesOf(ctx.store, [item]);
  return leaves.length > 0 && (mode === 'every' ? leaves.every(test) : leaves.some(test));
}

/** Shared by the marquee and the lasso: live selection against the selection before the press. */
abstract class AreaSelecting extends SelectionState {
  protected pointerId = -1;
  protected previous: readonly ItemId[] = [];
  protected base: readonly ItemId[] = [];
  protected startScreen: Vec2 = { x: 0, y: 0 };
  protected active = false;

  protected override begin(info?: unknown): void {
    const { event, previous } = info as AreaInfo;
    this.pointerId = event.pointerId;
    this.previous = previous;
    // With Shift the new items are added to what was selected; the press already kept it.
    this.base = event.modifiers.shift ? previous : [];
    this.startScreen = event.screen;
    this.cursor = 'crosshair';
    this.start(event);
  }

  protected abstract start(event: BoardPointerEvent): void;
  protected abstract hits(): AnyItem[] | null;

  protected passedSlop(screen: Vec2): boolean {
    return (
      this.active ||
      Math.hypot(screen.x - this.startScreen.x, screen.y - this.startScreen.y) >= DRAG_SLOP_PX
    );
  }

  /** Selects the base plus what the area catches; `null` hits (too many to do live) change nothing. */
  protected refresh(): void {
    const hits = this.hits();
    if (hits === null) return;
    const ids = unique([...this.base, ...hits.map((item) => item.id)]);
    this.ctx.session.setSelection(ids);
  }

  override onCancel(): void {
    this.ctx.session.setSelection(this.previous);
    this.ctx.overlay.invalidate();
  }

  protected finish(): void {
    this.transition(IDLE);
  }
}

/** Dragging out a rectangle. Left to right encloses; right to left touches. */
class Marquee extends AreaSelecting {
  #start: Vec2 = { x: 0, y: 0 };
  #end: Vec2 = { x: 0, y: 0 };
  /** Set before the final selection so a big selection is computed once. */
  #final = false;

  protected override start(event: BoardPointerEvent): void {
    this.#start = event.world;
    this.#end = event.world;
  }

  get rect(): Rect {
    return {
      x: Math.min(this.#start.x, this.#end.x),
      y: Math.min(this.#start.y, this.#end.y),
      w: Math.abs(this.#end.x - this.#start.x),
      h: Math.abs(this.#end.y - this.#start.y),
    };
  }

  /** The drag runs right to left: items need only touch the rectangle. */
  get crossing(): boolean {
    return this.#end.x < this.#start.x;
  }

  protected override hits(): AnyItem[] | null {
    const rect = this.rect;
    const candidates = areaCandidates(this.ctx, rect);
    if (!this.#final && candidates.length > MAX_LIVE_CANDIDATES) return null;
    const registry = this.ctx.selection.registry;
    const itemCtx = this.ctx.scene.ctx;
    const crossing = this.crossing;
    return candidates.filter((item) =>
      crossing
        ? caught(this.ctx, item, 'some', (leaf) => touchesWindow(leaf, registry, itemCtx, rect))
        : caught(this.ctx, item, 'every', (leaf) => insideWindow(leaf, registry, itemCtx, rect)),
    );
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#end = e.world;
    if (!this.passedSlop(e.screen)) return;
    this.active = true;
    this.refresh();
    this.ctx.overlay.invalidate();
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#end = e.world;
    if (this.passedSlop(e.screen)) {
      this.#final = true;
      this.refresh();
    }
    this.finish();
  }

  override drawOverlay(dc: DrawContext): void {
    if (!this.active) return;
    drawMarquee(dc, this.ctx.camera.camera, this.ctx.selection.theme(), this.rect, this.crossing);
  }
}

/** Dragging a freehand loop; the items it encloses are selected. */
class Lassoing extends AreaSelecting {
  #points: Vec2[] = [];
  #lastScreen: Vec2 = { x: 0, y: 0 };
  #final = false;

  protected override start(event: BoardPointerEvent): void {
    this.#points = [event.world];
    this.#lastScreen = event.screen;
  }

  protected override hits(): AnyItem[] | null {
    const polygon = this.#points;
    const rect = boundsOfPoints(polygon);
    if (rect === null || polygon.length < 3) return [];
    const candidates = areaCandidates(this.ctx, rect);
    if (!this.#final && candidates.length > MAX_LIVE_CANDIDATES) return null;
    const registry = this.ctx.selection.registry;
    const itemCtx = this.ctx.scene.ctx;
    return candidates.filter((item) =>
      caught(this.ctx, item, 'every', (leaf) => insideLasso(leaf, registry, itemCtx, polygon)),
    );
  }

  #add(e: BoardPointerEvent): void {
    for (const sample of e.samples) {
      const dx = sample.screen.x - this.#lastScreen.x;
      const dy = sample.screen.y - this.#lastScreen.y;
      if (Math.hypot(dx, dy) < LASSO_SPACING_PX) continue;
      this.#points.push(sample.world);
      this.#lastScreen = sample.screen;
    }
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#add(e);
    if (!this.passedSlop(e.screen)) return;
    this.active = true;
    this.refresh();
    this.ctx.overlay.invalidate();
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.#add(e);
    if (this.passedSlop(e.screen)) {
      this.#final = true;
      this.refresh();
    }
    this.finish();
  }

  override drawOverlay(dc: DrawContext): void {
    if (!this.active) return;
    drawLasso(dc, this.ctx.camera.camera, this.ctx.selection.theme(), this.#points);
  }
}

/** The part of the machine the Select and Lasso tools share. */
export abstract class SelectionTool extends Tool {
  /** What a drag on empty space starts. */
  protected abstract readonly areaState: 'marquee' | 'lasso';

  #cache: SelectionSnapshot | null = null;
  #unsubscribes: (() => void)[] = [];

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = this.idleCursor;
    this.children = {
      pressing: Pressing,
      moving: Moving,
      resizing: Resizing,
      rotating: Rotating,
      marquee: Marquee,
      lasso: Lassoing,
    };
  }

  override enter(): void {
    this.#dropCache();
    this.#unsubscribes.push(
      this.ctx.session.subscribe((state, previous) => {
        if (state.selection !== previous.selection) this.#dropCache();
      }),
      // Items change while a drag writes them, and by undo, redo and other actions.
      this.ctx.store.subscribe(() => this.#dropCache()),
    );
  }

  override exit(): void {
    for (const unsubscribe of this.#unsubscribes) unsubscribe();
    this.#unsubscribes = [];
    this.#cache = null;
    this.ctx.overlay.invalidate();
  }

  #dropCache(): void {
    this.#cache = null;
    this.ctx.overlay.invalidate();
  }

  /** The selection as it is now, cached until the selection or the document changes. */
  snapshot(): SelectionSnapshot {
    if (this.#cache === null) {
      const items = existingItems(this.ctx.store, this.ctx.session.getState().selection);
      const roots = this.ctx.selection.readOnly()
        ? []
        : items.filter((item) => isFree(this.ctx.store, item));
      const movable = leavesOf(this.ctx.store, roots);
      const frame = computeFrame(movable, this.ctx.selection.registry, this.ctx.scene.ctx);
      this.#cache = { items, roots, movable, frame };
    }
    return this.#cache;
  }

  #handleAt(e: BoardPointerEvent): HandleId | null {
    const frame = this.snapshot().frame;
    if (frame === null) return null;
    const camera = this.ctx.camera.camera;
    const reach = e.pointerType === 'mouse' ? HANDLE_HIT_PX : HANDLE_HIT_TOUCH_PX;
    const handle = pickHandle(frame, camera.zoom, (p) => camera.worldToScreen(p), e.screen, reach);
    return handle === null ? null : handle.id;
  }

  #itemAt(world: Vec2): AnyItem | null {
    const page = this.ctx.selection.page();
    if (page === null) return null;
    const hit = this.ctx.scene.hitTest(page, world, { zoom: this.ctx.camera.camera.zoom });
    // A hit inside a group is a hit on the group.
    return hit === null ? null : this.ctx.scene.groupRoot(hit);
  }

  override onPointerMove(e: BoardPointerEvent): void {
    // Hovering (no button down): show what a press would do.
    if (e.pointerType === 'touch') return;
    const handle = this.#handleAt(e);
    const frame = this.snapshot().frame;
    if (handle !== null && frame !== null) {
      this.cursor = isResizeHandle(handle) ? resizeCursor(handle, frame.place.rotation) : 'grab';
      return;
    }
    const hit = this.#itemAt(e.world);
    const movable = hit !== null && this.snapshot().roots.some((item) => item.id === hit.id);
    this.cursor = movable ? 'move' : this.idleCursor;
  }

  protected get idleCursor(): string {
    return 'default';
  }

  override onPointerDown(e: BoardPointerEvent): void {
    if (e.button !== 0 || e.eraser) return;
    if (this.ctx.selection.page() === null) return;

    const snapshot = this.snapshot();
    const handle = this.#handleAt(e);
    if (handle !== null && snapshot.frame !== null) {
      const info: HandleInfo = {
        event: e,
        frame: snapshot.frame,
        handle,
        items: snapshot.movable,
      };
      this.transition(handle === 'rotate' ? 'rotating' : 'resizing', info);
      return;
    }

    const hit = this.#itemAt(e.world);
    if (hit !== null) {
      const info: PressInfo = { event: e, hit };
      this.transition('pressing', info);
      return;
    }

    // Empty space: start over (Shift keeps what is selected) and drag out an area.
    const previous = this.ctx.session.getState().selection;
    if (!e.modifiers.shift && previous.length > 0) this.ctx.session.setSelection([]);
    const info: AreaInfo = { event: e, previous };
    this.transition(this.areaState, info);
  }

  /** The selection's outlines, frame and handles. A child state draws its own on top. */
  override drawOverlay(dc: DrawContext): void {
    const { items, frame } = this.snapshot();
    if (items.length === 0) return;
    const state = this.stateName;
    const area = state === 'marquee' || state === 'lasso';
    drawSelection(dc, {
      camera: this.ctx.camera.camera,
      theme: this.ctx.selection.theme(),
      registry: this.ctx.selection.registry,
      ctx: this.ctx.scene.ctx,
      items,
      frame: area ? null : frame,
      handles: state !== 'moving',
    });
  }
}

export class SelectTool extends SelectionTool {
  readonly id = SELECT_TOOL_ID;
  protected readonly areaState = 'marquee';
}

export class LassoTool extends SelectionTool {
  readonly id = LASSO_TOOL_ID;
  protected readonly areaState = 'lasso';

  protected override get idleCursor(): string {
    return 'crosshair';
  }
}
