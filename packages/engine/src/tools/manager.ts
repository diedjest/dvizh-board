/**
 * `ToolManager`: the last stage of the input pipeline (ARCHITECTURE.md section 11.1) and the owner
 * of the active tool.
 *
 * Events go to the active tool's current state. A tool handler that throws is reported and the
 * tool is returned to idle, so one broken tool state cannot wedge input.
 */
import type { DrawContext } from '@dvizh/draw';
import { CLICK_SLOP_PX } from '../input/normalizer';
import type { BoardKeyEvent, BoardPointerEvent } from '../input/types';
import type { SessionStore } from '../session/store';
import type { Tool, ToolContext, ToolId } from './tool';

export type ToolFactory = (ctx: ToolContext) => Tool;

export type ToolErrorSite = 'pointer' | 'key' | 'overlay' | 'activate' | 'cancel';

export class UnknownToolError extends Error {
  constructor(readonly toolId: ToolId) {
    super(`There is no tool "${toolId}"`);
    this.name = 'UnknownToolError';
  }
}

export interface ToolManagerOptions {
  readonly context: ToolContext;
  readonly session: SessionStore;
  /** Receives errors thrown by tool code. Default: rethrow asynchronously. */
  readonly onError?: (error: unknown, site: ToolErrorSite, toolId: ToolId) => void;
}

/** The tool a pen's barrel button or eraser end switches to for one stroke. */
export const ERASER_TOOL_ID: ToolId = 'eraser';

interface Override {
  readonly tool: Tool;
  readonly pointerId: number;
}

export class ToolManager {
  readonly #ctx: ToolContext;
  readonly #session: SessionStore;
  readonly #onError: (error: unknown, site: ToolErrorSite, toolId: ToolId) => void;
  readonly #factories = new Map<ToolId, ToolFactory>();
  #base: Tool | null = null;
  #override: Override | null = null;

  constructor(options: ToolManagerOptions) {
    this.#ctx = options.context;
    this.#session = options.session;
    this.#onError =
      options.onError ??
      ((error) => {
        queueMicrotask(() => {
          throw error;
        });
      });
  }

  // --- Registry ------------------------------------------------------------------------------

  /** Makes a tool available. A tool is created each time it is activated, so it starts clean. */
  register(id: ToolId, factory: ToolFactory): void {
    if (this.#factories.has(id)) throw new Error(`The tool "${id}" is already registered`);
    this.#factories.set(id, factory);
  }

  has(id: ToolId): boolean {
    return this.#factories.has(id);
  }

  get ids(): readonly ToolId[] {
    return [...this.#factories.keys()];
  }

  // --- Active tool ---------------------------------------------------------------------------

  /** The tool receiving events: the temporary override while one is active, else the chosen tool. */
  get active(): Tool | null {
    return this.#override?.tool ?? this.#base;
  }

  /** The id of the tool the user chose (a temporary override does not change it). */
  get baseId(): ToolId | null {
    return this.#base?.id ?? null;
  }

  /** The id of the tool receiving events. */
  get activeId(): ToolId | null {
    return this.active?.id ?? null;
  }

  /** True while the active tool is in a child state (mid-interaction). */
  get busy(): boolean {
    return this.active?.busy ?? false;
  }

  get cursor(): string {
    return this.active?.currentCursor ?? 'default';
  }

  /**
   * Makes `id` the chosen tool. The previous tool is cancelled and left first. Activating the tool
   * that is already chosen does nothing. Throws `UnknownToolError` for an unregistered id.
   */
  activate(id: ToolId, info?: unknown): void {
    const factory = this.#factories.get(id);
    if (factory === undefined) throw new UnknownToolError(id);
    if (this.#base?.id === id) {
      this.#endOverride();
      return;
    }
    const next = factory(this.#ctx);
    if (next.id !== id) {
      throw new Error(`The factory registered as "${id}" built a tool with id "${next.id}"`);
    }
    this.#endOverride();
    this.#deactivate(this.#base);
    this.#base = next;
    this.#session.setActiveTool(id);
    try {
      next.enter(info);
    } catch (error) {
      this.#onError(error, 'activate', id);
    }
    this.#ctx.overlay.invalidate();
  }

  /**
   * Cancels the active tool's current state (Esc). Returns true when a child state was active.
   * Also ends a temporary override.
   */
  cancel(): boolean {
    const tool = this.active;
    let wasBusy = false;
    if (tool !== null) {
      try {
        wasBusy = tool.cancelActive();
      } catch (error) {
        this.#onError(error, 'cancel', tool.id);
      }
    }
    this.#endOverride();
    return wasBusy;
  }

  dispose(): void {
    this.#endOverride();
    this.#deactivate(this.#base);
    this.#base = null;
  }

  // --- Input ---------------------------------------------------------------------------------

  /** Delivers a pointer event. `leave` is not a tool event and is ignored here. */
  pointer(e: BoardPointerEvent): void {
    if (e.type === 'leave') return;
    if (e.type === 'cancel') {
      this.cancel();
      return;
    }
    if (e.type === 'down') this.#maybeOverride(e);
    const tool = this.active;
    if (tool === null) return;
    try {
      const state = tool.current;
      switch (e.type) {
        case 'down':
          state.onPointerDown(e);
          break;
        case 'move':
          state.onPointerMove(e);
          break;
        case 'up': {
          state.onPointerUp(e);
          if (e.clickCount === 2 && e.button === 0 && e.travel <= CLICK_SLOP_PX) {
            tool.current.onDoubleClick(e);
          }
          break;
        }
      }
    } catch (error) {
      this.#fail(error, 'pointer', tool);
    }
    if (e.type === 'up' && this.#override?.pointerId === e.pointerId) this.#endOverride();
  }

  keyDown(e: BoardKeyEvent): void {
    const tool = this.active;
    if (tool === null) return;
    try {
      tool.current.onKeyDown(e);
    } catch (error) {
      this.#fail(error, 'key', tool);
    }
  }

  /** Draws the active tool's overlay: the tool's own, then its current state's. */
  drawOverlay(dc: DrawContext): void {
    const tool = this.active;
    if (tool === null) return;
    try {
      tool.drawOverlay(dc);
      if (tool.current !== tool) tool.current.drawOverlay(dc);
    } catch (error) {
      this.#onError(error, 'overlay', tool.id);
    }
  }

  // --- Internals -----------------------------------------------------------------------------

  #maybeOverride(e: BoardPointerEvent): void {
    const base = this.#base;
    if (
      this.#override !== null ||
      base === null ||
      !e.eraser ||
      !base.eraserOverride ||
      base.id === ERASER_TOOL_ID
    ) {
      return;
    }
    const factory = this.#factories.get(ERASER_TOOL_ID);
    if (factory === undefined) return;
    const tool = factory(this.#ctx);
    this.#override = { tool, pointerId: e.pointerId };
    try {
      tool.enter();
    } catch (error) {
      this.#onError(error, 'activate', tool.id);
    }
    this.#ctx.overlay.invalidate();
  }

  #endOverride(): void {
    const override = this.#override;
    if (override === null) return;
    this.#override = null;
    this.#deactivate(override.tool);
    this.#ctx.overlay.invalidate();
  }

  #deactivate(tool: Tool | null): void {
    if (tool === null) return;
    try {
      tool.deactivate();
    } catch (error) {
      this.#onError(error, 'cancel', tool.id);
    }
  }

  /** After a tool throws: report, and put the tool back in a state that accepts input. */
  #fail(error: unknown, site: ToolErrorSite, tool: Tool): void {
    this.#onError(error, site, tool.id);
    try {
      tool.cancelActive();
    } catch (second) {
      this.#onError(second, 'cancel', tool.id);
    }
  }
}
