import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DocStore, type DocRecord, type MarkId, type Op } from '../src/index';
import { rec, shape, snapshot, throwingListener, type Plain } from './helpers';

const RUNS = { numRuns: 250 };

function store(): DocStore {
  return new DocStore({ onListenerError: throwingListener() });
}

const ids = (records: readonly { id: string }[]): string[] => records.map((r) => r.id).sort();

function item(id: string, pageId: string, parentId: string = pageId, extra: Plain = {}): DocRecord {
  return rec({ ...(shape(id) as unknown as Plain), pageId, parentId, ...extra });
}

function mathNode(id: string, pageId: string, hostId: string | null): DocRecord {
  return rec({
    id,
    typeName: 'node',
    kind: 'pt.free',
    pageId,
    hostId,
    name: null,
    order: 'a0',
    def: {},
    style: {},
    visible: true,
  });
}

function cell(id: string, pageId: string): DocRecord {
  return rec({
    id,
    typeName: 'cell',
    pageId,
    index: 'a0',
    op: 'solve',
    inputLatex: '',
    args: {},
    result: null,
  });
}

describe('IndexedQueries', () => {
  it('answers each lookup from committed records', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(item('item:a', 'page:1'));
      tx.put(item('item:b', 'page:1'));
      tx.put(item('item:c', 'page:2'));
      tx.put(item('item:g', 'page:1'));
      tx.put(item('item:m', 'page:1', 'item:g'));
      tx.put(mathNode('node:p', 'page:1', 'item:a'));
      tx.put(mathNode('node:q', 'page:1', null));
      tx.put(mathNode('node:r', 'page:2', 'item:a'));
      tx.put(cell('cell:x', 'page:1'));
    });
    expect(ids(s.query.itemsByPage('page:1'))).toStrictEqual([
      'item:a',
      'item:b',
      'item:g',
      'item:m',
    ]);
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:c']);
    expect(ids(s.query.childrenOf('page:1'))).toStrictEqual(['item:a', 'item:b', 'item:g']);
    expect(ids(s.query.childrenOf('item:g'))).toStrictEqual(['item:m']);
    expect(ids(s.query.nodesByPage('page:1'))).toStrictEqual(['node:p', 'node:q']);
    expect(ids(s.query.nodesByHost('item:a'))).toStrictEqual(['node:p', 'node:r']);
    expect(ids(s.query.cellsByPage('page:1'))).toStrictEqual(['cell:x']);
  });

  it('returns an empty frozen list for an unknown key and never leaks mutable state', () => {
    const s = store();
    const none = s.query.itemsByPage('page:none');
    expect(none).toHaveLength(0);
    s.transact((tx) => tx.put(item('item:a', 'page:1')));
    const list = s.query.itemsByPage('page:1');
    expect(Object.isFrozen(list)).toBe(true);
    expect(() => (list as unknown as unknown[]).push(1)).toThrow(TypeError);
    // A list taken earlier does not change under the caller's feet.
    s.transact((tx) => tx.put(item('item:b', 'page:1')));
    expect(list).toHaveLength(1);
    expect(s.query.itemsByPage('page:1')).toHaveLength(2);
  });

  it('serves the same array until the bucket changes', () => {
    const s = store();
    s.transact((tx) => tx.put(item('item:a', 'page:1')));
    s.transact((tx) => tx.put(item('item:z', 'page:2')));
    const first = s.query.itemsByPage('page:1');
    expect(s.query.itemsByPage('page:1')).toBe(first);
    s.transact((tx) => tx.update('item:z', { x: 5 })); // Another bucket.
    expect(s.query.itemsByPage('page:1')).toBe(first);
    s.transact((tx) => tx.update('item:a', { x: 5 }));
    expect(s.query.itemsByPage('page:1')).not.toBe(first);
  });

  it('returns current records, not stale ones', () => {
    const s = store();
    s.transact((tx) => tx.put(item('item:a', 'page:1')));
    s.transact((tx) => tx.update('item:a', { x: 42 }));
    expect(s.query.itemsByPage('page:1')[0]).toBe(s.get('item:a'));
    expect((s.query.childrenOf('page:1')[0] as unknown as { x: number }).x).toBe(42);
  });

  it('follows a record that moves between pages, parents and hosts', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(item('item:a', 'page:1'));
      tx.put(mathNode('node:p', 'page:1', 'item:a'));
    });
    s.transact((tx) => {
      tx.update('item:a', { pageId: 'page:2', parentId: 'item:grp' } as never);
      tx.update('node:p', { pageId: 'page:2', hostId: null } as never);
    });
    expect(s.query.itemsByPage('page:1')).toHaveLength(0);
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:a']);
    expect(s.query.childrenOf('page:1')).toHaveLength(0);
    expect(ids(s.query.childrenOf('item:grp'))).toStrictEqual(['item:a']);
    expect(s.query.nodesByHost('item:a')).toHaveLength(0);
    expect(ids(s.query.nodesByPage('page:2'))).toStrictEqual(['node:p']);
    expect(s.query.nodesByPage('page:1')).toHaveLength(0);
  });

  it('tolerates dangling and malformed records', () => {
    const s = store();
    s.transact((tx) => {
      tx.put(item('item:orphan', 'page:missing', 'item:missing'));
      tx.put(rec({ ...(shape('item:nokey') as unknown as Plain), pageId: 7, parentId: null }));
    });
    expect(ids(s.query.itemsByPage('page:missing'))).toStrictEqual(['item:orphan']);
    expect(ids(s.query.childrenOf('item:missing'))).toStrictEqual(['item:orphan']);
    expect(s.query.itemsByPage('7')).toHaveLength(0);
    s.transact((tx) => tx.remove('item:nokey'));
  });

  it('stays correct through undo, redo, snapshots, marks and remote ops', () => {
    const s = store();
    s.transact((tx) => tx.put(item('item:a', 'page:1')));
    s.transact((tx) => tx.update('item:a', { pageId: 'page:2' } as never));
    s.undo();
    expect(ids(s.query.itemsByPage('page:1'))).toStrictEqual(['item:a']);
    s.redo();
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:a']);

    const m = s.mark('drag');
    s.transact((tx) => tx.put(item('item:b', 'page:2')));
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:a', 'item:b']);
    s.bailToMark(m);
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:a']);

    s.applyRemote([
      {
        o: 'put',
        id: 'item:r',
        rec: item('item:r', 'page:2'),
        hlc: '000000000000001-000000-peer',
      },
      { o: 'set', id: 'item:a', path: 'pageId', val: 'page:9', hlc: '000000000000002-000000-peer' },
    ]);
    expect(ids(s.query.itemsByPage('page:2'))).toStrictEqual(['item:r']);
    expect(ids(s.query.itemsByPage('page:9'))).toStrictEqual(['item:a']);

    s.loadSnapshot(snapshot(item('item:z', 'page:3')));
    expect(s.query.itemsByPage('page:2')).toHaveLength(0);
    expect(s.query.itemsByPage('page:9')).toHaveLength(0);
    expect(ids(s.query.itemsByPage('page:3'))).toStrictEqual(['item:z']);
    s.loadSnapshot(snapshot());
    expect(s.query.itemsByPage('page:3')).toHaveLength(0);
  });

  it('does not show a failed transaction', () => {
    const s = store();
    s.transact((tx) => tx.put(item('item:a', 'page:1')));
    expect(() =>
      s.transact((tx) => {
        tx.put(item('item:b', 'page:1'));
        tx.remove('item:a');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(ids(s.query.itemsByPage('page:1'))).toStrictEqual(['item:a']);
  });
});

// --- Property: indexes equal a brute-force scan ------------------------------------------------

const PAGES = ['page:1', 'page:2', 'page:3'] as const;
const PARENTS = [...PAGES, 'item:g0', 'item:g1', 'item:missing'] as const;
const HOSTS = ['item:g0', 'item:g1', 'item:nope', null] as const;
const POOL = [
  'item:a',
  'item:b',
  'item:c',
  'item:g0',
  'item:g1',
  'node:n0',
  'node:n1',
  'node:n2',
  'cell:c0',
  'cell:c1',
] as const;

function build(id: string, a: string, b: string, host: string | null): DocRecord {
  if (id.startsWith('item:')) return item(id, a, b);
  if (id.startsWith('node:')) return mathNode(id, a, host);
  return cell(id, a);
}

type Cmd =
  | { k: 'put'; id: string; page: string; parent: string; host: string | null }
  | { k: 'move'; pick: number; page: string; parent: string; host: string | null }
  | { k: 'touch'; pick: number; x: number }
  | { k: 'remove'; pick: number }
  | { k: 'undo' }
  | { k: 'redo' }
  | { k: 'group'; end: 'squash' | 'bail'; inner: Cmd[] }
  | { k: 'remote'; pick: number; page: string; parent: string; host: string | null; mode: number }
  | { k: 'load'; picks: number[] };

const leaf = (): fc.Arbitrary<Cmd> =>
  fc.oneof(
    fc.record({
      k: fc.constant('put' as const),
      id: fc.constantFrom(...POOL),
      page: fc.constantFrom(...PAGES),
      parent: fc.constantFrom(...PARENTS),
      host: fc.constantFrom(...HOSTS),
    }),
    fc.record({
      k: fc.constant('move' as const),
      pick: fc.nat(40),
      page: fc.constantFrom(...PAGES),
      parent: fc.constantFrom(...PARENTS),
      host: fc.constantFrom(...HOSTS),
    }),
    fc.record({
      k: fc.constant('touch' as const),
      pick: fc.nat(40),
      x: fc.integer({ min: 0, max: 9 }),
    }),
    fc.record({ k: fc.constant('remove' as const), pick: fc.nat(40) }),
    fc.constant({ k: 'undo' as const }),
    fc.constant({ k: 'redo' as const }),
    fc.record({
      k: fc.constant('remote' as const),
      pick: fc.nat(40),
      page: fc.constantFrom(...PAGES),
      parent: fc.constantFrom(...PARENTS),
      host: fc.constantFrom(...HOSTS),
      mode: fc.nat(3),
    }),
    fc.record({ k: fc.constant('load' as const), picks: fc.array(fc.nat(9), { maxLength: 6 }) }),
  );

const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 6, arbitrary: leaf() },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('group' as const),
      end: fc.constantFrom('squash' as const, 'bail' as const),
      inner: fc.array(leaf(), { maxLength: 5 }),
    }),
  },
);

let stamp = 0;
const hlc = (): string => `${String(++stamp).padStart(15, '0')}-000000-peer`;

function exec(s: DocStore, cmd: Cmd, openMarks: MarkId[]): void {
  const present = (): string[] => POOL.filter((id) => s.get(id as never) !== undefined);
  switch (cmd.k) {
    case 'put':
      s.transact((tx) => tx.put(build(cmd.id, cmd.page, cmd.parent, cmd.host)));
      return;
    case 'move': {
      const list = present();
      const id = list[cmd.pick % Math.max(list.length, 1)];
      if (id === undefined) return;
      s.transact((tx) => {
        if (id.startsWith('item:'))
          tx.update(id as never, { pageId: cmd.page, parentId: cmd.parent } as never);
        else if (id.startsWith('node:'))
          tx.update(id as never, { pageId: cmd.page, hostId: cmd.host } as never);
        else tx.update(id as never, { pageId: cmd.page } as never);
      });
      return;
    }
    case 'touch': {
      const list = present();
      const id = list[cmd.pick % Math.max(list.length, 1)];
      if (id === undefined) return;
      s.transact((tx) => tx.update(id as never, { index: `z${cmd.x}` } as never));
      return;
    }
    case 'remove': {
      const list = present();
      const id = list[cmd.pick % Math.max(list.length, 1)];
      if (id !== undefined) s.transact((tx) => tx.remove(id));
      return;
    }
    case 'undo':
      if (openMarks.length === 0) s.undo();
      return;
    case 'redo':
      if (openMarks.length === 0) s.redo();
      return;
    case 'group': {
      const m = s.mark('g');
      openMarks.push(m);
      for (const inner of cmd.inner) exec(s, inner, openMarks);
      const at = openMarks.indexOf(m);
      if (at < 0) return; // A snapshot load inside the group closed it.
      openMarks.length = at;
      if (cmd.end === 'squash') s.squashToMark(m);
      else s.bailToMark(m);
      return;
    }
    case 'remote': {
      const list = present();
      const id =
        list[cmd.pick % Math.max(list.length, 1)] ?? POOL[cmd.pick % POOL.length] ?? 'item:a';
      const ops: Op[] = [];
      if (cmd.mode === 0)
        ops.push({ o: 'put', id, rec: build(id, cmd.page, cmd.parent, cmd.host), hlc: hlc() });
      else if (cmd.mode === 1) ops.push({ o: 'remove', id, hlc: hlc() });
      else {
        const field = id.startsWith('item:')
          ? 'parentId'
          : id.startsWith('node:')
            ? 'hostId'
            : 'pageId';
        const val = field === 'parentId' ? cmd.parent : field === 'hostId' ? cmd.host : cmd.page;
        ops.push({ o: 'set', id, path: field, val, hlc: hlc() });
        ops.push({ o: 'set', id, path: 'pageId', val: cmd.page, hlc: hlc() });
      }
      s.applyRemote(ops);
      return;
    }
    case 'load': {
      const records = new Map<string, DocRecord>();
      for (const pick of cmd.picks) {
        const id = POOL[pick % POOL.length] as string;
        records.set(
          id,
          build(
            id,
            PAGES[pick % 3] as string,
            PARENTS[pick % 6] as string,
            HOSTS[pick % 4] ?? null,
          ),
        );
      }
      s.loadSnapshot(snapshot(...records.values()));
      openMarks.length = 0;
      return;
    }
  }
}

function brute(records: readonly DocRecord[]) {
  const by = (typeName: string, field: string): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const r of records) {
      if (r.typeName !== typeName) continue;
      const key = (r as unknown as Plain)[field];
      if (typeof key !== 'string') continue;
      out.set(key, [...(out.get(key) ?? []), r.id]);
    }
    return out;
  };
  return {
    itemsByPage: by('item', 'pageId'),
    childrenOf: by('item', 'parentId'),
    nodesByPage: by('node', 'pageId'),
    nodesByHost: by('node', 'hostId'),
    cellsByPage: by('cell', 'pageId'),
  };
}

function expectIndexesMatch(s: DocStore): void {
  const records = s.getSnapshot().records;
  const expected = brute(records);
  const keys = new Set<string>([
    ...PAGES,
    ...PARENTS,
    ...HOSTS.filter((h): h is Exclude<typeof h, null> => h !== null),
    'item:orphan',
  ]);
  for (const key of keys) {
    for (const name of [
      'itemsByPage',
      'childrenOf',
      'nodesByPage',
      'nodesByHost',
      'cellsByPage',
    ] as const) {
      const got = s.query[name](key);
      expect(ids(got)).toStrictEqual([...(expected[name].get(key) ?? [])].sort());
      // Every entry is the live record, not a stale copy.
      for (const r of got) expect(r).toBe(s.get(r.id as never));
      expect(new Set(got.map((r) => r.id)).size).toBe(got.length);
    }
  }
}

describe('indexes equal a brute-force scan', () => {
  it('after random sequences of puts, moves, removes, undo, redo, marks, remote ops and loads', () => {
    fc.assert(
      fc.property(fc.array(cmdArb, { maxLength: 40 }), (cmds) => {
        const s = store();
        const open: MarkId[] = [];
        for (const cmd of cmds) {
          exec(s, cmd, open);
          expectIndexesMatch(s);
        }
      }),
      RUNS,
    );
  });

  it('rebuilding from the final snapshot gives the same answers', () => {
    fc.assert(
      fc.property(fc.array(cmdArb, { maxLength: 30 }), (cmds) => {
        const s = store();
        const open: MarkId[] = [];
        for (const cmd of cmds) exec(s, cmd, open);
        const fresh = store();
        fresh.loadSnapshot(s.getSnapshot());
        for (const key of [...PAGES, ...PARENTS, 'item:nope']) {
          for (const name of [
            'itemsByPage',
            'childrenOf',
            'nodesByPage',
            'nodesByHost',
            'cellsByPage',
          ] as const) {
            expect(ids(fresh.query[name](key))).toStrictEqual(ids(s.query[name](key)));
          }
        }
      }),
      RUNS,
    );
  });
});
