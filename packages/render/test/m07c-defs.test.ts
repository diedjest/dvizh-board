/**
 * Groups and images in the scene (M07c): group bounds follow the descendants, hits on a child
 * resolve to the outermost group, z-order honours the ancestors' order, images draw a placeholder
 * until their pixels arrive, and color tokens follow the theme while custom hex colors do not.
 */
import type { Rect } from '@dvizh/geom2d';
import {
  deterministicId,
  getTheme,
  type AnyItem,
  type BlobHash,
  type GroupItem,
  type ImageItem,
  type ItemId,
  type PageId,
  type ShapeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import {
  SceneIndex,
  createItemDefs,
  imageDef,
  localToWorld,
  type ImageProvider,
  type RenderContext,
} from '../src/index';
import { Recorder } from './recorder';
import { PAGE, shape } from './shape-factory';

const id = (n: number): ItemId => deterministicId('item', n) as ItemId;
const BLOB = `sha256:${'ab'.repeat(32)}` as BlobHash;

function rect(n: number, x: number, y: number, parent: string = PAGE, index = `a${n}`): ShapeItem {
  return shape('rect', {
    id: id(n),
    index,
    x,
    y,
    parentId: parent as PageId,
    props: { w: 20, h: 10 },
  });
}

function group(n: number, parent: string = PAGE, index = `a${n}`): GroupItem {
  return {
    id: id(n),
    typeName: 'item',
    type: 'group',
    pageId: PAGE,
    parentId: parent as PageId,
    index,
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {},
  };
}

function image(n: number, patch: Partial<ImageItem> = {}): ImageItem {
  return {
    id: id(n),
    typeName: 'item',
    type: 'image',
    pageId: PAGE,
    parentId: PAGE,
    index: `a${n}`,
    x: 10,
    y: 20,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: { blob: BLOB, w: 80, h: 40, naturalW: 160, naturalH: 80, crop: null },
    ...patch,
  };
}

function scene(...items: AnyItem[]): { store: DocStore; scene: SceneIndex } {
  const store = new DocStore();
  store.transact((tx) => {
    for (const item of items) tx.put(item);
  });
  return { store, scene: new SceneIndex({ store, registry: createItemDefs() }) };
}

describe('group bounds and hits', () => {
  it('a group has the union of its descendants as bounds, and follows their changes', () => {
    const { store, scene: s } = scene(group(1), rect(2, 0, 0, id(1)), rect(3, 100, 50, id(1)));
    const g = store.get<AnyItem>(id(1)) as AnyItem;
    const b = s.boundsOf(g) as Rect;
    expect(b.x).toBeLessThanOrEqual(0);
    expect(b.y).toBeLessThanOrEqual(0);
    expect(b.x + b.w).toBeGreaterThanOrEqual(120);
    expect(b.y + b.h).toBeGreaterThanOrEqual(60);
    store.transact((tx) => tx.update<AnyItem>(id(3), { x: 300 }));
    const after = s.boundsOf(store.get<AnyItem>(id(1)) as AnyItem) as Rect;
    expect(after.x + after.w).toBeGreaterThanOrEqual(320);
    // Removing a child out of the group shrinks it.
    store.transact((tx) => tx.update<AnyItem>(id(3), { parentId: PAGE }));
    const shrunk = s.boundsOf(store.get<AnyItem>(id(1)) as AnyItem) as Rect;
    expect(shrunk.x + shrunk.w).toBeLessThan(40);
  });

  it('an empty group has no bounds and does not count toward the content', () => {
    const { s } = (() => {
      const r = scene(group(1), rect(2, 10, 10));
      return { s: r.scene };
    })();
    const content = s.contentBounds(PAGE) as Rect;
    expect(Number.isFinite(content.x + content.y + content.w + content.h)).toBe(true);
    expect(content.x).toBeGreaterThan(5);
  });

  it('a hit on a child resolves to the outermost group; a group is never hit by itself', () => {
    const { store, scene: s } = scene(
      group(1),
      group(2, id(1)),
      rect(3, 0, 0, id(2)),
      rect(4, 200, 0, id(1)),
    );
    const hit = s.hitTest(PAGE, { x: 10, y: 5 }, { zoom: 1 }) as AnyItem;
    expect(hit.id).toBe(id(3));
    expect(s.groupRoot(hit).id).toBe(id(1));
    expect(s.groupRoot(store.get<AnyItem>(id(4)) as AnyItem).id).toBe(id(1));
    // On empty page area inside the group's box but not on a child: no hit.
    expect(s.hitTest(PAGE, { x: 100, y: 5 }, { zoom: 1 })).toBeNull();
    // A loose item is its own root.
    const loose = rect(9, 500, 500);
    store.transact((tx) => tx.put(loose));
    expect(s.groupRoot(loose).id).toBe(id(9));
  });

  it('a cyclic or very deep group chain does not hang', () => {
    const { store, scene: s } = scene(group(1, id(2)), group(2, id(1)), rect(3, 0, 0, id(1)));
    const kid = store.get<AnyItem>(id(3)) as AnyItem;
    expect(() => s.groupRoot(kid)).not.toThrow();
    expect(() => s.contentBounds(PAGE)).not.toThrow();
  });

  it('the z-order of a group places all its children together', () => {
    // Page order: a(1) < group(2) < c(5). The group's children sit between a and c.
    const a = rect(1, 0, 0, PAGE, 'a1');
    const g = group(2, PAGE, 'a2');
    const k1 = rect(3, 0, 0, id(2), 'a1');
    const k2 = rect(4, 0, 0, id(2), 'a2');
    const c = rect(5, 0, 0, PAGE, 'a3');
    const { scene: s } = scene(c, k2, a, g, k1);
    const hits = s.hitAll(PAGE, { x: 5, y: 5 }, { zoom: 1 }).map((i) => i.id);
    expect(hits).toEqual([id(5), id(4), id(3), id(1)]);
  });
});

describe('the image definition', () => {
  const theme = getTheme('light');

  it('draws a dashed placeholder while pixels are not ready, scaled by opacity', () => {
    const rec = new Recorder();
    const pending: ImageProvider = { get: (blob, w, h) => ({ key: blob, width: w, height: h }) };
    const rc: RenderContext = { theme, smoothing: 'off', images: pending };
    imageDef.draw(image(1, { opacity: 0.5 }), rec, rc);
    expect(rec.images).toEqual([]);
    expect(rec.fills).toHaveLength(1);
    expect(rec.strokes[0]?.style.dash).toBe('dashed');
    expect(rec.strokes[0]?.style.opacity).toBeCloseTo(0.2, 9);
    // And with no provider at all (export, tests) it is the same placeholder.
    const bare = new Recorder();
    imageDef.draw(image(1), bare, { theme, smoothing: 'off' });
    expect(bare.images).toEqual([]);
    expect(bare.strokes).toHaveLength(1);
  });

  it('draws the pixels into its box when they are ready, honouring crop and opacity', () => {
    const native = { pixels: true };
    const provider: ImageProvider = {
      get: (blob, w, h) => ({ key: blob, width: w, height: h, _native: native }),
    };
    const rec = new Recorder();
    imageDef.draw(image(1, { opacity: 0.25 }), rec, { theme, smoothing: 'off', images: provider });
    expect(rec.images).toHaveLength(1);
    expect(rec.images[0]?.dst).toEqual({ x: 0, y: 0, w: 80, h: 40 });
    expect(rec.images[0]?.crop).toBeUndefined();
    expect(rec.fills).toHaveLength(0);

    const cropped = new Recorder();
    const item = image(1);
    imageDef.draw({ ...item, props: { ...item.props, crop: [10, 20, 100, 50] } }, cropped, {
      theme,
      smoothing: 'off',
      images: provider,
    });
    expect(cropped.images[0]?.crop).toEqual({ x: 10, y: 20, w: 100, h: 50 });
  });

  it('bounds, hit test and outline follow the box and its rotation', () => {
    const item = image(1, { rotation: Math.PI / 2 });
    const ctx = { item: () => undefined, children: () => [] };
    const bounds = imageDef.bounds(item, ctx) as Rect;
    // Turned a quarter turn about (10, 20), the 80 x 40 box covers x in [-30, 10], y in [20, 100].
    expect(bounds.x).toBeCloseTo(-30.5, 6);
    expect(bounds.y).toBeCloseTo(19.5, 6);
    expect(bounds.x + bounds.w).toBeCloseTo(10.5, 6);
    expect(bounds.y + bounds.h).toBeCloseTo(100.5, 6);
    const inside = localToWorld(item, { x: 40, y: 20 });
    expect(imageDef.hitTest(item, inside, 0.5, ctx)).toBe(true);
    const outside = localToWorld(item, { x: 200, y: 20 });
    expect(imageDef.hitTest(item, outside, 0.5, ctx)).toBe(false);
    expect(imageDef.outline?.(item, ctx)).toHaveLength(5);
  });

  it('resizing scales the box about the new frame', () => {
    const item = image(1);
    const resized = imageDef.onResize?.(item, {
      // Both boxes are in the item's local space.
      from: { x: 0, y: 0, w: 80, h: 40 },
      to: { x: -10, y: 0, w: 160, h: 40 },
    });
    expect(resized?.props?.w).toBeCloseTo(160, 9);
    expect(resized?.props?.h).toBeCloseTo(40, 9);
    expect(resized?.x).toBeCloseTo(0, 9); // the origin moved 10 to the left
    expect(resized?.y).toBeCloseTo(20, 9);
  });
});

describe('color tokens and custom colors', () => {
  function strokeColorOn(
    themeName: 'light' | 'dark',
    color: ShapeItem['props']['stroke']['color'],
  ) {
    const rec = new Recorder();
    const item = shape('rect', {
      props: { w: 10, h: 10, stroke: { color, width: 2, dash: 'solid', opacity: 1 } },
    });
    createItemDefs().draw(item, rec, { theme: getTheme(themeName), smoothing: 'off' });
    return rec.strokes[0]?.style.color;
  }

  it('a token resolves differently per theme; a custom hex does not', () => {
    const token = { token: 'ink.default' } as const;
    expect(strokeColorOn('light', token)).not.toBe(strokeColorOn('dark', token));
    const hex = { rgba: '#12AB34FF' } as const;
    expect(strokeColorOn('light', hex)).toBe(strokeColorOn('dark', hex));
    expect(String(strokeColorOn('light', hex)).toLowerCase()).toBe('#12ab34ff');
    expect(getTheme('light').colors['ink.default']).not.toBe(
      getTheme('dark').colors['ink.default'],
    );
    expect(strokeColorOn('dark', token)).toBe(getTheme('dark').colors['ink.default']);
  });
});
