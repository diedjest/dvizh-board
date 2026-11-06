/**
 * QA adversarial tests for M07b (selection and direct manipulation). The oracles here are plain
 * trigonometry and arithmetic written for the test, not the code under test: a rotated item is
 * placed into the world with its own cos/sin, and the expected result of a drag is derived from
 * the original corners.
 */
import fc from 'fast-check';
import { decodeStrokePoints, type ItemId, type ShapeItem, type StrokeItem } from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_EXTENT,
  MIN_AXIS_EXTENT,
  handleAxes,
  resizeBox,
  rotatePatch,
  segmentTouchesRect,
  type ResizeHandleId,
} from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import {
  Mouse,
  addRect,
  addStroke,
  itemOf,
  pressDelete,
  pressEscape,
  selection,
  type Pt,
} from './selection-rig';
import { key, raw } from './synthetic';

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

/** Item-local point to world, with the textbook rotation matrix. */
function toWorld(item: { x: number; y: number; rotation: number }, p: Pt): Pt {
  const c = Math.cos(item.rotation);
  const s = Math.sin(item.rotation);
  return { x: item.x + c * p.x - s * p.y, y: item.y + s * p.x + c * p.y };
}

function snapshotRecords(rig: Rig): string {
  return JSON.stringify(rig.engine.store.getSnapshot().records, (_k, v: unknown) =>
    v instanceof Uint8Array ? Array.from(v) : v,
  );
}

function select(rig: Rig, ...ids: ItemId[]): void {
  rig.engine.session.setSelection(ids);
}

function screenOf(rig: Rig, world: Pt): Pt {
  return rig.engine.camera.camera.worldToScreen(world);
}

const HANDLES: readonly ResizeHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

// --- Rotated single-stroke resize against a hand-derived oracle --------------------------------

describe('QA: resize of a rotated stroke follows the pointer exactly (property)', () => {
  const pts = fc
    .array(fc.tuple(fc.integer({ min: -200, max: 200 }), fc.integer({ min: -200, max: 200 })), {
      minLength: 3,
      maxLength: 12,
    })
    .filter((a) => {
      const xs = a.map((p) => p[0]);
      const ys = a.map((p) => p[1]);
      return Math.max(...xs) - Math.min(...xs) >= 60 && Math.max(...ys) - Math.min(...ys) >= 60;
    });

  it('maps every stored point as a per-axis stretch about the opposite side, in the item frame', async () => {
    await fc.assert(
      fc.asyncProperty(
        pts,
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.constantFrom(...HANDLES),
        fc.double({ min: 0.3, max: 3, noNaN: true }),
        fc.double({ min: 0.3, max: 3, noNaN: true }),
        fc.boolean(),
        async (points, rotation, handle, k1, k2, shift) => {
          const rig = await rigWith();
          const stroke = addStroke(rig, 500, 400, points, { rotation, width: 6 });
          select(rig, stroke.id);
          const [x0, y0, x1, y1] = stroke.props.bounds;
          const [hx, hy] = handleAxes(handle);
          // The handle sits on the box; the target is the same handle stretched by (k1, k2).
          const hl: Pt = {
            x: hx < 0 ? x0 : hx > 0 ? x1 : (x0 + x1) / 2,
            y: hy < 0 ? y0 : hy > 0 ? y1 : (y0 + y1) / 2,
          };
          const sx = hx === 0 ? 1 : k1;
          const sy = hy === 0 ? 1 : k2;
          const ql: Pt = {
            x: hx > 0 ? x0 + sx * (x1 - x0) : hx < 0 ? x1 - sx * (x1 - x0) : hl.x,
            y: hy > 0 ? y0 + sy * (y1 - y0) : hy < 0 ? y1 - sy * (y1 - y0) : hl.y,
          };
          const from = screenOf(rig, toWorld(stroke, hl));
          const to = screenOf(rig, toWorld(stroke, ql));
          const before = snapshotRecords(rig);
          new Mouse(rig).drag(from, to, { shift, steps: 3 });

          // Expected scale factors.
          let ex = sx;
          let ey = sy;
          if (shift) {
            const s = hx !== 0 && hy !== 0 ? Math.max(sx, sy) : hx !== 0 ? sx : sy;
            ex = s;
            ey = s;
          }
          const now = itemOf<StrokeItem>(rig, stroke.id);
          const was = decodeStrokePoints(stroke.props.points);
          const got = decodeStrokePoints(now.props.points);
          expect(got.length).toBe(was.length);
          // Item placement, width and pressure are untouched.
          expect([now.x, now.y, now.rotation]).toEqual([stroke.x, stroke.y, stroke.rotation]);
          expect(now.props.style).toEqual(stroke.props.style);
          for (let i = 0; i < was.length; i += 3) {
            const px = was[i]!;
            const py = was[i + 1]!;
            // Stretch about the side opposite the handle (centre for an untouched axis with Shift).
            const fx = (cx: number): number =>
              hx > 0
                ? x0 + (cx - x0) * ex
                : hx < 0
                  ? x1 - (x1 - cx) * ex
                  : shift
                    ? (x0 + x1) / 2 + (cx - (x0 + x1) / 2) * ex
                    : cx;
            const fy = (cy: number): number =>
              hy > 0
                ? y0 + (cy - y0) * ey
                : hy < 0
                  ? y1 - (y1 - cy) * ey
                  : shift
                    ? (y0 + y1) / 2 + (cy - (y0 + y1) / 2) * ey
                    : cy;
            const expected = toWorld(stroke, { x: fx(px), y: fy(py) });
            const actual = toWorld(now, { x: got[i]!, y: got[i + 1]! });
            // Float32 storage: relative error of 1e-6 on magnitudes up to a few thousand.
            expect(Math.abs(actual.x - expected.x)).toBeLessThan(5e-3);
            expect(Math.abs(actual.y - expected.y)).toBeLessThan(5e-3);
            expect(got[i + 2]).toBe(was[i + 2]);
          }
          // Bounds are exactly the extent of the stored points, never out of step.
          const xs = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3]!);
          const ys = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3 + 1]!);
          expect([...now.props.bounds]).toEqual([
            Math.min(...xs),
            Math.min(...ys),
            Math.max(...xs),
            Math.max(...ys),
          ]);
          // One undo step, exact.
          expect(rig.engine.store.peekUndo()?.label).toBe('selection.resize');
          rig.engine.store.undo();
          expect(snapshotRecords(rig)).toBe(before);
          expect(rig.engine.store.canUndo).toBe(false);
          noErrors(rig);
          await rig.engine.dispose();
        },
      ),
      { numRuns: 60 },
    );
  });
});

// --- Rotating several rotated items about the group centre -------------------------------------

describe('QA: rotating a mixed selection is a rigid turn about the centre of the group', () => {
  it('every corner of every item turns by the angle the pointer swept (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            x: fc.integer({ min: 100, max: 700 }),
            y: fc.integer({ min: 100, max: 500 }),
            w: fc.integer({ min: 40, max: 160 }),
            h: fc.integer({ min: 40, max: 160 }),
            r: fc.double({ min: -6, max: 6, noNaN: true }),
          }),
          { minLength: 2, maxLength: 4 },
        ),
        fc.double({ min: 0.05, max: 3, noNaN: true }),
        fc.boolean(),
        async (specs, sweepAbs, negative) => {
          const sweep = negative ? -sweepAbs : sweepAbs;
          const rig = await rigWith();
          const items = specs.map((s) => addRect(rig, s.x, s.y, s.w, s.h, { rotation: s.r }));
          select(rig, ...items.map((i) => i.id));
          const corners = (it: ShapeItem): Pt[] =>
            [
              { x: 0, y: 0 },
              { x: it.props.w, y: 0 },
              { x: it.props.w, y: it.props.h },
              { x: 0, y: it.props.h },
            ].map((p) => toWorld(it, p));
          const all = items.flatMap(corners);
          const minX = Math.min(...all.map((p) => p.x));
          const maxX = Math.max(...all.map((p) => p.x));
          const minY = Math.min(...all.map((p) => p.y));
          const maxY = Math.max(...all.map((p) => p.y));
          const pivot = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
          // The rotation handle is above the top edge of the world-aligned group box.
          const handle = { x: pivot.x, y: minY - 24 };
          const a0 = Math.atan2(handle.y - pivot.y, handle.x - pivot.x);
          const radius = Math.hypot(handle.x - pivot.x, handle.y - pivot.y);
          const target = {
            x: pivot.x + radius * Math.cos(a0 + sweep),
            y: pivot.y + radius * Math.sin(a0 + sweep),
          };
          new Mouse(rig).drag(screenOf(rig, handle), screenOf(rig, target), { steps: 5 });
          const c = Math.cos(sweep);
          const s = Math.sin(sweep);
          for (const before of items) {
            const now = itemOf<ShapeItem>(rig, before.id);
            const want = corners(before).map((p) => ({
              x: pivot.x + c * (p.x - pivot.x) - s * (p.y - pivot.y),
              y: pivot.y + s * (p.x - pivot.x) + c * (p.y - pivot.y),
            }));
            const have = corners(now);
            for (let i = 0; i < 4; i += 1) {
              expect(have[i]!.x).toBeCloseTo(want[i]!.x, 5);
              expect(have[i]!.y).toBeCloseTo(want[i]!.y, 5);
            }
            // Size and shape are untouched.
            expect(now.props.w).toBe(before.props.w);
            expect(now.props.h).toBe(before.props.h);
          }
          let depth = 0;
          while (rig.engine.store.canUndo) {
            rig.engine.store.undo();
            depth += 1;
          }
          expect(depth).toBe(1);
          noErrors(rig);
          await rig.engine.dispose();
        },
      ),
      { numRuns: 40 },
    );
  });
});

// --- Pure geometry properties ------------------------------------------------------------------

describe('QA: resizeBox invariants', () => {
  const weird = fc.oneof(
    { weight: 8, arbitrary: fc.double({ min: -2e4, max: 2e4, noNaN: true }) },
    { weight: 1, arbitrary: fc.constantFrom(NaN, Infinity, -Infinity, 0, -0, 1e300, -1e300) },
  );
  it('is finite, never flips, keeps the opposite side, and stays within limits', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.double({ min: -1e3, max: 1e3, noNaN: true }),
          y: fc.double({ min: -1e3, max: 1e3, noNaN: true }),
          w: fc.oneof(fc.constant(0), fc.double({ min: 0, max: 5e3, noNaN: true })),
          h: fc.oneof(fc.constant(0), fc.double({ min: 0, max: 5e3, noNaN: true })),
        }),
        fc.constantFrom(...HANDLES),
        weird,
        weird,
        fc.double({ min: 1e-3, max: 5, noNaN: true }),
        fc.boolean(),
        (box, handle, qx, qy, minSize, shift) => {
          const r = resizeBox(box, handle, { x: qx, y: qy }, { shift, minSize });
          for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isFinite(v)).toBe(true);
          expect(r.w).toBeGreaterThanOrEqual(0);
          expect(r.h).toBeGreaterThanOrEqual(0);
          const [hx, hy] = handleAxes(handle);
          if (box.w > MIN_AXIS_EXTENT) {
            expect(r.w).toBeGreaterThanOrEqual(Math.min(box.w, minSize) * (1 - 1e-9));
            expect(r.w).toBeLessThanOrEqual(Math.max(box.w, MAX_EXTENT) * (1 + 1e-9));
            if (hx > 0) expect(r.x).toBe(box.x);
            if (hx < 0) expect(r.x + r.w).toBeCloseTo(box.x + box.w, 6);
          } else if (!shift) {
            expect(r.w).toBe(box.w);
          }
          if (box.h > MIN_AXIS_EXTENT) {
            expect(r.h).toBeGreaterThanOrEqual(Math.min(box.h, minSize) * (1 - 1e-9));
            expect(r.h).toBeLessThanOrEqual(Math.max(box.h, MAX_EXTENT) * (1 + 1e-9));
            if (hy > 0) expect(r.y).toBe(box.y);
            if (hy < 0) expect(r.y + r.h).toBeCloseTo(box.y + box.h, 6);
          } else if (!shift) {
            expect(r.h).toBe(box.h);
          }
          if (shift && box.w > MIN_AXIS_EXTENT && box.h > MIN_AXIS_EXTENT) {
            expect(r.w / r.h).toBeCloseTo(box.w / box.h, 6);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('QA: rotatePatch', () => {
  it('turning by d then -d about the same pivot gives the item back; a full turn too', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e3, max: 1e3, noNaN: true }),
        fc.double({ min: -1e3, max: 1e3, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: -1e3, max: 1e3, noNaN: true }),
        fc.double({ min: -1e3, max: 1e3, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        (x, y, rotation, px, py, d) => {
          const item = { x, y, rotation } as never;
          const a = rotatePatch(item, { x: px, y: py }, d);
          const b = rotatePatch(
            { x: a.x!, y: a.y!, rotation: a.rotation! } as never,
            { x: px, y: py },
            -d,
          );
          expect(b.x).toBeCloseTo(x, 6);
          expect(b.y).toBeCloseTo(y, 6);
          const turns = (b.rotation! - rotation) / (2 * Math.PI);
          expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-9);
          // Distance from the pivot is preserved.
          expect(Math.hypot(a.x! - px, a.y! - py)).toBeCloseTo(Math.hypot(x - px, y - py), 6);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('QA: segmentTouchesRect against dense sampling', () => {
  it('agrees with a brute-force march, including degenerate and boundary cases', () => {
    const c = fc.integer({ min: -12, max: 12 });
    fc.assert(
      fc.property(
        c,
        c,
        c,
        c,
        c,
        c,
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (ax, ay, bx, by, rx, ry, rw, rh) => {
          const r = { x: rx, y: ry, w: rw, h: rh };
          const got = segmentTouchesRect({ x: ax, y: ay }, { x: bx, y: by }, r);
          // Exact oracle: integer geometry; sample at 1/2000 steps and test with a tiny tolerance.
          const N = 4000;
          let inside = false;
          let nearest = Infinity;
          for (let i = 0; i <= N; i += 1) {
            const t = i / N;
            const px = ax + (bx - ax) * t;
            const py = ay + (by - ay) * t;
            const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
            const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
            const d = Math.hypot(dx, dy);
            if (d === 0) inside = true;
            nearest = Math.min(nearest, d);
          }
          const step = Math.hypot(bx - ax, by - ay) / N;
          if (inside) expect(got).toBe(true);
          if (got) expect(nearest).toBeLessThanOrEqual(step + 1e-9);
          else expect(nearest).toBeGreaterThan(0);
        },
      ),
      { numRuns: 3000 },
    );
  });
});

// --- Interaction invariants --------------------------------------------------------------------

describe('QA: interruptions mid-drag', () => {
  async function dragging(): Promise<{ rig: Rig; a: ShapeItem; before: string; mouse: Mouse }> {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    addStroke(rig, 400, 400, [
      [0, 0],
      [10, 20],
      [30, 5],
    ]);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    const before = snapshotRecords(rig);
    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 250, y: 300 }, 5);
    expect(itemOf<ShapeItem>(rig, a.id).x).not.toBe(100);
    return { rig, a, before, mouse };
  }

  it('Ctrl+Z, Ctrl+Y and Delete mid-drag are refused and the drag still ends as one undo step', async () => {
    const { rig, a, mouse } = await dragging();
    rig.engine.input.keyDown(key('down', 'z', { ctrlKey: true, code: 'KeyZ' }));
    rig.engine.input.keyDown(key('down', 'y', { ctrlKey: true, code: 'KeyY' }));
    pressDelete(rig);
    expect(rig.engine.store.get(a.id)).toBeDefined();
    mouse.glide({ x: 300, y: 350 }, 2);
    mouse.up();
    expect(itemOf<ShapeItem>(rig, a.id).x).toBeCloseTo(300, 9);
    expect(rig.engine.store.peekUndo()?.label).toBe('selection.move');
    rig.engine.store.undo();
    expect(rig.engine.store.canUndo).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('switching tool mid-drag bails to the exact prior state and leaves no open mark', async () => {
    const { rig, before } = await dragging();
    rig.engine.tools.activate('pen');
    expect(snapshotRecords(rig)).toBe(before);
    // An open mark would make undo throw.
    expect(() => rig.engine.store.undo()).not.toThrow();
    expect(() => rig.engine.store.redo()).not.toThrow();
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a cancelled pointer mid-drag restores the exact prior state', async () => {
    const { rig, before } = await dragging();
    rig.engine.input.pointer(raw('cancel', { id: 1, x: 250, y: 300, t: 99_999 }));
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.tools.busy).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('disposing mid-drag does not throw', async () => {
    const { rig } = await dragging();
    await expect(rig.engine.dispose()).resolves.toBeUndefined();
  });

  it('Esc mid-drag keeps the redo stack that existed before the drag', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    // Make one real undoable edit, undo it, and so have something to redo.
    mouse.drag({ x: 100, y: 150 }, { x: 160, y: 150 });
    expect(itemOf<ShapeItem>(rig, a.id).x).toBe(160);
    rig.engine.store.undo();
    expect(rig.engine.store.canRedo).toBe(true);
    const before = snapshotRecords(rig);
    mouse.down({ x: 100, y: 150 });
    mouse.glide({ x: 200, y: 250 }, 4);
    pressEscape(rig);
    expect(snapshotRecords(rig)).toBe(before);
    expect(rig.engine.store.canRedo).toBe(true);
    await rig.engine.dispose();
  });

  it('a second pointer pressed mid-drag does not move or corrupt the drag', async () => {
    const { rig, a } = await dragging();
    const second = new Mouse(rig, 2);
    second.down({ x: 600, y: 600 });
    second.glide({ x: 700, y: 650 }, 2);
    second.up();
    const x = itemOf<ShapeItem>(rig, a.id).x;
    expect(Number.isFinite(x)).toBe(true);
    pressEscape(rig);
    noErrors(rig);
    await rig.engine.dispose();
  });
});

describe('QA: non-finite input never reaches the document', () => {
  it('a NaN or Infinity pointer position mid-drag does not write non-finite numbers', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    const mouse = new Mouse(rig);
    mouse.click({ x: 100, y: 150 });
    mouse.down({ x: 100, y: 125 });
    mouse.glide({ x: 150, y: 175 }, 2);
    for (const p of [
      { x: NaN, y: NaN },
      { x: Infinity, y: 5 },
      { x: 5, y: -Infinity },
    ]) {
      try {
        mouse.move(p);
      } catch {
        // Rejecting is acceptable; writing is not.
      }
    }
    mouse.move({ x: 160, y: 185 });
    mouse.up();
    const now = itemOf<ShapeItem>(rig, a.id);
    expect(Number.isFinite(now.x)).toBe(true);
    expect(Number.isFinite(now.y)).toBe(true);
    await rig.engine.dispose();
  });

  it('resizing with a NaN pointer leaves finite sizes', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100);
    select(rig, a.id);
    const mouse = new Mouse(rig);
    mouse.down({ x: 200, y: 200 });
    mouse.glide({ x: 260, y: 260 }, 2);
    for (const p of [
      { x: NaN, y: 40 },
      { x: Infinity, y: Infinity },
    ]) {
      try {
        mouse.move(p);
      } catch {
        // allowed
      }
    }
    mouse.up({ x: 270, y: 270 });
    const now = itemOf<ShapeItem>(rig, a.id);
    for (const v of [now.x, now.y, now.props.w, now.props.h]) expect(Number.isFinite(v)).toBe(true);
    await rig.engine.dispose();
  });
});

describe('QA: locked items', () => {
  it('a locked item in a mixed selection is not changed by a resize or rotate of the others', async () => {
    const rig = await rigWith();
    const free = addRect(rig, 100, 100, 100, 100, { rotation: 0.3 });
    const fixed = addRect(rig, 400, 100, 100, 100, { locked: true, rotation: -0.5 });
    select(rig, free.id, fixed.id);
    const frameBox = { x: 100, y: 100 }; // single movable item: its own frame
    void frameBox;
    // Resize via the south-east handle of the free item.
    const se = screenOf(rig, toWorld(free, { x: 100, y: 100 }));
    new Mouse(rig).drag(se, { x: se.x + 80, y: se.y + 10 });
    expect(itemOf<ShapeItem>(rig, fixed.id)).toEqual(fixed);
    expect(itemOf<ShapeItem>(rig, free.id).props.w).toBeGreaterThan(100);
    // Rotate: handle is 24 px above the top edge in the item frame.
    const now = itemOf<ShapeItem>(rig, free.id);
    const top = screenOf(rig, toWorld(now, { x: now.props.w / 2, y: -24 }));
    const centre = toWorld(now, { x: now.props.w / 2, y: now.props.h / 2 });
    const to = screenOf(rig, { x: centre.x + 300, y: centre.y });
    new Mouse(rig).drag(top, to);
    expect(itemOf<ShapeItem>(rig, fixed.id)).toEqual(fixed);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('Delete on locked items only never leaves a ghost step; unlock then delete then undo restores', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100, { locked: true });
    select(rig, a.id);
    pressDelete(rig);
    expect(rig.engine.store.get(a.id)).toBeDefined();
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.commands.execute('selection.unlock');
    expect(itemOf<ShapeItem>(rig, a.id).locked).toBe(false);
    pressDelete(rig);
    expect(rig.engine.store.get(a.id)).toBeUndefined();
    rig.engine.store.undo();
    expect(rig.engine.store.get(a.id)).toBeDefined();
    expect(selection(rig)).toEqual([]);
    await rig.engine.dispose();
  });

  it('dragging a locked item neither moves it nor leaves an undo step, even after a long drag', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 100, 100, 100, 100, { locked: true });
    new Mouse(rig).drag({ x: 100, y: 150 }, { x: 400, y: 400 });
    expect(itemOf<ShapeItem>(rig, a.id)).toEqual(a);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });
});

describe('QA: scale', () => {
  it('moves 2000 selected items in one undo step, and reports the cost', async () => {
    const rig = await rigWith();
    const ids: ItemId[] = [];
    for (let i = 0; i < 2000; i += 1) {
      ids.push(addRect(rig, (i % 50) * 30, Math.floor(i / 50) * 30, 20, 20).id);
    }
    select(rig, ...ids);
    const mouse = new Mouse(rig);
    // Fake timers also fake the clocks; measure with the real one.
    vi.useRealTimers();
    const t0 = performance.now();
    mouse.down({ x: 5, y: 5 });
    const moves = 20;
    const perMove: number[] = [];
    for (let i = 1; i <= moves; i += 1) {
      const m0 = performance.now();
      mouse.move({ x: 5 + i * 3, y: 5 + i * 2 });
      perMove.push(performance.now() - m0);
    }
    const u0 = performance.now();
    mouse.up();
    const up = performance.now() - u0;
    const total = performance.now() - t0;
    const sorted = [...perMove].sort((p, q) => p - q);
    console.info(
      `QA-M07B-SCALE 2000 items: move median ${sorted[10]!.toFixed(1)} ms, max ${sorted[19]!.toFixed(1)} ms, up(squash) ${up.toFixed(1)} ms, total ${total.toFixed(0)} ms`,
    );
    expect(itemOf<ShapeItem>(rig, ids[0]!).x).toBeCloseTo(60, 6);
    let depth = 0;
    while (rig.engine.store.canUndo) {
      rig.engine.store.undo();
      depth += 1;
    }
    expect(depth).toBe(1);
    await rig.engine.dispose();
  }, 60_000);
});
