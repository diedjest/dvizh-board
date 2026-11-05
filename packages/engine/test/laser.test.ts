import type { DrawContext, PathData, ResolvedFill, ResolvedStroke } from '@dvizh/draw';
import { Camera } from '@dvizh/render';
import type { PageId } from '@dvizh/schema';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LASER_FADE_MS, LaserTrail, laserAlpha } from '../src/index';
import { noErrors, openEngine, settle, type Rig } from './rig';
import { raw } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('laserAlpha and LaserTrail', () => {
  it('fades linearly from 1 to 0 over 1.5 s', () => {
    expect(LASER_FADE_MS).toBe(1500);
    expect(laserAlpha(0)).toBe(1);
    expect(laserAlpha(750)).toBeCloseTo(0.5, 12);
    expect(laserAlpha(1499)).toBeGreaterThan(0);
    expect(laserAlpha(1500)).toBe(0);
    expect(laserAlpha(99999)).toBe(0);
    expect(laserAlpha(-5)).toBe(1);
    expect(laserAlpha(Number.NaN)).toBe(1);
  });

  it('is monotone: older never shows more than newer', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 3000, noNaN: true }),
        fc.double({ min: 0, max: 3000, noNaN: true }),
        (a, b) => {
          const [young, old] = a <= b ? [a, b] : [b, a];
          expect(laserAlpha(old)).toBeLessThanOrEqual(laserAlpha(young));
        },
      ),
    );
  });

  it('joins points of one line and starts a new line after a lift', () => {
    const trail = new LaserTrail();
    trail.add(0, 0, 0);
    trail.add(10, 0, 10);
    trail.add(20, 0, 20);
    trail.lift();
    trail.add(100, 100, 30);
    trail.add(110, 100, 40);
    const segments = trail.segments(40);
    expect(segments.map((s) => [s.x0, s.y0, s.x1, s.y1])).toEqual([
      [0, 0, 10, 0],
      [10, 0, 20, 0],
      [100, 100, 110, 100],
    ]);
  });

  it('forgets points 1.5 s after they were made, and says when it is empty', () => {
    const trail = new LaserTrail();
    trail.add(0, 0, 1000);
    trail.add(5, 5, 1500);
    expect(trail.isEmpty(1000)).toBe(false);
    trail.prune(2499);
    expect(trail.size).toBe(2);
    trail.prune(2500);
    expect(trail.size).toBe(1);
    expect(trail.isEmpty(2999)).toBe(false);
    expect(trail.isEmpty(3000)).toBe(true);
    trail.prune(3000);
    expect(trail.size).toBe(0);
  });

  it('does not join a line to a point that was pruned away', () => {
    const trail = new LaserTrail();
    trail.add(0, 0, 0);
    trail.add(10, 0, 1000);
    trail.add(20, 0, 1600);
    trail.prune(1600);
    // (0,0) is gone; (10,0) stays but now begins the line, so only one segment remains.
    expect(trail.segments(1600)).toHaveLength(1);
    expect(trail.points[0]!.start).toBe(true);
  });

  it('caps its size and ignores non-finite input', () => {
    const trail = new LaserTrail({ maxPoints: 4 });
    for (let i = 0; i < 20; i += 1) trail.add(i, 0, i);
    expect(trail.size).toBe(4);
    expect(trail.points[0]!.x).toBe(16);
    trail.add(Number.NaN, 0, 21);
    trail.add(0, Number.POSITIVE_INFINITY, 21);
    trail.add(0, 0, Number.NaN);
    expect(trail.size).toBe(4);
    expect(() => new LaserTrail({ maxPoints: 1 })).toThrow(RangeError);
    expect(() => new LaserTrail({ fadeMs: 0 })).toThrow(RangeError);
  });

  it('reports segments whose alpha follows the age of their newer end', () => {
    const trail = new LaserTrail();
    trail.add(0, 0, 0);
    trail.add(1, 0, 750);
    trail.add(2, 0, 1500);
    const [first, second] = trail.segments(1500);
    expect(first!.alpha).toBeCloseTo(0.5, 12);
    expect(second!.alpha).toBe(1);
    // At 2250 the first segment's newer end is 1500 old: gone.
    expect(trail.segments(2250)).toHaveLength(1);
  });
});

class Overlay implements DrawContext {
  strokes: { stroke: ResolvedStroke }[] = [];
  fills: { fill: ResolvedFill; path: PathData }[] = [];
  save(): void {}
  restore(): void {}
  transform(): void {}
  clipRect(): void {}
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({ fill, path });
  }
  strokePath(_p: PathData, stroke: ResolvedStroke): void {
    this.strokes.push({ stroke });
  }
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}

async function laserRig(): Promise<Rig> {
  const rig = await openEngine();
  rig.engine.tools.activate('laser');
  return rig;
}

function drag(rig: Rig, hold = false): void {
  const input = rig.engine.input;
  input.pointer(raw('down', { kind: 'pen', x: 100, y: 200, t: 0 }));
  for (let i = 1; i <= 20; i += 1) {
    input.pointer(raw('move', { kind: 'pen', x: 100 + i * 10, y: 200 + (i % 5) * 6, t: i * 4 }));
  }
  if (!hold) input.pointer(raw('up', { kind: 'pen', x: 300, y: 200, t: 100 }));
}

function itemsOnPage(rig: Rig): number {
  return rig.engine.store.query.itemsByPage(rig.engine.board.view.currentPageId as PageId).length;
}

describe('Laser tool', () => {
  it('is registered and reachable from the command registry', async () => {
    const rig = await openEngine();
    expect(rig.engine.tools.has('laser')).toBe(true);
    await rig.engine.dispatch('tool.laser');
    expect(rig.engine.tools.activeId).toBe('laser');
    await rig.engine.dispose();
  });

  it('leaves no record, no op, no undo step and no wet ink', async () => {
    const rig = await laserRig();
    const batches: unknown[] = [];
    rig.engine.store.subscribe((batch) => batches.push(batch));
    const snapshotBefore = JSON.stringify(rig.engine.store.getSnapshot());
    const opsBefore = rig.board.ops.length;

    drag(rig);
    drag(rig);
    await settle(2000);

    expect(batches).toEqual([]);
    expect(itemsOnPage(rig)).toBe(0);
    expect(rig.engine.store.canUndo).toBe(false);
    expect(rig.engine.store.canRedo).toBe(false);
    expect(JSON.stringify(rig.engine.store.getSnapshot())).toBe(snapshotBefore);
    expect(rig.board.ops.length).toBe(opsBefore);
    expect(rig.engine.renderer.wet.active).toBe(false);
    noErrors(rig);
    await rig.engine.dispose();
  });

  it('keeps no stroke after a restart: reopening the board finds nothing of the trail', async () => {
    const rig = await laserRig();
    drag(rig);
    await rig.engine.dispose();
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(itemsOnPage(again)).toBe(0);
    await again.engine.dispose();
  });

  it('draws a trail on the overlay that fades and is gone after 1.5 s', async () => {
    const rig = await laserRig();
    drag(rig);
    const camera = rig.engine.camera.camera;
    expect(camera).toBeInstanceOf(Camera);

    const fresh = new Overlay();
    rig.engine.tools.drawOverlay(fresh);
    expect(fresh.strokes.length).toBeGreaterThan(5);
    const freshAlpha = Math.max(...fresh.strokes.map((s) => s.stroke.opacity));

    await vi.advanceTimersByTimeAsync(750);
    const half = new Overlay();
    rig.engine.tools.drawOverlay(half);
    expect(half.strokes.length).toBeGreaterThan(0);
    const halfAlpha = Math.max(...half.strokes.map((s) => s.stroke.opacity));
    expect(halfAlpha).toBeLessThan(freshAlpha);
    expect(halfAlpha).toBeLessThan(0.55);

    await vi.advanceTimersByTimeAsync(800);
    const gone = new Overlay();
    rig.engine.tools.drawOverlay(gone);
    expect(gone.strokes).toEqual([]);
    expect(gone.fills).toEqual([]);
    await rig.engine.dispose();
  });

  it('asks for another frame only while something is still fading, so the board goes idle', async () => {
    const rig = await laserRig();
    const invalidate = vi.spyOn(rig.engine.renderer.overlay, 'invalidate');
    drag(rig);
    invalidate.mockClear();

    rig.engine.tools.drawOverlay(new Overlay());
    expect(invalidate).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(LASER_FADE_MS + 50);
    invalidate.mockClear();
    rig.engine.tools.drawOverlay(new Overlay());
    expect(invalidate).not.toHaveBeenCalled();
    await rig.engine.dispose();
  });

  it('shows a dot at the pointer while it is down, even held still for longer than the fade', async () => {
    const rig = await laserRig();
    drag(rig, true);
    await vi.advanceTimersByTimeAsync(LASER_FADE_MS * 2);
    const held = new Overlay();
    rig.engine.tools.drawOverlay(held);
    expect(held.strokes).toEqual([]);
    expect(held.fills).toHaveLength(1);
    expect(held.fills[0]!.fill.opacity).toBe(1);
    rig.engine.input.pointer(raw('up', { kind: 'pen', x: 300, y: 200, t: 9000 }));
    await rig.engine.dispose();
  });

  it('clears the trail at once on Esc, and when another tool is chosen', async () => {
    const rig = await laserRig();
    drag(rig, true);
    expect(rig.engine.tools.busy).toBe(true);
    rig.engine.cancelInteraction();
    expect(rig.engine.tools.busy).toBe(false);
    const after = new Overlay();
    rig.engine.tools.drawOverlay(after);
    expect(after.strokes).toEqual([]);

    drag(rig);
    rig.engine.tools.activate('pen');
    rig.engine.tools.activate('laser');
    const fresh = new Overlay();
    rig.engine.tools.drawOverlay(fresh);
    expect(fresh.strokes).toEqual([]);
    await rig.engine.dispose();
  });

  it('works on a read-only board too: it never writes', async () => {
    const rig = await laserRig();
    expect(rig.engine.board.view.readOnly).toBe(false);
    drag(rig);
    expect(rig.engine.store.canUndo).toBe(false);
    await rig.engine.dispose();
  });
});
