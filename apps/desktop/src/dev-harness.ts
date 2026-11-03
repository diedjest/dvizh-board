/**
 * Development-only jobs that run inside the real desktop app so scripts can measure it:
 * Spike S4 (raw IPC throughput) and the kill-loop (crash recovery, ARCHITECTURE.md 1.4).
 *
 * `main.tsx` imports this behind `import.meta.env.DEV`, so production bundles never contain it.
 * A job runs only when the saved preferences hold a `devHarness` object, which the scripts in
 * `scripts/` write into a throwaway data directory before launching the app. A normal launch has
 * no such key and nothing happens.
 *
 * Results go to the native log through the debug-only `dev_report` command, one line each, with
 * the `[smoke]` prefix the shell adds. These are diagnostics for developers, not user-facing text,
 * so they bypass `t()`.
 */
import { BoardLibrary } from '@dvizh/engine';
import type { BoardId, Platform } from '@dvizh/platform';
import { createTauriPlatform } from '@dvizh/platform-tauri';
import { invoke } from '@tauri-apps/api/core';

type Job =
  | { readonly role: 's4'; readonly sizeMb: number; readonly repeat: number }
  | {
      readonly role: 'edit';
      readonly run: number;
      readonly intervalMs: number;
      readonly compactAfterOps: number;
    }
  | { readonly role: 'verify' }
  | { readonly role: 'roundtrip' };

function report(line: string): Promise<void> {
  return invoke('dev_report', { line });
}

function isJob(value: unknown): value is Job {
  if (typeof value !== 'object' || value === null) return false;
  const role = (value as { role?: unknown }).role;
  return role === 's4' || role === 'edit' || role === 'verify' || role === 'roundtrip';
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Spike S4: a snapshot of `sizeMb` MiB goes in with `writeSnapshot` and comes out with `loadState`. */
async function runS4(platform: Platform, job: Extract<Job, { role: 's4' }>): Promise<void> {
  const size = job.sizeMb * 1024 * 1024;
  const data = new Uint8Array(size);
  // Incompressible-looking and unique per position, so nothing can be cached or truncated unseen.
  for (let offset = 0; offset < size; offset += 65536) {
    crypto.getRandomValues(data.subarray(offset, Math.min(offset + 65536, size)));
  }
  const expected = await sha256Hex(data);
  const id = await platform.boards.create({ title: 'S4', schemaVersion: 1 });
  const session = await platform.boards.open(id);
  // The longest gap between two 10 ms timer ticks shows how long the page was blocked.
  let lastTick = performance.now();
  let maxGap = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - lastTick);
    lastTick = now;
  }, 10);
  try {
    for (let round = 1; round <= job.repeat; round += 1) {
      maxGap = 0;
      lastTick = performance.now();
      const up0 = performance.now();
      await session.writeSnapshot(0, data);
      const up = performance.now() - up0;
      const upGap = maxGap;
      maxGap = 0;
      lastTick = performance.now();
      const down0 = performance.now();
      const state = await session.loadState();
      const down = performance.now() - down0;
      const downGap = maxGap;
      const intact =
        state.snapshot !== null &&
        state.snapshot.length === size &&
        (await sha256Hex(state.snapshot)) === expected;
      const mb = size / (1024 * 1024);
      await report(
        `S4 round=${round} sizeMb=${mb} upMs=${up.toFixed(0)} upMBps=${(mb / (up / 1000)).toFixed(1)} ` +
          `downMs=${down.toFixed(0)} downMBps=${(mb / (down / 1000)).toFixed(1)} ` +
          `upBlockedMs=${upGap.toFixed(0)} downBlockedMs=${downGap.toFixed(0)} intact=${intact}`,
      );
    }
  } finally {
    clearInterval(ticker);
    await session.close();
    await platform.boards.delete(id);
  }
  await report('S4-DONE');
}

/** Edits one board forever, a page rename every `intervalMs`, until the script kills the process. */
async function runEdit(platform: Platform, job: Extract<Job, { role: 'edit' }>): Promise<void> {
  const library = new BoardLibrary(platform);
  const id = await library.create(`kill-loop ${job.run}`);
  const handle = await library.open(id, {
    initialPageTitle: 'Page 1',
    compactAfterOps: job.compactAfterOps,
  });
  const page = handle.board.view.pages[0];
  if (page === undefined) throw new Error('the new board has no page');
  await report(`READY id=${id}`);

  let n = 0;
  let last = performance.now();
  let maxGap = 0;
  const tick = (): void => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    n += 1;
    const wall = Date.now();
    handle.board.dispatch({ type: 'page.rename', pageId: page.id, title: `n=${n};t=${wall}` });
    // A rare structural change, so the log holds more than one kind of op.
    if (n % 150 === 0) handle.board.dispatch({ type: 'page.add', title: `extra ${n}` });
    if (n % 25 === 0) void report(`EDIT n=${n} t=${wall} maxGapMs=${maxGap.toFixed(0)}`);
    setTimeout(tick, job.intervalMs);
  };
  tick();
}

/** Opens every board in the library and reports what each one recovered to. */
async function runVerify(platform: Platform): Promise<void> {
  const library = new BoardLibrary(platform);
  const boards = await library.list();
  let opened = 0;
  for (const summary of boards) {
    const id: BoardId = summary.id;
    try {
      const handle = await library.open(id, { initialPageTitle: 'Page 1' });
      const view = handle.board.view;
      const first = view.pages[0]?.title ?? '';
      const match = /^n=(\d+);t=(\d+)$/.exec(first);
      await report(
        `VERIFY id=${id} pages=${view.pages.length} valid=${view.valid} readOnly=${view.readOnly} ` +
          `issues=${view.loadIssues.length} n=${match?.[1] ?? '-'} t=${match?.[2] ?? '-'}`,
      );
      await handle.close();
      opened += 1;
    } catch (error) {
      await report(`VERIFY-FAILED id=${id} error=${String(error)}`);
    }
  }
  await report(`VERIFY-DONE boards=${boards.length} opened=${opened}`);
}

/** Create, edit, close, reopen, rename, delete through the library, on the real desktop storage. */
async function runRoundtrip(platform: Platform): Promise<void> {
  const library = new BoardLibrary(platform);
  const fail = async (what: string): Promise<void> => report(`ROUNDTRIP ok=false what=${what}`);
  const id = await library.create('Round trip');
  const first = await library.open(id, { initialPageTitle: 'Page 1' });
  const page = first.board.view.pages[0];
  if (page === undefined) return fail('no first page');
  first.board.dispatch({ type: 'page.rename', pageId: page.id, title: 'Edited' });
  first.board.dispatch({ type: 'page.add', title: 'Second' });
  await first.close();

  const second = await library.open(id, { initialPageTitle: 'Page 1' });
  const titles = second.board.view.pages.map((p) => p.title);
  await second.close();
  if (titles.join('|') !== 'Edited|Second') return fail(`pages after reopen: ${titles.join('|')}`);

  await library.rename(id, 'Renamed');
  const listed = (await library.list()).find((b) => b.id === id);
  if (listed?.title !== 'Renamed') return fail(`title after rename: ${listed?.title ?? 'missing'}`);
  const third = await library.open(id, { initialPageTitle: 'Page 1' });
  const title = third.board.view.title;
  await third.close();
  if (title !== 'Renamed') return fail(`document title after rename: ${title}`);

  await library.delete(id);
  if ((await library.list()).some((b) => b.id === id))
    return fail('board still listed after delete');
  await report(`ROUNDTRIP ok=true pages=${titles.join('|')} title=${title}`);
}

/** Runs the job named in the preferences, if there is one. Never throws. */
export async function maybeRunHarness(): Promise<void> {
  try {
    const platform = await createTauriPlatform();
    const settings = await platform.settings.load();
    const job = settings['devHarness'];
    if (!isJob(job)) return;
    if (job.role === 's4') await runS4(platform, job);
    else if (job.role === 'edit') await runEdit(platform, job);
    else if (job.role === 'verify') await runVerify(platform);
    else await runRoundtrip(platform);
  } catch (error) {
    await report(`HARNESS-FAILED ${String(error)}`).catch(() => undefined);
  }
}
