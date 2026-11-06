/**
 * Tool state machines (ARCHITECTURE.md section 11.2): hierarchical, in plain classes.
 *
 * A `Tool` is the root state. It handles events itself while idle, and `transition(name)` makes
 * one of its `children` the current state; the manager sends events to the current state. A tool
 * returns to idle with `transition('idle')`. Tools never touch React.
 *
 * Cancelling is structural. `Tool.cancelActive()` calls the current state's `onCancel()` and then
 * ALWAYS returns the tool to idle, whether or not `onCancel` did anything, so "Esc cancels the
 * active state" holds for a tool whose author forgot to write `onCancel`.
 */
import type { DrawContext } from '@dvizh/draw';
import type { ItemDefRegistry, SceneIndex } from '@dvizh/render';
import type { PageId, ShapeItem, Theme } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import type { CameraController } from '../camera/controller';
import type { InkSettingsStore } from '../ink/settings';
import type { WetInk } from '../ink/wet';
import type { BoardKeyEvent, BoardPointerEvent } from '../input/types';
import type { SessionStore } from '../session/store';
import type { ToolId } from '../session/state';
import type { HudHandle, MathGraph, OverlayHandle, SnapEngine } from '../services';
import type { ShapeSettingsStore } from '../shapes/settings';

export type { ToolId };

/**
 * What a tool may ask of the command registry: run a command, or ask whether it would run. Kept
 * as its own interface so the tool framework does not depend on the registry, which depends on
 * the tool manager through the engine type commands receive.
 */
export interface ToolCommands {
  execute(id: string, args?: unknown): Promise<unknown>;
  canRun(id: string): boolean;
}

/** What the ink tools need beyond the store: the pen's settings, the wet layer, the page. */
export interface InkContext {
  readonly settings: InkSettingsStore;
  readonly wet: WetInk;
  /** The page strokes are added to, or null when the board has none. */
  readonly page: () => PageId | null;
  /** The board cannot be edited (it was made by a newer version). */
  readonly readOnly: () => boolean;
  /** The theme of the shown page, for resolving color tokens on the wet layer. */
  readonly theme: () => Theme;
  /** Milliseconds on a monotonic clock (`performance.now`); the laser's trail fades by it. */
  readonly now: () => number;
}

/** What the shape tools need beyond the store: the style to create with, the page, drawing. */
export interface ShapeContext {
  readonly settings: ShapeSettingsStore;
  /** The page shapes are added to, or null when the board has none. */
  readonly page: () => PageId | null;
  /** The board cannot be edited (it was made by a newer version). */
  readonly readOnly: () => boolean;
  /** Draws a shape in world coordinates through its `ItemDef` (for the preview on the overlay). */
  readonly draw: (item: ShapeItem, dc: DrawContext) => void;
}

/** What the selection tools need beyond the store and the scene index. */
export interface SelectionContext {
  /** How each item type is bounded, resized and outlined. */
  readonly registry: ItemDefRegistry;
  /** The shown page, or null when the board has none. */
  readonly page: () => PageId | null;
  /** The board cannot be edited (it was made by a newer version). */
  readonly readOnly: () => boolean;
  /** The theme of the shown page, for resolving color tokens on the overlay. */
  readonly theme: () => Theme;
}

/** What a tool may use. Tools get everything through this, never through globals. */
export interface ToolContext {
  readonly store: DocStore;
  readonly graph: MathGraph;
  readonly session: SessionStore;
  readonly snap: SnapEngine;
  readonly scene: SceneIndex;
  readonly commands: ToolCommands;
  readonly camera: CameraController;
  readonly overlay: OverlayHandle;
  readonly hud: HudHandle;
  readonly ink: InkContext;
  readonly shapes: ShapeContext;
  readonly selection: SelectionContext;
}

/** The name of a tool's own idle state. */
export const IDLE = 'idle';

export abstract class ToolState {
  /** The tool this state belongs to; set by `Tool.transition`. `null` for the tool itself. */
  parent: Tool | null = null;
  /** The CSS cursor while this state is current. */
  cursor = 'default';

  constructor(protected ctx: ToolContext) {}

  // The base methods do nothing. Each is declared with its full signature (an overload) and
  // implemented without parameters, so a subclass overrides it with the parameters it needs.
  enter(info?: unknown): void;
  enter(): void {}
  exit(): void {}
  onPointerDown(e: BoardPointerEvent): void;
  onPointerDown(): void {}
  onPointerMove(e: BoardPointerEvent): void;
  onPointerMove(): void {}
  onPointerUp(e: BoardPointerEvent): void;
  onPointerUp(): void {}
  onDoubleClick(e: BoardPointerEvent): void;
  onDoubleClick(): void {}
  onKeyDown(e: BoardKeyEvent): void;
  onKeyDown(): void {}
  /** Esc, a cancelled pointer, or a gesture taking over. Undo whatever the state has begun. */
  onCancel(): void {}
  /**
   * Draws this state's overlay (L5). `dc` is in screen space: CSS pixels from the top-left of the
   * board. Use `ctx.camera.camera` to convert world points. For a `Tool` this is the overlay shown
   * in every state; the manager draws the active child's after it.
   */
  drawOverlay(dc: DrawContext): void;
  drawOverlay(): void {}

  /** Moves the owning tool to another state. A child state calls this to end itself. */
  protected transition(state: string, info?: unknown): void {
    if (this.parent === null) {
      throw new Error('Only a tool state that belongs to a tool can transition');
    }
    this.parent.transition(state, info);
  }
}

export type ToolStateClass = new (ctx: ToolContext) => ToolState;

export abstract class Tool extends ToolState {
  abstract id: ToolId;
  /** Named child states. `idle` is reserved for the tool itself. */
  children: Record<string, ToolStateClass> = {};
  /**
   * An ink tool that a pen's barrel button or eraser end should replace for one stroke sets this.
   * See `ToolManager`.
   */
  eraserOverride = false;

  #child: ToolState | null = null;
  #childName: string = IDLE;

  /** The state events go to: the active child, or the tool itself when idle. */
  get current(): ToolState {
    return this.#child ?? this;
  }

  /** `idle`, or the name of the active child state. */
  get stateName(): string {
    return this.#childName;
  }

  /** True while a child state is active. A tool with its own in-progress work may override this. */
  get busy(): boolean {
    return this.#child !== null;
  }

  /** The cursor of the current state. */
  get currentCursor(): string {
    return this.current.cursor;
  }

  /**
   * Leaves the current child (calling its `exit`) and enters `state` with `info`. `idle` returns
   * to the tool itself. Throws `RangeError` for an unknown state name; the tool is unchanged then.
   */
  override transition(state: string, info?: unknown): void {
    if (state === IDLE) {
      this.#leaveChild();
      return;
    }
    if (!Object.hasOwn(this.children, state)) {
      throw new RangeError(`Tool "${this.id}" has no state "${state}"`);
    }
    const Child = this.children[state]!;
    this.#leaveChild();
    const next = new Child(this.ctx);
    next.parent = this;
    this.#child = next;
    this.#childName = state;
    next.enter(info);
    this.ctx.overlay.invalidate();
  }

  /**
   * Cancels what the tool is doing and returns it to idle. Always safe to call. Returns true when
   * a child state was active.
   */
  cancelActive(): boolean {
    const child = this.#child;
    const wasBusy = this.busy;
    try {
      this.current.onCancel();
    } finally {
      if (child !== null && this.#child === child) this.#leaveChild();
    }
    return wasBusy;
  }

  /** Leaves the tool: cancels any child, then `exit`. Called by the manager. */
  deactivate(): void {
    try {
      this.cancelActive();
    } finally {
      this.exit();
    }
  }

  #leaveChild(): void {
    const child = this.#child;
    if (child === null) return;
    this.#child = null;
    this.#childName = IDLE;
    child.parent = null;
    child.exit();
    this.ctx.overlay.invalidate();
  }
}
