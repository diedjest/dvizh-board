import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { SCHEMA_VERSION, type BoardRecord, type PageRecord } from '@dvizh/schema';
import { decodeOps, decodeRecords, encodeOps, type Op } from '@dvizh/store';
import {
  BoardLoadError,
  PersistenceManager,
  flushOnLifecycle,
  type FlushReason,
} from '../src/index';
import {
  appendDirect,
  boardRecord,
  newMemoryBoard,
  pageId,
  pageRecord,
  recordsOf,
  seed,
  writeSnapshotDirect,
} from './fixtures';
import type { MemoryBoard } from './memory-platform';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

async function open(
  board: MemoryBoard,
  options: Parameters<typeof PersistenceManager.open>[1] = {},
): Promise<PersistenceManager> {
  return PersistenceManager.open(board.session(), options);
}

/** Durable state, read back the way a fresh process would. */
async function reload(board: MemoryBoard): Promise<PersistenceManager> {
  return open(board);
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // Let promise continuations that the timers started run to their next await.
  await vi.advanceTimersByTimeAsync(0);
}

function titleOf(m: PersistenceManager, n: number): string | undefined {
  return m.store.get<PageRecord>(pageId(n))?.title;
}

describe('batching (section 15.2: edit)', () => {
  it('appends a coalesced batch 300 ms after the first change, not before', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await tick(299);
    expect(board.callsOf('appendOps')).toBe(0);
    expect(m.status.state).toBe('dirty');
    await tick(1);
    expect(board.callsOf('appendOps')).toBe(1);
    expect(board.ops).toHaveLength(1);
    expect(m.status.state).toBe('saved');
    expect(m.status.pendingOps).toBe(0);
    expect(m.status.lastSavedAt).not.toBeNull();
  });

  it('turns a 100-step drag inside one window into a single write of the final value', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await tick(300);
    const writes = board.callsOf('appendOps');
    for (let i = 1; i <= 100; i += 1) {
      m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: `drag ${i}` }));
      await tick(2);
    }
    await tick(300);
    expect(board.callsOf('appendOps') - writes).toBe(1);
    const last = decodeOps(board.ops[board.ops.length - 1]!.data);
    expect(last).toHaveLength(1);
    expect(last[0]).toMatchObject({ o: 'set', path: 'title', val: 'drag 100' });
  });

  it('writes a second batch for changes after the first flush', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await tick(300);
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'Later' }));
    await tick(300);
    expect(board.ops).toHaveLength(2);
    expect(board.ops.map((o) => o.seq)).toEqual([1, 2]);
  });

  it.each<FlushReason>(['blur', 'page-switch', 'manual'])(
    'flushes at once on %s',
    async (reason) => {
      const reasons: FlushReason[] = [];
      const board = newMemoryBoard();
      const m = await open(board, { onFlush: (r) => reasons.push(r) });
      seed(m.store);
      await m.flush(reason);
      expect(board.ops).toHaveLength(1);
      expect(reasons).toEqual([reason]);
      // The pending timer must not write the same changes again.
      await tick(1_000);
      expect(board.ops).toHaveLength(1);
    },
  );

  it('does not write when nothing changed', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    await m.flush();
    await tick(1_000);
    expect(board.callsOf('appendOps')).toBe(0);
    expect(board.callsOf('writeSnapshot')).toBe(0);
  });

  it('stamps envelopes with the board actor and a clock reading', async () => {
    const board = newMemoryBoard({ actorId: 'actor-9' });
    const m = await open(board);
    seed(m.store);
    await m.flush();
    expect(board.ops[0]).toMatchObject({ actor: 'actor-9', ts: 1_700_000_000_000 });
    expect(board.ops[0]!.hlc).toMatch(/-actor-9$/);
  });
});

describe('flush on lifecycle events', () => {
  it('flushes on blur, hide and unload, and stops after unbind', async () => {
    const reasons: FlushReason[] = [];
    const target = { flush: (r?: FlushReason) => (reasons.push(r ?? 'manual'), Promise.resolve()) };
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const unbind = flushOnLifecycle(target, { window: win, document: doc });
    win.dispatchEvent(new Event('blur'));
    doc.dispatchEvent(new Event('visibilitychange')); // still visible: ignored
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('pagehide'));
    win.dispatchEvent(new Event('beforeunload'));
    expect(reasons).toEqual(['blur', 'blur', 'close', 'close']);
    unbind();
    win.dispatchEvent(new Event('blur'));
    expect(reasons).toHaveLength(4);
  });

  it('never leaks a rejected flush as an unhandled rejection', async () => {
    const target = { flush: () => Promise.reject(new Error('disk')) };
    const win = new EventTarget();
    flushOnLifecycle(target, { window: win });
    win.dispatchEvent(new Event('blur'));
    await tick(0);
  });
});

describe('load: snapshot, then op replay', () => {
  it('reopens an edited board after close from the snapshot alone', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store, 2);
    m.store.transact((tx) => tx.update<PageRecord>(pageId(2), { title: 'Second' }));
    const expected = recordsOf(m.store);
    await m.close();

    expect(board.snapshot).not.toBeNull();
    expect(board.snapshotOpSeq).toBe(board.lastSeq);
    const state = await board.session().loadState();
    expect(state.ops).toEqual([]);

    const again = await reload(board);
    expect(recordsOf(again.store)).toEqual(expected);
    expect(again.report.replayedBatches).toBe(0);
  });

  it('recovers after a crash by replaying the ops after the last snapshot', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.close();
    const second = await reload(board);
    second.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'After snapshot' }));
    second.store.transact((tx) => tx.put(pageRecord(2)));
    await second.flush();
    const expected = recordsOf(second.store);
    // No close: the process dies here.
    const third = await reload(board);
    expect(third.report.replayedBatches).toBe(2);
    expect(recordsOf(third.store)).toEqual(expected);
  });

  it('loses only what had not been flushed', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await tick(300);
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'unflushed' }));
    // Crash before the timer fires.
    const again = await reload(board);
    expect(titleOf(again, 1)).toBe('Page 1');
  });

  it('keeps stamping above the newest logged op even if the wall clock went backwards', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.flush();
    const logged = decodeOps(board.ops[0]!.data).map((o) => o.hlc);

    vi.setSystemTime(1_600_000_000_000); // The clock regressed by about three years.
    const again = await reload(board);
    again.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'new' }));
    await again.flush();
    const fresh = decodeOps(board.ops[board.ops.length - 1]!.data)[0]!.hlc;
    expect(fresh > logged.sort().at(-1)!).toBe(true);
  });

  it('mints and stores an actor id for a board that has none', async () => {
    const board = newMemoryBoard({ actorId: '' });
    const m = await open(board);
    expect(m.store.actorId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(board.actorId).toBe(m.store.actorId);
    expect(board.callsOf('setMeta:actor_id')).toBe(1);
  });

  it('skips an unreadable op batch, applies the rest, and reports it', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.flush();
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'Good' }));
    await m.flush();
    board.ops.splice(1, 0, {
      ...board.ops[0]!,
      seq: 99,
      data: new Uint8Array([0xc1, 0xff, 0x00]),
    });
    // Renumber so seq stays strictly increasing.
    board.ops.forEach((op, i) => ((op as { seq: number }).seq = i + 1));

    const again = await reload(board);
    expect(titleOf(again, 1)).toBe('Good');
    expect(again.report.issues).toHaveLength(1);
    expect(again.report.issues[0]).toMatchObject({ kind: 'op-batch-skipped' });
  });

  it('refuses a snapshot that cannot be decoded', async () => {
    const board = newMemoryBoard();
    board.snapshot = new Uint8Array([0xc1, 0x00, 0x01]);
    board.snapshotSchemaVersion = 1;
    await expect(open(board)).rejects.toMatchObject({
      name: 'BoardLoadError',
      code: 'snapshot-unreadable',
    });
    expect(board.callsOf('appendOps')).toBe(0);
  });

  it('refuses a snapshot whose records the document rejects', async () => {
    const board = newMemoryBoard();
    const dup = { ...boardRecord() };
    writeSnapshotDirect(board, [dup, dup], 1);
    const error = await open(board).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BoardLoadError);
    expect((error as BoardLoadError).code).toBe('snapshot-rejected');
  });
});

describe('validateBoard on load', () => {
  it('repairs a dangling page order and logs the repair', async () => {
    const board = newMemoryBoard();
    const broken = { ...boardRecord([pageId(1), pageId(7)]) } as BoardRecord;
    writeSnapshotDirect(board, [broken, pageRecord(1)], 1);

    const m = await open(board);
    expect(m.report.board.repaired.length).toBeGreaterThan(0);
    expect(m.report.board.ok).toBe(true);
    expect(m.store.get<BoardRecord>(broken.id)!.pageOrder).toEqual([pageId(1)]);

    await m.flush();
    expect(board.ops).toHaveLength(1); // The repair is an ordinary logged change.
    const again = await reload(board);
    expect(again.store.get<BoardRecord>(broken.id)!.pageOrder).toEqual([pageId(1)]);
    expect(again.report.board.repaired).toHaveLength(0);
  });

  it('reports a damaged document without throwing', async () => {
    const board = newMemoryBoard();
    writeSnapshotDirect(board, [{ id: 'page:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B', typeName: 'page' }], 1);
    const m = await open(board);
    expect(m.report.board.ok).toBe(false);
  });
});

describe('snapshots and compaction', () => {
  it('writes a snapshot past the op threshold and keeps ops after it', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { compactAfterOps: 10 });
    seed(m.store, 3); // 4 ops
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(0);
    for (let i = 0; i < 8; i += 1) {
      m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: `t${i}` }));
      await m.flush();
    }
    expect(board.callsOf('writeSnapshot')).toBeGreaterThan(0);
    expect(board.snapshotOpSeq).toBeGreaterThan(0);
    const expected = recordsOf(m.store);

    const again = await reload(board);
    expect(recordsOf(again.store)).toEqual(expected);
    expect(again.report.replayedBatches).toBe(board.lastSeq - board.snapshotOpSeq);
  });

  it('counts ops, not batches: one large paste can trigger compaction', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { compactAfterOps: 50 });
    m.store.transact((tx) => {
      tx.put(boardRecord([]));
      for (let i = 1; i <= 60; i += 1) tx.put(pageRecord(i));
    });
    await m.flush();
    expect(board.callsOf('writeSnapshot')).toBe(1);
    expect(board.snapshotOpSeq).toBe(1);
  });

  it('does not rewrite the snapshot at close when nothing changed', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.close();
    expect(board.callsOf('writeSnapshot')).toBe(1);

    const again = await reload(board);
    await again.close();
    expect(board.callsOf('writeSnapshot')).toBe(1);
  });

  it('snapshots the document as of the drain even while the write is slow', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { compactAfterOps: 1 });
    seed(m.store);
    let release!: () => void;
    board.hold = new Promise<void>((resolve) => (release = resolve));
    const flushing = m.flush();
    await tick(0); // The drain has run and its append is now blocked.
    expect(board.concurrent).toBe(1);
    // This edit lands while the first write is in flight; it must not leak into that snapshot.
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'late' }));
    board.hold = null;
    release();
    await flushing;
    const snapshotRecords = decodeRecords(board.snapshot!);
    expect((snapshotRecords.find((r) => r.id === pageId(1)) as PageRecord).title).toBe('Page 1');
    expect(board.snapshotOpSeq).toBe(1);
    await m.flush();
    const again = await reload(board);
    expect(titleOf(again, 1)).toBe('late');
  });
});

describe('replay equals snapshot state after compaction', () => {
  type Action =
    | { kind: 'add'; n: number; title: string }
    | { kind: 'rename'; n: number; title: string }
    | { kind: 'remove'; n: number }
    | { kind: 'flush' }
    | { kind: 'drag'; n: number; steps: number };

  const action: fc.Arbitrary<Action> = fc.oneof(
    fc.record({
      kind: fc.constant('add' as const),
      n: fc.integer({ min: 1, max: 6 }),
      title: fc.string({ maxLength: 12 }),
    }),
    fc.record({
      kind: fc.constant('rename' as const),
      n: fc.integer({ min: 1, max: 6 }),
      title: fc.string({ maxLength: 12 }),
    }),
    fc.record({ kind: fc.constant('remove' as const), n: fc.integer({ min: 1, max: 6 }) }),
    fc.record({ kind: fc.constant('flush' as const) }),
    fc.record({
      kind: fc.constant('drag' as const),
      n: fc.integer({ min: 1, max: 6 }),
      steps: fc.integer({ min: 1, max: 5 }),
    }),
  );

  it('live state, snapshot-plus-tail and full replay from nothing all agree', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(action, { minLength: 1, maxLength: 40 }),
        fc.integer({ min: 1, max: 12 }),
        fc.boolean(),
        async (actions, threshold, closeAtEnd) => {
          const board = newMemoryBoard();
          const m = await open(board, { compactAfterOps: threshold });
          m.store.transact((tx) => tx.put(boardRecord([])));
          for (const a of actions) {
            switch (a.kind) {
              case 'add':
                m.store.transact((tx) => tx.put(pageRecord(a.n, a.title)));
                break;
              case 'rename':
                if (m.store.get(pageId(a.n)) !== undefined) {
                  m.store.transact((tx) => tx.update<PageRecord>(pageId(a.n), { title: a.title }));
                }
                break;
              case 'remove':
                m.store.transact((tx) => tx.remove(pageId(a.n)));
                break;
              case 'drag':
                for (let i = 0; i < a.steps; i += 1) {
                  if (m.store.get(pageId(a.n)) !== undefined) {
                    m.store.transact((tx) =>
                      tx.update<PageRecord>(pageId(a.n), { title: `d${i}` }),
                    );
                  }
                }
                break;
              case 'flush':
                await m.flush();
                break;
            }
          }
          if (closeAtEnd) await m.close();
          else await m.flush();
          const live = recordsOf(m.store);

          // (a) What a restarted process sees: the latest snapshot plus the log after it.
          const restarted = await reload(board);
          expect(recordsOf(restarted.store)).toEqual(live);

          // (b) Every op ever logged, replayed over an empty document.
          const raw = newMemoryBoard();
          for (const row of board.ops) raw.ops.push({ ...row });
          const replayed = await reload(raw);
          expect(recordsOf(replayed.store)).toEqual(live);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('backpressure and failure', () => {
  it('runs one write at a time and sends everything that piled up in the next one', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    let release!: () => void;
    board.hold = new Promise<void>((resolve) => (release = resolve));

    await tick(300); // The first write starts and blocks.
    expect(m.status.state).toBe('saving');
    for (let i = 1; i <= 50; i += 1) {
      m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: `w${i}` }));
    }
    await tick(300); // The timer fires again while the first write is still in flight.
    expect(board.maxConcurrent).toBe(1);
    expect(board.ops).toHaveLength(0);

    board.hold = null;
    release();
    await tick(1);
    await tick(300);
    expect(board.maxConcurrent).toBe(1);
    expect(board.ops).toHaveLength(2);
    expect(m.status.state).toBe('saved');
    const second = decodeOps(board.ops[1]!.data);
    expect(second).toHaveLength(1); // 50 edits coalesced into one op.
    expect(second[0]).toMatchObject({ val: 'w50' });
  });

  it('keeps the changes of a failed write and retries them in order', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { retryDelayMs: 100 });
    seed(m.store);
    board.failNext.set('appendOps', 1);
    await tick(300);
    expect(m.status.state).toBe('error');
    expect(m.status.error?.message).toMatch(/injected/);
    expect(m.status.pendingOps).toBeGreaterThan(0);

    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'second' }));
    await tick(400);
    expect(m.status.state).toBe('saved');
    expect(m.status.error).toBeNull();
    expect(board.ops.map((o) => o.seq)).toEqual([1, 2]);
    const again = await reload(board);
    expect(titleOf(again, 1)).toBe('second');
  });

  it('backs off between retries and caps the delay', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { retryDelayMs: 100, maxRetryDelayMs: 250 });
    seed(m.store);
    board.failNext.set('appendOps', 4);
    await tick(300); // fail 1
    await tick(100); // retry after 100: fail 2
    await tick(199);
    expect(board.callsOf('appendOps')).toBe(2);
    await tick(1); // retry after 200: fail 3
    expect(board.callsOf('appendOps')).toBe(3);
    await tick(249);
    expect(board.callsOf('appendOps')).toBe(3);
    await tick(1); // capped at 250: fail 4
    expect(board.callsOf('appendOps')).toBe(4);
    await tick(250); // succeeds
    expect(board.ops).toHaveLength(1);
    expect(m.status.state).toBe('saved');
  });

  it('does not append twice when only the snapshot write failed', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { compactAfterOps: 1, retryDelayMs: 50 });
    seed(m.store);
    board.failNext.set('writeSnapshot', 1);
    await expect(m.flush()).rejects.toThrow(/injected/);
    expect(board.ops).toHaveLength(1);
    await tick(60);
    expect(board.ops).toHaveLength(1);
    expect(board.snapshotOpSeq).toBe(1);
    expect(m.status.state).toBe('saved');
  });

  it('rejects flush on failure but keeps the data for the next attempt', async () => {
    const board = newMemoryBoard();
    const m = await open(board, { retryDelayMs: 1_000_000, maxRetryDelayMs: 1_000_000 });
    seed(m.store);
    board.failNext.set('appendOps', 1);
    await expect(m.flush()).rejects.toThrow(/injected/);
    await m.flush();
    expect(board.ops).toHaveLength(1);
    expect(m.status.state).toBe('saved');
  });

  it('close reports a failed final write but still closes the session', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    board.failNext.set('appendOps', 1);
    await expect(m.close()).rejects.toThrow(/injected/);
    expect(board.calls.at(-1)).toBe('close');
  });

  it('notifies status listeners and survives one that throws', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    const seen: string[] = [];
    m.subscribe(() => {
      throw new Error('bad listener');
    });
    const off = m.subscribe((s) => seen.push(s.state));
    seed(m.store);
    await tick(300);
    expect(seen).toEqual(['dirty', 'saving', 'saved']);
    off();
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'x' }));
    expect(seen).toHaveLength(3);
  });
});

describe('close', () => {
  it('is idempotent and ignores later edits and flushes', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await Promise.all([m.close(), m.close()]);
    const writes = board.callsOf('appendOps');
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'ghost' }));
    await m.flush();
    await tick(1_000);
    expect(board.callsOf('appendOps')).toBe(writes);
    expect(m.status.state).toBe('closed');
    expect(board.callsOf('close')).toBe(1);
  });

  it('waits for a write that is already in flight', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    let release!: () => void;
    board.hold = new Promise<void>((resolve) => (release = resolve));
    void m.flush();
    const closing = m.close();
    release();
    await closing;
    expect(board.ops).toHaveLength(1);
    expect(board.snapshot).not.toBeNull();
  });

  it('cancels the pending timer', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('newer schema opens read-only', () => {
  function newerBoard(): MemoryBoard {
    const board = newMemoryBoard({ schemaVersion: SCHEMA_VERSION + 1 });
    writeSnapshotDirect(
      board,
      [boardRecord(), pageRecord(1, 'From the future')],
      SCHEMA_VERSION + 1,
    );
    return board;
  }

  it('shows the document and never writes', async () => {
    const board = newerBoard();
    const m = await open(board);
    expect(m.readOnly).toBe(true);
    expect(m.readOnlyReason).toBe('schema-too-new');
    expect(m.status.state).toBe('read-only');
    expect(titleOf(m, 1)).toBe('From the future');

    // Even if something edits the in-memory document, nothing reaches the file.
    m.store.transact((tx) => tx.update<PageRecord>(pageId(1), { title: 'tampered' }));
    await m.flush();
    await tick(1_000);
    await m.close();
    const writes = board.calls.filter(
      (c) => c === 'appendOps' || c === 'writeSnapshot' || c.startsWith('setMeta'),
    );
    expect(writes).toEqual([]);
    expect(board.snapshotOpSeq).toBe(0);
    expect(board.ops).toHaveLength(0);
    expect(board.schemaVersion).toBe(SCHEMA_VERSION + 1);
  });

  it('also applies when only the snapshot is newer than this build', async () => {
    const board = newMemoryBoard();
    writeSnapshotDirect(board, [boardRecord(), pageRecord(1)], SCHEMA_VERSION + 3);
    const m = await open(board);
    expect(m.readOnly).toBe(true);
  });

  it('does not repair, mint an actor id, or migrate', async () => {
    const board = newerBoard();
    board.actorId = '';
    writeSnapshotDirect(
      board,
      [boardRecord([pageId(1), pageId(5)]), pageRecord(1)],
      SCHEMA_VERSION + 1,
    );
    const m = await open(board);
    expect(m.report.board.repaired).toHaveLength(0);
    expect(board.actorId).toBe('');
    expect(board.calls.filter((c) => c.startsWith('setMeta'))).toEqual([]);
  });

  it('still opens, empty and flagged, when the newer snapshot cannot be read', async () => {
    const board = newerBoard();
    board.snapshot = new Uint8Array([0xc1]);
    const m = await open(board);
    expect(m.readOnly).toBe(true);
    expect(m.report.issues[0]).toMatchObject({ kind: 'newer-schema-unreadable' });
    expect(recordsOf(m.store)).toEqual([]);
  });

  it('replays the ops of a newer board without logging them', async () => {
    const board = newerBoard();
    const ops: Op[] = [
      {
        o: 'set',
        id: pageId(1),
        path: 'title',
        val: 'Replayed',
        hlc: '000000000000009-000000-actor-1',
      },
    ];
    appendDirect(board, ops);
    const m = await open(board);
    expect(titleOf(m, 1)).toBe('Replayed');
    expect(board.callsOf('appendOps')).toBe(0);
  });
});

describe('migrations run on load (section 15.3)', () => {
  const rename = {
    from: 0,
    to: 1,
    up: (records: readonly { id: string; typeName: string; [k: string]: unknown }[]) =>
      records.map((r) => {
        if (r.typeName !== 'page') return r;
        const { name, ...rest } = r as Record<string, unknown> & { id: string; typeName: string };
        return { ...rest, title: String(name) } as typeof r;
      }),
  };

  function oldBoard(): MemoryBoard {
    const board = newMemoryBoard({ schemaVersion: 0 });
    const oldPage = { ...pageRecord(1), name: 'Old name' } as Record<string, unknown>;
    delete oldPage['title'];
    writeSnapshotDirect(board, [boardRecord(), oldPage], 0);
    return board;
  }

  it('migrates the snapshot, writes the new version, and snapshots the result', async () => {
    const board = oldBoard();
    const m = await open(board, { migrations: [rename] });
    expect(m.report.migrated).toBe(true);
    expect(titleOf(m, 1)).toBe('Old name');
    // The version is bumped before the snapshot, so the snapshot is stamped with the new one.
    expect(board.calls.indexOf('setMeta:schema_version')).toBeLessThan(
      board.calls.indexOf('writeSnapshot'),
    );
    expect(board.schemaVersion).toBe(1);
    expect(board.snapshotSchemaVersion).toBe(1);
    expect(board.snapshotOpSeq).toBe(board.lastSeq);

    const again = await reload(board);
    expect(again.report.migrated).toBe(false);
    expect(titleOf(again, 1)).toBe('Old name');
  });

  it('replays pending ops under the old version before migrating', async () => {
    const board = oldBoard();
    // An op written by the old build: it sets the old field `name`, which no longer exists.
    appendDirect(board, [
      {
        o: 'set',
        id: pageId(1),
        path: 'name',
        val: 'Renamed in v0',
        hlc: '000000000000005-000000-actor-1',
      },
    ]);
    const m = await open(board, { migrations: [rename] });
    expect(titleOf(m, 1)).toBe('Renamed in v0');
    expect(board.snapshotOpSeq).toBe(1);
  });

  it('writes a backup hook call before the first migrated write', async () => {
    const board = oldBoard();
    const order: string[] = [];
    await open(board, {
      migrations: [rename],
      beforeMigratedWrite: async () => {
        order.push(`hook after ${board.calls.length} calls`);
      },
    });
    expect(order).toEqual(['hook after 1 calls']); // Only loadState had run.
  });

  it('fails the load, writing nothing, when a migration throws', async () => {
    const board = oldBoard();
    const bad = {
      ...rename,
      up: () => {
        throw new Error('boom');
      },
    };
    const error = await open(board, { migrations: [bad] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BoardLoadError);
    expect((error as BoardLoadError).code).toBe('migration-failed');
    expect(board.calls.filter((c) => c !== 'loadState')).toEqual([]);
    expect(board.schemaVersion).toBe(0);
  });

  it('fails the load when there is no migration path', async () => {
    const board = oldBoard();
    await expect(open(board, { migrations: [] })).rejects.toMatchObject({
      code: 'migration-failed',
    });
  });

  it('reports a failed migrated write', async () => {
    const board = oldBoard();
    board.failNext.set('setMeta', 1);
    await expect(open(board, { migrations: [rename] })).rejects.toMatchObject({
      code: 'migration-write-failed',
    });
  });
});

describe('wire format', () => {
  it('stores ops that decode back to what was committed, including field removal', async () => {
    const board = newMemoryBoard();
    const m = await open(board);
    seed(m.store);
    await m.flush();
    const ops = decodeOps(board.ops[0]!.data);
    expect(ops.map((o) => o.o)).toEqual(['put', 'put']);
    const roundTrip = decodeOps(encodeOps(ops));
    expect(roundTrip).toEqual(ops);
  });
});
