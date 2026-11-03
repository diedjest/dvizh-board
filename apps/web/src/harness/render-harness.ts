/**
 * Development and test harness for the render core (M04a). Open `/?harness=render` on the dev
 * server. It mounts a `RenderCore` over the whole page with a little content on every layer and
 * exposes `window.__dvizhRenderHarness`, which the Playwright tests use to count frames while the
 * page is idle and to read canvas sizes and pixels at several device pixel ratios.
 *
 * It is imported dynamically behind `import.meta.env.DEV`, so production bundles do not contain it.
 * It shows no text, and every color is a theme token resolved against `assets/themes/light.json`.
 */
import { PathBuilder, type PathData } from '@dvizh/draw';
import {
  Camera,
  DirectStaticLayer,
  LAYER_IDS,
  RenderCore,
  type CanvasPaint,
  type LayerId,
  type StaticDrawable,
} from '@dvizh/render';
import { ThemeSchema, type ColorToken } from '@dvizh/schema';
import lightTheme from '../../../../assets/themes/light.json';

const theme = ThemeSchema.parse(lightTheme);

function token(name: ColorToken): string {
  return theme.colors[name];
}

type PixelLayer = 'L0' | 'L1' | 'L3' | 'L5';

export interface HarnessStats {
  /** Frames the scheduler ran. */
  readonly frames: number;
  readonly armed: boolean;
  readonly dpr: number;
  readonly paints: Readonly<Record<LayerId, number>>;
  readonly clears: Readonly<Record<'L0' | 'L1' | 'L3' | 'L5', number>>;
  readonly snapshotRestores: number;
  readonly staticQueried: number;
  readonly staticDrawn: number;
  readonly staticTotal: number;
  readonly camera: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly canvases: readonly {
    readonly layer: string;
    readonly width: number;
    readonly height: number;
    readonly cssWidth: number;
    readonly cssHeight: number;
  }[];
  readonly errors: readonly string[];
}

export interface RenderHarness {
  readonly ready: true;
  stats(): HarnessStats;
  /** Marks layers dirty in one go and asks for a frame (one call, so they share a frame). */
  invalidate(...layers: LayerId[]): void;
  /** Runs `frames` animation frames on the overlay, then goes idle. */
  animate(frames: number): void;
  panBy(dx: number, dy: number): void;
  zoomAbout(x: number, y: number, factor: number): void;
  /** RGBA of one backing-store pixel of a canvas layer. */
  pixel(layer: PixelLayer, x: number, y: number): [number, number, number, number];
  /** A checksum of a canvas layer's pixels, to prove a layer did not change. */
  checksum(layer: PixelLayer): number;
}

declare global {
  interface Window {
    __dvizhRenderHarness?: RenderHarness;
  }
}

function rectPath(x: number, y: number, w: number, h: number): PathData {
  return new PathBuilder().rect(x, y, w, h).build();
}

/** Coordinates are even CSS pixels, so their edges land on whole device pixels at DPR 1, 1.5 and 2. */
const CRISP_RECT = rectPath(10, 10, 20, 10);
const CIRCLE = new PathBuilder().circle(100, 60, 20).build();
const OUTLINE = rectPath(140, 40, 60, 40);
const HOT_RECT = rectPath(60, 10, 10, 10);
const BULK_SQUARE = rectPath(0, 0, 6, 6);
const BULK_COUNT = 10_000;
/** World position of the bulk field, far outside the first screen at any test viewport. */
const BULK_ORIGIN = 5000;

function buildDrawables(): StaticDrawable[] {
  const ink = token('ink.default');
  const items: StaticDrawable[] = [
    {
      bounds: { x: 10, y: 10, w: 20, h: 10 },
      draw: (dc) => dc.fillPath(CRISP_RECT, { color: ink, opacity: 1 }),
    },
    {
      bounds: { x: 80, y: 40, w: 40, h: 40 },
      draw: (dc) => dc.fillPath(CIRCLE, { color: token('ink.blue'), opacity: 1 }),
    },
    {
      bounds: { x: 138, y: 38, w: 64, h: 44 },
      draw: (dc) =>
        dc.strokePath(OUTLINE, { color: token('plot.1'), width: 2, dash: 'dashed', opacity: 1 }),
    },
  ];
  // Far from the first screen: only the culling decides whether these are ever drawn.
  for (let i = 0; i < BULK_COUNT; i += 1) {
    const x = BULK_ORIGIN + (i % 100) * 40;
    const y = BULK_ORIGIN + Math.floor(i / 100) * 40;
    items.push({
      bounds: { x, y, w: 6, h: 6 },
      draw: (dc) => {
        dc.save();
        dc.transform([1, 0, 0, 1, x, y]);
        dc.fillPath(BULK_SQUARE, { color: token('ink.red'), opacity: 1 });
        dc.restore();
      },
    });
  }
  return items;
}

/**
 * Reads pixels through a scratch canvas created for reading, so the render canvases keep their
 * GPU-friendly settings and the browser does not warn about repeated readbacks.
 */
function readPixels(
  source: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
): Uint8ClampedArray {
  const scratch = document.createElement('canvas');
  scratch.width = w;
  scratch.height = h;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (ctx === null) throw new Error('no 2d context');
  ctx.drawImage(source, x, y, w, h, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

export function mountRenderHarness(root: HTMLElement): RenderHarness {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;';
  root.appendChild(host);

  const errors: string[] = [];
  const drawables = buildDrawables();
  const staticLayer = new DirectStaticLayer({ query: () => drawables });
  let animationTick = 0;
  let animationFrames = 0;

  const core = new RenderCore(host, {
    camera: new Camera(),
    staticLayer,
    paper: theme.background.paper,
    onError: (error, site) => errors.push(`${site}: ${String(error)}`),
  });

  core.layers.setDrawer('L2', ({ dc }) => {
    dc.fillPath(HOT_RECT, { color: token('ink.green'), opacity: 1 });
  });
  core.layers.setDrawer('L3', ({ dc }: CanvasPaint) => {
    const stroke = new PathBuilder().moveTo(10, 100).lineTo(60, 120).lineTo(110, 100).build();
    dc.strokePath(stroke, { color: token('ink.purple'), width: 3, dash: 'solid', opacity: 1 });
  });
  core.layers.setDrawer('L5', ({ dc }) => {
    dc.fillPath(rectPath(10 + animationTick * 4, 140, 10, 10), {
      color: token('ink.orange'),
      opacity: 1,
    });
  });

  // An animation advances in the input phase (1) and asks to stay alive (7) until it is done.
  core.scheduler.on('input', () => {
    if (animationFrames <= 0) return;
    animationFrames -= 1;
    animationTick += 1;
    core.layers.invalidate('L5');
  });
  core.scheduler.keepAlive(() => animationFrames > 0);

  const surface = (layer: PixelLayer): HTMLCanvasElement => core.layers.canvas(layer);

  const harness: RenderHarness = {
    ready: true,
    stats() {
      const vp = core.layers.viewport;
      return {
        frames: core.scheduler.frameCount,
        armed: core.scheduler.armed,
        dpr: window.devicePixelRatio,
        paints: core.layers.paintCounts,
        clears: core.layers.clearCounts,
        snapshotRestores: core.layers.snapshotRestoreCount,
        staticQueried: staticLayer.lastQueried,
        staticDrawn: staticLayer.lastDrawn,
        staticTotal: drawables.length,
        camera: { x: core.camera.x, y: core.camera.y, zoom: core.camera.zoom },
        canvases: (['L0', 'L1', 'L3', 'L5'] as const).map((layer) => ({
          layer,
          width: surface(layer).width,
          height: surface(layer).height,
          cssWidth: vp.cssWidth,
          cssHeight: vp.cssHeight,
        })),
        errors: [...errors],
      };
    },
    invalidate(...layers) {
      for (const layer of layers) {
        if (!LAYER_IDS.includes(layer)) throw new RangeError(`Unknown layer ${layer}`);
        core.invalidate(layer);
      }
    },
    animate(frames) {
      animationFrames += frames;
      core.invalidate('L5');
    },
    panBy(dx, dy) {
      core.setCamera(core.camera.panBy(dx, dy));
    },
    zoomAbout(x, y, factor) {
      core.setCamera(core.camera.zoomAbout({ x, y }, factor));
    },
    pixel(layer, x, y) {
      const data = readPixels(surface(layer), x, y, 1, 1);
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
    },
    checksum(layer) {
      const canvas = surface(layer);
      const data = readPixels(canvas, 0, 0, canvas.width, canvas.height);
      let hash = 0x811c9dc5;
      for (let i = 0; i < data.length; i += 1) {
        hash = Math.imul(hash ^ (data[i] ?? 0), 0x01000193) >>> 0;
      }
      return hash;
    },
  };
  window.__dvizhRenderHarness = harness;
  return harness;
}
