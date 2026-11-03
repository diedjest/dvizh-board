import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DocStore,
  PersistenceQueue,
  decodeOps,
  encodeOps,
  type Op,
  type OpEnvelope,
  type PatchBatch,
} from '../src/index';
import {
  cmdArb,
  node,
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
const B = 'item:b';

function store(options: ConstructorParameters<typeof DocStore>[0] = {}): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...options });
}

/** Ops as `kind id path=value`, stamps stripped. */
function show(envelopes: readonly OpEnvelope[]): string[] {
  return envelopes.flatMap((e) =>
    e.ops.map((op) =>
      op.o === 'set' ? `set ${op.id} ${op.path}=${JSON.stringify(op.val)}` : `${op.o} ${op.id}`,
    ),
  );
}

function setup(now = () => 1_700_000_000_000): { s: DocStore; q: PersistenceQueue } {
  const s = store({ actorId: 'me', now });
  const q = new PersistenceQueue({ actor: 'me', now });
  q.attach(s);
  return { s, q };
}

describe('PersistenceQueue envelopes', () => {
  it('carries txId, actor, hlc and ts for each transaction', () => {
    let clock = 5000;
    const s = store({ actorId: 'dev', now: () => clock });
    const q = new PersistenceQueue({ actor: 'dev', now: () => clock });
    q.attach(s);
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));

    s.transact((tx) => {
      tx.put(shape(A));
      tx.put(shape(B));
    });
    clock = 5100;
    s.transact((tx) => tx.update(A, { x: 4 }));

    const out = q.flush();
    expect(out).toHaveLength(2);
    expect(out.map((e) => e.txId)).toStrictEqual(batches.map((b) => b.txId));
    expect(out.map((e) => e.actor)).toStrictEqual(['dev', 'dev']);
    expect(out.map((e) => e.ts)).toStrictEqual([5000, 5100]);
    // The envelope stamp is the newest stamp among the transaction's ops.
    expect(out[0]?.hlc).toBe(batches[0]?.ops[1]?.hlc);
    expect(out[1]?.hlc).toBe(batches[1]?.ops[0]?.hlc);
    expect((out[1]?.hlc as string) > (out[0]?.hlc as string)).toBe(true);
    expect(Object.isFrozen(out[0])).toBe(true);
    expect(Object.isFrozen(out[0]?.ops)).toBe(true);
  });

  it('flush empties the queue and an empty queue flushes nothing', () => {
    const { s, q } = setup();
    expect(q.flush()).toHaveLength(0);
    s.transact((tx) => tx.put(shape(A)));
    expect(q.size).toBe(1);
    expect(q.flush()).toHaveLength(1);
    expect(q.size).toBe(0);
    expect(q.flush()).toHaveLength(0);
  });

  it('rejects an unusable actor id', () => {
    expect(() => new PersistenceQueue({ actor: '' })).toThrow(RangeError);
    expect(() => new PersistenceQueue({ actor: 'a b' })).toThrow(RangeError);
  });

  it('ignores snapshot loads and remote batches', () => {
    const { s, q } = setup();
    s.loadSnapshot({ schemaVersion: 1, records: [shape(A)] });
    s.applyRemote([{ o: 'remove', id: A, hlc: '000000000000001-000000-peer' }]);
    expect(q.size).toBe(0);
    expect(q.flush()).toHaveLength(0);
  });

  it('queues undo and redo: the log only moves forward', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    q.flush();
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.undo();
    // The undo is a new forward op carrying the old value, not a rewind of the log.
    expect(show(q.flush())).toStrictEqual(['set item:a props.w=1']);
    s.redo();
    expect(show(q.flush())).toStrictEqual(['set item:a props.w=2']);
  });

  it('stops queueing after the unsubscribe function is called', () => {
    const s = store();
    const q = new PersistenceQueue({ actor: 'me' });
    const off = q.attach(s);
    s.transact((tx) => tx.put(shape(A)));
    off();
    s.transact((tx) => tx.put(shape(B)));
    expect(q.size).toBe(1);
  });

  it('tells the scheduler once when the queue goes from empty to pending', () => {
    let pings = 0;
    const s = store();
    const q = new PersistenceQueue({ actor: 'me', onPending: () => pings++ });
    q.attach(s);
    s.transact((tx) => tx.put(shape(A)));
    s.transact((tx) => tx.update(A, { x: 1 }));
    expect(pings).toBe(1);
    q.flush();
    s.transact((tx) => tx.update(A, { x: 2 }));
    expect(pings).toBe(2);
  });

  it('encodes into the oplog data blob', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { bytes: new Uint8Array([9, 8, 7]) })));
    const env = q.flush()[0] as OpEnvelope;
    expect(decodeOps(encodeOps(env.ops))).toStrictEqual(env.ops);
  });
});

describe('PersistenceQueue coalescing', () => {
  it('keeps only the latest value per (record, field)', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(node('node:p', { x: 0, y: 0 })));
    q.flush();
    for (let i = 1; i <= 100; i++) {
      s.transact((tx) => tx.update('node:p', { def: { x: i, y: -i } }));
    }
    expect(q.size).toBe(2);
    const out = q.flush();
    expect(show(out)).toStrictEqual(['set node:p def.x=100', 'set node:p def.y=-100']);
    // Both survive in the last transaction's envelope; the 99 older envelopes emptied out.
    expect(out).toHaveLength(1);
  });

  it('keeps the txId of the transaction that wrote each surviving op', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { w: 1, h: 1 })));
    q.flush();
    const ids: string[] = [];
    s.subscribe((b) => ids.push(b.txId));
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.transact((tx) => tx.updateProps(A, { h: 2 }));
    s.transact((tx) => tx.updateProps(A, { w: 3 }));
    const out = q.flush();
    expect(out.map((e) => e.txId)).toStrictEqual([ids[1], ids[2]]);
    expect(show(out)).toStrictEqual(['set item:a props.h=2', 'set item:a props.w=3']);
  });

  it('a put supersedes pending sets of the record; sets after it still follow it', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.transact((tx) => tx.updateProps(A, { w: 3 }));
    // The put's own record stays as written; w=2 was replaced by w=3, which follows the put.
    expect(show(q.flush())).toStrictEqual(['put item:a', 'set item:a props.w=3']);
  });

  it('a remove supersedes everything pending for the record but is itself kept', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    q.flush();
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.transact((tx) => tx.update(A, { x: 5 }));
    s.transact((tx) => tx.remove(A));
    expect(show(q.flush())).toStrictEqual(['remove item:a']);

    // Created and removed inside one window: the remove stays, because the record may already
    // exist in storage; removing a missing record is harmless.
    s.transact((tx) => tx.put(shape(B)));
    s.transact((tx) => tx.remove(B));
    expect(show(q.flush())).toStrictEqual(['remove item:b']);
  });

  it('a record removed then created again becomes one put', () => {
    const { s, q } = setup();
    s.transact((tx) => tx.put(shape(A, { w: 1 })));
    q.flush();
    s.transact((tx) => tx.remove(A));
    s.transact((tx) => tx.put(shape(A, { w: 9 })));
    expect(show(q.flush())).toStrictEqual(['put item:a']);
  });

  it('leaves other records alone', () => {
    const { s, q } = setup();
    s.transact((tx) => {
      tx.put(shape(A, { w: 1 }));
      tx.put(shape(B, { w: 1 }));
    });
    q.flush();
    s.transact((tx) => tx.updateProps(A, { w: 2 }));
    s.transact((tx) => tx.updateProps(B, { w: 2 }));
    s.transact((tx) => tx.updateProps(A, { w: 3 }));
    expect(show(q.flush())).toStrictEqual(['set item:b props.w=2', 'set item:a props.w=3']);
  });

  it('a field named like another record or path cannot collide with it', () => {
    const { s, q } = setup();
    s.transact((tx) => {
      tx.put(shape('item:a', { 'b.c': 1 }));
      tx.put(shape('item:a.b', { c: 1 }));
    });
    q.flush();
    s.transact((tx) => tx.updateProps('item:a' as never, { 'b.c': 2 }));
    s.transact((tx) => tx.updateProps('item:a.b' as never, { c: 3 }));
    expect(q.size).toBe(2);
  });
});

describe('PersistenceQueue replay', () => {
  const seedArb = fc.array(cmdArb, { maxLength: 8 });
  const opts: RunOptions = { mode: 'free' };
  type Action =
    | { a: 'tx'; script: Script }
    | { a: 'undo' }
    | { a: 'redo' }
    | { a: 'flush' }
    | { a: 'drag'; scripts: Script[] };
  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 6,
      arbitrary: scriptArb(['user', 'system']).map((script) => ({ a: 'tx' as const, script })),
    },
    { weight: 1, arbitrary: fc.constant({ a: 'undo' as const }) },
    { weight: 1, arbitrary: fc.constant({ a: 'redo' as const }) },
    { weight: 2, arbitrary: fc.constant({ a: 'flush' as const }) },
    {
      weight: 1,
      arbitrary: fc.array(scriptArb(['user']), { maxLength: 4 }).map((scripts) => ({
        a: 'drag' as const,
        scripts,
      })),
    },
  );

  it('coalesced envelopes replay to the same document as the uncoalesced ops, never more ops', () => {
    fc.assert(
      fc.property(seedArb, fc.array(actionArb, { maxLength: 30 }), (seedCmds, actions) => {
        const live = store({ actorId: 'me' });
        const start = seed(live, seedCmds, 'free');
        const queue = new PersistenceQueue({ actor: 'me' });
        queue.attach(live);
        const raw: Op[] = [];
        live.subscribe((b) => raw.push(...b.ops));

        const fromQueue = store({ actorId: 'disk' });
        fromQueue.loadSnapshot(start);
        const fromRaw = store({ actorId: 'raw' });
        fromRaw.loadSnapshot(start);
        let sent = 0;
        const flush = (): void => {
          const envelopes = queue.flush();
          const coalesced = envelopes.flatMap((e) => [...e.ops]);
          // Storage receives each envelope in order; the raw replica gets every op unfiltered.
          for (const e of envelopes) fromQueue.applyRemote(e.ops);
          fromRaw.applyRemote(raw.slice(sent));
          expect(coalesced.length).toBeLessThanOrEqual(raw.length - sent);
          sent = raw.length;
          expect(fromQueue.getSnapshot().records).toStrictEqual(live.getSnapshot().records);
          expect(fromRaw.getSnapshot().records).toStrictEqual(live.getSnapshot().records);
        };

        for (const act of actions) {
          switch (act.a) {
            case 'tx':
              try {
                live.transact((tx) => runScript(tx, act.script, opts), {
                  origin: act.script.origin,
                });
              } catch (error) {
                expect((error as Error).message).toBe('boom');
              }
              break;
            case 'undo':
              live.undo();
              break;
            case 'redo':
              live.redo();
              break;
            case 'flush':
              flush();
              break;
            case 'drag': {
              const m = live.mark('d');
              for (const script of act.scripts) {
                try {
                  live.transact((tx) => runScript(tx, script, opts));
                } catch (error) {
                  expect((error as Error).message).toBe('boom');
                }
              }
              live.squashToMark(m);
            }
          }
        }
        flush();
      }),
      RUNS,
    );
  });
});
