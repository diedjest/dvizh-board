import { expect, test, type Page } from '@playwright/test';

/**
 * QA adversarial checks for M06b on the real engine harness: a highlighter stroke that is long
 * enough to be stored as several records (5,000 point limit) must still be one even tone, and the
 * wet layer must give the page back to normal blending after any way a stroke can end.
 */

type W = {
  __dvizh?: {
    tools: { activate(id: string): void };
    store: {
      query: { itemsByPage(pageId: string): { type: string; props?: { tool?: string } }[] };
    };
    board: { view: { currentPageId: string } };
  };
  __dvizhEngineHarness?: { ready: true; errors: string[] };
};

async function openHarness(page: Page, tool: string): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
  await page.evaluate((id) => (window as unknown as W).__dvizh!.tools.activate(id), tool);
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const YELLOW = '255,212,59';

/** The distinct opaque colors of L1 inside a rectangle, with how many pixels each has. */
async function colors(page: Page, box: { x: number; y: number; w: number; h: number }) {
  return page.evaluate((b) => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
    const k = window.devicePixelRatio;
    const data = canvas.getContext('2d')!.getImageData(b.x * k, b.y * k, b.w * k, b.h * k).data;
    const seen: Record<string, number> = {};
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}${data[i + 3] === 255 ? '' : '~'}`;
      seen[key] = (seen[key] ?? 0) + 1;
    }
    return seen;
  }, box);
}

test.describe('the highlighter, adversarial (QA M06b)', () => {
  // KNOWN DEFECT (M06b QA, P2): a stroke of more than 5,000 points is stored as several records and
  // every record is multiplied with the ones under it, so the overlap at the join (the round cap, a
  // blob as wide as the stroke) is darker than the rest. `test.fail()` keeps the gate green while
  // the defect stands and turns red the day it is fixed: then remove the `test.fail()` line.
  test('a stroke long enough to be stored in two records is still one even tone at the join', async ({
    page,
  }) => {
    test.fail();
    await openHarness(page, 'highlighter');
    // 5,300 moves along one horizontal line: more than the 5,000 point limit of one record. The
    // events are dispatched inside the page (real Playwright moves would take over a minute).
    await page.evaluate(() => {
      const target = document.querySelector('[data-layers="root"]')!;
      const fire = (type: string, x: number): void => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            pointerType: 'mouse',
            isPrimary: true,
            clientX: x,
            clientY: 340,
            button: type === 'pointermove' ? -1 : 0,
            buttons: type === 'pointerup' ? 0 : 1,
          }),
        );
      };
      fire('pointerdown', 250);
      for (let i = 1; i <= 5300; i += 1) fire('pointermove', 250 + (i / 5300) * 400);
      fire('pointerup', 650);
    });
    await page.evaluate(NEXT_FRAME);
    const records = await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      return e.store.query
        .itemsByPage(e.board.view.currentPageId)
        .filter((i) => i.type === 'stroke').length;
    });
    expect(
      records,
      'the stroke must have been split at the point limit for this test to mean anything',
    ).toBe(2);
    const found = await colors(page, { x: 200, y: 300, w: 500, h: 80 });
    // One tone everywhere, including where the second record begins.
    expect(Object.keys(found)).toEqual([YELLOW]);
  });

  test('the wet layer is back to normal blending after a stroke ends by Esc, by tool change and by up', async ({
    page,
  }) => {
    await openHarness(page, 'highlighter');
    const blend = (): Promise<string> =>
      page.evaluate(
        () =>
          getComputedStyle(document.querySelector<HTMLCanvasElement>('canvas[data-layer="L3"]')!)
            .mixBlendMode,
      );
    // Esc
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(400, 360, { steps: 10 });
    expect(await blend()).toBe('multiply');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await blend()).toBe('normal');
    // Tool change while down (keyboard P is the pen)
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(400, 360, { steps: 10 });
    expect(await blend()).toBe('multiply');
    await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('pen'));
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await blend()).toBe('normal');
    // And a pen stroke afterwards is not multiplied while it is drawn.
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(400, 360, { steps: 10 });
    expect(await blend()).toBe('normal');
    await page.mouse.up();
  });
});

test.describe('the Spike S1 page, as the owner will use it (QA M06b)', () => {
  type S1 = { __dvizhS1Harness?: { ready: true; engine: { tools: { activeId: string | null } } } };
  const active = (page: Page): Promise<string | null | undefined> =>
    page.evaluate(() => (window as unknown as S1).__dvizhS1Harness?.engine.tools.activeId);

  test('the keys the instructions name (P, I, D, F) work with the focus where the owner leaves it', async ({
    page,
  }) => {
    await page.goto('/?harness=s1');
    await page.waitForFunction(() => (window as unknown as S1).__dvizhS1Harness?.ready === true);
    expect(await active(page)).toBe('pen');
    // The owner clicks on the drawing area or draws, then presses a key.
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(340, 320, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.press('i');
    expect(await active(page), 'I selects the highlighter').toBe('highlighter');
    await page.keyboard.press('p');
    expect(await active(page), 'P selects the pen').toBe('pen');
    await page.keyboard.press('d');
    await expect(page.getByTestId('s1-toggle')).toHaveText(/ON/);
    await page.keyboard.press('f');
    await expect(page.getByTestId('s1-readout')).toContainText('flicker seen        1');
  });

  test('the flag is not touched by the page: the app default and the saved preferences stay as they were', async ({
    page,
  }) => {
    await page.goto('/?harness=s1');
    await page.waitForFunction(() => (window as unknown as S1).__dvizhS1Harness?.ready === true);
    await page.keyboard.press('d');
    await expect(page.getByTestId('s1-toggle')).toHaveText(/ON/);
    const saved = await page.evaluate(
      () =>
        new Promise<string | null>((resolve) => {
          const open = indexedDB.open('dvizh-board');
          open.onerror = () => resolve(null);
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains('settings')) return resolve(null);
            const get = db.transaction('settings').objectStore('settings').get('preferences');
            get.onsuccess = () => resolve((get.result?.json as string | undefined) ?? null);
            get.onerror = () => resolve(null);
          };
        }),
    );
    expect(saved === null || !saved.includes('lowLatencyCanvas')).toBe(true);
  });
});
