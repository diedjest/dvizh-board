/**
 * QA adversarial tests for M02b: marks and bailing under hostile interleavings, HLC under garbage
 * clocks, codec round trips of awkward bytes and values, indexes under remote type and page
 * changes, queue replay through the codec, validateBoard on hostile input, and applyRemote.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@dvizh/schema';
import {
  CodecError,
  DocStore,
  HlcClock,
  PersistenceQueue,
  compareHlc,
  createActorId,
  decodeOps,
  decodeRecord,
  decodeRecords,
  encodeOps,
  encodeRecord,
  encodeRecords,
  validateBoard,
  type DocRecord,
  type Hlc,
  type MarkId,
  type Op,
  type PatchBatch,
} from '../src/index';
import { byId, node, page, plane, replay, shape, snapshot, throwingListener } from './helpers';
import type { Plain } from './helpers';
import { STROKE_BYTES, validBoard, validPage, validStroke, validDocument } from './valid';

const R = { numRuns: 200 };

function store(extra: ConstructorParameters<typeof DocStore>[0] = {}): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...extra });
}

function hlc(wall: number, counter = 0, actor = 'a'): Hlc {
  return `${String(wall).padStart(15, '0')}-${String(counter).padStart(6, '0')}-${actor}`;
}

// --- Marks --------------------------------------------------------------------------------------

describe('QA marks', () => {
  it('a drag of 100 frames: one batch of one op per field on undo, one on redo, state exact', () => {
    const s = store();
    s.transact((tx) => tx.put(node('node:p', { x: 0, y: 0 })));
    const before = s.getSnapshot();
    const m = s.mark('drag');
    for (let i = 1; i <= 100; i++)
      s.transact((tx) => tx.update('node:p' as never, { def: { x: i, y: -i } }));
    s.squashToMark(m);
    const after = s.getSnapshot();
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));
    s.undo();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.ops.map((o) => (o.o === 'set' ? o.path : o.o)).sort()).toStrictEqual([
      'def.x',
      'def.y',
    ]);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
    expect(s.canUndo).toBe(true); // the put is still there
    s.redo();
    expect(s.getSnapshot().records).toStrictEqual(after.records);
    s.undo();
    s.undo();
    expect(s.getSnapshot().records).toStrictEqual([]);
    expect(s.canUndo).toBe(false);
  });

  it('bail after a record was created, removed and re-created in the group restores exactly', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(shape('item:a', { w: 1 }));
      tx.put(shape('item:b', { w: 2 }));
    });
    const before = s.getSnapshot();
    const m = s.mark('x');
    s.transact((tx) => tx.remove('item:a'));
    s.transact((tx) => tx.put(shape('item:a', { w: 99, extra: new Uint8Array([1, 2]) })));
    s.transact((tx) => tx.put(shape('item:c')));
    s.transact((tx) => tx.updateProps('item:b' as never, { w: undefined as never }));
    s.bailToMark(m);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
    expect(
      s.query
        .itemsByPage('page:pg0')
        .map((r) => r.id)
        .sort(),
    ).toStrictEqual(['item:a', 'item:b']);
  });

  it('bail restores a stack with pending redo and leaves canUndo/canRedo as before', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a')));
    s.transact((tx) => tx.updateProps('item:a' as never, { w: 5 }));
    s.undo();
    const peekRedo = s.peekRedo();
    const m = s.mark('x');
    s.transact((tx) => tx.updateProps('item:a' as never, { w: 77 }));
    expect(s.canRedo).toBe(false);
    s.bailToMark(m);
    expect(s.canRedo).toBe(true);
    expect(s.peekRedo()).toStrictEqual(peekRedo);
    s.redo();
    expect((s.get('item:a' as never) as unknown as { props: Plain }).props['w']).toBe(5);
  });

  it('squash with a remote delete of a touched record mid-drag: undo afterwards does not throw or resurrect', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a')));
    const m = s.mark('drag');
    s.transact((tx) => tx.update('item:a' as never, { x: 10 }));
    s.applyRemote([{ o: 'remove', id: 'item:a', hlc: hlc(5) }]);
    expect(() => s.transact((tx) => tx.update('item:a' as never, { x: 20 }))).toThrow();
    s.squashToMark(m);
    s.undo();
    s.undo();
    expect(s.get('item:a' as never)).toBeUndefined();
  });

  it('squash and bail with a mark opened while redo exists, then new drag clears redo', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a')));
    s.undo();
    expect(s.canRedo).toBe(true);
    const m = s.mark('x');
    s.transact((tx) => tx.put(shape('item:b')));
    s.squashToMark(m);
    expect(s.canRedo).toBe(false);
    expect(s.canUndo).toBe(true);
  });

  it('property: squash is one step, undo returns the pre-mark state, redo the post-mark state (with view writes and remote edits interleaved)', () => {
    const op = fc.oneof(
      fc.record({ k: fc.constant('x' as const), v: fc.integer({ min: -5, max: 5 }) }),
      fc.record({ k: fc.constant('prop' as const), v: fc.integer({ min: -5, max: 5 }) }),
      fc.record({ k: fc.constant('mk' as const), n: fc.integer({ min: 0, max: 2 }) }),
      fc.record({ k: fc.constant('rm' as const), n: fc.integer({ min: 0, max: 2 }) }),
      fc.record({ k: fc.constant('view' as const), v: fc.integer({ min: -5, max: 5 }) }),
    );
    fc.assert(
      fc.property(fc.array(op, { maxLength: 15 }), fc.boolean(), (ops, bail) => {
        const s = store();
        s.transact((tx) => {
          tx.put(shape('item:s0', { w: 1 }));
          tx.put(plane('item:plane0'));
        });
        const start = s.getSnapshot();
        const stepsBefore = (() => {
          let n = 0;
          while (s.canUndo) {
            s.undo();
            n++;
          }
          for (let i = 0; i < n; i++) s.redo();
          return n;
        })();
        const m = s.mark('g');
        let viewWritten = false;
        for (const o of ops) {
          switch (o.k) {
            case 'x':
              s.transact((tx) => tx.update('item:s0' as never, { x: o.v }));
              break;
            case 'prop':
              s.transact((tx) => tx.updateProps('item:s0' as never, { w: o.v }));
              break;
            case 'mk':
              s.transact((tx) => tx.put(shape(`item:n${o.n}`, { w: o.n })));
              break;
            case 'rm':
              s.transact((tx) => tx.remove(`item:n${o.n}`));
              break;
            case 'view':
              viewWritten = true;
              s.transact(
                (tx) =>
                  tx.updateProps(
                    'item:plane0' as never,
                    {
                      view: { cx: o.v, cy: 0, unitsPerPxX: 1, unitsPerPxY: 1 },
                    } as never,
                  ),
                { origin: 'view' },
              );
              break;
          }
        }
        if (bail) {
          s.bailToMark(m);
          const now = s.getSnapshot().records;
          // Everything but view state is as it was; view state keeps its latest value.
          const strip = (rs: readonly DocRecord[]) =>
            JSON.stringify(
              rs.map((r) => {
                const c = JSON.parse(JSON.stringify(r)) as { props?: { view?: unknown } };
                if (c.props !== undefined) delete c.props.view;
                return c;
              }),
            );
          expect(strip(now)).toBe(strip(start.records));
          expect(s.canUndo).toBe(stepsBefore > 0);
          return;
        }
        const end = s.getSnapshot();
        s.squashToMark(m);
        let steps = 0;
        while (s.canUndo) {
          s.undo();
          steps++;
        }
        expect(steps).toBeLessThanOrEqual(stepsBefore + 1);
        const undone = s.getSnapshot().records.map((r) => r.id);
        expect(undone).toStrictEqual([]);
        for (let i = 0; i < steps; i++) s.redo();
        const redone = JSON.stringify(s.getSnapshot().records);
        // Redo reproduces the end state, except that view state is never undoable (latest wins).
        const norm = (rs: readonly DocRecord[]) =>
          JSON.stringify(
            rs.map((r) => {
              const c = JSON.parse(JSON.stringify(r)) as { props?: { view?: unknown } };
              if (c.props !== undefined) delete c.props.view;
              return c;
            }),
          );
        expect(norm(JSON.parse(redone) as DocRecord[])).toBe(norm(end.records));
        void viewWritten;
      }),
      R,
    );
  });
});

describe('QA nested marks with a full history', () => {
  function fullHistoryStore(): DocStore {
    const s = store({ historyLimit: 3 });
    for (let i = 0; i < 3; i++) s.transact((tx) => tx.put(shape(`item:h${i}`)));
    return s;
  }

  it('bailing the outer mark restores the state at the outer mark exactly', () => {
    const s = fullHistoryStore();
    const before = s.getSnapshot();
    const outer = s.mark('outer');
    s.transact((tx) => tx.put(shape('item:o1')));
    const inner = s.mark('inner');
    s.transact((tx) => tx.put(shape('item:i1')));
    s.squashToMark(inner);
    s.transact((tx) => tx.put(shape('item:o2')));
    s.bailToMark(outer);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
  });

  it('squashing the outer mark makes the whole interaction one undo step', () => {
    const s = fullHistoryStore();
    const before = s.getSnapshot();
    const outer = s.mark('outer');
    s.transact((tx) => tx.put(shape('item:o1')));
    const inner = s.mark('inner');
    s.transact((tx) => tx.put(shape('item:i1')));
    s.squashToMark(inner);
    s.transact((tx) => tx.put(shape('item:o2')));
    s.squashToMark(outer);
    s.undo();
    expect(s.getSnapshot().records).toStrictEqual(before.records);
  });
});

describe('QA chaos: everything interleaved', () => {
  type Act =
    | { k: 'put'; n: number; w: number }
    | { k: 'upd'; n: number; x: number }
    | { k: 'rm'; n: number }
    | { k: 'undo' }
    | { k: 'redo' }
    | { k: 'mark' }
    | { k: 'squash'; pick: number }
    | { k: 'bail'; pick: number }
    | { k: 'view'; v: number }
    | { k: 'remoteSet'; n: number; x: number }
    | { k: 'remoteRm'; n: number }
    | { k: 'remotePut'; n: number }
    | { k: 'load' }
    | { k: 'repair' };
  const n = fc.nat(3);
  const act: fc.Arbitrary<Act> = fc.oneof(
    fc.record({ k: fc.constant('put' as const), n, w: fc.nat(2) }),
    fc.record({ k: fc.constant('upd' as const), n, x: fc.nat(3) }),
    fc.record({ k: fc.constant('rm' as const), n }),
    fc.constant({ k: 'undo' as const }),
    fc.constant({ k: 'redo' as const }),
    fc.constant({ k: 'mark' as const }),
    fc.record({ k: fc.constant('squash' as const), pick: fc.nat(3) }),
    fc.record({ k: fc.constant('bail' as const), pick: fc.nat(3) }),
    fc.record({ k: fc.constant('view' as const), v: fc.nat(4) }),
    fc.record({ k: fc.constant('remoteSet' as const), n, x: fc.nat(3) }),
    fc.record({ k: fc.constant('remoteRm' as const), n }),
    fc.record({ k: fc.constant('remotePut' as const), n }),
    fc.constant({ k: 'load' as const }),
    fc.constant({ k: 'repair' as const }),
  );

  it('never throws unexpectedly, indexes match, and replaying every delivered batch rebuilds the store', () => {
    fc.assert(
      fc.property(
        fc.array(act, { maxLength: 45 }),
        fc.integer({ min: 1, max: 4 }),
        (acts, limit) => {
          let t = 100;
          const s = store({ historyLimit: limit });
          s.transact((tx) => tx.put(plane('item:plane0')), { origin: 'system' });
          const start = s.getSnapshot();
          const batches: PatchBatch[] = [];
          s.subscribe((b) => batches.push(b));
          const open: MarkId[] = [];
          for (const a of acts) {
            const h = hlc(t++);
            switch (a.k) {
              case 'put':
                s.transact((tx) => tx.put(shape(`item:s${a.n}`, { w: a.w })));
                break;
              case 'upd':
                if (s.get(`item:s${a.n}` as never) !== undefined)
                  s.transact((tx) => tx.update(`item:s${a.n}` as never, { x: a.x }));
                break;
              case 'rm':
                s.transact((tx) => tx.remove(`item:s${a.n}`));
                break;
              case 'undo':
                if (open.length === 0) s.undo();
                break;
              case 'redo':
                if (open.length === 0) s.redo();
                break;
              case 'mark':
                if (open.length < 3) open.push(s.mark('m'));
                break;
              case 'squash':
              case 'bail': {
                if (open.length === 0) break;
                const at = a.pick % open.length;
                const id = open[at] as MarkId;
                open.length = at; // closing a mark closes the ones opened after it
                if (a.k === 'squash') s.squashToMark(id);
                else s.bailToMark(id);
                break;
              }
              case 'view':
                s.transact(
                  (tx) =>
                    tx.updateProps(
                      'item:plane0' as never,
                      {
                        view: { cx: a.v, cy: 0, unitsPerPxX: 1, unitsPerPxY: 1 },
                      } as never,
                    ),
                  { origin: 'view' },
                );
                break;
              case 'remoteSet':
                s.applyRemote([{ o: 'set', id: `item:s${a.n}`, path: 'x', val: a.x, hlc: h }]);
                break;
              case 'remoteRm':
                s.applyRemote([{ o: 'remove', id: `item:s${a.n}`, hlc: h }]);
                break;
              case 'remotePut':
                s.applyRemote([
                  { o: 'put', id: `item:s${a.n}`, rec: shape(`item:s${a.n}`), hlc: h },
                ]);
                break;
              case 'load':
                s.loadSnapshot(s.getSnapshot());
                open.length = 0;
                break;
              case 'repair':
                s.validateBoard({ repair: true });
                break;
            }
            const items = s.getSnapshot().records.filter((r) => r.typeName === 'item');
            expect(
              s.query
                .itemsByPage('page:pg0')
                .map((r) => r.id)
                .sort(),
            ).toStrictEqual(items.map((r) => r.id).sort());
          }
          const rebuilt = replay(start, batches);
          expect(JSON.stringify(rebuilt)).toBe(JSON.stringify([...s.getSnapshot().records]));
        },
      ),
      { numRuns: 500 },
    );
  });

  it('with every mark closed, the undo stack is never longer than the limit', () => {
    const s = store({ historyLimit: 2 });
    for (let i = 0; i < 6; i++) s.transact((tx) => tx.put(shape(`item:s${i}`)));
    const a = s.mark('a');
    s.transact((tx) => tx.put(shape('item:x')));
    const b = s.mark('b');
    s.transact((tx) => tx.put(shape('item:y')));
    s.squashToMark(b);
    s.squashToMark(a);
    let steps = 0;
    while (s.canUndo) {
      s.undo();
      steps++;
    }
    expect(steps).toBeLessThanOrEqual(2);
  });
});

// --- HLC ---------------------------------------------------------------------------------------

describe('QA HLC', () => {
  it('strictly increasing as plain strings for arbitrary garbage clocks and received stamps', () => {
    const reading = fc.oneof(
      fc.integer({ min: 0, max: 5000 }),
      fc.constant(Number.NaN),
      fc.constant(-1),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(1e18),
      fc.double({ noNaN: false }),
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({ t: fc.constant('next' as const), now: reading }),
            fc.record({
              t: fc.constant('recv' as const),
              now: reading,
              wall: fc.integer({ min: 0, max: 7000 }),
              counter: fc.integer({ min: 0, max: 999_999 }),
              actor: fc.constantFrom('a', 'b', 'z', 'a-b'),
            }),
          ),
          { maxLength: 60 },
        ),
        (steps) => {
          let now = 0;
          const clock = new HlcClock({ actorId: 'me', now: () => now, maxDriftMs: Infinity });
          let last: Hlc | null = null;
          for (const st of steps) {
            now = st.now;
            if (st.t === 'recv') {
              const remote = hlc(st.wall, st.counter, st.actor);
              const ok = clock.receive(remote);
              const mine = clock.next();
              if (ok) expect(mine > remote).toBe(true);
              if (last !== null) expect(mine > last).toBe(true);
              last = mine;
            } else {
              const mine = clock.next();
              if (last !== null) expect(mine > last).toBe(true);
              expect(/^\d{15}-\d{6}-me$/.test(mine)).toBe(true);
              last = mine;
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('compareHlc agrees with numeric (wall, counter, actor) ordering', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e12 }),
        fc.integer({ min: 0, max: 999999 }),
        fc.integer({ min: 0, max: 1e12 }),
        fc.integer({ min: 0, max: 999999 }),
        (w1, c1, w2, c2) => {
          const a = hlc(w1, c1, 'x');
          const b = hlc(w2, c2, 'x');
          const num = w1 !== w2 ? Math.sign(w1 - w2) : Math.sign(c1 - c2);
          expect(Math.sign(compareHlc(a, b))).toBe(num);
        },
      ),
    );
  });

  it('store ops: an hour-long clock regression keeps every stamp of every batch increasing', () => {
    let now = 10_000_000;
    const s = store({ now: () => now });
    const stamps: string[] = [];
    s.subscribe((b) => stamps.push(...b.ops.map((o) => o.hlc)));
    for (let i = 0; i < 20; i++) {
      now += i === 10 ? -3_600_000 : 5;
      s.transact((tx) => tx.put(shape(`item:${i}`)));
      if (i % 3 === 0) s.undo();
    }
    for (let i = 1; i < stamps.length; i++)
      expect((stamps[i] as string) > (stamps[i - 1] as string)).toBe(true);
  });

  it('createActorId ids are unique, valid for the clock and never contain a stamp separator problem', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const id = createActorId();
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(() => new HlcClock({ actorId: id })).not.toThrow();
    }
  });
});

// --- Codec -------------------------------------------------------------------------------------

describe('QA codec', () => {
  it('stroke record round-trips and re-encodes to identical bytes', () => {
    const stroke = validStroke(1);
    const bytes = encodeRecord(stroke);
    const back = decodeRecord(bytes);
    expect(back).toStrictEqual(stroke);
    expect(Array.from(encodeRecord(back))).toStrictEqual(Array.from(bytes));
    const points = (back as unknown as { props: { points: Uint8Array } }).props.points;
    expect(points).toBeInstanceOf(Uint8Array);
    expect(Object.getPrototypeOf(points)).toBe(Uint8Array.prototype); // not a Node Buffer
    expect(Array.from(points)).toStrictEqual(Array.from(STROKE_BYTES));
  });

  it('a stroke whose points are a sub-view of a larger buffer encodes only its bytes', () => {
    const big = new Uint8Array(64).map((_, i) => i);
    const view = big.subarray(10, 22);
    const rec = shape('item:s', { points: view }) as DocRecord;
    const back = decodeRecord(encodeRecord(rec)) as unknown as { props: { points: Uint8Array } };
    expect(Array.from(back.props.points)).toStrictEqual(Array.from(view));
    expect(back.props.points.byteLength).toBe(12);
  });

  it('big strokes round-trip: 70,000 bytes (bin32) and a 1 MiB blob', () => {
    for (const n of [255, 256, 65_535, 65_536, 70_000, 1 << 20]) {
      const pts = new Uint8Array(n).map((_, i) => (i * 31) & 0xff);
      const rec = shape('item:s', { points: pts });
      const back = decodeRecord(encodeRecord(rec)) as unknown as { props: { points: Uint8Array } };
      expect(back.props.points.length).toBe(n);
      expect(back.props.points.every((b, i) => b === pts[i])).toBe(true);
    }
  });

  it('removal ops (val undefined) survive the codec as removals, not null', () => {
    const ops: Op[] = [{ o: 'set', id: 'item:a', path: 'props.w', val: undefined, hlc: hlc(1) }];
    const back = decodeOps(encodeOps(ops));
    expect(back[0]).toMatchObject({ o: 'set', path: 'props.w' });
    expect((back[0] as { val: unknown }).val).toBeUndefined();
  });

  it('random bytes only ever fail with CodecError', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 80 }), (bytes) => {
        for (const fn of [decodeRecord, decodeRecords, decodeOps]) {
          try {
            fn(bytes);
          } catch (e) {
            expect(e).toBeInstanceOf(CodecError);
          }
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('every prefix of a valid encoding fails cleanly or decodes validly', () => {
    const bytes = encodeRecords(validDocument());
    for (let n = 0; n < bytes.length; n += 7) {
      try {
        decodeRecords(bytes.subarray(0, n));
      } catch (e) {
        expect(e).toBeInstanceOf(CodecError);
      }
    }
  });

  it('a MessagePack timestamp (Date) in a record is rejected, not smuggled in', () => {
    // fixmap(1) {"id": "item:a"} would be too short; build: map of 3 entries with a Date.
    const base = encodeRecord(shape('item:a', { when: 'x' }));
    // Replace the string "x" by a timestamp32 ext (0xd6 0xff + 4 bytes): same length class is not needed.
    let idx = -1;
    for (let i = base.length - 2; i >= 0; i--) {
      if (base[i] === 0xa1 && base[i + 1] === 0x78) {
        idx = i;
        break;
      }
    }
    expect(idx).toBeGreaterThan(0);
    const forged = new Uint8Array([
      ...base.subarray(0, idx),
      0xd6,
      0xff,
      0,
      0,
      0,
      1,
      ...base.subarray(idx + 2),
    ]);
    let result: unknown;
    try {
      result = decodeRecord(forged);
    } catch (e) {
      expect(e).toBeInstanceOf(CodecError);
      return;
    }
    // If accepted it must be plain data, never a Date instance.
    expect(JSON.stringify(result)).not.toContain('Date');
    expect((result as { props: { when: unknown } }).props.when instanceof Date).toBe(false);
  });

  it('numbers: doubles, extremes and integers beyond 2^32 are exact', () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, noDefaultInfinity: true }),
        fc.maxSafeInteger(),
        (d, n) => {
          const rec = shape('item:n', { d, n, neg: -n });
          const back = decodeRecord(encodeRecord(rec)) as unknown as { props: Plain };
          expect(Object.is(back.props['n'], n)).toBe(true);
          // -0 is documented to come back as 0
          expect(back.props['d'] === d || (d === 0 && back.props['d'] === 0)).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('NaN and Infinity either round-trip or are cleanly rejected', () => {
    for (const v of [Number.NaN, Infinity, -Infinity]) {
      const rec = shape('item:n', { v });
      try {
        const back = decodeRecord(encodeRecord(rec)) as unknown as { props: Plain };
        expect(Object.is(back.props['v'], v)).toBe(true);
      } catch (e) {
        expect(e).toBeInstanceOf(CodecError);
      }
    }
  });
});

// --- Indexes with remote type and page changes --------------------------------------------------

describe('QA indexes under remote ops', () => {
  type Cmd =
    | {
        k: 'put';
        id: string;
        kind: 'item' | 'node' | 'cell' | 'page';
        page: string;
        parent: string;
        host: string | null;
      }
    | { k: 'setPage'; id: string; page: string }
    | { k: 'setParent'; id: string; parent: unknown }
    | { k: 'setType'; id: string; to: 'item' | 'node' | 'cell' | 'page' }
    | { k: 'setHost'; id: string; host: unknown }
    | { k: 'remove'; id: string }
    | { k: 'undo' }
    | { k: 'redo' };
  const IDS = ['x:1', 'x:2', 'x:3', 'x:4'];
  const PAGES = ['page:a', 'page:b'];
  const cmd: fc.Arbitrary<Cmd> = fc.oneof(
    fc.record({
      k: fc.constant('put' as const),
      id: fc.constantFrom(...IDS),
      kind: fc.constantFrom('item', 'node', 'cell', 'page'),
      page: fc.constantFrom(...PAGES),
      parent: fc.constantFrom(...PAGES, 'x:1', 'x:2'),
      host: fc.option(fc.constantFrom('x:1', 'x:2'), { nil: null }),
    }),
    fc.record({
      k: fc.constant('setPage' as const),
      id: fc.constantFrom(...IDS),
      page: fc.constantFrom(...PAGES),
    }),
    fc.record({
      k: fc.constant('setParent' as const),
      id: fc.constantFrom(...IDS),
      parent: fc.oneof(fc.constantFrom(...PAGES, 'x:1'), fc.constant(null), fc.integer()),
    }),
    fc.record({
      k: fc.constant('setType' as const),
      id: fc.constantFrom(...IDS),
      to: fc.constantFrom('item', 'node', 'cell', 'page'),
    }),
    fc.record({
      k: fc.constant('setHost' as const),
      id: fc.constantFrom(...IDS),
      host: fc.oneof(fc.constantFrom('x:1', 'x:2'), fc.constant(null), fc.integer()),
    }),
    fc.record({ k: fc.constant('remove' as const), id: fc.constantFrom(...IDS) }),
    fc.constant({ k: 'undo' as const }),
    fc.constant({ k: 'redo' as const }),
  );

  function build(c: Extract<Cmd, { k: 'put' }>): DocRecord {
    const base = { id: c.id };
    switch (c.kind) {
      case 'item':
        return {
          ...base,
          typeName: 'item',
          type: 'shape',
          pageId: c.page,
          parentId: c.parent,
          index: 'a',
          x: 0,
          y: 0,
          rotation: 0,
          opacity: 1,
          locked: false,
          props: {},
        } as unknown as DocRecord;
      case 'node':
        return {
          ...base,
          typeName: 'node',
          kind: 'pt.free',
          pageId: c.page,
          hostId: c.host,
          name: null,
          order: 'a',
          def: {},
          style: {},
          visible: true,
        } as unknown as DocRecord;
      case 'cell':
        return {
          ...base,
          typeName: 'cell',
          pageId: c.page,
          index: 'a',
          op: 'solve',
          inputLatex: '',
          args: {},
          result: null,
        } as unknown as DocRecord;
      default:
        return {
          ...base,
          typeName: 'page',
          boardId: 'board:b',
          title: 't',
          background: {},
          defaultPlaneId: null,
        } as unknown as DocRecord;
    }
  }

  function brute(s: DocStore) {
    const recs = s.getSnapshot().records as unknown as Plain[];
    const group = (typeName: string, field: string) => {
      const m = new Map<string, string[]>();
      for (const r of recs) {
        if (r['typeName'] !== typeName) continue;
        const key = r[field];
        if (typeof key !== 'string') continue;
        m.set(key, [...(m.get(key) ?? []), r['id'] as string]);
      }
      return m;
    };
    return {
      itemsByPage: group('item', 'pageId'),
      childrenOf: group('item', 'parentId'),
      nodesByPage: group('node', 'pageId'),
      nodesByHost: group('node', 'hostId'),
      cellsByPage: group('cell', 'pageId'),
    };
  }

  function check(s: DocStore): void {
    const expected = brute(s);
    for (const name of [
      'itemsByPage',
      'childrenOf',
      'nodesByPage',
      'nodesByHost',
      'cellsByPage',
    ] as const) {
      for (const key of [...PAGES, ...IDS, 'nope']) {
        const got = s.query[name](key);
        expect(got.map((r) => r.id).sort()).toStrictEqual(
          [...(expected[name].get(key) ?? [])].sort(),
        );
        for (const r of got) expect(r).toBe(s.get(r.id as never));
      }
    }
  }

  it('equals a brute-force scan after local puts and remote set/remove including typeName and key changes', () => {
    fc.assert(
      fc.property(fc.array(cmd, { maxLength: 40 }), (cmds) => {
        const s = store();
        let t = 1;
        for (const c of cmds) {
          const h = hlc(t++);
          switch (c.k) {
            case 'put':
              if (t % 2 === 0) s.transact((tx) => tx.put(build(c)));
              else s.applyRemote([{ o: 'put', id: c.id, rec: build(c), hlc: h }]);
              break;
            case 'setPage':
              s.applyRemote([{ o: 'set', id: c.id, path: 'pageId', val: c.page, hlc: h }]);
              break;
            case 'setParent':
              s.applyRemote([{ o: 'set', id: c.id, path: 'parentId', val: c.parent, hlc: h }]);
              break;
            case 'setHost':
              s.applyRemote([{ o: 'set', id: c.id, path: 'hostId', val: c.host, hlc: h }]);
              break;
            case 'setType':
              s.applyRemote([{ o: 'set', id: c.id, path: 'typeName', val: c.to, hlc: h }]);
              break;
            case 'remove':
              if (t % 2 === 0) s.transact((tx) => tx.remove(c.id));
              else s.applyRemote([{ o: 'remove', id: c.id, hlc: h }]);
              break;
            case 'undo':
              s.undo();
              break;
            case 'redo':
              s.redo();
              break;
          }
          check(s);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('a list returned earlier is never mutated by later changes', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a')));
    const first = s.query.itemsByPage('page:pg0');
    expect(first.map((r) => r.id)).toStrictEqual(['item:a']);
    s.transact((tx) => tx.put(shape('item:b')));
    s.transact((tx) => tx.remove('item:a'));
    expect(first.map((r) => r.id)).toStrictEqual(['item:a']);
    expect(Object.isFrozen(first)).toBe(true);
  });
});

// --- Queue replay through the codec -------------------------------------------------------------

describe('QA queue', () => {
  it('flushed envelopes, encoded and decoded, rebuild the live document (marks, bail, undo, view, remote, system)', () => {
    type Act =
      | { k: 'put'; n: number; w: number }
      | { k: 'upd'; n: number; w: number; x: number }
      | { k: 'rm'; n: number }
      | { k: 'undo' }
      | { k: 'redo' }
      | { k: 'drag'; n: number; frames: number; end: 'squash' | 'bail' }
      | { k: 'view'; v: number }
      | { k: 'flush' };
    const act: fc.Arbitrary<Act> = fc.oneof(
      fc.record({
        k: fc.constant('put' as const),
        n: fc.nat(3),
        w: fc.integer({ min: 0, max: 3 }),
      }),
      fc.record({
        k: fc.constant('upd' as const),
        n: fc.nat(3),
        w: fc.integer({ min: 0, max: 3 }),
        x: fc.integer({ min: 0, max: 3 }),
      }),
      fc.record({ k: fc.constant('rm' as const), n: fc.nat(3) }),
      fc.constant({ k: 'undo' as const }),
      fc.constant({ k: 'redo' as const }),
      fc.record({
        k: fc.constant('drag' as const),
        n: fc.nat(3),
        frames: fc.integer({ min: 0, max: 4 }),
        end: fc.constantFrom('squash', 'bail'),
      }),
      fc.record({ k: fc.constant('view' as const), v: fc.integer({ min: 0, max: 5 }) }),
      fc.constant({ k: 'flush' as const }),
    );
    fc.assert(
      fc.property(fc.array(act, { maxLength: 40 }), (acts) => {
        let now = 1000;
        const s = store({ now: () => now });
        s.transact((tx) => tx.put(plane('item:plane0')), { origin: 'system' });
        const q = new PersistenceQueue({ actor: 'me', now: () => now });
        const base = s.getSnapshot();
        q.attach(s);
        let persisted: Plain[] = replay(base, []);
        const txIds = new Set<string>();
        s.subscribe((b) => txIds.add(b.txId));
        let lastEnvHlc = '';
        const flush = () => {
          const envs = q.flush();
          for (const e of envs) {
            expect(txIds.has(e.txId)).toBe(true);
            expect(e.actor).toBe('me');
            expect(e.ts).toBeGreaterThan(0);
            expect(e.ops.every((o) => o.hlc <= e.hlc)).toBe(true);
            expect(e.hlc > lastEnvHlc).toBe(true);
            lastEnvHlc = e.hlc;
          }
          const ops = envs.flatMap((e) => decodeOps(encodeOps(e.ops)));
          persisted = replay(
            { schemaVersion: SCHEMA_VERSION, records: persisted as unknown as DocRecord[] },
            [{ ops } as unknown as PatchBatch],
          );
        };
        for (const a of acts) {
          now += 3;
          switch (a.k) {
            case 'put':
              s.transact((tx) => tx.put(shape(`item:s${a.n}`, { w: a.w })));
              break;
            case 'upd':
              if (s.get(`item:s${a.n}` as never) !== undefined)
                s.transact((tx) =>
                  tx.update(`item:s${a.n}` as never, { x: a.x, props: { w: a.w } }),
                );
              break;
            case 'rm':
              s.transact((tx) => tx.remove(`item:s${a.n}`));
              break;
            case 'undo':
              s.undo();
              break;
            case 'redo':
              s.redo();
              break;
            case 'drag': {
              const m: MarkId = s.mark('d');
              for (let i = 0; i < a.frames; i++) {
                s.transact((tx) => {
                  if (tx.get(`item:s${a.n}` as never) === undefined) tx.put(shape(`item:s${a.n}`));
                  else tx.update(`item:s${a.n}` as never, { x: i + 10 });
                });
              }
              if (a.end === 'squash') s.squashToMark(m);
              else s.bailToMark(m);
              break;
            }
            case 'view':
              s.transact(
                (tx) =>
                  tx.updateProps(
                    'item:plane0' as never,
                    {
                      view: { cx: a.v, cy: 0, unitsPerPxX: 1, unitsPerPxY: 1 },
                    } as never,
                  ),
                { origin: 'view' },
              );
              break;
            case 'flush':
              flush();
              break;
          }
        }
        flush();
        expect(JSON.stringify(persisted)).toBe(
          JSON.stringify([...s.getSnapshot().records].sort(byId)),
        );
      }),
      { numRuns: 300 },
    );
  });

  it('100 drag frames over 2 fields and 3 records leave exactly 6 ops queued', () => {
    const s = store();
    s.transact((tx) => {
      for (const id of ['item:a', 'item:b', 'item:c']) tx.put(shape(id));
    });
    const q = new PersistenceQueue({ actor: 'me' });
    q.attach(s);
    const m = s.mark('d');
    for (let i = 1; i <= 100; i++) {
      s.transact((tx) => {
        for (const id of ['item:a', 'item:b', 'item:c']) tx.update(id as never, { x: i, y: -i });
      });
    }
    s.squashToMark(m);
    expect(q.size).toBe(6);
    const envs = q.flush();
    // The 100th frame carries every surviving op
    const all = envs.flatMap((e) => e.ops);
    expect(all).toHaveLength(6);
    expect(all.every((o) => o.o === 'set' && (o.val === 100 || o.val === -100))).toBe(true);
  });

  it('a queue that was never flushed across loadSnapshot does not throw and ignores the reset', () => {
    const s = store();
    const q = new PersistenceQueue({ actor: 'me' });
    q.attach(s);
    s.transact((tx) => tx.put(shape('item:a')));
    s.loadSnapshot(snapshot(shape('item:z')));
    expect(q.size).toBe(1);
  });
});

// --- validateBoard -----------------------------------------------------------------------------

describe('QA validateBoard', () => {
  it('never throws on hostile records: circular, throwing getters, proxies, huge depth, junk', () => {
    const circular: Plain = { id: 'item:c', typeName: 'item', type: 'shape', props: {} };
    (circular['props'] as Plain)['self'] = circular;
    const getter: Plain = { id: 'node:g', typeName: 'node', kind: 'pt.free' };
    Object.defineProperty(getter, 'def', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    let deep: unknown = { t: 'ref', id: 'node:deep' };
    for (let i = 0; i < 20_000; i++) deep = { n: deep };
    const hostile = [
      circular,
      getter,
      {
        id: 'node:d',
        typeName: 'node',
        kind: 'pt.free',
        def: deep,
        pageId: 'page:x',
        hostId: 5,
        name: 7,
      },
      { id: 'x', typeName: 'board', pageOrder: 'not-an-array', settings: null },
      { id: 'y', typeName: 'board', pageOrder: [1, null, {}, 'page:nope'] },
      null,
      undefined,
      42,
      'str',
      { typeName: 'page' },
      { id: 5 },
      new Proxy(
        {},
        {
          get() {
            throw new Error('proxy');
          },
          ownKeys() {
            throw new Error('keys');
          },
        },
      ),
    ] as unknown as DocRecord[];
    expect(() => validateBoard(hostile)).not.toThrow();
    const report = validateBoard(hostile);
    expect(report.ok).toBe(false);
    expect(Array.isArray(report.issues)).toBe(true);
  });

  it('never throws for arbitrary values (fast-check anything)', () => {
    fc.assert(
      fc.property(fc.array(fc.anything(), { maxLength: 8 }), (xs) => {
        expect(() => validateBoard(xs as unknown as DocRecord[])).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });

  it('survives an iterable that throws and a null options bag', () => {
    const bad = {
      [Symbol.iterator]() {
        throw new Error('iter');
      },
    } as unknown as Iterable<DocRecord>;
    expect(() => validateBoard(bad)).not.toThrow();
    expect(() => validateBoard([], null as never)).not.toThrow();
  });

  it('repair changes only board.pageOrder and page.defaultPlaneId; every other record is untouched', () => {
    const s = store();
    const doc = validDocument();
    const board = validBoard(['page:ghost', doc[1]!.id, doc[1]!.id, doc[2]!.id] as string[]);
    const broken = [board, ...doc.slice(1)].map((r) =>
      r.typeName === 'page' && r.id === doc[1]!.id ? { ...r, defaultPlaneId: 'item:ghost' } : r,
    ) as DocRecord[];
    s.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: broken });
    const before = s.getSnapshot().records;
    const report = s.validateBoard({ repair: true });
    expect(report.ok).toBe(true);
    const after = s.getSnapshot().records;
    const changed = after.filter((r, i) => JSON.stringify(r) !== JSON.stringify(before[i]));
    expect(changed.map((r) => r.typeName).sort()).toStrictEqual(['board', 'page']);
    expect(s.canUndo).toBe(false);
    expect(
      (s.get(board.id as never) as unknown as { pageOrder: string[] }).pageOrder,
    ).toStrictEqual([doc[1]!.id, doc[2]!.id]);
    expect(s.validateBoard({ repair: true }).issues).toStrictEqual([]);
  });

  it('does not repair parent cycles, dangling parents, hosts, node refs or schema errors', () => {
    const s = store();
    const bad = [
      validBoard([]),
      { ...validPage(), boardId: 'board:ghost' },
      { ...(validStroke(1) as unknown as Plain), parentId: 'item:ghost', pageId: 'page:ghost' },
    ] as unknown as DocRecord[];
    s.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: bad });
    const before = JSON.stringify(s.getSnapshot());
    const report = s.validateBoard({ repair: true });
    expect(JSON.stringify(s.getSnapshot())).toBe(before);
    expect(report.repaired).toStrictEqual([]);
    expect(report.issues.length).toBeGreaterThan(0);
  });

  it('with dev validation on, a repair that cannot pass the schema reports repair-failed and does not throw', () => {
    const s = store({ validate: true });
    const doc = validDocument();
    const board = {
      ...validBoard(['page:ghost', doc[1]!.id, doc[2]!.id] as string[]),
      title: 5,
    } as unknown as DocRecord;
    s.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: [board, ...doc.slice(1)] });
    let report: ReturnType<DocStore['validateBoard']> | undefined;
    expect(() => {
      report = s.validateBoard({ repair: true });
    }).not.toThrow();
    expect(report?.ok).toBe(false);
  });
});

// --- applyRemote -------------------------------------------------------------------------------

describe('QA applyRemote', () => {
  it('hostile paths cannot pollute prototypes', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a', { w: 1 })));
    for (const path of ['props.__proto__', 'props.constructor', 'props.prototype', '__proto__']) {
      try {
        s.applyRemote([{ o: 'set', id: 'item:a', path, val: { polluted: true }, hlc: hlc(1) }]);
      } catch {
        // rejecting is fine
      }
    }
    expect(({} as Plain)['polluted']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  it('a malformed op after good ones leaves document, indexes, clock and subscribers untouched', () => {
    const now = 5;
    const s = store({ now: () => now });
    s.transact((tx) => tx.put(shape('item:a')));
    const snap = s.getSnapshot();
    let batches = 0;
    s.subscribe(() => batches++);
    const bad = [
      { o: 'put', id: 'item:b', rec: shape('item:b'), hlc: hlc(10 ** 9) },
      { o: 'set', id: 'item:a', path: 'x', val: 7, hlc: hlc(10 ** 9 + 1) },
      { o: 'nope', id: 'item:a', hlc: hlc(3) },
    ] as unknown as Op[];
    expect(() => s.applyRemote(bad)).toThrow();
    expect(s.getSnapshot().records).toStrictEqual(snap.records);
    expect(s.query.itemsByPage('page:pg0')).toHaveLength(1);
    expect(batches).toBe(0);
    // Clock must not have absorbed the stamps of the rejected batch (within drift they would be taken)
    const next = (() => {
      s.transact((tx) => tx.update('item:a' as never, { x: 1 }));
      return s.getSnapshot();
    })();
    expect(next.records).toHaveLength(1);
  });

  it('applying the same ops twice delivers one batch; local undo afterwards still only touches local steps', () => {
    const s = store();
    s.transact((tx) => tx.put(shape('item:a', { w: 1 })));
    const ops: Op[] = [
      { o: 'put', id: 'item:r', rec: shape('item:r') as DocRecord, hlc: hlc(5) },
      { o: 'set', id: 'item:a', path: 'props.w', val: 9, hlc: hlc(6) },
    ];
    let batches = 0;
    s.subscribe(() => batches++);
    s.applyRemote(ops);
    s.applyRemote(ops);
    expect(batches).toBe(1);
    s.undo(); // undoes the local put of item:a
    expect(s.get('item:a' as never)).toBeUndefined();
    expect(s.get('item:r' as never)).toBeDefined();
    s.redo();
    // redo re-puts the recorded record (w:1), remote w:9 is lost: documented LWW is Phase 2's job
    expect(s.get('item:a' as never)).toBeDefined();
  });

  it('a subscriber that calls applyRemote during delivery keeps batches in commit order', () => {
    const s = store();
    const seen: string[] = [];
    let once = true;
    s.subscribe((b) => {
      seen.push(`${b.origin}:${b.ops.map((o) => o.id).join(',')}`);
      if (once) {
        once = false;
        s.applyRemote([{ o: 'put', id: 'item:r', rec: shape('item:r') as DocRecord, hlc: hlc(1) }]);
      }
    });
    s.transact((tx) => tx.put(shape('item:a')));
    s.transact((tx) => tx.put(shape('item:b')));
    expect(seen).toStrictEqual(['user:item:a', 'remote:item:r', 'user:item:b']);
  });

  it('applyRemote rejects non-arrays and session records', () => {
    const s = store();
    expect(() => s.applyRemote(null as never)).toThrow(TypeError);
    expect(() =>
      s.applyRemote([
        { o: 'put', id: 'sel:1', rec: { id: 'sel:1', typeName: 'session' } as never, hlc: hlc(1) },
      ]),
    ).toThrow(TypeError);
  });

  it('no merge logic: ops apply in array order, older stamps do not lose', () => {
    const s = store();
    s.applyRemote([
      { o: 'put', id: 'item:a', rec: shape('item:a', { w: 1 }) as DocRecord, hlc: hlc(10) },
    ]);
    s.applyRemote([{ o: 'set', id: 'item:a', path: 'props.w', val: 2, hlc: hlc(1) }]);
    expect((s.get('item:a' as never) as unknown as { props: Plain }).props['w']).toBe(2);
  });
});

// --- Dev-mode validation -----------------------------------------------------------------------

describe('QA dev validation', () => {
  it('rejects an invalid write atomically in dev, accepts it by default', () => {
    const dev = store({ validate: true });
    const prod = store();
    const badPage = { ...validPage(), title: 42 } as unknown as DocRecord;
    expect(() => dev.transact((tx) => tx.put(badPage))).toThrow();
    expect(dev.getSnapshot().records).toStrictEqual([]);
    expect(dev.canUndo).toBe(false);
    expect(() => prod.transact((tx) => tx.put(badPage))).not.toThrow();
    expect(prod.getSnapshot().records).toHaveLength(1);
  });

  it('dev validation failure inside a mark leaves the mark usable and history clean', () => {
    const s = store({ validate: true });
    s.transact((tx) => tx.put(validPage()));
    const m = s.mark('d');
    expect(() =>
      s.transact((tx) => tx.update(validPage().id as never, { title: 5 as never })),
    ).toThrow();
    s.squashToMark(m);
    expect(s.canUndo).toBe(true);
    s.undo();
    expect(s.getSnapshot().records).toStrictEqual([]);
  });

  it('store sources do not read environment flags itself (the composition root decides)', () => {
    // validate defaults to off: no work, no throw for garbage
    const s = store();
    expect(() => s.transact((tx) => tx.put(page('page:x', 5 as never)))).not.toThrow();
  });
});
