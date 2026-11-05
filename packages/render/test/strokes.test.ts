import type { DrawContext, PathData, ResolvedFill } from '@dvizh/draw';
import { strokePath } from '@dvizh/ink';
import {
  deterministicId,
  encodeStrokePoints,
  getTheme,
  type ItemId,
  type PageId,
  type StrokeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import { strokeWorldBounds } from '../src/index';
import { StrokeContent, type StrokeContentOptions } from './stroke-content';

const PAGE = deterministicId('page', 1) as PageId;
const OTHER_PAGE = deterministicId('page', 2) as PageId;

function stroke(
  n: number,
  flat: number[],
  patch: Omit<Partial<StrokeItem>, 'props'> & { props?: Partial<StrokeItem['props']> } = {},
  page: PageId = PAGE,
): StrokeItem {
  const { props, ...rest } = patch;
  const xs = flat.filter((_, i) => i % 3 === 0);
  const ys = flat.filter((_, i) => i % 3 === 1);
  return {
    id: deterministicId('item', n) as ItemId,
    typeName: 'item',
    type: 'stroke',
    pageId: page,
    parentId: page,
    index: `a${String(n).padStart(4, '0')}`,
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {
      tool: 'pen',
      style: { color: { token: 'ink.default' }, width: 4, dash: 'solid', opacity: 1 },
      pressureEnabled: false,
      points: encodeStrokePoints(flat),
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      ...props,
    },
    ...rest,
  };
}

const LINE = [0, 0, 0.5, 10, 0, 0.5, 20, 5, 0.5, 40, 5, 0.5];

class Recorder implements DrawContext {
  readonly calls: { name: string; args: unknown[] }[] = [];
  readonly fills: { path: PathData; fill: ResolvedFill }[] = [];
  save(): void {
    this.calls.push({ name: 'save', args: [] });
  }
  restore(): void {
    this.calls.push({ name: 'restore', args: [] });
  }
  transform(...args: unknown[]): void {
    this.calls.push({ name: 'transform', args });
  }
  clipRect(): void {}
  fillPath(path: PathData, fill: ResolvedFill): void {
    this.fills.push({ path, fill });
    this.calls.push({ name: 'fillPath', args: [path, fill] });
  }
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(): void {}
  setAlpha(): void {}
}

function setup(patch: Partial<StrokeContentOptions> = {}) {
  const store = new DocStore();
  let page: string | null = PAGE;
  let smoothing: StrokeContentOptions['smoothing'] extends () => infer S ? S : never = 'medium';
  const content = new StrokeContent({
    store,
    pageId: () => page,
    theme: () => getTheme('light'),
    smoothing: () => smoothing,
    ...patch,
  });
  return {
    store,
    content,
    setPage: (id: string | null) => (page = id),
    setSmoothing: (level: typeof smoothing) => (smoothing = level),
  };
}

function put(store: DocStore, ...items: StrokeItem[]): void {
  store.transact((tx) => {
    for (const item of items) tx.put(item);
  });
}

describe('StrokeContent', () => {
  it('lists the strokes of the shown page only, bottom first', () => {
    const { store, content, setPage } = setup();
    put(store, stroke(3, LINE), stroke(1, LINE), stroke(2, LINE), stroke(9, LINE, {}, OTHER_PAGE));
    expect(content.strokes().map((s) => s.id)).toEqual([
      deterministicId('item', 1),
      deterministicId('item', 2),
      deterministicId('item', 3),
    ]);
    setPage(OTHER_PAGE);
    expect(content.strokes().map((s) => s.id)).toEqual([deterministicId('item', 9)]);
    setPage(null);
    expect(content.strokes()).toEqual([]);
  });

  it('breaks a tie in the z-order by id and ignores other kinds of item', () => {
    const { store, content } = setup();
    const a = stroke(2, LINE, { index: 'a0' });
    const b = stroke(1, LINE, { index: 'a0' });
    put(store, a, b);
    store.transact((tx) => {
      tx.put({
        id: deterministicId('item', 5) as ItemId,
        typeName: 'item',
        type: 'group',
        pageId: PAGE,
        parentId: PAGE,
        index: 'a0',
        x: 0,
        y: 0,
        rotation: 0,
        opacity: 1,
        locked: false,
        props: {},
      } as never);
    });
    expect(content.strokes().map((s) => s.id)).toEqual([b.id, a.id]);
  });

  it('follows the store: new strokes appear, removed strokes and undo too', () => {
    const { store, content } = setup();
    expect(content.strokes()).toEqual([]);
    put(store, stroke(1, LINE));
    expect(content.strokes()).toHaveLength(1);
    store.undo();
    expect(content.strokes()).toHaveLength(0);
    store.redo();
    expect(content.strokes()).toHaveLength(1);
    store.transact((tx) => tx.remove(deterministicId('item', 1)));
    expect(content.strokes()).toHaveLength(0);
  });

  it('only offers strokes that touch the asked rectangle', () => {
    const { store, content } = setup();
    put(
      store,
      stroke(1, LINE),
      stroke(2, LINE, { x: 1000, y: 1000 }),
      stroke(3, LINE, { x: -500, y: 0 }),
    );
    const near = [...content.query({ x: -10, y: -10, w: 100, h: 100 })];
    expect(near).toHaveLength(1);
    const wide = [...content.query({ x: -1000, y: -1000, w: 5000, h: 5000 })];
    expect(wide).toHaveLength(3);
    expect([...content.query({ x: 5000, y: 5000, w: 10, h: 10 })]).toHaveLength(0);
  });

  it('draws the stroke as one filled path at the item position, in its resolved color', () => {
    const { store, content } = setup();
    put(store, stroke(1, LINE, { x: 100, y: 50, opacity: 0.5 }));
    const dc = new Recorder();
    const [drawable] = [...content.query({ x: 0, y: 0, w: 500, h: 500 })];
    drawable?.draw(dc);
    expect(dc.fills).toHaveLength(1);
    const { fill, path } = dc.fills[0] as { fill: ResolvedFill; path: PathData };
    expect(fill.color).toBe(getTheme('light').colors['ink.default']);
    expect(fill.opacity).toBe(0.5);
    expect(path.cmds.length).toBeGreaterThan(3);
    const transform = dc.calls.find((c) => c.name === 'transform');
    expect(transform?.args[0]).toEqual([1, 0, -0, 1, 100, 50]);
  });

  it('draws what the outline code makes of the stored points (nothing else is added or smoothed)', () => {
    const { store, content } = setup();
    const item = stroke(1, LINE, { props: { pressureEnabled: true } });
    put(store, item);
    const dc = new Recorder();
    [...content.query({ x: -100, y: -100, w: 500, h: 500 })][0]?.draw(dc);
    const expected = strokePath(Float32Array.from(LINE), {
      size: 4,
      pressureEnabled: true,
      smoothing: 'medium',
      dash: 'solid',
    });
    const got = dc.fills[0]?.path as PathData;
    expect(Array.from(got.cmds)).toEqual(Array.from(expected.cmds));
    expect(Array.from(got.coords)).toEqual(Array.from(expected.coords));
  });

  it('computes the outline once per record and again only when smoothing changes', () => {
    const { store, content, setSmoothing } = setup();
    put(store, stroke(1, LINE));
    const draw = (): PathData => {
      const dc = new Recorder();
      [...content.query({ x: -100, y: -100, w: 500, h: 500 })][0]?.draw(dc);
      return dc.fills[0]?.path as PathData;
    };
    const first = draw();
    expect(draw()).toBe(first);
    expect(draw()).toBe(first);
    setSmoothing('high');
    const changed = draw();
    expect(changed).not.toBe(first);
    expect(draw()).toBe(changed);
  });

  it('keeps the cached drawable of a stroke that did not change when another is added', () => {
    const { store, content } = setup();
    put(store, stroke(1, LINE));
    const before = [...content.query({ x: -100, y: -100, w: 500, h: 500 })][0];
    put(store, stroke(2, LINE));
    const after = [...content.query({ x: -100, y: -100, w: 500, h: 500 })][0];
    expect(after).toBe(before);
  });

  it('draws dashed strokes as several pieces', () => {
    const { store, content } = setup();
    put(
      store,
      stroke(1, [0, 0, 0.5, 300, 0, 0.5], {
        props: { style: { color: { token: 'ink.red' }, width: 4, dash: 'dashed', opacity: 1 } },
      }),
    );
    const dc = new Recorder();
    [...content.query({ x: -100, y: -100, w: 500, h: 500 })][0]?.draw(dc);
    const moves = Array.from(dc.fills[0]?.path.cmds ?? []).filter((c) => c === 0).length;
    expect(moves).toBeGreaterThan(5);
  });

  it('a stroke that cannot be decoded is reported by the layer, not drawn, and does not stop the others', () => {
    const { store, content } = setup();
    const bad = stroke(1, LINE);
    put(store, bad, stroke(2, LINE));
    // Corrupt the bytes in a copy that bypasses validation.
    store.transact((tx) => {
      tx.updateProps<StrokeItem['props']>(bad.id, { points: new Uint8Array(5) });
    });
    const drawables = [...content.query({ x: -100, y: -100, w: 500, h: 500 })];
    expect(drawables).toHaveLength(2);
    expect(() => drawables[0]?.draw(new Recorder())).toThrow(RangeError);
    const dc = new Recorder();
    expect(() => drawables[1]?.draw(dc)).not.toThrow();
    expect(dc.fills).toHaveLength(1);
  });
});

describe('strokeWorldBounds', () => {
  it('covers the points plus the line width', () => {
    const b = strokeWorldBounds(stroke(1, LINE, { x: 10, y: 20 }));
    expect(b.x).toBeLessThanOrEqual(10 - 4);
    expect(b.y).toBeLessThanOrEqual(20 - 4);
    expect(b.x + b.w).toBeGreaterThanOrEqual(10 + 40 + 4);
    expect(b.y + b.h).toBeGreaterThanOrEqual(20 + 5 + 4);
  });

  it('rotates with the item', () => {
    const flat = [0, 0, 0.5, 100, 0, 0.5];
    const upright = strokeWorldBounds(stroke(1, flat));
    const turned = strokeWorldBounds(stroke(1, flat, { rotation: Math.PI / 2 }));
    expect(turned.h).toBeCloseTo(upright.w, 6);
    expect(turned.w).toBeCloseTo(upright.h, 6);
  });
});
