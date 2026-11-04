/**
 * `PalmRejector`: the second stage of the input pipeline (ARCHITECTURE.md section 11.1).
 *
 * While a pen is in range or down, touch contacts are ignored. A touch that is already in
 * progress when the pen arrives is cancelled (a synthetic `cancel` is forwarded, so no later stage
 * is left holding a contact that never ends) and the rest of that contact is dropped.
 *
 * "In range" is the pen's hover: it starts with the first pen event and ends on `leave`, or when
 * the pen has been silent for `hoverTimeoutMs` (a missed `leave`). Mouse events are never touched.
 */
import type { BoardPointerEvent } from './types';

export interface PalmRejectorOptions {
  /** A pen with no event for this long (ms, event time) counts as out of range. Default 1500. */
  readonly hoverTimeoutMs?: number;
}

export const DEFAULT_HOVER_TIMEOUT_MS = 1500;

export class PalmRejector {
  readonly #hoverTimeout: number;
  /** Pen contacts currently pressed. */
  readonly #penDown = new Set<number>();
  /** Touch contacts that were forwarded and have not ended, with their newest event. */
  readonly #accepted = new Map<number, BoardPointerEvent>();
  /** Touch contacts being dropped until they lift. */
  readonly #rejected = new Set<number>();
  #inRange = false;
  #lastPenTime = Number.NEGATIVE_INFINITY;
  #now = 0;

  constructor(options: PalmRejectorOptions = {}) {
    this.#hoverTimeout = options.hoverTimeoutMs ?? DEFAULT_HOVER_TIMEOUT_MS;
  }

  /** True while a pen is down or hovering, as of the newest event seen. */
  get penActive(): boolean {
    return this.#penActive(this.#now);
  }

  /**
   * Returns the events to forward, in order: possibly synthetic cancels for touches the pen
   * displaced, then the event itself if it passes. Empty when the event is dropped.
   */
  process(e: BoardPointerEvent): BoardPointerEvent[] {
    this.#now = e.time;
    if (e.pointerType === 'pen') return this.#pen(e);
    if (e.pointerType === 'touch') return this.#touch(e);
    return [e];
  }

  /** Forgets everything (focus lost, board replaced). */
  reset(): void {
    this.#penDown.clear();
    this.#accepted.clear();
    this.#rejected.clear();
    this.#inRange = false;
    this.#lastPenTime = Number.NEGATIVE_INFINITY;
  }

  #penActive(now: number): boolean {
    if (this.#penDown.size > 0) return true;
    return this.#inRange && now - this.#lastPenTime <= this.#hoverTimeout;
  }

  #pen(e: BoardPointerEvent): BoardPointerEvent[] {
    const wasActive = this.#penActive(e.time);
    switch (e.type) {
      case 'down':
        this.#penDown.add(e.pointerId);
        this.#inRange = true;
        this.#lastPenTime = e.time;
        break;
      case 'move':
        this.#inRange = true;
        this.#lastPenTime = e.time;
        break;
      case 'up':
      case 'cancel':
        this.#penDown.delete(e.pointerId);
        // Lifted, but still hovering.
        this.#inRange = true;
        this.#lastPenTime = e.time;
        break;
      case 'leave':
        this.#penDown.delete(e.pointerId);
        if (this.#penDown.size === 0) this.#inRange = false;
        break;
    }
    const out: BoardPointerEvent[] = [];
    if (!wasActive && this.#penActive(e.time)) out.push(...this.#displaceTouches(e.time));
    out.push(e);
    return out;
  }

  #displaceTouches(time: number): BoardPointerEvent[] {
    const cancels: BoardPointerEvent[] = [];
    for (const [id, last] of this.#accepted) {
      cancels.push({ ...last, type: 'cancel', time, predicted: [], buttons: 0 });
      this.#rejected.add(id);
    }
    this.#accepted.clear();
    return cancels;
  }

  #touch(e: BoardPointerEvent): BoardPointerEvent[] {
    const id = e.pointerId;
    if (e.type === 'leave') {
      // A touch has no hover. Treat it as the end of the contact.
      this.#rejected.delete(id);
      return this.#accepted.delete(id) ? [{ ...e, type: 'cancel' }] : [];
    }
    if (e.type === 'down') {
      if (this.#penActive(e.time)) {
        this.#rejected.add(id);
        this.#accepted.delete(id);
        return [];
      }
      this.#rejected.delete(id);
      this.#accepted.set(id, e);
      return [e];
    }
    // move, up, cancel
    if (this.#rejected.has(id)) {
      if (e.type !== 'move') this.#rejected.delete(id);
      return [];
    }
    if (!this.#accepted.has(id)) {
      // A contact whose `down` we never saw (for example, one that started before listening).
      return [];
    }
    if (e.type === 'move') this.#accepted.set(id, e);
    else this.#accepted.delete(id);
    return [e];
  }
}
