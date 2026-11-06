/**
 * A model-free fuzz of the selection tools (M07b): any sequence of clicks, drags, Esc, tool
 * switches, deletes, locks, undo and redo leaves the engine consistent. Whatever happened, every
 * user change is exactly undoable, an open drag never leaks a store mark, and the selection only
 * names items that exist.
 */
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openEngine } from './rig';
import { Mouse, addRect, addStroke, pressDelete, pressEscape } from './selection-rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

type Op =
  | { op: 'click'; at: { x: number; y: number }; shift: boolean }
  | {
      op: 'drag';
      at: { x: number; y: number };
      x2: number;
      y2: number;
      shift: boolean;
      esc: boolean;
    }
  | { op: 'escape' }
  | { op: 'delete' }
  | { op: 'lock' }
  | { op: 'unlock' }
  | { op: 'tool'; id: 'select' | 'lasso' | 'pen' | 'hand' }
  | { op: 'undo' }
  | { op: 'redo' };

const coord = fc.integer({ min: -50, max: 750 });
// Places on the fixtures' edges, so most presses hit something.
const ON_ITEMS = [
  [100, 140],
  [160, 100],
  [220, 120],
  [160, 180],
  [350, 120],
  [450, 170],
  [500, 430],
  [250, 400],
  [330, 440],
  [400, 330],
] as const;
const startArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...ON_ITEMS).map(([x, y]) => ({ x, y })) },
  { weight: 1, arbitrary: fc.record({ x: coord, y: coord }) },
);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      op: fc.constant('click' as const),
      at: startArb,
      shift: fc.boolean(),
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({
      op: fc.constant('drag' as const),
      at: startArb,
      x2: coord,
      y2: coord,
      shift: fc.boolean(),
      esc: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ op: 'escape' as const }) },
  { weight: 2, arbitrary: fc.constant({ op: 'delete' as const }) },
  { weight: 1, arbitrary: fc.constant({ op: 'lock' as const }) },
  { weight: 1, arbitrary: fc.constant({ op: 'unlock' as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      op: fc.constant('tool' as const),
      id: fc.constantFrom('select' as const, 'lasso' as const, 'pen' as const, 'hand' as const),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ op: 'undo' as const }) },
  { weight: 1, arbitrary: fc.constant({ op: 'redo' as const }) },
);

function recordsOf(snapshot: { records: readonly unknown[] }): string {
  return JSON.stringify(snapshot.records, (_k, v: unknown) =>
    v instanceof Uint8Array ? Array.from(v) : v,
  );
}

const stats = { runs: 0, withHistory: 0 };

describe('selection fuzz', () => {
  it('keeps the document undoable to its start state and the selection valid (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 24 }), async (ops) => {
        const rig = await openEngine();
        addRect(rig, 100, 100, 120, 80);
        addRect(rig, 350, 120, 100, 100, { rotation: 0.6 });
        addRect(rig, 500, 400, 90, 60, { locked: true });
        addStroke(
          rig,
          250,
          400,
          [
            [0, 0],
            [60, 40],
            [120, 10],
            [150, 90],
          ],
          { rotation: -0.4 },
        );
        const start = recordsOf(rig.engine.store.getSnapshot());
        const mouse = new Mouse(rig);

        for (const op of ops) {
          switch (op.op) {
            case 'click':
              mouse.click(op.at, { shift: op.shift });
              break;
            case 'drag':
              if (op.esc) {
                mouse.down(op.at, { shift: op.shift });
                mouse.glide({ x: op.x2, y: op.y2 }, 3, { shift: op.shift });
                pressEscape(rig);
                mouse.up({ x: op.x2, y: op.y2 });
              } else {
                mouse.drag(op.at, { x: op.x2, y: op.y2 }, { shift: op.shift });
              }
              break;
            case 'escape':
              pressEscape(rig);
              break;
            case 'delete':
              pressDelete(rig);
              break;
            case 'lock':
              await rig.engine.dispatch('selection.lock');
              break;
            case 'unlock':
              await rig.engine.dispatch('selection.unlock');
              break;
            case 'tool':
              await rig.engine.dispatch(`tool.${op.id}`);
              break;
            case 'undo':
              await rig.engine.dispatch('edit.undo');
              break;
            case 'redo':
              await rig.engine.dispatch('edit.redo');
              break;
          }
          expect(rig.engine.tools.busy).toBe(false);
          for (const id of rig.engine.session.getState().selection) {
            expect(rig.engine.store.get(id)).toBeDefined();
          }
          expect(rig.errors.map((e) => String(e.error))).toEqual([]);
        }

        if (rig.engine.store.canUndo) stats.withHistory += 1;
        stats.runs += 1;

        // No mark leaked: undo works, and walking back all the way restores the start exactly.
        let guard = 0;
        while (rig.engine.store.canUndo && guard++ < 500) rig.engine.store.undo();
        expect(recordsOf(rig.engine.store.getSnapshot())).toBe(start);
        await rig.engine.dispose();
      }),
      { numRuns: 150 },
    );
    // The fuzz must really edit: a good share of the runs leave something to undo.
    expect(stats.withHistory).toBeGreaterThan(stats.runs / 5);
  });
});
