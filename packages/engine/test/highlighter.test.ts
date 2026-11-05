import type { DrawContext, PathData, ResolvedFill } from '@dvizh/draw';
import { HIGHLIGHTER_WIDTH, MAX_STROKE_POINTS } from '@dvizh/ink';
import { Camera } from '@dvizh/render';
import { decodeStrokePoints, type PageId, type StrokeItem } from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIGHLIGHTER_TOOL_ID, STROKE_ADD_LABEL } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { key, raw } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

async function highlighterRig(): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate('highlighter');
  return rig;
}

function strokesOf(rig: Rig): StrokeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is StrokeItem => item.type === 'stroke');
}

/** A short drag with a pen that reports changing pressure. */
function drag(rig: Rig, kind: 'pen' | 'mouse', moves = 20): void {
  const input = rig.engine.input;
  input.pointer(raw('down', { kind, x: 100, y: 200, t: 0, pressure: 0.9 }));
  for (let i = 1; i <= moves; i += 1) {
    input.pointer(
      raw('move', {
        kind,
        x: 100 + i * 10,
        y: 200 + Math.sin(i / 3) * 30,
        t: i * 4,
        pressure: i % 2 === 0 ? 0.1 : 0.95,
      }),
    );
  }
  input.pointer(raw('up', { kind, x: 100 + moves * 10, y: 200, t: moves * 4 + 1 }));
}

class Recorder implements DrawContext {
  readonly fills: { path: PathData; fill: ResolvedFill; blend: string }[] = [];
  #blend = 'normal';
  readonly #stack: string[] = [];
  save(): void {
    this.#stack.push(this.#blend);
  }
  restore(): void {
    this.#blend = this.#stack.pop() ?? 'normal';
  }
  transform(): void {}
  clipRect(): void {}
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({ path, fill, blend: this.#blend });
  }
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(mode: 'normal' | 'multiply'): void {
    this.#blend = mode;
  }
  setAlpha(): void {}
}

describe('Highlighter tool', () => {
  it('is registered under the id Appendix C binds to I', async () => {
    const rig = await openEngine();
    expect(rig.engine.tools.has(HIGHLIGHTER_TOOL_ID)).toBe(true);
    expect(rig.engine.commands.shortcutsOf('tool.highlighter')).toEqual(['i']);
    rig.engine.input.keyDown(key('down', 'i'));
    expect(rig.engine.tools.activeId).toBe('highlighter');
    await rig.engine.dispose();
  });

  it('stores a highlighter stroke: constant width, no pressure, solid, the highlight color', async () => {
    const rig = await highlighterRig();
    // Whatever the pen is set to must not leak into the highlighter.
    rig.engine.ink.set({ dash: 'dashed', widthPreset: 'fine', mouseThinning: 'velocity' });
    drag(rig, 'pen');
    const strokes = strokesOf(rig);
    expect(strokes).toHaveLength(1);
    const stroke = strokes[0]!;
    expect(stroke.props.tool).toBe('highlighter');
    expect(stroke.props.pressureEnabled).toBe(false);
    expect(stroke.props.style).toEqual({
      color: { token: 'highlight.yellow' },
      width: HIGHLIGHTER_WIDTH,
      dash: 'solid',
      opacity: 1,
    });
    // The pressure channel is constant even though the pen reported 0.1 to 0.95.
    const flat = decodeStrokePoints(stroke.props.points);
    const pressures = new Set<number>();
    for (let i = 2; i < flat.length; i += 3) pressures.add(flat[i] as number);
    expect([...pressures]).toEqual([0.5]);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('keeps one width for a mouse too, whatever the mouse-thinning preference says', async () => {
    const rig = await highlighterRig();
    rig.engine.ink.set({ mouseThinning: 'velocity' });
    drag(rig, 'mouse');
    const stroke = strokesOf(rig)[0]!;
    expect(stroke.props.pressureEnabled).toBe(false);
    const flat = decodeStrokePoints(stroke.props.points);
    for (let i = 2; i < flat.length; i += 3) expect(flat[i]).toBe(0.5);
    await rig.engine.dispose();
  });

  it('uses the highlighter color setting and follows a change', async () => {
    const rig = await highlighterRig();
    await rig.engine.dispatch('pen.set', { highlighterColor: { token: 'highlight.pink' } });
    drag(rig, 'mouse');
    expect(strokesOf(rig)[0]!.props.style.color).toEqual({ token: 'highlight.pink' });
    // The pen's own color is untouched.
    expect(rig.engine.ink.getState().color).toEqual({ token: 'ink.default' });
    await rig.engine.dispose();
  });

  it('is one undo step, labelled like a pen stroke', async () => {
    const rig = await highlighterRig();
    const labels: string[] = [];
    rig.engine.store.subscribe((batch) => labels.push(batch.label ?? ''));
    drag(rig, 'pen');
    expect(labels).toEqual([STROKE_ADD_LABEL]);
    expect(rig.engine.store.canUndo).toBe(true);
    rig.engine.store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });

  it('asks for a multiplied wet layer while down, and normal again after the stroke ends', async () => {
    const rig = await highlighterRig();
    const wet = rig.engine.renderer.wet;
    expect(wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    const input = rig.engine.input;
    input.pointer(raw('down', { kind: 'pen', x: 100, y: 200, t: 0 }));
    input.pointer(raw('move', { kind: 'pen', x: 140, y: 210, t: 4 }));
    expect(wet.compositing).toEqual({ blend: 'multiply', opacity: 1 });
    input.pointer(raw('up', { kind: 'pen', x: 150, y: 210, t: 8 }));
    expect(wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    expect(wet.active).toBe(false);
    await rig.engine.dispose();
  });

  it('returns the wet layer to normal when the stroke is cancelled', async () => {
    const rig = await highlighterRig();
    const wet = rig.engine.renderer.wet;
    rig.engine.input.pointer(raw('down', { kind: 'pen', x: 100, y: 200, t: 0 }));
    rig.engine.input.pointer(raw('move', { kind: 'pen', x: 140, y: 210, t: 4 }));
    expect(wet.compositing.blend).toBe('multiply');
    rig.engine.cancelInteraction();
    expect(wet.compositing).toEqual({ blend: 'normal', opacity: 1 });
    expect(strokesOf(rig)).toHaveLength(0);
    await rig.engine.dispose();
  });

  it('draws the wet stroke opaque and normal: the layer, not the paint, does the multiplying', async () => {
    const rig = await highlighterRig();
    rig.engine.ink.set({ dash: 'dashed' });
    const input = rig.engine.input;
    input.pointer(raw('down', { kind: 'pen', x: 100, y: 200, t: 0 }));
    for (let i = 1; i <= 80; i += 1) {
      input.pointer(raw('move', { kind: 'pen', x: 100 + i * 6, y: 200 + (i % 7) * 4, t: i * 4 }));
    }
    const dc = new Recorder();
    rig.engine.renderer.wet.paint(dc, new Camera(), 1);
    // One filled outline for the chunk, even though the pen is set to dashed.
    expect(dc.fills).toHaveLength(1);
    expect(dc.fills[0]!.fill.opacity).toBe(1);
    expect(dc.fills[0]!.blend).toBe('normal');
    input.pointer(raw('up', { kind: 'pen', x: 600, y: 200, t: 400 }));
    await rig.engine.dispose();
  });

  it('a pen stroke after a highlighter stroke is drawn on a normal layer with its own style', async () => {
    const rig = await highlighterRig();
    drag(rig, 'pen');
    rig.engine.tools.activate('pen');
    const input = rig.engine.input;
    input.pointer(raw('down', { kind: 'pen', x: 100, y: 300, t: 0 }));
    input.pointer(raw('move', { kind: 'pen', x: 140, y: 310, t: 4 }));
    expect(rig.engine.renderer.wet.compositing.blend).toBe('normal');
    input.pointer(raw('up', { kind: 'pen', x: 150, y: 310, t: 8 }));
    const tools = strokesOf(rig)
      .map((s) => s.props.tool)
      .sort();
    expect(tools).toEqual(['highlighter', 'pen']);
    await rig.engine.dispose();
  });

  it('splits a very long stroke at the point limit like a pen stroke, in one undo step', async () => {
    const rig = await highlighterRig();
    const input = rig.engine.input;
    input.pointer(raw('down', { kind: 'mouse', x: 0, y: 0, t: 0 }));
    const total = MAX_STROKE_POINTS + 200;
    for (let i = 1; i < total; i += 1) {
      input.pointer(raw('move', { kind: 'mouse', x: i * 0.2, y: (i % 50) * 0.3, t: i }));
    }
    input.pointer(raw('up', { kind: 'mouse', x: total * 0.2, y: 0, t: total + 1 }));
    const strokes = strokesOf(rig);
    expect(strokes.length).toBe(2);
    expect(strokes.every((s) => s.props.tool === 'highlighter')).toBe(true);
    rig.engine.store.undo();
    expect(strokesOf(rig)).toHaveLength(0);
    await rig.engine.dispose();
  });
});
