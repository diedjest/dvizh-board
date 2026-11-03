import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DocStore, PersistenceQueue, parseHlc, type Op, type PatchBatch } from '../src/index';
import {
  DEFAULT_VIEW,
  cmdArb,
  node,
  plane,
  runScript,
  scriptArb,
  seed,
  shape,
  throwingListener,
  type RunOptions,
  type Script,
} from './helpers';

const RUNS = { numRuns: 200 };
const A = 'item:a';
const H = (n: number): string => `${String(n).padStart(15, '0')}-000000-peer`;

function store(options: ConstructorParameters<typeof DocStore>[0] = {}): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...options });
}

function collect(s: DocStore): PatchBatch[] {
  const batches: PatchBatch[] = [];
  s.subscribe((b) => batches.push(b));
  return batches;
}

const put = (id: string, rec: ReturnType<typeof shape>, n: number): Op => ({
  o: 'put',
  id,
  rec,
  hlc: H(n),
});

describe('applyRemote', () => {
  it('applies put, set and remove, in the remote origin, keeping the sender stamps', () => {
    const s = store();
    const batches = collect(s);
    const ops: Op[] = [
      put(A, shape(A, { w: 1 }), 1),
      { o: 'set', id: A, path: 'props.w', val: 2, hlc: H(2) },
      { o: 'set', id: A, path: 'x', val: 9, hlc: H(3) },
    ];
    s.applyRemote(ops);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.origin).toBe('remote');
    expect(batches[0]?.reset).toBe(false);
    expect(batches[0]?.ops).toStrictEqual(ops);
    expect(batches[0]?.ids).toStrictEqual([A]);
    const rec = s.get(A) as unknown as { x: number; props: { w: number } };
    expect(rec.x).toBe(9);
    expect(rec.props.w).toBe(2);

    s.applyRemote([{ o: 'remove', id: A, hlc: H(4) }]);
    expect(s.get(A)).toBeUndefined();
    expect(batches).toHaveLength(2);
  });

  it('bypasses undo and leaves existing history alone', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { w: 1 })), { label: 'mine' });
    s.undo();
    expect(s.canRedo).toBe(true);
    s.applyRemote([put('item:r', shape('item:r'), 1)]);
    expect(s.canRedo).toBe(true); // A remote edit does not clear redo.
    expect(s.canUndo).toBe(false); // And is not an undo step.
    s.redo();
    expect(s.peekUndo()?.label).toBe('mine');
    s.applyRemote([{ o: 'set', id: A, path: 'x', val: 3, hlc: H(2) }]);
    expect(s.peekUndo()?.label).toBe('mine');
  });

  it('a later undo of a stale step does not throw or resurrect remote deletions', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.applyRemote([{ o: 'remove', id: A, hlc: H(1) }]);
    expect(() => s.undo()).not.toThrow();
    expect(s.get(A)).toBeUndefined();
  });

  it('notifies record subscribers and keeps indexes current', () => {
    const s = store();
    let calls = 0;
    s.subscribeRecord(A, () => calls++);
    s.applyRemote([put(A, shape(A), 1)]);
    expect(calls).toBe(1);
    expect(s.query.itemsByPage('page:pg0').map((r) => r.id)).toStrictEqual([A]);
    s.applyRemote([{ o: 'set', id: A, path: 'pageId', val: 'page:other', hlc: H(2) }]);
    expect(s.query.itemsByPage('page:pg0')).toHaveLength(0);
    expect(s.query.itemsByPage('page:other').map((r) => r.id)).toStrictEqual([A]);
    s.applyRemote([{ o: 'remove', id: A, hlc: H(3) }]);
    expect(s.query.itemsByPage('page:other')).toHaveLength(0);
    expect(calls).toBe(3);
  });

  it('applies only what changes something', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    const batches = collect(s);
    s.applyRemote([
      { o: 'set', id: 'item:missing', path: 'x', val: 1, hlc: H(1) }, // Missing record.
      { o: 'remove', id: 'item:missing', hlc: H(2) }, // Missing record.
      { o: 'set', id: A, path: 'props.w', val: 1, hlc: H(3) }, // Same value.
      put(A, s.get(A) as ReturnType<typeof shape>, 4), // Same record.
    ]);
    expect(batches).toHaveLength(0);

    s.applyRemote([
      { o: 'set', id: 'item:missing', path: 'x', val: 1, hlc: H(10) },
      { o: 'set', id: A, path: 'props.w', val: 5, hlc: H(11) },
    ]);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.ops.map((op) => op.hlc)).toStrictEqual([H(11)]);
  });

  it('skips a set when the container is missing, as a merge can legally produce', () => {
    const s = store();
    s.applyRemote([put('node:n', node('node:n'), 1)]);
    const batches = collect(s);
    const bare = { ...(shape(A) as unknown as Record<string, unknown>) };
    delete bare['props'];
    s.applyRemote([put(A, bare as never, 2)]);
    s.applyRemote([{ o: 'set', id: A, path: 'props.w', val: 1, hlc: H(3) }]);
    expect(batches).toHaveLength(1); // Only the put.
  });

  it('a put over an existing record replaces it whole', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1, b: 2 })));
    s.applyRemote([put(A, shape(A, { c: 3 }), 1)]);
    expect((s.get(A) as unknown as { props: unknown }).props).toStrictEqual({ c: 3 });
  });

  it('is all-or-nothing: a malformed op leaves the document untouched', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    const before = s.getSnapshot();
    const batches = collect(s);
    const bad: unknown[] = [
      null,
      42,
      { o: 'explode', id: A, hlc: H(1) },
      { o: 'remove', id: '', hlc: H(1) },
      { o: 'remove', id: A, hlc: 'not-a-stamp' },
      { o: 'remove', id: A },
      { o: 'set', id: A, path: 'id', val: 'other', hlc: H(1) },
      { o: 'set', id: A, path: 'a.b', val: 1, hlc: H(1) },
      { o: 'set', id: A, path: '', val: 1, hlc: H(1) },
      { o: 'set', id: A, path: 'typeName', val: 'camera', hlc: H(1) },
      { o: 'set', id: A, path: 'x', val: () => 1, hlc: H(1) },
      { o: 'put', id: A, rec: { id: 'other', typeName: 'item' }, hlc: H(1) },
      { o: 'put', id: 'camera', rec: { id: 'camera', typeName: 'camera' }, hlc: H(1) },
    ];
    for (const op of bad) {
      expect(() =>
        s.applyRemote([{ o: 'set', id: A, path: 'x', val: 77, hlc: H(1) }, op as Op]),
      ).toThrow();
      expect(s.getSnapshot()).toStrictEqual(before);
    }
    expect(batches).toHaveLength(0);
    expect(() => s.applyRemote('nope' as unknown as Op[])).toThrow(TypeError);
  });

  it('cannot run inside a transaction', () => {
    const s = store();
    expect(() => s.transact(() => s.applyRemote([put(A, shape(A), 1)]))).toThrow(/transaction/);
    expect(s.get(A)).toBeUndefined();
  });

  it('does not mutate or alias the ops the caller passed in', () => {
    const s = store();
    const rec = shape(A, { list: [1, 2] });
    const op: Op = put(A, rec, 1);
    s.applyRemote([op]);
    (rec as unknown as { props: { list: number[] } }).props.list.push(3);
    expect((s.get(A) as unknown as { props: { list: number[] } }).props.list).toStrictEqual([1, 2]);
  });

  it('moves the local clock past remote stamps, so later local ops order after them', () => {
    const s = store({ actorId: 'me', now: () => 1000 });
    const far = `${String(5_000_000).padStart(15, '0')}-000007-peer`;
    s.applyRemote([{ o: 'remove', id: A, hlc: far }, put(A, shape(A), 1)]);
    const batches = collect(s);
    s.transact((tx) => tx.update(A, { x: 3 }));
    const local = batches[0]?.ops[0]?.hlc as string;
    expect(local > far).toBe(true);
    expect(parseHlc(local)?.actor).toBe('me');
  });

  it('ignores a wildly future stamp for the clock, but still applies the op', () => {
    const s = store({ actorId: 'me', now: () => 1000, maxClockDriftMs: 1000 });
    const poison = `${String(900_000_000_000_000).padStart(15, '0')}-000000-peer`;
    s.applyRemote([put(A, shape(A), 1), { o: 'set', id: A, path: 'x', val: 4, hlc: poison }]);
    expect((s.get(A) as unknown as { x: number }).x).toBe(4);
    const batches = collect(s);
    s.transact((tx) => tx.update(A, { x: 5 }));
    expect(parseHlc(batches[0]?.ops[0]?.hlc)?.wall).toBe(1000);
  });

  it('is not persisted by a persistence queue (the sync layer stores remote ops itself)', () => {
    const s = store();
    const queue = new PersistenceQueue({ actor: s.actorId });
    queue.attach(s);
    s.applyRemote([put(A, shape(A), 1)]);
    expect(queue.size).toBe(0);
    s.transact((tx) => tx.update(A, { x: 1 }));
    expect(queue.size).toBe(1);
  });

  it('delivers in order when a subscriber reacts to a remote batch with a local write', () => {
    const s = store();
    const seen: string[] = [];
    s.subscribe((b) => {
      seen.push(`${b.origin}:${b.ops.length}`);
      if (b.origin === 'remote') s.transact((tx) => tx.update(A, { y: 1 }));
    });
    s.applyRemote([put(A, shape(A), 1)]);
    expect(seen).toStrictEqual(['remote:1', 'user:1']);
  });
});

describe('applyRemote replays what another store emitted', () => {
  const seedArb = fc.array(cmdArb, { maxLength: 8 });
  const opts: RunOptions = { mode: 'free' };
  type Action =
    | { a: 'tx'; script: Script }
    | { a: 'view'; pick: number }
    | { a: 'undo' }
    | { a: 'redo' }
    | { a: 'drag'; scripts: Script[]; end: 'squash' | 'bail' };
  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 5,
      arbitrary: scriptArb(['user', 'system']).map((script) => ({ a: 'tx' as const, script })),
    },
    { weight: 1, arbitrary: fc.record({ a: fc.constant('view' as const), pick: fc.nat(9) }) },
    { weight: 2, arbitrary: fc.constant({ a: 'undo' as const }) },
    { weight: 2, arbitrary: fc.constant({ a: 'redo' as const }) },
    {
      weight: 1,
      arbitrary: fc.record({
        a: fc.constant('drag' as const),
        scripts: fc.array(scriptArb(['user']), { maxLength: 4 }),
        end: fc.constantFrom('squash' as const, 'bail' as const),
      }),
    },
  );

  function tx(s: DocStore, script: Script): void {
    try {
      s.transact((t) => runScript(t, script, opts), { origin: script.origin });
    } catch (error) {
      expect((error as Error).message).toBe('boom');
    }
  }

  it('a replica fed the batches converges on the same records, indexes and ordering', () => {
    fc.assert(
      fc.property(seedArb, fc.array(actionArb, { maxLength: 25 }), (seedCmds, actions) => {
        const origin = store({ actorId: 'origin' });
        const start = seed(origin, seedCmds, 'free');
        const replica = store({ actorId: 'replica' });
        replica.loadSnapshot(start);
        origin.subscribe((b) => replica.applyRemote(b.ops));

        for (const act of actions) {
          switch (act.a) {
            case 'tx':
              tx(origin, act.script);
              break;
            case 'view': {
              const id = `item:plane${act.pick % 3}` as const;
              if (origin.get(id) !== undefined) {
                origin.transact(
                  (t) => t.updateProps(id, { view: { ...DEFAULT_VIEW, cx: act.pick } }),
                  {
                    origin: 'view',
                  },
                );
              }
              break;
            }
            case 'undo':
              origin.undo();
              break;
            case 'redo':
              origin.redo();
              break;
            case 'drag': {
              const m = origin.mark('drag');
              for (const script of act.scripts) tx(origin, script);
              if (act.end === 'squash') origin.squashToMark(m);
              else origin.bailToMark(m);
            }
          }
          expect(replica.getSnapshot().records).toStrictEqual(origin.getSnapshot().records);
        }
        expect(replica.canUndo).toBe(false);
        for (const page of ['page:pg0', 'page:pg1']) {
          expect(
            replica.query
              .itemsByPage(page)
              .map((r) => r.id)
              .sort(),
          ).toStrictEqual(
            origin.query
              .itemsByPage(page)
              .map((r) => r.id)
              .sort(),
          );
        }
      }),
      RUNS,
    );
  });

  it('delivering the same batch twice in a row changes nothing the second time', () => {
    const origin = store();
    const batches = collect(origin);
    origin.transact((t) => {
      t.put(plane('item:plane0', { w: 5 }));
      t.put(node('node:n0', { a: 1 }));
    });
    origin.transact((t) => t.update('node:n0', { def: { a: 2 } }));
    origin.transact((t) => t.remove('item:plane0'));
    const replica = store();
    const echoes = collect(replica);
    for (const b of batches) {
      replica.applyRemote(b.ops);
      const state = replica.getSnapshot();
      const seen = echoes.length;
      replica.applyRemote(b.ops); // A duplicate delivery, as a retrying transport would send.
      expect(replica.getSnapshot().records).toStrictEqual(state.records);
      expect(echoes).toHaveLength(seen); // Nothing changed, so nothing is emitted.
    }
    expect(replica.getSnapshot().records).toStrictEqual(origin.getSnapshot().records);
  });
});
