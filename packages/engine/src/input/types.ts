/**
 * Input event types (ARCHITECTURE.md section 11.1).
 *
 * Two layers. `Raw*` types are the few fields of a DOM event the pipeline reads, so the whole
 * pipeline runs in plain Node against synthetic events. `Board*` types are what the rest of the
 * engine sees: screen and world coordinates, every coalesced sample, modifiers as booleans.
 */
import type { Vec2 } from '@dvizh/geom2d';

export type PointerKind = 'mouse' | 'pen' | 'touch';

export interface Modifiers {
  readonly shift: boolean;
  /** The Control key. */
  readonly ctrl: boolean;
  readonly alt: boolean;
  /** The Meta key (Command on macOS). Shortcuts treat it like `ctrl`. */
  readonly meta: boolean;
}

export const NO_MODIFIERS: Modifiers = Object.freeze({
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
});

// ---------------------------------------------------------------------------------------------
// Raw events (the shape of a DOM PointerEvent, WheelEvent and KeyboardEvent)
// ---------------------------------------------------------------------------------------------

/** The fields of a coalesced or predicted `PointerEvent` the normalizer reads. */
export interface RawPointerSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly pressure: number;
  readonly tiltX: number;
  readonly tiltY: number;
  readonly timeStamp: number;
}

export type RawPointerType = 'down' | 'move' | 'up' | 'cancel' | 'leave';

export interface RawPointerEvent extends RawPointerSample {
  readonly type: RawPointerType;
  readonly pointerId: number;
  /** `'mouse'`, `'pen'` or `'touch'`; anything else is treated as a mouse. */
  readonly pointerType: string;
  readonly isPrimary: boolean;
  /** The button that changed (`-1` for none), as in `PointerEvent.button`. */
  readonly button: number;
  /** The buttons held, as in `PointerEvent.buttons` (bit 1 primary, 2 secondary, 4 middle, 32 eraser). */
  readonly buttons: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  /** Absent where the browser has no coalesced events. */
  getCoalescedEvents?(): readonly RawPointerSample[];
  /** Absent where the browser has no predicted events (feature detection). */
  getPredictedEvents?(): readonly RawPointerSample[];
}

export interface RawWheelEvent {
  readonly clientX: number;
  readonly clientY: number;
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 pixels, 1 lines, 2 pages, as in `WheelEvent.deltaMode`. */
  readonly deltaMode: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

export interface RawKeyEvent {
  readonly type: 'down' | 'up';
  /** `KeyboardEvent.key`. */
  readonly key: string;
  /** `KeyboardEvent.code`. */
  readonly code: string;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

// ---------------------------------------------------------------------------------------------
// Normalized events
// ---------------------------------------------------------------------------------------------

export interface PointerSample {
  /** CSS pixels from the top-left corner of the board host. */
  readonly screen: Vec2;
  /** World coordinates under the camera at the time of the event. */
  readonly world: Vec2;
  /** 0 to 1. Meaningful only when the event's `hasPressure` is true. */
  readonly pressure: number;
  /** Degrees, -90 to 90; 0 when the device reports none. */
  readonly tiltX: number;
  readonly tiltY: number;
  /** `performance.now()`-style milliseconds. */
  readonly time: number;
}

export type BoardPointerType = 'down' | 'move' | 'up' | 'cancel' | 'leave';

export interface BoardPointerEvent {
  readonly type: BoardPointerType;
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly isPrimary: boolean;
  readonly button: number;
  readonly buttons: number;
  /** Position of the event itself (the newest sample). */
  readonly screen: Vec2;
  readonly world: Vec2;
  readonly pressure: number;
  readonly tiltX: number;
  readonly tiltY: number;
  readonly time: number;
  /** True for a pen, which reports real pressure. A mouse reports a constant, so it is not pressure. */
  readonly hasPressure: boolean;
  /**
   * Every coalesced sample since the previous event, oldest first; the last one is the event's own
   * position. Never empty. Tools that store points MUST use these, not just `screen`.
   */
  readonly samples: readonly PointerSample[];
  /**
   * Predicted future samples (feature-detected, move events only). For the wet layer: they MUST
   * NEVER be stored in a record.
   */
  readonly predicted: readonly PointerSample[];
  readonly modifiers: Modifiers;
  /**
   * The pen's barrel button or eraser end was in use when this press started. Latched for the
   * whole press, so the stroke does not flip tools if the button is released mid-stroke.
   */
  readonly eraser: boolean;
  /** 1 for a single press, 2 for the second press of a double click, and so on. */
  readonly clickCount: number;
  /** The farthest the pointer has moved from where this press began, in CSS pixels. */
  readonly travel: number;
}

export interface BoardWheelEvent {
  readonly screen: Vec2;
  readonly world: Vec2;
  /** Pixels; lines and pages are converted. */
  readonly dx: number;
  readonly dy: number;
  readonly modifiers: Modifiers;
}

export interface BoardKeyEvent {
  readonly type: 'down' | 'up';
  readonly key: string;
  readonly code: string;
  readonly repeat: boolean;
  readonly modifiers: Modifiers;
}

export function modifiersOf(e: {
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}): Modifiers {
  return { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
}
