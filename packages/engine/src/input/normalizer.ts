/**
 * `EventNormalizer`: the first stage of the input pipeline (ARCHITECTURE.md section 11.1).
 *
 * It turns a raw pointer, wheel or key event into a `Board*` event: screen and world coordinates,
 * every coalesced sample, feature-detected predicted samples, pressure, tilt, modifiers, the
 * eraser latch, and a click count. It holds only per-press bookkeeping and never touches the DOM,
 * so synthetic events drive it in plain Node.
 */
import type { Vec2 } from '@dvizh/geom2d';
import {
  modifiersOf,
  type BoardKeyEvent,
  type BoardPointerEvent,
  type BoardWheelEvent,
  type PointerKind,
  type PointerSample,
  type RawKeyEvent,
  type RawPointerEvent,
  type RawPointerSample,
  type RawWheelEvent,
} from './types';

/** Pixels per line for `deltaMode` 1, so that a 3-line wheel notch is about Chromium's 100 px. */
export const WHEEL_LINE_PX = 33;
/** Pixels per page for `deltaMode` 2 when the host cannot tell. */
export const WHEEL_PAGE_PX = 800;
/** Two presses count as a double click within this time (ms) and distance (CSS px). */
export const DOUBLE_CLICK_MS = 500;
export const DOUBLE_CLICK_SLOP_PX = 6;
/** A press that travels farther than this is a drag, not a click. */
export const CLICK_SLOP_PX = DOUBLE_CLICK_SLOP_PX;

export interface NormalizerOptions {
  /** The host's top-left corner in client coordinates. */
  origin(): Vec2;
  /** Maps host-relative CSS pixels to world coordinates under the current camera. */
  toWorld(screen: Vec2): Vec2;
  /** Height of a page of scrolling, for `deltaMode` 2. */
  pageHeight?(): number;
  /** Use predicted events where the browser offers them. Default true. */
  predicted?: boolean;
}

interface Press {
  readonly start: Vec2;
  readonly eraser: boolean;
  readonly clickCount: number;
  travel: number;
}

interface LastDown {
  readonly time: number;
  readonly screen: Vec2;
  readonly kind: PointerKind;
  readonly button: number;
  readonly count: number;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function kindOf(pointerType: string): PointerKind {
  return pointerType === 'pen' || pointerType === 'touch' ? pointerType : 'mouse';
}

/** Barrel button (secondary) or eraser end on a pen. */
function penEraserInUse(raw: RawPointerEvent): boolean {
  if (raw.pointerType !== 'pen') return false;
  return (
    (raw.buttons & 32) !== 0 || raw.button === 5 || (raw.buttons & 2) !== 0 || raw.button === 2
  );
}

export class EventNormalizer {
  readonly #options: NormalizerOptions;
  readonly #presses = new Map<number, Press>();
  #lastDown: LastDown | null = null;

  constructor(options: NormalizerOptions) {
    this.#options = options;
  }

  pointer(raw: RawPointerEvent): BoardPointerEvent {
    const kind = kindOf(raw.pointerType);
    const origin = this.#options.origin();
    const sample = (s: RawPointerSample): PointerSample => this.#sample(s, origin);

    const own = sample(raw);
    let samples: PointerSample[] = [own];
    if (raw.type === 'move' && typeof raw.getCoalescedEvents === 'function') {
      const coalesced = raw.getCoalescedEvents();
      if (coalesced.length > 0) {
        samples = coalesced.map(sample);
        const last = samples[samples.length - 1]!;
        // The list normally ends with the event itself; add it only if it does not.
        if (last.screen.x !== own.screen.x || last.screen.y !== own.screen.y) samples.push(own);
      }
    }

    let predicted: PointerSample[] = [];
    if (
      raw.type === 'move' &&
      this.#options.predicted !== false &&
      typeof raw.getPredictedEvents === 'function'
    ) {
      try {
        predicted = raw.getPredictedEvents().map(sample);
      } catch {
        predicted = [];
      }
    }

    let press = this.#presses.get(raw.pointerId);
    let clickCount = 0;
    let eraser: boolean;
    if (raw.type === 'down') {
      clickCount = this.#countClick(kind, raw.button, own);
      eraser = penEraserInUse(raw);
      press = { start: own.screen, eraser, clickCount, travel: 0 };
      this.#presses.set(raw.pointerId, press);
    } else if (press !== undefined) {
      clickCount = press.clickCount;
      eraser = press.eraser;
      for (const s of samples) {
        press.travel = Math.max(press.travel, distance(s.screen, press.start));
      }
    } else {
      eraser = penEraserInUse(raw);
    }
    const travel = press?.travel ?? 0;
    if (raw.type === 'up' || raw.type === 'cancel' || raw.type === 'leave') {
      this.#presses.delete(raw.pointerId);
    }

    return {
      type: raw.type,
      pointerId: raw.pointerId,
      pointerType: kind,
      isPrimary: raw.isPrimary,
      button: raw.button,
      buttons: raw.buttons,
      screen: own.screen,
      world: own.world,
      pressure: own.pressure,
      tiltX: own.tiltX,
      tiltY: own.tiltY,
      time: own.time,
      hasPressure: kind === 'pen',
      samples,
      predicted,
      modifiers: modifiersOf(raw),
      eraser,
      clickCount,
      travel,
    };
  }

  wheel(raw: RawWheelEvent): BoardWheelEvent {
    const origin = this.#options.origin();
    const screen = { x: finite(raw.clientX, 0) - origin.x, y: finite(raw.clientY, 0) - origin.y };
    const unit =
      raw.deltaMode === 1
        ? WHEEL_LINE_PX
        : raw.deltaMode === 2
          ? (this.#options.pageHeight?.() ?? WHEEL_PAGE_PX)
          : 1;
    return {
      screen,
      world: this.#options.toWorld(screen),
      dx: finite(raw.deltaX, 0) * unit,
      dy: finite(raw.deltaY, 0) * unit,
      modifiers: modifiersOf(raw),
    };
  }

  key(raw: RawKeyEvent): BoardKeyEvent {
    return {
      type: raw.type,
      key: raw.key,
      code: raw.code,
      repeat: raw.repeat,
      modifiers: modifiersOf(raw),
    };
  }

  /** Forgets every press (the host lost focus or the board was replaced). */
  reset(): void {
    this.#presses.clear();
    this.#lastDown = null;
  }

  #sample(s: RawPointerSample, origin: Vec2): PointerSample {
    const screen = { x: finite(s.clientX, 0) - origin.x, y: finite(s.clientY, 0) - origin.y };
    return {
      screen,
      world: this.#options.toWorld(screen),
      pressure: clamp(finite(s.pressure, 0), 0, 1),
      tiltX: clamp(finite(s.tiltX, 0), -90, 90),
      tiltY: clamp(finite(s.tiltY, 0), -90, 90),
      time: finite(s.timeStamp, 0),
    };
  }

  #countClick(kind: PointerKind, button: number, at: PointerSample): number {
    const last = this.#lastDown;
    const again =
      last !== null &&
      last.kind === kind &&
      last.button === button &&
      at.time - last.time >= 0 &&
      at.time - last.time <= DOUBLE_CLICK_MS &&
      distance(at.screen, last.screen) <= DOUBLE_CLICK_SLOP_PX;
    const count = again ? last.count + 1 : 1;
    this.#lastDown = { time: at.time, screen: at.screen, kind, button, count };
    return count;
  }
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
