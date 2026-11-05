/**
 * The pressure channel of a stroke (ARCHITECTURE.md sections 6.4 and 11.1).
 *
 * Every stored point carries a pressure. A pen reports it. A mouse does not, so for a mouse the
 * channel is derived while the stroke is captured: from the pointer's speed (`velocity`: slow is
 * thick, fast is thin) or a fixed value (`constant`). Deriving it at capture, from the raw samples
 * and their times, means the wet layer and the committed stroke draw the same width from the same
 * record, and nothing about the stroke depends on a preference that can change later.
 */

/** The pressure of a device that reports none, and the one a constant-width stroke stores. */
export const NEUTRAL_PRESSURE = 0.5;

/** How a stroke gets its pressure channel. */
export type PressureMode = 'device' | 'velocity' | 'constant';

/** The pressure at rest and at unbounded speed, for `velocity`. */
export const VELOCITY_PRESSURE_SLOW = 0.9;
export const VELOCITY_PRESSURE_FAST = 0.2;
/** Speed (CSS px per ms) at which the pressure has fallen by a factor of e from the slow end. */
export const VELOCITY_SCALE_PX_PER_MS = 1.2;
/** Time constant of the speed average (ms): shorter reacts faster, longer is steadier. */
export const VELOCITY_SMOOTHING_MS = 40;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * The pressure a pointer moving at `speed` (CSS px per ms) would have: `VELOCITY_PRESSURE_SLOW`
 * when still, falling smoothly and monotonically toward `VELOCITY_PRESSURE_FAST`.
 */
export function velocityPressure(speed: number): number {
  const v = Number.isFinite(speed) && speed > 0 ? speed : 0;
  return (
    VELOCITY_PRESSURE_FAST +
    (VELOCITY_PRESSURE_SLOW - VELOCITY_PRESSURE_FAST) * Math.exp(-v / VELOCITY_SCALE_PX_PER_MS)
  );
}

export interface PressureInput {
  /** Pointer position in CSS pixels. Speed is measured on screen: it is the hand's speed. */
  readonly x: number;
  readonly y: number;
  /** Milliseconds, any monotonic origin. */
  readonly time: number;
  /** The device pressure, 0 to 1 (ignored unless the mode is `device`). */
  readonly pressure: number;
}

/**
 * Produces the pressure of each sample of one stroke, in order. Create one per stroke.
 *
 * `velocity` keeps an exponential average of the speed (so one jittery sample does not make the
 * line flicker) and maps it with `velocityPressure`. Samples with a non-increasing time carry the
 * previous speed forward instead of dividing by zero.
 */
export class PressureModel {
  readonly mode: PressureMode;
  #last: PressureInput | null = null;
  #speed = 0;

  constructor(mode: PressureMode) {
    this.mode = mode;
  }

  /** True when the pressure varies, so the record's `pressureEnabled` is true. */
  get enabled(): boolean {
    return this.mode !== 'constant';
  }

  next(input: PressureInput): number {
    switch (this.mode) {
      case 'constant':
        return NEUTRAL_PRESSURE;
      case 'device':
        return Number.isFinite(input.pressure) ? clamp01(input.pressure) : NEUTRAL_PRESSURE;
      case 'velocity':
        return this.#velocity(input);
    }
  }

  #velocity(input: PressureInput): number {
    const last = this.#last;
    this.#last = input;
    // The first sample has no speed yet; start neutral so the line does not begin fat.
    if (last === null) return NEUTRAL_PRESSURE;
    const dt = input.time - last.time;
    if (dt > 0 && Number.isFinite(dt)) {
      const distance = Math.hypot(input.x - last.x, input.y - last.y);
      if (Number.isFinite(distance)) {
        const alpha = 1 - Math.exp(-dt / VELOCITY_SMOOTHING_MS);
        this.#speed += alpha * (distance / dt - this.#speed);
      }
    }
    return velocityPressure(this.#speed);
  }
}
