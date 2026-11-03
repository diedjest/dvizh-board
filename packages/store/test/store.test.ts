import { SchemaTooNewError } from '@dvizh/schema';
import { describe, expect, it, vi } from 'vitest';
import { createOpClock } from '../src/clock';
import {
  DocStore,
  RecordNotFoundError,
  ViewOriginError,
  type DocRecord,
  type Op,
  type PatchBatch,
} from '../src/index';
import { DEFAULT_VIEW, node, page, plane, rec, shape, snapshot, throwingListener } from './helpers';

const A = 'item:a';
const B = 'item:b';
const P = 'item:plane';

function store(): DocStore {
  return new DocStore({ onListenerError: throwingListener() });
}

function collect(s: DocStore): PatchBatch[] {
  const batches: PatchBatch[] = [];
  s.subscribe((b) => batches.push(b));
  return batches;
}

/** Ops without their stamps, for readable assertions. */
function bare(batch: PatchBatch | undefined): unknown[] {
  return (batch?.ops ?? []).map((op) =>
    Object.fromEntries(Object.entries(op).filter(([key]) => key !== 'hlc')),
  );
}

function props(s: DocStore, id: string): Record<string, unknown> {
  return (s.get(id as `item:${string}`) as unknown as { props: Record<string, unknown> }).props;
}

describe('records and immutability', () => {
  it('stores, reads and removes records', () => {
    const s = store();
    expect(s.get(A)).toBeUndefined();
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    expect(s.get(A)).toStrictEqual(shape(A, { a: 1 }));
    s.transact((tx) => tx.remove(A));
    expect(s.get(A)).toBeUndefined();
  });

  it('freezes stored records at every depth', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { nested: { list: [1, { z: 2 }] } })));
    const r = s.get(A) as unknown as { props: { nested: { list: [number, { z: number }] } } };
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.props)).toBe(true);
    expect(Object.isFrozen(r.props.nested.list)).toBe(true);
    expect(Object.isFrozen(r.props.nested.list[1])).toBe(true);
    expect(() => {
      (r as unknown as { x: number }).x = 9;
    }).toThrow(TypeError);
  });

  it('copies what it is given, so callers cannot alias stored state', () => {
    const s = store();
    const input = shape(A, { list: [1, 2], bytes: new Uint8Array([1, 2, 3]) });
    s.transact((tx) => tx.put(input));
    (input as unknown as { props: { list: number[] } }).props.list.push(3);
    (input as unknown as { props: { bytes: Uint8Array } }).props.bytes[0] = 99;
    expect(props(s, A)['list']).toStrictEqual([1, 2]);
    expect(props(s, A)['bytes']).toStrictEqual(new Uint8Array([1, 2, 3]));
  });

  it('shares unchanged structure between versions', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { big: { deep: [1, 2, 3] }, small: 1 })));
    const before = props(s, A)['big'];
    s.transact((tx) => tx.updateProps(A, { small: 2 }));
    expect(props(s, A)['big']).toBe(before);
  });

  it('does not copy again a value it already owns', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { points: new Uint8Array([1, 2, 3]) })));
    const points = props(s, A)['points'];
    s.transact((tx) => tx.put(shape(B, { points })));
    expect(props(s, B)['points']).toBe(points);
  });

  it('drops undefined fields and rejects what cannot be stored', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1, gone: undefined })));
    expect(Object.keys(props(s, A))).toStrictEqual(['a']);
    for (const bad of [() => 1, new Date(), new Map(), 1n, Symbol('s'), new Float32Array(1)]) {
      expect(() => s.transact((tx) => tx.put(shape(B, { bad })))).toThrow(TypeError);
    }
    expect(() => s.transact((tx) => tx.put(shape(B, { list: [undefined] })))).toThrow(TypeError);
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(() => s.transact((tx) => tx.put(shape(B, cyclic)))).toThrow(RangeError);
    expect(s.get(B)).toBeUndefined();
  });

  it('only accepts document records with an id', () => {
    const s = store();
    expect(() => s.transact((tx) => tx.put(rec({ id: 'x:1', typeName: 'camera' })))).toThrow(
      TypeError,
    );
    expect(() => s.transact((tx) => tx.put(rec({ id: '', typeName: 'page' })))).toThrow(TypeError);
    expect(() => s.transact((tx) => tx.put(rec({ typeName: 'page' })))).toThrow(TypeError);
    expect(() => s.transact((tx) => tx.put([] as unknown as DocRecord))).toThrow(TypeError);
  });

  it('keeps a key named __proto__ as plain data', () => {
    const s = store();
    const hostile = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}') as Record<
      string,
      unknown
    >;
    s.transact((tx) => tx.put(shape(A, hostile)));
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.keys(props(s, A))).toStrictEqual(['__proto__', 'ok']);
    s.transact((tx) => tx.updateProps(A, JSON.parse('{"__proto__": 5}') as Record<string, never>));
    expect(Object.getOwnPropertyDescriptor(props(s, A), '__proto__')?.value).toBe(5);
    expect(Object.getPrototypeOf(props(s, A))).toBe(Object.prototype);
    s.undo();
    expect(Object.keys(props(s, A))).toStrictEqual(['__proto__', 'ok']);
  });
});

describe('ops (section 7.2)', () => {
  it('emits put for a new record and remove for a deleted one', () => {
    const s = store();
    const batches = collect(s);
    s.transact((tx) => tx.put(shape(A)));
    s.transact((tx) => tx.remove(A));
    expect(bare(batches[0])).toStrictEqual([{ o: 'put', id: A, rec: shape(A) }]);
    expect(bare(batches[1])).toStrictEqual([{ o: 'remove', id: A }]);
  });

  it('emits one set per changed field, one level inside props, def and style', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape(A, { a: 1, b: 2, c: { deep: 1 } }, 5));
      tx.put(node('node:n', { p: 1, q: 2 }));
    });
    const batches = collect(s);

    s.transact((tx) => tx.update(A, { x: 6, props: { a: 1, b: 3, c: { deep: 2 }, d: 4 } }));
    expect(bare(batches[0])).toStrictEqual([
      { o: 'set', id: A, path: 'x', val: 6 },
      { o: 'set', id: A, path: 'props.b', val: 3 },
      { o: 'set', id: A, path: 'props.c', val: { deep: 2 } }, // Deeper than one level: atomic.
      { o: 'set', id: A, path: 'props.d', val: 4 },
    ]);

    s.transact((tx) =>
      tx.update('node:n', { def: { p: 1 }, style: { color: 'ink', width: 3 } } as never),
    );
    expect(bare(batches[1])).toStrictEqual([
      { o: 'set', id: 'node:n', path: 'def.q', val: undefined },
      { o: 'set', id: 'node:n', path: 'style.width', val: 3 },
    ]);
  });

  it('changes a large value like points atomically', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { points: new Uint8Array([1, 2, 3, 4]) })));
    const batches = collect(s);
    s.transact((tx) => tx.updateProps(A, { points: new Uint8Array([1, 2, 3, 5]) }));
    expect(bare(batches[0])).toStrictEqual([
      { o: 'set', id: A, path: 'props.points', val: new Uint8Array([1, 2, 3, 5]) },
    ]);
  });

  it('turns a replacing put into field edits, not a whole-record op', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1, b: 1 }, 1)));
    const batches = collect(s);
    s.transact((tx) => tx.put(shape(A, { a: 1, b: 2 }, 1)));
    expect(bare(batches[0])).toStrictEqual([{ o: 'set', id: A, path: 'props.b', val: 2 }]);
    s.undo();
    expect(props(s, A)['b']).toBe(1);
  });

  it('handles a put that changes the shape of a record', () => {
    const s = store();
    s.transact((tx) => tx.put(rec({ id: A, typeName: 'item', props: 7, old: 1 })));
    const before = s.get(A);
    s.transact((tx) => tx.put(rec({ id: A, typeName: 'item', props: { a: 1 }, extra: 2 })));
    expect(s.get(A)).toStrictEqual(rec({ id: A, typeName: 'item', props: { a: 1 }, extra: 2 }));
    s.undo();
    expect(s.get(A)).toStrictEqual(before);
  });

  it('emits nothing for a change that changes nothing', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 }, 3)));
    const batches = collect(s);
    s.transact((tx) => {
      tx.update(A, { x: 3, props: { a: 1 } });
      tx.updateProps(A, { a: 1 });
      tx.put(shape(A, { a: 1 }, 3));
      tx.remove('item:missing');
    });
    expect(batches).toHaveLength(0);
    expect(s.canUndo).toBe(true); // Only the first transaction.
    s.undo();
    expect(s.canUndo).toBe(false);
  });

  it('removes a field when it is set to undefined', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1, b: 2 })));
    s.transact((tx) => tx.updateProps(A, { a: undefined }));
    expect(Object.keys(props(s, A))).toStrictEqual(['b']);
    s.undo();
    expect(props(s, A)).toStrictEqual({ a: 1, b: 2 });
  });

  it('splits paths at the first dot only, so field names may contain dots', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, {})));
    const batches = collect(s);
    s.transact((tx) => tx.updateProps(A, { 'a.b': 1 }));
    expect(bare(batches[0])).toStrictEqual([{ o: 'set', id: A, path: 'props.a.b', val: 1 }]);
    expect(props(s, A)).toStrictEqual({ 'a.b': 1 });
  });

  it('emits the net effect of a transaction, one op per changed field', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1, b: 1 })));
    const batches = collect(s);
    s.transact((tx) => {
      tx.updateProps(A, { a: 2 });
      tx.updateProps(A, { a: 3 });
      tx.updateProps(A, { b: 2 });
      tx.updateProps(A, { b: 1 }); // Back where it started: no op.
      tx.put(shape(B));
      tx.update(B, { x: 9 });
      tx.put(shape('item:c'));
      tx.remove('item:c'); // Never visible outside the transaction: no op.
    });
    expect(bare(batches[0])).toStrictEqual([
      { o: 'set', id: A, path: 'props.a', val: 3 },
      { o: 'put', id: B, rec: shape(B, {}, 9) },
    ]);
  });

  it('turns remove-then-put of one id into field edits', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 }, 1)));
    const batches = collect(s);
    s.transact((tx) => {
      tx.remove(A);
      tx.put(shape(A, { a: 2 }, 1));
    });
    expect(bare(batches[0])).toStrictEqual([{ o: 'set', id: A, path: 'props.a', val: 2 }]);
    s.transact((tx) => {
      tx.remove(A);
      tx.put(shape(A, { a: 2 }, 1));
    });
    expect(batches).toHaveLength(1); // Identical record: nothing to say.
  });

  it('freezes ops so a subscriber cannot rewrite the log', () => {
    const s = store();
    const batches = collect(s);
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    const batch = batches[0] as PatchBatch;
    expect(Object.isFrozen(batch)).toBe(true);
    expect(Object.isFrozen(batch.ops)).toBe(true);
    expect(Object.isFrozen(batch.ops[0])).toBe(true);
    expect(Object.isFrozen((batch.ops[0] as Extract<Op, { o: 'put' }>).rec)).toBe(true);
  });
});

describe('transactions', () => {
  it('returns the callback result and reads its own writes', () => {
    const s = store();
    const out = s.transact((tx) => {
      tx.put(shape(A, { a: 1 }));
      expect(tx.get(A)).toBeDefined();
      expect(s.get(A)).toBeDefined(); // The store sees the running transaction too.
      tx.updateProps(A, { a: 2 });
      return (tx.get(A) as unknown as { props: { a: number } }).props.a;
    });
    expect(out).toBe(2);
  });

  it('is invisible to readers until it commits', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    const seen: Array<DocRecord | undefined> = [];
    s.subscribeRecord(A, () => seen.push(s.get(A)));
    s.transact((tx) => {
      tx.update(A, { x: 4 });
      expect(seen).toHaveLength(0);
    });
    expect(seen).toHaveLength(1);
  });

  it('rejects writes through a transaction that has ended', () => {
    const s = store();
    let leaked: Parameters<Parameters<DocStore['transact']>[0]>[0] | undefined;
    s.transact((tx) => {
      leaked = tx;
    });
    expect(() => leaked?.put(shape(A))).toThrow(/ended/);
    expect(() => leaked?.get(A)).toThrow(/ended/);
    expect(s.get(A)).toBeUndefined();
  });

  it('rejects asynchronous callbacks and rolls them back', async () => {
    const s = store();
    const run = (): unknown => s.transact(async (tx) => tx.put(shape(A)));
    expect(run).toThrow(TypeError);
    expect(s.get(A)).toBeUndefined();
    await Promise.resolve();
  });

  it('rolls everything back when the callback throws', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    const batches = collect(s);
    expect(() =>
      s.transact((tx) => {
        tx.updateProps(A, { a: 2 });
        tx.put(shape(B));
        tx.remove(A);
        throw new Error('nope');
      }),
    ).toThrow('nope');
    expect(props(s, A)).toStrictEqual({ a: 1 });
    expect(s.get(B)).toBeUndefined();
    expect(batches).toHaveLength(0);
    expect(s.get(A)).toBeDefined();
    // The store is usable afterwards.
    s.transact((tx) => tx.put(shape(B)));
    expect(batches).toHaveLength(1);
  });

  it('joins a nested transaction, which undoes together with the outer one', () => {
    const s = store();
    const batches = collect(s);
    s.transact(
      (tx) => {
        tx.put(shape(A));
        s.transact((inner) => {
          inner.put(shape(B));
          expect(inner).toBe(tx);
        });
      },
      { label: 'both' },
    );
    expect(batches).toHaveLength(1);
    s.undo();
    expect(s.get(A)).toBeUndefined();
    expect(s.get(B)).toBeUndefined();
  });

  it('rolls back only the inner writes when a joined transaction throws and is caught', () => {
    const s = store();
    const batches = collect(s);
    s.transact((tx) => {
      tx.put(shape(A));
      expect(() =>
        s.transact((inner) => {
          inner.put(shape(B));
          inner.remove(A);
          throw new Error('inner');
        }),
      ).toThrow('inner');
      expect(tx.get(B)).toBeUndefined();
      expect(tx.get(A)).toBeDefined();
    });
    expect(s.get(A)).toBeDefined();
    expect(s.get(B)).toBeUndefined();
    // The log holds only what was kept.
    expect(bare(batches[0])).toStrictEqual([{ o: 'put', id: A, rec: shape(A) }]);
    s.undo();
    expect(s.get(A)).toBeUndefined();
  });

  it('refuses to join a transaction of another origin', () => {
    const s = store();
    expect(() =>
      s.transact(() => {
        s.transact(() => undefined, { origin: 'system' });
      }),
    ).toThrow(/Cannot join/);
    // Naming the same origin is fine.
    s.transact(() => s.transact(() => undefined, { origin: 'user' }));
  });

  it('reserves the undo and remote origins for the store itself', () => {
    const s = store();
    expect(() => s.transact(() => undefined, { origin: 'undo' })).toThrow(RangeError);
    expect(() => s.transact(() => undefined, { origin: 'remote' })).toThrow(RangeError);
  });

  it('forbids undo, redo and snapshots while a transaction runs', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    s.transact(() => {
      expect(() => s.undo()).toThrow(/inside a transaction/);
      expect(() => s.redo()).toThrow(/inside a transaction/);
      expect(() => s.getSnapshot()).toThrow(/inside a transaction/);
      expect(() => s.loadSnapshot(snapshot())).toThrow(/inside a transaction/);
    });
  });

  it('throws for writes to missing records, except remove', () => {
    const s = store();
    const missing = 'item:nope';
    expect(() => s.transact((tx) => tx.update(missing, { x: 1 }))).toThrow(RecordNotFoundError);
    expect(() => s.transact((tx) => tx.updateProps(missing, { a: 1 }))).toThrow(
      RecordNotFoundError,
    );
    s.transact((tx) => tx.remove(missing));
    expect(s.canUndo).toBe(false);
  });

  it('never lets a record change its id or typeName', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    expect(() => s.transact((tx) => tx.update(A, { id: B } as never))).toThrow(TypeError);
    expect(() => s.transact((tx) => tx.update(A, { typeName: 'node' } as never))).toThrow(
      TypeError,
    );
    s.transact((tx) => tx.update(A, { id: A, typeName: 'item', x: 2 } as never)); // Restating is fine.
    expect((s.get(A) as unknown as { x: number }).x).toBe(2);
  });

  it('only merges props into items that have props', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(page('page:pg'));
      tx.put(node('node:n'));
    });
    expect(() => s.transact((tx) => tx.updateProps('page:pg' as never, { a: 1 }))).toThrow(
      TypeError,
    );
    expect(() => s.transact((tx) => tx.updateProps('node:n' as never, { a: 1 }))).toThrow(
      TypeError,
    );
  });

  it('rejects malformed patches', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    for (const bad of [null, 5, [], 'x']) {
      expect(() => s.transact((tx) => tx.update(A, bad as never))).toThrow(TypeError);
      expect(() => s.transact((tx) => tx.updateProps(A, bad as never))).toThrow(TypeError);
    }
  });
});

describe('undo and redo', () => {
  it('only user transactions become undo steps', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:system')), { origin: 'system' });
    s.transact((tx) => tx.put(shape('item:migration')), { origin: 'migration' });
    expect(s.canUndo).toBe(false);
    s.transact((tx) => tx.put(shape(A)));
    expect(s.canUndo).toBe(true);
    s.undo();
    expect(s.canUndo).toBe(false);
    expect(s.get('item:system')).toBeDefined(); // System work is not undone.
    expect(s.get('item:migration')).toBeDefined();
  });

  it('emits new forward ops with new stamps and the undo origin', () => {
    const s = store();
    const batches = collect(s);
    s.transact((tx) => tx.put(shape(A, { a: 1 })), { label: 'draw' });
    s.transact((tx) => tx.updateProps(A, { a: 2 }));
    s.undo();
    s.redo();
    expect(batches.map((b) => b.origin)).toStrictEqual(['user', 'user', 'undo', 'undo']);
    expect(bare(batches[2])).toStrictEqual([{ o: 'set', id: A, path: 'props.a', val: 1 }]);
    expect(bare(batches[3])).toStrictEqual([{ o: 'set', id: A, path: 'props.a', val: 2 }]);
    const stamps = batches.flatMap((b) => b.ops.map((op) => op.hlc));
    expect(stamps).toStrictEqual([...stamps].sort());
    expect(new Set(stamps).size).toBe(stamps.length);
    expect(new Set(batches.map((b) => b.txId)).size).toBe(4);
  });

  it('undoes a creation by removing, and a removal by restoring the record', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    s.transact((tx) => tx.remove(A));
    s.undo();
    expect(s.get(A)).toStrictEqual(shape(A, { a: 1 }));
    s.undo();
    expect(s.get(A)).toBeUndefined();
    s.redo();
    s.redo();
    expect(s.get(A)).toBeUndefined();
  });

  it('does nothing when there is nothing to undo or redo', () => {
    const s = store();
    const batches = collect(s);
    s.undo();
    s.redo();
    expect(batches).toHaveLength(0);
    expect(s.canUndo || s.canRedo).toBe(false);
  });

  it('clears redo on a new user step, but not on view, system or empty transactions', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(plane(P));
      tx.put(shape(A));
    });
    s.transact((tx) => tx.updateProps(A, { a: 1 }));
    s.undo();
    expect(s.canRedo).toBe(true);

    s.transact((tx) => tx.updateProps(P as never, { view: { ...DEFAULT_VIEW, cx: 4 } }), {
      origin: 'view',
    });
    s.transact((tx) => tx.updateProps(A, { z: 1 }), { origin: 'system' });
    s.transact(() => undefined);
    s.transact((tx) => tx.updateProps(A, {}));
    expect(s.canRedo).toBe(true);

    s.transact((tx) => tx.updateProps(A, { a: 5 }));
    expect(s.canRedo).toBe(false);
  });

  it('keeps labels and reports what the next step touches', () => {
    const s = store();
    expect(s.peekUndo()).toBeUndefined();
    s.transact(
      (tx) => {
        tx.put(shape(A));
        tx.put(shape(B));
        tx.updateProps(A, { a: 1 });
      },
      { label: 'Make two' },
    );
    expect(s.peekUndo()).toStrictEqual({ label: 'Make two', ids: [A, B] });
    const batches = collect(s);
    s.undo();
    expect(batches[0]?.label).toBe('Make two');
    expect(s.peekUndo()).toBeUndefined();
    expect(s.peekRedo()?.label).toBe('Make two');
    expect(new Set(s.peekRedo()?.ids)).toStrictEqual(new Set([A, B]));
  });

  it('skips edits to records that were removed behind its back', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    s.transact((tx) => tx.updateProps(A, { a: 2 }));
    s.transact((tx) => tx.remove(A), { origin: 'system' });
    const batches = collect(s);
    expect(() => s.undo()).not.toThrow();
    expect(s.get(A)).toBeUndefined();
    expect(batches).toHaveLength(0); // Nothing was left to revert.
    expect(s.canRedo).toBe(false);
    s.undo(); // Reverting the creation of a record that is already gone.
    expect(s.canUndo).toBe(false);
  });

  it('does not rewrite a field a system write changed to the same value', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A, { a: 1 })));
    s.transact((tx) => tx.updateProps(A, { a: 2 }));
    s.transact((tx) => tx.updateProps(A, { a: 1 }), { origin: 'system' });
    s.undo(); // Wants to write 1; it is already 1.
    expect(props(s, A)['a']).toBe(1);
  });

  it('keeps at most historyLimit steps', () => {
    const s = new DocStore({ historyLimit: 3, onListenerError: throwingListener() });
    s.transact((tx) => tx.put(shape(A)));
    for (let i = 1; i <= 5; i++) s.transact((tx) => tx.updateProps(A, { n: i }));
    let steps = 0;
    while (s.canUndo) {
      s.undo();
      steps += 1;
    }
    expect(steps).toBe(3);
    expect(props(s, A)['n']).toBe(2);
    expect(() => new DocStore({ historyLimit: 0 })).toThrow(RangeError);
  });
});

describe('view state (ADR-021)', () => {
  const NEW_VIEW = { ...DEFAULT_VIEW, cx: 7 };

  function withPlane(): DocStore {
    const s = store();
    s.transact((tx) => tx.put(plane(P, { w: 10 })));
    return s;
  }
  const viewOf = (s: DocStore): unknown => props(s, P)['view'];

  it('are persisted, emitted and never undoable', () => {
    const s = withPlane();
    const batches = collect(s);
    s.transact((tx) => tx.updateProps(P as never, { view: NEW_VIEW }), { origin: 'view' });
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
    expect(bare(batches[0])).toStrictEqual([
      { o: 'set', id: P, path: 'props.view', val: NEW_VIEW },
    ]);
    expect(batches[0]?.origin).toBe('view');
    s.undo(); // Undoes the plane's creation only.
    expect(s.get(P)).toBeUndefined();
    expect(s.canUndo).toBe(false);
  });

  it('survive undoing user work on the same plane', () => {
    const s = withPlane();
    s.transact((tx) => tx.update(P, { x: 40 }));
    s.transact((tx) => tx.updateProps(P as never, { view: NEW_VIEW }), { origin: 'view' });
    s.undo();
    expect((s.get(P) as unknown as { x: number }).x).toBe(0);
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
    s.redo();
    expect((s.get(P) as unknown as { x: number }).x).toBe(40);
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
  });

  it('survive undoing a step that removed and re-created the plane', () => {
    const s = withPlane();
    s.transact((tx) => {
      tx.remove(P);
      tx.put(plane(P, { w: 10 }, DEFAULT_VIEW, 5));
    });
    s.transact((tx) => tx.updateProps(P as never, { view: NEW_VIEW }), { origin: 'view' });
    s.undo();
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
    expect((s.get(P) as unknown as { x: number }).x).toBe(0);
  });

  it('are kept when the plane is removed and restored by undo', () => {
    const s = withPlane();
    s.transact((tx) => tx.updateProps(P as never, { view: NEW_VIEW }), { origin: 'view' });
    s.transact((tx) => tx.remove(P));
    s.undo();
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
  });

  it('cover a scene3d camera as well', () => {
    const s = store();
    const scene = rec({
      ...(shape('item:scene', { w: 1 }) as unknown as Record<string, unknown>),
      type: 'scene3d',
      props: { w: 1, camera: { yaw: 0 } },
    });
    s.transact((tx) => tx.put(scene));
    s.transact((tx) => tx.updateProps('item:scene', { camera: { yaw: 1 } }), { origin: 'view' });
    expect(props(s, 'item:scene')['camera']).toStrictEqual({ yaw: 1 });
    expect(() =>
      s.transact((tx) => tx.updateProps('item:scene', { w: 2 }), { origin: 'view' }),
    ).toThrow(ViewOriginError);
  });

  it('may only write view fields', () => {
    const s = withPlane();
    s.transact((tx) => tx.put(shape(A)));
    const before = s.getSnapshot();
    const attempts: Array<(tx: Parameters<Parameters<DocStore['transact']>[0]>[0]) => void> = [
      (tx) => tx.put(shape(B)),
      (tx) => tx.remove(A),
      (tx) => tx.update(P, { x: 3 }),
      (tx) => tx.updateProps(P as never, { w: 3 }),
      (tx) => tx.updateProps(A, { view: NEW_VIEW }), // A shape has no view.
      (tx) => tx.updateProps(P as never, { view: NEW_VIEW, w: 3 }),
    ];
    for (const run of attempts) {
      expect(() => s.transact(run, { origin: 'view' })).toThrow(ViewOriginError);
    }
    expect(s.getSnapshot().records).toStrictEqual(before.records);
  });

  it('may restate unchanged fields without being rejected', () => {
    const s = withPlane();
    s.transact((tx) => tx.update(P, { x: 0, props: { w: 10, view: NEW_VIEW } }), {
      origin: 'view',
    });
    expect(viewOf(s)).toStrictEqual(NEW_VIEW);
  });
});

describe('subscribers', () => {
  it('receive batches in commit order even when a subscriber writes', () => {
    const s = store();
    const order: string[] = [];
    s.subscribe((b) => {
      order.push(`first:${b.label ?? ''}`);
      if (b.label === 'one') s.transact((tx) => tx.put(shape(B)), { label: 'two' });
    });
    s.subscribe((b) => order.push(`second:${b.label ?? ''}`));
    s.transact((tx) => tx.put(shape(A)), { label: 'one' });
    expect(order).toStrictEqual(['first:one', 'second:one', 'first:two', 'second:two']);
    expect(s.get(B)).toBeDefined();
  });

  it('do not stop each other when one throws, and do not undo the commit', () => {
    const onListenerError = vi.fn();
    const s = new DocStore({ onListenerError });
    const failure = new Error('bad listener');
    const good = vi.fn();
    s.subscribe(() => {
      throw failure;
    });
    s.subscribe(good);
    s.subscribeRecord(A, good);
    expect(() => s.transact((tx) => tx.put(shape(A)))).not.toThrow();
    expect(good).toHaveBeenCalledTimes(2);
    expect(onListenerError).toHaveBeenCalledWith(failure);
    expect(s.get(A)).toBeDefined();
    expect(s.canUndo).toBe(true);
  });

  it('can unsubscribe, also while a batch is being delivered', () => {
    const s = store();
    const calls: string[] = [];
    let offSecond = (): void => undefined;
    s.subscribe(() => {
      calls.push('first');
      offSecond();
    });
    offSecond = s.subscribe(() => calls.push('second'));
    const off = s.subscribeRecord(A, () => calls.push('record'));
    s.transact((tx) => tx.put(shape(A)));
    expect(calls).toStrictEqual(['first', 'record']);
    off();
    s.transact((tx) => tx.update(A, { x: 1 }));
    expect(calls).toStrictEqual(['first', 'record', 'first']);
  });

  it('notify a record subscriber once per transaction however often it changed', () => {
    const s = store();
    const spy = vi.fn();
    s.subscribeRecord(A, spy);
    s.transact((tx) => {
      tx.put(shape(A));
      tx.update(A, { x: 1 });
      tx.update(A, { x: 2 });
      tx.remove(A);
      tx.put(shape(A));
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('are told about removal, undo and redo of a record', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    const spy = vi.fn();
    s.subscribeRecord(A, spy);
    s.transact((tx) => tx.remove(A));
    s.undo();
    s.redo();
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('are not called for a transaction that throws or changes nothing', () => {
    const s = store();
    const spy = vi.fn();
    s.subscribe(spy);
    expect(() =>
      s.transact((tx) => {
        tx.put(shape(A));
        throw new Error('x');
      }),
    ).toThrow();
    s.transact(() => undefined);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('snapshots', () => {
  it('round-trip the document, sorted by id', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape(B));
      tx.put(page('page:pg'));
      tx.put(shape(A, { a: 1 }));
    });
    const snap = s.getSnapshot();
    expect(snap.records.map((r) => r.id)).toStrictEqual([A, B, 'page:pg']);
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.records)).toBe(true);

    const other = store();
    other.loadSnapshot(snap);
    expect(other.getSnapshot()).toStrictEqual(snap);
    expect(other.get(A)).toBe(s.get(A)); // Immutable records are shared, not copied.
  });

  it('clears history and announces the change as a reset batch', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape(A, { a: 1 }));
      tx.put(shape(B));
    });
    s.undo();
    s.transact((tx) => tx.put(shape(B)));
    expect(s.canUndo).toBe(true);
    const batches = collect(s);
    s.loadSnapshot(snapshot(shape(A, { a: 2 }), page('page:pg')));
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(false);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ origin: 'system', reset: true });
    expect(bare(batches[0])).toStrictEqual([
      { o: 'remove', id: B },
      { o: 'put', id: A, rec: shape(A, { a: 2 }) },
      { o: 'put', id: 'page:pg', rec: page('page:pg') },
    ]);
    expect(s.get(B)).toBeUndefined();
  });

  it('emits nothing when the loaded document is the one already there', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    const batches = collect(s);
    s.loadSnapshot(s.getSnapshot());
    expect(batches).toHaveLength(0);
    expect(s.canUndo).toBe(false);
  });

  it('rejects a bad snapshot without touching the store', () => {
    const s = store();
    s.transact((tx) => tx.put(shape(A)));
    const before = s.getSnapshot();
    const batches = collect(s);
    const bad: unknown[] = [
      null,
      { records: [] },
      { schemaVersion: 1.5, records: [] },
      { schemaVersion: 1 },
      snapshot(shape(B), shape(B)),
      snapshot(shape(B), rec({ id: 'x:1', typeName: 'selection' })),
      snapshot(shape(B), rec({ id: '', typeName: 'item' })),
      snapshot(shape(B, { fn: () => 1 })),
      { schemaVersion: 0, records: [] },
    ];
    for (const snap of bad) {
      expect(() => s.loadSnapshot(snap as never)).toThrow();
    }
    expect(() => s.loadSnapshot({ schemaVersion: 99, records: [] })).toThrow(SchemaTooNewError);
    expect(s.getSnapshot()).toStrictEqual(before);
    expect(s.canUndo).toBe(true);
    expect(batches).toHaveLength(0);
  });
});

describe('op clock', () => {
  it('stamps strictly increase when the wall clock stands still or runs backwards', () => {
    const readings = [1000, 1000, 1000, 900, 500, 1001, 1001, 0, Number.NaN, -5, 1001];
    let i = 0;
    const clock = createOpClock('me', () => readings[i++ % readings.length] as number);
    const stamps = Array.from({ length: 30 }, () => clock.next());
    for (let k = 1; k < stamps.length; k++) {
      expect((stamps[k] as string) > (stamps[k - 1] as string)).toBe(true);
    }
    expect(stamps[0]).toBe('000000000001000-000000-me');
    expect(stamps[1]).toBe('000000000001000-000001-me');
  });

  it('keeps ordering when more stamps are needed than the counter holds', () => {
    const clock = createOpClock('me', () => 5);
    let previous = clock.next();
    for (let k = 0; k < 1_000_005; k++) {
      const next = clock.next();
      if (!(next > previous)) throw new Error(`${previous} then ${next}`);
      previous = next;
    }
    expect(previous.endsWith('-me')).toBe(true);
  });

  it('puts the configured actor in every stamp', () => {
    const s = new DocStore({ actorId: 'device-7', now: () => 42 });
    const batches = collect(s);
    s.transact((tx) => tx.put(shape(A)));
    expect(batches[0]?.ops[0]?.hlc).toBe('000000000000042-000000-device-7');
    expect(() => new DocStore({ actorId: '' })).toThrow(RangeError);
  });
});
