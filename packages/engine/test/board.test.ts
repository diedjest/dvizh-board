import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardRecord, PageRecord } from '@dvizh/schema';
import { decodeRecords } from '@dvizh/store';
import {
  BoardLibrary,
  InvalidTitleError,
  type OpenBoardHandle,
  type OpenBoardOptions,
} from '../src/index';
import { pageId } from './fixtures';
import { MemoryRepository, type MemoryBoard } from './memory-platform';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

const OPTIONS: OpenBoardOptions = { initialPageTitle: 'Page 1' };

function setup(): { repo: MemoryRepository; library: BoardLibrary } {
  const repo = new MemoryRepository();
  return { repo, library: new BoardLibrary({ boards: repo }) };
}

async function createAndOpen(
  library: BoardLibrary,
  title = 'Algebra',
): Promise<{ handle: OpenBoardHandle; id: Awaited<ReturnType<BoardLibrary['create']>> }> {
  const id = await library.create(title);
  return { id, handle: await library.open(id, OPTIONS) };
}

describe('BoardLibrary', () => {
  it('creates, lists, renames and deletes', async () => {
    const { library } = setup();
    expect(await library.list()).toEqual([]);
    const id = await library.create('  Geometry  ');
    expect((await library.list()).map((b) => b.title)).toEqual(['Geometry']);
    await library.rename(id, 'Trigonometry');
    expect((await library.list())[0]?.title).toBe('Trigonometry');
    await library.delete(id);
    expect(await library.list()).toEqual([]);
  });

  it('rejects empty and over-long titles', async () => {
    const { library } = setup();
    await expect(library.create('   ')).rejects.toBeInstanceOf(InvalidTitleError);
    await expect(library.create('x'.repeat(201))).rejects.toBeInstanceOf(InvalidTitleError);
    const id = await library.create('ok');
    await expect(library.rename(id, '')).rejects.toBeInstanceOf(InvalidTitleError);
    expect((await library.list())[0]?.title).toBe('ok');
  });

  it('closes the session when a rename fails', async () => {
    const { repo, library } = setup();
    const id = await library.create('a');
    const board = repo.boards.get(id) as MemoryBoard;
    board.failNext.set('setMeta', 1);
    await expect(library.rename(id, 'b')).rejects.toThrow(/injected/);
    expect(board.calls.at(-1)).toBe('close');
  });

  it('gives each new board its own actor id', async () => {
    const { repo, library } = setup();
    const a = await library.create('a');
    const b = await library.create('b');
    expect(repo.boards.get(a)?.actorId).not.toBe(repo.boards.get(b)?.actorId);
    expect(repo.boards.get(a)?.schemaVersion).toBe(1);
  });

  it('closes the session when opening fails', async () => {
    const { repo, library } = setup();
    const id = await library.create('a');
    const board = repo.boards.get(id) as MemoryBoard;
    board.snapshot = new Uint8Array([0xc1]);
    board.snapshotSchemaVersion = 1;
    await expect(library.open(id, OPTIONS)).rejects.toMatchObject({ code: 'snapshot-unreadable' });
    expect(board.calls.at(-1)).toBe('close');
  });
});

describe('OpenBoard', () => {
  it('seeds a new board with a board record and a first page, and writes it at once', async () => {
    const { repo, library } = setup();
    const { id, handle } = await createAndOpen(library);
    const view = handle.board.view;
    expect(view.title).toBe('Algebra');
    expect(view.pages.map((p) => p.title)).toEqual(['Page 1']);
    expect(view.currentPageId).toBe(view.pages[0]?.id);
    expect(view.valid).toBe(true);
    expect(repo.boards.get(id)!.ops).toHaveLength(1); // Durable without waiting for the timer.
    await handle.close();
  });

  it('keeps pages and titles through close and reopen', async () => {
    const { library } = setup();
    const { id, handle } = await createAndOpen(library);
    expect(handle.board.dispatch({ type: 'page.add', title: 'Second' })).toEqual({ ok: true });
    const first = handle.board.view.pages[0]!.id;
    expect(handle.board.dispatch({ type: 'page.rename', pageId: first, title: 'Renamed' })).toEqual(
      {
        ok: true,
      },
    );
    await handle.close();

    const again = await library.open(id, OPTIONS);
    expect(again.board.view.pages.map((p) => p.title)).toEqual(['Renamed', 'Second']);
    await again.close();
  });

  it('keeps pages after a crash that follows a flush', async () => {
    const { library } = setup();
    const { id, handle } = await createAndOpen(library);
    handle.board.dispatch({ type: 'page.add', title: 'Second' });
    await handle.board.flush();
    // The process dies: no close.
    const again = await library.open(id, OPTIONS);
    expect(again.board.view.pages.map((p) => p.title)).toEqual(['Page 1', 'Second']);
  });

  it('does not seed twice: a reopened board keeps its ids', async () => {
    const { library } = setup();
    const { id, handle } = await createAndOpen(library);
    const pages = handle.board.view.pages;
    await handle.close();
    const again = await library.open(id, { initialPageTitle: 'Something else' });
    expect(again.board.view.pages).toEqual(pages);
    await again.close();
  });

  it('follows a rename made in the library', async () => {
    const { library } = setup();
    const { id, handle } = await createAndOpen(library);
    await handle.close();
    await library.rename(id, 'Calculus');
    const again = await library.open(id, OPTIONS);
    expect(again.board.view.title).toBe('Calculus');
    await again.close();
    const third = await library.open(id, OPTIONS);
    expect(third.board.view.title).toBe('Calculus');
    await third.close();
  });

  it('flushes when the page changes', async () => {
    const { repo, library } = setup();
    const { id, handle } = await createAndOpen(library);
    const board = repo.boards.get(id) as MemoryBoard;
    const before = board.callsOf('appendOps');
    handle.board.dispatch({ type: 'page.add', title: 'Second' });
    await vi.advanceTimersByTimeAsync(0);
    expect(board.callsOf('appendOps')).toBe(before + 1); // No 300 ms wait.
    const [first] = handle.board.view.pages;
    handle.board.dispatch({ type: 'page.rename', pageId: first!.id, title: 'Edited' });
    expect(board.callsOf('appendOps')).toBe(before + 1); // A rename waits for the timer.
    handle.board.dispatch({ type: 'page.select', pageId: first!.id });
    await vi.advanceTimersByTimeAsync(0);
    expect(board.callsOf('appendOps')).toBe(before + 2);
    await handle.close();
  });

  it('selecting a page changes the view but not the document', async () => {
    const { repo, library } = setup();
    const { id, handle } = await createAndOpen(library);
    handle.board.dispatch({ type: 'page.add', title: 'Second' });
    await handle.board.flush();
    const ops = repo.boards.get(id)!.ops.length;
    const [first] = handle.board.view.pages;
    expect(handle.board.dispatch({ type: 'page.select', pageId: first!.id })).toEqual({ ok: true });
    expect(handle.board.view.currentPageId).toBe(first!.id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repo.boards.get(id)!.ops).toHaveLength(ops);
    await handle.close();
  });

  it('notifies subscribers with a fresh immutable view', async () => {
    const { library } = setup();
    const { handle } = await createAndOpen(library);
    const views = [handle.board.view];
    const off = handle.board.subscribe(() => views.push(handle.board.view));
    handle.board.dispatch({ type: 'page.add', title: 'Second' });
    expect(views.length).toBeGreaterThan(1);
    const latest = views.at(-1)!;
    expect(latest.pages).toHaveLength(2);
    expect(Object.isFrozen(latest)).toBe(true);
    expect(views[0]!.pages).toHaveLength(1);
    off();
    const seen = views.length;
    handle.board.dispatch({ type: 'page.add', title: 'Third' });
    expect(views).toHaveLength(seen);
    await handle.close();
  });

  it('reports the save state in the view', async () => {
    const { library } = setup();
    const { handle } = await createAndOpen(library);
    expect(handle.board.view.save.state).toBe('saved');
    const [first] = handle.board.view.pages;
    handle.board.dispatch({ type: 'page.rename', pageId: first!.id, title: 'Edited' });
    expect(handle.board.view.save.state).toBe('dirty');
    await vi.advanceTimersByTimeAsync(300);
    expect(handle.board.view.save.state).toBe('saved');
    await handle.close();
  });

  it('refuses invalid and unknown commands without changing anything', async () => {
    const { library } = setup();
    const { handle } = await createAndOpen(library);
    const before = handle.board.view;
    expect(handle.board.dispatch({ type: 'page.add', title: '   ' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(handle.board.dispatch({ type: 'page.rename', pageId: pageId(99), title: 'x' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(handle.board.dispatch({ type: 'page.select', pageId: pageId(99) })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    const [first] = before.pages;
    expect(handle.board.dispatch({ type: 'page.rename', pageId: first!.id, title: '' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(handle.board.view.pages).toEqual(before.pages);
    await handle.close();
  });

  it('refuses commands after close', async () => {
    const { library } = setup();
    const { handle } = await createAndOpen(library);
    await handle.close();
    expect(handle.board.dispatch({ type: 'page.add', title: 'Late' })).toEqual({
      ok: false,
      reason: 'closed',
    });
    await handle.close(); // Closing twice is fine.
  });

  it('dispatch puts the new page into the page order atomically', async () => {
    const { repo, library } = setup();
    const { id, handle } = await createAndOpen(library);
    handle.board.dispatch({ type: 'page.add', title: 'Second' });
    await handle.close();
    const records = decodeRecords(repo.boards.get(id)!.snapshot!);
    const board = records.find((r) => r.typeName === 'board') as BoardRecord;
    const pages = records.filter((r) => r.typeName === 'page') as PageRecord[];
    expect(board.pageOrder).toHaveLength(2);
    expect(new Set(board.pageOrder)).toEqual(new Set(pages.map((p) => p.id)));
    expect(pages.every((p) => p.boardId === board.id)).toBe(true);
  });
});

describe('OpenBoard on a newer-schema board', () => {
  it('is read-only: shows pages, refuses edits, writes nothing', async () => {
    const { repo, library } = setup();
    const { id, handle } = await createAndOpen(library);
    await handle.close();
    const board = repo.boards.get(id) as MemoryBoard;
    board.schemaVersion = 2;
    board.snapshotSchemaVersion = 2;
    const writes = () =>
      board.calls.filter(
        (c) => c === 'appendOps' || c === 'writeSnapshot' || c.startsWith('setMeta'),
      ).length;
    const before = writes();

    const again = await library.open(id, OPTIONS);
    const view = again.board.view;
    expect(view.readOnly).toBe(true);
    expect(view.readOnlyReason).toBe('schema-too-new');
    expect(view.pages.map((p) => p.title)).toEqual(['Page 1']);
    expect(again.board.dispatch({ type: 'page.add', title: 'No' })).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(
      again.board.dispatch({ type: 'page.rename', pageId: view.pages[0]!.id, title: 'No' }),
    ).toEqual({ ok: false, reason: 'read-only' });
    // Looking around is still allowed.
    expect(again.board.dispatch({ type: 'page.select', pageId: view.pages[0]!.id })).toEqual({
      ok: true,
    });
    await again.close();
    expect(writes()).toBe(before);
  });
});
