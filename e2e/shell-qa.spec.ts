import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __dvizhRenders?: Record<string, number>;
  }
}

async function openBoard(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'New board' }).click();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}

/**
 * QA: the render counter must be able to fail. The dev server's copy of BoardCanvas is rewritten
 * in flight (no file changes) so that the component reads a piece of session state, as a careless
 * edit would. The counter must then move when that state changes.
 */
test.describe('render counter sensitivity', () => {
  const MUTANTS = [
    { name: 'the active tool', read: '(s) => s.activeTool', act: 'tool' },
    { name: 'the cameras', read: '(s) => s.cameras', act: 'pan' },
  ] as const;

  for (const mutant of MUTANTS) {
    test(`counts the re-renders of a BoardCanvas that reads ${mutant.name}`, async ({ page }) => {
      let patched = false;
      await page.route(/board\/BoardCanvas\.tsx/, async (route) => {
        const response = await route.fetch();
        let body = await response.text();
        const before = body;
        body = body
          .replace(
            /import \{ useEngine \} from/,
            'import { useEngine, useSession as __qaUseSession } from',
          )
          .replace(
            /const engine = useEngine\(\);/,
            `const engine = useEngine(); __qaUseSession(${mutant.read});`,
          );
        patched = body !== before && body.includes('__qaUseSession(');
        await route.fulfill({ response, body });
      });
      await page.addInitScript(() => {
        window.__dvizhRenders = {};
      });
      await openBoard(page);
      expect(patched).toBe(true);
      const renders = (): Promise<number> =>
        page.evaluate(() => window.__dvizhRenders?.['BoardCanvas'] ?? 0);
      const afterMount = await renders();
      expect(afterMount).toBeGreaterThanOrEqual(1);

      const box = (await page.getByTestId('board-canvas').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      if (mutant.act === 'tool') {
        await page.keyboard.press('h');
        await expect(page.getByTestId('tool-hand')).toHaveAttribute('aria-pressed', 'true');
      } else {
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -400);
        await page.keyboard.up('Control');
        await page.mouse.wheel(0, 300);
      }
      await expect.poll(renders).toBeGreaterThan(afterMount);
    });
  }
});

const CANDIDATES =
  'button, input, select, textarea, a[href], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="separator"][tabindex], [role="application"]';

/** Names of the enabled, visible controls that the keyboard cannot reach with Tab or the arrows. */
async function unreachableByKeyboard(page: Page): Promise<string[]> {
  // Walk the tab order once, marking every element that receives focus.
  await page.evaluate(() => {
    for (const marked of document.querySelectorAll<HTMLElement>('[data-qa-seen]')) {
      delete marked.dataset['qaSeen'];
    }
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.focus();
  });
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press('Tab');
    const done = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (element === null || element === document.body) return false;
      if (element.dataset['qaSeen'] === 'true') return true;
      element.dataset['qaSeen'] = 'true';
      return false;
    });
    if (done) break;
  }
  return page.evaluate((selector) => {
    const missing: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (element.getClientRects().length === 0) continue;
      if ((element as HTMLButtonElement).disabled) continue;
      if (element.dataset['qaSeen'] === 'true') continue;
      const role = element.getAttribute('role');
      // Roving tab index: the arrows reach these; their group has a tab stop.
      if (role === 'tab' || role?.startsWith('menuitem')) continue;
      missing.push(
        element.dataset['testid'] ?? element.getAttribute('aria-label') ?? element.tagName,
      );
    }
    return missing;
  }, CANDIDATES);
}

test.describe('keyboard reach (QA)', () => {
  test('every enabled control of the board screen is a tab stop', async ({ page }) => {
    await openBoard(page);
    expect(await unreachableByKeyboard(page)).toEqual([]);
  });

  test('the check itself notices a button taken out of the tab order', async ({ page }) => {
    await openBoard(page);
    await page
      .getByTestId('snap-toggle')
      .evaluate((element) => element.setAttribute('tabindex', '-1'));
    expect(await unreachableByKeyboard(page)).toEqual(['snap-toggle']);
  });

  test('every control is reachable with the dock closed and the page strip closed', async ({
    page,
  }) => {
    await openBoard(page);
    await page.getByTestId('dock-toggle').click();
    await expect(page.getByTestId('dock')).toBeHidden();
    await page.getByTestId('page-strip-toggle').click();
    await expect(page.getByTestId('page-strip')).toBeHidden();
    expect(await unreachableByKeyboard(page)).toEqual([]);
  });

  test('the arrows reach every item of the app menu, and Tab closes it', async ({ page }) => {
    await openBoard(page);
    await page.getByTestId('app-menu').focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Menu' });
    await expect(menu).toBeVisible();
    const count = await menu.getByRole('menuitemradio').count();
    expect(count).toBe(6);
    const focused = new Set<string>();
    for (let i = 0; i < count; i++) {
      focused.add(
        (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) ?? '',
      );
      await page.keyboard.press('ArrowDown');
    }
    expect(focused.size).toBe(count);
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();
  });

  test('Escape in a flyout closes only the flyout, and the tool does not change', async ({
    page,
  }) => {
    await openBoard(page);
    await page.getByTestId('tool-select').click({ button: 'right' });
    await page.getByTestId('flyout-hand').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('library screen (QA)', () => {
  async function labelsAndSizes(page: Page, min: number): Promise<string[]> {
    return page.evaluate(
      ({ selector, minimum }) => {
        const problems: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>(selector)) {
          if (element.getClientRects().length === 0) continue;
          const box = element.getBoundingClientRect();
          const text = (element.getAttribute('aria-label') ?? element.textContent ?? '').trim();
          const labelled =
            text !== '' ||
            ((element as HTMLInputElement).labels?.length ?? 0) > 0 ||
            element.getAttribute('aria-labelledby') !== null;
          const id = `${element.tagName.toLowerCase()} "${text}"`;
          if (!labelled) problems.push(`${id} has no name`);
          if (box.width < minimum || box.height < minimum) {
            problems.push(`${id} is ${Math.round(box.width)}x${Math.round(box.height)}`);
          }
        }
        return problems;
      },
      { selector: '#root button, #root input, #root [role="tab"]', minimum: min },
    );
  }

  test('buttons and fields are named and at least 32 px in every state of a board row', async ({
    page,
  }) => {
    await page.goto('/');
    expect(await labelsAndSizes(page, 32)).toEqual([]);
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('board-row')).toHaveCount(1);
    expect(await labelsAndSizes(page, 32)).toEqual([]);
    expect(await unreachableByKeyboard(page)).toEqual([]);

    await page.getByRole('button', { name: /^Rename/ }).click();
    await expect(page.getByRole('textbox')).toBeFocused();
    expect(await labelsAndSizes(page, 32)).toEqual([]);
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: /^Delete/ }).click();
    expect(await labelsAndSizes(page, 32)).toEqual([]);
    expect(await unreachableByKeyboard(page)).toEqual([]);
  });

  test('buttons are at least 44 px when touch mode is on', async ({ page }) => {
    await openBoard(page);
    await page.getByTestId('app-menu').click();
    await page.getByTestId('touch-on').click();
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'true');
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('board-row')).toHaveCount(1);
    expect(await labelsAndSizes(page, 44)).toEqual([]);
  });

  test('a board can be created, renamed and deleted with the keyboard alone', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('board')).toBeVisible();
    await page.getByTestId('back').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('board-row')).toHaveCount(1);
    await page.getByRole('button', { name: /^Rename/ }).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Algebra');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('board-row')).toContainText('Algebra');
    await page.getByRole('button', { name: /^Delete/ }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Delete board' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('board-row')).toHaveCount(0);
  });
});

test.describe('closing the board (QA)', () => {
  test('keys pressed while the board is being closed raise no uncaught error', async ({ page }) => {
    const uncaught: string[] = [];
    page.on('pageerror', (error) => uncaught.push(error.message));
    await openBoard(page);
    await page.getByTestId('back').click();
    for (const key of ['Control+z', 'h', 'Control+0', 'Control+k', 'Escape', 'Control+Equal']) {
      await page.keyboard.press(key);
    }
    await expect(page.getByTestId('library')).toBeVisible();
    expect(uncaught).toEqual([]);
  });
});
