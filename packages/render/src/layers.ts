/**
 * The layer manager: owns the surfaces of L0 to L6 (ARCHITECTURE.md section 10.1), sizes them for
 * the device pixel ratio, and paints the dirty ones.
 *
 * Rule: nothing above L1 clears anything below it. Dirtiness only cascades upward (`DirtyTracker`),
 * every layer paints onto its own surface, and L2 (hot content), which shares L1's canvas, is
 * restored over a snapshot of the finished L1 instead of repainting L1.
 */
import type { BlendMode, DrawContext } from '@dvizh/draw';
import type { Camera } from './camera';
import { Canvas2DBackend } from './canvas2d-backend';
import { DirtyTracker, type LayerId } from './dirty';
import type { FrameInfo } from './scheduler';
import type { StaticLayer } from './static-layer';
import { computeViewport, sameViewport, type Viewport } from './viewport';

/** What a canvas layer's drawer receives. `dc` maps CSS pixels to the canvas; the canvas is cleared. */
export interface CanvasPaint {
  readonly dc: DrawContext;
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly frame: FrameInfo | undefined;
}

/** What the L4 and L6 synchronisers receive: the host element and the current camera. */
export interface HostPaint {
  readonly host: HTMLElement;
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly frame: FrameInfo | undefined;
}

export type CanvasDrawer = (paint: CanvasPaint) => void;
export type HostSync = (paint: HostPaint) => void;

export type CanvasDrawerLayer = 'L0' | 'L2' | 'L3' | 'L5';
export type HostLayer = 'L4' | 'L6';

/**
 * How the wet-ink canvas (L3) combines with the content under it. A highlighter's wet stroke is
 * drawn opaque on L3 and the canvas as a whole is multiplied with L1 and faded to `opacity`, so
 * the stroke stays one even tone however many times it crosses itself.
 */
export interface InkCompositing {
  readonly blend: BlendMode;
  /** 0 to 1, applied to the whole layer. */
  readonly opacity: number;
}

export const NORMAL_INK_COMPOSITING: InkCompositing = Object.freeze({
  blend: 'normal',
  opacity: 1,
});

export interface LayerManagerOptions {
  /** The document that creates the elements. Defaults to the container's owner document. */
  readonly document?: Document;
  /** Ask the browser for a low-latency, unsynchronised wet-ink canvas (section 10.1). Default false. */
  readonly desynchronizedInk?: boolean;
  /** Receives an error thrown by a layer's drawer; the other layers still paint. */
  readonly onError?: (error: unknown, layer: LayerId) => void;
  readonly createPath2D?: (d?: string) => Path2D;
}

interface CanvasSurface {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly backend: Canvas2DBackend;
}

const ABSOLUTE_FILL =
  'position:absolute;left:0;top:0;width:100%;height:100%;margin:0;padding:0;border:0;display:block;pointer-events:none;';

function rethrowAsync(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export class LayerManager {
  readonly root: HTMLElement;
  /**
   * L1 and L3 live in one isolated group above L0, so a blend mode on either is taken against the
   * ink and shapes only and never against the paper (a multiplied highlighter stays visible on a
   * dark page and looks the same wet as committed).
   */
  readonly #inkGroup: HTMLElement;
  readonly #doc: Document;
  readonly #tracker = new DirtyTracker();
  readonly #onError: (error: unknown, layer: LayerId) => void;
  readonly #options: LayerManagerOptions;
  readonly #background: CanvasSurface;
  readonly #content: CanvasSurface;
  readonly #ink: CanvasSurface;
  readonly #overlay: CanvasSurface;
  readonly #active3d: HTMLElement;
  readonly #domOverlay: HTMLElement;
  readonly #paints: Record<LayerId, number> = { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0, L5: 0, L6: 0 };
  readonly #clears = { L0: 0, L1: 0, L3: 0, L5: 0 };
  #restores = 0;
  readonly #drawers: Partial<Record<CanvasDrawerLayer, CanvasDrawer>> = {};
  readonly #hostSyncs: Partial<Record<HostLayer, HostSync>> = {};
  #staticLayer: StaticLayer | null = null;
  #snapshot: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  #viewport: Viewport = computeViewport(0, 0, 1);
  #inkCompositing: InkCompositing = NORMAL_INK_COMPOSITING;
  #disposed = false;

  constructor(container: HTMLElement, options: LayerManagerOptions = {}) {
    this.#options = options;
    this.#doc = options.document ?? container.ownerDocument;
    this.#onError = options.onError ?? rethrowAsync;

    this.root = this.#doc.createElement('div');
    this.root.style.cssText = `${ABSOLUTE_FILL}overflow:hidden;isolation:isolate;`;
    this.root.dataset['layers'] = 'root';

    this.#inkGroup = this.#doc.createElement('div');
    this.#inkGroup.style.cssText = `${ABSOLUTE_FILL}z-index:1;isolation:isolate;`;
    this.#inkGroup.dataset['layers'] = 'ink';

    this.#background = this.#createCanvas('L0', 0, {}, this.root);
    this.root.appendChild(this.#inkGroup);
    this.#content = this.#createCanvas('L1', 1, {}, this.#inkGroup);
    this.#ink = this.#createCanvas(
      'L3',
      3,
      { desynchronized: options.desynchronizedInk === true },
      this.#inkGroup,
    );
    this.#active3d = this.#createHost('L4', 4);
    this.#overlay = this.#createCanvas('L5', 5, {}, this.root);
    this.#domOverlay = this.#createHost('L6', 6);
    this.#domOverlay.style.pointerEvents = 'none';

    container.appendChild(this.root);
    this.#tracker.invalidateAll();
  }

  get viewport(): Viewport {
    return this.#viewport;
  }

  /** The canvas of a canvas layer. L1 and L2 share one canvas. */
  canvas(layer: 'L0' | 'L1' | 'L2' | 'L3' | 'L5'): HTMLCanvasElement {
    switch (layer) {
      case 'L0':
        return this.#background.canvas;
      case 'L1':
      case 'L2':
        return this.#content.canvas;
      case 'L3':
        return this.#ink.canvas;
      case 'L5':
        return this.#overlay.canvas;
    }
  }

  /**
   * Sets how the wet-ink canvas combines with L1 (see `InkCompositing`). Cheap, takes effect at
   * once, and does not mark anything dirty: it changes how the canvas is shown, not what is on it.
   */
  setInkCompositing(compositing: InkCompositing): void {
    const current = this.#inkCompositing;
    if (current.blend === compositing.blend && current.opacity === compositing.opacity) return;
    this.#inkCompositing = compositing;
    const style = this.#ink.canvas.style;
    style.mixBlendMode = compositing.blend === 'multiply' ? 'multiply' : 'normal';
    style.opacity = String(compositing.opacity);
  }

  get inkCompositing(): InkCompositing {
    return this.#inkCompositing;
  }

  /**
   * What the browser says about the wet-ink context (`getContextAttributes`), so a spike can see
   * whether the `desynchronized` hint was granted. `null` when the browser cannot say.
   */
  inkContextAttributes(): CanvasRenderingContext2DSettings | null {
    const get = (this.#ink.ctx as { getContextAttributes?: () => CanvasRenderingContext2DSettings })
      .getContextAttributes;
    return typeof get === 'function' ? (get.call(this.#ink.ctx) ?? null) : null;
  }

  /** The host element of L4 (the active 3D scene) or L6 (HTML overlay). */
  host(layer: HostLayer): HTMLElement {
    return layer === 'L4' ? this.#active3d : this.#domOverlay;
  }

  /** How often each layer's drawer ran. Used by tests and the performance overlay. */
  get paintCounts(): Readonly<Record<LayerId, number>> {
    return { ...this.#paints };
  }

  /** How often each canvas was cleared for a repaint. `L1` is the shared L1/L2 canvas. */
  get clearCounts(): Readonly<Record<'L0' | 'L1' | 'L3' | 'L5', number>> {
    return { ...this.#clears };
  }

  /** How often a hot-only repaint put L1's finished snapshot back instead of repainting L1. */
  get snapshotRestoreCount(): number {
    return this.#restores;
  }

  setStaticLayer(layer: StaticLayer | null): void {
    this.#staticLayer = layer;
    this.invalidate('L1');
  }

  /**
   * Sets the drawer of L0, L2, L3 or L5. Setting or removing the L2 drawer repaints L1, because the
   * snapshot that makes hot redraws cheap is taken after L1 paints.
   */
  setDrawer(layer: CanvasDrawerLayer, drawer: CanvasDrawer | null): void {
    if (drawer === null) delete this.#drawers[layer];
    else this.#drawers[layer] = drawer;
    if (layer === 'L2' && drawer === null) this.#releaseSnapshot();
    this.invalidate(layer === 'L2' ? 'L1' : layer);
  }

  /** True when `layer` has a drawer set. */
  hasDrawer(layer: CanvasDrawerLayer): boolean {
    return this.#drawers[layer] !== undefined;
  }

  setHostSync(layer: HostLayer, sync: HostSync | null): void {
    if (sync === null) delete this.#hostSyncs[layer];
    else this.#hostSyncs[layer] = sync;
    this.invalidate(layer);
  }

  invalidate(layer: LayerId): void {
    this.#tracker.invalidate(layer);
  }

  /** Marks every layer dirty and tells the static layer to drop whatever it cached (a theme change). */
  invalidateAll(): void {
    this.#staticLayer?.invalidate('all');
    this.#tracker.invalidateAll();
  }

  isDirty(layer: LayerId): boolean {
    return this.#tracker.isDirty(layer);
  }

  get hasDirty(): boolean {
    return this.#tracker.any;
  }

  /**
   * Applies a new size. Resizing a canvas clears it, so everything is invalidated; the caller
   * should paint again before the browser does (see `RenderCore`). Returns false when nothing changed.
   */
  resize(next: Viewport): boolean {
    if (sameViewport(next, this.#viewport)) return false;
    this.#viewport = next;
    for (const surface of [this.#background, this.#content, this.#ink, this.#overlay]) {
      this.#setBackingSize(surface.canvas, next);
    }
    if (this.#snapshot !== null) this.#setBackingSize(this.#snapshot.canvas, next);
    this.#tracker.invalidateAll();
    return true;
  }

  /** Paints every dirty layer, bottom to top. Returns the layers that painted. */
  drawDirty(camera: Camera, frame?: FrameInfo): LayerId[] {
    if (this.#disposed) return [];
    const dirty = this.#tracker.take();
    const painted: LayerId[] = [];
    const vp = this.#viewport;
    const drawable = vp.pixelWidth > 0 && vp.pixelHeight > 0;
    const hasHot = this.#drawers.L2 !== undefined;

    for (const layer of dirty) {
      if (layer === 'L4' || layer === 'L6') {
        const sync = this.#hostSyncs[layer];
        if (sync === undefined) continue;
        this.#guard(layer, () => sync({ host: this.host(layer), camera, viewport: vp, frame }));
        this.#paints[layer] += 1;
        painted.push(layer);
        continue;
      }
      if (!drawable) continue;

      if (layer === 'L0' || layer === 'L3' || layer === 'L5') {
        const drawer = this.#drawers[layer];
        const surface =
          layer === 'L0' ? this.#background : layer === 'L3' ? this.#ink : this.#overlay;
        // A layer with no drawer still has to be wiped when it once had content.
        this.#paintCanvas(surface, layer, drawer, camera, frame, true);
        this.#clears[layer] += 1;
        this.#paints[layer] += 1;
        painted.push(layer);
      } else if (layer === 'L1') {
        const staticLayer = this.#staticLayer;
        this.#paintCanvas(
          this.#content,
          'L1',
          staticLayer === null
            ? undefined
            : ({ dc }) => staticLayer.draw(dc, camera, this.#viewport),
          camera,
          frame,
          true,
        );
        this.#clears.L1 += 1;
        this.#paints.L1 += 1;
        painted.push('L1');
        if (hasHot) this.#takeSnapshot();
      } else if (layer === 'L2' && hasHot) {
        // L1 did not repaint: put its last finished picture back, then draw the hot content.
        if (!dirty.includes('L1')) this.#restoreSnapshot();
        this.#paintCanvas(this.#content, 'L2', this.#drawers.L2, camera, frame, false);
        this.#paints.L2 += 1;
        painted.push('L2');
      }
    }
    return painted;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.root.remove();
    for (const surface of [this.#background, this.#content, this.#ink, this.#overlay]) {
      surface.canvas.width = 0;
      surface.canvas.height = 0;
    }
    this.#releaseSnapshot();
    this.#staticLayer?.dispose?.();
    this.#staticLayer = null;
  }

  // ---------------------------------------------------------------------------------------------

  #createCanvas(
    layer: LayerId,
    zIndex: number,
    contextOptions: CanvasRenderingContext2DSettings,
    parent: HTMLElement,
  ): CanvasSurface {
    const canvas = this.#doc.createElement('canvas');
    canvas.style.cssText = `${ABSOLUTE_FILL}z-index:${zIndex};`;
    canvas.dataset['layer'] = layer;
    // L1 and L2 paint on this one canvas.
    if (layer === 'L1') canvas.dataset['alsoLayer'] = 'L2';
    canvas.setAttribute('aria-hidden', 'true');
    const ctx = canvas.getContext('2d', { alpha: true, ...contextOptions });
    if (ctx === null) throw new Error('Canvas 2D is not available');
    const surface: CanvasSurface = {
      canvas,
      ctx,
      backend: new Canvas2DBackend(
        ctx,
        this.#options.createPath2D === undefined
          ? {}
          : { createPath2D: this.#options.createPath2D },
      ),
    };
    parent.appendChild(canvas);
    return surface;
  }

  #createHost(layer: HostLayer, zIndex: number): HTMLElement {
    const host = this.#doc.createElement('div');
    host.style.cssText = `${ABSOLUTE_FILL}z-index:${zIndex};`;
    host.dataset['layer'] = layer;
    this.root.appendChild(host);
    return host;
  }

  #setBackingSize(canvas: HTMLCanvasElement, vp: Viewport): void {
    // Assigning width or height clears and resets the canvas even when the value is unchanged.
    if (canvas.width !== vp.pixelWidth) canvas.width = vp.pixelWidth;
    if (canvas.height !== vp.pixelHeight) canvas.height = vp.pixelHeight;
  }

  #guard(layer: LayerId, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.#onError(error, layer);
    }
  }

  #paintCanvas(
    surface: CanvasSurface,
    layer: LayerId,
    drawer: CanvasDrawer | undefined,
    camera: Camera,
    frame: FrameInfo | undefined,
    clear: boolean,
  ): void {
    const { ctx, canvas, backend } = surface;
    const vp = this.#viewport;
    ctx.save();
    try {
      backend.reset();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (clear) ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(vp.scaleX, 0, 0, vp.scaleY, 0, 0);
      if (drawer !== undefined) {
        this.#guard(layer, () => drawer({ dc: backend, camera, viewport: vp, frame }));
      }
    } finally {
      backend.reset();
      ctx.restore();
    }
  }

  #ensureSnapshot(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    if (this.#snapshot !== null) return this.#snapshot;
    const canvas = this.#doc.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('Canvas 2D is not available');
    this.#setBackingSize(canvas, this.#viewport);
    this.#snapshot = { canvas, ctx };
    return this.#snapshot;
  }

  #releaseSnapshot(): void {
    if (this.#snapshot === null) return;
    this.#snapshot.canvas.width = 0;
    this.#snapshot.canvas.height = 0;
    this.#snapshot = null;
  }

  /** Copies the finished L1 picture so that hot redraws never have to repaint it. */
  #takeSnapshot(): void {
    const snap = this.#ensureSnapshot();
    snap.ctx.setTransform(1, 0, 0, 1, 0, 0);
    snap.ctx.globalCompositeOperation = 'copy';
    snap.ctx.drawImage(this.#content.canvas, 0, 0);
    snap.ctx.globalCompositeOperation = 'source-over';
  }

  #restoreSnapshot(): void {
    const snap = this.#ensureSnapshot();
    const ctx = this.#content.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(snap.canvas, 0, 0);
    ctx.restore();
    // This overwrites the shared canvas wholesale, but with L1's own finished pixels.
    this.#restores += 1;
  }
}
