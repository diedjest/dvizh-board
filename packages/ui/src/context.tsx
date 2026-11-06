/**
 * Providers and the selector hooks of ARCHITECTURE.md section 8: `useSession`, `usePrefs`,
 * `useUi`. Every hook reads through `useSyncExternalStore`, never by subscribing in an effect.
 *
 * A selector should return a primitive or a reference that only changes when the value does
 * (state in these stores is replaced, never mutated). A component re-renders only when the value
 * its selector returns changes, which is what keeps pointer-rate session updates (the camera)
 * away from components that do not read the camera.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import type {
  BoardEngine,
  BoardView,
  EngineSnapshot,
  PenSettings,
  SelectionInfo,
  SessionState,
  ShapeSettings,
} from '@dvizh/engine';
import type { ColorRef, Theme } from '@dvizh/schema';
import type { PrefsState, PrefsStore } from './stores/prefs-store';
import type { UiState, UiStore } from './stores/ui-store';

// --- Generic selector hook --------------------------------------------------------------------

/**
 * Subscribes to an external store and returns `select()` of it. Repeated reads return the
 * previous value while `isEqual` says nothing changed, so a selector that builds a fresh array
 * does not cause a render per notification.
 */
export function useExternalSelector<T>(
  subscribe: (onChange: () => void) => () => void,
  select: () => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const [cache] = useState(() => new SelectorCache<T>());
  const read = (): T => cache.read(select, isEqual);
  return useSyncExternalStore(subscribe, read, read);
}

/** Remembers the last selected value, so an equal one is returned as the same reference. */
class SelectorCache<T> {
  #last: { readonly value: T } | null = null;

  read(select: () => T, isEqual: (a: T, b: T) => boolean): T {
    const next = select();
    const last = this.#last;
    if (last !== null && isEqual(last.value, next)) return last.value;
    this.#last = { value: next };
    return next;
  }
}

export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

// --- Engine -----------------------------------------------------------------------------------

const EngineContext = createContext<BoardEngine | null>(null);

export interface EngineProviderProps {
  readonly engine: BoardEngine;
  readonly children: ReactNode;
}

/** Makes the open board's engine available to the board screen's components. */
export function EngineProvider({ engine, children }: EngineProviderProps): ReactElement {
  return <EngineContext.Provider value={engine}>{children}</EngineContext.Provider>;
}

export function useEngine(): BoardEngine {
  const engine = useContext(EngineContext);
  if (engine === null) throw new Error('useEngine needs an EngineProvider above it');
  return engine;
}

/** A value derived from the session store (camera, selection, tool, snapping...). */
export function useSession<T>(selector: (state: SessionState) => T): T {
  const { session } = useEngine();
  const subscribe = useCallback((onChange: () => void) => session.subscribe(onChange), [session]);
  return useExternalSelector(subscribe, () => selector(session.getState()));
}

/** A value derived from the pen's settings (width, line style, smoothing, mouse thinning). */
export function usePen<T>(selector: (state: PenSettings) => T): T {
  const { ink } = useEngine();
  const subscribe = useCallback((onChange: () => void) => ink.subscribe(onChange), [ink]);
  return useExternalSelector(subscribe, () => selector(ink.getState()));
}

/**
 * A value derived from `engine.snapshot()`: undo availability, the registered tools, read-only.
 * The engine tells us when any of it may have changed.
 */
export function useEngineSnapshot<T>(
  selector: (snapshot: EngineSnapshot) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const engine = useEngine();
  const subscribe = useCallback((onChange: () => void) => engine.subscribe(onChange), [engine]);
  return useExternalSelector(subscribe, () => selector(engine.snapshot()), isEqual);
}

/** The open board's view: title, pages, save status, read-only. Replaced on every change. */
export function useBoardView(): BoardView {
  const { board } = useEngine();
  const subscribe = useCallback((onChange: () => void) => board.subscribe(onChange), [board]);
  return useSyncExternalStore(subscribe, () => board.view);
}

// --- Stores -----------------------------------------------------------------------------------

export interface Stores {
  readonly prefs: PrefsStore;
  readonly ui: UiStore;
}

const StoresContext = createContext<Stores | null>(null);

export interface StoresProviderProps extends Stores {
  readonly children: ReactNode;
}

export function StoresProvider({ prefs, ui, children }: StoresProviderProps): ReactElement {
  const value = useMemo(() => ({ prefs, ui }), [prefs, ui]);
  return <StoresContext.Provider value={value}>{children}</StoresContext.Provider>;
}

export function useStores(): Stores {
  const stores = useContext(StoresContext);
  if (stores === null) throw new Error('useStores needs a StoresProvider above it');
  return stores;
}

export function usePrefs<T>(selector: (state: PrefsState) => T): T {
  const { prefs } = useStores();
  const subscribe = useCallback((onChange: () => void) => prefs.subscribe(onChange), [prefs]);
  return useExternalSelector(subscribe, () => selector(prefs.getState()));
}

export function useUi<T>(selector: (state: UiState) => T): T {
  const { ui } = useStores();
  const subscribe = useCallback((onChange: () => void) => ui.subscribe(onChange), [ui]);
  return useExternalSelector(subscribe, () => selector(ui.getState()));
}

// --- Colors, shape style, selection -----------------------------------------------------------

/** The theme the shown page is drawn in. Changes when the page's theme or color overrides do. */
export function usePageTheme(): Theme {
  const engine = useEngine();
  const subscribe = useCallback((onChange: () => void) => engine.subscribe(onChange), [engine]);
  return useExternalSelector(subscribe, () => engine.pageTheme());
}

/** What can be done with the selection and the style it shares (see `SelectionInfo`). */
export function useSelectionInfo(): SelectionInfo {
  const engine = useEngine();
  const subscribe = useCallback((onChange: () => void) => engine.subscribe(onChange), [engine]);
  return useExternalSelector(subscribe, () => engine.selectionInfo());
}

/** A value derived from the style new shapes are created with. */
export function useShapeSettings<T>(selector: (state: ShapeSettings) => T): T {
  const { shapeSettings } = useEngine();
  const subscribe = useCallback(
    (onChange: () => void) => shapeSettings.subscribe(onChange),
    [shapeSettings],
  );
  return useExternalSelector(subscribe, () => selector(shapeSettings.getState()));
}

/** The colors used last, newest first. */
export function useRecentColors(): readonly ColorRef[] {
  const { prefs } = useStores();
  const subscribe = useCallback(
    (onChange: () => void) => prefs.subscribeRecentColors(onChange),
    [prefs],
  );
  return useSyncExternalStore(subscribe, () => prefs.recentColors);
}
