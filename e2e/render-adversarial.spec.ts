import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * QA adversarial tests for the render foundation (M04a). They build their own `RenderCore` in the
 * page, from the package sources the dev server serves, so they can drive scenarios the shipped
 * harness does not offer: a moving hot layer, a throwing drawer, a resize inside a frame, and so
 * on. Every scenario ends by proving that the page really went idle (no requestAnimationFrame).
 */

const toFsUrl = (relative: string): string => {
  const absolute = path.join(process.cwd(), relative).replace(/\\/g, '/');
  return `/@fs/${absolute.replace(/^\//, '')}`;
};
const RENDER_URL = toFsUrl('packages/render/src/index.ts');
const DRAW_URL = toFsUrl('packages/draw/src/index.ts');

type Rgba = number[];

interface Kit {
  /** Hot rectangle left edge in CSS pixels. */
  setHotX(x: number): void;
  setHotEnabled(on: boolean): void;
  /** Invalidates layers through the core, so a frame is requested. */
  invalidate(...layers: string[]): void;
  setCamera(x: number, y: number, zoom: number): void;
  resizeHost(width: number, height: number): void;
  pixel(layer: string, x: number, y: number): Rgba;
  checksum(layer: string): number;
  stats(): {
    frames: number;
    armed: boolean;
    width: number;
    height: number;
    cssWidth: number;
    cssHeight: number;
    paints: Record<string, number>;
    clears: Record<string, number>;
    restores: number;
    errors: string[];
    dpr: number;
  };
  /** Runs `fn` once, in the input phase of the next frame. */
  inInputPhase(fn: 'resize-in-frame'): void;
  throwFromOverlay(on: boolean): void;
  coreResize(): void;
  dispose(): void;
  hostLayerCount(): number;
  cameraAnchor(
    ax: number,
    ay: number,
    factor: number,
  ): { before: { x: number; y: number }; after: { x: number; y: number } };
}
type W = { __kit: Kit; __raf: { requests: number; callbacks: number } };

const STATIC: number[] = [0x00, 0x00, 0xff, 0xff];

async function countRaf(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as W;
    w.__raf = { requests: 0, callbacks: 0 };
    const original = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      w.__raf.requests += 1;
      return original((time) => {
        w.__raf.callbacks += 1;
        callback(time);
      });
    };
  });
}

/** Mounts a private RenderCore with a static blue square, a half-transparent hot square and an overlay. */
async function mount(page: Page, size = { w: 200, h: 120 }): Promise<void> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  (page as unknown as { __problems: string[] }).__problems = problems;
  await page.goto('/?harness=render');
  await page.waitForFunction(() => document.querySelector('[data-layers="root"]') !== null);
  await page.evaluate(
    async ({ renderUrl, drawUrl, size }) => {
      const render = await import(/* @vite-ignore */ renderUrl);
      const draw = await import(/* @vite-ignore */ drawUrl);
      const host = document.createElement('div');
      host.style.cssText = `position:fixed;left:0;top:0;width:${size.w}px;height:${size.h}px;z-index:100000;`;
      document.body.appendChild(host);

      const state = { hotX: 10, hot: true, throwOverlay: false, resizeInFrame: false };
      const errors: string[] = [];
      const rect = (x: number, y: number, w: number, h: number) =>
        new draw.PathBuilder().rect(x, y, w, h).build();
      const blue = rect(0, 0, 100, 100);
      const marker = rect(10, 10, 20, 10);
      const source = {
        query: () => [
          {
            bounds: { x: 0, y: 0, w: 100, h: 100 },
            draw: (dc: { fillPath(p: unknown, f: unknown): void }) => {
              dc.fillPath(blue, { color: '#0000ffff', opacity: 1 });
              dc.fillPath(marker, { color: '#ffffffff', opacity: 1 });
            },
          },
        ],
      };
      const core = new render.RenderCore(host, {
        camera: new render.Camera(),
        staticLayer: new render.DirectStaticLayer(source),
        paper: '#ffffffff',
        onError: (error: unknown, site: string) => errors.push(`${site}: ${String(error)}`),
      });
      const hotDrawer = ({ dc }: { dc: { fillPath(p: unknown, f: unknown): void } }) => {
        // Half-transparent on purpose: a hot repaint that does not start from a clean L1
        // accumulates alpha and changes the pixel.
        dc.fillPath(rect(state.hotX, 40, 20, 20), { color: '#ff0000ff', opacity: 0.5 });
      };
      core.layers.setDrawer('L2', hotDrawer);
      core.layers.setDrawer('L5', () => {
        if (state.throwOverlay) throw new Error('overlay exploded');
      });
      core.scheduler.on('input', () => {
        if (!state.resizeInFrame) return;
        state.resizeInFrame = false;
        host.style.width = '160px';
        host.style.height = '90px';
        core.resize();
      });

      const readPixels = (
        canvas: HTMLCanvasElement,
        x: number,
        y: number,
        w: number,
        h: number,
      ) => {
        const scratch = document.createElement('canvas');
        scratch.width = w;
        scratch.height = h;
        const ctx = scratch.getContext('2d', { willReadFrequently: true });
        if (ctx === null) throw new Error('no 2d context');
        ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const kit: Kit = {
        setHotX: (x) => {
          state.hotX = x;
        },
        setHotEnabled: (on) => {
          state.hot = on;
          core.layers.setDrawer('L2', on ? hotDrawer : null);
          core.scheduler.request();
        },
        invalidate: (...layers) => {
          for (const layer of layers) core.invalidate(layer);
        },
        setCamera: (x, y, zoom) => core.setCamera(new render.Camera({ x, y, zoom })),
        resizeHost: (w, h) => {
          host.style.width = `${w}px`;
          host.style.height = `${h}px`;
        },
        pixel: (layer, x, y) => {
          const d = readPixels(core.layers.canvas(layer), x, y, 1, 1);
          return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, d[3] ?? 0];
        },
        checksum: (layer) => {
          const canvas = core.layers.canvas(layer);
          const data = readPixels(canvas, 0, 0, canvas.width, canvas.height);
          let hash = 0x811c9dc5;
          for (let i = 0; i < data.length; i += 1) {
            hash = Math.imul(hash ^ (data[i] ?? 0), 0x01000193) >>> 0;
          }
          return hash;
        },
        stats: () => {
          const vp = core.layers.viewport;
          const canvas = core.layers.canvas('L1');
          return {
            frames: core.scheduler.frameCount,
            armed: core.scheduler.armed,
            width: canvas.width,
            height: canvas.height,
            cssWidth: vp.cssWidth,
            cssHeight: vp.cssHeight,
            paints: core.layers.paintCounts,
            clears: core.layers.clearCounts,
            restores: core.layers.snapshotRestoreCount,
            errors: [...errors],
            dpr: window.devicePixelRatio,
          };
        },
        inInputPhase: () => {
          state.resizeInFrame = true;
          core.scheduler.request();
        },
        throwFromOverlay: (on) => {
          state.throwOverlay = on;
        },
        coreResize: () => core.resize(),
        dispose: () => core.dispose(),
        hostLayerCount: () => host.querySelectorAll('[data-layer]').length,
        cameraAnchor: (ax, ay, factor) => {
          const before = core.camera.screenToWorld({ x: ax, y: ay });
          core.setCamera(core.camera.zoomAbout({ x: ax, y: ay }, factor));
          return { before, after: core.camera.worldToScreen(before) };
        },
      };
      (window as unknown as W).__kit = kit;
    },
    { renderUrl: RENDER_URL, drawUrl: DRAW_URL, size },
  );
  await idle(page);
}

const stats = (page: Page) => page.evaluate(() => (window as unknown as W).__kit.stats());
const raf = (page: Page) => page.evaluate(() => ({ ...(window as unknown as W).__raf }));
const pixel = (page: Page, layer: string, x: number, y: number) =>
  page.evaluate(
    ([l, px, py]) => (window as unknown as W).__kit.pixel(l as string, px as number, py as number),
    [layer, x, y] as const,
  );
const checksum = (page: Page, layer: string) =>
  page.evaluate((l) => (window as unknown as W).__kit.checksum(l), layer);
const kit = <A extends unknown[]>(page: Page, name: keyof Kit, ...args: A) =>
  page.evaluate(
    ([n, a]) => {
      const k = (window as unknown as W).__kit as unknown as Record<
        string,
        (...x: unknown[]) => unknown
      >;
      return k[n as string]?.(...(a as unknown[]));
    },
    [name, args] as const,
  );

async function idle(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as unknown as W).__kit.stats();
    return s.frames > 0 && !s.armed;
  });
}

async function sleep(page: Page, ms: number): Promise<void> {
  await page.evaluate((delay) => new Promise((resolve) => setTimeout(resolve, delay)), ms);
}

/** The page really is idle: the scheduler is not armed and the page made no further rAF call. */
async function expectIdle(page: Page): Promise<void> {
  const before = { stats: await stats(page), raf: await raf(page) };
  await sleep(page, 350);
  const after = { stats: await stats(page), raf: await raf(page) };
  expect(after.stats.armed).toBe(false);
  expect(after.stats.frames).toBe(before.stats.frames);
  expect(after.raf).toEqual(before.raf);
}

/** Runs `action`, waits for the frame it asked for, and returns once the page is idle again. */
async function frameAfter(page: Page, action: () => Promise<unknown>): Promise<void> {
  const frames = (await stats(page)).frames;
  await action();
  await expect.poll(async () => (await stats(page)).frames).toBeGreaterThan(frames);
  await idle(page);
}

test.describe('render core in a real browser: hot layer and L1', () => {
  test.use({ viewport: { width: 600, height: 400 } });

  test.beforeEach(async ({ page }) => {
    await countRaf(page);
    await mount(page);
  });

  test.afterEach(({ page }) => {
    expect((page as unknown as { __problems: string[] }).__problems).toEqual([]);
  });

  test('the first picture is static content under a blended hot square', async ({ page }) => {
    expect(await pixel(page, 'L1', 5, 5)).toEqual(STATIC);
    // The marker painted by the static layer.
    expect(await pixel(page, 'L1', 12, 12)).toEqual([255, 255, 255, 255]);
    // Half red over blue: roughly (128, 0, 128).
    const hot = await pixel(page, 'L1', 15, 45);
    expect(hot[0]).toBeGreaterThan(120);
    expect(hot[0]).toBeLessThan(135);
    expect(hot[2]).toBeGreaterThan(120);
    expect(hot[2]).toBeLessThan(135);
    await expectIdle(page);
  });

  test('repeated hot repaints neither accumulate alpha nor change the static picture', async ({
    page,
  }) => {
    const first = { hot: await pixel(page, 'L1', 15, 45), sum: await checksum(page, 'L1') };
    for (let i = 0; i < 6; i += 1) {
      await frameAfter(page, () => kit(page, 'invalidate', 'L2'));
      expect(await pixel(page, 'L1', 15, 45)).toEqual(first.hot);
    }
    expect(await checksum(page, 'L1')).toBe(first.sum);
    const s = await stats(page);
    expect(s.restores).toBe(6);
    await expectIdle(page);
  });

  test('a moving hot square leaves no ghost and the old spot returns to static content', async ({
    page,
  }) => {
    const initial = await checksum(page, 'L1');
    await kit(page, 'setHotX', 120);
    await frameAfter(page, () => kit(page, 'invalidate', 'L2'));
    // The old spot is back to the static blue, the new spot is blended.
    expect(await pixel(page, 'L1', 15, 45)).toEqual(STATIC);
    const moved = await pixel(page, 'L1', 125, 45);
    expect(moved[1]).toBe(0);
    expect(moved[0]).toBeGreaterThan(120);
    // Static content ends at x=100, so the new spot sits on transparent paper: red at half alpha.
    expect(moved[3]).toBeGreaterThan(0);

    await kit(page, 'setHotX', 10);
    await frameAfter(page, () => kit(page, 'invalidate', 'L2'));
    expect(await checksum(page, 'L1')).toBe(initial);
    await expectIdle(page);
  });

  test('hot content survives an L1 repaint (L1 cascades to L2)', async ({ page }) => {
    const hotBefore = await pixel(page, 'L1', 15, 45);
    const before = await stats(page);
    await frameAfter(page, () => kit(page, 'invalidate', 'L1'));
    const after = await stats(page);
    expect(after.paints['L1']).toBe((before.paints['L1'] ?? 0) + 1);
    expect(after.paints['L2']).toBe((before.paints['L2'] ?? 0) + 1);
    expect(after.restores).toBe(before.restores);
    expect(await pixel(page, 'L1', 15, 45)).toEqual(hotBefore);
    await expectIdle(page);
  });

  test('a camera change repaints static and hot content together', async ({ page }) => {
    // Shift the world 20px right and 10px down. The static square now starts at (20, 10); the hot
    // square is drawn in screen space by the hot drawer and keeps its place.
    await frameAfter(page, () => kit(page, 'setCamera', -20, -10, 1));
    expect(await pixel(page, 'L1', 10, 5)).toEqual([0, 0, 0, 0]);
    expect(await pixel(page, 'L1', 25, 15)).toEqual(STATIC);
    const hot = await pixel(page, 'L1', 15, 45);
    expect(hot[0]).toBeGreaterThan(120);
    await expectIdle(page);
  });

  test('removing the hot drawer repaints static content without the hot square', async ({
    page,
  }) => {
    await frameAfter(page, () => kit(page, 'setHotEnabled', false));
    expect(await pixel(page, 'L1', 15, 45)).toEqual(STATIC);
    // And adding it back brings the same picture again.
    const without = await checksum(page, 'L1');
    await frameAfter(page, () => kit(page, 'setHotEnabled', true));
    expect(await checksum(page, 'L1')).not.toBe(without);
    expect((await pixel(page, 'L1', 15, 45))[0]).toBeGreaterThan(120);
    await expectIdle(page);
  });

  test('ink and overlay repaints never touch the background or content pixels', async ({
    page,
  }) => {
    const before = {
      l0: await checksum(page, 'L0'),
      l1: await checksum(page, 'L1'),
      stats: await stats(page),
    };
    for (let i = 0; i < 5; i += 1) {
      await frameAfter(page, () => kit(page, 'invalidate', 'L3', 'L5', 'L4', 'L6'));
    }
    const after = {
      l0: await checksum(page, 'L0'),
      l1: await checksum(page, 'L1'),
      stats: await stats(page),
    };
    expect(after.l0).toBe(before.l0);
    expect(after.l1).toBe(before.l1);
    expect(after.stats.clears['L0']).toBe(before.stats.clears['L0']);
    expect(after.stats.clears['L1']).toBe(before.stats.clears['L1']);
    await expectIdle(page);
  });
});

test.describe('render core in a real browser: errors, resize and disposal', () => {
  test.use({ viewport: { width: 600, height: 400 } });

  test.beforeEach(async ({ page }) => {
    await countRaf(page);
    await mount(page);
  });

  test.afterEach(({ page }) => {
    expect((page as unknown as { __problems: string[] }).__problems).toEqual([]);
  });

  test('a throwing overlay drawer is reported per frame, never loops, and spares other layers', async ({
    page,
  }) => {
    const sum = await checksum(page, 'L1');
    await kit(page, 'throwFromOverlay', true);
    await frameAfter(page, () => kit(page, 'invalidate', 'L5'));
    let s = await stats(page);
    expect(s.errors).toEqual(['L5: Error: overlay exploded']);
    await expectIdle(page);
    s = await stats(page);
    expect(s.errors).toHaveLength(1);
    expect(await checksum(page, 'L1')).toBe(sum);
    // A later healthy repaint works.
    await kit(page, 'throwFromOverlay', false);
    await frameAfter(page, () => kit(page, 'invalidate', 'L5'));
    expect((await stats(page)).errors).toHaveLength(1);
  });

  test('a resize repaints at once, without spending a frame, and the page stays idle', async ({
    page,
  }) => {
    const before = { stats: await stats(page), raf: await raf(page) };
    await kit(page, 'resizeHost', 260, 150);
    await expect.poll(async () => (await stats(page)).cssWidth).toBe(260);
    const after = await stats(page);
    expect(after.height).toBe(150 * after.dpr);
    expect(after.width).toBe(260 * after.dpr);
    // Content is already there: the observer callback painted synchronously.
    expect(await pixel(page, 'L1', 5, 5)).toEqual(STATIC);
    expect((await pixel(page, 'L1', 15, 45))[0]).toBeGreaterThan(120);
    expect(after.frames).toBe(before.stats.frames);
    expect((await raf(page)).requests).toBe(before.raf.requests);
    await expectIdle(page);
  });

  test('a resize requested inside a frame leaves one consistent, painted picture', async ({
    page,
  }) => {
    await frameAfter(page, () => kit(page, 'inInputPhase', 'resize-in-frame'));
    const s = await stats(page);
    expect(s.cssWidth).toBe(160);
    expect(s.cssHeight).toBe(90);
    expect(s.width).toBe(160 * s.dpr);
    expect(await pixel(page, 'L1', 5, 5)).toEqual(STATIC);
    expect((await pixel(page, 'L1', 15, 45))[0]).toBeGreaterThan(120);
    expect(s.errors).toEqual([]);
    await expectIdle(page);
  });

  test('a shrink to nothing and back repaints everything', async ({ page }) => {
    await kit(page, 'resizeHost', 0, 0);
    await expect.poll(async () => (await stats(page)).cssWidth).toBe(0);
    await kit(page, 'resizeHost', 200, 120);
    await expect.poll(async () => (await stats(page)).cssWidth).toBe(200);
    expect(await pixel(page, 'L1', 5, 5)).toEqual(STATIC);
    expect((await pixel(page, 'L1', 15, 45))[0]).toBeGreaterThan(120);
    await expectIdle(page);
  });

  test('a manual resize after a fractional layout still matches the observer', async ({ page }) => {
    await kit(page, 'resizeHost', 333.5, 111.25);
    await expect.poll(async () => (await stats(page)).cssWidth).toBeGreaterThan(333);
    const observed = await stats(page);
    await kit(page, 'coreResize');
    const manual = await stats(page);
    expect([manual.width, manual.height]).toEqual([observed.width, observed.height]);
    await expectIdle(page);
  });

  test('after dispose no frame ever runs and the layers are gone', async ({ page }) => {
    expect(await kit(page, 'hostLayerCount')).toBe(6);
    await kit(page, 'dispose');
    expect(await kit(page, 'hostLayerCount')).toBe(0);
    const before = await raf(page);
    await kit(page, 'invalidate', 'L0', 'L1', 'L5');
    await kit(page, 'setCamera', 5, 5, 2);
    await kit(page, 'resizeHost', 300, 300);
    await sleep(page, 350);
    expect(await raf(page)).toEqual(before);
  });
});

for (const dpr of [1, 1.5, 2]) {
  test.describe(`render core in a real browser: camera maps to pixels at device pixel ratio ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr, viewport: { width: 600, height: 400 } });

    test.beforeEach(async ({ page }) => {
      await countRaf(page);
      await mount(page);
    });

    test.afterEach(({ page }) => {
      expect((page as unknown as { __problems: string[] }).__problems).toEqual([]);
    });

    test('a panned and zoomed camera puts the marker exactly where Camera says', async ({
      page,
    }) => {
      // Marker is the world rectangle (10,10)-(30,20). Camera x=-5, y=-7, zoom 2 maps it to the
      // screen rectangle (30,34)-(70,54): whole device pixels at every tested ratio. The hot square
      // is switched off because it would overlap the left edge.
      await frameAfter(page, () => kit(page, 'setHotEnabled', false));
      await frameAfter(page, () => kit(page, 'setCamera', -5, -7, 2));
      const white = [255, 255, 255, 255];
      const x0 = 30 * dpr;
      const x1 = 70 * dpr;
      const y0 = 34 * dpr;
      const y1 = 54 * dpr;
      const midX = Math.floor((x0 + x1) / 2);
      const midY = Math.floor((y0 + y1) / 2);
      expect(await pixel(page, 'L1', x0, midY)).toEqual(white);
      expect(await pixel(page, 'L1', x1 - 1, midY)).toEqual(white);
      expect(await pixel(page, 'L1', midX, y0)).toEqual(white);
      expect(await pixel(page, 'L1', midX, y1 - 1)).toEqual(white);
      for (const [x, y] of [
        [x0 - 1, midY],
        [x1, midY],
        [midX, y0 - 1],
        [midX, y1],
      ] as const) {
        expect(await pixel(page, 'L1', x, y), `${x},${y}`).toEqual(STATIC);
      }
      await expectIdle(page);
    });

    test('zooming about a point keeps the world point under that screen point', async ({
      page,
    }) => {
      const result = (await kit(page, 'cameraAnchor', 25, 15, 4)) as {
        before: { x: number; y: number };
        after: { x: number; y: number };
      };
      expect(result.after.x).toBeCloseTo(25, 9);
      expect(result.after.y).toBeCloseTo(15, 9);
      await idle(page);
      // Marker world (10,10)-(30,20) at zoom 4 about (25,15): camera x = 25 - 25/4 = 18.75,
      // y = 15 - 15/4 = 11.25, so the marker spans screen x (-35, 45) and y (-5, 35).
      const white = [255, 255, 255, 255];
      expect(await pixel(page, 'L1', 10 * dpr, 20 * dpr)).toEqual(white);
      expect(await pixel(page, 'L1', Math.floor(44.5 * dpr), 20 * dpr)).toEqual(white);
      expect(await pixel(page, 'L1', 46 * dpr, 20 * dpr)).toEqual(STATIC);
      await expectIdle(page);
    });
  });
}
