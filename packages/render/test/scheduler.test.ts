import { describe, expect, it } from 'vitest';
import { FRAME_PHASES, FrameScheduler, type SchedulerErrorSite } from '../src/index';
import { ManualHost } from './fakes';

function make(options: ConstructorParameters<typeof FrameScheduler>[0] = {}) {
  const host = new ManualHost();
  const errors: [unknown, SchedulerErrorSite][] = [];
  const scheduler = new FrameScheduler({
    host,
    onError: (error, site) => errors.push([error, site]),
    ...options,
  });
  return { host, scheduler, errors };
}

describe('FrameScheduler idle behaviour', () => {
  it('arms nothing until work is requested', () => {
    const { host, scheduler } = make();
    scheduler.on('draw', () => undefined);
    scheduler.keepAlive(() => false);
    expect(host.requests).toBe(0);
    expect(scheduler.armed).toBe(false);
    expect(host.flush()).toBe(false);
    expect(scheduler.frameCount).toBe(0);
  });

  it('runs exactly one frame for any number of requests before it', () => {
    const { host, scheduler } = make();
    let draws = 0;
    scheduler.on('draw', () => (draws += 1));
    for (let i = 0; i < 50; i += 1) scheduler.request();
    expect(host.requests).toBe(1);
    expect(scheduler.armed).toBe(true);
    host.flush();
    expect(draws).toBe(1);
    expect(scheduler.frameCount).toBe(1);
  });

  it('goes idle after the frame: no further frame is armed', () => {
    const { host, scheduler } = make();
    scheduler.on('draw', () => undefined);
    scheduler.request();
    host.flush();
    expect(scheduler.armed).toBe(false);
    expect(host.pending).toBe(0);
    expect(host.requests).toBe(1);
    expect(host.flush()).toBe(false);
  });

  it('can be armed again after going idle', () => {
    const { host, scheduler } = make();
    scheduler.request();
    host.flush();
    scheduler.request();
    expect(host.flush()).toBe(true);
    expect(scheduler.frameCount).toBe(2);
    expect(host.requests).toBe(2);
  });
});

describe('FrameScheduler phases', () => {
  it('runs the phases in the order of section 10.2', () => {
    const { host, scheduler } = make();
    const seen: string[] = [];
    scheduler.on('draw', () => seen.push('draw'));
    scheduler.onRaster(() => seen.push('raster'));
    scheduler.on('plot', () => seen.push('plot'));
    scheduler.on('invalidate', () => seen.push('invalidate'));
    scheduler.on('flush', () => seen.push('flush'));
    scheduler.on('input', () => seen.push('input'));
    scheduler.request();
    host.flush();
    expect(seen).toEqual([...FRAME_PHASES]);
    expect(FRAME_PHASES).toEqual(['input', 'flush', 'invalidate', 'plot', 'draw', 'raster']);
  });

  it('passes frame info with a running index', () => {
    const { host, scheduler } = make();
    const infos: number[] = [];
    scheduler.on('input', (frame) => infos.push(frame.index));
    host.clock = 5;
    scheduler.request();
    host.flush();
    scheduler.request();
    host.flush();
    expect(infos).toEqual([1, 2]);
  });

  it('runs handlers of one phase in registration order and honours unsubscribe', () => {
    const { host, scheduler } = make();
    const seen: string[] = [];
    scheduler.on('draw', () => seen.push('a'));
    const off = scheduler.on('draw', () => seen.push('b'));
    scheduler.on('draw', () => seen.push('c'));
    off();
    scheduler.request();
    host.flush();
    expect(seen).toEqual(['a', 'c']);
  });

  it('lets a handler unsubscribe itself mid-frame without skipping the others', () => {
    const { host, scheduler } = make();
    const seen: string[] = [];
    const off = scheduler.on('draw', () => {
      seen.push('once');
      off();
    });
    scheduler.on('draw', () => seen.push('other'));
    scheduler.request();
    host.flush();
    scheduler.request();
    host.flush();
    expect(seen).toEqual(['once', 'other', 'other']);
  });
});

describe('FrameScheduler re-arming (phase 7)', () => {
  it('keeps running while a keep-alive predicate says so, then stops', () => {
    const { host, scheduler } = make();
    let remaining = 3;
    scheduler.on('draw', () => (remaining -= 1));
    scheduler.keepAlive(() => remaining > 0);
    scheduler.request();
    let ran = 0;
    while (host.flush()) ran += 1;
    expect(ran).toBe(3);
    expect(remaining).toBe(0);
    expect(scheduler.armed).toBe(false);
    expect(host.requests).toBe(3);
  });

  it('stops when the keep-alive disposer is called', () => {
    const { host, scheduler } = make();
    const off = scheduler.keepAlive(() => true);
    scheduler.request();
    host.flush();
    expect(scheduler.armed).toBe(true);
    off();
    host.flush();
    expect(scheduler.armed).toBe(false);
  });

  it('does not spend an extra frame on a request made before the draw phase', () => {
    const { host, scheduler } = make();
    let drawn = 0;
    scheduler.on('input', () => scheduler.request());
    scheduler.on('flush', () => scheduler.request());
    scheduler.on('plot', () => scheduler.request());
    scheduler.on('draw', () => (drawn += 1));
    scheduler.request();
    host.flush();
    expect(drawn).toBe(1);
    expect(scheduler.armed).toBe(false);
  });

  it('schedules the next frame for a request made during or after the draw phase', () => {
    const { host, scheduler } = make();
    let fromDraw = true;
    scheduler.on('draw', () => {
      if (fromDraw) scheduler.request();
    });
    scheduler.request();
    host.flush();
    expect(scheduler.armed).toBe(true);
    fromDraw = false;
    host.flush();
    expect(scheduler.armed).toBe(false);

    const second = make();
    let raster = 0;
    second.scheduler.onRaster(() => {
      raster += 1;
      if (raster === 1) second.scheduler.request();
    });
    second.scheduler.request();
    second.host.flush();
    expect(second.scheduler.armed).toBe(true);
    second.host.flush();
    expect(second.scheduler.armed).toBe(false);
  });

  it('accepts a request made by a keep-alive predicate', () => {
    const { host, scheduler } = make();
    let calls = 0;
    scheduler.keepAlive(() => {
      calls += 1;
      if (calls === 1) scheduler.request();
      return false;
    });
    scheduler.request();
    host.flush();
    expect(scheduler.armed).toBe(true);
    host.flush();
    expect(scheduler.armed).toBe(false);
  });

  it('counts a request from outside the frame as a normal arm', () => {
    const { host, scheduler } = make();
    scheduler.request();
    host.flush();
    scheduler.request();
    expect(scheduler.armed).toBe(true);
  });
});

describe('FrameScheduler raster budget', () => {
  it('skips the raster phase when the frame budget is already spent', () => {
    const { host, scheduler } = make({ frameBudgetMs: 12 });
    let rastered = 0;
    scheduler.onRaster(() => (rastered += 1));
    scheduler.on('draw', () => (host.clock += 20));
    scheduler.request();
    host.flush();
    expect(rastered).toBe(0);
  });

  it('gives the raster phase a deadline within the raster and frame budgets', () => {
    const { host, scheduler } = make({ frameBudgetMs: 12, rasterBudgetMs: 4 });
    const deadlines: number[] = [];
    scheduler.onRaster((_frame, deadline) => deadlines.push(deadline));
    scheduler.on('draw', () => (host.clock += 3));
    host.clock = 100;
    scheduler.request();
    host.flush();
    expect(deadlines).toEqual([107]);

    deadlines.length = 0;
    scheduler.on('draw', () => (host.clock += 7));
    host.clock = 200;
    scheduler.request();
    host.flush();
    // 200 + 3 + 7 = 210 now; raster allows 4 ms (214) but the frame ends at 212.
    expect(deadlines).toEqual([212]);
  });
});

describe('FrameScheduler errors', () => {
  it('reports a throwing handler and still runs the other handlers and phases', () => {
    const { host, scheduler, errors } = make();
    const boom = new Error('boom');
    const seen: string[] = [];
    scheduler.on('input', () => {
      throw boom;
    });
    scheduler.on('input', () => seen.push('input-2'));
    scheduler.on('draw', () => seen.push('draw'));
    scheduler.request();
    host.flush();
    expect(errors).toEqual([[boom, 'input']]);
    expect(seen).toEqual(['input-2', 'draw']);
  });

  it('reports keep-alive and raster errors and does not re-arm because of them', () => {
    const { host, scheduler, errors } = make();
    scheduler.onRaster(() => {
      throw new Error('r');
    });
    scheduler.keepAlive(() => {
      throw new Error('k');
    });
    scheduler.request();
    host.flush();
    expect(errors.map(([, site]) => site)).toEqual(['raster', 'keepAlive']);
    expect(scheduler.armed).toBe(false);
  });
});

describe('FrameScheduler dispose', () => {
  it('cancels the armed frame and ignores later requests', () => {
    const { host, scheduler } = make();
    scheduler.request();
    scheduler.dispose();
    expect(host.cancelled).toBe(1);
    expect(host.pending).toBe(0);
    scheduler.request();
    expect(host.requests).toBe(1);
    expect(scheduler.armed).toBe(false);
  });

  it('is safe to dispose from inside a frame', () => {
    const { host, scheduler } = make();
    scheduler.keepAlive(() => true);
    scheduler.on('draw', () => scheduler.dispose());
    scheduler.request();
    host.flush();
    expect(scheduler.armed).toBe(false);
  });
});
