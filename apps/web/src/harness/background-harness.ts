/**
 * Development and test harness for page backgrounds and themes (M04b). Open
 * `/?harness=background` on the dev server. It mounts a `RenderCore` over the whole page with a
 * page background and a few sample ink records on L1, and exposes `window.__dvizhBackgroundHarness`,
 * which the Playwright tests use to change pattern, theme and camera, take screenshots, and read
 * counts and pixels back.
 *
 * It is imported dynamically behind `import.meta.env.DEV`, so production bundles do not contain it.
 * It shows no text. The sample records hold color tokens only; they are resolved against the active
 * theme at draw time, so a theme change must repaint them without changing a record.
 */
import { PathBuilder, type PathData } from '@dvizh/draw';
import {
  Camera,
  DirectStaticLayer,
  RenderCore,
  resolveColor,
  type PatternPlan,
  type StaticDrawable,
} from '@dvizh/render';
import { type ColorRef, type PageBackground, type ThemeName } from '@dvizh/schema';

type PixelLayer = 'L0' | 'L1';

export interface BackgroundStats {
  readonly frames: number;
  readonly armed: boolean;
  readonly dpr: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly background: PageBackground;
  readonly theme: { readonly name: ThemeName; readonly dark: boolean; readonly paper: string };
  readonly camera: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly lineCount: number;
  readonly dotCount: number;
  readonly lineWidth: number;
  /** Strengths of the batches that were drawn, strongest first. */
  readonly alphas: readonly number[];
  readonly paints: Readonly<Record<string, number>>;
  readonly errors: readonly string[];
}

export interface ShiftComparison {
  /** Pixels compared (the overlap of the two frames, minus a margin). */
  readonly compared: number;
  /** Pixels whose color differs by more than the tolerance. */
  readonly different: number;
  readonly maxDifference: number;
}

export interface BackgroundHarness {
  readonly ready: true;
  setBackground(patch: Partial<PageBackground>): void;
  setCamera(x: number, y: number, zoom: number): void;
  /** Shows or hides the sample ink records on L1. */
  setContent(visible: boolean): void;
  /** Resolves once the scheduler has painted everything and gone idle. */
  settle(): Promise<void>;
  stats(): BackgroundStats;
  /** Distinct directions, in degrees folded to [0, 180), of the straight segments of the last plan. */
  angles(): number[];
  /** The sample ink records exactly as stored: tokens, never resolved colors. */
  inkRecordsJson(): string;
  /** The colors the sample records resolve to now, in record order. */
  resolvedInk(): string[];
  /** RGBA of one backing-store pixel. */
  pixel(layer: PixelLayer, x: number, y: number): [number, number, number, number];
  /** Mean absolute difference from the paper over L0, as a fraction of full scale. */
  coverage(): number;
  /** Mean milliseconds to plan and paint L0 once, over `runs` repaints (synchronous, no frames). */
  timeL0Paint(runs: number): number;
  /** Pans by whole CSS pixels and compares L0 before and after, shifted back by the pan. */
  compareShift(dx: number, dy: number, tolerance: number): Promise<ShiftComparison>;
}

declare global {
  interface Window {
    __dvizhBackgroundHarness?: BackgroundHarness;
  }
}

/** Sample records: what a document stores. Colors are references, never resolved strings. */
interface InkRecord {
  readonly id: string;
  readonly shape: 'line' | 'circle' | 'rect';
  readonly color: ColorRef;
}

const INK_RECORDS: readonly InkRecord[] = Object.freeze([
  Object.freeze({ id: 'ink:1', shape: 'line', color: Object.freeze({ token: 'ink.default' }) }),
  Object.freeze({ id: 'ink:2', shape: 'circle', color: Object.freeze({ token: 'ink.blue' }) }),
  Object.freeze({ id: 'ink:3', shape: 'rect', color: Object.freeze({ token: 'ink.red' }) }),
  Object.freeze({
    id: 'ink:4',
    shape: 'line',
    color: Object.freeze({ rgba: '#E8590CFF' as const }),
  }),
]);

/** Sizes are in CSS pixels at the time of drawing; the drawables convert them to world units. */
function pathFor(shape: InkRecord['shape'], unit: number): PathData {
  const builder = new PathBuilder();
  switch (shape) {
    case 'line':
      return builder
        .moveTo(-60 * unit, 0)
        .lineTo(60 * unit, 0)
        .build();
    case 'circle':
      return builder.circle(0, 0, 18 * unit).build();
    case 'rect':
      return builder.rect(-14 * unit, -10 * unit, 28 * unit, 20 * unit).build();
  }
}

const OFFSETS: Readonly<Record<string, readonly [number, number]>> = {
  'ink:1': [0, -45],
  'ink:2': [-70, 25],
  'ink:3': [70, 25],
  'ink:4': [0, 60],
};

function folded(angle: number): number {
  const deg = (angle * 180) / Math.PI;
  const a = ((deg % 180) + 180) % 180;
  return a >= 180 - 1e-9 ? 0 : a;
}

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

export function mountBackgroundHarness(root: HTMLElement): BackgroundHarness {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;';
  root.appendChild(host);

  const errors: string[] = [];
  let background: PageBackground = {
    pattern: 'grid',
    spacing: 24,
    subdivisions: 4,
    theme: 'light',
    colorOverride: null,
    patternColorOverride: null,
  };
  let contentVisible = true;

  const drawables: StaticDrawable[] = INK_RECORDS.map((record) => ({
    bounds: { x: -1e9, y: -1e9, w: 2e9, h: 2e9 },
    draw: (dc) => {
      const unit = 1 / core.camera.zoom;
      const [ox, oy] = OFFSETS[record.id] ?? [0, 0];
      dc.transform([1, 0, 0, 1, ox * unit, oy * unit]);
      const color = resolveColor(record.color, core.theme);
      const path = pathFor(record.shape, unit);
      if (record.shape === 'line') {
        dc.strokePath(path, { color, width: 3 * unit, dash: 'solid', opacity: 1 });
      } else if (record.shape === 'circle') {
        dc.strokePath(path, { color, width: 3 * unit, dash: 'solid', opacity: 1 });
      } else {
        dc.fillPath(path, { color, opacity: 1 });
      }
    },
  }));
  const staticLayer = new DirectStaticLayer({
    query: () => (contentVisible ? drawables : []),
  });

  const core = new RenderCore(host, {
    camera: new Camera(),
    staticLayer,
    background,
    onError: (error, site) => errors.push(`${site}: ${String(error)}`),
  });

  const surface = (layer: PixelLayer): HTMLCanvasElement => core.layers.canvas(layer);

  const settle = (): Promise<void> =>
    new Promise((resolve) => {
      const check = (): void => {
        if (core.scheduler.armed || core.layers.hasDirty) requestAnimationFrame(check);
        else resolve();
      };
      requestAnimationFrame(check);
    });

  const lastPlan = (): PatternPlan | null => core.backgroundPlan;

  const l0Pixels = (): Uint8ClampedArray => {
    const canvas = surface('L0');
    return readPixels(canvas, 0, 0, canvas.width, canvas.height);
  };

  const harness: BackgroundHarness = {
    ready: true,
    setBackground(patch) {
      background = { ...background, ...patch };
      core.setBackground(background);
    },
    setCamera(x, y, zoom) {
      core.setCamera(new Camera({ x, y, zoom }));
    },
    setContent(visible) {
      contentVisible = visible;
      core.invalidate('L1');
    },
    settle,
    stats() {
      const vp = core.layers.viewport;
      const plan = lastPlan();
      return {
        frames: core.scheduler.frameCount,
        armed: core.scheduler.armed,
        dpr: window.devicePixelRatio,
        cssWidth: vp.cssWidth,
        cssHeight: vp.cssHeight,
        background,
        theme: {
          name: core.theme.name,
          dark: core.theme.dark,
          paper: core.theme.background.paper,
        },
        camera: { x: core.camera.x, y: core.camera.y, zoom: core.camera.zoom },
        lineCount: plan?.lineCount ?? 0,
        dotCount: plan?.dotCount ?? 0,
        lineWidth: plan?.lineWidth ?? 0,
        alphas: plan?.batches.map((b) => b.alpha) ?? [],
        paints: core.layers.paintCounts,
        errors: [...errors],
      };
    },
    angles() {
      const set = new Set<number>();
      for (const batch of lastPlan()?.batches ?? []) {
        const s = batch.segments;
        for (let i = 0; i + 3 < s.length; i += 4) {
          const dx = (s[i + 2] ?? 0) - (s[i] ?? 0);
          const dy = (s[i + 3] ?? 0) - (s[i + 1] ?? 0);
          if (Math.hypot(dx, dy) < 5) continue; // a corner snippet has no meaningful direction
          set.add(Math.round(folded(Math.atan2(dy, dx)) * 1e6) / 1e6);
        }
      }
      return [...set].sort((a, b) => a - b);
    },
    inkRecordsJson() {
      return JSON.stringify(INK_RECORDS);
    },
    resolvedInk() {
      return INK_RECORDS.map((record) => resolveColor(record.color, core.theme));
    },
    pixel(layer, x, y) {
      const data = readPixels(surface(layer), x, y, 1, 1);
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
    },
    coverage() {
      const data = l0Pixels();
      const pr = parseInt(core.theme.background.paper.slice(1, 3), 16);
      const pg = parseInt(core.theme.background.paper.slice(3, 5), 16);
      const pb = parseInt(core.theme.background.paper.slice(5, 7), 16);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum +=
          Math.abs((data[i] ?? 0) - pr) +
          Math.abs((data[i + 1] ?? 0) - pg) +
          Math.abs((data[i + 2] ?? 0) - pb);
      }
      return sum / ((data.length / 4) * 3 * 255);
    },
    timeL0Paint(runs) {
      core.layers.drawDirty(core.camera); // flush whatever is dirty so only L0 is timed
      const start = performance.now();
      for (let i = 0; i < runs; i += 1) {
        core.layers.invalidate('L0');
        core.layers.drawDirty(core.camera);
      }
      return (performance.now() - start) / runs;
    },
    async compareShift(dx, dy, tolerance) {
      await settle();
      const canvas = surface('L0');
      const width = canvas.width;
      const height = canvas.height;
      const before = l0Pixels();
      core.setCamera(
        core.camera.with({
          x: core.camera.x + dx / core.camera.zoom,
          y: core.camera.y + dy / core.camera.zoom,
        }),
      );
      await settle();
      const after = l0Pixels();
      // Content moved by (-dx, -dy): after(x, y) must equal before(x + dx, y + dy).
      const ratio = width / core.layers.viewport.cssWidth;
      const sx = Math.round(dx * ratio);
      const sy = Math.round(dy * ratio);
      const margin = 4;
      let compared = 0;
      let different = 0;
      let maxDifference = 0;
      for (let y = margin; y < height - margin; y += 1) {
        const by = y + sy;
        if (by < margin || by >= height - margin) continue;
        for (let x = margin; x < width - margin; x += 1) {
          const bx = x + sx;
          if (bx < margin || bx >= width - margin) continue;
          const a = (y * width + x) * 4;
          const b = (by * width + bx) * 4;
          let worst = 0;
          for (let c = 0; c < 3; c += 1) {
            worst = Math.max(worst, Math.abs((after[a + c] ?? 0) - (before[b + c] ?? 0)));
          }
          compared += 1;
          if (worst > tolerance) different += 1;
          maxDifference = Math.max(maxDifference, worst);
        }
      }
      return { compared, different, maxDifference };
    },
  };
  window.__dvizhBackgroundHarness = harness;
  return harness;
}
