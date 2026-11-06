/**
 * Selection geometry by independent arithmetic (M07b): resize and rotate are checked against what
 * the world must look like afterwards, not against a screenshot and not against the code's own
 * helpers. Every property uses rotated items.
 */
import { createItemDefs, localToWorld as renderLocalToWorld, type ItemCtx } from '@dvizh/render';
import {
  decodeStrokePoints,
  defaultFillStyle,
  defaultStrokeStyle,
  encodeStrokePoints,
  type AnyItem,
  type ShapeItem,
  type StrokeItem,
} from '@dvizh/schema';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_EXTENT,
  MIN_AXIS_EXTENT,
  computeFrame,
  frameHandles,
  handleAxes,
  insideLasso,
  insideWindow,
  normalizeAngle,
  resizeBox,
  resizePatch,
  rotatePatch,
  segmentTouchesRect,
  snapAngle,
  touchesWindow,
  type ResizeHandleId,
} from '../src/index';

const registry = createItemDefs();
const ctx: ItemCtx = { item: () => undefined, children: () => [] };

const num = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
const HANDLES: ResizeHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

interface Pt {
  x: number;
  y: number;
}

function rect(x: number, y: number, w: number, h: number, rotation: number): ShapeItem {
  return {
    id: 'item:R' as ShapeItem['id'],
    typeName: 'item',
    type: 'shape',
    pageId: 'page:P' as ShapeItem['pageId'],
    parentId: 'page:P' as ShapeItem['parentId'],
    index: 'a0',
    x,
    y,
    rotation,
    opacity: 1,
    locked: false,
    props: {
      kind: 'rect',
      w,
      h,
      stroke: defaultStrokeStyle(),
      fill: defaultFillStyle(),
    },
  };
}

function polylineItem(
  x: number,
  y: number,
  points: [number, number][],
  rotation: number,
): ShapeItem {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const base = rect(
    x,
    y,
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    rotation,
  );
  return { ...base, props: { ...base.props, kind: 'polyline', points } };
}

function strokeItem(x: number, y: number, pts: [number, number][], rotation: number): StrokeItem {
  const f = pts.map(([px, py]) => [Math.fround(px), Math.fround(py)] as const);
  const flat = f.flatMap(([px, py]) => [px, py, 0.5]);
  return {
    id: 'item:S' as StrokeItem['id'],
    typeName: 'item',
    type: 'stroke',
    pageId: 'page:P' as StrokeItem['pageId'],
    parentId: 'page:P' as StrokeItem['parentId'],
    index: 'a0',
    x,
    y,
    rotation,
    opacity: 1,
    locked: false,
    props: {
      tool: 'pen',
      style: defaultStrokeStyle(),
      pressureEnabled: false,
      points: encodeStrokePoints(flat),
      bounds: [
        Math.min(...f.map((p) => p[0])),
        Math.min(...f.map((p) => p[1])),
        Math.max(...f.map((p) => p[0])),
        Math.max(...f.map((p) => p[1])),
      ],
    },
  };
}

function apply<T extends AnyItem>(item: T, patch: object): T {
  return { ...item, ...patch } as T;
}

function near(a: Pt, b: Pt, tol: number): void {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(tol);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(tol);
}

describe('resizeBox', () => {
  const boxArb = fc.record({
    x: num(-500, 500),
    y: num(-500, 500),
    w: num(1, 800),
    h: num(1, 800),
  });
  const handleArb = fc.constantFrom(...HANDLES);

  it('keeps the opposite side fixed, never flips, and respects the limits (property)', () => {
    fc.assert(
      fc.property(
        boxArb,
        handleArb,
        num(-3000, 3000),
        num(-3000, 3000),
        fc.boolean(),
        num(0.01, 5),
        (box, handle, qx, qy, shift, minSize) => {
          const to = resizeBox(box, handle, { x: qx, y: qy }, { shift, minSize });
          const [hx, hy] = handleAxes(handle);
          expect(to.w).toBeGreaterThan(0);
          expect(to.h).toBeGreaterThan(0);
          // Never shorter than the minimum (or than it already was), never longer than the limit.
          expect(to.w).toBeGreaterThanOrEqual(Math.min(box.w, minSize) * (1 - 1e-9));
          expect(to.h).toBeGreaterThanOrEqual(Math.min(box.h, minSize) * (1 - 1e-9));
          expect(to.w).toBeLessThanOrEqual(Math.max(box.w, MAX_EXTENT) * (1 + 1e-9));
          expect(to.h).toBeLessThanOrEqual(Math.max(box.h, MAX_EXTENT) * (1 + 1e-9));
          // The side opposite the handle has not moved.
          if (hx > 0) expect(to.x).toBeCloseTo(box.x, 9);
          if (hx < 0) expect(to.x + to.w).toBeCloseTo(box.x + box.w, 6);
          if (hy > 0) expect(to.y).toBeCloseTo(box.y, 9);
          if (hy < 0) expect(to.y + to.h).toBeCloseTo(box.y + box.h, 6);
          // An axis the handle does not touch keeps its size (without Shift).
          if (!shift && hx === 0) expect(to.w).toBe(box.w);
          if (!shift && hy === 0) expect(to.h).toBe(box.h);
          // With Shift the proportions stay.
          if (shift) expect(to.w / to.h).toBeCloseTo(box.w / box.h, 6);
        },
      ),
      { numRuns: 400 },
    );
  });

  it('follows the pointer exactly when no limit applies', () => {
    const box = { x: 10, y: 20, w: 100, h: 60 };
    const se = resizeBox(box, 'se', { x: 210, y: 140 }, { shift: false, minSize: 1 });
    expect(se).toEqual({ x: 10, y: 20, w: 200, h: 120 });
    const nw = resizeBox(box, 'nw', { x: -40, y: -10 }, { shift: false, minSize: 1 });
    expect(nw).toEqual({ x: -40, y: -10, w: 150, h: 90 });
    const e = resizeBox(box, 'e', { x: 60, y: 9999 }, { shift: false, minSize: 1 });
    expect(e).toEqual({ x: 10, y: 20, w: 50, h: 60 });
  });

  it('an axis with no extent is never changed', () => {
    const flat = { x: 0, y: 0, w: 100, h: 0 };
    const to = resizeBox(flat, 'se', { x: 300, y: 300 }, { shift: false, minSize: 1 });
    expect(to.h).toBe(0);
    expect(to.w).toBe(300);
    const shifted = resizeBox(flat, 'e', { x: 300, y: 300 }, { shift: true, minSize: 1 });
    expect(shifted.h).toBe(0);
    expect(shifted.w).toBe(300);
    const tiny = { x: 0, y: 0, w: MIN_AXIS_EXTENT / 2, h: 50 };
    expect(resizeBox(tiny, 'e', { x: 500, y: 0 }, { shift: false, minSize: 1 }).w).toBe(tiny.w);
  });

  it('a non-finite pointer changes nothing', () => {
    const box = { x: 0, y: 0, w: 10, h: 10 };
    const to = resizeBox(box, 'se', { x: NaN, y: Infinity }, { shift: false, minSize: 1 });
    expect(to).toEqual(box);
  });
});

describe('resizing one rotated item (property)', () => {
  it('moves every point of a rectangle as the stretched frame says, and the anchor stays', () => {
    fc.assert(
      fc.property(
        num(-400, 400),
        num(-400, 400),
        num(10, 400),
        num(10, 400),
        num(-7, 7),
        fc.constantFrom(...HANDLES),
        num(-600, 600),
        num(-600, 600),
        fc.boolean(),
        (x, y, w, h, rotation, handle, dx, dy, shift) => {
          const item = rect(x, y, w, h, rotation);
          const frame = computeFrame([item], registry, ctx)!;
          expect(frame.place).toEqual({ x, y, rotation });
          const [hx, hy] = handleAxes(handle);
          const grab = { x: frame.box.x + ((hx + 1) / 2) * w, y: frame.box.y + ((hy + 1) / 2) * h };
          const to = resizeBox(
            frame.box,
            handle,
            { x: grab.x + dx, y: grab.y + dy },
            {
              shift,
              minSize: 1,
            },
          );
          const patch = resizePatch(item, registry, ctx, frame.place, frame.box, to);
          const now = apply(item, patch);
          expect(now.rotation).toBe(rotation);
          expect(now.props.w).toBeCloseTo(to.w, 6);
          expect(now.props.h).toBeCloseTo(to.h, 6);
          // Local corner (u, v) of the old box sits where the stretched box puts it.
          for (const [u, v] of [
            [0, 0],
            [w, 0],
            [w, h],
            [0, h],
            [w / 2, h / 3],
          ] as const) {
            const expected = renderLocalToWorld(frame.place, {
              x: to.x + (u / w) * to.w,
              y: to.y + (v / h) * to.h,
            });
            const got = renderLocalToWorld(now, {
              x: (u / w) * now.props.w,
              y: (v / h) * now.props.h,
            });
            near(got, expected, 1e-6 * (1 + Math.abs(x) + Math.abs(y) + w + h));
          }
          // The corner opposite the handle is where it was in the world.
          const fixedLocal = {
            x: frame.box.x + ((1 - hx) / 2) * w,
            y: frame.box.y + ((1 - hy) / 2) * h,
          };
          if (hx !== 0 && hy !== 0) {
            const before = renderLocalToWorld(item, fixedLocal);
            const after = renderLocalToWorld(now, {
              x: hx > 0 ? 0 : now.props.w,
              y: hy > 0 ? 0 : now.props.h,
            });
            near(after, before, 1e-6 * (1 + Math.abs(x) + Math.abs(y) + w + h));
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('rewrites a polyline so every vertex lands where the stretched frame puts it', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(num(-100, 100), num(-100, 100)), { minLength: 3, maxLength: 8 }),
        num(-300, 300),
        num(-300, 300),
        num(-7, 7),
        fc.constantFrom(...HANDLES),
        num(-300, 300),
        num(-300, 300),
        (pts, x, y, rotation, handle, dx, dy) => {
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          fc.pre(Math.max(...xs) - Math.min(...xs) > 1 && Math.max(...ys) - Math.min(...ys) > 1);
          const item = polylineItem(x, y, pts, rotation);
          const frame = computeFrame([item], registry, ctx)!;
          const { box } = frame;
          const [hx, hy] = handleAxes(handle);
          const grab = { x: box.x + ((hx + 1) / 2) * box.w, y: box.y + ((hy + 1) / 2) * box.h };
          const to = resizeBox(
            box,
            handle,
            { x: grab.x + dx, y: grab.y + dy },
            { shift: false, minSize: 1 },
          );
          const now = apply(item, resizePatch(item, registry, ctx, frame.place, box, to));
          expect(now.props.points).toHaveLength(pts.length);
          pts.forEach(([px, py], i) => {
            const expected = renderLocalToWorld(frame.place, {
              x: to.x + ((px - box.x) / box.w) * to.w,
              y: to.y + ((py - box.y) / box.h) * to.h,
            });
            const [qx, qy] = now.props.points![i]!;
            near(renderLocalToWorld(now, { x: qx, y: qy }), expected, 1e-6);
          });
          // The origin did not move; the extent is that of the new points.
          expect(now.x).toBe(x);
          expect(now.y).toBe(y);
          expect(now.props.w).toBeCloseTo(to.w, 6);
          expect(now.props.h).toBeCloseTo(to.h, 6);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('rewrites a stroke the same way, leaves the width alone, and bounds match the points', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(num(-100, 100), num(-100, 100)), { minLength: 2, maxLength: 20 }),
        num(-300, 300),
        num(-300, 300),
        num(-7, 7),
        fc.constantFrom(...HANDLES),
        num(-300, 300),
        num(-300, 300),
        fc.boolean(),
        (pts, x, y, rotation, handle, dx, dy, shift) => {
          const xs = pts.map((p) => Math.fround(p[0]));
          const ys = pts.map((p) => Math.fround(p[1]));
          fc.pre(Math.max(...xs) - Math.min(...xs) > 1 && Math.max(...ys) - Math.min(...ys) > 1);
          const item = strokeItem(x, y, pts, rotation);
          const frame = computeFrame([item], registry, ctx)!;
          const { box } = frame;
          const [hx, hy] = handleAxes(handle);
          const grab = { x: box.x + ((hx + 1) / 2) * box.w, y: box.y + ((hy + 1) / 2) * box.h };
          const to = resizeBox(
            box,
            handle,
            { x: grab.x + dx, y: grab.y + dy },
            { shift, minSize: 1 },
          );
          const now = apply(item, resizePatch(item, registry, ctx, frame.place, box, to));
          expect(now.props.style).toEqual(item.props.style);
          expect(now.x).toBe(x);
          expect(now.y).toBe(y);
          expect(now.rotation).toBe(rotation);
          const was = decodeStrokePoints(item.props.points);
          const got = decodeStrokePoints(now.props.points);
          expect(got.length).toBe(was.length);
          for (let i = 0; i < was.length; i += 3) {
            const expected = renderLocalToWorld(frame.place, {
              x: to.x + ((was[i]! - box.x) / box.w) * to.w,
              y: to.y + ((was[i + 1]! - box.y) / box.h) * to.h,
            });
            near(renderLocalToWorld(now, { x: got[i]!, y: got[i + 1]! }), expected, 2e-3);
            expect(got[i + 2]).toBe(was[i + 2]);
          }
          const gx = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3]!);
          const gy = Array.from({ length: got.length / 3 }, (_, i) => got[i * 3 + 1]!);
          expect(now.props.bounds).toEqual([
            Math.min(...gx),
            Math.min(...gy),
            Math.max(...gx),
            Math.max(...gy),
          ]);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('resizing several items (property)', () => {
  it('a uniform map scales each item exactly, whatever its rotation; the centre follows the map', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: num(-300, 300),
            y: num(-300, 300),
            w: num(5, 200),
            h: num(5, 200),
            rotation: num(-7, 7),
          }),
          { minLength: 2, maxLength: 5 },
        ),
        num(0.2, 4),
        (specs, scale) => {
          const items = specs.map((s) => rect(s.x, s.y, s.w, s.h, s.rotation));
          const frame = computeFrame(items, registry, ctx)!;
          expect(frame.place.rotation).toBe(0);
          const { box } = frame;
          // Scale the group about its top-left corner.
          const to = { x: box.x, y: box.y, w: box.w * scale, h: box.h * scale };
          for (const item of items) {
            const now = apply(item, resizePatch(item, registry, ctx, frame.place, box, to));
            expect(now.rotation).toBe(item.rotation);
            expect(now.props.w).toBeCloseTo(item.props.w * scale, 6);
            expect(now.props.h).toBeCloseTo(item.props.h * scale, 6);
            const c0 = renderLocalToWorld(item, { x: item.props.w / 2, y: item.props.h / 2 });
            const c1 = renderLocalToWorld(now, { x: now.props.w / 2, y: now.props.h / 2 });
            near(
              c1,
              { x: box.x + (c0.x - box.x) * scale, y: box.y + (c0.y - box.y) * scale },
              1e-6 * (1 + Math.abs(box.x) + Math.abs(box.y) + box.w + box.h),
            );
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('an unrotated item takes the map exactly, a quarter-turned one with the axes swapped', () => {
    const a = rect(100, 100, 100, 50, 0);
    const b = rect(300, 100, 100, 50, Math.PI / 2);
    const frame = computeFrame([a, b], registry, ctx)!;
    const { box } = frame;
    const to = { x: box.x, y: box.y, w: box.w * 2, h: box.h * 3 };
    const na = apply(a, resizePatch(a, registry, ctx, frame.place, box, to));
    expect(na.props.w).toBeCloseTo(200, 6);
    expect(na.props.h).toBeCloseTo(150, 6);
    const nb = apply(b, resizePatch(b, registry, ctx, frame.place, box, to));
    // Its own x axis points along the world's y axis, which the map stretched by 3.
    expect(nb.props.w).toBeCloseTo(300, 6);
    expect(nb.props.h).toBeCloseTo(100, 6);
  });
});

describe('rotatePatch (property)', () => {
  it('turns every local point of an item about the pivot as a rigid rotation', () => {
    fc.assert(
      fc.property(
        num(-500, 500),
        num(-500, 500),
        num(-7, 7),
        num(-500, 500),
        num(-500, 500),
        num(-12, 12),
        num(-300, 300),
        num(-300, 300),
        (x, y, rotation, px, py, delta, lx, ly) => {
          const item = rect(x, y, 100, 60, rotation);
          const now = apply(item, rotatePatch(item, { x: px, y: py }, delta));
          const before = renderLocalToWorld(item, { x: lx, y: ly });
          const dx = before.x - px;
          const dy = before.y - py;
          near(
            renderLocalToWorld(now, { x: lx, y: ly }),
            {
              x: px + Math.cos(delta) * dx - Math.sin(delta) * dy,
              y: py + Math.sin(delta) * dx + Math.cos(delta) * dy,
            },
            1e-7 * (1 + Math.abs(x) + Math.abs(y) + Math.abs(px) + Math.abs(py) + 400),
          );
          // A zero turn gives the item's own values back (see the next test); any other turn
          // lands in (-pi, pi].
          if (delta === 0) {
            expect(now.rotation).toBe(rotation);
          } else {
            expect(now.rotation).toBeGreaterThan(-Math.PI - 1e-12);
            expect(now.rotation).toBeLessThanOrEqual(Math.PI + 1e-12);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('a zero angle gives the item its own values back, even a rotation above a half turn', () => {
    const item = rect(10, 20, 5, 5, 7);
    expect(rotatePatch(item, { x: 1, y: 1 }, 0)).toEqual({ x: 10, y: 20, rotation: 7 });
  });
});

describe('angles', () => {
  it('normalizeAngle gives an equivalent angle in (-pi, pi]', () => {
    fc.assert(
      fc.property(num(-100, 100), (a) => {
        const n = normalizeAngle(a);
        expect(n).toBeGreaterThan(-Math.PI);
        expect(n).toBeLessThanOrEqual(Math.PI);
        expect(Math.cos(n)).toBeCloseTo(Math.cos(a), 9);
        expect(Math.sin(n)).toBeCloseTo(Math.sin(a), 9);
      }),
    );
    expect(normalizeAngle(Math.PI)).toBe(Math.PI);
    expect(normalizeAngle(-Math.PI)).toBe(Math.PI);
  });

  it('snapAngle lands on multiples of 15 degrees and never moves an angle more than half a step', () => {
    fc.assert(
      fc.property(num(-20, 20), (a) => {
        const s = snapAngle(a);
        const step = Math.PI / 12;
        expect(Math.abs(s - a)).toBeLessThanOrEqual(step / 2 + 1e-12);
        expect(Math.abs(s / step - Math.round(s / step))).toBeLessThan(1e-9);
      }),
    );
  });
});

describe('handles of a rotated frame', () => {
  it('lie on the box sides in the item frame, with the rotation handle outside the top edge', () => {
    fc.assert(
      fc.property(
        num(-300, 300),
        num(-300, 300),
        num(20, 300),
        num(20, 300),
        num(-7, 7),
        num(0.1, 8),
        (x, y, w, h, rotation, zoom) => {
          const item = rect(x, y, w, h, rotation);
          const frame = computeFrame([item], registry, ctx)!;
          const handles = frameHandles(frame, zoom);
          for (const handle of handles) {
            const p = renderLocalToWorld(frame.place, handle.local);
            if (handle.id === 'rotate') {
              // Straight out from the middle of the top edge, 24 screen pixels away.
              const mid = renderLocalToWorld(item, { x: w / 2, y: 0 });
              expect(Math.hypot(p.x - mid.x, p.y - mid.y) * zoom).toBeCloseTo(24, 6);
              const up = { x: Math.sin(rotation), y: -Math.cos(rotation) };
              near(
                { x: (p.x - mid.x) * zoom, y: (p.y - mid.y) * zoom },
                { x: up.x * 24, y: up.y * 24 },
                1e-6,
              );
              continue;
            }
            const [hx, hy] = handleAxes(handle.id);
            const expected = renderLocalToWorld(item, {
              x: ((hx + 1) / 2) * w,
              y: ((hy + 1) / 2) * h,
            });
            near(p, expected, 1e-6 * (1 + Math.abs(x) + Math.abs(y) + w + h));
          }
        },
      ),
    );
  });
});

describe('area picking', () => {
  it('segmentTouchesRect agrees with dense sampling (property)', () => {
    fc.assert(
      fc.property(
        num(-50, 50),
        num(-50, 50),
        num(-50, 50),
        num(-50, 50),
        num(-30, 30),
        num(-30, 30),
        num(1, 40),
        num(1, 40),
        (ax, ay, bx, by, rx, ry, rw, rh) => {
          const r = { x: rx, y: ry, w: rw, h: rh };
          let sampled = false;
          for (let i = 0; i <= 2000 && !sampled; i += 1) {
            const t = i / 2000;
            const px = ax + (bx - ax) * t;
            const py = ay + (by - ay) * t;
            sampled = px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
          }
          const exact = segmentTouchesRect({ x: ax, y: ay }, { x: bx, y: by }, r);
          // Sampling can only miss a graze; it never finds a touch the exact test denies.
          if (sampled) expect(exact).toBe(true);
          if (!exact) expect(sampled).toBe(false);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('a rotated rectangle is inside a window only if its turned corners are', () => {
    const item = rect(200, 200, 100, 100, Math.PI / 4);
    // Turned 45 degrees about its top-left corner, it reaches 70 units left of x = 200.
    expect(insideWindow(item, registry, ctx, { x: 120, y: 190, w: 200, h: 200 })).toBe(true);
    expect(insideWindow(item, registry, ctx, { x: 140, y: 190, w: 200, h: 200 })).toBe(false);
    expect(touchesWindow(item, registry, ctx, { x: 100, y: 250, w: 20, h: 20 })).toBe(false);
    expect(touchesWindow(item, registry, ctx, { x: 100, y: 250, w: 100, h: 20 })).toBe(true);
  });

  it('lasso needs a real polygon and every outline point inside it', () => {
    const item = rect(100, 100, 50, 50, 0);
    const around = [
      { x: 80, y: 80 },
      { x: 180, y: 80 },
      { x: 180, y: 180 },
      { x: 80, y: 180 },
    ];
    expect(insideLasso(item, registry, ctx, around)).toBe(true);
    expect(insideLasso(item, registry, ctx, around.slice(0, 2))).toBe(false);
    expect(
      insideLasso(item, registry, ctx, [
        { x: 80, y: 80 },
        { x: 120, y: 80 },
        { x: 120, y: 180 },
        { x: 80, y: 180 },
      ]),
    ).toBe(false);
  });
});
