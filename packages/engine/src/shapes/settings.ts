/**
 * The style new shapes are created with (ARCHITECTURE.md sections 6.4 and 13.1): stroke color,
 * width, dash and opacity, the fill (none, solid or hatched) and the side count of a regular
 * polygon. Like the pen's settings they are the user's own choices, not document or session
 * state; `shape.set` changes them. The shape options bar (M07c) is their user interface.
 */
import {
  FillStyleSchema,
  StrokeStyleSchema,
  defaultFillStyle,
  defaultStrokeStyle,
  type FillStyle,
  type StrokeStyle,
} from '@dvizh/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';

export const MIN_POLYGON_SIDES = 3;
export const MAX_POLYGON_SIDES = 256;
export const DEFAULT_POLYGON_SIDES = 5;

export interface ShapeSettings {
  readonly stroke: StrokeStyle;
  readonly fill: FillStyle;
  /** Sides of a new regular polygon, 3 to 256. */
  readonly sides: number;
}

/** What `shape.set` accepts: any part of the settings, the style objects part by part. */
export interface ShapeSettingsChange {
  readonly stroke?: Partial<StrokeStyle>;
  readonly fill?: Partial<FillStyle>;
  readonly sides?: number;
}

export type ShapeSettingsListener = (state: ShapeSettings, previous: ShapeSettings) => void;

export function defaultShapeSettings(): ShapeSettings {
  return { stroke: defaultStrokeStyle(), fill: defaultFillStyle(), sides: DEFAULT_POLYGON_SIDES };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ShapeSettingsStore {
  readonly #api: StoreApi<ShapeSettings>;

  constructor(initial: ShapeSettingsChange = {}) {
    this.#api = createStore<ShapeSettings>(() => defaultShapeSettings());
    this.set(initial);
  }

  getState(): ShapeSettings {
    return this.#api.getState();
  }

  /** Calls `listener` after each change. Returns the unsubscribe function. */
  subscribe(listener: ShapeSettingsListener): () => void {
    return this.#api.subscribe(listener);
  }

  /**
   * Applies a change in one notification. Nothing is notified when nothing changed. Throws
   * `TypeError` for an invalid value and changes nothing.
   */
  set(change: ShapeSettingsChange): void {
    if (!isRecord(change)) throw new TypeError('shape.set needs an object of shape settings');
    const current = this.#api.getState();
    let stroke = current.stroke;
    let fill = current.fill;
    let sides = current.sides;
    for (const key of Object.keys(change)) {
      if (key !== 'stroke' && key !== 'fill' && key !== 'sides') {
        throw new TypeError(`"${key}" is not a shape setting`);
      }
    }
    if (change.stroke !== undefined) {
      if (!isRecord(change.stroke)) {
        throw new TypeError('The shape setting "stroke" must be an object');
      }
      const parsed = StrokeStyleSchema.safeParse({ ...current.stroke, ...change.stroke });
      if (!parsed.success) {
        throw new TypeError(`Invalid shape stroke: ${parsed.error.issues[0]?.message ?? ''}`);
      }
      stroke = parsed.data;
    }
    if (change.fill !== undefined) {
      if (!isRecord(change.fill)) throw new TypeError('The shape setting "fill" must be an object');
      const merged: Record<string, unknown> = { ...current.fill, ...change.fill };
      if (merged['hatch'] === undefined) delete merged['hatch'];
      const parsed = FillStyleSchema.safeParse(merged);
      if (!parsed.success) {
        throw new TypeError(`Invalid shape fill: ${parsed.error.issues[0]?.message ?? ''}`);
      }
      fill = parsed.data;
    }
    const wanted: unknown = change.sides;
    if (wanted !== undefined) {
      if (
        typeof wanted !== 'number' ||
        !Number.isInteger(wanted) ||
        wanted < MIN_POLYGON_SIDES ||
        wanted > MAX_POLYGON_SIDES
      ) {
        throw new TypeError(
          `The shape setting "sides" must be a whole number from ${MIN_POLYGON_SIDES} to ${MAX_POLYGON_SIDES}`,
        );
      }
      sides = wanted;
    }
    if (
      JSON.stringify(stroke) === JSON.stringify(current.stroke) &&
      JSON.stringify(fill) === JSON.stringify(current.fill) &&
      sides === current.sides
    ) {
      return;
    }
    this.#api.setState({ stroke, fill, sides });
  }
}
