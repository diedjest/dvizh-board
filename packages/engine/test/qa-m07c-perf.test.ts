/** QA M07c: the selection description is recomputed on every document change; keep it cheap. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemId } from '@dvizh/schema';
import { openEngine } from './rig';
import { addRect } from './selection-rig';

const realNow = performance.now.bind(performance);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('selectionInfo cost', () => {
  it('2000 selected items: one description after a document change stays well under a frame', async () => {
    const rig = await openEngine();
    rig.engine.tools.activate('select');
    const ids: ItemId[] = [];
    for (let i = 0; i < 2000; i += 1)
      ids.push(addRect(rig, (i % 50) * 30, Math.floor(i / 50) * 30, 20, 20).id);
    rig.engine.session.setSelection(ids);
    const times: number[] = [];
    for (let k = 0; k < 20; k += 1) {
      rig.engine.store.transact((tx) => tx.update(ids[k] as ItemId, { x: k }), {
        origin: 'system',
      });
      await vi.advanceTimersByTimeAsync(5);
      const start = realNow();
      rig.engine.selectionInfo();
      times.push(realNow() - start);
    }
    times.sort((a, b) => a - b);
    console.log('selectionInfo median ms', times[10], 'max', times[19]);
    expect(times[10]!).toBeLessThan(16);
  });
});
