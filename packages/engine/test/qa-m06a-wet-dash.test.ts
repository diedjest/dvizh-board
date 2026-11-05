import type { DrawContext, Mat2D, PathData, ResolvedFill } from '@dvizh/draw';
import { strokePath, type SmoothingLevel } from '@dvizh/ink';
import { decodeStrokePoints, type PageId, type StrokeItem } from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawPointerEvent, RawPointerSample } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';

/**
 * QA round 2: the incremental dash code through the pen tool. The wet frame, made from cached
 * pieces, has to equal what strokePath makes over the same stored points; predictions are never
 * remembered; a settings change in the middle of a stroke does not leave stale pieces.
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
  p: number;
  t: number;
}

function sample(pt: Pt): RawPointerSample {
  return {
    clientX: pt.x,
    clientY: pt.y,
    pressure: pt.p,
    tiltX: 0,
    tiltY: 0,
    timeStamp: pt.t,
  };
}

function pointer(
  type: RawPointerEvent['type'],
  at: Pt,
  coalesced?: readonly Pt[],
  predicted?: readonly Pt[],
): RawPointerEvent {
  return {
    type,
    pointerId: 1,
    pointerType: 'pen',
    isPrimary: true,
    clientX: at.x,
    clientY: at.y,
    button: type === 'move' ? -1 : 0,
    buttons: type === 'up' ? 0 : 1,
    pressure: at.p,
    tiltX: 0,
    tiltY: 0,
    timeStamp: at.t,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...(coalesced === undefined ? {} : { getCoalescedEvents: () => coalesced.map(sample) }),
    ...(predicted === undefined ? {} : { getPredictedEvents: () => predicted.map(sample) }),
  };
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
}

function strokesOf(rig: Rig): StrokeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is StrokeItem => item.type === 'stroke')
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
}

const at = (i: number): Pt => ({
  x: 30 + i * 0.7,
  y: 200 + Math.sin(i / 9) * 50 + Math.cos(i / 4) * 7,
  p: 0.25 + 0.6 * Math.abs(Math.sin(i / 40)),
  t: i * 2,
});

describe('the dashed wet layer through the pen', () => {
  it('a settings change in the middle of a stroke (smoothing) leaves no stale pieces', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.tools.activate('pen');
    await e.dispatch('pen.set', { dash: 'dashed', widthPreset: 'fine', smoothing: 'low' });
    let n = 0;
    e.input.pointer(pointer('down', at(0)));
    const levels: SmoothingLevel[] = ['low', 'high', 'off', 'medium'];
    for (const level of levels) {
      await e.dispatch('pen.set', { smoothing: level });
      for (let m = 0; m < 6; m += 1) {
        const batch: Pt[] = [];
        for (let k = 0; k < 40; k += 1) batch.push(at((n += 1)));
        const last = batch[batch.length - 1] as Pt;
        e.input.pointer(pointer('move', last, batch, [{ ...last, x: last.x + 4, t: last.t + 1 }]));
        e.renderer.wet.paint(new Recorder(), e.camera.camera, n);
      }
    }
    // Lift where the pen was: the last wet frame (medium smoothing) is the committed shape.
    const last = at(n);
    e.input.pointer(pointer('move', last, [last], []));
    const dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, n + 1);
    e.input.pointer(pointer('up', { ...last, t: last.t + 1 }));
    const [stroke] = strokesOf(rig);
    expect(strokesOf(rig)).toHaveLength(1);
    const whole = strokePath(decodeStrokePoints(stroke!.props.points), {
      size: stroke!.props.style.width,
      pressureEnabled: stroke!.props.pressureEnabled,
      smoothing: 'medium',
      dash: 'dashed',
    });
    expect(dc.fills.flatMap((f) => Array.from(f.path.coords))).toEqual(Array.from(whole.coords));
    expect(dc.fills.flatMap((f) => Array.from(f.path.cmds))).toEqual(Array.from(whole.cmds));
    noErrors(rig);
    await e.dispose();
  }, 60_000);

  it('predicted samples never reach a record, however many frames saw them', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.tools.activate('pen');
    await e.dispatch('pen.set', { dash: 'dotted', widthPreset: 'fine' });
    e.input.pointer(pointer('down', at(0)));
    const sent: Pt[] = [at(0)];
    let n = 0;
    for (let m = 0; m < 80; m += 1) {
      const batch: Pt[] = [];
      for (let k = 0; k < 10; k += 1) batch.push(at((n += 1)));
      sent.push(...batch);
      const last = batch[batch.length - 1] as Pt;
      // Predictions far from the real path, different every time.
      const predicted = [1, 2, 3].map((j) => ({
        x: last.x + 500 * j + m,
        y: last.y - 400 * j,
        p: 1,
        t: last.t + j,
      }));
      e.input.pointer(pointer('move', last, batch, predicted));
      e.renderer.wet.paint(new Recorder(), e.camera.camera, m + 1);
    }
    const end = sent[sent.length - 1] as Pt;
    e.input.pointer(pointer('up', { ...end, p: 0, t: end.t + 1 }));
    const strokes = strokesOf(rig);
    const stored = strokes.flatMap((s, k) => {
      const flat = decodeStrokePoints(s.props.points);
      const out: [number, number][] = [];
      for (let i = k === 0 ? 0 : 1; i < flat.length / 3; i += 1) {
        out.push([s.x + flat[i * 3]!, s.y + flat[i * 3 + 1]!]);
      }
      return out;
    });
    expect(stored).toHaveLength(sent.length);
    stored.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(sent[i]!.x, 2);
      expect(y).toBeCloseTo(sent[i]!.y, 2);
    });
    noErrors(rig);
    await e.dispose();
  }, 60_000);

  it('a stroke after a cancelled one does not reuse the old stroke pieces; undo is one step', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.tools.activate('pen');
    await e.dispatch('pen.set', { dash: 'dashed', widthPreset: 'fine' });
    e.input.pointer(pointer('down', at(0)));
    const batch = Array.from({ length: 200 }, (_, i) => at(i + 1));
    e.input.pointer(pointer('move', batch[199]!, batch, []));
    e.renderer.wet.paint(new Recorder(), e.camera.camera, 1);
    await e.dispatch('edit.cancel');
    expect(strokesOf(rig)).toHaveLength(0);
    const far = (i: number): Pt => ({
      x: 600 - i * 0.5,
      y: 100 + i * 0.9,
      p: 0.5,
      t: 9000 + i * 2,
    });
    e.input.pointer(pointer('down', far(0)));
    const second = Array.from({ length: 150 }, (_, i) => far(i + 1));
    e.input.pointer(pointer('move', second[149]!, second, []));
    const dc = new Recorder();
    e.renderer.wet.paint(dc, e.camera.camera, 2);
    e.input.pointer(pointer('up', { ...far(150), t: 20000 }));
    const [stroke] = strokesOf(rig);
    expect(strokesOf(rig)).toHaveLength(1);
    const whole = strokePath(decodeStrokePoints(stroke!.props.points), {
      size: stroke!.props.style.width,
      pressureEnabled: stroke!.props.pressureEnabled,
      smoothing: 'medium',
      dash: 'dashed',
    });
    expect(dc.fills.flatMap((f) => Array.from(f.path.coords))).toEqual(Array.from(whole.coords));
    await e.dispatch('edit.undo');
    expect(strokesOf(rig)).toHaveLength(0);
    noErrors(rig);
    await e.dispose();
  }, 60_000);
});
