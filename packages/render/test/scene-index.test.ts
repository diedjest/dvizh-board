import fc from 'fast-check';
import type { Rect } from '@dvizh/geom2d';
import {
  deterministicId,
  encodeStrokePoints,
  type AnyItem,
  type ItemId,
  type PageId,
  type ShapeItem,
  type StrokeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import {
  HIT_TOLERANCE_PX,
  ItemDefRegistry,
  SceneIndex,
  createItemDefs,
  strokeDef,
} from '../src/index';
import { shape, type ShapePatch } from './shape-factory';

const P1 = deterministicId('page', 1) as PageId;
const P2 = deterministicId('page', 2) as PageId;
const id = (n: number): ItemId => deterministicId('item', n) as ItemId;
const FILL = { color: { token: 'ink.red' }, opacity: 1 } as const;

function put(store: DocStore, ...items: AnyItem[]): void {
  store.transact((tx) => {
    for (const item of items) tx.put(item);
  });
}

function rect(
  n: number,
  x: number,
  y: number,
  w: number,
  h: number,
  patch: ShapePatch = {},
): ShapeItem {
  const { props, ...rest } = patch;
  return shape('rect', {
    id: id(n),
    index: `a${String(n).padStart(4, '0')}`,
    x,
    y,
    props: { w, h, ...props },
    ...rest,
  });
}

function stroke(n: number, flat: number[], patch: Partial<StrokeItem> = {}): StrokeItem {
  const xs = flat.filter((_, i) => i % 3 === 0);
  const ys = flat.filter((_, i) => i % 3 === 1);
  return {
    id: id(n),
    typeName: 'item',
    type: 'stroke',
    pageId: P1,
    parentId: P1,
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
    },
    ...patch,
  };
}

function setup() {
  const store = new DocStore();
  const registry = createItemDefs();
  const errors: unknown[] = [];
  const scene = new SceneIndex({ store, registry, onError: (e) => errors.push(e) });
  return { store, registry, scene, errors };
}

const ids = (items: readonly AnyItem[]): string[] => items.map((item) => item.id);

describe('SceneIndex.query', () => {
  it('returns the items of the page whose bounds touch the rectangle, bottom first', () => {
    const { store, scene } = setup();
    put(store, rect(3, 0, 0, 10, 10), rect(1, 5, 5, 10, 10), rect(2, 500, 500, 10, 10));
    expect(ids(scene.query(P1, { x: 0, y: 0, w: 20, h: 20 }))).toEqual([id(1), id(3)].sort());
    expect(ids(scene.query(P1, { x: 0, y: 0, w: 20, h: 20 }))).toEqual([id(1), id(3)]);
    expect(ids(scene.query(P1, { x: 400, y: 400, w: 200, h: 200 }))).toEqual([id(2)]);
    expect(scene.query(P1, { x: 1000, y: 1000, w: 5, h: 5 })).toEqual([]);
    expect(scene.query(P2, { x: 0, y: 0, w: 1000, h: 1000 })).toEqual([]);
  });

  it('touching counts: a rectangle that just reaches the bounds finds the item', () => {
    const { store, scene } = setup();
    put(store, rect(1, 0, 0, 10, 10));
    const b = scene.boundsOf(rect(1, 0, 0, 10, 10) as AnyItem)!;
    expect(scene.query(P1, { x: b.x + b.w, y: b.y, w: 5, h: 5 })).toHaveLength(1);
    expect(scene.query(P1, { x: b.x + b.w + 1e-6, y: b.y, w: 5, h: 5 })).toHaveLength(0);
  });

  it('follows the store: new items, moved items, removed items, undo and redo', () => {
    const { store, scene } = setup();
    const view = { x: 0, y: 0, w: 100, h: 100 };
    expect(scene.query(P1, view)).toEqual([]);
    put(store, rect(1, 10, 10, 10, 10));
    expect(ids(scene.query(P1, view))).toEqual([id(1)]);
    store.transact((tx) => tx.update<ShapeItem>(id(1), { x: 5000 }));
    expect(scene.query(P1, view)).toEqual([]);
    expect(ids(scene.query(P1, { x: 4900, y: 0, w: 200, h: 100 }))).toEqual([id(1)]);
    store.undo();
    expect(ids(scene.query(P1, view))).toEqual([id(1)]);
    store.redo();
    expect(scene.query(P1, view)).toEqual([]);
    store.transact((tx) => tx.remove(id(1)));
    expect(scene.query(P1, { x: 4900, y: 0, w: 200, h: 100 })).toEqual([]);
    store.undo();
    expect(ids(scene.query(P1, { x: 4900, y: 0, w: 200, h: 100 }))).toEqual([id(1)]);
  });

  it('indexes items that were in the document before the first question', () => {
    const store = new DocStore();
    put(store, rect(1, 0, 0, 10, 10), rect(2, 20, 0, 10, 10));
    const scene = new SceneIndex({ store, registry: createItemDefs() });
    expect(scene.query(P1, { x: -5, y: -5, w: 100, h: 100 })).toHaveLength(2);
  });

  it('rebuilds after a wholesale replacement of the document', () => {
    const { store, scene } = setup();
    put(store, rect(1, 0, 0, 10, 10));
    expect(scene.query(P1, { x: -5, y: -5, w: 50, h: 50 })).toHaveLength(1);
    const other = new DocStore();
    put(other, rect(7, 0, 0, 10, 10), rect(8, 0, 0, 10, 10));
    store.loadSnapshot(other.getSnapshot());
    expect(ids(scene.query(P1, { x: -5, y: -5, w: 50, h: 50 }))).toEqual([id(7), id(8)]);
  });

  it('keeps pages apart and follows an item that changes page', () => {
    const { store, scene } = setup();
    const everywhere = { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
    put(store, rect(1, 0, 0, 10, 10), rect(2, 0, 0, 10, 10, { pageId: P2, parentId: P2 }));
    expect(ids(scene.query(P1, everywhere))).toEqual([id(1)]);
    expect(ids(scene.query(P2, everywhere))).toEqual([id(2)]);
    store.transact((tx) => tx.update<ShapeItem>(id(1), { pageId: P2, parentId: P2 }));
    expect(scene.query(P1, everywhere)).toEqual([]);
    expect(ids(scene.query(P2, everywhere))).toEqual([id(1), id(2)]);
  });

  it('ignores items of a type without a definition and records that are not items', () => {
    const { store, scene } = setup();
    put(store, rect(1, 0, 0, 10, 10), {
      id: id(2),
      typeName: 'item',
      type: 'group',
      pageId: P1,
      parentId: P1,
      index: 'a0',
      x: 0,
      y: 0,
      rotation: 0,
      opacity: 1,
      locked: false,
      props: {},
    } as AnyItem);
    expect(ids(scene.query(P1, { x: -5, y: -5, w: 50, h: 50 }))).toEqual([id(1)]);
    expect(scene.contentBounds(P1)).not.toBeNull();
  });

  it('leaves out an item whose definition throws or gives non-finite bounds, and reports it', () => {
    const store = new DocStore();
    const registry = new ItemDefRegistry();
    registry.register({
      ...strokeDef,
      type: 'shape',
      bounds: (item: AnyItem) => {
        if (item.id === id(1)) throw new Error('boom');
        if (item.id === id(2)) return { x: NaN, y: 0, w: 1, h: 1 };
        if (item.id === id(3)) return { x: 0, y: 0, w: Infinity, h: 1 };
        return { x: 0, y: 0, w: 10, h: 10 };
      },
    } as never);
    const errors: unknown[] = [];
    const scene = new SceneIndex({ store, registry, onError: (e) => errors.push(e) });
    put(store, rect(1, 0, 0, 1, 1), rect(2, 0, 0, 1, 1), rect(3, 0, 0, 1, 1), rect(4, 0, 0, 1, 1));
    expect(ids(scene.query(P1, { x: -1, y: -1, w: 100, h: 100 }))).toEqual([id(4)]);
    expect(errors).toHaveLength(1);
  });

  it('stops following the store once disposed', () => {
    const { store, scene } = setup();
    expect(scene.query(P1, { x: 0, y: 0, w: 100, h: 100 })).toEqual([]);
    scene.dispose();
    put(store, rect(1, 0, 0, 10, 10));
    // A fresh page is built from the store on the next question.
    expect(scene.query(P1, { x: 0, y: 0, w: 100, h: 100 })).toHaveLength(1);
  });
});

describe('z-order', () => {
  it('orders by fractional index and breaks a tie by id', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(5, 0, 0, 10, 10, { index: 'a1' }),
      rect(2, 0, 0, 10, 10, { index: 'a0' }),
      rect(9, 0, 0, 10, 10, { index: 'a0' }),
      rect(1, 0, 0, 10, 10, { index: 'b0' }),
    );
    expect(ids(scene.query(P1, { x: 0, y: 0, w: 5, h: 5 }))).toEqual([id(2), id(9), id(5), id(1)]);
  });

  it('keeps the children of a lower group below the children of a higher one', () => {
    const { store, scene } = setup();
    const group = (n: number, index: string) =>
      ({
        id: id(n),
        typeName: 'item',
        type: 'group',
        pageId: P1,
        parentId: P1,
        index,
        x: 0,
        y: 0,
        rotation: 0,
        opacity: 1,
        locked: false,
        props: {},
      }) as AnyItem;
    put(
      store,
      group(10, 'a0'),
      group(11, 'a1'),
      // The child of the higher group has a LOWER own index than the child of the lower group.
      rect(1, 0, 0, 10, 10, { parentId: id(10), index: 'z9' }),
      rect(2, 0, 0, 10, 10, { parentId: id(11), index: 'a0' }),
      rect(3, 0, 0, 10, 10, { index: 'a05' }),
    );
    // Groups are indexed too (their bounds are their children's); each sits just below its own
    // children, and the lower group's children stay below the higher group's.
    expect(ids(scene.query(P1, { x: 0, y: 0, w: 5, h: 5 }))).toEqual([
      id(10),
      id(1),
      id(3),
      id(11),
      id(2),
    ]);
  });

  it('a change of index changes the order and the hit', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(1, 0, 0, 100, 100, { index: 'a0', props: { fill: FILL } }),
      rect(2, 0, 0, 100, 100, { index: 'a1', props: { fill: FILL } }),
    );
    const at = { x: 50, y: 50 };
    expect(scene.hitTest(P1, at, { zoom: 1 })?.id).toBe(id(2));
    store.transact((tx) => tx.update<ShapeItem>(id(2), { index: 'Zz' }));
    expect(scene.hitTest(P1, at, { zoom: 1 })?.id).toBe(id(1));
  });
});

describe('hit testing', () => {
  const at = (x: number, y: number) => ({ x, y });

  it('goes top down: the topmost filled item wins and hitAll lists all, top first', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(1, 0, 0, 100, 100, { index: 'a0', props: { fill: FILL } }),
      rect(2, 20, 20, 100, 100, { index: 'a1', props: { fill: FILL } }),
      rect(3, 40, 40, 100, 100, { index: 'a2', props: { fill: FILL } }),
    );
    expect(scene.hitTest(P1, at(50, 50), { zoom: 1 })?.id).toBe(id(3));
    expect(ids(scene.hitAll(P1, at(50, 50), { zoom: 1 }))).toEqual([id(3), id(2), id(1)]);
    expect(scene.hitTest(P1, at(30, 30), { zoom: 1 })?.id).toBe(id(2));
    expect(scene.hitTest(P1, at(5, 5), { zoom: 1 })?.id).toBe(id(1));
    expect(scene.hitTest(P1, at(500, 500), { zoom: 1 })).toBeNull();
  });

  it('sees through a hollow shape to the filled one beneath it, but hits its outline', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(1, 0, 0, 100, 100, { index: 'a0', props: { fill: FILL } }),
      rect(2, 20, 20, 60, 60, { index: 'a1' }),
    );
    expect(scene.hitTest(P1, at(50, 50), { zoom: 1 })?.id).toBe(id(1));
    expect(scene.hitTest(P1, at(20, 50), { zoom: 1 })?.id).toBe(id(2));
  });

  it('a filled shape on top hides the outline of a hollow one below it only inside its area', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(1, 0, 0, 100, 100, { index: 'a0' }),
      rect(2, 0, 0, 50, 100, { index: 'a1', props: { fill: FILL } }),
    );
    // The hollow outline's left edge is under the filled shape: the filled one is on top.
    expect(scene.hitTest(P1, at(0, 50), { zoom: 1 })?.id).toBe(id(2));
    // Its right edge is outside the filled shape.
    expect(scene.hitTest(P1, at(100, 50), { zoom: 1 })?.id).toBe(id(1));
  });

  it('skips items the filter rejects', () => {
    const { store, scene } = setup();
    put(
      store,
      rect(1, 0, 0, 100, 100, { index: 'a0', props: { fill: FILL } }),
      rect(2, 0, 0, 100, 100, { index: 'a1', locked: true, props: { fill: FILL } }),
    );
    expect(scene.hitTest(P1, at(50, 50), { zoom: 1 })?.id).toBe(id(2));
    expect(scene.hitTest(P1, at(50, 50), { zoom: 1, filter: (i) => !i.locked })?.id).toBe(id(1));
  });

  it('rejects a zoom that is not a positive finite number', () => {
    const { scene } = setup();
    for (const zoom of [0, -1, NaN, Infinity]) {
      expect(() => scene.hitTest(P1, at(0, 0), { zoom })).toThrow(RangeError);
    }
  });

  describe('tolerance is in screen pixels at every zoom level', () => {
    const ZOOMS = [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 16, 64];

    it('a 2 unit line is hit exactly within (1 * zoom + tolerance) pixels of its center', () => {
      const { store, scene } = setup();
      put(
        store,
        shape('line', {
          id: id(1),
          props: {
            points: [
              [0, 0],
              [10000, 0],
            ],
            w: 10000,
            h: 0,
          },
        }),
      );
      for (const zoom of ZOOMS) {
        for (const tolerancePx of [0, 3, HIT_TOLERANCE_PX, 12]) {
          const reachPx = 1 * zoom + tolerancePx;
          const world = (px: number) => at(5000, px / zoom);
          const opts = { zoom, tolerancePx };
          expect(
            scene.hitTest(P1, world(reachPx * 0.98), opts),
            `z${zoom} t${tolerancePx} in`,
          ).not.toBeNull();
          expect(
            scene.hitTest(P1, world(reachPx * 1.02), opts),
            `z${zoom} t${tolerancePx} out`,
          ).toBeNull();
          expect(scene.hitTest(P1, world(-(reachPx * 0.98)), opts)).not.toBeNull();
          expect(scene.hitTest(P1, world(-(reachPx * 1.02)), opts)).toBeNull();
        }
      }
    });

    it('a shape far smaller than a pixel can still be picked', () => {
      const { store, scene } = setup();
      put(store, rect(1, 1000, 1000, 1, 1));
      // At 2% a 1 unit rectangle is 0.02 px wide; 5 px of tolerance is 250 world units.
      expect(scene.hitTest(P1, at(1000 + 200, 1000), { zoom: 0.02 })).not.toBeNull();
      expect(scene.hitTest(P1, at(1000 + 300, 1000), { zoom: 0.02 })).toBeNull();
    });

    it('at 6400% the tolerance is a tiny fraction of a unit and misses stay misses', () => {
      const { store, scene } = setup();
      put(store, rect(1, 0, 0, 100, 100));
      // 5 px at zoom 64 is 0.078 world units.
      expect(scene.hitTest(P1, at(-1 - 0.07, 50), { zoom: 64 })).not.toBeNull();
      expect(scene.hitTest(P1, at(-1 - 0.09, 50), { zoom: 64 })).toBeNull();
    });

    it('strokes: hit within half the width plus the tolerance, at every zoom', () => {
      const { store, scene } = setup();
      put(store, stroke(1, [0, 0, 0.5, 5000, 0, 0.5]));
      for (const zoom of ZOOMS) {
        const reach = 2 + HIT_TOLERANCE_PX / zoom;
        expect(scene.hitTest(P1, at(2500, reach * 0.98), { zoom }), `z${zoom}`).not.toBeNull();
        expect(scene.hitTest(P1, at(2500, reach * 1.02), { zoom }), `z${zoom}`).toBeNull();
      }
    });

    it('property: the hit boundary of a filled rectangle is the outline plus the tolerance', () => {
      const { store, scene } = setup();
      put(store, rect(1, 0, 0, 100, 100, { props: { fill: FILL } }));
      fc.assert(
        fc.property(
          fc.constantFrom(...ZOOMS),
          fc.double({ min: 0, max: 20, noNaN: true }),
          (zoom, px) => {
            // `px` pixels to the right of the stroke's outer edge (x = 101).
            const x = 101 + px / zoom;
            const got = scene.hitTest(P1, at(x, 50), { zoom }) !== null;
            const edge = HIT_TOLERANCE_PX;
            if (px < edge - 1e-6) expect(got).toBe(true);
            if (px > edge + 1e-6) expect(got).toBe(false);
          },
        ),
        { numRuns: 300 },
      );
    });
  });

  describe('rotated shapes', () => {
    it('a thin rotated bar is not hit in the corners of its bounding box', () => {
      const { store, scene } = setup();
      // A bar 400 x 6 turned 45 degrees about its top-left: its AABB is a big square.
      put(store, rect(1, 100, 100, 400, 6, { rotation: Math.PI / 4, props: { fill: FILL } }));
      const along = 200;
      const onBar = at(100 + along * Math.SQRT1_2 - 1, 100 + along * Math.SQRT1_2 + 1);
      expect(scene.hitTest(P1, onBar, { zoom: 1 })).not.toBeNull();
      // The top-right and bottom-left corners of the AABB are inside it but nowhere near the bar.
      const box = scene.boundsOf(rect(1, 100, 100, 400, 6, { rotation: Math.PI / 4 }) as AnyItem)!;
      expect(box.w).toBeGreaterThan(250);
      expect(scene.hitTest(P1, at(box.x + box.w - 5, box.y + 5), { zoom: 1 })).toBeNull();
      expect(scene.hitTest(P1, at(box.x + 5, box.y + box.h - 5), { zoom: 1 })).toBeNull();
    });

    it('a quarter-turned filled ellipse is hit on its turned axis only', () => {
      const { store, scene } = setup();
      put(
        store,
        shape('ellipse', {
          id: id(1),
          x: 500,
          y: 500,
          rotation: Math.PI / 2,
          props: { w: 300, h: 100, fill: FILL },
        }),
      );
      // Local center (150, 50) -> world (500 - 50, 500 + 150) = (450, 650).
      expect(scene.hitTest(P1, at(450, 650), { zoom: 1 })).not.toBeNull();
      // Along the turned long axis, 120 away from the center is inside; sideways it is not.
      expect(scene.hitTest(P1, at(450, 650 + 120), { zoom: 1 })).not.toBeNull();
      expect(scene.hitTest(P1, at(450 + 120, 650), { zoom: 1 })).toBeNull();
    });

    it('rotated strokes are hit on their turned path', () => {
      const { store, scene } = setup();
      put(store, stroke(1, [0, 0, 0.5, 200, 0, 0.5], { x: 300, y: 300, rotation: Math.PI / 2 }));
      expect(scene.hitTest(P1, at(300, 400), { zoom: 1 })).not.toBeNull();
      expect(scene.hitTest(P1, at(400, 300), { zoom: 1 })).toBeNull();
    });
  });
});

describe('strokes', () => {
  it('a dot (one point) is hit within its radius plus tolerance; an empty stroke is never hit', () => {
    const { store, scene } = setup();
    put(store, stroke(1, [50, 50, 0.5]));
    expect(scene.hitTest(P1, { x: 50, y: 56 }, { zoom: 1 })).not.toBeNull();
    expect(scene.hitTest(P1, { x: 50, y: 58 }, { zoom: 1 })).toBeNull();
    const empty = stroke(2, [], {});
    put(store, { ...empty, props: { ...empty.props, bounds: [0, 0, 0, 0] } });
    expect(scene.hitTest(P1, { x: 0, y: 0 }, { zoom: 1 })?.id).not.toBe(id(2));
  });

  it('follows the path, not its bounding box', () => {
    const { store, scene } = setup();
    // An L: down then right. The bounding box includes the empty upper-right.
    put(store, stroke(1, [0, 0, 0.5, 0, 100, 0.5, 100, 100, 0.5]));
    expect(scene.hitTest(P1, { x: 0, y: 50 }, { zoom: 1 })).not.toBeNull();
    expect(scene.hitTest(P1, { x: 50, y: 100 }, { zoom: 1 })).not.toBeNull();
    expect(scene.hitTest(P1, { x: 80, y: 20 }, { zoom: 1 })).toBeNull();
  });
});

describe('SceneIndex equals a brute-force scan (property)', () => {
  type Action =
    | {
        kind: 'add';
        n: number;
        page: 1 | 2;
        x: number;
        y: number;
        w: number;
        h: number;
        rot: number;
        shapeKind: number;
      }
    | { kind: 'move'; pick: number; x: number; y: number }
    | { kind: 'turn'; pick: number; rot: number }
    | { kind: 'size'; pick: number; w: number; h: number }
    | { kind: 'reorder'; pick: number; index: string }
    | { kind: 'remove'; pick: number }
    | { kind: 'undo' }
    | { kind: 'redo' }
    | { kind: 'ask'; page: 1 | 2 };

  const coord = fc.double({ min: -2000, max: 2000, noNaN: true, noDefaultInfinity: true });
  const size = fc.double({ min: 0, max: 400, noNaN: true, noDefaultInfinity: true });
  const action: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record({
        kind: fc.constant('add' as const),
        n: fc.integer({ min: 1, max: 60 }),
        page: fc.constantFrom(1 as const, 2 as const),
        x: coord,
        y: coord,
        w: size,
        h: size,
        rot: fc.double({ min: -7, max: 7, noNaN: true }),
        shapeKind: fc.integer({ min: 0, max: 5 }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('move' as const),
        pick: fc.nat(),
        x: coord,
        y: coord,
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('turn' as const),
        pick: fc.nat(),
        rot: fc.double({ min: -7, max: 7, noNaN: true }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('size' as const),
        pick: fc.nat(),
        w: size,
        h: size,
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('reorder' as const),
        pick: fc.nat(),
        index: fc.constantFrom('a0', 'a1', 'a5', 'b0', 'Zz'),
      }),
    },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('remove' as const), pick: fc.nat() }) },
    { weight: 1, arbitrary: fc.constant({ kind: 'undo' as const }) },
    { weight: 1, arbitrary: fc.constant({ kind: 'redo' as const }) },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('ask' as const),
        page: fc.constantFrom(1 as const, 2 as const),
      }),
    },
  );

  const KINDS = [
    'rect',
    'ellipse',
    'triangle',
    'roundRect',
    'rightTriangle',
    'regularPolygon',
  ] as const;

  it('every query returns what a scan of all items returns, in the same z-order', () => {
    fc.assert(
      fc.property(
        fc.array(action, { minLength: 1, maxLength: 60 }),
        fc.array(fc.record({ x: coord, y: coord, w: size, h: size }), {
          minLength: 1,
          maxLength: 4,
        }),
        (actions, rects) => {
          const store = new DocStore();
          const registry = createItemDefs();
          const scene = new SceneIndex({ store, registry });
          const pageOf = (p: 1 | 2): PageId => (p === 1 ? P1 : P2);

          const brute = (page: PageId, r: Rect): string[] =>
            [...store.query.itemsByPage(page)]
              .filter((item) => {
                const b = registry.bounds(item, scene.ctx);
                return (
                  b !== undefined &&
                  b.x <= r.x + r.w &&
                  r.x <= b.x + b.w &&
                  b.y <= r.y + r.h &&
                  r.y <= b.y + b.h
                );
              })
              .sort((a, b) =>
                a.index !== b.index ? (a.index < b.index ? -1 : 1) : a.id < b.id ? -1 : 1,
              )
              .map((item) => item.id);

          const check = (page: PageId): void => {
            for (const r of rects) {
              expect(ids(scene.query(page, r))).toEqual(brute(page, r));
            }
            const all: Rect = { x: -1e7, y: -1e7, w: 2e7, h: 2e7 };
            expect(ids(scene.query(page, all))).toEqual(brute(page, all));
            const bounds = scene.contentBounds(page);
            const items = store.query.itemsByPage(page);
            if (items.length === 0) expect(bounds).toBeNull();
            else {
              expect(bounds).not.toBeNull();
              for (const item of items) {
                const b = registry.bounds(item, scene.ctx)!;
                expect(bounds!.x).toBeLessThanOrEqual(b.x + 1e-9);
                expect(bounds!.x + bounds!.w).toBeGreaterThanOrEqual(b.x + b.w - 1e-9);
              }
            }
          };

          for (const a of actions) {
            const all = [...store.query.itemsByPage(P1), ...store.query.itemsByPage(P2)];
            const picked =
              all.length === 0 ? undefined : all[('pick' in a ? a.pick : 0) % all.length];
            switch (a.kind) {
              case 'add': {
                const page = pageOf(a.page);
                store.transact((tx) =>
                  tx.put(
                    shape(KINDS[a.shapeKind]!, {
                      id: id(a.n),
                      pageId: page,
                      parentId: page,
                      index: `a${a.n % 7}`,
                      x: a.x,
                      y: a.y,
                      rotation: a.rot,
                      props: { w: a.w, h: a.h },
                    }),
                  ),
                );
                break;
              }
              case 'move':
                if (picked)
                  store.transact((tx) => tx.update(picked.id as ItemId, { x: a.x, y: a.y }));
                break;
              case 'turn':
                if (picked)
                  store.transact((tx) => tx.update(picked.id as ItemId, { rotation: a.rot }));
                break;
              case 'size':
                if (picked && picked.type === 'shape') {
                  store.transact((tx) => tx.updateProps(picked.id as ItemId, { w: a.w, h: a.h }));
                }
                break;
              case 'reorder':
                if (picked)
                  store.transact((tx) => tx.update(picked.id as ItemId, { index: a.index }));
                break;
              case 'remove':
                if (picked) store.transact((tx) => tx.remove(picked.id as ItemId));
                break;
              case 'undo':
                if (store.canUndo) store.undo();
                break;
              case 'redo':
                if (store.canRedo) store.redo();
                break;
              case 'ask':
                check(pageOf(a.page));
                continue;
            }
            check(P1);
            check(P2);
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  it('top-down hit results equal a brute-force scan of every definition (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.double({ min: -300, max: 300, noNaN: true }),
            y: fc.double({ min: -300, max: 300, noNaN: true }),
            w: fc.double({ min: 0, max: 200, noNaN: true }),
            h: fc.double({ min: 0, max: 200, noNaN: true }),
            rot: fc.double({ min: -7, max: 7, noNaN: true }),
            kind: fc.integer({ min: 0, max: 5 }),
            filled: fc.boolean(),
            index: fc.constantFrom('a0', 'a1', 'a2', 'a3'),
          }),
          { minLength: 1, maxLength: 25 },
        ),
        fc.array(
          fc.record({
            x: fc.double({ min: -400, max: 400, noNaN: true }),
            y: fc.double({ min: -400, max: 400, noNaN: true }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        fc.constantFrom(0.02, 0.3, 1, 8, 64),
        (specs, points, zoom) => {
          const store = new DocStore();
          const registry = createItemDefs();
          const scene = new SceneIndex({ store, registry });
          put(
            store,
            ...specs.map((s, i) =>
              shape(KINDS[s.kind]!, {
                id: id(i + 1),
                index: s.index,
                x: s.x,
                y: s.y,
                rotation: s.rot,
                props: { w: s.w, h: s.h, fill: s.filled ? FILL : { color: null, opacity: 1 } },
              }),
            ),
          );
          const tol = HIT_TOLERANCE_PX / zoom;
          for (const p of points) {
            const expected = [...store.query.itemsByPage(P1)]
              .sort((a, b) =>
                a.index !== b.index ? (a.index < b.index ? -1 : 1) : a.id < b.id ? -1 : 1,
              )
              .reverse()
              .filter((item) => registry.hitTest(item, p, tol, scene.ctx))
              .map((item) => item.id);
            expect(ids(scene.hitAll(P1, p, { zoom }))).toEqual(expected);
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});

describe('scale', () => {
  it('queries 5,000 items and hits among them quickly and correctly', () => {
    const { store, scene } = setup();
    store.transact((tx) => {
      for (let i = 0; i < 5000; i += 1) {
        tx.put(rect(i + 1, (i % 100) * 120, Math.floor(i / 100) * 120, 100, 100));
      }
    });
    const started = performance.now();
    const found = scene.query(P1, { x: 0, y: 0, w: 300, h: 300 });
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(30);
    const hit = scene.hitTest(P1, { x: 50, y: 0 }, { zoom: 1 });
    expect(hit?.id).toBe(id(1));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
