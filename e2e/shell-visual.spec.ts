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

const SHOT = { animations: 'disabled', caret: 'hide', threshold: 0.02, maxDiffPixels: 0 } as const;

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

/**
 * QA: the baselines above must be able to fail. Each case changes one design token by an amount a
 * careless edit could produce (4 px of layout, 8 levels of one chrome color), and the board
 * screen must then differ from its baseline, at the same tolerance as the real tests above.
 * `.not.toHaveScreenshot` passes only when the comparison reports a difference. The tolerance
 * itself is part of what is tested: Playwright's default (a per-pixel threshold of 0.2 and a
 * ratio of 0.2 % of the pixels) lets every case below through.
 */
const MUTATIONS: readonly { name: string; css: string }[] = [
  { name: 'spacing step +1 px', css: ':root{--dz-sp-3:9px}' },
  { name: 'radius of controls 0', css: ':root{--dz-radius-md:0px}' },
  { name: 'text size 14 px', css: ':root{--dz-fs-md:14px}' },
  { name: 'icon size 20 px', css: ':root{--dz-icon:20px}' },
  { name: 'control size 36 px', css: ':root{--dz-control:36px}' },
  { name: 'rail 4 px wider', css: ':root{--dz-rail-w:52px}' },
  { name: 'top bar 4 px taller', css: ':root{--dz-topbar-h:48px}' },
  { name: 'status bar 4 px taller', css: ':root{--dz-statusbar-h:36px}' },
  { name: 'UI font', css: ':root{--dz-font-ui:monospace}' },
];
/** Chrome colors that show on the board screen at rest. */
const COLOR_TOKENS = [
  '--dz-bg-chrome',
  '--dz-bg-raised',
  '--dz-bg-app',
  '--dz-border',
  '--dz-text',
  '--dz-text-muted',
  '--dz-accent-soft',
  '--dz-accent-on-soft',
  '--dz-success',
] as const;
for (const theme of THEMES) {
  test.describe(`sensitivity ${theme} 1280x800`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, colorScheme: theme });
    for (const { name, css } of MUTATIONS) {
      test(`the board screen differs from its baseline when: ${name}`, async ({ page }) => {
        await openBoard(page);
        await page.addStyleTag({ content: css });
        await settle(page);
        await parkPointer(page);
        await expect(page).not.toHaveScreenshot(`board-${theme}-1280x800.png`, {
          ...SHOT,
          timeout: 2000,
        });
      });
    }

    for (const token of COLOR_TOKENS) {
      test(`the board screen differs from its baseline when ${token} moves 8 levels`, async ({
        page,
      }) => {
        await openBoard(page);
        await page.evaluate((name) => {
          const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          const channels = [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16));
          // Toward the middle of the range, so the change never clips.
          const step = channels.reduce((sum, c) => sum + c, 0) / 3 > 127 ? -8 : 8;
          const moved = channels.map((c) => Math.min(255, Math.max(0, c + step)));
          const hex = moved.map((c) => c.toString(16).padStart(2, '0')).join('');
          const style = document.createElement('style');
          style.textContent = `:root[data-theme][data-theme]{${name}:#${hex}}`;
          document.head.append(style);
        }, token);
        await settle(page);
        await parkPointer(page);
        await expect(page).not.toHaveScreenshot(`board-${theme}-1280x800.png`, {
          ...SHOT,
          timeout: 2000,
        });
      });
    }
  });
}
