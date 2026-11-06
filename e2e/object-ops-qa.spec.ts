import { expect, test, type Page } from '@playwright/test';

/**
 * QA for M07c (adversarial, real app): the colour field must keep its own keys and clipboard
 * events, a chain of object operations must undo one step at a time to the exact original, and an
 * image must carry its pixels with it to another board.
 */

interface Item {
  id: string;
  type: string;
  parentId: string;
  index: string;
  x: number;
  y: number;
  props: { blob?: string };
}

interface EngineView {
  store: { query: { itemsByPage(pageId: string): Item[] } };
  session: { getState(): { selection: readonly string[]; activeTool: string } };
  board: { view: { currentPageId: string; id: string } };
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = { __dvizh?: EngineView };

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

async function newBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New board' }).click();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await page.waitForFunction(() => (window as unknown as W).__dvizh !== undefined);
}

async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await newBoard(page);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(NEXT_FRAME);
}

async function items(page: Page): Promise<Item[]> {
  return page.evaluate(() => {
    const e = (window as unknown as W).__dvizh!;
    return e.store.query.itemsByPage(e.board.view.currentPageId);
  });
}

/** Every record of the page as one comparable string. */
async function state(page: Page): Promise<string> {
  const list = await items(page);
  return JSON.stringify(list.sort((a, b) => (a.id < b.id ? -1 : 1)));
}

async function useTool(page: Page, id: string): Promise<void> {
  await page.evaluate((tool) => (window as unknown as W).__dvizh!.dispatch(`tool.${tool}`), id);
}

async function activeTool(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as W).__dvizh!.session.getState().activeTool);
}

async function selection(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as unknown as W).__dvizh!.session.getState().selection]);
}

async function makeRect(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<Item> {
  const before = new Set((await items(page)).map((i) => i.id));
  const box = (await page.getByTestId('board-canvas').boundingBox())!;
  await useTool(page, 'rect');
  await page.mouse.move(box.x + from.x, box.y + from.y);
  await page.mouse.down();
  await page.mouse.move(box.x + to.x, box.y + to.y, { steps: 8 });
  await page.mouse.up();
  await settle(page);
  await useTool(page, 'select');
  const made = (await items(page)).find((i) => !before.has(i.id));
  if (made === undefined) throw new Error('the rectangle was not made');
  return made;
}

async function setSelection(page: Page, ids: string[]): Promise<void> {
  await page.evaluate(
    (list) =>
      (
        window as unknown as { __dvizh: { session: { setSelection(i: string[]): void } } }
      ).__dvizh.session.setSelection(list),
    ids,
  );
  await settle(page);
}

test.describe('the colour field keeps its own keys', () => {
  test('typing, select-all, copy, cut and paste in the hex field never reach the board', async ({
    page,
  }) => {
    await openApp(page);
    const a = await makeRect(page, { x: 150, y: 200 }, { x: 260, y: 300 });
    const b = await makeRect(page, { x: 350, y: 200 }, { x: 460, y: 300 });
    await setSelection(page, [a.id, b.id]);
    // Put something on the internal clipboard, so a stray paste would show.
    await page.keyboard.press('Control+c');
    const before = await state(page);
    expect(await selection(page)).toEqual([a.id, b.id]);

    await page.getByTestId('selection-style-stroke-color').click();
    const hex = page.getByTestId('selection-style-stroke-color-hex');
    await hex.click();
    await hex.fill('');
    // Letters that are tool keys, and the editing chords.
    await page.keyboard.type('pergEDLH');
    await expect(hex).toHaveValue('pergEDLH');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+x');
    await expect(hex).toHaveValue('');
    await page.keyboard.press('Control+v');
    await expect(hex).toHaveValue('pergEDLH');
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Backspace');

    expect(await activeTool(page)).toBe('select');
    expect(await state(page)).toBe(before);
    expect(await selection(page)).toEqual([a.id, b.id]);
    // Delete and Backspace inside the field do not delete the selection either.
    await page.keyboard.press('Delete');
    expect(await state(page)).toBe(before);
  });
});

test.describe('a chain of operations', () => {
  test('group, duplicate, align, reorder, restyle: each Ctrl+Z undoes exactly one step', async ({
    page,
  }) => {
    await openApp(page);
    const a = await makeRect(page, { x: 100, y: 200 }, { x: 160, y: 250 });
    const b = await makeRect(page, { x: 240, y: 230 }, { x: 330, y: 320 });
    const c = await makeRect(page, { x: 450, y: 180 }, { x: 500, y: 215 });
    const states: string[] = [await state(page)];

    await setSelection(page, [a.id, b.id]);
    await page.getByTestId('selection-group').click();
    states.push(await state(page));

    await page.getByTestId('selection-duplicate').click();
    states.push(await state(page));
    const copy = (await selection(page))[0]!;

    const ids = (await items(page)).filter((i) => i.type === 'group').map((i) => i.id);
    await setSelection(page, [...ids, c.id]);
    await page.getByTestId('selection-arrange').click();
    await page.getByTestId('arrange-align.left').click();
    states.push(await state(page));
    // Send only the duplicate to the back (sending everything would change nothing).
    await setSelection(page, [copy]);
    if ((await page.getByTestId('selection-arrange-panel').count()) === 0) {
      await page.getByTestId('selection-arrange').click();
    }
    await page.getByTestId('arrange-order.back').click();
    states.push(await state(page));
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-swatch-ink.green').click();
    states.push(await state(page));

    expect(new Set(states).size).toBe(states.length); // every operation changed something
    // Undo with the real key, from the canvas.
    await page.getByTestId('board-canvas').hover();
    for (let i = states.length - 2; i >= 0; i -= 1) {
      await page.keyboard.press('Control+z');
      await settle(page);
      expect(await state(page)).toBe(states[i]);
    }
    // And redo walks forward again.
    for (let i = 1; i < states.length; i += 1) {
      await page.keyboard.press('Control+Shift+z');
      await settle(page);
      expect(await state(page)).toBe(states[i]);
    }
  });
});

test.describe('images travel', () => {
  test('a pasted image copied to another board still draws its pixels there', async ({ page }) => {
    await openApp(page);
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 48, 48);
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b!), 'image/png'),
      );
      const data = new DataTransfer();
      data.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      document.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect.poll(async () => (await items(page)).length).toBe(1);
    const firstBoard = await page.evaluate(() => (window as unknown as W).__dvizh!.board.view.id);
    const blob = (await items(page))[0]!.props.blob;
    await page.keyboard.press('Control+c');
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

    await page.getByTestId('back').click();
    await newBoard(page);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.board.view.id)).not.toBe(
      firstBoard,
    );
    await page.getByTestId('board-canvas').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(1);
    expect((await items(page))[0]!.props.blob).toBe(blob);

    const red = (): Promise<number> =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4)
          if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60) n += 1;
        return n;
      });
    await expect.poll(red).toBeGreaterThan(500);
  });
});
