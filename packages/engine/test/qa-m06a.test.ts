import { decodeStrokePoints, type PageId, type StrokeItem } from '@dvizh/schema';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InkSettingsStore,
  decodePenSettings,
  topIndexes,
  type RawPointerEvent,
  type RawPointerSample,
} from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';

/**
 * QA adversarial tests for M06a: boundaries of the 5,000 point split, predicted samples under
 * random streams, settings changing mid-stroke, undo and redo under random operations, stray and
 * foreign pointer events, z-order keys, and hostile saved settings.
 */

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

interface Pt {
  x: number;
  y: number;
  p?: number;
  t: number;
}

interface Opts {
  kind?: 'pen' | 'mouse' | 'touch';
  id?: number;
  pressure?: number;
  coalesced?: readonly Pt[];
  predicted?: readonly Pt[];
}

function sampleOf(pt: Pt, fallback: number): RawPointerSample {
  return {
    clientX: pt.x,
    clientY: pt.y,
    pressure: pt.p ?? fallback,
    tiltX: 0,
    tiltY: 0,
    timeStamp: pt.t,
  };
}

function pointer(type: RawPointerEvent['type'], at: Pt, o: Opts = {}): RawPointerEvent {
  const pressure = o.pressure ?? 0.5;
  return {
    type,
    pointerId: o.id ?? 1,
    pointerType: o.kind ?? 'pen',
    isPrimary: true,
    clientX: at.x,
    clientY: at.y,
    button: type === 'move' ? -1 : 0,
    buttons: type === 'up' ? 0 : 1,
    pressure: at.p ?? pressure,
    tiltX: 0,
    tiltY: 0,
    timeStamp: at.t,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...(o.coalesced === undefined
      ? {}
      : { getCoalescedEvents: () => o.coalesced!.map((pt) => sampleOf(pt, pressure)) }),
    ...(o.predicted === undefined
      ? {}
      : { getPredictedEvents: () => o.predicted!.map((pt) => sampleOf(pt, pressure)) }),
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

/** Sends `count` distinct pen samples as one stroke, `perMove` per move event. */
function stream(rig: Rig, count: number, perMove: number, o: Opts = {}): Pt[] {
  const input = rig.engine.input;
  const at = (i: number): Pt => ({
    x: 50 + (i % 900) * 0.8,
    y: 60 + Math.floor(i / 900) * 3 + Math.sin(i / 13) * 5,
    p: 0.2 + 0.7 * Math.abs(Math.sin(i / 50)),
    t: i * 1.5,
  });
  const sent: Pt[] = [at(0)];
  input.pointer(pointer('down', at(0), o));
  let i = 1;
  while (i < count) {
    const batch: Pt[] = [];
    for (let k = 0; k < perMove && i < count; k += 1, i += 1) batch.push(at(i));
    sent.push(...batch);
    input.pointer(pointer('move', batch[batch.length - 1]!, { ...o, coalesced: batch }));
  }
  // The pen lifts where the last sample was, so nothing is added.
  const end = sent[sent.length - 1]!;
  input.pointer(pointer('up', { x: end.x, y: end.y, t: end.t + 1, p: 0 }, o));
  return sent;
}

function worldPoints(items: readonly StrokeItem[]): { x: number; y: number; p: number }[] {
  const out: { x: number; y: number; p: number }[] = [];
  items.forEach((item, k) => {
    const flat = decodeStrokePoints(item.props.points);
    for (let i = k === 0 ? 0 : 1; i < flat.length / 3; i += 1) {
      out.push({
        x: item.x + flat[i * 3]!,
        y: item.y + flat[i * 3 + 1]!,
        p: flat[i * 3 + 2]!,
      });
    }
  });
  return out;
}

describe('the 5,000 point split, through the whole input pipeline', () => {
  it.each([
    [4999, 1],
    [5000, 1],
    [5001, 2],
    [9999, 2],
    [10000, 3],
  ])('%i samples are %i record(s), all points kept, joined, one undo step', async (n, records) => {
    const rig = await penRig();
    const sent = stream(rig, n, 100);
    const items = strokesOf(rig);
    expect(items.length).toBe(records);
    for (const item of items) {
      expect(decodeStrokePoints(item.props.points).length / 3).toBeLessThanOrEqual(5000);
    }
    const stored = worldPoints(items);
    expect(stored.length).toBe(sent.length);
    for (let i = 0; i < sent.length; i += 1) {
      expect(stored[i]!.x).toBeCloseTo(sent[i]!.x, 3);
      expect(stored[i]!.y).toBeCloseTo(sent[i]!.y, 3);
    }
    // bounds of every record are the bounding box of its own points.
    for (const item of items) {
      const flat = decodeStrokePoints(item.props.points);
      let minX = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < flat.length / 3; i += 1) {
        minX = Math.min(minX, flat[i * 3]!);
        maxY = Math.max(maxY, flat[i * 3 + 1]!);
      }
      expect(item.props.bounds[0]).toBe(minX);
      expect(item.props.bounds[3]).toBe(maxY);
    }
    rig.engine.store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('the chunks of one stroke have strictly increasing z-order keys', async () => {
    const rig = await penRig();
    stream(rig, 14_000, 200);
    const keys = strokesOf(rig).map((s) => s.index);
    expect(keys.length).toBe(3);
    expect(new Set(keys).size).toBe(3);
    await rig.engine.dispose();
  });
});

describe('predicted samples under random streams', () => {
  it('property: a stream with any predicted events stores exactly the bytes of one without', async () => {
    const predicted = fc.array(
      fc.record({
        x: fc.double({ min: -5e3, max: 5e3, noNaN: true }),
        y: fc.double({ min: -5e3, max: 5e3, noNaN: true }),
      }),
      { maxLength: 6 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 120 }),
        fc.array(predicted, { minLength: 1, maxLength: 6 }),
        async (count, predictions) => {
          const clean = await penRig();
          const noisy = await penRig();
          stream(clean, count, 7);
          let call = 0;
          const input = noisy.engine.input;
          // Same samples as `stream`, with a prediction attached to every move.
          const at = (i: number): Pt => ({
            x: 50 + (i % 900) * 0.8,
            y: 60 + Math.floor(i / 900) * 3 + Math.sin(i / 13) * 5,
            p: 0.2 + 0.7 * Math.abs(Math.sin(i / 50)),
            t: i * 1.5,
          });
          input.pointer(pointer('down', at(0)));
          let i = 1;
          while (i < count) {
            const batch: Pt[] = [];
            for (let k = 0; k < 7 && i < count; k += 1, i += 1) batch.push(at(i));
            const pred = predictions[call++ % predictions.length]!.map((q, n) => ({
              ...q,
              t: batch[batch.length - 1]!.t + n + 1,
            }));
            input.pointer(
              pointer('move', batch[batch.length - 1]!, { coalesced: batch, predicted: pred }),
            );
          }
          const end = at(count - 1);
          input.pointer(pointer('up', { x: end.x, y: end.y, t: end.t + 1, p: 0 }));
          const a = strokesOf(clean);
          const b = strokesOf(noisy);
          expect(b.length).toBe(a.length);
          for (let k = 0; k < a.length; k += 1) {
            expect(Array.from(b[k]!.props.points)).toEqual(Array.from(a[k]!.props.points));
            expect(b[k]!.props.bounds).toEqual(a[k]!.props.bounds);
            expect([b[k]!.x, b[k]!.y]).toEqual([a[k]!.x, a[k]!.y]);
          }
          await clean.engine.dispose();
          await noisy.engine.dispose();
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe('pressure from a pen', () => {
  it('the lift-off pressure of 0 does not thin the end; out-of-range pressure is clamped', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 10, y: 10, t: 0, p: 1.7 }));
    input.pointer(pointer('move', { x: 40, y: 10, t: 5, p: -3 }));
    input.pointer(pointer('move', { x: 60, y: 10, t: 9, p: Number.NaN }));
    input.pointer(pointer('move', { x: 80, y: 10, t: 12, p: 0.8 }));
    input.pointer(pointer('up', { x: 90, y: 10, t: 15, p: 0 }));
    const [stroke] = strokesOf(rig);
    expect(stroke!.props.pressureEnabled).toBe(true);
    const flat = decodeStrokePoints(stroke!.props.points);
    const pressures = Array.from({ length: flat.length / 3 }, (_, i) => flat[i * 3 + 2]!);
    for (const p of pressures) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
    expect(pressures[0]).toBe(1);
    expect(pressures[1]).toBe(0);
    expect(pressures[2]).toBe(0); // NaN was read as 0 by the input layer
    expect(pressures.at(-1)).toBeCloseTo(0.8, 5); // the lift-off point repeats the last pressure
    await rig.engine.dispose();
  });
});

describe('settings changing in the middle of a stroke', () => {
  it('width, dash and color stay as they were at pen down; stored points do not depend on smoothing', async () => {
    const run = async (smoothing: 'off' | 'high'): Promise<StrokeItem> => {
      const rig = await penRig();
      await rig.engine.dispatch('pen.set', { widthPreset: 'fine', dash: 'dotted', smoothing });
      const input = rig.engine.input;
      input.pointer(pointer('down', { x: 10, y: 10, t: 0 }));
      input.pointer(pointer('move', { x: 40, y: 30, t: 5 }));
      await rig.engine.dispatch('pen.set', {
        widthPreset: 'marker',
        dash: 'solid',
        color: { token: 'ink.red' },
        smoothing: smoothing === 'off' ? 'high' : 'off',
      });
      input.pointer(pointer('move', { x: 90, y: 20, t: 10 }));
      input.pointer(pointer('up', { x: 90, y: 20, t: 12 }));
      const [stroke] = strokesOf(rig);
      await rig.engine.dispose();
      return stroke!;
    };
    const a = await run('off');
    const b = await run('high');
    for (const s of [a, b]) {
      expect(s.props.style.width).toBe(2);
      expect(s.props.style.dash).toBe('dotted');
      expect(s.props.style.color).toEqual({ token: 'ink.default' });
    }
    expect(Array.from(a.props.points)).toEqual(Array.from(b.props.points));
  });
});

describe('foreign and stray pointer events', () => {
  it('another pointer moving or lifting does not add to or end the stroke', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 10, y: 10, t: 0 }, { kind: 'pen', id: 1 }));
    input.pointer(pointer('move', { x: 30, y: 10, t: 4 }, { kind: 'pen', id: 1 }));
    input.pointer(pointer('move', { x: 900, y: 500, t: 6 }, { kind: 'pen', id: 2 }));
    input.pointer(pointer('up', { x: 900, y: 500, t: 7 }, { kind: 'pen', id: 2 }));
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.renderer.wet.active).toBe(true);
    input.pointer(pointer('move', { x: 50, y: 10, t: 9 }, { kind: 'pen', id: 1 }));
    input.pointer(pointer('up', { x: 50, y: 10, t: 12 }, { kind: 'pen', id: 1 }));
    const pts = worldPoints(strokesOf(rig));
    expect(Math.max(...pts.map((p) => p.x))).toBeLessThan(100);
    await rig.engine.dispose();
  });

  it('moves and an up after the stroke ended add nothing and do not throw', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    stream(rig, 20, 5);
    const before = strokesOf(rig).length;
    input.pointer(pointer('move', { x: 500, y: 500, t: 999 }));
    input.pointer(pointer('up', { x: 500, y: 500, t: 1000 }));
    expect(strokesOf(rig).length).toBe(before);
    expect(rig.engine.renderer.wet.active).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a pointer cancel (the browser took the touch) leaves no stroke and the pen works again', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 10, y: 10, t: 0 }));
    input.pointer(pointer('move', { x: 40, y: 10, t: 4 }));
    input.pointer(pointer('cancel', { x: 40, y: 10, t: 6 }));
    expect(rig.engine.renderer.wet.active).toBe(false);
    expect(rig.engine.store.canUndo).toBe(false);
    stream(rig, 12, 4);
    expect(strokesOf(rig)).toHaveLength(1);
    await rig.engine.dispose();
  });

  it('a stroke with a single sample and a lift on the same spot is one dot and one undo step', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 30, y: 30, t: 0 }));
    for (let i = 1; i <= 50; i += 1) {
      input.pointer(pointer('move', { x: 30, y: 30, t: i }));
    }
    input.pointer(pointer('up', { x: 30, y: 30, t: 60 }));
    const items = strokesOf(rig);
    expect(items).toHaveLength(1);
    expect(decodeStrokePoints(items[0]!.props.points).length / 3).toBe(1);
    rig.engine.store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    await rig.engine.dispose();
  });

  it('a touch stroke uses the mouse settings; a pen stroke ignores them', async () => {
    const rig = await penRig();
    await rig.engine.dispatch('pen.set', { mouseThinning: 'constant' });
    stream(rig, 20, 4, { kind: 'touch' });
    stream(rig, 20, 4, { kind: 'pen', id: 5 });
    const [touch, pen] = strokesOf(rig);
    expect(touch!.props.pressureEnabled).toBe(false);
    expect(pen!.props.pressureEnabled).toBe(true);
    await rig.engine.dispose();
  });
});

describe('undo, redo and z-order under random operations', () => {
  it('property: the strokes on the page always match a model of the undo history', async () => {
    const op = fc.constantFrom('draw', 'undo', 'redo', 'cancelled');
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 30 }), async (ops) => {
        const rig = await penRig();
        const store = rig.engine.store;
        const done: string[][] = []; // ids per stroke, the undo stack
        const undone: string[][] = []; // the redo stack
        let n = 0;
        for (const o of ops) {
          if (o === 'draw') {
            stream(rig, 6 + (n % 4) * 3000, 500, { id: 1 });
            // the drawn ids are whatever is new on the page
            const known = new Set(done.flat());
            const fresh = strokesOf(rig)
              .map((s) => s.id as string)
              .filter((id) => !known.has(id));
            done.push(fresh);
            undone.length = 0;
            n += 1;
          } else if (o === 'undo') {
            const had = store.canUndo;
            store.undo();
            expect(had).toBe(done.length > 0);
            if (done.length > 0) undone.push(done.pop()!);
          } else if (o === 'redo') {
            const had = store.canRedo;
            store.redo();
            expect(had).toBe(undone.length > 0);
            if (undone.length > 0) done.push(undone.pop()!);
          } else {
            const e = rig.engine;
            e.input.pointer(pointer('down', { x: 1, y: 1, t: 0 }));
            e.input.pointer(pointer('move', { x: 99, y: 9, t: 5 }));
            await e.dispatch('edit.cancel');
            e.input.pointer(pointer('up', { x: 99, y: 9, t: 8 }));
          }
          const expected = new Set(done.flat());
          const actual = new Set(strokesOf(rig).map((s) => s.id as string));
          expect(actual).toEqual(expected);
          expect(store.canUndo).toBe(done.length > 0);
          expect(store.canRedo).toBe(undone.length > 0);
          // z-order: keys on the page are unique and sorted by drawing order.
          const keys = strokesOf(rig).map((s) => s.index);
          expect(new Set(keys).size).toBe(keys.length);
        }
        noErrors(rig);
        await rig.engine.dispose();
      }),
      { numRuns: 12 },
    );
  });

  it('120 strokes are in drawing order, and a stroke drawn after an undo is above what is left', async () => {
    const rig = await penRig();
    const ids: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      stream(rig, 3, 3, { id: 1 });
      const last = strokesOf(rig).at(-1)!;
      ids.push(last.id as string);
    }
    expect(strokesOf(rig).map((s) => s.id)).toEqual(ids);
    rig.engine.store.undo();
    rig.engine.store.undo();
    stream(rig, 3, 3);
    const after = strokesOf(rig);
    expect(after).toHaveLength(119);
    expect(after.slice(0, 118).map((s) => s.id)).toEqual(ids.slice(0, 118));
    await rig.engine.dispose();
  });

  it('topIndexes: always above the top, ascending, even when existing keys are garbage', () => {
    const garbage = ['', 'a', 'zzz', 'Zz!', 'é', '0', 'a0', 'a1V0000', ' ', 'V0000V0000', '~~~'];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...garbage), { maxLength: 6 }),
        fc.integer({ min: 1, max: 12 }),
        (keys, count) => {
          const store = {
            query: { childrenOf: () => keys.map((index) => ({ index })) },
          } as unknown as Parameters<typeof topIndexes>[0];
          const out = topIndexes(store, 'p' as PageId, count);
          expect(out).toHaveLength(count);
          const top = keys.reduce((m, k) => (k > m ? k : m), '');
          for (let i = 0; i < out.length; i += 1) {
            if (keys.length > 0) expect(out[i]! > top).toBe(true);
            if (i > 0) expect(out[i]! > out[i - 1]!).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('pen settings from a hostile preferences file', () => {
  it('ignores everything invalid and never throws', () => {
    const hostile: unknown[] = [
      null,
      undefined,
      42,
      'bold',
      [],
      [{ widthPreset: 'bold' }],
      { widthPreset: 'constructor' },
      { widthPreset: '__proto__' },
      { widthPreset: ['bold'] },
      { dash: 'toString' },
      { smoothing: 7 },
      { mouseThinning: {} },
      { color: { token: 'ink.nope' } },
      { color: 'red' },
      { color: { hex: 'not a color' } },
      JSON.parse('{"__proto__": {"widthPreset": "bold"}, "constructor": {"prototype": {}}}'),
    ];
    for (const value of hostile) {
      expect(() => decodePenSettings(value)).not.toThrow();
      const store = new InkSettingsStore();
      const before = store.getState();
      expect(() => store.hydrate(value)).not.toThrow();
      expect(store.getState()).toEqual(before);
    }
    expect(({} as Record<string, unknown>)['widthPreset']).toBeUndefined();
  });

  it('keeps the valid fields of a partly valid file', () => {
    const store = new InkSettingsStore();
    store.hydrate({ widthPreset: 'marker', dash: 'nope', smoothing: 'high', extra: 1 });
    expect(store.getState().widthPreset).toBe('marker');
    expect(store.getState().dash).toBe('solid');
    expect(store.getState().smoothing).toBe('high');
  });

  it('set() with an unknown key throws and changes nothing', () => {
    const store = new InkSettingsStore();
    const before = store.getState();
    expect(() => store.set({ nonsense: 1 } as never)).toThrow(TypeError);
    expect(store.getState()).toBe(before);
  });
});

describe('the stroke in progress when the board changes under the pen', () => {
  it('switching page mid-stroke abandons the stroke: nothing lands on either page, the wet layer is empty', async () => {
    const rig = await penRig();
    const first = rig.engine.board.view.currentPageId as PageId;
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 10, y: 10, t: 0 }));
    input.pointer(pointer('move', { x: 60, y: 30, t: 5 }));
    expect(rig.engine.renderer.wet.active).toBe(true);
    rig.engine.board.dispatch({ type: 'page.add', title: 'Page 2' });
    const second = rig.engine.board.view.currentPageId as PageId;
    expect(second).not.toBe(first);
    expect(rig.engine.renderer.wet.active).toBe(false);
    input.pointer(pointer('move', { x: 90, y: 30, t: 9 }));
    input.pointer(pointer('up', { x: 90, y: 30, t: 12 }));
    for (const page of [first, second]) {
      expect(rig.engine.store.query.itemsByPage(page).filter((i) => i.type === 'stroke')).toEqual(
        [],
      );
    }
    // The pen still works on the new page, and the stroke is on that page.
    stream(rig, 8, 4);
    expect(
      rig.engine.store.query.itemsByPage(second).filter((i) => i.type === 'stroke'),
    ).toHaveLength(1);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('a transaction from outside (a remote change) during the stroke does not disturb the stroke', async () => {
    const rig = await penRig();
    const input = rig.engine.input;
    input.pointer(pointer('down', { x: 10, y: 10, t: 0 }));
    input.pointer(pointer('move', { x: 60, y: 30, t: 5 }));
    // An unrelated undoable change (renaming the page) lands in the middle of the stroke.
    rig.engine.board.dispatch({
      type: 'page.rename',
      pageId: rig.engine.board.view.currentPageId as PageId,
      title: 'Renamed',
    });
    input.pointer(pointer('move', { x: 90, y: 30, t: 9 }));
    input.pointer(pointer('up', { x: 90, y: 30, t: 12 }));
    expect(strokesOf(rig)).toHaveLength(1);
    expect(decodeStrokePoints(strokesOf(rig)[0]!.props.points).length / 3).toBe(3);
    // Two undo steps now: the stroke, then the rename. One undo removes only the stroke.
    rig.engine.store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    noErrors(rig);
    await rig.engine.dispose();
  });
});
