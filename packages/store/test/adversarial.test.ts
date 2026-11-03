/**
 * QA adversarial tests for M02a: hostile keys and values, subscriber chaos, bounded history,
 * nested rollback and scale. They use the independent replay in `helpers.ts`.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ItemId } from '@dvizh/schema';
import { DocStore, type PatchBatch, type Snapshot } from '../src/index';
import { node, page, replay, shape, snapshot, type Plain } from './helpers';

const hostileKey = fc.constantFrom(
  '__proto__',
  'constructor',
  'toString',
  'hasOwnProperty',
  'a.b',
  'props.x',
  'def.y',
  'x y',
  'é',
  '0',
);

const hostileValue: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  fc.constant(-0),
  fc.constant(0),
  fc.integer({ min: -3, max: 3 }),
  fc.string({ maxLength: 3 }),
  fc.constant(null),
  fc.boolean(),
  fc.uint8Array({ maxLength: 4 }),
  fc.array(fc.oneof(fc.constant(Number.NaN), fc.constant(-0), fc.integer({ min: -2, max: 2 })), {
    maxLength: 3,
  }),
  fc.dictionary(hostileKey, fc.oneof(fc.constant(-0), fc.integer({ min: 0, max: 2 })), {
    maxKeys: 2,
  }),
);

const hostileProps = fc.dictionary(hostileKey, hostileValue, { maxKeys: 4 });
const hostilePatch = fc.dictionary(hostileKey, fc.oneof(hostileValue, fc.constant(undefined)), {
  maxKeys: 4,
});

type Step =
  | { k: 'put'; n: number; props: Plain }
  | { k: 'update'; n: number; props: Plain }
  | { k: 'merge'; n: number; patch: Plain }
  | { k: 'def'; n: number; def: Plain }
  | { k: 'remove'; n: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ k: fc.constant('put' as const), n: fc.nat(2), props: hostileProps }),
  fc.record({ k: fc.constant('update' as const), n: fc.nat(2), props: hostileProps }),
  fc.record({ k: fc.constant('merge' as const), n: fc.nat(2), patch: hostilePatch }),
  fc.record({ k: fc.constant('def' as const), n: fc.nat(2), def: hostileProps }),
  fc.record({ k: fc.constant('remove' as const), n: fc.nat(2) }),
);

const SHAPES = ['item:h0', 'item:h1', 'item:h2'] as const;
const NODES = ['node:h0', 'node:h1', 'node:h2'] as const;

function runStep(store: DocStore, step: Step): void {
  store.transact((tx) => {
    const sid = SHAPES[step.n % SHAPES.length] as (typeof SHAPES)[number];
    const nid = NODES[step.n % NODES.length] as (typeof NODES)[number];
    switch (step.k) {
      case 'put':
        tx.put(shape(sid, step.props));
        tx.put(node(nid, step.props));
        return;
      case 'update':
        if (tx.get(sid) !== undefined) tx.update(sid, { props: step.props } as never);
        return;
      case 'merge':
        if (tx.get(sid) !== undefined) tx.updateProps(sid as ItemId, step.patch);
        return;
      case 'def':
        if (tx.get(nid) !== undefined) tx.update(nid, { def: step.def } as never);
        return;
      case 'remove':
        tx.remove(sid);
        tx.remove(nid);
    }
  });
}

describe('hostile keys and values', () => {
  it('undo, redo and op replay hold with __proto__, dotted keys, NaN, Infinity and -0', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 14 }), (steps) => {
        const store = new DocStore();
        const start = store.getSnapshot();
        const batches: PatchBatch[] = [];
        store.subscribe((b) => batches.push(b));

        const states: Snapshot[] = [start];
        for (const step of steps) {
          const before = batches.length;
          runStep(store, step);
          if (batches.length > before) states.push(store.getSnapshot());
        }
        expect(store.getSnapshot().records).toEqual(replay(start, batches));

        for (let i = states.length - 1; i >= 1; i--) {
          store.undo();
          expect(store.getSnapshot().records).toEqual((states[i - 1] as Snapshot).records);
        }
        for (let i = 1; i < states.length; i++) {
          store.redo();
          expect(store.getSnapshot().records).toEqual((states[i] as Snapshot).records);
        }
        expect(store.getSnapshot().records).toEqual(replay(start, batches));
        // Polluting Object.prototype would be the worst outcome of a hostile key.
        expect(({} as Plain)['a']).toBeUndefined();
        expect(Object.keys(Object.prototype)).toHaveLength(0);
      }),
      { numRuns: 300 },
    );
  });

  it('keeps -0 distinct from 0 and treats NaN as unchanged', () => {
    const store = new DocStore();
    store.transact((tx) => tx.put(shape('item:z', { v: 0, n: Number.NaN })));
    const seen: PatchBatch[] = [];
    store.subscribe((b) => seen.push(b));
    const propsOf = (): Plain => (store.get('item:z') as unknown as { props: Plain }).props;

    store.transact((tx) => tx.updateProps('item:z' as ItemId, { n: Number.NaN }));
    expect(seen).toHaveLength(0);

    store.transact((tx) => tx.updateProps('item:z' as ItemId, { v: -0 }));
    expect(seen).toHaveLength(1);
    expect(Object.is(propsOf()['v'], -0)).toBe(true);
    store.undo();
    expect(Object.is(propsOf()['v'], 0)).toBe(true);
  });

  it('a failing write with an unstorable value leaves the transaction atomic', () => {
    const store = new DocStore();
    store.transact((tx) => tx.put(shape('item:a', { v: 1 })));
    const before = store.getSnapshot();
    const seen: PatchBatch[] = [];
    store.subscribe((b) => seen.push(b));
    const bad: unknown[] = [() => 1, Symbol('s'), 10n, new Date(0), new Map(), new Float32Array(1)];
    for (const value of bad) {
      expect(() =>
        store.transact((tx) => {
          tx.updateProps('item:a' as ItemId, { v: 2 });
          tx.updateProps('item:a' as ItemId, { w: value });
        }),
      ).toThrow();
      expect(store.getSnapshot().records).toStrictEqual(before.records);
    }
    expect(seen).toHaveLength(0);
    expect(store.canRedo).toBe(false);
    // The store is still usable after every failure.
    store.transact((tx) => tx.updateProps('item:a' as ItemId, { v: 3 }));
    expect(seen).toHaveLength(1);
  });

  it('survives a cyclic or absurdly deep value without partial state', () => {
    const store = new DocStore();
    store.transact((tx) => tx.put(shape('item:c', {})));
    const before = store.getSnapshot();
    const cyclic: Plain = {};
    cyclic['self'] = cyclic;
    expect(() =>
      store.transact((tx) => tx.updateProps('item:c' as ItemId, { c: cyclic })),
    ).toThrow();
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i++) deep = [deep];
    expect(() => store.transact((tx) => tx.updateProps('item:c' as ItemId, { d: deep }))).toThrow();
    expect(store.getSnapshot().records).toStrictEqual(before.records);
  });
});

describe('subscriber chaos', () => {
  it('every subscriber sees the same ordered batches, and they replay to the live state', () => {
    const reaction = fc.constantFrom('none', 'tx', 'undo', 'redo', 'throw', 'unsub-self');
    fc.assert(
      fc.property(
        fc.array(reaction, { minLength: 2, maxLength: 4 }),
        fc.array(stepArb, { minLength: 1, maxLength: 8 }),
        (reactions, steps) => {
          const errors: unknown[] = [];
          const store = new DocStore({ onListenerError: (e) => errors.push(e) });
          const start = store.getSnapshot();
          const logs: string[][] = reactions.map(() => []);
          const all: PatchBatch[][] = reactions.map(() => []);
          const allOf = (i: number): PatchBatch[] => all[i] as PatchBatch[];
          let budget = 40;
          let counter = 0;
          reactions.forEach((r, i) => {
            const off = store.subscribe((b) => {
              (logs[i] as string[]).push(b.txId);
              (all[i] as PatchBatch[]).push(b);
              if (budget-- <= 0) return;
              if (r === 'tx') {
                runStep(store, { k: 'put', n: counter++, props: { t: counter } });
              } else if (r === 'undo') store.undo();
              else if (r === 'redo') store.redo();
              else if (r === 'throw') throw new Error('listener failure');
              else if (r === 'unsub-self') off();
            });
          });
          for (const step of steps) runStep(store, step);

          // Subscribers that stayed attached saw an identical, gap-free sequence.
          const ref = reactions.findIndex((r) => r !== 'unsub-self');
          if (ref < 0) return;
          const full = logs[ref] as string[];
          expect(new Set(full).size).toBe(full.length);
          reactions.forEach((r, i) => {
            if (r === 'unsub-self') return;
            expect(logs[i]).toStrictEqual(full);
          });
          // A subscriber that stayed attached holds a faithful log of the document.
          expect(store.getSnapshot().records).toEqual(replay(start, allOf(ref)));
          for (const e of errors) expect((e as Error).message).toBe('listener failure');
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('bounded history', () => {
  it('drops the oldest steps and still undoes and redoes the newest ones exactly', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.array(stepArb, { minLength: 1, maxLength: 20 }),
        (limit, steps) => {
          const store = new DocStore({ historyLimit: limit });
          const states: Snapshot[] = [store.getSnapshot()];
          let seen = 0;
          store.subscribe(() => seen++);
          for (const step of steps) {
            const before = seen;
            runStep(store, step);
            if (seen > before) states.push(store.getSnapshot());
          }
          const kept = Math.min(limit, states.length - 1);
          for (let i = 0; i < kept; i++) {
            expect(store.canUndo).toBe(true);
            store.undo();
            expect(store.getSnapshot().records).toEqual(
              (states[states.length - 2 - i] as Snapshot).records,
            );
          }
          expect(store.canUndo).toBe(false);
          store.undo(); // No-op once empty.
          for (let i = 0; i < kept; i++) store.redo();
          expect(store.getSnapshot().records).toEqual(
            (states[states.length - 1] as Snapshot).records,
          );
          expect(store.canRedo).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('nested transactions', () => {
  it('a caught inner failure is exactly as if the inner transaction never ran', () => {
    fc.assert(
      fc.property(
        fc.array(stepArb, { maxLength: 4 }),
        fc.array(stepArb, { maxLength: 4 }),
        fc.array(stepArb, { maxLength: 4 }),
        (a, inner, c) => {
          const apply = (store: DocStore, steps: Step[]): void => {
            for (const s of steps) runStep(store, s);
          };
          const withFailure = new DocStore();
          const plain = new DocStore();
          const seen: PatchBatch[] = [];
          withFailure.subscribe((b) => seen.push(b));
          withFailure.transact(() => {
            apply(withFailure, a);
            try {
              withFailure.transact(() => {
                apply(withFailure, inner);
                throw new Error('inner');
              });
            } catch {
              // Swallowed on purpose.
            }
            apply(withFailure, c);
          });
          plain.transact(() => {
            apply(plain, a);
            apply(plain, c);
          });
          expect(withFailure.getSnapshot().records).toEqual(plain.getSnapshot().records);
          expect(seen.length).toBeLessThanOrEqual(1); // One batch for the whole outer transaction.
          expect(withFailure.canUndo).toBe(plain.canUndo);
          while (withFailure.canUndo) {
            withFailure.undo();
            plain.undo();
          }
          expect(withFailure.getSnapshot().records).toEqual(plain.getSnapshot().records);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('scale', () => {
  it('commits, undoes and redoes a transaction of 20000 records quickly', () => {
    const store = new DocStore();
    const started = Date.now();
    store.transact((tx) => {
      for (let i = 0; i < 20_000; i++) {
        tx.put(shape(`item:big${String(i).padStart(6, '0')}`, { i }));
      }
    });
    store.undo();
    expect(store.getSnapshot().records).toHaveLength(0);
    store.redo();
    expect(store.getSnapshot().records).toHaveLength(20_000);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('survives thousands of frame-rate writes to one record with bounded history', () => {
    const store = new DocStore({ historyLimit: 100 });
    store.loadSnapshot(snapshot(shape('item:drag', { x: 0 }), page('page:pg0')));
    const started = Date.now();
    for (let i = 1; i <= 5_000; i++) {
      store.transact((tx) => tx.updateProps('item:drag' as ItemId, { x: i }));
    }
    expect(Date.now() - started).toBeLessThan(5_000);
    let steps = 0;
    while (store.canUndo) {
      store.undo();
      steps++;
    }
    expect(steps).toBe(100);
    expect((store.get('item:drag') as unknown as { props: Plain }).props['x']).toBe(4_900);
  });
});
