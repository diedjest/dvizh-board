/**
 * `BoardRenderer`: the engine's face to `@dvizh/render` (ARCHITECTURE.md section 8.1).
 *
 * It creates a `RenderCore` on mount, keeps the core's camera and page background in step with the
 * engine, and draws the active tool's overlay on L5. Before `mount` it only remembers the
 * background, so an engine without a DOM (the tests, a headless run) works and costs nothing.
 */
import type { DrawContext } from '@dvizh/draw';
import { RenderCore, measure, observeSize, type Camera } from '@dvizh/render';
import type { PageBackground } from '@dvizh/schema';
import type { CameraController } from './camera/controller';
import type { OverlayHandle } from './services';

export interface BoardRendererOptions {
  readonly camera: CameraController;
  /** Draws the overlay (L5) in screen space. */
  readonly drawOverlay: (dc: DrawContext) => void;
  readonly onError?: (error: unknown, site: string) => void;
}

export class BoardRenderer {
  /** Lets tools ask for an overlay repaint without knowing whether anything is mounted. */
  readonly overlay: OverlayHandle = { invalidate: () => this.#core?.invalidate('L5') };

  readonly #camera: CameraController;
  readonly #drawOverlay: (dc: DrawContext) => void;
  readonly #onError: ((error: unknown, site: string) => void) | undefined;
  #core: RenderCore | null = null;
  #host: HTMLElement | null = null;
  #background: PageBackground | undefined;
  #disposers: (() => void)[] = [];

  constructor(options: BoardRendererOptions) {
    this.#camera = options.camera;
    this.#drawOverlay = options.drawOverlay;
    this.#onError = options.onError;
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
      ...(this.#background === undefined ? {} : { background: this.#background }),
      ...(this.#onError === undefined ? {} : { onError: this.#onError }),
    });
    this.#core = core;
    this.#host = host;
    core.layers.setDrawer('L5', ({ dc }) => this.#drawOverlay(dc));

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

  /** The background of the shown page. Remembered across mounts. */
  setBackground(background: PageBackground | undefined): void {
    this.#background = background;
    this.#core?.setBackground(background);
  }
}
