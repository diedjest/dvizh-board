/**
 * QA for M07c (adversarial): properties for z-order, align and distribute, grouping, cloning and
 * paste; hostile clipboard bytes; hostile style changes. Independent oracles, no reuse of the
 * implementation's own helpers for the expected value.
 */
import fc from 'fast-check';
import {
  createSchemaRegistry,
  newId,
  type AnyItem,
  type GroupItem,
  type ItemId,
  type PageId,
  type ShapeItem,
} from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InternalClipboard,
  PASTE_OFFSET,
  childrenInOrder,
  decodeClipboard,
  encodeClipboard,
  styleItems,
} from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { addRect, pageOf, selection } from './selection-rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const schema = createSchemaRegistry();
/** Real clock: `vi.useFakeTimers()` fakes `performance`. */
const realNow = performance.now.bind(performance);

async function rigWith(clipboard = new InternalClipboard()): Promise<Rig> {
  const rig = await openEngine({ clipboard });
  rig.engine.tools.activate('select');
  return rig;
}

function page(rig: Rig): AnyItem[] {
  return [...rig.engine.store.query.itemsByPage(pageOf(rig.engine))];
}

/** The whole page as comparable JSON (records by id). */
function snapshot(rig: Rig): string {
  const list = page(rig).sort((a, b) => (a.id < b.id ? -1 : 1));
  return JSON.stringify(list);
}

function wipe(rig: Rig): void {
  const ids = page(rig).map((i) => i.id);
  rig.engine.store.transact(
    (tx) => {
      for (const id of ids) tx.remove(id);
    },
    { origin: 'system' },
  );
  rig.engine.session.setSelection([]);
}

function select(rig: Rig, ...ids: ItemId[]): void {
  rig.engine.session.setSelection(ids);
}

function topOrder(rig: Rig): ItemId[] {
  return childrenInOrder(rig.engine.store, pageOf(rig.engine)).map((i) => i.id);
}

// --- z-order ------------------------------------------------------------------------------

type Move = 'front' | 'forward' | 'backward' | 'back';

/**
 * Independent oracle: the order after `move`. Forward: each maximal run of chosen items swaps with
 * the single unchosen item right above it; backward is the mirror image.
 */
function expectedOrder(order: string[], moving: Set<string>, move: Move): string[] {
  const free = order.filter((id) => !moving.has(id));
  const mine = order.filter((id) => moving.has(id));
  if (move === 'front') return [...free, ...mine];
  if (move === 'back') return [...mine, ...free];
  const n = order.length;
  const out: string[] = [];
  if (move === 'forward') {
    let i = 0;
    while (i < n) {
      if (!moving.has(order[i]!)) {
        out.push(order[i]!);
        i += 1;
        continue;
      }
      let e = i;
      while (e + 1 < n && moving.has(order[e + 1]!)) e += 1;
      if (e + 1 < n) out.push(order[e + 1]!);
      out.push(...order.slice(i, e + 1));
      i = e + (e + 1 < n ? 2 : 1);
    }
    return out;
  }
  let i = n - 1;
  while (i >= 0) {
    if (!moving.has(order[i]!)) {
      out.unshift(order[i]!);
      i -= 1;
      continue;
    }
    let s = i;
    while (s - 1 >= 0 && moving.has(order[s - 1]!)) s -= 1;
    if (s - 1 >= 0) out.unshift(order[s - 1]!);
    out.unshift(...order.slice(s, i + 1));
    i = s - (s - 1 >= 0 ? 2 : 1);
  }
  return out;
}

describe('z-order (properties)', () => {
  it('the order matches an independent oracle; only moved records change; undo is exact', async () => {
    const rig = await rigWith();
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 9 }).chain((n) =>
          fc.record({
            chosen: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
            locked: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
            move: fc.constantFrom<Move>('front', 'forward', 'backward', 'back'),
          }),
        ),
        async ({ chosen, locked, move }) => {
          wipe(rig);
          const made = chosen.map((_, i) => addRect(rig, i * 30, 0, 20, 20, { locked: locked[i] }));
          const ids = made.map((m) => m.id);
          const moving = new Set(ids.filter((_, i) => chosen[i] && !locked[i]));
          select(rig, ...ids.filter((_, i) => chosen[i]));
          const before = snapshot(rig);
          const beforeOrder = topOrder(rig);
          expect(beforeOrder).toEqual(ids);
          const keysBefore = new Map(page(rig).map((i) => [i.id, i.index]));

          await rig.engine.dispatch(`selection.order.${move}`);

          const after = topOrder(rig);
          const want = expectedOrder(beforeOrder, moving, move);
          expect(after).toEqual(want);
          // keys are strictly ascending along the order, so the order is real, not a tie-break
          const keys = childrenInOrder(rig.engine.store, pageOf(rig.engine)).map((i) => i.index);
          for (let i = 1; i < keys.length; i += 1) expect(keys[i - 1]! < keys[i]!).toBe(true);
          // only the moved records changed
          for (const item of page(rig)) {
            if (!moving.has(item.id)) expect(item.index).toBe(keysBefore.get(item.id));
          }
          if (after.join() === beforeOrder.join()) {
            expect(snapshot(rig)).toBe(before);
          } else {
            rig.engine.store.undo();
            expect(snapshot(rig)).toBe(before);
            expect(rig.engine.store.canUndo).toBe(false);
          }
        },
      ),
      { numRuns: 80 },
    );
    noErrors(rig);
  });

  it('survives damaged sibling keys (ties, empty, odd) without throwing', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 20, 0, 10, 10);
    const c = addRect(rig, 40, 0, 10, 10);
    rig.engine.store.transact(
      (tx) => {
        tx.update<AnyItem>(a.id, { index: 'a0' });
        tx.update<AnyItem>(b.id, { index: 'a0' });
        tx.update<AnyItem>(c.id, { index: '!!' });
      },
      { origin: 'system' },
    );
    select(rig, a.id);
    for (const move of ['front', 'forward', 'backward', 'back'] as const) {
      select(rig, a.id);
      await rig.engine.dispatch(`selection.order.${move}`);
    }
    noErrors(rig);
    const keys = new Set(page(rig).map((i) => i.index));
    expect(keys.size).toBe(3);
  });
});

// --- align and distribute -----------------------------------------------------------------

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** World-aligned box of a rect shape turned about its origin: an independent oracle. */
function aabb(item: ShapeItem): Box {
  const { w, h } = item.props as unknown as { w: number; h: number };
  const c = Math.cos(item.rotation);
  const s = Math.sin(item.rotation);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ] as const) {
    xs.push(item.x + c * px - s * py);
    ys.push(item.y + s * px + c * py);
  }
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

const rectSpec = fc.record({
  x: fc.integer({ min: -400, max: 400 }),
  y: fc.integer({ min: -400, max: 400 }),
  w: fc.integer({ min: 2, max: 150 }),
  h: fc.integer({ min: 2, max: 150 }),
  rotation: fc.double({ min: -7, max: 7, noNaN: true }),
  locked: fc.boolean(),
});

describe('align and distribute (properties)', () => {
  it('align puts the chosen edge of every free item on the selection edge; undo is exact', async () => {
    const rig = await rigWith();
    await fc.assert(
      fc.asyncProperty(
        fc.array(rectSpec, { minLength: 2, maxLength: 7 }),
        fc.constantFrom('left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'),
        async (specs, mode) => {
          wipe(rig);
          const made = specs.map((s) =>
            addRect(rig, s.x, s.y, s.w, s.h, { rotation: s.rotation, locked: s.locked }),
          );
          select(rig, ...made.map((m) => m.id));
          const before = snapshot(rig);
          const freeBefore = made.filter((m) => !m.locked);
          await rig.engine.dispatch(`selection.align.${mode}`);
          if (freeBefore.length < 2) {
            expect(snapshot(rig)).toBe(before);
            return;
          }
          const boxes = freeBefore.map((m) => aabb(m));
          const L = Math.min(...boxes.map((b) => b.minX));
          const R = Math.max(...boxes.map((b) => b.maxX));
          const T = Math.min(...boxes.map((b) => b.minY));
          const B = Math.max(...boxes.map((b) => b.maxY));
          for (const m of made) {
            const now = rig.engine.store.get<ShapeItem>(m.id)!;
            if (m.locked) {
              expect(now.x).toBe(m.x);
              expect(now.y).toBe(m.y);
              continue;
            }
            const b = aabb(now);
            const tol = 1e-6;
            if (mode === 'left') expect(Math.abs(b.minX - L)).toBeLessThan(tol);
            if (mode === 'right') expect(Math.abs(b.maxX - R)).toBeLessThan(tol);
            if (mode === 'hcenter')
              expect(Math.abs((b.minX + b.maxX) / 2 - (L + R) / 2)).toBeLessThan(tol);
            if (mode === 'top') expect(Math.abs(b.minY - T)).toBeLessThan(tol);
            if (mode === 'bottom') expect(Math.abs(b.maxY - B)).toBeLessThan(tol);
            if (mode === 'vcenter')
              expect(Math.abs((b.minY + b.maxY) / 2 - (T + B) / 2)).toBeLessThan(tol);
            // Align moves, never resizes or turns.
            expect(now.rotation).toBe(m.rotation);
            expect(JSON.stringify(now.props)).toBe(JSON.stringify(m.props));
          }
          if (snapshot(rig) !== before) {
            rig.engine.store.undo();
            expect(snapshot(rig)).toBe(before);
          }
        },
      ),
      { numRuns: 80 },
    );
    noErrors(rig);
  });

  it('distribute makes equal gaps, keeps the outer edges, and is exact under undo', async () => {
    const rig = await rigWith();
    await fc.assert(
      fc.asyncProperty(
        fc.array(rectSpec, { minLength: 3, maxLength: 7 }),
        fc.constantFrom('horizontal', 'vertical'),
        async (specs, axis) => {
          wipe(rig);
          const made = specs.map((s) =>
            addRect(rig, s.x, s.y, s.w, s.h, { rotation: s.rotation, locked: false }),
          );
          select(rig, ...made.map((m) => m.id));
          const before = snapshot(rig);
          const lo = (b: Box): number => (axis === 'horizontal' ? b.minX : b.minY);
          const hi = (b: Box): number => (axis === 'horizontal' ? b.maxX : b.maxY);
          const boxesBefore = made.map((m) => aabb(m));
          const start = Math.min(...boxesBefore.map(lo));
          const end = Math.max(...boxesBefore.map(hi));
          // The order the spec gives: by centre along the axis (ties keep the selection order).
          const byCentre = made
            .map((m, i) => ({ m, c: lo(boxesBefore[i]!) + hi(boxesBefore[i]!) }))
            .sort((p, q) => p.c - q.c)
            .map((e) => e.m);
          await rig.engine.dispatch(`selection.distribute.${axis}`);
          const after = byCentre.map((m) => aabb(rig.engine.store.get<ShapeItem>(m.id)!));
          expect(Math.abs(lo(after[0]!) - start)).toBeLessThan(1e-6); // first by centre starts the extent
          expect(Math.abs(hi(after[after.length - 1]!) - end)).toBeLessThan(1e-6); // last by centre ends it
          const gaps = after.slice(1).map((b, i) => lo(b) - hi(after[i]!));
          for (const g of gaps) expect(Math.abs(g - gaps[0]!)).toBeLessThan(1e-6);
          // The cross axis is untouched.
          for (const m of made) {
            const now = rig.engine.store.get<ShapeItem>(m.id)!;
            if (axis === 'horizontal') expect(now.y).toBe(m.y);
            else expect(now.x).toBe(m.x);
          }
          if (snapshot(rig) !== before) {
            rig.engine.store.undo();
            expect(snapshot(rig)).toBe(before);
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it('a group is one unit: align moves all its members together', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 30, 0, 10, 10);
    const c = addRect(rig, 200, 100, 10, 10);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    select(rig, group, c.id);
    await rig.engine.dispatch('selection.align.left');
    const A = rig.engine.store.get<ShapeItem>(a.id)!;
    const B = rig.engine.store.get<ShapeItem>(b.id)!;
    const C = rig.engine.store.get<ShapeItem>(c.id)!;
    expect(B.x - A.x).toBeCloseTo(30, 9); // internal structure kept
    expect(C.x).toBeCloseTo(A.x, 9);
    expect(A.x).toBe(0);
  });
});

// --- grouping -----------------------------------------------------------------------------

describe('group and ungroup (properties)', () => {
  it('group then ungroup restores parents, geometry and relative order; undo twice is exact', async () => {
    const rig = await rigWith();
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 8 }).chain((n) =>
          fc.record({
            pick: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
          }),
        ),
        async ({ pick }) => {
          wipe(rig);
          const made = pick.map((_, i) => addRect(rig, i * 25, i * 3, 20, 20));
          const ids = made.map((m) => m.id);
          const chosen = ids.filter((_, i) => pick[i]);
          if (chosen.length < 2) return;
          select(rig, ...chosen);
          const before = snapshot(rig);
          await rig.engine.dispatch('selection.group');
          const group = selection(rig)[0] as ItemId;
          const g = rig.engine.store.get<GroupItem>(group)!;
          expect(g.type).toBe('group');
          // grouping changes only parentId (and the group's own record)
          for (const m of made) {
            const now = rig.engine.store.get<ShapeItem>(m.id)!;
            expect(now.x).toBe(m.x);
            expect(now.y).toBe(m.y);
            expect(now.parentId).toBe(pick[ids.indexOf(m.id)] ? group : pageOf(rig.engine));
          }
          // children keep their relative order inside the group
          expect(childrenInOrder(rig.engine.store, group).map((i) => i.id)).toEqual(chosen);
          await rig.engine.dispatch('selection.ungroup');
          expect(page(rig).some((i) => i.type === 'group')).toBe(false);
          // unselected items keep their relative order, members keep theirs
          const order = topOrder(rig);
          expect(order.filter((id) => chosen.includes(id))).toEqual(chosen);
          expect(order.filter((id) => !chosen.includes(id))).toEqual(
            ids.filter((id) => !chosen.includes(id)),
          );
          for (const m of made)
            expect(rig.engine.store.get<ShapeItem>(m.id)!.parentId).toBe(pageOf(rig.engine));
          rig.engine.store.undo();
          rig.engine.store.undo();
          expect(snapshot(rig)).toBe(before);
        },
      ),
      { numRuns: 60 },
    );
    noErrors(rig);
  });
});

// --- cloning / paste ----------------------------------------------------------------------

/** A node of a random forest: a rect or a group whose children are later nodes. */
interface NodeSpec {
  group: boolean;
  parent: number; // index of an earlier group, or -1 for the page
  rotation: number;
  color: number;
}

const forest = fc
  .integer({ min: 1, max: 12 })
  .chain((n) =>
    fc.tuple(
      ...Array.from({ length: n }, (_, i) =>
        fc.record({
          group: fc.boolean(),
          parent: fc.integer({ min: -1, max: Math.max(-1, i - 1) }),
          rotation: fc.double({ min: -3, max: 3, noNaN: true }),
          color: fc.integer({ min: 0, max: 5 }),
        }),
      ),
    ),
  )
  .map((nodes) => nodes as NodeSpec[]);

const TOKENS = ['ink.default', 'ink.red', 'ink.blue', 'ink.green', 'plot.1', 'plot.2'] as const;

/** Builds the forest in the document (no undo step). Returns the ids by node index. */
function build(rig: Rig, nodes: NodeSpec[]): ItemId[] {
  const pageId = pageOf(rig.engine);
  const ids: ItemId[] = [];
  const kinds: boolean[] = [];
  rig.engine.store.transact(
    (tx) => {
      const counter = new Map<string, number>();
      nodes.forEach((node, i) => {
        // a parent must be a group: fall back to the page when the chosen one is not
        let parent: string = pageId;
        if (node.parent >= 0 && kinds[node.parent] === true) parent = ids[node.parent] as string;
        const n = (counter.get(parent) ?? 0) + 1;
        counter.set(parent, n);
        const id = newId('item');
        ids.push(id);
        kinds.push(node.group);
        const index = `a${'0'.repeat(0)}${String.fromCharCode(96 + n)}`; // ascending siblings
        const base = {
          id,
          typeName: 'item' as const,
          pageId,
          parentId: parent as PageId,
          index,
          opacity: 1,
          locked: false,
        };
        if (node.group) {
          tx.put({ ...base, type: 'group', x: 0, y: 0, rotation: 0, props: {} } as AnyItem);
        } else {
          const r = addRectRecord(rig, i * 17, i * 5, 20 + i, 10 + i, node);
          tx.put({ ...r, ...base } as AnyItem);
        }
      });
    },
    { origin: 'system' },
  );
  return ids;
}

function addRectRecord(
  rig: Rig,
  x: number,
  y: number,
  w: number,
  h: number,
  node: NodeSpec,
): AnyItem {
  // Make the record with the helper, then take it out of the document again.
  const made = addRect(rig, x, y, w, h, {
    rotation: node.rotation,
    stroke: { color: { token: TOKENS[node.color] as (typeof TOKENS)[number] } },
  });
  rig.engine.store.transact((tx) => tx.remove(made.id), { origin: 'system' });
  return made;
}

/** The record without identity, place or order, with its children in order: its appearance. */
function canon(rig: Rig, id: ItemId, dx: number): unknown {
  const item = rig.engine.store.get<AnyItem>(id)!;
  const copy = JSON.parse(JSON.stringify(item)) as Record<string, unknown>;
  for (const key of ['id', 'index', 'parentId', 'pageId']) delete copy[key];
  if (item.type === 'group') {
    delete copy['x']; // a group's own x and y are checked by the neutrality test
    delete copy['y'];
  } else {
    copy['x'] = (copy['x'] as number) - dx;
    copy['y'] = (copy['y'] as number) - dx;
  }
  return {
    copy,
    kids: childrenInOrder(rig.engine.store, id).map((k) => canon(rig, k.id, dx)),
  };
}

describe('paste and duplicate (properties)', () => {
  it('a pasted forest is the same tree with all ids new; the source is untouched; undo is one step', async () => {
    const rig = await rigWith();
    await fc.assert(
      fc.asyncProperty(forest, fc.boolean(), async (nodes, viaDuplicate) => {
        wipe(rig);
        build(rig, nodes);
        const roots = topOrder(rig);
        select(rig, ...roots);
        const before = snapshot(rig);
        const sizeBefore = page(rig).length;
        if (viaDuplicate) {
          await rig.engine.dispatch('selection.duplicate');
        } else {
          await rig.engine.dispatch('edit.copy');
          await rig.engine.dispatch('edit.paste');
        }
        const all = page(rig);
        expect(all.length).toBe(sizeBefore * 2);
        const oldIds = new Set(JSON.parse(before).map((i: AnyItem) => i.id));
        const fresh = all.filter((i) => !oldIds.has(i.id));
        expect(fresh.length).toBe(sizeBefore);
        // the source records are byte-identical
        const source = all.filter((i) => oldIds.has(i.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(JSON.stringify(source)).toBe(before);
        // every clone's parent is the page or another clone
        const freshIds = new Set(fresh.map((i) => i.id as string));
        for (const item of fresh) {
          expect(item.parentId === pageOf(rig.engine) || freshIds.has(item.parentId)).toBe(true);
          expect(item.pageId).toBe(pageOf(rig.engine));
          expect(item.locked).toBe(false);
        }
        // structure: the selected pasted roots, bottom first, match the originals bottom first
        const pastedRoots = [...selection(rig)];
        expect(pastedRoots).toHaveLength(roots.length);
        roots.forEach((root, i) => {
          expect(canon(rig, pastedRoots[i] as ItemId, PASTE_OFFSET)).toEqual(canon(rig, root, 0));
        });
        // the paste is above everything that was there, in the same relative order
        const order = topOrder(rig);
        expect(order.slice(0, roots.length)).toEqual(roots);
        expect(order.slice(roots.length)).toEqual(pastedRoots);
        const keys = childrenInOrder(rig.engine.store, pageOf(rig.engine)).map((i) => i.index);
        for (let i = 1; i < keys.length; i += 1) expect(keys[i - 1]! < keys[i]!).toBe(true);
        rig.engine.store.undo();
        expect(snapshot(rig)).toBe(before);
        expect(rig.engine.store.canUndo).toBe(false);
      }),
      { numRuns: 60 },
    );
    noErrors(rig);
  });

  // KNOWN DEFECT (QA M07c, reported as K-M07c-7): `cloneItems` adds the paste offset to the
  // group record's own x and y, though a group is documented to stay at 0, 0 (render/group-def.ts
  // and the M07c Decision row). Harmless today (nothing reads a group's x or y), so `it.fails`;
  // when the clone leaves group records alone this turns red: then remove `.fails`.
  it.fails(
    'a duplicated or pasted group keeps its own record neutral (x, y, rotation stay 0)',
    async () => {
      const rig = await rigWith();
      const a = addRect(rig, 10, 10, 20, 20);
      const b = addRect(rig, 50, 10, 20, 20);
      select(rig, a.id, b.id);
      await rig.engine.dispatch('selection.group');
      const group = selection(rig)[0] as ItemId;
      await rig.engine.dispatch('selection.duplicate');
      await rig.engine.dispatch('edit.copy');
      await rig.engine.dispatch('edit.paste');
      const groups = page(rig).filter((i) => i.type === 'group');
      expect(groups).toHaveLength(3);
      for (const g of groups) {
        expect([g.id === group ? 'orig' : 'copy', g.x, g.y, g.rotation]).toEqual([
          g.id === group ? 'orig' : 'copy',
          0,
          0,
          0,
        ]);
      }
    },
  );
});

// --- hostile clipboard bytes --------------------------------------------------------------

describe('hostile clipboard payloads', () => {
  async function goodPayload(rig: Rig): Promise<Uint8Array> {
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 20, 0, 10, 10);
    const g = {
      id: newId('item'),
      typeName: 'item',
      type: 'group',
      pageId: pageOf(rig.engine),
      parentId: pageOf(rig.engine),
      index: 'a0',
      x: 0,
      y: 0,
      rotation: 0,
      opacity: 1,
      locked: false,
      props: {},
    } as unknown as AnyItem;
    return encodeClipboard({
      boardId: 'b',
      pageId: 'p',
      items: [g, { ...a, parentId: g.id } as AnyItem, { ...b, parentId: g.id } as AnyItem],
      blobs: [],
    });
  }

  it('no prefix and no byte flip makes decode throw; whatever decodes is schema-valid and a sound forest', async () => {
    const rig = await rigWith();
    const good = await goodPayload(rig);
    expect(decodeClipboard(good, schema)).not.toBeNull();
    for (let n = 0; n < good.length; n += 1) {
      expect(() => decodeClipboard(good.slice(0, n), schema)).not.toThrow();
      expect(decodeClipboard(good.slice(0, n), schema)).toBeNull();
    }
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(good.length - 1), fc.integer({ min: 0, max: 255 })), {
          minLength: 1,
          maxLength: 6,
        }),
        (flips) => {
          const bytes = Uint8Array.from(good);
          for (const [pos, val] of flips) bytes[pos] = val;
          const out = decodeClipboard(bytes, schema);
          if (out === null) return;
          const ids = new Set(out.items.map((i) => i.id));
          expect(ids.size).toBe(out.items.length);
          for (const item of out.items) {
            expect(schema.items.safeParse(item).success).toBe(true);
            if (ids.has(item.parentId as ItemId)) {
              const p = out.items.find((i) => i.id === item.parentId)!;
              expect(['group', 'frame']).toContain(p.type);
            }
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('pasting arbitrary mutated bytes never throws and leaves a well-formed page', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    const good = await goodPayload(rig);
    wipe(rig);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.nat(good.length - 1), fc.integer({ min: 0, max: 255 })), {
          maxLength: 5,
        }),
        async (flips) => {
          wipe(rig);
          const bytes = Uint8Array.from(good);
          for (const [pos, val] of flips) bytes[pos] = val;
          shared.set(bytes);
          await rig.engine.dispatch('edit.paste');
          const everything = page(rig);
          const byId = new Map(everything.map((i) => [i.id as string, i]));
          for (const item of everything) {
            expect(schema.items.safeParse(item).success).toBe(true);
            expect(Number.isFinite(item.x + item.y + item.rotation)).toBe(true);
            if (item.parentId !== pageOf(rig.engine)) {
              expect(byId.get(item.parentId)?.type).toBe('group');
            }
          }
        },
      ),
      { numRuns: 150 },
    );
    noErrors(rig);
  });

  it('non-finite coordinates in a payload never reach the document', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    const a = addRect(rig, 0, 0, 10, 10);
    wipe(rig);
    for (const bad of [Infinity, -Infinity, NaN]) {
      for (const key of ['x', 'y', 'rotation', 'opacity'] as const) {
        shared.set(
          encodeClipboard({
            boardId: 'b',
            pageId: 'p',
            items: [{ ...a, [key]: bad } as AnyItem],
            blobs: [],
          }),
        );
        await rig.engine.dispatch('edit.paste');
      }
    }
    for (const item of page(rig)) {
      expect(Number.isFinite(item.x)).toBe(true);
      expect(Number.isFinite(item.y)).toBe(true);
      expect(Number.isFinite(item.rotation)).toBe(true);
      expect(Number.isFinite(item.opacity)).toBe(true);
    }
  });

  it('a __proto__ key in a payload does not pollute Object.prototype', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    const a = addRect(rig, 0, 0, 10, 10);
    wipe(rig);
    const evil = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"p2":1}}}',
    );
    shared.set(
      encodeClipboard({
        boardId: 'b',
        pageId: 'p',
        items: [{ ...a, ...evil, props: { ...a.props, ...evil } } as AnyItem],
        blobs: [
          {
            hash: 'sha256:' + '0'.repeat(64),
            mime: 'image/png',
            data: new Uint8Array(1),
            ...evil,
          } as never,
        ],
      }),
    );
    await rig.engine.dispatch('edit.paste');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(({} as Record<string, unknown>)['p2']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  it('a payload with an enormous number of items is bounded in time', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    const a = addRect(rig, 0, 0, 10, 10);
    wipe(rig);
    const items: AnyItem[] = [];
    for (let i = 0; i < 3000; i += 1) items.push({ ...a, id: newId('item'), x: i } as AnyItem);
    shared.set(encodeClipboard({ boardId: 'b', pageId: 'p', items, blobs: [] }));
    const start = realNow();
    await rig.engine.dispatch('edit.paste');
    expect(page(rig)).toHaveLength(3000);
    expect(realNow() - start).toBeLessThan(5000);
  });
});

// --- style --------------------------------------------------------------------------------

describe('selection.style (hostile input)', () => {
  it('rejects invalid changes before writing anything', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const before = snapshot(rig);
    const bad: unknown[] = [
      null,
      [],
      'red',
      { stroke: { width: NaN } },
      { stroke: { width: -1 } },
      { stroke: { width: Infinity } },
      { stroke: { color: { token: 'ink.nope' } } },
      { stroke: { color: { rgba: 'red' } } },
      { stroke: { color: { rgba: '#12' } } },
      { stroke: { dash: 'wavy' } },
      { fill: { color: 'red' } },
      { fill: { hatch: 'zigzag' } },
    ];
    for (const change of bad) {
      expect(() => styleItems(rig.engine.store, [a.id], change as never)).toThrow();
      expect(snapshot(rig)).toBe(before);
    }
    expect(rig.engine.store.canUndo).toBe(false);
  });

  it('a style change is one undo step, skips locked items, and reaches inside nested groups', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 30, 0, 10, 10);
    const c = addRect(rig, 60, 0, 10, 10);
    const d = addRect(rig, 90, 0, 10, 10, { locked: true });
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const inner = selection(rig)[0] as ItemId;
    select(rig, inner, c.id);
    await rig.engine.dispatch('selection.group');
    const outer = selection(rig)[0] as ItemId;
    const before = snapshot(rig);
    const n = styleItems(rig.engine.store, [outer, d.id], {
      stroke: { color: { token: 'ink.red' } },
    });
    expect(n).toBe(3);
    for (const id of [a.id, b.id, c.id]) {
      expect(rig.engine.store.get<ShapeItem>(id)!.props.stroke.color).toEqual({ token: 'ink.red' });
    }
    expect(rig.engine.store.get<ShapeItem>(d.id)!.props.stroke.color).toEqual(d.props.stroke.color);
    // same change again: nothing to do, no step
    expect(styleItems(rig.engine.store, [outer], { stroke: { color: { token: 'ink.red' } } })).toBe(
      0,
    );
    rig.engine.store.undo();
    expect(snapshot(rig)).toBe(before);
  });
});

// --- lock / delete through groups ---------------------------------------------------------

describe('lock and delete with groups', () => {
  it('a group with a locked member cannot be deleted, cut, restyled or reordered', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 30, 0, 10, 10, { locked: true });
    const other = addRect(rig, 60, 0, 10, 10);
    select(rig, a.id, b.id);
    // damaged data: a group holding a locked and an unlocked child
    const gid = newId('item');
    rig.engine.store.transact(
      (tx) => {
        tx.put({
          id: gid,
          typeName: 'item',
          type: 'group',
          pageId: pageOf(rig.engine),
          parentId: pageOf(rig.engine),
          index: 'a5',
          x: 0,
          y: 0,
          rotation: 0,
          opacity: 1,
          locked: false,
          props: {},
        } as AnyItem);
        tx.update<AnyItem>(a.id, { parentId: gid });
        tx.update<AnyItem>(b.id, { parentId: gid });
      },
      { origin: 'system' },
    );
    select(rig, gid);
    const before = snapshot(rig);
    await rig.engine.dispatch('selection.delete');
    expect(snapshot(rig)).toBe(before);
    select(rig, gid);
    await rig.engine.dispatch('edit.cut');
    expect(snapshot(rig)).toBe(before);
    select(rig, gid, other.id);
    await rig.engine.dispatch('selection.order.front');
    expect(topOrder(rig).indexOf(gid as ItemId)).toBeLessThan(topOrder(rig).indexOf(other.id));
    noErrors(rig);
  });

  it('lock then unlock a group round-trips every member; each is one undo step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 30, 0, 10, 10);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    const before = snapshot(rig);
    await rig.engine.dispatch('selection.lock');
    for (const id of [group, a.id, b.id])
      expect(rig.engine.store.get<AnyItem>(id)!.locked).toBe(true);
    await rig.engine.dispatch('selection.unlock');
    expect(snapshot(rig)).toBe(before);
    rig.engine.store.undo();
    for (const id of [group, a.id, b.id])
      expect(rig.engine.store.get<AnyItem>(id)!.locked).toBe(true);
    rig.engine.store.undo();
    expect(snapshot(rig)).toBe(before);
  });
});

// --- copy racing with delete --------------------------------------------------------------

describe('copy reads the items before it awaits', () => {
  it('deleting the originals right after copy still pastes them', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 5, 5, 10, 10);
    select(rig, a.id);
    const pending = rig.engine.clipboard.copy([a.id]);
    rig.engine.store.transact((tx) => tx.remove(a.id), { origin: 'system' });
    await pending;
    await rig.engine.dispatch('edit.paste');
    const now = page(rig);
    expect(now).toHaveLength(1);
    expect(now[0]!.x).toBe(5); // original is gone, so the paste lands exactly where it was
  });
});
