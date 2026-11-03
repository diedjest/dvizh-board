import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DocStore, PersistenceQueue, type MarkId, type PatchBatch } from '../src/index';
import {
  DEFAULT_VIEW,
  cmdArb,
  node,
  plane,
  replay,
  runScript,
  scriptArb,
  seed,
  shape,
  snapshot,
  throwingListener,
  type RunOptions,
  type Script,
} from './helpers';

const RUNS = { numRuns: 150 };
const POINT = 'node:point';

function store(options: ConstructorParameters<typeof DocStore>[0] = {}): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...options });
}

function collect(s: DocStore): PatchBatch[] {
  const batches: PatchBatch[] = [];
  s.subscribe((b) => batches.push(b));
  return batches;
}

function bare(batch: PatchBatch | undefined): unknown[] {
  return (batch?.ops ?? []).map((op) =>
    Object.fromEntries(Object.entries(op).filter(([key]) => key !== 'hlc')),
  );
}

function pointDef(s: DocStore): Record<string, unknown> {
  return (s.get(POINT as never) as unknown as { def: Record<string, unknown> }).def;
}

/** A store holding one free point, with its creation as the only undo step. */
function withPoint(options?: ConstructorParameters<typeof DocStore>[0]): DocStore {
  const s = store(options);
  s.transact((tx) => tx.put(node(POINT, { x: 0, y: 0 })), { label: 'create' });
  return s;
}

function drag(s: DocStore, steps: number): void {
  for (let i = 1; i <= steps; i++) {
    s.transact((tx) => tx.update(POINT as never, { def: { x: i, y: i * 2 } }), { label: 'move' });
  }
}

describe('mark, squashToMark', () => {
  it('turns a 100-step drag into one undo step with coalesced ops', () => {
    const s = withPoint();
    const frames = collect(s);
    const m = s.mark('drag');
    drag(s, 100);
    // Every frame reaches subscribers while the drag runs, and each is its own step until squashed.
    expect(frames).toHaveLength(100);
    expect(pointDef(s)).toStrictEqual({ x: 100, y: 200 });

    s.squashToMark(m);
    expect(s.peekUndo()?.label).toBe('drag');
    expect(frames).toHaveLength(100); // Squashing rewrites history only; nothing is re-emitted.

    s.undo();
    expect(pointDef(s)).toStrictEqual({ x: 0, y: 0 });
    expect(frames).toHaveLength(101);
    // One batch, one op per field: not 100 batches, not 200 ops.
    expect(frames[100]?.origin).toBe('undo');
    expect(bare(frames[100])).toStrictEqual([
      { o: 'set', id: POINT, path: 'def.x', val: 0 },
      { o: 'set', id: POINT, path: 'def.y', val: 0 },
    ]);

    // The single remaining step is the creation.
    expect(s.canUndo).toBe(true);
    s.redo();
    expect(pointDef(s)).toStrictEqual({ x: 100, y: 200 });
    expect(frames).toHaveLength(102);
    expect(bare(frames[101])).toStrictEqual([
      { o: 'set', id: POINT, path: 'def.x', val: 100 },
      { o: 'set', id: POINT, path: 'def.y', val: 200 },
    ]);
    expect(s.canRedo).toBe(false);
    s.undo();
    s.undo();
    expect(s.get(POINT as never)).toBeUndefined();
    expect(s.canUndo).toBe(false);
  });

  it('feeds the persistence queue one op per field for the whole drag', () => {
    const s = withPoint();
    const queue = new PersistenceQueue({ actor: s.actorId });
    queue.attach(s);
    const m = s.mark('drag');
    drag(s, 100);
    s.squashToMark(m);
    expect(queue.size).toBe(2);
    const envelopes = queue.flush();
    const ops = envelopes.flatMap((e) => e.ops);
    expect(ops).toHaveLength(2);
    expect(ops.map((op) => (op.o === 'set' ? `${op.path}=${String(op.val)}` : op.o))).toStrictEqual(
      ['def.x=100', 'def.y=200'],
    );
  });

  it('coalesces a drag that touches several records and fields', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape('item:a', { w: 1, h: 1 }));
      tx.put(shape('item:b', { w: 1, h: 1 }));
    });
    const m = s.mark('resize');
    for (let i = 1; i <= 30; i++) {
      s.transact((tx) => {
        tx.updateProps('item:a', { w: i });
        if (i % 2 === 0) tx.updateProps('item:b', { h: i });
      });
    }
    s.squashToMark(m);
    expect(s.peekUndo()?.ids).toStrictEqual(['item:a', 'item:b']);
    const batches = collect(s);
    s.undo();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.ops).toHaveLength(2); // props.w on a, props.h on b.
  });

  it('leaves no undo step when the drag ends where it started', () => {
    const s = withPoint();
    const m = s.mark('wiggle');
    drag(s, 5);
    s.transact((tx) => tx.update(POINT as never, { def: { x: 0, y: 0 } }));
    s.squashToMark(m);
    expect(s.peekUndo()?.label).toBe('create');
    s.undo();
    expect(s.get(POINT as never)).toBeUndefined();
  });

  it('an empty interaction changes nothing, including redo', () => {
    const s = withPoint();
    s.undo();
    expect(s.canRedo).toBe(true);
    const m = s.mark('nothing');
    s.squashToMark(m);
    expect(s.canRedo).toBe(true);
    expect(s.canUndo).toBe(false);
  });

  it('groups creations, edits and removals into one step', () => {
    const s = store();
    const m = s.mark('compose');
    s.transact((tx) => tx.put(shape('item:a', { w: 1 })));
    s.transact((tx) => tx.updateProps('item:a', { w: 2 }));
    s.transact((tx) => tx.put(shape('item:b')));
    s.transact((tx) => tx.remove('item:b'));
    s.squashToMark(m);
    expect(s.peekUndo()?.ids).toStrictEqual(['item:a']); // b came and went inside the group.
    s.undo();
    expect(s.get('item:a')).toBeUndefined();
    expect(s.get('item:b')).toBeUndefined();
    expect(s.canUndo).toBe(false);
    s.redo();
    expect((s.get('item:a') as unknown as { props: { w: number } }).props.w).toBe(2);
    expect(s.get('item:b')).toBeUndefined();
  });

  it('a removal inside the group is undone to the pre-group record, not an intermediate one', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a', { w: 1 })));
    const before = s.get('item:a');
    const m = s.mark('mixed');
    s.transact((tx) => tx.updateProps('item:a', { w: 9 }));
    s.transact((tx) => tx.remove('item:a'));
    s.squashToMark(m);
    s.undo();
    expect(s.get('item:a')).toStrictEqual(before);
  });

  it('does not enforce the history limit while open, then trims on close', () => {
    const s = withPoint({ historyLimit: 5 });
    for (let i = 0; i < 4; i++) s.transact((tx) => tx.put(shape(`item:x${i}`)));
    const m = s.mark('long');
    drag(s, 40);
    s.squashToMark(m);
    s.undo();
    expect(pointDef(s)).toStrictEqual({ x: 0, y: 0 }); // The whole drag, though 40 > limit 5.

    const t = store({ historyLimit: 3 });
    for (let i = 0; i < 6; i++) t.transact((tx) => tx.put(shape(`item:s${i}`)));
    let undone = 0;
    while (t.canUndo) {
      t.undo();
      undone++;
    }
    expect(undone).toBe(3);
  });

  it('survives view-origin and remote changes made during the interaction', () => {
    const s = store();
    s.transact((tx) => tx.put(plane('item:p', { w: 10 })));
    const m = s.mark('drag');
    s.transact((tx) => tx.update('item:p', { x: 5 }));
    s.transact((tx) => tx.updateProps('item:p' as never, { view: { ...DEFAULT_VIEW, cx: 3 } }), {
      origin: 'view',
    });
    s.transact((tx) => tx.update('item:p', { x: 9 }));
    s.squashToMark(m);
    s.undo();
    const p = s.get('item:p') as unknown as { x: number; props: { view: { cx: number } } };
    expect(p.x).toBe(0);
    expect(p.props.view.cx).toBe(3); // View state is never undone (ADR-021).
  });
});

describe('bailToMark', () => {
  it('restores the state at the mark exactly', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape('item:a', { w: 1, list: [1, 2], bytes: new Uint8Array([1, 2, 3]) }));
      tx.put(node(POINT, { x: 1, y: 2 }, 'A'));
    });
    const before = s.getSnapshot();
    const m = s.mark('drag');
    s.transact((tx) => tx.update(POINT as never, { def: { x: 50, y: 60 }, name: 'B' }));
    s.transact((tx) => tx.put(shape('item:new')));
    s.transact((tx) => tx.remove('item:a'));
    s.transact((tx) => tx.put(shape('item:a', { fresh: true })));
    s.bailToMark(m);
    expect(s.getSnapshot()).toStrictEqual(before);
    expect(s.get('item:new')).toBeUndefined();
  });

  it('reaches subscribers as forward ops from the undo origin, and adds no undo step', () => {
    const s = withPoint();
    const stack = s.peekUndo();
    const m = s.mark('drag');
    drag(s, 10);
    const batches = collect(s);
    s.bailToMark(m);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.origin).toBe('undo');
    expect(bare(batches[0])).toStrictEqual([
      { o: 'set', id: POINT, path: 'def.x', val: 0 },
      { o: 'set', id: POINT, path: 'def.y', val: 0 },
    ]);
    expect(s.peekUndo()).toStrictEqual(stack);
    expect(s.canRedo).toBe(false);
    expect(pointDef(s)).toStrictEqual({ x: 0, y: 0 });
  });

  it('keeps stamps increasing across the bail, so the log only moves forward', () => {
    const s = withPoint({ now: () => 5 });
    const batches = collect(s);
    const m = s.mark('drag');
    drag(s, 5);
    s.bailToMark(m);
    const stamps = batches.flatMap((b) => b.ops.map((op) => op.hlc));
    expect([...stamps].sort()).toStrictEqual(stamps);
    expect(new Set(stamps).size).toBe(stamps.length);
  });

  it('puts the redo stack back as it was', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a')), { label: 'one' });
    s.transact((tx) => tx.put(shape('item:b')), { label: 'two' });
    s.undo();
    expect(s.peekRedo()?.label).toBe('two');
    const m = s.mark('drag');
    s.transact((tx) => tx.put(shape('item:c')));
    expect(s.canRedo).toBe(false); // A new edit during the interaction clears redo...
    s.bailToMark(m);
    expect(s.peekRedo()?.label).toBe('two'); // ...but cancelling the interaction restores it.
    s.redo();
    expect(s.get('item:b')).toBeDefined();
    expect(s.get('item:c')).toBeUndefined();
  });

  it('does nothing when nothing happened', () => {
    const s = withPoint();
    const batches = collect(s);
    s.bailToMark(s.mark('idle'));
    expect(batches).toHaveLength(0);
    expect(s.canUndo).toBe(true);
  });

  it('keeps view-origin changes and remote edits made to other fields', () => {
    const s = store();
    s.transact((tx) => tx.put(plane('item:p', { w: 10 })));
    const m = s.mark('drag');
    s.transact((tx) => tx.update('item:p', { x: 5 }));
    s.transact((tx) => tx.updateProps('item:p' as never, { view: { ...DEFAULT_VIEW, cx: 3 } }), {
      origin: 'view',
    });
    s.applyRemote([
      { o: 'set', id: 'item:p', path: 'y', val: 77, hlc: '000000000000001-000000-peer' },
    ]);
    s.bailToMark(m);
    const p = s.get('item:p') as unknown as {
      x: number;
      y: number;
      props: { view: { cx: number } };
    };
    expect(p.x).toBe(0);
    expect(p.y).toBe(77);
    expect(p.props.view.cx).toBe(3);
  });

  it('tolerates a record that disappeared remotely during the interaction', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a', { w: 1 })));
    const m = s.mark('drag');
    s.transact((tx) => tx.updateProps('item:a', { w: 2 }));
    s.applyRemote([{ o: 'remove', id: 'item:a', hlc: '000000000000009-000000-peer' }]);
    expect(() => s.bailToMark(m)).not.toThrow();
    expect(s.get('item:a')).toBeUndefined();
  });
});

describe('mark lifecycle', () => {
  it('rejects unknown and already closed marks without changing anything', () => {
    const s = withPoint();
    const m = s.mark('a');
    drag(s, 3);
    s.squashToMark(m);
    const snap = s.getSnapshot();
    expect(() => s.squashToMark(m)).toThrow(RangeError);
    expect(() => s.bailToMark(m)).toThrow(RangeError);
    expect(() => s.squashToMark('mark:999' as MarkId)).toThrow(RangeError);
    expect(s.getSnapshot()).toStrictEqual(snap);
    expect(pointDef(s)).toStrictEqual({ x: 3, y: 6 });
  });

  it('gives each mark its own id', () => {
    const s = store();
    const a = s.mark('a');
    const b = s.mark('b');
    expect(a).not.toBe(b);
  });

  it('refuses undo and redo while an interaction is open, then allows them again', () => {
    const s = withPoint();
    const m = s.mark('drag');
    drag(s, 2);
    expect(() => s.undo()).toThrow(/interaction/);
    expect(() => s.redo()).toThrow(/interaction/);
    expect(pointDef(s)).toStrictEqual({ x: 2, y: 4 });
    s.bailToMark(m);
    expect(() => s.undo()).not.toThrow();
  });

  it('cannot be used inside a transaction', () => {
    const s = withPoint();
    const m = s.mark('drag');
    expect(() =>
      s.transact(() => {
        s.mark('inner');
      }),
    ).toThrow(/transaction/);
    expect(() => s.transact(() => s.squashToMark(m))).toThrow(/transaction/);
    expect(() => s.transact(() => s.bailToMark(m))).toThrow(/transaction/);
    s.bailToMark(m); // The mark is still open.
  });

  it('nests: closing the outer mark closes the inner ones', () => {
    const s = withPoint();
    const outer = s.mark('outer');
    drag(s, 3);
    const inner = s.mark('inner');
    s.transact((tx) => tx.put(shape('item:a')));
    s.squashToMark(inner);
    s.transact((tx) => tx.put(shape('item:b')));
    s.squashToMark(outer);
    expect(() => s.squashToMark(inner)).toThrow(RangeError);
    expect(s.peekUndo()?.label).toBe('outer');
    s.undo();
    expect(s.get('item:a')).toBeUndefined();
    expect(s.get('item:b')).toBeUndefined();
    expect(pointDef(s)).toStrictEqual({ x: 0, y: 0 });

    const outer2 = s.mark('outer2');
    const inner2 = s.mark('inner2');
    s.transact((tx) => tx.put(shape('item:c')));
    s.bailToMark(outer2);
    expect(s.get('item:c')).toBeUndefined();
    expect(() => s.bailToMark(inner2)).toThrow(RangeError);
  });

  it('bailing an inner mark leaves the outer interaction running', () => {
    const s = store();
    const outer = s.mark('outer');
    s.transact((tx) => tx.put(shape('item:a')));
    const inner = s.mark('inner');
    s.transact((tx) => tx.put(shape('item:b')));
    s.bailToMark(inner);
    expect(s.get('item:b')).toBeUndefined();
    expect(s.get('item:a')).toBeDefined();
    s.squashToMark(outer);
    s.undo();
    expect(s.get('item:a')).toBeUndefined();
  });

  it('loading a snapshot drops open marks', () => {
    const s = withPoint();
    const m = s.mark('drag');
    drag(s, 2);
    s.loadSnapshot(snapshot());
    expect(() => s.squashToMark(m)).toThrow(RangeError);
    expect(() => s.undo()).not.toThrow(); // No longer blocked.
  });

  it('non-user transactions inside an interaction are not part of the group', () => {
    const s = withPoint();
    const m = s.mark('drag');
    drag(s, 2);
    s.transact((tx) => tx.put(shape('item:sys')), { origin: 'system' });
    s.bailToMark(m);
    expect(s.get('item:sys')).toBeDefined();
    expect(pointDef(s)).toStrictEqual({ x: 0, y: 0 });
  });
});

describe('interaction properties', () => {
  const seedArb = fc.array(cmdArb, { maxLength: 8 });
  const scripts = fc.array(scriptArb(['user']), { minLength: 0, maxLength: 10 });
  const opts: RunOptions = { mode: 'free' };

  function run(s: DocStore, script: Script): void {
    try {
      s.transact((tx) => runScript(tx, script, opts), { origin: script.origin });
    } catch (error) {
      expect((error as Error).message).toBe('boom');
    }
  }

  it('bail restores deep-equal state after any sequence of transactions', () => {
    fc.assert(
      fc.property(seedArb, scripts, scripts, (seedCmds, before, during) => {
        const s = store();
        seed(s, seedCmds, 'free');
        for (const script of before) run(s, script);
        const snap = s.getSnapshot();
        const undoDepth = s.peekUndo();
        const m = s.mark('group');
        for (const script of during) run(s, script);
        s.bailToMark(m);
        expect(s.getSnapshot().records).toStrictEqual(snap.records);
        expect(s.peekUndo()).toStrictEqual(undoDepth);
      }),
      RUNS,
    );
  });

  it('squash is one undo step: undo restores the start, redo restores the end', () => {
    fc.assert(
      fc.property(seedArb, scripts, scripts, (seedCmds, before, during) => {
        const s = store();
        seed(s, seedCmds, 'free');
        for (const script of before) run(s, script);
        const start = s.getSnapshot();
        const stepBefore = s.peekUndo();
        const m = s.mark('group');
        for (const script of during) run(s, script);
        const end = s.getSnapshot();
        s.squashToMark(m);
        if (JSON.stringify(end.records) === JSON.stringify(start.records)) {
          // A group that nets out to nothing leaves no step at all.
          expect(s.peekUndo()).toStrictEqual(stepBefore);
          return;
        }
        expect(s.peekUndo()?.label).toBe('group');

        const batches: PatchBatch[] = [];
        s.subscribe((b) => batches.push(b));
        s.undo();
        expect(s.getSnapshot().records).toStrictEqual(start.records);
        expect(batches.length).toBeLessThanOrEqual(1);
        // The squashed step undoes the net change: at most one op per record and field.
        const keys = (batches[0]?.ops ?? []).map((op) =>
          op.o === 'set' ? `${op.id}\0${op.path}` : op.id,
        );
        expect(new Set(keys).size).toBe(keys.length);
        s.redo();
        expect(s.getSnapshot().records).toStrictEqual(end.records);
        // The emitted undo and redo ops replay, from the end state, to the live state.
        expect(s.getSnapshot().records).toStrictEqual(replay(end, batches));
      }),
      RUNS,
    );
  });

  it('equals the stack of individual steps: squashing then undoing matches undoing each step', () => {
    fc.assert(
      fc.property(seedArb, scripts, (seedCmds, during) => {
        const squashed = store();
        const stepped = store();
        seed(squashed, seedCmds, 'free');
        seed(stepped, seedCmds, 'free');
        const m = squashed.mark('group');
        for (const script of during) {
          run(squashed, script);
          run(stepped, script);
        }
        squashed.squashToMark(m);
        // `stepped` ran the same scripts as separate steps; undo every one of them.
        for (let guard = 0; stepped.canUndo && guard < 100; guard++) stepped.undo();
        squashed.undo(); // A single undo has to be enough.
        expect(squashed.canUndo).toBe(false);
        expect(squashed.getSnapshot().records).toStrictEqual(stepped.getSnapshot().records);
      }),
      RUNS,
    );
  });
});
