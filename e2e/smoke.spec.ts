import { expect, test } from '@playwright/test';

test('apps/web shows the placeholder window without errors', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });

  await page.goto('/');

  await expect(page).toHaveTitle('Dvizh Board');
  await expect(page.getByRole('heading', { level: 1, name: 'Dvizh Board' })).toBeVisible();
  await expect(page.getByTestId('app-placeholder')).toBeVisible();
  expect(problems).toEqual([]);
});
