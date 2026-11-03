import type { DrawContext } from '@dvizh/draw';
import type { Rect } from '@dvizh/geom2d';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  Camera,
  DirectStaticLayer,
  computeViewport,
  rectsIntersect,
  type StaticContentSource,
  type StaticDrawable,
} from '../src/index';

class RecordingDc implements DrawContext {
  readonly log: string[] = [];
  depth = 0;
  save(): void {
    this.depth += 1;
    this.log.push('save');
  }
  restore(): void {
    this.depth -= 1;
    this.log.push('restore');
  }
  transform(m: readonly number[]): void {
    this.log.push(`transform:${m.join(',')}`);
  }
  clipRect(): void {}
  fillPath(): void {}
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}

function drawable(bounds: Rect, label: string, log?: string[]): StaticDrawable {
  return { bounds, draw: () => log?.push(label) };
}

/** A source that returns everything it holds, so the layer's own culling is what is under test. */
function allOf(items: StaticDrawable[]): StaticContentSource & { queries: Rect[] } {
  const queries: Rect[] = [];
  return {
    queries,
    query(rect: Rect) {
      queries.push(rect);
      return items;
    },
  };
}

const vp = computeViewport(200, 100, 1);

describe('rectsIntersect', () => {
  it('detects overlap and touching edges, rejects separation and non-finite input', () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    expect(rectsIntersect(a, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
    expect(rectsIntersect(a, { x: 10, y: 0, w: 5, h: 5 })).toBe(true);
    expect(rectsIntersect(a, { x: 10.5, y: 0, w: 5, h: 5 })).toBe(false);
    expect(rectsIntersect(a, { x: Number.NaN, y: 0, w: 5, h: 5 })).toBe(false);
    expect(rectsIntersect(a, { x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 5 })).toBe(true);
    expect(
      rectsIntersect(a, { x: Number.NEGATIVE_INFINITY, y: 0, w: Number.POSITIVE_INFINITY, h: 5 }),
    ).toBe(false);
  });

  it('is symmetric (property)', () => {
    const rect = fc.record({
      x: fc.double({ min: -100, max: 100, noNaN: true }),
      y: fc.double({ min: -100, max: 100, noNaN: true }),
      w: fc.double({ min: 0, max: 100, noNaN: true }),
      h: fc.double({ min: 0, max: 100, noNaN: true }),
    });
    fc.assert(fc.property(rect, rect, (a, b) => rectsIntersect(a, b) === rectsIntersect(b, a)));
  });
});

describe('DirectStaticLayer', () => {
  it('draws only what intersects the visible world rectangle, in source order', () => {
    const drawn: string[] = [];
    const items = [
      drawable({ x: 10, y: 10, w: 5, h: 5 }, 'inside-1', drawn),
      drawable({ x: 1000, y: 1000, w: 5, h: 5 }, 'far', drawn),
      drawable({ x: 190, y: 90, w: 50, h: 50 }, 'straddles', drawn),
      drawable({ x: -500, y: 0, w: 10, h: 10 }, 'left', drawn),
      drawable({ x: 50, y: 50, w: 5, h: 5 }, 'inside-2', drawn),
    ];
    const layer = new DirectStaticLayer(allOf(items));
    layer.draw(new RecordingDc(), new Camera(), vp);
    expect(drawn).toEqual(['inside-1', 'straddles', 'inside-2']);
    expect(layer.lastQueried).toBe(5);
    expect(layer.lastDrawn).toBe(3);
  });

  it('queries the source with the visible rectangle plus the margin', () => {
    const source = allOf([]);
    const layer = new DirectStaticLayer(source, { cullMarginPx: 4 });
    layer.draw(new RecordingDc(), new Camera({ x: 100, y: 50, zoom: 2 }), vp);
    // 200 x 100 CSS px at zoom 2 is 100 x 50 world units; the 4 px margin is 2 world units.
    expect(source.queries).toEqual([{ x: 98, y: 48, w: 104, h: 54 }]);
  });

  it('culls by the camera: panning moves what is visible', () => {
    const item = drawable({ x: 1000, y: 1000, w: 10, h: 10 }, 'far');
    const layer = new DirectStaticLayer(allOf([item]));
    layer.draw(new RecordingDc(), new Camera(), vp);
    expect(layer.lastDrawn).toBe(0);
    layer.draw(new RecordingDc(), new Camera({ x: 950, y: 950 }), vp);
    expect(layer.lastDrawn).toBe(1);
  });

  it('applies the camera transform before drawing and leaves the context balanced', () => {
    const dc = new RecordingDc();
    const layer = new DirectStaticLayer(allOf([drawable({ x: 0, y: 0, w: 1, h: 1 }, 'a')]));
    layer.draw(dc, new Camera({ x: 10, y: 20, zoom: 2 }), vp);
    expect(dc.depth).toBe(0);
    expect(dc.log.filter((l) => l.startsWith('transform'))).toEqual(['transform:2,0,0,2,-20,-40']);
  });

  it('never draws drawables with non-finite bounds', () => {
    const drawn: string[] = [];
    const layer = new DirectStaticLayer(
      allOf([
        drawable({ x: Number.NaN, y: 0, w: 5, h: 5 }, 'nan', drawn),
        drawable({ x: 0, y: 0, w: Number.NaN, h: 5 }, 'nan-w', drawn),
        drawable({ x: 0, y: 0, w: 5, h: 5 }, 'ok', drawn),
      ]),
    );
    layer.draw(new RecordingDc(), new Camera(), vp);
    expect(drawn).toEqual(['ok']);
  });

  it('keeps going when one drawable throws, reports it, and stays balanced', () => {
    const errors: unknown[] = [];
    const drawn: string[] = [];
    const boom = new Error('boom');
    const bad: StaticDrawable = {
      bounds: { x: 0, y: 0, w: 5, h: 5 },
      draw: (dc) => {
        dc.save();
        throw boom;
      },
    };
    const dc = new RecordingDc();
    const layer = new DirectStaticLayer(
      allOf([bad, drawable({ x: 10, y: 10, w: 5, h: 5 }, 'after', drawn)]),
      { onItemError: (error) => errors.push(error) },
    );
    layer.draw(dc, new Camera(), vp);
    expect(errors).toEqual([boom]);
    expect(drawn).toEqual(['after']);
    expect(layer.lastDrawn).toBe(1);
    // The drawable leaked one save; the layer's own save/restore pairs still ran.
    expect(dc.depth).toBe(1);
  });

  it('culls 100,000 items down to the visible handful without drawing the rest', () => {
    const items: StaticDrawable[] = [];
    let calls = 0;
    for (let i = 0; i < 100_000; i += 1) {
      items.push({
        bounds: { x: (i % 1000) * 50, y: Math.floor(i / 1000) * 50, w: 10, h: 10 },
        draw: () => (calls += 1),
      });
    }
    const layer = new DirectStaticLayer(allOf(items));
    layer.draw(new RecordingDc(), new Camera(), computeViewport(200, 100, 1));
    // 200 x 100 px fits 4 x 2 grid cells of 50 px, plus the 2 px margin catching none extra.
    expect(layer.lastQueried).toBe(100_000);
    expect(layer.lastDrawn).toBe(calls);
    expect(calls).toBeLessThan(20);
    expect(calls).toBeGreaterThan(0);
  });

  it('invalidate is accepted for any bounds and changes nothing', () => {
    const layer = new DirectStaticLayer(allOf([]));
    layer.invalidate();
    expect(layer.lastDrawn).toBe(0);
  });
});
