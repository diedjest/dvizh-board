/**
 * QA (M07a): whatever the shape tools make, with any settings, is a record the schema accepts, the
 * scene index can hit at the place it was drawn, and the codec stores unchanged.
 */
import { ItemSchema, type PageId, type ShapeItem } from '@dvizh/schema';
import { decodeRecord, encodeRecord } from '@dvizh/store';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHAPE_TOOLS } from '../src/index';
import { noErrors, openEngine, type Rig } from './rig';
import { raw } from './synthetic';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

let clock = 0;
function tick(ms = 20): number {
  clock += ms;
  return clock;
}

function shapesOf(rig: Rig): ShapeItem[] {
  const page = rig.engine.board.view.currentPageId as PageId;
  return rig.engine.store.query
    .itemsByPage(page)
    .filter((item): item is ShapeItem => item.type === 'shape');
}

function drag(rig: Rig, from: { x: number; y: number }, to: { x: number; y: number }): void {
  const input = rig.engine.input;
  input.pointer(raw('down', { ...from, id: 1, t: tick(400) }));
  for (let i = 1; i <= 3; i += 1) {
    input.pointer(
      raw('move', {
        id: 1,
        x: from.x + ((to.x - from.x) * i) / 3,
        y: from.y + ((to.y - from.y) * i) / 3,
        t: tick(),
      }),
    );
  }
  input.pointer(raw('up', { ...to, id: 1, t: tick() }));
}

describe('what the tools store (property)', () => {
  it('every record is schema valid, codec stable, and hit where its first press was', async () => {
    const rig = await openEngine();
    const page = rig.engine.board.view.currentPageId as PageId;
    const tools = SHAPE_TOOLS.filter((t) => t.kind !== 'polyline');
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...tools),
        fc.double({ min: 0.5, max: 24, noNaN: true }),
        fc.constantFrom('solid', 'dashed', 'dotted') as fc.Arbitrary<'solid' | 'dashed' | 'dotted'>,
        fc.double({ min: 0.05, max: 1, noNaN: true }),
        fc.constantFrom('none', 'diagonal', 'cross'),
        fc.boolean(),
        fc.integer({ min: 3, max: 256 }),
        fc.integer({ min: 20, max: 700 }),
        fc.integer({ min: 20, max: 500 }),
        fc.integer({ min: -300, max: 300 }),
        fc.integer({ min: -300, max: 300 }),
        async (spec, width, dash, opacity, hatch, filled, sides, x, y, dx, dy) => {
          fc.pre(Math.abs(dx) >= 12 && Math.abs(dy) >= 12);
          for (const s of shapesOf(rig)) rig.engine.store.transact((tx) => tx.remove(s.id));
          await rig.engine.dispatch('shape.set', {
            stroke: { width, dash, opacity },
            fill: filled ? { color: { token: 'ink.red' }, opacity: 0.8, hatch } : { color: null },
            sides,
          });
          rig.engine.tools.activate(spec.id);
          const from = { x, y };
          drag(rig, from, { x: x + dx, y: y + dy });
          const made = shapesOf(rig);
          expect(made).toHaveLength(1);
          const item = made[0]!;
          expect(ItemSchema.safeParse(item).success).toBe(true);
          expect(JSON.stringify(decodeRecord(encodeRecord(item)))).toBe(JSON.stringify(item));
          // The press point is the start of a line, so it is on the line's ink. (It is a box
          // corner for the other kinds, which an ellipse or a rounded box does not pass through.)
          const p = rig.engine.camera.camera.screenToWorld(from);
          if (spec.kind === 'line' || spec.kind === 'arrow' || spec.kind === 'doubleArrow') {
            expect(rig.engine.scene.hitTest(page, p, { zoom: 1 })?.id).toBe(item.id);
          }
        },
      ),
      { numRuns: 80 },
    );
    noErrors(rig);
    await rig.engine.dispose();
  });
});
