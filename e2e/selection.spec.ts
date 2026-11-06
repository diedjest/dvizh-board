import { expect, test, type Page } from '@playwright/test';

/**
 * Selection and direct manipulation in a real browser (M07b), with the real mouse and keyboard on
 * the engine harness (`/?harness=engine`). Items are made with the rect tool; the camera is at its
 * start (zoom 1), so a screen point is a world point. Resize and rotate are checked by geometry:
 * the expected record is computed here from the handle positions, not read back from the tool.
 */

interface Item {
  id: string;
  type: string;
  x: number;
  y: number;
  rotation: number;
  locked: boolean;
  props: { w: number; h: number };
}

interface EngineView {
  tools: { busy: boolean };
  store: {
    canUndo: boolean;
    undo(): void;
    transact(fn: (tx: { update(id: string, patch: unknown): void }) => void): void;
    query: { itemsByPage(pageId: string): Item[] };
  };
  session: { getState(): { selection: readonly string[] } };
  board: { view: { currentPageId: string } };
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = {
  __dvizh?: EngineView;
  __dvizhEngineHarness?: { ready: true; errors: string[] };
};

interface Pt {
  x: number;
  y: number;
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

async function openHarness(page: Page): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
}

async function useTool(page: Page, id: string): Promise<void> {
  await page.evaluate((tool) => (window as unknown as W).__dvizh!.dispatch(`tool.${tool}`), id);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(NEXT_FRAME);
}

/** All items, ordered by their start position so tests can name them. */
async function items(page: Page): Promise<Item[]> {
  const all = await page.evaluate(() => {
    const e = (window as unknown as W).__dvizh!;
    return e.store.query.itemsByPage(e.board.view.currentPageId);
  });
  return all.sort((a, b) => a.x - b.x || a.y - b.y);
}

async function selected(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as unknown as W).__dvizh!.session.getState().selection]);
}

async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as W).__dvizhEngineHarness!.errors);
}

async function drag(page: Page, from: Pt, to: Pt, options: { hold?: boolean } = {}): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  if (options.hold !== true) await page.mouse.up();
  await settle(page);
}

/** Makes a rectangle with the rect tool and leaves the Select tool active. */
async function makeRect(page: Page, from: Pt, to: Pt): Promise<void> {
  await useTool(page, 'rect');
  await drag(page, from, to);
  await useTool(page, 'select');
}

async function setRotation(page: Page, id: string, rotation: number): Promise<void> {
  await page.evaluate(
    ({ target, angle }) =>
      (window as unknown as W).__dvizh!.store.transact((tx) =>
        tx.update(target, { rotation: angle }),
      ),
    { target: id, angle: rotation },
  );
  await settle(page);
}

/** A local point of an item, in the world. */
function toWorld(item: Item, local: Pt): Pt {
  const c = Math.cos(item.rotation);
  const s = Math.sin(item.rotation);
  return { x: item.x + c * local.x - s * local.y, y: item.y + s * local.x + c * local.y };
}

const R1 = { from: { x: 200, y: 200 }, to: { x: 320, y: 280 } };
const R2 = { from: { x: 440, y: 220 }, to: { x: 560, y: 320 } };

async function twoRects(page: Page): Promise<[Item, Item]> {
  await openHarness(page);
  await makeRect(page, R1.from, R1.to);
  await makeRect(page, R2.from, R2.to);
  const [a, b] = await items(page);
  return [a!, b!];
}

test.describe('picking', () => {
  test('click, Shift-click, click on nothing, marquee and lasso', async ({ page }) => {
    const [a, b] = await twoRects(page);

    await page.mouse.click(260, 200); // the top edge of the first rectangle
    await settle(page);
    expect(await selected(page)).toEqual([a.id]);

    await page.keyboard.down('Shift');
    await page.mouse.click(500, 220); // the top edge of the second
    await page.keyboard.up('Shift');
    await settle(page);
    expect([...(await selected(page))].sort()).toEqual([a.id, b.id].sort());

    await page.keyboard.down('Shift');
    await page.mouse.click(260, 200);
    await page.keyboard.up('Shift');
    await settle(page);
    expect(await selected(page)).toEqual([b.id]);

    await page.mouse.click(700, 500);
    await settle(page);
    expect(await selected(page)).toEqual([]);

    // A marquee dragged left to right takes what it encloses.
    await drag(page, { x: 150, y: 150 }, { x: 380, y: 340 });
    expect(await selected(page)).toEqual([a.id]);
    await drag(page, { x: 150, y: 150 }, { x: 620, y: 360 });
    expect([...(await selected(page))].sort()).toEqual([a.id, b.id].sort());

    // A lasso around the second rectangle only.
    await page.mouse.click(700, 500);
    await useTool(page, 'lasso');
    await page.mouse.move(400, 180);
    await page.mouse.down();
    for (const p of [
      { x: 620, y: 180 },
      { x: 620, y: 360 },
      { x: 400, y: 360 },
      { x: 400, y: 190 },
    ]) {
      await page.mouse.move(p.x, p.y, { steps: 6 });
    }
    await page.mouse.up();
    await settle(page);
    expect(await selected(page)).toEqual([b.id]);
    expect(await problems(page)).toEqual([]);
  });
});

test.describe('moving', () => {
  test('a multi-select drag is one undo step, and Ctrl+Z restores both', async ({ page }) => {
    const [a, b] = await twoRects(page);
    await drag(page, { x: 150, y: 150 }, { x: 620, y: 360 });
    expect(await selected(page)).toHaveLength(2);

    await drag(page, { x: 260, y: 200 }, { x: 320, y: 250 });
    const [a2, b2] = await items(page);
    expect(a2!.x).toBeCloseTo(a.x + 60, 6);
    expect(a2!.y).toBeCloseTo(a.y + 50, 6);
    expect(b2!.x).toBeCloseTo(b.x + 60, 6);
    expect(b2!.y).toBeCloseTo(b.y + 50, 6);

    await page.keyboard.press('Control+z');
    await settle(page);
    const [a3, b3] = await items(page);
    expect([a3!.x, a3!.y, b3!.x, b3!.y]).toEqual([a.x, a.y, b.x, b.y]);
    // The next undo is the second rectangle's creation: the drag was exactly one step.
    expect(await items(page)).toHaveLength(2);
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await items(page)).toHaveLength(1);
    expect(await problems(page)).toEqual([]);
  });

  test('Esc in the middle of a drag restores the exact prior records', async ({ page }) => {
    const [a] = await twoRects(page);
    await drag(page, { x: 150, y: 150 }, { x: 620, y: 360 });
    const before = JSON.stringify(await items(page));

    await drag(page, { x: 260, y: 200 }, { x: 330, y: 270 }, { hold: true });
    const during = await items(page);
    expect(during[0]!.x).toBeCloseTo(a.x + 70, 6);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.tools.busy)).toBe(true);

    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle(page);
    expect(JSON.stringify(await items(page))).toBe(before);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.tools.busy)).toBe(false);

    // The cancelled drag left no undo step behind: the next one undoes the last creation.
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await items(page)).toHaveLength(1);
    expect(await problems(page)).toEqual([]);
  });
});

test.describe('resize and rotate on a rotated item', () => {
  const ROTATION = 0.5;

  async function rotatedRect(page: Page): Promise<Item> {
    await openHarness(page);
    await makeRect(page, { x: 300, y: 250 }, { x: 500, y: 350 });
    const [rect] = await items(page);
    await setRotation(page, rect!.id, ROTATION);
    await page.mouse.click(700, 600);
    // Select it by its rotated top edge.
    const [turned] = await items(page);
    const onTop = toWorld(turned!, { x: turned!.props.w / 4, y: 0 });
    await page.mouse.click(onTop.x, onTop.y);
    await settle(page);
    expect(await selected(page)).toEqual([turned!.id]);
    return turned!;
  }

  test('the east handle stretches along the item axis, the west edge stays put', async ({
    page,
  }) => {
    const rect = await rotatedRect(page);
    const handle = toWorld(rect, { x: rect.props.w, y: rect.props.h / 2 });
    const along = 37;
    const to = {
      x: handle.x + along * Math.cos(rect.rotation),
      y: handle.y + along * Math.sin(rect.rotation),
    };
    await drag(page, handle, to);
    const [after] = await items(page);
    expect(after!.rotation).toBeCloseTo(rect.rotation, 9);
    expect(after!.props.w).toBeCloseTo(rect.props.w + along, 0);
    expect(after!.props.h).toBeCloseTo(rect.props.h, 0);
    // The origin, the west edge, did not move.
    expect(after!.x).toBeCloseTo(rect.x, 0);
    expect(after!.y).toBeCloseTo(rect.y, 0);
    await page.keyboard.press('Control+z');
    await settle(page);
    const [undone] = await items(page);
    expect(undone!.props.w).toBe(rect.props.w);
    expect(undone!.x).toBe(rect.x);
    expect(await problems(page)).toEqual([]);
  });

  test('a corner drag moves one corner to the pointer and keeps the opposite one', async ({
    page,
  }) => {
    const rect = await rotatedRect(page);
    const { w, h } = rect.props;
    const corner = toWorld(rect, { x: w, y: h });
    const opposite = toWorld(rect, { x: 0, y: 0 });
    const target = { x: corner.x + 30, y: corner.y - 20 };
    await drag(page, corner, target);
    const [after] = await items(page);
    expect(after!.rotation).toBeCloseTo(rect.rotation, 9);
    // The pointer ended on the new corner, and the opposite corner stayed.
    const newCorner = toWorld(after!, { x: after!.props.w, y: after!.props.h });
    const keep = toWorld(after!, { x: 0, y: 0 });
    expect(newCorner.x).toBeCloseTo(target.x, 0);
    expect(newCorner.y).toBeCloseTo(target.y, 0);
    expect(keep.x).toBeCloseTo(opposite.x, 0);
    expect(keep.y).toBeCloseTo(opposite.y, 0);
    expect(await problems(page)).toEqual([]);
  });

  test('the rotate handle turns the item about its centre by the pointer angle', async ({
    page,
  }) => {
    const rect = await rotatedRect(page);
    const { w, h } = rect.props;
    const centre = toWorld(rect, { x: w / 2, y: h / 2 });
    const grip = toWorld(rect, { x: w / 2, y: -24 });
    const v = { x: grip.x - centre.x, y: grip.y - centre.y };
    // A quarter turn clockwise on screen (y down): the vector (x, y) becomes (-y, x).
    const target = { x: centre.x - v.y, y: centre.y + v.x };
    await drag(page, grip, target);
    const [after] = await items(page);
    let turned = after!.rotation - rect.rotation;
    turned = Math.atan2(Math.sin(turned), Math.cos(turned));
    expect(Math.abs(turned - Math.PI / 2)).toBeLessThan(0.02);
    const centreAfter = toWorld(after!, { x: w / 2, y: h / 2 });
    expect(centreAfter.x).toBeCloseTo(centre.x, 0);
    expect(centreAfter.y).toBeCloseTo(centre.y, 0);
    expect(after!.props.w).toBe(w);
    expect(after!.props.h).toBe(h);
    expect(await problems(page)).toEqual([]);
  });

  test('a selected, rotated rectangle is drawn with handles on the overlay', async ({ page }) => {
    await rotatedRect(page);
    await expect(page).toHaveScreenshot('selection-rotated-handles.png', {
      threshold: 0.02,
      maxDiffPixels: 0,
      clip: { x: 230, y: 180, width: 360, height: 260 },
    });
  });
});

test.describe('locked items', () => {
  test('cannot be moved or deleted, but can be unlocked', async ({ page }) => {
    const [a] = await twoRects(page);
    await page.mouse.click(230, 200);
    await settle(page);
    expect(await selected(page)).toEqual([a.id]);
    await page.evaluate(() => (window as unknown as W).__dvizh!.dispatch('selection.lock'));
    await settle(page);
    expect((await items(page))[0]!.locked).toBe(true);

    await drag(page, { x: 230, y: 200 }, { x: 330, y: 300 });
    expect((await items(page))[0]!.x).toBe(a.x);
    expect((await items(page))[0]!.y).toBe(a.y);

    await page.keyboard.press('Delete');
    await settle(page);
    expect(await items(page)).toHaveLength(2);

    await page.evaluate(() => (window as unknown as W).__dvizh!.dispatch('selection.unlock'));
    await settle(page);
    expect((await items(page))[0]!.locked).toBe(false);
    await drag(page, { x: 230, y: 200 }, { x: 330, y: 300 });
    expect((await items(page))[0]!.x).toBeCloseTo(a.x + 100, 6);
    expect((await items(page))[0]!.y).toBeCloseTo(a.y + 100, 6);

    await page.keyboard.press('Delete');
    await settle(page);
    expect(await items(page)).toHaveLength(1);
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await items(page)).toHaveLength(2);
    expect(await problems(page)).toEqual([]);
  });
});
