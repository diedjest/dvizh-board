/**
 * `InputPipeline` (ARCHITECTURE.md section 11.1):
 *
 *   raw event -> EventNormalizer -> PalmRejector -> GestureRecognizer -> ToolManager
 *
 * Pointer, wheel and key events enter as plain data (`Raw*`), so the whole pipeline runs in Node
 * against synthetic sequences. `attachInput` (in `dom.ts`) is the only part that touches the DOM.
 */
import type { CommandRegistry } from '../commands/registry';
import type { ToolManager } from '../tools/manager';
import { chordFromEvent } from './keys';
import type { EventNormalizer } from './normalizer';
import type { PalmRejector } from './palm';
import type { GestureRecognizer } from './gestures';
import type { BoardPointerEvent, RawKeyEvent, RawPointerEvent, RawWheelEvent } from './types';

export interface InputPipelineOptions {
  readonly normalizer: EventNormalizer;
  readonly palm: PalmRejector;
  readonly gestures: GestureRecognizer;
  readonly tools: ToolManager;
  readonly commands: CommandRegistry;
  /** Receives errors thrown while handling an event. Default: rethrow asynchronously. */
  readonly onError?: (error: unknown) => void;
}

export class InputPipeline {
  readonly #normalizer: EventNormalizer;
  readonly #palm: PalmRejector;
  readonly #gestures: GestureRecognizer;
  readonly #tools: ToolManager;
  readonly #commands: CommandRegistry;
  readonly #onError: (error: unknown) => void;

  constructor(options: InputPipelineOptions) {
    this.#normalizer = options.normalizer;
    this.#palm = options.palm;
    this.#gestures = options.gestures;
    this.#tools = options.tools;
    this.#commands = options.commands;
    this.#onError =
      options.onError ??
      ((error) => {
        queueMicrotask(() => {
          throw error;
        });
      });
  }

  pointer(raw: RawPointerEvent): void {
    try {
      const event = this.#normalizer.pointer(raw);
      for (const forwarded of this.#palm.process(event)) this.#route(forwarded);
    } catch (error) {
      this.#onError(error);
    }
  }

  wheel(raw: RawWheelEvent): void {
    try {
      this.#gestures.wheel(this.#normalizer.wheel(raw));
    } catch (error) {
      this.#onError(error);
    }
  }

  /**
   * A key went down. Returns true when it was handled (a gesture key or a shortcut), so the host
   * can suppress the browser's own action.
   */
  keyDown(raw: RawKeyEvent): boolean {
    try {
      const event = this.#normalizer.key({ ...raw, type: 'down' });
      if (this.#gestures.key(event)) return true;
      const chord = chordFromEvent(event);
      if (chord !== null && this.#commands.runShortcut(chord, event.repeat)) return true;
      this.#tools.keyDown(event);
    } catch (error) {
      this.#onError(error);
    }
    return false;
  }

  /** A key went up. Returns true when it belonged to a gesture. */
  keyUp(raw: RawKeyEvent): boolean {
    try {
      return this.#gestures.key(this.#normalizer.key({ ...raw, type: 'up' }));
    } catch (error) {
      this.#onError(error);
      return false;
    }
  }

  /** The host lost focus: forget held keys and half-finished presses. */
  blur(): void {
    this.#gestures.blur();
  }

  /** Forgets all in-progress input (the board was replaced). */
  reset(): void {
    this.#normalizer.reset();
    this.#palm.reset();
    this.#gestures.reset();
  }

  /** The CSS cursor the host should show. */
  get cursor(): string {
    if (this.#gestures.dragging) return 'grabbing';
    if (this.#gestures.spaceHeld) return 'grab';
    return this.#tools.cursor;
  }

  #route(event: BoardPointerEvent): void {
    // `leave` only matters to palm rejection, which has already seen it.
    if (event.type === 'leave') return;
    if (this.#gestures.pointer(event) === 'consume') return;
    this.#tools.pointer(event);
  }
}
