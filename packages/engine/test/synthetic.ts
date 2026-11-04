/**
 * Synthetic input for the pipeline tests: plain objects shaped like DOM events, no browser.
 */
import {
  NO_MODIFIERS,
  type BoardPointerEvent,
  type PointerKind,
  type RawKeyEvent,
  type RawPointerEvent,
  type RawPointerSample,
  type RawPointerType,
  type RawWheelEvent,
} from '../src/index';

export interface PointerInit {
  id?: number;
  kind?: PointerKind | string;
  x?: number;
  y?: number;
  button?: number;
  buttons?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  t?: number;
  primary?: boolean;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
  /** Coalesced samples as `[x, y, t]` triples; the last should be the event itself. */
  coalesced?: readonly (readonly [number, number, number])[];
  predicted?: readonly (readonly [number, number, number])[] | 'throws';
  /** False models a browser without the coalesced/predicted methods. */
  coalescedSupported?: boolean;
  predictedSupported?: boolean;
}

function sample(
  x: number,
  y: number,
  t: number,
  over: Partial<RawPointerSample> = {},
): RawPointerSample {
  return { clientX: x, clientY: y, pressure: 0.5, tiltX: 0, tiltY: 0, timeStamp: t, ...over };
}

/** A raw pointer event. Without `t` the clock is the caller's job. */
export function raw(type: RawPointerType, init: PointerInit = {}): RawPointerEvent {
  const x = init.x ?? 0;
  const y = init.y ?? 0;
  const t = init.t ?? 0;
  const kind = init.kind ?? 'mouse';
  const base: RawPointerEvent = {
    type,
    pointerId: init.id ?? 1,
    pointerType: kind,
    isPrimary: init.primary ?? true,
    clientX: x,
    clientY: y,
    button: init.button ?? (type === 'move' || type === 'leave' ? -1 : 0),
    buttons: init.buttons ?? (type === 'down' || type === 'move' ? 1 : 0),
    pressure: init.pressure ?? 0.5,
    tiltX: init.tiltX ?? 0,
    tiltY: init.tiltY ?? 0,
    timeStamp: t,
    shiftKey: init.shift ?? false,
    ctrlKey: init.ctrl ?? false,
    altKey: init.alt ?? false,
    metaKey: init.meta ?? false,
  };
  const withCoalesced =
    init.coalesced !== undefined && init.coalescedSupported !== false
      ? {
          getCoalescedEvents: () =>
            init.coalesced!.map(([cx, cy, ct]) => sample(cx, cy, ct, { pressure: base.pressure })),
        }
      : {};
  const predicted = init.predicted;
  const withPredicted =
    predicted !== undefined && init.predictedSupported !== false
      ? {
          getPredictedEvents: () => {
            if (predicted === 'throws') throw new Error('predicted events unavailable');
            return predicted.map(([px, py, pt]) => sample(px, py, pt));
          },
        }
      : {};
  return { ...base, ...withCoalesced, ...withPredicted };
}

export function wheel(init: Partial<RawWheelEvent> = {}): RawWheelEvent {
  return {
    clientX: 0,
    clientY: 0,
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...init,
  };
}

export function key(
  type: 'down' | 'up',
  k: string,
  init: Partial<Omit<RawKeyEvent, 'type' | 'key'>> = {},
): RawKeyEvent {
  return {
    type,
    key: k,
    code: init.code ?? (k === ' ' ? 'Space' : `Key${k.toUpperCase()}`),
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...init,
  };
}

/** A normalized pointer event built directly, for testing the later pipeline stages in isolation. */
export function board(
  type: BoardPointerEvent['type'],
  init: Partial<BoardPointerEvent> & { x?: number; y?: number } = {},
): BoardPointerEvent {
  const x = init.x ?? init.screen?.x ?? 0;
  const y = init.y ?? init.screen?.y ?? 0;
  const screen = { x, y };
  const base: BoardPointerEvent = {
    type,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: type === 'move' || type === 'leave' ? -1 : 0,
    buttons: type === 'down' || type === 'move' ? 1 : 0,
    screen,
    world: screen,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    time: 0,
    hasPressure: false,
    samples: [{ screen, world: screen, pressure: 0.5, tiltX: 0, tiltY: 0, time: init.time ?? 0 }],
    predicted: [],
    modifiers: NO_MODIFIERS,
    eraser: false,
    clickCount: type === 'down' ? 1 : 0,
    travel: 0,
  };
  const rest: Partial<BoardPointerEvent> & { x?: number; y?: number } = { ...init };
  delete rest.x;
  delete rest.y;
  return { ...base, ...rest };
}
