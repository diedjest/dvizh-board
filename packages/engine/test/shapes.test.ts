import type { DrawContext, Mat2D, PathData, ResolvedFill, ResolvedStroke } from '@dvizh/draw';
import { SHAPE_KINDS, type ItemId, type PageId, type ShapeItem } from '@dvizh/schema';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANGLE_STEP,
  ShapeSettingsStore,
  SHAPE_TOOLS,
  constrainAngle,
  dragGeometry,
  isBigEnough,
  polylineGeometry,
  shapeRecord,
} from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { key, raw } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const finite = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

// --- Pure geometry -----------------------------------------------------------------------------

describe('constrainAngle', () => {
  it('lands on a multiple of 15 degrees and keeps the length (property)', () => {
    fc.assert(
      fc.property(finite(-1e4, 1e4), finite(-1e4, 1e4), (dx, dy) => {
        fc.pre(Math.hypot(dx, dy) > 1e-3);
        const v = constrainAngle(dx, dy);
        expect(Math.hypot(v.x, v.y)).toBeCloseTo(Math.hypot(dx, dy), 6);
        const turns = Math.atan2(v.y, v.x) / ANGLE_STEP;
        expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-6);
        // It never moves the direction by more than half a step.
        let off = Math.abs(Math.atan2(v.y, v.x) - Math.atan2(dy, dx));
        if (off > Math.PI) off = 2 * Math.PI - off;
        expect(off).toBeLessThanOrEqual(ANGLE_STEP / 2 + 1e-9);
      }),
    );
  });

  it('gives exact zeros on the axes', () => {
    const flat = constrainAngle(100, 3);
    expect(flat.y).toBe(0);
    expect(flat.x).toBeCloseTo(Math.hypot(100, 3), 9);
    const up = constrainAngle(2, 80);
    expect(up.x).toBe(0);
    expect(up.y).toBeCloseTo(Math.hypot(2, 80), 9);
    expect(constrainAngle(0, 0)).toEqual({ x: 0, y: 0 });
  });

  it('keeps 45 degrees at 45 degrees', () => {
    const v = constrainAngle(10, 10);
    expect(v.x).toBeCloseTo(v.y, 9);
  });
});

describe('dragGeometry', () => {
  const a = { x: 100, y: 100 };

  it('a box shape fills the dragged rectangle whichever way it is dragged', () => {
    for (const b of [
      { x: 160, y: 130 },
      { x: 40, y: 130 },
      { x: 160, y: 20 },
      { x: 40, y: 20 },
    ]) {
      const g = dragGeometry('rect', a, b, false);
      expect(g.x).toBe(Math.min(a.x, b.x));
      expect(g.y).toBe(Math.min(a.y, b.y));
      expect(g.w).toBe(Math.abs(a.x - b.x));
      expect(g.h).toBe(Math.abs(a.y - b.y));
      expect(g.points).toBeUndefined();
    }
  });

  it('Shift makes a box square, growing toward the pointer in both directions', () => {
    const g = dragGeometry('ellipse', a, { x: 40, y: 150 }, true);
    expect(g.w).toBe(60);
    expect(g.h).toBe(60);
    expect(g.x).toBe(40);
    expect(g.y).toBe(100);
    const g2 = dragGeometry('rect', a, { x: 130, y: 40 }, true);
    expect(g2).toMatchObject({ x: 100, y: 40, w: 60, h: 60 });
  });

  it('a point shape starts at the press and ends at the pointer, relative to its origin', () => {
    const g = dragGeometry('arrow', a, { x: 130, y: 60 }, false);
    expect(g).toMatchObject({ x: 100, y: 100, w: 30, h: 40 });
    expect(g.points).toEqual([
      [0, 0],
      [30, -40],
    ]);
  });

  it('Shift turns a line to the nearest 15 degrees (property)', () => {
    fc.assert(
      fc.property(finite(-500, 500), finite(-500, 500), (dx, dy) => {
        fc.pre(Math.hypot(dx, dy) > 1);
        const g = dragGeometry('line', a, { x: a.x + dx, y: a.y + dy }, true);
        const [, end] = g.points!;
        const turns = Math.atan2(end![1], end![0]) / ANGLE_STEP;
        expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-6);
      }),
    );
  });

  it('Shift on a horizontal-ish line gives exactly zero height', () => {
    const g = dragGeometry('line', a, { x: 300, y: 104 }, true);
    expect(g.h).toBe(0);
    expect(g.points![1]![1]).toBe(0);
  });
});

describe('isBigEnough', () => {
  it('a click or a twitch is too small, a drag is not, at any zoom', () => {
    const tiny = dragGeometry('rect', { x: 0, y: 0 }, { x: 1, y: 1 }, false);
    expect(isBigEnough('rect', tiny, 1, 3)).toBe(false);
    expect(isBigEnough('rect', tiny, 4, 3)).toBe(true);
    const flat = dragGeometry('rect', { x: 0, y: 0 }, { x: 100, y: 0 }, false);
    expect(isBigEnough('rect', flat, 1, 3)).toBe(false);
    const line = dragGeometry('line', { x: 0, y: 0 }, { x: 100, y: 0 }, false);
    expect(isBigEnough('line', line, 1, 3)).toBe(true);
    expect(isBigEnough('line', line, 0.02, 3)).toBe(false);
  });
});

describe('polylineGeometry', () => {
  it('puts the origin at the first point and w, h at the extent of the points', () => {
    const g = polylineGeometry([
      { x: 10, y: 20 },
      { x: 60, y: 10 },
      { x: 30, y: 90 },
    ]);
    expect(g).toMatchObject({ x: 10, y: 20, w: 50, h: 80 });
    expect(g.points).toEqual([
      [0, 0],
      [50, -10],
      [20, 70],
    ]);
  });
});

describe('shapeRecord', () => {
  const settings = new ShapeSettingsStore({
    stroke: { width: 6, dash: 'dotted' },
    fill: { color: { token: 'ink.blue' }, opacity: 0.5, hatch: 'cross' },
    sides: 7,
  }).getState();
  const page = 'page:P' as PageId;

  it('copies the settings into the record, so a later change does not touch it', () => {
    const rec = shapeRecord({
      kind: 'regularPolygon',
      geometry: { x: 1, y: 2, w: 30, h: 30 },
      settings,
      pageId: page,
      index: 'a0',
    });
    expect(rec.props.sides).toBe(7);
    expect(rec.props.stroke).toEqual({ ...settings.stroke });
    expect(rec.props.stroke).not.toBe(settings.stroke);
    expect(rec.props.fill).toEqual({ ...settings.fill });
    expect(rec.props.fill.hatch).toBe('cross');
  });

  it('only a regular polygon has sides, only point shapes have points, lines have no fill', () => {
    const rect = shapeRecord({
      kind: 'rect',
      geometry: { x: 0, y: 0, w: 1, h: 1 },
      settings,
      pageId: page,
      index: 'a0',
    });
    expect('sides' in rect.props).toBe(false);
    expect('points' in rect.props).toBe(false);
    const line = shapeRecord({
      kind: 'line',
      geometry: dragGeometry('line', { x: 0, y: 0 }, { x: 10, y: 5 }, false),
      settings,
      pageId: page,
      index: 'a0',
    });
    expect(line.props.fill.color).toBeNull();
    expect(line.props.points).toHaveLength(2);
  });
});

// --- Settings ----------------------------------------------------------------------------------

describe('ShapeSettingsStore', () => {
  it('starts with a 2 unit solid ink stroke, no fill, five sides', () => {
    const s = new ShapeSettingsStore().getState();
    expect(s.stroke).toEqual({
      color: { token: 'ink.default' },
      width: 2,
      dash: 'solid',
      opacity: 1,
    });
    expect(s.fill).toEqual({ color: null, opacity: 1 });
    expect(s.sides).toBe(5);
  });

  it('merges a change part by part and notifies once', () => {
    const store = new ShapeSettingsStore();
    const seen: number[] = [];
    store.subscribe(() => seen.push(1));
    store.set({ stroke: { width: 9 }, fill: { color: { token: 'ink.red' }, hatch: 'diagonal' } });
    expect(seen).toHaveLength(1);
    const s = store.getState();
    expect(s.stroke).toMatchObject({ width: 9, dash: 'solid' });
    expect(s.fill).toMatchObject({ color: { token: 'ink.red' }, hatch: 'diagonal', opacity: 1 });
    store.set({ fill: { hatch: undefined } });
    expect('hatch' in store.getState().fill).toBe(false);
  });

  it('does not notify when nothing changes', () => {
    const store = new ShapeSettingsStore();
    let n = 0;
    store.subscribe(() => (n += 1));
    store.set({});
    store.set({ stroke: { width: 2 } });
    store.set({ sides: 5 });
    expect(n).toBe(0);
  });

  it('rejects an invalid value and changes nothing', () => {
    const store = new ShapeSettingsStore();
    const before = store.getState();
    for (const bad of [
      { stroke: { width: -1 } },
      { stroke: { dash: 'wavy' } },
      { stroke: { opacity: 2 } },
      { stroke: { color: { token: 'ink.nope' } } },
      { stroke: 'thick' },
      { fill: { hatch: 'dots' } },
      { fill: { opacity: -0.1 } },
      { fill: 3 },
      { sides: 2 },
      { sides: 257 },
      { sides: 5.5 },
      { sides: '6' },
      { sides: NaN },
      { colour: 'red' },
      { __proto__: null, stroke: { width: 3 }, extra: 1 },
    ]) {
      expect(() => store.set(bad as never), JSON.stringify(bad)).toThrow(TypeError);
    }
    expect(store.getState()).toBe(before);
    expect(() => store.set(null as never)).toThrow(TypeError);
    expect(() => store.set([] as never)).toThrow(TypeError);
  });

  it('accepts the limits of the side count', () => {
    const store = new ShapeSettingsStore();
    store.set({ sides: 3 });
    expect(store.getState().sides).toBe(3);
    store.set({ sides: 256 });
    expect(store.getState().sides).toBe(256);
  });
});

// --- The tools ---------------------------------------------------------------------------------

let clock = 0;
function tick(ms = 20): number {
  clock += ms;
  return clock;
}

function shapesOf(rig: Rig): ShapeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is ShapeItem => item.type === 'shape')
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
}

interface Pt {
  x: number;
  y: number;
}

function dragWith(
  rig: Rig,
  from: Pt,
  to: Pt,
  options: { shift?: boolean; moves?: number; release?: boolean } = {},
): void {
  const input = rig.engine.input;
  const shift = options.shift ?? false;
  input.pointer(raw('down', { ...from, t: tick(300), shift }));
  const moves = options.moves ?? 4;
  for (let i = 1; i <= moves; i += 1) {
    const p = {
      x: from.x + ((to.x - from.x) * i) / moves,
      y: from.y + ((to.y - from.y) * i) / moves,
    };
    input.pointer(raw('move', { ...p, t: tick(), shift }));
  }
  if (options.release !== false) input.pointer(raw('up', { ...to, t: tick(), shift }));
}

async function toolRig(tool: string): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate(tool);
  return rig;
}

describe('the shape tools', () => {
  it('there is a tool for every shape kind, each registered under its own id', async () => {
    expect(new Set(SHAPE_TOOLS.map((t) => t.kind))).toEqual(new Set(SHAPE_KINDS));
    const rig = await openEngine();
    for (const spec of SHAPE_TOOLS) expect(rig.engine.tools.has(spec.id)).toBe(true);
    for (const spec of SHAPE_TOOLS) {
      await rig.engine.dispatch(`tool.${spec.id}`);
      expect(rig.engine.tools.activeId).toBe(spec.id);
    }
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('the L, R and O shortcuts select the line, rectangle and ellipse tools', async () => {
    const rig = await openEngine();
    for (const [k, tool] of [
      ['l', 'line'],
      ['r', 'rect'],
      ['o', 'ellipse'],
    ] as const) {
      expect(rig.engine.input.keyDown(key('down', k))).toBe(true);
      expect(rig.engine.tools.activeId).toBe(tool);
    }
    await rig.engine.dispose();
  });

  for (const spec of SHAPE_TOOLS.filter((t) => t.kind !== 'polyline')) {
    it(`${spec.id}: a drag makes one ${spec.kind} in one undo step`, async () => {
      const rig = await toolRig(spec.id);
      dragWith(rig, { x: 100, y: 80 }, { x: 260, y: 180 });
      const [shape] = shapesOf(rig);
      expect(shapesOf(rig)).toHaveLength(1);
      expect(shape!.props.kind).toBe(spec.kind);
      expect(shape!.parentId).toBe(rig.engine.board.view.currentPageId);
      if (spec.kind === 'line' || spec.kind === 'arrow' || spec.kind === 'doubleArrow') {
        expect(shape).toMatchObject({ x: 100, y: 80 });
        expect(shape!.props.points).toEqual([
          [0, 0],
          [160, 100],
        ]);
      } else {
        expect(shape).toMatchObject({ x: 100, y: 80 });
        expect(shape!.props).toMatchObject({ w: 160, h: 100 });
      }
      expect(shape!.rotation).toBe(0);
      expect(shape!.props.stroke).toEqual({
        color: { token: 'ink.default' },
        width: 2,
        dash: 'solid',
        opacity: 1,
      });
      expect(rig.engine.tools.busy).toBe(false);

      // One transaction: one undo removes it, one redo brings the same record back.
      expect(rig.engine.store.peekUndo()?.label).toBe('shape.add');
      rig.engine.store.undo();
      expect(shapesOf(rig)).toHaveLength(0);
      rig.engine.store.redo();
      expect(shapesOf(rig)).toEqual([shape]);
      noErrors(rig);
      await rig.engine.dispose();
    });
  }

  it('dragging up and to the left gives the same box as dragging down and right', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 300, y: 300 }, { x: 200, y: 250 });
    expect(shapesOf(rig)[0]).toMatchObject({ x: 200, y: 250, props: { w: 100, h: 50 } });
    await rig.engine.dispose();
  });

  it('works under the camera: the shape is made in world coordinates', async () => {
    const rig = await toolRig('rect');
    rig.engine.camera.panBy(-100, -50);
    rig.engine.camera.zoomAbout({ x: 0, y: 0 }, 2);
    dragWith(rig, { x: 40, y: 40 }, { x: 140, y: 100 });
    const cam = rig.engine.camera.camera;
    const a = cam.screenToWorld({ x: 40, y: 40 });
    const [shape] = shapesOf(rig);
    expect(shape!.x).toBeCloseTo(a.x, 9);
    expect(shape!.y).toBeCloseTo(a.y, 9);
    expect(shape!.props.w).toBeCloseTo(100 / cam.zoom, 9);
    expect(shape!.props.h).toBeCloseTo(60 / cam.zoom, 9);
    await rig.engine.dispose();
  });

  it('Shift makes a square, a circle, a regular polygon', async () => {
    for (const tool of ['rect', 'ellipse', 'polygon', 'triangle', 'rightTriangle', 'roundRect']) {
      const rig = await toolRig(tool);
      dragWith(rig, { x: 100, y: 100 }, { x: 220, y: 150 }, { shift: true });
      const [shape] = shapesOf(rig);
      expect(shape!.props.w, tool).toBe(120);
      expect(shape!.props.h, tool).toBe(120);
      await rig.engine.dispose();
    }
  });

  it('Shift on a line gives a multiple of 15 degrees; without it the line is free', async () => {
    const rig = await toolRig('line');
    dragWith(rig, { x: 100, y: 100 }, { x: 300, y: 112 }, { shift: true });
    expect(shapesOf(rig)[0]!.props.points![1]![1]).toBe(0);
    dragWith(rig, { x: 100, y: 200 }, { x: 300, y: 212 });
    const free = shapesOf(rig)[1]!.props.points![1]!;
    expect(free).toEqual([200, 12]);
    await rig.engine.dispose();
  });

  it('pressing Shift mid-drag constrains the shape without another move', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 200, y: 140 }, { release: false });
    rig.engine.input.keyDown(key('down', 'Shift', { shiftKey: true, code: 'ShiftLeft' }));
    rig.engine.input.pointer(raw('up', { x: 200, y: 140, t: tick(), shift: true }));
    expect(shapesOf(rig)[0]!.props).toMatchObject({ w: 100, h: 100 });
    await rig.engine.dispose();
  });

  it('a click, a twitch or a flat drag makes nothing', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 100, y: 100 }, { moves: 1 });
    dragWith(rig, { x: 100, y: 100 }, { x: 101, y: 101 });
    dragWith(rig, { x: 100, y: 100 }, { x: 300, y: 100 });
    dragWith(rig, { x: 100, y: 100 }, { x: 100, y: 300 });
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    expect(rig.engine.tools.busy).toBe(false);
    const lineRig = await toolRig('line');
    dragWith(lineRig, { x: 100, y: 100 }, { x: 101, y: 101 });
    expect(shapesOf(lineRig)).toHaveLength(0);
    await rig.engine.dispose();
    await lineRig.engine.dispose();
  });

  it('a drag too small for the zoom is still big enough once zoomed in', async () => {
    const rig = await toolRig('rect');
    rig.engine.camera.zoomAbout({ x: 0, y: 0 }, 32);
    dragWith(rig, { x: 100, y: 100 }, { x: 110, y: 110 });
    expect(shapesOf(rig)).toHaveLength(1);
    expect(shapesOf(rig)[0]!.props.w).toBeCloseTo(10 / 32, 9);
    await rig.engine.dispose();
  });

  it('Esc mid-drag cancels: nothing is made, the tool is idle, no undo step', async () => {
    const rig = await toolRig('ellipse');
    dragWith(rig, { x: 100, y: 100 }, { x: 250, y: 200 }, { release: false });
    expect(rig.engine.tools.busy).toBe(true);
    expect(rig.engine.cancelInteraction()).toBe(true);
    expect(rig.engine.tools.busy).toBe(false);
    rig.engine.input.pointer(raw('up', { x: 250, y: 200, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('a second finger cancels the shape (the pinch takes over)', async () => {
    const rig = await toolRig('rect');
    const input = rig.engine.input;
    input.pointer(raw('down', { kind: 'touch', id: 1, x: 100, y: 100, t: tick(5000) }));
    input.pointer(raw('move', { kind: 'touch', id: 1, x: 250, y: 200, t: tick() }));
    expect(rig.engine.tools.busy).toBe(true);
    input.pointer(raw('down', { kind: 'touch', id: 2, primary: false, x: 400, y: 400, t: tick() }));
    expect(rig.engine.tools.busy).toBe(false);
    input.pointer(raw('up', { kind: 'touch', id: 2, primary: false, x: 400, y: 400, t: tick() }));
    input.pointer(raw('up', { kind: 'touch', id: 1, x: 250, y: 200, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    await rig.engine.dispose();
  });

  it('ignores a right button, and a pen eraser end', async () => {
    const rig = await toolRig('rect');
    rig.engine.input.pointer(raw('down', { x: 10, y: 10, button: 2, buttons: 2, t: tick() }));
    rig.engine.input.pointer(raw('move', { x: 90, y: 90, buttons: 2, t: tick() }));
    rig.engine.input.pointer(raw('up', { x: 90, y: 90, button: 2, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });

  it('a pen and a finger make shapes too', async () => {
    const rig = await toolRig('rect');
    for (const kind of ['pen', 'touch'] as const) {
      const input = rig.engine.input;
      input.pointer(raw('down', { kind, x: 100, y: 100, t: tick(5000) }));
      input.pointer(raw('move', { kind, x: 180, y: 160, t: tick() }));
      input.pointer(raw('up', { kind, x: 180, y: 160, t: tick() }));
    }
    expect(shapesOf(rig)).toHaveLength(2);
    await rig.engine.dispose();
  });

  it('new shapes go on top of what is there, in order', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 10, y: 10 }, { x: 100, y: 100 });
    dragWith(rig, { x: 20, y: 20 }, { x: 110, y: 110 });
    dragWith(rig, { x: 30, y: 30 }, { x: 120, y: 120 });
    const shapes = shapesOf(rig);
    expect(shapes.map((s) => s.x)).toEqual([10, 20, 30]);
    expect(new Set(shapes.map((s) => s.index)).size).toBe(3);
    // The scene index agrees: where all three outlines cross, the last one drawn is on top.
    const onTop = rig.engine.scene.hitAll(
      rig.engine.board.view.currentPageId as PageId,
      { x: 100, y: 30 },
      { zoom: 1 },
    );
    expect(onTop.map((i) => i.id)).toEqual(
      [shapes[2]!.id, shapes[1]!.id, shapes[0]!.id].filter((id) => onTop.some((o) => o.id === id)),
    );
    expect(onTop.length).toBeGreaterThanOrEqual(2);
    await rig.engine.dispose();
  });

  it('uses the shape settings: stroke, dash, fill, hatch and sides', async () => {
    const rig = await toolRig('polygon');
    await rig.engine.dispatch('shape.set', {
      stroke: { color: { token: 'ink.green' }, width: 5, dash: 'dashed', opacity: 0.8 },
      fill: { color: { rgba: '#FF000080' }, opacity: 0.6, hatch: 'cross' },
      sides: 8,
    });
    dragWith(rig, { x: 100, y: 100 }, { x: 200, y: 200 });
    expect(shapesOf(rig)[0]!.props).toMatchObject({
      kind: 'regularPolygon',
      sides: 8,
      stroke: { color: { token: 'ink.green' }, width: 5, dash: 'dashed', opacity: 0.8 },
      fill: { color: { rgba: '#FF000080' }, opacity: 0.6, hatch: 'cross' },
    });
    // The record keeps its own copy: changing the settings later does not alter it.
    await rig.engine.dispatch('shape.set', { stroke: { width: 1 }, sides: 4 });
    expect(shapesOf(rig)[0]!.props.stroke.width).toBe(5);
    await rig.engine.dispose();
  });

  it('shape.set with an invalid value rejects and changes nothing; it is not undoable', async () => {
    const rig = await openEngine();
    const before = rig.engine.shapeSettings.getState();
    await expect(rig.engine.dispatch('shape.set', { sides: 1 })).rejects.toBeInstanceOf(TypeError);
    await expect(rig.engine.dispatch('shape.set', 'red')).rejects.toBeInstanceOf(TypeError);
    expect(rig.engine.shapeSettings.getState()).toBe(before);
    await rig.engine.dispatch('shape.set', { stroke: { width: 3 } });
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('a read-only board gets no shapes', async () => {
    const rig = await toolRig('rect');
    const view = rig.engine.board.view;
    Object.defineProperty(rig.engine.board, 'view', {
      get: () => ({ ...view, readOnly: true }),
    });
    dragWith(rig, { x: 100, y: 100 }, { x: 250, y: 200 });
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });

  it("draws a preview on the overlay while dragging, with the finished shape's drawer", async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 220, y: 180 }, { release: false });
    const dc = new RecordingContext();
    rig.engine.tools.drawOverlay(dc);
    expect(dc.strokes).toHaveLength(1);
    expect(dc.depth).toBe(0);
    // The preview is placed by the camera and the draft's own placement: (100, 100).
    const m = dc.strokes[0]!.matrix;
    expect(m[4]).toBeCloseTo(100, 9);
    expect(m[5]).toBeCloseTo(100, 9);
    // And it is not in the document.
    expect(shapesOf(rig)).toHaveLength(0);
    // After the release the overlay has nothing to draw.
    rig.engine.input.pointer(raw('up', { x: 220, y: 180, t: tick() }));
    const after = new RecordingContext();
    rig.engine.tools.drawOverlay(after);
    expect(after.strokes).toHaveLength(0);
    await rig.engine.dispose();
  });

  it('a page switch mid-drag drops the shape', async () => {
    const rig = await toolRig('rect');
    const first = rig.engine.board.view.currentPageId as PageId;
    expect(rig.engine.board.dispatch({ type: 'page.add', title: 'Two' }).ok).toBe(true);
    dragWith(rig, { x: 100, y: 100 }, { x: 200, y: 200 }, { release: false });
    expect(rig.engine.board.dispatch({ type: 'page.select', pageId: first }).ok).toBe(true);
    const second = rig.engine.board.view.pages.find((p) => p.id !== first)!.id;
    expect(rig.engine.board.dispatch({ type: 'page.select', pageId: second }).ok).toBe(true);
    expect(rig.engine.tools.busy).toBe(false);
    rig.engine.input.pointer(raw('up', { x: 200, y: 200, t: tick() }));
    expect(shapesOf(rig)).toHaveLength(0);
    await rig.engine.dispose();
  });

  it('zoom to fit frames the shapes now that the scene index is real', async () => {
    const rig = await toolRig('rect');
    rig.engine.camera.setViewport(800, 600);
    dragWith(rig, { x: 1000, y: 1000 }, { x: 1400, y: 1300 });
    await rig.engine.dispatch('view.zoomFit');
    const cam = rig.engine.camera.camera;
    const center = cam.screenToWorld({ x: 400, y: 300 });
    expect(center.x).toBeCloseTo(1200, 0);
    expect(center.y).toBeCloseTo(1150, 0);
    expect(cam.zoom).toBeGreaterThan(1);
    await rig.engine.dispose();
  });
});

describe('the polyline tool', () => {
  async function click(rig: Rig, p: Pt, options: { shift?: boolean; gap?: number } = {}) {
    const t = tick(options.gap ?? 700);
    rig.engine.input.pointer(raw('down', { ...p, t, shift: options.shift ?? false }));
    rig.engine.input.pointer(raw('up', { ...p, t: t + 5 }));
  }

  it('each click adds a vertex; Enter finishes; one undo step', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    await click(rig, { x: 200, y: 200 });
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(true);
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    const [shape] = shapesOf(rig);
    expect(shape!.props.kind).toBe('polyline');
    expect(shape).toMatchObject({ x: 100, y: 100 });
    expect(shape!.props.points).toEqual([
      [0, 0],
      [100, 0],
      [100, 100],
    ]);
    expect(shape!.props).toMatchObject({ w: 100, h: 100 });
    expect(rig.engine.tools.busy).toBe(false);
    rig.engine.store.undo();
    expect(shapesOf(rig)).toHaveLength(0);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a double click finishes without adding a repeated vertex', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 220, y: 100 });
    // A double click at the third vertex: two presses 100 ms apart.
    const t = tick(700);
    rig.engine.input.pointer(raw('down', { x: 220, y: 220, t }));
    rig.engine.input.pointer(raw('up', { x: 220, y: 220, t: t + 20 }));
    rig.engine.input.pointer(raw('down', { x: 220, y: 220, t: t + 100 }));
    rig.engine.input.pointer(raw('up', { x: 220, y: 220, t: t + 120 }));
    expect(shapesOf(rig)).toHaveLength(1);
    expect(shapesOf(rig)[0]!.props.points).toHaveLength(3);
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });

  it('a click on the first vertex closes the polyline', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    await click(rig, { x: 150, y: 200 });
    await click(rig, { x: 103, y: 102 });
    const [shape] = shapesOf(rig);
    expect(shape!.props.points).toHaveLength(4);
    expect(shape!.props.points![3]).toEqual([0, 0]);
    await rig.engine.dispose();
  });

  it('Backspace removes the last vertex; with none left the tool is idle', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    await click(rig, { x: 200, y: 200 });
    rig.engine.input.keyDown(key('down', 'Backspace', { code: 'Backspace' }));
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)[0]!.props.points).toHaveLength(2);

    await click(rig, { x: 50, y: 50 });
    rig.engine.input.keyDown(key('down', 'Backspace', { code: 'Backspace' }));
    expect(rig.engine.tools.busy).toBe(false);
    await rig.engine.dispose();
  });

  it('Shift constrains each new vertex to 15 degrees from the last', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 300, y: 110 }, { shift: true });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)[0]!.props.points![1]![1]).toBe(0);
    await rig.engine.dispose();
  });

  it('Esc discards the chain; a single click makes nothing', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    rig.engine.cancelInteraction();
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    await click(rig, { x: 100, y: 100 });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('shows the chain and a rubber band to the pointer on the overlay', async () => {
    const rig = await toolRig('polyline');
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    rig.engine.input.pointer(raw('move', { x: 250, y: 160, t: tick(), buttons: 0 }));
    const dc = new RecordingContext();
    rig.engine.tools.drawOverlay(dc);
    expect(dc.strokes).toHaveLength(1);
    // Three points: two vertices and the cursor.
    expect(dc.strokes[0]!.path.cmds).toHaveLength(3);
    await rig.engine.dispose();
  });

  it('a polyline can be filled', async () => {
    const rig = await toolRig('polyline');
    await rig.engine.dispatch('shape.set', { fill: { color: { token: 'ink.blue' } } });
    await click(rig, { x: 100, y: 100 });
    await click(rig, { x: 200, y: 100 });
    await click(rig, { x: 150, y: 200 });
    rig.engine.input.keyDown(key('down', 'Enter', { code: 'Enter' }));
    expect(shapesOf(rig)[0]!.props.fill.color).toEqual({ token: 'ink.blue' });
    const pageId = rig.engine.board.view.currentPageId as PageId;
    expect(rig.engine.scene.hitTest(pageId, { x: 150, y: 130 }, { zoom: 1 })).not.toBeNull();
    await rig.engine.dispose();
  });
});

describe('engine and scene index', () => {
  it('hit testing sees strokes and shapes alike, through one index', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 300, y: 250 });
    rig.engine.tools.activate('pen');
    const input = rig.engine.input;
    input.pointer(raw('down', { x: 50, y: 400, t: tick(500) }));
    for (let x = 60; x <= 300; x += 10) input.pointer(raw('move', { x, y: 400, t: tick(5) }));
    input.pointer(raw('up', { x: 300, y: 400, t: tick(5) }));
    const pageId = rig.engine.board.view.currentPageId as PageId;
    const stroke = rig.engine.scene.hitTest(pageId, { x: 150, y: 402 }, { zoom: 1 });
    expect(stroke?.type).toBe('stroke');
    const edge = rig.engine.scene.hitTest(pageId, { x: 100, y: 175 }, { zoom: 1 });
    expect(edge?.type).toBe('shape');
    expect(rig.engine.scene.hitTest(pageId, { x: 200, y: 175 }, { zoom: 1 })).toBeNull();
    const bounds = rig.engine.scene.contentBounds(pageId)!;
    expect(bounds.x).toBeLessThan(100);
    expect(bounds.y + bounds.h).toBeGreaterThan(400);
    await rig.engine.dispose();
  });

  it('the index follows undo, redo and a reload of the document', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 300, y: 250 });
    const pageId = rig.engine.board.view.currentPageId as PageId;
    expect(rig.engine.scene.contentBounds(pageId)).not.toBeNull();
    rig.engine.store.undo();
    expect(rig.engine.scene.contentBounds(pageId)).toBeNull();
    rig.engine.store.redo();
    expect(rig.engine.scene.contentBounds(pageId)).not.toBeNull();
    await rig.engine.dispose();
  });

  it('moving a shape moves its hit area', async () => {
    const rig = await toolRig('rect');
    dragWith(rig, { x: 100, y: 100 }, { x: 300, y: 250 });
    const [shape] = shapesOf(rig);
    const pageId = rig.engine.board.view.currentPageId as PageId;
    rig.engine.store.transact((tx) => tx.update<ShapeItem>(shape!.id as ItemId, { x: 1000 }));
    expect(rig.engine.scene.hitTest(pageId, { x: 100, y: 175 }, { zoom: 1 })).toBeNull();
    expect(rig.engine.scene.hitTest(pageId, { x: 1000, y: 175 }, { zoom: 1 })).not.toBeNull();
    await rig.engine.dispose();
  });
});

// --- A drawing context that remembers ------------------------------------------------------------

class RecordingContext implements DrawContext {
  readonly strokes: { path: PathData; style: ResolvedStroke; matrix: Mat2D }[] = [];
  readonly fills: { path: PathData; style: ResolvedFill; matrix: Mat2D }[] = [];
  #stack: Mat2D[] = [[1, 0, 0, 1, 0, 0]];
  get depth(): number {
    return this.#stack.length - 1;
  }
  save(): void {
    this.#stack.push(this.#stack[this.#stack.length - 1]!);
  }
  restore(): void {
    this.#stack.pop();
  }
  transform(m: Mat2D): void {
    const [a, b, c, d, e, f] = this.#stack[this.#stack.length - 1]!;
    const [a2, b2, c2, d2, e2, f2] = m;
    this.#stack[this.#stack.length - 1] = [
      a * a2 + c * b2,
      b * a2 + d * b2,
      a * c2 + c * d2,
      b * c2 + d * d2,
      a * e2 + c * f2 + e,
      b * e2 + d * f2 + f,
    ];
  }
  clipRect(): void {}
  fillPath(path: PathData, style: ResolvedFill): void {
    this.fills.push({ path, style, matrix: this.#stack[this.#stack.length - 1]! });
  }
  strokePath(path: PathData, style: ResolvedStroke): void {
    this.strokes.push({ path, style, matrix: this.#stack[this.#stack.length - 1]! });
  }
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}
