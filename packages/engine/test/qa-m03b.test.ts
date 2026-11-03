/**
 * QA adversarial tests for M03b persistence. They probe what the happy-path suite leaves out:
 * the exact 5,000-op threshold, tail ops counting after a restart, a crash between the log append
 * and the snapshot, undo/redo/mark/bail round trips through the log, crash injection at every
 * storage call, retry on close, and bounded memory under backpressure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { PageRecord } from '@dvizh/schema';
import { PersistenceManager, BoardLibrary, type PersistenceOptions } from '../src/index';
import { boardRecord, newMemoryBoard, pageId, pageRecord, recordsOf, seed } from './fixtures';
import { MemoryRepository, MemorySession, type MemoryBoard } from './memory-platform';
import type { OpBatchEnvelope } from '@dvizh/platform';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

function open(board: MemoryBoard, options: PersistenceOptions = {}): Promise<PersistenceManager> {
  return PersistenceManager.open(board.session(), options);
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersByTimeAsync(0);
}

/** A session that dies (every write rejects, nothing is applied) after `limit` write calls. */
class CrashingSession extends MemorySession {
  constructor(
    board: MemoryBoard,
    readonly ctl: { n: number; limit: number },
  ) {
    super(board);
  }
  override async appendOps(batch: OpBatchEnvelope[]): Promise<void> {
    this.ctl.n += 1;
    if (this.ctl.n > this.ctl.limit) throw new Error('crash');
    return super.appendOps(batch);
  }
  override async writeSnapshot(opSeq: number, data: Uint8Array): Promise<void> {
    this.ctl.n += 1;
    if (this.ctl.n > this.ctl.limit) throw new Error('crash');
    return super.writeSnapshot(opSeq, data);
  }
}

/** A session whose snapshot write never finishes: the process dies after the append. */
class HangOnSnapshot extends MemorySession {
  override writeSnapshot(): Promise<void> {
    this.board.calls.push('writeSnapshot');
    return new Promise<void>(() => undefined);
  }
}

describe('QA: compaction threshold (section 15.2: more than 5,000 unsnapshotted ops)', () => {
  function putMany(m: PersistenceManager, from: number, count: number): void {
    m.store.transact((tx) => {
      for (let i = 0; i < count; i += 1) tx.put(pageRecord(from + i));
    });
  }

  it('does not snapshot at exactly 5,000 ops and does at 5,001 with the default threshold', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    putMany(m, 1, 5_000);
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(0);
    putMany(m, 5_001, 1);
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(1);
    expect(board.snapshotOpSeq).toBe(board.lastSeq);
  });

  it('counts ops that were already in the log when the board was opened', async () => {
    const board = newMemoryBoard();
    const first = await open(board);
    putMany(first, 1, 4_999);
    await first.flush();
    expect(board.callsOf('writeSnapshot')).toBe(0);
    // Crash: no close, so the whole log is still unsnapshotted.
    const second = await open(board);
    expect(second.report.replayedBatches).toBe(1);
    putMany(second, 6_000, 1); // 4,999 + 1 = 5,000: not yet
    await second.flush();
    expect(board.callsOf('writeSnapshot')).toBe(0);
    putMany(second, 6_001, 1); // 5,001: now
    await second.flush();
    expect(board.callsOf('writeSnapshot')).toBe(1);
  });

  it('resets the count after a snapshot, so the next 5,000 ops need no new one', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { compactAfterOps: 100 });
    putMany(m, 1, 101);
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(1);
    putMany(m, 200, 100);
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(1);
    putMany(m, 400, 1);
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(2);
  });
});

describe('QA: crash between the log append and the snapshot', () => {
  it('loses nothing: the log after the old snapshot still replays to the live state', async () => {
    const board = newMemoryBoard();
    const m = await PersistenceManager.open(new HangOnSnapshot(board), { compactAfterOps: 1 });
    seed(m.store, 3);
    void m.flush().catch(() => undefined); // Never settles: the "process" is gone.
    await tick(10);
    expect(board.callsOf('appendOps')).toBe(1);
    expect(board.snapshot).toBeNull();
    const live = recordsOf(m.store);
    const reopened = await open(board);
    expect(recordsOf(reopened.store)).toEqual(live);
    expect(reopened.report.issues).toEqual([]);
  });
});

describe('QA: close', () => {
  it('persists an edit committed in the same tick as close()', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.flush();
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'last second' }));
    const closing = m.close();
    await closing;
    const again = await open(board);
    expect(again.store.get<PageRecord>(pageId(1))?.title).toBe('last second');
    // The closing snapshot holds it too, so nothing is left to replay.
    expect(again.report.replayedBatches).toBe(0);
  });

  it('retries the envelopes of an earlier failed write instead of dropping them', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { retryDelayMs: 1_000_000, maxRetryDelayMs: 1_000_000 });
    seed(m.store);
    board.failNext.set('appendOps', 1);
    await expect(m.flush()).rejects.toThrow(/injected/);
    expect(board.ops).toHaveLength(0);
    await m.close();
    const again = await open(board);
    expect(again.store.get<PageRecord>(pageId(1))?.title).toBe('Page 1');
    expect(board.ops.length).toBeGreaterThan(0);
  });
});

describe('QA: backpressure is bounded', () => {
  it('10,000 edits of one field during a stalled write queue one op, not 10,000', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.flush();
    let release!: () => void;
    board.hold = new Promise<void>((resolve) => (release = resolve));
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'first' }));
    const stalled = m.flush();
    await tick(0);
    expect(board.concurrent).toBe(1);
    for (let i = 0; i < 10_000; i += 1) {
      m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: `v${i}` }));
    }
    expect(m.status.pendingOps).toBe(1);
    board.hold = null;
    release();
    await stalled;
    await m.flush();
    expect(board.maxConcurrent).toBe(1);
    // seed (1 row), 'first' (1 row), and the 10,000 edits as one row.
    expect(board.ops).toHaveLength(3);
    const again = await open(board);
    expect(again.store.get<PageRecord>(pageId(1))?.title).toBe('v9999');
  });
});

describe('QA: undo, redo, marks and system writes round-trip through the log', () => {
  type Step =
    | { k: 'rename'; n: number; title: string }
    | { k: 'add'; n: number }
    | { k: 'remove'; n: number }
    | { k: 'undo' }
    | { k: 'redo' }
    | { k: 'drag'; n: number; steps: number; bail: boolean }
    | { k: 'system'; n: number; title: string }
    | { k: 'flush' }
    | { k: 'wait' };

  const step: fc.Arbitrary<Step> = fc.oneof(
    fc.record({
      k: fc.constant('rename' as const),
      n: fc.integer({ min: 1, max: 4 }),
      title: fc.string({ maxLength: 8 }),
    }),
    fc.record({ k: fc.constant('add' as const), n: fc.integer({ min: 1, max: 4 }) }),
    fc.record({ k: fc.constant('remove' as const), n: fc.integer({ min: 1, max: 4 }) }),
    fc.record({ k: fc.constant('undo' as const) }),
    fc.record({ k: fc.constant('undo' as const) }),
    fc.record({ k: fc.constant('redo' as const) }),
    fc.record({
      k: fc.constant('drag' as const),
      n: fc.integer({ min: 1, max: 4 }),
      steps: fc.integer({ min: 1, max: 4 }),
      bail: fc.boolean(),
    }),
    fc.record({
      k: fc.constant('system' as const),
      n: fc.integer({ min: 1, max: 4 }),
      title: fc.string({ maxLength: 8 }),
    }),
    fc.record({ k: fc.constant('flush' as const) }),
    fc.record({ k: fc.constant('wait' as const) }),
  );

  async function run(m: PersistenceManager, steps: readonly Step[]): Promise<void> {
    for (const s of steps) {
      const store = m.store;
      switch (s.k) {
        case 'rename':
          if (store.get(pageId(s.n)) !== undefined) {
            store.transact((tx) => tx.update<PageRecord>(pageId(s.n), { title: s.title }));
          }
          break;
        case 'add':
          if (store.get(pageId(s.n)) === undefined) {
            store.transact((tx) => tx.put(pageRecord(s.n)));
          }
          break;
        case 'remove':
          store.transact((tx) => tx.remove(pageId(s.n)));
          break;
        case 'undo':
          store.undo();
          break;
        case 'redo':
          store.redo();
          break;
        case 'drag': {
          if (store.get(pageId(s.n)) === undefined) break;
          const mark = store.mark('drag');
          for (let i = 0; i < s.steps; i += 1) {
            store.transact((tx) => tx.update<PageRecord>(pageId(s.n), { title: `drag${i}` }));
          }
          if (s.bail) store.bailToMark(mark);
          else store.squashToMark(mark);
          break;
        }
        case 'system':
          if (store.get(pageId(s.n)) !== undefined) {
            store.transact((tx) => tx.update<PageRecord>(pageId(s.n), { title: s.title }), {
              origin: 'system',
              label: 'sys',
            });
          }
          break;
        case 'flush':
          await m.flush();
          break;
        case 'wait':
          await tick(350);
          break;
      }
    }
  }

  it('a restarted document, and a replay of the whole log, equal the live document', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 1, maxLength: 50 }),
        fc.integer({ min: 1, max: 9 }),
        fc.constantFrom('close', 'flush', 'crash'),
        async (steps, threshold, ending) => {
          const board = newMemoryBoard();
          const m = await open(board, { compactAfterOps: threshold });
          m.store.transact((tx) => {
            tx.put(boardRecord([]));
          });
          await run(m, steps);
          if (ending === 'close') await m.close();
          else await m.flush(); // 'crash' differs from 'flush' only by never closing.
          const live = recordsOf(m.store);

          const restarted = await open(board);
          expect(recordsOf(restarted.store)).toEqual(live);

          const raw = newMemoryBoard();
          for (const row of board.ops) raw.ops.push({ ...row });
          const replayed = await open(raw);
          expect(recordsOf(replayed.store)).toEqual(live);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe('QA: crash at every storage call leaves a state the user actually had', () => {
  it('the reopened document equals the document at some flush point, for every crash point', async () => {
    type Edit = { n: number; title: string; remove: boolean; flush: boolean };
    const edit: fc.Arbitrary<Edit> = fc.record({
      n: fc.integer({ min: 1, max: 3 }),
      title: fc.string({ maxLength: 6 }),
      remove: fc.boolean(),
      flush: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(edit, { minLength: 1, maxLength: 14 }),
        fc.integer({ min: 1, max: 6 }),
        async (edits, threshold) => {
          async function script(
            board: MemoryBoard,
            ctl: { n: number; limit: number },
          ): Promise<string[]> {
            const states: string[] = [JSON.stringify([])];
            const m = await PersistenceManager.open(new CrashingSession(board, ctl), {
              compactAfterOps: threshold,
              retryDelayMs: 1_000_000,
              maxRetryDelayMs: 1_000_000,
            });
            for (const e of edits) {
              m.store.transact((tx) => {
                if (e.remove) tx.remove(pageId(e.n));
                else tx.put(pageRecord(e.n, e.title));
              });
              if (e.flush) {
                // The document that this flush covers is the one right now.
                states.push(JSON.stringify(recordsOf(m.store)));
                await m.flush().catch(() => undefined);
              }
            }
            states.push(JSON.stringify(recordsOf(m.store)));
            await m.flush().catch(() => undefined);
            return states;
          }

          // Dry run to learn how many storage calls the script makes, and which states exist.
          const dry = newMemoryBoard();
          const dryCtl = { n: 0, limit: Number.POSITIVE_INFINITY };
          const states = await script(dry, dryCtl);
          const allowed = new Set(states);

          for (let limit = 0; limit <= dryCtl.n; limit += 1) {
            const board = newMemoryBoard();
            await script(board, { n: 0, limit });
            const reopened = await open(board);
            expect(reopened.report.issues).toEqual([]);
            expect(allowed.has(JSON.stringify(recordsOf(reopened.store)))).toBe(true);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe('QA: newer-schema boards stay byte-identical', () => {
  it('open, dispatch every command, and close leave the stored board untouched', async () => {
    const repo = new MemoryRepository();
    const library = new BoardLibrary({ boards: repo });
    const id = await library.create('Future');
    const first = await library.open(id, { initialPageTitle: 'P' });
    await first.close();
    const board = repo.boards.get(id) as MemoryBoard;
    board.schemaVersion = 7;
    board.snapshotSchemaVersion = 7;
    const fingerprint = (): string =>
      JSON.stringify({
        snapshot: board.snapshot === null ? null : [...board.snapshot],
        ops: board.ops.map((o) => [o.seq, [...o.data]]),
        title: board.title,
        actor: board.actorId,
        schema: board.schemaVersion,
        snapshotOpSeq: board.snapshotOpSeq,
      });
    const before = fingerprint();

    const again = await library.open(id, { initialPageTitle: 'P' });
    const page = again.board.view.pages[0]!;
    again.board.dispatch({ type: 'page.add', title: 'x' });
    again.board.dispatch({ type: 'page.rename', pageId: page.id, title: 'x' });
    again.board.dispatch({ type: 'page.select', pageId: page.id });
    await again.board.flush();
    await vi.advanceTimersByTimeAsync(5_000);
    await again.close();
    expect(fingerprint()).toBe(before);
    expect(again.board.view.readOnly).toBe(true);
  });
});
