import { expect, test, type Page } from '@playwright/test';

/**
 * The highlighter and the laser (M06b), on the real engine harness (`/?harness=engine`).
 *
 * A highlighter stroke is one filled outline multiplied with the ink under it. These tests read
 * the canvases, so they check the pixels the user would see rather than the calls that made them.
 */

interface EngineView {
  tools: { activeId: string | null; busy: boolean; activate(id: string): void };
  store: {
    canUndo: boolean;
    undo(): void;
    get(id: string): { background?: Record<string, unknown> } | undefined;
    transact(fn: (tx: { update(id: string, patch: unknown): void }) => void): void;
    query: { itemsByPage(pageId: string): { type: string }[] };
  };
  board: { view: { currentPageId: string } };
  ink: { set(change: unknown): void };
  renderer: {
    wet: { active: boolean };
    core: {
      scheduler: { frameCount: number };
      layers: { inkCompositing: { blend: string; opacity: number } };
    } | null;
  };
}
type W = {
  __dvizh?: EngineView;
  __dvizhEngineHarness?: { ready: true; errors: string[] };
};

async function openHarness(page: Page, tool: string): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
  await page.evaluate((id) => (window as unknown as W).__dvizh!.tools.activate(id), tool);
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

interface Pt {
  x: number;
  y: number;
}

async function stroke(
  page: Page,
  points: readonly Pt[],
  options: { hold?: boolean; steps?: number } = {},
) {
  const [first, ...rest] = points;
  await page.mouse.move(first!.x, first!.y);
  await page.mouse.down();
  for (const point of rest) {
    // Several small steps per leg so the stroke has plenty of samples.
    await page.mouse.move(point.x, point.y, { steps: options.steps ?? 12 });
  }
  if (options.hold !== true) await page.mouse.up();
  await page.evaluate(NEXT_FRAME);
}

type Rgba = [number, number, number, number];

/** Reads one pixel of a layer's canvas at CSS position (x, y). */
async function pixel(page: Page, layer: 'L1' | 'L3', x: number, y: number): Promise<Rgba> {
  return page.evaluate(
    ({ layer: l, x: px, y: py }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${l}"]`)!;
      const k = window.devicePixelRatio;
      const d = canvas
        .getContext('2d')!
        .getImageData(Math.round(px * k), Math.round(py * k), 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]!] as [number, number, number, number];
    },
    { layer, x, y },
  );
}

/** The distinct colors among the fully opaque pixels of a layer inside a CSS rectangle. */
async function opaqueColors(
  page: Page,
  layer: 'L1' | 'L3',
  box: { x: number; y: number; w: number; h: number },
): Promise<{ colors: string[]; opaque: number }> {
  return page.evaluate(
    ({ layer: l, box: b }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${l}"]`)!;
      const k = window.devicePixelRatio;
      const data = canvas.getContext('2d')!.getImageData(b.x * k, b.y * k, b.w * k, b.h * k).data;
      const seen = new Map<string, number>();
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue;
        opaque += 1;
        const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      return { colors: [...seen.keys()], opaque };
    },
    { layer, box },
  );
}

function close(actual: Rgba, expected: readonly [number, number, number], tolerance = 3): void {
  for (let c = 0; c < 3; c += 1) {
    expect(
      Math.abs(actual[c]! - expected[c]!),
      `channel ${c} of ${actual} vs ${expected}`,
    ).toBeLessThanOrEqual(tolerance);
  }
}

// light theme: highlight.yellow #FFD43B, ink.default #1B1B1F
const YELLOW: readonly [number, number, number] = [255, 212, 59];
const INK: readonly [number, number, number] = [27, 27, 31];
const MULTIPLIED: readonly [number, number, number] = [
  Math.round((YELLOW[0] * INK[0]) / 255),
  Math.round((YELLOW[1] * INK[1]) / 255),
  Math.round((YELLOW[2] * INK[2]) / 255),
];

/** Two legs that cross at (400, 360). */
const CROSS: readonly Pt[] = [
  { x: 300, y: 300 },
  { x: 500, y: 420 },
  { x: 500, y: 300 },
  { x: 300, y: 420 },
];

test.describe('the highlighter on the board', () => {
  test('a stroke crossing itself is one even tone: a single color, the same at the crossing', async ({
    page,
  }) => {
    await openHarness(page, 'highlighter');
    await stroke(page, CROSS);

    const box = { x: 250, y: 250, w: 300, h: 230 };
    const { colors, opaque } = await opaqueColors(page, 'L1', box);
    expect(opaque).toBeGreaterThan(3000);
    // Every fully opaque pixel of the stroke has the one highlight color, crossing included.
    expect(colors).toEqual([YELLOW.join(',')]);
    close(await pixel(page, 'L1', 400, 360), YELLOW, 0);
    close(await pixel(page, 'L1', 350, 330), YELLOW, 0);
    expect((await pixel(page, 'L1', 400, 360))[3]).toBe(255);
  });

  test('retracing the same line is still one tone', async ({ page }) => {
    await openHarness(page, 'highlighter');
    await stroke(page, [
      { x: 300, y: 300 },
      { x: 600, y: 300 },
      { x: 300, y: 302 },
      { x: 600, y: 298 },
      { x: 300, y: 300 },
    ]);
    const { colors } = await opaqueColors(page, 'L1', { x: 250, y: 270, w: 400, h: 60 });
    expect(colors).toEqual([YELLOW.join(',')]);
  });

  test('a loop that closes on itself leaves one tone and a clear hole', async ({ page }) => {
    await openHarness(page, 'highlighter');
    const ring: Pt[] = [];
    for (let i = 0; i <= 48; i += 1) {
      const a = (i / 48) * 2 * Math.PI;
      ring.push({ x: 500 + Math.cos(a) * 90, y: 360 + Math.sin(a) * 90 });
    }
    // Run a little past the start so the end overlaps the beginning.
    for (let i = 1; i <= 6; i += 1) {
      const a = (i / 48) * 2 * Math.PI;
      ring.push({ x: 500 + Math.cos(a) * 90, y: 360 + Math.sin(a) * 90 });
    }
    await stroke(page, ring, { steps: 1 });
    const { colors } = await opaqueColors(page, 'L1', { x: 380, y: 240, w: 240, h: 240 });
    expect(colors).toEqual([YELLOW.join(',')]);
    // The middle of the ring is empty paper.
    expect((await pixel(page, 'L1', 500, 360))[3]).toBe(0);
  });

  test('multiplies with ink under it, and with nothing else: pen over highlighter keeps the ink', async ({
    page,
  }) => {
    await openHarness(page, 'pen');
    await page.evaluate(() =>
      (window as unknown as W).__dvizh!.ink.set({
        widthPreset: 'marker',
        mouseThinning: 'constant',
      }),
    );
    // "Text" stand-in: a dark pen stroke running across the page.
    await stroke(page, [
      { x: 300, y: 340 },
      { x: 600, y: 340 },
    ]);
    await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('highlighter'));
    // The highlighter crosses the ink at x = 450.
    await stroke(page, [
      { x: 450, y: 260 },
      { x: 450, y: 420 },
    ]);

    const overlap = await pixel(page, 'L1', 450, 340);
    const highlightOnly = await pixel(page, 'L1', 450, 285);
    const inkOnly = await pixel(page, 'L1', 330, 340);
    close(highlightOnly, YELLOW, 0);
    close(inkOnly, INK, 1);
    // Multiplied: darker than the highlight in every channel, and the product of the two colors.
    close(overlap, MULTIPLIED, 3);
    expect(overlap[1]).toBeLessThan(YELLOW[1] - 100);
    expect(overlap[3]).toBe(255);
    // Normal blending would have shown the highlight over the ink instead.
    expect(overlap[0]).toBeLessThan(60);

    // The picture itself, once, as a screenshot.
    await expect(page).toHaveScreenshot('highlighter-over-ink.png', {
      clip: { x: 250, y: 230, width: 400, height: 220 },
      threshold: 0.02,
      maxDiffPixels: 0,
    });
  });

  test('highlighting handwritten text keeps the text dark and readable, and tints only the paper', async ({
    page,
  }) => {
    await openHarness(page, 'pen');
    await page.evaluate(() =>
      (window as unknown as W).__dvizh!.ink.set({
        widthPreset: 'medium',
        mouseThinning: 'constant',
      }),
    );
    // The word HELLO written with the pen, strokes as a person would lift the pen between them.
    const letters: readonly (readonly Pt[])[] = [
      [
        { x: 300, y: 320 },
        { x: 300, y: 380 },
      ],
      [
        { x: 300, y: 350 },
        { x: 330, y: 350 },
      ],
      [
        { x: 330, y: 320 },
        { x: 330, y: 380 },
      ],
      [
        { x: 380, y: 320 },
        { x: 350, y: 320 },
        { x: 350, y: 380 },
        { x: 380, y: 380 },
      ],
      [
        { x: 350, y: 350 },
        { x: 375, y: 350 },
      ],
      [
        { x: 400, y: 320 },
        { x: 400, y: 380 },
        { x: 430, y: 380 },
      ],
      [
        { x: 450, y: 320 },
        { x: 450, y: 380 },
        { x: 480, y: 380 },
      ],
      [
        { x: 500, y: 320 },
        { x: 530, y: 320 },
        { x: 530, y: 380 },
        { x: 500, y: 380 },
        { x: 500, y: 320 },
      ],
    ];
    for (const letter of letters) await stroke(page, letter, { steps: 6 });
    await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('highlighter'));
    // One sweep across the word, through the middle of the letters.
    await stroke(page, [
      { x: 285, y: 346 },
      { x: 545, y: 346 },
    ]);

    // Stems under the highlight stay dark: the product of ink and highlight, nothing lighter.
    close(await pixel(page, 'L1', 300, 340), MULTIPLIED, 3);
    close(await pixel(page, 'L1', 530, 340), MULTIPLIED, 3);
    // The same stems below the sweep are plain ink.
    close(await pixel(page, 'L1', 300, 366), INK, 1);
    close(await pixel(page, 'L1', 530, 366), INK, 1);
    // Paper between the letters inside the sweep takes the highlight, outside it stays clear.
    close(await pixel(page, 'L1', 315, 340), YELLOW, 0);
    expect((await pixel(page, 'L1', 315, 372))[3]).toBe(0);
    // The text under the highlight is still much darker than the highlight beside it.
    const under = await pixel(page, 'L1', 300, 340);
    const beside = await pixel(page, 'L1', 315, 340);
    expect(beside[1] - under[1]).toBeGreaterThan(150);

    await expect(page).toHaveScreenshot('highlighter-over-text.png', {
      clip: { x: 270, y: 300, width: 290, height: 100 },
      threshold: 0.02,
      maxDiffPixels: 0,
    });
  });

  test('a highlighter drawn first and ink drawn over it leaves the ink untouched', async ({
    page,
  }) => {
    await openHarness(page, 'highlighter');
    await stroke(page, [
      { x: 300, y: 340 },
      { x: 600, y: 340 },
    ]);
    await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('pen'));
    await page.evaluate(() =>
      (window as unknown as W).__dvizh!.ink.set({
        widthPreset: 'marker',
        mouseThinning: 'constant',
      }),
    );
    await stroke(page, [
      { x: 450, y: 260 },
      { x: 450, y: 420 },
    ]);
    close(await pixel(page, 'L1', 450, 340), INK, 1);
    close(await pixel(page, 'L1', 330, 340), YELLOW, 0);
  });

  test('is one undo step and leaves the pen alone', async ({ page }) => {
    await openHarness(page, 'highlighter');
    await stroke(page, CROSS);
    expect(
      await page.evaluate(() => {
        const e = (window as unknown as W).__dvizh!;
        return e.store.query.itemsByPage(e.board.view.currentPageId).map((i) => i.type);
      }),
    ).toEqual(['stroke']);
    await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
    await page.evaluate(NEXT_FRAME);
    expect((await pixel(page, 'L1', 400, 360))[3]).toBe(0);
  });
});

test.describe('the wet highlighter', () => {
  test('is multiplied while drawn: the wet layer asks for it and gives it back', async ({
    page,
  }) => {
    await openHarness(page, 'highlighter');
    await stroke(page, CROSS, { hold: true });
    const wet = await page.evaluate(() => {
      const l3 = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L3"]')!;
      const style = getComputedStyle(l3);
      return {
        blend: style.mixBlendMode,
        opacity: style.opacity,
        inGroup: l3.parentElement?.dataset['layers'],
        active: (window as unknown as W).__dvizh!.renderer.wet.active,
      };
    });
    expect(wet).toEqual({ blend: 'multiply', opacity: '1', inGroup: 'ink', active: true });
    // On the wet layer the stroke is opaque and one tone, however often it crosses itself.
    const { colors } = await opaqueColors(page, 'L3', { x: 250, y: 250, w: 300, h: 230 });
    expect(colors).toEqual([YELLOW.join(',')]);
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    const after = await page.evaluate(() => {
      const l3 = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L3"]')!;
      return getComputedStyle(l3).mixBlendMode;
    });
    expect(after).toBe('normal');
  });

  /** The composited picture of a region, as the user sees it, decoded in the page for comparing. */
  async function shot(page: Page, clip: { x: number; y: number; width: number; height: number }) {
    return (await page.screenshot({ clip })).toString('base64');
  }

  async function compare(page: Page, a: string, b: string) {
    return page.evaluate(
      async ({ a: first, b: second }) => {
        const load = async (data: string): Promise<ImageData> => {
          const img = new Image();
          img.src = `data:image/png;base64,${data}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, img.width, img.height);
        };
        const [x, y] = await Promise.all([load(first), load(second)]);
        let differing = 0;
        let worst = 0;
        for (let i = 0; i < x.data.length; i += 4) {
          let pixelWorst = 0;
          for (let c = 0; c < 3; c += 1) {
            pixelWorst = Math.max(pixelWorst, Math.abs(x.data[i + c]! - y.data[i + c]!));
          }
          worst = Math.max(worst, pixelWorst);
          if (pixelWorst > 3) differing += 1;
        }
        return { differing, worst, pixels: x.width * x.height };
      },
      { a, b },
    );
  }

  for (const theme of ['light', 'dark', 'chalkboard'] as const) {
    test(`looks the same wet and committed over ink on a ${theme} page`, async ({ page }) => {
      await openHarness(page, 'pen');
      await page.evaluate((name) => {
        const e = (window as unknown as W).__dvizh!;
        const pageId = e.board.view.currentPageId;
        const current = e.store.get(pageId)!.background!;
        e.store.transact((tx) => tx.update(pageId, { background: { ...current, theme: name } }));
        e.ink.set({ widthPreset: 'marker' });
      }, theme);
      await page.evaluate(NEXT_FRAME);
      await stroke(page, [
        { x: 300, y: 340 },
        { x: 600, y: 340 },
      ]);
      await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('highlighter'));
      await stroke(page, CROSS, { hold: true });
      await page.waitForTimeout(100);
      const clip = { x: 260, y: 250, width: 300, height: 190 };
      const wet = await shot(page, clip);
      await page.mouse.up();
      await page.evaluate(NEXT_FRAME);
      await page.waitForTimeout(100);
      const dry = await shot(page, clip);
      const result = await compare(page, wet, dry);
      expect(result.differing, `worst channel difference ${result.worst}`).toBeLessThanOrEqual(
        Math.round(result.pixels * 0.002),
      );
    });
  }
});

test.describe('the laser', () => {
  test('draws on the overlay, stores nothing, and is gone 1.5 s later', async ({ page }) => {
    await openHarness(page, 'laser');
    const overlayInk = (): Promise<number> =>
      page.evaluate(() => {
        const l5 = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L5"]')!;
        const data = l5.getContext('2d')!.getImageData(0, 0, l5.width, l5.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      });
    await stroke(page, CROSS);
    expect(await overlayInk()).toBeGreaterThan(200);

    const stored = await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      return {
        items: e.store.query.itemsByPage(e.board.view.currentPageId).length,
        canUndo: e.store.canUndo,
        wet: e.renderer.wet.active,
      };
    });
    expect(stored).toEqual({ items: 0, canUndo: false, wet: false });
    // Nothing on the content layers either.
    expect((await pixel(page, 'L1', 400, 360))[3]).toBe(0);
    expect((await pixel(page, 'L3', 400, 360))[3]).toBe(0);

    await page.waitForTimeout(1800);
    expect(await overlayInk()).toBe(0);
  });

  test('fades while it waits, and the board goes idle once the trail is gone', async ({ page }) => {
    await openHarness(page, 'laser');
    await stroke(page, CROSS);
    // Part-way through the fade the trail is fainter than it was.
    const strongest = (): Promise<number> =>
      page.evaluate(() => {
        const l5 = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L5"]')!;
        const data = l5.getContext('2d')!.getImageData(0, 0, l5.width, l5.height).data;
        let max = 0;
        for (let i = 3; i < data.length; i += 4) max = Math.max(max, data[i]!);
        return max;
      });
    const early = await strongest();
    await page.waitForTimeout(900);
    const later = await strongest();
    expect(later).toBeLessThan(early);
    await page.waitForTimeout(900);
    const frames = (): Promise<number> =>
      page.evaluate(() => (window as unknown as W).__dvizh!.renderer.core!.scheduler.frameCount);
    const a = await frames();
    await page.waitForTimeout(500);
    expect(await frames()).toBe(a);
  });

  test('Esc clears the trail at once', async ({ page }) => {
    await openHarness(page, 'laser');
    await stroke(page, CROSS, { hold: true });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    const left = await page.evaluate(() => {
      const l5 = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L5"]')!;
      const data = l5.getContext('2d')!.getImageData(0, 0, l5.width, l5.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
      return n;
    });
    expect(left).toBe(0);
  });
});

/** The tools inside the real application shell: the rail, the options, the flag. */
test.describe('the highlighter, the laser and the low-latency flag in the application', () => {
  async function openBoard(page: Page): Promise<void> {
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  }

  async function scribble(page: Page): Promise<void> {
    const box = await page.getByTestId('board-canvas').boundingBox();
    if (box === null) throw new Error('the board canvas has no box');
    const x0 = box.x + box.width * 0.3;
    const y0 = box.y + box.height * 0.5;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 30; i += 1) await page.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 40);
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
  }

  /** Ink on a layer's whole canvas: how many pixels are not clear, and the color of the first. */
  const layerInk = (page: Page, layer: 'L1' | 'L5') =>
    page.evaluate((l) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${l}"]`)!;
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      let first: number[] | null = null;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! === 0) continue;
        n += 1;
        if (data[i + 3] === 255) first ??= [data[i]!, data[i + 1]!, data[i + 2]!];
      }
      return { n, first };
    }, layer);

  const wetHint = (page: Page): Promise<boolean | undefined> =>
    page.evaluate(
      () =>
        document
          .querySelector<HTMLCanvasElement>('canvas[data-layer="L3"]')!
          .getContext('2d')!
          .getContextAttributes().desynchronized,
    );

  test('I selects the highlighter, its colors are choices, and the stroke is drawn in the chosen color', async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    await openBoard(page);
    await page.keyboard.press('i');
    await expect(page.getByTestId('tool-highlighter')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('highlighter-options')).toBeVisible();
    await expect(page.getByTestId('ink-options')).toHaveCount(0);
    await expect(page.getByTestId('highlighter-color-yellow')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.getByTestId('highlighter-color-pink').click();
    await expect(page.getByTestId('highlighter-color-pink')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('highlighter-color-yellow')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await scribble(page);
    const ink = await layerInk(page, 'L1');
    expect(ink.n).toBeGreaterThan(1000);
    // highlight.pink in the light theme is #F783AC.
    expect(ink.first).toEqual([247, 131, 172]);
    await page.keyboard.press('Control+z');
    await page.evaluate(NEXT_FRAME);
    expect((await layerInk(page, 'L1')).n).toBe(0);
    expect(problems).toEqual([]);
  });

  test('the laser is in the ink flyout, draws on the overlay only and leaves the board as it was', async ({
    page,
  }) => {
    await openBoard(page);
    await page.keyboard.press('p');
    await scribble(page);
    const before = await layerInk(page, 'L1');
    expect(before.n).toBeGreaterThan(300);

    // A second press on the active tool's button opens the group's flyout.
    await page.getByTestId('tool-pen').click();
    await page.getByTestId('flyout-laser').click();
    await expect(page.getByTestId('tool-laser')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ink-options')).toHaveCount(0);
    await expect(page.getByTestId('highlighter-options')).toHaveCount(0);

    const box = await page.getByTestId('board-canvas').boundingBox();
    if (box === null) throw new Error('the board canvas has no box');
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await page.mouse.down();
    for (let i = 1; i <= 20; i += 1) {
      await page.mouse.move(box.x + box.width * 0.4 + i * 9, box.y + box.height * 0.3 + i * 4);
    }
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect((await layerInk(page, 'L5')).n).toBeGreaterThan(100);
    expect(await layerInk(page, 'L1')).toEqual(before);

    // Undo still takes away the pen stroke: the laser added no step of its own.
    await page.waitForTimeout(1700);
    expect((await layerInk(page, 'L5')).n).toBe(0);
    await page.keyboard.press('Control+z');
    await page.evaluate(NEXT_FRAME);
    expect((await layerInk(page, 'L1')).n).toBe(0);
  });

  test('the low-latency canvas is off by default: the wet canvas is created without the hint', async ({
    page,
  }) => {
    await openBoard(page);
    expect(await wetHint(page)).toBe(false);
  });

  test('the flag turns on only from the saved preferences, and only for the boolean true', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    const seed = (features: unknown): Promise<void> =>
      page.evaluate(
        (value) =>
          new Promise<void>((resolve, reject) => {
            const open = indexedDB.open('dvizh-board');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const tx = db.transaction('settings', 'readwrite');
              tx.objectStore('settings').put({
                key: 'preferences',
                json: JSON.stringify({ features: value }),
              });
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
              tx.onerror = () => reject(tx.error);
            };
          }),
        features,
      );
    const hintAfterReload = async (): Promise<boolean | undefined> => {
      await page.reload();
      await page.getByRole('button', { name: /^Open/ }).first().click();
      await expect(page.getByTestId('board')).toBeVisible();
      return wetHint(page);
    };
    await seed({ lowLatencyCanvas: 'true' });
    expect(await hintAfterReload()).toBe(false);
    await seed({ lowLatencyCanvas: true });
    expect(await hintAfterReload()).toBe(true);
  });
});

/** The Spike S1 page (`/?harness=s1`): the same engine, with the numbers on screen. */
test.describe('the Spike S1 harness page', () => {
  interface Mode {
    desynchronizedRequested: boolean;
    strokes: number;
    inputs: number;
    inputToDrawMs: { n: number; p50: number } | null;
    handoffs: { count: number; ok: number; split: number };
    flickerMarks: unknown[];
  }
  interface S1 {
    ready: true;
    errors: string[];
    desynchronized: boolean;
    setDesynchronized(on: boolean): void;
    markFlicker(note?: string): void;
    runSynthetic(options?: { strokes?: number; points?: number }): Promise<void>;
    reset(): void;
    report(): { synchronized: Mode; desynchronized: Mode; includesSynthetic: boolean };
  }
  type S1W = { __dvizhS1Harness?: S1 };

  async function openS1(page: Page): Promise<void> {
    await page.goto('/?harness=s1');
    await page.waitForFunction(() => (window as unknown as S1W).__dvizhS1Harness?.ready === true);
  }

  const run = (page: Page, strokes: number, points: number): Promise<void> =>
    page.evaluate((options) => (window as unknown as S1W).__dvizhS1Harness!.runSynthetic(options), {
      strokes,
      points,
    });
  const report = (page: Page) =>
    page.evaluate(() => (window as unknown as S1W).__dvizhS1Harness!.report());
  const l3Hint = (page: Page): Promise<boolean | undefined> =>
    page.evaluate(
      () =>
        document
          .querySelector<HTMLCanvasElement>('canvas[data-layer="L3"]')!
          .getContext('2d')!
          .getContextAttributes().desynchronized,
    );

  test('opens in the shipped mode (not desynchronized) and shows its controls', async ({
    page,
  }) => {
    await openS1(page);
    await expect(page.getByTestId('s1-panel')).toBeVisible();
    await expect(page.getByTestId('s1-toggle')).toContainText('OFF');
    expect(await l3Hint(page)).toBe(false);
  });

  test('the toggle makes a new wet canvas with the hint, and back, keeping each mode apart', async ({
    page,
  }) => {
    await openS1(page);
    await run(page, 2, 20);

    await page.getByTestId('s1-toggle').click();
    await expect(page.getByTestId('s1-toggle')).toContainText('ON');
    expect(await l3Hint(page)).toBe(true);
    await run(page, 3, 20);

    await page.keyboard.press('d');
    await expect(page.getByTestId('s1-toggle')).toContainText('OFF');
    expect(await l3Hint(page)).toBe(false);

    const r = await report(page);
    expect(r.synchronized.desynchronizedRequested).toBe(false);
    expect(r.desynchronized.desynchronizedRequested).toBe(true);
    expect(r.synchronized.strokes).toBe(2);
    expect(r.desynchronized.strokes).toBe(3);
    expect(r.includesSynthetic).toBe(true);
    expect(await page.evaluate(() => (window as unknown as S1W).__dvizhS1Harness!.errors)).toEqual(
      [],
    );
  });

  test('records the input to draw time and a clean handoff for every stroke', async ({ page }) => {
    await openS1(page);
    await run(page, 4, 30);
    const m = (await report(page)).synchronized;
    expect(m.strokes).toBe(4);
    expect(m.inputs).toBeGreaterThan(100);
    expect(m.inputToDrawMs).not.toBeNull();
    expect(m.inputToDrawMs!.n).toBeGreaterThan(100);
    expect(m.handoffs).toMatchObject({ count: 4, ok: 4, split: 0 });
    expect(m.flickerMarks).toEqual([]);
    await expect(page.getByTestId('s1-readout')).toContainText('handoffs ok/split');
  });

  test('"Flicker seen" and the F key are logged against the mode and the stroke count', async ({
    page,
  }) => {
    await openS1(page);
    await run(page, 2, 10);
    await page.getByTestId('s1-flicker').click();
    await page.keyboard.press('f');
    const r = await report(page);
    expect(r.synchronized.flickerMarks).toHaveLength(2);
    expect(r.synchronized.flickerMarks[0]).toMatchObject({
      desynchronized: false,
      afterStroke: 2,
    });
    expect(r.desynchronized.flickerMarks).toEqual([]);
  });

  test('Reset clears the numbers of both modes', async ({ page }) => {
    await openS1(page);
    await run(page, 2, 10);
    await page.getByTestId('s1-reset').click();
    const r = await report(page);
    expect(r.synchronized.strokes).toBe(0);
    expect(r.synchronized.handoffs.count).toBe(0);
    expect(r.includesSynthetic).toBe(false);
  });
});
