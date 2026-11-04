import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { key, raw, wheel } from './synthetic';
import { newLog, noErrors, openEngine, recordingTool, type Log } from './rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

/** An engine with a recording tool as the active tool. */
async function withRecorder(eraserOverride = false) {
  const rig = await openEngine();
  const log = newLog();
  rig.engine.tools.register('rec', recordingTool(log, 'rec', eraserOverride));
  rig.engine.tools.activate('rec');
  log.entries.length = 0;
  return { ...rig, log };
}

describe('InputPipeline: pointer events reach the active tool', () => {
  it('delivers a mouse stroke as down, moves, up with world coordinates under the camera', async () => {
    const { engine, log } = await withRecorder();
    engine.camera.set(engine.camera.camera.with({ x: 100, y: 50, zoom: 2 }));
    engine.input.pointer(raw('down', { x: 20, y: 30, t: 0 }));
    engine.input.pointer(raw('move', { x: 40, y: 30, t: 16 }));
    engine.input.pointer(raw('up', { x: 40, y: 30, t: 32 }));
    expect(log.entries).toEqual([
      'rec.down',
      'rec.drawing.enter',
      'rec.drawing.move',
      'rec.drawing.up',
      'rec.drawing.exit',
    ]);
    // screen (20, 30) at zoom 2 with the camera origin at (100, 50) is world (110, 65).
    expect(log.pointers[0]?.world).toEqual({ x: 110, y: 65 });
    expect(log.pointers[0]?.screen).toEqual({ x: 20, y: 30 });
    await engine.dispose();
  });

  it('hands the tool every coalesced sample of a fast stroke', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { x: 0, y: 0, t: 0 }));
    // 200 samples in 40 events: the browser coalesced 5 per event.
    let n = 0;
    for (let i = 0; i < 40; i += 1) {
      const coalesced: [number, number, number][] = [];
      for (let j = 0; j < 5; j += 1) {
        n += 1;
        coalesced.push([n, n * 2, n * 3]);
      }
      const last = coalesced[4]!;
      engine.input.pointer(raw('move', { x: last[0], y: last[1], t: last[2], coalesced }));
    }
    const moves = log.pointers.filter((e) => e.type === 'move');
    expect(moves).toHaveLength(40);
    const received = moves.flatMap((e) => e.samples.map((s) => s.screen.x));
    expect(received).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    await engine.dispose();
  });

  it('keeps predicted samples separate from real ones', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { kind: 'pen', x: 0, y: 0, t: 0 }));
    engine.input.pointer(
      raw('move', {
        kind: 'pen',
        x: 10,
        y: 10,
        t: 16,
        predicted: [
          [12, 12, 24],
          [14, 14, 32],
        ],
      }),
    );
    const move = log.pointers.find((e) => e.type === 'move')!;
    expect(move.samples.map((s) => s.screen.x)).toEqual([10]);
    expect(move.predicted.map((s) => s.screen.x)).toEqual([12, 14]);
    await engine.dispose();
  });

  it('reports a double click once, after the second release', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { x: 5, y: 5, t: 0 }));
    engine.input.pointer(raw('up', { x: 5, y: 5, t: 30 }));
    engine.input.pointer(raw('down', { x: 6, y: 5, t: 150 }));
    engine.input.pointer(raw('up', { x: 6, y: 5, t: 180 }));
    expect(log.entries.filter((e) => e === 'rec.dblclick')).toHaveLength(1);
    await engine.dispose();
  });

  it('the pen eraser end replaces a tool that allows it, for that stroke only', async () => {
    const { engine, log } = await withRecorder(true);
    const eraserLog: Log = newLog();
    engine.tools.register('eraser', recordingTool(eraserLog, 'eraser'));
    engine.input.pointer(raw('down', { kind: 'pen', button: 5, buttons: 32, t: 0 }));
    expect(engine.tools.activeId).toBe('eraser');
    engine.input.pointer(raw('move', { kind: 'pen', buttons: 1, x: 5, y: 5, t: 16 }));
    engine.input.pointer(raw('up', { kind: 'pen', buttons: 0, x: 5, y: 5, t: 32 }));
    expect(engine.tools.activeId).toBe('rec');
    expect(eraserLog.entries).toContain('eraser.drawing.move');
    expect(log.entries).toEqual([]);
    engine.input.pointer(raw('down', { kind: 'pen', t: 3000 }));
    expect(engine.tools.activeId).toBe('rec');
    await engine.dispose();
  });
});

describe('InputPipeline: palm rejection', () => {
  it('ignores touch contacts while a pen is down', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { kind: 'pen', id: 1, x: 10, y: 10, t: 0 }));
    log.entries.length = 0;
    engine.input.pointer(raw('down', { kind: 'touch', id: 7, x: 200, y: 200, t: 5 }));
    engine.input.pointer(raw('move', { kind: 'touch', id: 7, x: 210, y: 205, t: 10 }));
    engine.input.pointer(raw('down', { kind: 'touch', id: 8, x: 260, y: 200, t: 12 }));
    engine.input.pointer(raw('move', { kind: 'touch', id: 8, x: 270, y: 210, t: 14 }));
    engine.input.pointer(raw('up', { kind: 'touch', id: 7, x: 210, y: 205, t: 20 }));
    engine.input.pointer(raw('up', { kind: 'touch', id: 8, x: 270, y: 210, t: 22 }));
    // Neither the tool nor the camera saw any of it, not even as a two-finger gesture.
    expect(log.entries).toEqual([]);
    expect(engine.camera.camera.x).toBe(0);
    expect(engine.camera.camera.zoom).toBe(1);
    expect(engine.gestures.active).toBe(false);
    // The pen stroke itself is unaffected.
    engine.input.pointer(raw('move', { kind: 'pen', id: 1, x: 20, y: 20, t: 30 }));
    expect(log.entries).toEqual(['rec.drawing.move']);
    await engine.dispose();
  });

  it('does not let a palm that landed during the stroke start one after the pen lifts', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { kind: 'pen', id: 1, t: 0 }));
    engine.input.pointer(raw('down', { kind: 'touch', id: 7, t: 5 }));
    engine.input.pointer(raw('up', { kind: 'pen', id: 1, t: 10 }));
    engine.input.pointer(raw('leave', { kind: 'pen', id: 1, t: 11 }));
    log.entries.length = 0;
    engine.input.pointer(raw('move', { kind: 'touch', id: 7, x: 5, y: 5, t: 20 }));
    engine.input.pointer(raw('up', { kind: 'touch', id: 7, t: 30 }));
    expect(log.entries).toEqual([]);
    // After the pen has left and the palm has lifted, a finger works again.
    engine.input.pointer(raw('down', { kind: 'touch', id: 9, t: 100 }));
    expect(log.entries).toContain('rec.down');
    await engine.dispose();
  });

  it('cancels a finger stroke that is under way when the pen comes into range', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { kind: 'touch', id: 7, t: 0 }));
    expect(engine.tools.busy).toBe(true);
    engine.input.pointer(raw('move', { kind: 'pen', id: 1, x: 50, y: 50, buttons: 0, t: 10 }));
    expect(engine.tools.busy).toBe(false);
    expect(log.entries).toContain('rec.drawing.cancel');
    await engine.dispose();
  });

  it('mouse events are never rejected', async () => {
    const { engine, log } = await withRecorder();
    // The pen hovers in range; a mouse press still starts a stroke.
    engine.input.pointer(raw('move', { kind: 'pen', id: 1, buttons: 0, t: 0 }));
    log.entries.length = 0;
    engine.input.pointer(raw('down', { kind: 'mouse', id: 3, t: 5 }));
    expect(log.entries).toEqual(['rec.down', 'rec.drawing.enter']);
    await engine.dispose();
  });
});

describe('InputPipeline: navigation gestures', () => {
  it('the wheel pans', async () => {
    const { engine, log } = await withRecorder();
    engine.input.wheel(wheel({ deltaY: 120, clientX: 50, clientY: 50 }));
    expect(engine.camera.camera.y).toBe(120);
    engine.input.wheel(wheel({ deltaX: -30 }));
    expect(engine.camera.camera.x).toBe(-30);
    expect(log.entries).toEqual([]);
    await engine.dispose();
  });

  it('Ctrl+wheel zooms about the pointer and keeps the world point under it', async () => {
    const { engine } = await withRecorder();
    const before = engine.camera.camera.screenToWorld({ x: 300, y: 200 });
    engine.input.wheel(wheel({ deltaY: -100, clientX: 300, clientY: 200, ctrlKey: true }));
    expect(engine.camera.camera.zoom).toBeGreaterThan(1);
    const after = engine.camera.camera.screenToWorld({ x: 300, y: 200 });
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    await engine.dispose();
  });

  it('Space-drag pans with any tool, and the tool never sees the drag', async () => {
    const { engine, log } = await withRecorder();
    expect(engine.input.keyDown(key('down', ' '))).toBe(true);
    expect(engine.input.cursor).toBe('grab');
    engine.input.pointer(raw('down', { x: 100, y: 100, t: 0 }));
    expect(engine.input.cursor).toBe('grabbing');
    engine.input.pointer(raw('move', { x: 130, y: 90, t: 16 }));
    engine.input.pointer(raw('up', { x: 130, y: 90, t: 32 }));
    expect(engine.input.keyUp(key('up', ' '))).toBe(true);
    expect(engine.camera.camera.x).toBe(-30);
    expect(engine.camera.camera.y).toBe(10);
    expect(log.entries).toEqual([]);
    expect(engine.input.cursor).toBe('default');
    // Space is not a key for the tool, either.
    expect(log.keys).toEqual([]);
    await engine.dispose();
  });

  it('middle-drag pans with any tool', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { button: 1, buttons: 4, x: 0, y: 0, t: 0 }));
    engine.input.pointer(raw('move', { buttons: 4, x: 25, y: 25, t: 16 }));
    engine.input.pointer(raw('up', { button: 1, buttons: 0, x: 25, y: 25, t: 32 }));
    expect(engine.camera.camera.x).toBe(-25);
    expect(log.entries).toEqual([]);
    await engine.dispose();
  });

  it('the Hand tool pans with a plain drag, and shows a grab cursor', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    expect(e.input.cursor).toBe('grab');
    e.input.pointer(raw('down', { x: 100, y: 100, t: 0 }));
    expect(e.input.cursor).toBe('grabbing');
    e.input.pointer(raw('move', { x: 110, y: 130, t: 16 }));
    e.input.pointer(raw('move', { x: 120, y: 130, t: 32 }));
    e.input.pointer(raw('up', { x: 120, y: 130, t: 48 }));
    expect(e.camera.camera.x).toBe(-20);
    expect(e.camera.camera.y).toBe(-30);
    expect(e.tools.busy).toBe(false);
    expect(e.input.cursor).toBe('grab');
    // A right-button drag is not a pan.
    e.input.pointer(raw('down', { button: 2, buttons: 2, x: 0, y: 0, t: 100 }));
    expect(e.tools.busy).toBe(false);
    noErrors(rig);
    await e.dispose();
  });

  it('two fingers pan and zoom together, taking over from a tool the first finger had started', async () => {
    const { engine, log } = await withRecorder();
    engine.input.pointer(raw('down', { kind: 'touch', id: 1, x: 100, y: 100, t: 0 }));
    expect(engine.tools.busy).toBe(true);
    engine.input.pointer(raw('down', { kind: 'touch', id: 2, x: 200, y: 100, t: 10 }));
    // The first finger's stroke was cancelled.
    expect(engine.tools.busy).toBe(false);
    expect(log.entries).toContain('rec.drawing.cancel');
    log.entries.length = 0;

    engine.input.pointer(raw('move', { kind: 'touch', id: 2, x: 300, y: 100, t: 20 }));
    expect(engine.camera.camera.zoom).toBeGreaterThan(1.5);
    const zoomed = engine.camera.camera.zoom;
    // Pan: both fingers move 40 px right.
    engine.input.pointer(raw('move', { kind: 'touch', id: 1, x: 140, y: 100, t: 30 }));
    engine.input.pointer(raw('move', { kind: 'touch', id: 2, x: 340, y: 100, t: 31 }));
    expect(engine.camera.camera.zoom).toBeCloseTo(zoomed, 6);
    engine.input.pointer(raw('up', { kind: 'touch', id: 1, x: 140, y: 100, t: 40 }));
    engine.input.pointer(raw('up', { kind: 'touch', id: 2, x: 340, y: 100, t: 41 }));
    // None of it reached the tool.
    expect(log.entries).toEqual([]);
    await engine.dispose();
  });

  it('a single finger drives the Hand tool', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('down', { kind: 'touch', id: 1, x: 100, y: 100, t: 0 }));
    e.input.pointer(raw('move', { kind: 'touch', id: 1, x: 150, y: 120, t: 16 }));
    e.input.pointer(raw('up', { kind: 'touch', id: 1, x: 150, y: 120, t: 32 }));
    expect(e.camera.camera.x).toBe(-50);
    expect(e.camera.camera.y).toBe(-20);
    await e.dispose();
  });
});

describe('InputPipeline: robustness', () => {
  it('keeps working after a tool handler throws, and reports it', async () => {
    const { engine, errors } = await (async () => {
      const rig = await openEngine();
      return { engine: rig.engine, errors: rig.errors };
    })();
    const { Tool } = await import('../src/index');
    class Boom extends Tool {
      readonly id = 'boom';
      override onPointerDown(): void {
        throw new Error('tool exploded');
      }
    }
    engine.tools.register('boom', (c) => new Boom(c));
    engine.tools.activate('boom');
    engine.input.pointer(raw('down', { t: 0 }));
    expect(errors.map((e) => [e.site, (e.error as Error).message])).toEqual([
      ['tool', 'tool exploded'],
    ]);
    await engine.dispatch('tool.hand');
    expect(engine.tools.activeId).toBe('hand');
    await engine.dispose();
  });

  it('survives garbage coordinates from a misbehaving device', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('down', { x: Number.NaN, y: Number.POSITIVE_INFINITY, t: 0 }));
    e.input.pointer(raw('move', { x: Number.NEGATIVE_INFINITY, y: Number.NaN, t: 1 }));
    e.input.wheel(wheel({ deltaY: Number.NaN, deltaX: Number.POSITIVE_INFINITY }));
    e.input.wheel(wheel({ deltaY: Number.NaN, ctrlKey: true }));
    expect(Number.isFinite(e.camera.camera.x)).toBe(true);
    expect(Number.isFinite(e.camera.camera.y)).toBe(true);
    expect(Number.isFinite(e.camera.camera.zoom)).toBe(true);
    noErrors(rig);
    await e.dispose();
  });

  it('blur forgets a held Space', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.input.keyDown(key('down', ' '));
    expect(e.gestures.spaceHeld).toBe(true);
    e.input.blur();
    expect(e.gestures.spaceHeld).toBe(false);
    await e.dispose();
  });

  it('runs shortcuts from the physical key on a Russian layout (K-M05a-1)', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.tools.activate('hand');
    // V (select) is the Russian letter м on the same physical key.
    expect(e.input.keyDown(key('down', 'м', { code: 'KeyV' }))).toBe(true);
    expect(e.tools.activeId).toBe('select');
    // H (hand) is р.
    expect(e.input.keyDown(key('down', 'р', { code: 'KeyH' }))).toBe(true);
    expect(e.tools.activeId).toBe('hand');
    // A letter with no shortcut on that physical key is not handled.
    expect(e.input.keyDown(key('down', 'й', { code: 'KeyQ' }))).toBe(false);
    await e.dispose();
  });

  it('passes keys that are neither gestures nor shortcuts to the active tool', async () => {
    const { engine, log } = await withRecorder();
    expect(engine.input.keyDown(key('down', 'Shift', { shiftKey: true }))).toBe(false);
    expect(engine.input.keyDown(key('down', 'q'))).toBe(false);
    expect(log.keys.map((k) => k.key)).toEqual(['Shift', 'q']);
    await engine.dispose();
  });
});
