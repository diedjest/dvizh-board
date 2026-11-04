/**
 * `SessionStore`: the session tier of ARCHITECTURE.md section 8, on Zustand's vanilla store.
 *
 * It follows the `getState` / `subscribe` shape React's `useSyncExternalStore` wants, so the UI's
 * `useSession(selector)` needs no adapter. State is replaced, never mutated, and every setter
 * returns without notifying when nothing changed.
 */
import type { ItemId, PageId } from '@dvizh/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  initialSessionState,
  type CameraSnapshot,
  type PersistedSession,
  type SessionState,
  type ToolId,
} from './state';

export type SessionListener = (state: SessionState, previous: SessionState) => void;

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export class SessionStore {
  readonly #api: StoreApi<SessionState>;

  constructor(initial: Partial<SessionState> = {}) {
    this.#api = createStore<SessionState>(() => ({ ...initialSessionState(), ...initial }));
  }

  getState(): SessionState {
    return this.#api.getState();
  }

  getInitialState(): SessionState {
    return this.#api.getInitialState();
  }

  /** Calls `listener` after each change. Returns the unsubscribe function. */
  subscribe(listener: SessionListener): () => void {
    return this.#api.subscribe(listener);
  }

  /** Replaces the given fields in one notification. */
  patch(change: Partial<SessionState>): void {
    const current = this.#api.getState();
    for (const key of Object.keys(change) as (keyof SessionState)[]) {
      if (!Object.is(change[key], current[key])) {
        this.#api.setState(change);
        return;
      }
    }
  }

  setCurrentPage(pageId: PageId | null): void {
    this.patch({ currentPageId: pageId });
  }

  /** Remembers the camera of `pageId`. Throws `RangeError` for a camera that is not finite. */
  setCamera(pageId: PageId, camera: CameraSnapshot): void {
    if (!Number.isFinite(camera.x) || !Number.isFinite(camera.y) || !(camera.zoom > 0)) {
      throw new RangeError('A camera needs finite x and y and a positive zoom');
    }
    const previous = this.#api.getState().cameras[pageId];
    if (
      previous !== undefined &&
      previous.x === camera.x &&
      previous.y === camera.y &&
      previous.zoom === camera.zoom
    ) {
      return;
    }
    this.#api.setState((state) => ({
      cameras: { ...state.cameras, [pageId]: { x: camera.x, y: camera.y, zoom: camera.zoom } },
    }));
  }

  setSelection(ids: readonly ItemId[]): void {
    if (sameIds(ids, this.#api.getState().selection)) return;
    this.patch({ selection: [...ids] });
  }

  setActiveTool(tool: ToolId): void {
    this.patch({ activeTool: tool });
  }

  setSnapEnabled(enabled: boolean): void {
    this.patch({ snapEnabled: enabled });
  }

  setPrecision(enabled: boolean): void {
    this.patch({ precision: enabled });
  }

  setFocusedPlane(id: ItemId | null): void {
    this.patch({ focusedPlaneId: id });
  }

  setReplayStep(step: number | null): void {
    this.patch({ replayStep: step });
  }

  /** Applies a decoded `meta.session_state` over the current state. */
  hydrate(saved: Partial<PersistedSession>): void {
    this.patch(saved);
  }
}
