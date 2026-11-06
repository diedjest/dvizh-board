import { localToWorld, worldToLocal } from '@dvizh/render';
import { decodeStrokePoints, type ShapeItem, type StrokeItem } from '@dvizh/schema';
import type { PatchBatch } from '@dvizh/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HANDLE_PX,
  ROTATE_OFFSET_PX,
  decodeSession,
  encodeSession,
  frameHandles,
  computeFrame,
} from '../src/index';
import { noErrors, openEngine, settle, type Rig } from './rig';
import {
  Mouse,
  addRect,
  addStroke,
  itemOf,
  pageOf,
  pressDelete,
  pressEscape,
  registry,
  selection,
  type Pt,
} from './selection-rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

async function rigWith(tool = 'select'): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate(tool);
  return rig;
}

function snapshotRecords(rig: Rig): string {
  // Records are plain data except Uint8Array points; JSON of the sorted snapshot is a full compare.
  return JSON.stringify(rig.engine.store.getSnapshot().records, (_k, v: unknown) =>
    v instanceof Uint8Array ? Array.from(v) : v,
  );
}

function batches(rig: Rig): PatchBatch[] {
  const seen: PatchBatch[] = [];
  rig.engine.store.subscribe((b) => seen.push(b));
  return seen;
}

function world(item: ShapeItem | StrokeItem, local: Pt): Pt {
  return localToWorld(item, local);
}

function close(a: Pt, b: Pt, digits = 6): void {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
}

// --- Picking ------------------------------------------------------------------------------------

describe('click selection', () => {
  it('selects the topmost item under the pointer and clears on empty space', async () => {
    const rig = await rigWith();
    const under = addRect(rig, 100, 100, 200, 200, { rotation: 0 });
    const over = addRect(rig, 150, 150, 100, 100);
    // Hollow shapes are hit only near their stroke: click on the over one's edge.
    const mouse = new Mouse(rig);
    mouse.click({ x: 150, y: 200 });
    expect(selection(rig)).toEqual([over.id]);
    // The under one's own edge, away from the other.
    mouse.click({ x: 100, y: 150 });
    expect(selection(rig)).toEqual([under.id]);
    mouse.click({ x: 600, y: 600 });
    expect(selection(rig)).toEqual([]);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Shift-click adds, then removes, an item', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const b = addRect(rig, 400, 100, 100, 100);
    const mouse = new Mouse(rig);
    // Pressed away from the handles, which are on the frame's corners and edge middles.
    mouse.click({ x: 100, y: 125 });
    mouse.click({ x: 400, y: 125 }, { shift: true });
    expect(selection(rig)).toEqual([a.id, b.id]);
    mouse.click({ x: 100, y: 125 }, { shift: true });
    expect(selection(rig)).toEqual([b.id]);
    mouse.click({ x: 100, y: 125 }, { shift: true });
    expect(selection(rig)).toEqual([b.id, a.id]);
    // A plain click on one of several selected items narrows to it.
    mouse.click({ x: 400, y: 125 });
    expect(selection(rig)).toEqual([b.id]);
    await rig.engine.dispose();
  });

  it('selection is session state: it writes nothing to the document and is saved with the session', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    addRect(rig, 400, 100, 100, 100);
    const before = snapshotRecords(rig);
    const seen = batches(rig);
    const undoBefore = rig.engine.store.canUndo;
    new Mouse(rig).click({ x: 100, y: 150 });
    new Mouse(rig, 2).drag({ x: 50, y: 50 }, { x: 600, y: 300 });
    expect(selection(rig).length).toBe(2);
    expect(seen).toHaveLength(0);
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canUndo).toBe(undoBefore);
    // The saved session carries it.
    const saved = decodeSession(encodeSession(rig.engine.session.getState()));
    expect(saved.selection).toEqual(selection(rig));
    expect(selection(rig)).toContain(a.id);
    await rig.engine.dispose();
  });

  it('a locked item can be selected', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100, { locked: true });
    new Mouse(rig).click({ x: 100, y: 150 });
    expect(selection(rig)).toEqual([a.id]);
    await rig.engine.dispose();
  });

  it('Esc with nothing to cancel clears the selection; choosing another tool does too', async () => {
    const rig = await rigWith();
    addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    expect(selection(rig)).toHaveLength(1);
    pressEscape(rig);
    expect(selection(rig)).toEqual([]);
    mouse.click({ x: 100, y: 150 });
    await rig.engine.dispatch('tool.pen');
    expect(selection(rig)).toEqual([]);
    // Select and Lasso share the selection.
    await rig.engine.dispatch('tool.select');
    mouse.click({ x: 100, y: 150 });
    await rig.engine.dispatch('tool.lasso');
    expect(selection(rig)).toHaveLength(1);
    await rig.engine.dispose();
  });
});

describe('marquee', () => {
  async function scene() {
    const rig = await rigWith();
    const small = addRect(rig, 100, 100, 50, 50);
    const wide = addRect(rig, 100, 300, 400, 100);
    const far = addRect(rig, 700, 100, 50, 50);
    const locked = addRect(rig, 120, 120, 10, 10, { locked: true });
    return { rig, small, wide, far, locked };
  }

  it('left to right encloses: only items wholly inside are selected, never locked ones', async () => {
    const { rig, small, wide } = await scene();
    const mouse = new Mouse(rig);
    mouse.drag({ x: 80, y: 80 }, { x: 200, y: 400 });
    // `wide` is cut by the marquee, `locked` is inside but locked.
    expect(selection(rig)).toEqual([small.id]);
    mouse.drag({ x: 80, y: 80 }, { x: 600, y: 450 });
    expect(new Set(selection(rig))).toEqual(new Set([small.id, wide.id]));
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('right to left touches: an item the marquee crosses is selected', async () => {
    const { rig, small, wide } = await scene();
    const mouse = new Mouse(rig);
    mouse.drag({ x: 200, y: 430 }, { x: 80, y: 80 });
    expect(new Set(selection(rig))).toEqual(new Set([small.id, wide.id]));
    // A hollow shape that only surrounds the marquee is not touched.
    mouse.drag({ x: 350, y: 350 }, { x: 300, y: 330 });
    expect(selection(rig)).toEqual([]);
    await rig.engine.dispose();
  });

  it('Shift adds to the selection; Esc during the drag restores the old one', async () => {
    const { rig, small, far } = await scene();
    const mouse = new Mouse(rig);
    mouse.click({ x: 700, y: 125 });
    expect(selection(rig)).toEqual([far.id]);
    mouse.down({ x: 80, y: 80 }, { shift: true });
    mouse.glide({ x: 200, y: 200 }, 3, { shift: true });
    expect(new Set(selection(rig))).toEqual(new Set([far.id, small.id]));
    pressEscape(rig);
    expect(selection(rig)).toEqual([far.id]);
    mouse.up();
    expect(selection(rig)).toEqual([far.id]);
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });

  it('a click on empty space selects nothing and does not start a marquee', async () => {
    const { rig } = await scene();
    new Mouse(rig).drag({ x: 600, y: 600 }, { x: 601, y: 601 });
    expect(selection(rig)).toEqual([]);
    await rig.engine.dispose();
  });

  it('works under a panned, zoomed camera', async () => {
    const { rig, small } = await scene();
    rig.engine.camera.zoomAbout({ x: 0, y: 0 }, 2);
    rig.engine.camera.panBy(-30, -10);
    const cam = rig.engine.camera.camera;
    const a = cam.worldToScreen({ x: 90, y: 90 });
    const b = cam.worldToScreen({ x: 160, y: 160 });
    new Mouse(rig).drag(a, b);
    expect(selection(rig)).toEqual([small.id]);
    await rig.engine.dispose();
  });
});

describe('lasso', () => {
  it('selects what the loop encloses, including a round stroke hugged closely', async () => {
    const rig = await rigWith('lasso');
    const inside = addRect(rig, 200, 200, 60, 60);
    const outside = addRect(rig, 500, 200, 60, 60);
    const circle: [number, number][] = [];
    for (let i = 0; i <= 40; i += 1) {
      const a = (i / 40) * 2 * Math.PI;
      circle.push([100 * Math.cos(a), 100 * Math.sin(a)]);
    }
    const ring = addStroke(rig, 800, 300, circle);
    const mouse = new Mouse(rig);
    // A loop around the first rectangle only.
    const loop = [
      { x: 150, y: 150 },
      { x: 320, y: 150 },
      { x: 320, y: 320 },
      { x: 150, y: 320 },
    ];
    mouse.down(loop[0] as Pt);
    for (const p of loop.slice(1)) mouse.glide(p, 3);
    mouse.glide(loop[0] as Pt, 3);
    mouse.up();
    expect(selection(rig)).toEqual([inside.id]);
    // A loop only just outside the ring, so the corners of its box are outside the loop.
    const around: Pt[] = [];
    for (let i = 0; i < 24; i += 1) {
      const a = (i / 24) * 2 * Math.PI;
      around.push({ x: 800 + 106 * Math.cos(a), y: 300 + 106 * Math.sin(a) });
    }
    mouse.down(around[0] as Pt);
    for (const p of around.slice(1)) mouse.glide(p, 2);
    mouse.glide(around[0] as Pt, 2);
    mouse.up();
    expect(selection(rig)).toEqual([ring.id]);
    expect(selection(rig)).not.toContain(outside.id);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a loop that cuts an item does not select it; Esc restores the old selection', async () => {
    const rig = await rigWith('lasso');
    const a = addRect(rig, 200, 200, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 200, y: 250 });
    expect(selection(rig)).toEqual([a.id]);
    mouse.down({ x: 100, y: 100 });
    mouse.glide({ x: 250, y: 100 }, 3);
    mouse.glide({ x: 250, y: 400 }, 3);
    mouse.glide({ x: 100, y: 400 }, 3);
    mouse.glide({ x: 100, y: 100 }, 3);
    expect(selection(rig)).toEqual([]);
    pressEscape(rig);
    expect(selection(rig)).toEqual([a.id]);
    mouse.up();
    expect(selection(rig)).toEqual([a.id]);
    await rig.engine.dispose();
  });

  it('still moves and handles like the Select tool when pressed on an item', async () => {
    const rig = await rigWith('lasso');
    const a = addRect(rig, 200, 200, 100, 100);
    new Mouse(rig).drag({ x: 200, y: 250 }, { x: 260, y: 290 });
    expect(itemOf<ShapeItem>(rig, a.id)).toMatchObject({ x: 260, y: 240 });
    await rig.engine.dispose();
  });
});

// --- Move -----------------------------------------------------------------------------------

describe('move', () => {
  it('a multi-select drag is exactly one undo step, and writes at every move', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const b = addRect(rig, 400, 100, 100, 100, { rotation: 0.4 });
    const c = addStroke(rig, 600, 400, [
      [0, 0],
      [50, 30],
      [90, 10],
    ]);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    // `b` is rotated: pick it on its own left edge.
    mouse.click(world(b, { x: 0, y: 50 }), { shift: true });
    mouse.click({ x: 600, y: 400 }, { shift: true });
    expect(new Set(selection(rig))).toEqual(new Set([a.id, b.id, c.id]));

    const undoDepth = (): number => {
      let n = 0;
      while (rig.engine.store.canUndo) {
        rig.engine.store.undo();
        n += 1;
      }
      for (let i = 0; i < n; i += 1) rig.engine.store.redo();
      return n;
    };
    expect(undoDepth()).toBe(0);
    const before = snapshotRecords(rig);
    const seen = batches(rig);

    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 160, y: 165 }, 6);
    // Frame-rate writes: every move is a real batch, and the items are already moved.
    expect(seen.length).toBeGreaterThanOrEqual(6);
    expect(itemOf<ShapeItem>(rig, a.id).x).toBeCloseTo(160, 9);
    mouse.up();
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.move');

    for (const [id, was] of [
      [a.id, a],
      [b.id, b],
      [c.id, c],
    ] as const) {
      const now = itemOf<ShapeItem>(rig, id);
      expect(now.x).toBeCloseTo(was.x + 60, 9);
      expect(now.y).toBeCloseTo(was.y + 40, 9);
      expect(now.rotation).toBe(was.rotation);
    }
    // One undo restores everything; one redo brings it all back.
    const after = snapshotRecords(rig);
    rig.engine.store.undo();
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canUndo).toBe(false);
    rig.engine.store.redo();
    expect(snapshotRecords(rig)).toBe(after);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Esc mid-drag restores the exact prior state through bailToMark, with no undo step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    addStroke(rig, 400, 400, [
      [0, 0],
      [10, 20],
    ]);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    const before = snapshotRecords(rig);
    const hadUndo = rig.engine.store.canUndo;
    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 300, y: 325 }, 5);
    expect(itemOf<ShapeItem>(rig, a.id).x).toBeCloseTo(300, 9);
    expect(snapshotRecords(rig)).not.toBe(before);
    pressEscape(rig);
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canUndo).toBe(hadUndo);
    expect(rig.engine.tools.busy).toBe(false);
    // The release after Esc, and more moves, change nothing.
    mouse.glide({ x: 350, y: 400 }, 2);
    mouse.up();
    expect(snapshotRecords(rig)).toBe(before);
    // Undo is usable again (no mark was left open).
    expect(() => rig.engine.store.canUndo).not.toThrow();
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a second finger mid-drag cancels the drag and restores the state', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    new Mouse(rig).click({ x: 100, y: 150 });
    const before = snapshotRecords(rig);
    const mouse = new Mouse(rig);
    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 200, y: 225 }, 4);
    expect(itemOf<ShapeItem>(rig, a.id).x).not.toBe(100);
    rig.engine.tools.cancel();
    expect(snapshotRecords(rig)).toBe(before);
    await rig.engine.dispose();
  });

  it('a click without movement makes no undo step; a drag that returns home makes none either', async () => {
    const rig = await rigWith();
    addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    expect(rig.engine.store.canUndo).toBe(false);
    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 200, y: 225 }, 3);
    mouse.glide({ x: 100, y: 125 }, 3);
    mouse.up();
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('pressing an unselected item selects it and moves only it', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const b = addRect(rig, 400, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    mouse.drag({ x: 400, y: 125 }, { x: 450, y: 165 });
    expect(selection(rig)).toEqual([b.id]);
    expect(itemOf<ShapeItem>(rig, a.id).x).toBe(100);
    expect(itemOf<ShapeItem>(rig, b.id)).toMatchObject({ x: 450, y: 140 });
    await rig.engine.dispose();
  });

  it('Shift locks the move to one axis', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    new Mouse(rig).drag({ x: 100, y: 150 }, { x: 260, y: 170 }, { shift: true });
    expect(itemOf<ShapeItem>(rig, a.id)).toMatchObject({ x: 260, y: 100 });
    await rig.engine.dispose();
  });

  it('moves in world units under zoom', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    rig.engine.camera.zoomAbout({ x: 0, y: 0 }, 4);
    const cam = rig.engine.camera.camera;
    const from = cam.worldToScreen({ x: 100, y: 150 });
    new Mouse(rig).drag(from, { x: from.x + 40, y: from.y + 80 });
    const now = itemOf<ShapeItem>(rig, a.id);
    expect(now.x).toBeCloseTo(110, 9);
    expect(now.y).toBeCloseTo(120, 9);
    await rig.engine.dispose();
  });
});

// --- Lock and delete -------------------------------------------------------------------------

describe('locked items', () => {
  it('cannot be moved or deleted, but can be unlocked and then can', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100, { locked: true });
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    const before = snapshotRecords(rig);

    mouse.drag({ x: 100, y: 150 }, { x: 300, y: 350 });
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canUndo).toBe(false);

    pressDelete(rig);
    expect(snapshotRecords(rig)).toBe(before);
    await rig.engine.dispatch('selection.delete');
    expect(snapshotRecords(rig)).toBe(before);
    expect(selection(rig)).toEqual([a.id]);

    await rig.engine.dispatch('selection.unlock');
    expect(itemOf<ShapeItem>(rig, a.id).locked).toBe(false);
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.unlock');

    mouse.drag({ x: 100, y: 125 }, { x: 300, y: 325 });
    expect(itemOf<ShapeItem>(rig, a.id)).toMatchObject({ x: 300, y: 300 });

    pressDelete(rig);
    expect(rig.engine.store.get(a.id)).toBeUndefined();
    expect(selection(rig)).toEqual([]);
    rig.engine.store.undo();
    expect(rig.engine.store.get(a.id)).toBeDefined();
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('locking is one undo step, and a locked item shows no handles and cannot be resized or rotated', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    await rig.engine.dispatch('selection.lock');
    expect(itemOf<ShapeItem>(rig, a.id).locked).toBe(true);
    const before = snapshotRecords(rig);
    // Where the south-east handle would be, and the rotation handle.
    mouse.drag({ x: 200, y: 200 }, { x: 300, y: 300 });
    mouse.drag({ x: 150, y: 100 - ROTATE_OFFSET_PX }, { x: 300, y: 50 });
    expect(snapshotRecords(rig)).toBe(before);
    rig.engine.store.undo();
    expect(itemOf<ShapeItem>(rig, a.id).locked).toBe(false);
    await rig.engine.dispose();
  });

  it('in a mixed selection only the unlocked items move, and Delete removes only them', async () => {
    const rig = await rigWith();
    const free = addRect(rig, 100, 100, 100, 100);
    const fixed = addRect(rig, 400, 100, 100, 100, { locked: true });
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    mouse.click({ x: 400, y: 150 }, { shift: true });
    expect(new Set(selection(rig))).toEqual(new Set([free.id, fixed.id]));
    mouse.drag({ x: 100, y: 125 }, { x: 150, y: 175 });
    expect(itemOf<ShapeItem>(rig, free.id)).toMatchObject({ x: 150, y: 150 });
    expect(itemOf<ShapeItem>(rig, fixed.id)).toMatchObject({ x: 400, y: 100 });
    pressDelete(rig);
    expect(rig.engine.store.get(free.id)).toBeUndefined();
    expect(rig.engine.store.get(fixed.id)).toBeDefined();
    expect(selection(rig)).toEqual([fixed.id]);
    await rig.engine.dispose();
  });

  it('a board that cannot be edited lets you select but not change', async () => {
    const first = await openEngine();
    await first.engine.dispose();
    first.board.schemaVersion = 99; // written by a newer version: opens read-only
    const rig = await openEngine({}, { repo: first.repo, id: first.board.id });
    rig.engine.tools.activate('select');
    expect(rig.engine.board.view.readOnly).toBe(true);
    const a = addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    expect(selection(rig)).toEqual([a.id]);
    const before = snapshotRecords(rig);
    mouse.drag({ x: 100, y: 125 }, { x: 200, y: 225 });
    mouse.drag({ x: 200, y: 200 }, { x: 300, y: 300 });
    pressDelete(rig);
    expect(snapshotRecords(rig)).toBe(before);
    await rig.engine.dispose();
  });
});

// --- Resize -----------------------------------------------------------------------------------

describe('resize', () => {
  /** The screen position of a handle of the current frame. */
  function handleAt(rig: Rig, id: string): Pt {
    const items = selection(rig).map((s) => rig.engine.store.get(s as never) as ShapeItem);
    const frame = computeFrame(items, registry, rig.engine.scene.ctx);
    if (frame === null) throw new Error('no frame');
    const zoom = rig.engine.camera.camera.zoom;
    const handle = frameHandles(frame, zoom).find((h) => h.id === id);
    if (handle === undefined) throw new Error(`no handle ${id}`);
    return rig.engine.camera.camera.worldToScreen(localToWorld(frame.place, handle.local));
  }

  it('on a rotated rectangle the dragged corner follows the pointer in the item frame and the opposite corner stays', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: 0.6 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    const start = handleAt(rig, 'se');
    const target = world(rect, { x: 150, y: 90 });
    mouse.drag(start, target);
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.rotation).toBeCloseTo(0.6, 12);
    expect(now.props.w).toBeCloseTo(150, 6);
    expect(now.props.h).toBeCloseTo(90, 6);
    // The north-west corner, the anchor, has not moved in the world.
    close(world(now, { x: 0, y: 0 }), world(rect, { x: 0, y: 0 }));
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.resize');
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('dragging the north-west corner of a rotated rectangle keeps the south-east corner in place', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: -1.1 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    const start = handleAt(rig, 'nw');
    mouse.drag(start, world(rect, { x: -40, y: -25 }));
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.props.w).toBeCloseTo(140, 6);
    expect(now.props.h).toBeCloseTo(85, 6);
    close(world(now, { x: now.props.w, y: now.props.h }), world(rect, { x: 100, y: 60 }));
    await rig.engine.dispose();
  });

  it('an edge handle on a rotated shape changes one side only', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: 2.4 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    mouse.drag(handleAt(rig, 'e'), world(rect, { x: 180, y: 999 }));
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.props.w).toBeCloseTo(180, 6);
    expect(now.props.h).toBeCloseTo(60, 6);
    close(world(now, { x: 0, y: 0 }), world(rect, { x: 0, y: 0 }));
    await rig.engine.dispose();
  });

  it('Shift keeps the proportions of a rotated shape', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 50, { rotation: 0.9 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 25 }));
    mouse.drag(handleAt(rig, 'se'), world(rect, { x: 300, y: 120 }), { shift: true });
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.props.w / now.props.h).toBeCloseTo(2, 9);
    expect(now.props.w).toBeCloseTo(300, 6);
    close(world(now, { x: 0, y: 0 }), world(rect, { x: 0, y: 0 }));
    await rig.engine.dispose();
  });

  it('never flips: dragging past the opposite side stops at a minimum size', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60);
    const mouse = new Mouse(rig);
    mouse.click({ x: 300, y: 230 });
    mouse.drag(handleAt(rig, 'se'), { x: 100, y: 100 });
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.props.w).toBeGreaterThan(0);
    expect(now.props.h).toBeGreaterThan(0);
    expect(now.props.w).toBeLessThanOrEqual(2 + 1e-9);
    expect(now.x).toBeCloseTo(300, 9);
    await rig.engine.dispose();
  });

  it('resizing a stroke rewrites its points and bounds in one change; the width stays as styled', async () => {
    const rig = await rigWith();
    const stroke = addStroke(
      rig,
      200,
      300,
      [
        [-20, -10],
        [30, 5],
        [80, -40],
        [120, 25],
      ],
      { rotation: 0.5, width: 7 },
    );
    const mouse = new Mouse(rig);
    mouse.click(world(stroke, { x: -20, y: -10 }));
    expect(selection(rig)).toEqual([stroke.id]);
    const seen = batches(rig);
    // A drag of the south-east handle by +50% in both axes (bounds are 140 x 65).
    const start = handleAt(rig, 'se');
    const [bx0, by0, bx1, by1] = stroke.props.bounds;
    const target = world(stroke, { x: bx0 + (bx1 - bx0) * 1.5, y: by0 + (by1 - by0) * 1.5 });
    mouse.drag(start, target);

    const now = itemOf<StrokeItem>(rig, stroke.id);
    const was = decodeStrokePoints(stroke.props.points);
    const got = decodeStrokePoints(now.props.points);
    expect(got.length).toBe(was.length);
    for (let i = 0; i < was.length; i += 3) {
      expect(got[i]).toBeCloseTo(bx0 + (was[i]! - bx0) * 1.5, 3);
      expect(got[i + 1]).toBeCloseTo(by0 + (was[i + 1]! - by0) * 1.5, 3);
      expect(got[i + 2]).toBe(was[i + 2]);
    }
    // Bounds are exactly the extent of the stored points.
    const xs = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3]!);
    const ys = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3 + 1]!);
    expect(now.props.bounds).toEqual([
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    ]);
    expect(now.props.style).toEqual(stroke.props.style);
    expect(now.x).toBe(stroke.x);
    expect(now.y).toBe(stroke.y);
    expect(now.rotation).toBe(0.5);
    // Every write moved the points and the bounds together, never one without the other.
    const strokeBatches = seen.filter((b) => b.ids.includes(stroke.id));
    expect(strokeBatches.length).toBeGreaterThan(1);
    for (const b of strokeBatches) {
      const fields = b.ops
        .filter((op) => op.o === 'set')
        .map((op) => (op as { path: string }).path);
      expect(fields.includes('props.points')).toBe(fields.includes('props.bounds'));
    }
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.resize');
    rig.engine.store.undo();
    expect(itemOf<StrokeItem>(rig, stroke.id)).toEqual(stroke);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a straight line has no height to change: only its ends and the rotation are offered', async () => {
    const rig = await rigWith();
    const line = addRect(rig, 100, 100, 200, 0, { kind: 'rect' });
    expect(line.props.h).toBe(0);
    const frame = computeFrame([line], registry, rig.engine.scene.ctx)!;
    const ids = frameHandles(frame, 1).map((h) => h.id);
    expect(ids.sort()).toEqual(['e', 'rotate', 'w']);
    await rig.engine.dispose();
  });

  it('multi-select: a uniform scale of the group scales every item about the far corner', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 50);
    const b = addRect(rig, 300, 200, 100, 100, { rotation: 0.7 });
    const mouse = new Mouse(rig);
    mouse.drag({ x: 50, y: 50 }, { x: 600, y: 450 });
    expect(new Set(selection(rig))).toEqual(new Set([a.id, b.id]));
    const items = [a, b];
    const frame = computeFrame(items, registry, rig.engine.scene.ctx)!;
    expect(frame.place.rotation).toBe(0);
    const { box } = frame;
    const se = handleAt(rig, 'se');
    // Double the group about its north-west corner with Shift (proportions kept).
    mouse.drag(se, { x: se.x + box.w, y: se.y + box.h }, { shift: true });
    const anchor = { x: box.x, y: box.y };
    for (const before of items) {
      const now = itemOf<ShapeItem>(rig, before.id);
      expect(now.rotation).toBeCloseTo(before.rotation, 9);
      expect(now.props.w).toBeCloseTo(before.props.w * 2, 6);
      expect(now.props.h).toBeCloseTo(before.props.h * 2, 6);
      // The item's centre maps with the group: c' = anchor + 2 (c - anchor).
      const c0 = world(before, { x: before.props.w / 2, y: before.props.h / 2 });
      const c1 = world(now, { x: now.props.w / 2, y: now.props.h / 2 });
      close(c1, { x: anchor.x + 2 * (c0.x - anchor.x), y: anchor.y + 2 * (c0.y - anchor.y) }, 5);
    }
    // One undo step for the whole thing.
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.resize');
    rig.engine.store.undo();
    expect(rig.engine.store.peekUndo()?.label).not.toBe('selection.resize');
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Esc mid-resize restores the exact prior state', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: 0.3 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    const before = snapshotRecords(rig);
    mouse.down(handleAt(rig, 'se'));
    mouse.glide({ x: 700, y: 600 }, 4);
    expect(snapshotRecords(rig)).not.toBe(before);
    pressEscape(rig);
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });
});

// --- Rotate -----------------------------------------------------------------------------------

describe('rotate', () => {
  function rotateHandle(rig: Rig): Pt {
    const items = selection(rig).map((s) => rig.engine.store.get(s as never) as ShapeItem);
    const frame = computeFrame(items, registry, rig.engine.scene.ctx)!;
    const h = frameHandles(frame, rig.engine.camera.camera.zoom).find((x) => x.id === 'rotate')!;
    return rig.engine.camera.camera.worldToScreen(localToWorld(frame.place, h.local));
  }

  it('turns a rectangle about its centre: the centre stays and every corner turns by the angle', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: 0.25 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    const centre = world(rect, { x: 50, y: 30 });
    const start = rotateHandle(rig);
    // The handle is above the top edge in the item's frame: put the pointer 0.8 rad further round.
    const radius = Math.hypot(start.x - centre.x, start.y - centre.y);
    const a0 = Math.atan2(start.y - centre.y, start.x - centre.x);
    const target = {
      x: centre.x + radius * Math.cos(a0 + 0.8),
      y: centre.y + radius * Math.sin(a0 + 0.8),
    };
    mouse.drag(start, target);
    const now = itemOf<ShapeItem>(rig, rect.id);
    expect(now.rotation).toBeCloseTo(0.25 + 0.8, 9);
    close(world(now, { x: 50, y: 30 }), centre, 9);
    for (const corner of [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ]) {
      const before = world(rect, corner);
      const dx = before.x - centre.x;
      const dy = before.y - centre.y;
      const expected = {
        x: centre.x + Math.cos(0.8) * dx - Math.sin(0.8) * dy,
        y: centre.y + Math.sin(0.8) * dx + Math.cos(0.8) * dy,
      };
      close(world(now, corner), expected, 8);
    }
    expect(now.props.w).toBe(100);
    expect(now.props.h).toBe(60);
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.rotate');
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Shift snaps the item to a multiple of 15 degrees', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60, { rotation: 0.1 });
    const mouse = new Mouse(rig);
    mouse.click(world(rect, { x: 0, y: 30 }));
    const centre = world(rect, { x: 50, y: 30 });
    const start = rotateHandle(rig);
    const radius = Math.hypot(start.x - centre.x, start.y - centre.y);
    const a0 = Math.atan2(start.y - centre.y, start.x - centre.x);
    const target = {
      x: centre.x + radius * Math.cos(a0 + 0.5),
      y: centre.y + radius * Math.sin(a0 + 0.5),
    };
    mouse.drag(start, target, { shift: true });
    const now = itemOf<ShapeItem>(rig, rect.id);
    const step = Math.PI / 12;
    expect(now.rotation / step).toBeCloseTo(Math.round(now.rotation / step), 9);
    // 0.1 + 0.5 = 0.6 rad is 34.4 degrees: the nearest multiple of 15 degrees is 30.
    expect(now.rotation).toBeCloseTo(2 * step, 9);
    close(world(now, { x: 50, y: 30 }), centre, 9);
    await rig.engine.dispose();
  });

  it('turns several items about the centre of the group as one rigid body, in one undo step', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 50);
    const b = addRect(rig, 400, 300, 80, 80, { rotation: 0.3 });
    const mouse = new Mouse(rig);
    mouse.drag({ x: 50, y: 50 }, { x: 600, y: 450 });
    expect(selection(rig)).toHaveLength(2);
    const frame = computeFrame([a, b], registry, rig.engine.scene.ctx)!;
    const pivot = { x: frame.box.x + frame.box.w / 2, y: frame.box.y + frame.box.h / 2 };
    const start = rotateHandle(rig);
    const a0 = Math.atan2(start.y - pivot.y, start.x - pivot.x);
    const r = Math.hypot(start.x - pivot.x, start.y - pivot.y);
    const delta = -0.9;
    mouse.drag(start, {
      x: pivot.x + r * Math.cos(a0 + delta),
      y: pivot.y + r * Math.sin(a0 + delta),
    });
    for (const before of [a, b]) {
      const now = itemOf<ShapeItem>(rig, before.id);
      expect(now.rotation).toBeCloseTo(before.rotation + delta, 9);
      for (const corner of [
        { x: 0, y: 0 },
        { x: before.props.w, y: before.props.h },
      ]) {
        const p = world(before, corner);
        const dx = p.x - pivot.x;
        const dy = p.y - pivot.y;
        close(
          world(now, corner),
          {
            x: pivot.x + Math.cos(delta) * dx - Math.sin(delta) * dy,
            y: pivot.y + Math.sin(delta) * dx + Math.cos(delta) * dy,
          },
          7,
        );
      }
    }
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.rotate');
    rig.engine.store.undo();
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('Esc mid-rotate restores the exact prior state', async () => {
    const rig = await rigWith();
    const rect = addRect(rig, 300, 200, 100, 60);
    const mouse = new Mouse(rig);
    mouse.click({ x: 300, y: 230 });
    const before = snapshotRecords(rig);
    mouse.down(rotateHandle(rig));
    mouse.glide({ x: 900, y: 100 }, 4);
    expect(itemOf<ShapeItem>(rig, rect.id).rotation).not.toBe(0);
    pressEscape(rig);
    expect(snapshotRecords(rig)).toBe(before);
    await rig.engine.dispose();
  });
});

describe('handles', () => {
  it('sit on the sides of a rotated item and turn with it', () => {
    const frame = {
      place: { x: 0, y: 0, rotation: Math.PI / 2 },
      box: { x: 0, y: 0, w: 100, h: 50 },
      resizable: true,
    };
    const handles = frameHandles(frame, 1);
    const ids = handles.map((h) => h.id);
    expect(ids).toEqual(['nw', 'ne', 'se', 'sw', 'n', 's', 'e', 'w', 'rotate']);
    const rotate = handles.find((h) => h.id === 'rotate')!;
    // Above the top edge in the frame: -ROTATE_OFFSET_PX local y.
    expect(rotate.local).toEqual({ x: 50, y: -ROTATE_OFFSET_PX });
    // Turned a quarter turn, that is toward +x in the world.
    const w = localToWorld(frame.place, rotate.local);
    expect(w.x).toBeCloseTo(ROTATE_OFFSET_PX, 9);
    expect(w.y).toBeCloseTo(50, 9);
    expect(worldToLocal(frame.place, w).y).toBeCloseTo(-ROTATE_OFFSET_PX, 9);
  });

  it('a small box offers only its corners and rotation', () => {
    const frame = {
      place: { x: 0, y: 0, rotation: 0 },
      box: { x: 0, y: 0, w: 2 * HANDLE_PX, h: 2 * HANDLE_PX },
      resizable: true,
    };
    expect(frameHandles(frame, 1).map((h) => h.id)).toEqual(['nw', 'ne', 'se', 'sw', 'rotate']);
  });
});

describe('settle', () => {
  it('leaves no pending errors', async () => {
    const rig = await rigWith();
    addRect(rig, 100, 100, 100, 100);
    new Mouse(rig).click({ x: 100, y: 150 });
    await settle();
    expect(pageOf(rig.engine)).toBeDefined();
    noErrors(rig);
    await rig.engine.dispose();
  });
});
