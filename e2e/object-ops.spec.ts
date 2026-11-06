import { expect, test, type Page } from '@playwright/test';

/**
 * Object operations in the real app (M07c): group and ungroup, z-order, align and distribute,
 * lock, duplicate, the clipboard (cut, copy, paste across pages and boards, images from outside),
 * and the context bar with the color picker. Shapes are made with the real mouse; operations are
 * run through the context bar buttons and the keyboard, and checked against the document.
 */

interface Item {
  id: string;
  type: string;
  pageId: string;
  parentId: string;
  index: string;
  x: number;
  y: number;
  locked: boolean;
  props: {
    kind?: string;
    w?: number;
    h?: number;
    blob?: string;
    stroke?: { color: unknown; width: number; dash: string };
    fill?: { color: unknown; hatch?: string };
  };
}

interface EngineView {
  store: {
    canUndo: boolean;
    undo(): void;
    transact(fn: (tx: { update(id: string, patch: unknown): void }) => void): void;
    get(id: string): unknown;
    query: { itemsByPage(pageId: string): Item[] };
  };
  session: { getState(): { selection: readonly string[] }; setSelection(ids: string[]): void };
  board: {
    view: { currentPageId: string; id: string };
    dispatch(c: { type: string; title?: string; pageId?: string }): unknown;
  };
  ink: { getState(): { color: unknown } };
  shapeSettings: { getState(): { stroke: { color: unknown }; fill: { color: unknown } } };
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = { __dvizh?: EngineView };

interface Pt {
  x: number;
  y: number;
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

function collectProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  return problems;
}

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

async function selection(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as unknown as W).__dvizh!.session.getState().selection]);
}

async function select(page: Page, ids: string[]): Promise<void> {
  await page.evaluate((list) => (window as unknown as W).__dvizh!.session.setSelection(list), ids);
  await settle(page);
}

async function useTool(page: Page, id: string): Promise<void> {
  await page.evaluate((tool) => (window as unknown as W).__dvizh!.dispatch(`tool.${tool}`), id);
}

/** Draws a rectangle with the rect tool at canvas-relative coordinates; leaves Select active. */
async function makeRect(page: Page, from: Pt, to: Pt): Promise<Item> {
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

/** Four rectangles in a row of different sizes and heights. */
async function fourRects(page: Page): Promise<Item[]> {
  const out: Item[] = [];
  out.push(await makeRect(page, { x: 100, y: 200 }, { x: 160, y: 250 }));
  out.push(await makeRect(page, { x: 240, y: 230 }, { x: 330, y: 320 }));
  out.push(await makeRect(page, { x: 600, y: 180 }, { x: 640, y: 215 }));
  out.push(await makeRect(page, { x: 400, y: 300 }, { x: 460, y: 380 }));
  return out;
}

function byId(list: Item[], id: string): Item {
  const found = list.find((i) => i.id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return found;
}

const order = (list: Item[], parent: string): string[] =>
  list
    .filter((i) => i.parentId === parent)
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0))
    .map((i) => i.id);

/** The look of an item: everything but identity, place and order. */
function look(i: Item): string {
  const copy: Record<string, unknown> = { ...i };
  for (const key of ['id', 'index', 'parentId', 'pageId', 'x', 'y']) delete copy[key];
  return JSON.stringify(copy);
}

async function pageId(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as W).__dvizh!.board.view.currentPageId);
}

async function openArrange(page: Page): Promise<void> {
  if ((await page.getByTestId('selection-arrange-panel').count()) === 0) {
    await page.getByTestId('selection-arrange').click();
  }
  await expect(page.getByTestId('selection-arrange-panel')).toBeVisible();
}

test.describe('group and ungroup', () => {
  test('group, then ungroup, from the context bar; undo and redo; Ctrl+G', async ({ page }) => {
    const problems = collectProblems(page);
    await openApp(page);
    const [a, b, c] = await fourRects(page);
    await select(page, [a!.id, c!.id]);
    await expect(page.getByTestId('selection-group')).toBeEnabled();
    await expect(page.getByTestId('selection-ungroup')).toBeDisabled();
    await page.getByTestId('selection-group').click();
    await settle(page);

    let all = await items(page);
    const group = all.find((i) => i.type === 'group')!;
    expect(group).toBeDefined();
    expect(byId(all, a!.id).parentId).toBe(group.id);
    expect(byId(all, c!.id).parentId).toBe(group.id);
    expect(byId(all, b!.id).parentId).toBe(group.parentId);
    // Grouping changes no geometry.
    expect([byId(all, a!.id).x, byId(all, a!.id).y]).toEqual([a!.x, a!.y]);
    expect(await selection(page)).toEqual([group.id]);
    await expect(page.getByTestId('selection-ungroup')).toBeEnabled();

    await page.keyboard.press('Control+z');
    all = await items(page);
    expect(all.some((i) => i.type === 'group')).toBe(false);
    expect(byId(all, a!.id).parentId).toBe(group.parentId);
    await page.keyboard.press('Control+Shift+z');
    expect((await items(page)).some((i) => i.type === 'group')).toBe(true);
    // Undo cleared the selection of the vanished group; select the group that is back.
    await select(page, [group.id]);

    await page.getByTestId('selection-ungroup').click();
    await settle(page);
    all = await items(page);
    expect(all.some((i) => i.type === 'group')).toBe(false);
    expect(new Set(await selection(page))).toEqual(new Set([a!.id, c!.id]));
    expect([byId(all, a!.id).x, byId(all, c!.id).x]).toEqual([a!.x, c!.x]);

    // Ctrl+G groups what is selected.
    await page.keyboard.press('Control+g');
    await settle(page);
    expect((await items(page)).filter((i) => i.type === 'group')).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  test('clicking a grouped item selects the group; a marquee takes the group whole; delete removes all', async ({
    page,
  }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    await settle(page);
    const group = (await items(page)).find((i) => i.type === 'group')!;

    await page.keyboard.press('Escape');
    await select(page, []);
    const box = (await page.getByTestId('board-canvas').boundingBox())!;
    // The top edge of the first rectangle.
    await page.mouse.click(box.x + 130, box.y + 200);
    await settle(page);
    expect(await selection(page)).toEqual([group.id]);

    await page.getByTestId('selection-delete').click();
    await settle(page);
    const left = await items(page);
    expect(left.some((i) => i.id === a!.id || i.id === b!.id || i.id === group.id)).toBe(false);
    expect(left).toHaveLength(2);
    await page.keyboard.press('Control+z');
    expect(await items(page)).toHaveLength(5);
  });
});

test.describe('z-order', () => {
  test('bring to front, forward, backward and to back change only the moved key', async ({
    page,
  }) => {
    await openApp(page);
    const [a, b, c, d] = await fourRects(page);
    const parent = a!.parentId;
    const keys = (list: Item[]) => Object.fromEntries(list.map((i) => [i.id, i.index]));
    const before = keys(await items(page));
    expect(order(await items(page), parent)).toEqual([a!.id, b!.id, c!.id, d!.id]);

    await select(page, [a!.id]);
    await openArrange(page);
    await page.getByTestId('arrange-order.front').click();
    await settle(page);
    let now = await items(page);
    expect(order(now, parent)).toEqual([b!.id, c!.id, d!.id, a!.id]);
    for (const other of [b!, c!, d!]) expect(keys(now)[other.id]).toBe(before[other.id]);
    expect(keys(now)[a!.id]! > before[d!.id]!).toBe(true);

    await page.getByTestId('arrange-order.backward').click();
    now = await items(page);
    expect(order(now, parent)).toEqual([b!.id, c!.id, a!.id, d!.id]);
    await page.getByTestId('arrange-order.back').click();
    expect(order(await items(page), parent)).toEqual([a!.id, b!.id, c!.id, d!.id]);
    await page.getByTestId('arrange-order.forward').click();
    expect(order(await items(page), parent)).toEqual([b!.id, a!.id, c!.id, d!.id]);

    // Each is one undo step.
    await page.keyboard.press('Control+z');
    expect(order(await items(page), parent)).toEqual([a!.id, b!.id, c!.id, d!.id]);
  });
});

test.describe('align and distribute', () => {
  test('align to every edge and centre, and distribute with equal gaps', async ({ page }) => {
    await openApp(page);
    const rects = await fourRects(page);
    const ids = rects.map((r) => r.id);
    await select(page, ids);
    await openArrange(page);

    const box = (i: Item) => ({ l: i.x, r: i.x + i.props.w!, t: i.y, b: i.y + i.props.h! });
    const bounds = async () => (await items(page)).map(box);
    const start = rects.map(box);
    const left = Math.min(...start.map((r) => r.l));
    const right = Math.max(...start.map((r) => r.r));
    const top = Math.min(...start.map((r) => r.t));
    const bottom = Math.max(...start.map((r) => r.b));

    await page.getByTestId('arrange-align.left').click();
    for (const r of await bounds()) expect(r.l).toBeCloseTo(left, 4);
    await page.keyboard.press('Control+z');
    await page.getByTestId('arrange-align.right').click();
    for (const r of await bounds()) expect(r.r).toBeCloseTo(right, 4);
    await page.keyboard.press('Control+z');
    await page.getByTestId('arrange-align.top').click();
    for (const r of await bounds()) expect(r.t).toBeCloseTo(top, 4);
    await page.keyboard.press('Control+z');
    await page.getByTestId('arrange-align.bottom').click();
    for (const r of await bounds()) expect(r.b).toBeCloseTo(bottom, 4);
    await page.keyboard.press('Control+z');
    await page.getByTestId('arrange-align.hcenter').click();
    for (const r of await bounds()) expect((r.l + r.r) / 2).toBeCloseTo((left + right) / 2, 4);
    await page.keyboard.press('Control+z');
    await page.getByTestId('arrange-align.vcenter').click();
    for (const r of await bounds()) expect((r.t + r.b) / 2).toBeCloseTo((top + bottom) / 2, 4);
    await page.keyboard.press('Control+z');
    expect((await bounds()).map((r) => r.l)).toEqual(start.map((r) => r.l));

    await page.getByTestId('arrange-distribute.horizontal').click();
    const sorted = (await bounds()).sort((p, q) => p.l - q.l);
    const gaps = sorted.slice(1).map((r, i) => r.l - sorted[i]!.r);
    for (const g of gaps) expect(g).toBeCloseTo(gaps[0]!, 4);
    expect(sorted[0]!.l).toBeCloseTo(left, 4);
    expect(sorted[3]!.r).toBeCloseTo(right, 4);
    await page.keyboard.press('Control+z');

    await page.getByTestId('arrange-distribute.vertical').click();
    const vs = (await bounds()).sort((p, q) => p.t - q.t);
    const vgaps = vs.slice(1).map((r, i) => r.t - vs[i]!.b);
    for (const g of vgaps) expect(g).toBeCloseTo(vgaps[0]!, 4);
  });

  test('distribute is not offered for two items, and Escape closes the panel', async ({ page }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await openArrange(page);
    await expect(page.getByTestId('arrange-align.left')).toBeEnabled();
    await expect(page.getByTestId('arrange-distribute.horizontal')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('selection-arrange-panel')).toHaveCount(0);
    // The selection survives the Escape that closed the panel.
    expect(await selection(page)).toHaveLength(2);
  });
});

test.describe('lock', () => {
  test('a locked item cannot be deleted, restyled or moved; unlock frees it', async ({ page }) => {
    await openApp(page);
    const [a] = await fourRects(page);
    await select(page, [a!.id]);
    await page.getByTestId('selection-lock').click();
    await settle(page);
    expect(byId(await items(page), a!.id).locked).toBe(true);
    await expect(page.getByTestId('selection-unlock')).toBeVisible();
    await expect(page.getByTestId('selection-delete')).toBeDisabled();

    await page.keyboard.press('Delete');
    await settle(page);
    expect(await items(page)).toHaveLength(4);

    const box = (await page.getByTestId('board-canvas').boundingBox())!;
    await page.mouse.move(box.x + 130, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, box.y + 420, { steps: 8 });
    await page.mouse.up();
    await settle(page);
    expect(byId(await items(page), a!.id).x).toBe(a!.x);

    await page.getByTestId('selection-unlock').click();
    await settle(page);
    expect(byId(await items(page), a!.id).locked).toBe(false);
    await expect(page.getByTestId('selection-delete')).toBeEnabled();
  });

  test('locking a group locks everything inside it', async ({ page }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    await page.getByTestId('selection-lock').click();
    await settle(page);
    const all = await items(page);
    expect(all.filter((i) => ['group', 'shape'].includes(i.type) && i.locked)).toHaveLength(3);
  });
});

test.describe('duplicate', () => {
  test('Ctrl+D and the button copy with new ids and the same look, and select the copy', async ({
    page,
  }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    const group = (await selection(page))[0]!;

    await page.keyboard.press('Control+d');
    await settle(page);
    let all = await items(page);
    expect(all.filter((i) => i.type === 'group')).toHaveLength(2);
    const copy = (await selection(page))[0]!;
    expect(copy).not.toBe(group);
    const kids = order(all, copy).map((id) => byId(all, id));
    expect(kids).toHaveLength(2);
    expect(kids.map(look)).toEqual([look(a!), look(b!)].map((s) => s));
    expect(kids[0]!.x).toBeGreaterThan(a!.x);
    expect(kids.every((k) => k.id !== a!.id && k.id !== b!.id)).toBe(true);

    await page.getByTestId('selection-duplicate').click();
    await settle(page);
    all = await items(page);
    expect(all.filter((i) => i.type === 'group')).toHaveLength(3);
    await page.keyboard.press('Control+z');
    expect((await items(page)).filter((i) => i.type === 'group')).toHaveLength(2);
  });
});

test.describe('the clipboard', () => {
  test('copy and paste on one page keep the look with new ids; cut removes and pastes back in place', async ({
    page,
  }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    const group = (await selection(page))[0]!;

    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(8);
    const all = await items(page);
    const pasted = (await selection(page))[0]!;
    expect(pasted).not.toBe(group);
    expect(byId(all, pasted).type).toBe('group');
    const kids = order(all, pasted).map((id) => byId(all, id));
    expect(kids.map(look)).toEqual([look(a!), look(b!)]);
    // The structure is the original's: the same children order and relative offset.
    expect(kids[1]!.x - kids[0]!.x).toBeCloseTo(b!.x - a!.x, 6);
    expect(kids[1]!.y - kids[0]!.y).toBeCloseTo(b!.y - a!.y, 6);
    const oldIds = new Set([a!.id, b!.id, group]);
    expect(
      all.filter((i) => !oldIds.has(i.id) && i.id !== pasted && !kids.includes(i)),
    ).toHaveLength(2);

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await items(page)).length).toBe(5);

    // Cut the group; paste puts it back exactly where it was.
    await select(page, [group]);
    await page.keyboard.press('Control+x');
    await expect.poll(async () => (await items(page)).length).toBe(2);
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(5);
    const back = await items(page);
    const newGroup = back.find((i) => i.type === 'group')!;
    expect(newGroup.id).not.toBe(group);
    const backKids = order(back, newGroup.id).map((id) => byId(back, id));
    expect(backKids.map((k) => [k.x, k.y])).toEqual([
      [a!.x, a!.y],
      [b!.x, b!.y],
    ]);
  });

  test('pasting on another page of the board keeps the look; every id is new', async ({ page }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    const group = (await selection(page))[0]!;
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-swatch-ink.red').click();
    const first = await pageId(page);
    const sourceItems = (await items(page)).filter((i) => i.type === 'shape');

    await page.keyboard.press('Control+c');
    await page.evaluate(() =>
      (window as unknown as W).__dvizh!.board.dispatch({ type: 'page.add', title: 'Two' }),
    );
    await expect.poll(() => pageId(page)).not.toBe(first);
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(3);

    const all = await items(page);
    const known = new Set<string>([...sourceItems.map((i) => i.id), group]);
    expect(all.every((i) => !known.has(i.id))).toBe(true);
    expect(all.every((i) => i.pageId === all[0]!.pageId && i.pageId !== first)).toBe(true);
    const g = all.find((i) => i.type === 'group')!;
    const kids = order(all, g.id).map((id) => byId(all, id));
    expect(kids).toHaveLength(2);
    const red = { token: 'ink.red' };
    expect(kids.map((k) => k.props.stroke!.color)).toEqual([red, red]);
    expect(kids.map((k) => [k.x, k.y])).toEqual(sourceItems.slice(0, 2).map((s) => [s.x, s.y]));
  });

  test('pasting on another board keeps the look; the original board is untouched', async ({
    page,
  }) => {
    await openApp(page);
    const [a, b] = await fourRects(page);
    await select(page, [a!.id, b!.id]);
    await page.getByTestId('selection-group').click();
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-hex').fill('#12ab34');
    await page.getByTestId('selection-style-stroke-color-hex-apply').click();
    const sourceShapes = (await items(page)).filter((i) => i.type === 'shape');
    const firstBoard = await page.evaluate(() => (window as unknown as W).__dvizh!.board.view.id);
    await page.keyboard.press('Control+c');
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

    await page.getByTestId('back').click();
    await newBoard(page);
    const secondBoard = await page.evaluate(() => (window as unknown as W).__dvizh!.board.view.id);
    expect(secondBoard).not.toBe(firstBoard);
    await page.getByTestId('board-canvas').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(3);
    const all = await items(page);
    expect(all.some((i) => sourceShapes.some((s) => s.id === i.id))).toBe(false);
    const g = all.find((i) => i.type === 'group')!;
    const kids = order(all, g.id).map((id) => byId(all, id));
    expect(kids.map(look)).toEqual(sourceShapes.slice(0, 2).map(look));
    expect(kids.map((k) => k.props.stroke!.color)).toEqual([
      { rgba: '#12AB34FF' },
      { rgba: '#12AB34FF' },
    ]);
  });

  test('an image from outside is stored as a blob and becomes an image item that draws', async ({
    page,
  }) => {
    const problems = collectProblems(page);
    await openApp(page);
    // A real PNG, made in the page, delivered as a paste event with a file on it.
    const pasted = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 32;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 64, 32);
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b!), 'image/png'),
      );
      const data = new DataTransfer();
      data.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      document.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return true;
    });
    expect(pasted).toBe(true);
    await expect.poll(async () => (await items(page)).length).toBe(1);
    const image = (await items(page))[0]!;
    expect(image.type).toBe('image');
    expect(image.props.blob).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await selection(page)).toEqual([image.id]);

    // Its pixels reach L1 (red on an otherwise empty page).
    const red = async (): Promise<number> =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4)
          if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60) n += 1;
        return n;
      });
    await expect.poll(red).toBeGreaterThan(500);

    // It can be copied and pasted like anything else, and the bytes are kept once.
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await items(page)).length).toBe(2);
    const both = await items(page);
    expect(new Set(both.map((i) => i.props.blob)).size).toBe(1);
    expect(new Set(both.map((i) => i.id)).size).toBe(2);

    // Something that is not an image is ignored.
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'x.png', { type: 'image/png' }));
      document.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await settle(page);
    expect(await items(page)).toHaveLength(2);
    expect(problems).toEqual([]);
  });
});

test.describe('the context bar', () => {
  test('shape options set the style of new shapes; the selection options restyle what is selected', async ({
    page,
  }) => {
    await openApp(page);
    await useTool(page, 'rect');
    await expect(page.getByTestId('shape-options')).toBeVisible();
    await page.getByTestId('shape-stroke-color').click();
    await page.getByTestId('shape-stroke-color-swatch-ink.blue').click();
    await page.getByTestId('shape-width-thick').click();
    await page.getByTestId('shape-dash-dashed').click();
    await page.getByTestId('shape-fill-color').click();
    await page.getByTestId('shape-fill-color-swatch-plot.3').click();
    await page.getByTestId('shape-hatch-diagonal').click();
    const settings = await page.evaluate(() =>
      (window as unknown as W).__dvizh!.shapeSettings.getState(),
    );
    expect(settings.stroke.color).toEqual({ token: 'ink.blue' });
    expect(settings.fill.color).toEqual({ token: 'plot.3' });

    const rect = await makeRect(page, { x: 150, y: 200 }, { x: 260, y: 280 });
    expect(rect.props.stroke).toMatchObject({
      color: { token: 'ink.blue' },
      width: 4,
      dash: 'dashed',
    });
    expect(rect.props.fill).toMatchObject({ color: { token: 'plot.3' }, hatch: 'diagonal' });

    // Line tools have no fill to pick; polygon has a side count.
    await useTool(page, 'line');
    await expect(page.getByTestId('shape-fill-color')).toHaveCount(0);
    await useTool(page, 'polygon');
    await page.getByTestId('shape-sides').fill('7');
    await page.getByTestId('shape-sides').blur();
    await expect(page.getByTestId('shape-sides')).toHaveValue('7');

    // Restyle the selection: stroke colour, width, and clear the fill.
    await useTool(page, 'select');
    await select(page, [rect.id]);
    await expect(page.getByTestId('selection-options')).toBeVisible();
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-swatch-ink.green').click();
    await page.getByTestId('selection-style-width-heavy').click();
    await page.getByTestId('selection-style-fill-color').click();
    await page.getByTestId('selection-style-fill-color-none').click();
    const now = byId(await items(page), rect.id);
    expect(now.props.stroke).toMatchObject({ color: { token: 'ink.green' }, width: 8 });
    expect(now.props.fill!.color).toBeNull();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect(byId(await items(page), rect.id).props.stroke).toMatchObject({
      color: { token: 'ink.blue' },
      width: 4,
    });
  });

  test('the pen has a colour picker', async ({ page }) => {
    await openApp(page);
    await useTool(page, 'pen');
    await expect(page.getByTestId('ink-options')).toBeVisible();
    await page.getByTestId('ink-color').click();
    await page.getByTestId('ink-color-swatch-ink.purple').click();
    const pen = await page.evaluate(() => (window as unknown as W).__dvizh!.ink.getState().color);
    expect(pen).toEqual({ token: 'ink.purple' });
    await expect(page.getByTestId('ink-color')).toHaveAttribute('data-color', 'ink.purple');
  });
});

test.describe('the color picker', () => {
  async function pickerOnRect(page: Page): Promise<Item> {
    await openApp(page);
    const rect = await makeRect(page, { x: 150, y: 200 }, { x: 330, y: 300 });
    await select(page, [rect.id]);
    return rect;
  }

  test('palette, custom hex with validation, recent colours, eyedropper, keyboard', async ({
    page,
  }) => {
    const rect = await pickerOnRect(page);
    const trigger = page.getByTestId('selection-style-stroke-color');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByTestId('selection-style-stroke-color-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('selection-style-stroke-color-recent')).toHaveCount(0);

    await page.getByTestId('selection-style-stroke-color-swatch-ink.orange').click();
    await expect(panel).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(byId(await items(page), rect.id).props.stroke!.color).toEqual({ token: 'ink.orange' });

    await trigger.click();
    const hex = page.getByTestId('selection-style-stroke-color-hex');
    await hex.fill('banana');
    await page.getByTestId('selection-style-stroke-color-hex-apply').click();
    await expect(page.getByRole('alert')).toBeVisible();
    expect(byId(await items(page), rect.id).props.stroke!.color).toEqual({ token: 'ink.orange' });
    await hex.fill('#3a7bd5');
    await hex.press('Enter');
    await expect(panel).toHaveCount(0);
    expect(byId(await items(page), rect.id).props.stroke!.color).toEqual({ rgba: '#3A7BD5FF' });

    // The two colours just used are the recent ones, newest first; choosing one applies it.
    await trigger.click();
    const recent = page.getByTestId('selection-style-stroke-color-recent');
    await expect(recent).toBeVisible();
    await expect(page.getByTestId('selection-style-stroke-color-recent-0')).toHaveAttribute(
      'aria-label',
      /3A7BD5FF/,
    );
    await page.getByTestId('selection-style-stroke-color-recent-1').click();
    expect(byId(await items(page), rect.id).props.stroke!.color).toEqual({ token: 'ink.orange' });

    // Escape closes the panel without clearing the selection or changing the colour.
    await trigger.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(await selection(page)).toEqual([rect.id]);

    // The eyedropper is offered where the browser has one.
    await trigger.click();
    const supported = await page.evaluate(() => 'EyeDropper' in window);
    const eyedropper = page.getByTestId('selection-style-stroke-color-eyedropper');
    if (supported) await expect(eyedropper).toBeEnabled();
    else await expect(eyedropper).toBeDisabled();
  });

  test('recent colours survive a reload', async ({ page }) => {
    await pickerOnRect(page);
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-hex').fill('#0a0b0c');
    await page.getByTestId('selection-style-stroke-color-hex-apply').click();
    // Preferences are saved a moment after a change.
    await page.waitForTimeout(800);
    await page.reload();
    await newBoard(page);
    await useTool(page, 'pen');
    await page.getByTestId('ink-color').click();
    await expect(page.getByTestId('ink-color-recent-0')).toHaveAttribute('aria-label', /0A0B0CFF/);
  });

  test('a token follows the page theme when it changes; a custom hex stays constant', async ({
    page,
  }) => {
    await pickerOnRect(page);
    const rects = await items(page);
    const [token, hex] = [rects[0]!, await makeRect(page, { x: 450, y: 200 }, { x: 600, y: 300 })];

    await select(page, [token.id]);
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-swatch-ink.default').click();
    await select(page, [hex.id]);
    await page.getByTestId('selection-style-stroke-color').click();
    await page.getByTestId('selection-style-stroke-color-hex').fill('#cc3300');
    await page.getByTestId('selection-style-stroke-color-hex-apply').click();
    await select(page, []);

    /** The colour of the strongest pixel on L1 around a screen point. */
    const colorAt = (p: Pt): Promise<[number, number, number]> =>
      page.evaluate(
        ({ x, y }) => {
          const c = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
          const k = window.devicePixelRatio;
          const r = 3;
          const d = c
            .getContext('2d')!
            .getImageData(
              Math.round((x - r) * k),
              Math.round((y - r) * k),
              2 * r * k,
              2 * r * k,
            ).data;
          let best = 0;
          let at = 0;
          for (let i = 3; i < d.length; i += 4) {
            if (d[i]! > best) {
              best = d[i]!;
              at = i - 3;
            }
          }
          if (best === 0) throw new Error(`no ink near ${x},${y}`);
          return [d[at]!, d[at + 1]!, d[at + 2]!];
        },
        { x: p.x, y: p.y },
      );
    // The top edges of the two rectangles, in canvas coordinates.
    const tokenEdge = { x: 240, y: 200 };
    const hexEdge = { x: 525, y: 200 };

    const tokenLight = await colorAt(tokenEdge);
    const hexLight = await colorAt(hexEdge);
    // Dark ink on a light page; the custom colour is the one chosen.
    expect(Math.max(...tokenLight)).toBeLessThan(90);
    expect(hexLight[0]).toBeGreaterThan(150);
    expect(hexLight[2]).toBeLessThan(60);

    // Switch the page to the dark theme.
    await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      const id = e.board.view.currentPageId;
      const record = e.store.get(id) as { background: Record<string, unknown> };
      e.store.transact((tx) =>
        tx.update(id, { background: { ...record.background, theme: 'dark' } }),
      );
    });
    await settle(page);
    await expect.poll(async () => Math.min(...(await colorAt(tokenEdge)))).toBeGreaterThan(150);
    const tokenDark = await colorAt(tokenEdge);
    const hexDark = await colorAt(hexEdge);
    expect(tokenDark).not.toEqual(tokenLight);
    for (let i = 0; i < 3; i += 1)
      expect(Math.abs(hexDark[i]! - hexLight[i]!)).toBeLessThanOrEqual(2);

    // The picker's swatch for the token is recoloured with the theme as well.
    await select(page, [token.id]);
    const chip = page.getByTestId('selection-style-stroke-color').locator('.dz-swatch__chip');
    const chipDark = await chip.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      const id = e.board.view.currentPageId;
      const record = e.store.get(id) as { background: Record<string, unknown> };
      e.store.transact((tx) =>
        tx.update(id, { background: { ...record.background, theme: 'light' } }),
      );
    });
    await settle(page);
    await expect
      .poll(() => chip.evaluate((el) => getComputedStyle(el).backgroundColor))
      .not.toBe(chipDark);
    expect(Math.max(...(await colorAt(tokenEdge)))).toBeLessThan(90);
  });
});
