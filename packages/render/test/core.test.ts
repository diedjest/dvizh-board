import { describe, expect, it } from 'vitest';
import { Camera, RenderCore, type LayerId } from '../src/index';
import {
  FakeResizeObserver,
  ManualHost,
  createFakeEnvironment,
  createInertPath2D,
  type FakeElement,
} from './fakes';

function setup(options: { dpr?: number; width?: number; height?: number } = {}) {
  const env = createFakeEnvironment();
  const view = env.document.defaultView;
  view.devicePixelRatio = options.dpr ?? 1.5;
  const container = env.container as unknown as FakeElement;
  container.clientWidth = options.width ?? 400;
  container.clientHeight = options.height ?? 300;
  const host = new ManualHost();
  const errors: [unknown, string][] = [];
  FakeResizeObserver.all.length = 0;
  const core = new RenderCore(env.container, {
    scheduler: { host },
    layers: { document: env.doc, createPath2D: createInertPath2D },
    paper: '#FFFFFFFF',
    onError: (error, site) => errors.push([error, site]),
  });
  return { env, view, host, core, errors, container };
}

describe('RenderCore idle behaviour', () => {
  it('arms one frame at construction, paints everything in it, and then goes idle', () => {
    const { host, core, env } = setup();
    expect(host.requests).toBe(1);
    expect(host.flush()).toBe(true);
    expect(core.scheduler.frameCount).toBe(1);
    expect(core.scheduler.armed).toBe(false);
    expect(host.flush()).toBe(false);
    expect(host.requests).toBe(1);
    // L0 got its paper fill.
    const background = env.document.canvases[0];
    expect(background?.recording.names()).toContain('fill');
    expect(background?.recording.props['fillStyle']).toBe('#FFFFFFFF');
  });

  it('never arms a frame on its own afterwards (many simulated frame times)', () => {
    const { host } = setup();
    host.flush();
    const requests = host.requests;
    for (let t = 0; t < 600; t += 1) {
      host.clock += 16;
      host.flush();
    }
    expect(host.requests).toBe(requests);
  });

  it('spends no frame on a camera that maps identically and one frame on a real change', () => {
    const { host, core } = setup();
    host.flush();
    core.setCamera(new Camera());
    expect(core.scheduler.armed).toBe(false);
    core.setCamera(new Camera({ x: 5 }));
    expect(core.scheduler.armed).toBe(true);
    host.flush();
    expect(core.camera.x).toBe(5);
    const counts = core.layers.paintCounts;
    expect(counts.L0).toBe(2);
    expect(counts.L1).toBe(2);
    expect(counts.L3).toBe(1);
  });

  it('coalesces invalidations into one frame', () => {
    const { host, core } = setup();
    host.flush();
    for (let i = 0; i < 20; i += 1) core.invalidate('L5');
    core.invalidateAll();
    expect(host.requests).toBe(2);
    host.flush();
    expect(core.scheduler.frameCount).toBe(2);
  });

  it('repaints the background when the paper changes', () => {
    const { host, core, env } = setup();
    host.flush();
    core.setPaper('#000000FF');
    host.flush();
    expect(env.document.canvases[0]?.recording.props['fillStyle']).toBe('#000000FF');
    const fills = env.document.canvases[0]?.recording.names().filter((n) => n === 'fill').length;
    core.setPaper(undefined);
    host.flush();
    // No paper, so nothing is filled: the layer is only cleared.
    expect(env.document.canvases[0]?.recording.names().filter((n) => n === 'fill').length).toBe(
      fills,
    );
  });
});

describe('RenderCore sizing', () => {
  it('sizes the canvases for the container and ratio before the first frame', () => {
    const { env } = setup({ dpr: 1.5, width: 400, height: 300 });
    for (const canvas of env.document.canvases) {
      expect([canvas.width, canvas.height]).toEqual([600, 450]);
    }
  });

  it('makes a static container positioned so the layers can fill it', () => {
    const env = createFakeEnvironment();
    env.document.defaultView.position = 'static';
    new RenderCore(env.container, {
      scheduler: { host: new ManualHost() },
      layers: { document: env.doc },
    });
    expect((env.container as unknown as FakeElement).style['position']).toBe('relative');
  });

  it('observes the container with the device-pixel box and resizes synchronously, without a frame', () => {
    const { host, core, env } = setup({ dpr: 2, width: 400, height: 300 });
    host.flush();
    const observer = FakeResizeObserver.all[0];
    expect(observer?.observed[0]?.options).toEqual({ box: 'device-pixel-content-box' });
    const requests = host.requests;
    const frames = core.scheduler.frameCount;

    observer?.deliver({ w: 500, h: 250 }, { w: 1000, h: 500 });

    expect(env.document.canvases.map((c) => [c.width, c.height])).toEqual(
      Array(4).fill([1000, 500]),
    );
    // Painted at once, so there is no blank frame; no scheduler frame was spent.
    expect(core.layers.hasDirty).toBe(false);
    expect(host.requests).toBe(requests);
    expect(core.scheduler.frameCount).toBe(frames);
    expect(core.layers.paintCounts.L0).toBe(2);
    expect(core.layers.paintCounts.L1).toBe(2);
  });

  it('ignores a resize that changes nothing', () => {
    const { host, core } = setup({ dpr: 2, width: 400, height: 300 });
    host.flush();
    const before = core.layers.paintCounts;
    FakeResizeObserver.all[0]?.deliver({ w: 400, h: 300 }, { w: 800, h: 600 });
    expect(core.layers.paintCounts).toEqual(before);
  });

  it('follows a ratio change announced by the media query', () => {
    const { host, view, core, env } = setup({ dpr: 1, width: 400, height: 300 });
    host.flush();
    view.devicePixelRatio = 2;
    view.queries.at(-1)?.fire();
    // The callback re-arms the query for the new ratio before it resizes.
    expect(env.document.canvases.map((c) => c.width)).toEqual([800, 800, 800, 800]);
    expect(core.layers.hasDirty).toBe(false);
    expect(view.queries.at(-1)?.media).toBe('(resolution: 2dppx)');
    expect(view.queries.at(-1)?.listeners).toHaveLength(1);
  });

  it('notices a ratio change that raised no event when the next frame runs', () => {
    const { host, view, core, env } = setup({ dpr: 1, width: 400, height: 300 });
    host.flush();
    view.devicePixelRatio = 2;
    expect(env.document.canvases[0]?.width).toBe(400);
    core.invalidate('L5');
    host.flush();
    expect(env.document.canvases.map((c) => c.width)).toEqual([800, 800, 800, 800]);
    // And does not keep resizing (which would clear the canvases) on later frames.
    const writes = env.document.canvases.map((c) => c.widthWrites);
    core.invalidate('L5');
    host.flush();
    expect(env.document.canvases.map((c) => c.widthWrites)).toEqual(writes);
  });

  it('resize() re-measures the container', () => {
    const { host, core, env, container } = setup({ width: 400, height: 300 });
    host.flush();
    container.clientWidth = 600;
    core.resize();
    expect(env.document.canvases[0]?.width).toBe(900);
  });

  it('can run without an observer', () => {
    const env = createFakeEnvironment();
    FakeResizeObserver.all.length = 0;
    new RenderCore(env.container, {
      autoResize: false,
      scheduler: { host: new ManualHost() },
      layers: { document: env.doc },
    });
    expect(FakeResizeObserver.all).toHaveLength(0);
  });
});

describe('RenderCore errors and disposal', () => {
  it('reports a throwing drawer through onError and keeps painting', () => {
    const { host, core, errors } = setup();
    const boom = new Error('boom');
    core.layers.setDrawer('L5', () => {
      throw boom;
    });
    host.flush();
    expect(errors).toEqual([[boom, 'L5']]);
    expect(core.layers.paintCounts.L0).toBe(1);
  });

  it('stops everything on dispose', () => {
    const { host, core, env } = setup();
    host.flush();
    core.invalidate('L5');
    core.dispose();
    expect(host.cancelled).toBe(1);
    expect(FakeResizeObserver.all[0]?.disconnected).toBe(true);
    expect((core.layers.root as unknown as FakeElement).removed).toBe(true);
    core.invalidate('L5');
    core.setCamera(new Camera({ x: 9 }));
    expect(host.flush()).toBe(false);
    expect(env.document.canvases.every((c) => c.width === 0)).toBe(true);
    core.dispose();
  });

  it('accepts every layer id', () => {
    const { core } = setup();
    const ids: LayerId[] = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6'];
    for (const id of ids) core.invalidate(id);
    expect(core.layers.isDirty('L6')).toBe(true);
  });
});
