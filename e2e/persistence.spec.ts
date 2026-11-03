import { expect, test, type Page } from '@playwright/test';

/** Runs `fn` against the raw IndexedDB the web adapter writes to. */
async function readOpCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('dvizh-board');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('oplog', 'readonly').objectStore('oplog').count();
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );
}

async function createBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New board' }).click();
  await expect(page.getByTestId('board')).toBeVisible();
}

async function waitSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}

test.describe('create, edit, close, reopen (web)', () => {
  test('a new board is a complete board and keeps its edits through close and reopen', async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });

    await page.goto('/');
    await expect(page.getByText('No boards yet')).toBeVisible();
    await createBoard(page);
    await expect(page.getByTestId('board-title')).toHaveText('Untitled board');
    await expect(page.getByRole('button', { name: 'Page 1' })).toBeVisible();

    await page.getByRole('button', { name: 'Add page' }).click();
    await expect(page.getByRole('button', { name: 'Page 2' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const title = page.getByLabel('Page title');
    await title.fill('Quadratics');
    await title.press('Enter');
    await expect(page.getByRole('button', { name: 'Quadratics' })).toBeVisible();
    await waitSaved(page);

    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('library')).toBeVisible();
    await expect(page.getByTestId('board-row')).toHaveCount(1);

    await page.getByRole('button', { name: 'Open: Untitled board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Page 1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Quadratics' })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('survives a full page reload', async ({ page }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'Add page' }).click();
    await page.getByLabel('Page title').fill('After reload');
    await page.getByLabel('Page title').press('Enter');
    await waitSaved(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('library')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Open: Untitled board' }).click();
    await expect(page.getByRole('button', { name: 'After reload' })).toBeVisible();
  });

  test('a board closed by reloading the page right after an edit keeps the flushed edit', async ({
    page,
  }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'Add page' }).click();
    await expect(page.getByRole('button', { name: 'Page 2' })).toBeVisible();
    // Adding a page flushes at once (page switch), so it must be durable without waiting 300 ms.
    await expect.poll(() => readOpCount(page)).toBeGreaterThanOrEqual(2);
    await page.reload();
    await page.getByRole('button', { name: 'Open: Untitled board' }).click();
    await expect(page.getByRole('button', { name: 'Page 2' })).toBeVisible();
  });

  test('writes a closing snapshot and replays nothing on the next open', async ({ page }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'Add page' }).click();
    await waitSaved(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('library')).toBeVisible();
    const state = await page.evaluate(
      () =>
        new Promise<{ snapshotOpSeq: number; lastSeq: number; hasSnapshot: boolean }>(
          (resolve, reject) => {
            const open = indexedDB.open('dvizh-board');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const tx = db.transaction(['boards', 'snapshots'], 'readonly');
              const boards = tx.objectStore('boards').getAll();
              const snapshots = tx.objectStore('snapshots').count();
              tx.oncomplete = () => {
                db.close();
                const [row] = boards.result as { snapshotOpSeq: number; lastSeq: number }[];
                resolve({
                  snapshotOpSeq: row!.snapshotOpSeq,
                  lastSeq: row!.lastSeq,
                  hasSnapshot: snapshots.result === 1,
                });
              };
            };
          },
        ),
    );
    expect(state.hasSnapshot).toBe(true);
    expect(state.snapshotOpSeq).toBe(state.lastSeq);
    expect(state.lastSeq).toBeGreaterThan(0);
  });
});

test.describe('library (web)', () => {
  test('lists, renames, and deletes boards', async ({ page }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await createBoard(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('board-row')).toHaveCount(2);

    // Rename the first row.
    await page
      .getByRole('button', { name: /^Rename: / })
      .first()
      .click();
    const input = page.getByLabel('Board title');
    await input.fill('Calculus');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Calculus')).toBeVisible();

    // The new title is what the board shows when opened, and survives a reload.
    await page.reload();
    await page.getByRole('button', { name: 'Open: Calculus' }).click();
    await expect(page.getByTestId('board-title')).toHaveText('Calculus');
    await page.getByRole('button', { name: 'All boards' }).click();

    // Deleting asks first; cancelling keeps the board.
    await page.getByRole('button', { name: 'Delete: Calculus' }).click();
    await expect(page.getByText('Delete “Calculus”? This cannot be undone.')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('board-row')).toHaveCount(2);

    await page.getByRole('button', { name: 'Delete: Calculus' }).click();
    await page.getByRole('button', { name: 'Delete board' }).click();
    await expect(page.getByTestId('board-row')).toHaveCount(1);
    await expect(page.getByText('Calculus')).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('board-row')).toHaveCount(1);
  });

  test('refuses an empty title', async ({ page }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await page.getByRole('button', { name: /^Rename: / }).click();
    await page.getByLabel('Board title').fill('   ');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toHaveText('A title needs 1 to 200 characters.');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Untitled board')).toBeVisible();
  });

  test('a board open in one tab cannot be opened in another', async ({ page, context }) => {
    await page.goto('/');
    await createBoard(page);
    await waitSaved(page);

    const other = await context.newPage();
    await other.goto('/');
    await other.getByRole('button', { name: 'Open: Untitled board' }).click();
    await expect(other.getByRole('alert')).toHaveText('This board is open in another window.');
    await expect(other.getByTestId('library')).toBeVisible();
  });
});

test.describe('newer schema (web)', () => {
  test('opens read-only with a message and changes nothing', async ({ page }) => {
    await page.goto('/');
    await createBoard(page);
    await page.getByRole('button', { name: 'Add page' }).click();
    await waitSaved(page);
    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('library')).toBeVisible();

    // Make the file look as if a newer build had written it.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('dvizh-board');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction(['boards', 'snapshots'], 'readwrite');
            const boards = tx.objectStore('boards');
            const all = boards.getAll();
            all.onsuccess = () => {
              for (const row of all.result) {
                boards.put({ ...row, schemaVersion: 99, snapshotSchemaVersion: 99 });
              }
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    const before = await readOpCount(page);

    await page.reload();
    await page.getByRole('button', { name: 'Open: Untitled board' }).click();
    await expect(page.getByTestId('read-only-notice')).toContainText('newer version');
    await expect(page.getByRole('button', { name: 'Page 2' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add page' })).toBeDisabled();
    await expect(page.getByLabel('Page title')).toBeDisabled();
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'read-only');

    await page.getByRole('button', { name: 'All boards' }).click();
    await expect(page.getByTestId('library')).toBeVisible();
    expect(await readOpCount(page)).toBe(before);
  });
});
