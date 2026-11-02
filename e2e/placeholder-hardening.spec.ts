import { expect, test } from '@playwright/test';

test.describe('apps/web placeholder hardening', () => {
  test('is local-first: every request stays on the dev origin and none fail', async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? 'http://127.0.0.1:5173').origin;
    const foreign: string[] = [];
    const failed: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:'))
        foreign.push(url);
    });
    page.on('requestfailed', (request) => failed.push(request.url()));
    page.on('response', (response) => {
      if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`);
    });

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('app-placeholder')).toBeVisible();

    expect(foreign).toEqual([]);
    expect(failed).toEqual([]);
  });

  test('mounts into #root exactly once and does not overflow the viewport', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.locator('#root')).toHaveCount(1);
    await expect(page.locator('#root > *')).toHaveCount(1);

    const overflow = await page.evaluate(() => ({
      horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      vertical: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }));
    expect(overflow.horizontal).toBeLessThanOrEqual(0);
    expect(overflow.vertical).toBeLessThanOrEqual(0);
  });

  test('still renders at the smallest window the desktop shell allows (640x480)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 480 });
    await page.goto('/');
    const heading = page.getByRole('heading', { level: 1, name: 'Dvizh Board' });
    await expect(heading).toBeInViewport({ ratio: 1 });
  });

  test('survives a reload without errors', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    await page.goto('/');
    await page.reload();
    await expect(page.getByTestId('app-placeholder')).toBeVisible();
    expect(problems).toEqual([]);
  });
});
