/**
 * Feature flags: behaviors that stay off until something justifies turning them on.
 *
 * `lowLatencyCanvas` asks the browser for a `desynchronized` wet-ink canvas (ARCHITECTURE.md 10.1).
 * It is only a hint, it can make the wet-to-dry handoff flicker, and whether it helps depends on
 * the machine. Spike S1 (docs/spike-s1.md) measures it on the owner's hardware with a real pen. Until
 * that measurement is recorded the flag is OFF by default, and nothing in the code turns it on.
 */
export interface EngineFeatures {
  readonly lowLatencyCanvas: boolean;
}

export const DEFAULT_FEATURES: EngineFeatures = Object.freeze({ lowLatencyCanvas: false });

/**
 * Reads the flags out of a saved value (the `features` key of the preferences file). Never throws.
 * A flag is on only for the boolean `true`: the text "true" or the number 1 is not a yes.
 */
export function decodeFeatures(value: unknown): EngineFeatures {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_FEATURES;
  const raw = value as Record<string, unknown>;
  return Object.freeze({
    lowLatencyCanvas: Object.hasOwn(raw, 'lowLatencyCanvas') && raw['lowLatencyCanvas'] === true,
  });
}
