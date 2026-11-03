import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { BlobHash, BoardId, BoardSession, OpBatchEnvelope, Platform } from '@dvizh/platform';
import { createWebPlatform, WebPlatformError, type BoardLocks } from '../src/index';

const A: BoardId = 'board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B';
const HASH: BlobHash = `sha256:${'ab'.repeat(32)}`;
const text = new TextEncoder();

/** A lock manager with `ifAvailable` semantics, enough to prove the single-writer rule. */
function fakeLocks(): BoardLocks {
  const held = new Set<string>();
  return {
    async request(name, _options, callback) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({});
      } finally {
        held.delete(name);
      }
    },
  };
}

function setup(over: { factory?: IDBFactory; name?: string; locks?: BoardLocks | null } = {}): {
  platform: Platform;
  factory: IDBFactory;
} {
  const factory = over.factory ?? new IDBFactory();
  const platform = createWebPlatform({
    indexedDB: factory,
    databaseName: over.name ?? 'test',
    locks: over.locks === undefined ? fakeLocks() : over.locks,
    now: () => 1_000,
  });
  return { platform, factory };
}

function envelope(n: number, data: Uint8Array = new Uint8Array([n])): OpBatchEnvelope {
  return { txId: `tx:${n}`, actor: 'actor-1', hlc: `h${n}`, ts: 1_000 + n, data };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

async function newBoard(platform: Platform, id: BoardId = A): Promise<BoardSession> {
  await platform.boards.create({ id, title: 'Algebra', schemaVersion: 1, actorId: 'actor-1' });
  return platform.boards.open(id);
}

describe('web board repository', () => {
  it('creates, lists and reports the summary', async () => {
    const { platform } = setup();
    expect(await platform.boards.list()).toEqual([]);
    const id = await platform.boards.create({ id: A, title: 'Algebra', schemaVersion: 1 });
    expect(id).toBe(A);
    expect(await platform.boards.list()).toEqual([
      { id: A, title: 'Algebra', createdAt: 1_000, updatedAt: 1_000, schemaVersion: 1 },
    ]);
  });

  it('generates a valid id and actor id when none are given', async () => {
    const { platform } = setup();
    const id = await platform.boards.create({ title: 'x', schemaVersion: 1 });
    expect(id).toMatch(/^board:[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    const session = await platform.boards.open(id);
    const { meta } = await session.loadState();
    expect(meta.actorId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('rejects bad input with typed errors', async () => {
    const { platform } = setup();
    expect(
      await codeOf(platform.boards.create({ id: 'board:nope', title: 'x', schemaVersion: 1 })),
    ).toBe('invalid_argument');
    expect(await codeOf(platform.boards.create({ id: A, title: 'x', schemaVersion: -1 }))).toBe(
      'invalid_argument',
    );
    expect(
      await codeOf(platform.boards.create({ id: A, title: 'é'.repeat(600), schemaVersion: 1 })),
    ).toBe('too_large');
    await platform.boards.create({ id: A, title: 'x', schemaVersion: 1 });
    expect(await codeOf(platform.boards.create({ id: A, title: 'y', schemaVersion: 1 }))).toBe(
      'already_exists',
    );
    expect(await codeOf(platform.boards.open('board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6C'))).toBe(
      'not_found',
    );
    expect(await codeOf(platform.boards.delete('board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6C'))).toBe(
      'not_found',
    );
  });

  it('lists the most recently updated board first', async () => {
    const { platform } = setup();
    const b: BoardId = 'board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6D';
    const first = await newBoard(platform, A);
    await platform.boards.create({ id: b, title: 'Second', schemaVersion: 1 });
    await first.appendOps([{ ...envelope(1), ts: 9_000 }]);
    expect((await platform.boards.list()).map((s) => s.id)).toEqual([A, b]);
  });

  it('keeps boards after the platform is rebuilt over the same database', async () => {
    const first = setup();
    const session = await newBoard(first.platform);
    await session.appendOps([envelope(1), envelope(2)]);
    await session.writeSnapshot(1, new Uint8Array([9, 9]));
    await session.close();

    const second = setup({ factory: first.factory });
    const reopened = await second.platform.boards.open(A);
    const state = await reopened.loadState();
    expect(state.snapshot).toEqual(new Uint8Array([9, 9]));
    expect(state.ops).toEqual([new Uint8Array([2])]);
    expect(state.meta.lastSeq).toBe(2);
  });

  it('deletes everything a board owns', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1)]);
    await session.putBlob(HASH, 'image/png', new Uint8Array([1]));
    await session.close();
    await platform.boards.delete(A);
    expect(await platform.boards.list()).toEqual([]);
    // Recreating the board starts clean: no stale ops or blobs.
    const again = await newBoard(platform);
    const state = await again.loadState();
    expect(state.ops).toEqual([]);
    expect(state.meta.lastSeq).toBe(0);
    expect(await again.getBlob(HASH)).toBeNull();
  });

  it('refuses to delete a board that is open', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    expect(await codeOf(platform.boards.delete(A))).toBe('busy');
    await session.close();
    await platform.boards.delete(A);
  });

  it('duplicates a board with its log, snapshot and blobs, independently', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1), envelope(2)]);
    await session.writeSnapshot(1, new Uint8Array([5]));
    await session.putBlob(HASH, 'image/png', new Uint8Array([7]));
    await session.close();

    const copyId = await platform.boards.duplicate(A);
    expect(copyId).not.toBe(A);
    const copy = await platform.boards.open(copyId);
    const state = await copy.loadState();
    expect(state.snapshot).toEqual(new Uint8Array([5]));
    expect(state.ops).toEqual([new Uint8Array([2])]);
    expect(state.meta.id).toBe(copyId);
    expect(await copy.getBlob(HASH)).toEqual(new Uint8Array([7]));

    await copy.appendOps([envelope(3)]);
    await copy.close();
    const original = await platform.boards.open(A);
    expect((await original.loadState()).meta.lastSeq).toBe(2);
  });

  it('reports import and export as unsupported', async () => {
    const { platform } = setup();
    const handle = { id: 'file:x', name: 'a.dvizh' };
    expect(await codeOf(platform.boards.importFile(handle))).toBe('unsupported');
    expect(await codeOf(platform.boards.exportFile(A, handle))).toBe('unsupported');
  });
});

describe('web board session', () => {
  it('loads an empty board', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const state = await session.loadState();
    expect(state.snapshot).toBeNull();
    expect(state.ops).toEqual([]);
    expect(state.meta).toMatchObject({
      id: A,
      title: 'Algebra',
      actorId: 'actor-1',
      schemaVersion: 1,
      snapshotOpSeq: 0,
      snapshotSchemaVersion: null,
      lastSeq: 0,
      thumbnail: null,
      sessionState: null,
    });
  });

  it('returns appended ops oldest first and numbers them from 1', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1), envelope(2)]);
    await session.appendOps([envelope(3)]);
    const state = await session.loadState();
    expect(state.ops).toEqual([new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])]);
    expect(state.meta.lastSeq).toBe(3);
  });

  it('keeps call order when appends are not awaited', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const writes: Promise<void>[] = [];
    for (let n = 1; n <= 25; n += 1) writes.push(session.appendOps([envelope(n)]));
    await Promise.all(writes);
    const { ops } = await session.loadState();
    expect(ops.map((o) => o[0])).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('writes nothing when any envelope of a batch is invalid', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    expect(await codeOf(session.appendOps([envelope(1), { ...envelope(2), ts: -1 }]))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.appendOps([{ ...envelope(2), hlc: '' }]))).toBe('invalid_argument');
    expect(await codeOf(session.appendOps([{ ...envelope(2), ts: 1.5 }]))).toBe('invalid_argument');
    const state = await session.loadState();
    expect(state.ops).toEqual([]);
    expect(state.meta.lastSeq).toBe(0);
  });

  it('does not alias the caller buffers', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const data = new Uint8Array([1, 2, 3]);
    await session.appendOps([envelope(1, data)]);
    data[0] = 99;
    const state = await session.loadState();
    expect(state.ops[0]).toEqual(new Uint8Array([1, 2, 3]));
    state.ops[0]![0] = 77;
    expect((await session.loadState()).ops[0]).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('compacts: ops inside the snapshot are not returned again', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1), envelope(2), envelope(3)]);
    await session.writeSnapshot(2, new Uint8Array([42]));
    await session.appendOps([envelope(4)]);
    const state = await session.loadState();
    expect(state.snapshot).toEqual(new Uint8Array([42]));
    expect(state.ops).toEqual([new Uint8Array([3]), new Uint8Array([4])]);
    expect(state.meta).toMatchObject({
      snapshotOpSeq: 2,
      snapshotSchemaVersion: 1,
      lastSeq: 4,
    });
  });

  it('rejects snapshots that point outside the log or move backwards', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1), envelope(2)]);
    expect(await codeOf(session.writeSnapshot(3, new Uint8Array(1)))).toBe('invalid_argument');
    expect(await codeOf(session.writeSnapshot(-1, new Uint8Array(1)))).toBe('invalid_argument');
    expect(await codeOf(session.writeSnapshot(1.5, new Uint8Array(1)))).toBe('invalid_argument');
    await session.writeSnapshot(2, new Uint8Array([1]));
    expect(await codeOf(session.writeSnapshot(1, new Uint8Array([2])))).toBe('invalid_argument');
    // The failed writes left the snapshot alone.
    expect((await session.loadState()).snapshot).toEqual(new Uint8Array([1]));
  });

  it('stores a large snapshot byte for byte', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const big = new Uint8Array(6 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 1) big[i] = (i * 31 + 7) & 0xff;
    await session.writeSnapshot(0, big);
    const loaded = (await session.loadState()).snapshot;
    expect(loaded).not.toBeNull();
    expect(loaded!.length).toBe(big.length);
    expect(loaded!.every((byte, i) => byte === big[i])).toBe(true);
  });

  it('stores blobs content-addressed, first write wins, absent is null', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    expect(await session.getBlob(HASH)).toBeNull();
    await session.putBlob(HASH, 'image/png', new Uint8Array([1, 2]));
    await session.putBlob(HASH, 'image/png', new Uint8Array([9, 9, 9]));
    expect(await session.getBlob(HASH)).toEqual(new Uint8Array([1, 2]));
    await session.putBlob(`sha256:${'cd'.repeat(32)}`, 'image/png', new Uint8Array(0));
    expect(await session.getBlob(`sha256:${'cd'.repeat(32)}`)).toEqual(new Uint8Array(0));
    expect(
      await codeOf(session.putBlob('sha256:xyz' as BlobHash, 'image/png', new Uint8Array(1))),
    ).toBe('invalid_argument');
    expect(await codeOf(session.putBlob(HASH, 'png', new Uint8Array(1)))).toBe('invalid_argument');
    expect(await codeOf(session.getBlob('nope' as BlobHash))).toBe('invalid_argument');
  });

  it('writes the meta keys the shell allows and nothing else', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.setMeta('title', text.encode('Geometry'));
    await session.setMeta('thumbnail', new Uint8Array([1, 2, 3]));
    await session.setMeta('session_state', new Uint8Array([4]));
    await session.setMeta('actor_id', text.encode('actor-2'));
    await session.setMeta('schema_version', text.encode('2'));
    const { meta } = await session.loadState();
    expect(meta).toMatchObject({ title: 'Geometry', actorId: 'actor-2', schemaVersion: 2 });
    expect(meta.thumbnail).toEqual(new Uint8Array([1, 2, 3]));
    expect(meta.sessionState).toEqual(new Uint8Array([4]));
    expect((await platform.boards.list())[0]?.title).toBe('Geometry');

    expect(await codeOf(session.setMeta('board_id', text.encode('x')))).toBe('invalid_argument');
    expect(await codeOf(session.setMeta('created_at', text.encode('1')))).toBe('invalid_argument');
    expect(await codeOf(session.setMeta('title', new Uint8Array([0xff, 0xfe])))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.setMeta('schema_version', text.encode('+2')))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.setMeta('schema_version', text.encode('two')))).toBe(
      'invalid_argument',
    );
    expect(await codeOf(session.setMeta('actor_id', new Uint8Array(0)))).toBe('invalid_argument');
    expect(await codeOf(session.setMeta('title', text.encode('x'.repeat(2000))))).toBe('too_large');
  });

  it('schema version in meta does not change what the snapshot was written under', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.writeSnapshot(0, new Uint8Array([1]));
    await session.setMeta('schema_version', text.encode('2'));
    const { meta } = await session.loadState();
    expect(meta.schemaVersion).toBe(2);
    expect(meta.snapshotSchemaVersion).toBe(1);
  });

  it('pages unsynced ops and marks them synced', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.appendOps([envelope(1), envelope(2), envelope(3), envelope(4)]);
    const first = await session.unsyncedOps(0, 2);
    expect(first.map((e) => e.seq)).toEqual([1, 2]);
    expect(first[0]).toMatchObject({ txId: 'tx:1', actor: 'actor-1', hlc: 'h1', ts: 1_001 });
    await session.markSynced([1, 3, 99]);
    const rest = await session.unsyncedOps(0, 10);
    expect(rest.map((e) => e.seq)).toEqual([2, 4]);
    expect((await session.unsyncedOps(2, 10)).map((e) => e.seq)).toEqual([4]);
    expect(await codeOf(session.unsyncedOps(0, 0))).toBe('invalid_argument');
    expect(await codeOf(session.markSynced([0]))).toBe('invalid_argument');
  });

  it('closes: later calls fail, closing twice is fine, the board can be opened again', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    await session.close();
    await session.close();
    expect(await codeOf(session.loadState())).toBe('invalid_session');
    expect(await codeOf(session.appendOps([envelope(1)]))).toBe('invalid_session');
    const again = await platform.boards.open(A);
    await again.close();
  });

  it('lets one session write a board at a time', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const error = await platform.boards.open(A).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WebPlatformError);
    expect((error as WebPlatformError).code).toBe('busy');
    await session.close();
    await (await platform.boards.open(A)).close();
  });

  it('waits for queued writes before it closes', async () => {
    const { platform } = setup();
    const session = await newBoard(platform);
    const write = session.appendOps([envelope(1)]);
    await session.close();
    await write;
    const again = await platform.boards.open(A);
    expect((await again.loadState()).ops).toEqual([new Uint8Array([1])]);
  });

  it('works without a lock manager', async () => {
    const { platform } = setup({ locks: null });
    const first = await newBoard(platform);
    const second = await platform.boards.open(A);
    await first.close();
    await second.close();
  });
});

describe('web settings', () => {
  it('starts empty and keeps what is saved', async () => {
    const first = setup();
    expect(await first.platform.settings.load()).toEqual({});
    await first.platform.settings.save({ theme: 'dark', pen: { width: 3 } });
    const second = setup({ factory: first.factory });
    expect(await second.platform.settings.load()).toEqual({ theme: 'dark', pen: { width: 3 } });
  });

  it('replaces rather than merges, and rejects unserialisable values', async () => {
    const { platform } = setup();
    await platform.settings.save({ a: 1 });
    await platform.settings.save({ b: 2 });
    expect(await platform.settings.load()).toEqual({ b: 2 });
    expect(await codeOf(platform.settings.save(undefined as never))).toBe('invalid_argument');
  });
});

describe('web platform info', () => {
  it('describes a browser', () => {
    const { platform } = setup();
    expect(platform.info.kind).toBe('web');
    expect(platform.info.features).toEqual({ lowLatencyCanvas: false, predictedEvents: false });
  });

  it('resolves resource URLs and refuses to leave the app', () => {
    const platform = createWebPlatform({
      indexedDB: new IDBFactory(),
      resourceBase: 'https://example.test/app/index.html',
    });
    expect(platform.workers.resourceUrl('fonts/a.woff2')).toBe(
      'https://example.test/app/fonts/a.woff2',
    );
    expect(() => platform.workers.resourceUrl('../x')).toThrow(/parent/);
    expect(() => platform.workers.resourceUrl('%2e%2e/x')).toThrow(/parent/);
    expect(() => platform.workers.resourceUrl('https://evil.test/x')).toThrow(/relative/);
    expect(() => platform.workers.plot()).toThrow(/worker/);
  });
});

describe('web file names', () => {
  const nameFor = async (defaultName: string | undefined): Promise<string | undefined> => {
    const { platform } = setup();
    const handle = await platform.files.pickSave(
      defaultName === undefined ? { filters: [] } : { defaultName, filters: [] },
    );
    return handle?.name;
  };

  it('drops directory parts, control characters and reserved characters', async () => {
    expect(await nameFor('a/b\\c<d>:e"f|g?h*i.dvizh')).toBe('cdefghi.dvizh');
    expect(await nameFor('C:\\Users\\x\\My\u0000 Board\u001f\n\t.dvizh')).toBe('My Board.dvizh');
    expect(await nameFor('  spaced.dvizh  ')).toBe('spaced.dvizh');
  });

  it('keeps characters just above the control range and non-BMP letters', async () => {
    expect(await nameFor('\u0020a \u{1F600} \u00e9.dvizh')).toBe('a \u{1F600} \u00e9.dvizh');
  });

  it('falls back when nothing usable is left', async () => {
    expect(await nameFor(undefined)).toBe('board.dvizh');
    expect(await nameFor('')).toBe('board.dvizh');
    expect(await nameFor('..')).toBe('board.dvizh');
    expect(await nameFor('.')).toBe('board.dvizh');
    expect(await nameFor('<>:"|?*\u0000')).toBe('board.dvizh');
    expect(await nameFor('dir/')).toBe('board.dvizh');
  });
});
