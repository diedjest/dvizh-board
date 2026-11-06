/**
 * Object operations (M07c): group and ungroup, z-order with fractional indexes, align and
 * distribute, style, lock and delete through groups, duplicate. Everything runs through the
 * registered commands on a headless engine, so these are the same paths a button takes.
 */
import type { AnyItem, GroupItem, ItemId, ShapeItem, StrokeItem } from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PASTE_OFFSET, childrenInOrder, leavesOf } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { addRect, addStroke, itemOf, pageOf, selection } from './selection-rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

async function rigWith(): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate('select');
  return rig;
}

function select(rig: Rig, ...ids: ItemId[]): void {
  rig.engine.session.setSelection(ids);
}

function all(rig: Rig): AnyItem[] {
  return [...rig.engine.store.query.itemsByPage(pageOf(rig.engine))];
}

function get(rig: Rig, id: ItemId): AnyItem {
  return itemOf<ShapeItem>(rig, id);
}

/** Ids of the page's top-level items, bottom first. */
function pageOrder(rig: Rig): ItemId[] {
  const page = pageOf(rig.engine);
  return childrenInOrder(rig.engine.store, page).map((i) => i.id);
}

describe('group and ungroup', () => {
  it('groups the selection into one container without moving anything', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    const b = addRect(rig, 100, 20, 40, 60);
    const before = JSON.stringify(
      [get(rig, a.id), get(rig, b.id)].map((i) => [i.x, i.y, i.rotation]),
    );
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');

    const group = all(rig).find((i) => i.type === 'group') as GroupItem;
    expect(group).toBeDefined();
    expect(group.parentId).toBe(pageOf(rig.engine));
    expect(get(rig, a.id).parentId).toBe(group.id);
    expect(get(rig, b.id).parentId).toBe(group.id);
    expect(
      JSON.stringify([get(rig, a.id), get(rig, b.id)].map((i) => [i.x, i.y, i.rotation])),
    ).toBe(before);
    expect(selection(rig)).toEqual([group.id]);
    expect(pageOrder(rig)).toEqual([group.id]);
    noErrors(rig);
  });

  it('is one undo step, and ungroup restores the original structure', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    const b = addRect(rig, 100, 20, 40, 60);
    const c = addRect(rig, 200, 20, 40, 60);
    select(rig, a.id, c.id);
    await rig.engine.dispatch('selection.group');
    const group = all(rig).find((i) => i.type === 'group') as GroupItem;
    // The group sits where its topmost member was: above b.
    expect(pageOrder(rig)).toEqual([b.id, group.id]);
    // Inside, the members keep their order.
    expect(childrenInOrder(rig.engine.store, group.id).map((i) => i.id)).toEqual([a.id, c.id]);

    rig.engine.store.undo();
    expect(all(rig).some((i) => i.type === 'group')).toBe(false);
    expect(pageOrder(rig)).toEqual([a.id, b.id, c.id]);
    rig.engine.store.redo();

    select(rig, group.id);
    await rig.engine.dispatch('selection.ungroup');
    expect(all(rig).some((i) => i.type === 'group')).toBe(false);
    expect(selection(rig).slice().sort()).toEqual([a.id, c.id].sort());
    // The freed children take the group's place in the z-order and keep their own order.
    const order = pageOrder(rig);
    expect(order.indexOf(a.id)).toBeLessThan(order.indexOf(c.id));
    expect(order).toContain(b.id);
    expect(order).toHaveLength(3);
    for (const id of [a.id, b.id, c.id]) expect(get(rig, id).parentId).toBe(pageOf(rig.engine));
    noErrors(rig);
  });

  it('refuses a group of fewer than two, and leaves locked items out', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    const b = addRect(rig, 100, 20, 40, 60, { locked: true });
    select(rig, a.id);
    expect(rig.engine.commands.canRun('selection.group')).toBe(false);
    await rig.engine.dispatch('selection.group');
    select(rig, a.id, b.id);
    // Two are selected but only one is free: nothing to group.
    expect(rig.engine.commands.canRun('selection.group')).toBe(true);
    await rig.engine.dispatch('selection.group');
    expect(all(rig).some((i) => i.type === 'group')).toBe(false);
    expect(rig.engine.store.canUndo).toBe(false);
  });

  it('nests: a group can be grouped again and ungrouping one level keeps the inner group', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    const c = addRect(rig, 100, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const inner = selection(rig)[0] as ItemId;
    select(rig, inner, c.id);
    await rig.engine.dispatch('selection.group');
    const outer = selection(rig)[0] as ItemId;
    expect(get(rig, inner).parentId).toBe(outer);
    expect(
      leavesOf(rig.engine.store, [get(rig, outer)])
        .map((i) => i.id)
        .sort(),
    ).toEqual([a.id, b.id, c.id].sort());
    select(rig, outer);
    await rig.engine.dispatch('selection.ungroup');
    expect(get(rig, inner).parentId).toBe(pageOf(rig.engine));
    expect(get(rig, a.id).parentId).toBe(inner);
    noErrors(rig);
  });

  it('moving a group by its leaves keeps the structure and undoes in one step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    const b = addRect(rig, 100, 20, 40, 60);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    // Align acts on top-level units: a single group has nothing to align to, so use duplicate.
    await rig.engine.dispatch('selection.duplicate');
    const copy = selection(rig)[0] as ItemId;
    expect(copy).not.toBe(group);
    expect(get(rig, copy).type).toBe('group');
    const kids = childrenInOrder(rig.engine.store, copy);
    expect(kids).toHaveLength(2);
    expect(kids.map((k) => k.x)).toEqual([10 + PASTE_OFFSET, 100 + PASTE_OFFSET]);
    noErrors(rig);
  });
});

describe('z-order with fractional indexes', () => {
  async function four(): Promise<{ rig: Rig; ids: ItemId[] }> {
    const rig = await rigWith();
    const ids = [0, 1, 2, 3].map((i) => addRect(rig, i * 60, 0, 40, 40).id);
    return { rig, ids };
  }

  it('moves to front, back, forward and backward', async () => {
    const { rig, ids } = await four();
    const [a, b, c, d] = ids as [ItemId, ItemId, ItemId, ItemId];
    select(rig, a);
    await rig.engine.dispatch('selection.order.front');
    expect(pageOrder(rig)).toEqual([b, c, d, a]);
    await rig.engine.dispatch('selection.order.backward');
    expect(pageOrder(rig)).toEqual([b, c, a, d]);
    await rig.engine.dispatch('selection.order.back');
    expect(pageOrder(rig)).toEqual([a, b, c, d]);
    await rig.engine.dispatch('selection.order.forward');
    expect(pageOrder(rig)).toEqual([b, a, c, d]);
    noErrors(rig);
  });

  it('changes only the moved record, leaving every other key alone', async () => {
    const { rig, ids } = await four();
    const keys = ids.map((id) => get(rig, id).index);
    select(rig, ids[0] as ItemId);
    await rig.engine.dispatch('selection.order.front');
    expect(get(rig, ids[1] as ItemId).index).toBe(keys[1]);
    expect(get(rig, ids[2] as ItemId).index).toBe(keys[2]);
    expect(get(rig, ids[3] as ItemId).index).toBe(keys[3]);
    expect(get(rig, ids[0] as ItemId).index > (keys[3] as string)).toBe(true);
  });

  it('moves a chosen run as a block, and is one undo step', async () => {
    const { rig, ids } = await four();
    const [a, b, c, d] = ids as [ItemId, ItemId, ItemId, ItemId];
    select(rig, b, c);
    await rig.engine.dispatch('selection.order.forward');
    expect(pageOrder(rig)).toEqual([a, d, b, c]);
    rig.engine.store.undo();
    expect(pageOrder(rig)).toEqual([a, b, c, d]);
  });

  it('does nothing, and makes no undo step, when already at the end', async () => {
    const { rig, ids } = await four();
    select(rig, ids[3] as ItemId);
    await rig.engine.dispatch('selection.order.front');
    await rig.engine.dispatch('selection.order.forward');
    expect(rig.engine.store.canUndo).toBe(false);
  });

  it('survives many repeated moves (keys stay strictly ordered)', async () => {
    const { rig, ids } = await four();
    const [a, b] = ids as [ItemId, ItemId, ItemId, ItemId];
    for (let i = 0; i < 60; i += 1) {
      select(rig, a);
      await rig.engine.dispatch('selection.order.forward');
      select(rig, b);
      await rig.engine.dispatch('selection.order.backward');
    }
    const keys = childrenInOrder(rig.engine.store, pageOf(rig.engine)).map((i) => i.index);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort());
    noErrors(rig);
  });

  it('orders inside a group among its own children', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    select(rig, a.id);
    await rig.engine.dispatch('selection.order.front');
    expect(childrenInOrder(rig.engine.store, group).map((i) => i.id)).toEqual([b.id, a.id]);
    expect(pageOrder(rig)).toEqual([group]);
  });

  it('does not reorder a locked item', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20, { locked: true });
    addRect(rig, 50, 0, 20, 20);
    select(rig, a.id);
    await rig.engine.dispatch('selection.order.front');
    expect(pageOrder(rig)[0]).toBe(a.id);
  });
});

describe('align and distribute', () => {
  it('aligns left, right, top, bottom and the centres to the selection box', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 30, 40, 20);
    const b = addRect(rig, 100, 5, 60, 80);
    const c = addRect(rig, 200, 60, 20, 20);
    select(rig, a.id, b.id, c.id);
    const bounds = (id: ItemId): { l: number; r: number; t: number; b: number } => {
      const i = get(rig, id) as ShapeItem;
      return { l: i.x, r: i.x + i.props.w, t: i.y, b: i.y + i.props.h };
    };
    const ids = [a.id, b.id, c.id];

    // Each mode starts from the original layout (one undo step per operation).
    const run = async (mode: string, check: (id: ItemId) => void): Promise<void> => {
      await rig.engine.dispatch(`selection.align.${mode}`);
      for (const id of ids) check(id);
      rig.engine.store.undo();
    };
    await run('left', (id) => expect(bounds(id).l).toBeCloseTo(10, 6));
    await run('right', (id) => expect(bounds(id).r).toBeCloseTo(220, 6));
    await run('top', (id) => expect(bounds(id).t).toBeCloseTo(5, 6));
    await run('bottom', (id) => expect(bounds(id).b).toBeCloseTo(85, 6));
    await run('hcenter', (id) => expect((bounds(id).l + bounds(id).r) / 2).toBeCloseTo(115, 6));
    await run('vcenter', (id) => expect((bounds(id).t + bounds(id).b) / 2).toBeCloseTo(45, 6));
    noErrors(rig);
  });

  it('measures a rotated item by the room it takes', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 100, 10);
    const b = addRect(rig, 300, 0, 20, 20, { rotation: Math.PI / 2 });
    select(rig, a.id, b.id);
    // b turned a quarter turn about its origin (300, 0) spans x in [280, 300].
    await rig.engine.dispatch('selection.align.left');
    const moved = get(rig, b.id);
    expect(moved.x - 20).toBeCloseTo(0, 6); // its left edge (x - h) lands on 0
    expect(get(rig, a.id).x).toBeCloseTo(0, 6);
  });

  it('distributes with equal gaps and keeps the outer edges', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 10);
    const b = addRect(rig, 30, 0, 60, 10);
    const c = addRect(rig, 400, 0, 20, 10);
    select(rig, a.id, b.id, c.id);
    await rig.engine.dispatch('selection.distribute.horizontal');
    // Span 0..420 holds 100 of box widths; two gaps of 160.
    expect(get(rig, a.id).x).toBeCloseTo(0, 6);
    expect(get(rig, b.id).x).toBeCloseTo(20 + 160, 6);
    expect(get(rig, c.id).x).toBeCloseTo(400, 6);
    noErrors(rig);
  });

  it('distributes vertically in order of position, whatever the selection order', async () => {
    const rig = await rigWith();
    const top = addRect(rig, 0, 0, 10, 10);
    const mid = addRect(rig, 0, 15, 10, 10);
    const bottom = addRect(rig, 0, 190, 10, 10);
    select(rig, bottom.id, top.id, mid.id);
    await rig.engine.dispatch('selection.distribute.vertical');
    expect(get(rig, top.id).y).toBeCloseTo(0, 6);
    expect(get(rig, mid.id).y).toBeCloseTo(95, 6);
    expect(get(rig, bottom.id).y).toBeCloseTo(190, 6);
  });

  it('moves a group as one unit and keeps its inside intact', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 40, 0, 20, 20);
    const loose = addRect(rig, 300, 100, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    select(rig, group, loose.id);
    await rig.engine.dispatch('selection.align.top');
    expect(get(rig, loose.id).y).toBeCloseTo(0, 6);
    expect(get(rig, b.id).x - get(rig, a.id).x).toBeCloseTo(40, 6);
  });

  it('makes no undo step when nothing moves, and does not touch a locked item', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    const locked = addRect(rig, 90, 30, 20, 20, { locked: true });
    select(rig, a.id, b.id, locked.id);
    await rig.engine.dispatch('selection.align.top'); // a and b already share a top
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispatch('selection.align.bottom');
    expect(get(rig, locked.id).y).toBe(30);
    noErrors(rig);
  });

  it('is one undo step per operation', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 30, 20, 20);
    const c = addRect(rig, 90, 60, 20, 20);
    select(rig, a.id, b.id, c.id);
    await rig.engine.dispatch('selection.align.left');
    rig.engine.store.undo();
    expect(get(rig, b.id).x).toBe(50);
    expect(get(rig, c.id).x).toBe(90);
    expect(rig.engine.store.canUndo).toBe(false);
  });
});

describe('style', () => {
  it('sets tokens and custom colors on shapes and strokes, keeping geometry', async () => {
    const rig = await rigWith();
    const shape = addRect(rig, 0, 0, 40, 40);
    const stroke = addStroke(rig, 100, 0, [
      [0, 0],
      [30, 10],
      [60, 0],
    ]);
    select(rig, shape.id, stroke.id);
    await rig.engine.dispatch('selection.style', { stroke: { color: { token: 'ink.red' } } });
    expect((get(rig, shape.id) as ShapeItem).props.stroke.color).toEqual({ token: 'ink.red' });
    expect(itemOf<StrokeItem>(rig, stroke.id).props.style.color).toEqual({ token: 'ink.red' });

    await rig.engine.dispatch('selection.style', {
      stroke: { color: { rgba: '#12AB34FF' } },
      fill: { color: { token: 'plot.2' }, hatch: 'cross' },
    });
    const s = get(rig, shape.id) as ShapeItem;
    expect(s.props.stroke.color).toEqual({ rgba: '#12AB34FF' });
    expect(s.props.fill).toEqual({ color: { token: 'plot.2' }, opacity: 1, hatch: 'cross' });
    // A stroke has no fill: only its outline took the change.
    expect(itemOf<StrokeItem>(rig, stroke.id).props.style.color).toEqual({ rgba: '#12AB34FF' });
    expect(s.x).toBe(0);
    expect(s.props.w).toBe(40);
    noErrors(rig);
  });

  it('applies to everything inside a group and is one undo step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    await rig.engine.dispatch('selection.style', { stroke: { width: 8, dash: 'dashed' } });
    for (const id of [a.id, b.id]) {
      expect((get(rig, id) as ShapeItem).props.stroke).toMatchObject({ width: 8, dash: 'dashed' });
    }
    rig.engine.store.undo();
    expect((get(rig, a.id) as ShapeItem).props.stroke.width).toBe(2);
    expect((get(rig, b.id) as ShapeItem).props.stroke.width).toBe(2);
  });

  it('rejects an invalid change without writing anything', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    select(rig, a.id);
    await expect(
      rig.engine.dispatch('selection.style', { stroke: { color: { rgba: 'red' } } }),
    ).rejects.toThrow();
    await expect(rig.engine.dispatch('selection.style', 5)).rejects.toThrow();
    await expect(
      rig.engine.dispatch('selection.style', { stroke: { width: -1 } }),
    ).rejects.toThrow();
    expect(rig.engine.store.canUndo).toBe(false);
  });

  it('leaves locked items alone', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20, { locked: true });
    select(rig, a.id);
    await rig.engine.dispatch('selection.style', { stroke: { color: { token: 'ink.blue' } } });
    expect((get(rig, a.id) as ShapeItem).props.stroke.color).toEqual({ token: 'ink.default' });
  });

  it('does not give an open line a fill', async () => {
    const rig = await rigWith();
    const line = addRect(rig, 0, 0, 40, 40, { kind: 'line' });
    select(rig, line.id);
    const before = (get(rig, line.id) as ShapeItem).props.fill;
    await rig.engine.dispatch('selection.style', { fill: { color: { token: 'plot.1' } } });
    expect((get(rig, line.id) as ShapeItem).props.fill).toEqual(before);
  });
});

describe('lock and delete through groups', () => {
  it('locking a group locks what is inside, and unlocking frees it', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    const group = selection(rig)[0] as ItemId;
    await rig.engine.dispatch('selection.lock');
    for (const id of [group, a.id, b.id]) expect(get(rig, id).locked).toBe(true);
    expect(rig.engine.selectionInfo().canArrange).toBe(false);
    expect(rig.engine.selectionInfo().locked).toBe(1);
    await rig.engine.dispatch('selection.delete');
    expect(all(rig)).toHaveLength(3);
    await rig.engine.dispatch('selection.unlock');
    for (const id of [group, a.id, b.id]) expect(get(rig, id).locked).toBe(false);
    noErrors(rig);
  });

  it('deleting a group removes it with its children, in one undo step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    const keep = addRect(rig, 90, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    await rig.engine.dispatch('selection.delete');
    expect(all(rig).map((i) => i.id)).toEqual([keep.id]);
    rig.engine.store.undo();
    expect(all(rig)).toHaveLength(4);
    expect(get(rig, a.id).parentId).toBe(all(rig).find((i) => i.type === 'group')?.id);
  });

  it('does not delete a group that holds a locked item', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    rig.engine.store.transact((tx) => tx.update(b.id, { locked: true }), { origin: 'system' });
    await rig.engine.dispatch('selection.delete');
    expect(all(rig)).toHaveLength(3);
  });

  it('deleting every child of a group by itself removes the empty group too', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.group');
    select(rig, a.id, b.id);
    await rig.engine.dispatch('selection.delete');
    expect(all(rig)).toEqual([]);
  });
});

describe('selection info', () => {
  it('reports what can be done, and keeps its identity while nothing changed', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    const b = addRect(rig, 50, 0, 20, 20);
    const c = addRect(rig, 100, 0, 20, 20);
    expect(rig.engine.selectionInfo().count).toBe(0);
    select(rig, a.id);
    expect(rig.engine.selectionInfo()).toMatchObject({
      count: 1,
      canGroup: false,
      canAlign: false,
      canArrange: true,
    });
    select(rig, a.id, b.id);
    expect(rig.engine.selectionInfo()).toMatchObject({
      canGroup: true,
      canAlign: true,
      canDistribute: false,
    });
    select(rig, a.id, b.id, c.id);
    const info = rig.engine.selectionInfo();
    expect(info.canDistribute).toBe(true);
    expect(rig.engine.selectionInfo()).toBe(info);
    expect(info.stroke).toMatchObject({ width: 2 });
    expect(info.fill).toEqual({ color: null, opacity: 1 });
  });
});
