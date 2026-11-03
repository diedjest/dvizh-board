/**
 * QA adversarial tests for the render foundation (M04a): camera extremes, scheduler fuzzing and
 * re-entrancy, hot-layer ordering, drawer failures, culling boundaries and backend state scoping.
 * Pixel behaviour is covered separately by `e2e/render-adversarial.spec.ts`.
 */
import fc from 'fast-check';
import { PathBuilder, type DrawContext } from '@dvizh/draw';
import { describe, expect, it } from 'vitest';
import {
  Camera,
  Canvas2DBackend,
  DirectStaticLayer,
  FRAME_PHASES,
  FrameScheduler,
  LayerManager,
  MAX_ZOOM,
  MIN_ZOOM,
  computeViewport,
  type LayerId,
  type SchedulerErrorSite,
  type StaticDrawable,
} from '../src/index';
import {
  ManualHost,
  createFakeEnvironment,
  createInertPath2D,
  createRecordingContext,
} from './fakes';

// ---------------------------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------------------------

const coord = fc.double({ min: -1e9, max: 1e9, noNaN: true });
const zoomArb = fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true });
const screenArb = fc.double({ min: -5000, max: 5000, noNaN: true });
const cameraArb = fc.record({ x: coord, y: coord, zoom: zoomArb }).map((s) => new Camera(s));

/** An absolute error bound that scales with the largest magnitude involved (a few hundred ulps). */
const bound = (...values: number[]): number => 1e-12 * Math.max(1, ...values.map(Math.abs));

type CameraOp =
  | { t: 'zoom'; ax: number; ay: number; factor: number }
  | { t: 'zoomTo'; ax: number; ay: number; zoom: number }
  | { t: 'pan'; dx: number; dy: number };

const cameraOp: fc.Arbitrary<CameraOp> = fc.oneof(
  fc.record({
    t: fc.constant('zoom' as const),
    ax: screenArb,
    ay: screenArb,
    factor: fc.oneof(
      fc.double({ min: 1e-3, max: 1e3, noNaN: true }),
      fc.constantFrom(0.5, 2, 1, 1e6, 1e-6),
    ),
  }),
  fc.record({
    t: fc.constant('zoomTo' as const),
    ax: screenArb,
    ay: screenArb,
    zoom: fc.oneof(zoomArb, fc.constantFrom(MIN_ZOOM, MAX_ZOOM, 1e-9, 1e9)),
  }),
  fc.record({
    t: fc.constant('pan' as const),
    dx: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
    dy: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
  }),
);

describe('QA: Camera under long random operation sequences', () => {
  it('stays finite and in range, and every zoom keeps the anchor fixed, even when clamped', () => {
    fc.assert(
      fc.property(cameraArb, fc.array(cameraOp, { maxLength: 40 }), (start, ops) => {
        let cam = start;
        for (const op of ops) {
          const prev = cam;
          if (op.t === 'pan') {
            cam = prev.panBy(op.dx, op.dy);
          } else {
            const anchor = { x: op.ax, y: op.ay };
            const world = prev.screenToWorld(anchor);
            cam =
              op.t === 'zoom'
                ? prev.zoomAbout(anchor, op.factor)
                : prev.zoomToAbout(anchor, op.zoom);
            const back = cam.worldToScreen(world);
            // Error comes from the camera position magnitude times the zoom.
            const scale = Math.max(Math.abs(prev.x), Math.abs(prev.y), 1) * cam.zoom;
            expect(Math.abs(back.x - anchor.x)).toBeLessThanOrEqual(bound(anchor.x, scale));
            expect(Math.abs(back.y - anchor.y)).toBeLessThanOrEqual(bound(anchor.y, scale));
          }
          expect(Number.isFinite(cam.x) && Number.isFinite(cam.y)).toBe(true);
          expect(cam.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
          expect(cam.zoom).toBeLessThanOrEqual(MAX_ZOOM);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('never mutates the camera it was called on', () => {
    fc.assert(
      fc.property(cameraArb, cameraOp, (cam, op) => {
        const snapshot = { x: cam.x, y: cam.y, zoom: cam.zoom };
        if (op.t === 'pan') cam.panBy(op.dx, op.dy);
        else if (op.t === 'zoom') cam.zoomAbout({ x: op.ax, y: op.ay }, op.factor);
        else cam.zoomToAbout({ x: op.ax, y: op.ay }, op.zoom);
        expect({ x: cam.x, y: cam.y, zoom: cam.zoom }).toEqual(snapshot);
      }),
    );
  });

  it('zooming in then out by the reciprocal restores the camera when nothing clamps', () => {
    fc.assert(
      fc.property(
        fc
          .record({ x: coord, y: coord, zoom: fc.double({ min: 0.5, max: 2, noNaN: true }) })
          .map((s) => new Camera(s)),
        screenArb,
        screenArb,
        fc.double({ min: 0.25, max: 4, noNaN: true }),
        (cam, ax, ay, factor) => {
          const there = cam.zoomAbout({ x: ax, y: ay }, factor);
          const back = there.zoomAbout({ x: ax, y: ay }, 1 / factor);
          const scale = Math.max(Math.abs(cam.x), Math.abs(cam.y), 1);
          expect(Math.abs(back.zoom - cam.zoom)).toBeLessThanOrEqual(1e-12 * cam.zoom);
          expect(Math.abs(back.x - cam.x)).toBeLessThanOrEqual(bound(scale, ax));
          expect(Math.abs(back.y - cam.y)).toBeLessThanOrEqual(bound(scale, ay));
        },
      ),
    );
  });

  it('visibleWorldRect agrees with screenToWorld of the viewport corners', () => {
    fc.assert(
      fc.property(
        cameraArb,
        fc.double({ min: 1, max: 8000, noNaN: true }),
        fc.double({ min: 1, max: 8000, noNaN: true }),
        (cam, w, h) => {
          const rect = cam.visibleWorldRect(w, h);
          const topLeft = cam.screenToWorld({ x: 0, y: 0 });
          const bottomRight = cam.screenToWorld({ x: w, y: h });
          expect(Math.abs(rect.x - topLeft.x)).toBe(0);
          expect(Math.abs(rect.y - topLeft.y)).toBe(0);
          expect(Math.abs(rect.x + rect.w - bottomRight.x)).toBeLessThanOrEqual(
            bound(rect.x, rect.w),
          );
          expect(Math.abs(rect.y + rect.h - bottomRight.y)).toBeLessThanOrEqual(
            bound(rect.y, rect.h),
          );
        },
      ),
    );
  });

  it('sits exactly on both zoom limits and spends nothing there', () => {
    const atMax = new Camera({ zoom: MAX_ZOOM, x: 3, y: 4 });
    expect(atMax.zoom).toBe(64);
    expect(atMax.zoomAbout({ x: 10, y: 10 }, 1.0001)).toBe(atMax);
    expect(atMax.zoomToAbout({ x: 10, y: 10 }, 1e9)).toBe(atMax);
    const atMin = new Camera({ zoom: MIN_ZOOM });
    expect(atMin.zoomAbout({ x: 0, y: 0 }, 0.9999)).toBe(atMin);
    expect(atMin.percent).toBe(2);
    expect(atMax.percent).toBe(6400);
    // One step back from a limit does move.
    expect(atMax.zoomAbout({ x: 10, y: 10 }, 0.5).zoom).toBe(32);
  });

  it('rejects poisoned inputs everywhere without changing the camera', () => {
    const cam = new Camera({ x: 1, y: 2, zoom: 3 });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => cam.panBy(bad, 0)).toThrow(RangeError);
      expect(() => cam.panBy(0, bad)).toThrow(RangeError);
      expect(() => cam.zoomAbout({ x: bad, y: 0 }, 2)).toThrow(RangeError);
      expect(() => cam.zoomAbout({ x: 0, y: bad }, 2)).toThrow(RangeError);
      expect(() => cam.zoomToAbout({ x: 0, y: 0 }, bad)).toThrow(RangeError);
      expect(() => cam.with({ x: bad })).toThrow(RangeError);
    }
    for (const bad of [0, -0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => cam.zoomAbout({ x: 0, y: 0 }, bad)).toThrow(RangeError);
    }
    expect(() => cam.with({ zoom: 0 })).toThrow(RangeError);
    expect({ x: cam.x, y: cam.y, zoom: cam.zoom }).toEqual({ x: 1, y: 2, zoom: 3 });
  });

  it('throws instead of producing a non-finite camera when a pan overflows', () => {
    const cam = new Camera({ x: 0, y: 0, zoom: MIN_ZOOM });
    expect(() => cam.panBy(Number.MAX_VALUE, 0)).toThrow(RangeError);
  });

  it('isSame is exact and the matrix is the world to screen transform', () => {
    const a = new Camera({ x: 0.1 + 0.2, y: 0, zoom: 1 });
    expect(a.isSame({ x: 0.3, y: 0, zoom: 1 })).toBe(false);
    expect(a.isSame({ x: 0.1 + 0.2, y: 0, zoom: 1 })).toBe(true);
    const [sa, sb, sc, sd, se, sf] = new Camera({ x: 5, y: -3, zoom: 4 }).matrix();
    expect([sa, sb, sc, sd, se, sf]).toEqual([4, 0, 0, 4, -20, 12]);
  });
});

// ---------------------------------------------------------------------------------------------
// Frame scheduler
// ---------------------------------------------------------------------------------------------

function makeScheduler(options: ConstructorParameters<typeof FrameScheduler>[0] = {}) {
  const host = new ManualHost();
  const errors: [unknown, SchedulerErrorSite][] = [];
  const scheduler = new FrameScheduler({
    host,
    onError: (error, site) => errors.push([error, site]),
    ...options,
  });
  return { host, scheduler, errors };
}

describe('QA: FrameScheduler never loops', () => {
  type Op =
    | { t: 'request' }
    | { t: 'flush' }
    | { t: 'animate'; frames: number }
    | { t: 'drawRequests'; frames: number };

  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.constant<Op>({ t: 'request' }),
    fc.constant<Op>({ t: 'flush' }),
    fc.record({ t: fc.constant('animate' as const), frames: fc.integer({ min: 0, max: 4 }) }),
    fc.record({ t: fc.constant('drawRequests' as const), frames: fc.integer({ min: 0, max: 4 }) }),
  );

  it('keeps at most one frame armed and mirrors its state in `armed` (fuzz)', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 80 }), (ops) => {
        const { host, scheduler } = makeScheduler();
        let animate = 0;
        let drawRequests = 0;
        scheduler.keepAlive(() => animate-- > 0);
        scheduler.on('draw', () => {
          if (drawRequests-- > 0) scheduler.request();
        });
        let ranFrames = 0;
        for (const step of ops) {
          if (step.t === 'request') scheduler.request();
          else if (step.t === 'animate') animate = step.frames;
          else if (step.t === 'drawRequests') drawRequests = step.frames;
          else if (host.flush()) ranFrames += 1;
          expect(host.pending).toBeLessThanOrEqual(1);
          expect(scheduler.armed).toBe(host.pending === 1);
          expect(scheduler.frameCount).toBe(ranFrames);
        }
        // Finite work always drains: keep flushing and the page must go idle.
        let guard = 0;
        while (host.flush()) {
          guard += 1;
          expect(guard).toBeLessThan(20);
        }
        expect(scheduler.armed).toBe(false);
        expect(host.pending).toBe(0);
      }),
      { numRuns: 300 },
    );
  });

  it('a draw handler that requests every frame is the only way to keep it running', () => {
    const { host, scheduler } = makeScheduler();
    let n = 0;
    scheduler.on('draw', () => {
      n += 1;
      if (n < 5) scheduler.request();
    });
    scheduler.request();
    let frames = 0;
    while (host.flush()) frames += 1;
    expect(frames).toBe(5);
    expect(host.requests).toBe(5);
  });
});

describe('QA: FrameScheduler re-entrancy and errors', () => {
  it('a request from the raster phase or from a keep-alive predicate schedules exactly the next frame', () => {
    const { host, scheduler } = makeScheduler();
    let rasterRequests = 1;
    let predicateRequests = 1;
    scheduler.onRaster(() => {
      if (rasterRequests-- > 0) scheduler.request();
    });
    scheduler.keepAlive(() => {
      if (predicateRequests-- > 0) scheduler.request();
      return false;
    });
    scheduler.request();
    expect(host.flush()).toBe(true);
    // Both asked during the same frame: one extra frame, not two.
    expect(host.pending).toBe(1);
    expect(host.requests).toBe(2);
    expect(host.flush()).toBe(true);
    expect(host.pending).toBe(0);
  });

  it('a request from an early phase is covered by the same frame', () => {
    const { host, scheduler } = makeScheduler();
    let draws = 0;
    scheduler.on('invalidate', () => scheduler.request());
    scheduler.on('draw', () => (draws += 1));
    scheduler.request();
    host.flush();
    expect(draws).toBe(1);
    expect(host.pending).toBe(0);
    expect(host.requests).toBe(1);
  });

  it.each(['input', 'flush', 'invalidate', 'plot', 'draw'] as const)(
    'a throwing %s handler is reported once and every other phase still runs',
    (phase) => {
      const { host, scheduler, errors } = makeScheduler();
      const boom = new Error(`boom in ${phase}`);
      const ran: string[] = [];
      for (const p of ['input', 'flush', 'invalidate', 'plot', 'draw'] as const) {
        if (p === phase) {
          scheduler.on(p, () => {
            throw boom;
          });
        }
        scheduler.on(p, () => ran.push(p));
      }
      scheduler.onRaster(() => ran.push('raster'));
      scheduler.request();
      host.flush();
      expect(errors).toEqual([[boom, phase]]);
      expect(ran).toEqual([...FRAME_PHASES]);
      // A failure never keeps the loop alive.
      expect(host.pending).toBe(0);
      expect(scheduler.frameCount).toBe(1);
    },
  );

  it('reports a throwing raster handler and a throwing keep-alive without losing the other predicate', () => {
    const { host, scheduler, errors } = makeScheduler();
    const rasterBoom = new Error('raster');
    const keepBoom = new Error('keep');
    scheduler.onRaster(() => {
      throw rasterBoom;
    });
    scheduler.keepAlive(() => {
      throw keepBoom;
    });
    let calls = 0;
    scheduler.keepAlive(() => calls++ < 1);
    scheduler.request();
    host.flush();
    expect(errors).toEqual([
      [rasterBoom, 'raster'],
      [keepBoom, 'keepAlive'],
    ]);
    // The healthy predicate still re-armed the loop once.
    expect(host.pending).toBe(1);
    host.flush();
    expect(host.pending).toBe(0);
  });

  it('stays usable when the error sink itself throws', () => {
    const { host, scheduler } = makeScheduler({
      onError: () => {
        throw new Error('sink');
      },
    });
    scheduler.on('draw', () => {
      throw new Error('first');
    });
    scheduler.request();
    expect(() => host.flush()).toThrow('sink');
    expect(scheduler.armed).toBe(false);
    // A later request arms a frame again; the scheduler did not wedge in a "running" state.
    scheduler.request();
    expect(host.pending).toBe(1);
  });

  it('dispose inside a frame stops everything, including a re-arm asked for in the same frame', () => {
    const { host, scheduler } = makeScheduler();
    let later = 0;
    scheduler.on('draw', () => {
      scheduler.request();
      scheduler.dispose();
    });
    scheduler.onRaster(() => (later += 1));
    scheduler.keepAlive(() => true);
    scheduler.request();
    host.flush();
    expect(host.pending).toBe(0);
    expect(scheduler.armed).toBe(false);
    expect(later).toBe(0);
    scheduler.request();
    expect(host.requests).toBe(1);
  });

  it('dispose while armed cancels the pending frame', () => {
    const { host, scheduler } = makeScheduler();
    scheduler.request();
    scheduler.dispose();
    expect(host.cancelled).toBe(1);
    expect(host.flush()).toBe(false);
    scheduler.dispose();
    expect(host.cancelled).toBe(1);
  });

  it('a handler registered during a frame for a later phase runs in that same frame', () => {
    const { host, scheduler } = makeScheduler();
    const ran: string[] = [];
    scheduler.on('input', () => {
      scheduler.on('draw', () => ran.push('late'));
    });
    scheduler.request();
    host.flush();
    expect(ran).toEqual(['late']);
  });
});

describe('QA: FrameScheduler raster budget (section 10.3)', () => {
  function rasterDeadline(
    spent: number,
    options: { frameBudgetMs?: number; rasterBudgetMs?: number } = {},
  ) {
    const { host, scheduler } = makeScheduler(options);
    host.clock = 100;
    let deadline: number | undefined;
    scheduler.on('draw', () => (host.clock += spent));
    scheduler.onRaster((_frame, d) => (deadline = d));
    scheduler.request();
    host.flush();
    return deadline === undefined ? undefined : deadline - 100;
  }

  it('gives raster up to 4 ms, but never past the 12 ms frame budget', () => {
    expect(rasterDeadline(0)).toBe(4);
    expect(rasterDeadline(5)).toBe(9);
    expect(rasterDeadline(10)).toBe(12);
    expect(rasterDeadline(11.5)).toBe(12);
  });

  it('skips raster when the frame budget is already spent', () => {
    expect(rasterDeadline(12)).toBeUndefined();
    expect(rasterDeadline(40)).toBeUndefined();
  });

  it('honours custom budgets', () => {
    expect(rasterDeadline(1, { frameBudgetMs: 5, rasterBudgetMs: 10 })).toBe(5);
    expect(rasterDeadline(1, { frameBudgetMs: 50, rasterBudgetMs: 10 })).toBe(11);
  });
});

// ---------------------------------------------------------------------------------------------
// Layer manager
// ---------------------------------------------------------------------------------------------

function layerSetup(dpr = 1.5) {
  const env = createFakeEnvironment();
  const errors: [unknown, LayerId][] = [];
  const layers = new LayerManager(env.container, {
    document: env.doc,
    createPath2D: createInertPath2D,
    onError: (error, layer) => errors.push([error, layer]),
  });
  layers.resize(computeViewport(400, 300, dpr));
  return { env, layers, errors };
}

const camera = new Camera();
const inertPath = new PathBuilder().rect(0, 0, 1, 1).build();

describe('QA: LayerManager keeps lower layers untouched', () => {
  it('any sequence of invalidations above L1 never clears L0 or L1 (property)', () => {
    const above = fc.constantFrom<LayerId>('L2', 'L3', 'L4', 'L5', 'L6');
    fc.assert(
      fc.property(
        fc.array(fc.array(above, { minLength: 1, maxLength: 5 }), { maxLength: 12 }),
        (rounds) => {
          const { env, layers } = layerSetup();
          layers.setStaticLayer({ draw: () => undefined, invalidate: () => undefined });
          layers.setDrawer('L2', ({ dc }) => dc.fillPath(inertPath, { color: '#fff', opacity: 1 }));
          layers.drawDirty(camera);
          const background = env.document.canvases[0];
          const content = env.document.canvases[1];
          const backgroundCalls = background?.recording.calls.length;
          const clears = layers.clearCounts;
          const contentClears = content?.recording.calls.filter(
            (c) => c.name === 'clearRect',
          ).length;
          for (const round of rounds) {
            for (const layer of round) layers.invalidate(layer);
            layers.drawDirty(camera);
          }
          expect(background?.recording.calls.length).toBe(backgroundCalls);
          expect(layers.clearCounts.L0).toBe(clears.L0);
          expect(layers.clearCounts.L1).toBe(clears.L1);
          expect(content?.recording.calls.filter((c) => c.name === 'clearRect').length).toBe(
            contentClears,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it('a hot-only repaint restores the snapshot first and then draws, with no clear in between', () => {
    const { env, layers } = layerSetup();
    layers.setStaticLayer({ draw: () => undefined, invalidate: () => undefined });
    layers.setDrawer('L2', ({ dc }) => dc.fillPath(inertPath, { color: '#fff', opacity: 1 }));
    layers.drawDirty(camera);
    const content = env.document.canvases[1];
    const start = content?.recording.calls.length ?? 0;
    layers.invalidate('L2');
    layers.drawDirty(camera);
    const names = (content?.recording.names() ?? []).slice(start);
    expect(names).not.toContain('clearRect');
    expect(names).not.toContain('fillRect');
    const restore = names.indexOf('drawImage');
    const hot = names.indexOf('fill');
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(hot).toBeGreaterThan(restore);
  });

  it('keeps the snapshot canvas in step with the viewport', () => {
    const { env, layers } = layerSetup(2);
    layers.setStaticLayer({ draw: () => undefined, invalidate: () => undefined });
    layers.setDrawer('L2', () => undefined);
    layers.drawDirty(camera);
    const snapshot = env.document.canvases[4];
    expect([snapshot?.width, snapshot?.height]).toEqual([800, 600]);
    layers.resize(computeViewport(500, 200, 1));
    expect([snapshot?.width, snapshot?.height]).toEqual([500, 200]);
    // The resize repaints L1, so the snapshot is taken again and the next hot repaint is valid.
    const copiesBefore =
      snapshot?.recording.calls.filter((c) => c.name === 'drawImage').length ?? 0;
    layers.drawDirty(camera);
    const copiesAfter = snapshot?.recording.calls.filter((c) => c.name === 'drawImage').length ?? 0;
    expect(copiesAfter).toBe(copiesBefore + 1);
  });

  it('a failing static layer is reported, the snapshot is still taken and the hot layer paints', () => {
    const { env, layers, errors } = layerSetup();
    const boom = new Error('static boom');
    let hot = 0;
    layers.setStaticLayer({
      draw: () => {
        throw boom;
      },
      invalidate: () => undefined,
    });
    layers.setDrawer('L2', () => (hot += 1));
    layers.drawDirty(camera);
    expect(errors).toEqual([[boom, 'L1']]);
    expect(hot).toBe(1);
    expect(env.document.canvases[4]?.recording.calls.some((c) => c.name === 'drawImage')).toBe(
      true,
    );
    // And it is not retried on every frame.
    layers.drawDirty(camera);
    expect(errors).toHaveLength(1);
  });

  it('a failing hot drawer does not stop the next hot repaint from starting from a clean L1', () => {
    const { env, layers, errors } = layerSetup();
    let fail = true;
    layers.setStaticLayer({ draw: () => undefined, invalidate: () => undefined });
    layers.setDrawer('L2', () => {
      if (fail) throw new Error('hot boom');
    });
    layers.drawDirty(camera);
    expect(errors).toHaveLength(1);
    fail = false;
    layers.invalidate('L2');
    layers.drawDirty(camera);
    expect(errors).toHaveLength(1);
    expect(layers.snapshotRestoreCount).toBe(1);
    const names = env.document.canvases[1]?.recording.names() ?? [];
    expect(names.filter((n) => n === 'clearRect')).toHaveLength(1);
  });

  it('paints everything once the viewport turns from empty to real, and not before', () => {
    const env = createFakeEnvironment();
    const layers = new LayerManager(env.container, { document: env.doc });
    const ran: LayerId[] = [];
    layers.setDrawer('L0', () => ran.push('L0'));
    layers.setDrawer('L5', () => ran.push('L5'));
    expect(layers.drawDirty(camera)).toEqual([]);
    expect(ran).toEqual([]);
    layers.resize(computeViewport(100, 100, 2));
    layers.drawDirty(camera);
    expect(ran).toEqual(['L0', 'L5']);
    expect(layers.hasDirty).toBe(false);
  });

  it('survives operations after dispose without throwing or painting', () => {
    const { layers } = layerSetup();
    layers.dispose();
    expect(() => {
      layers.invalidate('L0');
      layers.invalidateAll();
      layers.setDrawer('L2', () => undefined);
      layers.setStaticLayer(null);
      layers.setHostSync('L4', () => undefined);
      layers.resize(computeViewport(10, 10, 1));
      layers.drawDirty(camera);
    }).not.toThrow();
    expect(layers.drawDirty(camera)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Direct static layer
// ---------------------------------------------------------------------------------------------

function spyContext() {
  const state = { depth: 0, maxDepth: 0, transforms: 0 };
  const dc: DrawContext = {
    save: () => {
      state.depth += 1;
      state.maxDepth = Math.max(state.maxDepth, state.depth);
    },
    restore: () => {
      state.depth -= 1;
    },
    transform: () => {
      state.transforms += 1;
    },
    clipRect: () => undefined,
    fillPath: () => undefined,
    strokePath: () => undefined,
    text: () => undefined,
    glyphs: () => undefined,
    image: () => undefined,
    setBlend: () => undefined,
    setAlpha: () => undefined,
  };
  return { dc, state };
}

const viewport = computeViewport(200, 100, 1);

describe('QA: DirectStaticLayer culling', () => {
  function run(bounds: StaticDrawable['bounds'], cam = new Camera({ x: 100, y: 50, zoom: 2 })) {
    const { dc } = spyContext();
    let drawn = 0;
    const layer = new DirectStaticLayer({
      query: () => [{ bounds, draw: () => (drawn += 1) }],
    });
    layer.draw(dc, cam, viewport);
    return drawn;
  }

  // Camera x=100 y=50 zoom 2 sees world x 100..200, y 50..100; the 2 px margin adds 1 world unit.
  it('keeps a drawable touching the margin edge and culls one just beyond it', () => {
    expect(run({ x: 201, y: 60, w: 5, h: 5 })).toBe(1);
    expect(run({ x: 201.001, y: 60, w: 5, h: 5 })).toBe(0);
    expect(run({ x: 90, y: 60, w: 9, h: 5 })).toBe(1);
    expect(run({ x: 90, y: 60, w: 8.999, h: 5 })).toBe(0);
    expect(run({ x: 150, y: 101, w: 5, h: 5 })).toBe(1);
    expect(run({ x: 150, y: 101.001, w: 5, h: 5 })).toBe(0);
  });

  it('never draws a drawable with non-finite bounds', () => {
    for (const bad of [Number.NaN]) {
      expect(run({ x: bad, y: 60, w: 5, h: 5 })).toBe(0);
      expect(run({ x: 150, y: 60, w: bad, h: 5 })).toBe(0);
    }
    expect(run({ x: Number.POSITIVE_INFINITY, y: 60, w: 5, h: 5 })).toBe(0);
    expect(
      run({
        x: Number.NEGATIVE_INFINITY,
        y: Number.NEGATIVE_INFINITY,
        w: Number.POSITIVE_INFINITY,
        h: Number.POSITIVE_INFINITY,
      }),
    ).toBe(0);
  });

  it('widens the world margin as the zoom falls so it stays 2 css pixels', () => {
    // At zoom 0.5 the margin is 4 world units.
    const cam = new Camera({ x: 0, y: 0, zoom: 0.5 });
    // View is 400 x 200 world units, plus 4 on each side.
    expect(run({ x: 404, y: 10, w: 1, h: 1 }, cam)).toBe(1);
    expect(run({ x: 404.01, y: 10, w: 1, h: 1 }, cam)).toBe(0);
  });

  it('stays balanced when a drawable throws, and reports it with the drawable', () => {
    const { dc, state } = spyContext();
    const errors: unknown[] = [];
    const bad: StaticDrawable = {
      bounds: { x: 110, y: 60, w: 5, h: 5 },
      draw: (ctx) => {
        ctx.save();
        ctx.save();
        throw new Error('leaks two saves');
      },
    };
    let drawnAfter = 0;
    const good: StaticDrawable = { bounds: bad.bounds, draw: () => (drawnAfter += 1) };
    const layer = new DirectStaticLayer(
      { query: () => [bad, good] },
      { onItemError: (error) => errors.push(error) },
    );
    layer.draw(dc, new Camera({ x: 100, y: 50, zoom: 2 }), viewport);
    expect(errors).toHaveLength(1);
    expect(drawnAfter).toBe(1);
    // The leaked saves are the drawable's fault, but the layer's own frame is still closed.
    expect(state.depth).toBeLessThanOrEqual(2);
    expect(layer.lastDrawn).toBe(1);
    expect(layer.lastQueried).toBe(2);
  });

  it('stays balanced when the source itself throws', () => {
    const { dc, state } = spyContext();
    const layer = new DirectStaticLayer({
      query: () => {
        throw new Error('index exploded');
      },
    });
    expect(() => layer.draw(dc, camera, viewport)).toThrow('index exploded');
    expect(state.depth).toBe(0);
  });

  it('draws in the order the source returns, bottom first', () => {
    const { dc } = spyContext();
    const order: number[] = [];
    const items: StaticDrawable[] = [3, 1, 2].map((n) => ({
      bounds: { x: 120, y: 60, w: 5, h: 5 },
      draw: () => order.push(n),
    }));
    new DirectStaticLayer({ query: () => items }).draw(
      dc,
      new Camera({ x: 100, y: 50, zoom: 2 }),
      viewport,
    );
    expect(order).toEqual([3, 1, 2]);
  });
});

// ---------------------------------------------------------------------------------------------
// Canvas2DBackend state scoping
// ---------------------------------------------------------------------------------------------

describe('QA: Canvas2DBackend state', () => {
  function make() {
    const { ctx, calls, props, names } = createRecordingContext();
    const backend = new Canvas2DBackend(ctx, { createPath2D: createInertPath2D });
    return { backend, calls, props, names };
  }
  const solid = { color: '#123456ff', opacity: 1 } as const;

  it('scopes alpha with save and restore, and multiplies it into fill opacity', () => {
    const { backend, props } = make();
    backend.save();
    backend.setAlpha(0.5);
    backend.fillPath(inertPath, { ...solid, opacity: 0.5 });
    expect(props['globalAlpha']).toBe(0.25);
    backend.save();
    backend.setAlpha(0.2);
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(0.2);
    backend.restore();
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(0.5);
    backend.restore();
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(1);
  });

  it('clamps alpha and opacity into 0..1 and rejects a non-finite alpha', () => {
    const { backend, props } = make();
    backend.setAlpha(7);
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(1);
    backend.setAlpha(-3);
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(0);
    backend.setAlpha(1);
    backend.fillPath(inertPath, { ...solid, opacity: 9 });
    expect(props['globalAlpha']).toBe(1);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => backend.setAlpha(bad)).toThrow(RangeError);
    }
  });

  it('refuses an unmatched restore and reset() unwinds every open save', () => {
    const { backend, calls, props } = make();
    expect(() => backend.restore()).toThrow(RangeError);
    backend.save();
    backend.save();
    backend.save();
    expect(backend.depth).toBe(3);
    backend.setAlpha(0.1);
    backend.reset();
    expect(backend.depth).toBe(0);
    expect(calls.filter((c) => c.name === 'restore')).toHaveLength(3);
    // Alpha is back to its default for the next paint.
    backend.fillPath(inertPath, solid);
    expect(props['globalAlpha']).toBe(1);
  });

  it('rejects a malformed path without caching anything on it', () => {
    const { backend } = make();
    const bad = { cmds: Uint8Array.from([0, 1]), coords: Float32Array.from([0, 0, 1]) };
    expect(() => backend.fillPath(bad, solid)).toThrow(RangeError);
    const unknown = { cmds: Uint8Array.from([9]), coords: new Float32Array(0) };
    expect(() =>
      backend.strokePath(unknown, { color: '#000', width: 1, dash: 'solid', opacity: 1 }),
    ).toThrow(RangeError);
    expect((bad as { _native?: unknown })._native).toBeUndefined();
  });

  it('builds the native path once per PathData and reuses it', () => {
    let built = 0;
    const { ctx } = createRecordingContext();
    const backend = new Canvas2DBackend(ctx, {
      createPath2D: () => {
        built += 1;
        return createInertPath2D();
      },
    });
    const path = new PathBuilder().circle(5, 5, 3).build();
    for (let i = 0; i < 10; i += 1) backend.fillPath(path, solid);
    expect(built).toBe(1);
  });

  it('skips strokes with a zero, negative or non-finite width instead of throwing', () => {
    const { backend, names } = make();
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      backend.strokePath(inertPath, { color: '#000', width, dash: 'solid', opacity: 1 });
    }
    expect(names()).not.toContain('stroke');
  });

  it('draws nothing for an image that is not ready and uses the cropped form when asked', () => {
    const { backend, calls } = make();
    backend.image({ key: 'a', width: 10, height: 10 }, { x: 0, y: 0, w: 5, h: 5 });
    expect(calls.some((c) => c.name === 'drawImage')).toBe(false);
    const native = {};
    backend.image({ key: 'a', width: 10, height: 10, _native: native }, { x: 1, y: 2, w: 5, h: 6 });
    backend.image(
      { key: 'a', width: 10, height: 10, _native: native },
      { x: 1, y: 2, w: 5, h: 6 },
      { x: 3, y: 4, w: 2, h: 2 },
    );
    const draws = calls.filter((c) => c.name === 'drawImage').map((c) => c.args.length);
    expect(draws).toEqual([5, 9]);
  });

  it('ignores empty text and unusable sizes, and composes the font string', () => {
    const { backend, props, calls } = make();
    backend.text({ text: '', font: { family: 'serif', size: 12 }, color: '#000' }, 0, 0);
    backend.text({ text: 'x', font: { family: 'serif', size: 0 }, color: '#000' }, 0, 0);
    backend.text({ text: 'x', font: { family: 'serif', size: Number.NaN }, color: '#000' }, 0, 0);
    expect(calls.some((c) => c.name === 'fillText')).toBe(false);
    backend.text(
      {
        text: 'hi',
        font: { family: 'Foo', size: 14, weight: 'bold', style: 'italic' },
        color: '#0f0',
        maxWidth: 0,
      },
      1,
      2,
    );
    expect(props['font']).toBe('italic bold 14px Foo');
    // A zero maxWidth is ignored, so the 3-argument form is used.
    expect(calls.find((c) => c.name === 'fillText')?.args).toEqual(['hi', 1, 2]);
  });
});
