import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Camera, DEFAULT_CAMERA, MAX_ZOOM, MIN_ZOOM, clampZoom } from '../src/index';

const coord = fc.double({ min: -1e6, max: 1e6, noNaN: true });
const zoomArb = fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true });
const screenCoord = fc.double({ min: -4000, max: 4000, noNaN: true });
const cameraArb = fc.record({ x: coord, y: coord, zoom: zoomArb }).map((s) => new Camera(s));

/** Tolerance that scales with magnitude: a few ulps of the largest quantity involved. */
function tol(...values: number[]): number {
  return 1e-9 * Math.max(1, ...values.map(Math.abs));
}

describe('Camera range', () => {
  it('spans 2% to 6400%', () => {
    expect(MIN_ZOOM).toBe(0.02);
    expect(MAX_ZOOM).toBe(64);
    expect(new Camera({ zoom: 0.001 }).percent).toBeCloseTo(2, 10);
    expect(new Camera({ zoom: 1000 }).percent).toBeCloseTo(6400, 10);
    expect(DEFAULT_CAMERA.percent).toBe(100);
  });

  it('clamps zoom values and rejects unusable ones', () => {
    expect(clampZoom(0.5)).toBe(0.5);
    expect(clampZoom(1e-9)).toBe(MIN_ZOOM);
    expect(clampZoom(1e9)).toBe(MAX_ZOOM);
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => clampZoom(bad)).toThrow(RangeError);
    }
  });

  it('rejects non-finite positions', () => {
    expect(() => new Camera({ x: Number.NaN })).toThrow(RangeError);
    expect(() => new Camera({ y: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});

describe('Camera mapping', () => {
  it('round-trips world to screen to world (property)', () => {
    fc.assert(
      fc.property(cameraArb, coord, coord, (cam, wx, wy) => {
        const back = cam.screenToWorld(cam.worldToScreen({ x: wx, y: wy }));
        expect(Math.abs(back.x - wx)).toBeLessThanOrEqual(tol(wx, cam.x));
        expect(Math.abs(back.y - wy)).toBeLessThanOrEqual(tol(wy, cam.y));
      }),
      { numRuns: 500 },
    );
  });

  it('round-trips screen to world to screen (property)', () => {
    fc.assert(
      fc.property(cameraArb, screenCoord, screenCoord, (cam, sx, sy) => {
        const back = cam.worldToScreen(cam.screenToWorld({ x: sx, y: sy }));
        expect(Math.abs(back.x - sx)).toBeLessThanOrEqual(tol(sx, cam.x * cam.zoom));
        expect(Math.abs(back.y - sy)).toBeLessThanOrEqual(tol(sy, cam.y * cam.zoom));
      }),
      { numRuns: 500 },
    );
  });

  it('maps the viewport origin to the camera position', () => {
    const cam = new Camera({ x: 10, y: -20, zoom: 2 });
    expect(cam.screenToWorld({ x: 0, y: 0 })).toEqual({ x: 10, y: -20 });
    expect(cam.worldToScreen({ x: 10, y: -20 })).toEqual({ x: 0, y: 0 });
    expect(cam.worldToScreen({ x: 11, y: -19 })).toEqual({ x: 2, y: 2 });
  });

  it('agrees with its matrix (property)', () => {
    fc.assert(
      fc.property(cameraArb, coord, coord, (cam, wx, wy) => {
        const [a, b, c, d, e, f] = cam.matrix();
        const s = cam.worldToScreen({ x: wx, y: wy });
        expect(Math.abs(a * wx + c * wy + e - s.x)).toBeLessThanOrEqual(tol(s.x, e, a * wx));
        expect(Math.abs(b * wx + d * wy + f - s.y)).toBeLessThanOrEqual(tol(s.y, f, d * wy));
      }),
    );
  });

  it('keeps lengths consistent with the zoom', () => {
    const cam = new Camera({ zoom: 4 });
    expect(cam.worldToScreenLength(3)).toBe(12);
    expect(cam.screenToWorldLength(12)).toBe(3);
  });

  it('reports the visible world rectangle', () => {
    const cam = new Camera({ x: 5, y: 6, zoom: 2 });
    expect(cam.visibleWorldRect(800, 600)).toEqual({ x: 5, y: 6, w: 400, h: 300 });
  });
});

describe('Camera pan', () => {
  it('moves the content with the pointer', () => {
    const cam = new Camera({ x: 0, y: 0, zoom: 2 });
    const world = { x: 30, y: 40 };
    const before = cam.worldToScreen(world);
    const panned = cam.panBy(15, -7);
    const after = panned.worldToScreen(world);
    expect(after.x - before.x).toBeCloseTo(15, 9);
    expect(after.y - before.y).toBeCloseTo(-7, 9);
  });

  it('rejects non-finite deltas', () => {
    expect(() => DEFAULT_CAMERA.panBy(Number.NaN, 0)).toThrow(RangeError);
  });
});

describe('Camera zoom about a point', () => {
  it('keeps the world point under the anchor fixed (property)', () => {
    fc.assert(
      fc.property(
        cameraArb,
        screenCoord,
        screenCoord,
        fc.double({ min: 0.05, max: 20, noNaN: true }),
        (cam, ax, ay, factor) => {
          const anchor = { x: ax, y: ay };
          const world = cam.screenToWorld(anchor);
          const next = cam.zoomAbout(anchor, factor);
          const after = next.worldToScreen(world);
          expect(Math.abs(after.x - ax)).toBeLessThanOrEqual(tol(ax, cam.x * next.zoom, 1e4));
          expect(Math.abs(after.y - ay)).toBeLessThanOrEqual(tol(ay, cam.y * next.zoom, 1e4));
        },
      ),
      { numRuns: 500 },
    );
  });

  it('keeps the anchor fixed even when the zoom clamps', () => {
    const cam = new Camera({ x: 100, y: 50, zoom: 32 });
    const anchor = { x: 200, y: 120 };
    const world = cam.screenToWorld(anchor);
    const next = cam.zoomAbout(anchor, 1000);
    expect(next.zoom).toBe(MAX_ZOOM);
    const after = next.worldToScreen(world);
    expect(after.x).toBeCloseTo(anchor.x, 8);
    expect(after.y).toBeCloseTo(anchor.y, 8);
  });

  it('never leaves the 2% to 6400% range (property)', () => {
    fc.assert(
      fc.property(
        cameraArb,
        fc.array(fc.double({ min: 0.01, max: 100, noNaN: true }), { maxLength: 20 }),
        (cam, factors) => {
          let c = cam;
          for (const f of factors) c = c.zoomAbout({ x: 10, y: 10 }, f);
          expect(c.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
          expect(c.zoom).toBeLessThanOrEqual(MAX_ZOOM);
        },
      ),
    );
  });

  it('returns the same instance when the clamp leaves the zoom unchanged', () => {
    const atMax = new Camera({ zoom: MAX_ZOOM });
    expect(atMax.zoomAbout({ x: 5, y: 5 }, 2)).toBe(atMax);
    const atMin = new Camera({ zoom: MIN_ZOOM });
    expect(atMin.zoomAbout({ x: 5, y: 5 }, 0.5)).toBe(atMin);
    expect(DEFAULT_CAMERA.zoomAbout({ x: 5, y: 5 }, 1)).toBe(DEFAULT_CAMERA);
  });

  it('zooms in and back out to the start (property)', () => {
    fc.assert(
      fc.property(
        fc.record({ x: coord, y: coord, zoom: fc.double({ min: 0.1, max: 8, noNaN: true }) }),
        screenCoord,
        screenCoord,
        (s, ax, ay) => {
          const cam = new Camera(s);
          const there = cam.zoomAbout({ x: ax, y: ay }, 4).zoomAbout({ x: ax, y: ay }, 0.25);
          expect(Math.abs(there.x - cam.x)).toBeLessThanOrEqual(tol(cam.x, ax / cam.zoom));
          expect(Math.abs(there.y - cam.y)).toBeLessThanOrEqual(tol(cam.y, ay / cam.zoom));
          expect(there.zoom).toBeCloseTo(cam.zoom, 9);
        },
      ),
    );
  });

  it('rejects unusable factors and anchors', () => {
    for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => DEFAULT_CAMERA.zoomAbout({ x: 0, y: 0 }, bad)).toThrow(RangeError);
    }
    expect(() => DEFAULT_CAMERA.zoomAbout({ x: Number.NaN, y: 0 }, 2)).toThrow(RangeError);
  });

  it('supports an absolute target zoom', () => {
    const next = DEFAULT_CAMERA.zoomToAbout({ x: 100, y: 100 }, 4);
    expect(next.zoom).toBe(4);
    expect(next.screenToWorld({ x: 100, y: 100 }).x).toBeCloseTo(100, 9);
  });
});

describe('Camera identity', () => {
  it('detects a change by value', () => {
    const a = new Camera({ x: 1, y: 2, zoom: 3 });
    expect(a.isSame({ x: 1, y: 2, zoom: 3 })).toBe(true);
    expect(a.isSame(a.with({ x: 1.5 }))).toBe(false);
    expect(a.with({ zoom: 1000 }).zoom).toBe(MAX_ZOOM);
  });
});
