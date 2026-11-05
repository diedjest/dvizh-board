import { expect, test, type Page } from '@playwright/test';

/**
 * Screenshots of the application shell in both themes at the two reference window sizes.
 * The theme comes from the system setting (the preference stays on "match system"), so this also
 * checks that the preference resolves. Baselines are per platform (`*-chromium-win32.png`).
 */
const THEMES = ['light', 'dark'] as const;
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
] as const;

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  // Two frames: layout, then the engine's first paint.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** A pointer position that is over nothing that reacts to it (no tooltip, no hover state). */
async function parkPointer(page: Page): Promise<void> {
  const size = page.viewportSize()!;
  await page.mouse.move(size.width - 60, size.height - 200);
}

async function openBoard(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'New board' }).click();
  await expect(page.getByTestId('board')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const;

for (const theme of THEMES) {
  for (const { width, height } of SIZES) {
    test.describe(`${theme} ${width}x${height}`, () => {
      test.use({ viewport: { width, height }, colorScheme: theme });

      test('the library', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByText('No boards yet')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await settle(page);
        await expect(page).toHaveScreenshot(`library-${theme}-${width}x${height}.png`, SHOT);
      });

      test('the library with a board in it', async ({ page }) => {
        await openBoard(page);
        await page.getByRole('button', { name: 'All boards' }).click();
        await expect(page.getByTestId('board-row')).toHaveCount(1);
        await settle(page);
        await parkPointer(page);
        await expect(page).toHaveScreenshot(`library-board-${theme}-${width}x${height}.png`, {
          ...SHOT,
          // The row shows when the board was updated.
          mask: [page.locator('.dz-lib__meta')],
        });
      });

      test('the board screen', async ({ page }) => {
        await openBoard(page);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await settle(page);
        await parkPointer(page);
        await expect(page).toHaveScreenshot(`board-${theme}-${width}x${height}.png`, SHOT);
      });

      test('the board screen with the command palette open', async ({ page }) => {
        await openBoard(page);
        await page.keyboard.press('Control+k');
        await expect(page.getByTestId('palette')).toBeVisible();
        await page.getByTestId('palette-input').fill('zoom');
        await settle(page);
        await parkPointer(page);
        await expect(page).toHaveScreenshot(`palette-${theme}-${width}x${height}.png`, SHOT);
      });

      test('the board screen with a tool flyout open and the side panel on another tab', async ({
        page,
      }) => {
        await openBoard(page);
        await page.getByTestId('dock-tab-cas').click();
        await page.getByTestId('tool-select').click({ button: 'right' });
        await expect(page.getByRole('menu', { name: 'Pointer tools' })).toBeVisible();
        await settle(page);
        await parkPointer(page);
        await expect(page).toHaveScreenshot(`flyout-${theme}-${width}x${height}.png`, SHOT);
      });
    });
  }
}

test.describe('touch mode', () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });

  test('the board screen with larger controls', async ({ page }) => {
    await openBoard(page);
    await page.getByTestId('app-menu').click();
    await page.getByTestId('touch-on').click();
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'true');
    await settle(page);
    await parkPointer(page);
    await expect(page).toHaveScreenshot('board-touch-light-1280x800.png', SHOT);
  });
});
