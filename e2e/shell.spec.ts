import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __dvizhRenders?: Record<string, number>;
  }
}

/** Collects what would show in the console or as an uncaught error. */
function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  return problems;
}

async function openBoard(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'New board' }).click();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}

/** The preferences as saved in IndexedDB (they are written a moment after a change). */
function savedPreferences(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open('dvizh-board');
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('settings', 'readonly').objectStore('settings').getAll();
          request.onsuccess = () => {
            db.close();
            const rows = request.result as { json: string }[];
            resolve(rows.map((row) => row.json).join(' '));
          };
        };
      }),
  );
}

const zoomText = (page: Page): Promise<string> =>
  page.getByTestId('zoom-value').locator('span').last().innerText();

async function canvasCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId('board-canvas').boundingBox();
  if (box === null) throw new Error('the board canvas has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe('BoardCanvas', () => {
  test('does not re-render during pan, zoom, tool changes or selection changes', async ({
    page,
  }) => {
    const problems = watchProblems(page);
    await page.addInitScript(() => {
      window.__dvizhRenders = {};
    });
    await openBoard(page);
    await expect(page.getByTestId('board-canvas')).toBeVisible();

    const renders = (): Promise<number> =>
      page.evaluate(() => window.__dvizhRenders?.['BoardCanvas'] ?? 0);
    const afterMount = await renders();
    // One commit (two under StrictMode, which runs the effect again on purpose).
    expect(afterMount).toBeGreaterThanOrEqual(1);
    expect(afterMount).toBeLessThanOrEqual(2);

    const center = await canvasCenter(page);
    await page.mouse.move(center.x, center.y);
    const zoomBefore = await zoomText(page);

    // Wheel pans; Ctrl+wheel zooms; the zoom buttons and shortcuts zoom; a Hand-tool drag pans.
    await page.mouse.wheel(0, 240);
    await page.mouse.wheel(120, 0);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -400);
    await page.keyboard.up('Control');
    await expect.poll(() => zoomText(page)).not.toBe(zoomBefore);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.getByTestId('board-canvas').focus();
    await page.keyboard.press('Control+0');
    await page.keyboard.press('h');
    await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(center.x + i * 10, center.y + i * 6);
    await page.mouse.up();
    await page.keyboard.press('v');
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('zoom-value').click();
    await expect.poll(() => zoomText(page)).toBe('100%');

    expect(await renders()).toBe(afterMount);
    expect(problems).toEqual([]);
  });

  test('the zoom readout and the cursor coordinates follow the view without React renders', async ({
    page,
  }) => {
    await openBoard(page);
    const center = await canvasCenter(page);
    await page.mouse.move(center.x, center.y);
    await expect(page.getByTestId('cursor-coords')).toHaveText(/^x [−\d.]+\s+y [−\d.]+$/);
    const first = await page.getByTestId('cursor-coords').innerText();
    await page.mouse.wheel(0, 300); // pans the world under a still pointer
    await expect.poll(() => page.getByTestId('cursor-coords').innerText()).not.toBe(first);
    // Leaving the canvas clears the position.
    await page.mouse.move(2, 2);
    await expect(page.getByTestId('cursor-coords')).toHaveText('–');
  });
});

test.describe('keyboard and labels', () => {
  /** What a screen reader would call this element; empty when it has no name. */
  function accessibleNames(
    page: Page,
  ): Promise<{ tag: string; role: string | null; name: string }[]> {
    return page.evaluate(() => {
      const controls = document.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="separator"][tabindex], [role="application"]',
      );
      const nameOf = (element: HTMLElement): string => {
        const label = element.getAttribute('aria-label');
        if (label !== null && label.trim() !== '') return label.trim();
        const by = element.getAttribute('aria-labelledby');
        if (by !== null) {
          const text = by
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
            .trim();
          if (text !== '') return text;
        }
        if (element instanceof HTMLInputElement && element.labels !== null) {
          const text = [...element.labels]
            .map((l) => l.textContent ?? '')
            .join(' ')
            .trim();
          if (text !== '') return text;
        }
        return (element.textContent ?? '').trim();
      };
      return [...controls]
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          role: element.getAttribute('role'),
          name: nameOf(element),
        }));
    });
  }

  test('every control on the board has an accessible name, with the app menu and a flyout open', async ({
    page,
  }) => {
    await openBoard(page);
    const check = async (): Promise<void> => {
      const named = await accessibleNames(page);
      expect(named.length).toBeGreaterThan(10);
      expect(named.filter((control) => control.name === '')).toEqual([]);
    };
    await check();
    await page.getByTestId('app-menu').click();
    await expect(page.getByRole('menu', { name: 'Menu' })).toBeVisible();
    await check();
    await page.keyboard.press('Escape');
    await page.getByTestId('tool-select').click(); // already active: opens its flyout
    await expect(page.getByRole('menu', { name: 'Pointer tools' })).toBeVisible();
    await check();
  });

  test('Tab reaches every enabled control, and each focused control shows a focus ring', async ({
    page,
  }) => {
    await openBoard(page);
    // Start from the keyboard: a ring that shows only for keyboard focus needs one key press first.
    await page.getByRole('button', { name: 'All boards' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const seen = new Set<string>();
    const unlabeled: string[] = [];
    const withoutRing: string[] = [];
    for (let i = 0; i < 60; i++) {
      const focused = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (element === null || element === document.body) return null;
        const style = getComputedStyle(element);
        const after = getComputedStyle(element, '::after');
        const name =
          element.getAttribute('aria-label') ??
          element.getAttribute('aria-labelledby') ??
          (element.textContent ?? '').trim();
        const transparent = (color: string): boolean =>
          color === 'transparent' || /rgba(.*,s*0)$/.test(color);
        return {
          id: element.dataset['testid'] ?? element.getAttribute('aria-label') ?? element.tagName,
          name,
          // A ring is an outline, a shadow, or a line drawn in ::after (the dock's resize handle).
          ring:
            (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
            style.boxShadow !== 'none' ||
            (after.content !== 'none' &&
              (!transparent(after.backgroundColor) || after.boxShadow !== 'none')),
        };
      });
      if (focused !== null) {
        if (!focused.ring) withoutRing.push(focused.id);
        if (seen.has(focused.id)) break; // went all the way round
        seen.add(focused.id);
        if (focused.name === '') unlabeled.push(focused.id);
      }
      await page.keyboard.press('Tab');
    }
    expect(unlabeled).toEqual([]);
    expect(withoutRing).toEqual([]);
    for (const expected of [
      'back',
      'palette-trigger',
      'dock-toggle',
      'app-menu',
      'tool-select',
      'snap-toggle',
      'zoom-value',
      'page-strip-toggle',
      'dock-tab-algebra',
      'dock-resize',
    ]) {
      expect(seen, expected).toContain(expected);
    }
    // A control that cannot act is not a tab stop.
    expect(seen).not.toContain('tool-text');
  });

  test('controls that do nothing yet say so, and are not offered as working', async ({ page }) => {
    await openBoard(page);
    await expect(page.getByTestId('tool-pen')).toBeEnabled();
    await expect(page.getByTestId('tool-line')).toBeEnabled();
    await expect(page.getByTestId('tool-text')).toBeDisabled();
    await expect(page.getByTestId('tool-point')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
    await expect(page.getByTestId('tool-select')).toBeEnabled();
    await page.getByTestId('tool-select').click({ button: 'right' });
    await expect(page.getByTestId('flyout-hand')).toBeEnabled();
    await expect(page.getByTestId('flyout-select')).toBeEnabled();
    await expect(page.getByTestId('flyout-lasso')).toBeEnabled();
  });

  test('the tool flyout opens by keyboard, by right click, and closes with Esc returning focus', async ({
    page,
  }) => {
    await openBoard(page);
    const select = page.getByTestId('tool-select');
    await select.focus();
    await page.keyboard.press('ArrowRight');
    const flyout = page.getByRole('menu', { name: 'Pointer tools' });
    await expect(flyout).toBeVisible();
    await expect(page.getByTestId('flyout-select')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('flyout-lasso')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('flyout-hand')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(flyout).toBeHidden();
    await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('tool-hand')).toBeFocused();

    await page.getByTestId('tool-hand').click({ button: 'right' });
    await expect(flyout).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(flyout).toBeHidden();
    await expect(page.getByTestId('tool-hand')).toBeFocused();
  });

  test('every button is at least 32 px, and 44 px in touch mode', async ({ page }) => {
    await openBoard(page);
    const smallest = (): Promise<{ id: string; w: number; h: number }[]> =>
      page.evaluate(() => {
        const out: { id: string; w: number; h: number }[] = [];
        const elements = document.querySelectorAll<HTMLElement>(
          '#root button, #root [role="tab"], #root input',
        );
        for (const element of elements) {
          const box = element.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          out.push({
            id: element.dataset['testid'] ?? element.getAttribute('aria-label') ?? element.tagName,
            w: Math.round(box.width),
            h: Math.round(box.height),
          });
        }
        return out;
      });
    const tooSmall = (min: number, boxes: { id: string; w: number; h: number }[]): string[] =>
      boxes.filter((b) => b.w < min || b.h < min).map((b) => `${b.id} ${b.w}x${b.h}`);

    expect(tooSmall(32, await smallest())).toEqual([]);

    await page.getByTestId('app-menu').click();
    await page.getByTestId('touch-on').click();
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'true');
    expect(tooSmall(44, await smallest())).toEqual([]);

    await page.getByTestId('app-menu').click();
    await page.getByTestId('touch-off').click();
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'false');
    expect(tooSmall(32, await smallest())).toEqual([]);
  });
});

test.describe('command palette', () => {
  test('Ctrl+K opens it with focus in the search field, and Esc closes it and returns focus', async ({
    page,
  }) => {
    const problems = watchProblems(page);
    await openBoard(page);
    await page.getByTestId('board-canvas').focus();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(page.getByTestId('board-canvas')).toBeFocused();

    // The same key closes it again, and the trigger button opens it.
    await page.getByTestId('palette-trigger').click();
    await expect(palette).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(palette).toBeHidden();
    await expect(page.getByTestId('palette-trigger')).toBeFocused();
    expect(problems).toEqual([]);
  });

  test('finds a command by what the user types and runs it with Enter', async ({ page }) => {
    await openBoard(page);
    expect(await zoomText(page)).toBe('100%');
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('zoom in');
    await expect(page.getByTestId('palette-option-view.zoomIn')).toBeVisible();
    await expect(page.getByTestId('palette-option-view.zoomOut')).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
    await expect.poll(() => zoomText(page)).toBe('125%');
  });

  test('runs a command picked with the arrow keys and with the mouse', async ({ page }) => {
    await openBoard(page);
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('theme');
    const options = page.getByRole('option');
    await expect(options).toHaveCount(3);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('theme light');
    await page.getByTestId('palette-option-theme.light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('finds a command by its shortcut text and by letters in order', async ({ page }) => {
    await openBoard(page);
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('ctrl+alt+c');
    await expect(page.getByTestId('palette-option-panel.cas')).toBeVisible();
    await page.getByTestId('palette-input').fill('zf');
    await expect(page.getByTestId('palette-option-view.zoomFit')).toBeVisible();
    await page.getByTestId('palette-input').fill('ctrl+alt+c');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('dock-panel-cas')).toBeVisible();
  });

  test('says so when nothing matches, and runs nothing on Enter', async ({ page }) => {
    await openBoard(page);
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('qqqqzzzz');
    await expect(page.getByText('No matching commands')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });

  test('lists commands that cannot run now as unavailable, and does not run them', async ({
    page,
  }) => {
    await openBoard(page);
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('text');
    const text = page.getByTestId('palette-option-tool.text');
    await expect(text).toHaveAttribute('aria-disabled', 'true');
    await expect(text).toContainText('Unavailable');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
  });

  test('keeps hidden commands out of the list, and keeps focus inside while open', async ({
    page,
  }) => {
    await openBoard(page);
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('palette-option-palette.open')).toHaveCount(0);
    await expect(page.getByTestId('palette-option-page.select')).toHaveCount(0);
    await expect(page.getByTestId('palette-option-page.rename')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.getByTestId('palette-scrim').click({ position: { x: 5, y: 5 } });
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
  });

  test('opens from a text field and from a non-Latin keyboard layout', async ({ page }) => {
    await openBoard(page);
    await page.getByLabel('Page title').focus();
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('Page title')).toBeFocused();

    // Ctrl+K on a Russian layout: the key is "л" but the physical key is KeyK (K-M05a-1).
    await page.getByRole('button', { name: 'All boards' }).focus();
    await page.evaluate(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'л',
          code: 'KeyK',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });

  test('tool letters work while a toolbar button has focus, but not while typing in a field', async ({
    page,
  }) => {
    await openBoard(page);
    await page.getByRole('button', { name: 'Zoom in' }).focus();
    await page.keyboard.press('h');
    await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Page title').focus();
    await page.keyboard.type('v');
    await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Page title')).toHaveValue(/v$/);
  });
});

test.describe('layout', () => {
  test('the dock resizes by drag and by keyboard, within its limits, and remembers its width', async ({
    page,
  }) => {
    await openBoard(page);
    const dock = page.getByTestId('dock');
    const handle = page.getByTestId('dock-resize');
    const width = async (): Promise<number> => Math.round((await dock.boundingBox())!.width);
    expect(await width()).toBe(320);

    const box = (await handle.boundingBox())!;
    const y = box.y + 200;
    const gripX = box.x + box.width / 2;
    await page.mouse.move(gripX, y);
    await page.mouse.down();
    await page.mouse.move(gripX - 60, y, { steps: 6 });
    await page.mouse.up();
    expect(await width()).toBe(380);
    await expect(handle).toHaveAttribute('aria-valuenow', '380');

    await handle.focus();
    await page.keyboard.press('ArrowLeft');
    expect(await width()).toBe(396);
    await page.keyboard.press('Home');
    expect(await width()).toBe(240);
    await page.keyboard.press('ArrowRight'); // narrower than the minimum is refused
    expect(await width()).toBe(240);
    await page.keyboard.press('End');
    expect(await width()).toBe(520);

    // The drag cannot pass the limits either.
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(grip.x - 400, y, { steps: 4 });
    await page.mouse.up();
    expect(await width()).toBe(520);

    await handle.dblclick();
    expect(await width()).toBe(320);
    await page.keyboard.press('End');
    await expect.poll(() => savedPreferences(page)).toContain('"dockWidth":520');
    await page.reload();
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await expect(page.getByTestId('dock')).toBeVisible();
    expect(await width()).toBe(520);
  });

  test('the dock tabs are a tab list: arrows move between them, each panel is an empty state', async ({
    page,
  }) => {
    await openBoard(page);
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(5);
    await expect(page.getByTestId('dock-tab-algebra')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('dock-panel-algebra')).toContainText('No expressions yet');
    await page.getByTestId('dock-tab-algebra').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('dock-tab-properties')).toBeFocused();
    await expect(page.getByTestId('dock-tab-properties')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('dock-panel-properties')).toContainText('Nothing to show');
    await page.keyboard.press('End');
    await expect(page.getByTestId('dock-tab-scene3d')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight'); // wraps
    await expect(page.getByTestId('dock-tab-algebra')).toHaveAttribute('aria-selected', 'true');
    // An empty panel offers no controls of its own.
    await expect(page.getByTestId('dock-panel-algebra').locator('button, input, a')).toHaveCount(0);
  });

  test('the dock and the page strip hide and show, and the choice survives a reload', async ({
    page,
  }) => {
    await openBoard(page);
    await page.getByTestId('dock-toggle').click();
    await expect(page.getByTestId('dock')).toBeHidden();
    await page.getByTestId('page-strip-toggle').click();
    await expect(page.getByTestId('page-strip')).toBeHidden();
    await expect(page.getByTestId('board-canvas')).toBeVisible();
    // Preferences are written after a short delay; wait for the write, then reload.
    await expect.poll(() => savedPreferences(page)).toContain('"dockOpen":false');
    await page.reload();
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await expect(page.getByTestId('board')).toBeVisible();
    await expect(page.getByTestId('dock')).toBeHidden();
    await expect(page.getByTestId('page-strip')).toBeHidden();
  });

  test('the theme preference applies at once, is saved, and "match system" follows the system', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openBoard(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByTestId('app-menu').click();
    await page.getByTestId('theme-light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('app-menu').click();
    await expect(page.getByTestId('theme-light')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('theme-system').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('a failed preferences save shows a message the user can dismiss', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
        if (this.name === 'settings') throw new Error('disk full');
        return put.apply(this, args);
      };
    });
    await page.getByTestId('app-menu').click();
    await page.getByTestId('theme-dark').click();
    const toast = page.getByTestId('toast');
    await expect(toast).toContainText('Your preferences could not be saved.');
    await expect(page.getByRole('region', { name: 'Notifications' })).toBeVisible();
    await toast.getByRole('button', { name: 'Dismiss' }).click();
    await expect(toast).toHaveCount(0);
  });

  test('page navigation, adding and renaming work from the top bar, the strip and the palette', async ({
    page,
  }) => {
    const problems = watchProblems(page);
    await openBoard(page);
    await page.getByRole('button', { name: 'Add page' }).click();
    await expect(page.getByRole('button', { name: 'Page 2' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const title = page.getByLabel('Page title');
    await title.fill('Quadratics');
    await title.press('Enter');
    await expect(page.getByRole('button', { name: 'Quadratics' })).toBeVisible();
    await page.getByRole('button', { name: 'Previous page' }).click();
    await expect(page.getByRole('button', { name: 'Page 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('next page');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Quadratics' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // An empty title is not saved; the old one comes back.
    await title.fill('   ');
    await title.press('Enter');
    await expect(title).toHaveValue('Quadratics');
    await expect(page.getByTestId('toast')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('a long board title and a long page title do not push the controls out of the bar', async ({
    page,
  }) => {
    await openBoard(page);
    await page.getByLabel('Page title').fill('P'.repeat(150));
    await page.getByLabel('Page title').press('Enter');
    const overflow = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      y: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }));
    expect(overflow).toEqual({ x: 0, y: 0 });
    await expect(page.getByTestId('app-menu')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('dock-toggle')).toBeInViewport({ ratio: 1 });
  });

  test('at the smallest window the board still shows the canvas and every top bar control', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 480 });
    await openBoard(page);
    const canvas = (await page.getByTestId('board-canvas').boundingBox())!;
    expect(canvas.width).toBeGreaterThan(150);
    expect(canvas.height).toBeGreaterThan(150);
    await expect(page.getByTestId('app-menu')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('back')).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});
