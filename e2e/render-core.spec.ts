import { expect, test, type Page } from '@playwright/test';

/** The slice of the harness (`apps/web/src/harness/render-harness.ts`) these tests use. */
interface Stats {
  frames: number;
  armed: boolean;
  dpr: number;
  paints: Record<string, number>;
  clears: Record<string, number>;
  snapshotRestores: number;
  staticQueried: number;
  staticDrawn: number;
  staticTotal: number;
  camera: { x: number; y: number; zoom: number };
  canvases: { layer: string; width: number; height: number; cssWidth: number; cssHeight: number }[];
  errors: string[];
}
interface RafCounts {
  requests: number;
  callbacks: number;
}
type W = {
  __dvizhRenderHarness: {
    ready: true;
    stats(): Stats;
    invalidate(...layers: string[]): void;
    animate(frames: number): void;
    panBy(dx: number, dy: number): void;
    zoomAbout(x: number, y: number, factor: number): void;
    pixel(layer: string, x: number, y: number): [number, number, number, number];
    checksum(layer: string): number;
  };
  __raf: RafCounts;
};

const PAPER = [255, 255, 255];
const INK = [0x1b, 0x1b, 0x1f];

/** Counts every requestAnimationFrame call the page makes, independently of the scheduler. */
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

async function open(page: Page): Promise<void> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  await page.goto('/?harness=render');
  await page.waitForFunction(() => (window as unknown as W).__dvizhRenderHarness?.ready === true);
  await idle(page);
  (page as unknown as { __problems: string[] }).__problems = problems;
}

function problemsOf(page: Page): string[] {
  return (page as unknown as { __problems: string[] }).__problems;
}

const stats = (page: Page): Promise<Stats> =>
  page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.stats());
const raf = (page: Page): Promise<RafCounts> =>
  page.evaluate(() => ({ ...(window as unknown as W).__raf }));

/** Waits until the first frame ran and no further frame is armed. */
async function idle(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as unknown as W).__dvizhRenderHarness.stats();
    return s.frames > 0 && !s.armed;
  });
}

async function sleep(page: Page, ms: number): Promise<void> {
  await page.evaluate((delay) => new Promise((resolve) => setTimeout(resolve, delay)), ms);
}

test.describe('render core: on-demand frames', () => {
  test.beforeEach(async ({ page }) => {
    await countRaf(page);
    await open(page);
  });

  test.afterEach(({ page }) => {
    expect(problemsOf(page)).toEqual([]);
  });

  test('the first paint ran as a frame and left no frame armed', async ({ page }) => {
    const s = await stats(page);
    expect(s.frames).toBe(1);
    expect(s.armed).toBe(false);
    for (const layer of ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6']) {
      expect(s.paints[layer], layer).toBeLessThanOrEqual(2);
    }
    expect(s.paints['L0']).toBeGreaterThanOrEqual(1);
    expect(s.paints['L1']).toBeGreaterThanOrEqual(1);
    expect(s.errors).toEqual([]);
  });

  test('no frames run while idle', async ({ page }) => {
    const before = { stats: await stats(page), raf: await raf(page) };
    expect(before.stats.armed).toBe(false);

    // Two seconds of nothing, with input that no layer reacts to.
    for (let i = 0; i < 20; i += 1) {
      await page.mouse.move(100 + i * 5, 100 + i * 3);
      await sleep(page, 100);
    }

    const after = { stats: await stats(page), raf: await raf(page) };
    expect(after.stats.frames).toBe(before.stats.frames);
    expect(after.stats.armed).toBe(false);
    // The page-wide counters see every requestAnimationFrame call from any code, not only ours.
    expect(after.raf.requests).toBe(before.raf.requests);
    expect(after.raf.callbacks).toBe(before.raf.callbacks);
    expect(after.stats.paints).toEqual(before.stats.paints);
  });

  test('a request runs exactly one frame and then the page is idle again', async ({ page }) => {
    const before = { stats: await stats(page), raf: await raf(page) };

    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.invalidate('L5'));
    await expect.poll(async () => (await stats(page)).frames).toBe(before.stats.frames + 1);
    await sleep(page, 400);

    const after = { stats: await stats(page), raf: await raf(page) };
    expect(after.stats.frames).toBe(before.stats.frames + 1);
    expect(after.stats.armed).toBe(false);
    expect(after.raf.requests).toBe(before.raf.requests + 1);
    expect(after.raf.callbacks).toBe(before.raf.callbacks + 1);
    expect(after.stats.paints['L5']).toBe((before.stats.paints['L5'] ?? 0) + 1);
  });

  test('many requests in one tick share one frame', async ({ page }) => {
    const before = await stats(page);
    await page.evaluate(() => {
      const h = (window as unknown as W).__dvizhRenderHarness;
      for (let i = 0; i < 50; i += 1) h.invalidate('L3', 'L5', 'L3');
    });
    await sleep(page, 400);
    const after = await stats(page);
    expect(after.frames).toBe(before.frames + 1);
    expect(after.paints['L3']).toBe((before.paints['L3'] ?? 0) + 1);
    expect(after.paints['L5']).toBe((before.paints['L5'] ?? 0) + 1);
  });

  test('an animation runs the frames it asked for and then stops', async ({ page }) => {
    const before = { stats: await stats(page), raf: await raf(page) };
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.animate(5));
    await expect.poll(async () => (await stats(page)).frames).toBe(before.stats.frames + 5);
    await sleep(page, 500);
    const after = { stats: await stats(page), raf: await raf(page) };
    expect(after.stats.frames).toBe(before.stats.frames + 5);
    expect(after.stats.armed).toBe(false);
    expect(after.raf.requests).toBe(before.raf.requests + 5);
    expect(after.stats.paints['L5']).toBe((before.stats.paints['L5'] ?? 0) + 5);
    // Nothing else repainted for an overlay animation.
    expect(after.stats.paints['L0']).toBe(before.stats.paints['L0']);
    expect(after.stats.paints['L1']).toBe(before.stats.paints['L1']);
  });

  test('a camera that changes nothing costs no frame; a real change costs one', async ({
    page,
  }) => {
    const before = await stats(page);
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.panBy(0, 0));
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.zoomAbout(5, 5, 1));
    await sleep(page, 300);
    expect((await stats(page)).frames).toBe(before.frames);

    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.panBy(10, 0));
    await expect.poll(async () => (await stats(page)).frames).toBe(before.frames + 1);
    const after = await stats(page);
    expect(after.camera.x).toBeCloseTo(-10, 9);
    expect(after.paints['L0']).toBe((before.paints['L0'] ?? 0) + 1);
    expect(after.paints['L1']).toBe((before.paints['L1'] ?? 0) + 1);
  });

  test('zoom stays within 2% to 6400%', async ({ page }) => {
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.zoomAbout(10, 10, 1e9));
    expect((await stats(page)).camera.zoom).toBe(64);
    await page.evaluate(() =>
      (window as unknown as W).__dvizhRenderHarness.zoomAbout(10, 10, 1e-12),
    );
    expect((await stats(page)).camera.zoom).toBe(0.02);
    await idle(page);
    expect((await stats(page)).errors).toEqual([]);
  });

  test('the direct static layer draws only what is visible', async ({ page }) => {
    const first = await stats(page);
    expect(first.staticTotal).toBe(10_003);
    expect(first.staticQueried).toBe(first.staticTotal);
    // Three items near the origin are on screen; the 10,000 bulk squares are far away.
    expect(first.staticDrawn).toBe(3);

    // Pan so the bulk field fills the viewport.
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.panBy(-5000, -5000));
    await expect.poll(async () => (await stats(page)).frames).toBeGreaterThan(first.frames);
    const panned = await stats(page);
    expect(panned.staticDrawn).toBeGreaterThan(100);
    expect(panned.staticDrawn).toBeLessThan(2000);
    expect(panned.staticDrawn).toBeLessThan(panned.staticTotal);
  });
});

test.describe('render core: layers', () => {
  test.beforeEach(async ({ page }) => {
    await countRaf(page);
    await open(page);
  });

  test.afterEach(({ page }) => {
    expect(problemsOf(page)).toEqual([]);
  });

  test('nothing above L1 clears lower layers', async ({ page }) => {
    const sums = () =>
      page.evaluate(() => {
        const h = (window as unknown as W).__dvizhRenderHarness;
        return { l0: h.checksum('L0'), l1: h.checksum('L1') };
      });
    const before = { stats: await stats(page), sums: await sums() };

    for (const layer of ['L5', 'L3', 'L4', 'L6', 'L2']) {
      const frames = (await stats(page)).frames;
      await page.evaluate(
        (l) => (window as unknown as W).__dvizhRenderHarness.invalidate(l),
        layer,
      );
      await expect.poll(async () => (await stats(page)).frames).toBe(frames + 1);
    }

    const after = { stats: await stats(page), sums: await sums() };
    // The background was never repainted or cleared, and neither was the static content.
    expect(after.stats.paints['L0']).toBe(before.stats.paints['L0']);
    expect(after.stats.paints['L1']).toBe(before.stats.paints['L1']);
    expect(after.stats.clears['L0']).toBe(before.stats.clears['L0']);
    expect(after.stats.clears['L1']).toBe(before.stats.clears['L1']);
    expect(after.sums.l0).toBe(before.sums.l0);
    expect(after.sums.l1).toBe(before.sums.l1);
    // The layers that were asked to paint did paint, so the test is not vacuous.
    expect(after.stats.paints['L5']).toBe((before.stats.paints['L5'] ?? 0) + 1);
    expect(after.stats.paints['L3']).toBe((before.stats.paints['L3'] ?? 0) + 1);
    expect(after.stats.paints['L2']).toBe((before.stats.paints['L2'] ?? 0) + 1);
    // The hot layer put L1's finished picture back instead of repainting it.
    expect(after.stats.snapshotRestores).toBe(before.stats.snapshotRestores + 1);
  });

  test('a background repaint leaves the other canvases untouched', async ({ page }) => {
    const sums = () =>
      page.evaluate(() => {
        const h = (window as unknown as W).__dvizhRenderHarness;
        return { l1: h.checksum('L1'), l3: h.checksum('L3'), l5: h.checksum('L5') };
      });
    const before = { stats: await stats(page), sums: await sums() };
    await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.invalidate('L0'));
    await expect.poll(async () => (await stats(page)).frames).toBe(before.stats.frames + 1);
    const after = { stats: await stats(page), sums: await sums() };
    expect(after.stats.paints['L0']).toBe((before.stats.paints['L0'] ?? 0) + 1);
    expect(after.stats.paints['L1']).toBe(before.stats.paints['L1']);
    expect(after.stats.paints['L3']).toBe(before.stats.paints['L3']);
    expect(after.stats.paints['L5']).toBe(before.stats.paints['L5']);
    expect(after.sums).toEqual(before.sums);
  });

  test('every layer is stacked in order and canvases do not take pointer events', async ({
    page,
  }) => {
    const info = await page.evaluate(() =>
      [...document.querySelectorAll('[data-layer]')].map((el) => ({
        layer: (el as HTMLElement).dataset['layer'],
        tag: el.tagName,
        z: Number(getComputedStyle(el).zIndex),
        pointerEvents: getComputedStyle(el).pointerEvents,
      })),
    );
    expect(info.map((i) => i.layer)).toEqual(['L0', 'L1', 'L3', 'L4', 'L5', 'L6']);
    expect(info.map((i) => i.tag)).toEqual(['CANVAS', 'CANVAS', 'CANVAS', 'DIV', 'CANVAS', 'DIV']);
    expect(info.map((i) => i.z)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(info.every((i) => i.pointerEvents === 'none')).toBe(true);
  });
});

for (const dpr of [1, 1.5, 2]) {
  test.describe(`render core: crisp canvases at device pixel ratio ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr, viewport: { width: 800, height: 600 } });

    test.beforeEach(async ({ page }) => {
      await countRaf(page);
      await open(page);
    });

    test.afterEach(({ page }) => {
      expect(problemsOf(page)).toEqual([]);
    });

    test('the backing store has exactly one pixel per device pixel', async ({ page }) => {
      const s = await stats(page);
      expect(s.dpr).toBe(dpr);
      expect(s.canvases).toHaveLength(4);
      for (const c of s.canvases) {
        expect(c.cssWidth, c.layer).toBe(800);
        expect(c.cssHeight, c.layer).toBe(600);
        expect(c.width, c.layer).toBe(800 * dpr);
        expect(c.height, c.layer).toBe(600 * dpr);
      }
      // The element's CSS box is the full viewport, so the browser maps backing pixels 1:1.
      const boxes = await page.evaluate(() =>
        [...document.querySelectorAll('canvas')].map((c) => {
          const r = c.getBoundingClientRect();
          return { w: r.width, h: r.height, bw: c.width, bh: c.height };
        }),
      );
      for (const b of boxes) {
        expect(b.w).toBe(800);
        expect(b.h).toBe(600);
        expect(b.bw / b.w).toBe(dpr);
        expect(b.bh / b.h).toBe(dpr);
      }
    });

    test('an odd viewport still lands within one device pixel and repaints at once', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 801, height: 601 });
      await expect.poll(async () => (await stats(page)).canvases[0]?.cssWidth).toBe(801);
      const s = await stats(page);
      for (const c of s.canvases) {
        expect(Math.abs(c.width - 801 * dpr), c.layer).toBeLessThanOrEqual(1);
        expect(Math.abs(c.height - 601 * dpr), c.layer).toBeLessThanOrEqual(1);
      }
      // Resizing clears a canvas; the repaint must already be there, not a frame away.
      const crisp = await page.evaluate((ratio) => {
        const h = (window as unknown as W).__dvizhRenderHarness;
        return h.pixel('L1', 12 * ratio, 15 * ratio);
      }, dpr);
      expect(crisp.slice(0, 3)).toEqual(INK);
      expect(crisp[3]).toBe(255);
      expect(s.errors).toEqual([]);
    });

    test('edges on whole device pixels are sharp in the backing store and on screen', async ({
      page,
    }) => {
      // The harness rectangle spans CSS (10,10)-(30,20); its edges are whole device pixels here.
      const x0 = 10 * dpr;
      const x1 = 30 * dpr;
      const y0 = 10 * dpr;
      const y1 = 20 * dpr;
      const midY = Math.floor((y0 + y1) / 2);
      const midX = Math.floor((x0 + x1) / 2);

      const store = await page.evaluate(
        ({ x0, x1, y0, y1, midX, midY }) => {
          const h = (window as unknown as W).__dvizhRenderHarness;
          return {
            outsideLeft: h.pixel('L1', x0 - 1, midY),
            insideLeft: h.pixel('L1', x0, midY),
            insideRight: h.pixel('L1', x1 - 1, midY),
            outsideRight: h.pixel('L1', x1, midY),
            outsideTop: h.pixel('L1', midX, y0 - 1),
            insideTop: h.pixel('L1', midX, y0),
            insideBottom: h.pixel('L1', midX, y1 - 1),
            outsideBottom: h.pixel('L1', midX, y1),
          };
        },
        { x0, x1, y0, y1, midX, midY },
      );
      for (const key of ['insideLeft', 'insideRight', 'insideTop', 'insideBottom'] as const) {
        expect(store[key], key).toEqual([...INK, 255]);
      }
      for (const key of ['outsideLeft', 'outsideRight', 'outsideTop', 'outsideBottom'] as const) {
        expect(store[key][3], key).toBe(0);
      }

      // What the user sees: composited, then captured at device resolution.
      const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 50, height: 40 } });
      const decoded = await page.evaluate(
        async ({ b64, points }) => {
          const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
          const bitmap = await createImageBitmap(blob);
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx === null) throw new Error('no 2d context');
          ctx.drawImage(bitmap, 0, 0);
          return {
            width: bitmap.width,
            height: bitmap.height,
            pixels: points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)]),
          };
        },
        {
          b64: shot.toString('base64'),
          points: [
            [x0 - 1, midY],
            [x0, midY],
            [x1 - 1, midY],
            [x1, midY],
            [midX, y0 - 1],
            [midX, y0],
            [midX, y1 - 1],
            [midX, y1],
          ] as [number, number][],
        },
      );
      expect(decoded.width).toBe(50 * dpr);
      expect(decoded.height).toBe(40 * dpr);
      const [oL, iL, iR, oR, oT, iT, iB, oB] = decoded.pixels;
      for (const p of [iL, iR, iT, iB]) expect(p).toEqual(INK);
      for (const p of [oL, oR, oT, oB]) expect(p).toEqual(PAPER);
    });

    test('a device pixel ratio change at run time resizes and repaints the canvases', async ({
      page,
    }) => {
      const other = dpr === 2 ? 1 : 2;
      const cdp = await page.context().newCDPSession(page);
      const emulate = (width: number, height: number, ratio: number) =>
        cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: ratio,
          mobile: false,
        });
      const expectCanvases = async (width: number, height: number, ratio: number) => {
        const s = await stats(page);
        for (const c of s.canvases) {
          expect(c.width, c.layer).toBe(width * ratio);
          expect(c.height, c.layer).toBe(height * ratio);
        }
        // Resizing clears a canvas, so a sharp rectangle edge proves the repaint at the new ratio.
        const edge = await page.evaluate((r) => {
          const h = (window as unknown as W).__dvizhRenderHarness;
          return [h.pixel('L1', 10 * r - 1, 15 * r)[3], h.pixel('L1', 10 * r, 15 * r)[3]];
        }, ratio);
        expect(edge).toEqual([0, 255]);
        expect(s.errors).toEqual([]);
      };

      // Ratio and size change together: the resize observer reports it.
      await emulate(700, 500, other);
      await expect.poll(async () => (await stats(page)).canvases[0]?.width).toBe(700 * other);
      await expectCanvases(700, 500, other);

      // Ratio alone, as when a window moves to another display. Browsers and emulation do not all
      // raise an event for this, so the next frame notices.
      await emulate(700, 500, dpr);
      await page.evaluate(() => (window as unknown as W).__dvizhRenderHarness.invalidate('L5'));
      await expect.poll(async () => (await stats(page)).canvases[0]?.width).toBe(700 * dpr);
      await expectCanvases(700, 500, dpr);
    });
  });
}
