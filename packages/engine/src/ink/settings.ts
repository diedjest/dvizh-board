/**
 * The pen's settings (ARCHITECTURE.md section 8, "Preferences: default pen").
 *
 * They are not document state and not per-board session state: they are the user's own choices,
 * kept by the app in its preferences file. The engine owns the live values (`InkSettingsStore`) so
 * the pen tool and the renderer read them; the UI changes them with the `pen.set` command and
 * saves them with the other preferences.
 */
import {
  DEFAULT_MOUSE_THINNING,
  DEFAULT_SMOOTHING,
  isMouseThinning,
  isPenWidthPreset,
  isSmoothingLevel,
  type MouseThinning,
  type PenWidthPreset,
  type SmoothingLevel,
} from '@dvizh/ink';
import { ColorRefSchema, DASH_STYLES, type ColorRef, type StrokeStyle } from '@dvizh/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';

export interface PenSettings {
  readonly widthPreset: PenWidthPreset;
  readonly dash: StrokeStyle['dash'];
  /** The pen's color. A token, so it follows the page theme. */
  readonly color: ColorRef;
  /** Outline smoothing; the stored points are never smoothed. A display preference. */
  readonly smoothing: SmoothingLevel;
  /** What a mouse or finger does about width: thin out with speed, or keep one width. */
  readonly mouseThinning: MouseThinning;
  /** The highlighter's color: one of the `highlight.*` tokens (or any color), so it follows the theme. */
  readonly highlighterColor: ColorRef;
}

export const DEFAULT_PEN_SETTINGS: PenSettings = Object.freeze({
  widthPreset: 'medium',
  dash: 'solid',
  color: Object.freeze({ token: 'ink.default' }) as ColorRef,
  smoothing: DEFAULT_SMOOTHING,
  mouseThinning: DEFAULT_MOUSE_THINNING,
  highlighterColor: Object.freeze({ token: 'highlight.yellow' }) as ColorRef,
});

export type PenSettingsListener = (state: PenSettings, previous: PenSettings) => void;

function isDash(value: unknown): value is StrokeStyle['dash'] {
  return typeof value === 'string' && (DASH_STYLES as readonly string[]).includes(value);
}

/**
 * Reads whatever fields of `value` are valid pen settings. Never throws: `value` may come from a
 * preferences file written by another version, and a bad field must not stop the app. Anything
 * that does not validate is left out, so the caller keeps its current value for it.
 */
export function decodePenSettings(value: unknown): Partial<PenSettings> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const out: { -readonly [K in keyof PenSettings]?: PenSettings[K] } = {};
  if (isPenWidthPreset(raw['widthPreset'])) out.widthPreset = raw['widthPreset'];
  if (isDash(raw['dash'])) out.dash = raw['dash'];
  if (isSmoothingLevel(raw['smoothing'])) out.smoothing = raw['smoothing'];
  if (isMouseThinning(raw['mouseThinning'])) out.mouseThinning = raw['mouseThinning'];
  const color = ColorRefSchema.safeParse(raw['color']);
  if (color.success) out.color = color.data;
  const highlighterColor = ColorRefSchema.safeParse(raw['highlighterColor']);
  if (highlighterColor.success) out.highlighterColor = highlighterColor.data;
  return out;
}

export class InkSettingsStore {
  readonly #api: StoreApi<PenSettings>;

  constructor(initial: Partial<PenSettings> = {}) {
    this.#api = createStore<PenSettings>(() => ({ ...DEFAULT_PEN_SETTINGS, ...initial }));
  }

  getState(): PenSettings {
    return this.#api.getState();
  }

  /** Calls `listener` after each change. Returns the unsubscribe function. */
  subscribe(listener: PenSettingsListener): () => void {
    return this.#api.subscribe(listener);
  }

  /**
   * Changes the given settings in one notification. Nothing is notified when nothing changed. Throws
   * `TypeError` for a value that is not a valid setting (and changes nothing).
   */
  set(change: Partial<PenSettings>): void {
    const clean = decodePenSettings(change);
    for (const key of Object.keys(change) as (keyof PenSettings)[]) {
      if (change[key] !== undefined && !(key in clean)) {
        throw new TypeError(
          `"${String(change[key])}" is not a valid value for the pen setting "${key}"`,
        );
      }
    }
    const current = this.#api.getState();
    const differs = (Object.keys(clean) as (keyof PenSettings)[]).some(
      (key) => !sameValue(clean[key], current[key]),
    );
    if (differs) this.#api.setState(clean);
  }

  /** Applies saved settings over the current ones; invalid fields are ignored. */
  hydrate(saved: unknown): void {
    this.set(decodePenSettings(saved));
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}
