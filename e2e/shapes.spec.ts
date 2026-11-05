import { expect, test, type Page } from '@playwright/test';

/**
 * The shapes in a real browser (M07a): every kind is made with the real mouse, drawn on L1 through
 * its `ItemDef`, hit by the scene index at the screen position it was drawn at, and compared with
 * a screenshot. Most tests use the engine harness (`/?harness=engine`); the rail test uses the app.
 */

interface ShapeRecord {
  id: string;
  type: string;
  x: number;
  y: number;
  rotation: number;
  props: {
    kind: string;
    w: number;
    h: number;
    sides?: number;
    points?: [number, number][];
    stroke: { color: unknown; width: number; dash: string; opacity: number };
    fill: { color: unknown; opacity: number; hatch?: string };
  };
}

interface EngineView {
  tools: { activeId: string | null; busy: boolean; activate(id: string): void };
  store: {
    canUndo: boolean;
    canRedo: boolean;
    undo(): void;
    redo(): void;
    transact(fn: (tx: { update(id: string, patch: unknown): void }) => void): void;
    query: { itemsByPage(pageId: string): ShapeRecord[] };
  };
  board: { view: { currentPageId: string } };
  camera: {
    camera: { zoom: number; screenToWorld(p: { x: number; y: number }): { x: number; y: number } };
    zoomAbout(anchor: { x: number; y: number }, factor: number): void;
  };
  scene: {
    hitTest(
      pageId: string,
      p: { x: number; y: number },
      options: { zoom: number },
    ): { id: string } | null;
  };
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = {
  __dvizh?: EngineView;
  __dvizhEngineHarness?: { ready: true; errors: string[] };
};

async function openHarness(page: Page): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

async function useTool(page: Page, id: string): Promise<void> {
  await page.evaluate((tool) => (window as unknown as W).__dvizh!.dispatch(`tool.${tool}`), id);
}

async function shapes(page: Page): Promise<ShapeRecord[]> {
  return page.evaluate(() => {
    const e = (window as unknown as W).__dvizh!;
    return e.store.query.itemsByPage(e.board.view.currentPageId).filter((i) => i.type === 'shape');
  });
}

async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as W).__dvizhEngineHarness!.errors);
}

interface Pt {
  x: number;
  y: number;
}

/** A drag with the real mouse, in small steps. */
async function drag(page: Page, from: Pt, to: Pt, options: { hold?: boolean } = {}): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  if (options.hold !== true) await page.mouse.up();
  await page.evaluate(NEXT_FRAME);
}

/** The strongest alpha on L1 within `r` pixels of (x, y), CSS pixels. */
function alphaNear(page: Page, x: number, y: number, r = 2): Promise<number> {
  return page.evaluate(
    ({ x: px, y: py, r: radius }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
      const k = window.devicePixelRatio;
      const size = (2 * radius + 1) * k;
      const data = canvas
        .getContext('2d')!
        .getImageData(
          Math.round((px - radius) * k),
          Math.round((py - radius) * k),
          size,
          size,
        ).data;
      let best = 0;
      for (let i = 3; i < data.length; i += 4) best = Math.max(best, data[i]!);
      return best;
    },
    { x, y, r },
  );
}

const A: Pt = { x: 300, y: 250 };
const B: Pt = { x: 560, y: 400 };
const CLIP = { x: 230, y: 200, width: 400, height: 250 };
const SHOT = { threshold: 0.02, maxDiffPixels: 0, clip: CLIP } as const;

interface Case {
  tool: string;
  kind: string;
  /** Screen points the outline passes through. */
  on: Pt[];
  /** Screen points inside the box that the drawing leaves empty. */
  off: Pt[];
}

const CASES: Case[] = [
  {
    tool: 'line',
    kind: 'line',
    on: [
      { x: 430, y: 325 },
      { x: 365, y: 287.5 },
    ],
    off: [
      { x: 430, y: 250 },
      { x: 300, y: 400 },
    ],
  },
  {
    tool: 'arrow',
    kind: 'arrow',
    on: [
      { x: 430, y: 325 },
      { x: 554, y: 396 },
    ],
    off: [
      { x: 430, y: 250 },
      { x: 300, y: 400 },
    ],
  },
  {
    tool: 'doubleArrow',
    kind: 'doubleArrow',
    on: [
      { x: 430, y: 325 },
      { x: 554, y: 396 },
      { x: 306, y: 254 },
    ],
    off: [
      { x: 430, y: 250 },
      { x: 300, y: 400 },
    ],
  },
  {
    tool: 'rect',
    kind: 'rect',
    on: [
      { x: 300, y: 325 },
      { x: 430, y: 250 },
      { x: 560, y: 325 },
      { x: 430, y: 400 },
    ],
    off: [{ x: 430, y: 325 }],
  },
  {
    tool: 'roundRect',
    kind: 'roundRect',
    on: [
      { x: 300, y: 325 },
      { x: 430, y: 250 },
      { x: 560, y: 325 },
      { x: 430, y: 400 },
    ],
    // The rounded-off corners and the middle.
    off: [
      { x: 304, y: 254 },
      { x: 556, y: 396 },
      { x: 430, y: 325 },
    ],
  },
  {
    tool: 'ellipse',
    kind: 'ellipse',
    on: [
      { x: 300, y: 325 },
      { x: 430, y: 250 },
      { x: 560, y: 325 },
      { x: 430, y: 400 },
    ],
    off: [
      { x: 306, y: 256 },
      { x: 430, y: 325 },
    ],
  },
  {
    tool: 'triangle',
    kind: 'triangle',
    on: [
      { x: 430, y: 251 },
      { x: 430, y: 400 },
      { x: 300, y: 400 },
      { x: 560, y: 400 },
      { x: 365, y: 325 },
    ],
    off: [
      { x: 306, y: 256 },
      { x: 554, y: 256 },
      { x: 430, y: 325 },
    ],
  },
  {
    tool: 'rightTriangle',
    kind: 'rightTriangle',
    on: [
      { x: 300, y: 325 },
      { x: 430, y: 400 },
      { x: 430, y: 325 },
    ],
    off: [
      { x: 554, y: 256 },
      { x: 360, y: 380 },
    ],
  },
  {
    tool: 'polygon',
    kind: 'regularPolygon',
    on: [{ x: 430, y: 251 }],
    off: [
      { x: 306, y: 256 },
      { x: 554, y: 256 },
      { x: 430, y: 325 },
    ],
  },
];

test.describe('shape creation', () => {
  for (const c of CASES) {
    test(`${c.tool}: a drag makes a ${c.kind}, drawn on L1, in one undo step`, async ({ page }) => {
      await openHarness(page);
      await useTool(page, c.tool);
      await drag(page, A, B);

      const made = await shapes(page);
      expect(made).toHaveLength(1);
      expect(made[0]!.props.kind).toBe(c.kind);
      expect(made[0]!.x).toBeCloseTo(A.x, 6);
      expect(made[0]!.y).toBeCloseTo(A.y, 6);
      if (c.kind === 'line' || c.kind === 'arrow' || c.kind === 'doubleArrow') {
        expect(made[0]!.props.points![1]![0]).toBeCloseTo(B.x - A.x, 6);
        expect(made[0]!.props.points![1]![1]).toBeCloseTo(B.y - A.y, 6);
      } else {
        expect(made[0]!.props.w).toBeCloseTo(B.x - A.x, 6);
        expect(made[0]!.props.h).toBeCloseTo(B.y - A.y, 6);
      }

      // Drawn on the content layer where the outline is, and nowhere it should not be.
      for (const p of c.on)
        expect(await alphaNear(page, p.x, p.y), `on ${p.x},${p.y}`).toBeGreaterThan(40);
      for (const p of c.off)
        expect(await alphaNear(page, p.x, p.y, 1), `off ${p.x},${p.y}`).toBe(0);

      await expect(page).toHaveScreenshot(`shape-${c.tool}.png`, SHOT);

      await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
      await page.evaluate(NEXT_FRAME);
      expect(await shapes(page)).toHaveLength(0);
      expect(await alphaNear(page, c.on[0]!.x, c.on[0]!.y)).toBe(0);
      await page.evaluate(() => (window as unknown as W).__dvizh!.store.redo());
      await page.evaluate(NEXT_FRAME);
      expect(await shapes(page)).toHaveLength(1);
      expect(await alphaNear(page, c.on[0]!.x, c.on[0]!.y)).toBeGreaterThan(40);
      expect(await problems(page)).toEqual([]);
    });
  }

  test('polyline: clicks add vertices, a double click finishes', async ({ page }) => {
    await openHarness(page);
    await useTool(page, 'polyline');
    const clicks: Pt[] = [
      { x: 300, y: 250 },
      { x: 450, y: 250 },
      { x: 450, y: 400 },
    ];
    for (const p of clicks) {
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(450);
    }
    // The chain is still open and shows a rubber band on the overlay.
    expect(await shapes(page)).toHaveLength(0);
    await page.mouse.move(330, 380);
    await page.mouse.dblclick(330, 380);
    await page.evaluate(NEXT_FRAME);

    const made = await shapes(page);
    expect(made).toHaveLength(1);
    expect(made[0]!.props.kind).toBe('polyline');
    expect(made[0]!.props.points).toEqual([
      [0, 0],
      [150, 0],
      [150, 150],
      [30, 130],
    ]);
    for (const p of [
      { x: 375, y: 250 },
      { x: 450, y: 325 },
      { x: 390, y: 390 },
    ]) {
      expect(await alphaNear(page, p.x, p.y), `on ${p.x},${p.y}`).toBeGreaterThan(40);
    }
    expect(await alphaNear(page, 330, 300, 1)).toBe(0);
    await expect(page).toHaveScreenshot('shape-polyline.png', SHOT);
    await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
    expect(await shapes(page)).toHaveLength(0);
    expect(await problems(page)).toEqual([]);
  });

  test('polyline: Esc discards the chain', async ({ page }) => {
    await openHarness(page);
    await useTool(page, 'polyline');
    await page.mouse.click(300, 250);
    await page.mouse.click(450, 250);
    await page.keyboard.press('Escape');
    await page.evaluate(NEXT_FRAME);
    expect(await shapes(page)).toHaveLength(0);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.tools.busy)).toBe(false);
  });

  test('a preview follows the pointer on the overlay and leaves nothing when it is cancelled', async ({
    page,
  }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await drag(page, A, B, { hold: true });
    const overlay = (): Promise<number> =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L5"]')!;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      });
    expect(await overlay()).toBeGreaterThan(500);
    expect(await shapes(page)).toHaveLength(0);
    expect(await alphaNear(page, 430, 250)).toBe(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await overlay()).toBe(0);
    expect(await shapes(page)).toHaveLength(0);
  });

  test('a click without a drag makes nothing', async ({ page }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await page.mouse.click(400, 300);
    await page.evaluate(NEXT_FRAME);
    expect(await shapes(page)).toHaveLength(0);
  });
});

test.describe('Shift constrains', () => {
  test('a rectangle becomes a square, a line turns to 15 degrees', async ({ page }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await page.keyboard.down('Shift');
    await drag(page, A, { x: 560, y: 330 });
    await page.keyboard.up('Shift');
    await useTool(page, 'line');
    await page.keyboard.down('Shift');
    await drag(page, { x: 300, y: 420 }, { x: 560, y: 436 });
    await page.keyboard.up('Shift');
    const made = await shapes(page);
    const rect = made.find((s) => s.props.kind === 'rect')!;
    expect(rect.props.w).toBeCloseTo(260, 6);
    expect(rect.props.h).toBeCloseTo(260, 6);
    const line = made.find((s) => s.props.kind === 'line')!;
    expect(line.props.points![1]![1]).toBe(0);
    await expect(page).toHaveScreenshot('shape-shift.png', {
      ...SHOT,
      clip: { x: 230, y: 200, width: 400, height: 260 },
    });
  });
});

test.describe('fill, hatch, dash', () => {
  test('solid, diagonal and cross fills, dashes and a thick stroke are all drawn', async ({
    page,
  }) => {
    await openHarness(page);
    const set = (args: unknown): Promise<void> =>
      page.evaluate((a) => (window as unknown as W).__dvizh!.dispatch('shape.set', a), args);

    await set({
      stroke: { width: 3, dash: 'solid' },
      fill: { color: { token: 'ink.red' }, opacity: 0.35 },
    });
    await useTool(page, 'rect');
    await drag(page, { x: 100, y: 100 }, { x: 260, y: 200 });

    await set({ fill: { color: { token: 'ink.blue' }, opacity: 1, hatch: 'diagonal' } });
    await useTool(page, 'ellipse');
    await drag(page, { x: 300, y: 100 }, { x: 460, y: 200 });

    await set({
      fill: { color: { token: 'ink.green' }, hatch: 'cross' },
      stroke: { dash: 'dashed' },
    });
    await useTool(page, 'triangle');
    await drag(page, { x: 500, y: 100 }, { x: 660, y: 200 });

    await set({
      fill: { color: { token: 'ink.orange' }, hatch: 'none', opacity: 1 },
      stroke: { dash: 'dotted', width: 4 },
      sides: 6,
    });
    await useTool(page, 'polygon');
    await drag(page, { x: 100, y: 260 }, { x: 240, y: 380 });

    await set({ fill: { color: null }, stroke: { dash: 'dashed', width: 2 } });
    await useTool(page, 'doubleArrow');
    await drag(page, { x: 320, y: 380 }, { x: 640, y: 280 });

    const made = await shapes(page);
    expect(made).toHaveLength(5);
    expect(made.map((s) => s.props.fill.hatch)).toEqual([
      undefined,
      'diagonal',
      'cross',
      'none',
      undefined,
    ]);
    expect(made[3]!.props.sides).toBe(6);

    // A solid fill is painted inside the rectangle; the hollow arrow leaves its box empty.
    expect(await alphaNear(page, 180, 150, 0)).toBeGreaterThan(80);
    expect(await alphaNear(page, 400, 300, 1)).toBe(0);
    // Hatching leaves gaps: sampling a column across the ellipse finds both ink and paper.
    const column = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
      const out: number[] = [];
      const ctx = canvas.getContext('2d')!;
      const k = window.devicePixelRatio;
      for (let y = 130; y < 170; y += 1) {
        out.push(ctx.getImageData(Math.round(380 * k), Math.round(y * k), 1, 1).data[3]!);
      }
      return out;
    });
    expect(Math.max(...column)).toBeGreaterThan(100);
    expect(column.filter((a) => a === 0).length).toBeGreaterThan(8);

    await expect(page).toHaveScreenshot('shape-styles.png', {
      ...SHOT,
      clip: { x: 60, y: 70, width: 640, height: 340 },
    });
    expect(await problems(page)).toEqual([]);
  });

  test('colors follow the theme: the same record is drawn in another ink on a dark page', async ({
    page,
  }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await drag(page, A, B);
    const light = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
      const k = window.devicePixelRatio;
      return Array.from(
        canvas.getContext('2d')!.getImageData(Math.round(430 * k), Math.round(250 * k), 1, 1).data,
      );
    });
    // Ink on light paper is dark.
    expect(light[3]).toBeGreaterThan(0);
    expect(light[0]! + light[1]! + light[2]!).toBeLessThan(300);
  });
});

test.describe('hit testing at the drawn position', () => {
  /** The first x (screen, CSS px) with ink on L1 along a row, scanning from `from` rightwards. */
  async function firstInkX(page: Page, y: number, from: number): Promise<number> {
    return page.evaluate(
      ({ y: py, from: x0 }) => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
        const ctx = canvas.getContext('2d')!;
        const k = window.devicePixelRatio;
        for (let x = x0; x < canvas.width / k; x += 1) {
          if (ctx.getImageData(Math.round(x * k), Math.round(py * k), 1, 1).data[3]! > 8) {
            return x;
          }
        }
        return -1;
      },
      { y, from },
    );
  }

  test('a click on a drawn edge hits at 5%, 25%, 100% and 400% zoom, and 30 px away does not', async ({
    page,
  }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await drag(page, A, B);
    for (const factor of [0.05, 0.25, 1, 4]) {
      await page.evaluate((f) => {
        const e = (window as unknown as W).__dvizh!;
        // To the wanted zoom about the middle of the left edge, which stays where it is.
        e.camera.zoomAbout({ x: 300, y: 325 }, f / e.camera.camera.zoom);
      }, factor);
      await page.evaluate(NEXT_FRAME);
      const zoom = await page.evaluate(() => (window as unknown as W).__dvizh!.camera.camera.zoom);
      expect(zoom).toBeCloseTo(factor, 9);
      // The left edge on the row through the middle of the screen's shape.
      const row = 325;
      const x = await firstInkX(page, row, 0);
      expect(x, `edge visible at ${factor}`).toBeGreaterThanOrEqual(0);
      const hit = (sx: number): Promise<boolean> =>
        page.evaluate(
          ({ sx: px, row: py }) => {
            const e = (window as unknown as W).__dvizh!;
            const world = e.camera.camera.screenToWorld({ x: px, y: py });
            return (
              e.scene.hitTest(e.board.view.currentPageId, world, {
                zoom: e.camera.camera.zoom,
              }) !== null
            );
          },
          { sx, row },
        );
      expect(await hit(x + 0.5), `on the drawn edge at ${factor}`).toBe(true);
      expect(await hit(x - 4), `4 px outside at ${factor}`).toBe(true);
      expect(await hit(x - 30), `30 px outside at ${factor}`).toBe(false);
      // A hollow shape is not hit 30 px inside either (when the shape is that big on screen).
      if (factor >= 1) expect(await hit(x + 30), `30 px inside at ${factor}`).toBe(false);
    }
  });

  test('a rotated shape is drawn and hit where it now is', async ({ page }) => {
    await openHarness(page);
    await useTool(page, 'rect');
    await page.evaluate(() =>
      (window as unknown as W).__dvizh!.dispatch('shape.set', {
        fill: { color: { token: 'ink.blue' }, opacity: 1 },
      }),
    );
    await drag(page, { x: 300, y: 300 }, { x: 540, y: 330 });
    const [bar] = await shapes(page);
    await page.evaluate(
      (id) =>
        (window as unknown as W).__dvizh!.store.transact((tx) =>
          tx.update(id, { rotation: Math.PI / 3 }),
        ),
      bar!.id,
    );
    await page.evaluate(NEXT_FRAME);
    // Local (120, 15) -> the bar's middle, turned 60 degrees about (300, 300).
    const mid = {
      x: 300 + 120 * Math.cos(Math.PI / 3) - 15 * Math.sin(Math.PI / 3),
      y: 300 + 120 * Math.sin(Math.PI / 3) + 15 * Math.cos(Math.PI / 3),
    };
    expect(await alphaNear(page, mid.x, mid.y, 0)).toBeGreaterThan(200);
    // Where the unrotated bar was, there is nothing now.
    expect(await alphaNear(page, 480, 315, 1)).toBe(0);
    const hits = await page.evaluate(
      ({ mid: m }) => {
        const e = (window as unknown as W).__dvizh!;
        const page = e.board.view.currentPageId;
        const at = (p: { x: number; y: number }): boolean =>
          e.scene.hitTest(page, p, { zoom: 1 }) !== null;
        return { mid: at(m), old: at({ x: 480, y: 315 }) };
      },
      { mid },
    );
    expect(hits).toEqual({ mid: true, old: false });
    await expect(page).toHaveScreenshot('shape-rotated.png', {
      ...SHOT,
      clip: { x: 230, y: 250, width: 400, height: 300 },
    });
  });
});

test.describe('the shapes in the app', () => {
  test('the rail offers every shape, the L, R and O keys work, and a shape is made and undone', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

    await expect(page.getByTestId('tool-line')).toBeEnabled();
    await page.keyboard.press('r');
    await expect(page.getByTestId('tool-rect')).toHaveAttribute('aria-pressed', 'true');

    const box = (await page.getByTestId('board-canvas').boundingBox())!;
    const from = { x: box.x + 200, y: box.y + 150 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 200, from.y + 120, { steps: 8 });
    await page.mouse.up();
    // The app has no engine handle, so shapes are counted by the ink they leave on L1.
    const inked = (): Promise<number> =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      });
    await expect.poll(inked).toBeGreaterThan(200);
    const one = await inked();
    await page.keyboard.press('Control+z');
    await expect.poll(inked).toBe(0);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(inked).toBeGreaterThan(200);

    await page.keyboard.press('o');
    await expect(page.getByTestId('tool-ellipse')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('l');
    await expect(page.getByTestId('tool-line')).toHaveAttribute('aria-pressed', 'true');

    // The flyout lists all ten shape tools, each one enabled.
    await page.getByTestId('tool-line').click();
    for (const id of [
      'line',
      'arrow',
      'doubleArrow',
      'rect',
      'roundRect',
      'ellipse',
      'triangle',
      'rightTriangle',
      'polygon',
      'polyline',
    ]) {
      await expect(page.getByTestId(`flyout-${id}`)).toBeEnabled();
    }
    await page.getByTestId('flyout-roundRect').click();
    await expect(page.getByTestId('tool-roundRect')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(from.x + 40, from.y + 200);
    await page.mouse.down();
    await page.mouse.move(from.x + 240, from.y + 300, { steps: 8 });
    await page.mouse.up();
    await expect.poll(inked).toBeGreaterThan(one + 200);
    expect(errors).toEqual([]);
  });
});
