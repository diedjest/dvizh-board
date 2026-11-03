/**
 * Property tests for the M02a "done when" list, run over random transaction sequences.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DocStore, type DocRecord, type PatchBatch, type Snapshot } from '../src/index';
import {
  DEFAULT_VIEW,
  POOL,
  cmdArb,
  expectSnapshotsEqual,
  replay,
  runScript,
  scriptArb,
  seed,
  throwingListener,
  viewArb,
  type Cmd,
  type Plain,
  type RunOptions,
  type Script,
} from './helpers';

const RUNS = { numRuns: 200 };

function newStore(now?: () => number): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...(now ? { now } : {}) });
}

function attempt(store: DocStore, script: Script, opts: RunOptions): boolean {
  try {
    store.transact((tx) => runScript(tx, script, opts), { origin: script.origin });
    return true;
  } catch (error) {
    expect((error as Error).message).toBe('boom');
    return false;
  }
}

const seedArb = fc.array(cmdArb, { maxLength: 8 });
const userScripts = fc.array(scriptArb(['user']), { minLength: 1, maxLength: 12 });

describe('undo and redo', () => {
  it('undo restores deep-equal state after any sequence, and redo restores it again', () => {
    fc.assert(
      fc.property(seedArb, userScripts, (seedCmds, scripts) => {
        const store = newStore();
        const opts: RunOptions = { mode: 'free' };
        seed(store, seedCmds, 'free');
        const batches: PatchBatch[] = [];
        store.subscribe((b) => batches.push(b));

        // states[i] is the document after i undoable steps.
        const states: Snapshot[] = [store.getSnapshot()];
        for (const script of scripts) {
          const before = batches.length;
          const beforeState = store.getSnapshot();
          const ok = attempt(store, script, opts);
          if (!ok) {
            expect(batches.length).toBe(before);
            expectSnapshotsEqual(store.getSnapshot(), beforeState);
          } else if (batches.length > before) {
            states.push(store.getSnapshot());
          }
        }
        const steps = states.length - 1;
        expect(store.canUndo).toBe(steps > 0);
        expect(store.canRedo).toBe(false);

        for (let i = steps; i >= 1; i--) {
          store.undo();
          expectSnapshotsEqual(store.getSnapshot(), states[i - 1] as Snapshot);
        }
        expect(store.canUndo).toBe(false);
        expect(store.canRedo).toBe(steps > 0);

        for (let i = 1; i <= steps; i++) {
          store.redo();
          expectSnapshotsEqual(store.getSnapshot(), states[i] as Snapshot);
        }
        expect(store.canRedo).toBe(false);
        expect(store.canUndo).toBe(steps > 0);
      }),
      RUNS,
    );
  });

  it('follows a history model under any interleaving of transactions, undo and redo', () => {
    const action = fc.oneof(
      { weight: 3, arbitrary: scriptArb(['user']).map((script) => ({ a: 'tx' as const, script })) },
      { weight: 2, arbitrary: fc.constant({ a: 'undo' as const }) },
      { weight: 2, arbitrary: fc.constant({ a: 'redo' as const }) },
    );
    fc.assert(
      fc.property(
        seedArb,
        fc.array(action, { minLength: 1, maxLength: 30 }),
        (seedCmds, actions) => {
          const store = newStore();
          const opts: RunOptions = { mode: 'free' };
          seed(store, seedCmds, 'free');
          const batches: PatchBatch[] = [];
          store.subscribe((b) => batches.push(b));

          let timeline: Snapshot[] = [store.getSnapshot()];
          let at = 0;
          for (const act of actions) {
            if (act.a === 'tx') {
              const before = batches.length;
              if (attempt(store, act.script, opts) && batches.length > before) {
                timeline = [...timeline.slice(0, at + 1), store.getSnapshot()];
                at += 1;
              }
            } else if (act.a === 'undo') {
              store.undo();
              if (at > 0) at -= 1;
            } else {
              store.redo();
              if (at < timeline.length - 1) at += 1;
            }
            expectSnapshotsEqual(store.getSnapshot(), timeline[at] as Snapshot);
            expect(store.canUndo).toBe(at > 0);
            expect(store.canRedo).toBe(at < timeline.length - 1);
          }
        },
      ),
      RUNS,
    );
  });
});

describe('op log', () => {
  type Action =
    | { a: 'tx'; script: Script }
    | { a: 'view'; pick: number; view: Plain }
    | { a: 'undo' }
    | { a: 'redo' }
    | { a: 'load'; seed: Cmd[] };

  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 6,
      arbitrary: scriptArb(['user', 'user', 'system', 'migration']).map((script) => ({
        a: 'tx' as const,
        script,
      })),
    },
    {
      weight: 2,
      arbitrary: fc.record({ a: fc.constant('view' as const), pick: fc.nat(9), view: viewArb }),
    },
    { weight: 2, arbitrary: fc.constant({ a: 'undo' as const }) },
    { weight: 2, arbitrary: fc.constant({ a: 'redo' as const }) },
    {
      weight: 1,
      arbitrary: fc.record({
        a: fc.constant('load' as const),
        seed: fc.array(cmdArb, { maxLength: 6 }),
      }),
    },
  );

  function perform(store: DocStore, act: Action): void {
    switch (act.a) {
      case 'tx':
        attempt(store, act.script, { mode: 'free' });
        return;
      case 'view': {
        const planes = store
          .getSnapshot()
          .records.filter((r) => (r as { type?: string }).type === 'plane');
        if (planes.length === 0) return;
        const target = planes[act.pick % planes.length] as DocRecord;
        store.transact((tx) => tx.updateProps(target.id as `item:${string}`, { view: act.view }), {
          origin: 'view',
        });
        return;
      }
      case 'undo':
        store.undo();
        return;
      case 'redo':
        store.redo();
        return;
      case 'load':
        seed(store, act.seed, 'free');
    }
  }

  it('replaying the emitted ops over the starting snapshot equals the live state', () => {
    // The wall clock jumps around, including backwards, to check stamps still increase.
    const clock = fc.array(fc.integer({ min: 0, max: 3_000_000_000_000 }), { minLength: 1 });
    fc.assert(
      fc.property(
        seedArb,
        fc.array(actionArb, { maxLength: 30 }),
        clock,
        (seedCmds, actions, times) => {
          let tick = 0;
          const store = newStore(() => times[tick++ % times.length] as number);
          const start = seed(store, seedCmds, 'free');
          const batches: PatchBatch[] = [];
          store.subscribe((b) => batches.push(b));

          for (const act of actions) perform(store, act);

          expect(store.getSnapshot().records).toStrictEqual(replay(start, batches));

          // The log only moves forward: stamps strictly increase, even through undo and redo.
          const stamps = batches.flatMap((b) => b.ops.map((op) => op.hlc));
          for (let i = 1; i < stamps.length; i++) {
            expect((stamps[i] as string) > (stamps[i - 1] as string)).toBe(true);
          }
          const txIds = batches.map((b) => b.txId);
          expect(new Set(txIds).size).toBe(txIds.length);
          for (const b of batches) expect(b.ops.length).toBeGreaterThan(0);
        },
      ),
      RUNS,
    );
  });
});

describe('view-origin writes (ADR-021)', () => {
  type Action =
    | { a: 'tx'; script: Script }
    | { a: 'view'; pick: number; view: Plain }
    | { a: 'undo' }
    | { a: 'redo' };

  const actionArb: fc.Arbitrary<Action> = fc.oneof(
    { weight: 4, arbitrary: scriptArb(['user']).map((script) => ({ a: 'tx' as const, script })) },
    {
      weight: 3,
      arbitrary: fc.record({ a: fc.constant('view' as const), pick: fc.nat(9), view: viewArb }),
    },
    { weight: 2, arbitrary: fc.constant({ a: 'undo' as const }) },
    { weight: 2, arbitrary: fc.constant({ a: 'redo' as const }) },
  );

  /** The document without the view fields, which user history must not affect. */
  const stripView = (snap: Snapshot): unknown[] =>
    snap.records.map((r) => {
      if ((r as { type?: string }).type !== 'plane') return r;
      const props = Object.fromEntries(
        Object.entries((r as unknown as { props: Plain }).props).filter(([key]) => key !== 'view'),
      );
      return { ...r, props };
    });

  it('never enter undo history, and undoing around them does not revert them', () => {
    fc.assert(
      fc.property(seedArb, fc.array(actionArb, { maxLength: 40 }), (seedCmds, actions) => {
        const withViews = newStore();
        const control = newStore(); // Runs the same user actions and never receives a view write.
        seed(withViews, seedCmds, 'keep');
        seed(control, seedCmds, 'keep');
        const views = new Map<string, Plain>();
        const opts: RunOptions = { mode: 'keep', views };
        const viewBatches: PatchBatch[] = [];
        withViews.subscribe((b) => {
          if (b.origin === 'view') viewBatches.push(b);
        });

        for (const act of actions) {
          if (act.a === 'view') {
            const planes = withViews
              .getSnapshot()
              .records.filter((r) => (r as { type?: string }).type === 'plane');
            if (planes.length === 0) continue;
            const target = planes[act.pick % planes.length] as DocRecord;
            const before = { undo: withViews.peekUndo(), redo: withViews.peekRedo() };
            withViews.transact(
              (tx) => tx.updateProps(target.id as `item:${string}`, { view: act.view }),
              { origin: 'view' },
            );
            // A view write leaves both stacks exactly as they were.
            expect(withViews.peekUndo()).toStrictEqual(before.undo);
            expect(withViews.peekRedo()).toStrictEqual(before.redo);
            views.set(target.id, { ...act.view });
          } else if (act.a === 'tx') {
            attempt(withViews, act.script, opts);
            attempt(control, act.script, opts);
          } else if (act.a === 'undo') {
            withViews.undo();
            control.undo();
          } else {
            withViews.redo();
            control.redo();
          }

          expect(withViews.canUndo).toBe(control.canUndo);
          expect(withViews.canRedo).toBe(control.canRedo);
          expect(stripView(withViews.getSnapshot())).toStrictEqual(
            stripView(control.getSnapshot()),
          );
          // Every plane shows the latest view written to it, whatever history did.
          for (const r of withViews.getSnapshot().records) {
            if ((r as { type?: string }).type !== 'plane') continue;
            const view = (r as unknown as { props: { view: Plain } }).props.view;
            expect(view).toStrictEqual(views.get(r.id) ?? DEFAULT_VIEW);
          }
        }

        // Undo everything: the user's work disappears, the views stay.
        while (withViews.canUndo) withViews.undo();
        while (control.canUndo) control.undo();
        expect(stripView(withViews.getSnapshot())).toStrictEqual(stripView(control.getSnapshot()));
        for (const r of withViews.getSnapshot().records) {
          if ((r as { type?: string }).type !== 'plane') continue;
          const view = (r as unknown as { props: { view: Plain } }).props.view;
          expect(view).toStrictEqual(views.get(r.id) ?? DEFAULT_VIEW);
        }
        for (const b of viewBatches) {
          expect(b.ops.every((op) => op.o === 'set' && op.path === 'props.view')).toBe(true);
        }
      }),
      RUNS,
    );
  });
});

describe('failed transactions', () => {
  it('leave no partial state, no batch and no history entry', () => {
    fc.assert(
      fc.property(
        seedArb,
        fc.array(scriptArb(['user']), { maxLength: 4 }),
        fc.array(scriptArb(['user', 'system', 'migration', 'view']), {
          minLength: 1,
          maxLength: 6,
        }),
        (seedCmds, setup, failing) => {
          const store = newStore();
          seed(store, seedCmds, 'free');
          for (const script of setup)
            attempt(store, { ...script, failAfter: null }, { mode: 'free' });
          // Make an undone step so the redo stack is populated too.
          if (store.canUndo) store.undo();

          const batches: PatchBatch[] = [];
          store.subscribe((b) => batches.push(b));
          const state = store.getSnapshot();
          const history = {
            canUndo: store.canUndo,
            canRedo: store.canRedo,
            undo: store.peekUndo(),
            redo: store.peekRedo(),
          };

          for (const script of failing) {
            // Force the failure whatever the generator chose, after at least one command ran.
            const doomed: Script = { ...script, failAfter: script.failAfter ?? 1 };
            let thrown: Error | null = null;
            try {
              store.transact((tx) => runScript(tx, doomed, { mode: 'free' }), {
                origin: script.origin,
              });
            } catch (error) {
              thrown = error as Error;
            }
            // Every doomed script throws: its own 'boom', or the store rejecting a view-origin
            // write of something that is not view state.
            expect(thrown).not.toBeNull();
            expect(thrown?.message === 'boom' || thrown?.name === 'ViewOriginError').toBe(true);
            expectSnapshotsEqual(store.getSnapshot(), state);
            expect(batches).toHaveLength(0);
            expect({
              canUndo: store.canUndo,
              canRedo: store.canRedo,
              undo: store.peekUndo(),
              redo: store.peekRedo(),
            }).toStrictEqual(history);
          }
        },
      ),
      RUNS,
    );
  });

  it('roll back writes that happened before a store-side error', () => {
    fc.assert(
      fc.property(seedArb, fc.array(cmdArb, { minLength: 1, maxLength: 5 }), (seedCmds, cmds) => {
        const store = newStore();
        seed(store, seedCmds, 'free');
        const state = store.getSnapshot();
        const seen: PatchBatch[] = [];
        store.subscribe((b) => seen.push(b));
        expect(() =>
          store.transact((tx) => {
            for (const cmd of cmds)
              runScript(tx, { origin: 'user', cmds: [cmd], failAfter: null }, { mode: 'free' });
            tx.update('item:does-not-exist', { x: 1 });
          }),
        ).toThrow(/not found/);
        expectSnapshotsEqual(store.getSnapshot(), state);
        expect(seen).toHaveLength(0);
        expect(store.canRedo).toBe(false);
      }),
      RUNS,
    );
  });
});

describe('subscribers', () => {
  it('see one batch per transaction, and the right records are notified', () => {
    const action = fc.oneof(
      { weight: 5, arbitrary: scriptArb(['user', 'system', 'migration']).map((s) => ({ s })) },
      { weight: 1, arbitrary: fc.constant({ s: null }) },
    );
    fc.assert(
      fc.property(
        seedArb,
        fc.array(action, { minLength: 1, maxLength: 15 }),
        (seedCmds, actions) => {
          const store = newStore();
          seed(store, seedCmds, 'free');
          const batches: PatchBatch[] = [];
          const during: Snapshot[] = [];
          store.subscribe((b) => {
            batches.push(b);
            during.push(store.getSnapshot());
          });
          const notified = new Map<string, number>(POOL.map((id) => [id, 0]));
          for (const id of POOL)
            store.subscribeRecord(id, () => notified.set(id, (notified.get(id) ?? 0) + 1));

          for (const { s } of actions) {
            const count = batches.length;
            const counts = new Map(notified);
            const before = store.getSnapshot();
            if (s === null) {
              store.undo();
            } else if (!attempt(store, s, { mode: 'free' })) {
              expect(batches.length).toBe(count);
              continue;
            }
            const delivered = batches.length - count;
            expect(delivered).toBeLessThanOrEqual(1);
            const after = store.getSnapshot();
            if (JSON.stringify(after.records) !== JSON.stringify(before.records)) {
              expect(delivered).toBe(1); // A visible change is always announced.
            }
            const touched = new Set<string>(
              delivered === 1 ? (batches.at(-1) as PatchBatch).ids : [],
            );
            for (const id of POOL) {
              expect((notified.get(id) ?? 0) - (counts.get(id) ?? 0)).toBe(touched.has(id) ? 1 : 0);
            }
            if (delivered === 1) {
              const batch = batches.at(-1) as PatchBatch;
              expect(batch.ops.length).toBeGreaterThan(0);
              expect(new Set(batch.ids).size).toBe(batch.ids.length);
              expect(new Set(batch.ops.map((op) => op.id))).toStrictEqual(new Set(batch.ids));
              // The subscriber saw the state after the commit, not a half-applied one.
              expectSnapshotsEqual(during.at(-1) as Snapshot, after);
            }
          }
        },
      ),
      RUNS,
    );
  });
});
