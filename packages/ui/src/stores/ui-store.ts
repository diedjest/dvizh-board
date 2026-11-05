/**
 * `UiStore`: the UI tier of ARCHITECTURE.md section 8 (open panels, dialogs, panel widths), on
 * Zustand's vanilla store so React reads it with `useSyncExternalStore` (`useUi`).
 *
 * The layout part (dock, page strip) is a preference and is saved through `PrefsStore`; the rest
 * (palette, toasts, which tool a rail group shows) lives for the session. Nothing here is
 * undoable and nothing here is document state.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';

export const DOCK_TABS = ['algebra', 'properties', 'cas', 'history', 'scene3d'] as const;
export type DockTab = (typeof DOCK_TABS)[number];

/** Dock width limits in CSS pixels (docs/design.md, Layout). */
export const DOCK_MIN_WIDTH = 240;
export const DOCK_MAX_WIDTH = 520;
export const DOCK_DEFAULT_WIDTH = 320;
/** One arrow-key step on the dock's resize handle. */
export const DOCK_KEY_STEP = 16;

/** The saved part of the UI state. */
export interface UiLayout {
  readonly dockOpen: boolean;
  readonly dockTab: DockTab;
  readonly dockWidth: number;
  readonly pageStripOpen: boolean;
}

export type ToastKind = 'info' | 'success' | 'error';

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  /** Already translated. */
  readonly message: string;
}

export interface UiState extends UiLayout {
  readonly paletteOpen: boolean;
  readonly toasts: readonly Toast[];
  /** The tool each rail group currently shows, by group id (the last one picked from its flyout). */
  readonly groupTools: Readonly<Record<string, string>>;
}

export const DEFAULT_LAYOUT: UiLayout = {
  dockOpen: true,
  dockTab: 'algebra',
  dockWidth: DOCK_DEFAULT_WIDTH,
  pageStripOpen: true,
};

/** Keeps a dock width within the limits; anything that is not a finite number gives the default. */
export function clampDockWidth(width: number): number {
  if (!Number.isFinite(width)) return DOCK_DEFAULT_WIDTH;
  return Math.round(Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, width)));
}

export function isDockTab(value: unknown): value is DockTab {
  return typeof value === 'string' && (DOCK_TABS as readonly string[]).includes(value);
}

/**
 * Reads a saved layout. Never throws: the value came from a preferences file that may be damaged
 * or from another version, so each field is kept only if it is valid.
 */
export function decodeLayout(value: unknown): Partial<UiLayout> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const out: { -readonly [K in keyof UiLayout]?: UiLayout[K] } = {};
  if (typeof record['dockOpen'] === 'boolean') out.dockOpen = record['dockOpen'];
  if (isDockTab(record['dockTab'])) out.dockTab = record['dockTab'];
  if (typeof record['dockWidth'] === 'number' && Number.isFinite(record['dockWidth'])) {
    out.dockWidth = clampDockWidth(record['dockWidth']);
  }
  if (typeof record['pageStripOpen'] === 'boolean') out.pageStripOpen = record['pageStripOpen'];
  return out;
}

export function layoutOf(state: UiLayout): UiLayout {
  return {
    dockOpen: state.dockOpen,
    dockTab: state.dockTab,
    dockWidth: state.dockWidth,
    pageStripOpen: state.pageStripOpen,
  };
}

export const MAX_TOASTS = 4;
export const TOAST_MS: Readonly<Record<ToastKind, number>> = {
  info: 4000,
  success: 4000,
  error: 8000,
};

export type UiListener = (state: UiState, previous: UiState) => void;

export class UiStore {
  readonly #api: StoreApi<UiState>;
  readonly #timers = new Map<number, ReturnType<typeof setTimeout>>();
  #nextToast = 1;

  constructor(layout: Partial<UiLayout> = {}) {
    this.#api = createStore<UiState>(() => ({
      ...DEFAULT_LAYOUT,
      ...layout,
      dockWidth: clampDockWidth(layout.dockWidth ?? DEFAULT_LAYOUT.dockWidth),
      paletteOpen: false,
      toasts: [],
      groupTools: {},
    }));
  }

  getState(): UiState {
    return this.#api.getState();
  }

  subscribe(listener: UiListener): () => void {
    return this.#api.subscribe(listener);
  }

  // --- Palette -------------------------------------------------------------------------------

  openPalette(): void {
    this.#set({ paletteOpen: true });
  }

  closePalette(): void {
    this.#set({ paletteOpen: false });
  }

  togglePalette(): void {
    this.#set({ paletteOpen: !this.getState().paletteOpen });
  }

  // --- Dock ----------------------------------------------------------------------------------

  setDockOpen(open: boolean): void {
    this.#set({ dockOpen: open });
  }

  toggleDock(): void {
    this.#set({ dockOpen: !this.getState().dockOpen });
  }

  /** Opens the dock on `tab`. */
  showDockTab(tab: DockTab): void {
    this.#set({ dockOpen: true, dockTab: tab });
  }

  /** Opens the dock on `tab`, or closes it when it already shows that tab. */
  toggleDockTab(tab: DockTab): void {
    const { dockOpen, dockTab } = this.getState();
    if (dockOpen && dockTab === tab) this.#set({ dockOpen: false });
    else this.#set({ dockOpen: true, dockTab: tab });
  }

  setDockWidth(width: number): void {
    this.#set({ dockWidth: clampDockWidth(width) });
  }

  // --- Page strip ----------------------------------------------------------------------------

  setPageStripOpen(open: boolean): void {
    this.#set({ pageStripOpen: open });
  }

  togglePageStrip(): void {
    this.#set({ pageStripOpen: !this.getState().pageStripOpen });
  }

  // --- Rail ----------------------------------------------------------------------------------

  setGroupTool(group: string, tool: string): void {
    const current = this.getState().groupTools;
    if (current[group] === tool) return;
    this.#set({ groupTools: { ...current, [group]: tool } });
  }

  // --- Toasts --------------------------------------------------------------------------------

  /**
   * Shows a message that goes away by itself. A message already on screen is kept (its timer
   * restarts) rather than repeated; at most `MAX_TOASTS` show, oldest dropped first.
   */
  toast(kind: ToastKind, message: string): number {
    const existing = this.getState().toasts.find((t) => t.kind === kind && t.message === message);
    if (existing !== undefined) {
      this.#arm(existing.id, kind);
      return existing.id;
    }
    const id = this.#nextToast++;
    const next = [...this.getState().toasts, { id, kind, message }];
    while (next.length > MAX_TOASTS) {
      const dropped = next.shift();
      if (dropped !== undefined) this.#disarm(dropped.id);
    }
    this.#set({ toasts: next });
    this.#arm(id, kind);
    return id;
  }

  dismissToast(id: number): void {
    this.#disarm(id);
    const toasts = this.getState().toasts;
    if (toasts.some((t) => t.id === id)) this.#set({ toasts: toasts.filter((t) => t.id !== id) });
  }

  /** Cancels pending timers. Call when the store is no longer used. */
  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  // --- Internals -----------------------------------------------------------------------------

  #arm(id: number, kind: ToastKind): void {
    this.#disarm(id);
    this.#timers.set(
      id,
      setTimeout(() => this.dismissToast(id), TOAST_MS[kind]),
    );
  }

  #disarm(id: number): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.#timers.delete(id);
  }

  /** Applies a change, skipping the notification when no field differs. */
  #set(change: Partial<UiState>): void {
    const current = this.#api.getState();
    for (const key of Object.keys(change) as (keyof UiState)[]) {
      if (!Object.is(change[key], current[key])) {
        this.#api.setState(change);
        return;
      }
    }
  }
}
