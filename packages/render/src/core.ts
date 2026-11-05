/**
 * `RenderCore`: the camera, the frame scheduler and the layers wired together on one container.
 *
 * It owns no document state. The engine feeds it a camera, a static layer and drawers, and tells it
 * what is dirty; the core turns that into on-demand frames. When nothing is dirty and nothing
 * animates, no frame is armed (see `FrameScheduler`).
 */
import { PathBuilder, type PathData } from '@dvizh/draw';
import { getTheme, type PageBackground, type Theme } from '@dvizh/schema';
import { drawBackground } from './background';
import type { PatternPlan } from './background-plan';
import { Camera } from './camera';
import type { LayerId } from './dirty';
import { LayerManager, type LayerManagerOptions } from './layers';
import { measure, observeSize, type SizeSample } from './resize';
import { FrameScheduler, type FrameSchedulerOptions } from './scheduler';
import type { StaticLayer } from './static-layer';
import { resolvePageTheme } from './theme';
import { computeViewport } from './viewport';

export interface RenderCoreOptions {
  readonly camera?: Camera;
  readonly staticLayer?: StaticLayer;
  /**
   * The page background to draw on L0: paper and pattern, in the theme it names. Without one, L0
   * is filled with `paper` if given, and is otherwise left clear.
   */
  readonly background?: PageBackground;
  /**
   * A plain CSS color for L0, used only while no `background` is set. The caller resolves it from
   * a theme token; the core never hard-codes a color.
   */
  readonly paper?: string;
  readonly scheduler?: FrameSchedulerOptions;
  /** Follow container size and device pixel ratio changes. Default true. */
  readonly autoResize?: boolean;
  readonly layers?: Omit<LayerManagerOptions, 'onError'>;
  /** Receives errors from drawers and phase handlers. Default: rethrow asynchronously. */
  readonly onError?: (error: unknown, site: string) => void;
}

function sameColorRef(
  a: PageBackground['colorOverride'],
  b: PageBackground['colorOverride'],
): boolean {
  if (a === null || b === null) return a === b;
  if ('token' in a) return 'token' in b && a.token === b.token;
  return 'rgba' in b && a.rgba === b.rgba;
}

export class RenderCore {
  readonly scheduler: FrameScheduler;
  readonly layers: LayerManager;
  readonly #container: HTMLElement;
  readonly #disposers: (() => void)[] = [];
  #camera: Camera;
  #paperPath: PathData | null = null;
  #paper: string | undefined;
  #background: PageBackground | undefined;
  #theme: Theme = getTheme('light');
  #lastPlan: PatternPlan | null = null;
  #lastDpr = Number.NaN;
  #disposed = false;

  constructor(container: HTMLElement, options: RenderCoreOptions = {}) {
    const onError =
      options.onError ??
      ((error: unknown) => {
        queueMicrotask(() => {
          throw error;
        });
      });
    this.#container = container;
    this.#camera = options.camera ?? new Camera();
    this.#paper = options.paper;
    this.#background = options.background;
    if (options.background !== undefined) this.#theme = resolvePageTheme(options.background);

    const view = container.ownerDocument.defaultView;
    if (view !== null && view.getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }

    this.scheduler = new FrameScheduler({
      ...options.scheduler,
      onError: (error, site) => onError(error, site),
    });
    this.layers = new LayerManager(container, {
      ...options.layers,
      onError: (error, layer) => onError(error, layer),
    });

    this.scheduler.on('draw', (frame) => {
      this.#followRatio();
      this.layers.drawDirty(this.#camera, frame);
    });

    if (options.staticLayer !== undefined) this.layers.setStaticLayer(options.staticLayer);
    this.layers.setDrawer('L0', ({ dc, camera, viewport }) => {
      const background = this.#background;
      if (background !== undefined) {
        this.#lastPlan = drawBackground(dc, {
          background,
          camera,
          cssWidth: viewport.cssWidth,
          cssHeight: viewport.cssHeight,
          pixelRatio: viewport.dpr,
          theme: this.#theme,
        });
        return;
      }
      this.#lastPlan = null;
      const paper = this.#paper;
      if (paper === undefined) return;
      this.#paperPath ??= new PathBuilder().rect(0, 0, 1, 1).build();
      dc.save();
      dc.transform([viewport.cssWidth, 0, 0, viewport.cssHeight, 0, 0]);
      dc.fillPath(this.#paperPath, { color: paper, opacity: 1 });
      dc.restore();
    });

    this.#applySize(measure(container));
    if (options.autoResize !== false) {
      this.#disposers.push(observeSize(container, (sample) => this.#resizeNow(sample)));
    }
    this.scheduler.request();
  }

  get camera(): Camera {
    return this.#camera;
  }

  /** Replaces the camera. A camera that maps identically is ignored, so no frame is spent. */
  setCamera(camera: Camera): void {
    if (this.#camera.isSame(camera)) return;
    this.#camera = camera;
    // Background, content and overlay all depend on the view.
    this.layers.invalidate('L0');
    this.layers.invalidate('L1');
    // Wet ink is drawn from world coordinates through the camera, so while something is on it (a
    // drawer is set) a camera change redraws it. An empty wet layer stays untouched.
    if (this.layers.hasDrawer('L3')) this.layers.invalidate('L3');
    this.layers.invalidate('L4');
    this.layers.invalidate('L5');
    this.layers.invalidate('L6');
    this.scheduler.request();
  }

  /** Sets the L0 fill (a resolved CSS color) and repaints the background. */
  setPaper(color: string | undefined): void {
    this.#paper = color;
    this.invalidate('L0');
  }

  /** The theme the page is drawn in, with the page's color overrides applied. */
  get theme(): Theme {
    return this.#theme;
  }

  /** The marks L0 drew last, or null when no background is set or L0 has not painted yet. */
  get backgroundPlan(): PatternPlan | null {
    return this.#lastPlan;
  }

  /**
   * Sets (or, with `undefined`, clears) the page background. The record is never touched: the core
   * only reads it. A change of pattern, spacing or subdivisions repaints L0. A change of theme or
   * color override repaints every layer, because every layer resolves its colors against the
   * theme (section 10.8). An identical background is ignored.
   */
  setBackground(background: PageBackground | undefined): void {
    const previous = this.#background;
    if (previous === background) return;
    this.#background = background;
    if (background !== undefined) this.#theme = resolvePageTheme(background);
    else this.#theme = getTheme('light');
    const themeChanged =
      previous === undefined ||
      background === undefined ||
      previous.theme !== background.theme ||
      !sameColorRef(previous.colorOverride, background.colorOverride) ||
      !sameColorRef(previous.patternColorOverride, background.patternColorOverride);
    if (themeChanged) this.invalidateAll();
    else this.invalidate('L0');
  }

  /** Marks a layer dirty and asks for a frame. */
  invalidate(layer: LayerId): void {
    this.layers.invalidate(layer);
    this.scheduler.request();
  }

  invalidateAll(): void {
    this.layers.invalidateAll();
    this.scheduler.request();
  }

  /**
   * Re-measures the container and repaints at once. The observer already does this; call it when
   * the container was resized by something the observer cannot see.
   */
  resize(): void {
    this.#resizeNow(measure(this.#container));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const dispose of this.#disposers) dispose();
    this.#disposers.length = 0;
    this.scheduler.dispose();
    this.layers.dispose();
  }

  /**
   * A ratio change normally arrives as an event (see `observeSize`). Not every browser or
   * emulation raises one, so each frame also compares the ratio the canvases were sized for with
   * the current one. It is a property read, so it costs nothing while idle (no frame runs).
   */
  #followRatio(): void {
    const dpr = this.#container.ownerDocument.defaultView?.devicePixelRatio;
    if (dpr === undefined || dpr === this.#lastDpr) return;
    const vp = this.layers.viewport;
    this.#applySize({ cssWidth: vp.cssWidth, cssHeight: vp.cssHeight, dpr });
  }

  #applySize(sample: SizeSample): boolean {
    this.#lastDpr = sample.dpr;
    return this.layers.resize(
      computeViewport(sample.cssWidth, sample.cssHeight, sample.dpr, sample.devicePixels),
    );
  }

  /**
   * Resizing clears the canvases, and the browser paints right after a resize observer callback.
   * Painting synchronously here avoids a blank frame; it is not a scheduler frame, so the frame
   * counter and the idle guarantee are unaffected.
   */
  #resizeNow(sample: SizeSample): void {
    if (this.#disposed) return;
    if (!this.#applySize(sample)) return;
    this.layers.drawDirty(this.#camera);
  }
}
