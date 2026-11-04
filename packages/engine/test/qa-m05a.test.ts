/**
 * QA (M05a): adversarial tests written by the reviewer, not the developer.
 *
 * They check the Done-when items against a model of the specification kept in this file (not read
 * off the implementation): palm rejection against an independent oracle of "pen in range or down",
 * Esc under random input, zoom-to-fit against its closed form, and degenerate numeric input.
 */
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM } from '@dvizh/render';
import {
  FIT_MARGIN_PX,
  FIT_MAX_ZOOM,
  decodeSession,
  fitCamera,
  type BoardPointerEvent,
} from '../src/index';
import { key, raw, wheel } from './synthetic';
import { newLog, noErrors, openEngine, recordingTool } from './rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

// --- Palm rejection through the whole engine -------------------------------------------------

type Device = 'pen' | 'touchA' | 'touchB' | 'mouse';
const DEVICES: readonly Device[] = ['pen', 'touchA', 'touchB', 'mouse'];
const IDS: Record<Device, number> = { pen: 2, touchA: 10, touchB: 11, mouse: 1 };

interface Step {
  readonly device: Device;
  readonly dt: number;
  readonly flavor: number;
}

const stepArb: fc.Arbitrary<Step> = fc.record({
  device: fc.constantFrom(...DEVICES),
  // Total time stays below the 1500 ms hover timeout, so "in range" never lapses by itself.
  dt: fc.integer({ min: 1, max: 20 }),
  flavor: fc.integer({ min: 0, max: 3 }),
});

describe('QA: touch contacts are ignored while a pen is down or in range (oracle)', () => {
  it('delivers a touch event iff its contact began and stayed free of any pen (property)', async () => {
    let deliveredTotal = 0;
    let cancelledTotal = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 60 }), async (steps) => {
        const rig = await openEngine();
        const engine = rig.engine;
        const seen: { type: string; id: number; kind: string }[] = [];
        const original = engine.gestures.pointer.bind(engine.gestures);
        engine.gestures.pointer = (e: BoardPointerEvent) => {
          seen.push({ type: e.type, id: e.pointerId, kind: e.pointerType });
          return original(e);
        };

        // The oracle: the specification, as plain state.
        const down = new Set<Device>();
        let penInRange = false;
        const valid = new Set<Device>(); // touch contacts that began free of a pen and still are
        const expected: { type: string; id: number; kind: string }[] = [];
        let t = 0;

        for (const step of steps) {
          t += step.dt;
          const d = step.device;
          const id = IDS[d];
          const isDown = down.has(d);
          if (d === 'pen') {
            const penDown = isDown;
            let type: 'down' | 'move' | 'up' | 'leave';
            if (!penDown) type = step.flavor === 0 ? 'down' : step.flavor === 3 ? 'leave' : 'move';
            else type = step.flavor === 0 ? 'up' : 'move';
            engine.input.pointer(
              raw(type, { kind: 'pen', id, x: 5, y: 5, t, buttons: type === 'down' ? 1 : 0 }),
            );
            if (type === 'leave') {
              penInRange = false;
            } else {
              // Any pen event (down, hover, up) puts the pen in range, which ends every touch.
              for (const c of valid) {
                expected.push({ type: 'cancel', id: IDS[c], kind: 'touch' });
              }
              valid.clear();
              penInRange = true;
              if (type === 'down') down.add(d);
              if (type === 'up') down.delete(d);
            }
            if (type === 'leave') down.delete(d);
          } else if (d === 'mouse') {
            const type = !isDown
              ? step.flavor === 0
                ? 'down'
                : 'move'
              : step.flavor === 0
                ? 'up'
                : 'move';
            engine.input.pointer(raw(type, { kind: 'mouse', id, x: 30, y: 30, t }));
            if (type === 'down') down.add(d);
            if (type === 'up') down.delete(d);
          } else {
            // A touch has no hover: the first event of a contact is a down.
            const type = !isDown ? 'down' : step.flavor === 0 ? 'up' : 'move';
            const penActive = penInRange || down.has('pen');
            engine.input.pointer(raw(type, { kind: 'touch', id, x: 100 + id, y: 100, t }));
            if (type === 'down') {
              down.add(d);
              if (!penActive) {
                valid.add(d);
                expected.push({ type: 'down', id, kind: 'touch' });
              }
            } else if (valid.has(d)) {
              expected.push({ type, id, kind: 'touch' });
              if (type === 'up') valid.delete(d);
            }
            if (type === 'up') {
              down.delete(d);
              valid.delete(d);
            }
          }
        }

        const touches = seen.filter((e) => e.kind === 'touch');
        expect(touches).toEqual(expected);
        deliveredTotal += expected.filter((x) => x.type === 'down').length;
        cancelledTotal += expected.filter((x) => x.type === 'cancel').length;
        noErrors(rig);
        await engine.dispose();
      }),
      { numRuns: 120 },
    );
    // Not vacuous: the sequences did deliver touches, and did displace some in progress.
    expect(deliveredTotal).toBeGreaterThan(50);
    expect(cancelledTotal).toBeGreaterThan(5);
  });

  it('a pen that is only hovering already blocks a finger from panning the Hand tool', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('move', { kind: 'pen', id: 2, x: 5, y: 5, buttons: 0, t: 0 }));
    e.input.pointer(raw('down', { kind: 'touch', id: 10, x: 100, y: 100, t: 10 }));
    e.input.pointer(raw('move', { kind: 'touch', id: 10, x: 180, y: 100, t: 20 }));
    e.input.pointer(raw('up', { kind: 'touch', id: 10, x: 180, y: 100, t: 30 }));
    expect(e.camera.camera.x).toBe(0);
    expect(e.tools.busy).toBe(false);
    await e.dispose();
  });

  it('a pen that falls silent (a missed leave) stops blocking touch after the hover timeout', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('move', { kind: 'pen', id: 2, buttons: 0, t: 0 }));
    e.input.pointer(raw('down', { kind: 'touch', id: 10, x: 100, y: 100, t: 5000 }));
    expect(e.tools.busy).toBe(true);
    await e.dispose();
  });

  it('a pen coming down mid-pinch ends the pinch without moving the camera', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.input.pointer(raw('down', { kind: 'touch', id: 10, x: 100, y: 100, t: 0 }));
    e.input.pointer(raw('down', { kind: 'touch', id: 11, x: 200, y: 100, t: 5 }));
    expect(e.gestures.active).toBe(true);
    e.input.pointer(raw('down', { kind: 'pen', id: 2, x: 5, y: 5, t: 10 }));
    expect(e.gestures.active).toBe(false);
    const before = e.camera.camera;
    // The fingers keep moving and finally lift; the camera must not follow.
    e.input.pointer(raw('move', { kind: 'touch', id: 10, x: 50, y: 100, t: 15 }));
    e.input.pointer(raw('move', { kind: 'touch', id: 11, x: 300, y: 100, t: 16 }));
    e.input.pointer(raw('up', { kind: 'touch', id: 10, x: 50, y: 100, t: 20 }));
    e.input.pointer(raw('up', { kind: 'touch', id: 11, x: 300, y: 100, t: 21 }));
    expect(e.camera.camera.isSame(before)).toBe(true);
    noErrors(rig);
    await e.dispose();
  });
});

// --- Esc under random input ----------------------------------------------------------------

type Action =
  | { readonly k: 'mouseLeft' | 'mouseMiddle' | 'touchA' | 'touchB'; readonly flavor: number }
  | { readonly k: 'space' }
  | { readonly k: 'wheel'; readonly dy: number; readonly ctrl: boolean }
  | { readonly k: 'esc' };

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      k: fc.constantFrom('mouseLeft', 'mouseMiddle', 'touchA', 'touchB') as fc.Arbitrary<
        'mouseLeft' | 'mouseMiddle' | 'touchA' | 'touchB'
      >,
      flavor: fc.integer({ min: 0, max: 3 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ k: 'space' } as const) },
  {
    weight: 1,
    arbitrary: fc.record({
      k: fc.constant('wheel' as const),
      dy: fc.integer({ min: -400, max: 400 }),
      ctrl: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ k: 'esc' } as const) },
);

describe('QA: Esc cancels whatever is active, under random input (property)', () => {
  for (const toolId of ['hand', 'rec'] as const) {
    it(`with the ${toolId} tool: after Esc nothing is busy, and the cancelled press cannot move the view`, async () => {
      let escWhileActive = 0;
      await fc.assert(
        fc.asyncProperty(fc.array(actionArb, { minLength: 1, maxLength: 80 }), async (actions) => {
          const rig = await openEngine();
          const e = rig.engine;
          e.camera.setViewport(800, 600);
          e.tools.register('rec', recordingTool(newLog(), 'rec'));
          e.tools.activate(toolId);

          const held = new Set<string>();
          let space = false;
          let t = 0;
          let frozen: typeof e.camera.camera | null = null;

          for (const a of actions) {
            t += 8;
            if (a.k === 'esc') {
              if (e.tools.busy || e.gestures.active) escWhileActive += 1;
              e.input.keyDown(key('down', 'Escape'));
              expect(e.tools.busy, 'tool idle after Esc').toBe(false);
              expect(e.gestures.active, 'no gesture after Esc').toBe(false);
              frozen = e.camera.camera;
              continue;
            }
            if (a.k === 'space') {
              space = !space;
              e.input.keyDown(key(space ? 'down' : 'up', ' '));
              continue;
            }
            if (a.k === 'wheel') {
              e.input.wheel(wheel({ deltaY: a.dy, ctrlKey: a.ctrl, clientX: 400, clientY: 300 }));
              frozen = null;
              continue;
            }
            const touch = a.k === 'touchA' || a.k === 'touchB';
            const id = a.k === 'touchA' ? 10 : a.k === 'touchB' ? 11 : 1;
            const kind = touch ? 'touch' : 'mouse';
            const button = a.k === 'mouseMiddle' ? 1 : 0;
            const isDown = held.has(a.k);
            let type: 'down' | 'move' | 'up';
            if (!isDown) type = touch || a.flavor !== 3 ? 'down' : 'move';
            else type = a.flavor === 0 ? 'up' : 'move';
            const x = 100 + 17 * (t % 11) + (touch ? id : 0);
            e.input.pointer(
              raw(type, {
                kind,
                id,
                x,
                y: 120 + (t % 7) * 9,
                t,
                button: type === 'move' ? -1 : button,
                buttons: type === 'up' ? 0 : button === 1 ? 4 : 1,
              }),
            );
            if (type === 'down') {
              held.add(a.k);
              frozen = null;
            }
            if (type === 'up') held.delete(a.k);
            // Until the next press starts, a cancelled press must not drive the camera.
            if (frozen !== null && type !== 'down') {
              expect(e.camera.camera.isSame(frozen), 'cancelled press moved the view').toBe(true);
            }
          }
          noErrors(rig);
          await e.dispose();
        }),
        { numRuns: 100 },
      );
      // Not vacuous: Esc was often pressed while a press or a pinch was really in progress.
      expect(escWhileActive).toBeGreaterThan(20);
    });
  }

  it('Esc also reaches a tool that has a state and an override (every tool, every time)', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const log = newLog();
    e.tools.register('rec', recordingTool(log, 'rec', true));
    e.tools.register('eraser', recordingTool(log, 'eraser'));
    e.tools.activate('rec');
    // A pen's eraser end overrides the tool for this stroke; Esc ends both.
    e.input.pointer(raw('down', { kind: 'pen', id: 2, button: 5, buttons: 32, t: 0 }));
    expect(e.tools.activeId).toBe('eraser');
    e.input.keyDown(key('down', 'Escape'));
    expect(e.tools.activeId).toBe('rec');
    expect(e.tools.busy).toBe(false);
    noErrors(rig);
    await e.dispose();
  });
});

// --- Zoom to fit against its closed form ---------------------------------------------------------

describe('QA: zoom to fit (reference: closed form)', () => {
  const dim = fc.double({ min: 1e-3, max: 1e6, noNaN: true });
  const coord = fc.double({ min: -1e6, max: 1e6, noNaN: true });

  it('shows the whole content inside the margins, centered, whenever the zoom is not at a limit (property)', () => {
    fc.assert(
      fc.property(
        coord,
        coord,
        dim,
        dim,
        fc.integer({ min: 200, max: 4000 }),
        fc.integer({ min: 200, max: 3000 }),
        (x, y, w, h, vw, vh) => {
          const cam = fitCamera({ x, y, w, h }, { width: vw, height: vh });
          // Reference: z = min((vw - 2m) / w, (vh - 2m) / h, 4), clamped to the camera range.
          const ideal = Math.min(
            (vw - 2 * FIT_MARGIN_PX) / w,
            (vh - 2 * FIT_MARGIN_PX) / h,
            FIT_MAX_ZOOM,
          );
          const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, ideal));
          expect(cam.zoom).toBeCloseTo(zoom, 9);
          // The content's center lands in the middle of the viewport.
          const c = cam.worldToScreen({ x: x + w / 2, y: y + h / 2 });
          expect(Math.abs(c.x - vw / 2)).toBeLessThan(1e-6 * Math.max(1, Math.abs(x) * cam.zoom));
          expect(Math.abs(c.y - vh / 2)).toBeLessThan(1e-6 * Math.max(1, Math.abs(y) * cam.zoom));
          if (ideal >= MIN_ZOOM) {
            const tl = cam.worldToScreen({ x, y });
            const br = cam.worldToScreen({ x: x + w, y: y + h });
            const slack = 1e-6 * Math.max(vw, vh, Math.abs(x) * cam.zoom, Math.abs(y) * cam.zoom);
            expect(tl.x).toBeGreaterThanOrEqual(FIT_MARGIN_PX - slack);
            expect(tl.y).toBeGreaterThanOrEqual(FIT_MARGIN_PX - slack);
            expect(br.x).toBeLessThanOrEqual(vw - FIT_MARGIN_PX + slack);
            expect(br.y).toBeLessThanOrEqual(vh - FIT_MARGIN_PX + slack);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('never throws and always returns a usable camera, whatever the bounds and viewport', () => {
    // Bounds may be NaN or infinite (an empty or broken scene). The viewport is finite, as
    // `CameraController.setViewport` guarantees. Finite values stay under 1e150, because beyond
    // that the centre or the viewport arithmetic overflows (a known P3, reported, not asserted).
    const finite = fc.oneof(
      fc.double({ min: -1e150, max: 1e150, noNaN: true }),
      fc.constantFrom(0, -0, 1e-12, -1e-12, 1e150, -1e150, Number.MIN_VALUE),
    );
    const bound = fc.oneof(
      finite,
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    );
    fc.assert(
      fc.property(bound, bound, bound, bound, finite, finite, (x, y, w, h, vw, vh) => {
        const cam = fitCamera({ x, y, w, h }, { width: Math.abs(vw), height: Math.abs(vh) });
        expect(Number.isFinite(cam.x)).toBe(true);
        expect(Number.isFinite(cam.y)).toBe(true);
        expect(cam.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
        expect(cam.zoom).toBeLessThanOrEqual(MAX_ZOOM);
      }),
      { numRuns: 1000 },
    );
  });

  it('zoom-fit through dispatch accepts bounds that are huge but sane', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.camera.setViewport(800, 600);
    await e.dispatch('view.zoomFit', { bounds: { x: -1e100, y: 0, w: 2e100, h: 1 } });
    expect(Number.isFinite(e.camera.camera.x)).toBe(true);
    expect(e.camera.camera.zoom).toBe(MIN_ZOOM);
    noErrors(rig);
    await e.dispose();
  });
});

// --- Saved session with hostile numbers -------------------------------------------------------

describe('QA: a saved session with extreme numbers opens', () => {
  it('clamps an enormous or tiny saved zoom instead of failing to open the board', async () => {
    for (const zoom of [1e308, 1e-300, 64.0000001, 0.0199]) {
      const rig = await openEngine();
      const pageId = rig.engine.board.view.currentPageId!;
      await rig.engine.dispose();
      rig.board.sessionState = new TextEncoder().encode(
        JSON.stringify({ v: 1, cameras: { [pageId]: { x: 1e300, y: -1e300, zoom } } }),
      );
      const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
      const camera = again.engine.camera.camera;
      expect(camera.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
      expect(camera.zoom).toBeLessThanOrEqual(MAX_ZOOM);
      noErrors(again);
      await again.engine.dispose();
    }
  });

  it('decodes nothing dangerous from numbers JSON cannot carry exactly', () => {
    const bytes = new TextEncoder().encode(
      '{"v":1,"cameras":{"page:A":{"x":1e999,"y":0,"zoom":1},"page:B":{"x":0,"y":0,"zoom":-1},"page:C":{"x":0,"y":0,"zoom":0}}}',
    );
    expect(decodeSession(bytes).cameras).toEqual({});
  });
});
