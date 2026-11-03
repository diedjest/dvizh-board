/**
 * QA round 2 for M02b: nested marks against an independent model of the history rules.
 *
 * The model below shares no code with the store. It keeps whole-document states instead of
 * inverse ops: an undo step is "the state to go back to". It encodes the contract of
 * ARCHITECTURE.md section 7.3 plus the documented history limit: nothing trims while a mark is
 * open, and the undo stack is trimmed to the limit once the last mark closes.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DocStore, type MarkId } from '../src/index';
import { shape, throwingListener } from './helpers';

type Item = { w: number; x: number };
type State = Readonly<Record<number, Item>>;

function key(state: State): string {
  return JSON.stringify(
    Object.keys(state)
      .map(Number)
      .sort((a, b) => a - b)
      .map((n) => [n, state[n]]),
  );
}

function project(s: DocStore): string {
  const out: Record<number, Item> = {};
  for (const r of s.getSnapshot().records) {
    if (r.typeName !== 'item') continue;
    const n = Number(r.id.slice('item:s'.length));
    const item = r as unknown as { x: number; props: { w: number } };
    out[n] = { w: item.props.w, x: item.x };
  }
  return key(out);
}

interface ModelMark {
  readonly id: MarkId;
  readonly depth: number;
  readonly at: string;
  readonly redo: readonly string[];
}

class Model {
  state: Record<number, Item> = {};
  undo: string[] = [];
  redo: string[] = [];
  marks: ModelMark[] = [];
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  cur(): string {
    return key(this.state);
  }
  trimUndo(): void {
    if (this.marks.length === 0 && this.undo.length > this.limit) {
      this.undo.splice(0, this.undo.length - this.limit);
    }
  }
  /** A committed user transaction that changed the document. */
  commit(next: Record<number, Item>): void {
    this.undo.push(this.cur());
    this.state = next;
    this.redo = [];
    this.trimUndo();
  }
  restore(k: string): void {
    const parsed = JSON.parse(k) as [number, Item][];
    this.state = Object.fromEntries(parsed);
  }
  openMark(id: MarkId): void {
    this.marks.push({ id, depth: this.undo.length, at: this.cur(), redo: [...this.redo] });
  }
  close(id: MarkId): ModelMark {
    const i = this.marks.findIndex((m) => m.id === id);
    const mark = this.marks[i] as ModelMark;
    this.marks.length = i;
    return mark;
  }
  squash(id: MarkId): void {
    const mark = this.close(id);
    const group = this.undo.splice(mark.depth);
    if (group.length > 0 && mark.at !== this.cur()) this.undo.push(mark.at);
    this.trimUndo();
  }
  bail(id: MarkId): void {
    const mark = this.close(id);
    this.undo.splice(mark.depth);
    this.redo = [...mark.redo];
    this.restore(mark.at);
    this.trimUndo();
  }
  doUndo(): void {
    const prev = this.undo.pop();
    if (prev === undefined) return;
    this.redo.push(this.cur());
    if (this.redo.length > this.limit) this.redo.splice(0, this.redo.length - this.limit);
    this.restore(prev);
  }
  doRedo(): void {
    const next = this.redo.pop();
    if (next === undefined) return;
    this.undo.push(this.cur());
    if (this.undo.length > this.limit) this.undo.splice(0, this.undo.length - this.limit);
    this.restore(next);
  }
}

type Act =
  | { k: 'put'; n: number }
  | { k: 'upd'; n: number }
  | { k: 'rm'; n: number }
  | { k: 'undo' }
  | { k: 'redo' }
  | { k: 'mark' }
  | { k: 'squash'; pick: number }
  | { k: 'bail'; pick: number };

const nat = fc.nat(3);
const act: fc.Arbitrary<Act> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ k: fc.constant('put' as const), n: nat }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant('upd' as const), n: nat }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('rm' as const), n: nat }) },
  { weight: 2, arbitrary: fc.constant({ k: 'undo' as const }) },
  { weight: 2, arbitrary: fc.constant({ k: 'redo' as const }) },
  { weight: 3, arbitrary: fc.constant({ k: 'mark' as const }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('squash' as const), pick: fc.nat(5) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('bail' as const), pick: fc.nat(5) }) },
);

function run(acts: readonly Act[], limit: number, depthCap: number): void {
  const s = new DocStore({ historyLimit: limit, onListenerError: throwingListener() });
  const m = new Model(limit);
  let counter = 0;
  const check = (): void => {
    expect(project(s)).toBe(m.cur());
    expect(s.canUndo).toBe(m.undo.length > 0);
    expect(s.canRedo).toBe(m.redo.length > 0);
  };
  for (const a of acts) {
    switch (a.k) {
      case 'put': {
        const item = { w: ++counter, x: 0 };
        s.transact((tx) => tx.put(shape(`item:s${a.n}`, { w: item.w }, item.x)));
        m.commit({ ...m.state, [a.n]: item });
        break;
      }
      case 'upd': {
        const cur = m.state[a.n];
        if (cur === undefined) break;
        const x = ++counter;
        s.transact((tx) => tx.update(`item:s${a.n}` as never, { x }));
        m.commit({ ...m.state, [a.n]: { ...cur, x } });
        break;
      }
      case 'rm': {
        if (m.state[a.n] === undefined) break;
        s.transact((tx) => tx.remove(`item:s${a.n}`));
        const next = { ...m.state };
        delete next[a.n];
        m.commit(next);
        break;
      }
      case 'undo':
        if (m.marks.length > 0) {
          expect(() => s.undo()).toThrow();
        } else {
          s.undo();
          m.doUndo();
        }
        break;
      case 'redo':
        if (m.marks.length > 0) {
          expect(() => s.redo()).toThrow();
        } else {
          s.redo();
          m.doRedo();
        }
        break;
      case 'mark':
        if (m.marks.length < depthCap) m.openMark(s.mark('m'));
        break;
      case 'squash':
      case 'bail': {
        if (m.marks.length === 0) break;
        const target = m.marks[a.pick % m.marks.length] as ModelMark;
        if (a.k === 'squash') {
          s.squashToMark(target.id);
          m.squash(target.id);
        } else {
          s.bailToMark(target.id);
          m.bail(target.id);
        }
        // A closed mark, and the ones opened after it, are gone for good.
        expect(() => s.squashToMark(target.id)).toThrow(RangeError);
        break;
      }
    }
    check();
  }

  // Close what is still open, outermost first half the time.
  while (m.marks.length > 0) {
    const first = m.marks[0] as ModelMark;
    if (counter % 2 === 0) {
      s.squashToMark(first.id);
      m.squash(first.id);
    } else {
      s.bailToMark(first.id);
      m.bail(first.id);
    }
    check();
  }

  // Drain undo, then redo: every state along the way matches the model's stack.
  expect(m.undo.length).toBeLessThanOrEqual(limit);
  while (m.undo.length > 0) {
    s.undo();
    m.doUndo();
    check();
  }
  expect(s.canUndo).toBe(false);
  while (m.redo.length > 0) {
    s.redo();
    m.doRedo();
    check();
  }
  expect(s.canRedo).toBe(false);
}

describe('QA round 2: nested marks against an independent history model', () => {
  it('matches the model for depth up to 5, limits 1..4', () => {
    fc.assert(
      fc.property(fc.array(act, { maxLength: 70 }), fc.integer({ min: 1, max: 4 }), (acts, limit) =>
        run(acts, limit, 5),
      ),
      { numRuns: 1500 },
    );
  });

  it('matches the model with a larger limit and long sequences', () => {
    fc.assert(
      fc.property(fc.array(act, { minLength: 40, maxLength: 150 }), (acts) => run(acts, 12, 4)),
      { numRuns: 300 },
    );
  });
});

describe('QA round 2: explicit nested boundaries', () => {
  function full(limit: number): DocStore {
    const s = new DocStore({ historyLimit: limit, onListenerError: throwingListener() });
    for (let i = 0; i < limit; i++) s.transact((tx) => tx.put(shape(`item:h${i}`)));
    return s;
  }
  function depth(s: DocStore): number {
    let n = 0;
    while (s.canUndo) {
      s.undo();
      n++;
    }
    return n;
  }

  it('limit 1: outer bail with an inner squash in between restores the single pre-mark step', () => {
    const s = full(1);
    const before = s.getSnapshot();
    const o = s.mark('o');
    s.transact((tx) => tx.put(shape('item:a')));
    const i = s.mark('i');
    s.transact((tx) => tx.put(shape('item:b')));
    s.squashToMark(i);
    s.transact((tx) => tx.put(shape('item:c')));
    s.bailToMark(o);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
    expect(depth(s)).toBe(1);
  });

  it('four levels deep, innermost squashed then each outer bailed in turn, full history', () => {
    const s = full(2);
    const base = s.getSnapshot();
    const ids = [s.mark('l1')];
    s.transact((tx) => tx.put(shape('item:n1')));
    ids.push(s.mark('l2'));
    s.transact((tx) => tx.put(shape('item:n2')));
    ids.push(s.mark('l3'));
    s.transact((tx) => tx.put(shape('item:n3')));
    ids.push(s.mark('l4'));
    s.transact((tx) => tx.put(shape('item:n4')));
    s.squashToMark(ids[3] as MarkId);
    s.transact((tx) => tx.put(shape('item:n5')));
    s.bailToMark(ids[2] as MarkId); // back to the state at l3: n1, n2 present
    expect(
      s
        .getSnapshot()
        .records.map((r) => r.id)
        .filter((id) => id.startsWith('item:n')),
    ).toStrictEqual(['item:n1', 'item:n2']);
    s.transact((tx) => tx.put(shape('item:n6')));
    s.squashToMark(ids[1] as MarkId); // l2 and l1 stay open? l2 closes; l1 is still open
    expect(() => s.undo()).toThrow(); // l1 is still open
    s.bailToMark(ids[0] as MarkId);
    expect(s.getSnapshot().records).toStrictEqual(base.records);
    expect(depth(s)).toBe(2);
  });

  it('squash of the last mark trims exactly to the limit and the newest step is the group', () => {
    const s = full(3);
    const o = s.mark('o');
    for (let k = 0; k < 10; k++) s.transact((tx) => tx.put(shape(`item:g${k}`)));
    const i = s.mark('i');
    for (let k = 10; k < 15; k++) s.transact((tx) => tx.put(shape(`item:g${k}`)));
    s.squashToMark(i);
    expect(s.peekUndo()?.label).toBe('i');
    s.squashToMark(o);
    expect(s.peekUndo()?.label).toBe('o');
    expect(depth(s)).toBe(3);
  });

  it('squashing an inner mark never trims while the outer is open, even far over the limit', () => {
    const s = full(2);
    const before = s.getSnapshot();
    const o = s.mark('o');
    for (let g = 0; g < 8; g++) {
      const i = s.mark('i');
      s.transact((tx) => tx.put(shape(`item:a${g}`)));
      s.transact((tx) => tx.put(shape(`item:b${g}`)));
      s.squashToMark(i);
    }
    s.bailToMark(o);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
    expect(depth(s)).toBe(2);
  });

  it('the group of an inner mark that nets to nothing leaves no step, outer still exact', () => {
    const s = full(2);
    const before = s.getSnapshot();
    const o = s.mark('o');
    const i = s.mark('i');
    s.transact((tx) => tx.put(shape('item:z')));
    s.transact((tx) => tx.remove('item:z'));
    s.squashToMark(i);
    s.bailToMark(o);
    expect(s.getSnapshot().records).toStrictEqual(before.records);
    expect(depth(s)).toBe(2);
  });

  it('bailing an inner mark restores the redo stack as it was at the inner mark', () => {
    const s = full(3);
    s.undo(); // one redo entry
    const o = s.mark('o');
    s.transact((tx) => tx.put(shape('item:q')));
    expect(s.canRedo).toBe(false);
    const i = s.mark('i');
    s.transact((tx) => tx.put(shape('item:r')));
    s.bailToMark(i);
    expect(s.canRedo).toBe(false); // redo was already cleared at the inner mark
    s.bailToMark(o);
    expect(s.canRedo).toBe(true); // and the outer restores the original
    s.redo();
    expect(s.canRedo).toBe(false);
  });

  it('a mark opened with a full stack, squashed with zero steps, leaves the stack untouched', () => {
    const s = full(3);
    const peek = s.peekUndo();
    const m = s.mark('empty');
    s.squashToMark(m);
    expect(s.peekUndo()).toStrictEqual(peek);
    expect(depth(s)).toBe(3);
  });
});
