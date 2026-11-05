import type { DrawContext, Mat2D, PathData, ResolvedFill } from '@dvizh/draw';
import { DEFAULT_SMOOTHING, MAX_STROKE_POINTS, strokePath } from '@dvizh/ink';
import type { ItemId, PageId, StrokeItem } from '@dvizh/schema';
import { decodeStrokePoints } from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawPointerEvent, RawPointerSample, RawPointerType } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { key } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

// --- Helpers -----------------------------------------------------------------------------------

interface Pt {
  x: number;
  y: number;
  /** Pressure of this sample; defaults to the event's. */
  p?: number;
  t: number;
}

interface PointerOptions {
  kind?: 'pen' | 'mouse' | 'touch';
  id?: number;
  pressure?: number;
  button?: number;
  buttons?: number;
  coalesced?: readonly Pt[];
  predicted?: readonly Pt[];
}

function sampleOf(pt: Pt, fallbackPressure: number): RawPointerSample {
  return {
    clientX: pt.x,
    clientY: pt.y,
    pressure: pt.p ?? fallbackPressure,
    tiltX: 0,
    tiltY: 0,
    timeStamp: pt.t,
  };
}

function pointer(type: RawPointerType, at: Pt, options: PointerOptions = {}): RawPointerEvent {
  const pressure = options.pressure ?? (options.kind === 'pen' ? 0.5 : 0.5);
  return {
    type,
    pointerId: options.id ?? 1,
    pointerType: options.kind ?? 'mouse',
    isPrimary: true,
    clientX: at.x,
    clientY: at.y,
    button: options.button ?? (type === 'move' ? -1 : 0),
    buttons: options.buttons ?? (type === 'down' || type === 'move' ? 1 : 0),
    pressure: at.p ?? pressure,
    tiltX: 0,
    tiltY: 0,
    timeStamp: at.t,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...(options.coalesced === undefined
      ? {}
      : { getCoalescedEvents: () => options.coalesced!.map((pt) => sampleOf(pt, pressure)) }),
    ...(options.predicted === undefined
      ? {}
      : { getPredictedEvents: () => options.predicted!.map((pt) => sampleOf(pt, pressure)) }),
  };
}

async function penRig(): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate('pen');
  return rig;
}

function strokesOf(rig: Rig): StrokeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is StrokeItem => item.type === 'stroke')
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
}

/** The world points of every stroke record in order, with the join point of later chunks dropped. */
function storedPoints(items: readonly StrokeItem[]): { x: number; y: number; p: number }[] {
  const out: { x: number; y: number; p: number }[] = [];
  items.forEach((item, itemIndex) => {
    const flat = decodeStrokePoints(item.props.points);
    for (let i = itemIndex === 0 ? 0 : 1; i < flat.length / 3; i += 1) {
      out.push({
        x: item.x + (flat[i * 3] as number),
        y: item.y + (flat[i * 3 + 1] as number),
        p: flat[i * 3 + 2] as number,
      });
    }
  });
  return out;
}

class Recorder implements DrawContext {
  readonly fills: { path: PathData; fill: ResolvedFill; matrix: Mat2D }[] = [];
  #stack: Mat2D[] = [[1, 0, 0, 1, 0, 0]];
  #top(): Mat2D {
    return this.#stack[this.#stack.length - 1] as Mat2D;
  }
  save(): void {
    this.#stack.push(this.#top());
  }
  restore(): void {
    this.#stack.pop();
  }
  transform(m: Mat2D): void {
    const [a, b, c, d, e, f] = this.#top();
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
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({ path, fill, matrix: this.#top() });
  }
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
  /** Largest x any filled path reaches in world coordinates. */
  maxX(): number {
    let max = -Infinity;
    for (const { path, matrix } of this.fills) {
      for (let i = 0; i < path.coords.length; i += 2) {
        max = Math.max(max, matrix[0] * (path.coords[i] as number) + matrix[4]);
      }
    }
    return max;
  }
}

/** Draws a stroke from `from` to `to` with `perMove` coalesced samples per move event. */
function drag(
  rig: Rig,
  from: { x: number; y: number },
  moves: number,
  perMove: number,
  options: PointerOptions = {},
): { x: number; y: number; t: number }[] {
  const input = rig.engine.input;
  const all: { x: number; y: number; t: number }[] = [];
  let t = 0;
  input.pointer(pointer('down', { ...from, t }, options));
  all.push({ ...from, t });
  for (let m = 1; m <= moves; m += 1) {
    const batch: Pt[] = [];
    for (let k = 1; k <= perMove; k += 1) {
      t += 2;
      const i = (m - 1) * perMove + k;
      batch.push({ x: from.x + i * 0.9, y: from.y + Math.sin(i / 11) * 40 + i * 0.05, t });
    }
    all.push(...batch);
    const last = batch[batch.length - 1] as Pt;
    input.pointer(pointer('move', last, { ...options, coalesced: batch }));
  }
  const end = all[all.length - 1] as { x: number; y: number; t: number };
  input.pointer(pointer('up', { x: end.x, y: end.y, t: end.t + 1 }, options));
  return all;
}

// --- Tests -------------------------------------------------------------------------------------

describe('Pen tool: capture', () => {
  it('stores every coalesced sample of a dense stream, in order, unsmoothed', async () => {
    const rig = await penRig();
    const sent = drag(rig, { x: 100, y: 200 }, 200, 8, { kind: 'pen', pressure: 0.6 });
    expect(sent).toHaveLength(1 + 200 * 8);

    const strokes = strokesOf(rig);
    expect(strokes).toHaveLength(1);
    const stored = storedPoints(strokes);
    expect(stored).toHaveLength(sent.length);
    sent.forEach((pt, i) => {
      const got = stored[i]!;
      expect(got.x).toBeCloseTo(pt.x, 3);
      expect(got.y).toBeCloseTo(pt.y, 3);
    });
    expect(strokes[0]!.props.pressureEnabled).toBe(true);
    expect(strokes[0]!.props.tool).toBe('pen');
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('keeps varying pressure of a pen exactly, sample by sample', async () => {
    const rig = await penRig();
    const e = rig.engine.input;
    const batch: Pt[] = Array.from({ length: 6 }, (_, i) => ({
      x: 10 + i * 3,
      y: 10,
      p: 0.1 + i * 0.15,
      t: 2 + i,
    }));
    e.pointer(pointer('down', { x: 10, y: 10, p: 0.05, t: 0 }, { kind: 'pen' }));
    e.pointer(pointer('move', batch[5]!, { kind: 'pen', coalesced: batch }));
    // Pens report 0 pressure on release; that must not become the last point's pressure.
    e.pointer(pointer('up', { x: 25, y: 10, p: 0, t: 10 }, { kind: 'pen' }));
    const stored = storedPoints(strokesOf(rig));
    expect(stored.map((s) => s.p)).toEqual(
      [0.05, ...batch.map((b) => b.p!)].map((p) => Math.fround(p)),
    );
    await rig.engine.dispose();
  });

  it('ignores a drag that was not started with the primary button, and an eraser end', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 5, y: 5, t: 0 }, { button: 2, buttons: 2 }));
    input.pointer(pointer('move', { x: 50, y: 5, t: 5 }, { buttons: 2 }));
    input.pointer(pointer('up', { x: 50, y: 5, t: 9 }, { button: 2 }));
    input.pointer(pointer('down', { x: 5, y: 5, t: 20 }, { kind: 'pen', button: 5, buttons: 32 }));
    input.pointer(pointer('up', { x: 5, y: 5, t: 25 }, { kind: 'pen', button: 5 }));
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('a click without movement leaves a dot', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 40, y: 50, t: 0 }));
    input.pointer(pointer('up', { x: 40, y: 50, t: 80 }));
    const [stroke] = strokesOf(rig);
    expect(stroke).toBeDefined();
    expect(stroke!.props.points.byteLength).toBe(12);
    expect(stroke!.x).toBe(40);
    expect(stroke!.y).toBe(50);
    expect(stroke!.props.bounds).toEqual([0, 0, 0, 0]);
    await rig.engine.dispose();
  });

  it('stores world coordinates under the current camera', async () => {
    const rig = await penRig();
    rig.engine.camera.panBy(-100, -50); // world (100, 50) is now at the top-left
    const sent = drag(rig, { x: 10, y: 20 }, 3, 2);
    const stored = storedPoints(strokesOf(rig));
    const world = rig.engine.camera.camera.screenToWorld({ x: sent[0]!.x, y: sent[0]!.y });
    expect(stored[0]!.x).toBeCloseTo(world.x, 3);
    expect(stored[0]!.y).toBeCloseTo(world.y, 3);
    expect(world.x).not.toBe(sent[0]!.x);
    await rig.engine.dispose();
  });

  it('splits a long stroke into chunks of at most 5,000 points that join, in one transaction', async () => {
    const rig = await penRig();
    const sent = drag(rig, { x: 0, y: 0 }, 130, 100);
    const strokes = strokesOf(rig);
    expect(sent.length).toBe(13_001);
    expect(strokes.length).toBe(Math.ceil((sent.length - 1) / (MAX_STROKE_POINTS - 1)));
    for (const stroke of strokes) {
      expect(stroke.props.points.byteLength / 12).toBeLessThanOrEqual(MAX_STROKE_POINTS);
    }
    expect(storedPoints(strokes)).toHaveLength(sent.length);
    // Z-order keys ascend with the chunks.
    const indexes = strokes.map((s) => s.index);
    expect([...indexes].sort()).toEqual(indexes);
    expect(new Set(indexes).size).toBe(indexes.length);
    // Joins: each chunk starts where the previous one ended.
    for (let i = 1; i < strokes.length; i += 1) {
      const before = strokes[i - 1]!;
      const flat = decodeStrokePoints(before.props.points);
      const n = flat.length / 3;
      expect(strokes[i]!.x).toBeCloseTo(before.x + (flat[(n - 1) * 3] as number), 3);
      expect(strokes[i]!.y).toBeCloseTo(before.y + (flat[(n - 1) * 3 + 1] as number), 3);
    }
    await rig.engine.dispose();
  });
});

describe('Pen tool: predicted samples', () => {
  it('are drawn on the wet layer and never reach a record', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.input.pointer(pointer('down', { x: 100, y: 100, t: 0 }, { kind: 'pen' }));
    const batch: Pt[] = [
      { x: 110, y: 100, t: 4 },
      { x: 120, y: 102, t: 8 },
    ];
    const predicted: Pt[] = [
      { x: 777, y: 300, t: 12 },
      { x: 888, y: 400, t: 16 },
    ];
    e.input.pointer(pointer('move', batch[1]!, { kind: 'pen', coalesced: batch, predicted }));

    // While the pen is down the wet layer draws the prediction...
    const dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, 1);
    expect(dc.maxX()).toBeGreaterThan(850);

    // ...and then it lifts, with its own events carrying a prediction too.
    e.input.pointer(pointer('up', { x: 120, y: 102, t: 20 }, { kind: 'pen', predicted }));
    const stored = storedPoints(strokesOf(rig));
    expect(stored.map((s) => Math.round(s.x))).toEqual([100, 110, 120]);
    for (const s of stored) {
      expect(s.x).toBeLessThan(200);
      expect(s.y).toBeLessThan(200);
    }
    // The wet layer is empty and the record does not mention 777 or 888 anywhere.
    expect(e.renderer.wet.active).toBe(false);
    const bytes = JSON.stringify(Array.from(strokesOf(rig)[0]!.props.points));
    expect(bytes).not.toContain('777');
    await e.dispose();
  });

  it('are replaced by each event: a move without a prediction removes the old one', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }, { kind: 'pen' }));
    e.input.pointer(
      pointer('move', { x: 10, y: 0, t: 4 }, { kind: 'pen', predicted: [{ x: 500, y: 0, t: 8 }] }),
    );
    let dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, 1);
    expect(dc.maxX()).toBeGreaterThan(400);
    e.input.pointer(pointer('move', { x: 20, y: 0, t: 8 }, { kind: 'pen', predicted: [] }));
    dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, 2);
    expect(dc.maxX()).toBeLessThan(60);
    await e.dispose();
  });

  it('a browser without predicted events draws and stores the same', async () => {
    const rig = await penRig();
    drag(rig, { x: 0, y: 0 }, 5, 3, { kind: 'pen' });
    expect(strokesOf(rig)).toHaveLength(1);
    await rig.engine.dispose();
  });
});

describe('Pen tool: undo', () => {
  it('one stroke is one undo step; so is one made of several chunks', async () => {
    const rig = await penRig();
    const store = rig.engine.store;
    expect(store.canUndo).toBe(false);
    drag(rig, { x: 0, y: 0 }, 10, 5);
    expect(store.canUndo).toBe(true);
    drag(rig, { x: 0, y: 300 }, 130, 100); // three chunks
    expect(strokesOf(rig).length).toBeGreaterThanOrEqual(4);

    store.undo();
    expect(strokesOf(rig)).toHaveLength(1);
    store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    expect(store.canUndo).toBe(false);

    store.redo();
    expect(strokesOf(rig)).toHaveLength(1);
    store.redo();
    expect(strokesOf(rig).length).toBeGreaterThanOrEqual(4);
    expect(store.peekUndo()?.label).toBe('stroke.add');
    await rig.engine.dispose();
  });

  it('the undo command works from the engine as a button would use it', async () => {
    const rig = await penRig();
    drag(rig, { x: 0, y: 0 }, 4, 4);
    expect(rig.engine.commands.canRun('edit.undo')).toBe(true);
    await rig.engine.dispatch('edit.undo');
    expect(strokesOf(rig)).toHaveLength(0);
    await rig.engine.dispatch('edit.redo');
    expect(strokesOf(rig)).toHaveLength(1);
    await rig.engine.dispose();
  });

  it('a cancelled stroke leaves no undo step', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(pointer('move', { x: 30, y: 4, t: 5 }));
    expect(e.tools.busy).toBe(true);
    expect(e.renderer.wet.active).toBe(true);
    await e.dispatch('edit.cancel');
    expect(e.tools.busy).toBe(false);
    expect(e.renderer.wet.active).toBe(false);
    e.input.pointer(pointer('up', { x: 30, y: 4, t: 9 }));
    expect(strokesOf(rig)).toHaveLength(0);
    expect(e.store.canUndo).toBe(false);
    await e.dispose();
  });
});

describe('Pen tool: pressure from a mouse', () => {
  function pressures(rig: Rig): number[] {
    return storedPoints(strokesOf(rig)).map((s) => s.p);
  }

  it('velocity: faster means thinner, and the record says pressure is in use', async () => {
    const slow = await penRig();
    const fast = await penRig();
    const run = (rig: Rig, step: number): void => {
      const input = rig.engine.input;
      input.pointer(pointer('down', { x: 0, y: 0, t: 0 }));
      for (let i = 1; i <= 60; i += 1) {
        input.pointer(pointer('move', { x: i * step, y: 0, t: i * 8 }));
      }
      input.pointer(pointer('up', { x: 60 * step, y: 0, t: 500 }));
    };
    run(slow, 0.2);
    run(fast, 30);
    expect(strokesOf(slow)[0]!.props.pressureEnabled).toBe(true);
    const slowEnd = pressures(slow).at(-1)!;
    const fastEnd = pressures(fast).at(-1)!;
    expect(slowEnd).toBeGreaterThan(0.8);
    expect(fastEnd).toBeLessThan(0.3);
    await slow.engine.dispose();
    await fast.engine.dispose();
  });

  it('constant: one width, and the record says pressure is off', async () => {
    const rig = await penRig();
    await rig.engine.dispatch('pen.set', { mouseThinning: 'constant' });
    drag(rig, { x: 0, y: 0 }, 20, 3);
    const [stroke] = strokesOf(rig);
    expect(stroke!.props.pressureEnabled).toBe(false);
    expect(new Set(pressures(rig))).toEqual(new Set([0.5]));
    await rig.engine.dispose();
  });
});

describe('Pen tool: width, dash and color settings', () => {
  it('the preset width, dash and color of the moment the pen goes down are in the record', async () => {
    const rig = await penRig();
    await rig.engine.dispatch('pen.set', {
      widthPreset: 'bold',
      dash: 'dashed',
      color: { token: 'ink.blue' },
    });
    drag(rig, { x: 0, y: 0 }, 5, 2);
    const [stroke] = strokesOf(rig);
    expect(stroke!.props.style).toEqual({
      color: { token: 'ink.blue' },
      width: 8,
      dash: 'dashed',
      opacity: 1,
    });
    // A later change does not touch the stroke already drawn.
    await rig.engine.dispatch('pen.set', { widthPreset: 'fine', dash: 'solid' });
    expect(strokesOf(rig)[0]!.props.style.width).toBe(8);
    drag(rig, { x: 0, y: 100 }, 5, 2);
    const widths = strokesOf(rig).map((s) => s.props.style.width);
    expect(widths).toEqual([8, 2]);
    await rig.engine.dispose();
  });

  it('rejects settings that are not valid and changes nothing', async () => {
    const rig = await penRig();
    const before = rig.engine.ink.getState();
    await expect(
      rig.engine.dispatch('pen.set', { widthPreset: 'enormous' }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(rig.engine.dispatch('pen.set', { dash: 'zigzag' })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(rig.engine.dispatch('pen.set', 'bold')).rejects.toBeInstanceOf(TypeError);
    await expect(rig.engine.dispatch('pen.set')).rejects.toBeInstanceOf(TypeError);
    expect(rig.engine.ink.getState()).toBe(before);
    await rig.engine.dispose();
  });

  it('a style from a record is the pen of the next stroke only through settings', async () => {
    const rig = await penRig();
    const heard = vi.fn();
    rig.engine.ink.subscribe(heard);
    await rig.engine.dispatch('pen.set', { widthPreset: 'medium' }); // unchanged
    expect(heard).not.toHaveBeenCalled();
    await rig.engine.dispatch('pen.set', { widthPreset: 'marker' });
    expect(heard).toHaveBeenCalledTimes(1);
    await rig.engine.dispose();
  });
});

describe('Pen tool: the wet layer and the hand-off', () => {
  it('shows ink from pointer down until the stroke is committed, then is empty', async () => {
    const rig = await penRig();
    const e = rig.engine;
    expect(e.renderer.wet.active).toBe(false);
    e.input.pointer(pointer('down', { x: 10, y: 10, t: 0 }));
    expect(e.renderer.wet.active).toBe(true);
    const dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, 1);
    expect(dc.fills.length).toBe(1);
    e.input.pointer(pointer('move', { x: 50, y: 10, t: 5 }));
    e.input.pointer(pointer('up', { x: 50, y: 10, t: 9 }));
    expect(e.renderer.wet.active).toBe(false);
    const after = new Recorder();
    e.renderer.wet.paint(after, e.camera.camera, 2);
    expect(after.fills).toHaveLength(0);
    expect(strokesOf(rig)).toHaveLength(1);
    await e.dispose();
  });

  it('the stroke is in the store before the wet layer is cleared (no gap), in one synchronous step', async () => {
    const rig = await penRig();
    const e = rig.engine;
    const order: string[] = [];
    e.store.subscribe(() => order.push(`store:wet=${e.renderer.wet.active}`));
    const wet = e.renderer.wet;
    const originalSet = wet.set.bind(wet);
    wet.set = (painter) => {
      order.push(
        `wet.set(${painter === null ? 'null' : 'painter'}):strokes=${strokesOf(rig).length}`,
      );
      originalSet(painter);
    };
    drag(rig, { x: 0, y: 0 }, 3, 2);
    // The store hears of the stroke while the wet ink is still up, then the wet layer is cleared:
    // L1 is marked dirty first, so both land in the same frame.
    expect(order).toEqual([
      'wet.set(painter):strokes=0',
      'store:wet=true',
      'wet.set(null):strokes=1',
    ]);
    await e.dispose();
  });

  it('clears the wet layer even when the commit fails, and reports the failure', async () => {
    const rig = await penRig();
    const e = rig.engine;
    vi.spyOn(e.store, 'transact').mockImplementation(() => {
      throw new Error('disk on fire');
    });
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(pointer('move', { x: 20, y: 0, t: 4 }));
    e.input.pointer(pointer('up', { x: 20, y: 0, t: 8 }));
    expect(e.renderer.wet.active).toBe(false);
    expect(e.tools.busy).toBe(false);
    expect(rig.errors.map((x) => `${x.site}:${(x.error as Error).message}`)).toEqual([
      'tool:disk on fire',
    ]);
    rig.errors.length = 0;
    await e.dispose();
  });

  it('a second finger cancels the stroke and clears the wet layer', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }, { kind: 'touch', id: 1 }));
    e.input.pointer(pointer('move', { x: 20, y: 0, t: 4 }, { kind: 'touch', id: 1 }));
    expect(e.renderer.wet.active).toBe(true);
    e.input.pointer(pointer('down', { x: 90, y: 90, t: 8 }, { kind: 'touch', id: 2 }));
    expect(e.renderer.wet.active).toBe(false);
    e.input.pointer(pointer('up', { x: 20, y: 0, t: 12 }, { kind: 'touch', id: 1 }));
    e.input.pointer(pointer('up', { x: 90, y: 90, t: 14 }, { kind: 'touch', id: 2 }));
    expect(strokesOf(rig)).toHaveLength(0);
    await e.dispose();
  });

  it('switching tool mid-stroke abandons it cleanly', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(pointer('move', { x: 20, y: 0, t: 4 }));
    e.tools.activate('hand');
    expect(e.renderer.wet.active).toBe(false);
    e.input.pointer(pointer('up', { x: 20, y: 0, t: 8 }));
    expect(strokesOf(rig)).toHaveLength(0);
    await e.dispose();
  });

  it('records input and frame statistics for the wet layer', async () => {
    const rig = await penRig();
    const e = rig.engine;
    e.renderer.wet.resetStats();
    e.input.pointer(pointer('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(pointer('move', { x: 5, y: 0, t: 4 }));
    e.input.pointer(pointer('move', { x: 9, y: 0, t: 8 }));
    e.renderer.wet.paint(new Recorder(), e.camera.camera, 3);
    const stats = e.renderer.wet.stats();
    expect(stats.inputs).toBe(3);
    expect(stats.paints).toBe(1);
    // Three inputs waited for this one paint.
    expect(stats.latencies).toHaveLength(3);
    expect(stats.frameGaps).toEqual([3, 3, 3]);
    expect(stats.paintDurations).toHaveLength(1);
    await e.dispose();
  });
});

describe('Pen tool: the dashed and dotted wet layer', () => {
  for (const dash of ['dashed', 'dotted'] as const) {
    it(`${dash}: the last wet frame, across a chunk boundary, is the committed stroke`, async () => {
      const rig = await penRig();
      const e = rig.engine;
      await e.dispatch('pen.set', { dash, widthPreset: 'fine' });
      const input = e.input;
      const at = (i: number): { x: number; y: number; p: number } => ({
        x: 20 + i * 0.9,
        y: 300 + Math.sin(i / 11) * 60 + Math.cos(i / 5) * 9,
        p: 0.3 + 0.5 * Math.abs(Math.sin(i / 70)),
      });
      let t = 0;
      input.pointer(pointer('down', { ...at(0), t }, { kind: 'pen' }));
      let last = at(0);
      // Redraw after every move, as frames would: the chunk that fills up hands over its paths.
      for (let m = 0; m < 52; m += 1) {
        const batch: Pt[] = [];
        for (let k = 1; k <= 100; k += 1) {
          t += 2;
          batch.push({ ...at(m * 100 + k), t });
        }
        last = batch[batch.length - 1] as Pt & { p: number };
        input.pointer(
          pointer('move', last as Pt, {
            kind: 'pen',
            coalesced: batch,
            predicted: [{ x: last.x + 3, y: last.y + 3, p: last.p, t: t + 2 }],
          }),
        );
        e.renderer.wet.paint(new Recorder(), e.camera.camera, m + 1);
      }
      // The pen is lifted where it was, so the wet frame before the lift has every point, and the
      // prediction goes away with the lift.
      input.pointer(pointer('move', { ...(last as Pt), t: t + 1 }, { kind: 'pen', predicted: [] }));
      const dc = new Recorder();
      e.renderer.wet.paint(dc, e.camera.camera, 100);
      expect(e.camera.camera.matrix().map((v) => v + 0)).toEqual([1, 0, 0, 1, 0, 0]);
      input.pointer(pointer('up', { ...(last as Pt), t: t + 2 }, { kind: 'pen' }));

      const strokes = strokesOf(rig);
      expect(strokes.length).toBe(2);
      const wet = dc.fills.map(({ path, matrix }) => ({
        x: matrix[4],
        y: matrix[5],
        cmds: Array.from(path.cmds),
        coords: Array.from(path.coords),
      }));
      const committed = strokes.map((stroke) => {
        const path = strokePath(decodeStrokePoints(stroke.props.points), {
          size: stroke.props.style.width,
          pressureEnabled: stroke.props.pressureEnabled,
          smoothing: DEFAULT_SMOOTHING,
          dash: stroke.props.style.dash,
        });
        return {
          x: stroke.x,
          y: stroke.y,
          cmds: Array.from(path.cmds),
          coords: Array.from(path.coords),
        };
      });
      // The wet frame draws each chunk as several paths; joined, they are the committed path.
      for (const [index, stroke] of committed.entries()) {
        const parts = wet.filter((w) => w.x === stroke.x && w.y === stroke.y);
        expect(parts.length, `chunk ${index}`).toBeGreaterThan(0);
        expect(parts.flatMap((w) => w.cmds)).toEqual(stroke.cmds);
        expect(parts.flatMap((w) => w.coords)).toEqual(stroke.coords);
      }
      await e.dispose();
    }, 60_000);
  }
});

describe('Pen tool: where it works', () => {
  it('does not draw on a read-only board', async () => {
    const first = await openEngine();
    await first.engine.dispose();
    first.board.schemaVersion = 99; // written by a newer version: opens read-only
    const rig = await openEngine({}, { repo: first.repo, id: first.board.id });
    expect(rig.engine.board.view.readOnly).toBe(true);
    rig.engine.tools.activate('pen');
    drag(rig, { x: 0, y: 0 }, 3, 2);
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.tools.busy).toBe(false);
    expect(rig.engine.renderer.wet.active).toBe(false);
    await rig.engine.dispose();
  });

  it('puts strokes on the page being shown, and each page keeps its own', async () => {
    const rig = await penRig();
    const e = rig.engine;
    const first = e.board.view.currentPageId as PageId;
    drag(rig, { x: 0, y: 0 }, 3, 2);
    e.board.dispatch({ type: 'page.add', title: 'Second' });
    const second = e.board.view.currentPageId as PageId;
    expect(second).not.toBe(first);
    drag(rig, { x: 0, y: 0 }, 4, 2);
    const onFirst = e.store.query.itemsByPage(first).filter((i) => i.type === 'stroke');
    const onSecond = e.store.query.itemsByPage(second).filter((i) => i.type === 'stroke');
    expect(onFirst).toHaveLength(1);
    expect(onSecond).toHaveLength(1);
    expect(onSecond[0]!.pageId).toBe(second);
    expect(onSecond[0]!.parentId).toBe(second);
    await e.dispose();
  });

  it('a later stroke is above an earlier one', async () => {
    const rig = await penRig();
    drag(rig, { x: 0, y: 0 }, 3, 2);
    drag(rig, { x: 0, y: 50 }, 3, 2);
    drag(rig, { x: 0, y: 90 }, 3, 2);
    const items = strokesOf(rig);
    expect(items).toHaveLength(3);
    const ids = items.map((s) => s.id as ItemId);
    expect(new Set(ids).size).toBe(3);
    expect(items[0]!.index < items[1]!.index).toBe(true);
    expect(items[1]!.index < items[2]!.index).toBe(true);
    await rig.engine.dispose();
  });

  it('is chosen with the P key', async () => {
    const rig = await openEngine();
    expect(rig.engine.tools.activeId).toBe('select');
    expect(rig.engine.input.keyDown(key('down', 'p'))).toBe(true);
    expect(rig.engine.tools.activeId).toBe('pen');
    await rig.engine.dispose();
  });
});
