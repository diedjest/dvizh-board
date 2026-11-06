/**
 * `PrefsStore`: the preferences tier of ARCHITECTURE.md section 8, over the platform's
 * `SettingsPort` (one JSON object). React reads it through `usePrefs`.
 *
 * Preferences are a shared file: other parts of the app (and tools) keep their own keys in it.
 * The store therefore remembers the whole object it loaded and writes it back with only its own
 * keys replaced (`theme`, `touch`, `ui`). Saves are debounced and never overlap.
 */
import { decodeFeatures, type EngineFeatures, type PenSettings } from '@dvizh/engine';
import type { SettingsPort } from '@dvizh/platform';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ColorRef } from '@dvizh/schema';
import { decodeRecent, pushRecent } from '../color';
import { decodeLayout, layoutOf, type UiLayout } from './ui-store';

export type ThemePreference = 'system' | 'light' | 'dark';
export type TouchPreference = 'auto' | 'on' | 'off';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];
export const TOUCH_PREFERENCES: readonly TouchPreference[] = ['auto', 'on', 'off'];

export interface PrefsState {
  readonly theme: ThemePreference;
  readonly touch: TouchPreference;
}

export const DEFAULT_PREFS: PrefsState = { theme: 'system', touch: 'auto' };

export const DEFAULT_PREFS_SAVE_DELAY_MS = 300;

export interface PrefsOptions {
  readonly saveDelayMs?: number;
  /** Receives a failed save. The store keeps its values and tries again with the next change. */
  readonly onSaveError?: (error: unknown) => void;
}

export type PrefsListener = (state: PrefsState, previous: PrefsState) => void;

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

export class PrefsStore {
  readonly #settings: SettingsPort | null;
  readonly #api: StoreApi<PrefsState> = createStore<PrefsState>(() => ({ ...DEFAULT_PREFS }));
  readonly #recent: StoreApi<readonly ColorRef[]> = createStore<readonly ColorRef[]>(() => []);
  readonly #delay: number;
  readonly #onSaveError: (error: unknown) => void;
  #raw: Record<string, unknown> = {};
  #layout: UiLayout | null = null;
  #layoutLoaded: Partial<UiLayout> = {};
  #pen: PenSettings | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #dirty = false;
  #saving: Promise<void> = Promise.resolve();

  /** `settings` is `null` for a host that has none (the values then live for the session). */
  constructor(settings: SettingsPort | null, options: PrefsOptions = {}) {
    this.#settings = settings;
    this.#delay = options.saveDelayMs ?? DEFAULT_PREFS_SAVE_DELAY_MS;
    this.#onSaveError = options.onSaveError ?? (() => undefined);
  }

  getState(): PrefsState {
    return this.#api.getState();
  }

  subscribe(listener: PrefsListener): () => void {
    return this.#api.subscribe(listener);
  }

  /** The saved layout, for building the `UiStore`. Empty before `load` or when nothing is saved. */
  get savedLayout(): Partial<UiLayout> {
    return this.#layoutLoaded;
  }

  /**
   * Reads the saved preferences. Never rejects: a missing, unreadable or damaged file leaves the
   * defaults, and each bad field falls back on its own.
   */
  async load(): Promise<void> {
    if (this.#settings === null) return;
    let loaded: Readonly<Record<string, unknown>>;
    try {
      loaded = await this.#settings.load();
    } catch {
      return;
    }
    if (typeof loaded !== 'object' || loaded === null) return;
    this.#raw = { ...loaded };
    this.#layoutLoaded = decodeLayout(loaded['ui']);
    this.#recent.setState(decodeRecent(loaded['recentColors']), true);
    const theme = oneOf(loaded['theme'], THEME_PREFERENCES);
    const touch = oneOf(loaded['touch'], TOUCH_PREFERENCES);
    this.#api.setState({
      ...(theme === undefined ? {} : { theme }),
      ...(touch === undefined ? {} : { touch }),
    });
  }

  /**
   * The saved pen settings exactly as stored (unvalidated: the engine's `decodePenSettings` reads
   * them), or `undefined` when none are saved. The pen is not part of `PrefsState`, so nothing
   * re-renders when it changes.
   */
  get savedPen(): unknown {
    return this.#raw['pen'];
  }

  /**
   * The feature flags saved under the `features` key, read each time so a flag set by editing the
   * file is seen at the next board open. Every flag is off unless the file says `true`. Nothing in
   * the app writes this key; the owner sets it by hand after Spike S1 (docs/spike-s1.md).
   */
  get features(): EngineFeatures {
    return decodeFeatures(this.#raw['features']);
  }

  /** Records the pen settings to save (the engine's pen settings changed). */
  setPen(pen: PenSettings): void {
    this.#pen = pen;
    this.#schedule();
  }

  /** The colors used last, newest first (the color picker's "recent" row). */
  get recentColors(): readonly ColorRef[] {
    return this.#recent.getState();
  }

  subscribeRecentColors(listener: () => void): () => void {
    return this.#recent.subscribe(listener);
  }

  /** Remembers `color` as the most recently used. */
  addRecentColor(color: ColorRef): void {
    const next = pushRecent(this.#recent.getState(), color);
    if (JSON.stringify(next) === JSON.stringify(this.#recent.getState())) return;
    this.#recent.setState(next, true);
    this.#schedule();
  }

  setTheme(theme: ThemePreference): void {
    if (this.getState().theme === theme) return;
    this.#api.setState({ theme });
    this.#schedule();
  }

  setTouch(touch: TouchPreference): void {
    if (this.getState().touch === touch) return;
    this.#api.setState({ touch });
    this.#schedule();
  }

  /** Records the layout to save. Called when the `UiStore` layout changes. */
  setLayout(layout: UiLayout): void {
    const previous = this.#layout;
    if (
      previous !== null &&
      previous.dockOpen === layout.dockOpen &&
      previous.dockTab === layout.dockTab &&
      previous.dockWidth === layout.dockWidth &&
      previous.pageStripOpen === layout.pageStripOpen
    ) {
      return;
    }
    this.#layout = layoutOf(layout);
    // The first call hands over the layout that was just loaded: nothing to write for it.
    if (previous !== null) this.#schedule();
  }

  /** Writes any pending change now. Resolves when the write has finished; never rejects. */
  flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#dirty) {
      this.#dirty = false;
      this.#saving = this.#saving.then(() => this.#write());
    }
    return this.#saving;
  }

  dispose(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(): void {
    if (this.#settings === null) return;
    this.#dirty = true;
    if (this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, this.#delay);
  }

  async #write(): Promise<void> {
    const settings = this.#settings;
    if (settings === null) return;
    const { theme, touch } = this.getState();
    const next: Record<string, unknown> = { ...this.#raw, theme, touch };
    if (this.#layout !== null) next['ui'] = this.#layout;
    if (this.#pen !== null) next['pen'] = this.#pen;
    const recent = this.#recent.getState();
    if (recent.length > 0 || 'recentColors' in this.#raw) next['recentColors'] = recent;
    try {
      await settings.save(next);
      this.#raw = next;
    } catch (error) {
      this.#onSaveError(error);
    }
  }
}
