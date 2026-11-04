/**
 * `GestureRecognizer`: the third stage of the input pipeline (ARCHITECTURE.md section 11.1).
 *
 * It owns the navigation gestures, so no tool needs to: wheel pan, Ctrl+wheel zoom (which is also
 * how a trackpad pinch arrives), Space-drag, middle-drag and two-finger pan/zoom. Pointer events
 * a gesture uses are consumed; everything else passes to the active tool.
 *
 * It drives a `CameraSink` in screen space (CSS pixels), so a gesture means the same thing at
 * every zoom. It keeps no document state.
 */
import type { Vec2 } from '@dvizh/geom2d';
import type { BoardKeyEvent, BoardPointerEvent, BoardWheelEvent } from './types';

export interface CameraSink {
  /** Moves the content by `(dx, dy)` CSS pixels, as a drag does. */
  panBy(dx: number, dy: number): void;
  /** Multiplies the zoom by `factor`, keeping the world point under the screen point `anchor` fixed. */
  zoomAbout(anchor: Vec2, factor: number): void;
}

export interface GestureOptions {
  /** Called when a gesture takes over from a tool that may be mid-interaction (second finger). */
  readonly onTakeover?: () => void;
  /** Zoom per wheel pixel: factor = exp(-dy * sensitivity). Default 0.002. */
  readonly wheelZoomSensitivity?: number;
}

export const DEFAULT_WHEEL_ZOOM_SENSITIVITY = 0.002;
/** A single wheel event never zooms by more than this many pixels' worth (a fast flick). */
export const MAX_WHEEL_ZOOM_DELTA = 300;

type DragPan = {
  readonly kind: 'drag';
  readonly pointerId: number;
  last: Vec2;
};

interface Pinch {
  readonly ids: readonly [number, number];
  centroid: Vec2;
  distance: number;
}

/** What the recognizer decided about a pointer event. */
export type PointerVerdict = 'pass' | 'consume';

function centroidOf(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export class GestureRecognizer {
  readonly #camera: CameraSink;
  readonly #onTakeover: (() => void) | undefined;
  readonly #sensitivity: number;
  #spaceHeld = false;
  #drag: DragPan | null = null;
  /** Active touch contacts and where they are. */
  readonly #touches = new Map<number, Vec2>();
  #pinch: Pinch | null = null;
  /** Set once two fingers have been down; every touch is consumed until all lift. */
  #touchSession = false;
  /** Pointers whose remaining events are consumed (a cancelled gesture). */
  readonly #swallow = new Set<number>();

  constructor(camera: CameraSink, options: GestureOptions = {}) {
    this.#camera = camera;
    this.#onTakeover = options.onTakeover;
    this.#sensitivity = options.wheelZoomSensitivity ?? DEFAULT_WHEEL_ZOOM_SENSITIVITY;
  }

  /** True while Space is held (the cursor shows a hand and a drag pans). */
  get spaceHeld(): boolean {
    return this.#spaceHeld;
  }

  /** True while a drag or a pinch is moving the camera. */
  get active(): boolean {
    return this.#drag !== null || this.#pinch !== null;
  }

  /** True while a drag pan (Space or middle button) is in progress. */
  get dragging(): boolean {
    return this.#drag !== null;
  }

  pointer(e: BoardPointerEvent): PointerVerdict {
    if (this.#swallow.has(e.pointerId)) {
      if (e.type === 'up' || e.type === 'cancel' || e.type === 'leave') {
        this.#swallow.delete(e.pointerId);
      }
      return 'consume';
    }
    if (e.pointerType === 'touch') return this.#touch(e);
    return this.#pointing(e);
  }

  wheel(e: BoardWheelEvent): void {
    if (e.modifiers.ctrl || e.modifiers.meta) {
      const delta = Math.max(-MAX_WHEEL_ZOOM_DELTA, Math.min(MAX_WHEEL_ZOOM_DELTA, e.dy));
      if (delta === 0) return;
      this.#camera.zoomAbout(e.screen, Math.exp(-delta * this.#sensitivity));
      return;
    }
    let { dx, dy } = e;
    // Shift turns a vertical wheel into a horizontal one.
    if (e.modifiers.shift && dx === 0) {
      dx = dy;
      dy = 0;
    }
    if (dx === 0 && dy === 0) return;
    // Wheel down scrolls the content up, which moves the camera down.
    this.#camera.panBy(-dx, -dy);
  }

  /** Returns true when the key belongs to a gesture (Space) and must not reach shortcuts or tools. */
  key(e: BoardKeyEvent): boolean {
    if (e.key !== ' ' && e.code !== 'Space') return false;
    if (e.modifiers.ctrl || e.modifiers.alt || e.modifiers.meta) return false;
    if (e.type === 'down') this.#spaceHeld = true;
    else this.#spaceHeld = false;
    return true;
  }

  /** The host lost focus: a key released elsewhere would never arrive. */
  blur(): void {
    this.#spaceHeld = false;
  }

  /**
   * Ends any pan or pinch in progress. The pointers involved are consumed until they lift, so a
   * cancelled gesture does not turn into a tool stroke. Returns true when something was cancelled.
   */
  cancel(): boolean {
    let cancelled = false;
    if (this.#drag !== null) {
      this.#swallow.add(this.#drag.pointerId);
      this.#drag = null;
      cancelled = true;
    }
    if (this.#pinch !== null) {
      for (const id of this.#pinch.ids) this.#swallow.add(id);
      this.#pinch = null;
      cancelled = true;
    }
    if (cancelled) {
      for (const id of this.#touches.keys()) this.#swallow.add(id);
      this.#touches.clear();
      this.#touchSession = false;
    }
    return cancelled;
  }

  reset(): void {
    this.#spaceHeld = false;
    this.#drag = null;
    this.#pinch = null;
    this.#touches.clear();
    this.#touchSession = false;
    this.#swallow.clear();
  }

  // --- mouse and pen -------------------------------------------------------------------------

  #pointing(e: BoardPointerEvent): PointerVerdict {
    const drag = this.#drag;
    if (drag !== null) {
      if (e.pointerId === drag.pointerId) {
        if (e.type === 'move') {
          this.#camera.panBy(e.screen.x - drag.last.x, e.screen.y - drag.last.y);
          drag.last = e.screen;
        } else if (e.type === 'up' || e.type === 'cancel' || e.type === 'leave') {
          this.#drag = null;
        }
      }
      // A pan in progress owns the input.
      return 'consume';
    }
    if (e.type === 'down') {
      const middle = e.button === 1;
      const spacePan = this.#spaceHeld && e.button === 0;
      if (middle || spacePan) {
        this.#drag = { kind: 'drag', pointerId: e.pointerId, last: e.screen };
        return 'consume';
      }
    }
    return 'pass';
  }

  // --- touch ---------------------------------------------------------------------------------

  #touch(e: BoardPointerEvent): PointerVerdict {
    const id = e.pointerId;
    if (e.type === 'down') {
      this.#touches.set(id, e.screen);
      if (this.#touches.size === 1) return 'pass';
      if (this.#touches.size === 2) {
        this.#startPinch();
        return 'consume';
      }
      return 'consume';
    }
    if (e.type === 'move') {
      if (!this.#touches.has(id)) return this.#touchSession ? 'consume' : 'pass';
      this.#touches.set(id, e.screen);
      const pinch = this.#pinch;
      if (pinch !== null) {
        if (pinch.ids.includes(id)) this.#updatePinch(pinch);
        return 'consume';
      }
      return this.#touchSession ? 'consume' : 'pass';
    }
    // up, cancel, leave
    this.#touches.delete(id);
    const wasSession = this.#touchSession;
    if (this.#pinch !== null && this.#pinch.ids.includes(id)) this.#pinch = null;
    if (this.#touches.size === 0) this.#touchSession = false;
    else if (wasSession && this.#pinch === null && this.#touches.size >= 2) {
      // Three fingers became two: the pinch carries on with the pair that is left.
      this.#startPinch(false);
    }
    return wasSession ? 'consume' : 'pass';
  }

  #startPinch(takeover = true): void {
    const ids = [...this.#touches.keys()];
    const a = this.#touches.get(ids[0]!)!;
    const b = this.#touches.get(ids[1]!)!;
    this.#touchSession = true;
    this.#pinch = {
      ids: [ids[0]!, ids[1]!],
      centroid: centroidOf(a, b),
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
    // The first finger may have been driving a tool.
    if (takeover) this.#onTakeover?.();
  }

  #updatePinch(pinch: Pinch): void {
    const a = this.#touches.get(pinch.ids[0]);
    const b = this.#touches.get(pinch.ids[1]);
    if (a === undefined || b === undefined) return;
    const centroid = centroidOf(a, b);
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const dx = centroid.x - pinch.centroid.x;
    const dy = centroid.y - pinch.centroid.y;
    if (dx !== 0 || dy !== 0) this.#camera.panBy(dx, dy);
    // Two fingers on the same spot have no scale; wait for them to separate.
    if (pinch.distance > 0 && distance > 0 && distance !== pinch.distance) {
      this.#camera.zoomAbout(centroid, distance / pinch.distance);
    }
    pinch.centroid = centroid;
    if (distance > 0) pinch.distance = distance;
  }
}
