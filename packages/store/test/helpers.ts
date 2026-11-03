/**
 * Shared test tools: record builders, command generators and an independent reference
 * implementation of op replay (it shares no code with the store).
 */
import fc from 'fast-check';
import { expect } from 'vitest';
import { SCHEMA_VERSION, type ItemId } from '@dvizh/schema';
import type { DocRecord, DocStore, Op, PatchBatch, Snapshot, Tx, TxOrigin } from '../src/index';

export const PAGE_ID = 'page:pg0';
export const DEFAULT_VIEW = { cx: 0, cy: 0, unitsPerPxX: 1, unitsPerPxY: 1 };

export type Plain = Record<string, unknown>;

/** Builds a record from loose fields. Tests do not run schema validation; the store does not. */
export function rec(fields: Plain): DocRecord {
  return fields as unknown as DocRecord;
}

export function shape(id: string, props: Plain = {}, x = 0): DocRecord {
  return rec({
    id,
    typeName: 'item',
    type: 'shape',
    pageId: PAGE_ID,
    parentId: PAGE_ID,
    index: 'a0',
    x,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props,
  });
}

export function plane(
  id: string,
  extras: Plain = {},
  view: Plain = DEFAULT_VIEW,
  x = 0,
): DocRecord {
  return rec({
    id,
    typeName: 'item',
    type: 'plane',
    pageId: PAGE_ID,
    parentId: PAGE_ID,
    index: 'a0',
    x,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: { ...extras, view },
  });
}

export function node(id: string, def: Plain = {}, name: string | null = null): DocRecord {
  return rec({
    id,
    typeName: 'node',
    kind: 'pt.free',
    pageId: PAGE_ID,
    hostId: null,
    name,
    order: 'a0',
    def,
    style: { color: 'ink', width: 2 },
    visible: true,
  });
}

export function page(id: string, title = 'Page'): DocRecord {
  return rec({
    id,
    typeName: 'page',
    boardId: 'board:b0',
    title,
    background: { pattern: 'grid', spacing: 20 },
    defaultPlaneId: null,
  });
}

export function snapshot(...records: DocRecord[]): Snapshot {
  return { schemaVersion: SCHEMA_VERSION, records };
}

export const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

// --- Reference replay ----------------------------------------------------------------------------

function defineOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function clone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clone);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof value === 'object' && value !== null) {
    const out = {};
    for (const key of Object.keys(value)) {
      defineOwn(out, key, clone((value as Plain)[key]));
    }
    return out;
  }
  return value;
}

/** Replays ops over a copy of `start` using only the rules of ARCHITECTURE.md section 7.2. */
export function replay(start: Snapshot, batches: readonly PatchBatch[]): Plain[] {
  const state = new Map<string, Plain>();
  for (const r of start.records) state.set(r.id, clone(r) as unknown as Plain);
  const ops: Op[] = batches.flatMap((b) => [...b.ops]);
  for (const op of ops) {
    if (op.o === 'put') {
      state.set(op.id, clone(op.rec) as unknown as Plain);
    } else if (op.o === 'remove') {
      state.delete(op.id);
    } else {
      const target = state.get(op.id);
      if (target === undefined) continue;
      const dot = op.path.indexOf('.');
      if (dot < 0) {
        if (op.val === undefined) delete target[op.path];
        else defineOwn(target, op.path, clone(op.val));
      } else {
        const container = target[op.path.slice(0, dot)] as Plain | undefined;
        if (typeof container !== 'object' || container === null) continue;
        const key = op.path.slice(dot + 1);
        if (op.val === undefined) delete container[key];
        else defineOwn(container, key, clone(op.val));
      }
    }
  }
  return [...state.values()].sort(byId as (a: Plain, b: Plain) => number);
}

// --- Generators --------------------------------------------------------------------------------

export const PLANE_IDS = ['item:plane0', 'item:plane1', 'item:plane2'] as const;
export const SHAPE_IDS = ['item:shape0', 'item:shape1', 'item:shape2', 'item:shape3'] as const;
export const NODE_IDS = ['node:n0', 'node:n1', 'node:n2'] as const;
export const PAGE_IDS = ['page:pg0', 'page:pg1'] as const;
export type RecId = DocRecord['id'];
export const POOL: readonly RecId[] = [...PLANE_IDS, ...SHAPE_IDS, ...NODE_IDS, ...PAGE_IDS];

const fieldValue = fc.oneof(
  fc.integer({ min: -50, max: 50 }),
  fc.string({ maxLength: 4 }),
  fc.boolean(),
  fc.constant(null),
  fc.jsonValue({ maxDepth: 2 }),
  fc.uint8Array({ maxLength: 6 }),
);
export const propsArb = fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd'), fieldValue, {
  maxKeys: 4,
});
const patchArb = fc.dictionary(
  fc.constantFrom('a', 'b', 'c', 'd'),
  fc.oneof(fieldValue, fc.constant(undefined)),
  { maxKeys: 3 },
);
export const viewArb = fc.record({
  cx: fc.integer({ min: -9, max: 9 }),
  cy: fc.integer({ min: -9, max: 9 }),
  unitsPerPxX: fc.constantFrom(0.5, 1, 2),
  unitsPerPxY: fc.constantFrom(0.5, 1, 2),
});

export type Cmd =
  | { k: 'put'; id: RecId; props: Plain; x: number; view: Plain; title: string }
  | { k: 'update'; pick: number; props: Plain; x: number; view: Plain; title: string }
  | { k: 'props'; pick: number; patch: Plain; view: Plain | null }
  | { k: 'remove'; pick: number };

export const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  fc.record({
    k: fc.constant('put' as const),
    id: fc.constantFrom(...POOL),
    props: propsArb,
    x: fc.integer({ min: -5, max: 5 }),
    view: viewArb,
    title: fc.string({ maxLength: 3 }),
  }),
  fc.record({
    k: fc.constant('update' as const),
    pick: fc.nat(30),
    props: propsArb,
    x: fc.integer({ min: -5, max: 5 }),
    view: viewArb,
    title: fc.string({ maxLength: 3 }),
  }),
  fc.record({
    k: fc.constant('props' as const),
    pick: fc.nat(30),
    patch: patchArb,
    view: fc.option(viewArb, { nil: null }),
  }),
  fc.record({ k: fc.constant('remove' as const), pick: fc.nat(30) }),
);

export interface Script {
  origin: TxOrigin;
  cmds: Cmd[];
  /** Throw after executing this many commands (when below `cmds.length`). */
  failAfter: number | null;
}

export const scriptArb = (origins: readonly TxOrigin[]): fc.Arbitrary<Script> =>
  fc.record({
    origin: fc.constantFrom(...origins),
    cmds: fc.array(cmdArb, { minLength: 1, maxLength: 5 }),
    failAfter: fc.option(fc.nat(5), { nil: null }),
  });

export interface RunOptions {
  /**
   * `free`: planes may get any view from a command. `keep`: a plane written by a command keeps
   * the view it has (or `views` says it should have), so a user command never changes view state.
   */
  mode: 'free' | 'keep';
  /** The view a new plane gets in `keep` mode. */
  views?: Map<string, Plain>;
}

function present(tx: Tx): RecId[] {
  return POOL.filter((id) => tx.get(id) !== undefined);
}

function build(id: RecId, cmd: Extract<Cmd, { k: 'put' }>, view: Plain): DocRecord {
  if (id.startsWith('item:plane')) return plane(id, cmd.props, view, cmd.x);
  if (id.startsWith('item:')) return shape(id, cmd.props, cmd.x);
  if (id.startsWith('node:')) return node(id, cmd.props, cmd.title);
  return page(id, cmd.title);
}

/** Runs one command against a transaction. Commands that find nothing to act on do nothing. */
export function runCmd(tx: Tx, cmd: Cmd, opts: RunOptions): void {
  const viewFor = (id: RecId, wanted: Plain): Plain => {
    if (opts.mode === 'free') return wanted;
    const existing = tx.get(id) as unknown as { props?: { view?: Plain } } | undefined;
    return existing?.props?.view ?? opts.views?.get(id) ?? DEFAULT_VIEW;
  };
  switch (cmd.k) {
    case 'put':
      tx.put(build(cmd.id, cmd, viewFor(cmd.id, cmd.view)));
      return;
    case 'remove': {
      const ids = present(tx);
      if (ids.length > 0) tx.remove(ids[cmd.pick % ids.length] as RecId);
      return;
    }
    case 'update': {
      const ids = present(tx);
      if (ids.length === 0) return;
      const id = ids[cmd.pick % ids.length] as RecId;
      if (id.startsWith('item:plane')) {
        tx.update(id, { x: cmd.x, props: { ...cmd.props, view: viewFor(id, cmd.view) } });
      } else if (id.startsWith('item:')) {
        tx.update(id, { x: cmd.x, props: cmd.props });
      } else if (id.startsWith('node:')) {
        tx.update(id, { def: cmd.props, name: cmd.title });
      } else {
        tx.update(id, { title: cmd.title });
      }
      return;
    }
    case 'props': {
      const ids = present(tx).filter((id) => id.startsWith('item:'));
      if (ids.length === 0) return;
      const id = ids[cmd.pick % ids.length] as RecId;
      const patch: Plain = { ...cmd.patch };
      if (id.startsWith('item:plane') && cmd.view !== null && opts.mode === 'free') {
        patch['view'] = cmd.view;
      }
      tx.updateProps(id as ItemId, patch);
      return;
    }
  }
}

export function runScript(tx: Tx, script: Script, opts: RunOptions): void {
  script.cmds.forEach((cmd, i) => {
    if (script.failAfter !== null && i === script.failAfter) throw new Error('boom');
    runCmd(tx, cmd, opts);
  });
  if (script.failAfter !== null && script.failAfter >= script.cmds.length) {
    throw new Error('boom');
  }
}

/** Seeds a store with some records and returns the loaded snapshot. */
export function seed(store: DocStore, cmds: readonly Cmd[], mode: RunOptions['mode']): Snapshot {
  const seen = new Map<string, DocRecord>();
  for (const cmd of cmds) {
    if (cmd.k === 'put') {
      const view = cmd.id.startsWith('item:plane')
        ? mode === 'keep'
          ? DEFAULT_VIEW
          : cmd.view
        : {};
      seen.set(cmd.id, build(cmd.id, cmd, view));
    }
  }
  const snap = snapshot(...[...seen.values()].sort(byId));
  store.loadSnapshot(snap);
  return store.getSnapshot();
}

export function expectSnapshotsEqual(actual: Snapshot, expected: Snapshot): void {
  expect(actual.records).toStrictEqual(expected.records);
}

export function throwingListener(): (error: unknown) => never {
  return (error) => {
    throw error;
  };
}
