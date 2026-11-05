import { expect, test, type CDPSession, type Page } from '@playwright/test';

/** The slice of the engine (`window.__dvizh`) these tests read. */
interface EngineView {
  camera: { camera: { x: number; y: number; zoom: number } };
  tools: { activeId: string | null; busy: boolean };
  session: { getState(): { activeTool: string; cameras: Record<string, unknown> } };
  mounted: boolean;
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = {
  __dvizh?: EngineView;
  __dvizhEngineHarness?: { ready: true; errors: string[]; dispose(): Promise<void> };
};

interface Cam {
  x: number;
  y: number;
  zoom: number;
}

async function open(page: Page): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
}

async function camera(page: Page): Promise<Cam> {
  return page.evaluate(() => {
    const c = (window as unknown as W).__dvizh!.camera.camera;
    return { x: c.x, y: c.y, zoom: c.zoom };
  });
}

async function activeTool(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as unknown as W).__dvizh!.tools.activeId);
}

async function busy(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as W).__dvizh!.tools.busy);
}

async function errors(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as W).__dvizhEngineHarness!.errors);
}

/** The world point under a screen point, for the camera `c`. */
function worldAt(c: Cam, sx: number, sy: number): { x: number; y: number } {
  return { x: sx / c.zoom + c.x, y: sy / c.zoom + c.y };
}

/** Clicks the board, so the host has the keyboard focus. */
async function focusBoard(page: Page): Promise<void> {
  await page.mouse.click(600, 400);
}

test.describe('the board engine in a browser', () => {
  test('mounts, exposes window.__dvizh in a dev build, and reports no errors', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    await open(page);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh?.mounted)).toBe(true);
    expect(await activeTool(page)).toBe('select');
    const host = page.getByTestId('engine-host');
    expect(await host.evaluate((el) => getComputedStyle(el).touchAction)).toBe('none');
    expect(await host.locator('canvas').count()).toBeGreaterThanOrEqual(2);
    expect(await errors(page)).toEqual([]);
    expect(problems).toEqual([]);
  });

  test('the wheel pans, and Shift turns it sideways', async ({ page }) => {
    await open(page);
    await page.mouse.move(400, 300);
    const before = await camera(page);
    await page.mouse.wheel(0, 120);
    await expect
      .poll(async () => (await camera(page)).y)
      .toBeCloseTo(before.y + 120 / before.zoom, 6);
    expect((await camera(page)).x).toBe(before.x);
    expect((await camera(page)).zoom).toBe(before.zoom);

    const mid = await camera(page);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 80);
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(mid.x + 80 / mid.zoom, 6);
    expect((await camera(page)).y).toBe(mid.y);
  });

  test('Ctrl+wheel zooms about the pointer, which stays over the same world point', async ({
    page,
  }) => {
    await open(page);
    await page.mouse.move(420, 260);
    const before = await camera(page);
    const anchor = worldAt(before, 420, 260);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom);
    const after = await camera(page);
    const now = worldAt(after, 420, 260);
    expect(now.x).toBeCloseTo(anchor.x, 6);
    expect(now.y).toBeCloseTo(anchor.y, 6);

    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 400);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await camera(page)).zoom).toBeLessThan(after.zoom);
  });

  test('Space-drag and middle-drag pan with the Select tool', async ({ page }) => {
    await open(page);
    await focusBoard(page);
    const start = await camera(page);

    await page.keyboard.down('Space');
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(360, 340, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    const afterSpace = await camera(page);
    expect(afterSpace.x).toBeCloseTo(start.x - 60 / start.zoom, 6);
    expect(afterSpace.y).toBeCloseTo(start.y - 40 / start.zoom, 6);

    await page.mouse.move(500, 500);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(470, 520, { steps: 3 });
    await page.mouse.up({ button: 'middle' });
    const afterMiddle = await camera(page);
    expect(afterMiddle.x).toBeCloseTo(afterSpace.x + 30 / afterSpace.zoom, 6);
    expect(afterMiddle.y).toBeCloseTo(afterSpace.y - 20 / afterSpace.zoom, 6);
    expect(await errors(page)).toEqual([]);
  });

  test('shortcuts: H and V switch tools, Ctrl+Plus and Minus zoom, Ctrl+1 is 100%, Ctrl+0 fits', async ({
    page,
  }) => {
    await open(page);
    await focusBoard(page);
    await page.keyboard.press('h');
    await expect.poll(() => activeTool(page)).toBe('hand');
    await page.keyboard.press('v');
    await expect.poll(() => activeTool(page)).toBe('select');
    // A key with no tool must change nothing; `P` is the pen now.
    await page.keyboard.press('q');
    expect(await activeTool(page)).toBe('select');
    await page.keyboard.press('p');
    await expect.poll(() => activeTool(page)).toBe('pen');
    await page.keyboard.press('v');
    await expect.poll(() => activeTool(page)).toBe('select');

    await page.keyboard.press('Control+=');
    await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(1.25, 6);
    await page.keyboard.press('Control+-');
    await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(1, 6);
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+=');
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(1.5);
    await page.keyboard.press('Control+1');
    await expect.poll(async () => (await camera(page)).zoom).toBe(1);
    await page.mouse.wheel(0, 300);
    await expect.poll(async () => (await camera(page)).y).toBeGreaterThan(0);
    await page.keyboard.press('Control+0');
    // An empty page fits to the default view.
    await expect.poll(() => camera(page)).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  test('a shortcut and dispatch give the same result', async ({ page }) => {
    await open(page);
    await focusBoard(page);
    await page.keyboard.press('Control+=');
    await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(1.25, 6);
    const viaKey = await camera(page);
    await page.evaluate(() => (window as unknown as W).__dvizh!.dispatch('view.zoomOut'));
    await page.evaluate(() => (window as unknown as W).__dvizh!.dispatch('view.zoomIn'));
    expect(await camera(page)).toEqual(viaKey);
  });

  test('the Hand tool pans on a plain drag, and Esc stops the drag', async ({ page }) => {
    await open(page);
    await focusBoard(page);
    await page.keyboard.press('h');
    await expect.poll(() => activeTool(page)).toBe('hand');
    const start = await camera(page);
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(340, 330, { steps: 3 });
    await expect.poll(async () => (await camera(page)).x).toBeCloseTo(start.x - 40, 6);
    expect(await busy(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => busy(page)).toBe(false);
    const stopped = await camera(page);
    await page.mouse.move(400, 400, { steps: 3 });
    await page.mouse.up();
    // What was panned stays, and the rest of the drag does nothing.
    expect(await camera(page)).toEqual(stopped);
    expect(await errors(page)).toEqual([]);
  });

  test('the camera of the page is kept in the session', async ({ page }) => {
    await open(page);
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, 200);
    await expect.poll(async () => (await camera(page)).y).toBeCloseTo(200, 6);
    const saved = await page.evaluate(
      () => Object.keys((window as unknown as W).__dvizh!.session.getState().cameras).length,
    );
    expect(saved).toBe(1);
  });
});

test.describe('touch and pen', () => {
  async function touch(
    client: CDPSession,
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    points: { x: number; y: number; id: number }[],
  ): Promise<void> {
    await client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id })),
    });
  }

  test('two fingers pan and zoom', async ({ browser }) => {
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await open(page);
    const client = await context.newCDPSession(page);
    const start = await camera(page);

    await touch(client, 'touchStart', [
      { x: 500, y: 400, id: 1 },
      { x: 600, y: 400, id: 2 },
    ]);
    // Spread to twice the distance about the same centre: a pure zoom.
    await touch(client, 'touchMove', [
      { x: 450, y: 400, id: 1 },
      { x: 650, y: 400, id: 2 },
    ]);
    await touch(client, 'touchEnd', []);
    await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(start.zoom * 2, 4);
    const zoomed = await camera(page);
    const anchor = worldAt(start, 550, 400);
    const now = worldAt(zoomed, 550, 400);
    expect(now.x).toBeCloseTo(anchor.x, 4);
    expect(now.y).toBeCloseTo(anchor.y, 4);

    // Both fingers move together: a pure pan.
    await touch(client, 'touchStart', [
      { x: 500, y: 400, id: 3 },
      { x: 600, y: 400, id: 4 },
    ]);
    await touch(client, 'touchMove', [
      { x: 530, y: 440, id: 3 },
      { x: 630, y: 440, id: 4 },
    ]);
    await touch(client, 'touchEnd', []);
    await expect
      .poll(async () => (await camera(page)).x)
      .toBeCloseTo(zoomed.x - 30 / zoomed.zoom, 4);
    const panned = await camera(page);
    expect(panned.y).toBeCloseTo(zoomed.y - 40 / zoomed.zoom, 4);
    expect(panned.zoom).toBeCloseTo(zoomed.zoom, 6);
    expect(await errors(page)).toEqual([]);
    await context.close();
  });

  test('touch contacts are ignored while a pen is down', async ({ browser }) => {
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await open(page);
    const client = await context.newCDPSession(page);
    const start = await camera(page);
    // Prove the browser really reports a pen and touches, so the test cannot pass vacuously.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __kinds: string[] }).__kinds = seen;
      document
        .querySelector('[data-testid="engine-host"]')!
        .addEventListener('pointerdown', (e) => seen.push((e as PointerEvent).pointerType));
    });

    // The pen goes down on the board (the Select tool does nothing with it).
    await client.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: 200,
      y: 200,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'pen',
    });
    await touch(client, 'touchStart', [
      { x: 500, y: 400, id: 1 },
      { x: 600, y: 400, id: 2 },
    ]);
    await touch(client, 'touchMove', [
      { x: 450, y: 400, id: 1 },
      { x: 650, y: 400, id: 2 },
    ]);
    await touch(client, 'touchEnd', []);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as unknown as { __kinds: string[] }).__kinds)).toEqual(
      ['pen', 'touch', 'touch'],
    );
    expect(await camera(page)).toEqual(start);

    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: 200,
      y: 200,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'pen',
    });
    expect(await errors(page)).toEqual([]);
    await context.close();
  });
});
