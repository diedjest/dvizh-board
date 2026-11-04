/**
 * `CameraController`: the engine's camera (ARCHITECTURE.md section 8.1).
 *
 * It holds the live `Camera` of the shown page, applies pan and zoom, and remembers the camera of
 * each page in the session store. It owns no pixels: the renderer listens and repaints. It is the
 * `CameraSink` the gesture recognizer drives and the `camera` field of `ToolContext`.
 *
 * Pointer-rate data stays out of React: a pan updates this object, the renderer and the session
 * store; a component only re-renders if its selector over the session changes.
 */
import type { Rect, Vec2 } from '@dvizh/geom2d';
import { Camera, DEFAULT_CAMERA } from '@dvizh/render';
import type { PageId } from '@dvizh/schema';
import type { CameraSink } from '../input/gestures';
import type { SessionStore } from '../session/store';
import { fitCamera, type FitOptions, type ViewportSize } from './fit';

/** One keyboard zoom step (Ctrl+Plus, Ctrl+Minus). */
export const ZOOM_STEP = 1.25;

export type CameraListener = (camera: Camera) => void;

export class CameraController implements CameraSink {
  readonly #session: SessionStore;
  readonly #listeners = new Set<CameraListener>();
  #camera: Camera = DEFAULT_CAMERA;
  #pageId: PageId | null = null;
  #viewport: ViewportSize = { width: 0, height: 0 };

  constructor(session: SessionStore) {
    this.#session = session;
  }

  get camera(): Camera {
    return this.#camera;
  }

  get pageId(): PageId | null {
    return this.#pageId;
  }

  /** The size of the board host in CSS pixels; 0 x 0 before the engine is mounted. */
  get viewport(): ViewportSize {
    return this.#viewport;
  }

  setViewport(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
      throw new RangeError('The viewport size must be finite and not negative');
    }
    this.#viewport = { width, height };
  }

  /** The middle of the viewport, which keyboard zoom keeps fixed. */
  get center(): Vec2 {
    return { x: this.#viewport.width / 2, y: this.#viewport.height / 2 };
  }

  /** Calls `listener` after the camera changes. Returns the unsubscribe function. */
  subscribe(listener: CameraListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Switches to the camera remembered for `pageId`, or the default camera for a page not seen
   * before. Always notifies, so the renderer repaints for the new page.
   */
  bindPage(pageId: PageId | null): void {
    this.#pageId = pageId;
    const saved = pageId === null ? undefined : this.#session.getState().cameras[pageId];
    this.#camera =
      saved === undefined
        ? DEFAULT_CAMERA
        : new Camera({ x: saved.x, y: saved.y, zoom: saved.zoom });
    this.#emit();
  }

  /** Replaces the camera. A camera that maps identically is ignored. */
  set(camera: Camera): void {
    if (this.#camera.isSame(camera)) return;
    this.#camera = camera;
    if (this.#pageId !== null) {
      this.#session.setCamera(this.#pageId, { x: camera.x, y: camera.y, zoom: camera.zoom });
    }
    this.#emit();
  }

  panBy(dx: number, dy: number): void {
    this.set(this.#camera.panBy(dx, dy));
  }

  zoomAbout(anchor: Vec2, factor: number): void {
    this.set(this.#camera.zoomAbout(anchor, factor));
  }

  zoomIn(): void {
    this.zoomAbout(this.center, ZOOM_STEP);
  }

  zoomOut(): void {
    this.zoomAbout(this.center, 1 / ZOOM_STEP);
  }

  /** 100%, keeping the middle of the viewport fixed. */
  zoomTo100(): void {
    this.set(this.#camera.zoomToAbout(this.center, 1));
  }

  /** Frames `bounds` (the page content when omitted). An empty page returns to the default camera. */
  zoomToFit(bounds: Rect | null, options?: FitOptions): void {
    this.set(fitCamera(bounds, this.#viewport, options));
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(this.#camera);
      } catch {
        // A bad listener must not break navigation.
      }
    }
  }
}
