/**
 * `BoardRenderer`: the engine's face to `@dvizh/render` (ARCHITECTURE.md section 8.1).
 *
 * It creates a `RenderCore` on mount, keeps the core's camera and page background in step with the
 * engine, and draws the active tool's overlay on L5. Before `mount` it only remembers the
 * background, so an engine without a DOM (the tests, a headless run) works and costs nothing.
 */
import type { DrawContext } from '@dvizh/draw';
import {
  DirectStaticLayer,
  RenderCore,
  measure,
  observeSize,
  type Camera,
  type StaticContentSource,
} from '@dvizh/render';
import { getTheme, type PageBackground, type Theme } from '@dvizh/schema';
import type { CameraController } from './camera/controller';
import { WetInk } from './ink/wet';
import type { OverlayHandle } from './services';

export interface BoardRendererOptions {
  readonly camera: CameraController;
  /** Draws the overlay (L5) in screen space. */
  readonly drawOverlay: (dc: DrawContext) => void;
  /** What L1 shows: the drawables of the shown page, in z-order. */
  readonly content: StaticContentSource;
  readonly onError?: (error: unknown, site: string) => void;
  /**
   * Ask the browser for a low-latency, unsynchronised wet-ink canvas (`features.lowLatencyCanvas`).
   * It is a hint that only a measurement on real hardware can justify (Spike S1): default false.
   */
  readonly lowLatencyCanvas?: boolean;
}

export class BoardRenderer {
  /** Lets tools ask for an overlay repaint without knowing whether anything is mounted. */
  readonly overlay: OverlayHandle = { invalidate: () => this.#core?.invalidate('L5') };

  /** The wet layer (L3): where a stroke shows while the pen is down. */
  readonly wet: WetInk = new WetInk({
    now: () => globalThis.performance.now(),
    frameCount: () => this.#core?.scheduler.frameCount ?? 0,
    onActive: (active) => this.#setWetDrawer(active),
    onDirty: () => this.#core?.invalidate('L3'),
    onCompositing: (compositing) => this.#core?.layers.setInkCompositing(compositing),
  });

  readonly #camera: CameraController;
  readonly #drawOverlay: (dc: DrawContext) => void;
  readonly #content: StaticContentSource;
  readonly #onError: ((error: unknown, site: string) => void) | undefined;
  #lowLatency: boolean;
  #core: RenderCore | null = null;
  #host: HTMLElement | null = null;
  #background: PageBackground | undefined;
  #disposers: (() => void)[] = [];

  constructor(options: BoardRendererOptions) {
    this.#camera = options.camera;
    this.#drawOverlay = options.drawOverlay;
    this.#content = options.content;
    this.#onError = options.onError;
    this.#lowLatency = options.lowLatencyCanvas === true;
  }

  /** Whether the wet-ink canvas is requested as `desynchronized` the next time the renderer mounts. */
  get lowLatencyCanvas(): boolean {
    return this.#lowLatency;
  }

  /**
   * Chooses the `desynchronized` hint for the wet-ink canvas. A canvas context's attributes are
   * fixed when it is created, so this takes effect at the next `mount` (unmount and mount again).
   */
  setLowLatencyCanvas(on: boolean): void {
    this.#lowLatency = on;
  }

  get mounted(): boolean {
    return this.#core !== null;
  }

  /** The render core while mounted. */
  get core(): RenderCore | null {
    return this.#core;
  }

  get host(): HTMLElement | null {
    return this.#host;
  }

  mount(host: HTMLElement): void {
    if (this.#core !== null) throw new Error('The renderer is already mounted');
    const core = new RenderCore(host, {
      camera: this.#camera.camera,
      staticLayer: new DirectStaticLayer(this.#content, {
        onItemError: (error) => this.#onError?.(error, 'item'),
      }),
      ...(this.#background === undefined ? {} : { background: this.#background }),
      ...(this.#onError === undefined ? {} : { onError: this.#onError }),
      layers: { desynchronizedInk: this.#lowLatency },
    });
    this.#core = core;
    this.#host = host;
    core.layers.setDrawer('L5', ({ dc }) => this.#drawOverlay(dc));
    core.layers.setInkCompositing(this.wet.compositing);
    if (this.wet.active) this.#setWetDrawer(true);

    const size = measure(host);
    this.#camera.setViewport(size.cssWidth, size.cssHeight);
    this.#disposers = [
      observeSize(host, (sample) => this.#camera.setViewport(sample.cssWidth, sample.cssHeight)),
      this.#camera.subscribe((camera: Camera) => core.setCamera(camera)),
    ];
  }

  unmount(): void {
    const core = this.#core;
    if (core === null) return;
    for (const dispose of this.#disposers) dispose();
    this.#disposers = [];
    this.#core = null;
    this.#host = null;
    core.dispose();
  }

  /** The page's content changed (a stroke was added, removed, undone): repaint L1. */
  invalidateContent(): void {
    this.#core?.invalidate('L1');
  }

  /** The theme the page is drawn in. */
  get theme(): Theme {
    return this.#core?.theme ?? getTheme('light');
  }

  #setWetDrawer(active: boolean): void {
    const core = this.#core;
    if (core === null) return;
    core.layers.setDrawer(
      'L3',
      active ? ({ dc, camera, frame }) => this.wet.paint(dc, camera, frame?.index) : null,
    );
    core.scheduler.request();
  }

  /** The background of the shown page. Remembered across mounts. */
  setBackground(background: PageBackground | undefined): void {
    this.#background = background;
    this.#core?.setBackground(background);
  }
}
